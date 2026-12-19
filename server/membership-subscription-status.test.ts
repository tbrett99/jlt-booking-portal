import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";

const io = vi.hoisted(() => ({
  getDb: vi.fn(),
  mandate: vi.fn(),
  subscription: vi.fn(),
  inventory: vi.fn(),
  create: vi.fn(),
  write: vi.fn(),
  network: vi.fn(() => {
    throw new Error("Real network forbidden in status-reader tests");
  }),
}));
vi.mock("./db", () => ({ getDb: io.getDb, getRawDbPool: vi.fn() }));
vi.mock("./gocardless", () => ({
  getMandate: io.mandate,
  getSubscription: io.subscription,
  listSubscriptionsForCustomer: io.inventory,
  createSubscription: io.create,
}));
// Reader, policy, schema, ORM, current-mandate and CRM profile readers are real.
import { getVerifiedMembershipSubscriptionStatus as readStatus } from "./membership-subscription-status";

const dialect = new MySqlDialect();
type Row = Record<string, any>;
let tables: Record<string, Row[]>;
let beforeEvidence: (() => void) | undefined;
let reads: Array<{
  table: string;
  sql: string;
  params: unknown[];
  projection?: Row;
  limit?: number;
}>;
const ownMandate = (patch: Row = {}) => ({
  id: 1,
  userId: 42,
  mandateId: "MD_CURRENT",
  status: "active",
  preferredPaymentDay: 15,
  createdAt: new Date("2026-12-01"),
  ...patch,
});
const saved = (patch: Row = {}) => ({
  id: 2,
  userId: 42,
  mandateId: "MD_CURRENT",
  subscriptionId: "SB_CURRENT",
  status: "active",
  createdAt: new Date("2026-12-01"),
  ...patch,
});
const live = (patch: Row = {}) => ({
  id: "SB_CURRENT",
  status: "active",
  interval_unit: "monthly",
  interval: 1,
  links: { mandate: "MD_CURRENT" },
  ...patch,
});
function matches(row: Row, sql: string, params: unknown[]) {
  let offset = 0;
  const checks = Array.from(
    sql.matchAll(/`[^`]+`\.`([^`]+)`\s*(=\s*\?|in\s*\([^)]*\))/g),
    match => {
      const values = params.slice(
        offset,
        offset + (match[2].match(/\?/g)?.length ?? 0)
      );
      offset += values.length;
      return values.includes(row[match[1]]);
    }
  );
  if (!checks.length)
    throw new Error(`Unhandled synthetic database condition: ${sql}`);
  return sql.includes(" or ") ? checks.some(Boolean) : checks.every(Boolean);
}
function externalDatabase() {
  return {
    select(projection?: Row) {
      let name = "";
      let condition: any;
      let maximum: number | undefined;
      let ordered = false;
      const chain: any = {
        from(target: any) {
          name = getTableName(target);
          return chain;
        },
        where(value: any) {
          condition = value;
          return chain;
        },
        orderBy() {
          ordered = true;
          return chain;
        },
        limit(value: number) {
          maximum = value;
          return chain;
        },
        then(resolve: any, reject: any) {
          try {
            const compiled = dialect.sqlToQuery(condition);
            reads.push({
              table: name,
              ...compiled,
              projection,
              limit: maximum,
            });
            if (name === "gc_subscriptions" && projection) beforeEvidence?.();
            let rows = (tables[name] ?? [])
              .filter(row => matches(row, compiled.sql, compiled.params))
              .map(row => ({ ...row }));
            if (ordered)
              rows = [...rows].sort(
                (a, b) =>
                  (b.createdAt?.getTime() ?? 0) -
                    (a.createdAt?.getTime() ?? 0) || b.id - a.id
              );
            if (maximum !== undefined) rows = rows.slice(0, maximum);
            if (projection)
              rows = rows.map(row =>
                Object.fromEntries(
                  Object.keys(projection).map(key => [key, row[key]])
                )
              );
            return Promise.resolve(rows).then(resolve, reject);
          } catch (error) {
            return Promise.reject(error).then(resolve, reject);
          }
        },
      };
      return chain;
    },
    insert: io.write,
    update: io.write,
    delete: io.write,
    execute: io.write,
    transaction: io.write,
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  reads = [];
  beforeEvidence = undefined;
  vi.stubGlobal("fetch", io.network);
  io.write.mockImplementation(() => {
    throw new Error("Status read attempted mutation");
  });
  tables = {
    gc_mandates: [ownMandate()],
    gc_subscriptions: [saved()],
    agent_crm_profiles: [
      { userId: 42, paymentExempt: false, preferredPaymentDay: 28 },
    ],
  };
  io.getDb.mockResolvedValue(externalDatabase());
  io.mandate.mockResolvedValue({
    id: "MD_CURRENT",
    status: "active",
    scheme: "bacs",
  });
  io.subscription.mockResolvedValue(live());
});
afterEach(() => {
  expect(
    io.mandate.mock.calls.length + io.subscription.mock.calls.length
  ).toBeLessThanOrEqual(2);
  expect(io.mandate.mock.calls.every(([id]) => id === "MD_CURRENT")).toBe(true);
  for (const spy of [io.inventory, io.create, io.write, io.network])
    expect(spy).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
const blocked = {
  status: "review",
  complete: false,
  canCreate: false,
  subscriptionId: undefined,
};
const reconcileOnly = {
  status: "review",
  complete: false,
  canCreate: true,
  subscriptionId: undefined,
};

describe("actual bounded read-only membership subscription status reader", () => {
  it("returns ready only for the sole owned verified current active instruction", async () => {
    expect(await readStatus(42)).toMatchObject({
      status: "ready",
      complete: true,
      canCreate: false,
      subscriptionId: "SB_CURRENT",
      mandate: { preferredPaymentDay: 15 },
    });
    expect(io.subscription.mock.calls).toEqual([["SB_CURRENT"]]);
    const evidence = reads.find(
      read => read.table === "gc_subscriptions" && read.projection
    );
    expect(Object.keys(evidence!.projection!)).toEqual([
      "subscriptionId",
      "userId",
      "mandateId",
      "status",
    ]);
    expect(evidence?.limit).toBe(101);
  });
  it("rejects two different active subscription IDs for the same user/current mandate", async () => {
    tables.gc_subscriptions.push(saved({ id: 3, subscriptionId: "SB_SECOND" }));
    io.subscription.mockResolvedValue(live({ id: "SB_SECOND" }));
    expect(await readStatus(42)).toMatchObject(blocked);
    expect(io.subscription.mock.calls).toEqual([["SB_SECOND"]]);
  });
  it.each([42, 99, null])(
    "rejects duplicate provider ID rows even with owner %s",
    async userId => {
      tables.gc_subscriptions.push(saved({ id: 1, userId }));
      expect(await readStatus(42)).toMatchObject(blocked);
    }
  );
  it.each([99, null])(
    "finds duplicate ID evidence outside user/current mandate with owner %s",
    async userId => {
      tables.gc_subscriptions.push(
        saved({ id: 1, mandateId: "MD_FOREIGN", userId, status: "cancelled" })
      );
      expect(await readStatus(42)).toMatchObject(blocked);
    }
  );
  it.each([99, null])(
    "rejects foreign/null current-mandate instructions (owner %s)",
    async userId => {
      tables.gc_subscriptions.push(
        saved({ id: 1, userId, subscriptionId: "SB_FOREIGN" })
      );
      expect(await readStatus(42)).toMatchObject(blocked);
    }
  );
  it.each([99, null])(
    "blocks even ended foreign/null current-mandate evidence (owner %s)",
    async userId => {
      tables.gc_subscriptions = [
        saved({ status: "cancelled" }),
        saved({
          id: 1,
          userId,
          subscriptionId: "SB_FOREIGN",
          status: "finished",
        }),
      ];
      io.subscription.mockResolvedValue(live({ status: "cancelled" }));
      expect(await readStatus(42)).toMatchObject(blocked);
    }
  );
  it.each([99, null])(
    "preserves foreign/null current mandate owner rejection (%s)",
    async userId => {
      tables.gc_mandates.push(ownMandate({ id: 2, userId }));
      expect(await readStatus(42)).toMatchObject(blocked);
    }
  );
  it.each(["cancelled", "finished"])(
    "allows explicit reconciliation, not completion, for exactly verified %s history on the current mandate",
    async status => {
      tables.gc_subscriptions = [saved({ status })];
      io.subscription.mockResolvedValue(live({ status }));
      expect(await readStatus(42)).toMatchObject({
        ...reconcileOnly,
        verificationAvailable: true,
        subscription: {
          subscriptionId: "SB_CURRENT",
          status,
          localStatus: status,
        },
      });
    }
  );
  it.each(["cancelled", "finished"])(
    "allows explicit reconciliation, not completion, for exactly verified %s history on the old mandate",
    async status => {
      tables.gc_subscriptions = [
        saved({ mandateId: "MD_OLD", subscriptionId: "SB_OLD", status }),
      ];
      io.subscription.mockResolvedValue(
        live({ id: "SB_OLD", status, links: { mandate: "MD_OLD" } })
      );
      expect(await readStatus(42)).toMatchObject({
        ...reconcileOnly,
        subscription: { subscriptionId: "SB_OLD", mandateId: "MD_OLD", status },
      });
      expect(io.subscription.mock.calls).toEqual([["SB_OLD"]]);
    }
  );
  it.each(["cancelled", "finished"])(
    "keeps superseded %s history separate from the verified current active instruction",
    async status => {
      tables.gc_subscriptions.push(
        saved({ id: 1, subscriptionId: "SB_OLD", mandateId: "MD_OLD", status })
      );
      expect(await readStatus(42)).toMatchObject({
        status: "ready",
        complete: true,
        subscriptionId: "SB_CURRENT",
      });
      expect(io.subscription.mock.calls).toEqual([["SB_CURRENT"]]);
    }
  );
  it("does not let newer ended current history conceal the older sole active current instruction", async () => {
    tables.gc_subscriptions.push(
      saved({ id: 3, subscriptionId: "SB_ENDED", status: "cancelled" })
    );
    expect(await readStatus(42)).toMatchObject({
      status: "ready",
      complete: true,
      subscriptionId: "SB_CURRENT",
    });
    expect(io.subscription.mock.calls).toEqual([["SB_CURRENT"]]);
  });
  it.each(["active", "paused", "unknown"])(
    "blocks %s evidence on another mandate despite a verified current instruction",
    async status => {
      tables.gc_subscriptions.push(
        saved({ id: 1, subscriptionId: "SB_OLD", mandateId: "MD_OLD", status })
      );
      expect(await readStatus(42)).toMatchObject(blocked);
    }
  );
  it.each(["active", "paused", "unknown"])(
    "blocks old %s history instead of allowing a missing current subscription",
    async status => {
      tables.gc_subscriptions = [saved({ mandateId: "MD_OLD", status })];
      io.subscription.mockResolvedValue(
        live({ status, links: { mandate: "MD_OLD" } })
      );
      expect(await readStatus(42)).toMatchObject(blocked);
    }
  );
  it.each(["active", "paused", "unknown"])(
    "blocks competing %s evidence when ended history otherwise permits reconciliation",
    async status => {
      tables.gc_subscriptions = [
        saved({ status: "cancelled" }),
        saved({ id: 1, mandateId: "MD_OLD", subscriptionId: "SB_OLD", status }),
      ];
      io.subscription.mockResolvedValue(live({ status: "cancelled" }));
      expect(await readStatus(42)).toMatchObject(blocked);
    }
  );
  it.each(["paused", "unknown", "canceled"])(
    "blocks current %s status without treating it as ended",
    async status => {
      tables.gc_subscriptions = [saved({ status })];
      io.subscription.mockResolvedValue(live({ status }));
      expect(await readStatus(42)).toMatchObject(blocked);
    }
  );
  it.each(["active", "paused", "unknown", "finished"])(
    "blocks stale cancelled history when exact provider status is %s",
    async status => {
      tables.gc_subscriptions = [saved({ status: "cancelled" })];
      io.subscription.mockResolvedValue(live({ status }));
      expect(await readStatus(42)).toMatchObject(blocked);
    }
  );
  it.each([
    { id: "SB_DIFFERENT" },
    { links: { mandate: "MD_WRONG" } },
    { links: undefined },
  ])(
    "blocks provider identity/mandate mismatch on ended history",
    async patch => {
      tables.gc_subscriptions = [
        saved({ status: "finished", mandateId: "MD_OLD" }),
      ];
      io.subscription.mockResolvedValue(
        live({ status: "finished", links: { mandate: "MD_OLD" }, ...patch })
      );
      expect(await readStatus(42)).toMatchObject(blocked);
    }
  );
  it.each(["mandate", "subscription"])(
    "blocks ended-history reconciliation when %s GET fails",
    async target => {
      tables.gc_subscriptions = [saved({ status: "cancelled" })];
      io.subscription.mockResolvedValue(live({ status: "cancelled" }));
      io[target].mockRejectedValue(new Error("Synthetic GET unavailable"));
      expect(await readStatus(42)).toMatchObject({
        ...blocked,
        verificationAvailable: false,
      });
    }
  );
  it("never falls back to saved active status after provider GET failure", async () => {
    io.subscription.mockRejectedValue(new Error("Synthetic GET unavailable"));
    expect(await readStatus(42)).toMatchObject({
      ...blocked,
      subscription: { status: "unknown", localStatus: "active" },
    });
  });
  it.each(["status", "identity", "removed"])(
    "blocks ended history if its local %s changes during verification",
    async change => {
      tables.gc_subscriptions = [saved({ status: "cancelled" })];
      io.subscription.mockResolvedValue(live({ status: "cancelled" }));
      beforeEvidence = () => {
        if (change === "removed") tables.gc_subscriptions = [];
        else if (change === "status")
          tables.gc_subscriptions[0].status = "finished";
        else tables.gc_subscriptions[0].subscriptionId = "SB_OTHER";
      };
      expect(await readStatus(42)).toMatchObject(blocked);
    }
  );
  it("blocks newly discovered unverified ended history instead of treating it as no subscription", async () => {
    tables.gc_subscriptions = [];
    beforeEvidence = () => {
      tables.gc_subscriptions = [saved({ status: "finished" })];
    };
    expect(await readStatus(42)).toMatchObject(blocked);
    expect(io.subscription).not.toHaveBeenCalled();
  });
  it.each([
    { id: "MD_OTHER" },
    { scheme: "faster_payments" },
    { status: "submitted" },
    { status: "cancelled" },
  ])(
    "blocks ended-history reconciliation without exact active verified Bacs",
    async patch => {
      tables.gc_subscriptions = [saved({ status: "cancelled" })];
      io.subscription.mockResolvedValue(live({ status: "cancelled" }));
      io.mandate.mockResolvedValue({
        id: "MD_CURRENT",
        scheme: "bacs",
        status: "active",
        ...patch,
      });
      expect(await readStatus(42)).toMatchObject(blocked);
    }
  );
  it("blocks ended-history reconciliation when local current authority is not active", async () => {
    tables.gc_mandates[0].status = "cancelled";
    tables.gc_subscriptions[0].status = "cancelled";
    io.subscription.mockResolvedValue(live({ status: "cancelled" }));
    expect(await readStatus(42)).toMatchObject(blocked);
  });
  it.each([null, "", " SB_CURRENT "])(
    "blocks missing/malformed local provider subscription ID %s",
    async subscriptionId => {
      tables.gc_subscriptions = [
        saved({ subscriptionId, status: "cancelled" }),
      ];
      io.subscription.mockResolvedValue(live({ status: "cancelled" }));
      expect(await readStatus(42)).toMatchObject(blocked);
    }
  );
  it("permits the ordinary missing-subscription active Bacs path without inventory reads", async () => {
    tables.gc_subscriptions = [];
    expect(await readStatus(42)).toMatchObject({
      ...reconcileOnly,
      subscription: null,
    });
    expect(io.subscription).not.toHaveBeenCalled();
  });
  it("ignores unrelated users/instructions, not relevant foreign evidence", async () => {
    tables.gc_subscriptions.push(
      saved({ userId: 99, mandateId: "MD_OTHER", subscriptionId: "SB_OTHER" })
    );
    expect(await readStatus(42)).toMatchObject({
      status: "ready",
      complete: true,
    });
  });
  it("fails closed rather than trusting a truncated local scan", async () => {
    for (let id = 3; id <= 103; id++)
      tables.gc_subscriptions.push(
        saved({ id, subscriptionId: `SB_OLD_${id}`, status: "finished" })
      );
    expect(await readStatus(42)).toMatchObject(blocked);
  });
  it("retains exemption without asserting readiness or creation", async () => {
    tables.agent_crm_profiles[0].paymentExempt = true;
    expect(await readStatus(42)).toMatchObject({
      status: "exempt",
      complete: false,
      canCreate: false,
    });
  });
});
