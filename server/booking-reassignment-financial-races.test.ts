import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { TrpcContext } from "./_core/context";
import * as schema from "../drizzle/schema";

const mocks = vi.hoisted(() => {
  // No test in this file may discover a real database through inherited settings.
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
  ]) {
    delete process.env[key];
  }
  return {
    getDb: vi.fn(),
    getBookingById: vi.fn(),
    createNote: vi.fn(),
    updateBookingStage: vi.fn(),
    createInAppNotification: vi.fn(),
    sendDirectEmail: vi.fn(),
    pushClaimStatusToOrbit: vi.fn(),
    delegated: false,
  };
});
vi.mock("./db", async importOriginal => ({
  ...(await importOriginal<typeof import("./db")>()),
  getDb: mocks.getDb,
  getBookingById: mocks.getBookingById,
  createNote: mocks.createNote,
  updateBookingStage: mocks.updateBookingStage,
  createInAppNotification: mocks.createInAppNotification,
}));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: vi.fn(async () =>
    mocks.delegated
      ? {
          managed: true,
          active: true,
          membership: {
            id: 9,
            ownerUserId: 11,
            permissions: { viewBookings: true, manageBookings: true },
          },
        }
      : { managed: false, active: false }
  ),
  assertBusinessStaffRouteAllowed: vi.fn(async () => undefined),
}));
vi.mock("./business-staff-booking-scope", async importOriginal => {
  const actual =
    await importOriginal<typeof import("./business-staff-booking-scope")>();
  return {
    ...actual,
    // Model only the supplied-writer boundary, not membership/audit internals.
    // Keep the production assertBookingActorAccess and ordinary wrapper behavior.
    withBookingActorWrite: vi.fn(
      async (ctx, bookingId, work, mode, options) => {
        if (!mocks.delegated)
          return actual.withBookingActorWrite(
            ctx,
            bookingId,
            work,
            mode,
            options
          );
        return (await mocks.getDb()).transaction((writer: unknown) =>
          work(writer, {
            managed: true,
            ownerUserId: 11,
            actorUserId: ctx.user.id,
            membershipId: 9,
          })
        );
      }
    ),
  };
});
vi.mock("./email", () => ({
  sendDirectEmail: mocks.sendDirectEmail,
  sendNotificationEmail: vi.fn(),
  sendCredentialsEmail: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
}));
vi.mock("./orbit-sync", () => ({
  pushClaimStatusToOrbit: mocks.pushClaimStatusToOrbit,
}));
// Importing the actual route must not initialize an OAuth/provider client.
vi.mock("./_core/sdk", () => ({ sdk: {} }));

import { applyFnfVoucherToBooking, fnfRouter } from "./fnf-router";
import { remittanceRouter } from "./remittance-router";
import { appRouter } from "./routers";

const dialect = new MySqlDialect();
type Row = Record<string, any>;
type Event = {
  kind: string;
  connection: string;
  table?: string;
  sql?: string;
  params?: unknown[];
  lock?: string;
  fields?: string[];
  joins?: string[];
  order?: string[];
  values?: Row;
};
const bookingId = 44;
const now = new Date("2030-01-01T12:00:00Z");
const allocationId = 111;

/** Only equality/AND/IS NULL and the real allocation-use left join are supported.
 * Unknown SQL or nested transactions fail closed. This is an offline interleaving
 * model, not a claim about real MySQL lock scheduling or driver behavior. */
function financialDb() {
  const tables: Record<string, Row[]> = {
    [getTableName(schema.bookings)]: [
      {
        id: bookingId,
        agentId: 11,
        fnfVoucherUsed: false,
        isPersonalBooking: false,
        commissionPreAuthorised: false,
        currentStage: "New Booking",
      },
      { id: 45, agentId: 11, fnfVoucherUsed: false, currentStage: "Cancelled" },
    ],
    [getTableName(schema.fnfVoucherAllocations)]: [
      {
        id: 10,
        agentId: 10,
        totalGranted: 9,
        renewsAt: new Date("2032-06-01"),
        createdAt: now,
      },
      {
        id: 110,
        agentId: 11,
        totalGranted: 9,
        renewsAt: new Date("2029-06-01"),
        createdAt: now,
      },
      {
        id: allocationId,
        agentId: 11,
        totalGranted: 3,
        renewsAt: new Date("2031-06-01"),
        createdAt: now,
      },
      {
        id: 112,
        agentId: 11,
        totalGranted: 8,
        renewsAt: new Date("2031-06-01"),
        createdAt: new Date("2029-12-01"),
      },
    ],
    [getTableName(schema.fnfVoucherUses)]: [],
    [getTableName(schema.users)]: [
      {
        id: 11,
        name: "Synthetic current owner",
        email: "synthetic@example.invalid",
        commissionRatePct: 80,
      },
    ],
    [getTableName(schema.commissionClaims)]: [],
    [getTableName(schema.remittanceLines)]: [
      {
        id: 66,
        batchId: 77,
        remittance: "100.00",
        vatFromPts: "0.00",
        vatFromPortal: null,
        isMatched: false,
        bookingId: null,
        agentId: null,
      },
    ],
    [getTableName(schema.remittanceBatches)]: [{ id: 77 }],
    [getTableName(schema.notes)]: [],
  };
  const events: Event[] = [];
  const controls: {
    beforeTransaction?: () => void;
    failTable?: string;
    failKind?: string;
  } = {};
  const compile = (condition: any) =>
    condition ? dialect.sqlToQuery(condition) : { sql: "", params: [] };
  const booking = () => tables[getTableName(schema.bookings)][0];
  function matches(condition: any, row: Row, name: string): boolean {
    const query = compile(condition);
    const sql = query.sql.replace(/`/g, "").replace(/[()]/g, "");
    let parameter = 0;
    if (!sql) return true;
    return sql
      .split(/\s+and\s+/i)
      .map(part => {
        const equal = /^(\w+)\.(\w+) = \?$/.exec(part);
        if (equal) {
          if (equal[1] !== name)
            throw new Error(`Wrong table in predicate: ${part}`);
          return row[equal[2]] === query.params[parameter++];
        }
        const nil = /^(\w+)\.(\w+) is null$/i.exec(part);
        if (nil && nil[1] === name) return row[nil[2]] == null;
        throw new Error(`Unsupported financial test predicate: ${part}`);
      })
      .every(Boolean);
  }
  const connections: Row[] = [];
  function connection(name: string) {
    const locked = new Set<number>();
    const writer: Row = {
      select(fields?: Row) {
        let table: any;
        let condition: any;
        let limit = Infinity;
        let lock: string | undefined;
        let order: any[] = [];
        const joins: Array<{ table: any; on: any }> = [];
        const query: Row = {
          from(value: any) {
            table = value;
            return query;
          },
          where(value: any) {
            condition = value;
            return query;
          },
          limit(value: number) {
            limit = value;
            return query;
          },
          for(value: string) {
            lock = value;
            return query;
          },
          orderBy(...value: any[]) {
            order = value;
            return query;
          },
          leftJoin(joined: any, on: any) {
            joins.push({ table: joined, on });
            return query;
          },
          then(resolve: any, reject: any) {
            return Promise.resolve()
              .then(() => {
                const tableName = getTableName(table);
                const where = compile(condition);
                events.push({
                  kind: "select",
                  connection: name,
                  table: tableName,
                  ...where,
                  lock,
                  fields: Object.keys(fields ?? {}),
                  joins: joins.map(j => compile(j.on).sql),
                  order: order.map(o => compile(o).sql),
                });
                let rows = (tables[tableName] ?? []).filter(row =>
                  matches(condition, row, tableName)
                );
                if (order.length)
                  rows = [...rows].sort((a, b) => {
                    for (const expression of order) {
                      const text = compile(expression).sql;
                      const column = /`[^`]+`\.`([^`]+)` desc$/i.exec(
                        text
                      )?.[1];
                      if (!column)
                        throw new Error(`Unsupported ordering: ${text}`);
                      const difference = Number(b[column]) - Number(a[column]);
                      if (difference) return difference;
                    }
                    return 0;
                  });
                rows = rows.slice(0, limit);
                if (lock === "update" && table === schema.bookings) {
                  if (name === "root")
                    throw new Error("Booking lock outside a transaction");
                  rows.forEach(row => locked.add(row.id));
                }
                return rows.map(row => {
                  if (!fields) return structuredClone(row);
                  const bindings: Record<string, Row | undefined> = {
                    [tableName]: row,
                  };
                  for (const join of joins) {
                    if (
                      table !== schema.fnfVoucherUses ||
                      join.table !== schema.bookings ||
                      compile(join.on).sql !==
                        "`bookings`.`id` = `fnf_voucher_uses`.`bookingId`"
                    )
                      throw new Error("Unsupported left join");
                    bindings.bookings = tables.bookings.find(
                      booking => booking.id === row.bookingId
                    );
                  }
                  return Object.fromEntries(
                    Object.entries(fields).map(([key, column]) => [
                      key,
                      bindings[getTableName(column.table)]?.[column.name] ??
                        null,
                    ])
                  );
                });
              })
              .then(resolve, reject);
          },
        };
        return query;
      },
      insert(table: any) {
        return {
          values: async (values: Row) => write("insert", table, values),
        };
      },
      update(table: any) {
        return {
          set: (values: Row) => ({
            where: async (condition: any) =>
              write("update", table, values, condition),
          }),
        };
      },
      transaction: vi.fn(async () => {
        throw new Error("Nested transaction is forbidden");
      }),
    };
    function write(kind: string, table: any, values: Row, condition?: any) {
      const tableName = getTableName(table);
      events.push({
        kind,
        connection: name,
        table: tableName,
        values: structuredClone(values),
        ...compile(condition),
      });
      if (
        [
          schema.bookings,
          schema.fnfVoucherUses,
          schema.notes,
          schema.remittanceLines,
        ].includes(table) &&
        !locked.has(bookingId)
      )
        throw new Error(
          `Financial write without booking SELECT FOR UPDATE: ${tableName}`
        );
      if (controls.failTable === tableName && controls.failKind === kind)
        throw new Error("Synthetic write failure");
      const rows = tables[tableName] ?? (tables[tableName] = []);
      if (kind === "insert") {
        const id = Math.max(0, ...rows.map(row => row.id)) + 1;
        rows.push({ id, removedAt: null, ...structuredClone(values) });
        return [{ insertId: id, affectedRows: 1 }];
      }
      let affectedRows = 0;
      for (const row of rows)
        if (matches(condition, row, tableName)) {
          Object.assign(row, structuredClone(values));
          affectedRows++;
        }
      return [{ affectedRows }];
    }
    connections.push(writer);
    return writer;
  }
  const root = connection("root");
  root.transaction = vi.fn(async (work: (writer: any) => Promise<unknown>) => {
    controls.beforeTransaction?.();
    const snapshot = structuredClone(tables);
    const name = `tx${root.transaction.mock.calls.length}`;
    events.push({ kind: "begin", connection: name });
    try {
      const result = await work(connection(name));
      events.push({ kind: "commit", connection: name });
      return result;
    } catch (error) {
      for (const key of Object.keys(tables)) delete tables[key];
      Object.assign(tables, snapshot);
      events.push({ kind: "rollback", connection: name });
      throw error;
    }
  });
  return { root, tables, events, controls, booking, connections };
}

let fixture: ReturnType<typeof financialDb>;
function context(id = 11, role = "agent") {
  return {
    user: {
      id,
      role,
      name: "Synthetic actor",
      isActive: true,
      openId: "financial-race-offline",
    },
    req: {},
    res: {},
  } as TrpcContext;
}
function assertLockedBeforeWrites() {
  const lockIndex = fixture.events.findIndex(
    event =>
      event.kind === "select" &&
      event.table === "bookings" &&
      event.lock === "update"
  );
  expect(lockIndex).toBeGreaterThan(-1);
  const lock = fixture.events[lockIndex];
  expect(lock.sql).toBe("`bookings`.`id` = ?");
  expect(lock.params).toEqual([bookingId]);
  for (const [index, event] of fixture.events.entries()) {
    if (!["insert", "update"].includes(event.kind)) continue;
    expect(index).toBeGreaterThan(lockIndex);
    expect(event.connection).toBe(lock.connection);
  }
}
function expectNoFinancialWrites() {
  expect(
    fixture.events.filter(event => ["insert", "update"].includes(event.kind))
  ).toEqual([]);
  expect(fixture.tables.fnf_voucher_uses).toEqual([]);
  expect(fixture.booking().fnfVoucherUsed).toBe(false);
}

beforeEach(() => {
  vi.useRealTimers();
  vi.setSystemTime(now);
  vi.clearAllMocks();
  mocks.delegated = false;
  fixture = financialDb();
  mocks.getDb.mockResolvedValue(fixture.root);
  mocks.getBookingById.mockImplementation(async () =>
    structuredClone(fixture.booking())
  );
  mocks.createNote.mockImplementation(async (note, writer) =>
    writer.insert(schema.notes).values(note)
  );
  mocks.updateBookingStage.mockResolvedValue(undefined);
  mocks.pushClaimStatusToOrbit.mockResolvedValue(undefined);
});

describe("FnF helper actual locked-owner and atomic ledger behavior", () => {
  it("rejects a stale expected owner before allocation reads or voucher writes", async () => {
    await expect(
      applyFnfVoucherToBooking(bookingId, 7, "Synthetic admin", 10)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    assertLockedBeforeWrites();
    expect(
      fixture.events
        .filter(event => event.kind === "select")
        .map(event => event.table)
    ).toEqual(["bookings"]);
    expectNoFinancialWrites();
    expect(fixture.events.at(-1)?.kind).toBe("rollback");
  });

  it("uses the current owner's newest future allocation and commits the ledger with the booking flag", async () => {
    await expect(
      applyFnfVoucherToBooking(bookingId, 7, "Synthetic admin", 11)
    ).resolves.toEqual({ remaining: 2 });
    expect(fixture.tables.fnf_voucher_uses).toEqual([
      expect.objectContaining({
        allocationId,
        agentId: 11,
        bookingId,
        appliedById: 7,
      }),
    ]);
    expect(fixture.booking().fnfVoucherUsed).toBe(true);
    expect(fixture.tables.bookings[1].fnfVoucherUsed).toBe(false);
    assertLockedBeforeWrites();
    const allocationRead = fixture.events.find(
      event => event.table === "fnf_voucher_allocations"
    );
    expect(allocationRead).toMatchObject({
      params: [11],
      order: [
        "`fnf_voucher_allocations`.`renewsAt` desc",
        "`fnf_voucher_allocations`.`createdAt` desc",
      ],
    });
    expect(
      fixture.events.find(
        event => event.kind === "select" && event.table === "fnf_voucher_uses"
      )
    ).toMatchObject({
      fields: ["id", "removedAt", "bookingId", "bookingStage"],
      joins: ["`bookings`.`id` = `fnf_voucher_uses`.`bookingId`"],
      params: [allocationId],
    });
    expect(fixture.events.at(-1)?.kind).toBe("commit");
    expect(fixture.root.transaction).toHaveBeenCalledTimes(1);
  });

  it.each(["insert", "update"])(
    "rolls back both ledger and flag when %s fails",
    async kind => {
      fixture.controls.failKind = kind;
      fixture.controls.failTable =
        kind === "insert" ? "fnf_voucher_uses" : "bookings";
      await expect(
        applyFnfVoucherToBooking(bookingId, 7, "Synthetic admin", 11)
      ).rejects.toThrow("Synthetic write failure");
      assertLockedBeforeWrites();
      expect(fixture.tables.fnf_voucher_uses).toEqual([]);
      expect(fixture.booking().fnfVoucherUsed).toBe(false);
      expect(fixture.events.at(-1)?.kind).toBe("rollback");
    }
  );

  it("counts cancelled bookings but not explicitly returned or deleted-booking uses", async () => {
    fixture.tables.fnf_voucher_uses.push(
      { id: 1, allocationId, agentId: 11, bookingId: 45, removedAt: null },
      { id: 2, allocationId, agentId: 11, bookingId: 45, removedAt: now },
      { id: 3, allocationId, agentId: 11, bookingId: 999, removedAt: null },
      { id: 4, allocationId: 112, agentId: 11, bookingId: 45, removedAt: null }
    );
    await expect(
      applyFnfVoucherToBooking(bookingId, 7, "Synthetic admin", 11)
    ).resolves.toEqual({ remaining: 1 });
    assertLockedBeforeWrites();
    expect(fixture.tables.fnf_voucher_uses).toHaveLength(5);
  });

  it.each(["missing", "already used", "exhausted", "expired"])(
    "denies %s without financial writes",
    async state => {
      if (state === "missing") fixture.tables.bookings = [];
      if (state === "already used") fixture.booking().fnfVoucherUsed = true;
      if (state === "exhausted")
        fixture.tables.fnf_voucher_allocations.find(
          row => row.id === allocationId
        )!.totalGranted = 0;
      if (state === "expired")
        fixture.tables.fnf_voucher_allocations =
          fixture.tables.fnf_voucher_allocations.filter(row => row.id === 110);
      await expect(
        applyFnfVoucherToBooking(bookingId, 7, "Synthetic admin", 11)
      ).rejects.toThrow();
      expect(
        fixture.events.some(event => ["insert", "update"].includes(event.kind))
      ).toBe(false);
      expect(fixture.events.at(-1)?.kind).toBe("rollback");
    }
  );
});

describe("FnF actual route after a committed transfer", () => {
  it("denies the former owner using the locked row, not a pre-transfer snapshot", async () => {
    fixture.booking().agentId = 10;
    fixture.controls.beforeTransaction = () => {
      fixture.booking().agentId = 11;
    };
    await expect(
      fnfRouter.createCaller(context(10)).applyToBooking({ bookingId })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    assertLockedBeforeWrites();
    expectNoFinancialWrites();
    expect(fixture.booking().agentId).toBe(11);
  });

  it.each([false, true])(
    "current owner applies atomically with delegated writer=%s and no nested transaction",
    async delegated => {
      mocks.delegated = delegated;
      const actorId = delegated ? 12 : 11;
      await expect(
        fnfRouter.createCaller(context(actorId)).applyToBooking({ bookingId })
      ).resolves.toEqual({ success: true, remaining: 2 });
      assertLockedBeforeWrites();
      expect(fixture.tables.fnf_voucher_uses).toEqual([
        expect.objectContaining({
          agentId: 11,
          allocationId,
          appliedById: actorId,
        }),
      ]);
      expect(fixture.booking().fnfVoucherUsed).toBe(true);
      expect(fixture.root.transaction).toHaveBeenCalledTimes(1);
      for (const writer of fixture.connections.slice(1))
        expect(writer.transaction).not.toHaveBeenCalled();
    }
  );

  it.each([false, true])(
    "rolls back a post-ledger flag failure with delegated writer=%s",
    async delegated => {
      mocks.delegated = delegated;
      fixture.controls.failTable = "bookings";
      fixture.controls.failKind = "update";
      await expect(
        fnfRouter
          .createCaller(context(delegated ? 12 : 11))
          .applyToBooking({ bookingId })
      ).rejects.toThrow("Synthetic write failure");
      assertLockedBeforeWrites();
      expect(fixture.tables.fnf_voucher_uses).toEqual([]);
      expect(fixture.booking().fnfVoucherUsed).toBe(false);
      expect(fixture.events.at(-1)?.kind).toBe("rollback");
      expect(fixture.root.transaction).toHaveBeenCalledTimes(1);
    }
  );

  it("does not charge twice when the helper is retried after a successful commit", async () => {
    await applyFnfVoucherToBooking(bookingId, 7, "Synthetic admin", 11);
    await expect(
      fnfRouter.createCaller(context()).applyToBooking({ bookingId })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fixture.tables.fnf_voucher_uses).toHaveLength(1);
    expect(fixture.booking().fnfVoucherUsed).toBe(true);
  });

  it("allows an admin but charges the locked booking owner rather than the actor", async () => {
    await fnfRouter
      .createCaller(context(7, "admin"))
      .applyToBooking({ bookingId });
    expect(fixture.tables.fnf_voucher_uses[0]).toMatchObject({
      agentId: 11,
      allocationId,
      appliedById: 7,
    });
    assertLockedBeforeWrites();
  });
});

describe("actual bookings.togglePreAuth financial owner guard", () => {
  it("rejects a transfer between initial read and locked write without a flag or note", async () => {
    fixture.booking().agentId = 10;
    fixture.controls.beforeTransaction = () => {
      fixture.booking().agentId = 11;
    };
    await expect(
      appRouter
        .createCaller(context(10))
        .bookings.togglePreAuth({ bookingId, preAuthorised: true })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    assertLockedBeforeWrites();
    expectNoFinancialWrites();
    expect(fixture.booking().commissionPreAuthorised).toBe(false);
    expect(mocks.createNote).not.toHaveBeenCalled();
    expect(fixture.booking().agentId).toBe(11);
  });

  it("commits the authorization flag and note using the same locked writer", async () => {
    await expect(
      appRouter
        .createCaller(context())
        .bookings.togglePreAuth({ bookingId, preAuthorised: true })
    ).resolves.toEqual({ success: true });
    expect(fixture.booking().commissionPreAuthorised).toBe(true);
    expect(fixture.tables.notes).toHaveLength(1);
    expect(mocks.createNote.mock.calls[0][1]).toBe(fixture.connections[1]);
    assertLockedBeforeWrites();
  });

  it("rolls back the authorization flag if writing its note fails", async () => {
    fixture.controls.failTable = "notes";
    fixture.controls.failKind = "insert";
    await expect(
      appRouter
        .createCaller(context())
        .bookings.togglePreAuth({ bookingId, preAuthorised: true })
    ).rejects.toThrow("Synthetic write failure");
    expect(fixture.booking().commissionPreAuthorised).toBe(false);
    expect(fixture.tables.notes).toEqual([]);
    expect(fixture.events.at(-1)?.kind).toBe("rollback");
    assertLockedBeforeWrites();
  });
});

describe("actual remittance.matchLine refuses a stale payee snapshot", () => {
  it("does not assign a line to the former owner after a transfer before the guarded update", async () => {
    fixture.booking().agentId = 10;
    fixture.controls.beforeTransaction = () => {
      fixture.booking().agentId = 11;
    };
    await expect(
      remittanceRouter
        .createCaller(context(7, "admin"))
        .matchLine({ lineId: 66, bookingId })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    assertLockedBeforeWrites();
    expectNoFinancialWrites();
    expect(
      fixture.tables[getTableName(schema.remittanceLines)][0]
    ).toMatchObject({
      isMatched: false,
      agentId: null,
      bookingId: null,
    });
    expect(mocks.updateBookingStage).not.toHaveBeenCalled();
    expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
    expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
    expect(fixture.booking().agentId).toBe(11);
  });
});

afterEach(() => {
  vi.useRealTimers();
});
