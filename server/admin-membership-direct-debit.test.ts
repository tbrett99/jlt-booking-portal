import { readFileSync } from "node:fs";
import ts from "typescript";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";
import { adminProcedure, router } from "./_core/trpc";
import { createAdminMembershipDirectDebit, type AdminMembershipDirectDebitStore } from "./admin-membership-direct-debit";
import { createJoinDirectDebitReconciler, joinSubscriptionIdempotencyKey, type JoinDdSession, type JoinDirectDebitStore } from "./join-direct-debit";
import { createGoCardlessIdentityAdmission } from "./gocardless-identity-admission";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";
import type { GcMandate, GcSubscription } from "./gocardless";

const agentId = 42;
function fixture() {
  const user = { id: agentId, role: "agent", isActive: true, portalStatus: "active", name: "A <Agent>", email: "agent@example.invalid" };
  const profile = { userId: agentId, membershipTier: "business_class", agentStatus: "active", paymentExempt: false, preferredPaymentDay: 1 };
  const current = { id: 11, userId: agentId as number | null, mandateId: "MD_CURRENT", billingRequestId: null as string | null, billingRequestFlowId: null, status: "active", preferredPaymentDay: 1, joiningFeePaidAt: null as Date | null, createdAt: new Date("2026-12-18"), updatedAt: new Date("2026-12-18") };
  const mandates = [current];
  const subscriptions: any[] = [];
  const sessions: JoinDdSession[] = [];
  const live: GcMandate = { id: current.mandateId, scheme: "bacs", status: "active", next_possible_charge_date: "2026-12-23", links: { customer: "CU_CURRENT", customer_bank_account: "BA_CURRENT" } };
  const evidence = { notes: [{ authorId: 7, content: `GoCardless email link reviewed by staff: ${user.email}. Customer CU_CURRENT; mandate MD_CURRENT (active); mandate only; no ongoing subscription found. Existing provider references mirrored only; no new collection, subscription, notification or membership-status change was requested.` }], replacements: [] as any[] };
  const inventory: GcSubscription[] = [];
  const timeline: string[] = [];
  let failPersist = false;
  let failPost = false;
  const provider = {
    getMandate: vi.fn(async () => live),
    getCustomerBankAccount: vi.fn(async id => ({ id, links: { customer: "CU_CURRENT" } })),
    getBillingRequest: vi.fn(async id => ({ id, status: "pending", mandate_request: { scheme: "bacs", links: {} }, links: { customer: "CU_CURRENT" } })),
    getSubscription: vi.fn(async id => { const sub = inventory.find(row => row.id === id); if (!sub) throw new Error("unavailable"); return sub; }),
    listSubscriptionsForCustomer: vi.fn(async () => inventory),
    createSubscription: vi.fn(async opts => {
      timeline.push("post");
      const sub: GcSubscription = { id: "SB_CREATED", status: "active", amount: opts.amountPence, currency: "GBP", interval_unit: "monthly", interval: 1, start_date: opts.startDate, day_of_month: opts.dayOfMonth, upcoming_payments: [], links: { mandate: opts.mandateId, customer: "CU_CURRENT" } };
      inventory.push(sub);
      if (failPost) throw new Error("POST outcome unknown");
      return sub;
    }),
  };
  const store: AdminMembershipDirectDebitStore = {
    getUser: vi.fn(async () => user), getProfile: vi.fn(async () => profile), assertNotMerged: vi.fn(async () => {}),
    getSessions: vi.fn(async () => sessions), getMandates: vi.fn(async () => mandates as any), getSubscriptions: vi.fn(async () => subscriptions),
    getLinkEvidence: vi.fn(async () => evidence),
    persist: vi.fn(async (snapshot, sub) => {
      timeline.push("persist");
      if (failPersist) throw new Error("SQL commit unavailable");
      const saved = subscriptions.filter(row => row.subscriptionId === sub.id);
      if (saved.length && (saved.length !== 1 || saved[0].userId !== agentId || saved[0].mandateId !== current.mandateId || saved[0].status !== "active")) throw new Error("ownership ambiguity");
      if (!saved.length) subscriptions.push({ id: 1, userId: snapshot.user.id, mandateId: sub.links!.mandate, subscriptionId: sub.id, amount: sub.amount, currency: sub.currency, status: sub.status, startDate: sub.start_date, dayOfMonth: sub.day_of_month });
    }),
  };
  // No reconciler mock: ordinary joins exercise the real strict implementation.
  const joinStore: JoinDirectDebitStore = { ...store, saveMandate: async (_session, _row, mandateId, status) => { timeline.push("join-save-mandate"); Object.assign(current, { mandateId, status }); }, saveSubscription: async (_id, _md, sub) => { subscriptions.push({ id: 1, userId: agentId, mandateId: sub.links!.mandate, subscriptionId: sub.id, status: sub.status, amount: sub.amount, currency: sub.currency, startDate: sub.start_date }); } };
  const admission = createGoCardlessIdentityAdmission();
  const actualJoin = createJoinDirectDebitReconciler({ store: joinStore, provider, serialize: work => admission.run(work), today: () => "2026-12-19" });
  const helper = createAdminMembershipDirectDebit({ withStore: work => admission.run(() => work(store)), provider, reconcileJoin: actualJoin, today: () => "2026-12-19" });
  return { user, profile, current, mandates, subscriptions, sessions, live, evidence, inventory, provider, store, helper, timeline, input: { userId: agentId, preferredPaymentDay: 1 }, failPersist: () => { failPersist = true; }, failPost: () => { failPost = true; } };
}
function subscription(overrides: Partial<GcSubscription> = {}): GcSubscription {
  return { id: "SB_EXISTING", status: "active", amount: 8700, currency: "GBP", interval_unit: "monthly", interval: 1, start_date: "2026-11-01", day_of_month: 15, upcoming_payments: [], links: { mandate: "MD_CURRENT", customer: "CU_CURRENT" }, ...overrides };
}
function joinSession(): JoinDdSession {
  return { id: 99, userId: agentId, email: "agent@example.invalid", billingRequestId: "BRQ_OLD", contractHash: "a".repeat(64), contractSignedAt: new Date("2026-11-01"), joiningFeePaidAt: new Date("2026-11-02"), mandateId: "MD_OLD", membershipTier: "business_class", membershipType: "solo" };
}
function manualReceipt(session: JoinDdSession) {
  return { version: 1, kind: "external_manual_joining_fee", applicationId: session.id, userId: agentId, email: session.email, currency: "GBP", amountMinor: 69700, receivedDate: "2026-11-02", receivedTimePrecision: "date_only", method: "stripe_card", originalBillingRequestId: session.billingRequestId, contractHash: session.contractHash, recordedAt: "2026-11-03T00:00:00Z", authority: "Owner confirmation in Manus on 2026-11-03", providerActions: "manual_link_only" };
}

describe("actual explicit admin membership Direct Debit helper", () => {
  it("creates for audited legacy active Bacs without a join session, at a future provider-safe date and stable existing key", async () => {
    const f = fixture();
    expect(await f.helper(f.input)).toMatchObject({ status: "ready", created: true, subscriptionId: "SB_CREATED", amount: 8700, startDate: "2027-02-01" });
    expect(f.provider.createSubscription).toHaveBeenCalledWith(expect.objectContaining({ mandateId: "MD_CURRENT", startDate: "2027-02-01", dayOfMonth: 1, idempotencyKey: joinSubscriptionIdempotencyKey(agentId, "MD_CURRENT") }));
    expect(f.timeline).toEqual(["post", "persist"]); expect(f.provider.getBillingRequest).not.toHaveBeenCalled();
  });
  it("adopts a single exact provider instruction, preserving its original date/day/amount and issuing zero POST", async () => {
    const f = fixture(); const sub = subscription(); f.inventory.push(sub);
    expect(await f.helper(f.input)).toMatchObject({ status: "ready", created: false, reason: "adopted_provider_subscription", startDate: "2026-11-01", amount: 8700 });
    expect(f.subscriptions[0]).toMatchObject({ startDate: sub.start_date, amount: sub.amount, dayOfMonth: 15 }); expect(f.provider.createSubscription).not.toHaveBeenCalled();
  });
  it.each(["paused", "pending_customer_approval", "unknown", "two-active", "foreign-mandate", "wrong-amount", "wrong-currency", "wrong-cadence", "wrong-interval", "missing-interval", "duplicate-id", "foreign-customer"])("blocks provider %s without POST or persistence", async kind => {
    const f = fixture(); const sub = subscription();
    if (["paused", "pending_customer_approval", "unknown"].includes(kind)) sub.status = kind;
    if (kind === "foreign-mandate") sub.links!.mandate = "MD_OTHER";
    if (kind === "wrong-amount") sub.amount = 12700;
    if (kind === "wrong-currency") sub.currency = "EUR";
    if (kind === "wrong-cadence") sub.interval_unit = "month";
    if (kind === "wrong-interval") sub.interval = 2;
    if (kind === "missing-interval") delete sub.interval;
    if (kind === "foreign-customer") sub.links!.customer = "CU_OTHER";
    f.inventory.push(sub); if (kind === "two-active") f.inventory.push(subscription({ id: "SB_OTHER" })); if (kind === "duplicate-id") f.inventory.push(sub);
    expect(await f.helper(f.input)).toMatchObject({ status: "review" }); expect(f.provider.createSubscription).not.toHaveBeenCalled(); expect(f.store.persist).not.toHaveBeenCalled();
  });
  it.each(["null-MD-owner", "foreign-MD-owner", "null-SB-owner", "foreign-SB-owner", "local-active-missing-provider", "local-paused", "local-unknown", "older-live-mandate", "duplicate-local-subscription"])("blocks local %s", async kind => {
    const f = fixture();
    if (kind.includes("MD-owner")) f.mandates.push({ ...f.current, id: 12, userId: kind.startsWith("null") ? null : 7 });
    if (kind.includes("SB-owner")) f.subscriptions.push({ id: 1, userId: kind.startsWith("null") ? null : 7, mandateId: "MD_CURRENT", subscriptionId: "SB_EXISTING", status: "active" });
    if (kind.startsWith("local-")) f.subscriptions.push({ id: 1, userId: agentId, mandateId: "MD_OLD", subscriptionId: "SB_OLD", status: kind === "local-paused" ? "paused" : kind === "local-unknown" ? "unknown" : "active" });
    if (kind === "older-live-mandate") f.mandates.push({ ...f.current, id: 1, mandateId: "MD_OLD", createdAt: new Date("2026-01-01") });
    if (kind === "duplicate-local-subscription") f.subscriptions.push(...[1, 2].map(id => ({ id, userId: agentId, mandateId: "MD_CURRENT", subscriptionId: "SB_EXISTING", status: "active" })));
    expect(await f.helper(f.input)).toMatchObject({ status: "review" }); expect(f.provider.createSubscription).not.toHaveBeenCalled(); expect(f.store.persist).not.toHaveBeenCalled();
  });
  it("fails closed on unavailable exhaustive inventory", async () => {
    const f = fixture(); f.provider.listSubscriptionsForCustomer.mockRejectedValue(new Error("page 2 unavailable"));
    expect(await f.helper(f.input)).toMatchObject({ status: "review", reason: "provider_subscription_inventory_unavailable" }); expect(f.provider.createSubscription).not.toHaveBeenCalled();
  });
  it.each(["no-audit", "wrong-bank-id", "foreign-bank-customer", "wrong-live-id", "FP", "not-active", "arbitrary-input", "missing-tier", "invalid-type", "exempt", "cancelled-member"])("checks %s authority before any POST", async kind => {
    const f = fixture();
    if (kind === "no-audit") f.evidence.notes = [];
    if (kind === "wrong-bank-id") f.provider.getCustomerBankAccount.mockResolvedValue({ id: "BA_OTHER", links: { customer: "CU_CURRENT" } });
    if (kind === "foreign-bank-customer") f.provider.getCustomerBankAccount.mockResolvedValue({ id: "BA_CURRENT", links: { customer: "CU_OTHER" } });
    if (kind === "wrong-live-id") f.live.id = "MD_OTHER";
    if (kind === "FP") f.live.scheme = "faster_payments";
    if (kind === "not-active") f.live.status = "pending_submission";
    if (kind === "missing-tier") f.profile.membershipTier = "";
    if (kind === "invalid-type") f.sessions.push({ ...joinSession(), membershipType: "invalid" });
    if (kind === "exempt") f.profile.paymentExempt = true;
    if (kind === "cancelled-member") f.profile.agentStatus = "cancelled";
    expect((await f.helper({ ...f.input, ...(kind === "arbitrary-input" ? { mandateId: "MD_OTHER" } : {}) })).status).toBe(kind === "exempt" ? "exempt" : "review"); expect(f.provider.createSubscription).not.toHaveBeenCalled();
  });
  it("valid manual receipt is usable only by the explicit action and never calls the old joining-fee BRQ", async () => {
    const f = fixture(); const session = joinSession(); session.joiningFeeManualReceipt = manualReceipt(session); f.sessions.push(session); f.current.billingRequestId = session.billingRequestId;
    expect(await f.helper(f.input)).toMatchObject({ status: "ready", created: true, startDate: "2027-01-01" });
    expect(f.provider.getBillingRequest).not.toHaveBeenCalled(); expect(f.provider.createSubscription).toHaveBeenCalledTimes(1);
    const automatic = createJoinDirectDebitReconciler({ store: { ...f.store, saveMandate: vi.fn(), saveSubscription: vi.fn() }, provider: f.provider, serialize: work => work(), today: () => "2026-12-19" });
    expect(await automatic({ userId: agentId })).toMatchObject({ status: "review", reason: "manual_joining_fee_manual_link_only" }); expect(f.provider.createSubscription).toHaveBeenCalledTimes(1);
  });
  it("malformed manual evidence cannot silently fall back to collection", async () => {
    const f = fixture(); f.sessions.push({ ...joinSession(), joiningFeeManualReceipt: {} });
    expect(await f.helper(f.input)).toMatchObject({ status: "review", reason: "manual_joining_fee_evidence_invalid" }); expect(f.provider.createSubscription).not.toHaveBeenCalled();
  });
  it("ordinary current BRQ join remains pending through the real join service, without a manual bypass", async () => {
    const f = fixture(); const session = joinSession(); f.sessions.push(session); f.current.billingRequestId = session.billingRequestId;
    f.current.mandateId = session.mandateId!; f.live.id = session.mandateId!; f.live.scheme = "faster_payments"; f.live.status = "consumed";
    expect(await f.helper(f.input)).toMatchObject({ status: "pending", reason: "bacs_authorisation_pending", created: false });
    expect(f.provider.getBillingRequest).toHaveBeenCalledWith("BRQ_OLD"); expect(f.provider.createSubscription).not.toHaveBeenCalled(); expect(f.timeline).toEqual(["join-save-mandate"]);
  });
  it("verified current replacement with an old join session does not revive or create from the old BRQ", async () => {
    const f = fixture(); const session = joinSession(); f.sessions.push(session); f.current.billingRequestId = session.billingRequestId;
    f.evidence.notes = []; f.evidence.replacements.push({ userId: agentId, replacementMandateId: "MD_CURRENT", status: "linked", completedAt: new Date("2026-12-18"), initiatedById: 7 });
    expect(await f.helper(f.input)).toMatchObject({ status: "ready", created: true, mandateId: "MD_CURRENT" });
    expect(f.provider.getBillingRequest).not.toHaveBeenCalled(); expect(f.provider.createSubscription).toHaveBeenCalledWith(expect.objectContaining({ mandateId: "MD_CURRENT" })); expect(session.mandateId).toBe("MD_OLD");
  });
  it("lost POST response is never ready, and retry adopts instead of posting twice", async () => {
    const f = fixture(); f.failPost(); expect(await f.helper(f.input)).toMatchObject({ status: "pending", reason: "provider_create_unconfirmed_retry_same_identity" });
    expect(await f.helper(f.input)).toMatchObject({ status: "ready", created: false }); expect(f.provider.createSubscription).toHaveBeenCalledTimes(1);
  });
  it("does not report ready before SQL commit and serializes concurrent retry against inventory", async () => {
    const f = fixture(); const results = await Promise.all([f.helper(f.input), f.helper(f.input)]);
    expect(results.map(result => result.created)).toEqual([true, false]); expect(f.provider.createSubscription).toHaveBeenCalledTimes(1); expect(f.subscriptions).toHaveLength(1);
    const failed = fixture(); failed.failPersist(); await expect(failed.helper(failed.input)).rejects.toThrow("SQL commit unavailable");
  });
});

// Evaluate the actual route declaration with real admin middleware and the actual helper.
const source = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("actual.ts", source, ts.ScriptTarget.Latest, true);
let actual: ts.PropertyAssignment | undefined;
const visit = (node: ts.Node) => { if (ts.isPropertyAssignment(node) && node.name.getText(ast) === "adminCreateSubscription") actual = node; ts.forEachChild(node, visit); }; visit(ast);
if (!actual) throw new Error("Actual admin manual route missing");
const compiled = ts.transpileModule(`const api = router({ gocardless: router({ ${actual.getText(ast)} }) });`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
function routeFixture() {
  const f = fixture(); const mail = vi.fn(async () => { f.timeline.push("mail"); });
  const verified = vi.fn(async () => ({ status: "review", canCreate: true, reason: "Missing current subscription" }));
  const imports = (path: string) => {
    if (path === "./membership-subscription-status") return { getVerifiedMembershipSubscriptionStatus: verified };
    if (path === "./admin-membership-direct-debit") return { createAdminMembershipSubscription: f.helper };
    if (path === "./email") return { sendSupportEmail: mail };
    throw new Error(`Unexpected actual route import ${path}`);
  };
  const symbols = { router, adminProcedure, z, TRPCError, require: imports, assertAgentNotMerged: f.store.assertNotMerged, getGcMandateByUserId: async () => f.current };
  const api = new Function(...Object.keys(symbols), `${compiled}\nreturn api;`)(...Object.values(symbols));
  const caller = (user: any = { id: 7, role: "admin", name: "Staff <Name>", email: "staff@example.invalid" }) => api.createCaller({ user, req: { headers: {} }, res: {} }).gocardless;
  return { ...f, caller, mail, verified, routeInput: { userId: agentId, dayOfMonth: 1 } };
}
describe("actual protected admin manual route with actual helper", () => {
  it("restores the prior support success email only after confirmed creation and commit, escaping names", async () => {
    const f = routeFixture(); expect(await f.caller().adminCreateSubscription(f.routeInput)).toMatchObject({ status: "ready", success: true, created: true });
    expect(f.timeline).toEqual(["post", "persist", "mail"]); expect(f.mail).toHaveBeenCalledWith(expect.objectContaining({ subject: "DD Subscription Created — A <Agent>", html: expect.stringContaining("Staff &lt;Name&gt;") }));
    expect(f.mail.mock.calls[0][0].html).toContain("A &lt;Agent&gt;");
  });
  it("adoption and replay do not send creation mail", async () => {
    const f = routeFixture(); f.inventory.push(subscription()); await f.caller().adminCreateSubscription(f.routeInput); await f.caller().adminCreateSubscription(f.routeInput);
    expect(f.provider.createSubscription).not.toHaveBeenCalled(); expect(f.mail).not.toHaveBeenCalled();
  });
  it.each(["ready", "exempt"])("current verified %s is read-only without helper/provider/mail", async status => {
    const f = routeFixture(); f.verified.mockResolvedValue({ status, canCreate: false, reason: "Verified" });
    expect(await f.caller().adminCreateSubscription(f.routeInput)).toMatchObject({ status, success: true }); expect(f.provider.getMandate).not.toHaveBeenCalled(); expect(f.mail).not.toHaveBeenCalled();
  });
  it.each(["unavailable", "arbitrary-mandate", "merged", "provider-conflict", "lost-post", "lost-commit"])("does not send success mail on %s", async kind => {
    const f = routeFixture();
    if (kind === "unavailable") f.verified.mockResolvedValue({ status: "review", canCreate: false, reason: "Unavailable" });
    if (kind === "merged") vi.mocked(f.store.assertNotMerged).mockRejectedValue(new TRPCError({ code: "FORBIDDEN" }));
    if (kind === "provider-conflict") f.inventory.push(subscription({ status: "paused" }));
    if (kind === "lost-post") f.failPost(); if (kind === "lost-commit") f.failPersist();
    await expect(f.caller().adminCreateSubscription({ ...f.routeInput, ...(kind === "arbitrary-mandate" ? { mandateId: "MD_FOREIGN" } : {}) })).rejects.toBeDefined(); expect(f.mail).not.toHaveBeenCalled();
  });
  it.each(["agent", "impersonating-agent", "read-only-admin", "anonymous"])("rejects %s before financial reads", async kind => {
    const f = routeFixture(); const user = kind === "anonymous" ? null : kind === "read-only-admin" ? { id: 7, role: "admin", email: READ_ONLY_PORTAL_EMAIL } : { id: agentId, role: "agent", email: "agent@example.invalid", ...(kind === "impersonating-agent" ? { impersonatedBy: 7, supportImpersonation: { mode: "staff_support_v1" } } : {}) };
    await expect(f.caller(user).adminCreateSubscription(f.routeInput)).rejects.toMatchObject({ code: "FORBIDDEN" }); expect(f.verified).not.toHaveBeenCalled(); expect(f.provider.getMandate).not.toHaveBeenCalled(); expect(f.mail).not.toHaveBeenCalled();
  });
});
