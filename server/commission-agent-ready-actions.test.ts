import { readFileSync } from "node:fs";
import ts from "typescript";
import { TRPCError } from "@trpc/server";
import { eq, getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../drizzle/schema";

const transport = vi.hoisted(() => ({ getDb: vi.fn() }));
/** Only getDb's transport is mocked. Stage/history and original claim functions
 * are extracted unmodified to avoid importing application/provider bootstrap. */
vi.mock("./db", async () => {
  const { readFileSync } = await import("node:fs");
  const { default: ts } = await import("typescript");
  const { eq } = await import("drizzle-orm");
  const { TRPCError } = await import("@trpc/server");
  const schema = await import("../drizzle/schema");
  const source = ts.createSourceFile("db.ts", readFileSync(new URL("./db.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
  const code = ["getBookingById", "updateBookingStage", "createCommissionClaim"].map(name => {
    const declaration = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
    if (!declaration) throw new Error(`Missing real helper ${name}`);
    return declaration.getText(source);
  }).join("\n");
  const output = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const exports: Record<string, any> = {};
  new Function("exports", "getDb", "eq", "bookings", "commissionClaims", "pipelineHistory", "TRPCError", output)(
    exports, transport.getDb, eq, schema.bookings, schema.commissionClaims, schema.pipelineHistory, TRPCError,
  );
  return { ...exports, getDb: transport.getDb };
});
import { createAgentReadyAdminClaim, createAgentReadyTopUp, createUnclaimedAgentCommissionClaim } from "./commission-agent-ready-actions";
import { createCommissionClaim } from "./db";

type Row = Record<string, any>;
const dialect = new MySqlDialect();
const now = new Date("2026-12-18T12:00:00Z");
const dayMs = 24 * 60 * 60 * 1000;
const identity = { bookingId: 44, expectedAgentId: 10, actorId: 7 };
const topUp = (overrides: Row = {}) => createAgentReadyTopUp({ ...identity, amountPence: 1234, note: "Please arrange the top-up.", ...overrides });
const adminClaim = (overrides: Row = {}) => createAgentReadyAdminClaim({ ...identity, vatAmount: 12.34, hasKeyTransferSupplier: true, bookingCompleteConfirmed: true, ...overrides });

/** SQL-shaped offline transport. Unlike a global transaction queue, transactions
 * overlap until SELECT booking FOR UPDATE takes the shared keyed parent mutex.
 * This verifies the same lock serializes the unmodified original agent helper.
 * It is deliberately not a live-MySQL isolation/locking integration test. */
function offlineDb() {
  const tables: Record<string, Row[]> = {
    bookings: [{ id: 44, agentId: 10, clientName: "Synthetic client", currentStage: "Commission Claimable",
      departureDate: new Date("2027-01-01T10:00:00Z"), finalSupplierPaymentDate: new Date("2026-12-01T10:00:00Z"),
      bookedDate: new Date("2026-08-01T10:00:00Z"), expectedCommission: "125.67", commissionVat: "11.23",
      commissionPreAuthorised: false, ptsRef: "00044", crmRef: "ORBIT-44", topdogRef: "TD-44", grossCost: "3000.00" }],
    users: [{ id: 7, name: "Actual administrator", role: "admin" }, { id: 10, name: "Booked agent", role: "agent" }],
    commission_claims: [], remittance_lines: [], pipeline_history: [], notes: [], orbit_financial_sync_events: [],
    agent_crm_profiles: [{ userId: 10, inContract: false }],
  };
  const events: Row[] = [];
  const controls: { failTable?: string; duplicateError?: Row; beforeBookingLock?: () => void; omitClaimReadback?: boolean } = {};
  const mutexes = new Map<number, Promise<void>>();
  let nextTx = 0;
  const compile = (condition: any) => condition ? dialect.sqlToQuery(condition) : { sql: "", params: [] };
  function matches(condition: any, row: Row, table: string) {
    const query = compile(condition);
    if (!query.sql) return true;
    let index = 0;
    const expression = query.sql.replace(/`/g, "").replace(
      /(?:UPPER\(TRIM\((\w+)\.(\w+)\)\)|(\w+)\.(\w+))\s*(=\s*\?|in\s*\((?:\?\s*,\s*)*\?\))/gi,
      (_whole, upperTable, upperColumn, plainTable, plainColumn, operation) => {
        const name = upperTable ?? plainTable, column = upperColumn ?? plainColumn;
        if (name !== table) throw new Error(`Unexpected table predicate: ${query.sql}`);
        const value = upperTable ? String(row[column] ?? "").trim().toUpperCase() : row[column];
        const count = (operation.match(/\?/g) ?? []).length;
        const allowed = query.params.slice(index, index + count); index += count;
        return allowed.includes(value) ? "true" : "false";
      },
    ).replace(/\band\b/gi, "&&").replace(/\bor\b/gi, "||");
    if (!/^[\s()&|truefals]+$/.test(expression) || index !== query.params.length) throw new Error(`Unsupported predicate: ${query.sql}`);
    return new Function(`return (${expression});`)();
  }
  function connection(txId: number) {
    const locked = new Set<number>();
    const releases: Array<() => void> = [];
    let snapshot: typeof tables | undefined;
    let childLockStarted = false;
    async function lockBooking(id: number) {
      if (locked.has(id)) return;
      expect(childLockStarted).toBe(false);
      controls.beforeBookingLock?.();
      const previous = mutexes.get(id) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>(resolve => { release = resolve; });
      mutexes.set(id, current);
      events.push({ kind: "lock_attempt", table: "bookings", id, txId });
      await previous;
      releases.push(release); locked.add(id); snapshot = structuredClone(tables);
      events.push({ kind: "lock_acquired", table: "bookings", id, txId });
    }
    const db: any = {
      select(fields?: Row) {
        let table: any, condition: any, limit = Infinity, lock: string | undefined;
        const query: any = {
          from(value: any) { table = value; return query; }, where(value: any) { condition = value; return query; },
          limit(value: number) { limit = value; return query; }, for(value: string) { lock = value; return query; },
          then(resolve: any, reject: any) {
            return Promise.resolve().then(async () => {
              const name = getTableName(table);
              if (!tables[name]) throw new Error(`Unexpected table ${name}`);
              const compiled = compile(condition);
              if (lock) {
                expect(txId).toBeGreaterThan(0); expect(lock).toBe("update");
                if (name === "bookings") await lockBooking(compiled.params[0] as number);
                else { expect(locked.has(44)).toBe(true); childLockStarted = true; }
              }
              if (name === "commission_claims") expect(locked.has(44)).toBe(true);
              events.push({ kind: "read", table: name, lock, txId, ...compiled });
              if (name === "commission_claims" && !fields && controls.omitClaimReadback) return [];
              return tables[name].filter(row => matches(condition, row, name)).slice(0, limit).map(row => fields
                ? Object.fromEntries(Object.entries(fields).map(([key, column]) => [key, row[column.name]])) : structuredClone(row));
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
      expect(txId).toBeGreaterThan(0); expect(locked.has(44)).toBe(true);
      const name = getTableName(table);
      if (!tables[name]) throw new Error(`Unexpected write table ${name}`);
      if (controls.failTable === name) throw new Error(`Synthetic ${name} failure`);
      if (name === "commission_claims" && kind === "insert") {
        if (controls.duplicateError) throw controls.duplicateError;
        if (tables[name].some(row => row.bookingId === values.bookingId)) throw Object.assign(new Error("Duplicate"), { code: "ER_DUP_ENTRY" });
      }
      events.push({ kind, table: name, txId, values: structuredClone(values), ...compile(condition) });
      if (kind === "insert") {
        const id = Math.max(0, ...tables[name].map(row => row.id)) + 1;
        tables[name].push({ id, ...structuredClone(values) }); return [{ insertId: id }];
      }
      const selected = tables[name].filter(row => matches(condition, row, name));
      selected.forEach(row => Object.assign(row, structuredClone(values)));
      return [{ affectedRows: selected.length }];
    }
    return { db, rollback: () => { if (snapshot) Object.assign(tables, snapshot); }, release: () => releases.forEach(release => release()) };
  }
  const db = connection(0).db;
  db.transaction = async (work: any) => {
    const txId = ++nextTx; const tx = connection(txId); events.push({ kind: "begin", txId });
    try { const result = await work(tx.db); events.push({ kind: "commit", txId }); return result; }
    catch (error) { tx.rollback(); events.push({ kind: "rollback", txId }); throw error; }
    finally { tx.release(); }
  };
  return { db, tables, controls, events };
}
let fixture: ReturnType<typeof offlineDb>;
const booking = () => fixture.tables.bookings[0];
const writes = () => fixture.events.filter(event => ["insert", "update"].includes(event.kind));
const paymentFields = ["paidAt", "paidById", "agentPaymentReceivedAt", "agentPaymentReceivedById", "remittanceLineId"];
beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(now);
  fixture = offlineDb(); transport.getDb.mockResolvedValue(fixture.db);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network prohibited"); }));
});
afterEach(() => { expect(fetch).not.toHaveBeenCalled(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const actions = [{ name: "top-up", execute: topUp }, { name: "admin claim", execute: adminClaim }];
const unpaidHistoryCases = ["Commission Claimed", "Commission Due for Payment"].flatMap(stage =>
  (["fromStage", "toStage"] as const).map(field => ({ stage, field })));
const addUnpaidHistory = ({ stage, field }: typeof unpaidHistoryCases[number]) => {
  fixture.tables.pipeline_history.push({ id: 1, bookingId: 44,
    fromStage: "Commission Claimable", toStage: "Commission Claimable", [field]: stage,
    movedById: 20, movedAt: new Date("2026-09-01T09:30:00Z") });
};
const screenshotTopUp = () => topUp({ amountPence: Math.round(Number("20.77") * 100) });
describe.each(actions)("Agent-ready $name locked stale-request safeguards", ({ name, execute }) => {
  it.each([
    { name: "missing booking", mutate: () => { fixture.tables.bookings = []; }, code: "NOT_FOUND" },
    { name: "changed owner", mutate: () => { booking().agentId = 20; }, code: "CONFLICT" },
    { name: "changed stage", mutate: () => { booking().currentStage = "Commission Paid"; }, code: "CONFLICT" },
  ])("rejects $name and rolls back", async ({ mutate, code }) => {
    mutate(); const before = structuredClone(fixture.tables);
    await expect(execute()).rejects.toMatchObject({ code });
    expect(fixture.tables).toEqual(before); expect(writes()).toEqual([]);
    expect(fixture.events.at(-1)?.kind).toBe("rollback");
  });
  it.each(["pending", "processing", "awaiting_payment", "paid", "top_up_required", "notice_hold"])("rejects ANY existing %s claim, including legacy owners", async status => {
    fixture.tables.commission_claims.push({ id: 100, bookingId: 44, agentId: 20, status });
    const before = structuredClone(fixture.tables);
    await expect(execute()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fixture.tables).toEqual(before); expect(writes()).toEqual([]);
  });
  it.each([
    { name: "linked unpublished line", line: { bookingId: 44, ptsRef: "unrelated", pushedToAgent: false } },
    { name: "published line linked by booking", line: { bookingId: 44, ptsRef: "unrelated", pushedAt: now, pushedToAgent: true } },
    { name: "unmatched authoritative PTS ref", line: { bookingId: null, ptsRef: "00044", pushedToAgent: false } },
    { name: "published detached PTS ref", line: { bookingId: null, ptsRef: " 00044 ", pushedToAgent: true, processingClaimId: 100 } },
    { name: "wrong booking with same PTS ref", line: { bookingId: 55, ptsRef: "00044", pushedToAgent: true } },
  ])("rejects $name financial history", async ({ line }) => {
    fixture.tables.remittance_lines.push({ id: 1, ...line });
    await expect(execute()).rejects.toMatchObject({ code: "CONFLICT" }); expect(writes()).toEqual([]);
  });
  it("checks each comma-separated PTS reference with case and whitespace normalization", async () => {
    booking().ptsRef = " 00044, pts-Second ";
    fixture.tables.remittance_lines.push({ id: 1, bookingId: null, ptsRef: " PTS-SECOND " });
    await expect(execute()).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("does not infer history from client name, CRM, TopDog, partial numeric ref or an absent PTS ref", async () => {
    booking().ptsRef = null;
    fixture.tables.remittance_lines.push({ id: 1, bookingId: null, ptsRef: "ORBIT-44", clientName: booking().clientName },
      { id: 2, bookingId: null, ptsRef: "TD-44" }, { id: 3, bookingId: null, ptsRef: "44" });
    await expect(execute()).resolves.toMatchObject({ bookingId: 44 });
  });
  it("matches references exactly and preserves leading zeroes", async () => {
    fixture.tables.remittance_lines.push({ id: 1, bookingId: null, ptsRef: "44" }, { id: 2, bookingId: null, ptsRef: "000440" });
    await expect(execute()).resolves.toMatchObject({ bookingId: 44 });
  });
  it.each(["Commission Claimed", "Commission Due for Payment", "Commission Paid"].flatMap(stage =>
    (["fromStage", "toStage"] as const).map(field => ({ stage, field }))))("applies the action-specific guard to historical $field=$stage without a surviving claim", async ({ stage, field }) => {
    fixture.tables.pipeline_history.push({ id: 1, bookingId: 44,
      fromStage: "Commission Claimable", toStage: "Commission Claimable", [field]: stage });
    const before = structuredClone(fixture.tables);
    if (name === "top-up" && stage !== "Commission Paid") {
      await expect(execute()).resolves.toMatchObject({ bookingId: 44, status: "top_up_required" });
      expect(fixture.tables).toEqual({ ...before, commission_claims: [expect.objectContaining({ bookingId: 44, status: "top_up_required" })] });
      expect(writes().map(event => event.table)).toEqual(["commission_claims"]);
    } else {
      await expect(execute()).rejects.toMatchObject({ code: "CONFLICT" });
      expect(fixture.tables).toEqual(before); expect(writes()).toEqual([]);
    }
  });
  it("rejects protected Orbit history but allows applied quote revisions", async () => {
    fixture.tables.orbit_financial_sync_events.push({ id: 1, bookingId: 44, outcome: "held_for_claim_review" });
    await expect(execute()).rejects.toMatchObject({ code: "CONFLICT" });
    fixture.tables.orbit_financial_sync_events[0].outcome = "applied";
    await expect(execute()).resolves.toMatchObject({ bookingId: 44 });
  });
  it("locks booking then claims then remittance/history before any write", async () => {
    await execute();
    const locks = fixture.events.filter(event => event.kind === "read" && event.lock);
    expect(locks.map(event => event.table)).toEqual(["bookings", "commission_claims", "remittance_lines", "pipeline_history", "orbit_financial_sync_events", ...(execute === adminClaim ? ["agent_crm_profiles"] : [])]);
    expect(locks[0].params).toEqual([44]); expect(locks[1].params).toEqual([44]);
    expect(locks.every(event => fixture.events.indexOf(event) < fixture.events.indexOf(writes()[0]))).toBe(true);
    expect(writes().every(event => event.txId === locks[0].txId && event.txId > 0)).toBe(true);
  });
  it("revalidates owner under the acquired parent lock", async () => {
    fixture.controls.beforeBookingLock = () => { booking().agentId = 20; };
    await expect(execute()).rejects.toMatchObject({ code: "CONFLICT" }); expect(writes()).toEqual([]);
  });
  it("fails closed when DB transport is unavailable", async () => {
    transport.getDb.mockResolvedValue(null); await expect(execute()).rejects.toThrow("DB unavailable"); expect(fixture.events).toEqual([]);
  });
  it.each([{ code: "ER_DUP_ENTRY" }, { cause: { code: "ER_DUP_ENTRY" } }])("converts unique-constraint races into conflicts instead of replay success (%j)", async error => {
    fixture.controls.duplicateError = error;
    await expect(execute()).rejects.toMatchObject({ code: "CONFLICT" }); expect(fixture.tables.commission_claims).toEqual([]);
  });
  it("rejects retries after commit without duplicating records", async () => {
    await execute(); const before = structuredClone(fixture.tables);
    await expect(execute()).rejects.toMatchObject({ code: "CONFLICT" }); expect(fixture.tables).toEqual(before);
    expect(fixture.events.filter(event => event.kind === "commit")).toHaveLength(1);
  });
  it("serializes concurrent staff retries using the parent row, not a global transaction queue", async () => {
    const results = await Promise.allSettled([execute(), execute(), execute()]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(2);
    expect(fixture.tables.commission_claims).toHaveLength(1);
    const commit = fixture.events.findIndex(event => event.kind === "commit");
    expect(fixture.events.filter(event => event.kind === "begin" && fixture.events.indexOf(event) < commit)).toHaveLength(3);
    const acquisitions = fixture.events.filter(event => event.kind === "lock_acquired");
    expect(acquisitions).toHaveLength(3);
    expect(fixture.events.indexOf(acquisitions[1])).toBeGreaterThan(commit);
  });
  it("rolls back a missing inserted claim readback", async () => {
    fixture.controls.omitClaimReadback = true;
    await expect(execute()).rejects.toMatchObject({ code: "CONFLICT" }); expect(fixture.tables.commission_claims).toEqual([]);
  });
});

describe("Agent-ready top-up request only", () => {
  it("creates DIRECT top_up_required with exactly request fields, booked owner and VAT; no booking, notes, Orbit or payment writes", async () => {
    const before = structuredClone(fixture.tables);
    const claim = await topUp();
    expect(claim).toEqual({ id: 1, bookingId: 44, agentId: 10, bookingType: "other", status: "top_up_required", vatAmount: "11.23",
      topUpAmountPence: 1234, topUpNote: "Please arrange the top-up.", topUpRequestedById: 7, topUpRequestedAt: now });
    expect(fixture.tables.bookings).toEqual(before.bookings); expect(fixture.tables.notes).toEqual([]); expect(fixture.tables.pipeline_history).toEqual([]);
    expect(writes()).toHaveLength(1); expect(paymentFields.every(field => !(field in claim))).toBe(true);
    expect(claim).not.toHaveProperty("grossAmount"); expect(claim).not.toHaveProperty("bookingCompleteConfirmed");
    expect(claim).not.toHaveProperty("topUpNotifiedAt"); expect(claim).not.toHaveProperty("topUpResolvedAt");
  });
  it.each([null, "0.00"])("inherits booked VAT %s without coercion", async vat => {
    booking().commissionVat = vat; await expect(topUp()).resolves.toMatchObject({ vatAmount: vat });
  });
  it.each([0, -1, 1.5, 2147483648, NaN, Infinity, "1234"])("rejects invalid pence %s before starting a transaction", async amountPence => {
    await expect(topUp({ amountPence })).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(fixture.events).toEqual([]);
  });
  it.each([1, 2147483647])("accepts valid integer pence boundary %s", async amountPence => {
    await expect(topUp({ amountPence })).resolves.toMatchObject({ topUpAmountPence: amountPence });
  });
  it.each(["", "  Keep exact whitespace  ", "x".repeat(2000), undefined])("preserves bounded optional note (%s)", async note => {
    await expect(topUp({ note })).resolves.toMatchObject({ topUpNote: note ?? null });
  });
  it.each(["x".repeat(2001), null, 5])("rejects invalid note before starting a transaction", async note => {
    await expect(topUp({ note })).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(fixture.events).toEqual([]);
  });
  it("does not require gross commission or fake completion/date declarations to request a top-up", async () => {
    booking().expectedCommission = null; booking().departureDate = new Date("2027-12-01"); booking().commissionPreAuthorised = true;
    await expect(topUp()).resolves.toMatchObject({ status: "top_up_required" });
  });
  it("rolls back on claim insert failure", async () => {
    const before = structuredClone(fixture.tables); fixture.controls.failTable = "commission_claims";
    await expect(topUp()).rejects.toThrow("Synthetic commission_claims failure"); expect(fixture.tables).toEqual(before);
  });
  it("shares the real createCommissionClaim booking lock so a competing original agent claim waits and observes the top-up", async () => {
    const [staff, agent] = await Promise.all([topUp(), createCommissionClaim(44, 10, "other", 125.67, "processing")]);
    expect(agent).toEqual(staff); expect(agent?.status).toBe("top_up_required");
    expect(fixture.tables.commission_claims).toHaveLength(1);
    const reads = fixture.events.filter(event => event.kind === "read" && event.table === "bookings" && event.lock);
    expect(reads).toHaveLength(2); expect(reads.map(event => event.params)).toEqual([[44], [44]]);
    const acquired = fixture.events.filter(event => event.kind === "lock_acquired");
    const firstCommit = fixture.events.findIndex(event => event.kind === "commit");
    expect(fixture.events.indexOf(acquired[1])).toBeGreaterThan(firstCommit);
    // Existing claim => original helper's notify=false branch; no provider import.
    expect(writes()).toHaveLength(1);
  });
});

describe("Reopened unpaid history permits only a new agent-ready top-up request", () => {
  it.each(unpaidHistoryCases)("requests £20.77 / 2077 pence after $field=$stage without rewriting historical rows, booking, dates, owner, audit or payment fields", async history => {
    addUnpaidHistory(history);
    fixture.tables.pipeline_history.push({ id: 2, bookingId: 55, fromStage: "Commission Paid", toStage: "Commission Claimable", movedById: 7, movedAt: now });
    fixture.tables.notes.push({ id: 1, bookingId: 44, authorId: 20, isInternal: false, tag: "Commissions", content: "Preserved historical audit", createdAt: new Date("2026-09-01T09:30:00Z") });
    const before = structuredClone(fixture.tables);
    expect(before.commission_claims).toEqual([]); expect(before.remittance_lines).toEqual([]);
    expect(booking()).toMatchObject({ currentStage: "Commission Claimable", agentId: 10 });
    const claim = await screenshotTopUp();
    expect(claim).toEqual({ id: 1, bookingId: 44, agentId: 10, bookingType: "other", status: "top_up_required", vatAmount: "11.23",
      topUpAmountPence: 2077, topUpNote: "Please arrange the top-up.", topUpRequestedById: 7, topUpRequestedAt: now });
    expect(fixture.tables).toEqual({ ...before, commission_claims: [claim] });
    expect(paymentFields.every(field => !(field in claim))).toBe(true);
    expect(claim).not.toHaveProperty("grossAmount"); expect(claim).not.toHaveProperty("claimedAt");
    expect(claim).not.toHaveProperty("bookingCompleteConfirmed"); expect(claim).not.toHaveProperty("topUpNotifiedAt");
    expect(claim).not.toHaveProperty("topUpResolvedAt");
    expect(writes().map(event => [event.kind, event.table])).toEqual([["insert", "commission_claims"]]);
    expect(fixture.events.filter(event => event.kind === "commit")).toHaveLength(1);
    const locks = fixture.events.filter(event => event.kind === "read" && event.lock);
    expect(locks.map(event => event.table)).toEqual(["bookings", "commission_claims", "remittance_lines", "pipeline_history", "orbit_financial_sync_events"]);
    expect(locks.every(event => event.txId === writes()[0].txId && fixture.events.indexOf(event) < fixture.events.indexOf(writes()[0]))).toBe(true);
  });
  it("allows mixed claimed and due history in both directions when no paid history, claim or remittance survives", async () => {
    unpaidHistoryCases.forEach((history, index) => {
      addUnpaidHistory(history); fixture.tables.pipeline_history.at(-1)!.id = index + 1;
    });
    const before = structuredClone(fixture.tables);
    const claim = await screenshotTopUp();
    expect(claim).toMatchObject({ status: "top_up_required", topUpAmountPence: 2077 });
    expect(fixture.tables).toEqual({ ...before, commission_claims: [claim] }); expect(writes()).toHaveLength(1);
  });
  it.each((["fromStage", "toStage"] as const).flatMap(field => [false, true].map(mixed => ({ field, mixed }))))("rejects paid $field history (mixed older paid/newer unpaid=$mixed) before any top-up or admin write", async ({ field, mixed }) => {
    if (mixed) unpaidHistoryCases.forEach((history, index) => {
      addUnpaidHistory(history); Object.assign(fixture.tables.pipeline_history.at(-1)!, { id: index + 2, movedAt: new Date("2026-12-01T09:30:00Z") });
    });
    // Older paid row is deliberately after newer unpaid rows in transport order.
    fixture.tables.pipeline_history.push({ id: 1, bookingId: 44,
      fromStage: "Commission Claimable", toStage: "Commission Claimable", [field]: "Commission Paid",
      movedById: 20, movedAt: new Date("2026-08-01T09:30:00Z") });
    const before = structuredClone(fixture.tables);
    await expect(screenshotTopUp()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fixture.tables).toEqual(before); expect(writes()).toEqual([]);
    await expect(adminClaim()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fixture.tables).toEqual(before); expect(writes()).toEqual([]);
    expect(fixture.events.filter(event => event.kind === "rollback")).toHaveLength(2);
    expect(fixture.events.filter(event => event.kind === "commit")).toEqual([]);
  });
  it.each(schema.commissionClaims.status.enumValues.flatMap(status => [10, 20].map(agentId => ({ status, agentId }))))("does not bypass an actual $status claim owned by agent $agentId alongside unpaid history", async ({ status, agentId }) => {
    addUnpaidHistory(unpaidHistoryCases[0]);
    fixture.tables.commission_claims.push({ id: 100, bookingId: 44, agentId, status, paidAt: null, remittanceLineId: null });
    const before = structuredClone(fixture.tables);
    await expect(screenshotTopUp()).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(adminClaim()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fixture.tables).toEqual(before); expect(writes()).toEqual([]);
  });
  it.each([
    { name: "unpublished linked remittance", table: "remittance_lines", row: { bookingId: 44, ptsRef: "unrelated", pushedToAgent: false } },
    { name: "published linked remittance", table: "remittance_lines", row: { bookingId: 44, ptsRef: "unrelated", pushedToAgent: true, pushedAt: now } },
    { name: "unpublished exact detached PTS remittance", table: "remittance_lines", row: { bookingId: null, ptsRef: " 00044 ", pushedToAgent: false } },
    { name: "published exact PTS remittance linked elsewhere", table: "remittance_lines", row: { bookingId: 55, ptsRef: "00044", pushedToAgent: true, pushedAt: now } },
    { name: "held remittance", table: "remittance_lines", row: { bookingId: 44, ptsRef: "00044", pushedToAgent: false, processingClaimId: 100 } },
    { name: "held Orbit financial revision", table: "orbit_financial_sync_events", row: { bookingId: 44, outcome: "held_for_claim_review" } },
  ])("does not bypass $name alongside unpaid history", async ({ table, row }) => {
    addUnpaidHistory(unpaidHistoryCases[1]); fixture.tables[table].push({ id: 1, ...row });
    const before = structuredClone(fixture.tables);
    await expect(screenshotTopUp()).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(adminClaim()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fixture.tables).toEqual(before); expect(writes()).toEqual([]);
  });
  it.each([
    { name: "current owner", patch: { agentId: 20 } },
    { name: "current stage", patch: { currentStage: "Commission Claimed" } },
  ])("still rejects a changed $name alongside unpaid history", async ({ patch }) => {
    addUnpaidHistory(unpaidHistoryCases[2]); Object.assign(booking(), patch);
    const before = structuredClone(fixture.tables);
    await expect(screenshotTopUp()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fixture.tables).toEqual(before); expect(writes()).toEqual([]);
  });
  it.each(unpaidHistoryCases)("rejects repeated £20.77 actions after $field=$stage, retaining exactly one request and unchanged history", async history => {
    addUnpaidHistory(history); const initial = structuredClone(fixture.tables);
    const claim = await screenshotTopUp(); const beforeRetry = structuredClone(fixture.tables);
    await expect(screenshotTopUp()).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(adminClaim()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fixture.tables).toEqual(beforeRetry); expect(fixture.tables).toEqual({ ...initial, commission_claims: [claim] });
    expect(writes()).toHaveLength(1); expect(fixture.events.filter(event => event.kind === "commit")).toHaveLength(1);
  });
  it.each(unpaidHistoryCases)("serializes concurrent £20.77 requests after $field=$stage under the shared booking lock, creating one only", async history => {
    addUnpaidHistory(history); const before = structuredClone(fixture.tables);
    const results = await Promise.allSettled([screenshotTopUp(), screenshotTopUp(), screenshotTopUp()]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected", "rejected"]);
    results.slice(1).forEach(result => expect((result as PromiseRejectedResult).reason).toMatchObject({ code: "CONFLICT" }));
    const claim = (results[0] as PromiseFulfilledResult<Row>).value;
    expect(claim).toMatchObject({ topUpAmountPence: 2077, status: "top_up_required" });
    expect(fixture.tables).toEqual({ ...before, commission_claims: [claim] }); expect(writes()).toHaveLength(1);
    const commit = fixture.events.findIndex(event => event.kind === "commit");
    expect(fixture.events.filter(event => event.kind === "commit")).toHaveLength(1);
    expect(fixture.events.filter(event => event.kind === "begin" && fixture.events.indexOf(event) < commit)).toHaveLength(3);
    const acquisitions = fixture.events.filter(event => event.kind === "lock_acquired");
    expect(acquisitions).toHaveLength(3); expect(fixture.events.indexOf(acquisitions[1])).toBeGreaterThan(commit);
  });
  it.each(unpaidHistoryCases)("rolls back an insert failure after allowed $field=$stage without changing any historical or booking rows", async history => {
    addUnpaidHistory(history); const before = structuredClone(fixture.tables); fixture.controls.failTable = "commission_claims";
    await expect(screenshotTopUp()).rejects.toThrow("Synthetic commission_claims failure");
    expect(fixture.tables).toEqual(before); expect(writes()).toEqual([]); expect(fixture.events.at(-1)?.kind).toBe("rollback");
  });
});

describe("Agent-ready admin claim on behalf is Processing, never payment", () => {
  it.each([null, 0, 12.34, 99999999.99])("records explicit VAT %s, locked saved gross, declarations, stage history and visible actual-admin audit in ONE commit", async vatAmount => {
    const before = structuredClone(booking()); const claim = await adminClaim({ vatAmount });
    const vat = vatAmount === null ? null : vatAmount.toFixed(2);
    expect(claim).toEqual({ id: 1, bookingId: 44, agentId: 10, bookingType: "other", status: "processing", grossAmount: "125.67", vatAmount: vat,
      claimedAt: now, bookingCompleteConfirmed: true, bookingCompleteConfirmedAt: now, hasKeyTransferSupplier: true, keyTransferSupplierDeclaredAt: now });
    expect(paymentFields.every(field => !(field in claim))).toBe(true);
    expect(booking()).toEqual({ ...before, commissionVat: vat, currentStage: "Commission Claimed" });
    expect(fixture.tables.pipeline_history).toEqual([{ id: 1, bookingId: 44, fromStage: "Commission Claimable", toStage: "Commission Claimed", movedById: 7 }]);
    expect(fixture.tables.notes).toEqual([{ id: 1, bookingId: 44, authorId: 7, isInternal: false, tag: "Commissions", content: expect.any(String) }]);
    expect(fixture.tables.notes[0].content).toContain("Actual administrator (#7)"); expect(fixture.tables.notes[0].content).toContain("on behalf of the booked agent (#10)");
    expect(fixture.tables.notes[0].content).toContain("no payment recorded"); expect(fixture.tables.notes[0].content).toContain("booking is complete");
    expect(writes().map(event => event.table)).toEqual(["commission_claims", "bookings", "pipeline_history", "bookings", "notes"]);
    expect(new Set(writes().map(event => event.txId)).size).toBe(1); expect(fixture.events.at(-1)?.kind).toBe("commit");
  });
  it("records a false supplier declaration with its timestamp and matching audit", async () => {
    await expect(adminClaim({ hasKeyTransferSupplier: false })).resolves.toMatchObject({ hasKeyTransferSupplier: false, keyTransferSupplierDeclaredAt: now });
    expect(fixture.tables.notes[0].content).toContain("Holiday Extras: No");
  });
  it.each([undefined, -1, 0.001, 12.345, 99999999.991, 100000000, Infinity, NaN, "12.34"])("rejects invalid or missing explicit VAT %s without rounding", async vatAmount => {
    await expect(adminClaim({ vatAmount })).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(fixture.events).toEqual([]);
  });
  it.each([null, undefined, "", " ", "\t\n  "])("accepts unrecorded SAVED expected commission %j as UNKNOWN, with normal Processing, stage and audit in one commit", async expectedCommission => {
    booking().expectedCommission = expectedCommission; const before = structuredClone(booking());
    const claim = await adminClaim({ vatAmount: null });
    expect(claim).toEqual({ id: 1, bookingId: 44, agentId: 10, bookingType: "other", status: "processing", grossAmount: null, vatAmount: null,
      claimedAt: now, bookingCompleteConfirmed: true, bookingCompleteConfirmedAt: now, hasKeyTransferSupplier: true, keyTransferSupplierDeclaredAt: now });
    expect(booking()).toEqual({ ...before, commissionVat: null, currentStage: "Commission Claimed" });
    expect(booking().expectedCommission).toBe(expectedCommission);
    expect(fixture.tables.pipeline_history).toEqual([{ id: 1, bookingId: 44, fromStage: "Commission Claimable", toStage: "Commission Claimed", movedById: 7 }]);
    expect(fixture.tables.notes).toEqual([{ id: 1, bookingId: 44, authorId: 7, isInternal: false, tag: "Commissions", content: expect.any(String) }]);
    const audit = fixture.tables.notes[0].content;
    expect(audit).toContain("Actual administrator (#7)"); expect(audit).toContain("on behalf of the booked agent (#10)");
    expect(audit).toContain("expected commission not recorded; amount to be confirmed during Processing.");
    expect(audit).toContain("VAT: not recorded"); expect(audit).toContain("booking is complete");
    expect(audit).toContain("Status: Processing; no payment recorded"); expect(audit).not.toMatch(/£(?:null|undefined|0(?:\.00)?)(?:\b|$)/);
    expect(paymentFields.every(field => !(field in claim))).toBe(true);
    expect(writes().map(event => event.table)).toEqual(["commission_claims", "bookings", "pipeline_history", "bookings", "notes"]);
    expect(writes().filter(event => event.table === "bookings").every(event => !("expectedCommission" in event.values))).toBe(true);
    expect(new Set(writes().map(event => event.txId)).size).toBe(1); expect(fixture.events.at(-1)?.kind).toBe("commit");
  });
  it.each(["NaN", "Infinity", "-1.00", "1.001", "100000000.00", "1e2", "0x10", NaN, Infinity])("rejects invalid SAVED expected commission %s and rolls back", async expectedCommission => {
    booking().expectedCommission = expectedCommission; const before = structuredClone(fixture.tables);
    await expect(adminClaim()).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(fixture.tables).toEqual(before); expect(writes()).toEqual([]);
  });
  it.each(["0.00", "0", 0, "1.2", 125.67, "99999999.99"])("accepts valid SAVED commission %s without editing the saved value", async expectedCommission => {
    booking().expectedCommission = expectedCommission;
    await expect(adminClaim()).resolves.toMatchObject({ grossAmount: Number(expectedCommission).toFixed(2) }); expect(booking().expectedCommission).toBe(expectedCommission);
    expect(fixture.tables.notes[0].content).toContain(`using saved expected commission £${Number(expectedCommission).toFixed(2)}`);
    expect(fixture.tables.notes[0].content).not.toContain("expected commission not recorded");
  });
  it.each([false, undefined, "true"])("requires actual completion confirmation (%s)", async bookingCompleteConfirmed => {
    await expect(adminClaim({ bookingCompleteConfirmed })).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(fixture.events).toEqual([]);
  });
  it.each([undefined, null, "false", 0])("requires actual supplier boolean (%s)", async hasKeyTransferSupplier => {
    await expect(adminClaim({ hasKeyTransferSupplier })).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(fixture.events).toEqual([]);
  });
  it.each([null, undefined, "bad-date"])("fails closed on invalid saved departure %s", async departureDate => {
    booking().departureDate = departureDate; await expect(adminClaim()).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(writes()).toEqual([]);
  });
  it("enforces 12-week departure boundary to the millisecond without editing dates", async () => {
    booking().departureDate = new Date(now.getTime() + 84 * dayMs + 1);
    await expect(adminClaim()).rejects.toThrow("12 weeks"); expect(writes()).toEqual([]);
    booking().departureDate = new Date(now.getTime() + 84 * dayMs);
    await expect(adminClaim()).resolves.toMatchObject({ status: "processing" });
  });
  it("rechecks departure mutated before acquisition rather than using caller/preflight dates", async () => {
    fixture.controls.beforeBookingLock = () => { booking().departureDate = new Date("2027-12-01"); };
    await expect(adminClaim()).rejects.toThrow("12 weeks"); expect(writes()).toEqual([]);
  });
  it("uses existing seven-full-UTC-calendar-day preauth helper including boundary", async () => {
    booking().commissionPreAuthorised = true; booking().departureDate = new Date("2026-12-12T00:00:00Z");
    await expect(adminClaim()).rejects.toThrow("seven full days"); expect(writes()).toEqual([]);
    booking().departureDate = new Date("2026-12-11T23:59:59Z"); vi.setSystemTime(new Date("2026-12-18T00:00:00Z"));
    await expect(adminClaim()).resolves.toMatchObject({ status: "processing" });
  });
  it("rechecks preauthorisation changed under lock", async () => {
    fixture.controls.beforeBookingLock = () => { booking().commissionPreAuthorised = true; };
    await expect(adminClaim()).rejects.toThrow("seven full days"); expect(writes()).toEqual([]);
  });
  it.each(["2026-12-18T00:00:00Z", "2026-12-19T00:00:00Z"])("blocks a current In Contract profile when the departure date has not passed (%s)", async departureDate => {
    booking().departureDate = new Date(departureDate);
    fixture.tables.agent_crm_profiles[0].inContract = true;
    const before = structuredClone(fixture.tables);
    await expect(adminClaim()).rejects.toThrow("In Contract");
    expect(fixture.tables).toEqual(before); expect(writes()).toEqual([]);
    const read = fixture.events.find(event => event.kind === "read" && event.table === "agent_crm_profiles");
    expect(read).toMatchObject({ lock: "update", params: [10] });
  });
  it("allows an In Contract owner only after the recorded departure calendar date has passed", async () => {
    booking().departureDate = new Date("2026-12-17T23:59:59Z");
    fixture.tables.agent_crm_profiles[0].inContract = true;
    await expect(adminClaim()).resolves.toMatchObject({ status: "processing" });
  });
  it("blocks a departure moved from passed to upcoming before acquiring the parent lock", async () => {
    booking().departureDate = new Date("2026-12-10T00:00:00Z");
    fixture.tables.agent_crm_profiles[0].inContract = true;
    fixture.controls.beforeBookingLock = () => { booking().departureDate = new Date("2026-12-19T00:00:00Z"); };
    await expect(adminClaim()).rejects.toThrow("In Contract");
    expect(writes()).toEqual([]); expect(fixture.tables.commission_claims).toEqual([]);
  });
  it("blocks a profile made In Contract before the current locked profile read", async () => {
    fixture.controls.beforeBookingLock = () => { fixture.tables.agent_crm_profiles[0].inContract = true; };
    await expect(adminClaim()).rejects.toThrow("In Contract"); expect(writes()).toEqual([]);
  });
  it("does not apply the claim hold to a top-up request", async () => {
    fixture.tables.agent_crm_profiles[0].inContract = true;
    await expect(topUp()).resolves.toMatchObject({ status: "top_up_required" });
    expect(fixture.events.some(event => event.table === "agent_crm_profiles")).toBe(false);
  });
  it.each(["commission_claims", "bookings", "pipeline_history", "notes"])("rolls back the ENTIRE transaction on %s write failure", async table => {
    const before = structuredClone(fixture.tables); fixture.controls.failTable = table;
    await expect(adminClaim()).rejects.toThrow(`Synthetic ${table} failure`);
    expect(fixture.tables).toEqual(before); expect(fixture.events.at(-1)?.kind).toBe("rollback");
  });
  it("does not create an audit attributed to an absent actor", async () => {
    fixture.tables.users = []; await expect(adminClaim()).rejects.toMatchObject({ code: "NOT_FOUND" }); expect(writes()).toEqual([]);
  });
});

describe("strict creation used by the actual ordinary agent resolver", () => {
  const ordinaryClaim = (patch: Row = {}) => createUnclaimedAgentCommissionClaim({ bookingId: 44, expectedAgentId: 10,
    bookingType: "other", grossAmount: 123.45, initialStatus: "processing", bookingCompleteConfirmedAt: now,
    hasKeyTransferSupplier: true, ...patch });
  it.each(["processing", "notice_hold"] as const)("preserves ordinary %s routing, entered gross, locked VAT and confirmations", async initialStatus => {
    const before = structuredClone(booking());
    await expect(ordinaryClaim({ initialStatus, grossAmount: 0 })).resolves.toEqual({ id: 1, bookingId: 44, agentId: 10,
      bookingType: "other", grossAmount: "0", vatAmount: "11.23", status: initialStatus,
      bookingCompleteConfirmed: true, bookingCompleteConfirmedAt: now, hasKeyTransferSupplier: true,
      keyTransferSupplierDeclaredAt: now });
    expect(booking()).toEqual(before); expect(writes()).toHaveLength(1);
    expect(fixture.events.filter(event => event.lock).map(event => event.table)).toEqual(["bookings", "commission_claims"]);
  });
  it.each(actions)("rejects an already committed $name instead of returning its claim to the agent continuation", async ({ execute }) => {
    await execute(); const before = structuredClone(fixture.tables); const writeCount = writes().length;
    await expect(ordinaryClaim()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fixture.tables).toEqual(before); expect(writes()).toHaveLength(writeCount);
  });
  it.each(actions)("waits for a competing winning $name and rejects without any continuation writes", async ({ execute }) => {
    const results = await Promise.allSettled([execute(), ordinaryClaim()]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(fixture.tables.commission_claims).toHaveLength(1);
    const winner = results[0] as PromiseFulfilledResult<any>;
    expect(fixture.tables.commission_claims[0]).toEqual(winner.value);
    expect(fixture.tables.commission_claims[0].grossAmount).not.toBe("123.45");
    const acquired = fixture.events.filter(event => event.kind === "lock_acquired");
    expect(fixture.events.indexOf(acquired[1])).toBeGreaterThan(fixture.events.findIndex(event => event.kind === "commit"));
  });
  it("rejects a changed saved owner under the parent lock", async () => {
    fixture.controls.beforeBookingLock = () => { booking().agentId = 20; };
    await expect(ordinaryClaim()).rejects.toMatchObject({ code: "CONFLICT" }); expect(writes()).toEqual([]);
  });
});

describe("cross-action and identity guards", () => {
  it("serializes top-up versus admin claim, leaving one request and no accidental processing/payment/stage effects", async () => {
    const results = await Promise.allSettled([topUp(), adminClaim()]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(fixture.tables.commission_claims[0].status).toBe("top_up_required");
    expect(booking().currentStage).toBe("Commission Claimable"); expect(fixture.tables.notes).toEqual([]);
  });
  it("serializes admin claim versus top-up and rejects the stale second action", async () => {
    const results = await Promise.allSettled([adminClaim(), topUp()]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(fixture.tables.commission_claims[0].status).toBe("processing"); expect(fixture.tables.notes).toHaveLength(1);
  });
  it.each(["bookingId", "expectedAgentId", "actorId"])("validates positive integer %s before any DB operation", async field => {
    for (const value of [0, -1, 1.5, NaN, Infinity, 2147483648, "7"]) {
      await expect(topUp({ [field]: value })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(adminClaim({ [field]: value })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(fixture.events).toEqual([]);
  });
  it("keeps action implementation free of payment, date-edit and provider side effects", () => {
    const source = readFileSync(new URL("./commission-agent-ready-actions.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/import\(["']\.\/orbit-sync|from ["']\.\/email|createInAppNotification|sendDirectEmail/);
    const ast = ts.createSourceFile("actions.ts", source, ts.ScriptTarget.Latest, true);
    const paymentOrDateAssignments: string[] = [];
    const inspect = (node: ts.Node) => {
      if (ts.isPropertyAssignment(node) && [...paymentFields, "expectedCommission", "departureDate", "finalSupplierPaymentDate"].includes(node.name.getText(ast))) paymentOrDateAssignments.push(node.name.getText(ast));
      ts.forEachChild(node, inspect);
    };
    inspect(ast); expect(paymentOrDateAssignments).toEqual([]);
  });
});
