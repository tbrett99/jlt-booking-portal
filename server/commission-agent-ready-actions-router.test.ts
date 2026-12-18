import { readFileSync } from "node:fs";
import ts from "typescript";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Only external persistence/provider boundaries are replaced. appRouter,
// protectedProcedure/read-only/business-staff middleware, input validation,
// progress/outstanding-action guards and ALL agent-ready domain helpers are real.
vi.mock("./db");
vi.mock("./email");
vi.mock("./orbit-sync");
vi.mock("./gocardless");
import * as database from "./db";
import * as email from "./email";
import * as orbit from "./orbit-sync";
import * as payments from "./gocardless";
import * as actions from "./commission-agent-ready-actions";
import { appRouter } from "./routers";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";

const admin = { id: 41, name: "Synthetic Acting Admin", email: "admin@example.test", role: "admin",
  isActive: true, portalStatus: "active", mustChangePassword: false };
const owner = { id: 21, name: "Synthetic Booked Owner", email: "owner@example.test", role: "agent",
  isActive: true, portalStatus: "active", mustChangePassword: false };
const booking = () => ({ id: 501, agentId: owner.id, clientName: "Synthetic Saved Client", currentStage: "Commission Claimable",
  departureDate: "2026-12-10", finalSupplierPaymentDate: "2026-12-09", expectedCommission: "399.25",
  commissionVat: "79.85", commissionPreAuthorised: false, ptsRef: "PTS-00501", topdogRef: "TD-501", crmRef: "ORBIT-501" });
const topUp = (patch: Record<string, unknown> = {}) => ({ bookingId: 501, expectedAgentId: owner.id,
  agentReadyUnclaimedOnly: true as const, amountPence: 1234, note: "Synthetic PTS shortfall", ...patch });
const claimInput = (patch: Record<string, unknown> = {}) => ({ bookingId: 501, expectedAgentId: owner.id,
  vatAmount: 79.85, bookingCompleteConfirmed: true as const, hasKeyTransferSupplier: true,
  confirmOutstandingActions: true as const, ...patch });
const context = (user: any = admin) => ({ user, req: { headers: {}, protocol: "https" }, res: {} }) as any;
const caller = (user: any = admin) => appRouter.createCaller(context(user)).commissionDue;
const agentCaller = (user: any = owner) => appRouter.createCaller(context(user)).commissionClaims;
const agentClaimInput = (patch: Record<string, unknown> = {}) => ({ bookingId: 501, bookingType: "cruise" as const,
  grossAmount: 777.25, bookingCompleteConfirmed: true, hasKeyTransferSupplier: true, ...patch });

type Tables = Record<string, any[]>;
type Read = { table: string; params: unknown[]; locked: boolean; transactional: boolean };
type Write = { table: string; values: Record<string, any>; transactional: boolean };
let tables: Tables;
let events: string[];
let reads: Read[];
let writes: Write[];
let people: any[];
let freshBooking: any;
let transaction: ReturnType<typeof vi.fn>;
let topUpHelper: ReturnType<typeof vi.spyOn>;
let claimHelper: ReturnType<typeof vi.spyOn>;
let beforeTransaction: (() => void | Promise<void>) | undefined;
const network = vi.fn(() => { throw new Error("Network forbidden in agent-ready router tests"); });
const dialect = new MySqlDialect();

/** Execute the existing stage/history implementation unchanged, without loading
 * any backend/bootstrap. Its own getBookingById reads the supplied transaction
 * or honestly falls back to getDb for the ordinary resolver continuation. */
async function realStageHelper() {
  const { eq } = await import("drizzle-orm");
  const schema = await import("../drizzle/schema");
  const source = ts.createSourceFile("db.ts", readFileSync(new URL("./db.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
  const code = ["getBookingById", "updateBookingStage"].map(name => {
    const declaration = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
    if (!declaration) throw new Error(`Missing real helper ${name}`);
    return declaration.getText(source);
  }).join("\n");
  const output = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const exports: Record<string, any> = {};
  new Function("exports", "getDb", "eq", "bookings", "pipelineHistory", output)(
    exports, database.getDb, eq, schema.bookings, schema.pipelineHistory,
  );
  return exports.updateBookingStage;
}

/** A small SQL-boundary double, not a replacement for domain behavior. A copy
 * is committed only when the actual helper's transaction callback succeeds.
 * Row locks, table reads/writes and ordering remain observable. There is no
 * pool, driver, backend bootstrap or real database/provider connection. */
function fakeDatabase(getTables: () => Tables, transactional = false): any {
  return {
    select: (fields?: Record<string, any>) => {
      let table = "";
      let params: unknown[] = [];
      let locked = false;
      const query: any = {
        from: (value: any) => { table = getTableName(value); return query; },
        where: (value: any) => { params = dialect.sqlToQuery(value).params; return query; },
        limit: () => query,
        for: (value: string) => { locked = value === "update"; return query; },
        then: (resolve: any, reject: any) => {
          reads.push({ table, params, locked, transactional });
          events.push(`${transactional ? "tx:" : "read:"}${table}${locked ? ":lock" : ""}`);
          const rows = structuredClone(getTables()[table] ?? []);
          return Promise.resolve(fields ? rows.map(row => Object.fromEntries(Object.entries(fields)
            .map(([key, column]) => [key, row[column.name]]))) : rows).then(resolve, reject);
        },
      };
      return query;
    },
    insert: (table: any) => ({ values: async (values: Record<string, any>) => {
      const name = getTableName(table);
      writes.push({ table: name, values: structuredClone(values), transactional }); events.push(`insert:${name}`);
      const row = { id: 901, ...structuredClone(values) };
      (getTables()[name] ??= []).push(row);
      return [{ insertId: row.id }];
    } }),
    update: (table: any) => ({ set: (values: Record<string, any>) => ({ where: async () => {
      const name = getTableName(table);
      writes.push({ table: name, values: structuredClone(values), transactional }); events.push(`update:${name}`);
      for (const row of getTables()[name] ?? []) Object.assign(row, structuredClone(values));
      return [{ affectedRows: (getTables()[name] ?? []).length }];
    } }) }),
    transaction: (...args: unknown[]) => transaction(...args),
  };
}
function noSideEffects() {
  expect(transaction).not.toHaveBeenCalled(); expect(writes).toEqual([]);
  expect(database.createNote).not.toHaveBeenCalled(); expect(database.createInAppNotification).not.toHaveBeenCalled();
  expect(email.sendDirectEmail).not.toHaveBeenCalled(); expect(orbit.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  expect(topUpHelper).not.toHaveBeenCalled(); expect(claimHelper).not.toHaveBeenCalled();
}
function noPayments() {
  expect(database.markCommissionPaid).not.toHaveBeenCalled();
  expect(database.recordHistoricalCommissionPaid).not.toHaveBeenCalled();
  for (const value of Object.values(payments)) if (vi.isMockFunction(value)) expect(value).not.toHaveBeenCalled();
  expect(writes.some(write => ["remittance_lines", "remittances", "payments", "payment_events"].includes(write.table))).toBe(false);
  for (const write of writes.filter(write => write.table === "commission_claims")) {
    expect(write.values.status).not.toBe("paid"); expect(write.values.status).not.toBe("awaiting_payment");
    for (const key of ["paidAt", "paidById", "paidByName", "remittanceId", "agentPaymentReceivedAt"]) expect(write.values).not.toHaveProperty(key);
  }
}
async function settleOrbit() { await vi.waitFor(() => expect(orbit.pushClaimStatusToOrbit).toHaveBeenCalledOnce()); }

beforeEach(async () => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-18T12:00:00.000Z"));
  vi.stubGlobal("fetch", network);
  events = []; reads = []; writes = []; people = [{ ...owner }, { ...admin }]; freshBooking = booking(); beforeTransaction = undefined;
  tables = { bookings: [booking()], commission_claims: [], users: [{ ...admin }], notes: [], pipeline_history: [],
    remittance_lines: [], orbit_financial_sync_events: [], agent_crm_profiles: [{ userId: owner.id, inContract: false }],
    refunds: [], amendments: [], reimbursement_items: [], business_staff_memberships: [] };
  transaction = vi.fn(async (work: (tx: any) => Promise<unknown>) => {
    await beforeTransaction?.(); events.push("transaction:start");
    const draft = structuredClone(tables);
    try { const result = await work(fakeDatabase(() => draft, true)); tables = draft; events.push("transaction:commit"); return result; }
    catch (error) { events.push("transaction:rollback"); throw error; }
  });
  vi.mocked(database.getDb).mockResolvedValue(fakeDatabase(() => tables));
  vi.mocked(database.getRawDbPool).mockRejectedValue(new Error("Raw DB forbidden"));
  vi.mocked(database.getBookingById).mockImplementation(async () => structuredClone(freshBooking));
  vi.mocked(database.getAllUsers).mockImplementation(async () => structuredClone(people));
  vi.mocked(database.getAllCommissionClaims).mockImplementation(async () => structuredClone(tables.commission_claims));
  vi.mocked(database.createCommissionClaim).mockImplementation(async (bookingId, agentId, bookingType) => {
    tables.commission_claims.push({ id: 801, bookingId, agentId, bookingType, status: "processing" });
    return undefined as any;
  });
  vi.mocked(database.updateBookingStage).mockImplementation(await realStageHelper());
  vi.mocked(database.updateBookingAdminFields).mockImplementation(async (id, values) => {
    const { bookings } = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    await fakeDatabase(() => tables).update(bookings).set(values).where(eq(bookings.id, id));
    return structuredClone(tables.bookings[0]);
  });
  vi.mocked(database.createNote).mockImplementation(async () => { events.push("notification:note"); return undefined as any; });
  vi.mocked(database.createInAppNotification).mockImplementation(async () => { events.push("notification:in-app"); return undefined as any; });
  vi.mocked(email.sendDirectEmail).mockImplementation(async () => { events.push("notification:email"); return { success: true } as any; });
  vi.mocked(orbit.pushClaimStatusToOrbit).mockImplementation(async () => { events.push("orbit:status"); return undefined as any; });
  topUpHelper = vi.spyOn(actions, "createAgentReadyTopUp");
  claimHelper = vi.spyOn(actions, "createAgentReadyAdminClaim");
});
afterEach(() => {
  noPayments(); expect(network).not.toHaveBeenCalled(); expect(database.getRawDbPool).not.toHaveBeenCalled();
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("actual appRouter commissionDue agent-ready actions", () => {
  it("registers the existing top-up mutation and the exact new admin processing mutation", () => {
    expect(appRouter._def.procedures["commissionDue.requestTopUp"]._def.type).toBe("mutation");
    expect(appRouter._def.procedures["commissionDue.adminClaimAgentReady"]._def.type).toBe("mutation");
    noSideEffects();
  });

  it("projects agentPortalStatus only from each saved user's portalStatus and preserves the full query, including inactive and missing owners", async () => {
    const rows = Array.from({ length: 31 }, (_, index) => ({ ...booking(), id: 501 + index, agentId: index === 30 ? 999 : 21 + index % 3 }));
    people = [
      { ...owner, portalStatus: "active", isActive: false, agentStatus: "suspended" },
      { ...owner, id: 22, portalStatus: "suspended", agentStatus: "active" },
      { ...owner, id: 23, portalStatus: "cancelled", agentStatus: "active" },
    ];
    vi.mocked(database.getAgentReadyUnclaimedBookings).mockResolvedValue(rows as any);
    const result = await caller().agentReadyUnclaimed();
    expect(result).toHaveLength(31);
    expect(database.getAgentReadyUnclaimedBookings).toHaveBeenCalledWith();
    for (const row of result) {
      expect(row.agentPortalStatus).toBe(row.agentId === 21 ? "active" : row.agentId === 22 ? "suspended" : row.agentId === 23 ? "cancelled" : null);
      expect(row.agentCanReceiveReminder).toBe(false);
    }
    expect(result.map(row => row.id)).toEqual(rows.map(row => row.id)); noSideEffects();
  });

  it.each(["admin", "super_admin"])("allows authenticated %s to top up using the real locked helper and booked owner, with post-commit notifications", async role => {
    expect(await caller({ ...admin, role }).requestTopUp(topUp() as any)).toEqual({ success: true });
    expect(topUpHelper).toHaveBeenCalledWith({ bookingId: 501, expectedAgentId: 21, actorId: 41, amountPence: 1234, note: "Synthetic PTS shortfall" });
    expect(claimHelper).not.toHaveBeenCalled(); expect(transaction).toHaveBeenCalledOnce();
    expect(database.getAllCommissionClaims).not.toHaveBeenCalled(); expect(database.createCommissionClaim).not.toHaveBeenCalled();
    expect(tables.commission_claims).toEqual([expect.objectContaining({ id: 901, bookingId: 501, agentId: 21,
      status: "top_up_required", vatAmount: "79.85", topUpAmountPence: 1234, topUpRequestedById: 41 })]);
    expect(tables.bookings[0]).toEqual(booking()); expect(database.updateBookingStage).not.toHaveBeenCalled();
    expect(writes.filter(write => write.table === "commission_claims" && !write.transactional).map(write => Object.keys(write.values))).toEqual([["topUpNotifiedAt"]]);
    expect(database.createNote).toHaveBeenCalledWith(expect.objectContaining({ bookingId: 501, authorId: 41, isInternal: false, content: expect.stringContaining("£12.34") }));
    expect(database.createInAppNotification).toHaveBeenCalledWith(expect.objectContaining({ userId: 21, bookingId: 501, linkUrl: "/my-files-in-minus" }));
    expect(email.sendDirectEmail).toHaveBeenCalledWith(expect.objectContaining({ toEmail: owner.email, userId: 21,
      triggerKey: "commission_top_up_initial", subject: expect.stringContaining("ORBIT-501"), html: expect.stringContaining("£12.34") }));
    for (const event of ["notification:note", "notification:in-app", "notification:email"]) expect(events.indexOf(event)).toBeGreaterThan(events.indexOf("transaction:commit"));
    expect(orbit.pushClaimStatusToOrbit).not.toHaveBeenCalled();
    expect(reads.find(read => read.table === "bookings" && read.transactional)).toMatchObject({ params: [501], locked: true });
  });

  it.each(["admin", "super_admin"])("allows authenticated %s admin claim, runs actual existing guards, passes context actor and syncs Orbit only after commit", async role => {
    const ctx = context({ ...admin, role }); const snapshot = structuredClone(ctx.user);
    const result = await appRouter.createCaller(ctx).commissionDue.adminClaimAgentReady(claimInput());
    await settleOrbit();
    expect(claimHelper).toHaveBeenCalledWith({ bookingId: 501, expectedAgentId: 21, actorId: 41, vatAmount: 79.85,
      hasKeyTransferSupplier: true, bookingCompleteConfirmed: true });
    expect(topUpHelper).not.toHaveBeenCalled();
    expect(result).toMatchObject({ agentId: 21, bookingId: 501, status: "processing", grossAmount: "399.25", vatAmount: "79.85", bookingCompleteConfirmed: true, hasKeyTransferSupplier: true });
    expect(result.agentId).not.toBe(admin.id); expect(ctx.user).toEqual(snapshot);
    expect(reads.find(read => read.table === "agent_crm_profiles")).toMatchObject({ params: [21], transactional: false });
    for (const name of ["refunds", "amendments", "reimbursement_items"]) {
      const read = reads.find(read => read.table === name)!; expect(read).toBeTruthy(); expect(read.params).toContain(501);
      expect(events.findIndex(event => event === `read:${name}`)).toBeLessThan(events.indexOf("transaction:start"));
    }
    expect(database.updateBookingStage).toHaveBeenCalledWith(501, "Commission Claimed", 41, expect.anything());
    expect(tables.bookings[0]).toMatchObject({ agentId: 21, commissionVat: "79.85", currentStage: "Commission Claimed", finalSupplierPaymentDate: "2026-12-09" });
    expect(tables.notes[0]).toMatchObject({ bookingId: 501, authorId: 41, content: expect.stringContaining("on behalf of the booked agent (#21)") });
    expect(orbit.pushClaimStatusToOrbit).toHaveBeenCalledWith(501);
    expect(events.indexOf("orbit:status")).toBeGreaterThan(events.indexOf("transaction:commit"));
    expect(email.sendDirectEmail).not.toHaveBeenCalled(); expect(database.createInAppNotification).not.toHaveBeenCalled();
  });

  it.each([
    { name: "null preflight and locked null with blank/null VAT", preflight: null, locked: null, vatAmount: null, grossAmount: null },
    { name: "null preflight and locked null with explicit zero VAT", preflight: null, locked: null, vatAmount: 0, grossAmount: null },
    { name: "valid preflight changed to locked null", preflight: "399.25", locked: null, vatAmount: null, grossAmount: null },
    { name: "null preflight changed to locked valid amount", preflight: null, locked: "456.78", vatAmount: 0, grossAmount: "456.78" },
    { name: "null preflight changed to locked recorded zero", preflight: null, locked: "0.00", vatAmount: null, grossAmount: "0.00" },
    { name: "undefined saved amount", preflight: undefined, locked: undefined, vatAmount: null, grossAmount: null },
    { name: "empty saved amount", preflight: "", locked: "", vatAmount: null, grossAmount: null },
    { name: "whitespace-only saved amount", preflight: "\t\n  ", locked: "\t\n  ", vatAmount: null, grossAmount: null },
  ])("claims through the real router, admin helper and stage helper for $name without any gross input or override", async ({ preflight, locked, vatAmount, grossAmount }) => {
    freshBooking.expectedCommission = preflight;
    tables.bookings[0].expectedCommission = preflight;
    beforeTransaction = () => { tables.bookings[0].expectedCommission = locked; };
    const input = claimInput({ vatAmount });
    expect(input).not.toHaveProperty("grossAmount"); expect(input).not.toHaveProperty("expectedCommission");
    const claimNow = new Date();
    const result = await caller().adminClaimAgentReady(input); await settleOrbit();
    const vat = vatAmount === null ? null : "0.00";
    expect(result).toEqual(expect.objectContaining({ id: 901, bookingId: 501, agentId: 21, status: "processing", grossAmount, vatAmount: vat,
      claimedAt: claimNow, bookingCompleteConfirmed: true, bookingCompleteConfirmedAt: claimNow,
      hasKeyTransferSupplier: true, keyTransferSupplierDeclaredAt: claimNow }));
    expect(tables.commission_claims).toEqual([result]); expect(transaction).toHaveBeenCalledOnce(); expect(claimHelper).toHaveBeenCalledOnce();
    expect(claimHelper).toHaveBeenCalledWith({ bookingId: 501, expectedAgentId: 21, actorId: 41, vatAmount,
      hasKeyTransferSupplier: true, bookingCompleteConfirmed: true });
    expect(topUpHelper).not.toHaveBeenCalled(); expect(database.createCommissionClaim).not.toHaveBeenCalled();
    expect(freshBooking.expectedCommission).toBe(preflight);
    expect(tables.bookings[0]).toEqual({ ...booking(), expectedCommission: locked, commissionVat: vat, currentStage: "Commission Claimed" });
    expect(database.updateBookingAdminFields).not.toHaveBeenCalled(); expect(database.updateCommissionVat).not.toHaveBeenCalled();
    expect(writes.filter(write => write.table === "bookings").every(write => !("expectedCommission" in write.values))).toBe(true);
    expect(database.updateBookingStage).toHaveBeenCalledWith(501, "Commission Claimed", 41, expect.anything());
    expect(tables.pipeline_history).toEqual([{ id: 901, bookingId: 501, fromStage: "Commission Claimable", toStage: "Commission Claimed", movedById: 41 }]);
    expect(tables.notes).toEqual([{ id: 901, bookingId: 501, authorId: 41, isInternal: false, tag: "Commissions", content: expect.any(String) }]);
    const audit = tables.notes[0].content;
    expect(audit).toContain("Synthetic Acting Admin (#41)"); expect(audit).toContain("on behalf of the booked agent (#21)");
    expect(audit).toContain("booking is complete"); expect(audit).toContain("Status: Processing; no payment recorded");
    expect(audit).toContain(vat === null ? "VAT: not recorded" : "VAT: £0.00");
    if (grossAmount === null) {
      expect(audit).toContain("expected commission not recorded; amount to be confirmed during Processing.");
      expect(audit).not.toMatch(/£(?:null|undefined)/); expect(audit).not.toMatch(/saved expected commission £0(?:\.00)?\b/);
      if (vat === null) expect(audit).not.toMatch(/£0(?:\.00)?\b/);
    } else {
      expect(audit).toContain(`using saved expected commission £${grossAmount}`);
      expect(audit).not.toContain("expected commission not recorded");
    }
    expect(writes.map(write => write.table)).toEqual(["commission_claims", "bookings", "pipeline_history", "bookings", "notes"]);
    expect(writes.every(write => write.transactional)).toBe(true);
    expect(reads.find(read => read.table === "bookings" && read.transactional)).toMatchObject({ params: [501], locked: true });
    for (const table of ["refunds", "amendments", "reimbursement_items"]) {
      expect(reads.some(read => read.table === table && !read.transactional)).toBe(true);
      expect(events.indexOf(`read:${table}`)).toBeLessThan(events.indexOf("transaction:start"));
    }
    expect(events.filter(event => event === "transaction:commit")).toHaveLength(1);
    expect(orbit.pushClaimStatusToOrbit).toHaveBeenCalledOnce(); expect(orbit.pushClaimStatusToOrbit).toHaveBeenCalledWith(501);
    expect(events.indexOf("orbit:status")).toBeGreaterThan(events.indexOf("transaction:commit"));
    expect(database.createNote).not.toHaveBeenCalled(); expect(database.createInAppNotification).not.toHaveBeenCalled();
    expect(email.sendDirectEmail).not.toHaveBeenCalled(); expect(email.sendNotificationEmail).not.toHaveBeenCalled(); noPayments();
  });

  it.each([
    { name: "preflight In Contract departure hold", code: "BAD_REQUEST", preflight: true, prepare: () => {
      tables.agent_crm_profiles[0].inContract = true; freshBooking.departureDate = "2026-12-19";
    } },
    { name: "locked In Contract profile race", code: "BAD_REQUEST", preflight: false, prepare: () => {
      freshBooking.departureDate = "2026-12-19"; tables.bookings[0].departureDate = "2026-12-19";
      beforeTransaction = () => { tables.agent_crm_profiles[0].inContract = true; };
    } },
    { name: "locked preauthorisation/date hold", code: "BAD_REQUEST", preflight: false, prepare: () => {
      beforeTransaction = () => { tables.bookings[0].commissionPreAuthorised = true; tables.bookings[0].departureDate = "2026-12-17"; };
    } },
    { name: "locked twelve-week departure hold", code: "BAD_REQUEST", preflight: false, prepare: () => {
      beforeTransaction = () => { tables.bookings[0].departureDate = "2027-12-19"; };
    } },
    { name: "preflight stale owner", code: "CONFLICT", preflight: true, prepare: () => { freshBooking.agentId = 22; } },
    { name: "locked owner race", code: "CONFLICT", preflight: false, prepare: () => {
      beforeTransaction = () => { tables.bookings[0].agentId = 22; };
    } },
    { name: "locked stale stage race", code: "CONFLICT", preflight: false, prepare: () => {
      beforeTransaction = () => { tables.bookings[0].currentStage = "Commission Claimed"; };
    } },
    { name: "claim inserted after preflight", code: "CONFLICT", preflight: false, prepare: () => {
      beforeTransaction = () => { tables.commission_claims.push({ id: 700, bookingId: 501, agentId: 22, status: "processing", grossAmount: "18.00" }); };
    } },
    { name: "existing financial remittance history", code: "CONFLICT", preflight: false, prepare: () => {
      tables.remittance_lines.push({ id: 701, bookingId: 501, ptsRef: "PTS-00501", pushedToAgent: false });
    } },
  ])("an unrecorded amount does not bypass $name", async ({ name, prepare, code, preflight }) => {
    freshBooking.expectedCommission = null; tables.bookings[0].expectedCommission = null; prepare();
    await expect(caller().adminClaimAgentReady(claimInput({ vatAmount: null }))).rejects.toMatchObject({ code });
    expect(tables.bookings[0].expectedCommission).toBeNull(); expect(writes).toEqual([]);
    expect(tables.pipeline_history).toEqual([]); expect(tables.notes).toEqual([]);
    expect(tables.commission_claims).toEqual(name === "claim inserted after preflight"
      ? [{ id: 700, bookingId: 501, agentId: 22, status: "processing", grossAmount: "18.00" }] : []);
    if (preflight) noSideEffects();
    else {
      expect(claimHelper).toHaveBeenCalledOnce(); expect(transaction).toHaveBeenCalledOnce();
      expect(events).toContain("transaction:rollback"); expect(events).not.toContain("transaction:commit");
    }
    expect(database.updateBookingStage).not.toHaveBeenCalled(); expect(database.updateBookingAdminFields).not.toHaveBeenCalled();
    expect(database.createNote).not.toHaveBeenCalled(); expect(database.createInAppNotification).not.toHaveBeenCalled();
    expect(email.sendDirectEmail).not.toHaveBeenCalled(); expect(orbit.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });

  it.each(["agent", "staff", "instructor", "engagement", "user"])("denies %s for both mutations through actual protected/admin middleware", async role => {
    for (const [method, input] of [["requestTopUp", topUp()], ["adminClaimAgentReady", claimInput()]] as const)
      await expect((caller({ ...admin, role }) as any)[method](input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    noSideEffects(); expect(database.getBookingById).not.toHaveBeenCalled();
  });
  it("denies unauthenticated calls before reads or helpers", async () => {
    await expect(caller(null).requestTopUp(topUp() as any)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller(null).adminClaimAgentReady(claimInput())).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(database.getDb).not.toHaveBeenCalled(); expect(database.getBookingById).not.toHaveBeenCalled(); noSideEffects();
  });
  it("does not let an approved read-only super-admin account mutate", async () => {
    const user = { ...admin, role: "super_admin", email: READ_ONLY_PORTAL_EMAIL };
    await expect(caller(user).requestTopUp(topUp() as any)).rejects.toMatchObject({ code: "FORBIDDEN", message: "This account is read-only." });
    await expect(caller(user).adminClaimAgentReady(claimInput())).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(database.getBookingById).not.toHaveBeenCalled(); noSideEffects();
  });

  it.each([
    { expectedAgentId: undefined }, { expectedAgentId: 0 }, { expectedAgentId: -1 }, { expectedAgentId: 1.5 },
    { agentReadyUnclaimedOnly: false }, { amountPence: 0 }, { amountPence: -1 }, { amountPence: 12.34 },
    { amountPence: Number.POSITIVE_INFINITY }, { bookingId: "501" }, { note: 123 },
  ])("rejects invalid flagged top-up %j before any resolver/helper/database call", async patch => {
    await expect(caller().requestTopUp(topUp(patch) as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(database.getBookingById).not.toHaveBeenCalled(); expect(database.getDb).not.toHaveBeenCalled(); noSideEffects();
  });
  it.each([
    { bookingId: 0 }, { bookingId: 1.5 }, { expectedAgentId: undefined }, { expectedAgentId: 0 },
    { vatAmount: undefined }, { vatAmount: -1 }, { vatAmount: 1.234 }, { vatAmount: Number.POSITIVE_INFINITY },
    { vatAmount: 100000000 }, { bookingCompleteConfirmed: false }, { bookingCompleteConfirmed: undefined },
    { hasKeyTransferSupplier: undefined }, { hasKeyTransferSupplier: "yes" },
    { confirmOutstandingActions: undefined }, { confirmOutstandingActions: false },
  ])("rejects invalid admin claim %j before any resolver/helper/database call", async patch => {
    await expect(caller().adminClaimAgentReady(claimInput(patch) as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(database.getBookingById).not.toHaveBeenCalled(); expect(database.getDb).not.toHaveBeenCalled(); noSideEffects();
  });

  it("keeps the old unflagged commissionDue.requestTopUp payload/path and existing generic claim update behavior unchanged", async () => {
    freshBooking.currentStage = "Added to PTS";
    people[0].portalStatus = "suspended"; // Eligibility tightening applies ONLY to the new flagged branch.
    expect(await caller().requestTopUp({ bookingId: 501, amountPence: 2500, note: "  Legacy note  " })).toEqual({ success: true });
    expect(database.createCommissionClaim).toHaveBeenCalledWith(501, 21, "other");
    expect(database.getAllCommissionClaims).toHaveBeenCalledTimes(2); expect(transaction).not.toHaveBeenCalled();
    expect(topUpHelper).not.toHaveBeenCalled(); expect(claimHelper).not.toHaveBeenCalled();
    expect(tables.commission_claims[0]).toMatchObject({ id: 801, agentId: 21, status: "top_up_required", topUpAmountPence: 2500, topUpNote: "Legacy note", topUpRequestedById: 41 });
    expect(email.sendDirectEmail).toHaveBeenCalledOnce(); expect(database.createInAppNotification).toHaveBeenCalledOnce();
  });
  it("keeps generic top-up updating an existing non-paid claim without creating a new one", async () => {
    tables.commission_claims = [{ id: 802, bookingId: 501, agentId: 21, status: "pending" }];
    await caller().requestTopUp({ bookingId: 501, amountPence: 500 });
    expect(database.createCommissionClaim).not.toHaveBeenCalled(); expect(topUpHelper).not.toHaveBeenCalled();
    expect(tables.commission_claims[0]).toMatchObject({ id: 802, status: "top_up_required", topUpAmountPence: 500 });
  });

  it.each(["suspended", "cancelled", "paused", "onboarding", "archived"])("records flagged top-up for %s owner but suppresses initial email, preserving visible note and in-app notification", async status => {
    people[0].portalStatus = status;
    expect(await caller().requestTopUp(topUp() as any)).toEqual({ success: true });
    expect(tables.commission_claims[0].status).toBe("top_up_required");
    expect(database.createNote).toHaveBeenCalledOnce(); expect(database.createInAppNotification).toHaveBeenCalledOnce();
    expect(email.sendDirectEmail).not.toHaveBeenCalled(); expect(tables.commission_claims[0].topUpNotifiedAt).toBeFalsy();
  });
  it.each(["active", "in_notice"])("preserves flagged initial top-up email for eligible %s agent", async status => {
    people[0].portalStatus = status; await caller().requestTopUp(topUp() as any);
    expect(email.sendDirectEmail).toHaveBeenCalledOnce(); expect(tables.commission_claims[0].topUpNotifiedAt).toEqual(new Date());
  });
  it.each([{ isActive: false }, { email: null }, { role: "admin" }])("suppresses flagged initial email for ineligible %j saved owner", async patch => {
    Object.assign(people[0], patch); await caller().requestTopUp(topUp() as any);
    expect(email.sendDirectEmail).not.toHaveBeenCalled(); expect(database.createInAppNotification).toHaveBeenCalledOnce();
  });
  it("escapes flagged email's saved agent/client and input note without removing the Orbit reference or newlines", async () => {
    people[0].name = "Synthetic <Agent>&"; freshBooking.clientName = "Synthetic <Client>&";
    await caller().requestTopUp(topUp({ note: "Review <script>unsafe</script>&\nSecond line" }) as any);
    const html = vi.mocked(email.sendDirectEmail).mock.calls[0][0].html;
    expect(html).toContain("Synthetic &lt;Agent&gt;&amp;"); expect(html).toContain("Synthetic &lt;Client&gt;&amp;");
    expect(html).toContain("&lt;script&gt;unsafe&lt;/script&gt;&amp;<br/>Second line");
    expect(html).not.toContain("<script>"); expect(html).toContain("ORBIT-501");
  });
  it("leaves notification timestamp unset when the provider returns unsuccessful, without rolling back the recorded request", async () => {
    vi.mocked(email.sendDirectEmail).mockResolvedValue({ success: false } as any);
    expect(await caller().requestTopUp(topUp() as any)).toEqual({ success: true });
    expect(events).toContain("transaction:commit"); expect(tables.commission_claims[0].topUpNotifiedAt).toBeFalsy();
    expect(writes.filter(write => !write.transactional)).toEqual([]);
  });

  it.each([{ agentId: 22 }, { currentStage: "Commission Claimed" }, { currentStage: "Commission Paid" }])("rejects changed owner/stale stage %j before admin-claim helper and all side effects", async patch => {
    Object.assign(freshBooking, patch);
    await expect(caller().adminClaimAgentReady(claimInput())).rejects.toMatchObject({ code: "CONFLICT" });
    noSideEffects(); expect(database.getDb).not.toHaveBeenCalled();
  });
  it("rejects both actions for missing bookings and sends nothing", async () => {
    freshBooking = null;
    await expect(caller().requestTopUp(topUp() as any)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller().adminClaimAgentReady(claimInput())).rejects.toMatchObject({ code: "NOT_FOUND" }); noSideEffects();
  });
  it.each(["requestTopUp", "adminClaimAgentReady"])("rechecks saved owner under the real lock if it changes between router read and %s transaction", async method => {
    beforeTransaction = () => { tables.bookings[0].agentId = 22; };
    await expect((caller() as any)[method](method === "requestTopUp" ? topUp() : claimInput())).rejects.toMatchObject({ code: "CONFLICT" });
    expect(events).toContain("transaction:rollback"); expect(tables.commission_claims).toEqual([]);
    expect(email.sendDirectEmail).not.toHaveBeenCalled(); expect(database.createNote).not.toHaveBeenCalled();
    expect(database.createInAppNotification).not.toHaveBeenCalled(); expect(orbit.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });
  it.each(["requestTopUp", "adminClaimAgentReady"])("rejects an existing claim in the real %s helper rather than overwriting it", async method => {
    const existing = { id: 700, bookingId: 501, agentId: 21, status: "paid", vatAmount: "11.00" };
    tables.commission_claims = [existing];
    await expect((caller() as any)[method](method === "requestTopUp" ? topUp() : claimInput())).rejects.toMatchObject({ code: "CONFLICT" });
    expect(tables.commission_claims).toEqual([existing]); expect(writes).toEqual([]);
    expect(email.sendDirectEmail).not.toHaveBeenCalled(); expect(orbit.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });
  it("uses the existing owner In Contract guard before the helper and cannot bypass it with admin identity", async () => {
    tables.agent_crm_profiles = [{ inContract: true }]; freshBooking.departureDate = "2026-12-19";
    await expect(caller().adminClaimAgentReady(claimInput())).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("In Contract") });
    expect(reads[0]).toMatchObject({ table: "agent_crm_profiles", params: [21] }); noSideEffects();
  });
  it.each(["departure becomes upcoming", "profile becomes In Contract"])("AR-2 rejects when %s after router preflight but before the real helper lock", async change => {
    if (change === "departure becomes upcoming") {
      tables.agent_crm_profiles[0].inContract = true;
      beforeTransaction = () => { tables.bookings[0].departureDate = "2026-12-19"; };
    } else {
      freshBooking.departureDate = "2026-12-19";
      tables.bookings[0].departureDate = "2026-12-19";
      beforeTransaction = () => { tables.agent_crm_profiles[0].inContract = true; };
    }
    const before = structuredClone(tables);
    await expect(caller().adminClaimAgentReady(claimInput())).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("In Contract") });
    const expected = structuredClone(before);
    if (change === "departure becomes upcoming") expected.bookings[0].departureDate = "2026-12-19";
    else expected.agent_crm_profiles[0].inContract = true;
    expect(tables).toEqual(expected); expect(writes).toEqual([]);
    expect(claimHelper).toHaveBeenCalledOnce(); expect(transaction).toHaveBeenCalledOnce();
    expect(events).toContain("transaction:rollback"); expect(events).not.toContain("transaction:commit");
    expect(reads.filter(read => read.table === "agent_crm_profiles")).toEqual([
      expect.objectContaining({ params: [21], locked: false, transactional: false }),
      expect.objectContaining({ params: [21], locked: true, transactional: true }),
    ]);
    expect(database.updateBookingStage).not.toHaveBeenCalled(); expect(database.updateCommissionVat).not.toHaveBeenCalled();
    expect(database.createNote).not.toHaveBeenCalled(); expect(database.createInAppNotification).not.toHaveBeenCalled();
    expect(email.sendDirectEmail).not.toHaveBeenCalled(); expect(orbit.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });
  it("permits departed In Contract owners, still checks outstanding actions, and requires the explicit acknowledgement", async () => {
    tables.agent_crm_profiles = [{ inContract: true }]; tables.refunds = [{ id: 1 }];
    tables.amendments = [{ id: 2 }]; tables.reimbursement_items = [{ id: 3 }];
    await expect(caller().adminClaimAgentReady(claimInput({ confirmOutstandingActions: false }) as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noSideEffects();
    expect(await caller().adminClaimAgentReady(claimInput())).toMatchObject({ status: "processing", agentId: 21 }); await settleOrbit();
    for (const table of ["refunds", "amendments", "reimbursement_items"]) expect(reads.some(read => read.table === table)).toBe(true);
  });
  it.each([null, 0])( "preserves explicit %j VAT rather than silently replacing it with saved VAT", async vatAmount => {
    const result = await caller().adminClaimAgentReady(claimInput({ vatAmount }) as any); await settleOrbit();
    expect(result.vatAmount).toBe(vatAmount === null ? null : "0.00");
    expect(tables.bookings[0].commissionVat).toBe(vatAmount === null ? null : "0.00");
  });
});

describe("AR-1 actual commissionClaims.claim resolver", () => {
  it.each([
    { portalStatus: "active", grossAmount: 777.25, hasKeyTransferSupplier: true },
    { portalStatus: "in_notice", grossAmount: 777.25, hasKeyTransferSupplier: true },
    { portalStatus: "active", grossAmount: 0, hasKeyTransferSupplier: false },
    { portalStatus: "in_notice", grossAmount: 0, hasKeyTransferSupplier: false },
  ])("preserves ordinary successful claim %j, including post-commit continuation and exactly one Orbit event", async input => {
    const user = { ...owner, portalStatus: input.portalStatus };
    const claimNow = new Date();
    const result = await agentCaller(user).claim(agentClaimInput(input));
    await settleOrbit();
    expect(result).toEqual(expect.objectContaining({ bookingId: 501, agentId: 21, bookingType: "cruise",
      status: input.portalStatus === "in_notice" ? "notice_hold" : "processing", grossAmount: String(input.grossAmount),
      vatAmount: "79.85", bookingCompleteConfirmed: true, bookingCompleteConfirmedAt: claimNow,
      hasKeyTransferSupplier: input.hasKeyTransferSupplier, keyTransferSupplierDeclaredAt: claimNow }));
    expect(tables.commission_claims).toEqual([result]); expect(transaction).toHaveBeenCalledOnce();
    expect(database.createCommissionClaim).not.toHaveBeenCalled(); expect(database.updateCommissionVat).not.toHaveBeenCalled();
    expect(database.updateBookingAdminFields).toHaveBeenCalledWith(501, { expectedCommission: input.grossAmount });
    expect(tables.bookings[0]).toEqual({ ...booking(), expectedCommission: input.grossAmount, currentStage: "Commission Claimed" });
    expect(database.updateBookingStage).toHaveBeenCalledWith(501, "Commission Claimed", 21);
    expect(tables.pipeline_history).toEqual([{ id: 901, bookingId: 501, fromStage: "Commission Claimable",
      toStage: "Commission Claimed", movedById: 21 }]);
    expect(database.createNote).toHaveBeenCalledTimes(2);
    expect(database.createNote).toHaveBeenNthCalledWith(1, { bookingId: 501, authorId: 21,
      content: "[System] Commission claimed by Synthetic Booked Owner.", isInternal: false });
    expect(database.createNote).toHaveBeenNthCalledWith(2, expect.objectContaining({ bookingId: 501, authorId: 21,
      isInternal: true, content: expect.stringContaining("confirmed the booking is complete with no further amendments, reimbursements, or refunds due.") }));
    const audit = vi.mocked(database.createNote).mock.calls[1][0].content;
    expect(audit).toContain(input.hasKeyTransferSupplier ? "Yes — confirm the relevant suppliers are on PTS and paid where required." : "Holiday Extras: No.");
    expect(database.createInAppNotification).toHaveBeenCalledOnce();
    expect(database.createInAppNotification).toHaveBeenCalledWith({ userId: 41, bookingId: 501,
      message: 'Commission claimed by Synthetic Booked Owner for booking "Synthetic Saved Client"', linkUrl: "/bookings/501" });
    expect(orbit.pushClaimStatusToOrbit).toHaveBeenCalledWith(501);
    for (const event of ["orbit:status", "notification:note", "notification:in-app", "update:bookings", "insert:pipeline_history"])
      expect(events.indexOf(event)).toBeGreaterThan(events.indexOf("transaction:commit"));
    expect(writes.filter(write => write.table === "commission_claims")).toEqual([
      expect.objectContaining({ transactional: true, values: expect.objectContaining({ grossAmount: String(input.grossAmount), vatAmount: "79.85" }) }),
    ]);
    const locked = reads.filter(read => read.transactional && read.locked);
    expect(locked.slice(0, 2)).toEqual([
      expect.objectContaining({ table: "bookings", params: [501] }),
      expect.objectContaining({ table: "commission_claims", params: [501] }),
    ]);
    expect(email.sendDirectEmail).not.toHaveBeenCalled(); expect(email.sendNotificationEmail).not.toHaveBeenCalled();
    expect(topUpHelper).not.toHaveBeenCalled(); expect(claimHelper).not.toHaveBeenCalled();
  });

  it.each([null, "0.00", "19.25"])("inherits fresh locked VAT %s, never the stale preflight VAT", async vat => {
    beforeTransaction = () => { tables.bookings[0].commissionVat = vat; };
    const result = await agentCaller().claim(agentClaimInput()); await settleOrbit();
    expect(result.vatAmount).toBe(vat); expect(tables.commission_claims[0].vatAmount).toBe(vat);
    expect(tables.bookings[0].commissionVat).toBe(vat); expect(database.updateCommissionVat).not.toHaveBeenCalled();
    expect(writes.filter(write => write.table === "commission_claims")).toHaveLength(1);
  });

  it.each(["top-up", "admin claim"])("rejects the actual stale agent resolver after a real staff %s commits first, without overwriting or duplicating effects", async action => {
    let reached!: () => void; let resume!: () => void;
    const paused = new Promise<void>(resolve => { reached = resolve; });
    const release = new Promise<void>(resolve => { resume = resolve; });
    beforeTransaction = async () => {
      beforeTransaction = undefined;
      events.push("agent:after-preflight-before-lock"); reached(); await release;
    };
    // Attach the rejection handler immediately: this is the actual tRPC resolver,
    // paused only at its SQL transport boundary, not a mocked domain function.
    const agentResult = agentCaller().claim(agentClaimInput()).then(
      result => ({ result, error: undefined }), error => ({ result: undefined, error }),
    );
    await paused;
    expect(database.getBookingById).toHaveBeenCalledWith(501);
    expect(reads.some(read => read.transactional && read.table === "bookings")).toBe(false);
    expect(writes).toEqual([]); expect(database.createNote).not.toHaveBeenCalled();
    // The old unlocked snapshot remains 79.85/399.25. Staff commits fresh values.
    tables.bookings[0].commissionVat = "31.42"; tables.bookings[0].expectedCommission = "456.78";
    if (action === "top-up") await caller().requestTopUp(topUp() as any);
    else { await caller().adminClaimAgentReady(claimInput({ vatAmount: 12.34 }) as any); await settleOrbit(); }
    expect(events.indexOf("transaction:commit")).toBeGreaterThan(events.indexOf("agent:after-preflight-before-lock"));
    expect(tables.commission_claims).toHaveLength(1);
    expect(tables.commission_claims[0]).toMatchObject({ agentId: 21, bookingId: 501,
      vatAmount: action === "top-up" ? "31.42" : "12.34", status: action === "top-up" ? "top_up_required" : "processing" });
    if (action === "top-up") {
      expect(tables.commission_claims[0]).not.toHaveProperty("grossAmount");
      expect(database.createNote).toHaveBeenCalledOnce(); expect(database.createInAppNotification).toHaveBeenCalledOnce();
      expect(email.sendDirectEmail).toHaveBeenCalledOnce(); expect(orbit.pushClaimStatusToOrbit).not.toHaveBeenCalled();
      expect(tables.pipeline_history).toEqual([]); expect(tables.notes).toEqual([]);
    } else {
      expect(tables.commission_claims[0].grossAmount).toBe("456.78");
      expect(tables.pipeline_history).toHaveLength(1); expect(tables.notes).toHaveLength(1);
      expect(tables.notes[0].content).toContain("on behalf of the booked agent (#21)");
      expect(database.createNote).not.toHaveBeenCalled(); expect(database.createInAppNotification).not.toHaveBeenCalled();
      expect(email.sendDirectEmail).not.toHaveBeenCalled(); expect(orbit.pushClaimStatusToOrbit).toHaveBeenCalledOnce();
    }
    expect(tables.bookings[0]).toMatchObject({ expectedCommission: "456.78",
      commissionVat: action === "top-up" ? "31.42" : "12.34",
      currentStage: action === "top-up" ? "Commission Claimable" : "Commission Claimed" });
    const winningTables = structuredClone(tables); const winningWrites = structuredClone(writes);
    const effectCalls = () => [database.updateBookingAdminFields, database.updateBookingStage, database.updateCommissionVat,
      database.createNote, database.createInAppNotification, email.sendDirectEmail, email.sendNotificationEmail, orbit.pushClaimStatusToOrbit]
      .map(fn => vi.mocked(fn).mock.calls.length);
    const winningEffects = effectCalls();
    resume();
    const result = await agentResult;
    expect(result.result).toBeUndefined(); expect(result.error).toMatchObject({ code: "CONFLICT" });
    // Flush the same async-import continuation used by successful claims before
    // asserting no new Orbit notification was scheduled by the rejected request.
    await import("./orbit-sync"); await Promise.resolve(); await Promise.resolve();
    expect(tables).toEqual(winningTables); expect(writes).toEqual(winningWrites); expect(effectCalls()).toEqual(winningEffects);
    expect(database.updateBookingAdminFields).not.toHaveBeenCalled(); expect(database.updateCommissionVat).not.toHaveBeenCalled();
    expect(database.createCommissionClaim).not.toHaveBeenCalled(); expect(events.at(-1)).toBe("transaction:rollback");
    expect(events.filter(event => event === "transaction:commit")).toHaveLength(1);
    expect(transaction).toHaveBeenCalledTimes(2);
    const bookingLocks = reads.filter(read => read.table === "bookings" && read.transactional && read.locked);
    expect(bookingLocks).toHaveLength(2); expect(bookingLocks.every(read => read.params[0] === 501)).toBe(true);
    expect(reads.at(-1)).toMatchObject(action === "top-up"
      ? { table: "commission_claims", locked: true, transactional: true }
      : { table: "bookings", locked: true, transactional: true });
  });

  it.each(["pending", "processing", "awaiting_payment", "paid", "top_up_required", "notice_hold"])("rejects ANY existing %s claim before ordinary continuation", async status => {
    const existing = { id: 700, bookingId: 501, agentId: 21, status, grossAmount: "18.00", vatAmount: "3.60" };
    tables.commission_claims = [existing]; const before = structuredClone(tables);
    await expect(agentCaller().claim(agentClaimInput())).rejects.toMatchObject({ code: "CONFLICT" });
    expect(tables).toEqual(before); expect(writes).toEqual([]);
    expect(reads.at(-1)).toMatchObject({ table: "commission_claims", locked: true, transactional: true });
    expect(database.updateBookingAdminFields).not.toHaveBeenCalled(); expect(database.updateBookingStage).not.toHaveBeenCalled();
    expect(database.updateCommissionVat).not.toHaveBeenCalled(); expect(database.createNote).not.toHaveBeenCalled();
    expect(database.createInAppNotification).not.toHaveBeenCalled(); expect(email.sendDirectEmail).not.toHaveBeenCalled();
    expect(orbit.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });

  it.each([{ agentId: 22 }, { currentStage: "Commission Claimed" }])("rejects a fresh locked owner/stage change %j before ordinary continuation", async patch => {
    beforeTransaction = () => { Object.assign(tables.bookings[0], patch); };
    await expect(agentCaller().claim(agentClaimInput())).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes).toEqual([]); expect(tables.commission_claims).toEqual([]);
    expect(database.updateBookingAdminFields).not.toHaveBeenCalled(); expect(database.updateBookingStage).not.toHaveBeenCalled();
    expect(database.createNote).not.toHaveBeenCalled(); expect(database.createInAppNotification).not.toHaveBeenCalled();
    expect(email.sendDirectEmail).not.toHaveBeenCalled(); expect(orbit.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });
});
