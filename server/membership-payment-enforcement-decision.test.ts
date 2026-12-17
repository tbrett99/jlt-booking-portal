import { describe, expect, it } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  createMembershipEnforcementDecisionPersistence,
  membershipEnforcementDecisionKey,
  parseMembershipEnforcementDecision,
  parseMembershipEnforcementDecisionRow,
  type MembershipEnforcementDecision,
  type MembershipEnforcementDecisionRow,
} from "./membership-payment-enforcement-decision";

const decision: MembershipEnforcementDecision = {
  schemaVersion: 1,
  userId: 7,
  status: "deferred",
  reasonCode: "missing_records",
  triggerEventId: "EV-3",
  evaluatedAt: "2026-12-17T11:00:00.000Z",
  failedAttempts: 3,
  outstandingCount: 1,
};
const row: MembershipEnforcementDecisionRow = {
  datasetId: membershipEnforcementDecisionKey(7),
  mode: "live",
  ownerUserId: 0,
  stateVersion: 1,
  state: decision,
};
function fixture(initial: MembershipEnforcementDecisionRow | null = null) {
  let current = structuredClone(initial);
  let affectedRows = 1;
  const trace: { sql: string; params: unknown[] }[] = [];
  const persistence = createMembershipEnforcementDecisionPersistence(
    {
      async execute(query) {
        const q = new MySqlDialect().sqlToQuery(query);
        trace.push(q);
        if (q.sql.startsWith("SELECT"))
          return [current ? [structuredClone(current)] : [], []];
        if (affectedRows === 1) {
          if (q.sql.startsWith("INSERT"))
            current = {
              datasetId: q.params[0],
              mode: "live",
              ownerUserId: 0,
              stateVersion: 1,
              state: q.params[1],
            };
          else
            current = {
              ...current!,
              stateVersion: q.params[0],
              state: q.params[1],
            };
        }
        return [{ affectedRows }, []];
      },
    },
    7
  );
  return {
    persistence,
    trace,
    get row() {
      return current;
    },
    failCas() {
      affectedRows = 0;
    },
  };
}

describe("membership enforcement decision contract", () => {
  it("accepts only the exact versioned shared JSON and account key", () => {
    expect(membershipEnforcementDecisionKey(7)).toBe(
      "membership-enforcement-decision-v1:7"
    );
    expect(
      parseMembershipEnforcementDecision(JSON.stringify(decision), 7)
    ).toEqual(decision);
    expect(parseMembershipEnforcementDecisionRow(row, 7)).toEqual(decision);
    expect(parseMembershipEnforcementDecision(null, 7)).toBeNull();
  });
  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid user key %s",
    id => {
      expect(() => membershipEnforcementDecisionKey(id)).toThrow();
    }
  );
  it.each([
    { schemaVersion: 2 },
    { userId: 8 },
    { status: "ready" },
    { reasonCode: "raw private error" },
    { reasonCode: "" },
    { triggerEventId: " " },
    { triggerEventId: "e".repeat(101) },
    { evaluatedAt: "not-a-time" },
    { evaluatedAt: "2026-12-17" },
    { failedAttempts: -1 },
    { failedAttempts: 2 },
    { outstandingCount: 0 },
    { outstandingCount: 1.5 },
    { triggerEventId: null },
    { reasonCode: "payment_exempt" },
    { arbitrary: "field" },
  ])("rejects malformed or nonretryable deferred state %j", patch => {
    expect(
      parseMembershipEnforcementDecision({ ...decision, ...patch }, 7)
    ).toBeNull();
  });
  it.each([
    "schemaVersion",
    "userId",
    "status",
    "reasonCode",
    "triggerEventId",
    "evaluatedAt",
    "failedAttempts",
    "outstandingCount",
  ])("rejects missing required field %s", key => {
    const incomplete = { ...decision } as Record<string, unknown>;
    delete incomplete[key];
    expect(parseMembershipEnforcementDecision(incomplete, 7)).toBeNull();
  });
  it.each([
    { datasetId: "membership-enforcement-decision-v1:8" },
    { mode: "sample" },
    { ownerUserId: 7 },
    { ownerUserId: "0" },
    { stateVersion: 0 },
    { stateVersion: "1" },
    { state: "{broken" },
  ])("guards storage metadata %j", patch => {
    expect(
      parseMembershipEnforcementDecisionRow({ ...row, ...patch }, 7)
    ).toBeNull();
  });
  it.each([
    "applied",
    "blocked",
    "historical_review",
    "clear",
    "disabled",
  ] as const)("reads status %s without treating it as retryable", status => {
    const value = { ...decision, status, reasonCode: "review_required" };
    expect(parseMembershipEnforcementDecision(value, 7)).toEqual(value);
  });
  it("does not turn absent storage into prior deferred authorization", async () => {
    const f = fixture();
    expect(await f.persistence.load()).toBeNull();
    expect(f.trace[0]).toMatchObject({
      sql: "SELECT datasetId, mode, ownerUserId, stateVersion, state FROM management_hq_datasets WHERE datasetId = ? FOR UPDATE",
      params: [row.datasetId],
    });
  });
  it("inserts then updates using the same executor and exact mode/owner/revision guard", async () => {
    const f = fixture();
    await f.persistence.save(decision);
    const applied = {
      ...decision,
      status: "applied" as const,
      reasonCode: "suspended_non_payment",
    };
    await f.persistence.save(applied);
    expect(f.trace).toHaveLength(3);
    expect(f.trace[1].params).toEqual([
      row.datasetId,
      JSON.stringify(decision),
    ]);
    expect(f.trace[2].sql).toContain(
      "AND mode = 'live' AND ownerUserId = 0 AND stateVersion = ?"
    );
    expect(f.trace[2].params).toEqual([
      2,
      JSON.stringify(applied),
      row.datasetId,
      1,
    ]);
    expect(parseMembershipEnforcementDecisionRow(f.row, 7)).toEqual(applied);
  });
  it.each([
    { ...row, ownerUserId: 8 },
    { ...row, state: { ...decision, userId: 8 } },
    { ...row, mode: "sample" },
    { ...row, state: "invalid" },
  ])("never overwrites corrupt/wrong-actor metadata %j", async value => {
    const f = fixture(value);
    await expect(f.persistence.load()).rejects.toThrow(
      "Invalid enforcement decision metadata"
    );
    await expect(f.persistence.save(decision)).rejects.toThrow();
    expect(f.trace.every(q => q.sql.startsWith("SELECT"))).toBe(true);
  });
  it("propagates CAS failure rather than claiming enforcement success", async () => {
    const f = fixture(row);
    await f.persistence.load();
    f.failCas();
    await expect(f.persistence.save(decision)).rejects.toThrow(
      "changed during processing"
    );
  });
  it("propagates insert failure and rejects wrong-account writes", async () => {
    const f = fixture();
    f.failCas();
    await expect(f.persistence.save(decision)).rejects.toThrow("not saved");
    await expect(
      f.persistence.save({ ...decision, userId: 8 })
    ).rejects.toThrow("Invalid enforcement decision");
  });
});
