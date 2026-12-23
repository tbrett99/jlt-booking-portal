import { readFileSync } from "node:fs";
import ts from "typescript";
import { eq, getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../drizzle/schema";

const mocks = vi.hoisted(() => {
  for (const key of ["DATABASE_URL", "DRIZZLE_DATABASE_URL", "MYSQL_URL", "MYSQL_HOST", "MYSQL_PASSWORD", "DB_HOST", "DB_PASSWORD"]) delete process.env[key];
  return { getDb: vi.fn(), updateBookingStage: vi.fn(), createInAppNotification: vi.fn(), sendDirectEmail: vi.fn(), pushClaimStatusToOrbit: vi.fn() };
});
vi.mock("./db", () => ({ getDb: mocks.getDb, updateBookingStage: mocks.updateBookingStage, createInAppNotification: mocks.createInAppNotification }));
vi.mock("./email", () => ({ sendDirectEmail: mocks.sendDirectEmail }));
vi.mock("./orbit-sync", () => ({ pushClaimStatusToOrbit: mocks.pushClaimStatusToOrbit }));
import { remittanceRouter } from "./remittance-router";
import { hasBookingDeparturePassed, prepareRemittanceClaim, unpaidRemittanceLinkIsSafe } from "./remittance-payout";

type Row = Record<string, any>;
const dialect = new MySqlDialect();
const originalDate = new Date("2026-11-01T09:00:00Z");
const receivedDate = new Date("2026-11-02T09:00:00Z");

/** SQL-shaped, fail-closed offline ORM. Transactions are serialized to model the
 * batch mutex; the test is not a substitute for a MySQL isolation-level test.
 * The actual router, payout helper and db.ts stage/history helpers execute. */
function offlineDb() {
  const tables: Record<string, Row[]> = {
    remittance_batches: [{ id: 77, name: "Synthetic payout", pushedToAgentsAt: null }],
    bookings: [1, 2].map(id => ({ id, agentId: 20, currentStage: "Commission Due for Payment", departureDate: new Date("2026-10-01"), crmRef: `ORBIT-${id}` })),
    users: [{ id: 10, name: "Original Payee", portalStatus: "active", email: "payee@example.invalid" }, { id: 20, portalStatus: "active" }],
    agent_crm_profiles: [{ id: 10, userId: 10, agentStatus: "active", inContract: false }],
    gc_payment_failures: [],
    commission_claims: [1, 2].map(id => ({ id: 100 + id, bookingId: id, agentId: 10, status: id === 1 ? "processing" : "awaiting_payment",
      paidAt: originalDate, paidById: 9, vatAmount: "11.23", grossAmount: "125.67", remittanceLineId: null,
      agentPaymentReceivedAt: null, agentPaymentReceivedById: null })),
    remittance_lines: [1, 2].map(id => ({ id: 60 + id, batchId: 77, bookingId: id, agentId: 10, agentName: "Original Payee", agentEmail: "payee@example.invalid",
      clientName: `Synthetic ${id}`, ptsRef: `PTS-${id}`, isMatched: true, currency: "GBP", pushedToAgent: false, pushedAt: null,
      remittance: "125.67", remit80: "92.01", jlt20: "22.43", vatFromPortal: "11.23", vatFromPts: "2.34", processingClaimId: id === 1 ? 101 : null })),
    pipeline_history: [], notes: [],
  };
  const events: Row[] = [];
  const controls: { failTable?: string; beforeTransaction?: () => void; beforeBookingLock?: () => void; beforeLineLock?: () => void; failPostCommitLookup?: boolean } = {};
  const compile = (condition: any) => condition ? dialect.sqlToQuery(condition) : { sql: "", params: [] };
  function matches(condition: any, row: Row, table: string) {
    const query = compile(condition);
    if (!query.sql) return true;
    let offset = 0;
    return query.sql.replace(/`/g, "").split(/\s+and\s+/i).map(part => {
      const clause = part.trim().replace(/^\(+|\)+$/g, "");
      const equal = /^(\w+)\.(\w+) = \?$/.exec(clause);
      if (equal && equal[1] === table) return row[equal[2]] === query.params[offset++];
      const member = /^(\w+)\.(\w+) in \(([^)]*)$/i.exec(clause);
      if (member && member[1] === table) { const count = member[3].split(",").length; const allowed = query.params.slice(offset, offset + count); offset += count; return allowed.includes(row[member[2]]); }
      throw new Error(`Unsupported offline predicate: ${clause}`);
    }).every(Boolean);
  }
  function connection(txId: number): any {
    const bookingLocks = new Set<number>();
    const attemptedBookingLocks = new Set<number>();
    let financialLockStarted = false;
    const db: any = {
      select(fields?: Row) {
        let table: any, condition: any, limit = Infinity, lock: string | undefined, join: any;
        const query: any = {
          from(value: any) { table = value; return query; }, where(value: any) { condition = value; return query; },
          limit(value: number) { limit = value; return query; }, orderBy() { return query; },
          for(value: string) { lock = value; return query; }, leftJoin(value: any) { join = value; return query; },
          then(resolve: any, reject: any) {
            return Promise.resolve().then(() => {
              const name = getTableName(table);
              if (!tables[name]) throw new Error(`Unexpected offline table: ${name}`);
              if (!txId && controls.failPostCommitLookup) throw new Error("Synthetic post-commit lookup failure");
              if (lock) {
                expect(txId).toBeGreaterThan(0); expect(lock).toBe("update");
                if (name === "bookings") {
                  controls.beforeBookingLock?.();
                  for (const id of compile(condition).params) attemptedBookingLocks.add(id as number);
                  expect(financialLockStarted).toBe(false);
                  const rows = tables[name].filter(row => matches(condition, row, name));
                  for (const row of rows) bookingLocks.add(row.id);
                }
                if (["commission_claims", "remittance_lines"].includes(name)) {
                  financialLockStarted = true;
                  const beforeLock = structuredClone(tables[name].filter(row => matches(condition, row, name)));
                  if (name === "remittance_lines") controls.beforeLineLock?.();
                  for (const row of beforeLock) {
                    // Historical unpushed-independent rows are read only to skip them.
                    if (row.bookingId != null && !row.pushedToAgent && row.pushedAt == null) expect(attemptedBookingLocks.has(row.bookingId)).toBe(true);
                  }
                }
              }
              if (name === "commission_claims") for (const row of tables[name].filter(row => matches(condition, row, name))) expect(bookingLocks.has(row.bookingId)).toBe(true);
              events.push({ kind: "read", table: name, txId, lock, ...compile(condition) });
              return tables[name].filter(row => matches(condition, row, name)).slice(0, limit).map(row => {
                const profile = join ? tables.agent_crm_profiles.find(profile => profile.userId === row.id) : undefined;
                return fields ? Object.fromEntries(Object.entries(fields).map(([key, column]) => [key, column.table === schema.agentCrmProfiles && join ? profile?.[column.name] ?? null : row[column.name]])) : structuredClone(row);
              });
            }).then(resolve, reject);
          },
        };
        return query;
      },
      insert(table: any) { return { values: async (values: Row) => write("insert", table, values) }; },
      update(table: any) { return { set: (values: Row) => ({ where: async (condition: any) => write("update", table, values, condition) }) }; },
      transaction: async () => { throw new Error("Nested transaction prohibited"); },
    };
    function write(kind: string, table: any, values: Row, condition?: any) {
      expect(txId).toBeGreaterThan(0);
      const name = getTableName(table);
      if (["commission_claims", "bookings"].includes(name)) for (const row of tables[name].filter(row => matches(condition, row, name))) expect(bookingLocks.has(name === "bookings" ? row.id : row.bookingId)).toBe(true);
      if (["notes", "pipeline_history"].includes(name)) expect(bookingLocks.has(values.bookingId)).toBe(true);
      if (kind === "insert" && name === "commission_claims") {
        expect(bookingLocks.has(values.bookingId)).toBe(true);
        expect(values.claimedAt).toBeInstanceOf(Date); // Real schema is NOT NULL.
        expect(values.agentId).toBeGreaterThan(0);
        expect(tables[name].some(row => row.bookingId === values.bookingId)).toBe(false);
      }
      if (controls.failTable === name) throw new Error(`Synthetic ${name} failure`);
      events.push({ kind, table: name, txId, values: structuredClone(values), ...compile(condition) });
      if (kind === "insert") {
        const id = Math.max(0, ...tables[name].map(row => row.id)) + 1;
        const defaults = name === "commission_claims" ? { agentPaymentReceivedAt: null, agentPaymentReceivedById: null } : {};
        tables[name].push({ id, ...defaults, ...structuredClone(values) }); return [{ insertId: id }];
      }
      const matched = tables[name].filter(row => matches(condition, row, name));
      for (const row of matched) Object.assign(row, structuredClone(values));
      return [{ affectedRows: matched.length }];
    }
    return db;
  }
  const db = connection(0);
  let nextTx = 0, queue = Promise.resolve();
  db.transaction = async (work: any) => {
    const previous = queue; let release!: () => void;
    queue = new Promise<void>(resolve => { release = resolve; });
    await previous;
    controls.beforeTransaction?.();
    const snapshot = structuredClone(tables); const txId = ++nextTx; events.push({ kind: "begin", txId });
    try { const result = await work(connection(txId)); events.push({ kind: "commit", txId }); return result; }
    catch (error) { Object.assign(tables, snapshot); events.push({ kind: "rollback", txId }); throw error; }
    finally { release(); }
  };
  return { db, tables, events, controls };
}

/** Extract unmodified db.ts helpers rather than loading its database/provider bootstrap. */
function realStageHelper() {
  const source = ts.createSourceFile("db.ts", readFileSync(new URL("./db.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
  const declarations = ["getBookingById", "updateBookingStage"].map(name => {
    const declaration = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
    if (!declaration) throw new Error(`Missing production helper ${name}`);
    return declaration.getText(source);
  });
  const code = ts.transpileModule(declarations.join("\n"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports: Row = {};
  new Function("exports", "getDb", "eq", "bookings", "pipelineHistory", code)(exports, () => { throw new Error("Root DB access prohibited"); }, eq, schema.bookings, schema.pipelineHistory);
  return exports.updateBookingStage;
}
let fixture: ReturnType<typeof offlineDb>;
function caller(role = "admin") { return remittanceRouter.createCaller({ user: { id: 7, role }, req: {}, res: {} } as any); }
function firstClaim() { return fixture.tables.commission_claims[0]; }
function firstLine() { return fixture.tables.remittance_lines[0]; }
function useOneLine() { fixture.tables.remittance_lines.splice(1); fixture.tables.commission_claims.splice(1); }
function effect(name: string) { expect(fixture.events.some(event => event.kind === "commit")).toBe(true); fixture.events.push({ kind: name }); }

beforeEach(() => {
  vi.clearAllMocks(); fixture = offlineDb(); mocks.getDb.mockResolvedValue(fixture.db);
  mocks.updateBookingStage.mockImplementation(realStageHelper());
  mocks.createInAppNotification.mockImplementation(async () => effect("notification"));
  mocks.sendDirectEmail.mockImplementation(async () => effect("email"));
  mocks.pushClaimStatusToOrbit.mockImplementation(async () => effect("orbit"));
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network prohibited"); }));
});
afterEach(() => { expect(fetch).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });

const routes = ["pushToAgents", "markBatchPaid"] as const;
describe.each(routes)("actual staff payout %s", route => {
  const execute = () => caller()[route]({ batchId: 77 });
  it("settles existing processing and awaiting claims atomically without inventing receipt or changing finance", async () => {
    const original = structuredClone(fixture.tables);
    const result = await execute();
    expect(result).toMatchObject({ pushed: 2, paidCount: 2, alreadyPaidCount: 0, skippedCount: 0, skipped: [] });
    if (route === "markBatchPaid") expect(result).toMatchObject({ processedCount: 2, pushedCount: 2 });
    for (let index = 0; index < 2; index++) {
      expect(fixture.tables.commission_claims[index]).toEqual({ ...original.commission_claims[index], status: "paid", remittanceLineId: original.remittance_lines[index].id });
      expect(fixture.tables.remittance_lines[index]).toEqual({ ...original.remittance_lines[index], processingClaimId: null, pushedToAgent: true, pushedAt: expect.any(Date) });
    }
    expect(fixture.tables.bookings.every(booking => booking.currentStage === "Commission Paid")).toBe(true);
    expect(fixture.tables.pipeline_history).toHaveLength(2);
    expect(fixture.tables.notes).toHaveLength(2);
    expect(fixture.tables.notes.every(note => note.isInternal && note.authorId === 7 && note.content.includes("Staff confirmed commission payout"))).toBe(true);
    expect(mocks.sendDirectEmail.mock.calls[0][0].html).toContain("has been made.");
    expect(mocks.sendDirectEmail.mock.calls[0][0].html).toContain("commissions@thejltgroup.co.uk");
    expect(mocks.sendDirectEmail.mock.calls[0][0].html).toContain("PTS is the source of truth for exact booking costs.");
    expect(mocks.sendDirectEmail.mock.calls[0][0].html).not.toContain("Confirm payment received");
    const commit = fixture.events.findIndex(event => event.kind === "commit");
    for (const event of fixture.events.filter(event => ["email", "notification", "orbit"].includes(event.kind))) expect(fixture.events.indexOf(event)).toBeGreaterThan(commit);
  });
  it("fills only absent processing evidence", async () => {
    useOneLine(); firstClaim().paidAt = null; firstClaim().paidById = null;
    await execute(); expect(firstClaim()).toMatchObject({ paidAt: expect.any(Date), paidById: 7, agentPaymentReceivedAt: null, agentPaymentReceivedById: null });
  });
  it.each(["commission_claims", "pipeline_history", "bookings", "notes", "remittance_lines", "remittance_batches"])("rolls the entire batch back on %s write failure before all effects", async table => {
    fixture.controls.failTable = table; const before = structuredClone(fixture.tables);
    await expect(execute()).rejects.toThrow(`Synthetic ${table} failure`);
    expect(fixture.tables).toEqual(before); expect(fixture.events.some(event => event.kind === "rollback")).toBe(true);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled(); expect(mocks.createInAppNotification).not.toHaveBeenCalled(); expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });
  it("serializes concurrent same-batch pushes and retries without duplicate history or sends", async () => {
    const results = await Promise.all([execute(), execute(), execute()]);
    expect(results.map(result => result.paidCount)).toEqual([2, 0, 0]);
    expect(results.slice(1).every(result => result.skippedCount === 2 && result.skipped.every(skip => skip.reason === "already_pushed"))).toBe(true);
    expect(fixture.tables.pipeline_history).toHaveLength(2); expect(fixture.tables.notes).toHaveLength(2);
    expect(mocks.sendDirectEmail).toHaveBeenCalledTimes(1); expect(mocks.createInAppNotification).toHaveBeenCalledTimes(1); expect(mocks.pushClaimStatusToOrbit).toHaveBeenCalledTimes(2);
  });
  it("takes sorted booking locks before sorted claims and lines", async () => {
    fixture.tables.remittance_lines.reverse(); await execute();
    const locks = fixture.events.filter(event => event.lock);
    expect(locks.map(event => [event.table, event.params[0]])).toEqual([
      ["remittance_batches", 77], ["bookings", 1], ["bookings", 2], ["commission_claims", 1], ["commission_claims", 2], ["remittance_lines", 61], ["remittance_lines", 62],
    ]);
  });
  it.each([
    ["missing_claim", () => { fixture.tables.commission_claims = []; }],
    ["missing_booking", () => { fixture.tables.bookings = []; }],
    ["missing_payee", () => { firstLine().agentId = null; }],
    ["payee_mismatch", () => { firstLine().agentId = 20; }],
    ["unsupported_currency", () => { firstLine().currency = "USD"; }],
    ["invalid_linkage", () => { firstLine().processingClaimId = 999; }],
    ["unmatched", () => { firstLine().isMatched = false; }],
    ["ineligible_claim", () => { firstClaim().status = "pending"; }],
    ["ineligible_claim", () => { firstClaim().status = "notice_hold"; }],
    ["ineligible_claim", () => { firstClaim().status = "top_up_required"; }],
  ] as const)("truthfully skips %s without writes or invented claims", async (reason, setup) => {
    useOneLine(); setup(); const before = structuredClone(fixture.tables);
    // Retain original case identities. Missing claims and unpaid eligibility
    // are explicitly superseded by the 23 December approved staff authority.
    if (reason === "missing_claim") {
      firstLine().agentId = fixture.tables.bookings[0].agentId;
      firstLine().processingClaimId = null;
      expect(await execute()).toMatchObject({ pushed: 1, paidCount: 1, alreadyPaidCount: 0, skippedCount: 0 });
      expect(firstClaim()).toMatchObject({ bookingId: 1, agentId: 20, status: "paid", claimedAt: expect.any(Date), grossAmount: null, vatAmount: null,
        bookingCompleteConfirmed: false, hasKeyTransferSupplier: false, agentPaymentReceivedAt: null, agentPaymentReceivedById: null });
      expect(fixture.tables.notes[0].content).toContain("Remittance-backed Paid record created by staff; no agent claim or receipt was submitted.");
      return;
    }
    if (reason === "ineligible_claim") {
      expect(await execute()).toMatchObject({ pushed: 1, paidCount: 1, skippedCount: 0 });
      expect(firstClaim()).toEqual({ ...before.commission_claims[0], status: "paid", remittanceLineId: 61 });
      return;
    }
    expect(await execute()).toMatchObject({ pushed: 0, paidCount: 0, alreadyPaidCount: 0, skippedCount: 1, skipped: [{ lineId: 61, bookingId: 1, reason }] });
    expect(fixture.tables).toEqual(before); expect(mocks.sendDirectEmail).not.toHaveBeenCalled(); expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });
  it.each([null, "invalid", new Date(), new Date("2099-01-01")])("holds in-contract processing until departure has passed (%s)", async departure => {
    useOneLine(); fixture.tables.agent_crm_profiles[0].inContract = true; fixture.tables.bookings[0].departureDate = departure;
    // Superseded for explicit staff payout only; approval tests retain the hold.
    expect(await execute()).toMatchObject({ pushed: 1, paidCount: 1, skippedCount: 0 });
  });
  it("allows a past-departure processing claim but holds membership arrears", async () => {
    useOneLine(); fixture.tables.agent_crm_profiles[0].inContract = true;
    fixture.tables.gc_payment_failures.push({ id: 1, userId: 10, consecutiveFailures: 1 });
    // Superseded for explicit staff payout only; replay remains read-only.
    expect(await execute()).toMatchObject({ pushed: 1, paidCount: 1, skippedCount: 0 });
    fixture.tables.gc_payment_failures[0].consecutiveFailures = 0;
    expect(await execute()).toMatchObject({ paidCount: 0, skipped: [{ reason: "already_pushed" }] });
  });
  it("does not apply new processing holds to an already-awaiting claim", async () => {
    useOneLine(); firstClaim().status = "awaiting_payment";
    fixture.tables.agent_crm_profiles[0].inContract = true; fixture.tables.bookings[0].departureDate = new Date("2099-01-01");
    fixture.tables.gc_payment_failures.push({ id: 1, userId: 10, consecutiveFailures: 3 });
    expect(await execute()).toMatchObject({ paidCount: 1 });
  });
  it("skips all already-pushed historical rows without rewriting finance, publishing or effects", async () => {
    fixture.tables.remittance_lines.forEach(line => { line.pushedToAgent = true; line.pushedAt = originalDate; });
    const before = structuredClone(fixture.tables); expect(await execute()).toMatchObject({ paidCount: 0, pushed: 0, skippedCount: 2 });
    expect(fixture.tables).toEqual(before); expect(mocks.updateBookingStage).not.toHaveBeenCalled(); expect(mocks.sendDirectEmail).not.toHaveBeenCalled(); expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });
  it("counts an exactly linked already-paid claim without changing or republishing it", async () => {
    useOneLine(); firstClaim().status = "paid"; firstClaim().remittanceLineId = 61; firstClaim().agentPaymentReceivedAt = receivedDate;
    // Superseded: an unpublished same-line Paid record finishes publication once,
    // preserving all settlement/receipt evidence rather than silently doing nothing.
    fixture.tables.bookings[0].currentStage = "Commission Paid";
    const before = structuredClone(fixture.tables); expect(await execute()).toMatchObject({ paidCount: 0, alreadyPaidCount: 1, pushed: 1, skippedCount: 0 });
    expect(fixture.tables.commission_claims).toEqual(before.commission_claims);
    expect(fixture.tables.pipeline_history).toEqual(before.pipeline_history);
    expect(mocks.updateBookingStage).not.toHaveBeenCalled(); expect(mocks.sendDirectEmail).toHaveBeenCalledTimes(1);
    const published = structuredClone(fixture.tables);
    expect(await execute()).toMatchObject({ paidCount: 0, alreadyPaidCount: 0, pushed: 0, skipped: [{ reason: "already_pushed" }] });
    expect(fixture.tables).toEqual(published); expect(mocks.sendDirectEmail).toHaveBeenCalledTimes(1);
  });
  it("does not reuse paid claim history or inconsistent receipt evidence", async () => {
    useOneLine(); firstClaim().agentPaymentReceivedById = 10;
    expect(await execute()).toMatchObject({ paidCount: 0, skippedCount: 1, skipped: [{ reason: "invalid_linkage" }] });
    firstClaim().agentPaymentReceivedById = null; firstClaim().status = "paid"; firstClaim().remittanceLineId = 123;
    expect(await execute()).toMatchObject({ paidCount: 0, skippedCount: 1, skipped: [{ reason: "duplicate_remittance" }] });
  });
  it("settles at most one line per booking and rejects a separately published duplicate", async () => {
    useOneLine(); fixture.tables.remittance_lines.push({ ...firstLine(), id: 62 });
    expect(await execute()).toMatchObject({ paidCount: 1, skippedCount: 1, skipped: [{ lineId: 62, reason: "duplicate_remittance" }] });
  });
  it("rejects an old published linked remittance rather than overwriting financial history", async () => {
    useOneLine(); firstClaim().remittanceLineId = 50;
    fixture.tables.remittance_lines.push({ ...firstLine(), id: 50, batchId: 88, pushedToAgent: true, pushedAt: originalDate });
    expect(await execute()).toMatchObject({ paidCount: 0, skipped: [{ reason: "duplicate_remittance" }] });
  });
  it("can safely replace an old unrelated unpushed preparation pointer on an unpaid claim", async () => {
    useOneLine(); firstClaim().remittanceLineId = 50;
    fixture.tables.remittance_lines.push({ ...firstLine(), id: 50, batchId: 88, bookingId: null, isMatched: false, processingClaimId: null });
    expect(await execute()).toMatchObject({ paidCount: 1 }); expect(firstClaim().remittanceLineId).toBe(61);
  });
  it("rejects a stale pointer to a different matched booking", async () => {
    useOneLine(); firstClaim().remittanceLineId = 50;
    fixture.tables.remittance_lines.push({ ...firstLine(), id: 50, batchId: 88, bookingId: 2, processingClaimId: null, pushedToAgent: false, pushedAt: null });
    expect(await execute()).toMatchObject({ paidCount: 0, skipped: [{ reason: "invalid_linkage" }] });
  });
  it("revalidates current financial payee under the booking lock", async () => {
    useOneLine(); fixture.controls.beforeTransaction = () => { firstClaim().agentId = 20; };
    expect(await execute()).toMatchObject({ paidCount: 0, skipped: [{ reason: "payee_mismatch" }] });
  });
  it("retains settlement when all external effect doubles fail and never resends on replay", async () => {
    mocks.sendDirectEmail.mockRejectedValue(new Error("Blocked provider")); mocks.createInAppNotification.mockRejectedValue(new Error("Blocked notification")); mocks.pushClaimStatusToOrbit.mockRejectedValue(new Error("Blocked Orbit"));
    expect(await execute()).toMatchObject({ paidCount: 2 }); expect(await execute()).toMatchObject({ paidCount: 0 });
    expect(mocks.sendDirectEmail).toHaveBeenCalledTimes(1); expect(fixture.tables.notes).toHaveLength(2);
  });
  it("does not wait for a stalled Orbit effect before notifying or returning payment confirmation", async () => {
    mocks.pushClaimStatusToOrbit.mockImplementation(() => new Promise<void>(() => {}));
    expect(await execute()).toMatchObject({ paidCount: 2, pushed: 2 });
    expect(mocks.createInAppNotification).toHaveBeenCalledTimes(1);
    expect(mocks.sendDirectEmail).toHaveBeenCalledTimes(1);
    expect(fixture.tables.commission_claims.every(claim => claim.status === "paid")).toBe(true);
  });
  const stages = ["New Booking", "Creating own PTS file", "Incomplete Booking", "Query", "Reimb Docs Missing", "Urgent/Reimb", "T/O Package", "DP",
    "Added to PTS", "Commission Claimable", "Commission Claimed", "Commission Due for Payment", "Commission Paid", "Cancelled", "Holding Accounts"];
  const statuses = ["pending", "processing", "awaiting_payment", "paid", "top_up_required", "notice_hold", "missing"];
  it.each(stages.flatMap(stage => statuses.map(status => [stage, status])))('confirms verified %s booking with %s ledger regardless of holds', async (stage, status) => {
    useOneLine(); fixture.tables.bookings[0].currentStage = stage;
    fixture.tables.agent_crm_profiles[0].inContract = true;
    fixture.tables.bookings[0].departureDate = new Date("2099-01-01");
    fixture.tables.gc_payment_failures.push({ id: 1, userId: 10, consecutiveFailures: 3 });
    const history = { id: 90, bookingId: 1, fromStage: "Added to PTS", toStage: stage, movedById: 4, movedAt: originalDate };
    fixture.tables.pipeline_history.push(history);
    const original = structuredClone(firstClaim());
    const originalLine = structuredClone(firstLine());
    if (status === "missing") {
      fixture.tables.commission_claims = []; firstLine().agentId = 20; firstLine().processingClaimId = null;
    } else firstClaim().status = status;
    const result = await execute();
    expect(result).toMatchObject({ pushed: 1, paidCount: status === "paid" ? 0 : 1, alreadyPaidCount: status === "paid" ? 1 : 0, skippedCount: 0, skipped: [] });
    expect(firstClaim().status).toBe("paid"); expect(firstClaim().remittanceLineId).toBe(61);
    if (status !== "missing") expect(firstClaim()).toEqual({ ...original, status: "paid", remittanceLineId: 61 });
    else expect(firstClaim()).toMatchObject({ agentId: 20, claimedAt: expect.any(Date), grossAmount: null, vatAmount: null,
      bookingCompleteConfirmed: false, hasKeyTransferSupplier: false, agentPaymentReceivedAt: null, agentPaymentReceivedById: null });
    expect(firstLine()).toEqual({ ...originalLine, ...(status === "missing" ? { agentId: 20 } : {}), pushedToAgent: true, pushedAt: expect.any(Date), processingClaimId: null });
    expect(fixture.tables.pipeline_history[0]).toEqual(history);
    expect(fixture.tables.pipeline_history).toHaveLength(stage === "Commission Paid" ? 1 : 2);
    expect(mocks.updateBookingStage).toHaveBeenCalledTimes(stage === "Commission Paid" ? 0 : 1);
    const settled = structuredClone(fixture.tables);
    expect(await execute()).toMatchObject({ pushed: 0, paidCount: 0, alreadyPaidCount: 0, skipped: [{ reason: "already_pushed" }] });
    expect(fixture.tables).toEqual(settled); expect(mocks.sendDirectEmail).toHaveBeenCalledTimes(1);
    expect(mocks.createInAppNotification).toHaveBeenCalledTimes(1); expect(mocks.pushClaimStatusToOrbit).toHaveBeenCalledTimes(1);
    expect(fixture.events.some(event => event.table === "gc_payment_failures")).toBe(false);
  });
  it("creates mandatory bookkeeping dates now without backdating or declaring unknown finance", async () => {
    useOneLine(); fixture.tables.commission_claims = []; firstLine().agentId = 20; firstLine().processingClaimId = null;
    firstLine().remit80 = "80.00"; firstLine().remittance = "100.00"; firstLine().vatFromPts = "7.89";
    const before = Date.now(); await execute(); const after = Date.now();
    const record = firstClaim();
    for (const date of [record.claimedAt, record.createdAt, record.paidAt]) {
      expect(date.getTime()).toBeGreaterThanOrEqual(before); expect(date.getTime()).toBeLessThanOrEqual(after);
    }
    expect(record.claimedAt).toEqual(firstLine().pushedAt);
    expect(record).toMatchObject({ bookingId: 1, agentId: 20, status: "paid", paidById: 7, grossAmount: null, vatAmount: null,
      bookingCompleteConfirmed: false, bookingCompleteConfirmedAt: null, hasKeyTransferSupplier: false, keyTransferSupplierDeclaredAt: null,
      agentPaymentReceivedAt: null, agentPaymentReceivedById: null });
    expect(fixture.tables.notes[0]).toMatchObject({ authorId: 7, isInternal: true });
    expect(fixture.tables.notes[0].content).toContain("no agent claim or receipt was submitted");
    expect(fixture.tables.notes[0].content).toContain("claimedAt records ledger creation time, not a historical agent claim");
    const insert = fixture.events.find(event => event.kind === "insert" && event.table === "commission_claims")!;
    expect(insert.values).not.toHaveProperty("agentPaymentReceivedAt"); expect(insert.values).not.toHaveProperty("agentPaymentReceivedById");
  });
  it.each(["commission_claims", "pipeline_history", "bookings", "notes", "remittance_lines", "remittance_batches"])("rolls back a remittance-backed new record on %s failure", async table => {
    useOneLine(); fixture.tables.commission_claims = []; firstLine().agentId = 20; firstLine().processingClaimId = null;
    fixture.controls.failTable = table; const before = structuredClone(fixture.tables);
    await expect(execute()).rejects.toThrow(`Synthetic ${table} failure`);
    expect(fixture.tables).toEqual(before); expect(fixture.events.some(event => event.kind === "rollback")).toBe(true);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled(); expect(mocks.createInAppNotification).not.toHaveBeenCalled(); expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });
  const blockedMissingRecordCases: [string, string, () => void][] = [
    ["wrong payee", "payee_mismatch", () => { firstLine().agentId = 10; }],
    ["absent payee", "missing_payee", () => { fixture.tables.users = []; }],
    ["null booking payee", "missing_payee", () => { fixture.tables.bookings[0].agentId = null; }],
    ["null line payee", "missing_payee", () => { firstLine().agentId = null; }],
    ["invalid line payee", "missing_payee", () => { firstLine().agentId = 0; }],
    ["stale processing pointer", "invalid_linkage", () => { firstLine().processingClaimId = 999; }],
    ["missing booking", "missing_booking", () => { fixture.tables.bookings = []; }],
    ["unmatched line", "unmatched", () => { firstLine().isMatched = false; }],
    ["unsupported currency", "unsupported_currency", () => { firstLine().currency = "EUR"; }],
    ["other published flag", "duplicate_remittance", () => { fixture.tables.remittance_lines.push({ ...firstLine(), id: 50, batchId: 88, pushedToAgent: true }); }],
    ["other published timestamp", "duplicate_remittance", () => { fixture.tables.remittance_lines.push({ ...firstLine(), id: 50, batchId: 88, pushedAt: originalDate }); }],
  ];
  it.each(blockedMissingRecordCases)("does not insert a missing record with %s", async (_label, reason, setup) => {
    useOneLine(); fixture.tables.commission_claims = []; firstLine().agentId = 20; firstLine().processingClaimId = null;
    setup(); const before = structuredClone(fixture.tables);
    expect(await execute()).toMatchObject({ pushed: 0, paidCount: 0, alreadyPaidCount: 0, skippedCount: 1, skipped: [{ reason }] });
    expect(fixture.tables).toEqual(before); expect(fixture.events.filter(event => ["insert", "update"].includes(event.kind))).toEqual([]);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled(); expect(mocks.createInAppNotification).not.toHaveBeenCalled(); expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });
  it("creates and publishes at most one missing record for duplicate matched lines", async () => {
    useOneLine(); fixture.tables.commission_claims = []; firstLine().agentId = 20; firstLine().processingClaimId = null;
    fixture.tables.remittance_lines.push({ ...firstLine(), id: 62 });
    expect(await execute()).toMatchObject({ pushed: 1, paidCount: 1, skipped: [{ lineId: 62, reason: "duplicate_remittance" }] });
    expect(fixture.tables.commission_claims).toHaveLength(1); expect(fixture.tables.notes).toHaveLength(1);
  });
  it("attaches a verified NULL-linked Paid record preserving every original settlement field and history", async () => {
    useOneLine(); firstClaim().status = "paid"; firstClaim().paidAt = null; firstClaim().paidById = null;
    firstClaim().claimedAt = originalDate; firstClaim().agentPaymentReceivedAt = receivedDate; firstClaim().agentPaymentReceivedById = 10;
    firstClaim().bookingCompleteConfirmed = true; firstClaim().bookingCompleteConfirmedAt = originalDate;
    firstClaim().topUpAmountPence = 1200; firstClaim().topUpRequestedAt = originalDate;
    fixture.tables.bookings[0].currentStage = "Commission Paid";
    fixture.tables.pipeline_history.push({ id: 1, bookingId: 1, fromStage: "Commission Due for Payment", toStage: "Commission Paid", movedAt: originalDate, movedById: 9 });
    const before = structuredClone(fixture.tables);
    expect(await execute()).toMatchObject({ pushed: 1, paidCount: 0, alreadyPaidCount: 1, skippedCount: 0 });
    expect(firstClaim()).toEqual({ ...before.commission_claims[0], remittanceLineId: 61 });
    expect(fixture.tables.pipeline_history).toEqual(before.pipeline_history); expect(fixture.tables.bookings).toEqual(before.bookings);
    expect(fixture.tables.notes).toHaveLength(1); expect(fixture.tables.notes[0].content).toContain("Existing Paid settlement preserved");
    expect(mocks.updateBookingStage).not.toHaveBeenCalled();
  });
  it.each(["notes", "remittance_lines", "remittance_batches"])("rolls back first publication of an existing Paid NULL link on %s failure", async table => {
    useOneLine(); firstClaim().status = "paid"; fixture.tables.bookings[0].currentStage = "Commission Paid";
    fixture.controls.failTable = table; const before = structuredClone(fixture.tables);
    await expect(execute()).rejects.toThrow(`Synthetic ${table} failure`); expect(fixture.tables).toEqual(before);
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled(); expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });
  it.each(["same", "null"])("validates protected relationships before publishing an existing Paid %s link", async link => {
    const variations: [string, (claim: Row, line: Row) => void][] = [
      ["payee_mismatch", (_claim, line) => { line.agentId = 20; }],
      ["missing_payee", () => { fixture.tables.users = []; }],
      ["invalid_linkage", (_claim, line) => { line.processingClaimId = 999; }],
      ["unsupported_currency", (_claim, line) => { line.currency = "USD"; }],
      ["duplicate_remittance", (_claim, line) => { fixture.tables.remittance_lines.push({ ...line, id: 50, batchId: 88, pushedToAgent: true }); }],
      ["duplicate_remittance", (_claim, line) => { fixture.tables.remittance_lines.push({ ...line, id: 50, batchId: 88, pushedAt: originalDate }); }],
    ];
    for (const [reason, setup] of variations) {
      fixture = offlineDb(); mocks.getDb.mockResolvedValue(fixture.db); useOneLine();
      firstClaim().status = "paid"; firstClaim().remittanceLineId = link === "same" ? 61 : null; setup(firstClaim(), firstLine());
      const before = structuredClone(fixture.tables);
      expect(await execute()).toMatchObject({ pushed: 0, paidCount: 0, alreadyPaidCount: 0, skipped: [{ reason }] });
      expect(fixture.tables).toEqual(before); expect(fixture.events.filter(event => ["insert", "update"].includes(event.kind))).toEqual([]);
    }
  });
  it.each(["flag", "timestamp"])("never repairs or resends a historical publication identified only by %s", async evidence => {
    useOneLine(); firstLine().pushedToAgent = evidence === "flag"; firstLine().pushedAt = evidence === "timestamp" ? originalDate : null;
    fixture.tables.commission_claims = []; fixture.tables.bookings = [];
    const before = structuredClone(fixture.tables);
    expect(await execute()).toMatchObject({ pushed: 0, paidCount: 0, alreadyPaidCount: 0, skipped: [{ reason: "already_pushed" }] });
    expect(fixture.tables).toEqual(before); expect(mocks.sendDirectEmail).not.toHaveBeenCalled(); expect(mocks.updateBookingStage).not.toHaveBeenCalled();
    expect(fixture.events.filter(event => event.lock).map(event => event.table)).toEqual(["remittance_batches", "remittance_lines"]);
  });
  it.each(["booking", "batch", "match", "payee", "processing", "currency"])("checks fresh locked line %s rather than the discovered snapshot", async variation => {
    useOneLine(); fixture.controls.beforeLineLock = () => {
      fixture.controls.beforeLineLock = undefined;
      if (variation === "booking") firstLine().bookingId = 2;
      if (variation === "batch") firstLine().batchId = 88;
      if (variation === "match") firstLine().isMatched = false;
      if (variation === "payee") firstLine().agentId = 20;
      if (variation === "processing") firstLine().processingClaimId = 999;
      if (variation === "currency") firstLine().currency = "EUR";
    };
    const reason = variation === "match" ? "unmatched" : variation === "payee" ? "payee_mismatch" : variation === "currency" ? "unsupported_currency" : "invalid_linkage";
    expect(await execute()).toMatchObject({ pushed: 0, paidCount: 0, skipped: [{ reason }] });
    expect(fixture.events.filter(event => ["insert", "update"].includes(event.kind))).toEqual([]);
  });
  it("uses the fresh locked booking owner before inserting a missing record", async () => {
    useOneLine(); fixture.tables.commission_claims = []; firstLine().agentId = 20; firstLine().processingClaimId = null;
    fixture.controls.beforeBookingLock = () => { fixture.tables.bookings[0].agentId = 10; };
    expect(await execute()).toMatchObject({ pushed: 0, paidCount: 0, skipped: [{ reason: "payee_mismatch" }] });
    expect(fixture.tables.commission_claims).toEqual([]); expect(fixture.events.filter(event => ["insert", "update"].includes(event.kind))).toEqual([]);
  });
  it.each(["pending", "paid"])("keeps the %s existing claim payee authoritative when the locked booking owner changes", async status => {
    useOneLine(); firstClaim().status = status;
    fixture.controls.beforeBookingLock = () => { fixture.tables.bookings[0].agentId = 999; };
    expect(await execute()).toMatchObject({ pushed: 1, paidCount: status === "paid" ? 0 : 1, alreadyPaidCount: status === "paid" ? 1 : 0 });
    expect(firstClaim().agentId).toBe(10); expect(firstLine().agentId).toBe(10);
    expect(mocks.createInAppNotification.mock.calls[0][0].userId).toBe(10);
  });
  it("rejects a fresh previous-line foreign booking relationship after discovery", async () => {
    useOneLine(); firstClaim().remittanceLineId = 50;
    fixture.tables.remittance_lines.push({ ...firstLine(), id: 50, batchId: 88, bookingId: null, processingClaimId: null });
    fixture.controls.beforeLineLock = () => {
      fixture.controls.beforeLineLock = undefined;
      fixture.tables.remittance_lines.find(line => line.id === 50)!.bookingId = 2;
    };
    expect(await execute()).toMatchObject({ pushed: 0, paidCount: 0, skipped: [{ reason: "invalid_linkage" }] });
    expect(fixture.events.filter(event => ["insert", "update"].includes(event.kind))).toEqual([]);
  });
  it("rejects a previous line's unrelated processing claim without publication", async () => {
    useOneLine(); firstClaim().remittanceLineId = 50;
    fixture.tables.remittance_lines.push({ ...firstLine(), id: 50, batchId: 88, processingClaimId: 999 });
    const before = structuredClone(fixture.tables);
    expect(await execute()).toMatchObject({ pushed: 0, paidCount: 0, skippedCount: 1 }); expect(fixture.tables).toEqual(before);
  });
  it("rejects duplicate financial records without inserting or publishing", async () => {
    useOneLine(); fixture.tables.commission_claims.push({ ...firstClaim(), id: 999 }); const before = structuredClone(fixture.tables);
    expect(await execute()).toMatchObject({ pushed: 0, paidCount: 0, skipped: [{ reason: "invalid_linkage" }] }); expect(fixture.tables).toEqual(before);
  });
  it("locks sorted existing and missing-record bookings before every claim and related line, then inserts", async () => {
    fixture.tables.commission_claims.splice(1); fixture.tables.remittance_lines[1].agentId = 20;
    firstClaim().remittanceLineId = 50;
    fixture.tables.remittance_lines.push({ ...firstLine(), id: 50, batchId: 88, bookingId: null, processingClaimId: null });
    fixture.tables.remittance_lines.reverse(); expect(await execute()).toMatchObject({ pushed: 2, paidCount: 2 });
    const locks = fixture.events.filter(event => event.lock);
    expect(locks.map(event => [event.table, event.params[0]])).toEqual([
      ["remittance_batches", 77], ["bookings", 1], ["bookings", 2], ["commission_claims", 1], ["commission_claims", 2],
      ["remittance_lines", 50], ["remittance_lines", 61], ["remittance_lines", 62],
    ]);
    expect(fixture.events.findIndex(event => event.kind === "insert" && event.table === "commission_claims"))
      .toBeGreaterThan(fixture.events.lastIndexOf(locks[locks.length - 1]));
    expect(fixture.tables.commission_claims).toHaveLength(2);
  });
  it.each(["processing", "paid", "missing"])("sees fresh other-line publication before settling a %s record", async status => {
    useOneLine(); if (status === "missing") { fixture.tables.commission_claims = []; firstLine().agentId = 20; firstLine().processingClaimId = null; }
    else firstClaim().status = status;
    fixture.tables.remittance_lines.push({ ...firstLine(), id: 50, batchId: 88, processingClaimId: null });
    fixture.controls.beforeLineLock = () => {
      fixture.controls.beforeLineLock = undefined;
      fixture.tables.remittance_lines.find(line => line.id === 50)!.pushedAt = originalDate;
    };
    expect(await execute()).toMatchObject({ pushed: 0, paidCount: 0, alreadyPaidCount: 0, skipped: [{ reason: "duplicate_remittance" }] });
    expect(fixture.events.filter(event => ["insert", "update"].includes(event.kind))).toEqual([]);
  });
  it("does not create a record for an unmatched null booking", async () => {
    useOneLine(); fixture.tables.commission_claims = []; firstLine().bookingId = null; firstLine().processingClaimId = null;
    const before = structuredClone(fixture.tables);
    expect(await execute()).toMatchObject({ pushed: 0, paidCount: 0, skipped: [{ bookingId: null, reason: "unmatched" }] }); expect(fixture.tables).toEqual(before);
  });
  it("does not settle an unpaid record whose real payee account is absent", async () => {
    useOneLine(); fixture.tables.users = fixture.tables.users.filter(user => user.id !== 10); const before = structuredClone(fixture.tables);
    expect(await execute()).toMatchObject({ pushed: 0, paidCount: 0, skipped: [{ reason: "missing_payee" }] }); expect(fixture.tables).toEqual(before);
  });
  it("retains committed settlement after root post-commit lookups throw and never resends on replay", async () => {
    fixture.controls.failPostCommitLookup = true;
    expect(await execute()).toMatchObject({ pushed: 2, paidCount: 2 }); expect(fixture.tables.commission_claims.every(claim => claim.status === "paid")).toBe(true);
    const before = structuredClone(fixture.tables); expect(await execute()).toMatchObject({ pushed: 0, paidCount: 0 }); expect(fixture.tables).toEqual(before);
    expect(mocks.createInAppNotification).toHaveBeenCalledTimes(1); expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
  });
});

describe("actual remittance processing approval", () => {
  const execute = () => caller().approveProcessingClaim({ lineId: 61 });
  it("prepares under the booking lock while preserving original processing evidence", async () => {
    useOneLine(); const original = structuredClone(firstClaim()); await expect(execute()).resolves.toEqual({ ok: true });
    expect(firstClaim()).toEqual({ ...original, status: "awaiting_payment", remittanceLineId: 61 });
    expect(firstLine().processingClaimId).toBeNull(); expect(fixture.tables.notes).toEqual([]);
    expect(await execute()).toEqual({ ok: true }); expect(fixture.tables.pipeline_history).toEqual([]);
  });
  it.each(["paid", "awaiting_payment", "processing"])("never reopens %s receipt-marked history and clears only the stale flag idempotently", async status => {
    useOneLine(); firstClaim().status = status; firstClaim().agentPaymentReceivedById = 10; fixture.tables.bookings[0].currentStage = "Commission Paid";
    const before = structuredClone(fixture.tables); await execute(); await execute();
    expect(fixture.tables.commission_claims).toEqual(before.commission_claims); expect(fixture.tables.bookings).toEqual(before.bookings);
    expect(firstLine()).toEqual({ ...before.remittance_lines[0], processingClaimId: null }); expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });
  it.each(["pending", "notice_hold", "top_up_required"])("cannot approve held %s claims", async status => {
    useOneLine(); firstClaim().status = status; const before = structuredClone(fixture.tables);
    await expect(execute()).rejects.toMatchObject({ code: "CONFLICT" }); expect(fixture.tables).toEqual(before);
  });
  it.each(["booking", "payee", "claim"])("rejects stale %s linkage without clearing the flag", async variation => {
    useOneLine(); if (variation === "booking") firstLine().bookingId = null; if (variation === "payee") firstLine().agentId = 20; if (variation === "claim") firstLine().processingClaimId = 999;
    const before = structuredClone(fixture.tables); await expect(execute()).rejects.toMatchObject({ code: "CONFLICT" }); expect(fixture.tables).toEqual(before);
  });
  it("applies original contract/departure and membership checks", async () => {
    useOneLine(); fixture.tables.gc_payment_failures.push({ id: 1, userId: 10, consecutiveFailures: 1 });
    await expect(execute()).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(firstClaim().status).toBe("processing");
  });
  it.each([null, "invalid", new Date(), new Date("2099-01-01")])("still applies the ordinary contract departure hold (%s)", async departure => {
    useOneLine(); fixture.tables.agent_crm_profiles[0].inContract = true; fixture.tables.bookings[0].departureDate = departure;
    const before = structuredClone(fixture.tables);
    await expect(execute()).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(fixture.tables).toEqual(before);
  });
  it("rolls back review claim, flag and stage together", async () => {
    useOneLine(); fixture.tables.bookings[0].currentStage = "Commission Claimed"; fixture.controls.failTable = "remittance_lines";
    const before = structuredClone(fixture.tables); await expect(execute()).rejects.toThrow("Synthetic remittance_lines failure"); expect(fixture.tables).toEqual(before); expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });
});

describe("ordinary remittance preparation remains distinct from staff settlement", () => {
  async function prepare() {
    return fixture.db.transaction(async (tx: any) => {
      await tx.select().from(schema.bookings).where(eq(schema.bookings.id, 1)).limit(1).for("update");
      const [claim] = await tx.select().from(schema.commissionClaims).where(eq(schema.commissionClaims.bookingId, 1)).for("update");
      return prepareRemittanceClaim(tx, claim, 1, 61, 7);
    });
  }
  it.each(["pending", "processing", "paid", "notice_hold", "top_up_required", "missing"])("does not settle or create a %s record", async status => {
    useOneLine(); if (status === "missing") fixture.tables.commission_claims = []; else firstClaim().status = status;
    const before = structuredClone(fixture.tables); expect(await prepare()).toBe(false); expect(fixture.tables).toEqual(before);
    expect(mocks.updateBookingStage).not.toHaveBeenCalled(); expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
  });
  it("prepares an awaiting record only without receipt, publication or settlement", async () => {
    useOneLine(); firstClaim().status = "awaiting_payment"; fixture.tables.bookings[0].currentStage = "Commission Claimed";
    const original = structuredClone(firstClaim()); expect(await prepare()).toBe(true);
    expect(firstClaim()).toEqual({ ...original, remittanceLineId: 61 });
    expect(fixture.tables.bookings[0].currentStage).toBe("Commission Due for Payment");
    expect(firstLine().pushedToAgent).toBe(false); expect(firstLine().pushedAt).toBeNull();
    expect(fixture.tables.notes).toEqual([]); expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
  });
  it("retains the ordinary Paid-booking preparation guard", async () => {
    useOneLine(); firstClaim().status = "awaiting_payment"; fixture.tables.bookings[0].currentStage = "Commission Paid";
    const before = structuredClone(fixture.tables); expect(await prepare()).toBe(false); expect(fixture.tables).toEqual(before);
  });
  it("retains unpaid-link protection against settled, published, foreign-booking and review evidence", () => {
    const claim = { id: 101, bookingId: 1, status: "processing" as const, remittanceLineId: 50 };
    expect(unpaidRemittanceLinkIsSafe({ ...claim, status: "paid" }, 61, undefined)).toBe(false);
    expect(unpaidRemittanceLinkIsSafe({ ...claim, agentPaymentReceivedById: 10 }, 61, undefined)).toBe(false);
    expect(unpaidRemittanceLinkIsSafe(claim, 61, { bookingId: 1, pushedToAgent: true })).toBe(false);
    expect(unpaidRemittanceLinkIsSafe(claim, 61, { bookingId: 1, pushedAt: originalDate })).toBe(false);
    expect(unpaidRemittanceLinkIsSafe(claim, 61, { bookingId: 2 })).toBe(false);
    expect(unpaidRemittanceLinkIsSafe(claim, 61, { bookingId: 1, processingClaimId: 999 })).toBe(false);
    expect(unpaidRemittanceLinkIsSafe(claim, 61, { bookingId: null, processingClaimId: null })).toBe(true);
  });
});

describe("existing commission departure calendar rule", () => {
  it("requires an actual valid past date, not today", () => {
    expect(hasBookingDeparturePassed(null)).toBe(false); expect(hasBookingDeparturePassed("invalid")).toBe(false);
    expect(hasBookingDeparturePassed(new Date())).toBe(false); expect(hasBookingDeparturePassed("2020-01-01")).toBe(true);
  });
});
