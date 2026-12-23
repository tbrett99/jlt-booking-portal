import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { router } from "./_core/trpc";
import type { TrpcContext } from "./_core/context";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";

const io = vi.hoisted(() => ({
  getDb: vi.fn(), pool: vi.fn(), drizzle: vi.fn(), session: vi.fn(), mail: vi.fn(),
  billing: vi.fn(), mandate: vi.fn(), subscription: vi.fn(), list: vi.fn(), create: vi.fn(), bank: vi.fn(),
  network: vi.fn(() => { throw new Error("Real network forbidden in CRM onboarding caller tests"); }),
}));
vi.mock("./db", () => ({ getDb: io.getDb, getRawDbPool: io.pool, getAllUsers: vi.fn(), getUserByEmail: vi.fn(), createInAppNotification: vi.fn() }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: io.drizzle }));
vi.mock("./gocardless", () => ({ getBillingRequest: io.billing, getMandate: io.mandate, getCustomerBankAccount: io.bank, getSubscription: io.subscription, listSubscriptionsForCustomer: io.list, createSubscription: io.create }));
vi.mock("./_core/sdk", () => ({ sdk: { verifySession: io.session } }));
vi.mock("./email", () => ({ sendDirectEmail: io.mail, sendSupportEmail: io.mail }));
// Pure external-service stubs: no native storage, credentials or unrelated workers.
vi.mock("./storage", () => ({ storagePut: vi.fn(() => { throw new Error("Storage not allowed"); }), storagePutEncrypted: vi.fn() }));
vi.mock("./resend-email", () => ({}));
vi.mock("./academy-router", () => ({ enrolAgentInAcceleratorJourneys: vi.fn(), grantAcademyAccess: vi.fn() }));

// Router, middleware, merge guards, profile DB helper, financial service and status
// getter are all real. Nesting preserves the production middleware procedure path.
import { crmRouter } from "./crm-router";
const api = router({ crm: crmRouter });
const dialect = new MySqlDialect();
type Row = Record<string, any>;
let tables: Record<string, Row[]>;
let reads: Array<{ table: string; sql: string; params: unknown[] }>;
let writes: Array<{ table: string; values: Row }>;
let merged: Array<{ sourceUserId: number; primaryUserId: number }>;
let db: any;
const table = (name: string) => tables[name] ?? [];
const profile = () => table("agent_crm_profiles")[0];
const persistedUser = () => table("users")[0];
const savedSubscription = () => table("gc_subscriptions")[0];
function externalDatabase() {
  const database: any = {
    async execute(statement: any) {
      const compiled = dialect.sqlToQuery(statement);
      const sql = compiled.sql.replace(/\s+/g, " ").trim();
      if (sql !== "SELECT datasetId, mode, ownerUserId, stateVersion, OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) AS stateBytes, CASE WHEN OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) <= ? THEN state ELSE NULL END AS state FROM management_hq_datasets WHERE datasetId = ? LIMIT 2" ||
        compiled.params.length !== 2 || compiled.params[0] !== 512 * 1024 || compiled.params[1] !== "membership-fee-registry-v1:current") {
        throw new Error(`Unexpected external database SQL: ${sql}`);
      }
      reads.push({ table: "management_hq_datasets", ...compiled });
      // No fee publication exists for this original signup; the real registry selects unchanged historical fees without writes.
      return [[], []];
    },
    select(projection?: Row) {
      let name = ""; let condition: any;
      const chain: any = {
        from(target: any) { name = getTableName(target); return chain; },
        where(value: any) { condition = value; return chain; },
        orderBy() { return chain; }, limit() { return chain; }, for() { return chain; },
        then(resolve: any, reject: any) {
          try {
            const compiled = condition ? dialect.sqlToQuery(condition) : { sql: "", params: [] };
            reads.push({ table: name, ...compiled });
            let rows = table(name).map(row => ({ ...row }));
            // Synthetic store has one own-agent record and no unrelated users.
            // Honour simple exact-user lookups instead of blessing a foreign ID.
            if (/^`(?:users|agent_crm_profiles|gc_mandates|gc_subscriptions)`\.`(?:id|userId)` = \?$/.test(compiled.sql)) {
              const key = name === "users" ? "id" : "userId";
              rows = rows.filter(row => row[key] === compiled.params[0]);
            }
            if (projection) rows = rows.map(row => Object.fromEntries(Object.keys(projection).map(key => [key, row[key]])));
            return Promise.resolve(rows).then(resolve, reject);
          } catch (error) { return Promise.reject(error).then(resolve, reject); }
        },
      };
      return chain;
    },
    update(target: any) {
      const name = getTableName(target);
      return { set(values: Row) { return { async where(condition: any) {
        const compiled = dialect.sqlToQuery(condition);
        writes.push({ table: name, values: { ...values } });
        const id = compiled.params.find(value => typeof value === "number");
        const key = name === "users" || name === "join_sessions" || name === "gc_mandates" ? "id" : "userId";
        table(name).filter(row => row[key] === id).forEach(row => Object.assign(row, values));
        return [{ affectedRows: 1 }];
      } }; } };
    },
    insert(target: any) {
      const name = getTableName(target);
      return { async values(values: Row) {
        writes.push({ table: name, values: { ...values } });
        tables[name] ??= []; tables[name].push({ id: 100 + tables[name].length, ...values });
        return [{ insertId: 100 }];
      } };
    },
    transaction: async (work: (tx: any) => Promise<unknown>) => work(database),
  };
  return database;
}
function caller(patch: Row = {}, anonymous = false) {
  return api.createCaller({
    user: anonymous ? null : { ...persistedUser(), ...patch },
    req: { headers: { cookie: "synthetic-session=test" } },
    res: { setHeader: vi.fn() },
  } as TrpcContext).crm.agentCrm;
}
function liveSubscription(patch: Row = {}) {
  return { id: "SB-test", status: "active", amount: 8700, currency: "GBP", interval_unit: "monthly", interval: 1,
    start_date: "2027-01-15", day_of_month: 15, links: { mandate: "MD-test", customer: "CU-test" }, ...patch };
}
function currentLocalSubscription() {
  tables.gc_subscriptions = [{ id: 3, userId: 21, mandateId: "MD-test", subscriptionId: "SB-test", status: "active" }];
}
function noProfileWrites() { expect(writes).toEqual([]); expect(io.create).not.toHaveBeenCalled(); expect(io.mail).not.toHaveBeenCalled(); }

beforeEach(() => {
  vi.clearAllMocks(); reads = []; writes = []; merged = [];
  vi.stubGlobal("fetch", io.network);
  tables = {
    users: [{ id: 21, name: "Synthetic Agent", role: "agent", email: "agent@example.test", isActive: true, portalStatus: "onboarding", mustChangePassword: false }],
    agent_crm_profiles: [{ id: 2, userId: 21, membershipTier: "business_class", agentStatus: "active", paymentExempt: false, preferredPaymentDay: 15, personalEmail: "old@example.test", emergencyContactName: "Preserved Contact" }],
    join_sessions: [{ id: 4, userId: 21, billingRequestId: "BR-test", membershipTier: "business_class", membershipType: "solo", mandateId: "MD-test", createdAt: new Date("2026-11-01T11:00:00Z"), joiningFeePaidAt: new Date("2026-11-01T12:00:00Z"), joiningFeeManualReceipt: null }],
    gc_mandates: [{ id: 5, userId: 21, billingRequestId: "BR-test", mandateId: "MD-test", status: "active", preferredPaymentDay: 15 }],
    gc_subscriptions: [], business_staff_memberships: [],
  };
  db = externalDatabase(); io.getDb.mockResolvedValue(db); io.drizzle.mockReturnValue(db); io.session.mockResolvedValue(null); io.mail.mockResolvedValue({ success: true });
  io.pool.mockResolvedValue({
    execute: vi.fn(async () => [merged]),
    getConnection: vi.fn(async () => ({ query: vi.fn(async (sql: string) => [[sql.includes("GET_LOCK") ? { acquired: 1 } : { released: 1 }]]), release: vi.fn(), destroy: vi.fn() })),
  });
  io.billing.mockResolvedValue({ id: "BR-test", status: "fulfilled", mandate_request: { scheme: "bacs", links: { mandate: "MD-test" } }, links: { customer: "CU-test" } });
  io.mandate.mockResolvedValue({ id: "MD-test", scheme: "bacs", status: "active", next_possible_charge_date: "2026-12-20", links: { customer: "CU-test", billing_request: "BR-test" } });
  io.bank.mockRejectedValue(new Error("Unexpected bank read"));
  io.list.mockResolvedValue([]); io.subscription.mockResolvedValue(liveSubscription());
  io.create.mockImplementation(async (input: Row) => liveSubscription({ start_date: input.startDate, day_of_month: input.dayOfMonth }));
});
afterEach(() => { expect(io.network).not.toHaveBeenCalled(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("actual nested CRM onboarding caller — synthetic external I/O only", () => {
  it.each(["pending", "review", "ready", "exempt"])("propagates %s reconciliation and preserves profile save success", async expected => {
    if (expected === "pending") io.mandate.mockResolvedValue({ id: "MD-test", scheme: "bacs", status: "submitted", links: { customer: "CU-test", billing_request: "BR-test" } });
    if (expected === "review") profile().membershipTier = "unknown";
    if (expected === "exempt") profile().paymentExempt = true;
    const result = await caller().saveOnboardingProfile({ name: "Saved Agent", preferredPaymentDay: 28, personalEmail: "saved@example.test" });
    expect(result, result.directDebitSetup.reason).toMatchObject({ success: true, directDebitSetup: { status: expected, reason: expect.any(String) } });
    if (expected === "ready") expect(result.directDebitSetup.subscriptionId).toBe("SB-test");
    expect(persistedUser().name).toBe("Saved Agent"); expect(profile().personalEmail).toBe("saved@example.test");
    expect(profile().preferredPaymentDay).toBe(28); expect(profile().emergencyContactName).toBe("Preserved Contact");
    if (expected !== "ready") expect(io.create).not.toHaveBeenCalled();
  });

  it("completes exempt no-application setup without provider calls or falsely incomplete support copy", async () => {
    profile().paymentExempt = true;
    tables.join_sessions = [];
    tables.gc_mandates = [];
    const result = await caller().saveOnboardingProfile({ name: "Exempt Agent", jltEmailPreference: "exempt@thejltgroup.co.uk", notifyOnComplete: true });
    expect(result).toMatchObject({ success: true, directDebitSetup: { status: "exempt" } });
    expect(io.mail.mock.calls[0][0].subject).toContain("Agent Onboarding Complete");
    expect(io.mail.mock.calls[0][0].html).toContain("payment exemption recorded");
    for (const provider of [io.billing, io.mandate, io.subscription, io.list, io.create]) expect(provider).not.toHaveBeenCalled();
    expect(reads.some(read => read.table === "join_sessions")).toBe(false);
  });

  it("preserves the existing joining-fee receipt timestamp while updating payment readiness", async () => {
    const receipt = new Date("2026-11-01T12:00:01Z");
    table("gc_mandates")[0].joiningFeePaidAt = receipt;
    io.mandate.mockResolvedValue({ id: "MD-test", scheme: "bacs", status: "submitted", links: { customer: "CU-test", billing_request: "BR-test" } });
    const result = await caller().saveOnboardingProfile({ name: "Saved Agent", preferredPaymentDay: 28 });
    expect(result.directDebitSetup.status).toBe("pending");
    expect(table("gc_mandates")[0].joiningFeePaidAt).toEqual(receipt);
    expect(writes.find(write => write.table === "gc_mandates")?.values.joiningFeePaidAt).toEqual(receipt);
    expect(table("join_sessions")[0].joiningFeePaidAt).toEqual(new Date("2026-11-01T12:00:00Z"));
    expect(io.create).not.toHaveBeenCalled();
  });

  it("refuses a mandate owner change before persistence without creating a subscription or reclaiming ownership", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    io.billing.mockImplementation(async () => {
      table("gc_mandates")[0].userId = 22;
      return { id: "BR-test", status: "fulfilled", mandate_request: { scheme: "bacs", links: { mandate: "MD-test" } }, links: { customer: "CU-test" } };
    });
    const result = await caller().saveOnboardingProfile({ name: "Saved Agent", preferredPaymentDay: 28 });
    expect(result).toMatchObject({ success: true, directDebitSetup: { status: "review" } });
    expect(table("gc_mandates")[0].userId).toBe(22);
    expect(writes.some(write => ["gc_mandates", "gc_subscriptions", "join_sessions"].includes(write.table))).toBe(false);
    expect(io.create).not.toHaveBeenCalled();
  });

  it("swallows provider failure honestly as review without losing successfully persisted details", async () => {
    io.billing.mockRejectedValue(new Error("Synthetic provider unavailable")); vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await caller().saveOnboardingProfile({ name: "Saved Agent", preferredPaymentDay: 28, personalEmail: "saved@example.test" });
    expect(result).toMatchObject({ success: true, directDebitSetup: { status: "review", reason: expect.stringContaining("details were saved") } });
    expect(profile().preferredPaymentDay).toBe(28); expect(profile().personalEmail).toBe("saved@example.test");
    expect(profile().emergencyContactName).toBe("Preserved Contact"); expect(io.create).not.toHaveBeenCalled();
  });

  it.each(["pending", "review"])("support notification is incomplete, not falsely complete, for %s", async status => {
    if (status === "pending") io.mandate.mockResolvedValue({ id: "MD-test", scheme: "bacs", status: "submitted", links: { customer: "CU-test", billing_request: "BR-test" } });
    else profile().membershipTier = "unknown";
    const result = await caller().saveOnboardingProfile({ name: "Saved Agent", jltEmailPreference: "saved.agent@thejltgroup.co.uk", notifyOnComplete: true });
    expect(result.directDebitSetup.status).toBe(status); expect(profile().jltEmailPreference).toBe("saved.agent@thejltgroup.co.uk");
    expect(io.mail).toHaveBeenCalledOnce(); const mail = io.mail.mock.calls[0][0];
    expect(mail.subject).toContain("Direct Debit setup incomplete"); expect(mail.subject).not.toContain("Agent Onboarding Complete");
    expect(mail.html).toContain("not confirmed"); expect(mail.html).not.toContain("verified subscription recorded"); expect(io.create).not.toHaveBeenCalled();
  });

  it("saving a day then the final email reconciles the existing saved day without a second subscription payment", async () => {
    const first = await caller().saveOnboardingProfile({ name: "Saved Agent", preferredPaymentDay: 28 });
    expect(first.directDebitSetup.status).toBe("ready"); expect(io.create).toHaveBeenCalledOnce();
    expect(io.create.mock.calls[0][0].dayOfMonth).toBe(28);
    const sub = liveSubscription({ start_date: savedSubscription().startDate, day_of_month: 28 });
    io.list.mockResolvedValue([sub]); io.subscription.mockResolvedValue(sub);
    const second = await caller().saveOnboardingProfile({ name: "Saved Agent", jltEmailPreference: "saved.agent@thejltgroup.co.uk", notifyOnComplete: true });
    expect(second).toMatchObject({ success: true, directDebitSetup: { status: "ready", subscriptionId: "SB-test" } });
    expect(profile().preferredPaymentDay).toBe(28); expect(io.create).toHaveBeenCalledOnce();
    expect(io.billing).toHaveBeenCalledTimes(2); expect(io.mail.mock.calls[0][0].subject).toContain("Agent Onboarding Complete");
  });

  it("profile-only saves call no financial provider or reconciliation store", async () => {
    const result = await caller().saveOnboardingProfile({ name: "Saved Agent", personalEmail: "saved@example.test", notifyOnComplete: false });
    expect(result.success).toBe(true); expect(profile().personalEmail).toBe("saved@example.test");
    for (const spy of [io.billing, io.mandate, io.subscription, io.list, io.create]) expect(spy).not.toHaveBeenCalled();
    expect(reads.some(read => read.table === "join_sessions")).toBe(false);
    expect(writes.every(write => ["users", "agent_crm_profiles"].includes(write.table))).toBe(true);
  });

  it("own protected status ignores supplied userId and uses only ctx identity without writes", async () => {
    currentLocalSubscription(); io.subscription.mockResolvedValue(liveSubscription({ interval_unit: "monthly" }));
    const result = await (caller().getMyOnboardingDirectDebitStatus as any)({ userId: 999 });
    expect(result).toMatchObject({ userId: 21, status: "ready" }); expect(io.mandate).toHaveBeenCalledWith("MD-test"); expect(io.subscription).toHaveBeenCalledWith("SB-test");
    expect(reads.filter(read => ["agent_crm_profiles", "gc_subscriptions", "gc_mandates"].includes(read.table)).some(read => read.params.includes(21))).toBe(true);
    expect(reads.some(read => read.params.includes(999))).toBe(false); expect(io.billing).not.toHaveBeenCalled(); noProfileWrites();
  });

  it.each(["query", "mutation"])("rejects unauthorized %s through the real protected middleware", async type => {
    const agent = caller({}, true);
    await expect(type === "query" ? agent.getMyOnboardingDirectDebitStatus() : agent.saveOnboardingProfile({ name: "Nobody", preferredPaymentDay: 28 })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    noProfileWrites(); expect(io.billing).not.toHaveBeenCalled();
  });

  it.each(["query", "mutation"])("rejects merged archived identity for %s before profile/financial effects", async type => {
    merged = [{ sourceUserId: 21, primaryUserId: 22 }]; const agent = caller();
    await expect(type === "query" ? agent.getMyOnboardingDirectDebitStatus() : agent.saveOnboardingProfile({ name: "Archived", preferredPaymentDay: 28 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    noProfileWrites(); expect(io.billing).not.toHaveBeenCalled();
  });

  it.each(["query", "mutation"])("keeps the existing read-only %s boundary", async type => {
    const agent = caller({ email: READ_ONLY_PORTAL_EMAIL });
    await expect(type === "query" ? agent.getMyOnboardingDirectDebitStatus() : agent.saveOnboardingProfile({ name: "Readonly", preferredPaymentDay: 28 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    noProfileWrites(); expect(io.billing).not.toHaveBeenCalled();
  });

  it.each([{ impersonatedBy: 99 }, { supportImpersonation: { actorId: 99 } }])("signed impersonation blocks financial profile mutation despite ordinary ctx", async session => {
    io.session.mockResolvedValue(session);
    await expect(caller().saveOnboardingProfile({ name: "Impersonated", preferredPaymentDay: 28 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    noProfileWrites(); expect(io.billing).not.toHaveBeenCalled();
  });

  it("existing protected status read may be inspected during impersonation but makes no financial write", async () => {
    io.session.mockResolvedValue({ impersonatedBy: 99 }); profile().paymentExempt = true;
    const result = await caller().getMyOnboardingDirectDebitStatus();
    expect(result).toMatchObject({ userId: 21, status: "exempt" }); noProfileWrites(); expect(io.billing).not.toHaveBeenCalled();
  });

  it.each(["query", "mutation"])("real business staff boundary blocks owner onboarding %s", async type => {
    tables.business_staff_memberships = [{ id: 77, ownerUserId: 22, staffUserId: 21, status: "revoked", permissions: {}, orbitRequested: false, revision: 1 }];
    const agent = caller();
    await expect(type === "query" ? agent.getMyOnboardingDirectDebitStatus() : agent.saveOnboardingProfile({ name: "Business employee", preferredPaymentDay: 28 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    noProfileWrites(); expect(io.billing).not.toHaveBeenCalled();
  });

  it("live provider read failure does not turn saved active status into ready or create a subscription", async () => {
    currentLocalSubscription(); io.mandate.mockRejectedValue(new Error("Synthetic GET unavailable"));
    const result = await caller().getMyOnboardingDirectDebitStatus();
    expect(result).toMatchObject({ userId: 21, status: "review", complete: false });
    expect(result.reason).toContain("unavailable"); noProfileWrites(); expect(io.billing).not.toHaveBeenCalled();
  });

  it("a final exempt profile save notifies support honestly without charging a secondary member", async () => {
    profile().paymentExempt = true;
    const result = await caller().saveOnboardingProfile({ name: "Exempt Agent", jltEmailPreference: "exempt.agent@thejltgroup.co.uk", notifyOnComplete: true });
    expect(result).toMatchObject({ success: true, directDebitSetup: { status: "exempt" } });
    expect(io.mail.mock.calls[0][0].subject).toContain("Agent Onboarding Complete");
    expect(io.mail.mock.calls[0][0].html).toContain("payment exemption recorded");
    expect(io.create).not.toHaveBeenCalled(); expect(io.billing).not.toHaveBeenCalled();
  });
});
