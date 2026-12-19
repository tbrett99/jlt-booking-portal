import { describe, expect, it } from "vitest";
import { createJoinDirectDebitReconciler, joinSubscriptionIdempotencyKey, joinSubscriptionStartDate, type JoinDdMandate, type JoinDdSession, type JoinDdSubscription, type JoinDirectDebitProvider, type JoinDirectDebitStore } from "./join-direct-debit";
import { createGoCardlessIdentityAdmission } from "./gocardless-identity-admission";
import type { GcBillingRequest, GcMandate, GcSubscription } from "./gocardless";

const JAMIE = { user: 32828759, session: 780141, brq: "BRQ01M7K0H82GYXQ788F6HH5BN8X8", fp: "MD01M7K0KD0JM65YYR4BDKCC145T", bacs: "MD01M7K0KMQNZR9EH0TTZT2TRRED", sub: "SB01MA6ZVX25E89D2VBA3162STY1" };
function fixture() {
  const session: JoinDdSession = { id: JAMIE.session, userId: JAMIE.user, email: "jamie@example.invalid", billingRequestId: JAMIE.brq, contractHash: "a".repeat(64), contractSignedAt: new Date("2026-11-16T19:00:00Z"), joiningFeePaidAt: new Date("2026-11-16T20:26:02Z"), membershipTier: "business_class", membershipType: "solo", mandateId: JAMIE.fp };
  const user = { id: JAMIE.user, role: "agent", isActive: true, portalStatus: "onboarding" };
  const profile = { userId: JAMIE.user, membershipTier: "business_class", agentStatus: "active", paymentExempt: false, preferredPaymentDay: 1 as number | null };
  const mandates: JoinDdMandate[] = [{ id: 510251, userId: JAMIE.user, billingRequestId: JAMIE.brq, mandateId: JAMIE.fp, status: "active", preferredPaymentDay: 1 }];
  const subscriptions: JoinDdSubscription[] = [];
  const brq: GcBillingRequest = { id: JAMIE.brq, status: "fulfilled", mandate_request: { scheme: "bacs", links: { mandate: JAMIE.bacs } }, links: { customer: "CU-JAMIE", mandate: JAMIE.fp } };
  const bacs: GcMandate = { id: JAMIE.bacs, scheme: "bacs", status: "active", next_possible_charge_date: "2026-12-23", links: { customer_bank_account: "BA-JAMIE" } };
  const fp: GcMandate = { id: JAMIE.fp, scheme: "faster_payments", status: "consumed", next_possible_charge_date: null, links: { customer: "CU-JAMIE" } };
  const inventory: GcSubscription[] = [];
  const created: Parameters<JoinDirectDebitProvider["createSubscription"]>[0][] = [];
  const writes: string[] = [];
  let persistFail = false;
  let postFail = false;
  let userMissing = false;
  let merged = false;
  const store: JoinDirectDebitStore = {
    getUser: async () => userMissing ? undefined : user,
    getProfile: async () => profile,
    assertNotMerged: async () => { if (merged) throw new Error("merged archive"); },
    getSessions: async () => [session],
    getMandates: async () => mandates,
    getSubscriptions: async () => subscriptions,
    saveMandate: async (s, row, id, status, day) => {
      writes.push("mandate");
      if (row) Object.assign(row, { mandateId: id, status, preferredPaymentDay: day });
      else mandates.push({ id: 1, userId: s.userId, billingRequestId: s.billingRequestId, mandateId: id, status, preferredPaymentDay: day });
      s.mandateId = id;
    },
    saveSubscription: async (id, md, sub) => {
      if (persistFail) throw new Error("SQL persistence unavailable");
      writes.push("subscription");
      subscriptions.push({ id: 1, userId: id, mandateId: md, subscriptionId: sub.id, status: "active" });
    },
  };
  const provider: JoinDirectDebitProvider = {
    getBillingRequest: async () => brq,
    getMandate: async id => { if (id === bacs.id) return bacs; if (id === fp.id) return fp; throw new Error("Unexpected provider mandate"); },
    getCustomerBankAccount: async id => ({ id, links: { customer: "CU-JAMIE" } }),
    getSubscription: async id => { const sub = inventory.find(s => s.id === id); if (!sub) throw new Error("provider read unavailable"); return sub; },
    listSubscriptionsForCustomer: async () => inventory,
    createSubscription: async opts => {
      created.push(opts);
      const sub: GcSubscription = { id: "SB-CREATED", links: { mandate: opts.mandateId }, amount: opts.amountPence, currency: "GBP", interval_unit: "monthly", interval: 1, status: "active", start_date: opts.startDate, day_of_month: opts.dayOfMonth ?? null, upcoming_payments: [] };
      inventory.push(sub);
      if (postFail) throw new Error("POST outcome unknown");
      return sub;
    },
  };
  const admission = createGoCardlessIdentityAdmission();
  const reconcile = createJoinDirectDebitReconciler({ store, provider, serialize: work => admission.run(work), today: () => "2026-12-19" });
  return { session, user, profile, mandates, subscriptions, brq, bacs, fp, inventory, created, writes, store, provider, reconcile, input: { userId: JAMIE.user, billingRequestId: JAMIE.brq }, setPersistFail: (v: boolean) => { persistFail = v; }, setPostFail: (v: boolean) => { postFail = v; }, setUserMissing: () => { userMissing = true; }, setMerged: () => { merged = true; } };
}
function activeSubscription(f: ReturnType<typeof fixture>): GcSubscription {
  return { id: JAMIE.sub, status: "active", links: { mandate: f.bacs.id }, amount: 8700, currency: "GBP", interval_unit: "monthly", interval: 1, start_date: "2027-01-01", day_of_month: 1, upcoming_payments: [{ charge_date: "2027-01-01", amount: 8700 }] };
}

describe("join BACS reconciliation", () => {
  it("Jamie: repairs consumed FP contamination and adopts today's existing £87 / 1 Jan provider subscription", async () => {
    const f = fixture(); f.inventory.push(activeSubscription(f));
    expect(await f.reconcile(f.input)).toMatchObject({ status: "ready", reason: "adopted_provider_subscription", subscriptionId: JAMIE.sub });
    expect(f.mandates[0]).toMatchObject({ id: 510251, mandateId: JAMIE.bacs, status: "active" });
    expect(f.session.mandateId).toBe(JAMIE.bacs);
    expect(f.created).toHaveLength(0); expect(f.subscriptions).toHaveLength(1);
    expect(f.inventory[0]).toMatchObject({ id: "SB01MA6ZVX25E89D2VBA3162STY1", amount: 8700, currency: "GBP", day_of_month: 1, start_date: "2027-01-01", interval_unit: "monthly" });
  });
  it.each([false, true])("rejects non-API month cadence without POST or adoption (already saved: %s)", async saved => {
    const f = fixture(); const sub = { ...activeSubscription(f), interval_unit: "month" }; f.inventory.push(sub);
    if (saved) f.subscriptions.push({ id: 1, userId: JAMIE.user, mandateId: JAMIE.bacs, subscriptionId: sub.id, status: "active" });
    expect(await f.reconcile(f.input)).toMatchObject({ status: "review", reason: "existing_subscription_requires_review" });
    expect(f.created).toHaveLength(0); expect(f.writes).not.toContain("subscription");
    expect(f.subscriptions).toHaveLength(saved ? 1 : 0);
  });
  it("Kamran: confirmed fee / consumed FP / no BACS remains pending with no bogus active authority", async () => {
    const f = fixture();
    f.user.id = f.profile.userId = f.session.userId = f.mandates[0].userId = 33663294;
    f.brq.id = f.session.billingRequestId = f.mandates[0].billingRequestId = "BRQ01MA59R2D1SF0TWHNHM48HSPXM";
    f.fp.id = f.session.mandateId = f.mandates[0].mandateId = "MD01MA59TA175PZSJFW21TXTMJ0Y";
    f.brq.status = "pending"; f.brq.mandate_request.links = {};
    expect(await f.reconcile({ userId: f.user.id, billingRequestId: f.brq.id })).toMatchObject({ status: "pending", reason: "bacs_authorisation_pending" });
    expect(f.mandates[0]).toMatchObject({ mandateId: null, status: "pending" });
    expect(f.session.mandateId).toBeNull(); expect(f.created).toHaveLength(0);
  });
  it("early fee before BACS creation, then later fulfilled with live active BACS reconciles the existing user + row", async () => {
    const f = fixture(); f.session.mandateId = f.mandates[0].mandateId = null;
    f.brq.mandate_request.links = {};
    expect((await f.reconcile(f.input)).status).toBe("pending");
    f.brq.mandate_request.links = { mandate: JAMIE.bacs };
    expect((await f.reconcile(f.input)).status).toBe("ready");
    expect(f.created[0]).toMatchObject({ mandateId: JAMIE.bacs, startDate: "2027-01-01", amountPence: 8700 });
  });
  it("uses shared first-class trio pricing, not solo or hardcoded £87", async () => {
    const f = fixture(); f.session.membershipTier = f.profile.membershipTier = "first_class"; f.session.membershipType = "trio";
    expect((await f.reconcile(f.input)).status).toBe("ready"); expect(f.created[0].amountPence).toBe(20700);
  });
  it("live pending BACS persists pending rather than trusting an active webhook/local row", async () => {
    const f = fixture(); f.bacs.status = "pending_customer_approval";
    expect((await f.reconcile(f.input)).status).toBe("pending");
    expect(f.mandates[0].status).toBe("pending_customer_approval"); expect(f.created).toHaveLength(0);
  });
  it.each(["cancelled", "failed", "expired", "consumed", "blocked", "suspended_by_payer"])("does not create for live BACS %s", async status => {
    const f = fixture(); f.bacs.status = status;
    expect((await f.reconcile(f.input)).status).toBe("review"); expect(f.created).toHaveLength(0);
  });
  it.each(["scheme", "id", "customer", "brq", "brq-id", "brq-scheme", "brq-md"])("fails closed without write for provider %s mismatch", async field => {
    const f = fixture();
    if (field === "scheme") f.bacs.scheme = "faster_payments";
    if (field === "id") f.provider.getMandate = async () => ({ ...f.bacs, id: "MD-WRONG" });
    if (field === "customer") f.brq.links!.customer = "CU-WRONG";
    if (field === "brq") f.bacs.links!.billing_request = "BRQ-WRONG";
    if (field === "brq-id") f.brq.id = "BRQ-WRONG";
    if (field === "brq-scheme") f.brq.mandate_request.scheme = "faster_payments";
    if (field === "brq-md") f.brq.links!.mandate_request_mandate = "MD-WRONG";
    expect((await f.reconcile(f.input)).status).toBe("review"); expect(f.writes).toHaveLength(0); expect(f.created).toHaveLength(0);
  });
  it("no customer binding never creates", async () => {
    const f = fixture(); f.bacs.links = {}; delete f.brq.links!.customer;
    expect((await f.reconcile(f.input)).status).toBe("review"); expect(f.created).toHaveLength(0);
  });
  it("conflicting existing real BACS is never overwritten", async () => {
    const f = fixture(); f.fp.scheme = "bacs";
    expect((await f.reconcile(f.input)).reason).toBe("existing_mandate_conflict"); expect(f.writes).toHaveLength(0);
  });
  it("provider failure is not successful setup or a default active BACS", async () => {
    const f = fixture(); f.provider.getBillingRequest = async () => { throw new Error("provider unavailable"); };
    await expect(f.reconcile(f.input)).rejects.toThrow("provider unavailable"); expect(f.writes).toHaveLength(0);
  });
  it.each(["cancelled", "paused", "suspended", "in_notice"])("does not collect current member %s", async status => {
    const f = fixture(); f.user.portalStatus = status;
    expect((await f.reconcile(f.input)).status).toBe("review"); expect(f.created).toHaveLength(0);
  });
  it("requires a real existing agent and fails closed on merges", async () => {
    const f = fixture(); f.setUserMissing(); expect((await f.reconcile(f.input)).reason).toBe("existing_agent_required");
    const merged = fixture(); merged.setMerged(); await expect(merged.reconcile(merged.input)).rejects.toThrow("merged"); expect(merged.writes).toHaveLength(0);
  });
  it("exempt member performs no provider setup", async () => {
    const f = fixture(); f.profile.paymentExempt = true;
    expect((await f.reconcile(f.input)).status).toBe("exempt"); expect(f.writes).toHaveLength(0);
  });
  it("manual receipt presence and malformed evidence blocks all automatic provider effects", async () => {
    const f = fixture(); f.session.joiningFeeManualReceipt = { broken: true };
    await expect(f.reconcile(f.input)).rejects.toThrow("manual review"); expect(f.writes).toHaveLength(0); expect(f.created).toHaveLength(0);
  });
  it("valid identity-bound manual receipt is review/manual linking only", async () => {
    const f = fixture(); f.session.joiningFeeManualReceipt = { version: 1, kind: "external_manual_joining_fee", applicationId: f.session.id, userId: f.user.id, email: f.session.email, currency: "GBP", amountMinor: 69700, receivedDate: "2026-11-16", receivedTimePrecision: "date_only", method: "stripe_card", originalBillingRequestId: f.session.billingRequestId, contractHash: f.session.contractHash, recordedAt: "2026-11-17T00:00:00Z", authority: "Owner confirmation in Manus on 2026-11-17", providerActions: "manual_link_only" };
    expect((await f.reconcile(f.input)).reason).toBe("manual_joining_fee_manual_link_only"); expect(f.writes).toHaveLength(0);
  });
  it.each(["duplicate-session", "other-session-owner", "duplicate-brq-row", "other-brq-owner", "other-bacs-owner"])("does not guess owner: %s", async conflict => {
    const f = fixture();
    if (conflict === "duplicate-session") f.store.getSessions = async () => [f.session, { ...f.session, id: 2 }];
    if (conflict === "other-session-owner") f.session.userId = 2;
    if (conflict === "duplicate-brq-row") f.mandates.push({ ...f.mandates[0], id: 2 });
    if (conflict === "other-brq-owner") f.mandates[0].userId = 2;
    if (conflict === "other-bacs-owner") f.mandates.push({ ...f.mandates[0], id: 2, userId: 2, mandateId: JAMIE.bacs, billingRequestId: "BRQ-OTHER" });
    expect((await f.reconcile(f.input)).status).toBe("review"); expect(f.created).toHaveLength(0);
  });
  it("explicit stale BRQ cannot create while another current user application is pending", async () => {
    const f = fixture(); f.store.getSessions = async () => [f.session, { ...f.session, id: 780142, billingRequestId: "BRQ-NEWER", mandateId: null, joiningFeePaidAt: null }];
    expect((await f.reconcile(f.input)).reason).toBe("multiple_current_join_applications"); expect(f.created).toHaveLength(0); expect(f.writes).toHaveLength(0);
  });
  it.each(["paused", "cancelled"])("stale local subscription %s is not ready without local repair, even when provider active", async status => {
    const f = fixture(); const sub = activeSubscription(f); f.inventory.push(sub);
    f.subscriptions.push({ id: 1, userId: JAMIE.user, mandateId: JAMIE.bacs, subscriptionId: sub.id, status });
    expect((await f.reconcile(f.input)).reason).toBe("saved_subscription_status_requires_review"); expect(f.created).toHaveLength(0);
  });
  it("CRM no-BRQ entry requires exact unique local user-linked application", async () => {
    const f = fixture(); expect((await f.reconcile({ userId: f.user.id, preferredPaymentDay: 15 })).status).toBe("ready"); expect(f.created[0].dayOfMonth).toBe(15);
  });
  it.each(["active-other", "paused-same", "two-active", "wrong-amount", "unknown-status", "conflicting-local-owner"])("provider existing subscription blocks new creation: %s", async mode => {
    const f = fixture(); const sub = activeSubscription(f); f.inventory.push(sub);
    if (mode === "active-other") sub.links!.mandate = "MD-OTHER";
    if (mode === "paused-same") sub.status = "paused";
    if (mode === "two-active") f.inventory.push({ ...sub, id: "SB-SECOND" });
    if (mode === "wrong-amount") sub.amount = 999;
    if (mode === "unknown-status") sub.status = "pending";
    if (mode === "conflicting-local-owner") f.subscriptions.push({ id: 1, userId: 2, mandateId: JAMIE.bacs, subscriptionId: sub.id, status: "active" });
    expect((await f.reconcile(f.input)).status).toBe("review"); expect(f.created).toHaveLength(0);
  });
  it("does not change provider amount/start/day when adopting", async () => {
    const f = fixture(); const sub = activeSubscription(f); sub.day_of_month = 28; sub.start_date = "2026-11-28"; f.inventory.push(sub);
    const before = JSON.stringify(sub); expect((await f.reconcile({ ...f.input, preferredPaymentDay: 15 })).status).toBe("ready"); expect(JSON.stringify(sub)).toBe(before); expect(f.created).toHaveLength(0);
  });
  it("provider inventory errors and saved missing IDs cannot permit a new subscription", async () => {
    const f = fixture(); f.provider.listSubscriptionsForCustomer = async () => { throw new Error("partial inventory"); };
    await expect(f.reconcile(f.input)).rejects.toThrow("partial inventory"); expect(f.created).toHaveLength(0);
    const g = fixture(); g.subscriptions.push({ id: 1, userId: JAMIE.user, mandateId: JAMIE.bacs, subscriptionId: null, status: "active" });
    expect((await g.reconcile(g.input)).status).toBe("review"); expect(g.created).toHaveLength(0);
  });
  it("serializes replay/concurrency before provider create and saves exactly once", async () => {
    const f = fixture(); const statuses = await Promise.all(Array.from({ length: 8 }, () => f.reconcile(f.input)));
    expect(statuses.every(s => s.status === "ready")).toBe(true); expect(f.created).toHaveLength(1); expect(f.subscriptions).toHaveLength(1);
    expect(f.created[0].idempotencyKey).toBe(joinSubscriptionIdempotencyKey(JAMIE.user, JAMIE.bacs));
  });
  it("lost POST response remains pending, replay adopts the real result without another POST", async () => {
    const f = fixture(); f.setPostFail(true);
    expect((await f.reconcile(f.input)).status).toBe("pending"); expect(f.subscriptions).toHaveLength(0);
    expect((await f.reconcile(f.input)).reason).toBe("adopted_provider_subscription"); expect(f.created).toHaveLength(1);
  });
  it("unknown POST with absent inventory always reuses the same key, never a new request identity", async () => {
    const f = fixture(); f.setPostFail(true);
    await f.reconcile(f.input); f.inventory.length = 0; await f.reconcile(f.input);
    expect(f.created).toHaveLength(2); expect(f.created[0].idempotencyKey).toBe(f.created[1].idempotencyKey);
  });
  it("subscription SQL failure is not ready, replay safely adopts provider result without duplicate", async () => {
    const f = fixture(); f.setPersistFail(true);
    await expect(f.reconcile(f.input)).rejects.toThrow("SQL persistence"); expect(f.created).toHaveLength(1);
    f.setPersistFail(false); expect((await f.reconcile(f.input)).reason).toBe("adopted_provider_subscription"); expect(f.created).toHaveLength(1); expect(f.subscriptions).toHaveLength(1);
  });
  it("requires live next_possible_charge_date before creating", async () => {
    const f = fixture(); f.bacs.next_possible_charge_date = null;
    expect((await f.reconcile(f.input)).status).toBe("pending"); expect(f.created).toHaveLength(0);
  });
});

describe("join subscription date floor", () => {
  it("uses today / provider next date / fee+28-day maximum and preferred calendar day", () => {
    expect(joinSubscriptionStartDate(new Date("2026-11-16T20:26:02Z"), 1, "2026-12-19", "2026-12-23")).toBe("2027-01-01");
    expect(joinSubscriptionStartDate(new Date("2026-12-18T23:59:59Z"), 15, "2026-12-19", "2026-12-23")).toBe("2027-01-15");
    expect(joinSubscriptionStartDate(new Date("2026-10-01T00:00:00Z"), 28, "2026-12-19", "2027-02-02")).toBe("2027-02-28");
    expect(joinSubscriptionStartDate(new Date("2026-10-01T00:00:00Z"), 19, "2026-12-19", "2026-12-19")).toBe("2026-12-19");
  });
  it("rejects malformed dates and days", () => {
    expect(() => joinSubscriptionStartDate(new Date(), 29, "2026-12-19", "2026-12-23")).toThrow();
    expect(() => joinSubscriptionStartDate(new Date(), 1, "2026-02-30", "2026-12-23")).toThrow();
  });
});
