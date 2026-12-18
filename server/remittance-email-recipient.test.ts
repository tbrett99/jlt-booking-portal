import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as schema from "../drizzle/schema";

const mocks = vi.hoisted(() => {
  for (const key of ["DATABASE_URL", "DRIZZLE_DATABASE_URL", "MYSQL_URL", "DB_HOST"]) delete process.env[key];
  return {
    getDb: vi.fn(), updateBookingStage: vi.fn(), createInAppNotification: vi.fn(),
    sendDirectEmail: vi.fn(), pushClaimStatusToOrbit: vi.fn(),
  };
});
vi.mock("./db", () => ({
  getDb: mocks.getDb, updateBookingStage: mocks.updateBookingStage,
  createInAppNotification: mocks.createInAppNotification,
}));
vi.mock("./email", () => ({ sendDirectEmail: mocks.sendDirectEmail }));
vi.mock("./orbit-sync", () => ({ pushClaimStatusToOrbit: mocks.pushClaimStatusToOrbit }));
// Keep the real protected procedure, business-staff and read-only boundaries.
import { remittanceRouter } from "./remittance-router";
import { canReceiveRemittanceEmail } from "./remittance-email-recipient";
import { renderRemittanceAgentEmail } from "./remittance-agent-email";

type Row = Record<string, any>;
type Route = "pushToAgents" | "markBatchPaid";
const routes: Route[] = ["pushToAgents", "markBatchPaid"];
const statuses = ["active", "onboarding", "paused", "suspended", "in_notice", "cancelled"] as const;
const dialect = new MySqlDialect();
const batchId = 77, payeeId = 10, ownerId = 20;
const originalDate = new Date("2026-12-01T09:00:00Z");

/** An offline ORM double executes only explicitly supported predicates and
 * records the real router's reads/writes. No database or provider is loaded. */
function offlineDb() {
  const tables: Record<string, Row[]> = {
    users: [
      { id: payeeId, role: "agent", portalStatus: "active", isActive: true, name: "Current payee", email: "current@example.invalid" },
      { id: ownerId, role: "agent", portalStatus: "active", isActive: true },
    ],
    agent_crm_profiles: [
      { id: 31, userId: payeeId, agentStatus: "active" },
      { id: 32, userId: ownerId, agentStatus: "active" },
    ],
    business_staff_memberships: [],
    gc_payment_failures: [],
    notes: [],
    bookings: [
      { id: 44, agentId: ownerId, crmRef: "ORBIT-OWNER-44" },
      { id: 45, agentId: ownerId, crmRef: "ORBIT-OWNER-45" },
    ],
    remittance_batches: [{ id: batchId, name: "Synthetic week", weekOf: originalDate, totalRemittance: "150.00", totalLines: 2, matchedLines: 2, unmatchedLines: 0 }],
    remittance_lines: [
      { id: 66, batchId, bookingId: 44, agentId: payeeId, agentName: "Synthetic Payee", agentEmail: "csv@example.invalid", clientName: "Synthetic First", ptsRef: "CSV-OLD-44", isMatched: true, pushedToAgent: false, remit80: "80.00", jlt20: "20.00", remittance: "105.00", vatFromPts: "5.00", vatFromPortal: "5.00", createdAt: originalDate },
      { id: 67, batchId, bookingId: 45, agentId: payeeId, agentName: "Synthetic Payee", agentEmail: "csv@example.invalid", clientName: "Synthetic Second", ptsRef: "CSV-OLD-45", isMatched: true, pushedToAgent: false, remit80: "40.00", jlt20: "10.00", remittance: "50.00", vatFromPts: null, vatFromPortal: "0.00", createdAt: originalDate },
    ],
    commission_claims: [
      { id: 99, bookingId: 44, agentId: payeeId, status: "processing", grossAmount: "105.00", vatAmount: "2.00", paidAt: null, remittanceLineId: null, agentPaymentReceivedAt: null, agentPaymentReceivedById: null },
      { id: 100, bookingId: 45, agentId: payeeId, status: "awaiting_payment", grossAmount: "50.00", vatAmount: "0.00", paidAt: originalDate, remittanceLineId: 60, agentPaymentReceivedAt: null, agentPaymentReceivedById: null },
    ],
  };
  const events: Row[] = [];
  const controls: { lookupError?: boolean; afterLineRead?: () => void } = {};
  const compile = (condition: any) => condition ? dialect.sqlToQuery(condition) : { sql: "", params: [] };
  function matches(condition: any, row: Row, table: string) {
    const { sql, params } = compile(condition);
    if (!sql) return true;
    let offset = 0;
    return sql.replace(/`/g, "").split(/\s+and\s+/i).map(part => {
      const clause = part.trim().replace(/^\(+|\)+$/g, "");
      const equal = /^(\w+)\.(\w+) = \?$/.exec(clause);
      if (equal && equal[1] === table) return row[equal[2]] === params[offset++];
      const member = /^(\w+)\.(\w+) in \(([^)]*)$/i.exec(clause);
      if (member && member[1] === table && /^[?, ]+$/.test(member[3])) {
        const count = member[3].split(",").length;
        const allowed = params.slice(offset, offset + count); offset += count;
        return allowed.includes(row[member[2]]);
      }
      throw new Error(`Unsupported offline predicate: ${part}`);
    }).every(Boolean);
  }
  const db: any = {
    select(fields?: Row) {
      let table: any, condition: any, limit = Infinity, join: any, joinCondition: any;
      const query: any = {
        from(value: any) { table = value; return query; },
        leftJoin(value: any, on: any) { join = value; joinCondition = on; return query; },
        where(value: any) { condition = value; return query; },
        limit(value: number) { limit = value; return query; },
        orderBy() { return query; },
        for(value: string) { expect(value).toBe("update"); events.push({ kind: "lock", table: getTableName(table) }); return query; },
        then(resolve: any, reject: any) {
          return Promise.resolve().then(() => {
            const name = getTableName(table);
            if (!tables[name]) throw new Error(`Unexpected offline table: ${name}`);
            events.push({ kind: "read", table: name, fields, limit, join, joinQuery: compile(joinCondition), ...compile(condition) });
            if (join) {
              // The only joined read permitted is the minimal current-recipient query.
              if (table !== schema.users || join !== schema.agentCrmProfiles) throw new Error("Unexpected offline join");
              if (controls.lookupError) throw new Error("Synthetic recipient lookup failure");
            }
            const rows = tables[name].filter(row => matches(condition, row, name)).slice(0, limit).map(row => {
              const profile = join ? tables.agent_crm_profiles.find(p => p.userId === row.id) : undefined;
              if (!fields) return structuredClone(row);
              return Object.fromEntries(Object.entries(fields).map(([key, column]) => [key,
                column.table === schema.agentCrmProfiles ? profile?.[column.name] ?? null : row[column.name],
              ]));
            });
            if (table === schema.remittanceLines) controls.afterLineRead?.();
            return rows;
          }).then(resolve, reject);
        },
      };
      return query;
    },
    transaction: async (work: any) => {
      const snapshot = structuredClone(tables); events.push({ kind: "begin" });
      try { const result = await work(db); events.push({ kind: "commit" }); return result; }
      catch (error) { Object.assign(tables, snapshot); events.push({ kind: "rollback" }); throw error; }
    },
    insert(table: any) { return { values: async (values: Row) => {
      const name = getTableName(table); if (!tables[name]) throw new Error(`Unexpected offline write: ${name}`);
      events.push({ kind: "insert", table: name, values: structuredClone(values) });
      tables[name].push({ id: tables[name].length + 1, ...structuredClone(values) }); return [{ insertId: tables[name].length }];
    } }; },
    update(table: any) {
      return { set: (values: Row) => ({ where: async (condition: any) => {
        const name = getTableName(table);
        if (!tables[name]) throw new Error(`Unexpected offline write: ${name}`);
        events.push({ kind: "update", table: name, values: structuredClone(values), ...compile(condition) });
        tables[name].filter(row => matches(condition, row, name)).forEach(row => Object.assign(row, structuredClone(values)));
        return [{ affectedRows: 1 }];
      } }) };
    },
  };
  return { db, tables, events, controls, original: structuredClone(tables) };
}
let fixture: ReturnType<typeof offlineDb>;
function caller(user: Row | null = { id: 7, role: "admin", isActive: true, portalStatus: "active", email: "admin@example.invalid" }) {
  return remittanceRouter.createCaller({ user, req: {}, res: {} } as any);
}
function payee() { return fixture.tables.users.find(row => row.id === payeeId)!; }
function profile() { return fixture.tables.agent_crm_profiles.find(row => row.userId === payeeId)!; }
function recipientReads() { return fixture.events.filter(event => event.kind === "read" && event.join === schema.agentCrmProfiles); }
async function execute(route: Route) { return caller()[route]({ batchId }); }

function expectCurrentRead(count = 1) {
  expect(recipientReads()).toHaveLength(count);
  for (const read of recipientReads()) {
    expect(read.table).toBe("users");
    expect(read.fields).toEqual({ portalStatus: schema.users.portalStatus, agentStatus: schema.agentCrmProfiles.agentStatus });
    expect(read.limit).toBe(1);
    expect(read.sql).toBe("`users`.`id` = ?");
    expect(read.params).toEqual([payeeId]);
    expect(read.joinQuery).toEqual({ sql: "`agent_crm_profiles`.`userId` = `users`.`id`", params: [] });
    expect(fixture.events.indexOf(read)).toBeGreaterThan(fixture.events.findIndex(event => event.kind === "notification"));
  }
}
function expectedNotification(route: Route) {
  const bookingList = "• Synthetic First (Orbit reference not recorded) — £80.00\n• Synthetic Second (Orbit reference not recorded) — £40.00";
  return `Your commission payment for Synthetic week has been made.\n\nTotal: £120.00\n\n${bookingList}\n\nIf you have any questions, please contact commissions@thejltgroup.co.uk.`;
}
function expectUnchangedPublicationAndFinance(route: Route, result: unknown) {
  expect(result).toEqual({ pushed: 2, paidCount: 2, alreadyPaidCount: 0, skippedCount: 0, skipped: [],
    ...(route === "markBatchPaid" ? { processedCount: 2, pushedCount: 2 } : {}) });
  expect(mocks.createInAppNotification).toHaveBeenCalledTimes(1);
  expect(mocks.createInAppNotification).toHaveBeenCalledWith({ userId: payeeId, message: expectedNotification(route) });
  expect(fixture.tables.remittance_lines).toEqual(fixture.original.remittance_lines.map(row => ({ ...row, pushedToAgent: true, pushedAt: expect.any(Date), processingClaimId: null })));
  expect(fixture.tables.remittance_batches).toEqual(fixture.original.remittance_batches.map(row => ({ ...row, pushedToAgentsAt: expect.any(Date) })));
  expect(fixture.tables.bookings).toEqual(fixture.original.bookings);
  const writes = fixture.events.filter(event => event.kind === "update");
  expect(writes.map(event => event.table)).toEqual(["commission_claims", "remittance_lines", "commission_claims", "remittance_lines", "remittance_batches"]);
  expect(writes.filter(event => event.table === "remittance_lines").map(event => event.params)).toEqual([[66], [67]]);
  expect(fixture.tables.commission_claims).toEqual(fixture.original.commission_claims.map((row, index) => ({
    ...row, status: "paid", paidAt: index === 0 ? expect.any(Date) : originalDate, paidById: 7,
    remittanceLineId: index === 0 ? 66 : 67,
  })));
  expect(mocks.updateBookingStage.mock.calls).toEqual([[44, "Commission Paid", 7, expect.any(Object)], [45, "Commission Paid", 7, expect.any(Object)]]);
  expect(mocks.pushClaimStatusToOrbit.mock.calls).toEqual([[44], [45]]);
  expect(fixture.tables.notes).toHaveLength(2);
  expect(fixture.tables.notes.every(note => note.isInternal && note.authorId === 7)).toBe(true);
  expect(fixture.events.findIndex(event => event.kind === "notification")).toBeGreaterThan(fixture.events.findIndex(event => event.kind === "commit"));
}
function expectOriginalEmail(route: Route) {
  expect(mocks.sendDirectEmail).toHaveBeenCalledTimes(1);
  expect(mocks.sendDirectEmail).toHaveBeenCalledWith({
    toEmail: "csv@example.invalid", toName: "Synthetic Payee",
    subject: `JLT Group — Commission Payment Synthetic week`,
    html: renderRemittanceAgentEmail("Synthetic Payee", expectedNotification(route)),
  });
  const read = recipientReads()[0];
  expect(fixture.events.findIndex(event => event.kind === "email")).toBeGreaterThan(fixture.events.indexOf(read));
}

beforeEach(() => {
  vi.resetAllMocks();
  for (const key of ["DATABASE_URL", "DRIZZLE_DATABASE_URL", "MYSQL_URL", "DB_HOST"]) expect(process.env[key]).toBeUndefined();
  fixture = offlineDb();
  mocks.getDb.mockResolvedValue(fixture.db);
  mocks.createInAppNotification.mockImplementation(async () => { fixture.events.push({ kind: "notification" }); });
  mocks.sendDirectEmail.mockImplementation(async () => { fixture.events.push({ kind: "email" }); });
  mocks.updateBookingStage.mockResolvedValue(undefined);
  mocks.pushClaimStatusToOrbit.mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network prohibited"); }));
});
afterEach(() => { expect(fetch).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });

describe.each(routes)("actual %s email-only current-recipient suppression", route => {
  it.each(statuses)("portal status %s changes only cancelled email delivery", async status => {
    payee().portalStatus = status;
    const result = await execute(route);
    expectCurrentRead();
    expectUnchangedPublicationAndFinance(route, result);
    if (status === "cancelled") expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
    else expectOriginalEmail(route);
  });
  it.each(statuses)("CRM status %s changes only cancelled email delivery", async status => {
    profile().agentStatus = status;
    const result = await execute(route);
    expectCurrentRead();
    expectUnchangedPublicationAndFinance(route, result);
    if (status === "cancelled") expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
    else expectOriginalEmail(route);
  });
  it.each([" cancelled ", "CANCELLED", "\tCaNcElLeD\n"])("normalizes free-text CRM cancellation %j", async status => {
    profile().agentStatus = status;
    const result = await execute(route);
    expectCurrentRead(); expectUnchangedPublicationAndFinance(route, result);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
  });
  it.each(["portal", "crm"])("suppresses fresh %s cancellation after the CSV-backed lines were read", async field => {
    fixture.controls.afterLineRead = () => { if (field === "portal") payee().portalStatus = "cancelled"; else profile().agentStatus = "cancelled"; };
    const result = await execute(route);
    expectCurrentRead(); expectUnchangedPublicationAndFinance(route, result);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
  });
  it.each(["portal", "crm"])("rechecks fresh %s cancellation after the initial notification", async field => {
    mocks.createInAppNotification.mockImplementation(async () => {
      expect(recipientReads()).toHaveLength(0);
      fixture.events.push({ kind: "notification" });
      if (field === "portal") payee().portalStatus = "cancelled"; else profile().agentStatus = "cancelled";
    });
    const result = await execute(route);
    expectCurrentRead(); expectUnchangedPublicationAndFinance(route, result);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
  });
  it.each(["missing user", "lookup failure", "missing portal state"])("fails email closed for %s without blocking publication", async variation => {
    if (variation === "missing user") mocks.createInAppNotification.mockImplementation(async () => {
      fixture.events.push({ kind: "notification" });
      fixture.tables.users = fixture.tables.users.filter(row => row.id !== payeeId);
    });
    else if (variation === "lookup failure") fixture.controls.lookupError = true;
    else payee().portalStatus = null;
    const result = await execute(route);
    expectCurrentRead(); expectUnchangedPublicationAndFinance(route, result);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
  });
  it.each(["no CRM profile", "null CRM status", "blank CRM status", "inactive flag", "unknown noncancelled CRM status"])("does not introduce active-only restrictions: %s", async variation => {
    if (variation === "no CRM profile") fixture.tables.agent_crm_profiles = fixture.tables.agent_crm_profiles.filter(row => row.userId !== payeeId);
    else if (variation === "null CRM status") profile().agentStatus = null;
    else if (variation === "blank CRM status") profile().agentStatus = " ";
    else if (variation === "inactive flag") payee().isActive = false;
    else profile().agentStatus = "legacy_non_cancelled";
    const result = await execute(route);
    expectCurrentRead(); expectUnchangedPublicationAndFinance(route, result); expectOriginalEmail(route);
  });
  it("uses financial payee ID, not a cancelled current booking owner", async () => {
    fixture.tables.users.find(row => row.id === ownerId)!.portalStatus = "cancelled";
    fixture.tables.agent_crm_profiles.find(row => row.userId === ownerId)!.agentStatus = "cancelled";
    const result = await execute(route);
    expectCurrentRead(); expectUnchangedPublicationAndFinance(route, result); expectOriginalEmail(route);
  });
  it("still checks current cancellation when the initial notification fails", async () => {
    mocks.createInAppNotification.mockImplementation(async () => {
      fixture.events.push({ kind: "notification" }); profile().agentStatus = "cancelled";
      throw new Error("Synthetic notification failure");
    });
    const result = await execute(route);
    expectCurrentRead(); expectUnchangedPublicationAndFinance(route, result);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
  });
  it("does not read recipient state or send email if the existing line email is missing", async () => {
    for (const line of fixture.tables.remittance_lines) line.agentEmail = null;
    fixture.original.remittance_lines = structuredClone(fixture.tables.remittance_lines);
    const result = await execute(route);
    expect(recipientReads()).toHaveLength(0); expectUnchangedPublicationAndFinance(route, result);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
  });
  it("keeps publication and finance unchanged when the email provider double fails", async () => {
    mocks.sendDirectEmail.mockRejectedValue(new Error("Synthetic provider failure"));
    const result = await execute(route);
    expectCurrentRead(); expectUnchangedPublicationAndFinance(route, result); expectOriginalEmailArguments(route);
  });
  it("does not resend or recheck already-pushed recipient email", async () => {
    fixture.tables.remittance_lines.forEach(line => { line.pushedToAgent = true; });
    const result = await execute(route);
    expect(result).toEqual({ pushed: 0, paidCount: 0, alreadyPaidCount: 0, skippedCount: 2, skipped: [
      { lineId: 66, bookingId: 44, reason: "already_pushed" }, { lineId: 67, bookingId: 45, reason: "already_pushed" },
    ], ...(route === "markBatchPaid" ? { processedCount: 0, pushedCount: 0 } : {}) });
    expect(fixture.tables.commission_claims).toEqual(fixture.original.commission_claims);
    expect(mocks.updateBookingStage).not.toHaveBeenCalled();
    expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
    expect(mocks.createInAppNotification).not.toHaveBeenCalled();
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled(); expect(recipientReads()).toHaveLength(0);
  });
  it("still publishes cancelled payee remittances through the actual agent visibility route", async () => {
    payee().portalStatus = "cancelled";
    await execute(route);
    const visible = await caller({ id: payeeId, role: "agent", portalStatus: "cancelled", email: "payee@example.invalid" }).getMyRemittances();
    expect(visible.map(line => line.id).sort()).toEqual([66, 67]);
    expect(visible.every(line => line.pushedToAgent && line.batchName === "Synthetic week")).toBe(true);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
    expect(fixture.events.some(event => event.table === "business_staff_memberships")).toBe(true);
  });
  it.each(["agent", "employee"])("preserves role authorization for %s callers", async role => {
    await expect(caller({ id: 8, role, email: "denied@example.invalid" })[route]({ batchId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.createInAppNotification).not.toHaveBeenCalled(); expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
    expect(fixture.events.filter(event => event.kind === "update")).toEqual([]);
    if (role === "agent") expect(fixture.events.some(event => event.table === "business_staff_memberships")).toBe(true);
  });
  it("preserves unauthenticated denial", async () => {
    await expect(caller(null)[route]({ batchId })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
});

// Email failure tests assert the payload separately because the rejected double
// does not add the success event used by expectOriginalEmail's ordering check.
function expectOriginalEmailArguments(route: Route) {
  expect(mocks.sendDirectEmail).toHaveBeenCalledTimes(1);
  expect(mocks.sendDirectEmail.mock.calls[0][0]).toMatchObject({
    toEmail: "csv@example.invalid", toName: "Synthetic Payee",
    subject: `JLT Group — Commission Payment Synthetic week`,
  });
}

describe("remittance recipient guard invalid identity", () => {
  it.each([0, -1, NaN, Infinity, 1.5])("fails closed for %s without a database read", async id => {
    await expect(canReceiveRemittanceEmail(fixture.db, id)).resolves.toBe(false);
    expect(fixture.events).toEqual([]);
  });
});

const maxPayeeId = 760, maxPrimaryId = 47, maxEmail = "max@thejltgroup.co.uk";

/** Extend the offline fixture only for these cases, using the exact evidence
 * consumed by the real getOwnAgentIdentity (not a mocked identity/resolver). */
function configureMaxPayee(savedEmail: string | null = "stale-max@example.invalid") {
  const retired = payee(), retiredProfile = profile();
  Object.assign(retired, {
    id: maxPayeeId, role: "super_admin", portalStatus: "active", isActive: false,
    email: null, loginMethod: "email",
  });
  retiredProfile.userId = maxPayeeId;
  for (const line of fixture.tables.remittance_lines) {
    line.agentId = maxPayeeId;
    line.agentEmail = savedEmail;
  }
  for (const claim of fixture.tables.commission_claims) claim.agentId = maxPayeeId;
  const primary = {
    id: maxPrimaryId, name: "Max Kelly", role: "super_admin", email: maxEmail,
    portalStatus: "active", isActive: true, mustChangePassword: false, loginMethod: "email",
  };
  const primaryProfile = { id: 33, userId: maxPrimaryId, agentStatus: "active" };
  fixture.tables.users.push(primary);
  fixture.tables.agent_crm_profiles.push(primaryProfile);
  fixture.tables.staff_access_audit = [{
    id: 1, actorId: maxPrimaryId, targetUserId: maxPayeeId,
    action: "duplicate_admin_login_retired",
    metadata: JSON.stringify({
      primaryUserId: maxPrimaryId,
      retiredUserId: maxPayeeId,
      originalEmail: maxEmail,
      originalName: "Max Kelly",
      originalRole: "super_admin",
      originalLoginMethod: "email",
      originalIsActive: 1,
      originalPortalStatus: "active",
      newEmail: null,
      newIsActive: 0,
      reason: "Owner approved 5 November 2026: keep current password-login Super Admin 47 and retire obsolete duplicate login 760. No deletion, merge, password or financial changes.",
      source: "Owner-approved Railway recovery transaction",
    }),
  }];
  // The real no-merge query executes; no unsupported OR predicate is evaluated
  // because neither endpoint participates in any merge in this offline fixture.
  fixture.tables.agent_record_merges = [];
  return { retired, retiredProfile, primary, primaryProfile };
}

async function executeMax(route: Route) {
  fixture.original = structuredClone(fixture.tables);
  return execute(route);
}

function expectMaxPublicationAndFinance(route: Route, result: unknown) {
  expect(result).toEqual({ pushed: 2, paidCount: 2, alreadyPaidCount: 0, skippedCount: 0, skipped: [],
    ...(route === "markBatchPaid" ? { processedCount: 2, pushedCount: 2 } : {}) });
  expect(mocks.createInAppNotification).toHaveBeenCalledTimes(1);
  expect(mocks.createInAppNotification).toHaveBeenCalledWith({ userId: maxPayeeId, message: expectedNotification(route) });
  expect(fixture.tables.remittance_lines).toEqual(fixture.original.remittance_lines.map(row => ({
    ...row, pushedToAgent: true, pushedAt: expect.any(Date), processingClaimId: null,
  })));
  expect(fixture.tables.remittance_batches).toEqual(fixture.original.remittance_batches.map(row => ({
    ...row, pushedToAgentsAt: expect.any(Date),
  })));
  expect(fixture.tables.commission_claims).toEqual(fixture.original.commission_claims.map((row, index) => ({
    ...row, status: "paid", paidAt: index === 0 ? expect.any(Date) : originalDate, paidById: 7,
    remittanceLineId: index === 0 ? 66 : 67,
  })));
  expect(fixture.tables.remittance_lines.every(row => row.agentId === maxPayeeId)).toBe(true);
  expect(fixture.tables.commission_claims.every(row => row.agentId === maxPayeeId)).toBe(true);
  expect(fixture.tables.bookings).toEqual(fixture.original.bookings);
  expect(mocks.updateBookingStage.mock.calls).toEqual([[44, "Commission Paid", 7, expect.any(Object)], [45, "Commission Paid", 7, expect.any(Object)]]);
  expect(mocks.pushClaimStatusToOrbit.mock.calls).toEqual([[44], [45]]);
  expect(fixture.tables.notes).toHaveLength(2);
  expect(fixture.tables.notes.every(note => note.isInternal && note.authorId === 7)).toBe(true);
  const writes = fixture.events.filter(event => event.kind === "update" || event.kind === "insert");
  expect(writes.filter(event => event.kind === "update").map(event => event.table)).toEqual([
    "commission_claims", "remittance_lines", "commission_claims", "remittance_lines", "remittance_batches",
  ]);
  expect(writes.filter(event => event.table === "remittance_lines").map(event => event.params)).toEqual([[66], [67]]);
  expect(writes.filter(event => event.kind === "insert").map(event => event.table)).toEqual(["notes", "notes"]);
  for (const table of ["users", "agent_crm_profiles", "staff_access_audit", "agent_record_merges", "business_staff_memberships"]) {
    expect(fixture.tables[table]).toEqual(fixture.original[table]);
    expect(writes.some(event => event.table === table)).toBe(false);
  }
  expect(fixture.events.findIndex(event => event.kind === "notification")).toBeGreaterThan(fixture.events.findIndex(event => event.kind === "commit"));
}

function expectMaxEmail(route: Route) {
  expect(mocks.sendDirectEmail).toHaveBeenCalledTimes(1);
  expect(mocks.sendDirectEmail).toHaveBeenCalledWith({
    toEmail: maxEmail, toName: "Synthetic Payee",
    subject: "JLT Group — Commission Payment Synthetic week",
    html: renderRemittanceAgentEmail("Synthetic Payee", expectedNotification(route)),
  });
}

function expectVerifiedMaxRecipientReads() {
  const identityReads = fixture.events.filter(event => event.kind === "read" && !event.join);
  expect(identityReads.some(event => event.table === "users" && event.params.length === 2 && event.params[0] === maxPrimaryId && event.params[1] === maxPayeeId)).toBe(true);
  expect(identityReads.filter(event => event.table === "staff_access_audit")).toEqual([
    expect.objectContaining({ limit: 2, params: [maxPrimaryId, maxPayeeId, "duplicate_admin_login_retired"] }),
  ]);
  expect(identityReads.filter(event => event.table === "agent_record_merges")).toEqual([
    expect.objectContaining({ limit: 1, params: [maxPrimaryId, maxPayeeId, maxPrimaryId, maxPayeeId] }),
  ]);
  expect(recipientReads().map(event => event.params)).toEqual([[maxPrimaryId], [maxPayeeId]]);
  for (const read of recipientReads()) {
    expect(read.fields).toEqual({ portalStatus: schema.users.portalStatus, agentStatus: schema.agentCrmProfiles.agentStatus });
    expect(read.limit).toBe(1);
    expect(fixture.events.indexOf(read)).toBeGreaterThan(fixture.events.findIndex(event => event.kind === "notification"));
  }
}

describe.each(routes)("actual %s verified Max email-only routing", route => {
  it.each([null, "stale-max@example.invalid"])("routes saved address %j only to primary 47's approved email", async savedEmail => {
    configureMaxPayee(savedEmail);
    const result = await executeMax(route);
    expectMaxPublicationAndFinance(route, result);
    expectVerifiedMaxRecipientReads();
    expectMaxEmail(route);
    expect(fixture.events.findIndex(event => event.kind === "email")).toBeGreaterThan(fixture.events.indexOf(recipientReads().at(-1)!));
  });

  it.each(["legacy portal", "primary portal", "legacy CRM", "primary CRM"])("suppresses %s cancellation without changing finance or falling back to CSV", async variation => {
    const { retired, retiredProfile, primary, primaryProfile } = configureMaxPayee();
    if (variation === "legacy portal") retired.portalStatus = "cancelled";
    else if (variation === "primary portal") primary.portalStatus = "cancelled";
    else if (variation === "legacy CRM") retiredProfile.agentStatus = " cancelled ";
    else primaryProfile.agentStatus = "CANCELLED";
    const result = await executeMax(route);
    expectMaxPublicationAndFinance(route, result);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
    if (variation.endsWith("CRM")) expect(recipientReads().some(event => event.params[0] === (variation.startsWith("legacy") ? maxPayeeId : maxPrimaryId))).toBe(true);
  });

  it.each(["missing retired identity", "missing audit", "unverified audit", "missing primary", "wrong primary email", "inactive primary"])("fails closed for %s without using the stale line address", async variation => {
    const { primary } = configureMaxPayee();
    if (variation === "missing retired identity") mocks.createInAppNotification.mockImplementation(async () => {
      // Financial validation has already committed; current identity can still
      // disappear before the email-only read, without this route writing users.
      fixture.events.push({ kind: "notification" });
      fixture.tables.users = fixture.tables.users.filter(row => row.id !== maxPayeeId);
      fixture.original.users = structuredClone(fixture.tables.users);
    });
    else if (variation === "missing audit") fixture.tables.staff_access_audit = [];
    else if (variation === "unverified audit") {
      const audit = fixture.tables.staff_access_audit[0];
      audit.metadata = JSON.stringify({ ...JSON.parse(audit.metadata), source: "Unverified association" });
    } else if (variation === "missing primary") fixture.tables.users = fixture.tables.users.filter(row => row.id !== maxPrimaryId);
    else if (variation === "wrong primary email") primary.email = "wrong-primary@example.invalid";
    else primary.isActive = false;
    const result = await executeMax(route);
    expectMaxPublicationAndFinance(route, result);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
  });

  it("does not automatically resend or resolve identity after successful publication", async () => {
    configureMaxPayee();
    const first = await executeMax(route);
    expectMaxPublicationAndFinance(route, first);
    expectVerifiedMaxRecipientReads();
    expectMaxEmail(route);
    const published = structuredClone(fixture.tables);
    const eventCount = fixture.events.length;
    mocks.sendDirectEmail.mockClear();
    mocks.createInAppNotification.mockClear();
    mocks.updateBookingStage.mockClear();
    mocks.pushClaimStatusToOrbit.mockClear();
    const result = await execute(route);
    expect(result).toEqual({ pushed: 0, paidCount: 0, alreadyPaidCount: 0, skippedCount: 2, skipped: [
      { lineId: 66, bookingId: 44, reason: "already_pushed" }, { lineId: 67, bookingId: 45, reason: "already_pushed" },
    ], ...(route === "markBatchPaid" ? { processedCount: 0, pushedCount: 0 } : {}) });
    expect(fixture.tables).toEqual(published);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
    expect(mocks.createInAppNotification).not.toHaveBeenCalled();
    expect(mocks.updateBookingStage).not.toHaveBeenCalled();
    expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
    expect(fixture.events.slice(eventCount).some(event => ["users", "agent_crm_profiles", "staff_access_audit", "agent_record_merges"].includes(event.table))).toBe(false);
  });

  it("keeps publication, payee 760 and financial completion intact when Max's email provider fails", async () => {
    configureMaxPayee(null);
    mocks.sendDirectEmail.mockRejectedValue(new Error("Synthetic Max provider failure"));
    const result = await executeMax(route);
    expectMaxPublicationAndFinance(route, result);
    expectVerifiedMaxRecipientReads();
    expectMaxEmail(route);
  });

  it("does not perform identity or other extra recipient lookups for an ordinary financial payee", async () => {
    const result = await execute(route);
    expectCurrentRead();
    expectUnchangedPublicationAndFinance(route, result);
    expectOriginalEmail(route);
    const notificationIndex = fixture.events.findIndex(event => event.kind === "notification");
    expect(fixture.events.slice(notificationIndex).filter(event => event.kind === "read" && event.table === "users")).toEqual(recipientReads());
    expect(fixture.events.some(event => ["staff_access_audit", "agent_record_merges"].includes(event.table))).toBe(false);
  });
});
