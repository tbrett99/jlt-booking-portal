import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createHmac, timingSafeEqual } from "node:crypto";
import ts from "typescript";
import { eq } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { joinSessions, agentCrmProfiles, gcMandates, teamInvites, users as usersTable } from "../drizzle/schema";

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("./db", () => ({ getDb }));
import {
  hasManualJoiningFeeReceipt,
  hasManualJoiningFeeReceiptForBillingRequest,
  assertNoManuallyRecoveredJoinForEmail,
  ManualJoiningFeeReceiptError,
  type ManualJoiningFeeReceipt,
  type ManualJoiningFeeSession,
} from "./join-manual-receipt";
import { completesJoinFlow } from "./join-payment-utils";

const receipt: ManualJoiningFeeReceipt = {
  version: 1, kind: "external_manual_joining_fee", applicationId: 7001,
  userId: 8001, email: "agent@example.test", currency: "GBP", amountMinor: 69700,
  receivedDate: "2026-11-05", receivedTimePrecision: "date_only", method: "stripe_card",
  originalBillingRequestId: "BRQ_OLD", contractHash: "a".repeat(64),
  recordedAt: "2026-11-05T10:00:00.000Z", authority: "Owner confirmation in Manus on 2026-11-05",
  providerActions: "manual_link_only",
};
const session = (overrides: Partial<ManualJoiningFeeSession> = {}): ManualJoiningFeeSession => ({
  id: 7001, userId: 8001, email: "agent@example.test", billingRequestId: "BRQ_OLD",
  contractHash: "a".repeat(64), contractSignedAt: new Date("2026-11-01T12:00:00Z"),
  joiningFeePaidAt: new Date("2026-11-05T23:59:59Z"), joiningFeeManualReceipt: { ...receipt },
  ...overrides,
});

beforeEach(() => { getDb.mockReset(); });

describe("manual joining-fee receipt policy", () => {
  it.each([null, undefined])("does not suppress an absent %s marker", marker => {
    expect(hasManualJoiningFeeReceipt(session({ joiningFeeManualReceipt: marker }))).toBe(false);
  });
  it("validates the v1 signed, linked external receipt", () => {
    expect(hasManualJoiningFeeReceipt(session())).toBe(true);
  });
  it("normalizes both email identities without mutating evidence", () => {
    const evidence = { ...receipt, email: " AGENT@EXAMPLE.TEST " };
    expect(hasManualJoiningFeeReceipt(session({ email: "Agent@Example.Test", joiningFeeManualReceipt: evidence }))).toBe(true);
    expect(evidence.email).toBe(" AGENT@EXAMPLE.TEST ");
  });
  it("does not hardcode a particular application, user, email, fee or date", () => {
    const evidence = { ...receipt, applicationId: 11, userId: 22, email: "another@example.test",
      amountMinor: 12345, receivedDate: "2026-12-08", recordedAt: "2026-12-09T12:00:00Z",
      authority: "Owner confirmation in Manus on 2026-12-09" };
    expect(hasManualJoiningFeeReceipt(session({ id: 11, userId: 22, email: evidence.email,
      joiningFeePaidAt: new Date("2026-12-08T23:59:59Z"), joiningFeeManualReceipt: evidence }))).toBe(true);
  });
  it("uses the joining-fee paid date in UTC, not the timestamp's local date", () => {
    expect(hasManualJoiningFeeReceipt(session({ joiningFeePaidAt: new Date("2026-11-06T00:30:00+01:00") }))).toBe(true);
    expect(() => hasManualJoiningFeeReceipt(session({ joiningFeePaidAt: new Date("2026-11-05T23:30:00-01:00") })))
      .toThrow("receipt date mismatch");
  });
  it("accepts a null original BRQ only when the application also has no BRQ", () => {
    expect(hasManualJoiningFeeReceipt(session({ billingRequestId: null,
      joiningFeeManualReceipt: { ...receipt, originalBillingRequestId: null } }))).toBe(true);
  });
  it.each([false, true, 0, 1, "", "{broken}", [], {}])("fails closed for non-null opaque marker %j", marker => {
    expect(() => hasManualJoiningFeeReceipt(session({ userId: null, joiningFeeManualReceipt: marker })))
      .toThrow(ManualJoiningFeeReceiptError);
  });
  const invalidEvidence: Array<[string, unknown]> = [
    ["version", 2], ["kind", "gocardless"], ["currency", "EUR"], ["receivedTimePrecision", "timestamp"],
    ["method", "bank_transfer"], ["providerActions", "automatic"], ["amountMinor", 0],
    ["amountMinor", -1], ["amountMinor", 69.7], ["amountMinor", "69700"],
    ["amountMinor", Number.NaN], ["amountMinor", Number.MAX_SAFE_INTEGER + 1],
    ["receivedDate", "2026-02-30"], ["receivedDate", "2026-11-05T00:00:00Z"],
    ["recordedAt", "not-a-date"], ["recordedAt", "2026-11-05"], ["recordedAt", "2026-02-30T10:00:00Z"],
    ["authority", "unverified"], ["authority", "Owner confirmation in Manus on 2026-02-30"],
    ["applicationId", 7002], ["applicationId", "7001"], ["userId", 8002], ["userId", null],
    ["email", "other@example.test"], ["email", "invalid"], ["contractHash", "b".repeat(64)],
    ["contractHash", ""], ["originalBillingRequestId", "BRQ_NEW"], ["originalBillingRequestId", null],
    ["originalBillingRequestId", ""],
  ];
  it.each(invalidEvidence)("rejects invalid or stale evidence %s=%j", (key, value) => {
    expect(() => hasManualJoiningFeeReceipt(session({ joiningFeeManualReceipt: { ...receipt, [key]: value } })))
      .toThrow(ManualJoiningFeeReceiptError);
  });
  it.each([
    { id: 7002 }, { userId: null }, { userId: 8002 }, { email: "changed@example.test" },
    { contractSignedAt: null }, { contractSignedAt: new Date("invalid") }, { contractHash: null },
    { billingRequestId: "BRQ_NEW" }, { joiningFeePaidAt: null }, { joiningFeePaidAt: new Date("invalid") },
    { joiningFeePaidAt: new Date("2026-11-06T00:00:00Z") },
  ])("rejects changed/missing current application evidence %j", overrides => {
    expect(() => hasManualJoiningFeeReceipt(session(overrides))).toThrow(ManualJoiningFeeReceiptError);
  });
  it("exposes an explicit retryable manual-review error without automatic permission", () => {
    try { hasManualJoiningFeeReceipt(session({ joiningFeeManualReceipt: false })); }
    catch (error) {
      expect(error).toMatchObject({ code: "MANUAL_JOINING_FEE_RECEIPT_BLOCKED", statusCode: 503 });
      expect((error as Error).message).toContain("Automatic join completion and provider creation are blocked");
      return;
    }
    throw new Error("Non-null marker must throw");
  });
});

function readOnlyDb(rows: ManualJoiningFeeSession[]) {
  const where = vi.fn().mockResolvedValue(rows);
  const from = vi.fn(() => ({ where }));
  const select = vi.fn(() => ({ from }));
  const db = { select, insert: vi.fn(() => { throw new Error("Forbidden insert"); }),
    update: vi.fn(() => { throw new Error("Forbidden update"); }),
    delete: vi.fn(() => { throw new Error("Forbidden delete"); }) };
  getDb.mockResolvedValue(db);
  return { db, from, where };
}

describe("read-only BRQ-scoped marker lookup", () => {
  it.each([null, undefined, ""])("does not query without a BRQ %s", async brq => {
    expect(await hasManualJoiningFeeReceiptForBillingRequest(brq)).toBe(false);
    expect(getDb).not.toHaveBeenCalled();
  });
  it("selects only by the supplied billing request, never by linked user", async () => {
    const mock = readOnlyDb([session()]);
    expect(await hasManualJoiningFeeReceiptForBillingRequest("BRQ_OLD")).toBe(true);
    expect(mock.from).toHaveBeenCalledWith(joinSessions);
    const predicate = mock.where.mock.calls[0][0];
    expect(predicate.queryChunks).toContain(joinSessions.billingRequestId);
    expect(predicate.queryChunks.some((chunk: any) => chunk?.value === "BRQ_OLD")).toBe(true);
    expect(mock.db.insert).not.toHaveBeenCalled(); expect(mock.db.update).not.toHaveBeenCalled();
    expect(mock.db.delete).not.toHaveBeenCalled();
  });
  it("returns false for an unrelated new BRQ or an ordinary join", async () => {
    readOnlyDb([]);
    expect(await hasManualJoiningFeeReceiptForBillingRequest("BRQ_NEW")).toBe(false);
    readOnlyDb([session({ joiningFeeManualReceipt: null })]);
    expect(await hasManualJoiningFeeReceiptForBillingRequest("BRQ_ORDINARY")).toBe(false);
  });
  it("checks an opaque marker even before an application has a linked user", async () => {
    readOnlyDb([session({ userId: null, joiningFeeManualReceipt: "opaque" })]);
    await expect(hasManualJoiningFeeReceiptForBillingRequest("BRQ_OLD")).rejects.toThrow(ManualJoiningFeeReceiptError);
  });
  it("checks every duplicate application rather than letting an unmarked first row hide evidence", async () => {
    readOnlyDb([session({ joiningFeeManualReceipt: null }), session()]);
    expect(await hasManualJoiningFeeReceiptForBillingRequest("BRQ_OLD")).toBe(true);
    readOnlyDb([session(), session({ joiningFeeManualReceipt: false })]);
    await expect(hasManualJoiningFeeReceiptForBillingRequest("BRQ_OLD")).rejects.toThrow(ManualJoiningFeeReceiptError);
  });
  it("fails closed when the database is unavailable", async () => {
    getDb.mockResolvedValue(null);
    await expect(hasManualJoiningFeeReceiptForBillingRequest("BRQ_OLD")).rejects.toThrow("database unavailable");
  });
  it("propagates read errors without returning automatic permission", async () => {
    getDb.mockRejectedValue(new Error("Read failed"));
    await expect(hasManualJoiningFeeReceiptForBillingRequest("BRQ_OLD")).rejects.toThrow("Read failed");
  });
});

describe("normalized-email manual-recovery retry guard", () => {
  function emailDb(rows: Array<{ id: number; joiningFeeManualReceipt: unknown }>) {
    const limit = vi.fn().mockResolvedValue(rows);
    const where = vi.fn(() => ({ limit }));
    const from = vi.fn(() => ({ where }));
    const select = vi.fn(() => ({ from }));
    const db = { select, insert: vi.fn(() => { throw new Error("Forbidden insert"); }),
      update: vi.fn(() => { throw new Error("Forbidden update"); }) };
    return { db, select, from, where, limit };
  }
  const run = (mock: ReturnType<typeof emailDb>, email = " AGENT@EXAMPLE.TEST ") =>
    assertNoManuallyRecoveredJoinForEmail(mock.db as unknown as Parameters<typeof assertNoManuallyRecoveredJoinForEmail>[0], email);

  it("selects only id/marker by normalized email and non-null marker, with no writes", async () => {
    const mock = emailDb([]);
    await run(mock);
    expect(mock.select).toHaveBeenCalledWith({ id: joinSessions.id, joiningFeeManualReceipt: joinSessions.joiningFeeManualReceipt });
    expect(mock.from).toHaveBeenCalledWith(joinSessions);
    const query = new MySqlDialect().sqlToQuery(mock.where.mock.calls[0][0]);
    expect(query.sql).toContain("LOWER(TRIM(`join_sessions`.`email`))");
    expect(query.sql).toContain("`join_sessions`.`joiningFeeManualReceipt` is not null");
    expect(query.sql).not.toContain("userId");
    expect(query.params).toEqual(["agent@example.test"]);
    expect(mock.limit).toHaveBeenCalledWith(1);
    expect(mock.db.insert).not.toHaveBeenCalled(); expect(mock.db.update).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });
  it.each([receipt, false, "opaque", {}, 0])("blocks any non-null manual marker %j without validating account identity", async marker => {
    const mock = emailDb([{ id: 7001, joiningFeeManualReceipt: marker }]);
    await expect(run(mock)).rejects.toThrow("already completed externally");
    expect(mock.db.insert).not.toHaveBeenCalled(); expect(mock.db.update).not.toHaveBeenCalled();
  });
  it("allows ordinary users/unsigned retry applications when no manual marker is selected", async () => {
    await expect(run(emailDb([]))).resolves.toBeUndefined();
  });
  it("propagates a failed read rather than allowing a new provider request", async () => {
    const mock = emailDb([]);
    mock.limit.mockRejectedValue(new Error("Email evidence read failed"));
    await expect(run(mock)).rejects.toThrow("Email evidence read failed");
  });
});

import { createJoinDirectDebitReconciler, joinSubscriptionStartDate, joinSubscriptionIdempotencyKey, type JoinDirectDebitStore, type JoinDirectDebitProvider } from "./join-direct-debit";
import { reconcileJoinMandateEvent } from "./join-direct-debit-webhook";

const coreSource = readFileSync(new URL("./_core/index.ts", import.meta.url), "utf8");
const coreAst = ts.createSourceFile("index.ts", coreSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
function actualWebhookCallback(): ts.ArrowFunction {
  let callback: ts.ArrowFunction | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(coreAst) === "app.post" &&
        ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === "/api/gocardless/webhook") {
      callback = node.arguments[1] as ts.ArrowFunction;
    }
    ts.forEachChild(node, visit);
  };
  visit(coreAst);
  if (!callback) throw new Error("Actual webhook route not found");
  return callback;
}
const webhookSource = actualWebhookCallback().getText(coreAst);
// Compare every non-trivia token, preserving literals, operators and guard order.
function normalizedSource(source: string) {
  const tree = ts.createSourceFile("fixture.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const tokens: string[] = [];
  function visit(node: ts.Node) {
    const children = node.getChildren(tree);
    if (children.length) children.forEach(visit);
    else {
      const text = node.getText(tree);
      if (text) tokens.push(text);
    }
  }
  visit(tree);
  return tokens.join(" ");
}

type ProviderEvent = { id: string; resource_type: string; action: string; links: Record<string, string> };
function webhookHarness(options: {
  marked?: boolean; invalid?: boolean; localBrq?: string | null; noLocal?: boolean;
  verifiedBacs?: boolean; newAccount?: boolean; mandateStatus?: string; scheme?: string;
  failure?: "provider" | "sql" | "create"; adopted?: boolean; supportError?: boolean;
  stalePreServiceUser?: number; postServiceUser?: number; noPostServiceLocal?: boolean;
  localRows?: Array<Record<string, unknown>>; brqRows?: Array<Record<string, unknown>>;
  sessionRows?: Array<Record<string, unknown>>; serviceSession?: Record<string, unknown>;
  billingRequest?: Record<string, unknown>; liveLinks?: Record<string, string>;
} = {}) {
  const order: string[] = [];
  const receive = vi.fn(async () => { order.push("durable-receipt"); });
  const enrich = vi.fn(async () => { order.push("enrich"); });
  const processOutbox = vi.fn().mockResolvedValue(undefined);
  const guard = vi.fn(async (brq: string | null | undefined) => {
    order.push(`guard:${brq ?? "none"}`);
    if (brq === "BRQ_OLD" && options.invalid) throw new ManualJoiningFeeReceiptError("invalid evidence object");
    return brq === "BRQ_OLD" && options.marked === true;
  });
  const insertMandate = vi.fn().mockResolvedValue(undefined);
  const createAgentUser = vi.fn().mockResolvedValue({ id: 8001 });
  const markWon = vi.fn(async () => { order.push("mark-won"); });
  const updateMandate = vi.fn(async (_id: number, values: any) => { if (mandate) Object.assign(mandate, values); });
  const inventory: any[] = [];
  const savedSubscriptions: any[] = [];
  const createSub = vi.fn(async (opts: any) => {
    order.push("provider-create");
    if (options.failure === "create") throw new Error("Provider create failed");
    const sub = { id: "SB_NEW", amount: opts.amountPence, status: "active", currency: "GBP", interval_unit: "monthly", start_date: opts.startDate, day_of_month: opts.dayOfMonth, upcoming_payments: [], links: { mandate: opts.mandateId } };
    inventory.push(sub);
    return sub;
  });
  const persistSub = vi.fn(async (...args: any[]) => {
    order.push("sql-subscription");
    if (options.failure === "sql") throw new Error("Subscription SQL failed");
    if (args.length === 3) savedSubscriptions.push({ id: 1, userId: args[0], mandateId: args[1], subscriptionId: args[2].id, status: "active" });
  });
  let mandate: any = options.noLocal ? null : { id: 1, userId: 8001,
    billingRequestId: options.localBrq ?? (options.verifiedBacs ? "BRQ_OLD" : null), mandateId: options.verifiedBacs ? "MD_BACS" : "MD_MANUALLY_LINKED", status: "pending", preferredPaymentDay: 1, joiningFeePaidAt: new Date("2026-11-05T00:00:00Z") };
  const support = vi.fn(async (message: { subject: string }) => {
    order.push(message.subject.startsWith("Direct Debit Mandate Active") ? "dd-support" : "join-support");
    if (options.supportError && message.subject.startsWith("Direct Debit Mandate Active")) throw new Error("Support email failed");
  });
  const welcome = vi.fn(async () => { order.push("welcome"); });
  const paymentEvent = vi.fn().mockResolvedValue(undefined);
  // Whitelisted modules only; importing the real index would start the server.
  const requireMock = (name: string) => {
    if (name === "crypto") return { createHmac, timingSafeEqual };
    if (name === "../membership-payment-sync") return {
      receiveMembershipProviderEvent: receive, enrichMembershipProviderEvent: enrich,
    };
    if (name === "../membership-payment-service") return { processMembershipPaymentOutbox: processOutbox };
    if (name === "../gocardless-db") return { createGcMandate: insertMandate };
    if (name === "../../drizzle/schema") return { joinSessions, agentCrmProfiles, gcMandates, teamInvites, users: usersTable };
    if (name === "../join-direct-debit") return { joinSubscriptionStartDate, joinSubscriptionIdempotencyKey };
    if (name === "../email") return { sendDirectEmail: welcome };
    if (name === "drizzle-orm") return { eq, and: (...predicates: any[]) => predicates };
    throw new Error(`Unexpected module import: ${name}`);
  };
  const application = { ...session({ userId: options.newAccount ? null : 8001, joiningFeeManualReceipt: options.invalid ? {} : options.marked ? { ...receipt } : null }), signerName: "Test Agent", membershipTier: "business_class", membershipType: "solo", mandateId: null };
  const localRows = () => options.localRows?.map(row => ({ ...mandate, ...row })) ?? (mandate ? [mandate] : []);
  const brqRows = () => options.brqRows?.map(row => ({ ...mandate, ...row })) ?? localRows();
  const sessionRows = () => options.sessionRows?.map(row => ({ ...application, ...row })) ?? [application];
  const ownershipReads: Array<{ table: "mandate" | "billing_request" | "session"; values: string[]; count: number }> = [];
  const mockDb = { select: vi.fn(() => ({ from: (table: any) => ({ where: (predicate: any) => {
    const values = predicate?.queryChunks?.filter((chunk: any) => typeof chunk?.value === "string").map((chunk: any) => chunk.value) ?? [];
    const brqLookup = predicate?.queryChunks?.includes(gcMandates.billingRequestId);
    const found = table === joinSessions ? (values.includes("BRQ_NEW") ? [] : sessionRows()) :
      table === gcMandates ? (brqLookup ? brqRows() : localRows()) :
      table === teamInvites || (options.newAccount && table === agentCrmProfiles) ? [] : mandate ? [mandate] : [];
    if (table === gcMandates || table === joinSessions)
      ownershipReads.push({ table: table === joinSessions ? "session" : brqLookup ? "billing_request" : "mandate", values, count: found.length });
    return Object.assign(Promise.resolve(found), { limit: async () => found });
  } }) })),
    update: vi.fn((table: any) => ({ set: (values: any) => ({ where: async () => { if (table === joinSessions) Object.assign(application, values); } }) })),
    insert: vi.fn(() => ({ values: () => ({ onDuplicateKeyUpdate: async () => {} }) })),
  };
  const provider: JoinDirectDebitProvider = {
    getBillingRequest: async id => {
      order.push("provider-brq");
      if (options.failure === "provider") throw new Error("Provider lookup failed");
      return { id, status: "fulfilled", mandate_request: { scheme: "bacs", links: { mandate: "MD_BACS" } }, links: { customer: "CU_TEST" }, ...options.billingRequest } as any;
    },
    getMandate: async id => ({ id, status: options.mandateStatus ?? "active", scheme: options.scheme ?? "bacs", next_possible_charge_date: "2026-12-20", links: { customer: "CU_TEST", ...options.liveLinks } }),
    getCustomerBankAccount: async id => ({ id, links: { customer: "CU_TEST" } }),
    getSubscription: async id => { const sub = inventory.find(row => row.id === id); if (!sub) throw new Error("unexpected provider subscription"); return sub; },
    listSubscriptionsForCustomer: async () => inventory, createSubscription: createSub,
  };
  if (options.adopted) inventory.push({ id: "SB_EXISTING", amount: 8700, status: "active", currency: "GBP", interval_unit: "monthly", start_date: "2027-01-01", links: { mandate: "MD_BACS" } });
  const store: JoinDirectDebitStore = {
    getUser: async id => ({ id, role: "agent", isActive: true, portalStatus: "onboarding" }),
    getProfile: async id => ({ userId: id, membershipTier: "business_class", agentStatus: "active", paymentExempt: false, preferredPaymentDay: 1 }),
    assertNotMerged: async () => {}, getSessions: async () => [{ ...application, ...options.serviceSession } as any],
    getMandates: async () => mandate ? [mandate as any] : [], getSubscriptions: async () => savedSubscriptions,
    saveMandate: async (sess, row, id, status) => {
      if (row) await updateMandate(row.id, { mandateId: id, status });
      else { await insertMandate({ userId: sess.userId, billingRequestId: sess.billingRequestId }); mandate = { id: 1, userId: sess.userId, billingRequestId: sess.billingRequestId, mandateId: id, status }; }
    },
    saveSubscription: persistSub,
  };
  const reconcile = createJoinDirectDebitReconciler({ store, provider, serialize: work => work(), today: () => "2026-12-19" });
  let localReads = 0;
  const getLocalById = vi.fn(async (id: string) => {
    localReads++;
    if (options.verifiedBacs) {
      if (localReads === 1 && options.stalePreServiceUser !== undefined) return { ...mandate, userId: options.stalePreServiceUser };
      if (persistSub.mock.calls.length && options.noPostServiceLocal) return null;
      if (persistSub.mock.calls.length && options.postServiceUser !== undefined) return { ...mandate, userId: options.postServiceUser };
      return mandate?.mandateId === id ? { ...mandate } : null;
    }
    return mandate;
  });
  const symbols = {
    require: requireMock,
    process: { env: { GOCARDLESS_WEBHOOK_SECRET: "offline-test-secret" } },
    Buffer, console: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    hasManualJoiningFeeReceiptForBillingRequest: guard, ManualJoiningFeeReceiptError, completesJoinFlow,
    getDb: vi.fn().mockResolvedValue(mockDb), joinSessions, eq, createAgentUser,
    markRecruitmentProspectWonForPaidJoin: markWon, reconcileJoinDirectDebit: reconcile, reconcileJoinMandateEvent,
    getGcMandateByBillingRequestId: vi.fn().mockResolvedValue(mandate),
    getGcMandateByMandateId: getLocalById, updateGcMandate: updateMandate,
    getGcMandateReplacementByBillingRequestId: vi.fn().mockResolvedValue(null),
    getMandate: provider.getMandate, getBillingRequest: provider.getBillingRequest,
    getGcSubscriptionByUserId: vi.fn().mockResolvedValue(null),
    calcSubscriptionStartDate: vi.fn().mockReturnValue("2026-12-01"),
    getMonthlyAmount: vi.fn().mockReturnValue(12345), createSubscription: createSub,
    createGcSubscription: persistSub, sendSupportEmail: support, createPaymentEvent: paymentEvent,
    bcrypt: { hash: vi.fn().mockResolvedValue("offline-password-hash") },
    generateUniqueAgentIdForUser: vi.fn().mockResolvedValue("TEST-8001"), agentCrmProfiles, teamInvites, usersTable,
  };
  const compiled = ts.transpileModule(`const handler = ${webhookSource};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const handler = new Function(...Object.keys(symbols), `${compiled}\nreturn handler;`)(...Object.values(symbols));
  const run = async (events: ProviderEvent[]) => {
    const body = Buffer.from(JSON.stringify({ events }));
    const response = { headersSent: false, statusCode: 0, payload: undefined as unknown,
      status(code: number) { this.statusCode = code; return this; },
      json(value: unknown) { this.payload = value; return this; }, send(value: unknown) { this.payload = value; return this; } };
    await handler({ body, headers: { "webhook-signature": createHmac("sha256", "offline-test-secret").update(body).digest("hex") } }, response);
    return response;
  };
  return { run, order, receive, enrich, processOutbox, guard, insertMandate, createAgentUser, markWon,
    updateMandate, createSub, persistSub, support, welcome, paymentEvent, getLocalById, ownershipReads };
}
const event = (resource_type: string, action: string, links: Record<string, string>): ProviderEvent =>
  ({ id: `EV_${resource_type}_${action}`, resource_type, action, links });

describe("actual webhook source wiring (offline AST-extracted callback)", () => {
  it("places the upfront guard before all join account, mandate and recruitment effects", () => {
    const source = normalizedSource(webhookSource);
    const upfront = source.indexOf(normalizedSource("const manualJoiningFee = await hasManualJoiningFeeReceiptForBillingRequest(event.links.billing_request)"));
    expect(upfront).toBeGreaterThan(0);
    for (const effect of ["if (session.userId)", "await createAgentUser(", "await insertMandate(", "await markRecruitmentProspectWonForPaidJoin("])
      expect(source.indexOf(normalizedSource(effect))).toBeGreaterThan(upfront);
    expect(source).toContain(normalizedSource("if (!manualJoiningFee && completesJoinFlow("));
  });
  it("keeps the activation guard before recovery's swallowing catch and subscription creation", () => {
    const active = normalizedSource(webhookSource.slice(webhookSource.indexOf('// Mandate became active')));
    const guard = active.indexOf(normalizedSource("if (manualJoiningFee || (await hasManualJoiningFeeReceiptForBillingRequest(localMandate?.billingRequestId)))"));
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(active.indexOf(normalizedSource("try {")));
    expect(guard).toBeLessThan(active.indexOf(normalizedSource("await insertMandate(")));
    expect(guard).toBeLessThan(active.indexOf(normalizedSource("await createSubscription(")));
    expect(normalizedSource(webhookSource)).toContain(normalizedSource("res.status(503).json({ error: err.message, code: err.code })"));
  });
  it.each(["fulfilled", "confirmed"])("bypasses old %s joining effects without skipping canonical payments", async action => {
    const harness = webhookHarness({ marked: true });
    const resource = action === "confirmed" ? "payments" : "billing_requests";
    const response = await harness.run([event(resource, action, { billing_request: "BRQ_OLD", payment: "PM_REAL" })]);
    expect(response.statusCode).toBe(200);
    expect(harness.insertMandate).not.toHaveBeenCalled(); expect(harness.createAgentUser).not.toHaveBeenCalled();
    expect(harness.markWon).not.toHaveBeenCalled(); expect(harness.createSub).not.toHaveBeenCalled();
    if (resource === "payments") {
      expect(harness.receive).toHaveBeenCalledOnce(); expect(harness.enrich).toHaveBeenCalledOnce();
      expect(harness.processOutbox).toHaveBeenCalledWith(10);
      expect(harness.order).toEqual(["durable-receipt", "guard:BRQ_OLD", "enrich"]);
    }
  });
  it.each(["created", "pending_submission", "submitted", "confirmed", "paid_out", "failed", "cancelled"])(
    "retains genuine %s canonical payment evidence and effects for a marked old BRQ", async action => {
      const harness = webhookHarness({ marked: true });
      expect((await harness.run([event("payments", action, { billing_request: "BRQ_OLD", payment: "PM_REAL" })])).statusCode).toBe(200);
      expect(harness.receive).toHaveBeenCalledOnce(); expect(harness.enrich).toHaveBeenCalledOnce();
      expect(harness.insertMandate).not.toHaveBeenCalled(); expect(harness.markWon).not.toHaveBeenCalled();
    }
  );
  it("makes the first confirmed payment durable before a malformed marker returns 503", async () => {
    const harness = webhookHarness({ invalid: true, noLocal: true });
    const response = await harness.run([event("payments", "confirmed", { billing_request: "BRQ_OLD", payment: "PM_REAL" })]);
    expect(response.statusCode).toBe(503);
    expect(response.payload).toMatchObject({ code: "MANUAL_JOINING_FEE_RECEIPT_BLOCKED" });
    expect(harness.order).toEqual(["durable-receipt", "guard:BRQ_OLD"]);
    expect(harness.receive).toHaveBeenCalledOnce(); expect(harness.insertMandate).not.toHaveBeenCalled();
    expect(harness.createAgentUser).not.toHaveBeenCalled(); expect(harness.markWon).not.toHaveBeenCalled();
  });
  it.each([false, true])("blocks old mandates.active before recovery/creation (missing row=%s)", async noLocal => {
    const harness = webhookHarness({ marked: true, noLocal });
    expect((await harness.run([event("mandates", "active", { mandate: "MD_OLD", billing_request: "BRQ_OLD" })])).statusCode).toBe(200);
    expect(harness.insertMandate).not.toHaveBeenCalled(); expect(harness.updateMandate).not.toHaveBeenCalled();
    expect(harness.createSub).not.toHaveBeenCalled(); expect(harness.persistSub).not.toHaveBeenCalled();
  });
  it("blocks an old local mandate's BRQ when the active event omits its BRQ", async () => {
    const harness = webhookHarness({ marked: true, localBrq: "BRQ_OLD" });
    expect((await harness.run([event("mandates", "active", { mandate: "MD_OLD" })])).statusCode).toBe(200);
    expect(harness.guard.mock.calls).toContainEqual(["BRQ_OLD"]);
    expect(harness.createSub).not.toHaveBeenCalled(); expect(harness.updateMandate).not.toHaveBeenCalled();
  });
  it.each([false, true])("propagates malformed active evidence outside recovery's catch (local BRQ=%s)", async localOnly => {
    const harness = webhookHarness({ invalid: true, localBrq: localOnly ? "BRQ_OLD" : null, noLocal: !localOnly });
    const response = await harness.run([event("mandates", "active", { mandate: "MD_OLD", ...(localOnly ? {} : { billing_request: "BRQ_OLD" }) })]);
    expect(response.statusCode).toBe(503);
    expect(harness.insertMandate).not.toHaveBeenCalled(); expect(harness.createSub).not.toHaveBeenCalled();
  });
  it.each([null, "BRQ_NEW"])("leaves a later manually linked mandate with BRQ %s on its normal path", async localBrq => {
    const harness = webhookHarness({ marked: true, localBrq });
    expect((await harness.run([event("mandates", "active", { mandate: "MD_MANUALLY_LINKED" })])).statusCode).toBe(200);
    expect(harness.updateMandate).toHaveBeenCalledWith(1, { mandateId: "MD_MANUALLY_LINKED", status: "active" });
    expect(harness.createSub).toHaveBeenCalledOnce(); expect(harness.persistSub).toHaveBeenCalledOnce();
    expect(harness.insertMandate).not.toHaveBeenCalled();
  });
  it("retains linked-user mandate recovery for an unmarked ordinary BRQ", async () => {
    const harness = webhookHarness({ noLocal: true });
    expect((await harness.run([event("billing_requests", "fulfilled", { billing_request: "BRQ_OLD" })])).statusCode).toBe(200);
    expect(harness.insertMandate).toHaveBeenCalledOnce(); expect(harness.markWon).toHaveBeenCalledWith("agent@example.test", 8001, 7001);
    expect(harness.createAgentUser).not.toHaveBeenCalled();
  });

  const ddSupportCalls = (harness: ReturnType<typeof webhookHarness>) =>
    harness.support.mock.calls.filter(([message]) => message.subject.startsWith("Direct Debit Mandate Active"));

  it.each([
    [false, "billing_requests", "fulfilled"], [false, "payments", "confirmed"],
    [true, "billing_requests", "fulfilled"], [true, "payments", "confirmed"],
  ] as const)("notifies verified completion creation once (new account=%s, %s.%s), never again on completion/mandate replay", async (newAccount, resource, action) => {
    const harness = webhookHarness({ verifiedBacs: true, noLocal: true, newAccount });
    const completion = event(resource, action, { billing_request: "BRQ_OLD", payment: "PM_REAL" });
    expect((await harness.run([completion])).statusCode).toBe(200);
    expect(harness.createSub).toHaveBeenCalledOnce(); expect(harness.persistSub).toHaveBeenCalledOnce();
    expect(ddSupportCalls(harness)).toHaveLength(1);
    expect(ddSupportCalls(harness)[0][0]).toMatchObject({ subject: "Direct Debit Mandate Active — Agent ID 8001" });
    expect(harness.order.indexOf("dd-support")).toBeGreaterThan(harness.order.indexOf("sql-subscription"));
    if (newAccount) {
      expect(harness.createAgentUser).toHaveBeenCalledOnce(); expect(harness.welcome).toHaveBeenCalledOnce();
      expect(harness.support.mock.calls.filter(([message]) => message.subject.startsWith("New Agent Joined"))).toHaveLength(1);
      for (const effect of ["join-support", "welcome", "mark-won"])
        expect(harness.order.indexOf(effect)).toBeLessThan(harness.order.indexOf("provider-brq"));
    } else expect(harness.createAgentUser).not.toHaveBeenCalled();
    expect((await harness.run([completion, event("mandates", "active", { mandate: "MD_BACS", billing_request: "BRQ_OLD" })])).statusCode).toBe(200);
    expect(harness.createSub).toHaveBeenCalledOnce(); expect(ddSupportCalls(harness)).toHaveLength(1);
    expect(harness.welcome).toHaveBeenCalledTimes(newAccount ? 1 : 0);
  });

  it("notifies mandate creation using the current exact local user, not a stale pre-reconciliation owner", async () => {
    const harness = webhookHarness({ verifiedBacs: true, stalePreServiceUser: 9999 });
    expect((await harness.run([event("mandates", "created", { mandate: "MD_BACS", billing_request: "BRQ_OLD" })])).statusCode).toBe(200);
    expect(harness.createSub).toHaveBeenCalledOnce(); expect(ddSupportCalls(harness)).toHaveLength(1);
    expect(ddSupportCalls(harness)[0][0].subject).toBe("Direct Debit Mandate Active — Agent ID 8001");
    expect(harness.getLocalById).toHaveBeenCalledTimes(2);
    expect((await harness.run([event("mandates", "active", { mandate: "MD_BACS" })])).statusCode).toBe(200);
    expect(ddSupportCalls(harness)).toHaveLength(1); expect(harness.createSub).toHaveBeenCalledOnce();
  });

  it.each([0, -1, 1.5, Number.NaN])("does not notify mandate creation without a positive verified current local user (%s)", async postServiceUser => {
    const harness = webhookHarness({ verifiedBacs: true, postServiceUser });
    expect((await harness.run([event("mandates", "created", { mandate: "MD_BACS", billing_request: "BRQ_OLD" })])).statusCode).toBe(200);
    expect(harness.createSub).toHaveBeenCalledOnce(); expect(ddSupportCalls(harness)).toHaveLength(0);
  });
  it("does not fall back to a billing-request owner when the post-service exact mandate row is missing", async () => {
    const harness = webhookHarness({ verifiedBacs: true, noPostServiceLocal: true });
    expect((await harness.run([event("mandates", "created", { mandate: "MD_BACS", billing_request: "BRQ_OLD" })])).statusCode).toBe(200);
    expect(harness.createSub).toHaveBeenCalledOnce(); expect(ddSupportCalls(harness)).toHaveLength(0);
  });

  it.each([false, true])("does not notify adoption even when local subscription persistence changes (new account=%s)", async newAccount => {
    const harness = webhookHarness({ verifiedBacs: true, adopted: true, newAccount });
    expect((await harness.run([event("billing_requests", "fulfilled", { billing_request: "BRQ_OLD" })])).statusCode).toBe(200);
    expect(harness.createSub).not.toHaveBeenCalled(); expect(harness.persistSub).toHaveBeenCalledOnce();
    expect(ddSupportCalls(harness)).toHaveLength(0);
  });
  it.each(["submitted", "cancelled"])("does not notify completion when live BACS is %s rather than ready", async mandateStatus => {
    const harness = webhookHarness({ verifiedBacs: true, mandateStatus });
    expect((await harness.run([event("billing_requests", "fulfilled", { billing_request: "BRQ_OLD" })])).statusCode).toBe(200);
    expect(harness.createSub).not.toHaveBeenCalled(); expect(ddSupportCalls(harness)).toHaveLength(0);
  });
  it.each(["provider", "sql", "create"] as const)("preserves new-agent support, welcome and markWon before fallible %s reconciliation without claiming DD ready", async failure => {
    const harness = webhookHarness({ verifiedBacs: true, newAccount: true, failure });
    const response = await harness.run([event("billing_requests", "fulfilled", { billing_request: "BRQ_OLD" })]);
    expect(response.statusCode).toBe(failure === "create" ? 200 : 500);
    expect(harness.createAgentUser).toHaveBeenCalledOnce(); expect(harness.welcome).toHaveBeenCalledOnce();
    expect(harness.markWon).toHaveBeenCalledWith("agent@example.test", 8001, 7001);
    expect(harness.support.mock.calls.filter(([message]) => message.subject.startsWith("New Agent Joined"))).toHaveLength(1);
    for (const effect of ["join-support", "welcome", "mark-won"])
      expect(harness.order.indexOf(effect)).toBeLessThan(harness.order.indexOf("provider-brq"));
    expect(ddSupportCalls(harness)).toHaveLength(0);
  });
  it("catches a verified DD support email error without undoing setup or resending on replay", async () => {
    const harness = webhookHarness({ verifiedBacs: true, supportError: true });
    const completion = event("billing_requests", "fulfilled", { billing_request: "BRQ_OLD" });
    expect((await harness.run([completion])).statusCode).toBe(200);
    expect(harness.persistSub).toHaveBeenCalledOnce(); expect(ddSupportCalls(harness)).toHaveLength(1);
    expect((await harness.run([completion])).statusCode).toBe(200);
    expect(harness.createSub).toHaveBeenCalledOnce(); expect(ddSupportCalls(harness)).toHaveLength(1);
  });

  it.each(["cancelled", "failed", "expired"])("retains verified terminal BACS join history and support for %s", async action => {
    const harness = webhookHarness({ verifiedBacs: true, mandateStatus: action });
    expect((await harness.run([event("mandates", action, { mandate: "MD_BACS", billing_request: "BRQ_OLD" })])).statusCode).toBe(200);
    expect(harness.createSub).not.toHaveBeenCalled(); expect(ddSupportCalls(harness)).toHaveLength(0);
    expect(harness.paymentEvent).toHaveBeenCalledWith(expect.objectContaining({ userId: 8001, mandateId: "MD_BACS", eventType: `mandates_${action}`, status: action }));
    expect(harness.support).toHaveBeenCalledOnce();
    expect(harness.support.mock.calls[0][0].subject).toContain(`DD Mandate ${action.charAt(0).toUpperCase() + action.slice(1)}`);
  });
  const rejectedTerminalMappings: Array<[string, Parameters<typeof webhookHarness>[0], Record<string, string>?]> = [
    ["same-owner duplicate exact MD", { localRows: [{}, { id: 2 }] }],
    ["foreign-owner duplicate exact MD", { localRows: [{}, { id: 2, userId: 9999, billingRequestId: "BRQ_FOREIGN" }] }],
    ["NULL-owner duplicate exact MD", { localRows: [{}, { id: 2, userId: null }] }],
    ["NULL sole MD owner", { localRows: [{ userId: null }] }],
    ["zero sole MD owner", { localRows: [{ userId: 0 }] }],
    ["negative sole MD owner", { localRows: [{ userId: -1 }] }],
    ["fractional sole MD owner", { localRows: [{ userId: 1.5 }] }],
    ["unsafe sole MD owner", { localRows: [{ userId: Number.MAX_SAFE_INTEGER + 1 }] }],
    ["invalid local row ID", { localRows: [{ id: 0 }] }],
    ["conflicting stored MD identity", { localRows: [{ mandateId: "MD_OTHER" }] }],
    ["conflicting local BRQ identity", { localRows: [{ billingRequestId: "BRQ_FOREIGN" }] }],
    ["conflicting event BRQ identity", {}, { mandate: "MD_BACS", billing_request: "BRQ_FOREIGN" }],
    ["same-owner duplicate BRQ", { brqRows: [{}, { id: 2, mandateId: "MD_OTHER" }] }],
    ["foreign-owner duplicate BRQ", { brqRows: [{}, { id: 2, userId: 9999, mandateId: "MD_OTHER" }] }],
    ["NULL-owner duplicate BRQ", { brqRows: [{}, { id: 2, userId: null, mandateId: "MD_OTHER" }] }],
    ["different sole BRQ row", { brqRows: [{ id: 2 }] }],
    ["different sole BRQ owner", { brqRows: [{ userId: 9999 }] }],
    ["different sole BRQ mandate", { brqRows: [{ mandateId: "MD_OTHER" }] }],
    ["missing exact BRQ row", { brqRows: [] }],
    ["same-owner duplicate join session", { sessionRows: [{}, { id: 7002 }] }],
    ["foreign-owner duplicate join session", { sessionRows: [{}, { id: 7002, userId: 9999 }] }],
    ["NULL-owner join session", { sessionRows: [{ userId: null }] }],
    ["foreign-owner join session", { sessionRows: [{ userId: 9999 }] }],
    ["conflicting session BRQ", { sessionRows: [{ billingRequestId: "BRQ_OTHER" }] }],
    ["conflicting session mandate", { sessionRows: [{ mandateId: "MD_OTHER" }] }],
    ["conflicting provider BRQ", { billingRequest: { id: "BRQ_OTHER" } }],
    ["conflicting provider BACS mandate", { billingRequest: { mandate_request: { scheme: "bacs", links: { mandate: "MD_OTHER" } } } }],
    ["conflicting dual BRQ mandate authority", { billingRequest: { links: { customer: "CU_TEST", mandate_request_mandate: "MD_OTHER" } } }],
    ["provider mandate bound to another BRQ", { liveLinks: { billing_request: "BRQ_OTHER" } }],
    ["provider BRQ Faster Payments authority", { billingRequest: { mandate_request: { scheme: "faster_payments", links: { mandate: "MD_BACS" } } } }],
    ["service session ownership review", { serviceSession: { userId: 9999 } }],
    ["service pending without verified mandate", { serviceSession: { joiningFeePaidAt: null } }],
  ];
  for (const action of ["cancelled", "failed", "expired"]) {
    it.each(rejectedTerminalMappings)(`blocks ${action} %s without status, audit, DD support or terminal support`, async (_name, options, links) => {
      const harness = webhookHarness({ verifiedBacs: true, mandateStatus: action, ...options });
      expect((await harness.run([event("mandates", action, links ?? { mandate: "MD_BACS", billing_request: "BRQ_OLD" })])).statusCode).toBe(200);
      expect(harness.updateMandate).not.toHaveBeenCalled(); expect(harness.paymentEvent).not.toHaveBeenCalled();
      expect(ddSupportCalls(harness)).toHaveLength(0); expect(harness.support).not.toHaveBeenCalled();
      expect(harness.createSub).not.toHaveBeenCalled(); expect(harness.persistSub).not.toHaveBeenCalled();
    });
  }
  it.each(["cancelled", "failed", "expired"])("retains sole-owned terminal %s when the event omits BRQ and ignores a stale first-row owner", async action => {
    const harness = webhookHarness({ verifiedBacs: true, mandateStatus: action, stalePreServiceUser: 9999 });
    expect((await harness.run([event("mandates", action, { mandate: "MD_BACS" })])).statusCode).toBe(200);
    expect(harness.updateMandate).toHaveBeenCalledWith(1, { status: action });
    expect(harness.paymentEvent).toHaveBeenCalledWith(expect.objectContaining({ userId: 8001, mandateId: "MD_BACS", status: action }));
    expect(harness.support).toHaveBeenCalledOnce(); expect(ddSupportCalls(harness)).toHaveLength(0);
    expect(harness.ownershipReads.filter(read => read.table === "mandate").length).toBeGreaterThanOrEqual(3);
    expect(harness.ownershipReads.filter(read => read.table === "billing_request").every(read => read.values.includes("BRQ_OLD"))).toBe(true);
  });
  it.each(["linked-only", "matching-dual"])("retains terminal BACS with %s exact BRQ authority", async authority => {
    const harness = webhookHarness({ verifiedBacs: true, mandateStatus: "cancelled", billingRequest: {
      mandate_request: { scheme: "bacs", ...(authority === "matching-dual" ? { links: { mandate: "MD_BACS" } } : {}) },
      links: { customer: "CU_TEST", mandate_request_mandate: "MD_BACS" },
    } });
    expect((await harness.run([event("mandates", "cancelled", { mandate: "MD_BACS", billing_request: "BRQ_OLD" })])).statusCode).toBe(200);
    expect(harness.updateMandate).toHaveBeenCalledWith(1, { status: "cancelled" });
    expect(harness.paymentEvent).toHaveBeenCalledOnce(); expect(harness.support).toHaveBeenCalledOnce();
  });
  it.each(["cancelled", "failed", "expired"])("preserves normal sole-owned manually linked %s terminal effects without a BRQ", async action => {
    const harness = webhookHarness({ mandateStatus: action });
    expect((await harness.run([event("mandates", action, { mandate: "MD_MANUALLY_LINKED" })])).statusCode).toBe(200);
    expect(harness.updateMandate).toHaveBeenCalledWith(1, { status: action });
    expect(harness.paymentEvent).toHaveBeenCalledOnce(); expect(harness.support).toHaveBeenCalledOnce();
    expect(harness.createSub).not.toHaveBeenCalled();
  });
  it.each(["cancelled", "failed", "expired"])("blocks Faster Payments %s from terminal history/support", async action => {
    const harness = webhookHarness({ verifiedBacs: true, scheme: "faster_payments", mandateStatus: action });
    expect((await harness.run([event("mandates", action, { mandate: "MD_BACS", billing_request: "BRQ_OLD" })])).statusCode).toBe(200);
    expect(harness.paymentEvent).not.toHaveBeenCalled(); expect(harness.support).not.toHaveBeenCalled();
    expect(harness.createSub).not.toHaveBeenCalled(); expect(harness.updateMandate).not.toHaveBeenCalled();
  });
  it.each(["cancelled", "failed", "expired"])("does not write stale terminal %s history/support when the current provider status is submitted", async action => {
    const harness = webhookHarness({ verifiedBacs: true, mandateStatus: "submitted" });
    expect((await harness.run([event("mandates", action, { mandate: "MD_BACS", billing_request: "BRQ_OLD" })])).statusCode).toBe(200);
    expect(harness.paymentEvent).not.toHaveBeenCalled(); expect(harness.support).not.toHaveBeenCalled();
    expect(harness.createSub).not.toHaveBeenCalled();
    expect(harness.updateMandate).toHaveBeenCalledWith(1, expect.objectContaining({ status: "submitted" }));
  });
});
