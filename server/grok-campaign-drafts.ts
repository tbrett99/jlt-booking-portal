import { TRPCError } from "@trpc/server";
import { parse } from "cookie";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { COOKIE_NAME } from "../shared/const";
import { getDb } from "./db";
import type { TrpcContext } from "./_core/context";
import { READ_ONLY_PORTAL_EMAIL, isReadOnlyPortalAccount } from "./read-only-identity";

// These are the existing campaign/editor fields, never provider or delivery state.
const editableFields = {
  name: z.string().min(1).max(255),
  subject: z.string().min(1).max(500),
  bodyHtml: z.string(),
  bodyText: z.string().optional(),
  audienceType: z.enum(["prospect", "agent"]),
  segmentFilters: z.string().optional(),
  templateId: z.number().int().positive().optional(),
};
const createInput = z.object({ ...editableFields, bodyHtml: z.string().min(1) }).strict();
const updateInput = z.object(editableFields).partial().extend({
  id: z.number().int().positive(),
  templateId: z.number().int().positive().nullable().optional(),
}).strict();
const filtersInput = z.object({
  stages: z.array(z.string()),
  tags: z.array(z.string()),
  membershipTiers: z.array(z.string()),
  trainingStages: z.array(z.string()),
  agentStatus: z.array(z.string()),
  stageLogic: z.enum(["any", "all"]),
  hasActiveMandate: z.boolean().nullable(),
  discoveryCallUrl: z.string().url().refine(value => new URL(value).protocol === "https:"),
}).partial().strict();

type CreateInput = z.infer<typeof createInput>;
type UpdateInput = z.infer<typeof updateInput>;
type Writer = { execute(query: SQL): Promise<any> };

const denied = (): never => {
  throw new TRPCError({ code: "FORBIDDEN", message: "Only your own unattempted email drafts can be saved." });
};
const unavailable = (): never => {
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The email draft could not be saved. Please retry." });
};

/** Preserve the editor's raw HTML and JSON strings, but reject malformed metadata. */
function validateMetadata(value: string | undefined): void {
  if (value === undefined) return;
  try {
    filtersInput.parse(JSON.parse(value));
  } catch {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid campaign segment filters." });
  }
}

/** tRPC's existing parser strips unknown keys. Check bot-only raw writes first,
 * allowing the existing UI's form fields but not delivery/author/provider fields. */
export function assertGrokCampaignDraftInput(raw: unknown, updating: boolean): void {
  const allowed = new Set([
    ...Object.keys(editableFields),
    "stages", "stageLogic", "membershipTiers", "trainingStages", "agentTags",
    "agentStatus", "hasActiveMandate", "discoveryCallUrl",
    ...(updating ? ["id"] : []),
  ]);
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      Object.keys(raw).some(key => !allowed.has(key))) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Only email draft content fields may be saved." });
  }
}

async function ownSession(ctx: TrpcContext): Promise<string> {
  const actor = ctx.user as (NonNullable<TrpcContext["user"]> & {
    impersonatedBy?: unknown; supportImpersonation?: unknown;
  }) | null;
  if (!actor || !Number.isSafeInteger(actor.id) || actor.id <= 0 ||
      !isReadOnlyPortalAccount(actor) || actor.role !== "super_admin" ||
      actor.isActive !== true || actor.portalStatus !== "active" ||
      actor.impersonatedBy !== undefined || actor.supportImpersonation !== undefined) denied();
  const { sdk } = await import("./_core/sdk");
  const session = await sdk.verifySession(parse(ctx.req.headers.cookie ?? "")[COOKIE_NAME]);
  if (!session || session.openId !== actor!.openId ||
      session.impersonatedBy !== undefined || session.supportImpersonation !== undefined) denied();
  return session!.openId;
}

async function rows(writer: Writer, query: SQL): Promise<any[]> {
  const result = await writer.execute(query);
  if (!Array.isArray(result) || !Array.isArray(result[0])) unavailable();
  return result[0];
}

// Repeated in the actual write predicate as well as the locked fresh read.
const authority = (id: number, openId: string) => sql`
  u.id = ${id} AND u.openId = ${openId}
  AND LOWER(TRIM(u.email)) = ${READ_ONLY_PORTAL_EMAIL}
  AND u.role = 'super_admin' AND u.isActive = 1 AND u.portalStatus = 'active'
  AND (u.suspensionReason IS NULL OR LOWER(TRIM(u.suspensionReason)) NOT LIKE 'merged_into:%')
  AND NOT EXISTS (SELECT 1 FROM agent_record_merges m WHERE m.sourceUserId = u.id)`;
const unsentDraft = (id: number, actorId: number) => sql`
  c.id = ${id} AND c.createdById = ${actorId} AND c.status = 'draft'
  AND c.sentAt IS NULL AND c.sentById IS NULL AND c.sentByName IS NULL
  AND c.totalRecipients = 0
  AND NOT EXISTS (SELECT 1 FROM email_sends s WHERE s.campaignId = c.id)`;

async function save(ctx: TrpcContext, input: CreateInput | UpdateInput, updating: boolean) {
  const openId = await ownSession(ctx);
  validateMetadata(input.segmentFilters);
  const db = await getDb();
  if (!db) unavailable();
  const actorId = ctx.user!.id;
  try {
    return await db!.transaction(async tx => {
      // A current locking read, not getUserById's earlier/nontransactional snapshot.
      const [actor] = await rows(tx, sql`
        SELECT u.id, u.openId, u.email, u.role, u.isActive, u.portalStatus, u.suspensionReason
        FROM users u WHERE u.id = ${actorId} FOR UPDATE`);
      if (!actor || actor.id !== actorId || actor.openId !== openId ||
          !isReadOnlyPortalAccount(actor) || actor.role !== "super_admin" ||
          ![true, 1].includes(actor.isActive) || actor.portalStatus !== "active" ||
          (typeof actor.suspensionReason === "string" && actor.suspensionReason.trim().toLowerCase().startsWith("merged_into:"))) denied();
      const [eligible] = await rows(tx, sql`SELECT u.id FROM users u WHERE ${authority(actorId, openId)} FOR UPDATE`);
      if (!eligible) denied();

      if (!updating) {
        const data = input as CreateInput;
        const result = await tx.execute(sql`
          INSERT INTO email_campaigns
            (name, subject, bodyHtml, bodyText, audienceType, segmentFilters, templateId, status, createdById)
          SELECT ${data.name}, ${data.subject}, ${data.bodyHtml}, ${data.bodyText ?? null},
            ${data.audienceType}, ${data.segmentFilters ?? null}, ${data.templateId ?? null}, 'draft', u.id
          FROM users u WHERE ${authority(actorId, openId)}`);
        const header = result[0];
        if (header?.affectedRows !== 1 || !Number.isSafeInteger(header.insertId) || header.insertId <= 0) unavailable();
        return { id: header.insertId as number };
      }

      const { id, ...data } = input as UpdateInput;
      // Serialize against concurrent campaign state/content writes. The final SQL
      // still checks the send ledger, including queued and failed attempts.
      const [campaign] = await rows(tx, sql`SELECT c.id FROM email_campaigns c WHERE c.id = ${id} FOR UPDATE`);
      if (!campaign) denied();
      const [draft] = await rows(tx, sql`SELECT c.id FROM email_campaigns c WHERE ${unsentDraft(id, actorId)} FOR UPDATE`);
      if (!draft) denied();
      const assignments = Object.entries(data)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => sql`${sql.identifier(key)} = ${value}`);
      if (!assignments.length) return { success: true as const };
      const result = await tx.execute(sql`
        UPDATE email_campaigns AS c SET ${sql.join(assignments, sql`, `)}
        WHERE ${unsentDraft(id, actorId)}
          AND EXISTS (SELECT 1 FROM users u WHERE ${authority(actorId, openId)})`);
      // mysql2 reports matched rows, including an identical-content save.
      if (result[0]?.affectedRows !== 1) denied();
      return { success: true as const };
    });
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    unavailable();
  }
}

export async function createGrokCampaignDraft(ctx: TrpcContext, raw: unknown) {
  const parsed = createInput.safeParse(raw);
  if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid email draft content." });
  return await save(ctx, parsed.data, false) as { id: number };
}

export async function updateGrokCampaignDraft(ctx: TrpcContext, raw: unknown) {
  const parsed = updateInput.safeParse(raw);
  if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid email draft content." });
  return await save(ctx, parsed.data, true) as { success: true };
}
