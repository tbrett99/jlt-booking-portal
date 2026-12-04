import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import type { TrpcContext } from "./_core/context";
import type { PaymentFollowupSaveInput } from "../shared/payment-followups";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  execute: vi.fn(),
  archived: vi.fn(),
}));
vi.mock("./db", () => ({ getDb: mocks.getDb }));
vi.mock("./agent-merge-identity", () => ({
  getArchivedAgentMergeIds: mocks.archived,
}));
vi.mock("./membership-payment-control-procedures", () => ({
  membershipPaymentControlProcedures: {},
}));
vi.mock("./payment-followup-digest-procedures", () => ({
  paymentFollowupDigestProcedures: {},
}));
import { membershipPaymentsRouter } from "./membership-payment-issues-router";
import { loadPaymentFollowupSummaries } from "./payment-followups";

const dialect = new MySqlDialect();
const now = new Date("2026-12-04T12:00:00Z");
const admin = {
  id: 7,
  name: "Admin",
  email: "admin@example.test",
  role: "admin",
  isActive: 1,
};
const chelsea = {
  ...admin,
  id: 9,
  name: "  Chelsea   Crosby  ",
  email: "chelsea@example.test",
};
type Identity = {
  id: number;
  role: string;
  businessStaff?: boolean;
  profile?: boolean;
  account?: boolean;
  provider?: boolean;
  review?: boolean;
  mail?: boolean;
  fee?: boolean;
};
let identities: Identity[];
let archived: number[];
let actor: typeof admin | null;
let staff: (typeof admin)[];
let stored: Record<string, unknown> | null;
let audits: Record<string, unknown>[];
let queries: { sql: string; params: unknown[]; transactional: boolean }[];
let inTransaction: boolean;
let overrideSummary: Record<string, unknown>[] | undefined;
let evidence: { userId: number; unresolvedEventCount: number | null }[];
let healthAt: Date | null;

function caller(role: string | null = "admin") {
  return membershipPaymentsRouter.createCaller({
    user: role ? { id: 7, role } : null,
    req: {},
    res: {},
  } as unknown as TrpcContext);
}
function visible(identity: Identity) {
  return (
    !archived.includes(identity.id) &&
    (identity.role === "agent" || identity.profile || identity.account) &&
    (!identity.businessStaff ||
      identity.profile ||
      identity.account ||
      identity.provider ||
      identity.fee ||
      identity.mail)
  );
}
function summaryRow(id: number, saved: Record<string, unknown> | null = null) {
  return {
    userId: id,
    followupUserId: saved ? id : null,
    version: null,
    ownerId: null,
    ownerName: null,
    status: null,
    nextAction: null,
    nextFollowUpDate: null,
    promisedDate: null,
    contactCount: null,
    lastContactAt: null,
    lastSummary: null,
    ...saved,
  };
}
function savedCase(overrides: Record<string, unknown> = {}) {
  return {
    userId: 42,
    version: 3,
    ownerId: 9,
    ownerName: chelsea.name,
    status: "awaiting_response",
    nextAction: "Call again",
    nextFollowUpDate: "2026-12-03",
    promisedDate: null,
    contactCount: 2,
    lastContactAt: new Date("2026-12-02T10:00:00Z"),
    lastSummary: "Prior saved internal note",
    noResponseCount: 1,
    closedAt: null,
    ...overrides,
  };
}
function request(
  overrides: Partial<PaymentFollowupSaveInput> = {}
): PaymentFollowupSaveInput {
  return {
    userId: 42,
    expectedVersion: 0,
    requestId: "ef86259f-fc5e-445a-b8b7-23713a12ea87",
    kind: "update",
    status: "needs_contact",
    ownerId: 9,
    nextAction: "Review and call the member",
    nextFollowUpDate: "2026-12-07",
    promisedDate: null,
    note: "Explicit staff-created case",
    ...overrides,
  };
}
function insertRecord(text: string, params: unknown[]) {
  const columns = text
    .match(/\(([^)]+)\)\s*VALUES/)![1]
    .split(",")
    .map(x => x.trim());
  return Object.fromEntries(columns.map((key, index) => [key, params[index]]));
}
const writes = () =>
  queries.filter(query => /^(INSERT|UPDATE|DELETE)/.test(query.sql));
const summaries = () =>
  queries.filter(query =>
    query.sql.startsWith("SELECT u.id AS userId, f.userId AS followupUserId")
  );

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  mocks.getDb.mockReset();
  mocks.execute.mockReset();
  mocks.archived.mockReset();
  identities = [{ id: 42, role: "agent", account: true }];
  archived = [];
  mocks.archived.mockImplementation(async () => archived);
  actor = { ...admin };
  staff = [{ ...chelsea }];
  stored = null;
  audits = [];
  queries = [];
  inTransaction = false;
  overrideSummary = undefined;
  evidence = [{ userId: 42, unresolvedEventCount: 0 }];
  healthAt = now;
  const db = {
    execute: mocks.execute,
    transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => {
      const priorStored = stored ? { ...stored } : null;
      const priorAudits = [...audits];
      inTransaction = true;
      try {
        return await work(db);
      } catch (error) {
        stored = priorStored;
        audits = priorAudits;
        throw error;
      } finally {
        inTransaction = false;
      }
    }),
  };
  mocks.getDb.mockResolvedValue(db);
  mocks.execute.mockImplementation(async (query: SQL) => {
    const compiled = dialect.sqlToQuery(query);
    const text = compiled.sql.replace(/\s+/g, " ").trim();
    const params = compiled.params;
    queries.push({ sql: text, params, transactional: inTransaction });
    if (
      text.startsWith("SELECT") &&
      text.includes("(SELECT `membership_payment_obligations`.`id`")
    )
      return [[], []];
    if (
      text.startsWith("SELECT id, name, email, role, isActive FROM `users`")
    ) {
      if (text.includes("WHERE isActive = 1")) return [staff, []];
      return [
        params[0] === 7
          ? actor
            ? [actor]
            : []
          : staff.filter(person => person.id === params[0]),
        [],
      ];
    }
    if (text.startsWith("SELECT u.id AS userId, f.userId AS followupUserId")) {
      if (overrideSummary !== undefined) return [overrideSummary, []];
      return [
        identities
          .filter(identity => params.includes(identity.id) && visible(identity))
          .map(identity =>
            summaryRow(
              identity.id,
              stored?.userId === identity.id ? stored : null
            )
          ),
        [],
      ];
    }
    if (text.startsWith("SELECT id FROM `users`"))
      return [
        identities.some(identity => identity.id === params[0])
          ? [{ id: params[0] }]
          : [],
        [],
      ];
    if (text.startsWith("SELECT * FROM `membership_payment_followups`"))
      return [stored ? [stored] : [], []];
    if (text.startsWith("SELECT userId, requestId, version, actorId"))
      return [audits.filter(entry => entry.requestId === params[0]), []];
    if (
      text.startsWith("SELECT `membership_payment_control`.`lastEventSyncAt`")
    )
      return [[{ lastEventSyncAt: healthAt }], []];
    if (/\) followup_(detail|current) WHERE/.test(text)) {
      // This fixture deliberately applies the real issueBase identity policy and
      // preserves saved history while distinguishing first-case eligibility.
      const target = identities.find(identity => identity.id === params.at(-1));
      if (!target || (!visible(target) && !stored)) return [[], []];
      if (
        !text.includes(
          "WHERE (i.userId IS NOT NULL OR f.userId IS NOT NULL)"
        ) &&
        !stored
      )
        return [[], []];
      const financialVisible = visible(target);
      return [
        [
          {
            userId: target.id,
            name: "Test member",
            email: "member@example.test",
            uniqueAgentId: "TEST42",
            outstandingCount: 0,
            outstandingPence: financialVisible && target.account ? 0 : null,
            ddIssue: 0,
            onboardingDd: 0,
            reviewIssue: target.review ? 1 : 0,
            pendingFeeCount: target.fee ? 1 : 0,
            accountPresent: financialVisible && target.account ? 1 : 0,
            lastError: null,
            historyReviewRequired: 0,
            lastSyncedAt: financialVisible && target.account ? now : null,
            version: stored?.version ?? 0,
            ownerId: stored?.ownerId ?? 9,
            ownerName: stored?.ownerName ?? chelsea.name,
            status: stored?.status ?? "needs_contact",
            nextAction: stored?.nextAction ?? null,
            nextFollowUpDate: stored?.nextFollowUpDate ?? null,
            promisedDate: stored?.promisedDate ?? null,
            noResponseCount: stored?.noResponseCount ?? 0,
            contactCount: stored?.contactCount ?? 0,
            lastContactAt: stored?.lastContactAt ?? null,
            lastSummary: stored?.lastSummary ?? null,
            closedAt: stored?.closedAt ?? null,
            isVirtual: stored ? 0 : 1,
            needsReopen: 0,
            isOverdue:
              stored?.status !== "closed" &&
              typeof stored?.nextFollowUpDate === "string" &&
              stored.nextFollowUpDate < "2026-12-04"
                ? 1
                : 0,
            isDueToday:
              stored?.status !== "closed" &&
              stored?.nextFollowUpDate === "2026-12-04"
                ? 1
                : 0,
            isEscalated: stored?.status === "escalated" ? 1 : 0,
          },
        ],
        [],
      ];
    }
    if (text.startsWith("SELECT id, userId, requestId, version"))
      return [audits, []];
    if (text.startsWith("WITH target_subscriptions AS ("))
      return [evidence, []];
    if (text.startsWith("INSERT INTO `membership_payment_followups`")) {
      stored = insertRecord(text, params);
      return [{ affectedRows: 1 }, []];
    }
    if (text.startsWith("UPDATE `membership_payment_followups`")) {
      const fields = text
        .match(/SET (.+) WHERE/)![1]
        .split(",")
        .map(part => part.trim().split(" = ")[0]);
      stored = {
        ...stored,
        ...Object.fromEntries(fields.map((key, index) => [key, params[index]])),
      };
      return [{ affectedRows: 1 }, []];
    }
    if (text.startsWith("INSERT INTO `membership_payment_followup_history`")) {
      audits.push(insertRecord(text, params));
      return [{ affectedRows: 1 }, []];
    }
    throw new Error(`Unexpected fixture SQL: ${text}`);
  });
});
afterEach(() => vi.useRealTimers());

describe("inline summaries actual router and service", () => {
  it.each([null, "agent", "business_staff"])(
    "rejects context authority %s without database access",
    async role => {
      await expect(
        caller(role).followupSummaries({ userIds: [42] })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mocks.getDb).not.toHaveBeenCalled();
    }
  );
  it.each([null, { ...admin, isActive: 0 }, { ...admin, role: "agent" }])(
    "freshly rejects revoked authority %j even for empty input",
    async revoked => {
      actor = revoked;
      await expect(
        caller().followupSummaries({ userIds: [] })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        loadPaymentFollowupSummaries({ userIds: [42] }, 7)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(summaries()).toEqual([]);
      expect(writes()).toEqual([]);
    }
  );
  it("empty input checks current admin but performs no owner, financial, archive or page query", async () => {
    expect(await caller().followupSummaries({ userIds: [] })).toEqual({
      items: [],
      readAt: now,
    });
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain("WHERE id = ? LIMIT 1");
    expect(mocks.archived).not.toHaveBeenCalled();
  });
  it.each([
    [-1],
    [0],
    [1.5],
    [Number.MAX_SAFE_INTEGER + 1],
    [Infinity],
    [NaN],
    ["42"],
    Array.from({ length: 51 }, (_, index) => index + 1),
  ])(
    "validates bounded positive safe input before access: %j",
    async userIds => {
      await expect(
        caller().followupSummaries({ userIds: userIds as number[] })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        loadPaymentFollowupSummaries({ userIds: userIds as number[] }, 7)
      ).rejects.toMatchObject({ name: "ZodError" });
      expect(mocks.getDb).not.toHaveBeenCalled();
    }
  );
  it("returns exact unique requested IDs in input order through one bounded metadata query", async () => {
    identities.push({ id: 84, role: "agent" }, { id: 90, role: "agent" });
    const result = await caller().followupSummaries({
      userIds: [84, 42, 84, 404],
    });
    expect(result.items.map(item => item.userId)).toEqual([84, 42]);
    expect(summaries()).toHaveLength(1);
    expect(summaries()[0].params).toEqual([84, 42, 404]);
    expect(summaries()[0].sql).toContain("WHERE u.id IN (?, ?, ?)");
    expect(queries).toHaveLength(3);
    for (const query of queries)
      expect(query.sql).not.toMatch(
        /outstanding|SUM\(|COUNT\(|lastEventSyncAt|lastSyncedAt|target_subscriptions|followup_history|FOR UPDATE|CONVERT\(|ORDER BY isEscalated/
      );
    expect(writes()).toEqual([]);
  });
  it("50 requested page identities remain one query, not N+1 or an unbounded financial scan", async () => {
    identities = Array.from({ length: 50 }, (_, index) => ({
      id: index + 100,
      role: "agent",
    }));
    const result = await caller().followupSummaries({
      userIds: identities.map(identity => identity.id),
    });
    expect(result.items).toHaveLength(50);
    expect(summaries()).toHaveLength(1);
    expect(summaries()[0].params).toHaveLength(50);
    expect(queries).toHaveLength(3);
    expect(writes()).toEqual([]);
  });
  it("returns saved owners, counts, contact time and last summary without loading full history", async () => {
    stored = savedCase();
    expect((await caller().followupSummaries({ userIds: [42] })).items).toEqual(
      [
        {
          userId: 42,
          hasFollowup: true,
          version: 3,
          ownerId: 9,
          ownerName: chelsea.name,
          status: "awaiting_response",
          nextAction: "Call again",
          nextFollowUpDate: "2026-12-03",
          promisedDate: null,
          contactCount: 2,
          lastContactAt: new Date("2026-12-02T10:00:00Z"),
          lastSummary: "Prior saved internal note",
          isOverdue: true,
          isDueToday: false,
          isEscalated: false,
        },
      ]
    );
    expect(queries.some(query => query.sql.includes("followup_history"))).toBe(
      false
    );
  });
  it.each([
    ["closed", "2026-12-03", false, false, false],
    ["awaiting_response", "2026-12-04", false, true, false],
    ["escalated", "2026-12-07", false, false, true],
    ["needs_contact", null, false, false, false],
  ] as const)(
    "only explicit saved dates drive flags: %s/%s",
    async (status, date, overdue, today, escalated) => {
      stored = savedCase({ status, nextFollowUpDate: date });
      expect(
        (await caller().followupSummaries({ userIds: [42] })).items[0]
      ).toMatchObject({
        isOverdue: overdue,
        isDueToday: today,
        isEscalated: escalated,
      });
    }
  );
  it("an old unsaved account is Not started with no invented overdue date, contact or action", async () => {
    expect(
      (await caller().followupSummaries({ userIds: [42] })).items[0]
    ).toEqual({
      userId: 42,
      hasFollowup: false,
      version: 0,
      ownerId: 9,
      ownerName: "Chelsea   Crosby",
      status: null,
      nextAction: null,
      nextFollowUpDate: null,
      promisedDate: null,
      contactCount: 0,
      lastContactAt: null,
      lastSummary: null,
      isOverdue: false,
      isDueToday: false,
      isEscalated: false,
    });
    expect(summaries()[0].sql).not.toMatch(
      /createdAt|mandateUpdatedAt|firstFailureAt/
    );
  });
  it("never replaces a saved unassigned owner with default Chelsea", async () => {
    stored = savedCase({ ownerId: null, ownerName: null });
    expect(
      (await caller().followupSummaries({ userIds: [42] })).items[0]
    ).toMatchObject({ ownerId: null, ownerName: null });
  });
  it.each([
    [{ ...chelsea }, { ...chelsea, id: 10 }],
    [{ ...chelsea, isActive: 0 }],
    [{ ...chelsea, name: "Chelsea Crosby Assistant" }],
  ])(
    "does not guess an ambiguous, inactive or partial-name default %j",
    async (...people) => {
      staff = people;
      expect(
        (await caller().followupSummaries({ userIds: [42] })).items[0]
      ).toMatchObject({ ownerId: null, ownerName: null });
    }
  );
  it("omits missing, archived, admin-only and business staff without financial identity", async () => {
    identities.push(
      { id: 81, role: "admin" },
      { id: 82, role: "agent", businessStaff: true },
      { id: 83, role: "agent", account: true },
      { id: 84, role: "agent", businessStaff: true, account: true },
      { id: 85, role: "admin", profile: true }
    );
    archived = [83];
    const result = await caller().followupSummaries({
      userIds: [404, 81, 82, 83, 84, 85, 42],
    });
    expect(result.items.map(item => item.userId)).toEqual([84, 85, 42]);
    const query = summaries()[0];
    expect(query.sql).toContain("AND u.id NOT IN (?)");
    expect(query.sql).toContain(
      "u.role = 'agent' OR EXISTS (SELECT 1 FROM `agent_crm_profiles`"
    );
    expect(query.sql).toContain(
      "NOT EXISTS (SELECT 1 FROM `business_staff_memberships` bsm WHERE bsm.staffUserId = u.id)"
    );
    expect(query.sql).not.toContain("f.userId IS NOT NULL OR");
    expect(writes()).toEqual([]);
  });
  it("does not create zero summaries for absent rows, even if an unexpected other ID is returned", async () => {
    overrideSummary = [summaryRow(99)];
    expect((await caller().followupSummaries({ userIds: [42] })).items).toEqual(
      []
    );
  });
  it.each([
    { followupUserId: undefined },
    { followupUserId: 99 },
    { version: null },
    { contactCount: undefined },
    { status: "malformed" },
    { nextFollowUpDate: "2026-02-30" },
    { promisedDate: "broken" },
    { ownerId: 0 },
    { lastContactAt: "invalid" },
    { lastSummary: undefined },
  ])(
    "malformed saved metadata is unavailable, not fabricated no-history: %j",
    async malformed => {
      overrideSummary = [summaryRow(42, { ...savedCase(), ...malformed })];
      await expect(
        caller().followupSummaries({ userIds: [42] })
      ).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
        message:
          "Payment follow-up metadata unavailable. No successful refresh has occurred.",
      });
      expect(writes()).toEqual([]);
    }
  );
  it("query/identity failures are unavailable with no driver, SQL or credentials exposed", async () => {
    const implementation = mocks.execute.getMockImplementation()!;
    mocks.execute.mockImplementation(async (query: SQL) => {
      if (dialect.sqlToQuery(query).sql.startsWith("SELECT u.id"))
        throw new Error("sensitive SQL/token");
      return implementation(query);
    });
    await expect(
      caller().followupSummaries({ userIds: [42] })
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: expect.not.stringContaining("sensitive"),
    });
    mocks.archived.mockRejectedValueOnce(new Error("identity failed"));
    await expect(
      caller().followupSummaries({ userIds: [42] })
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(writes()).toEqual([]);
  });
});

describe("inline exact financial row editor eligibility", () => {
  it.each([
    { label: "review-only", review: true },
    { label: "mail-only", mail: true },
    { label: "fee-only", fee: true },
    { label: "resolved" },
  ])(
    "opens and explicitly creates first case for $label without virtual queue requirements",
    async identity => {
      identities = [{ id: 42, role: "agent", account: true, ...identity }];
      const detail = await caller().followupDetail({ userId: 42 });
      expect(detail.item).toMatchObject({
        userId: 42,
        isVirtual: true,
        version: 0,
        nextAction: null,
        nextFollowUpDate: null,
        lastContactAt: null,
        lastSummary: null,
        contactCount: 0,
        isOverdue: false,
        isDueToday: false,
      });
      expect(detail.history).toEqual([]);
      expect(writes()).toEqual([]);
      expect(await caller().saveFollowup(request())).toEqual({
        success: true,
        version: 1,
        replayed: false,
      });
      expect(stored).toMatchObject({
        userId: 42,
        version: 1,
        contactCount: 0,
        nextFollowUpDate: "2026-12-07",
      });
      expect(audits).toHaveLength(1);
      expect(
        writes().map(
          query => query.sql.match(/^(?:INSERT INTO|UPDATE) `([^`]+)`/)![1]
        )
      ).toEqual([
        "membership_payment_followups",
        "membership_payment_followup_history",
      ]);
      for (const query of queries.filter(query =>
        /\) followup_(detail|current) WHERE/.test(query.sql)
      )) {
        expect(query.sql).toContain("FROM `users` u LEFT JOIN (");
        expect(query.sql).toContain(
          "WHERE (i.userId IS NOT NULL OR f.userId IS NOT NULL) AND u.id = ?"
        );
        expect(query.sql).toContain(
          "f.nextAction, f.nextFollowUpDate AS nextFollowUpDate"
        );
        expect(query.sql).not.toMatch(
          /first_failed|DATE_ADD|CONVERT_TZ|u.createdAt/
        );
        expect(query.params.slice(-2)).toEqual([42, 42]);
      }
    }
  );
  it.each([
    { label: "admin-only", identity: { id: 42, role: "admin" } },
    {
      label: "business staff without financial identity",
      identity: { id: 42, role: "agent", businessStaff: true },
    },
    {
      label: "archived",
      identity: { id: 42, role: "agent", account: true },
      archive: true,
    },
  ])(
    "never broadens unsaved $label to first-case eligibility",
    async ({ identity, archive }) => {
      identities = [identity];
      archived = archive ? [42] : [];
      await expect(
        caller().followupDetail({ userId: 42 })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(caller().saveFollowup(request())).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(audits).toEqual([]);
      expect(writes()).toEqual([]);
    }
  );
  it.each([
    {
      label: "archived",
      identity: { id: 42, role: "agent", account: true },
      archive: true,
    },
    {
      label: "no longer independent staff",
      identity: { id: 42, role: "agent", businessStaff: true },
    },
    { label: "now admin-only", identity: { id: 42, role: "admin" } },
  ])(
    "preserves existing saved $label history and replay, but not financial closure",
    async ({ identity, archive }) => {
      await caller().saveFollowup(request());
      identities = [identity];
      archived = archive ? [42] : [];
      const detail = await caller().followupDetail({ userId: 42 });
      expect(detail.history).toHaveLength(1);
      expect(detail.item).toMatchObject({
        isVirtual: false,
        version: 1,
        canClose: false,
      });
      expect(await caller().saveFollowup(request())).toMatchObject({
        replayed: true,
        version: 1,
      });
      expect(
        await caller().saveFollowup(
          request({
            expectedVersion: 1,
            requestId: "4468ed7e-44b0-4308-b25b-0539e18b223f",
            note: "Retained existing case history",
          })
        )
      ).toMatchObject({ version: 2, replayed: false });
      await expect(
        caller().saveFollowup(
          request({
            expectedVersion: 2,
            requestId: "128a64e0-2589-40ca-8b66-3bbb3d6ef2f3",
            kind: "close",
            status: "closed",
            nextAction: "",
            nextFollowUpDate: null,
          })
        )
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(audits).toHaveLength(2);
      expect(
        (await caller().followupSummaries({ userIds: [42] })).items
      ).toEqual([]);
    }
  );
  it("keeps saved immutable history and exact payload replay after a review-only first save", async () => {
    identities[0].review = true;
    await caller().saveFollowup(request());
    const detail = await caller().followupDetail({ userId: 42 });
    expect(detail.history).toHaveLength(1);
    expect(detail.item).toMatchObject({
      version: 1,
      lastSummary: "Explicit staff-created case",
      nextFollowUpDate: "2026-12-07",
    });
    expect(await caller().saveFollowup(request())).toEqual({
      success: true,
      version: 1,
      replayed: true,
    });
    await expect(
      caller().saveFollowup(request({ note: "Different payload" }))
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(audits).toHaveLength(1);
    expect(writes()).toHaveLength(2);
  });
  it("rejects closure with target-linked pending/failed evidence despite resolved-looking row", async () => {
    evidence = [{ userId: 42, unresolvedEventCount: 1 }];
    const close = request({
      kind: "close",
      status: "closed",
      nextAction: "",
      nextFollowUpDate: null,
    });
    await expect(caller().saveFollowup(close)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(writes()).toEqual([]);
    const evidenceQuery = queries.find(query =>
      query.sql.startsWith("WITH target_subscriptions AS (")
    )!;
    expect(evidenceQuery.transactional).toBe(true);
    expect(evidenceQuery.params).toEqual([42, 42, 42]);
    expect(evidenceQuery.sql).toContain("IN ('pending', 'failed')");
    expect(evidenceQuery.sql.match(/COLLATE utf8mb4_unicode_ci/g)).toHaveLength(
      10
    );
  });
  it("closed saved cases still require explicit reopen before more work", async () => {
    stored = savedCase({
      status: "closed",
      nextAction: null,
      nextFollowUpDate: null,
    });
    await expect(
      caller().saveFollowup(request({ expectedVersion: 3 }))
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(writes()).toEqual([]);
    await expect(
      caller().saveFollowup(request({ expectedVersion: 3, kind: "reopen" }))
    ).resolves.toMatchObject({ version: 4 });
    expect(stored).toMatchObject({
      contactCount: 2,
      status: "needs_contact",
      closedAt: null,
    });
  });
});
