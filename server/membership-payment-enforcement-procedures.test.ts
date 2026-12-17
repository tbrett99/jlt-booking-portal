import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import type { TrpcContext } from "./_core/context";
const state = vi.hoisted(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "GOCARDLESS_ACCESS_TOKEN",
    "RESEND_API_KEY",
    "MEMBERSHIP_PAYMENT_ENFORCEMENT_WORKER_ENABLED",
  ])
    delete process.env[key];
  return { getDb: vi.fn(), execute: vi.fn(), transaction: vi.fn() };
});
// Only the database transport is isolated. All real procedures, validators and middleware are loaded.
vi.mock("./db", async importOriginal => ({
  ...(await importOriginal<typeof import("./db")>()),
  getDb: state.getDb,
  getRawDbPool: vi.fn(() => {
    throw new Error("External database forbidden");
  }),
}));
import { membershipPaymentsRouter } from "./membership-payment-issues-router";
import { membershipPaymentEnforcementProcedures } from "./membership-payment-enforcement-procedures";
import { router } from "./_core/trpc";
const applicationRouter = router({
  membershipPayments: membershipPaymentsRouter,
});
const dialect = new MySqlDialect();
const now = new Date("2026-12-17T11:00:00.000Z");
const workerKey = "membership-payment-worker-v1";
const decisionKey = (id: number) => `membership-enforcement-decision-v1:${id}`;
const actor = () => ({
  id: 7,
  role: "admin",
  isActive: 1,
  portalStatus: "active",
  mustChangePassword: 0,
  email: "admin@example.invalid",
  archived: 0,
  delegated: 0,
});
const decision = (id = 42, override = {}) => ({
  schemaVersion: 1,
  userId: id,
  status: "deferred",
  reasonCode: "rules_disabled",
  triggerEventId: "EV-3",
  evaluatedAt: now.toISOString(),
  failedAttempts: 3,
  outstandingCount: 2,
  ...override,
});
const worker = (override = {}) => ({
  schemaVersion: 1,
  lastStartedAt: "2026-12-17T10:59:00.000Z",
  lastFinishedAt: now.toISOString(),
  lastSuccessfulAt: now.toISOString(),
  status: "completed",
  runId: "synthetic-run",
  processedEvents: 5,
  failedEvents: 0,
  pendingEvents: 0,
  errorCode: null,
  ...override,
});
const metadata = (key: string, value: unknown, override = {}) => ({
  datasetId: key,
  mode: "live",
  ownerUserId: 0,
  stateVersion: 1,
  stateBytes: JSON.stringify(value).length,
  state: JSON.stringify(value),
  ...override,
});
const candidate = (override = {}) => ({
  userId: 42,
  name: "Fictional Threshold Agent",
  uniqueAgentId: "TEST-42",
  portalStatus: "active",
  agentStatus: "active",
  isActive: 1,
  paymentExempt: 0,
  userReason: null,
  crmReason: null,
  failedAttempts: 3,
  outstandingCount: 2,
  outstandingPence: 17400,
  historyReviewRequired: 0,
  lastSyncedAt: now,
  hasError: 0,
  ...override,
});
let authority: ReturnType<typeof actor>;
let workerRows: unknown[];
let decisionRows: unknown[];
let candidates: ReturnType<typeof candidate>[];
let total: number | string;
let decisionTotal: number | string;
let queue: { pendingEvents: unknown; failedEvents: unknown };
let control: unknown[];
let actorReads: number;
let failAt = "";
let revokeAt = 0;
let queries: { sql: string; params: unknown[] }[];
function caller(role: string | null = "admin", id = 7, email?: string) {
  // The global read-only guard sees the application's fully qualified path.
  return applicationRouter.createCaller({
    user: role ? { id, role, email } : null,
    req: {},
    res: {},
  } as unknown as TrpcContext).membershipPayments;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.clearAllMocks();
  authority = actor();
  actorReads = 0;
  failAt = "";
  revokeAt = 0;
  queries = [];
  workerRows = [];
  decisionRows = [];
  candidates = [candidate()];
  total = 1;
  decisionTotal = 0;
  queue = { pendingEvents: 0, failedEvents: 0 };
  control = [
    {
      enabled: 0,
      activatedAt: null,
      lastSuccessAt: now,
      lastEventSyncAt: now,
      hasError: 0,
    },
  ];
  state.execute.mockImplementation(async (query: SQL) => {
    const rendered = dialect.sqlToQuery(query);
    queries.push(rendered);
    const text = rendered.sql;
    if (text.includes("FROM users u WHERE u.id")) {
      actorReads++;
      if (actorReads === revokeAt) authority.isActive = 0;
      return [[authority], []];
    }
    if (failAt && text.includes(failAt))
      throw new Error("SECRET provider/database diagnostic must not escape");
    if (text.includes("FROM membership_payment_control")) return [control, []];
    if (text.includes("FROM membership_payment_inbox")) return [[queue], []];
    if (
      text.includes("FROM management_hq_datasets") &&
      rendered.params.includes(workerKey)
    )
      return [workerRows, []];
    if (text.includes("SELECT COUNT(*) AS total FROM management_hq_datasets"))
      return [[{ total: decisionTotal }], []];
    if (text.includes("FROM management_hq_datasets")) return [decisionRows, []];
    if (text.includes("SELECT COUNT(*) AS total FROM (SELECT"))
      return [[{ total }], []];
    if (text.includes("candidates ORDER BY userId")) return [candidates, []];
    throw new Error(`Unexpected SQL: ${text}`);
  });
  const db = { execute: state.execute, transaction: state.transaction };
  state.transaction.mockImplementation(
    async (work: (value: unknown) => Promise<unknown>) => work(db)
  );
  state.getDb.mockResolvedValue(db);
});
import { afterEach } from "vitest";
afterEach(() => vi.useRealTimers());
describe("real membershipPayments enforcement read procedures", () => {
  it("integrates the exact named no-input queries and no mutation", async () => {
    for (const [name, procedure] of Object.entries(
      membershipPaymentEnforcementProcedures
    )) {
      expect(membershipPaymentsRouter._def.procedures[name]).toBe(procedure);
      expect(procedure._def.type).toBe("query");
    }
    await expect((caller().enforcementStatus as any)({})).rejects.toMatchObject(
      { code: "BAD_REQUEST" }
    );
    await expect(
      (caller().catchupReview as any)({ userId: 42 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(state.getDb).not.toHaveBeenCalled();
  });
  it.each([null, "agent"])("blocks %s before a database read", async role => {
    await expect(caller(role).enforcementStatus()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(caller(role).catchupReview()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(state.getDb).not.toHaveBeenCalled();
  });
  it.each(["admin", "super_admin"])(
    "allows freshly active %s and checks before/inside/after the snapshot",
    async role => {
      authority.role = role;
      const data = await caller(role).enforcementStatus();
      expect(data).toMatchObject({
        actorId: 7,
        enabled: false,
        worker: { state: "not_started", stale: true },
        catchupApprovalRequired: true,
      });
      expect(actorReads).toBe(4);
      expect(state.transaction.mock.calls[0][1]).toEqual({
        isolationLevel: "repeatable read",
        accessMode: "read only",
        withConsistentSnapshot: true,
      });
      expect(queries.every(query => query.sql.startsWith("SELECT"))).toBe(true);
    }
  );
  it.each([
    { isActive: 0 },
    { role: "agent" },
    { mustChangePassword: 1 },
    { portalStatus: "suspended" },
    { archived: 1 },
    { delegated: 1 },
    { id: 8 },
  ])("rejects freshly invalid authority %j", async change => {
    Object.assign(authority, change);
    await expect(caller().enforcementStatus()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(queries).toHaveLength(1);
  });
  it("retains the approved active read-only Super Admin bot's full evidence reads without granting writes", async () => {
    const email = "1t0pbsh3@mail.grokbot.com";
    Object.assign(authority, {
      role: "super_admin",
      email,
      portalStatus: "onboarding",
    });
    const bot = caller("super_admin", 7, email);
    expect(await bot.enforcementStatus()).toMatchObject({
      actorId: 7,
      enabled: false,
      worker: { state: "not_started" },
    });
    expect(await bot.catchupReview()).toMatchObject({
      actorId: 7,
      total: 1,
      approvalRequired: true,
    });
    expect(actorReads).toBe(8);
    await expect(
      bot.setAutomation({
        enabled: true,
        confirmation: "ENABLE FUTURE PAYMENT RULES",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(queries.every(query => query.sql.startsWith("SELECT"))).toBe(true);
  });
  it.each([2, 3, 4])(
    "rejects authority revocation at guard %i without returning private data",
    async n => {
      revokeAt = n;
      await expect(caller().catchupReview()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
  );
  it("rechecks authority after a failing private read and suppresses diagnostic errors", async () => {
    failAt = "FROM membership_payment_inbox";
    await expect(caller().enforcementStatus()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: expect.not.stringContaining("SECRET"),
    });
    expect(actorReads).toBe(4);
    actorReads = 0;
    revokeAt = 4;
    await expect(caller().enforcementStatus()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it("distinguishes real worker completion from queue/email/control success", async () => {
    workerRows = [metadata(workerKey, worker())];
    expect((await caller().enforcementStatus()).worker.state).toBe("completed");
    queue.failedEvents = 134;
    const data = await caller().enforcementStatus();
    expect(data.worker.state).toBe("completed");
    expect(data.providerVerified).toBe(false);
    expect(data.failedEvents).toBe(134);
    expect(data.enabled).toBe(false);
  });
  it.each([
    [
      "stale",
      worker({
        lastStartedAt: "2026-12-17T09:00:00.000Z",
        lastFinishedAt: "2026-12-17T09:01:00.000Z",
        lastSuccessfulAt: "2026-12-17T09:01:00.000Z",
      }),
    ],
    [
      "running",
      worker({
        status: "running",
        lastFinishedAt: null,
        lastSuccessfulAt: "2026-12-17T10:58:00.000Z",
      }),
    ],
    [
      "failed",
      worker({
        status: "failed",
        errorCode: "RECONCILIATION_FAILED",
        lastSuccessfulAt: null,
      }),
    ],
    [
      "review_required",
      worker({
        status: "review_required",
        errorCode: "RECOVERY_REVIEW_REQUIRED",
        failedEvents: 134,
        lastSuccessfulAt: null,
      }),
    ],
    ["unknown", worker({ lastSuccessfulAt: "2026-12-17T12:00:00.000Z" })],
    ["unknown", worker({ errorCode: "SECRET_TOKEN_123" })],
    ["unknown", worker({ extra: true })],
  ])("reports worker %s honestly", async (expected, record) => {
    workerRows = [metadata(workerKey, record)];
    const data = await caller().enforcementStatus();
    expect(data.worker.state).toBe(expected);
    if (expected === "unknown") expect(data.worker.record).toBeNull();
  });
  it.each([
    { mode: "sample" },
    { ownerUserId: 7 },
    { datasetId: "MEMBERSHIP-PAYMENT-WORKER-V1" },
    { stateVersion: 0 },
    { stateBytes: 4097 },
    { state: "not-json" },
  ])(
    "does not trust misbound or malformed worker metadata %j",
    async change => {
      workerRows = [metadata(workerKey, worker(), change)];
      expect((await caller().enforcementStatus()).worker).toMatchObject({
        state: "unknown",
        record: null,
      });
    }
  );
  it("counts all decision keys exactly but labels only the bounded inspected statuses", async () => {
    decisionTotal = "105";
    decisionRows = Array.from({ length: 101 }, (_, i) =>
      metadata(decisionKey(i + 1), decision(i + 1))
    );
    const data = await caller().enforcementStatus();
    expect(data.decisions).toMatchObject({
      total: 105,
      shown: 100,
      truncated: true,
      counts: { deferred: 100 },
    });
    expect(
      queries.find(query => query.sql.includes("ORDER BY datasetId"))?.params
    ).toContain(101);
  });
  it("labels malformed, stale, cross-ID and wrong-owner decisions, not applied authorizations", async () => {
    decisionTotal = 4;
    decisionRows = [
      metadata(decisionKey(42), decision(9)),
      metadata(
        decisionKey(43),
        decision(43, { evaluatedAt: "2026-01-01T00:00:00.000Z" })
      ),
      metadata(decisionKey(44), decision(44), { ownerUserId: 7 }),
      metadata(decisionKey(45), decision(45)),
    ];
    expect((await caller().enforcementStatus()).decisions.counts).toMatchObject(
      { stale: 1, unknown: 2, deferred: 1 }
    );
  });
  it("returns active threshold review with retained reasons, history and current processing blockers", async () => {
    queue.failedEvents = 134;
    candidates = [
      candidate({
        crmReason: "non_payment",
        historyReviewRequired: 1,
        outstandingPence: null,
      }),
    ];
    const data = await caller().catchupReview();
    expect(data).toMatchObject({
      total: 1,
      truncated: false,
      approvalRequired: true,
    });
    expect(data.items[0]).toMatchObject({
      name: "Fictional Threshold Agent",
      userId: 42,
      failedAttempts: 3,
      outstandingPence: null,
      reasonFlag: true,
      manualReason: false,
      historyReviewRequired: true,
      processingBlocked: true,
      decision: { state: "missing" },
    });
    expect(data.items[0].blockers.join(" ")).toContain(
      "separate correction approval"
    );
    expect(data.items[0].blockers.join(" ")).toContain("Historical");
  });
  it.each(["", "manual", " arbitrary retained flag "])(
    "preserves %j reason as non-NULL/manual protected",
    async reason => {
      candidates = [candidate({ userReason: reason })];
      expect((await caller().catchupReview()).items[0]).toMatchObject({
        userReason: reason,
        reasonFlag: true,
        manualReason: true,
        processingBlocked: true,
      });
    }
  );
  it("joins names and current account evidence in one bounded selection and batches all exact decision keys", async () => {
    total = 105;
    candidates = Array.from({ length: 101 }, (_, i) =>
      candidate({ userId: i + 1 })
    );
    decisionRows = Array.from({ length: 100 }, (_, i) =>
      metadata(decisionKey(i + 1), decision(i + 1))
    );
    const data = await caller().catchupReview();
    expect(data.items).toHaveLength(100);
    expect(data.total).toBe(105);
    expect(data.truncated).toBe(true);
    const selections = queries.filter(query =>
      query.sql.includes("candidates ORDER BY")
    );
    expect(selections).toHaveLength(1);
    expect(selections[0].sql).toContain("LEFT JOIN agent_crm_profiles");
    expect(selections[0].sql).toContain(
      "a.failedAttempts >= 3 AND a.outstandingCount > 0"
    );
    expect(selections[0].sql).toContain("COALESCE(p.paymentExempt, 0) = 0");
    expect(selections[0].sql).toContain(
      "NOT EXISTS (SELECT 1 FROM agent_record_merges"
    );
    const batches = queries.filter(query => query.sql.includes("datasetId IN"));
    expect(batches).toHaveLength(1);
    expect(batches[0].params).toContain(decisionKey(1));
    expect(batches[0].params).toContain(decisionKey(100));
    expect(queries).toHaveLength(10);
  });
  it("says approval required even with a current recorded decision and no listed blocker", async () => {
    control = [
      {
        enabled: 1,
        activatedAt: now,
        lastSuccessAt: now,
        lastEventSyncAt: now,
        hasError: 0,
      },
    ];
    workerRows = [metadata(workerKey, worker())];
    decisionRows = [metadata(decisionKey(42), decision(42))];
    const row = (await caller().catchupReview()).items[0];
    expect(row).toMatchObject({
      processingBlocked: false,
      approvalRequired: true,
      decision: { state: "recorded" },
    });
    expect(row).not.toHaveProperty("readyToExecute");
  });
  it("marks count-mismatched or old decisions stale", async () => {
    decisionRows = [
      metadata(decisionKey(42), decision(42, { outstandingCount: 1 })),
    ];
    expect((await caller().catchupReview()).items[0].decision.state).toBe(
      "stale"
    );
  });
  it("does not turn missing storage, failed/malformed aggregate or duplicate identity into empty success", async () => {
    state.getDb.mockResolvedValueOnce(null);
    await expect(caller().catchupReview()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    total = "bad";
    await expect(caller().catchupReview()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    total = 2;
    candidates = [candidate(), candidate()];
    await expect(caller().catchupReview()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });
});
