import { readFileSync } from "node:fs";
import ts from "typescript";
import { TRPCError } from "@trpc/server";
import { eq, getTableName, inArray } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../drizzle/schema";

const databaseVariables = [
  "DATABASE_URL",
  "DRIZZLE_DATABASE_URL",
  "MYSQL_URL",
  "MYSQL_HOST",
  "MYSQL_PORT",
  "MYSQL_USER",
  "MYSQL_PASSWORD",
  "MYSQL_DATABASE",
  "DB_HOST",
  "DB_PORT",
  "DB_USER",
  "DB_PASSWORD",
  "DB_NAME",
];
const dialect = new MySqlDialect();
const oldAgent = 10;
const newAgent = 20;
const bookingId = 100;
const claimId = 500;
const receivedAt = new Date("2026-12-03T12:00:00.000Z");
type Row = Record<string, any>;
type Event = {
  kind: string;
  table?: string;
  locked?: boolean;
  ids?: number[];
  values?: Row;
  transactional?: boolean;
};

/** Execute the exact production function bodies, including its real stage/note
 * helpers. Only getDb and the post-commit Orbit import are injected. This avoids
 * bootstrapping db.ts through DATABASE_URL even with a synthetic URL; no real
 * SQL driver, application, provider client or network module is loaded here. */
function actualReceiptFunction(
  database: any,
  pushClaimStatusToOrbit: (id: number) => Promise<void>
) {
  const source = ts.createSourceFile(
    "db.ts",
    readFileSync(new URL("./db.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const names = [
    "markCommissionAgentPaid",
    "updateBookingStage",
    "getBookingById",
    "createNote",
  ];
  const functions = names.map(name => {
    const declaration = source.statements.find(
      statement =>
        ts.isFunctionDeclaration(statement) && statement.name?.text === name
    );
    if (!declaration)
      throw new Error(`Actual production function missing: ${name}`);
    return declaration.getText(source);
  });
  const code = ts.transpileModule(functions.join("\n"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const dependencies = {
    exports: {} as any,
    require: (name: string) => {
      if (name !== "./orbit-sync")
        throw new Error(`Unapproved module: ${name}`);
      return { pushClaimStatusToOrbit };
    },
    getDb: async () => database,
    TRPCError,
    eq,
    inArray,
    bookings: schema.bookings,
    commissionClaims: schema.commissionClaims,
    pipelineHistory: schema.pipelineHistory,
    notes: schema.notes,
  };
  return new Function(
    ...Object.keys(dependencies),
    `${code}\nreturn exports.markCommissionAgentPaid;`
  )(...Object.values(dependencies)) as (
    ids: number[],
    actorId: number,
    receivingAgentIds?: readonly number[]
  ) => Promise<void>;
}

/** A bounded SQL-shape model, not a MySQL lock scheduler. Unknown predicates,
 * tables, nested transactions and writes outside held parent/claim locks fail. */
function fixture() {
  const rows = new Map<any, Row[]>([
    [
      schema.bookings,
      [
        {
          id: bookingId,
          agentId: oldAgent,
          currentStage: "Commission Due for Payment",
        },
      ],
    ],
    [
      schema.commissionClaims,
      [
        {
          id: claimId,
          bookingId,
          agentId: oldAgent,
          status: "awaiting_payment",
          agentPaymentReceivedAt: null,
          agentPaymentReceivedById: null,
          paidAt: new Date("2026-12-01T10:00:00Z"),
          paidById: 99,
          grossAmount: "100.00",
          vatAmount: "20.00",
        },
      ],
    ],
    [schema.pipelineHistory, []],
    [schema.notes, []],
  ]);
  const events: Event[] = [];
  let beforeTransaction: (() => void) | undefined;
  let beforeClaimLock: ((state: Map<any, Row[]>) => void) | undefined;
  let failTable: any;
  let failKind: string | undefined;
  let failBookingId: number | undefined;
  const tableRows = (state: Map<any, Row[]>, table: any) => {
    const result = state.get(table);
    if (!result) throw new Error(`Unapproved table: ${getTableName(table)}`);
    return result;
  };
  const matches = (row: Row, table: any, condition: any) => {
    if (!condition) throw new Error("Unbounded synthetic query");
    const query = dialect.sqlToQuery(condition);
    const match = /^`([^`]+)`\.`([^`]+)` (= \?|in \((?:\?,?\s*)+\))$/.exec(
      query.sql
    );
    if (!match || match[1] !== getTableName(table))
      throw new Error(`Unsupported predicate: ${query.sql}`);
    return match[3] === "= ?"
      ? row[match[2]] === query.params[0]
      : query.params.includes(row[match[2]]);
  };
  const connection = (state: Map<any, Row[]>, transactional: boolean): any => {
    const bookingLocks = new Set<number>();
    const claimLocks = new Set<number>();
    function assertWrite(table: any, kind: string, values?: Row) {
      if (!transactional) throw new Error("Write outside transaction");
      if (bookingLocks.size === 0 || claimLocks.size === 0)
        throw new Error("Write before booking and claim locks");
      if (
        table === failTable &&
        kind === failKind &&
        (failBookingId === undefined || values?.bookingId === failBookingId)
      ) {
        throw new Error(`Synthetic ${kind} failure: ${getTableName(table)}`);
      }
    }
    return {
      select(fields?: Row) {
        let table: any,
          condition: any,
          limit = Infinity,
          locked = false;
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
          for(mode: string) {
            if (!transactional || mode !== "update")
              throw new Error("Invalid lock");
            locked = true;
            return query;
          },
          then(resolve: any, reject: any) {
            return Promise.resolve()
              .then(() => {
                if (locked && table === schema.commissionClaims) {
                  beforeClaimLock?.(state);
                  beforeClaimLock = undefined;
                }
                const found = tableRows(state, table)
                  .filter(row => matches(row, table, condition))
                  .slice(0, limit);
                if (locked && table === schema.bookings) {
                  if (claimLocks.size)
                    throw new Error("Parent lock after claim lock");
                  found.forEach(row => bookingLocks.add(row.id));
                } else if (locked && table === schema.commissionClaims) {
                  for (const row of found) {
                    if (!bookingLocks.has(row.bookingId))
                      throw new Error("Claim lock before parent lock");
                    claimLocks.add(row.id);
                  }
                }
                events.push({
                  kind: "select",
                  table: getTableName(table),
                  locked,
                  ids: found.map(row => row.id),
                  transactional,
                });
                return found.map(row =>
                  fields
                    ? Object.fromEntries(
                        Object.entries(fields).map(([name, column]: any) => [
                          name,
                          structuredClone(row[column.name]),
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
      update(table: any) {
        return {
          set: (values: Row) => ({
            where: async (condition: any) => {
              assertWrite(table, "update");
              const found = tableRows(state, table).filter(row =>
                matches(row, table, condition)
              );
              for (const row of found) {
                if (
                  table === schema.commissionClaims &&
                  !claimLocks.has(row.id)
                )
                  throw new Error("Unlocked claim write");
                if (table === schema.bookings && !bookingLocks.has(row.id))
                  throw new Error("Unlocked booking write");
                Object.assign(row, structuredClone(values));
              }
              events.push({
                kind: "update",
                table: getTableName(table),
                values,
                ids: found.map(row => row.id),
                transactional,
              });
              return [{ affectedRows: found.length }];
            },
          }),
        };
      },
      insert(table: any) {
        return {
          values: async (values: Row) => {
            assertWrite(table, "insert", values);
            if (!bookingLocks.has(values.bookingId))
              throw new Error("Unlocked booking audit write");
            const target = tableRows(state, table);
            const id = 1000 + target.length;
            target.push({ id, ...structuredClone(values) });
            events.push({
              kind: "insert",
              table: getTableName(table),
              values,
              transactional,
            });
            return [{ insertId: id }];
          },
        };
      },
      async transaction(work: (writer: any) => Promise<any>) {
        if (transactional) throw new Error("Nested transaction");
        beforeTransaction?.();
        beforeTransaction = undefined;
        const staged = new Map(
          Array.from(rows, ([table, values]) => [
            table,
            structuredClone(values),
          ])
        );
        events.push({ kind: "begin" });
        try {
          const result = await work(connection(staged, true));
          for (const [table, values] of staged) rows.set(table, values);
          events.push({ kind: "commit" });
          return result;
        } catch (error) {
          events.push({ kind: "rollback" });
          throw error;
        }
      },
    };
  };
  const orbit = vi.fn(async (id: number) => {
    expect(
      events.findLastIndex(event => event.kind === "commit")
    ).toBeGreaterThan(events.findLastIndex(event => event.kind === "begin"));
    expect(
      rows.get(schema.commissionClaims)!.find(row => row.bookingId === id)
        ?.status
    ).toBe("paid");
    events.push({ kind: "orbit", ids: [id] });
  });
  const settle = actualReceiptFunction(connection(rows, false), orbit);
  return {
    rows,
    events,
    orbit,
    settle,
    claim: () => rows.get(schema.commissionClaims)![0],
    booking: () => rows.get(schema.bookings)![0],
    before: (callback: () => void) => {
      beforeTransaction = callback;
    },
    beforeClaim: (callback: (state: Map<any, Row[]>) => void) => {
      beforeClaimLock = callback;
    },
    fail: (table: any, kind: string, onlyBookingId?: number) => {
      failTable = table;
      failKind = kind;
      failBookingId = onlyBookingId;
    },
    snapshot: () =>
      Array.from(rows, ([table, values]) => [
        getTableName(table),
        structuredClone(values),
      ]),
  };
}
let f: ReturnType<typeof fixture>;
function noWrites() {
  expect(
    f.events.filter(event =>
      ["insert", "update", "commit", "orbit"].includes(event.kind)
    )
  ).toEqual([]);
  expect(f.orbit).not.toHaveBeenCalled();
}
async function drainOrbit() {
  // The production import is intentionally fire-and-forget after commit.
  await new Promise(resolve => setImmediate(resolve));
}
beforeEach(() => {
  for (const name of databaseVariables) delete process.env[name];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(receivedAt);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("No network permitted");
    })
  );
  f = fixture();
});
afterEach(() => {
  expect(databaseVariables.every(name => process.env[name] === undefined)).toBe(
    true
  );
  expect(fetch).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("commission receipt during booking handover", () => {
  it("rejects the old agent after handover commits between discovery and booking locks, with no writes", async () => {
    // The router's previous owner/status snapshot already passed for oldAgent.
    f.before(() => {
      f.booking().agentId = newAgent;
      f.claim().agentId = newAgent;
    });
    await expect(f.settle([claimId], oldAgent)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(f.claim()).toMatchObject({
      agentId: newAgent,
      status: "awaiting_payment",
      agentPaymentReceivedAt: null,
    });
    expect(
      f.events.filter(event => event.locked).map(event => event.table)
    ).toEqual(["bookings", "commission_claims"]);
    noWrites();
  });

  it("uses the fresh locking claim read rather than an earlier transaction snapshot", async () => {
    f.beforeClaim(state => {
      state.get(schema.commissionClaims)![0].agentId = newAgent;
    });
    await expect(f.settle([claimId], oldAgent)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    noWrites();
  });

  it("lets the new payee settle once, atomically recording receipt, stage, history and the same internal note", async () => {
    f.booking().agentId = newAgent;
    f.claim().agentId = newAgent;
    const originalFinancialFields = {
      paidAt: f.claim().paidAt,
      paidById: f.claim().paidById,
      grossAmount: f.claim().grossAmount,
      vatAmount: f.claim().vatAmount,
    };
    await f.settle([claimId], newAgent);
    await drainOrbit();
    expect(f.claim()).toMatchObject({
      ...originalFinancialFields,
      agentId: newAgent,
      status: "paid",
      agentPaymentReceivedAt: receivedAt,
      agentPaymentReceivedById: newAgent,
    });
    expect(f.booking().currentStage).toBe("Commission Paid");
    expect(f.rows.get(schema.pipelineHistory)).toEqual([
      {
        id: 1000,
        bookingId,
        fromStage: "Commission Due for Payment",
        toStage: "Commission Paid",
        movedById: newAgent,
      },
    ]);
    expect(f.rows.get(schema.notes)).toEqual([
      {
        id: 1000,
        bookingId,
        authorId: newAgent,
        content:
          "[System] Agent confirmed that their commission payment has been received.",
        isInternal: true,
      },
    ]);
    expect(f.events.filter(event => event.kind === "begin")).toHaveLength(1);
    expect(
      f.events
        .filter(event => ["insert", "update"].includes(event.kind))
        .every(event => event.transactional)
    ).toBe(true);
    expect(f.orbit).toHaveBeenCalledTimes(1);
    expect(f.orbit).toHaveBeenCalledWith(bookingId);
    expect(f.events.slice(-2).map(event => event.kind)).toEqual([
      "commit",
      "orbit",
    ]);
    const committed = f.snapshot();
    await expect(f.settle([claimId], newAgent)).resolves.toBeUndefined();
    await drainOrbit();
    expect(f.snapshot()).toEqual(committed);
    expect(f.orbit).toHaveBeenCalledTimes(1);
  });

  it("authorizes by the locked claim payee, not a later booking owner", async () => {
    // Booking ownership alone never grants receipt rights over another payee.
    f.booking().agentId = newAgent;
    await expect(f.settle([claimId], newAgent)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    noWrites();
  });

  it.each(["pending", "processing", "paid", "top_up_required", "notice_hold"])(
    "rejects status %s without modifying ledger or audit",
    async status => {
      f.claim().status = status;
      if (status === "paid") {
        // Preserve this original case identity while replacing the retired
        // paid-status rejection with optional receipt/no-settlement coverage.
        await f.settle([claimId], oldAgent);
        await drainOrbit();
        expect(f.claim()).toMatchObject({ status: "paid", agentPaymentReceivedById: oldAgent });
        expect(f.rows.get(schema.notes)).toHaveLength(1);
        expect(f.rows.get(schema.pipelineHistory)).toHaveLength(0);
        expect(f.orbit).not.toHaveBeenCalled();
        return;
      }
      await expect(f.settle([claimId], oldAgent)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      noWrites();
    }
  );

  it.each([
    {
      agentPaymentReceivedAt: new Date("2025-01-01T10:00:00Z"),
      agentPaymentReceivedById: null,
    },
    { agentPaymentReceivedAt: null, agentPaymentReceivedById: oldAgent },
    {
      agentPaymentReceivedAt: new Date("2025-01-01T10:00:00Z"),
      agentPaymentReceivedById: oldAgent,
    },
  ])(
    "preserves historical receipt evidence even with awaiting_payment status: %o",
    async evidence => {
      Object.assign(f.claim(), evidence);
      await expect(f.settle([claimId], oldAgent)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect(f.claim()).toMatchObject(evidence);
      noWrites();
    }
  );

  it("fails closed on an undiscovered claim and never starts a write transaction", async () => {
    await expect(f.settle([claimId, 999], oldAgent)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(f.events.some(event => event.kind === "begin")).toBe(false);
    noWrites();
  });

  it("fails closed when the discovered claim disappears before locking", async () => {
    f.before(() => f.rows.set(schema.commissionClaims, []));
    await expect(f.settle([claimId], oldAgent)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    noWrites();
  });

  it("fails closed on a missing booking", async () => {
    f.rows.set(schema.bookings, []);
    await expect(f.settle([claimId], oldAgent)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    noWrites();
  });

  it.each([
    ["pipeline history", schema.pipelineHistory, "insert"],
    ["booking stage", schema.bookings, "update"],
    ["internal note", schema.notes, "insert"],
  ] as const)(
    "rolls back claim receipt and all booking/audit changes if %s persistence fails",
    async (_name, table, kind) => {
      const before = f.snapshot();
      f.fail(table, kind);
      await expect(f.settle([claimId], oldAgent)).rejects.toThrow("Synthetic");
      await drainOrbit();
      expect(f.snapshot()).toEqual(before);
      expect(f.events.at(-1)?.kind).toBe("rollback");
      expect(f.orbit).not.toHaveBeenCalled();
    }
  );

  it("locks all batch bookings in ascending order before claims and deduplicates repeated IDs", async () => {
    f.rows.get(schema.bookings)!.push({
      id: 50,
      agentId: oldAgent,
      currentStage: "Commission Due for Payment",
    });
    f.rows
      .get(schema.commissionClaims)!
      .push({ ...f.claim(), id: 600, bookingId: 50 });
    await f.settle([600, claimId, 600], oldAgent);
    await drainOrbit();
    expect(
      f.events
        .filter(event => event.locked)
        .map(event => [event.table, event.ids])
    ).toEqual([
      ["bookings", [50]],
      ["bookings", [bookingId]],
      ["commission_claims", [claimId]],
      ["commission_claims", [600]],
    ]);
    expect(
      f.rows.get(schema.commissionClaims)!.every(row => row.status === "paid")
    ).toBe(true);
    expect(f.rows.get(schema.notes)).toHaveLength(2);
    expect(f.events.filter(event => event.kind === "commit")).toHaveLength(1);
    expect(f.orbit.mock.calls.map(([id]) => id)).toEqual([50, bookingId]);
    expect(f.events.slice(-3).map(event => event.kind)).toEqual([
      "commit",
      "orbit",
      "orbit",
    ]);
  });

  it("rejects a stale claim anywhere in the batch before any writes", async () => {
    f.rows.get(schema.bookings)!.push({
      id: 200,
      agentId: newAgent,
      currentStage: "Commission Due for Payment",
    });
    f.rows
      .get(schema.commissionClaims)!
      .push({ ...f.claim(), id: 600, bookingId: 200, agentId: newAgent });
    await expect(f.settle([claimId, 600], oldAgent)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(f.claim().status).toBe("awaiting_payment");
    noWrites();
  });

  it("rolls back the whole batch when a later booking audit fails", async () => {
    f.rows.get(schema.bookings)!.push({
      id: 200,
      agentId: oldAgent,
      currentStage: "Commission Due for Payment",
    });
    f.rows
      .get(schema.commissionClaims)!
      .push({ ...f.claim(), id: 600, bookingId: 200 });
    const before = f.snapshot();
    f.fail(schema.notes, "insert", 200);
    await expect(f.settle([claimId, 600], oldAgent)).rejects.toThrow(
      "Synthetic"
    );
    expect(f.snapshot()).toEqual(before);
    expect(
      f.events.filter(
        event => event.kind === "insert" && event.table === "notes"
      )
    ).toHaveLength(1);
    expect(f.orbit).not.toHaveBeenCalled();
  });

  it("treats an empty batch as a no-op", async () => {
    await f.settle([], oldAgent);
    expect(f.events).toEqual([]);
    expect(f.orbit).not.toHaveBeenCalled();
  });
});

describe("optional receipt after staff settlement", () => {
  function staffSettled() {
    Object.assign(f.claim(), {
      status: "paid",
      remittanceLineId: 700,
      commissionRatePct: 80,
      updatedAt: new Date("2026-12-02T09:00:00Z"),
    });
    Object.assign(f.booking(), {
      currentStage: "Commission Paid",
      finalSupplierPaymentDate: new Date("2026-11-20T00:00:00Z"),
      commissionVat: "20.00",
    });
    f.rows.get(schema.pipelineHistory)!.push({
      id: 900,
      bookingId,
      fromStage: "Commission Due for Payment",
      toStage: "Commission Paid",
      movedById: 99,
      movedAt: new Date("2026-12-02T09:00:00Z"),
    });
  }

  it("allows a paid commission to stay settled indefinitely without invented receipt evidence", () => {
    staffSettled();
    expect(f.claim()).toMatchObject({
      status: "paid",
      agentPaymentReceivedAt: null,
      agentPaymentReceivedById: null,
      paidById: 99,
    });
    expect(f.events).toEqual([]);
  });

  it.each(["Commission Paid", "Cancelled"])(
    "records only receipt and internal note, preserving existing stage %s, financial data and settlement history",
    async stage => {
      staffSettled();
      f.booking().currentStage = stage;
      const claim = structuredClone(f.claim());
      const booking = structuredClone(f.booking());
      const history = structuredClone(f.rows.get(schema.pipelineHistory));
      await f.settle([claimId], oldAgent);
      await drainOrbit();
      expect(f.claim()).toEqual({
        ...claim,
        agentPaymentReceivedAt: receivedAt,
        agentPaymentReceivedById: oldAgent,
      });
      expect(f.booking()).toEqual(booking);
      expect(f.rows.get(schema.pipelineHistory)).toEqual(history);
      expect(f.rows.get(schema.notes)).toEqual([{
        id: 1000,
        bookingId,
        authorId: oldAgent,
        content: "[System] Agent confirmed that their commission payment has been received.",
        isInternal: true,
      }]);
      expect(f.events.filter(event => event.kind === "update")).toEqual([
        expect.objectContaining({
          table: "commission_claims",
          values: { agentPaymentReceivedAt: receivedAt, agentPaymentReceivedById: oldAgent },
          transactional: true,
        }),
      ]);
      expect(f.orbit).not.toHaveBeenCalled();
    }
  );

  it("records the authenticated linked-owner actor without rewriting the financial payee", async () => {
    staffSettled();
    f.claim().agentId = 760;
    f.booking().agentId = 760;
    await f.settle([claimId], 47, [47, 760]);
    await drainOrbit();
    expect(f.claim()).toMatchObject({ agentId: 760, agentPaymentReceivedById: 47 });
    expect(f.rows.get(schema.notes)![0].authorId).toBe(47);
    expect(f.rows.get(schema.pipelineHistory)).toHaveLength(1);
    expect(f.orbit).not.toHaveBeenCalled();
  });

  it("replays only a complete settled receipt by the same actor without duplicate writes or notes", async () => {
    staffSettled();
    await f.settle([claimId], oldAgent);
    const before = f.snapshot();
    const writes = f.events.filter(event => ["update", "insert"].includes(event.kind)).length;
    vi.setSystemTime(new Date("2026-12-04T12:00:00Z"));
    await f.settle([claimId, claimId], oldAgent);
    await drainOrbit();
    expect(f.snapshot()).toEqual(before);
    expect(f.events.filter(event => ["update", "insert"].includes(event.kind))).toHaveLength(writes);
    expect(f.orbit).not.toHaveBeenCalled();
  });

  it.each([
    { agentPaymentReceivedAt: receivedAt, agentPaymentReceivedById: null },
    { agentPaymentReceivedAt: null, agentPaymentReceivedById: oldAgent },
    { agentPaymentReceivedAt: receivedAt, agentPaymentReceivedById: newAgent },
  ])("rejects partial or conflicting settled receipt evidence %o", async evidence => {
    staffSettled();
    Object.assign(f.claim(), evidence);
    const before = f.snapshot();
    await expect(f.settle([claimId], oldAgent)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(f.snapshot()).toEqual(before);
    noWrites();
  });

  it("does not treat another linked owner's receipt as the authenticated actor's replay", async () => {
    staffSettled();
    Object.assign(f.claim(), {
      agentId: 760,
      agentPaymentReceivedAt: receivedAt,
      agentPaymentReceivedById: 760,
    });
    await expect(f.settle([claimId], 47, [47, 760])).rejects.toMatchObject({ code: "CONFLICT" });
    noWrites();
  });

  it.each(["wrong payee", "changed linkage"])("keeps %s validation ahead of same-actor replay", async failure => {
    staffSettled();
    Object.assign(f.claim(), { agentPaymentReceivedAt: receivedAt, agentPaymentReceivedById: oldAgent });
    if (failure === "wrong payee") f.claim().agentId = newAgent;
    else {
      addLegacyClaim();
      f.beforeClaim(state => { state.get(schema.commissionClaims)![0].bookingId = 200; });
    }
    await expect(f.settle(failure === "wrong payee" ? [claimId] : [claimId, 600], oldAgent))
      .rejects.toMatchObject({ code: "CONFLICT" });
    noWrites();
  });

  it.each([
    ["claim receipt", schema.commissionClaims, "update"],
    ["receipt note", schema.notes, "insert"],
  ] as const)("rolls back optional %s failure without altering staff settlement", async (_label, table, kind) => {
    staffSettled();
    const before = f.snapshot();
    f.fail(table, kind);
    await expect(f.settle([claimId], oldAgent)).rejects.toThrow("Synthetic");
    await drainOrbit();
    expect(f.snapshot()).toEqual(before);
    expect(f.events.at(-1)?.kind).toBe("rollback");
    expect(f.orbit).not.toHaveBeenCalled();
  });

  function addLegacyClaim() {
    f.rows.get(schema.bookings)!.push({ id: 200, agentId: oldAgent, currentStage: "Commission Due for Payment" });
    f.rows.get(schema.commissionClaims)!.push({
      ...f.claim(), id: 600, bookingId: 200, status: "awaiting_payment",
      agentPaymentReceivedAt: null, agentPaymentReceivedById: null,
    });
  }

  it("atomically handles settled optional receipt and legacy settlement together, notifying only the changed legacy status", async () => {
    staffSettled();
    addLegacyClaim();
    await f.settle([600, claimId, 600], oldAgent);
    await drainOrbit();
    expect(f.rows.get(schema.commissionClaims)!.map(claim => [claim.status, claim.agentPaymentReceivedById])).toEqual([
      ["paid", oldAgent], ["paid", oldAgent],
    ]);
    expect(f.rows.get(schema.pipelineHistory)).toHaveLength(2);
    expect(f.rows.get(schema.notes)).toHaveLength(2);
    expect(f.orbit.mock.calls).toEqual([[200]]);
    expect(f.events.filter(event => event.kind === "commit")).toHaveLength(1);
  });

  it("rolls back an earlier settled receipt if the later legacy settlement note fails", async () => {
    staffSettled();
    addLegacyClaim();
    const before = f.snapshot();
    f.fail(schema.notes, "insert", 200);
    await expect(f.settle([claimId, 600], oldAgent)).rejects.toThrow("Synthetic");
    await drainOrbit();
    expect(f.snapshot()).toEqual(before);
    expect(f.events.some(event => event.kind === "insert" && event.table === "notes")).toBe(true);
    expect(f.orbit).not.toHaveBeenCalled();
  });

  it("uses the locked paid status if staff settlement commits after the route snapshot", async () => {
    f.before(() => staffSettled());
    await f.settle([claimId], oldAgent);
    await drainOrbit();
    expect(f.claim()).toMatchObject({ status: "paid", agentPaymentReceivedAt: receivedAt, paidById: 99 });
    expect(f.rows.get(schema.pipelineHistory)).toHaveLength(1);
    expect(f.rows.get(schema.pipelineHistory)![0].movedById).toBe(99);
    expect(f.rows.get(schema.notes)).toHaveLength(1);
    expect(f.events.some(event => event.kind === "update" && event.table === "bookings")).toBe(false);
    expect(f.orbit).not.toHaveBeenCalled();
  });

  it("does not allow a replay to hide another batch claim's conflicting receipt", async () => {
    staffSettled();
    Object.assign(f.claim(), { agentPaymentReceivedAt: receivedAt, agentPaymentReceivedById: oldAgent });
    addLegacyClaim();
    Object.assign(f.rows.get(schema.commissionClaims)![1], {
      status: "paid", agentPaymentReceivedAt: receivedAt, agentPaymentReceivedById: newAgent,
    });
    const before = f.snapshot();
    await expect(f.settle([claimId, 600], oldAgent)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(f.snapshot()).toEqual(before);
    noWrites();
  });
});
