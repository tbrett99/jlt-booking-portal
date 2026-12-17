import { sql, type SQL } from "drizzle-orm";

export const MEMBERSHIP_ENFORCEMENT_DECISION_PREFIX =
  "membership-enforcement-decision-v1:";
export type MembershipEnforcementDecision = {
  schemaVersion: 1;
  userId: number;
  status:
    | "applied"
    | "deferred"
    | "blocked"
    | "historical_review"
    | "clear"
    | "disabled";
  reasonCode: string;
  triggerEventId: string | null;
  evaluatedAt: string;
  failedAttempts: number;
  outstandingCount: number;
};
export const RETRYABLE_MEMBERSHIP_ENFORCEMENT_REASONS = [
  "missing_records",
  "inconsistent_records",
  "suspension_not_applied",
  "rules_disabled",
] as const;

export function membershipEnforcementDecisionKey(userId: number): string {
  if (!Number.isSafeInteger(userId) || userId < 1)
    throw new Error("Invalid enforcement user ID");
  return `${MEMBERSHIP_ENFORCEMENT_DECISION_PREFIX}${userId}`;
}

/** A malformed decision is never an authorization to retry enforcement. */
export function parseMembershipEnforcementDecision(
  value: unknown,
  expectedUserId: number
): MembershipEnforcementDecision | null {
  if (!Number.isSafeInteger(expectedUserId) || expectedUserId < 1) return null;
  try {
    const v = typeof value === "string" ? JSON.parse(value) : value;
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const keys = [
      "schemaVersion",
      "userId",
      "status",
      "reasonCode",
      "triggerEventId",
      "evaluatedAt",
      "failedAttempts",
      "outstandingCount",
    ];
    if (
      Object.keys(v).length !== keys.length ||
      keys.some(k => !Object.hasOwn(v, k))
    )
      return null;
    if (
      v.schemaVersion !== 1 ||
      v.userId !== expectedUserId ||
      ![
        "applied",
        "deferred",
        "blocked",
        "historical_review",
        "clear",
        "disabled",
      ].includes(v.status) ||
      typeof v.reasonCode !== "string" ||
      !/^[a-z][a-z0-9_]{0,79}$/.test(v.reasonCode) ||
      (v.triggerEventId !== null &&
        (typeof v.triggerEventId !== "string" ||
          !v.triggerEventId ||
          v.triggerEventId !== v.triggerEventId.trim() ||
          v.triggerEventId.length > 100)) ||
      typeof v.evaluatedAt !== "string" ||
      !Number.isFinite(Date.parse(v.evaluatedAt)) ||
      new Date(v.evaluatedAt).toISOString() !== v.evaluatedAt ||
      !Number.isSafeInteger(v.failedAttempts) ||
      v.failedAttempts < 0 ||
      !Number.isSafeInteger(v.outstandingCount) ||
      v.outstandingCount < 0
    )
      return null;
    if (
      ["applied", "deferred"].includes(v.status) &&
      (!v.triggerEventId || v.failedAttempts < 3 || v.outstandingCount < 1)
    )
      return null;
    if (
      v.status === "deferred" &&
      !(RETRYABLE_MEMBERSHIP_ENFORCEMENT_REASONS as readonly string[]).includes(
        v.reasonCode
      )
    )
      return null;
    return v as MembershipEnforcementDecision;
  } catch {
    return null;
  }
}

export type MembershipEnforcementDecisionRow = {
  datasetId: unknown;
  mode: unknown;
  ownerUserId: unknown;
  stateVersion: unknown;
  state: unknown;
};
export function parseMembershipEnforcementDecisionRow(
  row: MembershipEnforcementDecisionRow | null | undefined,
  userId: number
): MembershipEnforcementDecision | null {
  if (
    !row ||
    row.datasetId !== membershipEnforcementDecisionKey(userId) ||
    row.mode !== "live" ||
    row.ownerUserId !== 0 ||
    !Number.isSafeInteger(row.stateVersion) ||
    Number(row.stateVersion) < 1
  )
    return null;
  return parseMembershipEnforcementDecision(row.state, userId);
}

type Executor = { execute(query: SQL): Promise<unknown> };
function rows(result: unknown): MembershipEnforcementDecisionRow[] {
  const value = (result as unknown[])?.[0];
  if (!Array.isArray(value))
    throw new Error("Enforcement decision read unavailable");
  return value;
}
function changed(result: unknown): boolean {
  return (
    Number((result as [{ affectedRows?: number }])[0]?.affectedRows ?? 0) === 1
  );
}

/** Use only with the SQL executor already holding this member's account lock. */
export function createMembershipEnforcementDecisionPersistence(
  executor: Executor,
  userId: number
) {
  const key = membershipEnforcementDecisionKey(userId);
  let loaded: MembershipEnforcementDecisionRow | null | undefined;
  async function load(): Promise<MembershipEnforcementDecision | null> {
    const found = rows(
      await executor.execute(
        sql`SELECT datasetId, mode, ownerUserId, stateVersion, state FROM management_hq_datasets WHERE datasetId = ${key} FOR UPDATE`
      )
    );
    if (found.length > 1)
      throw new Error("Invalid enforcement decision metadata");
    loaded = found[0] ?? null;
    const decision = parseMembershipEnforcementDecisionRow(loaded, userId);
    if (loaded && !decision)
      throw new Error("Invalid enforcement decision metadata");
    return decision;
  }
  async function save(decision: MembershipEnforcementDecision): Promise<void> {
    if (!parseMembershipEnforcementDecision(decision, userId))
      throw new Error("Invalid enforcement decision");
    if (loaded === undefined) await load();
    if (loaded && !parseMembershipEnforcementDecisionRow(loaded, userId))
      throw new Error("Invalid enforcement decision metadata");
    const state = JSON.stringify(decision);
    if (!loaded) {
      const inserted = await executor.execute(
        sql`INSERT INTO management_hq_datasets (datasetId, mode, ownerUserId, stateVersion, state, updatedAt) VALUES (${key}, 'live', 0, 1, ${state}, UTC_TIMESTAMP(3))`
      );
      if (!changed(inserted))
        throw new Error("Enforcement decision was not saved");
      loaded = {
        datasetId: key,
        mode: "live",
        ownerUserId: 0,
        stateVersion: 1,
        state,
      };
    } else {
      const revision = Number(loaded.stateVersion);
      if (revision >= 2_147_483_647)
        throw new Error("Enforcement decision revision exhausted");
      const updated = await executor.execute(
        sql`UPDATE management_hq_datasets SET stateVersion = ${revision + 1}, state = ${state}, updatedAt = UTC_TIMESTAMP(3) WHERE datasetId = ${key} AND mode = 'live' AND ownerUserId = 0 AND stateVersion = ${revision}`
      );
      if (!changed(updated))
        throw new Error("Enforcement decision changed during processing");
      loaded = { ...loaded, stateVersion: revision + 1, state };
    }
  }
  return { load, save };
}
