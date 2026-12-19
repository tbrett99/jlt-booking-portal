import { getTableName } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GcSubscription } from "./gocardless";
const external = vi.hoisted(() => ({ db: null as any, provider: {} as any, locked: false, inTransaction: false, timeline: [] as string[] }));
vi.mock("./gocardless-email-link-lock", () => ({ withGoCardlessEmailLinkLock: async (work: (db: any) => Promise<unknown>) => {
  if (external.locked) throw new Error("Nested identity admission");
  external.locked = true; external.timeline.push("identity-lock");
  try { return await work(external.db); } finally { external.locked = false; external.timeline.push("identity-release"); }
} }));
vi.mock("./agent-merge-identity", () => ({ assertAgentNotMerged: vi.fn(async () => {}) }));
vi.mock("./gocardless", () => Object.fromEntries(["getMandate", "getCustomerBankAccount", "getSubscription", "listSubscriptionsForCustomer", "createSubscription", "getBillingRequest"].map(name => [name, (...args: any[]) => {
  if (!external.locked || external.inTransaction) throw new Error("Provider call outside identity admission or inside SQL transaction");
  return external.provider[name](...args);
}])));
import { createAdminMembershipSubscription } from "./admin-membership-direct-debit";

function fixture() {
  const today = new Date().toISOString().slice(0, 10);
  const rows: Record<string, any[]> = {
    users: [{ id: 42, role: "agent", isActive: true, portalStatus: "active", name: "Agent", email: "agent@example.invalid" }],
    agent_crm_profiles: [{ userId: 42, membershipTier: "business_class", agentStatus: "active", paymentExempt: false }],
    join_sessions: [],
    gc_mandates: [{ id: 1, userId: 42, mandateId: "MD_CURRENT", billingRequestId: null, billingRequestFlowId: null, status: "active", preferredPaymentDay: 1, joiningFeePaidAt: new Date("2020-01-01"), createdAt: new Date("2020-01-01"), updatedAt: new Date("2020-01-01") }],
    gc_subscriptions: [],
    agent_crm_notes: [{ authorId: 7, content: "GoCardless email link reviewed by staff: agent@example.invalid. Customer CU_CURRENT; mandate MD_CURRENT (active); mandate only; no ongoing subscription found. Existing provider references mirrored only; no new collection, subscription, notification or membership-status change was requested." }],
    gc_mandate_replacements: [],
  };
  const inventory: GcSubscription[] = [];
  let mutateOnPost: (() => void) | undefined;
  let failCommit = false;
  let archive = false;
  let lockedReads = 0;
  let inserts = 0;
  const db: any = {
    select: (projection?: any) => {
      let table: any;
      const query: any = {
        from: (value: any) => { table = value; return query; }, where: () => query, orderBy: () => query,
        for: (mode: string) => { if (!external.inTransaction || mode !== "update") throw new Error("SQL row lock outside transaction"); lockedReads++; return query; },
        then: (resolve: (value: unknown) => void) => {
          const data = rows[getTableName(table)]; if (!data) throw new Error(`Unexpected SQL table ${getTableName(table)}`);
          resolve(structuredClone(projection ? data.map(row => Object.fromEntries(Object.keys(projection).map(key => [key, row[key]]))) : data));
        },
      };
      return query;
    },
    execute: async () => { if (!external.inTransaction) throw new Error("Merge state lock must be SQL-only"); return [archive ? [{ sourceUserId: 42 }] : [], []]; },
    insert: (table: any) => ({ values: async (value: any) => { if (!external.inTransaction) throw new Error("Write outside transaction"); inserts++; rows[getTableName(table)].push({ ...value, id: 1 }); external.timeline.push("insert"); } }),
    update: (table: any) => ({ set: (value: any) => ({ where: async () => { if (!external.inTransaction) throw new Error("Write outside transaction"); rows[getTableName(table)].forEach(row => Object.assign(row, value)); external.timeline.push("update-day"); } }) }),
    transaction: async (work: (tx: any) => Promise<void>) => {
      if (!external.locked || external.inTransaction) throw new Error("Invalid transaction boundary");
      external.inTransaction = true; external.timeline.push("begin"); const before = structuredClone(rows);
      try { await work(db); if (failCommit) throw new Error("Commit unavailable"); external.timeline.push("commit"); }
      catch (error) { Object.assign(rows, before); external.timeline.push("rollback"); throw error; }
      finally { external.inTransaction = false; }
    },
  };
  const provider = {
    getMandate: vi.fn(async () => ({ id: "MD_CURRENT", scheme: "bacs", status: "active", next_possible_charge_date: today, links: { customer: "CU_CURRENT" } })),
    getCustomerBankAccount: vi.fn(async id => ({ id, links: { customer: "CU_CURRENT" } })),
    getSubscription: vi.fn(async id => inventory.find(sub => sub.id === id)),
    listSubscriptionsForCustomer: vi.fn(async () => inventory),
    createSubscription: vi.fn(async opts => {
      external.timeline.push("post"); mutateOnPost?.();
      const sub: GcSubscription = { id: "SB_NEW", links: { mandate: "MD_CURRENT", customer: "CU_CURRENT" }, status: "active", amount: opts.amountPence, currency: "GBP", interval_unit: "monthly", interval: 1, start_date: opts.startDate, day_of_month: opts.dayOfMonth, upcoming_payments: [] };
      inventory.push(sub); return sub;
    }),
    getBillingRequest: vi.fn(),
  };
  external.db = db; external.provider = provider;
  return { rows, provider, inventory, mutate: (work: () => void) => { mutateOnPost = work; }, failCommit: () => { failCommit = true; }, setArchive: () => { archive = true; }, lockedReads: () => lockedReads, inserts: () => inserts };
}
beforeEach(() => { external.timeline = []; external.locked = false; external.inTransaction = false; });
describe("actual admin production wrapper and SQL persistence (external I/O only mocked)", () => {
  it("admits before provider calls, keeps provider waits outside transactions and commits locked ownership checks before ready", async () => {
    const f = fixture(); const result = await createAdminMembershipSubscription({ userId: 42, preferredPaymentDay: 1 });
    expect(result).toMatchObject({ status: "ready", created: true, subscriptionId: "SB_NEW" });
    expect(external.timeline).toEqual(["identity-lock", "post", "begin", "insert", "update-day", "commit", "identity-release"]);
    expect(f.lockedReads()).toBeGreaterThanOrEqual(8); expect(f.rows.gc_subscriptions).toHaveLength(1); expect(f.provider.getBillingRequest).not.toHaveBeenCalled();
  });
  it.each(["user", "profile", "mandate", "foreign-owner", "subscription", "archive"])("rejects changed %s under SQL locks without reporting ready", async kind => {
    const f = fixture(); f.mutate(() => {
      if (kind === "user") f.rows.users[0].role = "admin";
      if (kind === "profile") f.rows.agent_crm_profiles[0].paymentExempt = true;
      if (kind === "mandate") f.rows.gc_mandates[0].status = "cancelled";
      if (kind === "foreign-owner") f.rows.gc_mandates.push({ ...f.rows.gc_mandates[0], id: 2, userId: null });
      if (kind === "subscription") f.rows.gc_subscriptions.push({ id: 2, userId: 7, mandateId: "MD_CURRENT", subscriptionId: "SB_NEW", status: "active" });
      if (kind === "archive") f.setArchive();
    });
    await expect(createAdminMembershipSubscription({ userId: 42, preferredPaymentDay: 1 })).rejects.toThrow();
    expect(external.timeline).toContain("rollback"); expect(external.timeline).not.toContain("commit"); expect(f.inserts()).toBe(0);
  });
  it("a lost SQL commit never returns ready or overwrites saved state", async () => {
    const f = fixture(); f.failCommit(); await expect(createAdminMembershipSubscription({ userId: 42, preferredPaymentDay: 1 })).rejects.toThrow("Commit unavailable");
    expect(f.rows.gc_subscriptions).toEqual([]); expect(external.timeline).toContain("rollback");
  });
  it("single exact adoption preserves provider amount/date/day and makes no POST", async () => {
    const f = fixture(); f.inventory.push({ id: "SB_EXISTING", status: "active", links: { mandate: "MD_CURRENT", customer: "CU_CURRENT" }, amount: 8700, currency: "GBP", interval_unit: "monthly", interval: 1, start_date: "2020-02-15", day_of_month: 15, upcoming_payments: [] });
    expect(await createAdminMembershipSubscription({ userId: 42, preferredPaymentDay: 1 })).toMatchObject({ status: "ready", created: false, startDate: "2020-02-15" });
    expect(f.rows.gc_subscriptions[0]).toMatchObject({ amount: 8700, startDate: "2020-02-15", dayOfMonth: 15 }); expect(f.rows.gc_mandates[0].preferredPaymentDay).toBe(15); expect(f.provider.createSubscription).not.toHaveBeenCalled();
  });
});
