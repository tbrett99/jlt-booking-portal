import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { TRPCError } from "@trpc/server";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as schema from "../drizzle/schema";

// All SQL runs against this in-memory driver. No application, network or live DB.
const offline = vi.hoisted(() => ({
  database: null as any,
  raw: null as any,
  writer: undefined as any,
  orbit: vi.fn(async (_bookingId: number) => undefined),
  email: vi.fn(),
}));
vi.mock("mysql2/promise", () => ({
  default: {
    createPool: vi.fn(() => ({ getConnection: async () => offline.raw })),
  },
}));
vi.mock("drizzle-orm/mysql2", () => ({
  drizzle: () =>
    new Proxy({}, { get: (_target, key) => offline.database[key] }),
}));
vi.mock("./orbit-sync", () => ({ pushClaimStatusToOrbit: offline.orbit }));
vi.mock("./email", () => ({ sendNotificationEmail: offline.email }));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: vi.fn(async () => null),
  assertBusinessStaffRouteAllowed: vi.fn(async () => undefined),
}));
vi.mock("./business-staff-booking-scope", async importOriginal => {
  const actual =
    await importOriginal<typeof import("./business-staff-booking-scope")>();
  return {
    ...actual,
    withBookingActorWrite: async (ctx: any, _id: number, work: any) =>
      work(offline.writer, await actual.getBookingActorScope(ctx, "operate")),
  };
});
import * as helpers from "./db";
import { flightRequestsRouter } from "./flight-requests-router";

function formalSubmit(namespace: string, dependencies: Record<string, any>) {
  const source = ts.createSourceFile(
    "routers.ts",
    readFileSync(new URL("./routers.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  let entry: ts.PropertyAssignment | undefined;
  const find = (node: ts.Node) => {
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(source) === namespace &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      node.initializer.expression.text === "router" &&
      node.initializer.arguments[0] &&
      ts.isObjectLiteralExpression(node.initializer.arguments[0])
    ) {
      entry = node.initializer.arguments[0].properties.find(
        property =>
          ts.isPropertyAssignment(property) &&
          property.name.getText(source) === "submit"
      ) as ts.PropertyAssignment | undefined;
    }
    ts.forEachChild(node, find);
  };
  find(source);
  if (
    !entry ||
    !ts.isCallExpression(entry.initializer) ||
    !ts.isArrowFunction(entry.initializer.arguments[0])
  )
    throw new Error(`Actual ${namespace}.submit callback missing`);
  const code = ts.transpileModule(
    `const handler = ${entry.initializer.arguments[0].getText(source)};`,
    {
      compilerOptions: {
        module: ts.ModuleKind.None,
        target: ts.ScriptTarget.ES2022,
      },
    }
  ).outputText;
  return new Function(...Object.keys(dependencies), code + "return handler;")(
    ...Object.values(dependencies)
  );
}

const dialect = new MySqlDialect();
const oldOwner = 10;
const newOwner = 20;
const actor = { id: newOwner, role: "agent", name: "Synthetic new owner" };
const databaseVariables = [
  "DATABASE_URL",
  "DRIZZLE_DATABASE_URL",
  "MYSQL_URL",
  "DB_HOST",
];
const flightInput = {
  bookingId: 100,
  requestType: "ticketing" as const,
  supplier: "Aviate" as const,
  pnr: "SYNTHETIC",
  departureDate: new Date("2027-02-01T00:00:00Z"),
  ticketingDeadline: new Date("2027-01-01T00:00:00Z"),
  flightCost: 123.45,
};
const refundInput = (agentId: number) => ({
  bookingId: 100,
  agentId,
  refundType: "both" as const,
  supplierCount: 1,
  amountToClient: 12.34,
  refundReason: "Synthetic",
  stepsTaken: "Synthetic",
  clientBankName: "already-encrypted",
  suppliers: [{ supplierName: "Synthetic supplier", amountDue: 56.78 }],
});
const reimbursementInput = (agentId: number, bookingId = 100) => ({
  bookingId,
  agentId,
  supplierName: `Supplier ${bookingId}`,
  amount: 12.34,
  isLate: true,
  jltCompanyCard: true,
});

type Fixture = ReturnType<typeof fixture>;
let f: Fixture;
function fixture() {
  const rows = new Map<any, any[]>([
    [
      schema.bookings,
      [
        {
          id: 100,
          agentId: oldOwner,
          commissionVat: "24.68",
          isPersonalBooking: false,
        },
        {
          id: 200,
          agentId: newOwner,
          commissionVat: null,
          isPersonalBooking: false,
        },
      ],
    ],
    ...[
      schema.amendments,
      schema.amendmentLineItems,
      schema.cancellations,
      schema.refunds,
      schema.refundSuppliers,
      schema.commissionClaims,
      schema.reimbursementItems,
      schema.reimbursementAuditLogs,
      schema.staffWorkEvents,
      schema.flightRequests,
      schema.flightRequestActions,
      schema.notes,
      schema.inAppNotifications,
      schema.pipelineHistory,
    ].map(table => [table, []] as [any, any[]]),
  ]);
  const trace: any[] = [];
  let failure: any = null;
  let commitFailure = false;
  let duplicateOwner: number | undefined;
  let before: (() => void) | undefined;
  let txId = 0;
  const clone = () =>
    new Map(
      Array.from(rows, ([table, list]) => [table, structuredClone(list)])
    );
  const apply = (staged: Map<any, any[]>) => {
    for (const [table, list] of staged) rows.set(table, list);
  };
  const matches = (row: any, table: any, condition: any) => {
    if (!condition) return true;
    const compiled = dialect.sqlToQuery(condition);
    const pattern = /`([^`]+)`\.`([^`]+)`\s*(=\s*\?|in\s*\(([^)]*)\))/gi;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(compiled.sql))) {
      if (match[1] !== getTableName(table)) continue;
      const index = (compiled.sql.slice(0, match.index).match(/\?/g) ?? [])
        .length;
      if (match[3].toLowerCase().startsWith("in")) {
        const count = (match[3].match(/\?/g) ?? []).length;
        if (
          !compiled.params.slice(index, index + count).includes(row[match[2]])
        )
          return false;
      } else if (row[match[2]] !== compiled.params[index]) return false;
    }
    return true;
  };
  const connection = (state: Map<any, any[]>, tx: number): any => ({
    select: (fields?: any) => {
      let table: any,
        condition: any,
        limit = Infinity,
        locked = false;
      const query: any = {
        from: (value: any) => {
          table = value;
          return query;
        },
        where: (value: any) => {
          condition = value;
          return query;
        },
        limit: (value: number) => {
          limit = value;
          return query;
        },
        for: (mode: string) => {
          expect(mode).toBe("update");
          expect(tx).toBeGreaterThan(0);
          locked = true;
          return query;
        },
        then: (resolve: any, reject: any) =>
          Promise.resolve()
            .then(() => {
              if (!state.has(table))
                throw new Error("Unexpected offline table read");
              const selected = state
                .get(table)!
                .filter(row => matches(row, table, condition))
                .slice(0, limit);
              trace.push({
                kind: "read",
                table: getTableName(table),
                locked,
                tx,
                ids: selected.map(row => row.id),
              });
              return selected.map(row =>
                fields
                  ? Object.fromEntries(
                      Object.entries(fields).map(([key, column]: any) => [
                        key,
                        row[column.name],
                      ])
                    )
                  : { ...row }
              );
            })
            .then(resolve, reject),
      };
      return query;
    },
    insert: (table: any) => ({
      values: async (values: any) => {
        expect(tx).toBeGreaterThan(0);
        trace.push({
          kind: "insert",
          table: getTableName(table),
          tx,
          values: structuredClone(values),
        });
        if (table === failure) throw new Error("Synthetic write failure");
        const list = state.get(table);
        if (!list) throw new Error("Unexpected offline insert");
        if (table === schema.commissionClaims && duplicateOwner !== undefined) {
          list.push({
            id: 888,
            bookingId: 100,
            agentId: duplicateOwner,
            status: "processing",
          });
          throw Object.assign(new Error("Synthetic duplicate"), {
            code: "ER_DUP_ENTRY",
          });
        }
        let id = 0;
        for (const value of Array.isArray(values) ? values : [values]) {
          id = 500 + list.length;
          list.push({ id, createdAt: new Date(), ...value });
        }
        return [{ insertId: id }];
      },
    }),
    update: (table: any) => ({
      set: (values: any) => ({
        where: async (condition: any) => {
          expect(tx).toBeGreaterThan(0);
          trace.push({
            kind: "update",
            table: getTableName(table),
            tx,
            values: structuredClone(values),
          });
          if (table === failure) throw new Error("Synthetic write failure");
          for (const row of state.get(table) ?? [])
            if (matches(row, table, condition)) Object.assign(row, values);
        },
      }),
    }),
    transaction: async (work: any) => {
      expect(tx, "Writer transactions must never nest").toBe(0);
      before?.();
      const staged = clone();
      const id = ++txId;
      trace.push({ kind: "begin", tx: id });
      try {
        const result = await work(connection(staged, id));
        if (commitFailure) throw new Error("Synthetic commit failure");
        apply(staged);
        trace.push({ kind: "commit", tx: id });
        return result;
      } catch (error) {
        trace.push({ kind: "rollback", tx: id });
        throw error;
      }
    },
  });
  const db = connection(rows, 0);
  const raw = {
    staged: null as Map<any, any[]> | null,
    beginTransaction: vi.fn(async () => {
      before?.();
      raw.staged = clone();
      trace.push({ kind: "raw-begin" });
    }),
    execute: vi.fn(async (sql: string, params: any[]) => {
      expect(
        raw.staged,
        "Prepared writes/locks must use the transaction connection"
      ).not.toBeNull();
      trace.push({ kind: "raw-query", sql, params });
      if (sql === "SELECT id, agentId FROM bookings WHERE id = ? FOR UPDATE") {
        return [
          raw
            .staged!.get(schema.bookings)!
            .filter(row => row.id === params[0])
            .map(row => ({ id: row.id, agentId: row.agentId })),
        ];
      }
      const match = /^INSERT INTO ([a-z_]+)\s*\(([^)]+)\)/i.exec(sql);
      if (!match) throw new Error("Unexpected prepared query");
      const table = Array.from(rows.keys()).find(
        table => getTableName(table) === match[1]
      );
      if (table === failure) throw new Error("Synthetic write failure");
      const list = raw.staged!.get(table);
      if (!list) throw new Error("Unexpected prepared table");
      const id = 700 + list.length;
      const keys = match[2]
        .replace(/`/g, "")
        .split(",")
        .map(key => key.trim());
      const tokens = sql
        .slice(sql.indexOf("VALUES") + 6)
        .replace(/[()]/g, "")
        .split(",")
        .map(token => token.trim());
      let index = 0;
      const value: any = { id };
      keys.forEach((key, position) => {
        value[key] =
          tokens[position] === "?"
            ? params[index++]
            : tokens[position].replace(/'/g, "");
      });
      list.push(value);
      return [{ insertId: id }];
    }),
    commit: vi.fn(async () => {
      if (commitFailure) throw new Error("Synthetic commit failure");
      apply(raw.staged!);
      raw.staged = null;
      trace.push({ kind: "raw-commit" });
    }),
    rollback: vi.fn(async () => {
      raw.staged = null;
      trace.push({ kind: "raw-rollback" });
    }),
    release: vi.fn(),
  };
  offline.database = db;
  offline.raw = raw;
  return {
    db,
    raw,
    rows,
    trace,
    before: (callback: () => void) => {
      before = callback;
    },
    fail: (table: any) => {
      failure = table;
    },
    failCommit: () => {
      commitFailure = true;
    },
    duplicate: (agentId: number) => {
      duplicateOwner = agentId;
    },
  };
}
function transfer() {
  f.rows.get(schema.bookings)![0].agentId = newOwner;
}
function caller(id = oldOwner, role = "agent") {
  return flightRequestsRouter.createCaller({
    user: { id, role, name: "Synthetic actor" },
  } as any);
}
function noWrites() {
  expect(
    f.trace.filter(
      event =>
        event.kind === "insert" ||
        (event.kind === "raw-query" && event.sql.startsWith("INSERT"))
    )
  ).toEqual([]);
  for (const [table, rows] of f.rows)
    if (table !== schema.bookings) expect(rows).toEqual([]);
  expect(offline.orbit).not.toHaveBeenCalled();
  expect(offline.email).not.toHaveBeenCalled();
}
function parentBeforeInserts() {
  const firstInsert = f.trace.findIndex(event => event.kind === "insert");
  expect(firstInsert).toBeGreaterThan(-1);
  const locks = f.trace
    .slice(0, firstInsert)
    .filter(
      event =>
        event.kind === "read" && event.table === "bookings" && event.locked
    );
  expect(locks.length).toBeGreaterThan(0);
  for (const event of f.trace.filter(event => event.kind === "insert"))
    expect(event.tx).toBe(locks[0].tx);
}

beforeAll(async () => {
  for (const name of databaseVariables) delete process.env[name];
  f = fixture();
  // Trigger only mocked initialization, then keep every DB environment variable unset.
  process.env.DATABASE_URL = "mysql://synthetic-only/never-connect";
  try {
    await helpers.getDb();
  } finally {
    delete process.env.DATABASE_URL;
  }
});
beforeEach(() => {
  vi.clearAllMocks();
  offline.writer = undefined;
  f = fixture();
  for (const name of databaseVariables)
    expect(process.env[name]).toBeUndefined();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network prohibited");
    })
  );
  vi.spyOn(helpers, "createNote").mockResolvedValue({ id: 999 } as any);
  vi.spyOn(helpers, "createInAppNotification").mockResolvedValue(
    undefined as any
  );
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  expect(offline.email).not.toHaveBeenCalled();
  expect(helpers.createNote).not.toHaveBeenCalled();
  expect(helpers.createInAppNotification).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const creators = [
  [
    "amendment",
    (agentId: number, writer?: any) =>
      helpers.createAmendment(
        {
          bookingId: 100,
          agentId,
          details: "Unchanged",
          lineItems: [{ type: "change_cost", cost: "12.34", oldCost: "56.78" }],
        },
        writer,
        actor
      ),
  ],
  [
    "cancellation",
    (agentId: number, writer?: any) =>
      helpers.createCancellation({ bookingId: 100, agentId }, writer),
  ],
  [
    "refund",
    (agentId: number, writer?: any) =>
      helpers.createRefund(refundInput(agentId), writer),
  ],
  [
    "reimbursement",
    (agentId: number, writer?: any) =>
      helpers.createReimbursementItems(
        [reimbursementInput(agentId)],
        writer,
        actor
      ),
  ],
] as const;

describe("booking reassignment: stale child creation", () => {
  it.each(creators)(
    "rejects an ordinary stale %s before any DML or notifications",
    async (_name, create) => {
      f.before(transfer);
      await expect(create(oldOwner)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      noWrites();
      expect(
        f.trace.some(
          event => event.kind === "rollback" || event.kind === "raw-rollback"
        )
      ).toBe(true);
    }
  );
  it.each(creators)(
    "rejects a stale %s on the supplied transaction without nesting",
    async (_name, create) => {
      f.before(transfer);
      await expect(
        f.db.transaction((tx: any) => create(oldOwner, tx))
      ).rejects.toMatchObject({ code: "CONFLICT" });
      noWrites();
      expect(f.trace.filter(event => event.kind === "begin")).toHaveLength(1);
    }
  );
  it("rejects a commission snapshot superseded before its lock", async () => {
    f.before(transfer);
    await expect(
      helpers.createCommissionClaim(100, oldOwner, "cruise", 123.45)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    noWrites();
    expect(f.trace.at(-1).kind).toBe("rollback");
  });
  it("rechecks flight access on the locked current booking after the initial authorized read", async () => {
    f.before(transfer);
    await expect(caller().create(flightInput)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    noWrites();
    expect(
      f.trace
        .filter(event => event.table === "bookings")
        .map(event => event.locked)
    ).toEqual([false, true]);
  });
  it.each(creators)(
    "does not create a %s for a missing parent",
    async (_name, create) => {
      f.rows.set(schema.bookings, []);
      await expect(create(newOwner)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      noWrites();
    }
  );
});

describe("booking reassignment: new-owner creation preserves payloads", () => {
  it.each(creators)(
    "creates a %s on an existing writer without nested transactions",
    async (name, create) => {
      transfer();
      const result = await f.db.transaction((tx: any) => create(newOwner, tx));
      expect(f.trace.filter(event => event.kind === "begin")).toHaveLength(1);
      parentBeforeInserts();
      const table =
        name === "amendment"
          ? schema.amendments
          : name === "cancellation"
            ? schema.cancellations
            : name === "refund"
              ? schema.refunds
              : schema.reimbursementItems;
      expect(f.rows.get(table)![0]).toMatchObject({
        bookingId: 100,
        agentId: newOwner,
      });
      if (name === "reimbursement") {
        expect(result).toEqual(f.rows.get(table));
        expect(f.rows.get(table)![0]).toMatchObject({
          amount: "12.34",
          status: "pending",
          isLate: true,
          jltCompanyCard: true,
        });
      } else expect(typeof result).toBe("number");
      if (name === "refund") {
        expect(f.rows.get(table)![0]).toMatchObject({
          amountToClient: 12.34,
          clientBankName: "already-encrypted",
        });
        expect(f.rows.get(schema.refundSuppliers)![0]).toMatchObject({
          refundId: result,
          supplierName: "Synthetic supplier",
          amountDue: "56.78",
        });
      }
      if (name === "amendment")
        expect(f.rows.get(schema.amendmentLineItems)![0]).toMatchObject({
          amendmentId: result,
          cost: "12.34",
          oldCost: "56.78",
        });
    }
  );
  it.each(creators.slice(0, 3))(
    "creates an ordinary %s in one atomic transaction",
    async (_name, create) => {
      transfer();
      await create(newOwner);
      parentBeforeInserts();
      expect(f.trace.filter(event => event.kind === "begin")).toHaveLength(1);
      expect(f.trace.at(-1).kind).toBe("commit");
    }
  );
  it("uses the booking owner rather than an admin's scope ID for a new flight", async () => {
    transfer();
    const created = await caller(999, "admin").create(flightInput);
    expect(created).toMatchObject({
      agentId: newOwner,
      bookingId: 100,
      flightCost: "123.45",
      status: "pending",
      pnr: "SYNTHETIC",
    });
    parentBeforeInserts();
  });
  it("reuses a flight writer without nesting", async () => {
    transfer();
    await f.db.transaction(async (tx: any) => {
      offline.writer = tx;
      await caller(newOwner).create(flightInput);
    });
    parentBeforeInserts();
    expect(f.trace.filter(event => event.kind === "begin")).toHaveLength(1);
  });
});

describe("commission locking, duplicate behavior and post-commit Orbit", () => {
  it("preserves VAT, amount, status and extra fields and pushes only after commit", async () => {
    transfer();
    const paidAt = new Date("2026-12-01T00:00:00Z");
    offline.orbit.mockImplementationOnce(async () => {
      expect(f.trace.at(-1).kind).toBe("commit");
    });
    const claim = await helpers.createCommissionClaim(
      100,
      newOwner,
      "cruise",
      123.45,
      "awaiting_payment",
      { paidAt, paidById: 999, bookingCompleteConfirmed: true }
    );
    expect(claim).toMatchObject({
      agentId: newOwner,
      grossAmount: "123.45",
      vatAmount: "24.68",
      bookingType: "cruise",
      status: "awaiting_payment",
      paidAt,
      paidById: 999,
      bookingCompleteConfirmed: true,
    });
    parentBeforeInserts();
    await vi.waitFor(() => expect(offline.orbit).toHaveBeenCalledTimes(1));
    expect(offline.orbit).toHaveBeenCalledWith(100);
  });
  it("retains null/default claim inputs", async () => {
    transfer();
    f.rows.get(schema.bookings)![0].commissionVat = null;
    const claim = await helpers.createCommissionClaim(100, newOwner);
    expect(claim).toMatchObject({
      grossAmount: null,
      vatAmount: null,
      bookingType: "other",
    });
    expect(
      f.trace.find(event => event.kind === "insert").values
    ).not.toHaveProperty("status");
    await vi.waitFor(() => expect(offline.orbit).toHaveBeenCalledTimes(1));
  });
  it("returns an existing current-owner claim without a provider push or writes", async () => {
    transfer();
    const claim = {
      id: 900,
      bookingId: 100,
      agentId: newOwner,
      grossAmount: "77.00",
      status: "processing",
    };
    f.rows.get(schema.commissionClaims)!.push(claim);
    expect(
      await helpers.createCommissionClaim(100, newOwner, "lapland", 999)
    ).toEqual(claim);
    expect(f.trace.filter(event => event.kind === "insert")).toEqual([]);
    expect(offline.orbit).not.toHaveBeenCalled();
  });
  it("rejects an existing claim with an inconsistent owner", async () => {
    transfer();
    f.rows
      .get(schema.commissionClaims)!
      .push({ id: 900, bookingId: 100, agentId: oldOwner });
    await expect(
      helpers.createCommissionClaim(100, newOwner)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(f.trace.filter(event => event.kind === "insert")).toEqual([]);
    expect(offline.orbit).not.toHaveBeenCalled();
  });
  it("retains duplicate-key reload behavior on the same transaction", async () => {
    transfer();
    f.duplicate(newOwner);
    expect(await helpers.createCommissionClaim(100, newOwner)).toMatchObject({
      id: 888,
      agentId: newOwner,
    });
    parentBeforeInserts();
    await vi.waitFor(() => expect(offline.orbit).toHaveBeenCalledTimes(1));
  });
  it("rejects an inconsistent duplicate-key reload and rolls back", async () => {
    transfer();
    f.duplicate(oldOwner);
    await expect(
      helpers.createCommissionClaim(100, newOwner)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(f.rows.get(schema.commissionClaims)).toEqual([]);
    expect(offline.orbit).not.toHaveBeenCalled();
  });
  it("does not push Orbit when commit fails after insert and reload", async () => {
    transfer();
    f.failCommit();
    await expect(helpers.createCommissionClaim(100, newOwner)).rejects.toThrow(
      "commit failure"
    );
    expect(f.rows.get(schema.commissionClaims)).toEqual([]);
    expect(offline.orbit).not.toHaveBeenCalled();
  });
});

describe("atomic rollback and prepared reimbursement compatibility", () => {
  it.each([
    [
      "amendment line items",
      schema.amendmentLineItems,
      () =>
        helpers.createAmendment({
          bookingId: 100,
          agentId: newOwner,
          details: "Synthetic",
          lineItems: [{ type: "other" }],
        }),
    ],
    [
      "amendment ledger",
      schema.staffWorkEvents,
      () =>
        helpers.createAmendment({
          bookingId: 100,
          agentId: newOwner,
          details: "Synthetic",
        }),
    ],
    [
      "refund supplier",
      schema.refundSuppliers,
      () => helpers.createRefund(refundInput(newOwner)),
    ],
    [
      "flight audit",
      schema.flightRequestActions,
      () => caller(newOwner).create(flightInput),
    ],
    [
      "raw reimbursement ledger",
      schema.staffWorkEvents,
      () =>
        helpers.createReimbursementItems(
          [reimbursementInput(newOwner)],
          undefined,
          actor
        ),
    ],
  ] as const)(
    "rolls back the child when %s fails",
    async (_name, table, create) => {
      transfer();
      f.fail(table);
      await expect(create()).rejects.toThrow("Synthetic write failure");
      for (const [table, rows] of f.rows)
        if (table !== schema.bookings) expect(rows).toEqual([]);
      expect(offline.orbit).not.toHaveBeenCalled();
    }
  );
  it("locks distinct prepared parents in ascending order before all inserts, on the same connection", async () => {
    transfer();
    const submitted = [
      reimbursementInput(newOwner, 200),
      reimbursementInput(newOwner),
      { ...reimbursementInput(newOwner, 200), amount: 98.76 },
    ];
    const created = await helpers.createReimbursementItems(
      submitted,
      undefined,
      actor
    );
    const queries = f.trace.filter(event => event.kind === "raw-query");
    expect(queries.slice(0, 2).map(event => [event.sql, event.params])).toEqual(
      [
        ["SELECT id, agentId FROM bookings WHERE id = ? FOR UPDATE", [100]],
        ["SELECT id, agentId FROM bookings WHERE id = ? FOR UPDATE", [200]],
      ]
    );
    expect(
      queries.filter(event => event.sql.startsWith("SELECT"))
    ).toHaveLength(2);
    const inserts = queries.filter(event =>
      event.sql.startsWith("INSERT INTO reimbursement_items")
    );
    expect(inserts).toHaveLength(3);
    expect(inserts[0].sql).toBe(
      "INSERT INTO reimbursement_items\n          (bookingId, agentId, supplierName, amount, status, isLate, jltCompanyCard, createdAt)\n         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)"
    );
    expect(inserts[0].params.slice(0, 6)).toEqual([
      200,
      newOwner,
      "Supplier 200",
      "12.34",
      true,
      true,
    ]);
    expect(
      queries.filter(event =>
        event.sql.startsWith("INSERT INTO reimbursement_audit_logs")
      )
    ).toHaveLength(3);
    expect(
      queries.filter(event =>
        event.sql.startsWith("INSERT INTO staff_work_events")
      )
    ).toHaveLength(3);
    expect(created.map((row: any) => [row.bookingId, row.amount])).toEqual([
      [200, "12.34"],
      [100, "12.34"],
      [200, "98.76"],
    ]);
    expect(f.raw.commit).toHaveBeenCalledTimes(1);
    expect(f.raw.release).toHaveBeenCalledTimes(1);
    expect(
      f.trace.findIndex(
        event => event.kind === "read" && event.table === "reimbursement_items"
      )
    ).toBeGreaterThan(f.trace.findIndex(event => event.kind === "raw-commit"));
  });
  it.each([false, true])(
    "checks every submitted owner before any batch insert (writer=%s)",
    async writer => {
      transfer();
      const items = [
        reimbursementInput(newOwner, 200),
        reimbursementInput(newOwner),
        reimbursementInput(oldOwner, 200),
      ];
      const work = writer
        ? f.db.transaction((tx: any) =>
            helpers.createReimbursementItems(items, tx, actor)
          )
        : helpers.createReimbursementItems(items, undefined, actor);
      await expect(work).rejects.toMatchObject({ code: "CONFLICT" });
      noWrites();
      if (!writer) {
        expect(f.raw.rollback).toHaveBeenCalledTimes(1);
        expect(f.raw.release).toHaveBeenCalledTimes(1);
      }
    }
  );
  it("also locks writer batch parents in sorted distinct order before all DML", async () => {
    transfer();
    await f.db.transaction((tx: any) =>
      helpers.createReimbursementItems(
        [
          reimbursementInput(newOwner, 200),
          reimbursementInput(newOwner),
          reimbursementInput(newOwner, 200),
        ],
        tx,
        actor
      )
    );
    const firstInsert = f.trace.findIndex(event => event.kind === "insert");
    expect(
      f.trace
        .slice(0, firstInsert)
        .filter(event => event.table === "bookings")
        .map(event => event.ids)
    ).toEqual([[100], [200]]);
    parentBeforeInserts();
  });
});

describe("actual formal submit callbacks keep the admin actor separate from the booking owner", () => {
  it.each([
    [
      "amendments",
      "createAmendment",
      { details: "Synthetic change", lineItems: [] },
    ],
    [
      "cancellations",
      "createCancellation",
      { reason: "Synthetic", supplierCancellationConfirmed: true },
    ],
    [
      "refunds",
      "createRefund",
      {
        refundType: "supplier",
        supplierCount: 0,
        refundReason: "Synthetic",
        stepsTaken: "Synthetic",
        suppliers: [],
      },
    ],
  ] as const)(
    "attributes an admin's %s request to current booking.agentId",
    async (namespace, creatorName, input) => {
      const admin = {
        id: 7,
        role: "admin",
        name: "Synthetic admin",
        email: "admin@example.invalid",
      };
      const booking = {
        id: 100,
        agentId: 10,
        clientName: "Synthetic booking",
        currentStage: "Added to PTS",
      };
      const scope = {
        managed: false,
        ownerUserId: admin.id,
        actorUserId: admin.id,
        membershipId: null,
      };
      const dependencies: Record<string, any> = {
        TRPCError,
        getBookingById: vi.fn(async () => ({ ...booking })),
        assertFormalBookingAccess: vi.fn(async (_ctx: any, current: any) => {
          expect(current.agentId).toBe(10);
          return scope;
        }),
        withFormalBookingWrite: vi.fn(async (_ctx: any, _id: any, work: any) =>
          work(undefined, scope)
        ),
        [creatorName]: vi.fn(async () => 123),
        createNote: vi.fn(async () => undefined),
        updateBookingStage: vi.fn(async () => undefined),
        getAllUsers: vi.fn(async () => []),
        createInAppNotification: vi.fn(async () => undefined),
        sendNotificationEmail: vi.fn(async () => undefined),
        getNotificationTemplate: vi.fn(async () => null),
        sendDirectEmail: vi.fn(async () => undefined),
        encryptOptional: (value: any) => value,
      };
      await formalSubmit(
        namespace,
        dependencies
      )({ ctx: { user: admin }, input: { bookingId: 100, ...input } });
      expect(dependencies[creatorName]).toHaveBeenCalledWith(
        expect.objectContaining({ bookingId: 100, agentId: 10 }),
        undefined,
        ...(creatorName === "createAmendment" ? [admin] : [])
      );
      expect(dependencies.getBookingById).toHaveBeenCalledTimes(2);
      expect(dependencies.assertFormalBookingAccess).toHaveBeenLastCalledWith(
        expect.objectContaining({ user: admin }),
        expect.objectContaining({ agentId: 10 }),
        "operate"
      );
      expect(dependencies.createNote).toHaveBeenCalledWith(
        expect.objectContaining({ authorId: 7 }),
        undefined
      );
    }
  );
});

describe("historical paid commission creation also serializes on the real parent", () => {
  const historicalInput = (agentId: number) => ({
    bookingId: 100,
    agentId,
    grossAmount: 123.45,
    vatAmount: 24.68,
    paidAt: new Date("2025-01-01T00:00:00Z"),
    recordedById: 7,
    auditNote: "Synthetic historical audit",
  });
  it("rejects a historical stale owner after transfer before any financial or audit DML", async () => {
    f.before(transfer);
    await expect(
      helpers.recordHistoricalCommissionPaid(historicalInput(oldOwner))
    ).rejects.toThrow("Booking agent does not match");
    noWrites();
    expect(
      f.trace
        .filter(event => event.kind === "read")
        .map(event => [event.table, event.locked])
    ).toEqual([["bookings", true]]);
  });
  it("locks before claim reads and preserves successful historical financial values", async () => {
    transfer();
    f.rows.get(schema.bookings)![0].currentStage = "Added to PTS";
    const claim = await helpers.recordHistoricalCommissionPaid(
      historicalInput(newOwner)
    );
    expect(claim).toMatchObject({
      agentId: newOwner,
      status: "paid",
      grossAmount: "123.45",
      vatAmount: "24.68",
      paidById: 7,
    });
    parentBeforeInserts();
    const reads = f.trace.filter(event => event.kind === "read");
    expect(reads[0]).toMatchObject({ table: "bookings", locked: true });
    expect(reads[1].table).toBe("commission_claims");
    expect(f.rows.get(schema.bookings)![0]).toMatchObject({
      expectedCommission: "123.45",
      commissionVat: "24.68",
      currentStage: "Commission Paid",
    });
    expect(f.rows.get(schema.pipelineHistory)![0]).toMatchObject({
      fromStage: "Added to PTS",
      toStage: "Commission Paid",
      movedById: 7,
    });
    expect(offline.orbit).not.toHaveBeenCalled();
  });
  it("rolls back a historical paid claim and booking stage if its audit fails", async () => {
    transfer();
    f.fail(schema.notes);
    await expect(
      helpers.recordHistoricalCommissionPaid(historicalInput(newOwner))
    ).rejects.toThrow("Synthetic write failure");
    expect(f.rows.get(schema.commissionClaims)).toEqual([]);
    expect(f.rows.get(schema.pipelineHistory)).toEqual([]);
    expect(f.rows.get(schema.bookings)![0]).not.toHaveProperty(
      "expectedCommission"
    );
    expect(offline.orbit).not.toHaveBeenCalled();
  });
});
