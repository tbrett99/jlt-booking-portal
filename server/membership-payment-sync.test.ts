import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { GO_CARDLESS_MANDATE_STATUSES, parseGoCardlessMandateStatus, canLinkGoCardlessMandate } from "../shared/gocardless-mandate-status";
const mocks = vi.hoisted(() => ({ getDb: vi.fn(), record: vi.fn(), process: vi.fn(), audit: vi.fn(), outbox: vi.fn(), authenticate: vi.fn() }));
vi.mock("./db", () => ({ getDb: mocks.getDb }));
vi.mock("./gocardless-email-link-lock", () => ({ withGoCardlessEmailLinkLock: (work: (db: any) => Promise<unknown>) => work({}) }));
vi.mock("./agent-merge-identity", () => ({ assertAgentNotMerged: vi.fn(async () => undefined) }));
vi.mock("./membership-payment-service", () => ({ recordMembershipPaymentEvent: mocks.record, processMembershipPaymentAccount: mocks.process, processMembershipPaymentOutbox: mocks.outbox }));
vi.mock("./gocardless-db", () => ({ createPaymentEvent: mocks.audit }));
vi.mock("./_core/sdk", () => ({ sdk: { authenticateRequest: mocks.authenticate } }));
import { membershipPaymentFees, gcSubscriptions, gcMandates, membershipPaymentInbox, users } from "../drizzle/schema";
import { enrichMembershipProviderEvent, receiveMembershipProviderEvent, type MembershipProviderEvent } from "./membership-payment-sync";
import { matchesMembershipCronSecret, membershipPaymentRecoveryHandler } from "./membership-payment-routes";
const failed: MembershipProviderEvent = { id: "EV_FAILED", action: "failed", resource_type: "payments", created_at: "2026-11-02T10:00:00.153Z", links: { payment: "PM_MONTH" } };
const recovered: MembershipProviderEvent = { id: "EV_CONFIRMED", action: "confirmed", resource_type: "payments", created_at: "2026-11-02T11:00:00.157Z", links: { payment: "PM_MONTH" } };
let inserted: unknown[];
let updates: Array<{ table: unknown; value: any }>;
function fakeDb(subscriptions: unknown[] = [{ userId: 42, subscriptionId: "SB_MEMBER", mandateId: "MD_MEMBER" }], mandates: unknown[] = [{ userId: 42, mandateId: "MD_MEMBER" }]) {
  inserted = [];
  updates = [];
  return {
    select: () => ({ from: (table: unknown) => ({ where: () => {
      const data = table === membershipPaymentFees ? [] : table === gcSubscriptions ? subscriptions : table === gcMandates ? mandates : table === users ? [{ id: 42, role: "agent" }] : [];
      return { limit: async () => data, then: (resolve: (value: unknown[]) => unknown) => Promise.resolve(data).then(resolve) };
    } }) }),
    insert: () => ({ values: (data: unknown) => { inserted.push(...(Array.isArray(data) ? data : [data])); return { onDuplicateKeyUpdate: async () => [{}] }; } }),
    update: (table: unknown) => ({ set: (value: any) => ({ where: async () => { updates.push({ table, value }); return [{}]; } }) }),
  };
}
function provider(status: string, recoveryEvents: MembershipProviderEvent[] = [recovered], hasSubscription = true) {
  const fetcher = vi.fn(async (url: string) => ({ ok: true, json: async () => url.includes("/events?")
    ? { events: recoveryEvents }
    : url.includes("/subscriptions/") ? { subscriptions: { id: "SB_MEMBER", name: "JLT Member Membership", interval_unit: "monthly", interval: 1, links: { mandate: "MD_MEMBER" } } }
    : { payments: { id: "PM_MONTH", amount: 9900, currency: "GBP", status, links: hasSubscription ? { subscription: "SB_MEMBER", mandate: "MD_MEMBER" } : { mandate: "MD_MEMBER" } } } }));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", "fixture-not-a-credential"); vi.stubEnv("GOCARDLESS_ENVIRONMENT", "live"); mocks.getDb.mockResolvedValue(fakeDb()); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe("provider receipt and recovery", () => {
  it("persists immutable raw receipt and millisecond timestamp before any effects", async () => {
    await receiveMembershipProviderEvent(failed, "webhook");
    expect(inserted[0]).toMatchObject({ eventId: "EV_FAILED", status: "pending", occurredAt: new Date(failed.created_at), rawPayload: JSON.stringify(failed) });
    expect(mocks.record).not.toHaveBeenCalled(); expect(mocks.process).not.toHaveBeenCalled();
  });
  it("imports real matching success before a delayed failure is processed", async () => {
    provider("confirmed");
    expect(await enrichMembershipProviderEvent(failed, "webhook")).toBe(42);
    expect(mocks.record.mock.calls.map(c => c[0].eventId)).toEqual(["EV_CONFIRMED", "EV_FAILED"]);
    expect(mocks.process).toHaveBeenCalledOnce();
    expect(mocks.record.mock.calls[0][0].occurredAt).toEqual(new Date(recovered.created_at));
  });
  it("holds a recovered resource with unavailable recovery evidence instead of inventing payment success or applying a suspension", async () => {
    provider("paid_out", []);
    await expect(enrichMembershipProviderEvent(failed, "webhook")).rejects.toThrow("held for review");
    expect(mocks.record).not.toHaveBeenCalled(); expect(mocks.process).not.toHaveBeenCalled();
  });
  it("does not use a different payment's success to clear this month", async () => {
    provider("confirmed", [{ ...recovered, links: { payment: "PM_OTHER" } }]);
    await expect(enrichMembershipProviderEvent(failed, "reconciliation")).rejects.toThrow("matching recovery event");
    expect(mocks.process).not.toHaveBeenCalled();
  });
  it("does not count one-off/joining-fee failures as membership attempts", async () => {
    provider("failed", [], false);
    expect(await enrichMembershipProviderEvent(failed, "webhook")).toBeNull();
    expect(mocks.record).not.toHaveBeenCalled(); expect(mocks.process).not.toHaveBeenCalled();
  });
  it("holds missing or ambiguous subscription ownership for staff review", async () => {
    mocks.getDb.mockResolvedValue(fakeDb([{ userId: 42, subscriptionId: "SB_MEMBER", mandateId: "MD_MEMBER" }, { userId: 43, subscriptionId: "SB_MEMBER", mandateId: "MD_MEMBER" }])); provider("failed");
    await expect(enrichMembershipProviderEvent(failed, "webhook")).rejects.toThrow("missing or ambiguous");
    expect(mocks.process).not.toHaveBeenCalled();
  });
});
describe("provider mandate status recovery", () => {
  const event: MembershipProviderEvent = { id: "EV_OLD_MANDATE", action: "consumed", resource_type: "mandates", created_at: "2026-05-13T19:05:40Z", links: { mandate: "MD_OLD" } };
  it.each(["consumed", "blocked", "pending_customer_approval", "suspended_by_payer"])("preserves provider status %s without payment effects or reassignment", async status => {
    mocks.getDb.mockResolvedValue(fakeDb(undefined, [{ id: 4, userId: 42, mandateId: "MD_OLD", status: "active" }]));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ mandates: { status } }) })));
    expect(await enrichMembershipProviderEvent(event, "reconciliation")).toBeNull();
    expect(updates).toEqual([
      { table: gcMandates, value: { status } },
      { table: membershipPaymentInbox, value: { status: "ignored", processedAt: expect.any(Date), nextProcessingAt: null, lastError: null } },
    ]);
    expect(mocks.process).not.toHaveBeenCalled(); expect(mocks.record).not.toHaveBeenCalled(); expect(mocks.outbox).not.toHaveBeenCalled();
  });
  it("uses current provider state rather than reviving an old active event", async () => {
    mocks.getDb.mockResolvedValue(fakeDb(undefined, [{ id: 4, userId: 42, mandateId: "MD_OLD" }]));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ mandates: { status: "consumed" } }) })));
    await enrichMembershipProviderEvent({ ...event, action: "active" }, "reconciliation");
    expect(updates[0]).toEqual({ table: gcMandates, value: { status: "consumed" } });
  });
  it("holds an unknown status without any write or false completion", async () => {
    mocks.getDb.mockResolvedValue(fakeDb(undefined, [{ id: 4, userId: 42, mandateId: "MD_OLD" }]));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ mandates: { status: "unknown_provider_state" } }) })));
    await expect(enrichMembershipProviderEvent(event, "reconciliation")).rejects.toThrow("held for review");
    expect(updates).toEqual([]);
  });
  it("keeps schema values aligned with exact provider states and rejects unsafe replacement linking", () => {
    expect(gcMandates.status.enumValues).toEqual(GO_CARDLESS_MANDATE_STATUSES);
    for (const state of GO_CARDLESS_MANDATE_STATUSES) expect(parseGoCardlessMandateStatus(state)).toBe(state);
    for (const state of ["consumed", "blocked", "suspended_by_payer", "cancelled", "failed", "expired", "invented", null]) expect(canLinkGoCardlessMandate(state)).toBe(false);
    for (const state of ["pending", "pending_customer_approval", "pending_submission", "submitted", "active"]) expect(canLinkGoCardlessMandate(state)).toBe(true);
    expect(() => parseGoCardlessMandateStatus(null)).toThrow("Unsupported");
  });
});
describe("external recovery authentication", () => {
  it("requires a dedicated sufficiently long exact secret", () => {
    expect(matchesMembershipCronSecret("short", "short")).toBe(false);
    expect(matchesMembershipCronSecret(["x"], "x".repeat(40))).toBe(false);
    expect(matchesMembershipCronSecret("x".repeat(40), "x".repeat(40))).toBe(true);
    expect(matchesMembershipCronSecret("y".repeat(40), "x".repeat(40))).toBe(false);
  });
  it("rejects ordinary/unauthenticated users without touching payment state", async () => {
    vi.stubEnv("MEMBERSHIP_PAYMENT_CRON_SECRET", ""); mocks.authenticate.mockRejectedValue(new Error("unauthenticated"));
    const status = vi.fn().mockReturnThis(), json = vi.fn();
    await membershipPaymentRecoveryHandler({ headers: {} } as Request, { status, json } as unknown as Response);
    expect(status).toHaveBeenCalledWith(403); expect(mocks.getDb).not.toHaveBeenCalled();
  });
});

describe("mandate-first verified payment mapping", () => {
  it.each([{ subscriptions: [] }, { subscriptions: [{ subscriptionId: "SB_MEMBER", mandateId: "MD_MEMBER", userId: null }] }])("uses an exact linked mandate without a positive subscription-mirror owner: %j", async ({ subscriptions }) => {
    mocks.getDb.mockResolvedValue(fakeDb(subscriptions));
    provider("failed");
    expect(await enrichMembershipProviderEvent(failed, "reconciliation")).toBe(42);
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ userId: 42, subscriptionId: "SB_MEMBER", mandateId: "MD_MEMBER" }));
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ userId: 42, mandateId: "MD_MEMBER" }));
    expect(updates.some(update => update.table === gcSubscriptions || update.table === gcMandates)).toBe(false);
  });
  it.each([{ mandates: [] }, { mandates: [{ mandateId: "MD_MEMBER", userId: null }] }, { mandates: [{ mandateId: "MD_MEMBER", userId: 42 }, { mandateId: "MD_MEMBER", userId: 43 }] }, { mandates: [{ mandateId: "MD_MEMBER", userId: 42 }, { mandateId: "MD_MEMBER", userId: null }] }])("holds missing/ambiguous exact mandate ownership rather than trusting a subscription mirror: %j", async ({ mandates }) => {
    mocks.getDb.mockResolvedValue(fakeDb(undefined, mandates));
    provider("failed");
    await expect(enrichMembershipProviderEvent(failed, "webhook")).rejects.toThrow("held for mapping review");
    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.process).not.toHaveBeenCalled();
    expect(updates).toEqual([{ table: membershipPaymentInbox, value: { subscriptionId: "SB_MEMBER", mandateId: "MD_MEMBER" } }]);
  });
  it("rejects provider/event subscription conflicts before persisting guessed resource IDs", async () => {
    provider("failed");
    await expect(enrichMembershipProviderEvent({ ...failed, links: { ...failed.links, subscription: "SB_OTHER" } }, "webhook")).rejects.toThrow("SUBSCRIPTION_IDENTITY_CONFLICT");
    expect(updates).toEqual([]);
    expect(mocks.record).not.toHaveBeenCalled();
  });
  it("rejects provider/event mandate conflicts without overwriting the receipt", async () => {
    provider("failed");
    await expect(enrichMembershipProviderEvent({ ...failed, links: { ...failed.links, mandate: "MD_OTHER" } }, "webhook")).rejects.toThrow("MANDATE_IDENTITY_CONFLICT");
    expect(updates).toEqual([]);
    expect(mocks.record).not.toHaveBeenCalled();
  });
  it("does not turn an unmirrored non-JLT recurring subscription into membership evidence", async () => {
    mocks.getDb.mockResolvedValue(fakeDb([]));
    const fetcher = provider("failed");
    const original = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async url => url.includes("/subscriptions/") ? { ok: true, json: async () => ({ subscriptions: { id: "SB_MEMBER", name: "Other Service", interval_unit: "monthly", interval: 1, links: { mandate: "MD_MEMBER" } } }) } : original(url));
    expect(await enrichMembershipProviderEvent(failed, "webhook")).toBeNull();
    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.process).not.toHaveBeenCalled();
    expect(updates.at(-1)).toEqual({ table: membershipPaymentInbox, value: { status: "ignored", processedAt: expect.any(Date), nextProcessingAt: null, lastError: null } });
  });
});

describe("one-off payment identity must still validate", () => {
  it.each([{ subscription: "" }, { subscription: null }, { subscription: " SB_MEMBER" }, { mandate: "" }, { mandate: null }, { mandate: "MD_MEMBER " }, null, "malformed links"]) ("holds malformed provider links for review: %j", async links => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ payments: { id: "PM_MONTH", amount: 9900, currency: "GBP", status: "failed", links } }) })));
    await expect(enrichMembershipProviderEvent(failed, "webhook")).rejects.toThrow("held for mapping review");
    expect(updates).toEqual([]);
    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.process).not.toHaveBeenCalled();
  });
  it("holds conflicting one-off mandate links instead of clearing a mapping error", async () => {
    provider("failed", [], false);
    await expect(enrichMembershipProviderEvent({ ...failed, links: { ...failed.links, mandate: "MD_OTHER" } }, "webhook")).rejects.toThrow("MANDATE_IDENTITY_CONFLICT");
    expect(updates).toEqual([]);
    expect(mocks.record).not.toHaveBeenCalled();
  });
});

describe("supported payment events cannot be silently excluded", () => {
  it.each([undefined, null, "", " PM_MONTH", "PM_MONTH "])("holds malformed payment identity %j without provider reads or status writes", async payment => {
    const fetcher = provider("failed");
    await expect(enrichMembershipProviderEvent({ ...failed, links: { payment } } as MembershipProviderEvent, "reconciliation")).rejects.toThrow("held for mapping review");
    expect(fetcher).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.process).not.toHaveBeenCalled();
  });
});
