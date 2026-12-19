import { TRPCError } from "@trpc/server";
import {
  academyActionSubmissionsInput,
  type AcademyActionSubmission,
  type AcademyActionSubmissionsInput,
  type AcademyActionSubmissionsOutput,
} from "../shared/academy-action-submissions";
import {
  isMissingAcademyCampaignTable,
  type CampaignSql,
} from "./academy-campaigns";
import { isReadOnlyPortalAccount } from "./read-only-identity";

/** Only server-authenticated account facts belong here, never procedure input.
 * Session markers, when available, must be forwarded by the authentication gate.
 * The ordinary SDK user does not carry cookie/session impersonation metadata.
 */
export type AcademyActionSubmissionsActor = {
  id: number;
  openId: string;
  role: string;
  isActive: boolean;
  portalStatus: string;
  mustChangePassword: boolean;
  email?: string | null;
  impersonatedBy?: unknown;
  supportImpersonation?: unknown;
  supportParentSession?: unknown;
};
type AccountRow = {
  id: number;
  openId: string;
  role: string;
  isActive: unknown;
  portalStatus: string;
  mustChangePassword: unknown;
  email: string | null;
};
type SubmissionRow = {
  assignmentId: number;
  assignmentStatus: AcademyActionSubmission["assignment"]["status"];
  submittedAt: string;
  completedAt: string | null;
  completionNote: string | null;
  evidenceUrl: string | null;
  evidenceFileUrl: string | null;
  evidenceFileName: string | null;
  reviewerFeedback: string | null;
  planId: number;
  planTitle: string;
  planInstructions: string;
  planStatus: AcademyActionSubmission["plan"]["status"];
  agentId: number;
  agentName: string | null;
  campaignId: number | null;
  campaignTitle: string | null;
  campaignStatus:
    | NonNullable<AcademyActionSubmission["campaign"]>["status"]
    | null;
};
const forbidden = (): never => {
  throw new TRPCError({
    code: "FORBIDDEN",
    message: "Active human full admin access required.",
  });
};
const isFullAdminRole = (role: string) =>
  role === "admin" || role === "super_admin";
function assertContextAdmin(
  actor: AcademyActionSubmissionsActor | null | undefined
): asserts actor is AcademyActionSubmissionsActor {
  if (
    !actor ||
    !Number.isSafeInteger(actor.id) ||
    actor.id <= 0 ||
    typeof actor.openId !== "string" ||
    !actor.openId ||
    !isFullAdminRole(actor.role) ||
    actor.isActive !== true ||
    actor.portalStatus !== "active" ||
    actor.mustChangePassword !== false ||
    isReadOnlyPortalAccount(actor) ||
    actor.impersonatedBy !== undefined ||
    actor.supportImpersonation !== undefined ||
    actor.supportParentSession !== undefined
  )
    forbidden();
}
async function requireCurrentAdmin(
  pool: CampaignSql,
  actor: AcademyActionSubmissionsActor
): Promise<void> {
  assertContextAdmin(actor);
  const [result] = await pool.execute(
    "SELECT id, openId, role, isActive, portalStatus, mustChangePassword, email FROM users WHERE id = ? LIMIT 1",
    [actor.id]
  );
  const account = (result as AccountRow[])[0];
  if (
    !account ||
    Number(account.id) !== actor.id ||
    account.openId !== actor.openId ||
    !isFullAdminRole(account.role) ||
    ![true, 1, "1"].includes(account.isActive as boolean | number | string) ||
    account.portalStatus !== "active" ||
    ![false, 0, "0"].includes(
      account.mustChangePassword as boolean | number | string
    ) ||
    isReadOnlyPortalAccount(account)
  )
    forbidden();
}

const projection = `a.id AS assignmentId, a.status AS assignmentStatus,
  DATE_FORMAT(a.submittedAt, '%Y-%m-%dT%H:%i:%s.000Z') AS submittedAt,
  DATE_FORMAT(a.completedAt, '%Y-%m-%dT%H:%i:%s.000Z') AS completedAt,
  a.completionNote, a.evidenceUrl, a.evidenceFileUrl, a.evidenceFileName, a.reviewerFeedback,
  p.id AS planId, p.title AS planTitle, p.instructions AS planInstructions, p.status AS planStatus,
  u.id AS agentId, u.name AS agentName`;

/** Read-only, all-agents submission history; never invokes a provider or writes.
 * UTC timestamp strings are formatted in SQL to avoid mysql2 local Date decoding.
 * Actor authority is fetched before and after reads, including fallback/error paths.
 */
export async function getAcademyActionSubmissions(
  pool: CampaignSql,
  actor: AcademyActionSubmissionsActor | null | undefined,
  input: AcademyActionSubmissionsInput
): Promise<AcademyActionSubmissionsOutput> {
  assertContextAdmin(actor);
  const parsed = academyActionSubmissionsInput.safeParse(input);
  if (!parsed.success)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Invalid action submissions filters or cursor.",
    });
  const { query, campaignId, status, cursor, limit } = parsed.data;
  const conditions = ["a.submittedAt IS NOT NULL"];
  const values: (string | number)[] = [];
  // A non-backslash escape avoids dependence on NO_BACKSLASH_ESCAPES SQL mode.
  const search = query?.trim();
  if (search) {
    const pattern = `%${search.replace(/[!%_]/g, "!$&")}%`;
    conditions.push("(u.name LIKE ? ESCAPE '!' OR p.title LIKE ? ESCAPE '!')");
    values.push(pattern, pattern);
  }
  if (campaignId != null) {
    conditions.push("c.id = ?");
    values.push(campaignId);
  }
  if (status && status !== "all") {
    conditions.push("a.status = ?");
    values.push(status);
  }
  if (cursor) {
    const timestamp = cursor.submittedAt.replace("T", " ").replace(/Z$/, "");
    conditions.push("(a.submittedAt < ? OR (a.submittedAt = ? AND a.id < ?))");
    values.push(timestamp, timestamp, cursor.id);
  }
  // Only the schema-validated integer bound (2..51) is a literal: TiDB rejects
  // mysql2 prepared LIMIT binds. All user search/filter/cursor values stay bound.
  async function read(includeCampaign: boolean): Promise<SubmissionRow[]> {
    const campaignProjection = includeCampaign
      ? "c.id AS campaignId, c.title AS campaignTitle, c.status AS campaignStatus"
      : "NULL AS campaignId, NULL AS campaignTitle, NULL AS campaignStatus";
    const campaignJoins = includeCampaign
      ? `LEFT JOIN academy_action_campaign_items ci ON ci.planId = p.id
         LEFT JOIN academy_action_campaigns c ON c.id = ci.campaignId`
      : "";
    const [result] = await pool.execute(
      `SELECT ${projection}, ${campaignProjection}
       FROM academy_action_assignments a
       INNER JOIN academy_action_plans p ON p.id = a.planId
       INNER JOIN users u ON u.id = a.agentId
       ${campaignJoins}
       WHERE ${conditions.join(" AND ")}
       ORDER BY a.submittedAt DESC, a.id DESC LIMIT ${limit + 1}`,
      values
    );
    return result as SubmissionRow[];
  }
  await requireCurrentAdmin(pool, actor);
  let records: SubmissionRow[];
  try {
    try {
      records = await read(true);
    } catch (error) {
      // Missing new tables alone permit a rolling-deploy ordinary-history read.
      // A requested campaign filter must fail visibly rather than fabricate [] .
      if (campaignId != null || !isMissingAcademyCampaignTable(error))
        throw error;
      await requireCurrentAdmin(pool, actor);
      records = await read(false);
    }
  } finally {
    // Do not return evidence to an actor revoked while the SQL query was running.
    await requireCurrentAdmin(pool, actor);
  }
  const items: AcademyActionSubmission[] = records.slice(0, limit).map(row => ({
    assignment: {
      id: Number(row.assignmentId),
      status: row.assignmentStatus,
      submittedAt: row.submittedAt,
      completedAt: row.completedAt,
      completionNote: row.completionNote,
      evidenceUrl: row.evidenceUrl,
      evidenceFileUrl: row.evidenceFileUrl,
      evidenceFileName: row.evidenceFileName,
      reviewerFeedback: row.reviewerFeedback,
    },
    plan: {
      id: Number(row.planId),
      title: row.planTitle,
      instructions: row.planInstructions,
      status: row.planStatus,
    },
    agent: { id: Number(row.agentId), name: row.agentName },
    campaign:
      row.campaignId == null
        ? null
        : {
            id: Number(row.campaignId),
            title: row.campaignTitle!,
            status: row.campaignStatus!,
          },
  }));
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      records.length > limit && last
        ? { submittedAt: last.assignment.submittedAt, id: last.assignment.id }
        : null,
  };
}
