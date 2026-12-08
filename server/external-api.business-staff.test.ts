import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  agentCrmProfiles, agentRecordMerges, apiKeys, bookings, businessStaffAudit,
  businessStaffMemberships, commissionClaims, staffRoleAssignments, users,
} from "../drizzle/schema";
import { DEFAULT_BUSINESS_STAFF_PERMISSIONS } from "../shared/business-staff";

const transport = vi.hoisted(() => ({
  db: null as any,
  pool: null as any,
  createBooking: vi.fn(),
  getBookingById: vi.fn(),
  getBookingsByAgent: vi.fn(),
  updateBookingAdminFields: vi.fn(),
  getCommissionClaimByBooking: vi.fn(),
  applyOrbitFinancialSnapshot: vi.fn(),
  referenceLock: vi.fn(),
}));

// Actual helpers have lexical getDb references. Inject the fake writer at this
// storage boundary, retaining their real inserts, filters and reference checks.
// Publish the storage boundary before importing actual db.ts: its merge/reference
// dependencies import db.ts back, so an async partial mock captures live bindings.
vi.mock("./db", () => ({
  getDb: async () => transport.db,
  getRawDbPool: async () => transport.pool,
  createBooking: transport.createBooking,
  getBookingById: transport.getBookingById,
  getBookingsByAgent: transport.getBookingsByAgent,
  updateBookingAdminFields: transport.updateBookingAdminFields,
  getCommissionClaimByBooking: transport.getCommissionClaimByBooking,
  applyOrbitFinancialSnapshot: transport.applyOrbitFinancialSnapshot,
}));
beforeAll(async () => {
  const actual = await vi.importActual<typeof import("./db")>("./db");
  transport.createBooking.mockImplementation(async (data: any, writer?: any) => {
    if (!writer && (data.crmRef !== undefined || data.ptsRef !== undefined)) {
      return transport.referenceLock((db: any) => db.transaction((tx: any) => actual.createBooking(data, tx)));
    }
    return actual.createBooking(data, writer ?? transport.db);
  });
  transport.getBookingById.mockImplementation((id: number, writer?: any) => actual.getBookingById(id, writer ?? transport.db));
  transport.getBookingsByAgent.mockImplementation((id: number, writer?: any, nonPersonal = false) => actual.getBookingsByAgent(id, writer ?? transport.db, nonPersonal));
  transport.updateBookingAdminFields.mockImplementation(async (id: number, fields: any, writer?: any) => {
    if (!writer && (fields.crmRef !== undefined || fields.ptsRef !== undefined)) {
      return transport.referenceLock((db: any) => db.transaction((tx: any) => actual.updateBookingAdminFields(id, fields, tx)));
    }
    return actual.updateBookingAdminFields(id, fields, writer ?? transport.db);
  });
  transport.getCommissionClaimByBooking.mockImplementation((id: number, writer?: any) => {
    // Injection is not a transaction: keep the ordinary helper's unlocked read.
    const ordinaryReader = { select: () => {
      const query = transport.db.select();
      query.for = () => query;
      return query;
    } };
    return actual.getCommissionClaimByBooking(id, writer ?? ordinaryReader as any);
  });
});
vi.mock("./booking-reference-guard", async () => ({
  ...await vi.importActual<typeof import("./booking-reference-guard")>("./booking-reference-guard"),
  // Only replace the MySQL connection/GET_LOCK transport, not uniqueness rules.
  withBookingReferenceLock: transport.referenceLock,
}));

import { externalApiRouter } from "./external-api";
import { getBookingById, getBookingsByAgent } from "./db";
import { assertBusinessStaffRouteAllowed, getBusinessStaffAuthority } from "./business-staff-access";
import { getBookingActorScope } from "./business-staff-booking-scope";
import { businessStaffBookingsRouter } from "./business-staff-bookings";
import { router } from "./_core/trpc";

const dialect = new MySqlDialect();
const key = "synthetic-external-key";
const owner = { id: 10, role: "agent", name: "Synthetic Owner", email: "owner@example.test", crmEmail: "owner-crm@example.test", isActive: true, portalStatus: "active", mustChangePassword: false };
const marie = { ...owner, id: 20, name: "Marie", email: "marie@example.test", crmEmail: "marie-orbit@example.test" };
const member = { id: 70, ownerUserId: 10, staffUserId: 20, status: "active", revision: 4, orbitRequested: false, permissions: { ...DEFAULT_BUSINESS_STAFF_PERMISSIONS } };
const registration = {
  agentEmail: marie.email, clientName: " Synthetic client ", departureDate: "2027-02-14", bookedDate: "2026-12-08",
  destination: " Synthetic destination ", passengers: "2", numberOfNights: "7", grossCost: "1500.25",
  expectedCommission: "187.50", marginPct: "20.25", topdogRef: " TD-100 ", crmRef: " orbit-100 ",
};
const target = {
  id: 100, agentId: 10, isPersonalBooking: false, clientName: "Existing client", currentStage: "Added to PTS",
  crmRef: "ORBIT-OLD", ptsRef: "00123", topdogRef: "TOPDOG-OLD", grossCost: "1500.25",
  expectedCommission: "187.50", orbitMarginPct: "20.25", commissionVat: "37.50", netCost: "1000.00",
  commissionPreAuthorised: true, commissionPreAuthorisedById: 10, createdAt: new Date("2026-12-01T00:00:00Z"),
};
type Row = Record<string, any>;
type Event = { kind: string; table?: string; transactional?: boolean; locked?: boolean; values?: Row; sql?: string };

/** Evaluate only the Drizzle predicates exercised here; unknown SQL fails closed. */
function matches(row: Row, table: any, predicate: any) {
  if (!predicate) return true;
  const { sql, params } = dialect.sqlToQuery(predicate);
  let index = 0;
  const numbered = sql.replace(/\?/g, () => `@${index++}`);
  const column = "`([^`]+)`\\.`([^`]+)`";
  const leaf = new RegExp(`UPPER\\(TRIM\\(${column}\\)\\)\\s*=\\s*@([0-9]+)|UPPER\\(${column}\\)\\s+REGEXP\\s*@([0-9]+)|${column}\\s+(?:in)\\s*\\((@[0-9]+(?:,\\s*@[0-9]+)*)\\)|${column}\\s*(=|<>|!=)\\s*@([0-9]+)`, "gi");
  const values: boolean[] = [];
  const equal = (left: any, right: any) => (typeof left === "boolean" ? Number(left) : left) === (typeof right === "boolean" ? Number(right) : right);
  const remainder = numbered.replace(leaf, (_text, upperTable, upperColumn, upperIndex, ptsTable, ptsColumn, ptsIndex, inTable, inColumn, inParams, eqTable, eqColumn, operator, eqIndex) => {
    const name = upperTable ?? ptsTable ?? inTable ?? eqTable;
    if (name !== getTableName(table)) throw new Error(`Unexpected cross-table predicate: ${sql}`);
    let result: boolean;
    if (upperTable) result = String(row[upperColumn] ?? "").trim().toUpperCase() === params[Number(upperIndex)];
    else if (ptsTable) {
      const expression = String(params[Number(ptsIndex)]).replace(/\[\[:space:\]\]/g, "\\s");
      result = new RegExp(expression).test(String(row[ptsColumn] ?? "").toUpperCase());
    } else if (inTable) result = String(inParams).split(/,\s*/).some(value => equal(row[inColumn], params[Number(value.slice(1))]));
    else result = operator === "=" ? equal(row[eqColumn], params[Number(eqIndex)]) : !equal(row[eqColumn], params[Number(eqIndex)]);
    values.push(result);
    return "";
  });
  if (remainder.replace(/\band\b|[()\s]/gi, "")) throw new Error(`Unsupported fake DB predicate: ${sql}`);
  if (!values.length) throw new Error(`Predicate was not evaluated: ${sql}`);
  return values.every(Boolean);
}

function fixture() {
  const rows = new Map<any, Row[]>([
    [users, [owner, marie, { ...owner, id: 30, email: "other@example.test", crmEmail: null },
      { ...owner, id: 40, role: "admin", email: "admin@example.test", crmEmail: null },
      { ...owner, id: 50, role: "super_admin", email: "super@example.test", crmEmail: null },
      { ...owner, id: 60, role: "instructor", email: "instructor@example.test", crmEmail: null }].map(value => structuredClone(value))],
    [businessStaffMemberships, [structuredClone(member)]],
    [agentCrmProfiles, [{ id: 1, userId: 10, agentStatus: "active" }]],
    [agentRecordMerges, []], [staffRoleAssignments, []], [bookings, []], [businessStaffAudit, []], [commissionClaims, []],
    [apiKeys, [{ id: 1, keyHash: crypto.createHash("sha256").update(key).digest("hex"), isActive: true }]],
  ]);
  const events: Event[] = [];
  let beforeTransaction: (() => void) | undefined;
  let failAudit = false;
  let missingInsertId = false;
  let missingReadback = false;
  const tableRows = (state: Map<any, Row[]>, table: any) => {
    if (!state.has(table)) throw new Error(`Unexpected table: ${getTableName(table)}; no provider/SSO storage allowed`);
    return state.get(table)!;
  };
  function connection(state: Map<any, Row[]>, transactional: boolean): any {
    return {
      select(fields?: Record<string, any>) {
        let table: any, predicate: any, limit = Infinity, offset = 0, locked = false, orders: any[] = [];
        const query: any = {
          from(value: any) { table = value; return query; }, where(value: any) { predicate = value; return query; },
          limit(value: number) { limit = value; return query; }, offset(value: number) { offset = value; return query; },
          orderBy(...value: any[]) { orders = value; return query; },
          for(mode: string) { expect(mode).toBe("update"); expect(transactional).toBe(true); locked = true; return query; },
          then(resolve: any, reject: any) {
            return Promise.resolve().then(() => {
              events.push({ kind: "select", table: getTableName(table), transactional, locked, sql: predicate && dialect.sqlToQuery(predicate).sql });
              let result = tableRows(state, table).filter(row => matches(row, table, predicate));
              if (missingReadback && table === bookings && !fields && transactional) result = result.filter(row => row.id === 100);
              for (const order of orders.slice().reverse()) {
                const name = order.name ?? /`[^`]+`\.`([^`]+)`/.exec(dialect.sqlToQuery(order).sql)?.[1];
                const descending = !order.name && /\bdesc\b/i.test(dialect.sqlToQuery(order).sql);
                if (!name) throw new Error("Unsupported ordering");
                result = result.slice().sort((a, b) => (a[name] < b[name] ? -1 : a[name] > b[name] ? 1 : 0) * (descending ? -1 : 1));
              }
              return result.slice(offset, offset + limit).map(row => structuredClone(fields
                ? Object.fromEntries(Object.entries(fields).map(([name, column]) => [name, row[column.name]])) : row));
            }).then(resolve, reject);
          },
        };
        return query;
      },
      insert(table: any) {
        return { values: async (values: Row) => {
          if (table === businessStaffAudit && failAudit) throw new Error("Synthetic audit failure");
          const records = tableRows(state, table);
          const id = Math.max(199, ...records.map(row => row.id)) + 1;
          records.push({ ...(table === bookings ? { crmRef: null, ptsRef: null, createdAt: new Date("2026-12-08T00:00:00Z") } : {}), id, ...structuredClone(values) });
          events.push({ kind: "insert", table: getTableName(table), transactional, values: structuredClone(values) });
          return [{ insertId: table === bookings && missingInsertId ? undefined : id }];
        } };
      },
      update(table: any) {
        return { set: (values: Row) => ({ where: async (predicate: any) => {
          for (const row of tableRows(state, table)) if (matches(row, table, predicate)) Object.assign(row, structuredClone(values));
          events.push({ kind: "update", table: getTableName(table), transactional, values: structuredClone(values) });
          return [{ affectedRows: 1 }];
        } }) };
      },
      async transaction(work: any) {
        expect(transactional).toBe(false);
        const before = beforeTransaction;
        beforeTransaction = undefined;
        before?.();
        const clone = new Map(Array.from(rows, ([table, records]) => [table, structuredClone(records)]));
        events.push({ kind: "begin" });
        try {
          const result = await work(connection(clone, true));
          for (const [table, records] of clone) rows.set(table, records);
          events.push({ kind: "commit" });
          return result;
        } catch (error) {
          events.push({ kind: "rollback" });
          throw error;
        }
      },
    };
  }
  const db = connection(rows, false);
  transport.db = db;
  transport.pool = { execute: vi.fn(async (sql: string) => {
    expect(sql).toBe("SELECT sourceUserId, primaryUserId FROM agent_record_merges");
    return [structuredClone(rows.get(agentRecordMerges)), []];
  }) };
  transport.referenceLock.mockImplementation((work: any) => work(db));
  return {
    db, rows, events,
    people: () => rows.get(users)!, membership: () => rows.get(businessStaffMemberships)![0],
    booking: () => rows.get(bookings)![0], audits: () => rows.get(businessStaffAudit)!,
    seedBooking: (changes: Row = {}) => rows.get(bookings)!.push({ ...structuredClone(target), ...changes }),
    before: (work: () => void) => { beforeTransaction = work; },
    failAudit: () => { failAudit = true; },
    noId: () => { missingInsertId = true; }, noReadback: () => { missingReadback = true; },
  };
}
type Fixture = ReturnType<typeof fixture>;

async function post(path: "/register-booking" | "/update-commission", body: Row, headers: Row = { "x-api-key": key }) {
  const layer = (externalApiRouter as any).stack.find((item: any) => item.route?.path === path);
  const res: any = { statusCode: 200, body: undefined, status(code: number) { this.statusCode = code; return this; }, json(value: any) { this.body = value; return this; } };
  await layer.route.stack[0].handle({ body, headers }, res);
  return res;
}
const register = (changes: Row = {}) => post("/register-booking", { ...registration, ...changes });
const update = (changes: Row = {}) => post("/update-commission", { bookingId: 100, agentEmail: marie.email, expectedCommission: 200.75, marginPct: 21.5, ...changes });
function expectNoBookingWrite(f: Fixture) {
  expect(f.events.filter(event => ["insert", "update"].includes(event.kind) && event.table === "bookings")).toEqual([]);
  expect(f.audits()).toEqual([]);
}
function changeAuthority(f: Fixture, change: string) {
  const staff = f.people().find(row => row.id === 20)!;
  const businessOwner = f.people().find(row => row.id === 10)!;
  switch (change) {
    case "manage-false": f.membership().permissions.manageBookings = false; break;
    case "read-only": f.membership().permissions.viewBookings = false; break;
    case "malformed": f.membership().permissions = { viewBookings: true, manageBookings: true }; break;
    case "string-true": f.membership().permissions.manageBookings = "true"; break;
    case "revoked": f.membership().status = "revoked"; break;
    case "staff-inactive": staff.isActive = false; break;
    case "staff-suspended": staff.portalStatus = "suspended"; break;
    case "staff-password": staff.mustChangePassword = true; break;
    case "owner-inactive": businessOwner.isActive = false; break;
    case "owner-suspended": businessOwner.portalStatus = "suspended"; break;
    case "owner-role": businessOwner.role = "admin"; break;
    case "owner-crm": f.rows.get(agentCrmProfiles)![0].agentStatus = "cancelled"; break;
    case "owner-crm-missing": f.rows.get(agentCrmProfiles)!.length = 0; break;
    case "owner-crm-duplicate": f.rows.get(agentCrmProfiles)!.push({ id: 2, userId: 10, agentStatus: "active" }); break;
    case "staff-role-assignment": f.rows.get(staffRoleAssignments)!.push({ id: 2, userId: 20 }); break;
    case "owner-role-assignment": f.rows.get(staffRoleAssignments)!.push({ id: 2, userId: 10 }); break;
    case "nested-owner": f.rows.get(businessStaffMemberships)!.push({ ...structuredClone(member), id: 71, staffUserId: 10, ownerUserId: 30 }); break;
    case "staff-is-owner": f.rows.get(businessStaffMemberships)!.push({ ...structuredClone(member), id: 71, staffUserId: 30, ownerUserId: 20 }); break;
    case "duplicate-membership": f.rows.get(businessStaffMemberships)!.push({ ...structuredClone(member), id: 71 }); break;
    case "changed-owner": f.membership().ownerUserId = 30; break;
    case "owner-archived": f.rows.get(agentRecordMerges)!.push({ id: 2, sourceUserId: 10, primaryUserId: 30 }); break;
    default: throw new Error(`Unknown authority change: ${change}`);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network forbidden"); }));
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  expect(transport.applyOrbitFinancialSnapshot).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.mocked(console.error).mockRestore();
});

describe("external registration preserves the real employee actor and verified business owner", () => {
  it("registers Marie's booking under the owner and exposes it through real owner/Marie list filters", async () => {
    const f = fixture();
    f.seedBooking({ id: 101, isPersonalBooking: true });
    f.seedBooking({ id: 102, agentId: 30 });
    f.seedBooking({ id: 103, agentId: 20 });
    const res = await register({ agentId: 30, ownerUserId: 30, isPersonalBooking: true });
    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({ success: true, bookingId: 200, clientName: "Synthetic client", currentStage: "New Booking", portalUrl: "https://portal.thejltgroup.co.uk/bookings/200" });
    expect(await getBookingById(200)).toMatchObject({ agentId: 10, isPersonalBooking: false, grossCost: "1500.25", expectedCommission: "187.5", orbitMarginPct: "20.25", crmRef: "ORBIT-100", topdogRef: "TD-100", destination: "Synthetic destination", passengers: 2, numberOfNights: 7 });
    const ownerScope = await getBookingActorScope({ user: owner } as any);
    const marieScope = await getBookingActorScope({ user: marie } as any);
    expect(ownerScope).toMatchObject({ managed: false, ownerUserId: 10, actorUserId: 10 });
    expect(marieScope).toMatchObject({ managed: true, ownerUserId: 10, actorUserId: 20 });
    expect((await getBookingsByAgent(ownerScope.ownerUserId)).map(row => row.id)).toEqual([200, 101]);
    expect((await getBookingsByAgent(marieScope.ownerUserId, undefined, marieScope.managed)).map(row => row.id)).toEqual([200]);
    // Also exercise the real restricted list route and its projected/IN query.
    f.membership().permissions.viewCustomerAmounts = true;
    const mounted = router({ businessBookings: businessStaffBookingsRouter });
    const list = await mounted.createCaller({ user: marie, req: {}, res: {} } as any).businessBookings.list({});
    expect(list.items).toEqual([expect.objectContaining({ id: 200, grossPrice: "1500.25" })]);
    expect(list.items[0]).not.toHaveProperty("agentId");
    expect(f.audits()).toEqual([expect.objectContaining({ actorUserId: 20, membershipId: 70, action: "external_booking_created", afterState: { ownerUserId: 10, bookingId: null, entityId: 200, membershipRevision: 4 } })]);
    expect(transport.createBooking.mock.calls[0][1]).not.toBe(f.db);
    expect(transport.referenceLock).toHaveBeenCalledOnce();
    expect(f.events.filter(event => event.kind === "insert").every(event => event.transactional)).toBe(true);
  });

  it.each(["marie@example.test", " MARIE-ORBIT@EXAMPLE.TEST "])("resolves Marie's primary/alias identity %s", async agentEmail => {
    const f = fixture();
    expect((await register({ agentEmail })).statusCode).toBe(201);
    expect(f.booking().agentId).toBe(10);
    expect(f.audits()[0].actorUserId).toBe(20);
  });

  it.each(["legacy-four", "resource-five", "legacy-json", "current"])("allows complete %s approved permissions", async version => {
    const f = fixture();
    const legacy = { viewBookings: true, viewCustomerAmounts: false, addBookingNotes: false, academyAccess: true };
    f.membership().permissions = version === "legacy-four" ? legacy : version === "resource-five" ? { ...legacy, resourceAccess: true } : version === "legacy-json" ? JSON.stringify(legacy) : { ...DEFAULT_BUSINESS_STAFF_PERMISSIONS };
    expect((await register()).statusCode).toBe(201);
    expect(f.booking().agentId).toBe(10);
  });

  it.each(["owner@example.test", "other@example.test", "admin@example.test", "super@example.test"])("keeps ordinary/admin owner identity unchanged for %s", async agentEmail => {
    const f = fixture();
    const person = f.people().find(row => row.email === agentEmail)!;
    expect((await register({ agentEmail })).statusCode).toBe(201);
    expect(f.booking().agentId).toBe(person.id);
    expect(f.audits()).toEqual([]);
    expect(transport.createBooking.mock.calls[0][1]).toBeUndefined();
  });

  it("prefers a primary email over an unrelated CRM alias", async () => {
    const f = fixture();
    f.people().find(row => row.id === 30)!.crmEmail = marie.email;
    expect((await register()).statusCode).toBe(201);
    expect(f.booking().agentId).toBe(10);
  });

  it.each(["primary-archived", "alias-archived", "primary-ambiguous", "alias-ambiguous"])("rejects %s rather than selecting an arbitrary identity", async change => {
    const f = fixture();
    const alias = change.startsWith("alias");
    if (change.endsWith("archived")) f.rows.get(agentRecordMerges)!.push({ id: 1, sourceUserId: 20, primaryUserId: 10 });
    else f.people().push({ ...structuredClone(marie), id: 21 });
    const res = await register({ agentEmail: alias ? marie.crmEmail : marie.email });
    expect(res.statusCode).toBe(409);
    expectNoBookingWrite(f);
  });

  it("ignores an archived duplicate when there is exactly one current primary identity", async () => {
    const f = fixture();
    f.people().push({ ...structuredClone(marie), id: 21 });
    f.rows.get(agentRecordMerges)!.push({ id: 1, sourceUserId: 21, primaryUserId: 20 });
    expect((await register()).statusCode).toBe(201);
    expect(f.audits()[0].actorUserId).toBe(20);
  });

  it.each(["manage-false", "read-only", "malformed", "string-true", "revoked", "staff-inactive", "staff-suspended", "staff-password", "owner-inactive", "owner-suspended", "owner-role", "owner-crm", "owner-crm-missing", "owner-crm-duplicate", "staff-role-assignment", "owner-role-assignment", "nested-owner", "staff-is-owner", "duplicate-membership", "owner-archived"])("denies %s through real authority", async change => {
    const f = fixture();
    changeAuthority(f, change);
    expect((await register()).statusCode).toBe(403);
    expectNoBookingWrite(f);
  });

  it.each(["revoked", "manage-false", "changed-owner", "staff-inactive", "owner-inactive", "owner-crm", "owner-role-assignment", "nested-owner"])("rechecks %s between email resolution and transaction", async change => {
    const f = fixture();
    f.before(() => changeAuthority(f, change));
    expect((await register()).statusCode).toBe(403);
    expectNoBookingWrite(f);
    expect(f.events).toContainEqual({ kind: "rollback" });
  });

  it("rolls back the inserted booking if audit persistence fails", async () => {
    const f = fixture();
    f.failAudit();
    expect((await register()).statusCode).toBe(500);
    expect(f.rows.get(bookings)).toEqual([]);
    expect(f.audits()).toEqual([]);
    expect(f.events).toContainEqual({ kind: "rollback" });
  });

  it.each(["no-insert-id", "no-readback"])("rolls back %s before recording a false creation audit", async change => {
    const f = fixture();
    change === "no-insert-id" ? f.noId() : f.noReadback();
    expect((await register()).statusCode).toBe(500);
    expect(f.rows.get(bookings)).toEqual([]);
    expect(f.audits()).toEqual([]);
    expect(f.events).toContainEqual({ kind: "rollback" });
  });

  it("uses the real uniqueness guard and returns a duplicate reference as 409", async () => {
    const f = fixture();
    f.seedBooking({ crmRef: " orbit-100 " });
    const before = structuredClone(f.rows.get(bookings));
    expect(await register()).toMatchObject({ statusCode: 409, body: { field: "crmRef", conflictingBookingId: 100 } });
    expect(f.rows.get(bookings)).toEqual(before);
    expectNoBookingWrite(f);
  });

  it.each([["absent@example.test", 404], ["instructor@example.test", 403], [123, 400]] as const)("maps resolver denial for %s to HTTP %s", async (agentEmail, statusCode) => {
    const f = fixture();
    expect((await register({ agentEmail })).statusCode).toBe(statusCode);
    expectNoBookingWrite(f);
  });

  it.each([undefined, "wrong-key"])("does not write without valid API authentication (%s)", async apiKey => {
    const f = fixture();
    const res = await post("/register-booking", registration, apiKey ? { "x-api-key": apiKey } : {});
    expect(res.statusCode).toBe(401);
    expectNoBookingWrite(f);
  });
});

describe("managed legacy commission follow-ups keep ownership and fresh financial guards", () => {
  it.each([marie.email, " MARIE-ORBIT@EXAMPLE.TEST "])("accepts managing sender %s and audits their own identity", async agentEmail => {
    const f = fixture();
    f.seedBooking();
    const before = structuredClone(f.booking());
    expect(await update({ agentEmail })).toMatchObject({ statusCode: 200, body: { success: true, bookingId: 100, crmRef: "ORBIT-OLD", ptsRef: "00123", expectedCommission: 200.75, orbitMarginPct: 21.5 } });
    expect(f.booking()).toEqual({ ...before, expectedCommission: 200.75, orbitMarginPct: 21.5 });
    expect(f.audits()[0]).toMatchObject({ actorUserId: 20, membershipId: 70, action: "external_booking_updated", afterState: { ownerUserId: 10, bookingId: 100, entityId: null, membershipRevision: 4 } });
    const writer = transport.updateBookingAdminFields.mock.calls[0][2];
    expect(writer).not.toBe(f.db);
    expect(writer).toBeDefined();
    expect(transport.getCommissionClaimByBooking).toHaveBeenCalledWith(100, writer);
    expect(transport.getBookingById).toHaveBeenCalledWith(100, writer);
    expect(f.events.filter(event => event.table === "commission_claims")).toEqual([expect.objectContaining({ kind: "select", transactional: true, locked: true })]);
    expect(transport.referenceLock).not.toHaveBeenCalled();
  });

  it.each([owner.email, owner.crmEmail, undefined])("retains the original owner/email-omitted legacy path for %s", async agentEmail => {
    const f = fixture();
    f.seedBooking();
    expect((await update({ agentEmail })).statusCode).toBe(200);
    expect(transport.updateBookingAdminFields).toHaveBeenCalledWith(100, { expectedCommission: 200.75, orbitMarginPct: 21.5 });
    expect(transport.getCommissionClaimByBooking).toHaveBeenCalledWith(100);
    expect(f.audits()).toEqual([]);
    expect(f.events.some(event => event.kind === "begin")).toBe(false);
  });

  it.each(["other@example.test", "admin@example.test", "super@example.test", "absent@example.test"])("does not accept mismatched non-managed sender %s, including admins", async agentEmail => {
    const f = fixture();
    f.seedBooking();
    expect([403, 404]).toContain((await update({ agentEmail })).statusCode);
    expectNoBookingWrite(f);
  });

  it.each(["manage-false", "read-only", "malformed", "revoked", "owner-crm", "nested-owner"])("denies a %s managing sender before a legacy write", async change => {
    const f = fixture();
    f.seedBooking();
    changeAuthority(f, change);
    expect((await update()).statusCode).toBe(403);
    expectNoBookingWrite(f);
  });

  it.each([{ agentId: 30 }, { agentId: 20 }, { isPersonalBooking: true }, { isPersonalBooking: null }, { isPersonalBooking: undefined }])("requires a canonical-owner non-personal target %j", async changes => {
    const f = fixture();
    f.seedBooking(changes);
    // A second real employee attempts a staff-owned row: keep this distinct from
    // the intentionally unchanged same-owner-email legacy path.
    let agentEmail = marie.email;
    if (changes.agentId === 20) {
      agentEmail = "employee-two@example.test";
      f.people().push({ ...structuredClone(marie), id: 21, email: agentEmail, crmEmail: null });
      f.rows.get(businessStaffMemberships)!.push({ ...structuredClone(member), id: 71, staffUserId: 21 });
    }
    expect((await update({ agentEmail })).statusCode).toBe(403);
    expectNoBookingWrite(f);
  });

  it.each(["primary-archived", "alias-archived", "primary-ambiguous", "alias-ambiguous"])("rejects %s during legacy sender resolution", async change => {
    const f = fixture();
    f.seedBooking();
    if (change.endsWith("archived")) f.rows.get(agentRecordMerges)!.push({ id: 1, sourceUserId: 20, primaryUserId: 10 });
    else f.people().push({ ...structuredClone(marie), id: 21 });
    expect((await update({ agentEmail: change.startsWith("alias") ? marie.crmEmail : marie.email })).statusCode).toBe(409);
    expectNoBookingWrite(f);
  });

  it.each(["revoked", "manage-false", "changed-owner", "staff-inactive", "owner-crm"])("revalidates %s inside the legacy transaction", async change => {
    const f = fixture();
    f.seedBooking();
    f.before(() => changeAuthority(f, change));
    expect((await update()).statusCode).toBe(403);
    expectNoBookingWrite(f);
    expect(f.events).toContainEqual({ kind: "rollback" });
  });

  it.each(["booking-owner", "personal", "deleted"])("returns 404 after %s changes before the locked write", async change => {
    const f = fixture();
    f.seedBooking();
    f.before(() => {
      if (change === "booking-owner") f.booking().agentId = 30;
      else if (change === "personal") f.booking().isPersonalBooking = true;
      else f.rows.get(bookings)!.length = 0;
    });
    expect((await update()).statusCode).toBe(404);
    expectNoBookingWrite(f);
    expect(f.events).toContainEqual({ kind: "rollback" });
  });

  it.each(["Commission Claimed", "Commission Due for Payment", "Commission Paid", "existing-claim", "racing-stage", "racing-claim"])("holds %s at 409 with no booking write or audit", async change => {
    const f = fixture();
    f.seedBooking();
    const protect = () => {
      if (change.includes("claim")) f.rows.get(commissionClaims)!.push({ id: 90, bookingId: 100, status: "awaiting_payment", agentId: 10, amount: "187.50" });
      else f.booking().currentStage = change === "racing-stage" ? "Commission Paid" : change;
    };
    change.startsWith("racing") ? f.before(protect) : protect();
    expect(await update()).toMatchObject({ statusCode: 409, body: { outcome: "held_for_claim_review" } });
    expectNoBookingWrite(f);
    expect(f.booking().expectedCommission).toBe("187.50");
    expect(f.events).toContainEqual({ kind: "rollback" });
  });

  it("locks a managed newCrmRef update and preserves all other references/financial/owner values", async () => {
    const f = fixture();
    f.seedBooking();
    const before = structuredClone(f.booking());
    expect((await update({ expectedCommission: undefined, marginPct: undefined, newCrmRef: " orbit-new ", agentId: 20, grossCost: 1, ptsRef: "EVIL", topdogRef: "EVIL" })).statusCode).toBe(200);
    expect(f.booking()).toEqual({ ...before, crmRef: "ORBIT-NEW" });
    expect(transport.referenceLock).toHaveBeenCalledOnce();
    expect(f.audits()[0].actorUserId).toBe(20);
  });

  it("can match a managed legacy booking by PTS reference before assigning its CRM reference", async () => {
    const f = fixture();
    f.seedBooking({ crmRef: null, ptsRef: "00123, 00456" });
    expect((await update({ bookingId: undefined, ptsRef: "00456", newCrmRef: "ORBIT-NEW" })).statusCode).toBe(200);
    expect(f.booking()).toMatchObject({ agentId: 10, ptsRef: "00123, 00456", crmRef: "ORBIT-NEW" });
  });

  it("rolls back a duplicate managed newCrmRef assignment using the real guard", async () => {
    const f = fixture();
    f.seedBooking();
    f.seedBooking({ id: 101, agentId: 30, crmRef: "ORBIT-TAKEN" });
    const before = structuredClone(f.rows.get(bookings));
    expect(await update({ newCrmRef: " orbit-taken " })).toMatchObject({ statusCode: 409, body: { field: "crmRef", conflictingBookingId: 101 } });
    expect(f.rows.get(bookings)).toEqual(before);
    expectNoBookingWrite(f);
  });

  it("rolls back an actual legacy update when its employee audit fails", async () => {
    const f = fixture();
    f.seedBooking();
    const before = structuredClone(f.booking());
    f.failAudit();
    expect((await update()).statusCode).toBe(500);
    expect(f.booking()).toEqual(before);
    expect(f.audits()).toEqual([]);
    expect(f.events).toContainEqual({ kind: "rollback" });
  });

  it("does not grant owner impersonation, SSO or claim APIs after registration", async () => {
    const f = fixture();
    expect((await register()).statusCode).toBe(201);
    expect(await getBusinessStaffAuthority(marie)).toMatchObject({ managed: true, orbitReady: false, owner: { id: 10, email: null } });
    for (const path of ["crm.getSsoUrl", "commissionClaims.create", "bookings.togglePreAuth"]) {
      await expect(assertBusinessStaffRouteAllowed(marie, path)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(f.people()).toContainEqual(marie);
    expect(f.people()).toContainEqual(owner);
    expect(f.events.some(event => event.table === "sso_tokens")).toBe(false);
  });
});
