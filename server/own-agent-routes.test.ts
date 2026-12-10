import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../drizzle/schema";

const mocks = vi.hoisted(() => {
  const functions = new Map<string, any>();
  const fn = (name: string) => {
    if (!functions.has(name))
      functions.set(
        name,
        vi.fn(async () => undefined)
      );
    return functions.get(name);
  };
  return {
    functions,
    fn,
    identity: vi.fn(),
    linkedStatus: "active",
    email: vi.fn(),
    orbit: vi.fn(),
    storage: vi.fn(),
    driver: vi.fn(() => {
      throw new Error("Real DB forbidden");
    }),
  };
});
// Export-shaped mocks without importing db.ts, its SQL driver, or application bootstrap.
vi.mock("./db", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./db.ts", import.meta.url), "utf8");
  return Object.fromEntries(
    Array.from(
      source.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g),
      match => [match[1], mocks.fn(match[1])]
    )
  );
});
vi.mock("mysql2/promise", () => ({
  default: { createPool: mocks.driver, createConnection: mocks.driver },
  createPool: mocks.driver,
  createConnection: mocks.driver,
}));
vi.mock("./own-agent-identity", () => ({
  getOwnAgentIdentity: mocks.identity,
  getOwnAgentOwnerIds: async (user: any) =>
    (await mocks.identity(user)).ownerIds,
}));
vi.mock("./email", () => ({
  sendNotificationEmail: mocks.email,
  sendDirectEmail: mocks.email,
  sendCredentialsEmail: mocks.email,
  sendPasswordResetEmail: mocks.email,
}));
vi.mock("./orbit-sync", () => ({ pushClaimStatusToOrbit: mocks.orbit }));
vi.mock("./storage", () => ({
  storagePut: mocks.storage,
  storageGet: mocks.storage,
}));
vi.mock("./business-staff-access", async importOriginal => ({
  ...(await importOriginal<any>()),
  getBusinessStaffAuthority: vi.fn(async () => ({ managed: false })),
  assertBusinessStaffRouteAllowed: vi.fn(async () => undefined),
}));
import { appRouter } from "./routers";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";

type Row = Record<string, any>;
const dialect = new MySqlDialect();
const now = new Date("2026-12-10T12:00:00Z");
const max = {
  id: 47,
  name: "Synthetic Max",
  email: "max@thejltgroup.co.uk",
  role: "super_admin",
  portalStatus: "active",
  isActive: true,
  mustChangePassword: false,
};
const agent = {
  ...max,
  id: 88,
  role: "agent",
  email: "synthetic-agent@example.invalid",
};
const otherAdmin = { ...max, id: 99, email: "synthetic-admin@example.invalid" };
const bot = { ...max, id: 7001, email: READ_ONLY_PORTAL_EMAIL };
const payload = {
  bookingId: 5374845,
  bookingType: "other" as const,
  grossAmount: 100,
  bookingCompleteConfirmed: true,
  hasKeyTransferSupplier: false,
};
function caller(user: any = max) {
  return appRouter.createCaller({
    user,
    req: { headers: {}, protocol: "https" },
    res: {},
  } as any);
}

/** Compile the actual Drizzle conditions and execute only a bounded AND/equality/IN
 * subset against synthetic rows. Unknown SQL fails instead of returning a canned
 * answer: a missing owner/publication predicate would leak the outsider fixture. */
function offlineDb() {
  const makeBooking = (id: number, agentId: number, amount: number): Row => ({
    id,
    agentId,
    clientName: `Synthetic booking ${id}`,
    currentStage: "Commission Claimable",
    departureDate: new Date("2026-12-20T00:00:00Z"),
    finalSupplierPaymentDate: new Date("2026-12-05T00:00:00Z"),
    createdAt:
      agentId === 760
        ? new Date("2026-12-09T12:00:00Z")
        : new Date("2026-11-01T12:00:00Z"),
    expectedCommission: String(amount),
    grossCost: "1000.00",
    orbitMarginPct: "10",
    isPersonalBooking: false,
    ptsRef: `SYNTHETIC-${id}`,
    commissionPreAuthorised: false,
    commissionVat: null,
  });
  const tables: Record<string, Row[]> = {
    bookings: [
      makeBooking(5374845, 760, 100),
      makeBooking(47_001, 47, 50),
      makeBooking(999_001, 999, 900),
      makeBooking(88_001, 88, 25),
      makeBooking(7001_001, 7001, 12),
    ],
    commission_claims: [
      { id: 501, bookingId: 5374845, agentId: 760, status: "processing" },
      { id: 502, bookingId: 47_001, agentId: 47, status: "paid" },
      { id: 503, bookingId: 999_001, agentId: 999, status: "awaiting_payment" },
      { id: 504, bookingId: 88_001, agentId: 88, status: "awaiting_payment" },
    ],
    remittance_lines: [
      {
        id: 1,
        batchId: 10,
        agentId: 760,
        pushedToAgent: true,
        createdAt: new Date("2026-12-10"),
      },
      {
        id: 2,
        batchId: 11,
        agentId: 47,
        pushedToAgent: true,
        createdAt: new Date("2026-12-09"),
      },
      {
        id: 3,
        batchId: 12,
        agentId: 999,
        pushedToAgent: true,
        createdAt: new Date("2026-12-11"),
      },
      {
        id: 4,
        batchId: 13,
        agentId: 760,
        pushedToAgent: false,
        createdAt: new Date("2026-12-12"),
      },
    ],
    remittance_batches: [10, 11, 12, 13].map(id => ({
      id,
      name: `Synthetic run ${id}`,
      weekOf: now,
    })),
    reimbursement_items: [],
    amendments: [],
    refunds: [],
    flight_requests: [],
    cancellations: [],
    agent_crm_profiles: [],
    gc_payment_failures: [],
  };
  // Real schema names are used below; this also avoids depending on casing conventions.
  const aliases: [any, string][] = [
    [schema.reimbursementItems, "reimbursement_items"],
    [schema.flightRequests, "flight_requests"],
    [schema.agentCrmProfiles, "agent_crm_profiles"],
    [schema.gcPaymentFailures, "gc_payment_failures"],
  ];
  for (const [table, alias] of aliases)
    tables[getTableName(table)] = tables[alias];
  const queries: { table: string; sql: string; params: unknown[] }[] = [];
  const writes: Row[] = [];
  const matches = (condition: any, context: Record<string, Row>) => {
    const compiled = dialect.sqlToQuery(condition);
    let index = 0;
    const checks: boolean[] = [];
    const residue = compiled.sql
      .replace(
        /`([^`]+)`\.`([^`]+)`\s+(in\s*\((?:\?\s*,?\s*)+\)|=\s*\?|<>\s*\?|is null)/gi,
        (_all, table, column, op: string) => {
          const value = context[table]?.[column];
          if (/^in/i.test(op)) {
            const count = (op.match(/\?/g) ?? []).length;
            checks.push(
              compiled.params.slice(index, index + count).includes(value)
            );
            index += count;
          } else if (op === "is null") checks.push(value == null);
          else {
            const expected = compiled.params[index++];
            checks.push(
              op.startsWith("<>") ? value !== expected : value === expected
            );
          }
          return "";
        }
      )
      .replace(/\band\b|[()\s]/gi, "");
    if (residue || index !== compiled.params.length)
      throw new Error(`Unsupported synthetic predicate: ${compiled.sql}`);
    return checks.every(Boolean);
  };
  const db = {
    select(fields?: Row) {
      let table: any, condition: any, joined: any, joinCondition: any;
      const query: any = {
        from(value: any) {
          table = value;
          return query;
        },
        where(value: any) {
          condition = value;
          return query;
        },
        innerJoin(value: any, on: any) {
          joined = value;
          joinCondition = on;
          return query;
        },
        orderBy() {
          return query;
        },
        then(resolve: any, reject: any) {
          return Promise.resolve()
            .then(() => {
              const name = getTableName(table);
              const compiled = dialect.sqlToQuery(condition);
              queries.push({ table: name, ...compiled });
              if (!(name in tables))
                throw new Error(`Unapproved table ${name}`);
              return tables[name].flatMap(row => {
                const context: Record<string, Row> = { [name]: row };
                if (joined) {
                  const join = dialect.sqlToQuery(joinCondition);
                  if (
                    join.params.length ||
                    !/^`[^`]+`\.`bookingId` = `bookings`\.`id`$/.test(join.sql)
                  )
                    throw new Error(`Unsupported synthetic join: ${join.sql}`);
                  const parent = tables.bookings.find(
                    b => b.id === row.bookingId
                  );
                  if (!parent) return [];
                  context[getTableName(joined)] = parent;
                }
                if (!matches(condition, context)) return [];
                return [
                  fields
                    ? Object.fromEntries(
                        Object.entries(fields).map(([key, column]: any) => [
                          key,
                          context[getTableName(column.table)]?.[column.name],
                        ])
                      )
                    : structuredClone(row),
                ];
              });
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
            writes.push({
              table: getTableName(table),
              values,
              ...dialect.sqlToQuery(condition),
            });
            return [{ affectedRows: 1 }];
          },
        }),
      };
    },
  };
  return {
    db,
    tables,
    queries,
    writes,
    booking: () => tables.bookings[0],
    claims: () => tables.commission_claims,
  };
}
let f: ReturnType<typeof offlineDb>;
function noWrites() {
  expect(f.writes).toEqual([]);
  for (const [name, fn] of mocks.functions) {
    if (
      /^(?:create|update|mark|delete|record|insert|upsert|set|toggle)/.test(
        name
      )
    )
      expect(fn, name).not.toHaveBeenCalled();
  }
}
beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of mocks.functions.values())
    fn.mockReset().mockResolvedValue(undefined);
  mocks.linkedStatus = "active";
  mocks.identity
    .mockReset()
    .mockImplementation(async (user: any) =>
      user.id === 47 && user.email === max.email && user.role === "super_admin"
        ? {
            ownerIds: [47, 760],
            linkedOwner: { id: 760, portalStatus: mocks.linkedStatus },
          }
        : { ownerIds: [user.id], linkedOwner: null }
    );
  f = offlineDb();
  mocks.fn("getDb").mockResolvedValue(f.db);
  mocks.fn("getRawDbPool").mockRejectedValue(new Error("Raw DB forbidden"));
  mocks
    .fn("getBookingsByAgent")
    .mockImplementation(async (id: number) =>
      f.tables.bookings.filter(b => b.agentId === id)
    );
  mocks
    .fn("getBookingById")
    .mockImplementation(async (id: number) =>
      f.tables.bookings.find(b => b.id === id)
    );
  mocks.fn("getAllBookings").mockImplementation(async () => f.tables.bookings);
  mocks.fn("getAllCommissionClaims").mockImplementation(async () => f.claims());
  mocks
    .fn("getCommissionClaimsByAgent")
    .mockImplementation(async (id: number) =>
      f.claims().filter(c => c.agentId === id)
    );
  mocks.fn("getAllUsers").mockResolvedValue([]);
  mocks
    .fn("createCommissionClaim")
    .mockResolvedValue({ id: 900, bookingId: payload.bookingId });
  mocks
    .fn("getReimbItemsWithMissingDocsByAgent")
    .mockImplementation(async (id: number) =>
      f.tables.bookings.filter(b => b.agentId === id)
    );
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network forbidden");
    })
  );
});
afterEach(() => {
  expect(mocks.driver).not.toHaveBeenCalled();
  expect(mocks.email).not.toHaveBeenCalled();
  expect(mocks.orbit).not.toHaveBeenCalled();
  expect(mocks.storage).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(mocks.fn("getRawDbPool")).not.toHaveBeenCalled();
  expect(process.env.DATABASE_URL).toBeUndefined();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("actual own-agent router reads (offline, no owner migration)", () => {
  it.each(["bookings", "commissions", "timeline", "margin", "missing-docs"])(
    "%s unions approved owner 760 and primary 47, excludes outsiders, and performs no writes",
    async kind => {
      const snapshot = structuredClone(f.tables);
      let rows: any[];
      const c = caller();
      if (kind === "bookings") rows = await c.bookings.myBookings();
      else if (kind === "commissions")
        rows = await c.commissionClaims.myCommissions();
      else if (kind === "timeline")
        rows = await c.commissionClaims.myTimeline();
      else if (kind === "margin")
        rows = (await c.reports.myCommissionMargin()).bookings;
      else rows = await c.reimbursements.myBookingsWithMissingDocs();
      expect(rows.map(b => b.id).sort()).toEqual([47_001, 5374845].sort());
      expect(f.tables).toEqual(snapshot);
      noWrites();
    }
  );
  it("keeps newer owner 760 bookings ahead of older primary 47 history in actual own-booking routes", async () => {
    const c = caller();
    expect((await c.bookings.myBookings()).map(b => b.id)).toEqual([
      5374845, 47_001,
    ]);
    expect((await c.commissionClaims.myCommissions()).map(b => b.id)).toEqual([
      5374845, 47_001,
    ]);
    expect(
      (await c.reports.myCommissionMargin()).bookings.map(b => b.id)
    ).toEqual([5374845, 47_001]);
    noWrites();
  });
  it("joins each owner's existing claim and preserves owner IDs", async () => {
    const rows = await caller().commissionClaims.myCommissions();
    expect(rows.find(b => b.id === 5374845)).toMatchObject({
      agentId: 760,
      claim: { id: 501, agentId: 760 },
    });
    expect(rows.find(b => b.id === 47_001)).toMatchObject({
      agentId: 47,
      claim: { id: 502, agentId: 47 },
    });
    noWrites();
  });
  it("earnings include both own histories, never the outsider totals", async () => {
    expect(await caller().commissionClaims.myEarningsSummary()).toEqual({
      paidTotal: 50,
      awaitingPaymentTotal: 0,
      processingTotal: 100,
      claimableTotal: 0,
      pendingTotal: 0,
      grandTotal: 150,
    });
    noWrites();
  });
  it("top-up SQL filters both own IDs AND top_up_required", async () => {
    f.claims().forEach(c => {
      c.status = "top_up_required";
    });
    f.claims().push({
      id: 505,
      bookingId: 5374845,
      agentId: 760,
      status: "paid",
    });
    const rows = await caller().commissionClaims.myTopUpRequests();
    expect(rows.map(r => r.id).sort()).toEqual([501, 502]);
    expect(rows.find(r => r.id === 501)?.booking?.id).toBe(5374845);
    expect(f.queries[0].params).toEqual([47, 760, "top_up_required"]);
    noWrites();
  });
  it("remittance compiles actual SQL for own owners AND published-only, preserving run enrichment", async () => {
    const rows = await caller().remittance.getMyRemittances();
    expect(rows.map(r => r.id)).toEqual([1, 2]);
    expect(rows[0]).toMatchObject({
      agentId: 760,
      batchName: "Synthetic run 10",
      pushedToAgent: true,
    });
    expect(f.queries[0].params).toEqual([47, 760, true]);
    expect(f.queries[1].params).toEqual([10, 11]);
    noWrites();
  });
  it("outstanding summary requires both request and booking owners to belong to own IDs", async () => {
    const owners = [
      [5374845, 760],
      [47_001, 47],
      [999_001, 999],
      [5374845, 999],
      [999_001, 760],
    ];
    for (const table of [
      schema.reimbursementItems,
      schema.amendments,
      schema.refunds,
      schema.flightRequests,
      schema.cancellations,
    ]) {
      f.tables[getTableName(table)] = owners.map(([bookingId, agentId], i) => ({
        id: i + 1,
        bookingId,
        agentId,
        status: "pending",
        pipelineStage: "Pending",
        confirmedAt: now,
      }));
    }
    const result = await caller().reimbursements.agentOutstandingSummary();
    for (const rows of Object.values(result))
      expect(rows.map((r: any) => r.id)).toEqual([1, 2]);
    noWrites();
  });
  it("date-filtered own report still excludes outsider bookings", async () => {
    expect(
      (
        await caller().reports.myCommissionMargin({
          fromDate: new Date("2026-12-21"),
        })
      ).bookings
    ).toEqual([]);
    noWrites();
  });
  it("ordinary agent reads only their own ID with no linked expansion", async () => {
    expect((await caller(agent).bookings.myBookings()).map(b => b.id)).toEqual([
      88_001,
    ]);
    expect(mocks.fn("getBookingsByAgent")).toHaveBeenCalledTimes(1);
    expect(mocks.fn("getBookingsByAgent")).toHaveBeenCalledWith(88);
    noWrites();
  });
  it("another admin retains own-only agent reads", async () => {
    expect(await caller(otherAdmin).bookings.myBookings()).toEqual([]);
    expect(mocks.fn("getBookingsByAgent")).toHaveBeenCalledTimes(1);
    expect(mocks.fn("getBookingsByAgent")).toHaveBeenCalledWith(99);
    noWrites();
  });
  it("read-only bot retains its unrelated own ID and cannot mutate", async () => {
    expect((await caller(bot).bookings.myBookings()).map(b => b.id)).toEqual([
      7001_001,
    ]);
    await expect(
      caller(bot).commissionClaims.claim(payload)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(bot).commissionClaims.markAgentPaid({ claimIds: [501] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.fn("getBookingsByAgent")).toHaveBeenCalledTimes(1);
    expect(mocks.fn("getBookingsByAgent")).toHaveBeenCalledWith(7001);
    noWrites();
  });
  it("identity-verification failures fail closed before own data reads", async () => {
    mocks.identity.mockRejectedValue(
      new Error("Synthetic verification unavailable")
    );
    await expect(caller().bookings.myBookings()).rejects.toThrow(
      "Synthetic verification unavailable"
    );
    expect(mocks.fn("getBookingsByAgent")).not.toHaveBeenCalled();
    noWrites();
  });
});

describe("actual commission claim ownership and unchanged eligibility", () => {
  it.each([760, 47])(
    "creates owner %s's claim while recording actor 47 on stage and both notes",
    async ownerId => {
      f.booking().agentId = ownerId;
      f.booking().commissionVat = "20.00";
      await caller().commissionClaims.claim({
        ...payload,
        hasKeyTransferSupplier: true,
      });
      expect(mocks.fn("createCommissionClaim")).toHaveBeenCalledWith(
        5374845,
        ownerId,
        "other",
        100,
        "processing",
        {
          bookingCompleteConfirmed: true,
          bookingCompleteConfirmedAt: now,
          hasKeyTransferSupplier: true,
          keyTransferSupplierDeclaredAt: now,
        }
      );
      expect(mocks.fn("updateBookingStage")).toHaveBeenCalledWith(
        5374845,
        "Commission Claimed",
        47
      );
      expect(mocks.fn("updateCommissionVat")).toHaveBeenCalledWith(900, 20);
      expect(mocks.fn("updateBookingAdminFields")).toHaveBeenCalledWith(
        5374845,
        { expectedCommission: 100 }
      );
      const notes = mocks
        .fn("createNote")
        .mock.calls.map(([note]: any[]) => note);
      expect(notes).toHaveLength(2);
      expect(notes.every((note: any) => note.authorId === 47)).toBe(true);
      expect(notes.find((note: any) => note.isInternal)?.content).toContain(
        "[Commission claim audit]"
      );
      expect(notes.find((note: any) => note.isInternal)?.content).toContain(
        "Yes —"
      );
    }
  );
  it("does not let linked Max claim an outsider's booking despite the super-admin role", async () => {
    await expect(
      caller().commissionClaims.claim({ ...payload, bookingId: 999_001 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    noWrites();
  });
  it("uses linked owner's in_notice status, not active actor 47", async () => {
    mocks.linkedStatus = "in_notice";
    await caller().commissionClaims.claim(payload);
    expect(mocks.fn("createCommissionClaim").mock.calls[0].slice(0, 5)).toEqual(
      [5374845, 760, "other", 100, "notice_hold"]
    );
  });
  it("linked owner's notice does not contaminate primary 47's own claim", async () => {
    mocks.linkedStatus = "in_notice";
    await caller().commissionClaims.claim({ ...payload, bookingId: 47_001 });
    expect(mocks.fn("createCommissionClaim").mock.calls[0].slice(0, 5)).toEqual(
      [47_001, 47, "other", 100, "processing"]
    );
  });
  it.each([
    {
      label: "beyond twelve weeks",
      stage: "Commission Claimable",
      departure: "2027-03-05T12:00:00Z",
      preauth: false,
    },
    {
      label: "preauth only six days after departure",
      stage: "Commission Claimable",
      departure: "2026-12-04T00:00:00Z",
      preauth: true,
    },
    {
      label: "wrong stage",
      stage: "Added to PTS",
      departure: "2026-12-20T00:00:00Z",
      preauth: false,
    },
  ])(
    "rejects $label before any writes",
    async ({ stage, departure, preauth }) => {
      Object.assign(f.booking(), {
        currentStage: stage,
        departureDate: new Date(departure),
        commissionPreAuthorised: preauth,
      });
      await expect(
        caller().commissionClaims.claim(payload)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      noWrites();
    }
  );
  it.each([
    { departure: "2027-03-04T12:00:00Z", preauth: false },
    { departure: "2026-12-03T00:00:00Z", preauth: true },
  ])(
    "accepts eligibility boundary $departure",
    async ({ departure, preauth }) => {
      Object.assign(f.booking(), {
        departureDate: new Date(departure),
        commissionPreAuthorised: preauth,
      });
      await caller().commissionClaims.claim(payload);
      expect(mocks.fn("createCommissionClaim")).toHaveBeenCalledTimes(1);
    }
  );
  it.each([
    { ...payload, bookingCompleteConfirmed: false },
    { ...payload, bookingCompleteConfirmed: undefined },
    { ...payload, hasKeyTransferSupplier: undefined },
    { ...payload, grossAmount: -1 },
  ])("requires valid completion and supplier declarations %#", async input => {
    await expect(
      caller().commissionClaims.claim(input as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.fn("getBookingById")).not.toHaveBeenCalled();
    noWrites();
  });
  it("keeps a normal agent's owner, audit actor and £0 personal-booking behavior", async () => {
    f.tables.bookings.find(b => b.id === 88_001)!.isPersonalBooking = true;
    await caller(agent).commissionClaims.claim({
      ...payload,
      bookingId: 88_001,
      grossAmount: 0,
    });
    expect(mocks.fn("createCommissionClaim").mock.calls[0].slice(0, 5)).toEqual(
      [88_001, 88, "other", 0, "processing"]
    );
    expect(mocks.fn("updateBookingStage")).toHaveBeenCalledWith(
      88_001,
      "Commission Claimed",
      88
    );
  });
  it("normal agent cannot claim linked 760's booking", async () => {
    await expect(
      caller(agent).commissionClaims.claim(payload)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    noWrites();
  });
});

describe("actual own top-up and receipt boundaries", () => {
  it.each([501, 502])(
    "linked Max confirms own top-up %s using actor 47",
    async claimId => {
      f.claims().find(c => c.id === claimId)!.status = "top_up_required";
      await caller().commissionClaims.agentNotifyTopUpComplete({ claimId });
      expect(f.writes).toEqual([
        expect.objectContaining({
          values: { status: "pending", topUpResolvedAt: now },
          params: [claimId],
        }),
      ]);
      expect(mocks.fn("createNote")).toHaveBeenCalledWith(
        expect.objectContaining({ authorId: 47 })
      );
    }
  );
  it("linked Max cannot use staff privilege to confirm outsider top-up", async () => {
    f.claims()[2].status = "top_up_required";
    await expect(
      caller().commissionClaims.agentNotifyTopUpComplete({ claimId: 503 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    noWrites();
  });
  it("does not resolve a top-up in the wrong status", async () => {
    await expect(
      caller().commissionClaims.agentNotifyTopUpComplete({ claimId: 501 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noWrites();
  });
  it("passes actual actor 47 and both receiving owner IDs for a mixed receipt batch", async () => {
    f.claims()[0].status = f.claims()[1].status = "awaiting_payment";
    expect(
      await caller().commissionClaims.markAgentPaid({ claimIds: [501, 502] })
    ).toEqual({ success: true });
    expect(mocks.fn("markCommissionAgentPaid")).toHaveBeenCalledTimes(1);
    expect(mocks.fn("markCommissionAgentPaid")).toHaveBeenCalledWith(
      [501, 502],
      47,
      [47, 760]
    );
  });
  it("rejects an outsider anywhere in a receipt batch without partial writes", async () => {
    f.claims()[0].status = "awaiting_payment";
    await expect(
      caller().commissionClaims.markAgentPaid({ claimIds: [501, 503] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    noWrites();
  });
  it("receipt keeps status checks for linked owners", async () => {
    await expect(
      caller().commissionClaims.markAgentPaid({ claimIds: [501] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noWrites();
  });
  it.each([otherAdmin, { ...otherAdmin, role: "admin" }])(
    "unlinked $role cannot impersonate the receiving agent",
    async user => {
      await expect(
        caller(user).commissionClaims.markAgentPaid({ claimIds: [503] })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      noWrites();
    }
  );
  it("ordinary agent receipt still uses their actual ID and only their own receiving scope", async () => {
    await caller(agent).commissionClaims.markAgentPaid({ claimIds: [504] });
    expect(mocks.fn("markCommissionAgentPaid")).toHaveBeenCalledTimes(1);
    expect(mocks.fn("markCommissionAgentPaid")).toHaveBeenCalledWith(
      [504],
      88,
      [88]
    );
  });
  it("ordinary agent receipt cannot reach linked Max's claim", async () => {
    f.claims()[0].status = "awaiting_payment";
    await expect(
      caller(agent).commissionClaims.markAgentPaid({ claimIds: [501] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    noWrites();
  });
  it("admin VAT API is not remapped or forced into own-agent scope", async () => {
    await caller().commissionClaims.updateVat({ claimId: 503, vatAmount: 12 });
    expect(mocks.fn("updateCommissionVat")).toHaveBeenCalledTimes(1);
    expect(mocks.fn("updateCommissionVat")).toHaveBeenCalledWith(503, 12);
    expect(mocks.identity).not.toHaveBeenCalled();
  });
  it("admin payment processing still receives actual actor 47 and can handle an outsider claim", async () => {
    f.claims()[2].status = "processing";
    await caller().commissionClaims.markPaid({ claimIds: [503] });
    expect(mocks.fn("markCommissionPaid")).toHaveBeenCalledTimes(1);
    expect(mocks.fn("markCommissionPaid")).toHaveBeenCalledWith([503], 47);
    expect(mocks.identity).not.toHaveBeenCalled();
    expect(mocks.fn("createNote")).toHaveBeenCalledWith(
      expect.objectContaining({ authorId: 47, bookingId: 999_001 })
    );
  });
  it("admin reporting remains global rather than remapped to linked owner", async () => {
    const rows = await caller().reports.bookings();
    expect(rows.some(b => b.agentId === 999)).toBe(true);
    expect(mocks.identity).not.toHaveBeenCalled();
    noWrites();
  });
});
