import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  membershipPaymentFollowups as followups,
  membershipPaymentFollowupHistory as history,
  membershipPaymentControl as control,
  membershipPaymentInbox as inbox,
  membershipPaymentObligations as obligations,
  gcMandates,
  gcSubscriptions,
  users,
  agentCrmProfiles,
  membershipPaymentAccounts as accounts,
  membershipPaymentFees as fees,
  membershipPaymentOutbox as outbox,
  membershipPaymentSettlements as settlements,
  businessStaffMemberships,
} from "../drizzle/schema";
import {
  isFollowupDate,
  londonDate,
  PAYMENT_FOLLOWUP_STATUSES,
  paymentFollowupQueueSchema,
  paymentFollowupSaveSchema,
  type PaymentFollowupSummary,
  type PaymentFollowupItem,
  type PaymentFollowupOwner,
  type PaymentFollowupQueueInput,
  type PaymentFollowupQueueResult,
  type PaymentFollowupDetailResult,
  type PaymentFollowupSaveInput,
  type PaymentFollowupHistoryEntry,
  type PaymentFollowupView,
} from "../shared/payment-followups";
import { getDb } from "./db";
import { getArchivedAgentMergeIds } from "./agent-merge-identity";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Executor = Pick<Db, "execute">;
// Lazy delegation avoids the router -> procedures -> service -> router cycle.
async function issueBase() {
  return (await import("./membership-payment-issues-router")).issueBase();
}
async function readOnly<T>(work: (db: Db) => Promise<T>): Promise<T> {
  return (await import("./membership-payment-issues-router")).readOnly(work);
}
type Staff = {
  id: number;
  name: string | null;
  email: string | null;
  role: string;
  isActive: number | boolean;
};
type Stored = typeof followups.$inferSelect;
type RawItem = PaymentFollowupItem & {
  accountPresent: number;
  lastError: string | null;
  historyReviewRequired: number;
  pendingFeeCount: number;
  unresolvedEventCount: number | null | undefined;
};
type Health = { lastEventSyncAt: Date | string | null };
const MAX_HEALTH_AGE_MS = 15 * 60 * 1000;
const conflict = () =>
  new TRPCError({
    code: "CONFLICT",
    message:
      "This follow-up changed or the request ID was reused. Refresh the case before saving.",
  });

async function rows<T>(db: Executor, query: SQL): Promise<T[]> {
  return (await db.execute(query))[0] as unknown as T[];
}
async function assertActiveAdmin(
  db: Executor,
  actorId: number
): Promise<Staff> {
  const [actor] = await rows<Staff>(
    db,
    sql`SELECT id, name, email, role, isActive FROM ${users} WHERE id = ${actorId} LIMIT 1`
  );
  if (
    !actor ||
    !Number(actor.isActive) ||
    !["admin", "super_admin"].includes(actor.role)
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "An active administrator account is required.",
    });
  }
  return actor;
}
function resolveOwners(staff: Staff[]) {
  const owners: PaymentFollowupOwner[] = staff
    .filter(
      person =>
        Number(person.isActive) &&
        ["admin", "super_admin"].includes(person.role)
    )
    .map(person => ({
      id: Number(person.id),
      name: person.name?.trim() || "Unnamed administrator",
      email: person.email,
    }));
  const chelseas = owners.filter(
    person =>
      person.name.toLowerCase().replace(/\s+/g, " ") === "chelsea crosby"
  );
  return {
    owners,
    defaultOwnerId: chelseas.length === 1 ? chelseas[0].id : null,
  };
}
async function ownersFrom(db: Executor) {
  return resolveOwners(
    await rows<Staff>(
      db,
      sql`SELECT id, name, email, role, isActive FROM ${users}
    WHERE isActive = 1 AND role IN ('admin', 'super_admin') ORDER BY name ASC, id ASC`
    )
  );
}
/** Server-private read helper; callers still need their own authorization boundary. */
export async function loadPaymentFollowupOwners() {
  return readOnly(ownersFrom);
}
export async function loadAuthorizedPaymentFollowupOwners(actorId: number) {
  return readOnly(async db => {
    await assertActiveAdmin(db, actorId);
    return ownersFrom(db);
  });
}

export const paymentFollowupSummariesSchema = z.object({
  userIds: z
    .array(z.number().int().positive().max(Number.MAX_SAFE_INTEGER))
    .max(50),
});
type StoredSummary = Pick<
  PaymentFollowupSummary,
  | "userId"
  | "version"
  | "ownerId"
  | "ownerName"
  | "status"
  | "nextAction"
  | "nextFollowUpDate"
  | "promisedDate"
  | "contactCount"
  | "lastContactAt"
  | "lastSummary"
> & { followupUserId: number | null };

/** Identity-only counterpart of issueBase's visibility policy. No amounts,
 * financial cohort, provider state, closure evidence or history are loaded.
 * EXISTS below establishes identity only (including independent business staff
 * who genuinely have financial identity); it never interprets event status.
 */
async function summaryIdentityVisibility(): Promise<SQL> {
  const archived = await getArchivedAgentMergeIds();
  const visible = archived.length
    ? sql`u.id NOT IN (${sql.join(
        archived.map(id => sql`${id}`),
        sql`, `
      )})`
    : sql`1 = 1`;
  return sql`(u.role = 'agent'
      OR EXISTS (SELECT 1 FROM ${agentCrmProfiles} p WHERE p.userId = u.id)
      OR EXISTS (SELECT 1 FROM ${accounts} a WHERE a.userId = u.id))
    AND ${visible}
    AND (NOT EXISTS (SELECT 1 FROM ${businessStaffMemberships} bsm WHERE bsm.staffUserId = u.id)
      OR EXISTS (SELECT 1 FROM ${agentCrmProfiles} p WHERE p.userId = u.id)
      OR EXISTS (SELECT 1 FROM ${accounts} a WHERE a.userId = u.id)
      OR EXISTS (SELECT 1 FROM ${gcMandates} bm WHERE bm.userId = u.id)
      OR EXISTS (SELECT 1 FROM ${gcSubscriptions} bs WHERE bs.userId = u.id)
      OR EXISTS (SELECT 1 FROM ${obligations} bo WHERE bo.userId = u.id)
      OR EXISTS (SELECT 1 FROM ${fees} bf WHERE bf.userId = u.id)
      OR EXISTS (SELECT 1 FROM ${inbox} bi WHERE bi.userId = u.id)
      OR EXISTS (SELECT 1 FROM ${outbox} bx WHERE bx.userId = u.id)
      OR EXISTS (SELECT 1 FROM ${settlements} bst WHERE bst.userId = u.id))`;
}
function normalizeSummary(
  row: StoredSummary,
  ownership: Awaited<ReturnType<typeof ownersFrom>>,
  today: string
): PaymentFollowupSummary {
  const userId = Number(row.userId);
  const hasFollowup = row.followupUserId !== null;
  const nullableText = (value: unknown) =>
    value === null || typeof value === "string";
  const nullableDate = (value: unknown) =>
    value === null || (typeof value === "string" && isFollowupDate(value));
  const nullableStamp = (value: unknown) =>
    value === null ||
    ((typeof value === "string" || value instanceof Date) &&
      Number.isFinite(+new Date(value)));
  if (
    !Number.isSafeInteger(userId) ||
    userId <= 0 ||
    (hasFollowup &&
      (Number(row.followupUserId) !== userId ||
        !Number.isSafeInteger(Number(row.version)) ||
        Number(row.version) < 1 ||
        row.contactCount == null ||
        !Number.isSafeInteger(Number(row.contactCount)) ||
        Number(row.contactCount) < 0 ||
        !PAYMENT_FOLLOWUP_STATUSES.includes(
          row.status as NonNullable<typeof row.status>
        ) ||
        (row.ownerId !== null &&
          (!Number.isSafeInteger(Number(row.ownerId)) ||
            Number(row.ownerId) <= 0)) ||
        !nullableText(row.ownerName) ||
        !nullableText(row.nextAction) ||
        !nullableText(row.lastSummary) ||
        !nullableDate(row.nextFollowUpDate) ||
        !nullableDate(row.promisedDate) ||
        !nullableStamp(row.lastContactAt)))
  )
    throw new Error("Invalid follow-up metadata result");
  const ownerId = hasFollowup
    ? row.ownerId == null
      ? null
      : Number(row.ownerId)
    : ownership.defaultOwnerId;
  const status = hasFollowup ? row.status : null;
  const nextDate = hasFollowup ? row.nextFollowUpDate : null;
  return {
    userId,
    hasFollowup,
    version: hasFollowup ? Number(row.version) : 0,
    ownerId,
    ownerName: hasFollowup
      ? row.ownerName
      : (ownership.owners.find(owner => owner.id === ownerId)?.name ?? null),
    status,
    nextAction: hasFollowup ? row.nextAction : null,
    nextFollowUpDate: nextDate,
    promisedDate: hasFollowup ? row.promisedDate : null,
    contactCount: hasFollowup ? Number(row.contactCount) : 0,
    lastContactAt: hasFollowup ? row.lastContactAt : null,
    lastSummary: hasFollowup ? row.lastSummary : null,
    isOverdue:
      status !== null &&
      status !== "closed" &&
      nextDate !== null &&
      nextDate < today,
    isDueToday: status !== null && status !== "closed" && nextDate === today,
    isEscalated: status === "escalated",
  };
}
/** Compact page metadata, independent of the financial read/schema probe. An
 * absent user is omitted, not represented as an invented unsaved/zero case.
 */
export async function loadPaymentFollowupSummaries(
  raw: { userIds: number[] },
  actorId: number
): Promise<{ items: PaymentFollowupSummary[]; readAt: Date }> {
  const { userIds } = paymentFollowupSummariesSchema.parse(raw);
  try {
    const db = await getDb();
    if (!db) throw new Error("Metadata database unavailable");
    await assertActiveAdmin(db, actorId);
    const readAt = new Date();
    const requested = Array.from(new Set(userIds));
    // Even empty input checks current authority, but reads no page/owner data.
    if (!requested.length) return { items: [], readAt };
    const ownership = await ownersFrom(db);
    const selected = await rows<StoredSummary>(
      db,
      sql`SELECT u.id AS userId, f.userId AS followupUserId,
      f.version, f.ownerId, owner.name AS ownerName, f.status, f.nextAction,
      f.nextFollowUpDate, f.promisedDate, f.contactCount, f.lastContactAt, f.lastSummary
      FROM ${users} u LEFT JOIN ${followups} f ON f.userId = u.id
      LEFT JOIN ${users} owner ON owner.id = f.ownerId
      WHERE u.id IN (${sql.join(
        requested.map(id => sql`${id}`),
        sql`, `
      )})
        AND ${await summaryIdentityVisibility()}`
    );
    const byUser = new Map<number, PaymentFollowupSummary>();
    for (const row of selected) {
      if (!requested.includes(Number(row.userId))) continue;
      if (byUser.has(Number(row.userId)))
        throw new Error("Duplicate follow-up metadata result");
      byUser.set(
        Number(row.userId),
        normalizeSummary(row, ownership, londonDate(readAt))
      );
    }
    return {
      items: requested.flatMap(id => (byUser.has(id) ? [byUser.get(id)!] : [])),
      readAt,
    };
  } catch (error) {
    if (
      error instanceof TRPCError &&
      ["FORBIDDEN", "UNAUTHORIZED", "BAD_REQUEST"].includes(error.code)
    )
      throw error;
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Payment follow-up metadata unavailable. No successful refresh has occurred.",
    });
  }
}

async function healthFrom(db: Executor): Promise<Health | undefined> {
  const [health] = await rows<Health>(
    db,
    sql`SELECT ${control.lastEventSyncAt} AS lastEventSyncAt
    FROM ${control} WHERE ${control.id} = 1 LIMIT 1`
  );
  return health;
}
function verifiedHealth(health: Health | undefined, now: Date) {
  // The sync service advances this only after every provider event page has
  // been durably received, before recovery. Aggregate recovery errors and its
  // lastSuccessAt can concern other accounts; target evidence is checked below.
  if (!health || health.lastEventSyncAt == null) return false;
  const scan = +new Date(health.lastEventSyncAt);
  return (
    Number.isFinite(scan) && scan <= +now && +now - scan <= MAX_HEALTH_AGE_MS
  );
}
function normalizeItem(
  row: RawItem,
  health: Health | undefined,
  now: Date
): PaymentFollowupItem {
  const flag = (value: unknown) => Boolean(Number(value));
  const knownZero = (value: unknown) => value != null && Number(value) === 0;
  const ledgerAt = row.lastSyncedAt == null ? NaN : +new Date(row.lastSyncedAt);
  const canClose =
    verifiedHealth(health, now) &&
    flag(row.accountPresent) &&
    Number.isFinite(ledgerAt) &&
    ledgerAt <= +now &&
    +now - ledgerAt <= MAX_HEALTH_AGE_MS &&
    !row.lastError &&
    knownZero(row.historyReviewRequired) &&
    knownZero(row.reviewIssue) &&
    knownZero(row.outstandingCount) &&
    knownZero(row.outstandingPence) &&
    knownZero(row.ddIssue) &&
    knownZero(row.onboardingDd) &&
    knownZero(row.pendingFeeCount) &&
    knownZero(row.unresolvedEventCount);
  return {
    userId: Number(row.userId),
    name: row.name,
    email: row.email,
    uniqueAgentId: row.uniqueAgentId,
    outstandingCount: Number(row.outstandingCount),
    outstandingPence:
      row.outstandingPence == null ? null : Number(row.outstandingPence),
    ddIssue: flag(row.ddIssue),
    onboardingDd: flag(row.onboardingDd),
    reviewIssue: flag(row.reviewIssue),
    lastSyncedAt: row.lastSyncedAt,
    version: Number(row.version),
    ownerId: row.ownerId == null ? null : Number(row.ownerId),
    ownerName: row.ownerName,
    status: row.status,
    nextAction: row.nextAction,
    nextFollowUpDate: row.nextFollowUpDate,
    promisedDate: row.promisedDate,
    noResponseCount: Number(row.noResponseCount),
    contactCount: Number(row.contactCount),
    lastContactAt: row.lastContactAt,
    lastSummary: row.lastSummary,
    closedAt: row.closedAt,
    isVirtual: flag(row.isVirtual),
    needsReopen: flag(row.needsReopen),
    isOverdue: flag(row.isOverdue),
    isDueToday: flag(row.isDueToday),
    isEscalated: flag(row.isEscalated),
    canClose,
    crmHref: `/crm/agents?agent=${Number(row.userId)}&tab=dd`,
  };
}

// Work starts only for current arrears/DD/onboarding. Review-only, mail-only and
// historical failures do not create virtual cases. Saved cases remain independent.
function providerIdsEqual(left: SQL, right: SQL): SQL {
  // Legacy DD and ledger IDs may have different charsets/collations. Normalize
  // both operands locally, preserving CI/PAD SPACE equality and SQL NULL semantics.
  // No binary casts, trimming, schema changes or session-wide collation changes.
  return sql`CONVERT(${left} USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(${right} USING utf8mb4) COLLATE utf8mb4_unicode_ci`;
}
async function queueBase(
  today: string,
  defaultOwnerId: number | null,
  userId?: number,
  editor = false
): Promise<SQL> {
  const financial = await issueBase();
  const actionable = sql`(COALESCE(i.outstandingCount, 0) > 0 OR COALESCE(i.ddIssue, 0) = 1 OR COALESCE(i.onboardingDd, 0) = 1)`;
  const effectiveOwner = sql`CASE WHEN f.userId IS NULL THEN ${defaultOwnerId} ELSE f.ownerId END`;
  // Stable source timestamp, never tomorrow relative to a read. UTC timestamps
  // are converted using the UK last-Sunday March/October DST rule, without
  // depending on MySQL's optional named-timezone tables.
  const anchor = sql`CASE WHEN COALESCE(i.outstandingCount, 0) > 0 THEN COALESCE(first_failed.firstFailureAt, i.lastFailedAt) ELSE COALESCE(i.mandateUpdatedAt, u.createdAt) END`;
  const dstBoundary = (month: string) =>
    sql`TIMESTAMP(DATE_SUB(LAST_DAY(CONCAT(YEAR(${anchor}), ${month})), INTERVAL (DAYOFWEEK(LAST_DAY(CONCAT(YEAR(${anchor}), ${month}))) - 1) DAY), '01:00:00')`;
  const localAnchor = sql`DATE(CONVERT_TZ(${anchor}, '+00:00', CASE WHEN ${anchor} >= ${dstBoundary("-03-01")} AND ${anchor} < ${dstBoundary("-10-01")} THEN '+01:00' ELSE '+00:00' END))`;
  const firstDue = sql`DATE_FORMAT(DATE_ADD(${localAnchor}, INTERVAL (CASE WEEKDAY(${localAnchor}) WHEN 4 THEN 3 WHEN 5 THEN 2 ELSE 1 END) DAY), '%Y-%m-%d')`;
  // The inline editor is explicit staff work: only saved dates are authoritative.
  // Keep legacy queue scheduling behavior separate for compatibility/digests.
  const nextDue = editor
    ? sql`f.nextFollowUpDate`
    : sql`CASE WHEN f.userId IS NULL OR (f.status = 'closed' AND ${actionable}) THEN ${firstDue} ELSE f.nextFollowUpDate END`;
  const joined = sql`SELECT u.id AS userId, u.name, u.email, i.uniqueAgentId,
    COALESCE(i.outstandingCount, 0) AS outstandingCount, i.outstandingPence,
    COALESCE(i.ddIssue, 0) AS ddIssue, COALESCE(i.onboardingDd, 0) AS onboardingDd,
    COALESCE(i.reviewIssue, 1) AS reviewIssue, i.lastSyncedAt,
    COALESCE(i.accountPresent, 0) AS accountPresent, i.lastError,
    COALESCE(i.historyReviewRequired, 1) AS historyReviewRequired, COALESCE(i.pendingFeeCount, 0) AS pendingFeeCount,
    COALESCE(f.version, 0) AS version, ${effectiveOwner} AS ownerId, owner.name AS ownerName,
    CASE WHEN f.status = 'closed' AND ${actionable} THEN 'needs_contact'
      WHEN f.status = 'payment_promised' AND f.promisedDate < ${today} AND ${actionable} THEN 'escalated'
      ELSE COALESCE(f.status, 'needs_contact') END AS status,
    f.nextAction, ${nextDue} AS nextFollowUpDate,
    f.promisedDate, COALESCE(f.noResponseCount, 0) AS noResponseCount, COALESCE(f.contactCount, 0) AS contactCount,
    f.lastContactAt, f.lastSummary, f.closedAt, (f.userId IS NULL) AS isVirtual,
    (COALESCE(f.status = 'closed', 0) AND ${actionable}) AS needsReopen
    FROM ${users} u LEFT JOIN (${financial}) i ON i.userId = u.id
    ${
      editor
        ? sql``
        : sql`LEFT JOIN (SELECT userId, MIN(lastFailureAt) AS firstFailureAt FROM ${obligations}
      WHERE status = 'outstanding' GROUP BY userId) first_failed ON first_failed.userId = u.id`
    }
    LEFT JOIN ${followups} f ON f.userId = u.id
    LEFT JOIN ${users} owner ON owner.id = ${effectiveOwner}
    WHERE ${editor ? sql`(i.userId IS NOT NULL OR f.userId IS NOT NULL)` : sql`(f.userId IS NOT NULL OR ${actionable})`}
      AND ${userId == null ? sql`1 = 1` : sql`u.id = ${userId}`}`;
  return sql`SELECT q.*, (q.status <> 'closed' AND q.nextFollowUpDate < ${today}) AS isOverdue,
    (q.status <> 'closed' AND q.nextFollowUpDate = ${today}) AS isDueToday,
    (q.status = 'escalated') AS isEscalated FROM (${joined}) q`;
}
/** Expensive closure evidence must never participate in queue counts or ordering.
 * Read it only after LIMIT, or for the exact detail/save target. Missing results
 * deliberately overwrite any old value with unknown, never a fabricated zero.
 */
async function withClosureEvidence(
  db: Executor,
  selected: RawItem[]
): Promise<RawItem[]> {
  if (!selected.length) return [];
  // Any target link is sufficient, even if inbox.userId is absent or conflicts.
  // All local identities (not just today's mandate/subscription) are considered.
  // A globally unmapped event with no target link cannot establish relevance.
  const unresolvedEvents = sql`(SELECT COUNT(*) FROM ${inbox}
    WHERE ${inbox.status} IN ('pending', 'failed') AND (
      ${inbox.userId} = u.id
      OR EXISTS (SELECT 1 FROM ${obligations} event_payment
        WHERE event_payment.userId = u.id AND ${providerIdsEqual(sql`event_payment.paymentId`, sql`${inbox.paymentId}`)})
      OR EXISTS (SELECT 1 FROM ${gcMandates} event_mandate
        WHERE event_mandate.userId = u.id AND ${providerIdsEqual(sql`event_mandate.mandateId`, sql`${inbox.mandateId}`)})
      OR EXISTS (SELECT 1 FROM target_subscriptions event_subscription
        WHERE event_subscription.userId = u.id
        AND (${providerIdsEqual(sql`event_subscription.subscriptionId`, sql`${inbox.subscriptionId}`)} OR ${providerIdsEqual(sql`event_subscription.mandateId`, sql`${inbox.mandateId}`)}))
    ))`;
  const targetIds = sql.join(
    selected.map(row => sql`${row.userId}`),
    sql`, `
  );
  // UNION ALL materializes the page-scoped ownership relation once without
  // deduplicating provider IDs under a potentially different native collation. Keeping the
  // owned-mandate lookup nested inside each event/subscription match multiplies
  // full legacy DD scans by every pending event, even for a small page.
  const evidence = await rows<{
    userId: number;
    unresolvedEventCount: number | null;
  }>(
    db,
    sql`WITH target_subscriptions AS (
      SELECT event_subscription.userId, event_subscription.subscriptionId, event_subscription.mandateId
      FROM ${gcSubscriptions} event_subscription WHERE event_subscription.userId IN (${targetIds})
      UNION ALL
      SELECT subscription_mandate.userId, event_subscription.subscriptionId, event_subscription.mandateId
      FROM ${gcMandates} subscription_mandate JOIN ${gcSubscriptions} event_subscription
        ON ${providerIdsEqual(sql`subscription_mandate.mandateId`, sql`event_subscription.mandateId`)}
      WHERE subscription_mandate.userId IN (${targetIds})
    ) SELECT u.id AS userId, ${unresolvedEvents} AS unresolvedEventCount
      FROM ${users} u WHERE u.id IN (${targetIds})`
  );
  const byUser = new Map(evidence.map(row => [Number(row.userId), row]));
  return selected.map(row => ({
    ...row,
    unresolvedEventCount: byUser.get(Number(row.userId))?.unresolvedEventCount,
  }));
}
function scopeFilter(input: PaymentFollowupQueueInput): SQL {
  const clauses: SQL[] = [];
  if (input.ownerId != null) clauses.push(sql`ownerId = ${input.ownerId}`);
  if (input.search) {
    const term = `%${input.search.replace(/[!%_]/g, "!$&")}%`;
    clauses.push(sql`(name LIKE ${term} ESCAPE '!' OR email LIKE ${term} ESCAPE '!'
      OR uniqueAgentId LIKE ${term} ESCAPE '!' OR CAST(userId AS CHAR) = ${input.search})`);
  }
  return clauses.length ? sql.join(clauses, sql` AND `) : sql`1 = 1`;
}
function viewFilter(view: PaymentFollowupView, actorId: number): SQL {
  switch (view) {
    case "closed":
      return sql`status = 'closed'`;
    case "mine":
      return sql`status <> 'closed' AND ownerId = ${actorId}`;
    case "today":
      return sql`status <> 'closed' AND isDueToday = 1`;
    case "overdue":
      return sql`status <> 'closed' AND isOverdue = 1`;
    case "never_contacted":
      return sql`status <> 'closed' AND contactCount = 0`;
    case "escalated":
      return sql`status <> 'closed' AND isEscalated = 1`;
    default:
      return sql`status <> 'closed'`;
  }
}
function queueFailureCategory(error: unknown) {
  let current = error;
  for (
    let depth = 0;
    current && typeof current === "object" && depth < 6;
    depth++
  ) {
    const candidate = current as {
      code?: unknown;
      errno?: unknown;
      cause?: unknown;
    };
    const code = typeof candidate.code === "string" ? candidate.code : "";
    const errno = typeof candidate.errno === "number" ? candidate.errno : 0;
    if (
      [1267, 1270].includes(errno) ||
      [
        "ER_CANT_AGGREGATE_2COLLATIONS",
        "ER_CANT_AGGREGATE_3COLLATIONS",
      ].includes(code)
    )
      return "COLLATION";
    if (
      [1146, 1054].includes(errno) ||
      ["ER_NO_SUCH_TABLE", "ER_BAD_FIELD_ERROR"].includes(code)
    )
      return "SCHEMA";
    if (errno === 1064 || code === "ER_PARSE_ERROR") return "QUERY_SYNTAX";
    if (
      [
        1040, 1042, 1043, 1045, 1129, 1130, 1203, 2002, 2003, 2006, 2013,
      ].includes(errno) ||
      [
        "ECONNREFUSED",
        "ECONNRESET",
        "ETIMEDOUT",
        "ENOTFOUND",
        "EAI_AGAIN",
        "EHOSTUNREACH",
        "ENETUNREACH",
        "EPIPE",
        "PROTOCOL_CONNECTION_LOST",
        "PROTOCOL_SEQUENCE_TIMEOUT",
        "ER_CON_COUNT_ERROR",
        "ER_TOO_MANY_USER_CONNECTIONS",
        "ER_ACCESS_DENIED_ERROR",
        "ER_HOST_IS_BLOCKED",
        "ER_HOST_NOT_PRIVILEGED",
      ].includes(code)
    )
      return "CONNECTION";
    current = candidate.cause;
  }
  return "UNKNOWN";
}
/** Read only; digest may use this but this helper never grants route authorization. */
export async function loadPaymentFollowupQueue(
  input: Partial<PaymentFollowupQueueInput>,
  actorId: number
): Promise<PaymentFollowupQueueResult> {
  const parsed = paymentFollowupQueueSchema.parse(input);
  try {
    return await readOnly(async db => {
      await assertActiveAdmin(db, actorId);
      const now = new Date(),
        { defaultOwnerId } = await ownersFrom(db),
        health = await healthFrom(db);
      const base = await queueBase(londonDate(now), defaultOwnerId),
        scope = scopeFilter(parsed);
      const [countRow] = await rows<Record<PaymentFollowupView, number>>(
        db,
        sql`SELECT
      COALESCE(SUM(status <> 'closed'), 0) AS \`all\`,
      COALESCE(SUM(status <> 'closed' AND ownerId = ${actorId}), 0) AS mine,
      COALESCE(SUM(status <> 'closed' AND isDueToday = 1), 0) AS today,
      COALESCE(SUM(status <> 'closed' AND isOverdue = 1), 0) AS overdue,
      COALESCE(SUM(status <> 'closed' AND contactCount = 0), 0) AS never_contacted,
      COALESCE(SUM(status <> 'closed' AND isEscalated = 1), 0) AS escalated,
      COALESCE(SUM(status = 'closed'), 0) AS closed FROM (${base}) followup_counts WHERE ${scope}`
      );
      const counts = Object.fromEntries(
        [
          "all",
          "mine",
          "today",
          "overdue",
          "never_contacted",
          "escalated",
          "closed",
        ].map(key => [key, Number(countRow?.[key as PaymentFollowupView] ?? 0)])
      ) as Record<PaymentFollowupView, number>;
      const total = counts[parsed.view],
        totalPages = Math.max(1, Math.ceil(total / parsed.pageSize)),
        page = Math.min(parsed.page, totalPages);
      const selected = await rows<RawItem>(
        db,
        sql`SELECT * FROM (${base}) followup_rows WHERE ${scope} AND ${viewFilter(parsed.view, actorId)}
      ORDER BY isEscalated DESC, isOverdue DESC, isDueToday DESC, contactCount ASC, nextFollowUpDate ASC, userId ASC
      LIMIT ${parsed.pageSize} OFFSET ${(page - 1) * parsed.pageSize}`
      );
      return {
        items: (await withClosureEvidence(db, selected)).map(row =>
          normalizeItem(row, health, now)
        ),
        total,
        totalPages,
        page,
        counts,
        readAt: now,
      };
    });
  } catch (error) {
    if (
      error instanceof TRPCError &&
      ["FORBIDDEN", "UNAUTHORIZED", "BAD_REQUEST"].includes(error.code)
    )
      throw error;
    // Never interpolate driver messages, SQL, names, provider payloads or IDs.
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `Payment follow-up queue unavailable (PF_QUEUE_${queueFailureCategory(error)}). No successful refresh has occurred.`,
    });
  }
}
export async function loadPaymentFollowupDetail(
  userId: number,
  actorId: number
): Promise<PaymentFollowupDetailResult> {
  return readOnly(async db => {
    await assertActiveAdmin(db, actorId);
    const now = new Date(),
      today = londonDate(now),
      ownership = await ownersFrom(db),
      health = await healthFrom(db);
    const [row] = await rows<RawItem>(
      db,
      sql`SELECT * FROM (${await queueBase(today, ownership.defaultOwnerId, userId, true)}) followup_detail WHERE userId = ${userId} LIMIT 1`
    );
    if (!row)
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Payment follow-up not found.",
      });
    // Return only the shared immutable audit contract.
    const entries = await rows<PaymentFollowupHistoryEntry>(
      db,
      sql`SELECT id, userId, requestId, version, actorId, actorName,
      kind, channel, occurredAt, note, status, ownerId, nextAction, nextFollowUpDate, promisedDate, createdAt
      FROM ${history} WHERE userId = ${userId} ORDER BY id DESC LIMIT 101`
    );
    return {
      item: normalizeItem(
        (await withClosureEvidence(db, [row]))[0],
        health,
        now
      ),
      history: entries.slice(0, 100),
      historyTruncated: entries.length > 100,
      ...ownership,
      today,
    };
  });
}
function requestHash(input: PaymentFollowupSaveInput): string {
  // Explicit key order gives identical parsed payloads a stable durable identity.
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.userId,
        input.expectedVersion,
        input.requestId.toLowerCase(),
        input.kind,
        input.status,
        input.ownerId,
        input.nextAction,
        input.nextFollowUpDate,
        input.promisedDate,
        input.note,
        input.channel ?? null,
        input.occurredAt ? new Date(input.occurredAt).toISOString() : null,
      ])
    )
    .digest("hex");
}
function mutationAffected(result: unknown): number {
  return Number((result as [{ affectedRows?: number }])[0]?.affectedRows ?? 0);
}
function duplicateRequest(error: unknown): boolean {
  let current = error as
    | { code?: string; errno?: number; cause?: unknown }
    | undefined;
  for (
    let depth = 0;
    current && depth < 6;
    depth++, current = current.cause as typeof current
  ) {
    if (current.code === "ER_DUP_ENTRY" || current.errno === 1062) return true;
  }
  return false;
}

export async function savePaymentFollowup(
  raw: PaymentFollowupSaveInput,
  actorId: number
): Promise<{ success: true; version: number; replayed: boolean }> {
  const input = paymentFollowupSaveSchema.parse(raw),
    hash = requestHash(input);
  return readOnly(db =>
    db
      .transaction(async tx => {
        // Exact account lock serializes creation as well as subsequent CAS updates.
        const [target] = await rows<{ id: number }>(
          tx,
          sql`SELECT id FROM ${users} WHERE id = ${input.userId} FOR UPDATE`
        );
        if (!target)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Agent account not found.",
          });
        const [stored] = await rows<Stored>(
          tx,
          sql`SELECT * FROM ${followups} WHERE userId = ${input.userId} FOR UPDATE`
        );
        const actor = await assertActiveAdmin(tx, actorId);
        const [prior] = await rows<PaymentFollowupHistoryEntry>(
          tx,
          sql`SELECT userId, requestId, version, actorId, kind, status, ownerId, nextAction, nextFollowUpDate,
        promisedDate, note, channel, occurredAt FROM ${history} WHERE requestId = ${input.requestId} LIMIT 1`
        );
        if (prior) {
          const priorHash = requestHash({
            userId: Number(prior.userId),
            expectedVersion: Number(prior.version) - 1,
            requestId: prior.requestId,
            kind: prior.kind,
            status: prior.status,
            ownerId: prior.ownerId == null ? null : Number(prior.ownerId),
            nextAction: prior.nextAction ?? "",
            nextFollowUpDate: prior.nextFollowUpDate,
            promisedDate: prior.promisedDate,
            note: prior.note,
            channel: prior.channel ?? undefined,
            occurredAt: prior.occurredAt
              ? new Date(prior.occurredAt).toISOString()
              : undefined,
          });
          if (
            Number(prior.userId) !== input.userId ||
            Number(prior.actorId) !== actorId ||
            priorHash !== hash
          )
            throw conflict();
          return {
            success: true as const,
            version: Number(prior.version),
            replayed: true,
          };
        }
        if (Number(stored?.version ?? 0) !== input.expectedVersion)
          throw conflict();
        if (input.ownerId != null) {
          const [owner] = await rows<Staff>(
            tx,
            sql`SELECT id, name, email, role, isActive FROM ${users} WHERE id = ${input.ownerId} FOR UPDATE`
          );
          if (
            !owner ||
            !Number(owner.isActive) ||
            !["admin", "super_admin"].includes(owner.role)
          ) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "Choose a currently active administrator as owner, or leave unassigned.",
            });
          }
        }
        const now = new Date();
        if (input.occurredAt && +new Date(input.occurredAt) > +now) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Contact time cannot be in the future.",
          });
        }
        const [current] = await rows<RawItem>(
          tx,
          sql`SELECT * FROM (${await queueBase(londonDate(now), null, input.userId, true)}) followup_current WHERE userId = ${input.userId} LIMIT 1`
        );
        if (!current)
          throw new TRPCError({
            code: "NOT_FOUND",
            message:
              "No visible payment issue account exists for this follow-up.",
          });
        if (stored?.status === "closed" && input.kind !== "reopen") {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Reopen this closed follow-up before recording further work.",
          });
        }
        if (input.kind === "reopen" && stored?.status !== "closed") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Only a closed follow-up can be reopened.",
          });
        }
        if (
          input.kind === "close" &&
          !normalizeItem(
            (await withClosureEvidence(tx, [current]))[0],
            await healthFrom(tx),
            now
          ).canClose
        ) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Cannot close: payment or Direct Debit concerns remain, or the current ledger is unknown, stale or requires review.",
          });
        }
        let noResponseCount = Number(stored?.noResponseCount ?? 0);
        if (input.kind === "contact")
          noResponseCount =
            input.status === "awaiting_response" ? noResponseCount + 1 : 0;
        // These are contact outcomes, not counts of unrelated form updates. A fresh
        // case cycle resets them; an ownership/action/status update is not a response.
        else if (input.kind === "close" || input.kind === "reopen")
          noResponseCount = 0;
        const status =
          input.kind === "contact" &&
          input.status === "awaiting_response" &&
          noResponseCount >= 2
            ? "escalated"
            : input.status;
        const version = input.expectedVersion + 1,
          closing = status === "closed";
        const nextAction = closing ? null : input.nextAction,
          nextDate = closing ? null : input.nextFollowUpDate;
        const promisedDate =
          status === "payment_promised" ? input.promisedDate : null;
        const contactCount =
          Number(stored?.contactCount ?? 0) +
          (input.kind === "contact" ? 1 : 0);
        const occurredAt =
          input.kind === "contact" ? new Date(input.occurredAt!) : null;
        const lastContactAt =
          occurredAt &&
          (!stored?.lastContactAt ||
            +occurredAt > +new Date(stored.lastContactAt))
            ? occurredAt
            : (stored?.lastContactAt ?? null);
        const closedAt = closing ? now : null;
        if (stored) {
          const changed =
            await tx.execute(sql`UPDATE ${followups} SET version = ${version}, ownerId = ${input.ownerId}, status = ${status},
        nextAction = ${nextAction}, nextFollowUpDate = ${nextDate}, promisedDate = ${promisedDate}, noResponseCount = ${noResponseCount},
        contactCount = ${contactCount}, lastContactAt = ${lastContactAt}, lastSummary = ${input.note.slice(0, 500)}, closedAt = ${closedAt}, updatedAt = ${now}
        WHERE userId = ${input.userId} AND version = ${input.expectedVersion}`);
          if (mutationAffected(changed) !== 1) throw conflict();
        } else {
          await tx.execute(sql`INSERT INTO ${followups}
        (userId, version, ownerId, status, nextAction, nextFollowUpDate, promisedDate, noResponseCount, contactCount, lastContactAt, lastSummary, closedAt, createdAt, updatedAt)
        VALUES (${input.userId}, ${version}, ${input.ownerId}, ${status}, ${nextAction}, ${nextDate}, ${promisedDate}, ${noResponseCount}, ${contactCount}, ${lastContactAt}, ${input.note.slice(0, 500)}, ${closedAt}, ${now}, ${now})`);
        }
        // Audit preserves submitted values for durable exact-payload replay. The case
        // row above holds the server-decided escalation/cleared close fields instead.
        await tx.execute(sql`INSERT INTO ${history}
      (userId, requestId, version, actorId, actorName, kind, channel, occurredAt, note, status, ownerId, nextAction, nextFollowUpDate, promisedDate, createdAt)
      VALUES (${input.userId}, ${input.requestId}, ${version}, ${actorId}, ${(actor.name?.trim() || "Administrator").slice(0, 255)}, ${input.kind}, ${input.channel ?? null},
      ${input.occurredAt ? new Date(input.occurredAt) : null}, ${input.note}, ${input.status}, ${input.ownerId}, ${input.nextAction}, ${input.nextFollowUpDate}, ${input.promisedDate}, ${now})`);
        return { success: true as const, version, replayed: false };
      })
      .catch(error => {
        // The global UUID constraint also protects concurrent reuse across accounts,
        // whose distinct account locks cannot serialize with each other.
        if (duplicateRequest(error)) throw conflict();
        throw error;
      })
  );
}
