import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as schema from "../drizzle/schema";

const mocks = vi.hoisted(() => {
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
    updateBookingStage: vi.fn(),
    createInAppNotification: vi.fn(),
    sendDirectEmail: vi.fn(),
    pushClaimStatusToOrbit: vi.fn(),
  };
});
vi.mock("./db", () => ({
  getDb: mocks.getDb,
  updateBookingStage: mocks.updateBookingStage,
  createInAppNotification: mocks.createInAppNotification,
}));
vi.mock("./email", () => ({ sendDirectEmail: mocks.sendDirectEmail }));
vi.mock("./orbit-sync", () => ({
  pushClaimStatusToOrbit: mocks.pushClaimStatusToOrbit,
}));
import { remittanceRouter } from "./remittance-router";

type Row = Record<string, any>;
const dialect = new MySqlDialect();
const bookingId = 44;
const oldPayee = 10;
const newOwner = 20;
const receivedAt = new Date("2026-11-01T09:00:00Z");
const paidAt = new Date("2026-10-31T09:00:00Z");

/** Offline SQL-shaped ORM, not a simulation of MySQL scheduling. Unknown
 * predicates, nested transactions and financial reads/writes without the real
 * parent lock fail closed. Both routes and the owner guard are production code. */
function offlineDb() {
  const tables: Record<string, Row[]> = {
    bookings: [
      {
        id: bookingId,
        agentId: newOwner,
        ptsRef: "SYNTHETIC",
        topdogRef: "TOPDOG",
      },
    ],
    users: [
      {
        id: oldPayee,
        name: "Original payee",
        email: "old@example.invalid",
        commissionRatePct: 75,
      },
      {
        id: newOwner,
        name: "New owner",
        email: "new@example.invalid",
        commissionRatePct: 90,
      },
    ],
    commission_claims: [],
    remittance_batches: [{ id: 77 }],
    remittance_lines: [
      {
        id: 66,
        batchId: 77,
        bookingId: null,
        agentId: null,
        agentName: null,
        agentEmail: null,
        isMatched: false,
        remittance: "100.00",
        vatFromPts: "5.00",
        vatFromPortal: null,
        remit80: "76.00",
        jlt20: "19.00",
        processingClaimId: null,
        pushedToAgent: false,
      },
    ],
  };
  const events: Row[] = [];
  const controls: { beforeTransaction?: () => void; failTable?: string } = {};
  const compile = (condition: any) =>
    condition ? dialect.sqlToQuery(condition) : { sql: "", params: [] };
  function matches(condition: any, row: Row, table: string) {
    const query = compile(condition);
    if (!query.sql) return true;
    const parts = query.sql
      .replace(/`/g, "")
      .replace(/[()]/g, "")
      .split(/\s+and\s+/i);
    return parts
      .map((part, index) => {
        const equal = /^(\w+)\.(\w+) = \?$/.exec(part);
        if (!equal || equal[1] !== table)
          throw new Error(`Unsupported offline predicate: ${part}`);
        return row[equal[2]] === query.params[index];
      })
      .every(Boolean);
  }
  function connection(tx: number): any {
    let parentLocked = false;
    function requireParent(table: string) {
      if (["commission_claims", "users"].includes(table) && !parentLocked) {
        throw new Error(`Payee read/write before parent lock: ${table}`);
      }
    }
    return {
      select(fields?: Row) {
        let table: any,
          condition: any,
          limit = Infinity,
          lock: string | undefined;
        const query: any = {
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
          then(resolve: any, reject: any) {
            return Promise.resolve()
              .then(() => {
                const name = getTableName(table);
                requireParent(name);
                if (!tables[name])
                  throw new Error(`Unexpected offline table: ${name}`);
                if (lock) {
                  expect(tx).toBeGreaterThan(0);
                  expect(lock).toBe("update");
                  if (table === schema.bookings) parentLocked = true;
                }
                events.push({
                  kind: "read",
                  table: name,
                  tx,
                  lock,
                  ...compile(condition),
                });
                return tables[name]
                  .filter(row => matches(condition, row, name))
                  .slice(0, limit)
                  .map(row =>
                    fields
                      ? Object.fromEntries(
                          Object.entries(fields).map(([key, column]) => [
                            key,
                            row[column.name],
                          ])
                        )
                      : structuredClone(row)
                  );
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
      transaction: async () => {
        throw new Error("Nested transaction prohibited");
      },
    };
    function write(kind: string, table: any, values: Row, condition?: any) {
      const name = getTableName(table);
      requireParent(name);
      if (
        table === schema.remittanceLines &&
        values.bookingId != null &&
        !parentLocked
      ) {
        throw new Error("Matched remittance write without parent lock");
      }
      events.push({
        kind,
        table: name,
        tx,
        values: structuredClone(values),
        ...compile(condition),
      });
      if (controls.failTable === name)
        throw new Error("Synthetic write failure");
      const rows = tables[name];
      if (kind === "insert") {
        const id = Math.max(0, ...rows.map(row => row.id)) + 1;
        rows.push({ id, ...structuredClone(values) });
        return [{ insertId: id }];
      }
      rows
        .filter(row => matches(condition, row, name))
        .forEach(row => Object.assign(row, structuredClone(values)));
      return [{ affectedRows: 1 }];
    }
  }
  const root = connection(0);
  let txId = 0;
  root.transaction = async (work: any) => {
    controls.beforeTransaction?.();
    const snapshot = structuredClone(tables);
    const tx = ++txId;
    events.push({ kind: "begin", tx });
    try {
      const result = await work(connection(tx));
      events.push({ kind: "commit", tx });
      return result;
    } catch (error) {
      for (const key of Object.keys(tables)) delete tables[key];
      Object.assign(tables, snapshot);
      events.push({ kind: "rollback", tx });
      throw error;
    }
  };
  return { root, tables, events, controls };
}
let fixture: ReturnType<typeof offlineDb>;
function claim(
  status = "awaiting_payment",
  agentId = newOwner,
  receipt: Date | null = null
) {
  const value = {
    id: 99,
    bookingId,
    agentId,
    status,
    vatAmount: "20.00",
    grossAmount: "100.00",
    paidAt,
    paidById: 7,
    agentPaymentReceivedAt: receipt,
    agentPaymentReceivedById: receipt ? agentId : null,
    remittanceLineId: 55,
  };
  fixture.tables.commission_claims.push(value);
  return value;
}
function caller() {
  return remittanceRouter.createCaller({
    user: { id: 7, role: "admin" },
    req: {},
    res: {},
  } as any);
}
const routes = ["upload", "match"] as const;
type Route = (typeof routes)[number];
async function execute(route: Route, ref = "SYNTHETIC") {
  return route === "upload"
    ? caller().uploadBatch({
        name: "Synthetic only",
        weekOf: "2026-12-01",
        rows: [
          {
            Client: "Synthetic client",
            "Booking Reference": ref,
            Remittance: "100.00",
            VAT: "5.00",
            Agent: "CSV must not override payee",
            Email: "csv@example.invalid",
          },
        ],
      })
    : caller().matchLine({ lineId: 66, bookingId });
}
function resultLine(route: Route) {
  return route === "upload"
    ? fixture.tables.remittance_lines.at(-1)!
    : fixture.tables.remittance_lines[0];
}
function financialWrites() {
  return fixture.events.filter(
    event =>
      ["insert", "update"].includes(event.kind) &&
      ["commission_claims", "remittance_lines"].includes(event.table)
  );
}
function expectPayee(route: Route, agentId: number) {
  const old = agentId === oldPayee;
  expect(resultLine(route)).toMatchObject({
    bookingId,
    isMatched: true,
    agentId,
    agentName: old ? "Original payee" : "New owner",
    agentEmail: old ? "old@example.invalid" : "new@example.invalid",
    vatFromPortal: "20.00",
    remit80: old ? "60.00" : "72.00",
    jlt20: old ? "20.00" : "8.00",
  });
  const lockIndex = fixture.events.findIndex(
    event => event.table === "bookings" && event.lock === "update"
  );
  expect(lockIndex).toBeGreaterThan(-1);
  const lock = fixture.events[lockIndex];
  for (const event of fixture.events.filter(event =>
    ["commission_claims", "users"].includes(event.table)
  )) {
    expect(fixture.events.indexOf(event)).toBeGreaterThan(lockIndex);
    expect(event.tx).toBe(lock.tx);
  }
  for (const event of financialWrites()) expect(event.tx).toBe(lock.tx);
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
  ]) {
    expect(process.env[key]).toBeUndefined();
  }
  fixture = offlineDb();
  mocks.getDb.mockResolvedValue(fixture.root);
  mocks.updateBookingStage.mockResolvedValue(undefined);
  mocks.pushClaimStatusToOrbit.mockImplementation(async () => {
    expect(fixture.events.some(event => event.kind === "commit")).toBe(true);
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network prohibited");
    })
  );
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  expect(mocks.sendDirectEmail).not.toHaveBeenCalled();
  expect(mocks.createInAppNotification).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe.each(routes)("actual remittance %s after booking handover", route => {
  it("uses the transferred unpaid claim payee and preserves payment-run semantics", async () => {
    claim();
    await execute(route);
    expectPayee(route, newOwner);
    expect(fixture.tables.commission_claims[0]).toMatchObject({
      agentId: newOwner,
      status: "awaiting_payment",
      grossAmount: "100.00",
      remittanceLineId: resultLine(route).id,
      agentPaymentReceivedAt: null,
      vatAmount: "20.00",
      paidAt,
      paidById: 7,
    });
    expect(mocks.updateBookingStage).toHaveBeenCalledWith(
      bookingId,
      "Commission Due for Payment",
      7,
      expect.objectContaining({ select: expect.any(Function) })
    );
    expect(mocks.pushClaimStatusToOrbit).toHaveBeenCalledWith(bookingId);
  });

  it("writes the due stage before the booking lock is released", async () => {
    claim();
    mocks.updateBookingStage.mockImplementation(
      async (_id, _stage, _actor, writer) => {
        expect(writer).toEqual(
          expect.objectContaining({ select: expect.any(Function) })
        );
        expect(fixture.events.some(event => event.kind === "commit")).toBe(
          false
        );
      }
    );
    await execute(route);
    expect(mocks.updateBookingStage).toHaveBeenCalledTimes(1);
    expect(fixture.events.some(event => event.kind === "commit")).toBe(true);
  });

  it("rolls back remittance attribution and claim linkage if the atomic stage write fails", async () => {
    claim();
    const previousClaims = structuredClone(fixture.tables.commission_claims);
    const previousLines = structuredClone(fixture.tables.remittance_lines);
    mocks.updateBookingStage.mockRejectedValue(
      new Error("Synthetic stage failure")
    );
    await expect(execute(route)).rejects.toThrow("Synthetic stage failure");
    expect(fixture.tables.commission_claims).toEqual(previousClaims);
    expect(fixture.tables.remittance_lines).toEqual(previousLines);
    expect(fixture.events.some(event => event.kind === "rollback")).toBe(true);
    expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });

  it.each([
    ["paid", null],
    ["awaiting_payment", receivedAt],
    ["processing", receivedAt],
    ["notice_hold", receivedAt],
    ["pending", receivedAt],
  ])(
    "retains old payee with status %s and receipt %s without changing settled claim history",
    async (status, receipt) => {
      const original = structuredClone(
        claim(status as string, oldPayee, receipt as Date | null)
      );
      await execute(route);
      expectPayee(route, oldPayee);
      expect(fixture.tables.bookings[0].agentId).toBe(newOwner);
      expect(fixture.tables.commission_claims).toEqual([original]);
      expect(mocks.updateBookingStage).not.toHaveBeenCalled();
      expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
    }
  );

  it("keeps processing review behavior and uses the claim rather than the operational owner", async () => {
    const original = structuredClone(claim("processing", oldPayee));
    const result = await execute(route);
    expectPayee(route, oldPayee);
    expect(resultLine(route).processingClaimId).toBe(99);
    expect(result).toMatchObject(
      route === "upload" ? { processingFlagCount: 1 } : { needsReview: true }
    );
    expect(fixture.tables.commission_claims).toEqual([original]);
    expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });

  it("does not substitute the booking owner when an existing claim has another status", async () => {
    claim("notice_hold", oldPayee);
    await execute(route);
    expectPayee(route, oldPayee);
  });

  it("falls back to the operational booking owner only when there is no claim", async () => {
    await execute(route);
    expect(resultLine(route)).toMatchObject({
      agentId: newOwner,
      agentName: "New owner",
      agentEmail: "new@example.invalid",
      remit80: "85.50",
      jlt20: "9.50",
      vatFromPortal: null,
    });
  });

  it("re-reads a concurrently changed financial payee under the parent lock", async () => {
    claim("awaiting_payment", oldPayee);
    fixture.controls.beforeTransaction = () => {
      fixture.tables.commission_claims[0].agentId = newOwner;
    };
    await execute(route);
    expectPayee(route, newOwner);
    expect(
      fixture.events.filter(
        event => event.table === "commission_claims" && event.tx === 0
      )
    ).toEqual([]);
  });

  it("observes a concurrent receipt instead of rewriting settled financial history", async () => {
    claim("awaiting_payment", oldPayee);
    let original: Row;
    fixture.controls.beforeTransaction = () => {
      fixture.tables.commission_claims[0].agentPaymentReceivedAt = receivedAt;
      original = structuredClone(fixture.tables.commission_claims[0]);
    };
    await execute(route);
    expectPayee(route, oldPayee);
    expect(fixture.tables.commission_claims).toEqual([original!]);
    expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });

  it("rejects a stale operational owner before any claim read or line write", async () => {
    fixture.tables.bookings[0].agentId = oldPayee;
    claim("paid", oldPayee);
    fixture.controls.beforeTransaction = () => {
      fixture.tables.bookings[0].agentId = newOwner;
    };
    await expect(execute(route)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(financialWrites()).toEqual([]);
    expect(
      fixture.events.some(event => event.table === "commission_claims")
    ).toBe(false);
    expect(fixture.tables.bookings[0].agentId).toBe(newOwner);
    expect(mocks.updateBookingStage).not.toHaveBeenCalled();
    expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });

  it("honors an explicit zero claim VAT", async () => {
    claim("paid", oldPayee).vatAmount = "0.00";
    await execute(route);
    expect(resultLine(route)).toMatchObject({
      vatFromPortal: "0.00",
      remit80: "75.00",
      jlt20: "25.00",
    });
  });

  it.each(["awaiting_payment", "processing", "paid"])(
    "preserves existing %s-first claim priority",
    async status => {
      // Legacy defensive coverage: current schema permits one claim per booking.
      claim("notice_hold", oldPayee, receivedAt).id = 95;
      claim("paid", oldPayee).id = 96;
      if (status !== "paid") claim("processing", oldPayee).id = 97;
      if (status === "awaiting_payment")
        claim("awaiting_payment", newOwner).id = 98;
      await execute(route);
      expectPayee(route, status === "awaiting_payment" ? newOwner : oldPayee);
      expect(resultLine(route).processingClaimId).toBe(
        status === "processing" ? 97 : null
      );
    }
  );
});

describe("manual remittance matching preserves already-settled lines", () => {
  it.each([
    ["paid", null],
    ["awaiting_payment", receivedAt],
    ["notice_hold", receivedAt],
  ])(
    "is a complete financial no-op for same-booking %s history",
    async (status, receipt) => {
      claim(status as string, oldPayee, receipt as Date | null);
      Object.assign(fixture.tables.remittance_lines[0], {
        bookingId,
        isMatched: true,
        agentId: oldPayee,
        agentName: "Historical name",
        agentEmail: "historic@example.invalid",
        remit80: "63.21",
        jlt20: "16.79",
        vatFromPortal: "20.00",
        pushedToAgent: true,
      });
      const before = structuredClone(fixture.tables);
      await expect(execute("match")).resolves.toEqual({
        ok: true,
        needsReview: false,
      });
      expect(fixture.tables).toEqual(before);
      expect(financialWrites()).toEqual([]);
      expect(mocks.updateBookingStage).not.toHaveBeenCalled();
      expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
    }
  );

  it("rejects moving an already-matched historical line to a different booking", async () => {
    Object.assign(fixture.tables.remittance_lines[0], {
      bookingId: 123,
      isMatched: true,
      agentId: oldPayee,
    });
    const before = structuredClone(fixture.tables.remittance_lines);
    await expect(execute("match")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fixture.tables.remittance_lines).toEqual(before);
    expect(financialWrites()).toEqual([]);
  });

  it("preserves admin-entered line VAT when no claim VAT exists", async () => {
    claim("paid", oldPayee).vatAmount = null as any;
    fixture.tables.remittance_lines[0].vatFromPortal = "12.00";
    await execute("match");
    expect(resultLine("match")).toMatchObject({
      vatFromPortal: "12.00",
      remit80: "66.00",
      jlt20: "22.00",
    });
  });
});

describe("upload reference matching and unmatched fallback", () => {
  it("uses the financial payee when matching the alternate TopDog reference", async () => {
    claim("paid", oldPayee);
    await execute("upload", "TOPDOG");
    expectPayee("upload", oldPayee);
  });

  it("keeps unmatched CSV identity, split and batch counts", async () => {
    const result = await execute("upload", "MISSING");
    expect(result).toMatchObject({
      matchedCount: 0,
      unmatchedCount: 1,
      processingFlagCount: 0,
    });
    expect(resultLine("upload")).toMatchObject({
      bookingId: null,
      agentId: null,
      isMatched: false,
      agentName: "CSV must not override payee",
      agentEmail: "csv@example.invalid",
      remit80: "76.00",
      jlt20: "19.00",
    });
    expect(fixture.events.some(event => event.kind === "begin")).toBe(false);
    expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "retains original unrounded split inputs with a claim=%s",
    async hasClaim => {
      if (hasClaim) claim("paid", oldPayee);
      await caller().uploadBatch({
        name: "Synthetic precision compatibility",
        weekOf: "2026-12-01",
        rows: [
          {
            Client: "Synthetic client",
            "Booking Reference": "SYNTHETIC",
            Remittance: "100.006",
            VAT: "5.004",
          },
        ],
      });
      const rate = hasClaim ? 0.75 : 0.9;
      const effectiveVat = hasClaim ? 20 : 5.004;
      const expected = ((100.006 - effectiveVat) * rate).toFixed(2);
      const prematurelyRounded = (
        (Number((100.006).toFixed(2)) -
          (hasClaim ? 20 : Number((5.004).toFixed(2)))) *
        rate
      ).toFixed(2);
      expect(expected).not.toBe(prematurelyRounded);
      const line = resultLine("upload");
      expect(line).toMatchObject({
        agentId: hasClaim ? oldPayee : newOwner,
        remittance: "100.01",
        vatFromPts: "5.00",
        remit80: expected,
        jlt20: ((100.006 - effectiveVat) * (1 - rate)).toFixed(2),
      });
      expect(line).not.toHaveProperty("_rawRemittanceAmount");
      expect(line).not.toHaveProperty("_rawVatAmount");
      expect(line).not.toHaveProperty("_bookingOwnerId");
    }
  );
});


describe.each(routes)("guarded remittance %s preparation and replay", route => {
  it.each(["pending", "notice_hold", "top_up_required"])("does not advance a booking or mutate its held %s claim", async status => {
    const original = structuredClone(claim(status, oldPayee));
    await execute(route);
    expect(fixture.tables.commission_claims).toEqual([original]);
    expect(mocks.updateBookingStage).not.toHaveBeenCalled();
    expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });
  it("does not spuriously advance a booking with no claim", async () => {
    await execute(route);
    expect(fixture.tables.commission_claims).toEqual([]);
    expect(mocks.updateBookingStage).not.toHaveBeenCalled();
    expect(mocks.pushClaimStatusToOrbit).not.toHaveBeenCalled();
  });
  it("preserves immutable paidAt, paidById, gross and claim VAT while linking preparation", async () => {
    claim(); await execute(route);
    expect(fixture.tables.commission_claims[0]).toMatchObject({ paidAt, paidById: 7, vatAmount: "20.00", grossAmount: "100.00", status: "awaiting_payment" });
  });
});

describe("manual match replay financial evidence", () => {
  it("preserves an already-flagged processing match without changing payee, rates or amounts", async () => {
    claim("processing");
    Object.assign(fixture.tables.remittance_lines[0], { bookingId, isMatched: true, agentId: newOwner, processingClaimId: 99, vatFromPortal: "9.87", remit80: "62.34", jlt20: "7.66" });
    const before = structuredClone(fixture.tables);
    await execute("match"); await execute("match");
    expect(fixture.tables).toEqual(before); expect(financialWrites()).toEqual([]);
  });
  it("preserves an already-linked awaiting remittance without recalculating or advancing", async () => {
    const existing = claim(); existing.remittanceLineId = 66;
    Object.assign(fixture.tables.remittance_lines[0], { bookingId, isMatched: true, agentId: newOwner, vatFromPortal: "9.87", remit80: "62.34", jlt20: "7.66" });
    const before = structuredClone(fixture.tables);
    await execute("match"); await execute("match");
    expect(fixture.tables).toEqual(before);
    expect(financialWrites()).toEqual([]);
    expect(mocks.updateBookingStage).not.toHaveBeenCalled();
  });
  it("does not rewrite a pushed line even when its claim is still unpaid", async () => {
    claim(); Object.assign(fixture.tables.remittance_lines[0], { bookingId, isMatched: true, agentId: oldPayee, pushedToAgent: true, pushedAt: paidAt, remit80: "62.34", jlt20: "7.66" });
    const before = structuredClone(fixture.tables);
    await execute("match"); expect(fixture.tables).toEqual(before);
    expect(financialWrites()).toEqual([]);
    expect(mocks.updateBookingStage).not.toHaveBeenCalled();
  });
});
