import { TRPCError } from "@trpc/server";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { adminProcedure } from "./_core/trpc";
import { getDb } from "./db";
import {
  parseMembershipEnforcementDecision,
  MEMBERSHIP_ENFORCEMENT_DECISION_PREFIX,
} from "./membership-payment-enforcement-decision";
import { parseMembershipPaymentWorkerRecord } from "./membership-payment-enforcement-worker";

const WORKER_KEY = "membership-payment-worker-v1";
export const ENFORCEMENT_REVIEW_LIMIT = 100;
const MAX_METADATA_BYTES = 4096;
const MAX_AGE_MS = 15 * 60 * 1000;
type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Executor = Pick<Db, "execute">;
type MetadataRow = {
  datasetId: unknown;
  mode: unknown;
  ownerUserId: unknown;
  stateVersion: unknown;
  stateBytes: unknown;
  state: unknown;
};
const unavailable = () =>
  new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message:
      "Membership enforcement evidence is unavailable. No successful refresh or enforcement approval is implied.",
  });
function integer(value: unknown): number {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)
        ? Number(value)
        : NaN;
  if (!Number.isSafeInteger(n) || n < 0) throw unavailable();
  return n;
}
async function rows<T>(db: Executor, query: SQL): Promise<T[]> {
  const result = await db.execute(query);
  if (!Array.isArray(result) || !Array.isArray(result[0])) throw unavailable();
  return result[0] as T[];
}
function iso(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime()))
    return value.toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value)))
    return new Date(value).toISOString();
  return null;
}
function fresh(value: unknown, now: Date): boolean {
  const at = iso(value);
  return (
    at !== null &&
    now.getTime() - Date.parse(at) >= 0 &&
    now.getTime() - Date.parse(at) <= MAX_AGE_MS
  );
}
function validMetadata(row: MetadataRow, key: string): boolean {
  try {
    return (
      row.datasetId === key &&
      row.mode === "live" &&
      integer(row.ownerUserId) === 0 &&
      integer(row.stateVersion) > 0 &&
      integer(row.stateVersion) <= 2147483647 &&
      integer(row.stateBytes) > 0 &&
      integer(row.stateBytes) <= MAX_METADATA_BYTES &&
      row.state != null
    );
  } catch {
    return false;
  }
}
const metadataColumns = sql`datasetId, mode, ownerUserId, stateVersion,
  OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) AS stateBytes,
  CASE WHEN OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) <= ${MAX_METADATA_BYTES} THEN state ELSE NULL END AS state`;
function workerEvidence(records: MetadataRow[], now: Date) {
  if (!records.length)
    return { state: "not_started" as const, record: null, stale: true };
  const record = parseMembershipPaymentWorkerRecord(records[0].state);
  if (records.length !== 1 || !validMetadata(records[0], WORKER_KEY) || !record)
    return { state: "unknown" as const, record: null, stale: true };
  const started = record.lastStartedAt && Date.parse(record.lastStartedAt);
  const finished = record.lastFinishedAt && Date.parse(record.lastFinishedAt);
  const success =
    record.lastSuccessfulAt && Date.parse(record.lastSuccessfulAt);
  if (
    !started ||
    started > now.getTime() ||
    (finished && (finished < started || finished > now.getTime())) ||
    (success && success > now.getTime()) ||
    (record.status === "completed" && (!finished || success !== finished)) ||
    (record.status === "running" && finished !== null)
  )
    return { state: "unknown" as const, record: null, stale: true };
  const stale = !fresh(
    record.status === "running" ? record.lastStartedAt : record.lastFinishedAt,
    now
  );
  const state = stale
    ? ("stale" as const)
    : record.status === "completed" &&
        !record.errorCode &&
        !record.failedEvents &&
        !record.pendingEvents
      ? ("completed" as const)
      : record.status;
  return { state, record, stale };
}
function decisionEvidence(
  row: MetadataRow | undefined,
  userId: number,
  now: Date,
  failedAttempts?: number,
  outstandingCount?: number
) {
  if (!row) return { state: "missing" as const, record: null };
  const record = validMetadata(
    row,
    `${MEMBERSHIP_ENFORCEMENT_DECISION_PREFIX}${userId}`
  )
    ? parseMembershipEnforcementDecision(row.state, userId)
    : null;
  if (!record) return { state: "unknown" as const, record: null };
  const stale =
    !fresh(record.evaluatedAt, now) ||
    (failedAttempts !== undefined &&
      record.failedAttempts !== failedAttempts) ||
    (outstandingCount !== undefined &&
      record.outstandingCount !== outstandingCount);
  return { state: stale ? ("stale" as const) : ("recorded" as const), record };
}
/** A separate current-connection check is repeated after the snapshot, including failed reads. */
async function requireActor(db: Executor, actorId: number) {
  if (!Number.isSafeInteger(actorId) || actorId <= 0)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "An active administrator is required.",
    });
  const found = await rows<{
    id: number;
    role: string;
    isActive: number;
    portalStatus: string;
    mustChangePassword: number;
    email: string | null;
    archived: number;
    delegated: number;
  }>(
    db,
    sql`SELECT u.id, u.role, u.isActive, u.portalStatus, u.mustChangePassword, u.email,
    EXISTS (SELECT 1 FROM agent_record_merges m WHERE m.sourceUserId = u.id) AS archived,
    EXISTS (SELECT 1 FROM business_staff_memberships b WHERE b.staffUserId = u.id) AS delegated
    FROM users u WHERE u.id = ${actorId} LIMIT 2`
  );
  const actor = found[0];
  if (
    found.length !== 1 ||
    integer(actor.id) !== actorId ||
    !["admin", "super_admin"].includes(actor.role) ||
    integer(actor.isActive) !== 1 ||
    integer(actor.mustChangePassword) !== 0 ||
    ["cancelled", "paused", "suspended"].includes(actor.portalStatus) ||
    integer(actor.archived) !== 0 ||
    integer(actor.delegated) !== 0
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "An active administrator is required. Refresh your session.",
    });
}
async function guarded<T>(
  actorId: number,
  work: (db: Executor, now: Date) => Promise<T>
): Promise<T> {
  const db = await getDb();
  if (!db) throw unavailable();
  try {
    await requireActor(db, actorId);
    try {
      return await db.transaction(
        async tx => {
          await requireActor(tx, actorId);
          try {
            return await work(tx, new Date());
          } finally {
            await requireActor(tx, actorId);
          }
        },
        {
          isolationLevel: "repeatable read",
          accessMode: "read only",
          withConsistentSnapshot: true,
        }
      );
    } finally {
      await requireActor(db, actorId);
    }
  } catch (error) {
    if (error instanceof TRPCError && error.code === "FORBIDDEN") throw error;
    throw unavailable();
  }
}
async function readCommon(db: Executor, now: Date) {
  const stateRows = await rows<{
    enabled: unknown;
    activatedAt: unknown;
    lastSuccessAt: unknown;
    lastEventSyncAt: unknown;
    hasError: unknown;
  }>(
    db,
    sql`SELECT enabled, activatedAt, lastSuccessAt, lastEventSyncAt, (lastError IS NOT NULL) AS hasError FROM membership_payment_control WHERE id = 1 LIMIT 2`
  );
  if (stateRows.length > 1) throw unavailable();
  const state = stateRows[0];
  const [queue] = await rows<{ pendingEvents: unknown; failedEvents: unknown }>(
    db,
    sql`SELECT COALESCE(SUM(status = 'pending'), 0) AS pendingEvents, COALESCE(SUM(status = 'failed'), 0) AS failedEvents FROM membership_payment_inbox WHERE status IN ('pending', 'failed')`
  );
  if (!queue) throw unavailable();
  const pendingEvents = integer(queue.pendingEvents),
    failedEvents = integer(queue.failedEvents);
  const worker = workerEvidence(
    await rows<MetadataRow>(
      db,
      sql`SELECT ${metadataColumns} FROM management_hq_datasets WHERE datasetId = ${WORKER_KEY} LIMIT 2`
    ),
    now
  );
  const providerVerified =
    !!state &&
    integer(state.hasError) === 0 &&
    fresh(state.lastSuccessAt, now) &&
    (state.lastEventSyncAt == null ||
      (iso(state.lastEventSyncAt) !== null &&
        Date.parse(iso(state.lastEventSyncAt)!) <=
          Date.parse(iso(state.lastSuccessAt)!))) &&
    pendingEvents === 0 &&
    failedEvents === 0;
  return {
    controlPresent: !!state,
    enabled: !!state && integer(state.enabled) === 1,
    activatedAt: iso(state?.activatedAt),
    lastSuccessAt: iso(state?.lastSuccessAt),
    providerVerified,
    pendingEvents,
    failedEvents,
    worker,
  };
}
const decisionRange = sql`datasetId >= ${MEMBERSHIP_ENFORCEMENT_DECISION_PREFIX} AND datasetId < ${"membership-enforcement-decision-v1;"}`;
export const enforcementStatus = adminProcedure
  .input(z.undefined())
  .query(({ ctx }) =>
    guarded(ctx.user.id, async (db, now) => {
      const common = await readCommon(db, now);
      const [count] = await rows<{ total: unknown }>(
        db,
        sql`SELECT COUNT(*) AS total FROM management_hq_datasets WHERE ${decisionRange}`
      );
      if (!count) throw unavailable();
      const total = integer(count.total);
      const records = await rows<MetadataRow>(
        db,
        sql`SELECT ${metadataColumns} FROM management_hq_datasets WHERE ${decisionRange} ORDER BY datasetId LIMIT ${ENFORCEMENT_REVIEW_LIMIT + 1}`
      );
      const counts: Record<string, number> = {
        applied: 0,
        deferred: 0,
        blocked: 0,
        historical_review: 0,
        clear: 0,
        disabled: 0,
        stale: 0,
        unknown: 0,
      };
      const selected = records.slice(0, ENFORCEMENT_REVIEW_LIMIT);
      for (const row of selected) {
        const suffix =
          typeof row.datasetId === "string"
            ? row.datasetId.slice(MEMBERSHIP_ENFORCEMENT_DECISION_PREFIX.length)
            : "";
        const id = /^[1-9]\d*$/.test(suffix) ? Number(suffix) : NaN;
        const evidence = Number.isSafeInteger(id)
          ? decisionEvidence(row, id, now)
          : { state: "unknown", record: null };
        counts[
          evidence.state === "recorded"
            ? evidence.record!.status
            : evidence.state
        ]++;
      }
      if (
        records.length > ENFORCEMENT_REVIEW_LIMIT + 1 ||
        total < records.length ||
        (total <= ENFORCEMENT_REVIEW_LIMIT && total !== records.length)
      )
        throw unavailable();
      return {
        actorId: ctx.user.id,
        readAt: now.toISOString(),
        ...common,
        decisions: {
          total,
          shown: selected.length,
          limit: ENFORCEMENT_REVIEW_LIMIT,
          truncated: total > selected.length,
          counts,
        },
        catchupApprovalRequired: true as const,
      };
    })
  );

type Candidate = {
  userId: unknown;
  name: string | null;
  uniqueAgentId: string | null;
  portalStatus: string;
  agentStatus: string;
  isActive: unknown;
  paymentExempt: unknown;
  userReason: string | null;
  crmReason: string | null;
  failedAttempts: unknown;
  outstandingCount: unknown;
  outstandingPence: unknown;
  historyReviewRequired: unknown;
  lastSyncedAt: unknown;
  hasError: unknown;
};
// The CRM-current active/nonexempt threshold selection is intentionally not an execution eligibility test.
// Inconsistent Portal status/inactivity and retained reasons remain visible as blockers. Archived IDs are excluded in SQL.
const candidateBase = sql`SELECT u.id AS userId, LEFT(u.name, 200) AS name, p.uniqueAgentId,
  u.portalStatus, LOWER(TRIM(COALESCE(NULLIF(TRIM(p.agentStatus), ''), u.portalStatus))) AS agentStatus,
  u.isActive, COALESCE(p.paymentExempt, 0) AS paymentExempt, u.suspensionReason AS userReason, p.suspensionReason AS crmReason,
  a.failedAttempts, a.outstandingCount, a.outstandingPence, a.historyReviewRequired, a.lastSyncedAt, (a.lastError IS NOT NULL) AS hasError
  FROM membership_payment_accounts a JOIN users u ON u.id = a.userId
  LEFT JOIN agent_crm_profiles p ON p.userId = u.id
  WHERE a.failedAttempts >= 3 AND a.outstandingCount > 0 AND COALESCE(p.paymentExempt, 0) = 0
  AND LOWER(TRIM(COALESCE(NULLIF(TRIM(p.agentStatus), ''), u.portalStatus))) = 'active'
  AND (u.role = 'agent' OR p.userId IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM agent_record_merges m WHERE m.sourceUserId = u.id)
  AND NOT EXISTS (SELECT 1 FROM business_staff_memberships b WHERE b.staffUserId = u.id)`;
export const catchupReview = adminProcedure
  .input(z.undefined())
  .query(({ ctx }) =>
    guarded(ctx.user.id, async (db, now) => {
      const common = await readCommon(db, now);
      const [count] = await rows<{ total: unknown }>(
        db,
        sql`SELECT COUNT(*) AS total FROM (${candidateBase}) candidates`
      );
      if (!count) throw unavailable();
      const total = integer(count.total);
      const candidates = await rows<Candidate>(
        db,
        sql`SELECT * FROM (${candidateBase}) candidates ORDER BY userId LIMIT ${ENFORCEMENT_REVIEW_LIMIT + 1}`
      );
      if (
        candidates.length > ENFORCEMENT_REVIEW_LIMIT + 1 ||
        total < candidates.length ||
        (total <= ENFORCEMENT_REVIEW_LIMIT && total !== candidates.length)
      )
        throw unavailable();
      const selected = candidates.slice(0, ENFORCEMENT_REVIEW_LIMIT);
      const ids = selected.map(v => integer(v.userId));
      if (ids.some(id => id === 0) || new Set(ids).size !== ids.length)
        throw unavailable();
      // One exact-key batch, never a query for each row. Metadata size is bounded in SQL.
      const records = ids.length
        ? await rows<MetadataRow>(
            db,
            sql`SELECT ${metadataColumns} FROM management_hq_datasets WHERE datasetId IN (${sql.join(
              ids.map(
                id => sql`${`${MEMBERSHIP_ENFORCEMENT_DECISION_PREFIX}${id}`}`
              ),
              sql`, `
            )}) LIMIT ${ENFORCEMENT_REVIEW_LIMIT + 1}`
          )
        : [];
      if (records.length > ids.length) throw unavailable();
      const byKey = new Map<string, MetadataRow>();
      for (const row of records) {
        if (
          typeof row.datasetId !== "string" ||
          !ids.some(
            id =>
              row.datasetId === `${MEMBERSHIP_ENFORCEMENT_DECISION_PREFIX}${id}`
          ) ||
          byKey.has(row.datasetId)
        )
          throw unavailable();
        byKey.set(row.datasetId, row);
      }
      const items = selected.map((row, index) => {
        const userId = ids[index],
          failedAttempts = integer(row.failedAttempts),
          outstandingCount = integer(row.outstandingCount);
        if (
          failedAttempts < 3 ||
          outstandingCount < 1 ||
          row.agentStatus !== "active" ||
          integer(row.paymentExempt) !== 0
        )
          throw unavailable();
        const reasonFlag = row.userReason !== null || row.crmReason !== null;
        const manualReason =
          (row.userReason !== null && row.userReason !== "non_payment") ||
          (row.crmReason !== null && row.crmReason !== "non_payment");
        const historyReviewRequired = integer(row.historyReviewRequired) === 1;
        const decision = decisionEvidence(
          byKey.get(`${MEMBERSHIP_ENFORCEMENT_DECISION_PREFIX}${userId}`),
          userId,
          now,
          failedAttempts,
          outstandingCount
        );
        const blockers = [
          ...(!common.enabled
            ? ["Future rules are disabled or unavailable"]
            : []),
          ...(!common.providerVerified
            ? ["Current provider/queue evidence is unverified"]
            : []),
          ...(common.worker.state !== "completed"
            ? ["Worker completion is missing, stale or needs review"]
            : []),
          ...(row.portalStatus !== "active" || integer(row.isActive) !== 1
            ? ["Portal account is not currently active"]
            : []),
          ...(reasonFlag
            ? [
                manualReason
                  ? "Retained manual/other reason; never cleared by this review"
                  : "Retained non_payment reason; separate correction approval required",
              ]
            : []),
          ...(historyReviewRequired
            ? ["Historical evidence requires separate review"]
            : []),
          ...(integer(row.hasError) !== 0 ||
          !iso(row.lastSyncedAt) ||
          Date.parse(iso(row.lastSyncedAt)!) > now.getTime()
            ? ["Account processing evidence is missing or blocked"]
            : []),
          ...(decision.state !== "recorded"
            ? [
                `Decision evidence is ${decision.state}; no prior authorization inferred`,
              ]
            : []),
          ...(decision.record &&
          ["blocked", "historical_review", "disabled"].includes(
            decision.record.status
          )
            ? [`Recorded decision: ${decision.record.status}`]
            : []),
        ];
        return {
          userId,
          name: row.name,
          uniqueAgentId: row.uniqueAgentId,
          portalStatus: row.portalStatus,
          failedAttempts,
          outstandingCount,
          outstandingPence:
            row.outstandingPence == null ? null : integer(row.outstandingPence),
          reasonFlag,
          manualReason,
          userReason: row.userReason,
          crmReason: row.crmReason,
          historyReviewRequired,
          lastSyncedAt: iso(row.lastSyncedAt),
          decision,
          processingBlocked: blockers.length > 0,
          blockers,
          approvalRequired: true as const,
        };
      });
      return {
        actorId: ctx.user.id,
        readAt: now.toISOString(),
        total,
        limit: ENFORCEMENT_REVIEW_LIMIT,
        truncated: total > items.length,
        items,
        approvalRequired: true as const,
        providerVerified: common.providerVerified,
      };
    })
  );
export const membershipPaymentEnforcementProcedures = {
  enforcementStatus,
  catchupReview,
};
