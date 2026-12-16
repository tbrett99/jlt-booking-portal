/**
 * Supplier Directory tRPC router
 * Handles supplier CRUD, stage-based credential access, and agent stage management.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure, adminProcedure } from "./_core/trpc";
import {
  suppliers,
  agentSupplierStages,
  supplierAttachments,
  supplierLoginRequests,
  agentCrmProfiles,
} from "../drizzle/schema";
import { eq, like, or, and, asc, desc, sql } from "drizzle-orm";
import { getBusinessStaffAuthority, type BusinessStaffActor } from "./business-staff-access";
import {
  normalizeSupplierTravelTypes, parseSupplierTags,
  SUPPLIER_TAG_MAX_LENGTH, SUPPLIER_TRAVEL_TYPES_MAX_LENGTH,
} from "../shared/supplier-taxonomy";

// A filter is one literal tag, never a list or a SQL LIKE pattern.
const travelTypeFilterInput = z.string().trim().min(1).max(SUPPLIER_TAG_MAX_LENGTH)
  .refine(value => !/[;\u0000-\u001f\u007f]/.test(value), "Choose one travel type.");
const travelTypesInput = z.string().max(SUPPLIER_TRAVEL_TYPES_MAX_LENGTH)
  .refine(value => !/[\u0000-\u001f\u007f]/.test(value), "Travel types must be plain labels.")
  .refine(value => parseSupplierTags(value).every(tag => tag.length <= SUPPLIER_TAG_MAX_LENGTH), "Travel type labels are too long.")
  .nullable().transform(value => normalizeSupplierTravelTypes(value)).optional();

// Positive projection: staff resource reads never select stored credentials or
// personal-login configuration. Null/private slots retain the familiar UI DTO.
const businessStaffSupplierFields = {
  id: suppliers.id,
  name: suppliers.name,
  description: suppliers.description,
  shortDescription: suppliers.shortDescription,
  publicWebsite: suppliers.publicWebsite,
  tradeWebsite: suppliers.tradeWebsite,
  additionalWebsite: suppliers.additionalWebsite,
  agencyId: sql<string | null>`NULL`,
  loginUsername: sql<string | null>`NULL`,
  loginPassword: sql<string | null>`NULL`,
  // Directory-wide published commission policy, never owner-specific finances.
  commission: suppliers.commission,
  facebookUrl: suppliers.facebookUrl,
  instagramUrl: suppliers.instagramUrl,
  mediaAssetsUrl: suppliers.mediaAssetsUrl,
  accountManager: suppliers.accountManager,
  phone: suppliers.phone,
  email: suppliers.email,
  outOfHoursContactName: suppliers.outOfHoursContactName,
  outOfHoursPhone: suppliers.outOfHoursPhone,
  outOfHoursEmail: suppliers.outOfHoursEmail,
  outOfHoursNotes: suppliers.outOfHoursNotes,
  generalNotes: suppliers.generalNotes,
  video1: suppliers.video1,
  video2: suppliers.video2,
  video3: suppliers.video3,
  video4: suppliers.video4,
  video5: suppliers.video5,
  categories: suppliers.categories,
  locations: suppliers.locations,
  travelTypes: suppliers.travelTypes,
  imageUrl: suppliers.imageUrl,
  adminUsername: sql<string | null>`NULL`,
  adminPassword: sql<string | null>`NULL`,
  adminNotes: sql<string | null>`NULL`,
  credentialStage: sql<number>`3`, // safe display constant, not a stage entitlement
  isActive: suppliers.isActive,
  sortOrder: suppliers.sortOrder,
  usp: suppliers.usp,
  priceTier: suppliers.priceTier,
  notSuitableFor: suppliers.notSuitableFor,
  preferredContact: suppliers.preferredContact,
  aiSummary: suppliers.aiSummary,
  idealClient: suppliers.idealClient,
  bookingTips: suppliers.bookingTips,
  aiEnrichedAt: suppliers.aiEnrichedAt,
  requiresLoginRequest: sql<boolean>`false`,
  loginRequestNotes: sql<string | null>`NULL`,
  isPreferredPartner: suppliers.isPreferredPartner,
  preferredPartnerNote: suppliers.preferredPartnerNote,
  createdAt: suppliers.createdAt,
  updatedAt: suppliers.updatedAt,
};

async function supplierResourceAccess(user: BusinessStaffActor) {
  const isAdmin = user.role === "admin" || user.role === "super_admin";
  const authority = await getBusinessStaffAuthority(user);
  if (authority.managed) {
    if (!authority.active || !authority.membership?.permissions.resourceAccess) {
      throw new TRPCError({ code: "FORBIDDEN", message: "This business staff permission is not available." });
    }
    // Never read either the staff's legacy stage or the owner's stage.
    return { isAdmin: false, resourceOnly: true, agentStage: 0 };
  }
  return { isAdmin, resourceOnly: false, agentStage: isAdmin ? 3 : await getAgentStage(user.id) };
}

// ─── Helper: get agent's current stage ───────────────────────────────────────
async function getAgentStage(userId: number): Promise<number> {
  const { getDb } = await import("./db");
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
  const rows = await db
    .select({ stage: agentSupplierStages.stage })
    .from(agentSupplierStages)
    .where(eq(agentSupplierStages.userId, userId))
    .limit(1);
  return rows[0]?.stage ?? 1;
}

// ─── Helper: strip credentials based on stage ────────────────────────────────
function applyStageFilter(
  supplier: typeof suppliers.$inferSelect,
  agentStage: number,
  isAdmin: boolean,
  resourceOnly = false
) {
  if (isAdmin && !resourceOnly) return supplier; // admins see everything
  const canSeeCredentials = !resourceOnly && agentStage >= supplier.credentialStage;
  return {
    ...supplier,
    loginUsername: canSeeCredentials ? supplier.loginUsername : null,
    loginPassword: canSeeCredentials ? supplier.loginPassword : null,
    agencyId: canSeeCredentials ? supplier.agencyId : null,
    // tradeWebsite is always visible (it's a public URL, not a credential)
    adminUsername: null,  // agents never see admin credentials
    adminPassword: null,
    adminNotes: null,
  };
}

export const suppliersRouter = router({
  // ── List suppliers (with search/filter) ────────────────────────────────────
  list: protectedProcedure
    .input(
      z.object({
        search: z.string().optional(),
        category: z.string().optional(),
        location: z.string().optional(),
        travelType: travelTypeFilterInput.optional(),
        preferredOnly: z.boolean().optional(),
        page: z.number().int().min(1).default(1),
        pageSize: z.number().int().min(1).max(100).default(24),
      })
    )
    .query(async ({ ctx, input }) => {
      const { isAdmin, agentStage, resourceOnly } = await supplierResourceAccess(ctx.user);

      const conditions = [eq(suppliers.isActive, 1)];

      if (input.search) {
        const term = `%${input.search}%`;
        conditions.push(
          or(
            like(suppliers.name, term),
            like(suppliers.description, term),
            like(suppliers.categories, term),
            like(suppliers.accountManager, term)
          )!
        );
      }

      if (input.category) {
        conditions.push(like(suppliers.categories, `%${input.category}%`));
      }

      if (input.location) {
        conditions.push(like(suppliers.locations, `%${input.location}%`));
      }

      if (input.travelType) {
        // New travelTypes writes are canonical semicolon tokens. Binary LOCATE
        // matches a whole literal token; %, _ and backslashes are not wildcards.
        conditions.push(sql`LOCATE(CAST(CONCAT(';', ${input.travelType}, ';') AS BINARY), CAST(CONCAT(';', COALESCE(${suppliers.travelTypes}, ''), ';') AS BINARY)) > 0`);
      }

      if (input.preferredOnly) {
        conditions.push(eq(suppliers.isPreferredPartner, true));
      }

      const offset = (input.page - 1) * input.pageSize;

        const { getDb } = await import("./db");
      const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      const [rows, countResult] = await Promise.all([
        (resourceOnly ? db.select(businessStaffSupplierFields) : db.select())
          .from(suppliers)
          .where(and(...conditions))
          .orderBy(asc(suppliers.sortOrder), asc(suppliers.name))
          .limit(input.pageSize)
          .offset(offset),
        db
          .select({ count: sql<number>`COUNT(*)` })
          .from(suppliers)
          .where(and(...conditions)),
      ]);

      const total = Number(countResult[0]?.count ?? 0);

      return {
        suppliers: rows.map((s: typeof suppliers.$inferSelect) => applyStageFilter(s, agentStage, isAdmin, resourceOnly)),
        total,
        page: input.page,
        pageSize: input.pageSize,
        totalPages: Math.ceil(total / input.pageSize),
        agentStage,
      };
    }),

  // ── List preferred partners (for dashboard widget + directory section) ────────
  preferredPartners: protectedProcedure
    .query(async ({ ctx }) => {
      const { isAdmin, agentStage, resourceOnly } = await supplierResourceAccess(ctx.user);
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const rows = await (resourceOnly ? db.select(businessStaffSupplierFields) : db.select())
        .from(suppliers)
        .where(and(eq(suppliers.isActive, 1), eq(suppliers.isPreferredPartner, true)))
        .orderBy(asc(suppliers.sortOrder), asc(suppliers.name));
      return rows.map((s: typeof suppliers.$inferSelect) => applyStageFilter(s, agentStage, isAdmin, resourceOnly));
    }),

  // ── Get single supplier ─────────────────────────────────────────────────────
  get: protectedProcedure
    .input(z.object({ id: z.number().int() }))
    .query(async ({ ctx, input }) => {
      const { isAdmin, agentStage, resourceOnly } = await supplierResourceAccess(ctx.user);

      const { getDb } = await import("./db");
      const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const rows = await (resourceOnly ? db.select(businessStaffSupplierFields) : db.select())
        .from(suppliers)
        .where(and(eq(suppliers.id, input.id), eq(suppliers.isActive, 1)))
        .limit(1);

      if (!rows[0]) throw new TRPCError({ code: "NOT_FOUND" });
      return applyStageFilter(rows[0], agentStage, isAdmin, resourceOnly);
    }),

  // ── Get all unique categories ───────────────────────────────────────────────
  categories: protectedProcedure.query(async () => {
    const { getDb } = await import("./db");
    const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const rows = await db
      .select({ categories: suppliers.categories })
      .from(suppliers)
      .where(eq(suppliers.isActive, 1));

    const cats = new Set<string>();
    for (const row of rows) {
      if (row.categories) {
        row.categories.split(";").forEach((c: string) => {
          const t = c.trim();
          if (t) cats.add(t);
        });
      }
    }
    return Array.from(cats).sort();
  }),

  // ── Get all unique locations ────────────────────────────────────────────────
  locations: protectedProcedure.query(async () => {
    const { getDb } = await import("./db");
    const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const rows = await db
      .select({ locations: suppliers.locations })
      .from(suppliers)
      .where(eq(suppliers.isActive, 1));

    const locs = new Set<string>();
    for (const row of rows) {
      if (row.locations) {
        row.locations.split(";").forEach((l: string) => {
          const t = l.trim();
          if (t) locs.add(t);
        });
      }
    }
    return Array.from(locs).sort();
  }),

  // ── Optional editorial travel-type facet (active suppliers only) ────────────
  travelTypes: protectedProcedure.query(async ({ ctx }) => {
    await supplierResourceAccess(ctx.user);
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const rows = await db
      .selectDistinct({ travelTypes: suppliers.travelTypes })
      .from(suppliers)
      .where(eq(suppliers.isActive, 1));
    return Array.from(new Set(rows.flatMap(row => parseSupplierTags(row.travelTypes)))).sort();
  }),

  // ── Get all suppliers for dropdown (name + id only) ─────────────────────────
  dropdown: protectedProcedure.query(async () => {
    const { getDb } = await import("./db");
    const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    return db
      .select({
        id: suppliers.id,
        name: suppliers.name,
        categories: suppliers.categories,
        imageUrl: suppliers.imageUrl,
      })
      .from(suppliers)
      .where(eq(suppliers.isActive, 1))
      .orderBy(asc(suppliers.name));
  }),

  // ── Admin: Create supplier ──────────────────────────────────────────────────
  create: adminProcedure
    .input(
      z.object({
        name: z.string().min(1),
        description: z.string().optional(),
        shortDescription: z.string().optional(),
        publicWebsite: z.string().optional(),
        tradeWebsite: z.string().optional(),
        additionalWebsite: z.string().optional(),
        agencyId: z.string().optional(),
        loginUsername: z.string().optional(),
        loginPassword: z.string().optional(),
        commission: z.string().optional(),
        facebookUrl: z.string().optional(),
        instagramUrl: z.string().optional(),
        mediaAssetsUrl: z.string().optional(),
        accountManager: z.string().optional(),
        phone: z.string().optional(),
        email: z.string().optional(),
        outOfHoursContactName: z.string().max(255).nullable().optional(),
        outOfHoursPhone: z.string().max(500).nullable().optional(),
        outOfHoursEmail: z.string().max(320).nullable().optional(),
        outOfHoursNotes: z.string().max(2000).nullable().optional(),
        generalNotes: z.string().optional(),
        video1: z.string().optional(),
        video2: z.string().optional(),
        video3: z.string().optional(),
        video4: z.string().optional(),
        video5: z.string().optional(),
        categories: z.string().optional(),
        locations: z.string().optional(),
        travelTypes: travelTypesInput,
        imageUrl: z.string().optional(),
        adminUsername: z.string().optional(),
        adminPassword: z.string().optional(),
        adminNotes: z.string().optional(),
        credentialStage: z.number().int().min(1).max(3).default(2),
        isPreferredPartner: z.boolean().optional(),
        preferredPartnerNote: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const [result] = await db.insert(suppliers).values({
        ...input,
        isActive: 1,
        sortOrder: 0,
      });
      return { id: (result as any).insertId };
    }),

  // ── Admin: Update supplier ──────────────────────────────────────────────────
  update: adminProcedure
    .input(
      z.object({
        id: z.number().int(),
        name: z.string().min(1).optional(),
        description: z.string().optional(),
        shortDescription: z.string().optional(),
        publicWebsite: z.string().optional(),
        tradeWebsite: z.string().optional(),
        additionalWebsite: z.string().optional(),
        agencyId: z.string().optional(),
        loginUsername: z.string().optional(),
        loginPassword: z.string().optional(),
        commission: z.string().optional(),
        facebookUrl: z.string().optional(),
        instagramUrl: z.string().optional(),
        mediaAssetsUrl: z.string().optional(),
        accountManager: z.string().optional(),
        phone: z.string().optional(),
        email: z.string().optional(),
        outOfHoursContactName: z.string().max(255).nullable().optional(),
        outOfHoursPhone: z.string().max(500).nullable().optional(),
        outOfHoursEmail: z.string().max(320).nullable().optional(),
        outOfHoursNotes: z.string().max(2000).nullable().optional(),
        generalNotes: z.string().optional(),
        video1: z.string().optional(),
        video2: z.string().optional(),
        video3: z.string().optional(),
        video4: z.string().optional(),
        video5: z.string().optional(),
        categories: z.string().optional(),
        locations: z.string().optional(),
        travelTypes: travelTypesInput,
        imageUrl: z.string().optional(),
        adminUsername: z.string().optional(),
        adminPassword: z.string().optional(),
        adminNotes: z.string().optional(),
        credentialStage: z.number().int().min(1).max(3).optional(),
        isActive: z.number().int().min(0).max(1).optional(),
        requiresLoginRequest: z.boolean().optional(),
        loginRequestNotes: z.string().optional(),
        isPreferredPartner: z.boolean().optional(),
        preferredPartnerNote: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const { id, ...data } = input;
      await db.update(suppliers).set(data).where(eq(suppliers.id, id));
      return { ok: true };
    }),

  // ── Agent: Request a personal supplier login ────────────────────────────────
  requestLogin: protectedProcedure
    .input(z.object({ supplierId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const { sendDirectEmail } = await import("./email");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      const [supplier] = await db.select().from(suppliers).where(eq(suppliers.id, input.supplierId)).limit(1);
      if (!supplier) throw new TRPCError({ code: "NOT_FOUND", message: "Supplier not found" });
      if (!supplier.requiresLoginRequest) throw new TRPCError({ code: "BAD_REQUEST", message: "This supplier does not require a login request" });

      // Check for existing pending request
      const existingRows = await db.select().from(supplierLoginRequests)
        .where(and(
          eq(supplierLoginRequests.userId, ctx.user.id),
          eq(supplierLoginRequests.supplierId, input.supplierId),
          eq(supplierLoginRequests.status, "pending")
        )).limit(1);
      if (existingRows.length > 0) return { ok: true, alreadyRequested: true };

      const [profile] = await db.select().from(agentCrmProfiles).where(eq(agentCrmProfiles.userId, ctx.user.id)).limit(1);

      const agentName = ctx.user.name ?? "Unknown";
      const agentEmail = ctx.user.email ?? "Unknown";
      const jltEmail = profile?.jltEmail ?? profile?.jltEmailPreference ?? "Not set";
      const businessEmail = profile?.businessEmail ?? "Not set";
      const mobile = profile?.mobile ?? "Not set";
      const businessName = profile?.businessName ?? "Not set";
      const city = profile?.city ?? "Not set";
      const ukRegion = profile?.ukRegion ?? "Not set";
      const location = [city, ukRegion].filter(v => v !== "Not set").join(", ") || "Not set";
      const agentId = profile?.uniqueAgentId ?? `User ID ${ctx.user.id}`;

      await db.insert(supplierLoginRequests).values({
        userId: ctx.user.id,
        supplierId: input.supplierId,
        status: "pending",
      });

      const supplierNotes = supplier.loginRequestNotes
        ? `<p><strong>Supplier notes:</strong> ${supplier.loginRequestNotes}</p>`
        : "";

      const emailHtml = `<!DOCTYPE html><html><body style="font-family:'Poppins',Arial,sans-serif;background:#FFF6ED;margin:0;padding:32px 0;">
<div style="max-width:600px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 16px rgba(0,0,0,0.07);">
  <div style="background:#70FFE8;padding:24px 40px;"><h2 style="margin:0;color:#1a1a1a;font-size:18px;">Supplier Login Request</h2></div>
  <div style="padding:32px 40px;color:#414141;font-size:15px;line-height:1.7;">
    <p>An agent has requested a personal login for <strong>${supplier.name}</strong>.</p>
    <table style="width:100%;border-collapse:collapse;margin:16px 0;">
      <tr><td style="padding:8px 12px;background:#f9f9f9;font-weight:600;width:40%;">Agent</td><td style="padding:8px 12px;">${agentName} (${agentId})</td></tr>
      <tr><td style="padding:8px 12px;background:#f0f0f0;font-weight:600;">Portal Email</td><td style="padding:8px 12px;">${agentEmail}</td></tr>
      <tr><td style="padding:8px 12px;background:#f9f9f9;font-weight:600;">JLT Email</td><td style="padding:8px 12px;">${jltEmail}</td></tr>
      <tr><td style="padding:8px 12px;background:#f0f0f0;font-weight:600;">Business Email</td><td style="padding:8px 12px;">${businessEmail}</td></tr>
      <tr><td style="padding:8px 12px;background:#f9f9f9;font-weight:600;">Mobile</td><td style="padding:8px 12px;">${mobile}</td></tr>
      <tr><td style="padding:8px 12px;background:#f0f0f0;font-weight:600;">Business Name</td><td style="padding:8px 12px;">${businessName}</td></tr>
      <tr><td style="padding:8px 12px;background:#f9f9f9;font-weight:600;">Location</td><td style="padding:8px 12px;">${location}</td></tr>
    </table>
    ${supplierNotes}
    <p style="margin-top:24px;">Please set up the agent's login with <strong>${supplier.name}</strong> and then toggle on their supplier access in the CRM.</p>
  </div>
  <div style="padding:16px 40px;background:#FFF6ED;font-size:12px;color:#888;text-align:center;">&copy; ${new Date().getFullYear()} JLT Group</div>
</div></body></html>`;

      await sendDirectEmail({
        toEmail: "support@thejltgroup.co.uk",
        toName: "JLT Support",
        subject: `Supplier Login Request: ${supplier.name} \u2014 ${agentName}`,
        html: emailHtml,
      });

      const confirmHtml = `<!DOCTYPE html><html><body style="font-family:'Poppins',Arial,sans-serif;background:#FFF6ED;margin:0;padding:32px 0;">
<div style="max-width:600px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 16px rgba(0,0,0,0.07);">
  <div style="background:#70FFE8;padding:24px 40px;"><h2 style="margin:0;color:#1a1a1a;font-size:18px;">Login Request Received</h2></div>
  <div style="padding:32px 40px;color:#414141;font-size:15px;line-height:1.7;">
    <p>Hi ${agentName},</p>
    <p>We've received your request for a personal login with <strong>${supplier.name}</strong>. Our team will get this set up for you and you'll be notified once it's ready.</p>
    <p>If you have any questions in the meantime, please contact <a href="mailto:support@thejltgroup.co.uk">support@thejltgroup.co.uk</a>.</p>
    <p>The JLT Group Team</p>
  </div>
  <div style="padding:16px 40px;background:#FFF6ED;font-size:12px;color:#888;text-align:center;">&copy; ${new Date().getFullYear()} JLT Group</div>
</div></body></html>`;

      await sendDirectEmail({
        toEmail: agentEmail,
        toName: agentName,
        subject: `Your login request for ${supplier.name} has been received`,
        html: confirmHtml,
        userId: ctx.user.id,
        triggerKey: "supplier_login_request_confirmation",
      } as any);

      return { ok: true, alreadyRequested: false };
    }),

  // ── Agent: Get my login requests (to show pending state) ────────────────────
  getMyLoginRequests: protectedProcedure.query(async ({ ctx }) => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    const rows = await db.select().from(supplierLoginRequests)
      .where(eq(supplierLoginRequests.userId, ctx.user.id));
    return rows;
  }),

  // ── Admin: Delete supplier (soft delete) ────────────────────────────────────
  delete: adminProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db
        .update(suppliers)
        .set({ isActive: 0 })
        .where(eq(suppliers.id, input.id));
      return { ok: true };
    }),

  // ── Get agent's supplier stage ──────────────────────────────────────────────
  getAgentStage: protectedProcedure
    .input(z.object({ userId: z.number().int() }))
    .query(async ({ ctx, input }) => {
      // Agents can only query their own stage; admins can query any
      if (ctx.user.role !== "admin" && ctx.user.id !== input.userId) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      const stage = await getAgentStage(input.userId);
      return { stage };
    }),

  // ── Admin: Set agent's supplier stage ──────────────────────────────────────
  setAgentStage: adminProcedure
    .input(
      z.object({
        userId: z.number().int(),
        stage: z.number().int().min(1).max(3),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      // Upsert: delete existing then insert
      await db
        .delete(agentSupplierStages)
        .where(eq(agentSupplierStages.userId, input.userId));
      await db.insert(agentSupplierStages).values({
        userId: input.userId,
        stage: input.stage,
        unlockedById: ctx.user.id,
      });
      return { ok: true };
    }),

  // ── Admin: Get stage for a specific agent ──────────────────────────────────────────
  getAgentStageFor: adminProcedure
    .input(z.object({ userId: z.number().int() }))
    .query(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const rows = await db
        .select({ stage: agentSupplierStages.stage })
        .from(agentSupplierStages)
        .where(eq(agentSupplierStages.userId, input.userId))
        .limit(1);
      return { stage: rows[0]?.stage ?? 1 };
    }),

  // ── Admin: Get all agents with their stages ───────────────────────────────────────────────
  allAgentStages: adminProcedure.query(async () => {
    const { getDb } = await import("./db");
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
    return db
      .select()
      .from(agentSupplierStages)
      .orderBy(desc(agentSupplierStages.unlockedAt));
  }),

  // ── AI: Scrape website and auto-fill supplier fields ──────────────────────────────────────
  scrapeWebsite: adminProcedure
    .input(z.object({ url: z.string().url() }))
    .mutation(async ({ input }) => {
      const { invokeLLM } = await import("./_core/llm");
      // Fetch the website content
      let pageText = "";
      let ogTitle = "";
      let ogDescription = "";
      try {
        const resp = await fetch(input.url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-GB,en;q=0.9",
          },
          signal: AbortSignal.timeout(20000),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const html = await resp.text();
        // Extract OG/meta tags first for better quality data
        const ogTitleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
          || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i)
          || html.match(/<title[^>]*>([^<]+)<\/title>/i);
        ogTitle = ogTitleMatch?.[1]?.trim() ?? "";
        const ogDescMatch = html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)
          || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:description["']/i)
          || html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)
          || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);
        ogDescription = ogDescMatch?.[1]?.trim() ?? "";
        // Strip HTML tags to get readable body text
        pageText = html
          .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
          .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
          .replace(/<nav[^>]*>[\s\S]*?<\/nav>/gi, "")
          .replace(/<footer[^>]*>[\s\S]*?<\/footer>/gi, "")
          .replace(/<header[^>]*>[\s\S]*?<\/header>/gi, "")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s{3,}/g, " ")
          .trim()
          .slice(0, 10000);
      } catch (e) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Could not fetch website: ${e}` });
      }

      const result = await invokeLLM({
        messages: [
          {
            role: "system",
            content: `You are a travel industry data extraction assistant. Extract structured information about a travel supplier from their website. Return ONLY valid JSON with these fields (use null for unknown fields):
{
  "name": string (company/brand name — use the OG title if helpful),
  "description": string (2-4 sentences, plain text, no HTML — describe what they offer),
  "shortDescription": string (1 concise sentence),
  "categories": string (semicolon-separated from: Accommodation, Adventure, Airlines, Cruises, DMCs, Family, Groups, Honeymoon, Hotels, Luxury, Safari, Ski, Tours, Transfers, Weddings),
  "locations": string (semicolon-separated countries/regions they operate in),
  "commission": string (commission rate if mentioned, e.g. "10%" or "NETT", or null),
  "priceTier": string (one of: budget, mid-range, luxury, ultra-luxury),
  "usp": string (2-3 key selling points as bullet points starting with •),
  "notSuitableFor": string (what this supplier is NOT good for, or null)
}`,
          },
          {
            role: "user",
            content: `Website URL: ${input.url}\n${ogTitle ? `Page title: ${ogTitle}\n` : ""}${ogDescription ? `Meta description: ${ogDescription}\n` : ""}\nWebsite content:\n${pageText}`,
          },
        ],
        response_format: { type: "json_object" },
      });

      try {
        const content = ((result.choices[0]?.message?.content as string) ?? "{}");
        return JSON.parse(content);
      } catch {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Failed to parse AI response" });
      }
    }),

  // ── AI: Analyse training video and extract supplier info ──────────────────────────────────
  analyseVideo: adminProcedure
    .input(z.object({ videoUrl: z.string(), supplierId: z.number().int().optional() }))
    .mutation(async ({ input }) => {
      const { execFile } = await import("child_process");
      const { promisify } = await import("util");
      const execFileAsync = promisify(execFile);

      // Normalise Loom URL: extract share/embed URL from HTML snippets
      let videoUrl = input.videoUrl.trim();
      const loomMatch = videoUrl.match(/src=["'](https:\/\/www\.loom\.com\/embed\/[^"'?]+)/i)
        || videoUrl.match(/(https:\/\/www\.loom\.com\/share\/[a-zA-Z0-9]+)/i)
        || videoUrl.match(/(https:\/\/www\.loom\.com\/embed\/[a-zA-Z0-9]+)/i);
      if (loomMatch) videoUrl = loomMatch[1];
      // Convert embed URLs to share URLs for better compatibility
      videoUrl = videoUrl.replace("loom.com/embed/", "loom.com/share/");

      const prompt = `This is a travel industry training video about a supplier. Extract the following information and return ONLY valid JSON:
{
  "supplierName": string (the name of the travel supplier being presented),
  "description": string (2-4 sentences about what this supplier offers — destinations, product types, target clients),
  "categories": string (semicolon-separated travel categories from: Accommodation, Adventure, Airlines, Cruises, DMCs, Family, Groups, Honeymoon, Hotels, Luxury, Safari, Ski, Tours, Transfers, Weddings),
  "locations": string (semicolon-separated destinations/countries/regions they operate in),
  "usp": string (2-3 genuine key selling points as bullet points starting with •),
  "priceTier": string (one of: budget, mid-range, luxury, ultra-luxury),
  "notSuitableFor": string (specific scenarios this supplier is NOT ideal for),
  "bookingTips": string (2-3 practical bullet points starting with • that an agent should know when booking),
  "keyProducts": string (main products/packages/itineraries mentioned in the video)
}`;

      try {
        const { stdout } = await execFileAsync(
          "manus-analyze-video",
          [videoUrl, prompt],
          { timeout: 120000 } // 2 min timeout
        );
        // Extract JSON from the output
        const jsonMatch = stdout.match(/\{[\s\S]*\}/);
        if (!jsonMatch) throw new Error("No JSON found in video analysis output");
        return JSON.parse(jsonMatch[0]);
      } catch (e: any) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Video analysis failed: ${e?.message ?? e}. Make sure the Loom URL is a valid share link (e.g. https://www.loom.com/share/abc123).`,
        });
      }
    }),

  // ── AI: Enrich a single supplier using existing data ──────────────────────────────────────
  enrichSupplier: adminProcedure
    .input(z.object({ supplierId: z.number().int() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const { invokeLLM } = await import("./_core/llm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      const [supplier] = await db.select().from(suppliers).where(eq(suppliers.id, input.supplierId)).limit(1);
      if (!supplier) throw new TRPCError({ code: "NOT_FOUND", message: "Supplier not found" });

      const context = [
        `Name: ${supplier.name}`,
        supplier.shortDescription ? `Short description: ${supplier.shortDescription}` : "",
        supplier.description ? `Description: ${supplier.description.replace(/<[^>]+>/g, " ").slice(0, 2000)}` : "",
        supplier.categories ? `Categories: ${supplier.categories}` : "",
        supplier.locations ? `Locations/destinations: ${supplier.locations}` : "",
        supplier.commission ? `Commission: ${supplier.commission}` : "",
        supplier.generalNotes ? `Internal notes: ${supplier.generalNotes.slice(0, 800)}` : "",
      ].filter(Boolean).join("\n");

      const result = await invokeLLM({
        messages: [
          {
            role: "system",
            content: `You are an expert travel industry consultant helping travel agents understand suppliers. Based on the supplier information provided, generate enrichment data written from the agent's perspective. Return ONLY valid JSON with these exact fields:
{
  "usp": string (2-3 specific bullet points starting with • of what genuinely makes this supplier stand out — be concrete, not generic),
  "priceTier": string (one of exactly: budget, mid-range, luxury, ultra-luxury — infer from name/description/commission),
  "notSuitableFor": string (specific scenarios this supplier is NOT ideal for, e.g. "Last-minute bookings, solo travellers on a budget, clients needing flexible cancellation"),
  "aiSummary": string (2-3 sentences written for an agent — start with 'Use this supplier when...' or 'Best for...' — mention destinations, specialisms, and what type of client will love them),
  "idealClient": string (comma-separated client types this supplier is perfect for, e.g. "Honeymooners, luxury couples, anniversary travellers, high-net-worth clients"),
  "bookingTips": string (2-3 practical bullet points starting with • that an agent should know when booking this supplier — e.g. booking lead time, how to contact, any gotchas, exclusive rates, trade portal tips)
}`,
          },
          { role: "user", content: context },
        ],
        response_format: { type: "json_object" },
      });

      try {
        const content = ((result.choices[0]?.message?.content as string) ?? "{}");
        const enriched = JSON.parse(content);
        await db.update(suppliers)
          .set({
            usp: enriched.usp ?? supplier.usp,
            priceTier: enriched.priceTier ?? supplier.priceTier,
            notSuitableFor: enriched.notSuitableFor ?? supplier.notSuitableFor,
            aiSummary: enriched.aiSummary ?? supplier.aiSummary,
            idealClient: enriched.idealClient ?? (supplier as any).idealClient,
            bookingTips: enriched.bookingTips ?? (supplier as any).bookingTips,
            aiEnrichedAt: new Date(),
          })
          .where(eq(suppliers.id, input.supplierId));
        return { ok: true, ...enriched };
      } catch {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Failed to parse AI response" });
      }
    }),

  // ── AI: Batch enrich all suppliers ────────────────────────────────────────────────────────
  enrichAllSuppliers: adminProcedure
    .input(z.object({ onlyUnenriched: z.boolean().default(true) }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      const allSuppliers = await db
        .select()
        .from(suppliers)
        .where(
          input.onlyUnenriched
            ? sql`${suppliers.aiEnrichedAt} IS NULL`
            : sql`1=1`
        );

      // Process in background — return immediately with count
      const count = allSuppliers.length;
      // Fire and forget enrichment
      (async () => {
        const { invokeLLM } = await import("./_core/llm");
        for (const supplier of allSuppliers) {
          try {
            const context = [
              `Name: ${supplier.name}`,
              supplier.shortDescription ? `Short description: ${supplier.shortDescription}` : "",
              supplier.description ? `Description: ${supplier.description.replace(/<[^>]+>/g, " ").slice(0, 2000)}` : "",
              supplier.categories ? `Categories: ${supplier.categories}` : "",
              supplier.locations ? `Locations/destinations: ${supplier.locations}` : "",
              supplier.commission ? `Commission: ${supplier.commission}` : "",
              supplier.generalNotes ? `Internal notes: ${supplier.generalNotes.slice(0, 800)}` : "",
            ].filter(Boolean).join("\n");

            const result = await invokeLLM({
              messages: [
                {
                  role: "system",
                  content: `You are an expert travel industry consultant helping travel agents understand suppliers. Based on the supplier information provided, generate enrichment data written from the agent's perspective. Return ONLY valid JSON with these exact fields:
{"usp":string (2-3 specific bullet points starting with • of what genuinely makes this supplier stand out),"priceTier":string (one of exactly: budget, mid-range, luxury, ultra-luxury),"notSuitableFor":string (specific scenarios this supplier is NOT ideal for),"aiSummary":string (2-3 sentences for an agent — start with 'Use this supplier when...' or 'Best for...' — mention destinations, specialisms, client types),"idealClient":string (comma-separated client types this supplier is perfect for),"bookingTips":string (2-3 practical bullet points starting with • that an agent should know when booking)}`,
                },
                { role: "user", content: context },
              ],
              response_format: { type: "json_object" },
            });
            const enriched = JSON.parse(((result.choices[0]?.message?.content as string) ?? "{}"));
            await db.update(suppliers)
              .set({
                usp: enriched.usp ?? null,
                priceTier: enriched.priceTier ?? null,
                notSuitableFor: enriched.notSuitableFor ?? null,
                aiSummary: enriched.aiSummary ?? null,
                idealClient: enriched.idealClient ?? null,
                bookingTips: enriched.bookingTips ?? null,
                aiEnrichedAt: new Date(),
              })
              .where(eq(suppliers.id, supplier.id));
            // Small delay to avoid rate limiting
            await new Promise(r => setTimeout(r, 300));
          } catch { /* skip on error */ }
        }
      })();

      return { ok: true, count, message: `Started enriching ${count} suppliers in the background` };
    }),

  // ── AI: Smart search (LLM query understanding + filtered results) ─────────────────────────
  aiSearch: protectedProcedure
    .input(z.object({
      query: z.string().min(1).max(500),
      limit: z.number().min(1).max(20).default(8),
    }))
    .query(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const { invokeLLM } = await import("./_core/llm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      // Step 1: LLM extracts structured intent from the query
      let intentResult: Awaited<ReturnType<typeof invokeLLM>>;
      try {
        intentResult = await invokeLLM({
          messages: [
            {
              role: "system",
              content: `You are a travel supplier search assistant. Extract search intent from a travel agent's query. Return ONLY valid JSON:
{
  "destinations": string[] (countries/regions mentioned or implied),
  "tripTypes": string[] (e.g. honeymoon, family, adventure, luxury, group, cruise, safari, ski, beach, city break),
  "clientType": string (couples/family/solo/group/corporate or null),
  "priceTier": string (budget/mid-range/luxury/ultra-luxury or null),
  "keywords": string[] (other important keywords for matching),
  "searchSummary": string (1 sentence describing what the agent is looking for)
}`,
            },
            { role: "user", content: input.query },
          ],
          response_format: { type: "json_object" },
        });
      } catch (llmErr: any) {
        console.error("[aiSearch] LLM intent extraction failed:", llmErr?.message);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "AI search is temporarily unavailable. Please try the keyword search instead, or contact support if this persists.",
        });
      }

      let intent: { destinations?: string[]; tripTypes?: string[]; clientType?: string; priceTier?: string; keywords?: string[]; searchSummary?: string } = {};
      try {
        intent = JSON.parse((intentResult.choices[0]?.message?.content as string) ?? "{}");
      } catch { /* use empty intent */ }

      // Step 2: Fetch all active suppliers
      const agentStage = await getAgentStage(ctx.user.id);
      const isAdmin = ctx.user.role === "admin" || ctx.user.role === "super_admin";
      const allSuppliers = await db
        .select()
        .from(suppliers)
        .where(eq(suppliers.isActive, 1))
        .orderBy(asc(suppliers.sortOrder), asc(suppliers.name));

      // Step 3: LLM ranks and filters the suppliers based on intent
      const supplierSummaries = allSuppliers.map(s => ({
        id: s.id,
        name: s.name,
        categories: s.categories ?? "",
        locations: s.locations ?? "",
        priceTier: s.priceTier ?? "",
        aiSummary: s.aiSummary ?? "",
        usp: s.usp ?? "",
        description: (s.description ?? "").replace(/<[^>]+>/g, " ").slice(0, 200),
      }));

      let rankResult: Awaited<ReturnType<typeof invokeLLM>>;
      try {
        rankResult = await invokeLLM({
          messages: [
            {
              role: "system",
              content: `You are a travel supplier matching expert. Given a search intent and a list of suppliers, return the IDs of the best matching suppliers in order of relevance. Return ONLY valid JSON:
{
  "matches": [
    { "id": number, "relevanceScore": number (0-100), "reason": string (1 sentence why this supplier matches) }
  ]
}
Return at most ${input.limit} matches. Only include suppliers that are genuinely relevant.`,
            },
            {
              role: "user",
              content: `Search intent: ${JSON.stringify(intent)}\n\nAvailable suppliers:\n${JSON.stringify(supplierSummaries)}`,
            },
          ],
          response_format: { type: "json_object" },
        });
      } catch (llmErr: any) {
        console.error("[aiSearch] LLM ranking failed:", llmErr?.message);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "AI search is temporarily unavailable. Please try the keyword search instead, or contact support if this persists.",
        });
      }

      let matches: { id: number; relevanceScore: number; reason: string }[] = [];
      try {
        const ranked = JSON.parse((rankResult.choices[0]?.message?.content as string) ?? "{}");
        matches = ranked.matches ?? [];
      } catch { /* return empty */ }

      // Step 4: Fetch full supplier data for matched IDs
      const matchedIds = matches.map(m => m.id);
      const matchedSuppliers = allSuppliers
        .filter(s => matchedIds.includes(s.id))
        .map(s => applyStageFilter(s, agentStage, isAdmin));

      // Merge relevance data
      const results = matches
        .map(m => {
          const supplier = matchedSuppliers.find(s => s.id === m.id);
          if (!supplier) return null;
          return { ...supplier, relevanceScore: m.relevanceScore, matchReason: m.reason };
        })
        .filter(Boolean);

      return {
        results,
        searchSummary: intent.searchSummary ?? input.query,
        totalFound: results.length,
      };
    }),

  // ── AI: Chat assistant for supplier recommendations ───────────────────────────────────────
  // ── Admin: Upload supplier logo (multipart, compress to WebP, store in S3) ─────────────────
  uploadLogo: adminProcedure
    .input(z.object({
      supplierId: z.number().int(),
      fileBase64: z.string(), // base64-encoded image
      mimeType: z.string(),   // e.g. image/png
      fileName: z.string(),
    }))
    .mutation(async ({ input, ctx }) => {
      const { storagePut } = await import("./storage");
      const sharp = (await import("sharp")).default;

      // Decode base64
      const buffer = Buffer.from(input.fileBase64, "base64");

      // Compress: resize to max 400x400, convert to WebP at quality 80
      const compressed = await sharp(buffer)
        .resize(400, 400, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();

      const key = `supplier-logos/${input.supplierId}-logo-${Date.now()}.webp`;
      const { url } = await storagePut(key, compressed, "image/webp");

      // Update the supplier's imageUrl
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.update(suppliers).set({ imageUrl: url }).where(eq(suppliers.id, input.supplierId));

      return { url };
    }),

  // ── Admin: Upload supplier attachment (PDF, brochure, etc.) ──────────────────────────────
  uploadAttachment: adminProcedure
    .input(z.object({
      supplierId: z.number().int(),
      fileBase64: z.string(),
      mimeType: z.string(),
      fileName: z.string(),
      fileSize: z.number().int().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const { storagePut } = await import("./storage");
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      const buffer = Buffer.from(input.fileBase64, "base64");
      const safeName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const key = `supplier-attachments/${input.supplierId}/${Date.now()}-${safeName}`;
      const { url } = await storagePut(key, buffer, input.mimeType);

      const [result] = await db.insert(supplierAttachments).values({
        supplierId: input.supplierId,
        fileName: input.fileName,
        fileUrl: url,
        fileKey: key,
        fileSize: input.fileSize ?? buffer.length,
        uploadedById: ctx.user.id,
      });

      return { id: (result as any).insertId, url, fileName: input.fileName };
    }),

  // ── List attachments for a supplier ──────────────────────────────────────────────────────
  listAttachments: protectedProcedure
    .input(z.object({ supplierId: z.number().int() }))
    .query(async ({ ctx, input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const isAdmin = ctx.user.role === "admin" || ctx.user.role === "super_admin";
      const [supplier] = await db
        .select({ id: suppliers.id, isActive: suppliers.isActive })
        .from(suppliers)
        .where(eq(suppliers.id, input.supplierId))
        .limit(1);

      if (!supplier || (!isAdmin && supplier.isActive !== 1)) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Supplier not found" });
      }

      const attachments = await db
        .select({
          id: supplierAttachments.id,
          fileName: supplierAttachments.fileName,
          fileUrl: supplierAttachments.fileUrl,
          fileKey: isAdmin ? supplierAttachments.fileKey : sql<string | null>`NULL`,
          fileSize: supplierAttachments.fileSize,
          uploadedAt: supplierAttachments.uploadedAt,
          uploadedById: isAdmin ? supplierAttachments.uploadedById : sql<number | null>`NULL`,
        })
        .from(supplierAttachments)
        .where(eq(supplierAttachments.supplierId, input.supplierId))
        .orderBy(desc(supplierAttachments.uploadedAt));

      // The document link and user-friendly metadata are deliberately shared with
      // agents. Storage keys and uploader identities remain staff-only.
      return attachments.map((attachment) => ({
        ...attachment,
        fileKey: isAdmin ? attachment.fileKey : null,
        uploadedById: isAdmin ? attachment.uploadedById : null,
      }));
    }),

  // ── Admin: Delete attachment ──────────────────────────────────────────────────────────────
  deleteAttachment: adminProcedure
    .input(z.object({ id: z.number().int() }))
    .mutation(async ({ input }) => {
      const { getDb } = await import("./db");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      // Get the record first so we can delete from S3 if needed
      const [att] = await db.select().from(supplierAttachments).where(eq(supplierAttachments.id, input.id)).limit(1);
      if (!att) throw new TRPCError({ code: "NOT_FOUND" });
      await db.delete(supplierAttachments).where(eq(supplierAttachments.id, input.id));
      return { ok: true };
    }),

  aiChat: protectedProcedure
    .input(z.object({
      messages: z.array(z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string(),
      })),
      supplierId: z.number().int().optional(), // if chatting about a specific supplier
    }))
    .mutation(async ({ input, ctx }) => {
      const { getDb } = await import("./db");
      const { invokeLLM } = await import("./_core/llm");
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      const agentStage = await getAgentStage(ctx.user.id);
      const isAdmin = ctx.user.role === "admin" || ctx.user.role === "super_admin";

      // If chatting about a specific supplier, include their full data
      let supplierContext = "";
      if (input.supplierId) {
        const [s] = await db.select().from(suppliers).where(eq(suppliers.id, input.supplierId)).limit(1);
        if (s) {
          const filtered = applyStageFilter(s, agentStage, isAdmin);
          supplierContext = `\n\nYou are answering questions about this specific supplier:\n${JSON.stringify({
            name: filtered.name,
            description: (filtered.description ?? "").replace(/<[^>]+>/g, " "),
            categories: filtered.categories,
            locations: filtered.locations,
            commission: filtered.commission,
            usp: filtered.usp,
            priceTier: filtered.priceTier,
            notSuitableFor: filtered.notSuitableFor,
            generalNotes: filtered.generalNotes,
          })}`;
        }
      } else {
        // General chat — include all supplier summaries for context
        const allSuppliers = await db.select().from(suppliers).where(eq(suppliers.isActive, 1));
        supplierContext = `\n\nYou have access to ${allSuppliers.length} suppliers in the JLT Group supplier directory. Here are summaries:\n` +
          allSuppliers.map(s => `- ${s.name} (${s.categories ?? ""}) | ${s.locations ?? ""} | ${s.priceTier ?? ""} | ${s.aiSummary ?? s.shortDescription ?? ""}`).join("\n").slice(0, 6000);
      }

      let result: Awaited<ReturnType<typeof invokeLLM>>;
      try {
        result = await invokeLLM({
          messages: [
            {
              role: "system",
              content: `You are a knowledgeable travel industry assistant for JLT Group travel agents. Help agents find the right suppliers for their client enquiries. Be concise, practical, and specific. When recommending suppliers, explain why they're a good fit.${supplierContext}`,
            },
            ...input.messages,
          ],
        });
      } catch (llmErr: any) {
        console.error("[supplierChat] invokeLLM failed:", llmErr?.message);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "AI assistant is temporarily unavailable. Please try again later or contact support if this persists.",
        });
      }

      return {
        reply: result.choices[0]?.message?.content ?? "Sorry, I couldn't generate a response.",
      };
    }),
});
