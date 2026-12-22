import { z } from "zod";
import { router, protectedProcedure, adminProcedure } from "./_core/trpc";
import { TRPCError } from "@trpc/server";
import { isReadOnlyPortalAccount } from "./read-only-account";
import {
  listCommunityPosts,
  getCommunityPost,
  createCommunityPost,
  updateCommunityPost,
  deleteCommunityPost,
  recordPostView,
  toggleReaction,
  listComments,
  createComment,
  deleteComment,
  confirmPost,
  getConfirmationStatus,
  getComplianceReport,
  getUnconfirmedBusinessUpdates,
  getRecentCommunityPostsForDashboard,
  getAgentsNeedingConfirmationReminder,
  recordConfirmationReminder,
  getOrCreateCommunityDigestDraft,
  updateDigest,
  markDigestSent,
  listDigests,
  getDigest,
  getBookingHighlights,
} from "./community-db";
import { storagePut } from "./storage";
import { sendDirectEmail } from "./email";
import { getDb, getUpcomingAgentEvents } from "./db";
import { users, agentCrmProfiles, suppliers } from "../drizzle/schema";
import { eq, and, asc } from "drizzle-orm";
import { prepareCommunityDigestDelivery } from "./community-digest-delivery-utils";
import { formatCommunityDigestIntro } from "./community-digest-intro";
import { awardMomentum, getMomentumAgentOverview, getMyMomentum, reverseMomentumForCommunityPost, reverseMomentumForSource } from "./momentum";
import { sendCommunityReplyNotifications } from "./community-reply-notifications";
import { createCommunityBotContent, updateOwnCommunityContent } from "./grok-community-content";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getMembershipTier(user: { membershipTier?: string | null }): string {
  return user.membershipTier ?? "";
}

function isFirstClassMember(tier: string): boolean {
  return tier.toLowerCase().includes("first class");
}

async function getReadableCommunityPostForUser(user: { id: number; role: string }, postId: number) {
  const post = await getCommunityPost(postId);
  if (!post) throw new TRPCError({ code: "NOT_FOUND", message: "Community post not found" });
  const isAdmin = user.role === "admin" || user.role === "super_admin";
  if (!isAdmin) {
    if (post.isDraft || post.isHidden || (post.expiresAt && post.expiresAt <= new Date())) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Community post not found" });
    }
    if (post.category === "first_class_lounge") {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const [profile] = await db
        .select({ membershipTier: agentCrmProfiles.membershipTier })
        .from(agentCrmProfiles)
        .where(eq(agentCrmProfiles.userId, user.id));
      if (!isFirstClassMember(profile?.membershipTier ?? "")) throw new TRPCError({ code: "FORBIDDEN" });
    }
  }
  return post;
}

// ─── Category enum ────────────────────────────────────────────────────────────

const CATEGORIES = [
  "business_update",
  "supplier_news_deals",
  "news_announcements",
  "agent_win",
  "jlt_stay_story",
  "events",
  "training_webinars",
  "mindset",
  "first_class_lounge",
] as const;

type Category = typeof CATEGORIES[number];

// ─── Router ───────────────────────────────────────────────────────────────────

export const communityRouter = router({
  // ─── List posts (paginated, filtered) ──────────────────────────────────────
  list: protectedProcedure
    .input(
      z.object({
        categories: z.array(z.string()).optional(),
        supplierSubCategory: z.string().optional(),
        supplierPostType: z.enum(["news", "deal"]).optional(),
        search: z.string().optional(),
        unreadOnly: z.boolean().optional(),
        unconfirmedOnly: z.boolean().optional(),
        limit: z.number().min(1).max(100).default(20),
        offset: z.number().min(0).default(0),
      })
    )
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return { posts: [], total: 0 };
      // Get agent's membership tier from CRM profile
      const [profile] = await db
        .select({ membershipTier: agentCrmProfiles.membershipTier })
        .from(agentCrmProfiles)
        .where(eq(agentCrmProfiles.userId, ctx.user.id));
      const tier = profile?.membershipTier ?? "";
      return listCommunityPosts({
        userId: ctx.user.id,
        userRole: ctx.user.role,
        membershipTier: tier,
        ...input,
      });
    }),

  // ─── Get single post ────────────────────────────────────────────────────────
  get: protectedProcedure
    .input(z.object({ postId: z.number() }))
    .query(async ({ ctx, input }) => {
      const post = await getReadableCommunityPostForUser(ctx.user, input.postId);
      // Record view
      if (!isReadOnlyPortalAccount(ctx.user)) await recordPostView(input.postId, ctx.user.id);
      return post;
    }),

  markViewed: protectedProcedure
    .input(z.object({ postId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      await getReadableCommunityPostForUser(ctx.user, input.postId);
      await recordPostView(input.postId, ctx.user.id);
      return { success: true };
    }),

  // ─── Create post ────────────────────────────────────────────────────────────
  create: protectedProcedure
    .input(
      z.object({
        category: z.enum(CATEGORIES),
        supplierSubCategory: z.string().optional(),
        supplierPostType: z.enum(["news", "deal", "preferred_partner_spotlight"]).optional(),
        title: z.string().min(1).max(300),
        bodyHtml: z.string(),
        loomUrl: z.string().url().optional(),
        imageUrls: z.array(z.string().url()).max(5).optional(),
        attachmentUrls: z
          .array(z.object({ name: z.string(), url: z.string(), key: z.string() }))
          .optional(),
        isPinned: z.boolean().optional(),
        isDraft: z.boolean().optional(),
        requiresConfirmation: z.boolean().optional(),
        expiresAt: z.date().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (isReadOnlyPortalAccount(ctx.user)) {
        return { postId: await createCommunityBotContent(ctx, input) };
      }
      const isAdmin =
        ctx.user.role === "admin" || ctx.user.role === "super_admin";
      // Agent-only categories
      const agentCategories: Category[] = ["agent_win", "jlt_stay_story"];
      if (!isAdmin && !agentCategories.includes(input.category)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      // Admin-only options
      if (!isAdmin && (input.isPinned || input.requiresConfirmation)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const postId = await createCommunityPost({
        ...input,
        authorId: ctx.user.id,
        authorName: ctx.user.name ?? "Agent",
      });

      if (!isAdmin && input.category === "agent_win" && !input.isDraft) {
        await awardMomentum({
          agentId: ctx.user.id,
          ruleKey: "community_agent_win",
          sourceType: "community_post",
          sourceId: postId,
          sourceLabel: input.title,
        });
        const portalBaseUrl = process.env.PORTAL_BASE_URL ?? "https://portal.thejltgroup.co.uk";
        try {
          const alert = await sendDirectEmail({
            toEmail: "support@thejltgroup.co.uk",
            toName: "JLT Support",
            subject: `New agent win submitted: ${input.title}`,
            html: `
              <p><strong>${ctx.user.name ?? "An agent"}</strong> has submitted a new Agent Win in the Community Hub.</p>
              <p><strong>Title:</strong> ${input.title}</p>
              <p>Please review it in the portal and celebrate the win where appropriate.</p>
              <p><a href="${portalBaseUrl}/community?postId=${postId}" style="display:inline-block;background:#70FFE8;color:#414141;padding:10px 18px;border-radius:6px;font-weight:700;text-decoration:none;">Review agent win</a></p>
            `,
          });
          if (!alert.success) console.error("[Community] Agent win support alert failed:", alert.error);
        } catch (error) {
          console.error("[Community] Agent win support alert unexpected error:", error);
        }
      }
      return { postId };
    }),

  // ─── Update post ────────────────────────────────────────────────────────────
  update: protectedProcedure
    .input(
      z.object({
        postId: z.number(),
        title: z.string().min(1).max(300).optional(),
        bodyHtml: z.string().optional(),
        loomUrl: z.string().url().optional().nullable(),
        imageUrls: z.array(z.string().url()).max(5).optional(),
        attachmentUrls: z
          .array(z.object({ name: z.string(), url: z.string(), key: z.string() }))
          .optional(),
        isPinned: z.boolean().optional(),
        isHidden: z.boolean().optional(),
        isDraft: z.boolean().optional(),
        requiresConfirmation: z.boolean().optional(),
        expiresAt: z.date().optional().nullable(),
        supplierSubCategory: z.string().optional(),
        supplierPostType: z.enum(["news", "deal", "preferred_partner_spotlight"]).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { postId, ...data } = input;
      if (isReadOnlyPortalAccount(ctx.user)) {
        await updateOwnCommunityContent(ctx, postId, data);
        return { success: true };
      }
      const post = await getCommunityPost(postId);
      if (!post) throw new TRPCError({ code: "NOT_FOUND" });
      const isAdmin =
        ctx.user.role === "admin" || ctx.user.role === "super_admin";
      // Agents can only edit their own posts
      if (!isAdmin && post.authorId !== ctx.user.id) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      // Only admins can pin, hide, or set requiresConfirmation
      if (!isAdmin && (data.isPinned !== undefined || data.isHidden !== undefined || data.requiresConfirmation !== undefined)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      await updateCommunityPost(postId, data as any);
      return { success: true };
    }),

  // ─── Delete / hide post ─────────────────────────────────────────────────────
  delete: adminProcedure
    .input(z.object({ postId: z.number(), hide: z.boolean().default(false) }))
    .mutation(async ({ ctx, input }) => {
      if (input.hide) {
        await updateCommunityPost(input.postId, { isHidden: true });
      } else {
        await deleteCommunityPost(input.postId);
      }
      await reverseMomentumForCommunityPost(input.postId, ctx.user.id, input.hide ? "Community post hidden by staff" : "Community post deleted by staff");
      return { success: true };
    }),

  // ─── Reactions ──────────────────────────────────────────────────────────────
  react: protectedProcedure
    .input(
      z.object({
        postId: z.number(),
        emoji: z.enum(["thumbs_up", "heart", "celebrate", "fire", "plane"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const post = await getReadableCommunityPostForUser(ctx.user, input.postId);
      const result = await toggleReaction(
        input.postId,
        ctx.user.id,
        input.emoji
      );
      let momentumAward: { awarded: boolean; points: number } | null = null;
      if (result.created && post.authorId !== ctx.user.id) {
        momentumAward = await awardMomentum({
          agentId: ctx.user.id,
          ruleKey: "community_reaction",
          sourceType: "community_reaction",
          sourceId: input.postId,
          sourceLabel: post.title,
        });
      }
      return { activeEmoji: result.activeEmoji, momentumAward };
    }),

  // ─── Comments ───────────────────────────────────────────────────────────────
  listComments: protectedProcedure
    .input(z.object({ postId: z.number() }))
    .query(async ({ ctx, input }) => {
      await getReadableCommunityPostForUser(ctx.user, input.postId);
      return listComments(input.postId);
    }),

  addComment: protectedProcedure
    .input(
      z.object({
        postId: z.number(),
        content: z.string().trim().min(1).max(2000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const post = await getReadableCommunityPostForUser(ctx.user, input.postId);
      const commentId = await createComment({
        postId: input.postId,
        authorId: ctx.user.id,
        authorName: ctx.user.name ?? "Agent",
        content: input.content,
      });

      // The reply is already durable. Notification delivery is deliberately
      // best-effort inside its own dispatcher, so email or notification issues
      // cannot reject a valid Community reply.
      void sendCommunityReplyNotifications({
        post: {
          id: post.id,
          authorId: post.authorId,
          authorName: post.authorName,
          title: post.title,
        },
        commenter: {
          id: ctx.user.id,
          name: ctx.user.name,
          role: ctx.user.role,
          content: input.content,
        },
      }).catch((error) => {
        console.error("[Community] Reply notification dispatcher failed:", error);
      });

      const { getMomentumRule } = await import("./momentum");
      const commentRule = await getMomentumRule("community_comment");
      let momentumAward: { awarded: boolean; points: number } | null = null;
      if (post.authorId !== ctx.user.id && input.content.trim().length >= (commentRule?.minimumTextLength ?? 0)) {
        momentumAward = await awardMomentum({
          agentId: ctx.user.id,
          ruleKey: "community_comment",
          // The post ID intentionally makes this one award per agent/post rather
          // than an incentive to leave several comments on the same post.
          sourceType: "community_comment",
          sourceId: input.postId,
          sourceLabel: post.title,
        });
      }
      return { commentId, momentumAward };
    }),

  deleteComment: adminProcedure
    .input(z.object({ commentId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const comment = await deleteComment(input.commentId);
      if (comment) {
        await reverseMomentumForSource({
          agentId: comment.authorId,
          sourceType: "community_comment",
          sourceId: comment.postId,
          reversedById: ctx.user.id,
          reason: "Community comment removed by staff",
        });
      }
      return { success: true };
    }),

  // ─── Confirmations ──────────────────────────────────────────────────────────
  confirm: protectedProcedure
    .input(z.object({ postId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const post = await getReadableCommunityPostForUser(ctx.user, input.postId);
      if (!post.requiresConfirmation) throw new TRPCError({ code: "BAD_REQUEST", message: "This post does not require confirmation" });
      const confirmedNow = await confirmPost(input.postId, ctx.user.id);
      let momentumAward: { awarded: boolean; points: number } | null = null;
      if (confirmedNow) {
        momentumAward = await awardMomentum({
          agentId: ctx.user.id,
          ruleKey: "community_confirmation",
          sourceType: "community_confirmation",
          sourceId: input.postId,
          sourceLabel: post.title,
        });
      }
      return { success: true, awarded: confirmedNow, momentumAward };
    }),

  // ─── Community Hub + Momentum summary ─────────────────────────────────────
  hub: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    const momentum = await getMomentumAgentOverview(ctx.user.id);
    if (!db) return { featured: [], newSinceLastVisit: [], latest: [], categories: [], momentum };
    const [profile] = await db
      .select({ membershipTier: agentCrmProfiles.membershipTier })
      .from(agentCrmProfiles)
      .where(eq(agentCrmProfiles.userId, ctx.user.id));
    const feed = await listCommunityPosts({
      userId: ctx.user.id,
      userRole: ctx.user.role,
      membershipTier: profile?.membershipTier ?? "",
      limit: 40,
      offset: 0,
    });
    const featured = feed.posts.filter((post) => post.isPinned).slice(0, 3);
    const newSinceLastVisit = feed.posts.filter((post) => !post.isViewed && !post.isPinned).slice(0, 6);
    const latest = feed.posts.filter((post) => !featured.some((featuredPost) => featuredPost.id === post.id)).slice(0, 12);
    const categories = CATEGORIES.map((category) => ({
      id: category,
      count: feed.posts.filter((post) => post.category === category).length,
      latest: feed.posts.find((post) => post.category === category) ?? null,
    })).filter((category) => category.count > 0);
    return { featured, newSinceLastVisit, latest, categories, momentum };
  }),

  confirmationStatus: protectedProcedure
    .input(z.object({ postId: z.number() }))
    .query(async ({ ctx, input }) => {
      return getConfirmationStatus(input.postId, ctx.user.id);
    }),

  // ─── Compliance log (admin) ─────────────────────────────────────────────────
  complianceReport: adminProcedure
    .input(z.object({ postId: z.number() }))
    .query(async ({ input }) => {
      return getComplianceReport(input.postId);
    }),

  // ─── Unconfirmed business updates for current user ──────────────────────────
  unconfirmedUpdates: protectedProcedure.query(async ({ ctx }) => {
    return getUnconfirmedBusinessUpdates(ctx.user.id);
  }),

  // ─── Dashboard: recent posts widget ─────────────────────────────────────────
  dashboardPosts: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    const [profile] = await db
      .select({ membershipTier: agentCrmProfiles.membershipTier })
      .from(agentCrmProfiles)
      .where(eq(agentCrmProfiles.userId, ctx.user.id));
    const tier = profile?.membershipTier ?? "";
    return getRecentCommunityPostsForDashboard({
      userId: ctx.user.id,
      isFirstClass: isFirstClassMember(tier),
      limit: 5,
    });
  }),

  // ─── Upload attachment ───────────────────────────────────────────────────────
  uploadAttachment: protectedProcedure
    .input(
      z.object({
        fileName: z.string(),
        mimeType: z.string(),
        base64Data: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const buffer = Buffer.from(input.base64Data, "base64");
      if (buffer.length > 10 * 1024 * 1024) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "File too large (max 10MB)",
        });
      }
      const suffix = Date.now();
      const key = `community-attachments/${ctx.user.id}/${suffix}-${input.fileName}`;
      const { url } = await storagePut(key, buffer, input.mimeType);
      return { url, key, name: input.fileName };
    }),

  // ─── Send confirmation reminders (admin) ────────────────────────────────────
  sendConfirmationReminders: adminProcedure.mutation(async () => {
    const pending = await getAgentsNeedingConfirmationReminder();
    let sent = 0;
    for (const { post, agent } of pending) {
      if (!agent.email) continue;
      await sendDirectEmail({
        toEmail: agent.email,
        toName: agent.name ?? "Agent",
        subject: `Action Required: Please confirm you've read "${post.title}"`,
        html: `
          <p>Hi ${agent.name ?? "there"},</p>
          <p>You have an unread business update that requires your confirmation:</p>
          <h3>${post.title}</h3>
          <p>Please log in to the JLT portal and confirm you have read and understood this update.</p>
          <a href="${process.env.PORTAL_BASE_URL ?? ""}/community?postId=${post.id}" 
             style="background:#1a56db;color:white;padding:10px 20px;border-radius:6px;text-decoration:none;display:inline-block;margin-top:12px;">
            Read &amp; Confirm
          </a>
          <p style="margin-top:16px;color:#6b7280;font-size:13px;">
            This is an automated reminder from the JLT Group portal.
          </p>
        `,
      });
      await recordConfirmationReminder(post.id, agent.id);
      sent++;
    }
    return { sent };
  }),

  // ─── Digest procedures ───────────────────────────────────────────────────────
  digest: router({
    list: adminProcedure.query(async () => {
      return listDigests();
    }),

    get: adminProcedure
      .input(z.object({ digestId: z.number() }))
      .query(async ({ input }) => {
        const digest = await getDigest(input.digestId);
        if (!digest) throw new TRPCError({ code: "NOT_FOUND" });
        return digest;
      }),

    getOrCreateDraft: adminProcedure
      .input(z.object({
        periodStart: z.date(),
        digestType: z.enum(["weekly", "monthly"]),
      }))
      .mutation(async ({ input }) => {
        const digest = await getOrCreateCommunityDigestDraft(input);
        if (!digest) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
        return digest;
      }),

    update: adminProcedure
      .input(
        z.object({
          digestId: z.number(),
          introText: z.string().optional(),
          includedPostIds: z.array(z.number()).optional(),
          includeBookingHighlights: z.boolean().optional(),
          bookingHighlightsOverride: z.any().optional(),
          statsSnapshot: z.any().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { digestId, ...data } = input;
        await updateDigest(digestId, data);
        return { success: true };
      }),

    send: adminProcedure
      .input(
        z.object({
          digestId: z.number(),
          origin: z.string().url(),
          customSubject: z.string().optional(),
          customIntro: z.string().optional(),
          customIntroFormat: z.enum(["markdown", "html"]).optional(),
          testToEmail: z.string().email().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const digest = await getDigest(input.digestId);
        if (!digest) throw new TRPCError({ code: "NOT_FOUND" });
        if (digest.status === "sent" && !input.testToEmail) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Digest already sent",
          });
        }

        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

        // Get all active agents
        const agents = await db
          .select({ id: users.id, name: users.name, email: users.email })
          .from(users)
          .where(and(eq(users.role, "agent"), eq(users.isActive, true)));

        // Get included posts
        const includedIds: number[] = Array.isArray(digest.includedPostIds)
          ? (digest.includedPostIds as number[])
          : typeof digest.includedPostIds === "string"
          ? JSON.parse(digest.includedPostIds)
          : [];
        const stats = digest.statsSnapshot
          ? (typeof digest.statsSnapshot === "string" ? JSON.parse(digest.statsSnapshot) : digest.statsSnapshot)
          : null;
        const highlights = digest.bookingHighlightsOverride
          ? (typeof digest.bookingHighlightsOverride === "string" ? JSON.parse(digest.bookingHighlightsOverride) : digest.bookingHighlightsOverride)
          : null;
        const digestPeriodLabel = (digest as any).digestType === "monthly" ? "This Month" : "This Week";

        // ── Collect community posts grouped by category ──────────────────────────
        const categoryLabel: Record<string, string> = {
          business_update: "Business Updates",
          supplier_news_deals: "Supplier News & Deals",
          news_announcements: "News & Announcements",
          agent_win: "Agent Wins",
          jlt_stay_story: "JLT Stay & Story",
          events: "Events",
          training_webinars: "Training & Webinars",
          mindset: "Mindset",
          first_class_lounge: "First Class Lounge",
        };
        const categoryEmoji: Record<string, string> = {
          business_update: "📊",
          supplier_news_deals: "✈️",
          news_announcements: "📢",
          agent_win: "🏆",
          jlt_stay_story: "🌍",
          events: "📅",
          training_webinars: "🎓",
          mindset: "💡",
          first_class_lounge: "💎",
        };
        const categoryColor: Record<string, string> = {
          business_update: "#02E6D2",
          supplier_news_deals: "#70FFE8",
          news_announcements: "#FFC3BC",
          agent_win: "#FFD700",
          jlt_stay_story: "#70FFE8",
          events: "#FFC3BC",
          training_webinars: "#02E6D2",
          mindset: "#FFF6ED",
          first_class_lounge: "#FFD700",
        };

        const postsByCategory: Record<string, Array<{ id: number; title: string; authorName: string; bodyHtml: string; category: string }>> = {};
        // Fetch all posts — no cap so business_update and news_announcements all appear
        for (const postId of includedIds) {
          const post = await getCommunityPost(postId);
          if (!post || post.isDraft || post.isHidden) continue;
          const cat = post.category ?? "news_announcements";
          if (!postsByCategory[cat]) postsByCategory[cat] = [];
          postsByCategory[cat].push(post as any);
        }

        // Build community snapshot bar (category counts + top post title)
        const snapshotOrder = ["business_update", "news_announcements", "supplier_news_deals", "training_webinars", "agent_win", "jlt_stay_story", "mindset", "first_class_lounge"];
        const snapshotCells = snapshotOrder
          .filter(cat => postsByCategory[cat]?.length > 0)
          .map(cat => {
            const count = postsByCategory[cat].length;
            const label = categoryLabel[cat] ?? cat;
            const emoji = categoryEmoji[cat] ?? "📌";
            const color = categoryColor[cat] ?? "#70FFE8";
            return `<td style="padding:10px 8px;text-align:center;vertical-align:top;">
              <div style="background:${color}22;border:1px solid ${color};border-radius:8px;padding:10px 8px;">
                <div style="font-size:20px;">${emoji}</div>
                <div style="font-size:18px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;">${count}</div>
                <div style="font-size:10px;color:#666;font-family:'Poppins',sans-serif;line-height:1.3;">${label}</div>
              </div>
            </td>`;
          });
        const snapshotHtml = snapshotCells.length > 0 ? `
          <div style="margin-bottom:28px;">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;border-bottom:2px solid #70FFE8;padding-bottom:6px;">
              <span style="font-size:18px;">📊</span>
              <h3 style="margin:0;font-size:15px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;text-transform:uppercase;letter-spacing:0.06em;">${digestPeriodLabel} in the Community</h3>
            </div>
            <table style="width:100%;border-collapse:collapse;"><tr>${snapshotCells.join("")}</tr></table>
          </div>
        ` : "";

        // Strip HTML tags for plain-text excerpt
        const stripHtml = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        const excerpt = (html: string, len = 160) => {
          const plain = stripHtml(html);
          return plain.length > len ? plain.slice(0, len).trimEnd() + "…" : plain;
        };

        // Build categorised posts HTML — priority order: business_update, news_announcements, training_webinars, supplier_news_deals, then others
        const DIGEST_CATEGORY_ORDER = ["business_update", "news_announcements", "training_webinars", "supplier_news_deals", "agent_win", "jlt_stay_story", "mindset", "first_class_lounge", "events"];
        const orderedCategories = [
          ...DIGEST_CATEGORY_ORDER.filter(c => postsByCategory[c]?.length > 0),
          ...Object.keys(postsByCategory).filter(c => !DIGEST_CATEGORY_ORDER.includes(c)),
        ];
        let postsHtml = "";
        for (const cat of orderedCategories) {
          const catPosts = postsByCategory[cat];
          if (!catPosts?.length) continue;
          const label = categoryLabel[cat] ?? cat;
          const emoji = categoryEmoji[cat] ?? "📌";
          const accentColor = categoryColor[cat] ?? "#70FFE8";
          postsHtml += `
            <div style="margin-bottom:28px;">
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;border-bottom:2px solid ${accentColor};padding-bottom:6px;">
                <span style="font-size:18px;">${emoji}</span>
                <h3 style="margin:0;font-size:15px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;text-transform:uppercase;letter-spacing:0.06em;">${label}</h3>
              </div>
              ${catPosts.map(p => `
                <div style="background:#ffffff;border:1px solid #e8e8e8;border-left:4px solid ${accentColor};border-radius:0 8px 8px 0;padding:14px 16px;margin-bottom:10px;">
                  <p style="margin:0 0 4px;font-size:15px;font-weight:600;color:#414141;font-family:'Poppins',sans-serif;">${p.title}</p>
                  <p style="margin:0 0 8px;font-size:12px;color:#888;font-family:'Poppins',sans-serif;">By ${p.authorName}</p>
                  <p style="margin:0 0 10px;font-size:13px;color:#555;line-height:1.5;font-family:'Poppins',sans-serif;">${excerpt(p.bodyHtml ?? "")}</p>
                  <a href="${input.origin}/community?postId=${p.id}" style="font-size:12px;font-weight:600;color:#02E6D2;text-decoration:none;font-family:'Poppins',sans-serif;">Read full post →</a>
                </div>
              `).join("")}
            </div>
          `;
        }
        if (!postsHtml) postsHtml = `<p style="color:#888;font-family:'Poppins',sans-serif;">No community posts for this reporting period.</p>`;

        // ── Upcoming events (next week only: Mon–Sun) ──────────────────────────
        // Compute start of next Monday and end of next Sunday
        const todayForEvents = new Date();
        const dayOfWeek = todayForEvents.getDay(); // 0=Sun, 1=Mon...
        const daysUntilNextMon = dayOfWeek === 0 ? 1 : 8 - dayOfWeek;
        const nextMonday = new Date(todayForEvents);
        nextMonday.setDate(todayForEvents.getDate() + daysUntilNextMon);
        nextMonday.setHours(0, 0, 0, 0);
        const nextSunday = new Date(nextMonday);
        nextSunday.setDate(nextMonday.getDate() + 6);
        nextSunday.setHours(23, 59, 59, 999);
        const allUpcoming = await getUpcomingAgentEvents(14);
        const upcomingEvents = allUpcoming.filter(ev => {
          const d = new Date(ev.startDate);
          return d >= nextMonday && d <= nextSunday;
        });
        let eventsHtml = "";
        if (upcomingEvents.length > 0) {
          const eventRows = upcomingEvents.map(ev => {
            const d = new Date(ev.startDate);
            const dateStr = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
            const timeStr = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
            const catLabel = categoryLabel[ev.eventCategory ?? ""] ?? (ev.eventCategory ?? "Event");
            return `
              <tr>
                <td style="padding:10px 12px;border-bottom:1px solid #f0f0f0;">
                  <div style="font-size:13px;font-weight:600;color:#414141;font-family:'Poppins',sans-serif;">${ev.title}</div>
                  <div style="font-size:11px;color:#888;margin-top:2px;font-family:'Poppins',sans-serif;">${catLabel}</div>
                </td>
                <td style="padding:10px 12px;border-bottom:1px solid #f0f0f0;text-align:right;white-space:nowrap;">
                  <div style="font-size:12px;font-weight:600;color:#02E6D2;font-family:'Poppins',sans-serif;">${dateStr}</div>
                  <div style="font-size:11px;color:#888;font-family:'Poppins',sans-serif;">${timeStr}</div>
                </td>
              </tr>
            `;
          }).join("");
          const nextWeekLabel = nextMonday.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + " – " + nextSunday.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
          eventsHtml = `
            <div style="margin-bottom:32px;">
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;border-bottom:2px solid #70FFE8;padding-bottom:6px;">
                <span style="font-size:18px;">📅</span>
                <h3 style="margin:0;font-size:15px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;text-transform:uppercase;letter-spacing:0.06em;">Coming Up Next Week (${nextWeekLabel})</h3>
              </div>
              <table style="width:100%;border-collapse:collapse;background:#ffffff;border:1px solid #e8e8e8;border-radius:8px;overflow:hidden;">
                <tbody>${eventRows}</tbody>
              </table>
              <p style="margin:8px 0 0;font-size:12px;color:#888;font-family:'Poppins',sans-serif;">
                <a href="${input.origin}/events" style="color:#02E6D2;text-decoration:none;">View full calendar →</a>
              </p>
            </div>
          `;
        }

        // ── Stats block ───────────────────────────────────────────────────────────
        let statsHtml = "";
        if (stats) {
          const bookings = stats.bookingsThisWeek ?? stats.bookingsCount ?? 0;
          const commission = stats.totalCommissionClaimed ?? stats.commissionTotal ?? 0;
          const reimbs = stats.reimbursementsCount ?? 0;
          statsHtml = `
            <div style="margin-bottom:28px;">
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;border-bottom:2px solid #70FFE8;padding-bottom:6px;">
                <span style="font-size:18px;">📈</span>
                <h3 style="margin:0;font-size:15px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;text-transform:uppercase;letter-spacing:0.06em;">${digestPeriodLabel}'s Numbers</h3>
              </div>
              <table style="width:100%;border-collapse:collapse;">
                <tr>
                  <td style="width:33%;padding:0 6px 0 0;">
                    <div style="background:linear-gradient(135deg,#70FFE8 0%,#02E6D2 100%);border-radius:10px;padding:16px;text-align:center;">
                      <div style="font-size:28px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;">${bookings}</div>
                      <div style="font-size:11px;font-weight:600;color:#414141;margin-top:4px;font-family:'Poppins',sans-serif;">Bookings Registered</div>
                    </div>
                  </td>
                  <td style="width:33%;padding:0 3px;">
                    <div style="background:linear-gradient(135deg,#FFC3BC 0%,#ffada4 100%);border-radius:10px;padding:16px;text-align:center;">
                      <div style="font-size:28px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;">£${Number(commission).toLocaleString("en-GB", { maximumFractionDigits: 0 })}</div>
                      <div style="font-size:11px;font-weight:600;color:#414141;margin-top:4px;font-family:'Poppins',sans-serif;">Commission Claimed</div>
                    </div>
                  </td>
                  <td style="width:33%;padding:0 0 0 6px;">
                    <div style="background:linear-gradient(135deg,#FFF6ED 0%,#ffe8d0 100%);border-radius:10px;padding:16px;text-align:center;">
                      <div style="font-size:28px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;">${reimbs}</div>
                      <div style="font-size:11px;font-weight:600;color:#414141;margin-top:4px;font-family:'Poppins',sans-serif;">Reimbursements</div>
                    </div>
                  </td>
                </tr>
              </table>
            </div>
          `;
        }

        // ── Agent highlights (tiered margins + first bookings + commission) ─────────
        let highlightsHtml = "";
        if (highlights && digest.includeBookingHighlights) {
          const items: string[] = [];

          // First bookings — most special, shown first
          for (const h of highlights.firstBookings ?? []) {
            items.push(`<tr style="background:#f0fff8;"><td style="padding:10px 14px;font-size:13px;color:#414141;font-family:'Poppins',sans-serif;border-bottom:1px solid #e8f8f0;">🎉 <strong>${h.agentName}</strong> registered their <strong>first ever booking</strong> — welcome to the JLT journey!</td></tr>`);
          }

          // Commission activity in the reporting period
          if ((highlights.commissionClaimed?.agentNames?.length ?? 0) > 0) {
            const names = highlights.commissionClaimed.agentNames.join(", ");
            const total = highlights.commissionClaimed.totalAmount ?? 0;
            const agentCount = Number(highlights.commissionClaimed.agentCount ?? highlights.commissionClaimed.agentNames.length);
            const claimCount = Number(highlights.commissionClaimed.claimCount ?? 0);
            const commissionMessage = agentCount > 3
              ? `<strong>${claimCount.toLocaleString("en-GB")}</strong> commission claims from <strong>${agentCount.toLocaleString("en-GB")}</strong> agents — total: <strong>£${Number(total).toLocaleString("en-GB", { maximumFractionDigits: 0 })}</strong>`
              : `Commission claimed by <strong>${names}</strong> — total: <strong>£${Number(total).toLocaleString("en-GB", { maximumFractionDigits: 0 })}</strong>`;
            items.push(`<tr><td style="padding:10px 14px;font-size:13px;color:#414141;font-family:'Poppins',sans-serif;">🏆 ${commissionMessage}</td></tr>`);
          }

          if (items.length > 0) {
            highlightsHtml = `
              <div style="margin-bottom:28px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;border-bottom:2px solid #FFD700;padding-bottom:6px;">
                  <span style="font-size:18px;">🌟</span>
                  <h3 style="margin:0;font-size:15px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;text-transform:uppercase;letter-spacing:0.06em;">Celebrating Our Agents</h3>
                </div>
                <table style="width:100%;border-collapse:collapse;background:#fffdf0;border:1px solid #ffe88a;border-radius:8px;overflow:hidden;">
                  <tbody>${items.join("")}</tbody>
                </table>
              </div>
            `;
          }
        }

        // ── Preferred Partners section for digest ───────────────────────────
        let preferredPartnersHtml = "";
        try {
          const db2 = await getDb();
          if (db2) {
            const preferredRows = await db2
              .select()
              .from(suppliers)
              .where(and(eq(suppliers.isActive, 1), eq(suppliers.isPreferredPartner, true)))
              .orderBy(asc(suppliers.sortOrder), asc(suppliers.name))
              .limit(3);
            if (preferredRows.length > 0) {
              const partnerCards = preferredRows.map((pp) => `
                <td style="width:${Math.floor(100/preferredRows.length)}%;padding:0 6px;vertical-align:top;">
                  <div style="background:#fffbeb;border:2px solid #fcd34d;border-radius:10px;padding:14px;text-align:center;">
                    ${pp.imageUrl ? `<img src="${pp.imageUrl}" alt="${pp.name}" style="max-height:48px;max-width:100%;object-fit:contain;margin-bottom:8px;" />` : `<div style="font-size:24px;margin-bottom:8px;">⭐</div>`}
                    <p style="margin:0 0 4px;font-size:13px;font-weight:700;color:#92400e;font-family:'Poppins',sans-serif;">${pp.name}</p>
                    ${pp.preferredPartnerNote ? `<p style="margin:0 0 6px;font-size:11px;color:#b45309;font-family:'Poppins',sans-serif;">${pp.preferredPartnerNote}</p>` : pp.commission ? `<p style="margin:0 0 6px;font-size:11px;color:#b45309;font-family:'Poppins',sans-serif;">${pp.commission}</p>` : ""}
                    <a href="${input.origin}/suppliers" style="font-size:11px;font-weight:600;color:#d97706;text-decoration:none;font-family:'Poppins',sans-serif;">View supplier →</a>
                  </div>
                </td>
              `).join("");
              preferredPartnersHtml = `
                <div style="margin-bottom:28px;">
                  <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;border-bottom:2px solid #fcd34d;padding-bottom:6px;">
                    <span style="font-size:18px;">⭐</span>
                    <h3 style="margin:0;font-size:15px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;text-transform:uppercase;letter-spacing:0.06em;">Preferred Partners</h3>
                  </div>
                  <table style="width:100%;border-collapse:collapse;"><tr>${partnerCards}</tr></table>
                  <p style="margin:12px 0 0;text-align:center;">
                    <a href="${input.origin}/suppliers" style="font-size:12px;font-weight:600;color:#d97706;text-decoration:none;font-family:'Poppins',sans-serif;">View all preferred partners in the Supplier Directory →</a>
                  </p>
                </div>
              `;
            }
          }
        } catch (_e) { /* non-fatal */ }

        const digestType = (digest as any).digestType === "monthly" ? "monthly" : "weekly";
        const digestTitle = digestType === "monthly" ? "Monthly Review" : "Weekly Update";
        const periodStart = new Date(digest.weekStarting);
        const periodEnd = (digest as any).periodEnd
          ? new Date((digest as any).periodEnd)
          : new Date(periodStart.getTime() + 7 * 24 * 60 * 60 * 1000);
        const displayEnd = new Date(periodEnd.getTime() - 1);
        const periodLabel = digestType === "monthly"
          ? periodStart.toLocaleDateString("en-GB", { month: "long", year: "numeric" })
          : `${periodStart.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} – ${displayEnd.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
        // Stored legacy intros remain Markdown/plain text. Only an explicitly
        // supplied rich-text intro may be parsed as HTML; an empty override clears it.
        const introText = input.customIntro ?? (digest as any).introText ?? "";
        const introFormat = input.customIntro !== undefined ? input.customIntroFormat ?? "markdown" : "markdown";
        const introHtml = formatCommunityDigestIntro(introText, introFormat);
        const orbitSalesReportHtml = `
          <div style="margin-bottom:28px;background:#eefcff;border:1px solid #70FFE8;border-radius:12px;padding:18px 20px;text-align:center;">
            <h3 style="margin:0 0 8px;font-size:15px;color:#414141;font-family:'Poppins',sans-serif;">📈 View this period's sales update in Orbit</h3>
            <p style="margin:0 0 14px;font-size:13px;color:#555;line-height:1.5;font-family:'Poppins',sans-serif;">Open Travel Updates in Orbit to access the latest weekly or monthly sales report.</p>
            <a href="https://orbit.thejltgroup.co.uk/travel-updates" style="display:inline-block;background:#414141;color:#70FFE8;font-weight:700;font-size:13px;padding:11px 22px;border-radius:50px;text-decoration:none;font-family:'Poppins',sans-serif;">Open Orbit</a>
          </div>`;

        const emailHtml = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>JLT Group ${digestTitle}</title>
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&display=swap" rel="stylesheet" />
</head>
<body style="margin:0;padding:0;background:#f5f5f5;font-family:'Poppins',Arial,sans-serif;">
  <div style="max-width:620px;margin:0 auto;background:#f5f5f5;padding:24px 16px;">

    <!-- Header -->
    <div style="background:linear-gradient(135deg,#414141 0%,#2a2a2a 100%);border-radius:16px 16px 0 0;padding:32px 32px 24px;text-align:center;">
      <div style="display:inline-block;background:#70FFE8;border-radius:8px;padding:6px 16px;margin-bottom:16px;">
        <span style="font-size:12px;font-weight:700;color:#414141;letter-spacing:0.1em;text-transform:uppercase;">JLT Group</span>
      </div>
      <h1 style="margin:0 0 6px;font-size:26px;font-weight:700;color:#ffffff;line-height:1.2;">${digestTitle}</h1>
      <p style="margin:0;font-size:13px;color:#70FFE8;font-weight:500;">${periodLabel}</p>
    </div>

    <!-- Body -->
    <div style="background:#ffffff;border-radius:0 0 16px 16px;padding:28px 32px;">

      ${introHtml ? `
      <!-- Intro message -->
      <div style="background:#FFF6ED;border-left:4px solid #FFC3BC;border-radius:0 8px 8px 0;padding:14px 16px;margin-bottom:28px;">
        <div style="font-size:14px;color:#414141;line-height:1.6;">${introHtml}</div>
      </div>
      ` : ""}

      ${orbitSalesReportHtml}
      ${statsHtml}
      ${highlightsHtml}
      ${preferredPartnersHtml}
      ${eventsHtml}
      ${snapshotHtml}

      <!-- Community Posts -->
      <div style="margin-bottom:28px;">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:16px;border-bottom:2px solid #70FFE8;padding-bottom:6px;">
          <span style="font-size:18px;">🗞️</span>
          <h3 style="margin:0;font-size:15px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;text-transform:uppercase;letter-spacing:0.06em;">From the Community Hub</h3>
        </div>
        ${postsHtml}
      </div>

      <!-- CTA -->
      <div style="text-align:center;margin-top:32px;padding-top:24px;border-top:1px solid #f0f0f0;">
        <a href="${input.origin}/community"
           style="display:inline-block;background:linear-gradient(135deg,#70FFE8 0%,#02E6D2 100%);color:#414141;font-weight:700;font-size:14px;padding:14px 32px;border-radius:50px;text-decoration:none;font-family:'Poppins',sans-serif;">
          Visit the Community Hub
        </a>
        <p style="margin:12px 0 0;font-size:12px;color:#aaa;">
          <a href="${input.origin}/events" style="color:#02E6D2;text-decoration:none;">View Calendar</a>
          &nbsp;·&nbsp;
          <a href="${input.origin}/community" style="color:#02E6D2;text-decoration:none;">Community Hub</a>
        </p>
      </div>

    </div>

    <!-- Footer -->
    <p style="margin:16px 0 0;text-align:center;font-size:11px;color:#aaa;font-family:'Poppins',sans-serif;">
      JLT Group Agent Portal — You're receiving this as an active JLT agent.<br/>
      © ${new Date().getFullYear()} JLT Group. All rights reserved.
    </p>

  </div>
</body>
</html>`;

        // Send in small concurrent batches (max 5 at a time) with a short delay
        // between batches to avoid overwhelming the SMTP server with simultaneous
        // connections, which previously caused silent failures for some recipients.
        const CONCURRENCY = 5;
        let sent = 0;
        const eligibleAgents = input.testToEmail
          ? [{ id: -1, name: "Test recipient", email: input.testToEmail }]
          : agents.filter((a) => !!a.email);
        for (let i = 0; i < eligibleAgents.length; i += CONCURRENCY) {
          const batch = eligibleAgents.slice(i, i + CONCURRENCY);
          const delivery = prepareCommunityDigestDelivery({
            html: emailHtml,
            digestTitle,
            periodLabel,
            customSubject: input.customSubject,
            isTest: Boolean(input.testToEmail),
          });
          const results = await Promise.allSettled(
            batch.map((agent) =>
              sendDirectEmail({
                toEmail: agent.email!,
                toName: agent.name ?? "Agent",
                subject: delivery.subject,
                html: delivery.html,
              })
            )
          );
          sent += results.filter((r) => r.status === "fulfilled").length;
          // Small pause between batches to respect SMTP rate limits
          if (i + CONCURRENCY < eligibleAgents.length) {
            await new Promise((resolve) => setTimeout(resolve, 200));
          }
        }

        if (!input.testToEmail) await markDigestSent(input.digestId, ctx.user.id, sent);
        return { sent, sentCount: sent, isTest: Boolean(input.testToEmail) };
      }),

    // Send test digest to a single email address
    sendTest: adminProcedure
      .input(
        z.object({
          digestId: z.number(),
          origin: z.string().url(),
          toEmail: z.string().email(),
          customSubject: z.string().optional(),
          customIntro: z.string().optional(),
        })
      )
      .mutation(async ({ input }) => {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Test emails are sent through the shared digest sender.",
        });

        /* Retired standalone test renderer. Tests now invoke digest.send with testToEmail,
           ensuring test messages use the exact live weekly/monthly rendering path. */
        /*
        const digest = await getDigest(input.digestId);
        if (!digest) throw new TRPCError({ code: "NOT_FOUND" });

        const includedIds: number[] = Array.isArray(digest.includedPostIds)
          ? (digest.includedPostIds as number[])
          : typeof digest.includedPostIds === "string"
          ? JSON.parse(digest.includedPostIds)
          : [];
        const stats = digest.statsSnapshot
          ? (typeof digest.statsSnapshot === "string" ? JSON.parse(digest.statsSnapshot) : digest.statsSnapshot)
          : null;
        const highlights = digest.bookingHighlightsOverride
          ? (typeof digest.bookingHighlightsOverride === "string" ? JSON.parse(digest.bookingHighlightsOverride) : digest.bookingHighlightsOverride)
          : null;

        const categoryLabel: Record<string, string> = { business_update: "Business Updates", supplier_news_deals: "Supplier News & Deals", news_announcements: "News & Announcements", agent_win: "Agent Wins", jlt_stay_story: "JLT Stay & Story", events: "Events", training_webinars: "Training & Webinars", mindset: "Mindset", first_class_lounge: "First Class Lounge" };
        const categoryEmoji: Record<string, string> = { business_update: "📊", supplier_news_deals: "✈️", news_announcements: "📢", agent_win: "🏆", jlt_stay_story: "🌍", events: "📅", training_webinars: "🎓", mindset: "💡", first_class_lounge: "💎" };
        const categoryColor: Record<string, string> = { business_update: "#02E6D2", supplier_news_deals: "#70FFE8", news_announcements: "#FFC3BC", agent_win: "#FFD700", jlt_stay_story: "#70FFE8", events: "#FFC3BC", training_webinars: "#02E6D2", mindset: "#FFF6ED", first_class_lounge: "#FFD700" };

        const postsByCategory: Record<string, Array<{ id: number; title: string; authorName: string; bodyHtml: string; category: string }>> = {};
        for (const postId of includedIds) {
          const post = await getCommunityPost(postId);
          if (!post || post.isDraft || post.isHidden) continue;
          const cat = post.category ?? "news_announcements";
          if (!postsByCategory[cat]) postsByCategory[cat] = [];
          postsByCategory[cat].push(post as any);
        }

        const snapshotOrder = ["business_update", "news_announcements", "supplier_news_deals", "training_webinars", "agent_win", "jlt_stay_story", "mindset", "first_class_lounge"];
        const snapshotCells = snapshotOrder.filter(cat => postsByCategory[cat]?.length > 0).map(cat => {
          const count = postsByCategory[cat].length;
          const color = categoryColor[cat] ?? "#70FFE8";
          return `<td style="padding:10px 8px;text-align:center;vertical-align:top;"><div style="background:${color}22;border:1px solid ${color};border-radius:8px;padding:10px 8px;"><div style="font-size:20px;">${categoryEmoji[cat] ?? "📌"}</div><div style="font-size:18px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;">${count}</div><div style="font-size:10px;color:#666;font-family:'Poppins',sans-serif;line-height:1.3;">${categoryLabel[cat] ?? cat}</div></div></td>`;
        });
        const snapshotHtml = snapshotCells.length > 0 ? `<div style="margin-bottom:28px;"><div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;border-bottom:2px solid #70FFE8;padding-bottom:6px;"><span style="font-size:18px;">📊</span><h3 style="margin:0;font-size:15px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;text-transform:uppercase;letter-spacing:0.06em;">This Week in the Community</h3></div><table style="width:100%;border-collapse:collapse;"><tr>${snapshotCells.join("")}</tr></table></div>` : "";

        const stripHtml = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        const excerpt = (html: string, len = 160) => { const p = stripHtml(html); return p.length > len ? p.slice(0, len).trimEnd() + "\u2026" : p; };

        const DIGEST_CATEGORY_ORDER2 = ["business_update", "news_announcements", "training_webinars", "supplier_news_deals", "agent_win", "jlt_stay_story", "mindset", "first_class_lounge", "events"];
        const orderedCategories2 = [
          ...DIGEST_CATEGORY_ORDER2.filter(c => postsByCategory[c]?.length > 0),
          ...Object.keys(postsByCategory).filter(c => !DIGEST_CATEGORY_ORDER2.includes(c)),
        ];
        let postsHtml = "";
        for (const cat of orderedCategories2) {
          const catPosts = postsByCategory[cat];
          if (!catPosts?.length) continue;
          const accentColor = categoryColor[cat] ?? "#70FFE8";
          postsHtml += `<div style="margin-bottom:28px;"><div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;border-bottom:2px solid ${accentColor};padding-bottom:6px;"><span style="font-size:18px;">${categoryEmoji[cat] ?? "📌"}</span><h3 style="margin:0;font-size:15px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;text-transform:uppercase;letter-spacing:0.06em;">${categoryLabel[cat] ?? cat}</h3></div>${catPosts.map(p => `<div style="background:#ffffff;border:1px solid #e8e8e8;border-left:4px solid ${accentColor};border-radius:0 8px 8px 0;padding:14px 16px;margin-bottom:10px;"><p style="margin:0 0 4px;font-size:15px;font-weight:600;color:#414141;font-family:'Poppins',sans-serif;">${p.title}</p><p style="margin:0 0 8px;font-size:12px;color:#888;font-family:'Poppins',sans-serif;">By ${p.authorName}</p><p style="margin:0 0 10px;font-size:13px;color:#555;line-height:1.5;font-family:'Poppins',sans-serif;">${excerpt(p.bodyHtml ?? "")}</p><a href="${input.origin}/community?postId=${p.id}" style="font-size:12px;font-weight:600;color:#02E6D2;text-decoration:none;font-family:'Poppins',sans-serif;">Read full post \u2192</a></div>`).join("")}</div>`;
        }
        if (!postsHtml) postsHtml = `<p style="color:#888;font-family:'Poppins',sans-serif;">No community posts this week.</p>`;

        const todayForEvents = new Date();
        const dow = todayForEvents.getDay();
        const daysUntilNextMon = dow === 0 ? 1 : 8 - dow;
        const nextMonday = new Date(todayForEvents);
        nextMonday.setDate(todayForEvents.getDate() + daysUntilNextMon);
        nextMonday.setHours(0, 0, 0, 0);
        const nextSunday = new Date(nextMonday);
        nextSunday.setDate(nextMonday.getDate() + 6);
        nextSunday.setHours(23, 59, 59, 999);
        const allUpcoming = await getUpcomingAgentEvents(14);
        const upcomingEvents = allUpcoming.filter(ev => { const d = new Date(ev.startDate); return d >= nextMonday && d <= nextSunday; });
        let eventsHtml = "";
        if (upcomingEvents.length > 0) {
          const nextWeekLabel = nextMonday.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + " \u2013 " + nextSunday.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
          const eventRows = upcomingEvents.map(ev => { const d = new Date(ev.startDate); return `<tr><td style="padding:10px 12px;border-bottom:1px solid #f0f0f0;"><div style="font-size:13px;font-weight:600;color:#414141;font-family:'Poppins',sans-serif;">${ev.title}</div><div style="font-size:11px;color:#888;margin-top:2px;font-family:'Poppins',sans-serif;">${categoryLabel[ev.eventCategory ?? ""] ?? (ev.eventCategory ?? "Event")}</div></td><td style="padding:10px 12px;border-bottom:1px solid #f0f0f0;text-align:right;white-space:nowrap;"><div style="font-size:12px;font-weight:600;color:#02E6D2;font-family:'Poppins',sans-serif;">${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}</div><div style="font-size:11px;color:#888;font-family:'Poppins',sans-serif;">${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</div></td></tr>`; }).join("");
          eventsHtml = `<div style="margin-bottom:32px;"><div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;border-bottom:2px solid #70FFE8;padding-bottom:6px;"><span style="font-size:18px;">📅</span><h3 style="margin:0;font-size:15px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;text-transform:uppercase;letter-spacing:0.06em;">Coming Up Next Week (${nextWeekLabel})</h3></div><table style="width:100%;border-collapse:collapse;background:#ffffff;border:1px solid #e8e8e8;border-radius:8px;overflow:hidden;"><tbody>${eventRows}</tbody></table><p style="margin:8px 0 0;font-size:12px;color:#888;font-family:'Poppins',sans-serif;"><a href="${input.origin}/events" style="color:#02E6D2;text-decoration:none;">View full calendar \u2192</a></p></div>`;
        }

        let statsHtml = "";
        if (stats) {
          const bookings = stats.bookingsThisWeek ?? stats.bookingsCount ?? 0;
          const commission = stats.totalCommissionClaimed ?? stats.commissionTotal ?? 0;
          const reimbs = stats.reimbursementsCount ?? 0;
          statsHtml = `<div style="margin-bottom:28px;"><div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;border-bottom:2px solid #70FFE8;padding-bottom:6px;"><span style="font-size:18px;">📈</span><h3 style="margin:0;font-size:15px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;text-transform:uppercase;letter-spacing:0.06em;">This Week's Numbers</h3></div><table style="width:100%;border-collapse:collapse;"><tr><td style="width:33%;padding:0 6px 0 0;"><div style="background:linear-gradient(135deg,#70FFE8 0%,#02E6D2 100%);border-radius:10px;padding:16px;text-align:center;"><div style="font-size:28px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;">${bookings}</div><div style="font-size:11px;font-weight:600;color:#414141;margin-top:4px;font-family:'Poppins',sans-serif;">Bookings Registered</div></div></td><td style="width:33%;padding:0 3px;"><div style="background:linear-gradient(135deg,#FFC3BC 0%,#ffada4 100%);border-radius:10px;padding:16px;text-align:center;"><div style="font-size:28px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;">\u00a3${Number(commission).toLocaleString("en-GB", { maximumFractionDigits: 0 })}</div><div style="font-size:11px;font-weight:600;color:#414141;margin-top:4px;font-family:'Poppins',sans-serif;">Commission Claimed</div></div></td><td style="width:33%;padding:0 0 0 6px;"><div style="background:linear-gradient(135deg,#FFF6ED 0%,#ffe8d0 100%);border-radius:10px;padding:16px;text-align:center;"><div style="font-size:28px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;">${reimbs}</div><div style="font-size:11px;font-weight:600;color:#414141;margin-top:4px;font-family:'Poppins',sans-serif;">Reimbursements</div></div></td></tr></table></div>`;
        }

        let highlightsHtml = "";
        if (highlights && digest.includeBookingHighlights) {
          const items: string[] = [];
          for (const h of (highlights as any).firstBookings ?? []) {
            items.push(`<tr style="background:#f0fff8;"><td style="padding:10px 14px;font-size:13px;color:#414141;font-family:'Poppins',sans-serif;border-bottom:1px solid #e8f8f0;">\uD83C\uDF89 <strong>${(h as any).agentName}</strong> registered their <strong>first ever booking</strong> \u2014 welcome to the JLT journey!</td></tr>`);
          }
          const cc = (highlights as any).commissionClaimed;
          if ((cc?.agentNames?.length ?? 0) > 0) {
            items.push(`<tr><td style="padding:10px 14px;font-size:13px;color:#414141;font-family:'Poppins',sans-serif;">\uD83C\uDFC6 Commission paid out to <strong>${cc.agentNames.join(", ")}</strong> \u2014 total: <strong>\u00a3${Number(cc.totalAmount ?? 0).toLocaleString("en-GB", { maximumFractionDigits: 0 })}</strong></td></tr>`);
          }
          if (items.length > 0) {
            highlightsHtml = `<div style="margin-bottom:28px;"><div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;border-bottom:2px solid #FFD700;padding-bottom:6px;"><span style="font-size:18px;">\uD83C\uDF1F</span><h3 style="margin:0;font-size:15px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;text-transform:uppercase;letter-spacing:0.06em;">Celebrating Our Agents</h3></div><table style="width:100%;border-collapse:collapse;background:#fffdf0;border:1px solid #ffe88a;border-radius:8px;overflow:hidden;"><tbody>${items.join("")}</tbody></table></div>`;
          }
        }

        const digestType = (digest as any).digestType === "monthly" ? "monthly" : "weekly";
        const digestTitle = digestType === "monthly" ? "Monthly Review" : "Weekly Update";
        const periodStart = new Date(digest.weekStarting);
        const periodEnd = (digest as any).periodEnd
          ? new Date((digest as any).periodEnd)
          : new Date(periodStart.getTime() + 7 * 24 * 60 * 60 * 1000);
        const displayEnd = new Date(periodEnd.getTime() - 1);
        const weekLabel = new Date(digest.weekStarting).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
        const periodLabel = digestType === "monthly"
          ? periodStart.toLocaleDateString("en-GB", { month: "long", year: "numeric" })
          : `${periodStart.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} – ${displayEnd.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
        const orbitSalesReportHtml = `<div style="margin-bottom:28px;background:#eefcff;border:1px solid #70FFE8;border-radius:12px;padding:18px 20px;text-align:center;"><h3 style="margin:0 0 8px;font-size:15px;color:#414141;font-family:'Poppins',sans-serif;">View this period's sales update in Orbit</h3><p style="margin:0 0 14px;font-size:13px;color:#555;line-height:1.5;font-family:'Poppins',sans-serif;">Open Travel Updates in Orbit to access the latest weekly or monthly sales report.</p><a href="https://orbit.thejltgroup.co.uk/travel-updates" style="display:inline-block;background:#414141;color:#70FFE8;font-weight:700;font-size:13px;padding:11px 22px;border-radius:50px;text-decoration:none;font-family:'Poppins',sans-serif;">Open Orbit</a></div>`;
        const introText = input.customIntro || (digest as any).introText || "";
        const emailHtml = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/><title>JLT Group Weekly Update</title><link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&display=swap" rel="stylesheet"/></head><body style="margin:0;padding:0;background:#f5f5f5;font-family:'Poppins',Arial,sans-serif;"><div style="max-width:620px;margin:0 auto;background:#f5f5f5;padding:24px 16px;"><div style="background:linear-gradient(135deg,#414141 0%,#2a2a2a 100%);border-radius:16px 16px 0 0;padding:32px 32px 24px;text-align:center;"><div style="display:inline-block;background:#70FFE8;border-radius:8px;padding:6px 16px;margin-bottom:16px;"><span style="font-size:12px;font-weight:700;color:#414141;letter-spacing:0.1em;text-transform:uppercase;">JLT Group</span></div><h1 style="margin:0 0 6px;font-size:26px;font-weight:700;color:#ffffff;line-height:1.2;">Weekly Update</h1><p style="margin:0;font-size:13px;color:#70FFE8;font-weight:500;">Week of ${weekLabel}</p></div><div style="background:#ffffff;border-radius:0 0 16px 16px;padding:28px 32px;">${introText ? `<div style="background:#FFF6ED;border-left:4px solid #FFC3BC;border-radius:0 8px 8px 0;padding:14px 16px;margin-bottom:28px;"><p style="margin:0;font-size:14px;color:#414141;line-height:1.6;">${introText}</p></div>` : ""}${statsHtml}${highlightsHtml}${eventsHtml}${snapshotHtml}<div style="margin-bottom:28px;"><div style="display:flex;align-items:center;gap:8px;margin-bottom:16px;border-bottom:2px solid #70FFE8;padding-bottom:6px;"><span style="font-size:18px;">\uD83D\uDDDE\uFE0F</span><h3 style="margin:0;font-size:15px;font-weight:700;color:#414141;font-family:'Poppins',sans-serif;text-transform:uppercase;letter-spacing:0.06em;">From the Community Hub</h3></div>${postsHtml}</div><div style="text-align:center;margin-top:32px;padding-top:24px;border-top:1px solid #f0f0f0;"><a href="${input.origin}/community" style="display:inline-block;background:linear-gradient(135deg,#70FFE8 0%,#02E6D2 100%);color:#414141;font-weight:700;font-size:14px;padding:14px 32px;border-radius:50px;text-decoration:none;font-family:'Poppins',sans-serif;">Visit the Community Hub</a><p style="margin:12px 0 0;font-size:12px;color:#aaa;"><a href="${input.origin}/events" style="color:#02E6D2;text-decoration:none;">View Calendar</a> \u00b7 <a href="${input.origin}/community" style="color:#02E6D2;text-decoration:none;">Community Hub</a></p></div></div><p style="margin:16px 0 0;text-align:center;font-size:11px;color:#aaa;font-family:'Poppins',sans-serif;">JLT Group Agent Portal \u2014 You're receiving this as an active JLT agent.<br/>\u00a9 ${new Date().getFullYear()} JLT Group. All rights reserved.</p></div></body></html>`;

        await sendDirectEmail({
          toEmail: input.toEmail,
          toName: input.toEmail,
          subject: `[TEST] ${input.customSubject || `JLT Group ${digestTitle} — ${periodLabel}`}`,
          html: emailHtml
            .replace("<title>JLT Group Weekly Update</title>", `<title>JLT Group ${digestTitle}</title>`)
            .replace(">Weekly Update</h1>", `>${digestTitle}</h1>`)
            .replace(`>Week of ${weekLabel}</p>`, `>${periodLabel}</p>`)
            .replace('padding:28px 32px;">', `padding:28px 32px;">${orbitSalesReportHtml}`),
        });
        return { sent: true };
        */
      }),

    // Get booking highlights for digest preview
    bookingHighlights: adminProcedure
      .input(z.object({ weekStart: z.date(), weekEnd: z.date() }))
      .query(async ({ input }) => {
        return getBookingHighlights(input.weekStart, input.weekEnd);
      }),
  }),
});
