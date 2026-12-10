import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { TrpcContext } from "./_core/context";
import { agentEngagementCases, type User } from "../drizzle/schema";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(), getRawDbPool: vi.fn(), notify: vi.fn(), email: vi.fn(),
  storage: vi.fn(), award: vi.fn(), rule: vi.fn(), alerts: vi.fn(), archives: vi.fn(),
}));
vi.mock("./db", () => ({ getDb: mocks.getDb, getRawDbPool: mocks.getRawDbPool, createInAppNotification: mocks.notify }));
vi.mock("./email", () => ({ sendDirectEmail: mocks.email }));
vi.mock("./storage", () => ({ storagePut: mocks.storage }));
vi.mock("./momentum", () => ({ awardMomentum: mocks.award, getMomentumRule: mocks.rule }));
vi.mock("./academy-email-alerts", () => ({ dispatchAcademyEmailAlerts: mocks.alerts }));
vi.mock("./agent-merge-identity", () => ({ getArchivedAgentMergeIds: mocks.archives }));

import { agentDevelopmentRouter } from "./agent-development-router";

const statuses = ["active", "waiting", "monitoring", "closed", "one_to_one_required"] as const;
const followUp = new Date("2026-12-15T10:00:00Z");
const learner = { id: 12, name: "Current learner" };
const caseRecord = {
  id: 32, agentId: learner.id, status: "active", ownerId: 18,
  riskReason: "Needs learning support", nextFollowUpAt: followUp,
  closedAt: null, closedById: null,
};
const dialect = new MySqlDialect();
let rows: unknown[][];
let predicates: { sql: string; params: unknown[] }[];
let auditRecords: any[];
let nativeWrites: { sql: string; params: unknown[] }[];
let existingCases: { id: number }[];

function fakeDb() {
  return {
    select: vi.fn(() => {
      const response = rows.shift();
      if (!response) throw new Error("Unexpected DB query in synthetic-only engagement suite");
      const query: any = {
        from: () => query, innerJoin: () => query, leftJoin: () => query,
        where: (predicate: any) => {
          if (predicate) predicates.push(dialect.sqlToQuery(predicate));
          return query;
        },
        orderBy: () => query,
        limit: async () => response,
        then: (resolve: (value: unknown[]) => unknown, reject: (error: unknown) => unknown) => Promise.resolve(response).then(resolve, reject),
      };
      return query;
    }),
    insert: vi.fn(() => ({ values: async (record: unknown) => { auditRecords.push(record); } })),
  };
}
function caller(role: User["role"] = "admin") {
  const user = { id: 7, role, name: "Case staff", isActive: true, portalStatus: "active", mustChangePassword: false } as User;
  return agentDevelopmentRouter.createCaller({ user, req: {}, res: {} } as TrpcContext).admin;
}
function authorised(...responses: unknown[][]) {
  rows.push([], [{ id: 88, staffRole: "agent_engagement" }], [{
    role: "agent", isActive: true, portalStatus: "active", mustChangePassword: false,
    crmStatus: "active", archiveId: null,
  }], ...responses);
}
function expectCurrentLearnerScope() {
  const predicate = [...predicates].reverse().find(value => value.sql.includes("portalStatus"))!;
  expect(predicate.sql).toContain("portalStatus");
  expect(predicate.sql).toContain("isActive");
  expect(predicate.sql).toContain("agentStatus");
  expect(predicate.sql).toContain("not in");
  expect(predicate.params).toContain("agent");
  expect(predicate.params).toContain(99);
}

beforeEach(() => {
  vi.clearAllMocks();
  rows = []; predicates = []; auditRecords = []; nativeWrites = []; existingCases = [];
  mocks.getDb.mockResolvedValue(fakeDb());
  mocks.archives.mockResolvedValue([99]);
  mocks.getRawDbPool.mockResolvedValue({ execute: vi.fn(async (sql: string, params: unknown[] = []) => {
    nativeWrites.push({ sql, params });
    if (sql.startsWith("SELECT id, role, name")) return [[{ ...learner, role: "agent" }]];
    if (sql.startsWith("SELECT id FROM agent_engagement_cases")) return [existingCases];
    if (sql.trim().startsWith("INSERT")) return [{ insertId: 61, affectedRows: 1 }];
    if (sql.trim().startsWith("UPDATE")) return [{ affectedRows: 1 }];
    throw new Error(`Unexpected native SQL: ${sql}`);
  }) });
});
afterEach(() => {
  expect(mocks.email).not.toHaveBeenCalled();
  expect(mocks.alerts).not.toHaveBeenCalled();
  expect(mocks.notify).not.toHaveBeenCalled();
  expect(mocks.storage).not.toHaveBeenCalled();
  expect(mocks.award).not.toHaveBeenCalled();
  expect(nativeWrites.map(write => write.sql).join(" ")).not.toMatch(/calendar|bookings|payment|commission/i);
});

describe("1:1 required engagement status through the actual router (synthetic DB only)", () => {
  it("appends the schema value without changing existing order or the active create default", async () => {
    expect(agentEngagementCases.status.enumValues).toEqual(statuses);
    expect(agentEngagementCases.status.default).toBe("active");
    expect(await caller().createEngagementCase({ agentId: learner.id, riskReason: caseRecord.riskReason })).toEqual({ id: 61 });
    const insert = nativeWrites.find(write => write.sql.startsWith("INSERT INTO agent_engagement_cases"))!;
    expect(insert.sql).not.toContain("status");
    expect(insert.params).toEqual([learner.id, caseRecord.riskReason, 7, 7, null]);
    expect(nativeWrites.find(write => write.sql.startsWith("SELECT id FROM agent_engagement_cases"))!.params).toEqual([learner.id, "closed"]);
  });

  it("keeps any existing open case, including 1:1 required, a create conflict", async () => {
    existingCases = [{ id: caseRecord.id }];
    await expect(caller().createEngagementCase({ agentId: learner.id, riskReason: caseRecord.riskReason })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(nativeWrites.every(write => write.sql.startsWith("SELECT"))).toBe(true);
    expect(nativeWrites.at(-1)!.params).toEqual([learner.id, "closed"]);
  });

  it.each(statuses)("filters exactly %s and keeps the latest matching interaction", async status => {
    const cases = statuses.map((value, index) => ({ case: { ...caseRecord, id: index + 1, status: value }, agent: learner, profile: null }));
    const selected = cases.find(row => row.case.status === status)!;
    rows.push(cases, [{ id: 54, caseId: selected.case.id, summary: "Latest check-in" }]);
    const result = await caller().engagementCases({ status });
    expect(result).toHaveLength(1);
    expect(result[0].case.status).toBe(status);
    expect(result[0].latestInteraction).toMatchObject({ id: 54, caseId: selected.case.id });
    expect(nativeWrites).toHaveLength(0);
  });

  it.each(["all", "default", "omitted"] as const)("preserves the %s list behavior", async mode => {
    const cases = statuses.map((status, index) => ({ case: { ...caseRecord, id: index + 1, status }, agent: learner, profile: null }));
    rows.push(cases, []);
    const result = await caller().engagementCases(mode === "all" ? { status: "all" } : mode === "default" ? {} : undefined);
    expect(result.map(row => row.case.status)).toEqual(mode === "default" ? ["active"] : statuses);
  });

  describe.each(["admin", "agent"] as const)("%s status persistence", role => {
    it.each(statuses)("updates %s with existing owner, risk, follow-up and closure semantics", async status => {
      if (role === "agent") authorised([caseRecord], [learner]);
      else rows.push([caseRecord]);
      expect(await caller(role).updateEngagementCase({ caseId: 32, status })).toEqual({ success: true });
      const write = nativeWrites[0];
      expect(write.sql).toContain("SET status = ?, ownerId = ?, nextFollowUpAt = ?, riskReason = ?, closedAt = ?, closedById = ?");
      expect(write.params).toEqual([status, 18, status === "closed" ? null : followUp, caseRecord.riskReason,
        status === "closed" ? expect.any(Date) : null, status === "closed" ? 7 : null, 32]);
      expect(nativeWrites).toHaveLength(1);
      if (role === "agent") {
        expectCurrentLearnerScope();
        expect(auditRecords[0]).toMatchObject({ actorId: 7, action: "engagement.case.update", metadata: { caseId: 32, targetUserId: 12, status } });
      } else expect(auditRecords).toHaveLength(0);
    });

    it.each(statuses)("logs %s with unchanged CRM mirroring and closure semantics", async status => {
      if (role === "agent") authorised([caseRecord], [learner]);
      else rows.push([caseRecord]);
      expect(await caller(role).logEngagementInteraction({ caseId: 32, channel: "email", summary: "Discussed learning support", outcome: "Arrange support", nextFollowUpAt: followUp, status })).toEqual({ success: true });
      expect(nativeWrites[0].sql).toContain("INSERT INTO agent_engagement_interactions");
      expect(nativeWrites[0].params).toEqual([32, 12, 7, "email", "Discussed learning support", "Arrange support", expect.any(Date), followUp]);
      expect(nativeWrites[1].sql).toContain("SET status = ?, lastContactAt = ?, nextFollowUpAt = ?, outcome = ?, closedAt = ?, closedById = ?");
      expect(nativeWrites[1].params).toEqual([status, expect.any(Date), status === "closed" ? null : followUp,
        "Arrange support", status === "closed" ? expect.any(Date) : null, status === "closed" ? 7 : null, 32]);
      if (role === "admin") {
        expect(nativeWrites).toHaveLength(3);
        expect(nativeWrites[2].sql).toContain("INSERT INTO agent_crm_notes");
        expect(nativeWrites[2].params).toEqual([12, 7, "Case staff", `[Engagement · email] Discussed learning support\nOutcome: Arrange support\nNext follow-up: ${followUp.toLocaleDateString("en-GB")}`]);
        expect(auditRecords).toHaveLength(0);
      } else {
        expectCurrentLearnerScope();
        expect(nativeWrites).toHaveLength(2);
        expect(auditRecords[0]).toMatchObject({ actorId: 7, action: "engagement.interaction.log", metadata: { caseId: 32, targetUserId: 12, channel: "email", status } });
      }
    });
  });

  it.each(["engagementCases", "updateEngagementCase", "logEngagementInteraction"] as const)("rejects unknown raw status in %s before persistence", async endpoint => {
    const input = { caseId: 32, channel: "call", summary: "Learning check-in", status: "one-to-one-required" };
    await expect(caller()[endpoint](input as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(mocks.getRawDbPool).not.toHaveBeenCalled();
    expect(auditRecords).toHaveLength(0);
  });

  it.each(["engagementCases", "updateEngagementCase", "logEngagementInteraction"] as const)("does not grant ordinary agents %s access for the new status", async endpoint => {
    rows.push([], []);
    const input = { caseId: 32, channel: "call", summary: "Learning check-in", status: "one_to_one_required" };
    await expect(caller("agent")[endpoint](input as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getRawDbPool).not.toHaveBeenCalled();
    expect(auditRecords).toHaveLength(0);
  });

  it.each(["updateEngagementCase", "logEngagementInteraction"] as const)("blocks unavailable learners in %s before writes or audit", async endpoint => {
    authorised([{ ...caseRecord, agentId: 99 }], []);
    const input = { caseId: 32, channel: "call", summary: "Learning check-in", status: "one_to_one_required" };
    await expect(caller("agent")[endpoint](input as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expectCurrentLearnerScope();
    expect(mocks.getRawDbPool).not.toHaveBeenCalled();
    expect(auditRecords).toHaveLength(0);
  });

  it("keeps restricted list scope and DTO boundaries for 1:1 required cases", async () => {
    authorised([{ case: { ...caseRecord, status: "one_to_one_required" }, agent: { ...learner, email: "private@example.test" }, profile: { trainingStage: "Training", adminNotes: "private" } }], []);
    const result = await caller("agent").engagementCases({ status: "one_to_one_required" });
    expectCurrentLearnerScope();
    expect(result[0].agent).toEqual(learner);
    expect(result[0].profile).toEqual({ trainingStage: "Training" });
    expect(nativeWrites).toHaveLength(0);
  });

  it("does not allow new-status updates to bypass owner assignment boundaries", async () => {
    authorised([caseRecord], [learner]);
    await expect(caller("agent").updateEngagementCase({ caseId: 32, status: "one_to_one_required", ownerId: 90 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getRawDbPool).not.toHaveBeenCalled();
    expect(auditRecords).toHaveLength(0);
  });
});
