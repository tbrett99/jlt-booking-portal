import { describe, expect, it } from "vitest";
import { reconcileJoinMandateEvent, type JoinMandateWebhookDependencies } from "./join-direct-debit-webhook";
import { createJoinDirectDebitReconciler, type JoinDirectDebitStore, type JoinDirectDebitProvider, type JoinDdSession, type JoinDdMandate } from "./join-direct-debit";
import { createGoCardlessIdentityAdmission } from "./gocardless-identity-admission";

function fixture() {
  const session: JoinDdSession = { id: 780141, userId: 32828759, email: "jamie@example.invalid", billingRequestId: "BRQ-JOIN", mandateId: null, contractHash: "a".repeat(64), contractSignedAt: new Date("2026-11-16"), joiningFeePaidAt: new Date("2026-11-16T20:26:02Z"), membershipTier: "business_class", membershipType: "solo" };
  const rows: JoinDdMandate[] = [{ id: 510251, userId: 32828759, billingRequestId: "BRQ-JOIN", mandateId: null, status: "pending", preferredPaymentDay: 1 }];
  const calls: string[] = [];
  const live = { id: "MD-BACS", status: "active", scheme: "bacs", next_possible_charge_date: "2026-12-23", links: { customer: "CU-JOIN" } };
  const subscriptions: any[] = [];
  const provider: JoinDirectDebitProvider = {
    getMandate: async id => id === "MD-FP" ? { ...live, id, scheme: "faster_payments", status: "consumed" } : live,
    getBillingRequest: async id => ({ id, status: "fulfilled", mandate_request: { scheme: "bacs", links: { mandate: live.id } }, links: { customer: "CU-JOIN" } }),
    getCustomerBankAccount: async () => { throw new Error("not expected"); },
    listSubscriptionsForCustomer: async () => subscriptions,
    getSubscription: async id => subscriptions.find(s => s.id === id),
    createSubscription: async opts => {
      calls.push("create");
      const sub = { id: "SB-JOIN", status: "active", amount: opts.amountPence, currency: "GBP", interval_unit: "monthly", start_date: opts.startDate, day_of_month: opts.dayOfMonth!, upcoming_payments: [], links: { mandate: opts.mandateId } };
      subscriptions.push(sub); return sub;
    },
  };
  const store: JoinDirectDebitStore = {
    getUser: async id => ({ id, role: "agent", isActive: true, portalStatus: "onboarding" }),
    getProfile: async id => ({ userId: id, membershipTier: "business_class", agentStatus: "active", paymentExempt: false, preferredPaymentDay: 1 }),
    assertNotMerged: async () => {}, getSessions: async () => [session], getMandates: async () => rows,
    getSubscriptions: async () => [],
    saveMandate: async (_session, row, id, status) => { calls.push("mandate"); Object.assign(row!, { mandateId: id, status }); session.mandateId = id; },
    saveSubscription: async () => { calls.push("persist"); },
  };
  const admission = createGoCardlessIdentityAdmission();
  const reconcile = createJoinDirectDebitReconciler({ store, provider, serialize: work => admission.run(work), today: () => "2026-12-19" });
  const deps: JoinMandateWebhookDependencies = { getMandate: provider.getMandate, getBillingRequest: provider.getBillingRequest, getLocalMandates: async id => rows.filter(r => r.mandateId === id), getSessions: async id => id === session.billingRequestId ? [session] : [], reconcile };
  return { session, rows, calls, live, deps, reconcile, event: { resource_type: "mandates", action: "created", links: { mandate: "MD-BACS", billing_request: "BRQ-JOIN" } } };
}
describe("join mandate webhook dispatch", () => {
  it("created with BRQ resolves and links the BACS; later active without BRQ uses exact local mapping", async () => {
    const f = fixture(); f.live.status = "submitted";
    expect((await reconcileJoinMandateEvent(f.event, f.deps)).result?.status).toBe("pending");
    expect(f.rows[0]).toMatchObject({ mandateId: "MD-BACS", status: "submitted" });
    f.live.status = "active";
    expect((await reconcileJoinMandateEvent({ ...f.event, action: "active", links: { mandate: "MD-BACS" } }, f.deps)).result?.status).toBe("ready");
    expect(f.calls.filter(c => c === "create")).toHaveLength(1);
  });
  it("active before account performs no writes; later completion reads live active and creates", async () => {
    const f = fixture(); f.session.userId = null;
    expect((await reconcileJoinMandateEvent(f.event, f.deps)).result?.reason).toBe("event_join_account_not_yet_created");
    expect(f.calls).toHaveLength(0);
    f.session.userId = 32828759;
    expect((await f.reconcile({ userId: 32828759, billingRequestId: "BRQ-JOIN" })).status).toBe("ready");
  });
  it.each(["created", "active", "consumed", "submitted", "cancelled"])("FP %s with BRQ cannot overwrite local BACS or create recurring subscription", async action => {
    const f = fixture(); f.rows[0].mandateId = "MD-BACS";
    expect(await reconcileJoinMandateEvent({ ...f.event, action, links: { mandate: "MD-FP", billing_request: "BRQ-JOIN" } }, f.deps)).toEqual({ handled: true });
    expect(f.rows[0].mandateId).toBe("MD-BACS"); expect(f.calls).toHaveLength(0);
  });
  it("BACS active lacking BRQ and no exact mapping is unresolved, never guessed from user/customer/email", async () => {
    const f = fixture();
    expect((await reconcileJoinMandateEvent({ ...f.event, action: "active", links: { mandate: "MD-BACS" } }, f.deps)).result?.reason).toBe("event_bacs_mapping_not_yet_available"); expect(f.calls).toHaveLength(0);
  });
  it("conflicting explicit BRQ / exact mapping is review without effects", async () => {
    const f = fixture(); f.rows[0].mandateId = "MD-BACS";
    expect((await reconcileJoinMandateEvent({ ...f.event, links: { mandate: "MD-BACS", billing_request: "BRQ-WRONG" } }, f.deps)).result?.status).toBe("review"); expect(f.calls).toHaveLength(0);
  });
  it("duplicate exact mandate owners cannot be selected by first row", async () => {
    const f = fixture(); f.rows[0].mandateId = "MD-BACS"; f.rows.push({ ...f.rows[0], id: 2, userId: 2 });
    expect((await reconcileJoinMandateEvent(f.event, f.deps)).result?.status).toBe("review"); expect(f.calls).toHaveLength(0);
  });
  it("manual receipt retains strict blocking on event replay", async () => {
    const f = fixture(); f.session.joiningFeeManualReceipt = {};
    await expect(reconcileJoinMandateEvent(f.event, f.deps)).rejects.toThrow("manual review"); expect(f.calls).toHaveLength(0);
  });
  it("BACS event with a different BRQ mandate ID cannot trigger writes or create", async () => {
    const f = fixture(); f.deps.getBillingRequest = async id => ({ id, status: "fulfilled", mandate_request: { scheme: "bacs", links: { mandate: "MD-OTHER" } } });
    expect((await reconcileJoinMandateEvent(f.event, f.deps)).result?.reason).toBe("event_bacs_billing_request_mismatch"); expect(f.calls).toHaveLength(0);
  });
  it("exact local manually linked BACS without BRQ retains the non-join path", async () => {
    const f = fixture(); f.rows[0].mandateId = "MD-BACS"; f.rows[0].billingRequestId = null;
    expect(await reconcileJoinMandateEvent({ ...f.event, links: { mandate: "MD-BACS" } }, f.deps)).toEqual({ handled: false });
  });
  it("provider error propagates for retry, never returns a successful setup", async () => {
    const f = fixture(); f.deps.getMandate = async () => { throw new Error("provider read failed"); };
    await expect(reconcileJoinMandateEvent(f.event, f.deps)).rejects.toThrow("provider read failed"); expect(f.calls).toHaveLength(0);
  });
  it("non-join BACS with exact BRQ remains on the existing replacement path", async () => {
    const f = fixture(); f.deps.getSessions = async () => [];
    expect(await reconcileJoinMandateEvent(f.event, f.deps)).toEqual({ handled: false }); expect(f.calls).toHaveLength(0);
  });
});
