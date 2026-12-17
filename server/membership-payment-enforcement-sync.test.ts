import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
const m = vi.hoisted(() => ({
  getDb: vi.fn(),
  outbox: vi.fn(),
  process: vi.fn(),
  record: vi.fn(),
  merge: vi.fn(),
}));
vi.mock("./db", () => ({ getDb: m.getDb }));
vi.mock("./membership-payment-service", () => ({
  processMembershipPaymentOutbox: m.outbox,
  processMembershipPaymentAccount: m.process,
  recordMembershipPaymentEvent: m.record,
}));
vi.mock("./gocardless-db", () => ({ createPaymentEvent: vi.fn() }));
vi.mock("./agent-merge-identity", () => ({ assertAgentNotMerged: m.merge }));
vi.mock("./gocardless-email-link-lock", () => ({
  withGoCardlessEmailLinkLock: (work: () => unknown) => work(),
}));
import {
  gcSubscriptions,
  gcMandates,
  users,
  membershipPaymentControl as controlTable,
  membershipPaymentInbox as inboxTable,
} from "../drizzle/schema";
import {
  reconcileMembershipPayments,
  recoverPendingMembershipEvents,
} from "./membership-payment-sync";
const dialect = new MySqlDialect();
const emptyOutbox = { accepted: 0, failed: 0, ambiguous: 0, skipped: 0 };
function fixture(count = 3, payments = false) {
  const control: any = {
    id: 1,
    enabled: false,
    activatedAt: null,
    lastEventSyncAt: new Date("2026-12-01T00:00:00Z"),
    lastSuccessAt: new Date("2026-11-01T00:00:00Z"),
    syncLockToken: null,
    syncLockedUntil: null,
  };
  const rows: any[] = Array.from({ length: count }, (_, n) => {
    const event = {
      id: `EV_${n + 1}`,
      action: payments ? "failed" : "unsupported",
      resource_type: "payments",
      created_at: `2026-12-01T00:00:${String(n).padStart(2, "0")}.000Z`,
      links: { payment: `PM_${n + 1}` },
    };
    return {
      id: n + 1,
      eventId: event.id,
      userId: null,
      paymentId: event.links.payment,
      subscriptionId: null,
      mandateId: null,
      status: "pending",
      occurredAt: new Date(event.created_at),
      processingAttempts: 0,
      rawPayload: JSON.stringify(event),
      source: "reconciliation",
      nextProcessingAt: null,
    };
  });
  const writes: any[] = [];
  const inserts: any[] = [];
  let locked = false;
  function selection(table: any, shape: any, filter: any) {
    const query = dialect.sqlToQuery(filter);
    const idMatch = query.sql.match(/`membership_payment_inbox`\.`id` = \?/);
    const id = idMatch ? query.params[0] : undefined;
    let data: any[] =
      table === controlTable
        ? [control]
        : table === gcSubscriptions
          ? [{ userId: 42, subscriptionId: "SB_MEMBER", mandateId: "MD_MEMBER" }]
          : table === gcMandates ? [{ userId: 42, mandateId: "MD_MEMBER" }]
          : table === users ? [{ id: 42, role: "agent" }]
          : table === inboxTable
            ? shape
              ? [
                  {
                    pending: rows.filter(r => r.status === "pending").length,
                    failed: rows.filter(r => r.status === "failed").length,
                  },
                ]
              : rows.filter(r =>
                  id !== undefined
                    ? r.id === id
                    : ["pending", "failed"].includes(r.status) &&
                      (!r.nextProcessingAt || r.nextProcessingAt <= new Date())
                )
            : [];
    const out: any = {
      then: (resolve: any, reject: any) =>
        Promise.resolve(data).then(resolve, reject),
      limit: async (n: number) => data.slice(0, n),
      orderBy: () => {
        data.sort(
          (a, b) =>
            (a.nextProcessingAt?.getTime() ?? 0) -
              (b.nextProcessingAt?.getTime() ?? 0) || a.id - b.id
        );
        return out;
      },
    };
    return out;
  }
  const db = {
    select: (shape?: any) => ({
      from: (table: any) => ({
        where: (filter: any) => selection(table, shape, filter),
      }),
    }),
    insert: (table: any) => ({
      values: (value: any) => ({
        onDuplicateKeyUpdate: async () => {
          inserts.push({ table, value });
          return [{ affectedRows: 1 }];
        },
      }),
    }),
    execute: vi.fn(async () => [[], []]),
    update: (table: any) => ({
      set: (value: any) => ({
        where: async (filter: any) => {
          const query = dialect.sqlToQuery(filter);
          writes.push({ table, value, query });
          if (table === controlTable) {
            if (locked && value.syncLockToken) return [{ affectedRows: 0 }];
            if (
              query.sql.includes("`syncLockToken` = ?") &&
              (control.syncLockToken !== query.params[1] ||
                (query.sql.includes("CURRENT_TIMESTAMP") &&
                  control.syncLockedUntil <= new Date()))
            )
              return [{ affectedRows: 0 }];
            Object.assign(control, value);
          } else if (table === inboxTable) {
            const target = query.sql.includes("`eventId` = ?")
              ? rows.find(r => r.eventId === query.params[0])
              : rows.find(r => r.id === query.params[0]);
            if (target && ["pending", "failed"].includes(target.status))
              Object.assign(target, value);
          }
          return [{ affectedRows: 1 }];
        },
      }),
    }),
  };
  const fetcher = vi.fn(async (url: string) => {
    if (url.includes("/events?"))
      return {
        ok: true,
        json: async () => ({ events: [], meta: { cursors: { after: null } } }),
      };
    if (url.includes("/subscriptions/")) return {
      ok: true, json: async () => ({ subscriptions: { id: "SB_MEMBER", name: "JLT Member Membership", interval_unit: "monthly", interval: 1, links: { mandate: "MD_MEMBER" } } }),
    };
    const id = url.split("/").pop();
    return {
      ok: true,
      json: async () => ({
        payments: {
          id,
          amount: 9900,
          currency: "GBP",
          status: "failed",
          links: { subscription: "SB_MEMBER", mandate: "MD_MEMBER" },
        },
      }),
    };
  });
  m.getDb.mockResolvedValue(db);
  m.outbox.mockResolvedValue(emptyOutbox);
  vi.stubGlobal("fetch", fetcher);
  return {
    rows,
    control,
    db,
    writes,
    inserts,
    fetcher,
    lock: () => {
      locked = true;
    },
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  m.process.mockReset();
  vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", "fixture-only");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
describe("independent reconciliation phase turns", () => {
  it("provider-list failure still processes durable receipts and outbox but preserves scan cursor and original lastSuccess", async () => {
    const h = fixture(3);
    const sync = h.control.lastEventSyncAt,
      success = h.control.lastSuccessAt;
    h.fetcher.mockResolvedValueOnce({ ok: false, status: 429 } as any);
    await expect(reconcileMembershipPayments()).rejects.toThrow("HTTP 429");
    expect(h.rows.every(r => r.status === "ignored")).toBe(true);
    expect(m.outbox).toHaveBeenCalledWith(50);
    expect(h.control.lastEventSyncAt).toEqual(sync);
    expect(h.control.lastSuccessAt).toEqual(success);
    expect(h.control.enabled).toBe(false);
    expect(h.control.syncLockToken).toBeNull();
  });
  it("does not replace provider failure with failed durable/outbox phase", async () => {
    const h = fixture(1, true);
    h.fetcher.mockResolvedValueOnce({ ok: false, status: 429 } as any);
    m.merge.mockRejectedValueOnce(new Error("actual mapping review"));
    m.outbox.mockRejectedValueOnce(new Error("outbox private error"));
    await expect(reconcileMembershipPayments()).rejects.toThrow("HTTP 429");
    expect(h.rows[0]).toMatchObject({
      status: "failed",
      lastError: "actual mapping review",
      processingAttempts: 1,
    });
    expect(m.outbox).toHaveBeenCalledOnce();
  });
  it("incomplete repeated pagination does not advance cursor and still gives durable queue a turn", async () => {
    const h = fixture(1);
    const sync = h.control.lastEventSyncAt;
    h.fetcher.mockImplementation(async () => ({
      ok: true,
      json: async () => ({ events: [], meta: { cursors: { after: "SAME" } } }),
    }));
    await expect(reconcileMembershipPayments()).rejects.toThrow(
      "Incomplete event pagination"
    );
    expect(h.rows[0].status).toBe("ignored");
    expect(h.control.lastEventSyncAt).toEqual(sync);
  });
  it("scan budget cannot consume recovery budget", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T10:00:00Z"));
    const h = fixture(1);
    h.fetcher.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date("2026-12-17T10:00:46Z"));
      return { ok: true, json: async () => ({ events: [] }) };
    });
    await expect(reconcileMembershipPayments()).rejects.toThrow(
      "budget exhausted"
    );
    expect(h.rows[0].status).toBe("ignored");
    expect(m.outbox).toHaveBeenCalledOnce();
  });
  it("held reconciliation lease causes skip before provider, durable queue or outbox", async () => {
    const h = fixture();
    h.lock();
    expect(await reconcileMembershipPayments()).toEqual({
      skipped: "another reconciliation is running",
    });
    expect(h.fetcher).not.toHaveBeenCalled();
    expect(m.outbox).not.toHaveBeenCalled();
    expect(h.rows[0].status).toBe("pending");
  });
  it("worker can stop new work between phases and cannot stamp healthy success", async () => {
    const h = fixture(1);
    const old = h.control.lastSuccessAt;
    let allowed = true;
    h.fetcher.mockImplementationOnce(async () => {
      allowed = false;
      return { ok: true, json: async () => ({ events: [] }) };
    });
    await expect(
      reconcileMembershipPayments({ canRun: () => allowed })
    ).rejects.toThrow("stopped");
    expect(m.outbox).not.toHaveBeenCalled();
    expect(h.rows[0].status).toBe("pending");
    expect(h.control.lastSuccessAt).toEqual(old);
  });
  it("worker outbox has per-item launch turns and stops after a failed/uncertain dispatch", async () => {
    fixture(0);
    m.outbox
      .mockResolvedValueOnce({ ...emptyOutbox, accepted: 1 })
      .mockResolvedValueOnce({ ...emptyOutbox, failed: 1 });
    await expect(
      reconcileMembershipPayments({ canRun: () => true })
    ).rejects.toThrow("requires review");
    expect(m.outbox.mock.calls).toEqual([[1], [1]]);
  });
});
describe("explicit deferred-decision retry discovery", () => {
  const decision = {
    schemaVersion: 1,
    userId: 42,
    status: "deferred",
    reasonCode: "missing_records",
    triggerEventId: "EV_AUTHORIZED",
    evaluatedAt: "2026-12-01T00:00:00.000Z",
    failedAttempts: 3,
    outstandingCount: 3,
  };
  const row = () => ({
    datasetId: "membership-enforcement-decision-v1:42",
    mode: "live",
    ownerUserId: 0,
    stateVersion: 1,
    state: JSON.stringify(decision),
  });
  it("rechecks only saved deferred decisions through canonical account transaction, with no historical account scan", async () => {
    const h = fixture(0);
    h.control.enabled = true;
    h.control.activatedAt = new Date("2026-11-01T00:00:00Z");
    h.db.execute
      .mockResolvedValueOnce([[row()], []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []])
      .mockResolvedValueOnce([[{ pending: 0 }], []]);
    expect(await reconcileMembershipPayments()).toMatchObject({
      status: "complete",
    });
    expect(m.process).toHaveBeenCalledWith(42);
    const query = dialect.sqlToQuery(h.db.execute.mock.calls[0][0]);
    expect(query.params).toContain("deferred");
    expect(query.sql).toContain("ORDER BY updatedAt,datasetId LIMIT ?");
    expect(query.params.at(-1)).toBe(50);
    expect(query.sql).not.toContain("UNION");
    expect(query.sql).not.toContain("membership_payment_accounts");
  });
  it("a still-deferred saved decision keeps recovery in progress and cannot refresh healthy time", async () => {
    const h = fixture(0);
    h.control.enabled = true;
    h.control.activatedAt = new Date("2026-11-01T00:00:00Z");
    const success = h.control.lastSuccessAt;
    h.db.execute
      .mockResolvedValueOnce([[row()], []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []])
      .mockResolvedValueOnce([[{ pending: 1 }], []]);
    expect(await reconcileMembershipPayments()).toMatchObject({
      status: "in_progress",
      recovered: { pending: 1, backlog: 1 },
    });
    expect(h.control.lastSuccessAt).toEqual(success);
  });
  it("a malformed deferred user binding remains review, not authorization to process", async () => {
    const h = fixture(0);
    h.control.enabled = true;
    h.control.activatedAt = new Date("2026-11-01T00:00:00Z");
    h.db.execute.mockResolvedValueOnce([
      [{ ...row(), datasetId: "membership-enforcement-decision-v1:43" }],
      [],
    ]);
    await expect(reconcileMembershipPayments()).rejects.toThrow(
      "Invalid deferred enforcement metadata"
    );
    expect(m.process).not.toHaveBeenCalled();
    expect(m.outbox).toHaveBeenCalledOnce();
  });
  it("disabled rules never discover processed historical or deferred threshold accounts", async () => {
    const h = fixture(0);
    expect(await reconcileMembershipPayments()).toMatchObject({
      status: "complete",
      automationEnabled: false,
    });
    expect(h.db.execute).not.toHaveBeenCalled();
    expect(m.process).not.toHaveBeenCalled();
  });
});
describe("durable pending fairness", () => {
  it("paused future rows remain pending and are deferred so later rows get a turn across bounded runs", async () => {
    const h = fixture(4, true);
    m.process.mockImplementation(async () => undefined); // canonical service leaves them pending while paused
    const first = await recoverPendingMembershipEvents(2);
    expect(first).toEqual({
      completed: 0,
      errors: 0,
      pending: 4,
      failed: 0,
      backlog: 4,
    });
    expect(
      h.rows
        .slice(0, 2)
        .every(r => r.status === "pending" && r.nextProcessingAt > new Date())
    ).toBe(true);
    const second = await recoverPendingMembershipEvents(2);
    expect(second.completed).toBe(0);
    expect(m.record.mock.calls.map(c => c[0].eventId)).toEqual([
      "EV_1",
      "EV_2",
      "EV_3",
      "EV_4",
    ]);
    expect(
      h.rows.every(r => r.status === "pending" && r.processingAttempts === 0)
    ).toBe(true);
  });
  it("after pause resumes only canonical processing can mark actual checkpoint complete", async () => {
    const h = fixture(1, true);
    m.process.mockImplementation(async () => {
      h.rows[0].status = "processed";
    });
    expect(await recoverPendingMembershipEvents(1)).toEqual({
      completed: 1,
      errors: 0,
      pending: 0,
      failed: 0,
      backlog: 0,
    });
    expect(h.writes.some(w => w.value.status === "processed")).toBe(false);
  });
  it("malformed/misbound retained payload remains failed review, never ignored", async () => {
    const h = fixture(1);
    h.rows[0].rawPayload = JSON.stringify({
      id: "WRONG",
      created_at: "2026-12-01T00:00:00Z",
    });
    const out = await recoverPendingMembershipEvents(1);
    expect(out).toMatchObject({ completed: 0, errors: 1, failed: 1 });
    expect(h.rows[0].lastError).toContain("identity");
    expect(m.process).not.toHaveBeenCalled();
  });
  it("mapping failures have real backoff and do not monopolise subsequent turns", async () => {
    const h = fixture(2, true);
    m.merge.mockRejectedValueOnce(new Error("missing owner"));
    m.process.mockImplementation(async () => {
      h.rows[1].status = "processed";
    });
    expect(await recoverPendingMembershipEvents(1)).toMatchObject({
      completed: 0,
      errors: 1,
      failed: 1,
    });
    expect(await recoverPendingMembershipEvents(1)).toMatchObject({
      completed: 1,
      failed: 1,
    });
    expect(h.rows[0]).toMatchObject({
      status: "failed",
      lastError: "missing owner",
    });
  });
});

describe("deferred enforcement bounded fairness", () => {
  function candidate(id: number, malformed = false) {
    return {
      datasetId: `membership-enforcement-decision-v1:${id}`,
      mode: "live",
      ownerUserId: 0,
      stateVersion: 1,
      updatedAt: new Date(Date.parse("2026-12-01T00:00:00Z") + id),
      state: JSON.stringify({
        schemaVersion: 1,
        userId: malformed ? 999999 : id,
        status: "deferred",
        reasonCode: "missing_records",
        triggerEventId: `EV_${id}`,
        evaluatedAt: "2026-12-01T00:00:00.000Z",
        failedAttempts: 3,
        outstandingCount: 1,
      }),
    };
  }
  function persistentQueue(queue: ReturnType<typeof candidate>[]) {
    const h = fixture(0);
    h.control.enabled = true;
    h.control.activatedAt = new Date("2026-11-01T00:00:00Z");
    const selections: string[][] = [];
    const touches: ReturnType<typeof dialect.sqlToQuery>[] = [];
    const eligible = () =>
      queue.filter(
        r =>
          r.datasetId.startsWith("membership-enforcement-decision-v1:") &&
          r.mode === "live" &&
          r.ownerUserId === 0 &&
          JSON.parse(r.state).status === "deferred"
      );
    h.db.execute.mockImplementation(async statement => {
      const query = dialect.sqlToQuery(statement);
      if (query.sql.startsWith("SELECT datasetId")) {
        expect(query.sql).toContain("ORDER BY updatedAt,datasetId LIMIT ?");
        expect(query.sql).not.toContain("UNION");
        expect(query.params).toEqual([
          8192,
          "membership-enforcement-decision-v1:%",
          "live",
          0,
          "$.status",
          "deferred",
          50,
        ]);
        const selected = eligible()
          .sort(
            (a, b) =>
              a.updatedAt.getTime() - b.updatedAt.getTime() ||
              a.datasetId.localeCompare(b.datasetId)
          )
          .slice(0, 50);
        selections.push(selected.map(r => r.datasetId));
        return [
          selected.map(r => ({
            ...r,
            state: Buffer.byteLength(r.state) <= 8192 ? r.state : null,
          })),
          [],
        ];
      }
      if (query.sql.startsWith("UPDATE management_hq_datasets")) {
        touches.push(query);
        expect(query.sql).toContain("SET updatedAt = UTC_TIMESTAMP(3) WHERE");
        expect(query.sql).toContain("AND EXISTS (SELECT 1");
        expect(query.sql).toContain("syncLockedUntil > CURRENT_TIMESTAMP(3)");
        const [key, mode, owner, version, id, token] = query.params;
        expect([mode, owner, id]).toEqual(["live", 0, 1]);
        const target = queue.find(
          r =>
            r.datasetId === key &&
            r.mode === mode &&
            r.ownerUserId === owner &&
            r.stateVersion === version
        );
        const owned =
          h.control.syncLockToken === token &&
          h.control.syncLockedUntil > new Date();
        if (target && owned) target.updatedAt = new Date();
        return [{ affectedRows: target && owned ? 1 : 0 }, []];
      }
      expect(query.sql).toContain("SELECT COUNT(*) AS pending");
      return [[{ pending: eligible().length }], []];
    });
    return { ...h, queue, selections, touches };
  }
  it("rotates a FULL malformed first batch so the next bounded run reaches a later valid decision", async () => {
    const queue = Array.from({ length: 51 }, (_, n) =>
      candidate(n + 1, n < 50)
    );
    const before = queue.map(r => ({
      state: r.state,
      version: r.stateVersion,
    }));
    const h = persistentQueue(queue);
    const success = h.control.lastSuccessAt;
    await expect(reconcileMembershipPayments()).rejects.toThrow(
      "Invalid deferred enforcement metadata"
    );
    expect(m.process).not.toHaveBeenCalled();
    expect(h.touches).toHaveLength(50);
    expect(h.selections[0]).not.toContain(queue[50].datasetId);
    expect(
      queue.slice(0, 50).every(r => r.updatedAt > queue[50].updatedAt)
    ).toBe(true);
    await expect(reconcileMembershipPayments()).rejects.toThrow(
      "Invalid deferred enforcement metadata"
    );
    expect(h.selections[1][0]).toBe(queue[50].datasetId);
    expect(m.process.mock.calls).toEqual([[51]]);
    expect(
      queue.map(r => ({ state: r.state, version: r.stateVersion }))
    ).toEqual(before);
    expect(h.control.lastSuccessAt).toEqual(success);
  });
  it("rotates a FULL failing-account first batch before the later valid member", async () => {
    const h = persistentQueue(
      Array.from({ length: 51 }, (_, n) => candidate(n + 1))
    );
    m.process.mockImplementation(async id => {
      if (id <= 50) throw new Error("persistent account review");
    });
    await expect(reconcileMembershipPayments()).rejects.toThrow(
      "persistent account review"
    );
    expect(m.process).toHaveBeenCalledTimes(50);
    expect(m.process).not.toHaveBeenCalledWith(51);
    expect(h.touches).toHaveLength(50);
    m.process.mockClear();
    await expect(reconcileMembershipPayments()).rejects.toThrow(
      "persistent account review"
    );
    expect(m.process).toHaveBeenNthCalledWith(1, 51);
    expect(m.process).toHaveBeenCalledTimes(50);
  });
  it("25 persistent bad oldest and 25 bad newest cannot hide the valid middle", async () => {
    const h = persistentQueue(
      Array.from({ length: 51 }, (_, n) => candidate(n + 1, n !== 25))
    );
    await expect(reconcileMembershipPayments()).rejects.toThrow("metadata");
    expect(m.process.mock.calls).toEqual([[26]]);
    expect(h.selections[0]).toHaveLength(50);
    await expect(reconcileMembershipPayments()).rejects.toThrow("metadata");
    expect(h.selections[1][0]).toBe(h.queue[50].datasetId);
  });
  it("only touches scheduling time for invalid exact-shape, oversized and user-binding metadata", async () => {
    const queue = Array.from({ length: 5 }, (_, n) => candidate(n + 1));
    const states = queue.map(r => JSON.parse(r.state));
    states[0].userId = 999999;
    states[1].unexpected = "must remain exact";
    states[2].schemaVersion = 2;
    states[3].triggerEventId = null;
    states[4].reasonCode = "x".repeat(9000);
    queue.forEach((r, n) => (r.state = JSON.stringify(states[n])));
    const before = queue.map(r => ({ ...r }));
    const h = persistentQueue(queue);
    await expect(reconcileMembershipPayments()).rejects.toThrow("metadata");
    expect(m.process).not.toHaveBeenCalled();
    expect(h.touches).toHaveLength(5);
    queue.forEach((r, n) => {
      expect({ ...r, updatedAt: before[n].updatedAt }).toEqual(before[n]);
      expect(r.updatedAt).not.toEqual(before[n].updatedAt);
    });
  });
  it.each(["revision", "mode", "owner"])(
    "does not touch a concurrently changed %s",
    async changed => {
      const h = persistentQueue([candidate(1)]);
      const replacementTime = new Date("2026-12-02T00:00:00Z");
      m.process.mockImplementation(async () => {
        h.queue[0].updatedAt = replacementTime;
        if (changed === "revision") {
          h.queue[0].stateVersion++;
          h.queue[0].state = JSON.stringify({
            ...JSON.parse(h.queue[0].state),
            triggerEventId: "CONCURRENT_NEW_DECISION",
          });
        } else if (changed === "mode") h.queue[0].mode = "sample";
        else h.queue[0].ownerUserId = 7;
      });
      await reconcileMembershipPayments();
      expect(h.touches).toHaveLength(1);
      expect(h.queue[0].updatedAt).toEqual(replacementTime);
      if (changed === "revision") {
        expect(h.queue[0].stateVersion).toBe(2);
        expect(JSON.parse(h.queue[0].state).triggerEventId).toBe(
          "CONCURRENT_NEW_DECISION"
        );
      }
    }
  );
  it.each(["replaced", "expired"])(
    "cannot rotate or stamp health under a %s control lease",
    async lease => {
      const h = persistentQueue([candidate(1)]);
      const original = h.queue[0].updatedAt;
      const success = h.control.lastSuccessAt;
      m.process.mockImplementation(async () => {
        if (lease === "replaced") h.control.syncLockToken = "OTHER_OWNER";
        else h.control.syncLockedUntil = new Date(0);
      });
      await expect(reconcileMembershipPayments()).rejects.toThrow("lease lost");
      expect(h.touches).toHaveLength(0);
      expect(h.queue[0].updatedAt).toEqual(original);
      expect(h.control.lastSuccessAt).toEqual(success);
    }
  );
  it.each(["throws", "unavailable"])(
    "a rotation that %s is review error, never healthy success",
    async failure => {
      const h = persistentQueue([candidate(1)]);
      const success = h.control.lastSuccessAt;
      const execute = h.db.execute.getMockImplementation()!;
      h.db.execute.mockImplementation(async statement => {
        if (dialect.sqlToQuery(statement).sql.startsWith("UPDATE")) {
          if (failure === "throws") throw new Error("rotation write failed");
          return [[], []];
        }
        return execute(statement);
      });
      await expect(reconcileMembershipPayments()).rejects.toThrow(
        failure === "throws" ? "rotation write failed" : "rotation unavailable"
      );
      expect(h.control.lastSuccessAt).toEqual(success);
      expect(h.control.lastError).toContain("rotation");
      expect(m.outbox).toHaveBeenCalledOnce();
    }
  );
});
