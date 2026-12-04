import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import type { TrpcContext } from "./_core/context";
import type { PaymentFollowupSaveInput } from "../shared/payment-followups";

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), execute: vi.fn() }));
vi.mock("./db", () => ({ getDb: mocks.getDb }));
vi.mock("./agent-merge-identity", () => ({
  getArchivedAgentMergeIds: vi.fn(async () => [] as number[]),
}));
vi.mock("./membership-payment-control-procedures", () => ({
  membershipPaymentControlProcedures: {},
}));
vi.mock("./payment-followup-digest-procedures", () => ({
  paymentFollowupDigestProcedures: {},
  membershipPaymentFollowupDigestProcedures: {},
}));
import { membershipPaymentsRouter } from "./membership-payment-issues-router";
import {
  loadPaymentFollowupQueue,
  loadPaymentFollowupOwners,
} from "./payment-followups";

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
  id: 9,
  name: "  Chelsea   Crosby  ",
  email: "chelsea@example.test",
  role: "admin",
  isActive: 1,
};
function caller(role: "admin" | "super_admin" | "agent" | null = "admin") {
  return membershipPaymentsRouter.createCaller({
    user: role ? { id: 7, role } : null,
    req: {},
    res: {},
  } as unknown as TrpcContext);
}
function item(overrides: Record<string, unknown> = {}) {
  return {
    userId: 42,
    name: "Agent",
    email: "agent@example.test",
    uniqueAgentId: "JLT42",
    outstandingCount: 2,
    outstandingPence: null,
    ddIssue: 0,
    onboardingDd: 0,
    reviewIssue: 0,
    lastSyncedAt: now,
    accountPresent: 1,
    lastError: null,
    historyReviewRequired: 0,
    pendingFeeCount: 0,
    unresolvedEventCount: 0,
    version: 0,
    ownerId: 9,
    ownerName: "Chelsea Crosby",
    status: "needs_contact",
    nextAction: null,
    nextFollowUpDate: "2026-12-03",
    promisedDate: null,
    noResponseCount: 0,
    contactCount: 0,
    lastContactAt: null,
    lastSummary: null,
    closedAt: null,
    isVirtual: 1,
    needsReopen: 0,
    isOverdue: 1,
    isDueToday: 0,
    isEscalated: 0,
    ...overrides,
  };
}
function input(
  overrides: Partial<PaymentFollowupSaveInput> = {}
): PaymentFollowupSaveInput {
  return {
    userId: 42,
    expectedVersion: 0,
    requestId: "ef86259f-fc5e-445a-b8b7-23713a12ea87",
    kind: "contact",
    status: "awaiting_response",
    ownerId: null,
    nextAction: "Call again",
    nextFollowUpDate: "2026-12-08",
    promisedDate: null,
    note: "Called; no answer",
    channel: "phone",
    occurredAt: now.toISOString(),
    ...overrides,
  };
}
let stored: Record<string, unknown> | null;
let actor: typeof admin | null;
let staff: (typeof admin)[];
let current: ReturnType<typeof item> | null;
let selected: ReturnType<typeof item>[];
let counts: Record<string, number>;
let health: Record<string, unknown> | null;
let audits: Record<string, unknown>[];
let auditDetail: Record<string, unknown>[];
let targetExists: boolean;
let affectedRows: number;
let failAudit: boolean;
let duplicateAudit: boolean;
let queries: { sql: string; params: unknown[] }[];
let transactionCount: number;
type InboxEvent = {
  status: string;
  userId: number | null;
  paymentId?: string | null;
  mandateId?: string | null;
  subscriptionId?: string | null;
};
let inboxEvents: InboxEvent[];
let paymentLinks: { userId: number; paymentId: string }[];
let mandateLinks: { userId: number | null; mandateId: string }[];
let subscriptionLinks: {
  userId: number | null;
  mandateId: string;
  subscriptionId: string;
}[];

// Fake the page-only SQL evidence from local fixture identities; SQL shape is also
// asserted below so changing its relevance predicate cannot silently pass.
// Fixtures here use ASCII IDs; actual charset/collation behavior is separately
// exercised by the disposable MySQL probe, not emulated as a Unicode engine.
function fixtureIdsEqual(
  left: string | null | undefined,
  right: string | null | undefined
) {
  return (
    left != null &&
    right != null &&
    left.toLowerCase().replace(/ +$/, "") ===
      right.toLowerCase().replace(/ +$/, "")
  );
}
function withEventEvidence(row: ReturnType<typeof item>) {
  const targetMandates = mandateLinks.filter(
    link => link.userId === row.userId
  );
  const relevantSubscriptions = subscriptionLinks.filter(
    link =>
      link.userId === row.userId ||
      targetMandates.some(mandate =>
        fixtureIdsEqual(mandate.mandateId, link.mandateId)
      )
  );
  const unresolved = inboxEvents.filter(
    event =>
      ["pending", "failed"].includes(event.status) &&
      (event.userId === row.userId ||
        paymentLinks.some(
          link =>
            link.userId === row.userId &&
            fixtureIdsEqual(link.paymentId, event.paymentId)
        ) ||
        targetMandates.some(link =>
          fixtureIdsEqual(link.mandateId, event.mandateId)
        ) ||
        relevantSubscriptions.some(
          link =>
            fixtureIdsEqual(link.subscriptionId, event.subscriptionId) ||
            fixtureIdsEqual(link.mandateId, event.mandateId)
        ))
  ).length;
  return {
    ...row,
    unresolvedEventCount:
      row.unresolvedEventCount == null
        ? row.unresolvedEventCount
        : Number(row.unresolvedEventCount) + unresolved,
  };
}

function insertRecord(sqlText: string, params: unknown[]) {
  const columns = sqlText
    .match(/\(([^)]+)\)\s*VALUES/)![1]
    .split(",")
    .map(x => x.trim());
  return Object.fromEntries(columns.map((key, index) => [key, params[index]]));
}
function writeQueries() {
  return queries.filter(query => /^(INSERT|UPDATE|DELETE)/.test(query.sql));
}
function setupDb() {
  let pending = Promise.resolve();
  let evidenceSelected: ReturnType<typeof item>[] = [];
  const db = {
    execute: mocks.execute,
    transaction: vi.fn((work: (tx: unknown) => Promise<unknown>) => {
      transactionCount++;
      const result = pending.then(async () => {
        const oldStored = stored ? { ...stored } : null,
          oldAudits = [...audits];
        try {
          return await work(db);
        } catch (error) {
          stored = oldStored;
          audits = oldAudits;
          throw error;
        }
      });
      pending = result.then(
        () => undefined,
        () => undefined
      );
      return result;
    }),
  };
  mocks.getDb.mockResolvedValue(db);
  mocks.execute.mockImplementation(async (query: SQL) => {
    const compiled = dialect.sqlToQuery(query),
      text = compiled.sql.replace(/\s+/g, " ").trim(),
      params = compiled.params;
    queries.push({ sql: text, params });
    if (
      text.startsWith("SELECT") &&
      text.includes("(SELECT `membership_payment_obligations`.`id`")
    )
      return [[], []];
    if (text.startsWith("SELECT id FROM `users`"))
      return [targetExists ? [{ id: 42 }] : [], []];
    if (text.startsWith("SELECT * FROM `membership_payment_followups`"))
      return [stored ? [stored] : [], []];
    if (
      text.startsWith("SELECT id, name, email, role, isActive FROM `users`")
    ) {
      if (text.includes("WHERE isActive = 1")) return [staff, []];
      const id = Number(params[0]);
      return [
        id === 7
          ? actor
            ? [actor]
            : []
          : staff.filter(person => person.id === id),
        [],
      ];
    }
    if (text.startsWith("SELECT userId, requestId, version, actorId"))
      return [audits.filter(record => record.requestId === params[0]), []];
    if (
      text.startsWith(
        "SELECT `membership_payment_control`.`lastEventSyncAt` AS lastEventSyncAt"
      )
    )
      return [health ? [health] : [], []];
    if (text.startsWith("SELECT COALESCE(SUM(status")) return [[counts], []];
    if (text.includes(") followup_rows WHERE")) {
      evidenceSelected = selected;
      return [selected, []];
    }
    if (
      text.includes(") followup_detail WHERE") ||
      text.includes(") followup_current WHERE")
    ) {
      evidenceSelected = current ? [current] : [];
      return [evidenceSelected, []];
    }
    if (text.startsWith("WITH target_subscriptions AS ("))
      return [
        evidenceSelected
          .filter(
            (row, index, all) =>
              params.includes(row.userId) &&
              all.findIndex(other => other.userId === row.userId) === index
          )
          .map(row => ({
            userId: row.userId,
            unresolvedEventCount: withEventEvidence(row).unresolvedEventCount,
          })),
        [],
      ];
    if (text.startsWith("SELECT id, userId, requestId, version"))
      return [auditDetail, []];
    if (text.startsWith("INSERT INTO `membership_payment_followups`")) {
      stored = insertRecord(text, params);
      return [{ affectedRows: 1 }, []];
    }
    if (text.startsWith("UPDATE `membership_payment_followups`")) {
      if (affectedRows === 1) {
        const fields = text
          .match(/SET (.+) WHERE/)![1]
          .split(",")
          .map(part => part.trim().split(" = ")[0]);
        stored = {
          ...stored,
          ...Object.fromEntries(
            fields.map((key, index) => [key, params[index]])
          ),
        };
      }
      return [{ affectedRows }, []];
    }
    if (text.startsWith("INSERT INTO `membership_payment_followup_history`")) {
      if (failAudit) throw new Error("sensitive SQL connection detail");
      if (duplicateAudit)
        throw { cause: { code: "ER_DUP_ENTRY", errno: 1062 } };
      audits.push(insertRecord(text, params));
      return [{ affectedRows: 1 }, []];
    }
    throw new Error(`Unexpected fake database SQL: ${text}`);
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  mocks.getDb.mockReset();
  mocks.execute.mockReset();
  stored = null;
  actor = { ...admin };
  staff = [{ ...chelsea }];
  current = item();
  selected = [item()];
  counts = {
    all: 1,
    mine: 0,
    today: 0,
    overdue: 1,
    never_contacted: 1,
    escalated: 0,
    closed: 0,
  };
  health = {
    lastSuccessAt: now,
    lastEventSyncAt: now,
    lastError: null,
    pending: 0,
    failed: 0,
  };
  audits = [];
  auditDetail = [];
  targetExists = true;
  affectedRows = 1;
  failAudit = false;
  duplicateAudit = false;
  queries = [];
  transactionCount = 0;
  inboxEvents = [];
  paymentLinks = [
    { userId: 42, paymentId: "PM42" },
    { userId: 99, paymentId: "PM99" },
  ];
  mandateLinks = [
    { userId: 42, mandateId: "MD42" },
    { userId: 99, mandateId: "MD99" },
  ];
  subscriptionLinks = [
    { userId: 42, mandateId: "MD42", subscriptionId: "SB42" },
    { userId: 99, mandateId: "MD99", subscriptionId: "SB99" },
  ];
  setupDb();
});

describe("follow-up actual router authorization and read-only queries", () => {
  it.each([null, "agent"] as const)(
    "rejects %s before database access",
    async role => {
      await expect(caller(role).followupQueue({})).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(caller(role).followupOwners()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        caller(role).followupDetail({ userId: 42 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(caller(role).saveFollowup(input())).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(mocks.getDb).not.toHaveBeenCalled();
    }
  );
  it.each([null, { ...admin, isActive: 0 }, { ...admin, role: "agent" }])(
    "freshly rejects revoked admin %j",
    async revoked => {
      actor = revoked;
      await expect(caller().followupQueue({})).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(caller().followupOwners()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(caller().saveFollowup(input())).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(writeQueries()).toEqual([]);
    }
  );
  it("reads virtual never-contacted arrears with unknown amounts without creating a case", async () => {
    const result = await caller().followupQueue({ view: "never_contacted" });
    expect(result).toMatchObject({
      total: 1,
      items: [
        {
          isVirtual: true,
          version: 0,
          contactCount: 0,
          ownerId: 9,
          outstandingPence: null,
          canClose: false,
        },
      ],
    });
    const query = queries.find(query =>
      query.sql.includes(") followup_rows WHERE")
    )!;
    expect(query.sql).toContain("status <> 'closed' AND contactCount = 0");
    expect(query.sql).toContain("WHERE (f.userId IS NOT NULL OR");
    expect(query.sql).toContain(
      "COALESCE(i.outstandingCount, 0) > 0 OR COALESCE(i.ddIssue, 0) = 1 OR COALESCE(i.onboardingDd, 0) = 1"
    );
    expect(query.sql).toContain(
      "THEN COALESCE(first_failed.firstFailureAt, i.lastFailedAt) ELSE COALESCE(i.mandateUpdatedAt, u.createdAt)"
    );
    expect(query.sql).toContain("MIN(lastFailureAt) AS firstFailureAt");
    expect(query.sql).toContain("CONVERT_TZ");
    expect(query.sql).not.toContain("gc_payment_events");
    expect(writeQueries()).toEqual([]);
    expect(transactionCount).toBe(0);
  });
  it.each([
    "all",
    "mine",
    "today",
    "overdue",
    "never_contacted",
    "escalated",
    "closed",
  ] as const)(
    "SQL filters %s across complete matching set before pagination",
    async view => {
      counts = { ...counts, [view]: 151 };
      const result = await caller().followupQueue({
        view,
        page: 99,
        pageSize: 100,
        ownerId: 9,
        search: "O'Neil%_!",
      });
      expect(result).toMatchObject({ total: 151, totalPages: 2, page: 2 });
      const query = queries.find(query =>
        query.sql.includes(") followup_rows WHERE")
      )!;
      expect(query.params.slice(-2)).toEqual([100, 100]);
      expect(query.params).toContain("%O'Neil!%!_!!%");
      expect(query.sql).not.toContain("O'Neil");
      expect(query.sql).toContain("ownerId = ?");
      expect(
        queries.find(query =>
          query.sql.startsWith("SELECT COALESCE(SUM(status")
        )!.sql
      ).not.toContain("LIMIT ? OFFSET ?");
    }
  );
  it("does not guess a default Chelsea from partial or ambiguous names", async () => {
    expect((await caller().followupOwners()).defaultOwnerId).toBe(9);
    staff = [{ ...chelsea }, { ...chelsea, id: 10 }];
    expect((await loadPaymentFollowupOwners()).defaultOwnerId).toBeNull();
    staff = [{ ...chelsea, name: "Chelsea Crosby Assistant" }];
    expect((await caller().followupOwners()).defaultOwnerId).toBeNull();
    staff = [{ ...chelsea, isActive: 0 }];
    expect(await caller().followupOwners()).toEqual({
      owners: [],
      defaultOwnerId: null,
    });
  });
  it("keeps saved closed/recurrent cases readable and exposes history truncation", async () => {
    current = item({
      isVirtual: 0,
      version: 3,
      status: "needs_contact",
      needsReopen: 1,
      closedAt: now,
      contactCount: 2,
    });
    auditDetail = Array.from({ length: 101 }, (_, id) => ({
      id,
      note: "Immutable prior note",
    }));
    const detail = await caller().followupDetail({ userId: 42 });
    expect(detail.item).toMatchObject({
      needsReopen: true,
      status: "needs_contact",
      version: 3,
    });
    expect(detail.history).toHaveLength(100);
    expect(detail.historyTruncated).toBe(true);
    const query = queries.find(query =>
      query.sql.includes(") followup_detail WHERE")
    )!;
    expect(query.sql).toContain("WHEN f.status = 'closed' AND");
    expect(query.sql).toContain("THEN 'needs_contact'");
    expect(query.sql).toContain(
      "f.status = 'payment_promised' AND f.promisedDate < ? AND"
    );
    expect(writeQueries()).toEqual([]);
  });
  it("does not auto-close a saved case just because payment is clear", async () => {
    selected = [
      item({
        outstandingCount: 0,
        outstandingPence: 0,
        version: 2,
        isVirtual: 0,
        status: "awaiting_response",
      }),
    ];
    const result = await loadPaymentFollowupQueue({}, 7);
    expect(result.items[0]).toMatchObject({
      status: "awaiting_response",
      canClose: true,
    });
    expect(writeQueries()).toEqual([]);
  });
  it("rejects malformed date/oversized page and reports missing cases", async () => {
    await expect(
      caller().followupQueue({ pageSize: 101 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().saveFollowup(input({ nextFollowUpDate: "2026-02-30" }))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    current = null;
    await expect(
      caller().followupDetail({ userId: 404 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("follow-up transactional save, CAS and audit", () => {
  it("locks exact user then case, creates one version and append-only audit, touches no financial tables", async () => {
    expect(await caller().saveFollowup(input())).toEqual({
      success: true,
      version: 1,
      replayed: false,
    });
    const locks = queries.filter(query => query.sql.includes("FOR UPDATE"));
    expect(locks[0]).toMatchObject({
      sql: "SELECT id FROM `users` WHERE id = ? FOR UPDATE",
      params: [42],
    });
    expect(locks[1].sql).toBe(
      "SELECT * FROM `membership_payment_followups` WHERE userId = ? FOR UPDATE"
    );
    expect(stored).toMatchObject({
      version: 1,
      contactCount: 1,
      noResponseCount: 1,
      status: "awaiting_response",
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: 7,
      actorName: "Admin",
      note: "Called; no answer",
      version: 1,
    });
    expect(audits[0]).not.toHaveProperty("requestHash");
    expect(
      writeQueries().map(
        query => query.sql.match(/^(?:INSERT INTO|UPDATE) `([^`]+)`/)![1]
      )
    ).toEqual([
      "membership_payment_followups",
      "membership_payment_followup_history",
    ]);
  });
  it("deduplicates concurrent double clicks and replays exact payload even after later versions", async () => {
    const results = await Promise.all([
      caller().saveFollowup(input()),
      caller().saveFollowup(input()),
    ]);
    expect(results.map(result => result.replayed)).toEqual([false, true]);
    expect(audits).toHaveLength(1);
    expect(stored?.version).toBe(1);
    stored!.version = 8;
    expect(await caller().saveFollowup(input())).toEqual({
      success: true,
      version: 1,
      replayed: true,
    });
    expect(audits).toHaveLength(1);
  });
  it.each([
    { note: "Changed" },
    { expectedVersion: 1 },
    { status: "needs_contact" },
    { channel: "email" },
    { ownerId: 9 },
    { nextFollowUpDate: "2026-12-09" },
    { nextAction: "Changed action" },
    { promisedDate: "2026-12-10" },
    { kind: "update" },
    { occurredAt: "2026-12-03T12:00:00Z" },
  ] as const)(
    "rejects request UUID reused with different payload %j",
    async changed => {
      await caller().saveFollowup(input());
      await expect(caller().saveFollowup(input(changed))).rejects.toMatchObject(
        { code: "CONFLICT" }
      );
      expect(audits).toHaveLength(1);
    }
  );
  it("rejects replay from different actor or account", async () => {
    await caller().saveFollowup(input());
    audits[0].actorId = 99;
    await expect(caller().saveFollowup(input())).rejects.toMatchObject({
      code: "CONFLICT",
    });
    audits[0].actorId = 7;
    audits[0].userId = 99;
    await expect(caller().saveFollowup(input())).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });
  it("compares contact instants canonically and keeps original immutable fields for noncontact replay", async () => {
    const request = input({
      kind: "update",
      status: "needs_contact",
      promisedDate: "2026-12-10",
      occurredAt: "2026-12-04T13:00:00+01:00",
    });
    await caller().saveFollowup(request);
    expect(stored).toMatchObject({
      contactCount: 0,
      lastContactAt: null,
      promisedDate: null,
    });
    expect(audits[0]).toMatchObject({
      promisedDate: "2026-12-10",
      channel: "phone",
      occurredAt: now,
    });
    await expect(
      caller().saveFollowup({ ...request, occurredAt: now.toISOString() })
    ).resolves.toMatchObject({ replayed: true });
    await expect(
      caller().saveFollowup({ ...request, promisedDate: null })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("allows only one winner for concurrent different requests with the same version", async () => {
    const results = await Promise.allSettled([
      caller().saveFollowup(input()),
      caller().saveFollowup(
        input({ requestId: "4468ed7e-44b0-4308-b25b-0539e18b223f" })
      ),
    ]);
    expect(
      results.filter(result => result.status === "fulfilled")
    ).toHaveLength(1);
    expect(results.find(result => result.status === "rejected")).toMatchObject({
      reason: { code: "CONFLICT" },
    });
    expect(audits).toHaveLength(1);
  });
  it("conflicts on stale expected version and failed CAS without adding history", async () => {
    stored = { version: 3 };
    await expect(caller().saveFollowup(input())).rejects.toMatchObject({
      code: "CONFLICT",
    });
    affectedRows = 0;
    await expect(
      caller().saveFollowup(input({ expectedVersion: 3 }))
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(audits).toHaveLength(0);
  });
  it("server escalates the second consecutive no-response contact and replay remains valid", async () => {
    stored = {
      version: 1,
      status: "awaiting_response",
      noResponseCount: 1,
      contactCount: 1,
      lastContactAt: now,
    };
    const request = input({ expectedVersion: 1 });
    await caller().saveFollowup(request);
    expect(stored).toMatchObject({
      version: 2,
      status: "escalated",
      noResponseCount: 2,
      contactCount: 2,
    });
    expect(audits[0].status).toBe("awaiting_response");
    expect(await caller().saveFollowup(request)).toMatchObject({
      replayed: true,
      version: 2,
    });
  });
  it("resets consecutive no-response on actual response and preserves latest contact time for backdated entries", async () => {
    stored = {
      version: 1,
      status: "awaiting_response",
      noResponseCount: 1,
      contactCount: 1,
      lastContactAt: now,
    };
    await caller().saveFollowup(
      input({
        expectedVersion: 1,
        status: "payment_promised",
        promisedDate: "2026-12-09",
        occurredAt: "2026-12-03T12:00:00Z",
      })
    );
    expect(stored).toMatchObject({
      noResponseCount: 0,
      lastContactAt: now,
      promisedDate: "2026-12-09",
    });
  });
  it("does not treat an action-only update as a contact response", async () => {
    stored = {
      version: 1,
      status: "awaiting_response",
      noResponseCount: 1,
      contactCount: 1,
      lastContactAt: now,
    };
    await caller().saveFollowup(
      input({ expectedVersion: 1, kind: "update", status: "needs_contact" })
    );
    expect(stored).toMatchObject({ noResponseCount: 1, contactCount: 1 });
    await caller().saveFollowup(
      input({
        expectedVersion: 2,
        requestId: "4468ed7e-44b0-4308-b25b-0539e18b223f",
      })
    );
    expect(stored).toMatchObject({
      status: "escalated",
      noResponseCount: 2,
      contactCount: 2,
    });
  });
  it("validates fresh assignee and rejects future contact without side effects", async () => {
    await expect(
      caller().saveFollowup(input({ ownerId: 888 }))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    staff = [{ ...chelsea, isActive: 0 }];
    await expect(
      caller().saveFollowup(input({ ownerId: 9 }))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().saveFollowup(input({ occurredAt: "2026-12-04T13:00:00Z" }))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writeQueries()).toEqual([]);
  });
  it("requires explicit reopen before editing recurrent closed record and retains past history", async () => {
    stored = { version: 2, status: "closed", contactCount: 1, closedAt: now };
    await expect(
      caller().saveFollowup(input({ expectedVersion: 2 }))
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await caller().saveFollowup(
      input({ expectedVersion: 2, kind: "reopen", status: "needs_contact" })
    );
    expect(stored).toMatchObject({
      version: 3,
      closedAt: null,
      status: "needs_contact",
      contactCount: 1,
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].kind).toBe("reopen");
  });
  it("sanitizes failures and rolls back case when immutable history cannot be persisted", async () => {
    failAudit = true;
    await expect(caller().saveFollowup(input())).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: expect.not.stringContaining("sensitive"),
    });
    expect(stored).toBeNull();
    expect(audits).toEqual([]);
  });
  it("treats a raced global UUID duplicate as conflict and rolls back the case", async () => {
    duplicateAudit = true;
    await expect(caller().saveFollowup(input())).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(stored).toBeNull();
    expect(audits).toEqual([]);
  });
});

describe("fresh financial closure gate", () => {
  function closeInput() {
    return input({
      kind: "close",
      status: "closed",
      note: "Confirmed clear and resolved",
      nextAction: "",
      nextFollowUpDate: null,
    });
  }
  beforeEach(() => {
    current = item({ outstandingCount: 0, outstandingPence: 0 });
  });
  it("closes only on freshly verified zero balance with a reason", async () => {
    await caller().saveFollowup(closeInput());
    expect(stored).toMatchObject({
      status: "closed",
      closedAt: now,
      nextFollowUpDate: null,
    });
    expect(audits[0]).toMatchObject({
      kind: "close",
      note: "Confirmed clear and resolved",
    });
  });
  it.each([
    { outstandingCount: 1 },
    { outstandingPence: null },
    { outstandingPence: 100 },
    { ddIssue: 1 },
    { onboardingDd: 1 },
    { accountPresent: 0 },
    { lastSyncedAt: null },
    { lastError: "failed" },
    { historyReviewRequired: 1 },
    { reviewIssue: 1 },
    { pendingFeeCount: 1 },
  ])("blocks unresolved or unknown financial evidence %j", async issue => {
    current = item({ outstandingCount: 0, outstandingPence: 0, ...issue });
    await expect(caller().saveFollowup(closeInput())).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(writeQueries()).toEqual([]);
  });
  it.each([
    null,
    { lastEventSyncAt: null },
    { lastEventSyncAt: undefined },
    { lastEventSyncAt: new Date(+now - 15 * 60 * 1000 - 1) },
    { lastEventSyncAt: new Date(+now + 1) },
    { lastEventSyncAt: "invalid" },
  ])(
    "blocks missing, stale, future or invalid provider scan %j",
    async issue => {
      health = issue === null ? null : { ...health, ...issue };
      selected = [current!];
      expect((await caller().followupQueue({})).items[0].canClose).toBe(false);
      expect(
        (await caller().followupDetail({ userId: 42 })).item.canClose
      ).toBe(false);
      await expect(caller().saveFollowup(closeInput())).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(writeQueries()).toEqual([]);
    }
  );
  it.each([
    { lastSuccessAt: null },
    { lastSuccessAt: new Date(+now - 86400000) },
    { lastSuccessAt: new Date(+now + 1) },
    { lastError: "118 unrelated events need mapping review" },
    {
      pending: 9,
      failed: 118,
      lastSuccessAt: null,
      lastError: "Unrelated recovery failures",
    },
  ])(
    "fresh zero target closes despite unrelated aggregate errors/backlog or lastSuccessAt %j",
    async aggregate => {
      health = { ...health, ...aggregate };
      inboxEvents = [
        ...Array.from({ length: 118 }, () => ({
          status: "failed",
          userId: 99,
          paymentId: "PM99",
          mandateId: "MD99",
          subscriptionId: "SB99",
        })),
        { status: "pending", userId: null, paymentId: "PM-unmapped" },
      ];
      selected = [current!];
      expect((await caller().followupQueue({})).items[0].canClose).toBe(true);
      expect(
        (await caller().followupDetail({ userId: 42 })).item.canClose
      ).toBe(true);
      await expect(caller().saveFollowup(closeInput())).resolves.toMatchObject({
        version: 1,
        replayed: false,
      });
      expect(writeQueries()).toHaveLength(2);
      const scanQuery = queries.find(query =>
        query.sql.startsWith(
          "SELECT `membership_payment_control`.`lastEventSyncAt`"
        )
      )!;
      expect(scanQuery.sql).not.toMatch(
        /lastSuccessAt|lastError|COUNT|pending|failed/
      );
    }
  );
  it.each(["pending", "failed"])(
    "blocks target-user %s event even with no provider identity",
    async status => {
      inboxEvents = [{ status, userId: 42 }];
      selected = [current!];
      expect((await caller().followupQueue({})).items[0].canClose).toBe(false);
      expect(
        (await caller().followupDetail({ userId: 42 })).item.canClose
      ).toBe(false);
      await expect(caller().saveFollowup(closeInput())).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(writeQueries()).toEqual([]);
    }
  );
  it.each(
    ["pending", "failed"].flatMap(status =>
      [null, 99].flatMap(userId => [
        { status, userId, paymentId: "PM42" },
        { status, userId, mandateId: "MD42" },
        { status, userId, subscriptionId: "SB42" },
      ])
    )
  )(
    "blocks relevant unresolved provider link despite missing/conflicting user mapping %j",
    async event => {
      inboxEvents = [event];
      selected = [current!];
      expect((await caller().followupQueue({})).items[0].canClose).toBe(false);
      expect(
        (await caller().followupDetail({ userId: 42 })).item.canClose
      ).toBe(false);
      await expect(caller().saveFollowup(closeInput())).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(writeQueries()).toEqual([]);
    }
  );
  it("holds an unmapped subscription tied to a target mandate for review", async () => {
    subscriptionLinks.push({
      userId: null,
      mandateId: "MD42",
      subscriptionId: "SB-unmapped",
    });
    inboxEvents = [
      { status: "failed", userId: null, subscriptionId: "SB-unmapped" },
    ];
    await expect(caller().saveFollowup(closeInput())).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(writeQueries()).toEqual([]);
  });
  it("does not ignore unresolved links to a historical target mandate/subscription", async () => {
    mandateLinks.push({ userId: 42, mandateId: "MD42-old" });
    subscriptionLinks.push({
      userId: 42,
      mandateId: "MD42-old",
      subscriptionId: "SB42-old",
    });
    inboxEvents = [
      { status: "pending", userId: null, subscriptionId: "SB42-old" },
    ];
    await expect(caller().saveFollowup(closeInput())).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(writeQueries()).toEqual([]);
  });
  it("does not treat processed or ignored target events as an unresolved backlog", async () => {
    inboxEvents = [
      { status: "processed", userId: 42, paymentId: "PM42" },
      {
        status: "ignored",
        userId: null,
        mandateId: "MD42",
        subscriptionId: "SB42",
      },
    ];
    await expect(caller().saveFollowup(closeInput())).resolves.toMatchObject({
      version: 1,
    });
    expect(writeQueries()).toHaveLength(2);
  });
  it("checks provider identity links independently of inbox ownership in the full shared query", async () => {
    selected = [current!];
    await caller().followupQueue({});
    await caller().followupDetail({ userId: 42 });
    await caller().saveFollowup(closeInput());
    const financialQueries = queries.filter(query =>
      query.sql.startsWith("WITH target_subscriptions AS (")
    );
    expect(financialQueries).toHaveLength(3);
    for (const query of financialQueries) {
      expect(query.sql).toContain(
        "`membership_payment_inbox`.`status` IN ('pending', 'failed') AND ("
      );
      expect(query.sql).toContain(
        "`membership_payment_inbox`.`userId` = u.id OR EXISTS"
      );
      expect(query.sql).toContain(
        "FROM `membership_payment_obligations` event_payment WHERE event_payment.userId = u.id AND CONVERT(event_payment.paymentId USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(`membership_payment_inbox`.`paymentId` USING utf8mb4) COLLATE utf8mb4_unicode_ci"
      );
      expect(query.sql).toContain(
        "FROM `gc_mandates` event_mandate WHERE event_mandate.userId = u.id AND CONVERT(event_mandate.mandateId USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(`membership_payment_inbox`.`mandateId` USING utf8mb4) COLLATE utf8mb4_unicode_ci"
      );
      expect(query.sql).toContain(
        "FROM `gc_subscriptions` event_subscription WHERE event_subscription.userId IN (?) UNION ALL"
      );
      expect(query.sql).toContain(
        "ON CONVERT(subscription_mandate.mandateId USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(event_subscription.mandateId USING utf8mb4) COLLATE utf8mb4_unicode_ci WHERE subscription_mandate.userId IN (?)"
      );
      expect(query.sql).toContain(
        "CONVERT(event_subscription.subscriptionId USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(`membership_payment_inbox`.`subscriptionId` USING utf8mb4) COLLATE utf8mb4_unicode_ci OR CONVERT(event_subscription.mandateId USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(`membership_payment_inbox`.`mandateId` USING utf8mb4) COLLATE utf8mb4_unicode_ci"
      );
      expect(query.sql).toContain("AS unresolvedEventCount");
      expect(query.sql).not.toContain(
        "`membership_payment_inbox`.`userId` IS NULL"
      );
    }
  });
  it("normalizes exactly the five new cross-table ID predicates in counts, list, detail and transactional close", async () => {
    selected = [current!];
    await caller().followupQueue({});
    await caller().followupDetail({ userId: 42 });
    await caller().saveFollowup(closeInput());
    const financialQueries = queries.filter(query =>
      query.sql.startsWith("WITH target_subscriptions AS (")
    );
    expect(financialQueries).toHaveLength(3);
    for (const query of financialQueries) {
      const evidence = query.sql.slice(
        0,
        query.sql.indexOf("AS unresolvedEventCount")
      );
      expect(evidence.match(/CONVERT\(/g)).toHaveLength(10);
      expect(evidence.match(/COLLATE utf8mb4_unicode_ci/g)).toHaveLength(10);
      expect(evidence).not.toMatch(/BINARY|LOWER|TRIM|COALESCE|<=>/);
      expect(query.sql).toContain("FROM `users` u WHERE u.id IN (");
    }
    // The legacy financial comparison remains untouched and out of evidence.
    for (const query of queries.filter(query =>
      /\) followup_(counts|rows|detail|current) WHERE/.test(query.sql)
    )) {
      expect(query.sql).not.toContain("AS unresolvedEventCount");
      expect(query.sql).toContain(
        "latest_s.mandateId = `gc_mandates`.`mandateId`"
      );
    }
  });
  it.each([
    { paymentId: "pm42   " },
    { mandateId: "md42   " },
    { subscriptionId: "sb42   " },
    { subscriptionId: "sb-owned-via-mandate   ", viaMandate: true },
    { mandateId: "md-subscription-only   ", viaSubscription: true },
  ])(
    "keeps CI/trailing-space target links fail-closed %j",
    async ({ viaMandate, viaSubscription, ...ids }) => {
      if (viaMandate)
        subscriptionLinks.push({
          userId: null,
          mandateId: "md42   ",
          subscriptionId: "SB-owned-via-mandate",
        });
      if (viaSubscription)
        subscriptionLinks.push({
          userId: 42,
          mandateId: "MD-subscription-only",
          subscriptionId: "SB-extra",
        });
      inboxEvents = [{ status: "pending", userId: 99, ...ids }];
      selected = [current!];
      expect((await caller().followupQueue({})).items[0].canClose).toBe(false);
      expect(
        (await caller().followupDetail({ userId: 42 })).item.canClose
      ).toBe(false);
      await expect(caller().saveFollowup(closeInput())).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(writeQueries()).toEqual([]);
    }
  );
  it.each([
    { paymentId: null, mandateId: null, subscriptionId: null },
    {
      paymentId: "PM42-wrong",
      mandateId: "MD42-wrong",
      subscriptionId: "SB42-wrong",
    },
    { paymentId: " PM42", mandateId: " MD42", subscriptionId: " SB42" },
  ])(
    "does not invent target links for null, wrong or leading-space IDs %j",
    async ids => {
      inboxEvents = [{ status: "pending", userId: null, ...ids }];
      selected = [current!];
      expect((await caller().followupQueue({})).items[0].canClose).toBe(true);
      expect(
        (await caller().followupDetail({ userId: 42 })).item.canClose
      ).toBe(true);
      await expect(caller().saveFollowup(closeInput())).resolves.toMatchObject({
        version: 1,
      });
    }
  );
  it("rechecks target-linked events inside the transaction after a clear detail read", async () => {
    expect((await caller().followupDetail({ userId: 42 })).item.canClose).toBe(
      true
    );
    inboxEvents = [{ status: "failed", userId: null, paymentId: "PM42" }];
    await expect(caller().saveFollowup(closeInput())).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(transactionCount).toBe(1);
    expect(writeQueries()).toEqual([]);
  });
  it.each([
    { unresolvedEventCount: null },
    { unresolvedEventCount: undefined },
    { outstandingCount: null },
    { historyReviewRequired: null },
    { reviewIssue: null },
    { ddIssue: null },
    { onboardingDd: null },
    { pendingFeeCount: null },
  ])(
    "fails closed when target-specific evidence is unknown %j",
    async unknown => {
      current = item({ outstandingCount: 0, outstandingPence: 0, ...unknown });
      await expect(caller().saveFollowup(closeInput())).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(writeQueries()).toEqual([]);
    }
  );
  it.each([
    { accountPresent: 0 },
    { accountPresent: null },
    { lastSyncedAt: null },
  ])(
    "missing target ledger cannot close on a fresh provider scan %j",
    async missing => {
      current = item({ outstandingCount: 0, outstandingPence: 0, ...missing });
      selected = [current];
      expect((await caller().followupQueue({})).items[0].canClose).toBe(false);
      expect(
        (await caller().followupDetail({ userId: 42 })).item.canClose
      ).toBe(false);
      await expect(caller().saveFollowup(closeInput())).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(writeQueries()).toEqual([]);
    }
  );
  it("accepts scan and target ledger exactly at the fifteen-minute freshness boundary", async () => {
    health = { lastEventSyncAt: new Date(+now - 15 * 60 * 1000) };
    current = item({
      outstandingCount: 0,
      outstandingPence: 0,
      lastSyncedAt: new Date(+now - 15 * 60 * 1000),
    });
    await expect(caller().saveFollowup(closeInput())).resolves.toMatchObject({
      version: 1,
    });
  });
  it.each([new Date(+now - 15 * 60 * 1000 - 1), new Date(+now + 1), "invalid"])(
    "blocks stale, future or invalid actual target ledger %s",
    async lastSyncedAt => {
      current = item({
        outstandingCount: 0,
        outstandingPence: 0,
        lastSyncedAt,
      });
      await expect(caller().saveFollowup(closeInput())).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(writeQueries()).toEqual([]);
    }
  );
  it("requires fresh actual target ledger even after a globally fresh scan", async () => {
    current = item({
      outstandingCount: 0,
      outstandingPence: 0,
      lastSyncedAt: new Date(+now - 86400000),
    });
    await expect(caller().saveFollowup(closeInput())).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(writeQueries()).toEqual([]);
  });
});

describe("queue-only safe failure diagnostics", () => {
  it.each([
    [{ errno: 1267 }, "COLLATION"],
    [{ errno: 1270 }, "COLLATION"],
    [{ code: "ER_CANT_AGGREGATE_2COLLATIONS" }, "COLLATION"],
    [{ code: "ER_CANT_AGGREGATE_3COLLATIONS" }, "COLLATION"],
    [{ errno: 1146 }, "SCHEMA"],
    [{ errno: 1054 }, "SCHEMA"],
    [{ code: "ER_NO_SUCH_TABLE" }, "SCHEMA"],
    [{ code: "ER_BAD_FIELD_ERROR" }, "SCHEMA"],
    [{ errno: 1064 }, "QUERY_SYNTAX"],
    [{ code: "ER_PARSE_ERROR" }, "QUERY_SYNTAX"],
    [{ code: "ECONNREFUSED" }, "CONNECTION"],
    [{ code: "ETIMEDOUT" }, "CONNECTION"],
    [{ code: "PROTOCOL_CONNECTION_LOST" }, "CONNECTION"],
    [{ code: "PROTOCOL_SEQUENCE_TIMEOUT" }, "CONNECTION"],
    [{ errno: 2003 }, "CONNECTION"],
    [{ errno: 2013 }, "CONNECTION"],
    [{ code: "ER_ACCESS_DENIED_ERROR" }, "CONNECTION"],
    [{ code: "provider-token-sensitive" }, "UNKNOWN"],
    [
      { message: "ER_NO_SUCH_TABLE 1146 ETIMEDOUT", name: "ER_PARSE_ERROR" },
      "UNKNOWN",
    ],
    [null, "UNKNOWN"],
  ] as const)(
    "maps only allowlisted database fields %j to %s",
    async (driver, category) => {
      const sensitive =
        "SELECT secret FROM provider_payload token=private PM-sensitive";
      mocks.execute.mockRejectedValueOnce({
        message: sensitive,
        cause: driver,
        body: sensitive,
      });
      let caught: unknown;
      try {
        await loadPaymentFollowupQueue({}, 7);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(TRPCError);
      expect(caught).toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
        message: `Payment follow-up queue unavailable (PF_QUEUE_${category}). No successful refresh has occurred.`,
      });
      expect((caught as TRPCError).cause).toBeUndefined();
      expect(JSON.stringify(caught)).not.toContain(sensitive);
      expect(writeQueries()).toEqual([]);
    }
  );
  it("classifies a database cause at the last allowed depth", async () => {
    let error: unknown = { errno: 1267 };
    // readOnly adds one more TRPCError wrapper, for six inspected objects total.
    for (let depth = 0; depth < 4; depth++) error = { cause: error };
    mocks.execute.mockRejectedValueOnce(error);
    await expect(loadPaymentFollowupQueue({}, 7)).rejects.toMatchObject({
      message: expect.stringContaining("PF_QUEUE_COLLATION"),
    });
  });
  it("does not walk beyond six causes or loop on cyclic errors", async () => {
    let error: unknown = { errno: 1267 };
    for (let depth = 0; depth < 5; depth++) error = { cause: error };
    mocks.execute.mockRejectedValueOnce(error);
    await expect(loadPaymentFollowupQueue({}, 7)).rejects.toMatchObject({
      message: expect.stringContaining("PF_QUEUE_UNKNOWN"),
    });
    const cyclic: { cause?: unknown } = {};
    cyclic.cause = cyclic;
    mocks.execute.mockRejectedValueOnce(cyclic);
    await expect(loadPaymentFollowupQueue({}, 7)).rejects.toMatchObject({
      message: expect.stringContaining("PF_QUEUE_UNKNOWN"),
    });
  });
  it.each(["FORBIDDEN", "UNAUTHORIZED", "BAD_REQUEST"] as const)(
    "preserves actual %s errors",
    async code => {
      const error = new TRPCError({
        code,
        message: "Unchanged authorization or validation failure",
      });
      mocks.execute.mockRejectedValueOnce(error);
      await expect(loadPaymentFollowupQueue({}, 7)).rejects.toBe(error);
    }
  );
  it("preserves input validation before accessing the database", async () => {
    await expect(
      loadPaymentFollowupQueue({ pageSize: 101 }, 7)
    ).rejects.toMatchObject({ name: "ZodError" });
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it("maps count or selected-row SQL failures, not just initial connection failures", async () => {
    const implementation = mocks.execute.getMockImplementation()!;
    for (const stage of [
      "SELECT COALESCE(SUM(status",
      ") followup_rows WHERE",
    ]) {
      mocks.execute.mockImplementation(async (query: SQL) => {
        if (dialect.sqlToQuery(query).sql.replace(/\s+/g, " ").includes(stage))
          throw { errno: 1267, sqlMessage: "sensitive SQL" };
        return implementation(query);
      });
      await expect(loadPaymentFollowupQueue({}, 7)).rejects.toMatchObject({
        message: expect.stringContaining("PF_QUEUE_COLLATION"),
      });
    }
  });
  it("leaves detail errors under the existing generic read boundary", async () => {
    mocks.execute.mockRejectedValueOnce({
      errno: 1267,
      sqlMessage: "sensitive SQL",
    });
    await expect(caller().followupDetail({ userId: 42 })).rejects.toMatchObject(
      {
        code: "INTERNAL_SERVER_ERROR",
        message:
          "Unable to read membership payment issues. No successful refresh has occurred; check provider/schema health.",
      }
    );
  });
});

describe("page-scoped closure evidence planning", () => {
  const isEvidence = (text: string) =>
    text.startsWith("WITH target_subscriptions AS (");
  function overrideEvidence(result: unknown[] | Error) {
    const implementation = mocks.execute.getMockImplementation()!;
    mocks.execute.mockImplementation(async (query: SQL) => {
      if (
        isEvidence(dialect.sqlToQuery(query).sql.replace(/\s+/g, " ").trim())
      ) {
        if (result instanceof Error) throw result;
        return [result, []];
      }
      return implementation(query);
    });
  }
  function clearItem(userId = 42) {
    return item({ userId, outstandingCount: 0, outstandingPence: 0 });
  }
  const closeRequest = () =>
    input({
      kind: "close",
      status: "closed",
      nextAction: "",
      nextFollowUpDate: null,
      channel: undefined,
      occurredAt: undefined,
    });
  it("counts and ordered LIMIT never contain the closure scan or normalized ID comparisons", async () => {
    await caller().followupQueue({ pageSize: 25 });
    const planned = queries.filter(query =>
      /\) followup_(counts|rows) WHERE/.test(query.sql)
    );
    expect(planned).toHaveLength(2);
    for (const query of planned) {
      expect(query.sql).not.toContain("unresolvedEventCount");
      expect(query.sql).not.toContain("COLLATE utf8mb4_unicode_ci");
      expect(query.sql).not.toContain("event_subscription");
    }
    const pageIndex = queries.findIndex(query =>
      query.sql.includes(") followup_rows WHERE")
    );
    const evidenceIndex = queries.findIndex(query => isEvidence(query.sql));
    expect(evidenceIndex).toBeGreaterThan(pageIndex);
    expect(queries[pageIndex].sql).toContain(
      "ORDER BY isEscalated DESC, isOverdue DESC, isDueToday DESC, contactCount ASC, nextFollowUpDate ASC, userId ASC LIMIT ? OFFSET ?"
    );
  });
  it("queries only returned page IDs, not matching total or requested offset, and preserves order", async () => {
    counts.all = 201;
    selected = [clearItem(84), clearItem(42)];
    overrideEvidence([
      { userId: 42, unresolvedEventCount: 1 },
      { userId: 84, unresolvedEventCount: 0 },
    ]);
    const result = await caller().followupQueue({ page: 3, pageSize: 2 });
    expect(result.items.map(row => [row.userId, row.canClose])).toEqual([
      [84, true],
      [42, false],
    ]);
    // Override above intentionally intercepts the evidence query; inspect its actual compiled parameters.
    const calls = mocks.execute.mock.calls.map(([query]) =>
      dialect.sqlToQuery(query)
    );
    const evidence = calls.find(query =>
      isEvidence(query.sql.replace(/\s+/g, " ").trim())
    )!;
    expect(evidence.params).toEqual([84, 42, 84, 42, 84, 42]);
    expect(evidence.sql).toContain("WHERE u.id IN (?, ?)");
    expect(evidence.sql).toContain("UNION ALL");
    expect(evidence.sql).not.toContain("SELECT DISTINCT");
    expect(result).toMatchObject({ total: 201, page: 3, totalPages: 101 });
  });
  it("does not query closure evidence on an empty page", async () => {
    selected = [];
    counts.all = 0;
    const result = await caller().followupQueue({});
    expect(result.items).toEqual([]);
    expect(queries.some(query => isEvidence(query.sql))).toBe(false);
  });
  it("restricts detail and transactional financial predicates and evidence to the exact target", async () => {
    current = clearItem();
    await caller().followupDetail({ userId: 42 });
    await caller().saveFollowup(closeRequest());
    const exact = queries.filter(query =>
      /\) followup_(detail|current) WHERE/.test(query.sql)
    );
    expect(exact).toHaveLength(2);
    for (const query of exact) {
      expect(query.sql).toContain("AND u.id = ?");
      expect(query.params.slice(-2)).toEqual([42, 42]);
    }
    const evidence = queries.filter(query => isEvidence(query.sql));
    expect(evidence).toHaveLength(2);
    expect(evidence.map(query => query.params)).toEqual([
      [42, 42, 42],
      [42, 42, 42],
    ]);
    const lockIndex = queries.findIndex(query =>
      query.sql.endsWith("FOR UPDATE")
    );
    expect(
      queries.findIndex(
        (query, index) => index > lockIndex && isEvidence(query.sql)
      )
    ).toBeGreaterThan(lockIndex);
  });
  it("does not pay for closure evidence on an ordinary contact update", async () => {
    await caller().saveFollowup(input());
    expect(queries.some(query => isEvidence(query.sql))).toBe(false);
    expect(writeQueries()).toHaveLength(2);
  });
  it.each([
    { evidence: [] },
    { evidence: [{ userId: 99, unresolvedEventCount: 0 }] },
    { evidence: [{ userId: 42, unresolvedEventCount: null }] },
    { evidence: [{ userId: 42 }] },
  ])(
    "never converts missing, wrong-target or null evidence into zero: %j",
    async ({ evidence }) => {
      current = clearItem();
      selected = [current];
      overrideEvidence(evidence);
      expect((await caller().followupQueue({})).items[0].canClose).toBe(false);
      expect(
        (await caller().followupDetail({ userId: 42 })).item.canClose
      ).toBe(false);
      await expect(caller().saveFollowup(closeRequest())).rejects.toMatchObject(
        { code: "PRECONDITION_FAILED" }
      );
      expect(writeQueries()).toEqual([]);
    }
  );
  it("keeps one missing page result unknown while accepting a separately proven zero", async () => {
    selected = [clearItem(42), clearItem(84)];
    overrideEvidence([{ userId: 84, unresolvedEventCount: 0 }]);
    const result = await caller().followupQueue({});
    expect(result.items.map(row => row.canClose)).toEqual([false, true]);
  });
  it("propagates closure-evidence query failure without a successful queue refresh or mutation", async () => {
    current = clearItem();
    selected = [current];
    overrideEvidence(new Error("sensitive provider SQL"));
    await expect(caller().followupQueue({})).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: expect.stringContaining("PF_QUEUE_UNKNOWN"),
    });
    await expect(caller().followupDetail({ userId: 42 })).rejects.toMatchObject(
      { code: "INTERNAL_SERVER_ERROR" }
    );
    await expect(caller().saveFollowup(closeRequest())).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(writeQueries()).toEqual([]);
    expect(stored).toBeNull();
    expect(audits).toEqual([]);
  });
});

describe("page-scoped historical identity retention", () => {
  it.each([
    { mandateId: "md42-old   " },
    { subscriptionId: "sb-conflicting-owner   " },
    { mandateId: "MD42-OLD" },
  ])(
    "holds exact target links across all historical mandates despite conflicting subscription mapping %j",
    async ids => {
      current = item({ outstandingCount: 0, outstandingPence: 0 });
      selected = [current];
      mandateLinks.push({ userId: 42, mandateId: "MD42-old" });
      subscriptionLinks.push({
        userId: 99,
        mandateId: "md42-old   ",
        subscriptionId: "SB-conflicting-owner",
      });
      inboxEvents = [{ status: "failed", userId: 99, ...ids }];
      expect((await caller().followupQueue({})).items[0].canClose).toBe(false);
      expect(
        (await caller().followupDetail({ userId: 42 })).item.canClose
      ).toBe(false);
      await expect(
        caller().saveFollowup(
          input({
            kind: "close",
            status: "closed",
            nextAction: "",
            nextFollowUpDate: null,
          })
        )
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(writeQueries()).toEqual([]);
    }
  );
});
