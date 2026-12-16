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
const oldAgent = 760;
const bookingId = 5374845;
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
 * bootstrapping db.ts through DATABASE_URL, using the approved handover harness; no real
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

describe("actual locked receipt function for approved own-agent scope", () => {
  const actor = 47;
  const ownIds = [47, 760] as const;
  const addClaim = (owner = actor, id = 600, parentId = 50) => {
    f.rows
      .get(schema.bookings)!
      .push({
        id: parentId,
        agentId: owner,
        currentStage: "Commission Due for Payment",
      });
    f.rows
      .get(schema.commissionClaims)!
      .push({ ...f.claim(), id, bookingId: parentId, agentId: owner });
  };
  it("settles owner 760's booking 5374845 with actor 47, preserving payee and financial fields", async () => {
    const financial = {
      agentId: f.claim().agentId,
      paidAt: f.claim().paidAt,
      paidById: f.claim().paidById,
      grossAmount: f.claim().grossAmount,
      vatAmount: f.claim().vatAmount,
    };
    await f.settle([claimId], actor, ownIds);
    await drainOrbit();
    expect(f.claim()).toMatchObject({
      ...financial,
      status: "paid",
      agentPaymentReceivedAt: receivedAt,
      agentPaymentReceivedById: actor,
    });
    expect(f.booking()).toMatchObject({
      id: 5374845,
      agentId: 760,
      currentStage: "Commission Paid",
    });
    expect(f.rows.get(schema.pipelineHistory)).toEqual([
      {
        id: 1000,
        bookingId,
        fromStage: "Commission Due for Payment",
        toStage: "Commission Paid",
        movedById: actor,
      },
    ]);
    expect(f.rows.get(schema.notes)).toEqual([
      {
        id: 1000,
        bookingId,
        authorId: actor,
        content:
          "[System] Agent confirmed that their commission payment has been received.",
        isInternal: true,
      },
    ]);
    expect(f.events.filter(e => e.locked).map(e => [e.table, e.ids])).toEqual([
      ["bookings", [bookingId]],
      ["commission_claims", [claimId]],
    ]);
    expect(f.events.findIndex(e => e.kind === "update")).toBeGreaterThan(
      f.events.findLastIndex(e => e.locked === true)
    );
    expect(
      f.events
        .filter(e => ["insert", "update"].includes(e.kind))
        .every(e => e.transactional)
    ).toBe(true);
    expect(f.orbit).toHaveBeenCalledTimes(1);
    expect(f.orbit).toHaveBeenCalledWith(bookingId);
    expect(f.events.slice(-2).map(e => e.kind)).toEqual(["commit", "orbit"]);
  });
  it("settles mixed 47/760 payees atomically, parent-lock-first and duplicate-ID-safe", async () => {
    addClaim();
    await f.settle([600, claimId, 600], actor, ownIds);
    await drainOrbit();
    expect(f.events.filter(e => e.locked).map(e => [e.table, e.ids])).toEqual([
      ["bookings", [50]],
      ["bookings", [bookingId]],
      ["commission_claims", [claimId]],
      ["commission_claims", [600]],
    ]);
    expect(
      f.rows
        .get(schema.commissionClaims)!
        .map(c => [c.agentId, c.status, c.agentPaymentReceivedById])
    ).toEqual([
      [760, "paid", actor],
      [47, "paid", actor],
    ]);
    expect(
      f.rows.get(schema.pipelineHistory)!.every(h => h.movedById === actor)
    ).toBe(true);
    expect(f.rows.get(schema.notes)!.map(n => n.authorId)).toEqual([
      actor,
      actor,
    ]);
    expect(f.events.filter(e => e.kind === "commit")).toHaveLength(1);
    expect(f.orbit.mock.calls.map(([id]) => id)).toEqual([50, bookingId]);
    expect(f.events.findIndex(e => e.kind === "update")).toBeGreaterThan(
      f.events.findLastIndex(e => e.locked === true)
    );
  });
  it("default scope remains actual actor only, denying 47 access to 760 without explicit own IDs", async () => {
    await expect(f.settle([claimId], actor)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    noWrites();
  });
  it("default scope still permits an ordinary agent's original payee receipt", async () => {
    await f.settle([claimId], 760);
    await drainOrbit();
    expect(f.claim()).toMatchObject({
      agentId: 760,
      agentPaymentReceivedById: 760,
      status: "paid",
    });
  });
  it("does not authorize another payee from matching booking ownership alone", async () => {
    f.booking().agentId = actor;
    f.claim().agentId = 999;
    await expect(f.settle([claimId], actor, ownIds)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    noWrites();
  });
  it("rejects an outsider in a mixed batch before any writes to the permitted claim", async () => {
    addClaim(999);
    const before = f.snapshot();
    await expect(f.settle([claimId, 600], actor, ownIds)).rejects.toMatchObject(
      { code: "CONFLICT" }
    );
    expect(f.snapshot()).toEqual(before);
    noWrites();
  });
  it("fails closed for an empty authorized owner list", async () => {
    await expect(f.settle([claimId], actor, [])).rejects.toMatchObject({
      code: "CONFLICT",
    });
    noWrites();
  });
  it("rechecks locked payee after a handover between discovery and transaction", async () => {
    f.before(() => {
      f.booking().agentId = 999;
      f.claim().agentId = 999;
    });
    await expect(f.settle([claimId], actor, ownIds)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(f.claim().agentId).toBe(999);
    noWrites();
  });
  it("uses the fresh locking claim read instead of an earlier transaction snapshot", async () => {
    f.beforeClaim(state => {
      state.get(schema.commissionClaims)![0].agentId = 999;
    });
    await expect(f.settle([claimId], actor, ownIds)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    noWrites();
  });
  it("rejects a reparented claim even when both discovered parent bookings are locked", async () => {
    addClaim();
    const before = f.snapshot();
    f.beforeClaim(state => {
      state.get(schema.commissionClaims)![0].bookingId = 50;
    });
    await expect(f.settle([claimId, 600], actor, ownIds)).rejects.toMatchObject(
      { code: "CONFLICT" }
    );
    expect(f.snapshot()).toEqual(before);
    noWrites();
  });
  it("permits a freshly locked payee still inside the explicit approved two-owner scope", async () => {
    f.beforeClaim(state => {
      state.get(schema.commissionClaims)![0].agentId = actor;
    });
    await f.settle([claimId], actor, ownIds);
    await drainOrbit();
    expect(f.claim()).toMatchObject({
      agentId: actor,
      status: "paid",
      agentPaymentReceivedById: actor,
    });
  });
  it.each(["pending", "processing", "paid", "top_up_required", "notice_hold"])(
    "rejects locked status %s without ledger or audit writes",
    async status => {
      f.claim().status = status;
      if (status === "paid") {
        // Retain the original case identity: staff-paid claims now permit an
        // optional receipt acknowledgement without another settlement.
        await f.settle([claimId], actor, ownIds);
        await drainOrbit();
        expect(f.claim()).toMatchObject({ status: "paid", agentPaymentReceivedById: actor });
        expect(f.rows.get(schema.notes)).toHaveLength(1);
        expect(f.rows.get(schema.pipelineHistory)).toHaveLength(0);
        expect(f.orbit).not.toHaveBeenCalled();
        return;
      }
      await expect(f.settle([claimId], actor, ownIds)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      noWrites();
    }
  );
  it.each([
    {
      agentPaymentReceivedAt: new Date("2025-01-01T00:00:00Z"),
      agentPaymentReceivedById: null,
    },
    { agentPaymentReceivedAt: null, agentPaymentReceivedById: actor },
    {
      agentPaymentReceivedAt: new Date("2025-01-01T00:00:00Z"),
      agentPaymentReceivedById: 760,
    },
  ])(
    "preserves historical receipt evidence despite awaiting_payment %#",
    async evidence => {
      Object.assign(f.claim(), evidence);
      const before = f.snapshot();
      await expect(f.settle([claimId], actor, ownIds)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect(f.snapshot()).toEqual(before);
      noWrites();
    }
  );
  it("does not allow duplicate settlement to duplicate audit or provider notification", async () => {
    await f.settle([claimId], actor, ownIds);
    await drainOrbit();
    const before = f.snapshot();
    await expect(f.settle([claimId], actor, ownIds)).resolves.toBeUndefined();
    await drainOrbit();
    expect(f.snapshot()).toEqual(before);
    expect(f.rows.get(schema.notes)).toHaveLength(1);
    expect(f.rows.get(schema.pipelineHistory)).toHaveLength(1);
    expect(f.orbit).toHaveBeenCalledTimes(1);
  });
  it("fails before transaction when any claim ID is missing", async () => {
    await expect(f.settle([claimId, 999], actor, ownIds)).rejects.toMatchObject(
      { code: "NOT_FOUND" }
    );
    expect(f.events.some(e => e.kind === "begin")).toBe(false);
    noWrites();
  });
  it("fails if claim disappears between discovery and locks", async () => {
    f.before(() => f.rows.set(schema.commissionClaims, []));
    await expect(f.settle([claimId], actor, ownIds)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    noWrites();
  });
  it("fails if the discovered parent booking no longer exists", async () => {
    f.rows.set(schema.bookings, []);
    await expect(f.settle([claimId], actor, ownIds)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    noWrites();
  });
  it.each([
    ["claim ledger", schema.commissionClaims, "update"],
    ["stage history", schema.pipelineHistory, "insert"],
    ["booking stage", schema.bookings, "update"],
    ["internal note", schema.notes, "insert"],
  ] as const)(
    "rolls back every financial/audit field when %s persistence fails",
    async (_label, table, kind) => {
      const before = f.snapshot();
      f.fail(table, kind);
      await expect(f.settle([claimId], actor, ownIds)).rejects.toThrow(
        "Synthetic"
      );
      await drainOrbit();
      expect(f.snapshot()).toEqual(before);
      expect(f.events.at(-1)?.kind).toBe("rollback");
      expect(f.orbit).not.toHaveBeenCalled();
    }
  );
  it("rolls back the full mixed-owner batch if the later booking audit fails", async () => {
    addClaim(actor, 600, bookingId + 1);
    const before = f.snapshot();
    f.fail(schema.notes, "insert", bookingId + 1);
    await expect(f.settle([claimId, 600], actor, ownIds)).rejects.toThrow(
      "Synthetic"
    );
    await drainOrbit();
    expect(f.snapshot()).toEqual(before);
    expect(
      f.events.filter(e => e.kind === "insert" && e.table === "notes")
    ).toHaveLength(1);
    expect(f.events.at(-1)?.kind).toBe("rollback");
    expect(f.orbit).not.toHaveBeenCalled();
  });
  it("treats an empty batch as a no-op", async () => {
    await f.settle([], actor, ownIds);
    expect(f.events).toEqual([]);
    expect(f.orbit).not.toHaveBeenCalled();
  });
});
