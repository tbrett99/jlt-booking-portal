import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { parse } from "cookie";
import sanitizeHtml from "sanitize-html";
import { agentRecordMerges, communityPosts, users, type User } from "../drizzle/schema";
import { COOKIE_NAME } from "../shared/const";
import { getDb } from "./db";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import { AGENT_WRITABLE_CATEGORIES, type createCommunityPost, type updateCommunityPost } from "./community-db";
import type { TrpcContext } from "./_core/context";

type Actor = Pick<User, "id" | "openId" | "email">;
type ContentUpdate = Omit<Parameters<typeof updateCommunityPost>[1], "loomUrl"> & { loomUrl?: string | null };
type ContentCreate = Omit<Parameters<typeof createCommunityPost>[0], "authorId" | "authorName">;

async function ownSession(ctx: TrpcContext): Promise<Actor> {
  const actor = ctx.user as (User & { impersonatedBy?: unknown; supportImpersonation?: unknown }) | null;
  if (!actor || !isReadOnlyPortalAccount(actor) || !Number.isSafeInteger(actor.id) || actor.id <= 0
    || !actor.openId || actor.impersonatedBy !== undefined || actor.supportImpersonation !== undefined) {
    throw new TRPCError({ code: "FORBIDDEN" });
  }
  const { sdk } = await import("./_core/sdk");
  const session = await sdk.verifySession(parse(ctx.req.headers.cookie ?? "")[COOKIE_NAME]);
  if (!session || session.openId !== actor.openId || session.impersonatedBy !== undefined || session.supportImpersonation !== undefined) {
    throw new TRPCError({ code: "FORBIDDEN" });
  }
  return actor;
}

function isHostedUrl(value: string): boolean {
    try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/** Newly authorized bot content is rendered as HTML in the ordinary feed.
 * Keep editor formatting, but no active elements, handlers, styles or iframes. */
export function sanitizeCommunityBotContent<T extends {
  bodyHtml?: string;
  loomUrl?: string | null;
  imageUrls?: string[];
  attachmentUrls?: { url: string }[];
}>(data: T): T {
  const hostedUrls = [data.loomUrl, ...(data.imageUrls ?? []), ...(data.attachmentUrls ?? []).map(file => file.url)];
  if (hostedUrls.some(url => url != null && !isHostedUrl(url))) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Community links must use HTTP or HTTPS." });
  }
  if (data.bodyHtml === undefined) return data;
  return {
    ...data,
    bodyHtml: sanitizeHtml(data.bodyHtml, {
      allowedTags: ["p", "br", "div", "strong", "b", "em", "i", "u", "s", "del", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "code", "hr", "a", "img", "sup", "sub"],
      allowedAttributes: { a: ["href", "title", "target", "rel"], img: ["src", "alt", "title"], ol: ["start"], li: ["value"] },
      allowedSchemes: ["http", "https"],
      allowProtocolRelative: false,
      transformTags: {
        a: (_tag, attributes) => {
          const { href, ...rest } = attributes;
          return { tagName: "a", attribs: { ...rest, ...(href && isHostedUrl(href) ? { href } : {}), rel: "noopener noreferrer" } };
        },
        img: (_tag, attributes) => {
          const { src, ...rest } = attributes;
          return { tagName: "img", attribs: { ...rest, ...(src && isHostedUrl(src) ? { src } : {}) } };
        },
      },
    }),
  };
}

/** This exception is only for the existing exact account, never a synthetic actor
 * or a session's stale name/role. Missing storage or merge history fails closed. */
async function getCommunityContentBot(actor: Actor, db: any): Promise<User> {
  if (!isReadOnlyPortalAccount(actor)) throw new TRPCError({ code: "FORBIDDEN" });
  if (!Number.isSafeInteger(actor.id) || actor.id <= 0 || !actor.openId) {
    throw new TRPCError({ code: "FORBIDDEN" });
  }
  const [bot] = await db.select().from(users).where(and(eq(users.id, actor.id), eq(users.openId, actor.openId))).limit(1).for("update");
  if (!bot || !isReadOnlyPortalAccount(bot) || bot.isActive !== true || bot.portalStatus !== "active"
    || !["super_admin", "admin", "agent"].includes(bot.role)
    || (typeof bot.suspensionReason === "string" && bot.suspensionReason.trim().toLowerCase().startsWith("merged_into:"))) {
    throw new TRPCError({ code: "FORBIDDEN" });
  }
  const merges = await db.select({ id: agentRecordMerges.id }).from(agentRecordMerges)
    .where(eq(agentRecordMerges.sourceUserId, bot.id)).limit(1).for("update");
  if (merges.length) throw new TRPCError({ code: "FORBIDDEN" });
  return bot;
}

/** Ordinary draft/publish insertion and existing JSON serialization, with fresh
 * author identity and role/category authorization held stable through commit. */
export async function createCommunityBotContent(ctx: TrpcContext, input: ContentCreate): Promise<number> {
  const actor = await ownSession(ctx);
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  return db.transaction(async (tx: any) => {
    const bot = await getCommunityContentBot(actor, tx);
    const isAdmin = bot.role === "admin" || bot.role === "super_admin";
    if ((!isAdmin && !(AGENT_WRITABLE_CATEGORIES as readonly string[]).includes(input.category))
      || input.isPinned || input.requiresConfirmation) {
      throw new TRPCError({ code: "FORBIDDEN" });
    }
    const data = sanitizeCommunityBotContent(input);
    const [result] = await tx.insert(communityPosts).values({
      ...data,
      authorId: bot.id,
      authorName: bot.name ?? "Agent",
      imageUrls: data.imageUrls ? JSON.stringify(data.imageUrls) : null,
      attachmentUrls: data.attachmentUrls ? JSON.stringify(data.attachmentUrls) : null,
      isPinned: false,
      requiresConfirmation: false,
    });
    if (!Number.isSafeInteger(result?.insertId) || result.insertId <= 0) {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    }
    return result.insertId as number;
  });
}

/** Keep the user, ownership and staff-controlled flags stable until commit.
 * Default false switches from the composer are ignored, not written: a bot
 * cannot unpin/unhide/remove a staff confirmation requirement either. */
export async function updateOwnCommunityContent(ctx: TrpcContext, postId: number, data: ContentUpdate) {
  const actor = await ownSession(ctx);
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  await db.transaction(async (tx: any) => {
    const bot = await getCommunityContentBot(actor, tx);
    const [post] = await tx.select().from(communityPosts).where(eq(communityPosts.id, postId)).limit(1).for("update");
    if (!post) throw new TRPCError({ code: "NOT_FOUND" });
    if (post.authorId !== bot.id) throw new TRPCError({ code: "FORBIDDEN" });
    const { isPinned, isHidden, requiresConfirmation, ...content } = data;
    if (isPinned || isHidden || requiresConfirmation) throw new TRPCError({ code: "FORBIDDEN" });
    const safeContent = sanitizeCommunityBotContent(content);
    // Match the existing persistence helper's JSON handling without an unlocked
    // second getDb()/UPDATE that would escape this ownership check.
    const updateData: any = { ...safeContent };
    if (safeContent.imageUrls !== undefined) updateData.imageUrls = JSON.stringify(safeContent.imageUrls);
    if (safeContent.attachmentUrls !== undefined) updateData.attachmentUrls = JSON.stringify(safeContent.attachmentUrls);
    if (Object.keys(updateData).length) {
      await tx.update(communityPosts).set(updateData).where(and(eq(communityPosts.id, postId), eq(communityPosts.authorId, bot.id)));
    }
  });
}
