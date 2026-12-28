import { afterEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import {
  buildPtsFileIncomeReport,
  PtsFileIncomeError,
  ptsFileIncomeMonthBounds,
  type PtsFileIncomeReport,
} from "../shared/pts-file-income";
import {
  readPtsFileIncomeReport,
  PTS_CLAIM_EVIDENCE_LIMIT,
  PTS_CLAIM_READ_DEADLINE_MS,
  PTS_CLAIM_NOTE_PREFIX,
  PTS_CLAIM_NOTE_SUFFIX,
  type PtsClaimEvidence,
} from "./pts-file-income";

const rpcState = vi.hoisted(() => ({
  db: null as any,
  getDb: vi.fn(),
  pool: vi.fn(),
}));
// Mock only database acquisition. Calculation, SELECT construction, protected
// procedure, read-only boundary and fresh authority checks remain the real code.
vi.mock("./db", () => ({
  getDb: rpcState.getDb,
  getRawDbPool: rpcState.pool,
}));
import { router } from "./_core/trpc";
import { managementHqPortalProcedures } from "./management-hq-portal-router";

const zero = { eligibleFileCount: 0, grossMinor: 0, netMinor: 0 };
const unknown = { eligibleFileCount: null, grossMinor: null, netMinor: null };
const start = "2026-12-01T00:00:00.000Z";
const end = "2026-12-31T23:59:59.999Z";
const next = "2027-01-01T00:00:00.000Z";
const actor = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
const app = router({ managementHq: router(managementHqPortalProcedures) });
const caller = (user: any = actor) =>
  app.createCaller({ user, req: {}, res: {} } as any).managementHq;
const pure = (
  counts: (number | null)[],
  at = end,
  year = 2026
): PtsFileIncomeReport =>
  buildPtsFileIncomeReport({ year, counts }, new Date(at));
const event = (
  bookingId: number,
  createdAt: string,
  id = bookingId
): PtsClaimEvidence => ({ id, bookingId, createdAt });
const read = (items: PtsClaimEvidence[], at = end, year = 2026) =>
  readPtsFileIncomeReport(
    { year },
    {
      db: null,
      guard: async () => {},
      reader: async () => items,
      now: () => new Date(at),
    }
  );
const expectBeforeDecember = (report: PtsFileIncomeReport) => {
  expect(report.months).toHaveLength(12);
  for (const month of report.months.slice(0, 11))
    expect(month).toMatchObject({
      status: "before_start",
      ...zero,
      yearToDate: zero,
    });
};
const expectAggregateOnly = (report: PtsFileIncomeReport) => {
  expect(Object.keys(report).sort()).toEqual([
    "asOf",
    "effectiveFrom",
    "grossRateMinor",
    "months",
    "netRateMinor",
    "source",
    "year",
  ]);
  for (const month of report.months) {
    expect(Object.keys(month).sort()).toEqual([
      "eligibleFileCount",
      "grossMinor",
      "invoiceMonth",
      "invoiceYear",
      "month",
      "netMinor",
      "status",
      "yearToDate",
    ]);
    expect(Object.keys(month.yearToDate).sort()).toEqual([
      "eligibleFileCount",
      "grossMinor",
      "netMinor",
    ]);
  }
  expect(JSON.stringify(report)).not.toMatch(
    /bookingId|createdAt|authorId|content|paidAt|cashReceived|invoiceIssued|"id":|private/
  );
};

type SyntheticNote = PtsClaimEvidence & { content: string; authorId: number };
const note = (
  bookingId: number,
  at: string,
  id = bookingId
): SyntheticNote => ({
  ...event(bookingId, at, id),
  content: `${PTS_CLAIM_NOTE_PREFIX}private staff${PTS_CLAIM_NOTE_SUFFIX}`,
  authorId: 999,
});
/** Real Drizzle MySqlDialect SELECT and driver decoding, with a SELECT-only
 * synthetic client. Grouping simulates the database's MIN across ALL history;
 * it does not prefilter dates or reproduce authority/reporting business rules. */
function selectFixture(
  source: SyntheticNote[],
  fresh: () => any = () => actor,
  afterNotes: () => void = () => {}
) {
  const query = vi.fn(async (compiled: { sql: string }, params: unknown[]) => {
    const text = compiled.sql;
    expect(text).toMatch(/^select /i);
    expect(text).not.toMatch(
      /\b(insert|update|delete|replace|alter|create|drop)\b/i
    );
    if (text.includes("from `users`")) {
      const row = fresh();
      expect(params).toEqual([47, 2]);
      if (!row) return [[], []];
      // Preserve the real user-column projection/boolean decoder, including bot email.
      const values = [row.id, row.role, row.isActive ? 1 : 0, row.portalStatus];
      if (text.includes("`email`")) values.push(row.email);
      return [[values], []];
    }
    expect(text).toMatch(
      /from `notes` where BINARY `notes`\.`content` LIKE \? ESCAPE '=' group by `notes`\.`bookingId` order by `notes`\.`bookingId` limit \?/
    );
    expect(text).toMatch(/min\(`id`\)/i);
    expect(text).toMatch(/min\(`createdAt`\)/i);
    expect(text).not.toMatch(
      /paidAt|commissionClaims|claimedAt|remittance|2026|2027|\bstatus\b/
    );
    expect(params).toEqual([
      `${PTS_CLAIM_NOTE_PREFIX}%${PTS_CLAIM_NOTE_SUFFIX}`,
      PTS_CLAIM_EVIDENCE_LIMIT + 1,
    ]);
    const grouped = new Map<number, { id: number; at: number }>();
    for (const item of source) {
      if (
        !item.content.startsWith(PTS_CLAIM_NOTE_PREFIX) ||
        !item.content.endsWith(PTS_CLAIM_NOTE_SUFFIX)
      )
        continue;
      const at = new Date(item.createdAt).getTime();
      const old = grouped.get(item.bookingId);
      grouped.set(item.bookingId, {
        id: Math.min(old?.id ?? Infinity, item.id),
        at: Math.min(old?.at ?? Infinity, at),
      });
    }
    const rows = Array.from(grouped.entries())
      .sort(([a], [b]) => a - b)
      .slice(0, PTS_CLAIM_EVIDENCE_LIMIT + 1)
      .map(([bookingId, item]) => [
        bookingId,
        item.id,
        new Date(item.at).toISOString().replace("T", " ").replace("Z", ""),
      ]);
    afterNotes();
    return [rows, []];
  });
  const db = drizzle({ client: { query } as any });
  return { db, query };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  rpcState.db = null;
});

describe("December 2026 approved PTS reporting contract", () => {
  it("keeps every earlier year before_start and gives December 2026 typed date metadata", () => {
    const result = pure(Array(12).fill(999), end, 2025);
    for (const month of result.months)
      expect(month).toMatchObject({
        status: "before_start",
        ...zero,
        yearToDate: zero,
      });
    expect(result.effectiveFrom).toBe("2026-12-01");
  });
  it("ignores January-November counts and earns only December with exact per-file totals and YTD", () => {
    const result = pure([
      ...Array(11).fill("irrelevant malformed pre-start"),
      3,
    ] as never);
    expectBeforeDecember(result);
    expect(result).toMatchObject({
      effectiveFrom: "2026-12-01",
      source: "portal_confirmed_pts_claims",
      grossRateMinor: 500,
      netRateMinor: 417,
    });
    expect(result.months[11]).toMatchObject({
      status: "available",
      eligibleFileCount: 3,
      grossMinor: 1500,
      netMinor: 1251,
      yearToDate: { eligibleFileCount: 3, grossMinor: 1500, netMinor: 1251 },
    });
    expectAggregateOnly(result);
  });
  it("keeps December not_started before its start, never a pre-start zero", () => {
    const result = pure(Array(12).fill(999), "2026-11-30T23:59:59.999Z");
    expectBeforeDecember(result);
    expect(result.months[11]).toMatchObject({
      status: "not_started",
      ...unknown,
      yearToDate: unknown,
    });
  });
  it("keeps failed December unknown while January-November remain before_start zeros", () => {
    const result = pure(Array(12).fill(null), start);
    expectBeforeDecember(result);
    expect(result.months[11]).toMatchObject({
      status: "unavailable",
      ...unknown,
      yearToDate: unknown,
    });
  });
  it("preserves December count caps and rejects invalid elapsed December counts", () => {
    expect(
      pure([...Array(11).fill(0), 1_000_000]).months[11].yearToDate
    ).toEqual({
      eligibleFileCount: 1_000_000,
      grossMinor: 500_000_000,
      netMinor: 417_000_000,
    });
    for (const count of [-1, 1.5, 1_000_001, NaN, Infinity, "1", undefined])
      expect(() => pure([...Array(11).fill(0), count] as never)).toThrow(
        "INPUT_INVALID"
      );
  });
  it("invoices December 2026 in December only, retaining later following-month and year rollover", () => {
    expect(pure(Array(12).fill(1)).months[11]).toMatchObject({
      invoiceYear: 2026,
      invoiceMonth: 12,
    });
    const later = pure(Array(12).fill(1), "2027-12-31T23:59:59.999Z", 2027);
    expect(later.months[0]).toMatchObject({
      invoiceYear: 2027,
      invoiceMonth: 2,
    });
    expect(later.months[10]).toMatchObject({
      invoiceYear: 2027,
      invoiceMonth: 12,
    });
    expect(later.months[11]).toMatchObject({
      invoiceYear: 2028,
      invoiceMonth: 1,
    });
    expect(
      pure(Array(12).fill(1), "2028-12-31T23:59:59.999Z", 2028).months[11]
    ).toMatchObject({ invoiceYear: 2029, invoiceMonth: 1 });
  });
  it("retains half-open London December and January boundaries", () => {
    const december = ptsFileIncomeMonthBounds(2026, 12);
    expect(december.start.toISOString()).toBe(start);
    expect(december.end.toISOString()).toBe(next);
    expect(ptsFileIncomeMonthBounds(2027, 1).start.toISOString()).toBe(next);
  });
});

describe("December source boundaries, lifetime deduplication and safe unknowns", () => {
  const boundaries = [
    event(1, "2026-11-30T23:59:59.999Z"),
    event(2, start),
    event(3, end),
    event(4, next),
  ];
  it.each([
    ["2026-11-30T23:59:59.999Z", "not_started", null],
    [start, "available", 1],
    [end, "available", 2],
    [next, "available", 2],
  ] as const)(
    "observes the exact November/December/January boundary at %s",
    async (at, status, count) => {
      const result = await read(boundaries, at);
      expectBeforeDecember(result);
      expect(result.months[11]).toMatchObject({
        status,
        eligibleFileCount: count,
        grossMinor: count === null ? null : count * 500,
        netMinor: count === null ? null : count * 417,
        yearToDate: {
          eligibleFileCount: count,
          grossMinor: count === null ? null : count * 500,
          netMinor: count === null ? null : count * 417,
        },
      });
    }
  );
  it("January 2027 does not include December confirmations or the last December millisecond", async () => {
    const result = await read(boundaries, next, 2027);
    expect(result.months[0]).toMatchObject({
      status: "available",
      eligibleFileCount: 1,
      grossMinor: 500,
      netMinor: 417,
      yearToDate: { eligibleFileCount: 1, grossMinor: 500, netMinor: 417 },
      invoiceYear: 2027,
      invoiceMonth: 2,
    });
  });
  it("December MTD includes exactly asOf and ignores evidence even one millisecond later", async () => {
    const at = "2026-12-28T12:00:00.000Z";
    const result = await read(
      [
        event(1, start),
        event(2, at),
        event(3, "2026-12-28T12:00:00.001Z"),
        event(4, end),
        event(5, next),
      ],
      at
    );
    expect(result.asOf).toBe(at);
    expect(result.months[11]).toMatchObject({
      eligibleFileCount: 2,
      grossMinor: 1000,
      netMinor: 834,
      yearToDate: { eligibleFileCount: 2, grossMinor: 1000, netMinor: 834 },
    });
  });
  it("deduplicates unsorted all-history evidence before cutoff, so November repeats never earn and December repeats never earn in January", async () => {
    const items = [
      event(1, "2026-12-10T00:00:00.000Z", 11),
      event(2, "2027-01-10T00:00:00.000Z", 12),
      event(1, "2026-11-30T23:59:59.999Z", 13),
      event(2, start, 14),
      event(2, end, 15),
      event(3, "2027-01-01T00:00:00.000Z", 16),
    ];
    const december = await read(items, "2027-01-31T23:59:59.999Z");
    expect(december.months[11]).toMatchObject({
      eligibleFileCount: 1,
      netMinor: 417,
    });
    const january = await read(items, "2027-01-31T23:59:59.999Z", 2027);
    expect(january.months[0]).toMatchObject({
      eligibleFileCount: 1,
      netMinor: 417,
    });
  });
  it("executes the real all-history canonical SELECT and exposes no private fields or writes", async () => {
    const source = [
      note(1, "2026-12-10T00:00:00.000Z", 11),
      note(1, "2026-11-30T23:59:59.999Z", 12),
      note(2, "2027-01-10T00:00:00.000Z", 13),
      note(2, start, 14),
      note(2, end, 15),
      note(3, next, 16),
      { ...note(4, start, 17), content: "manual Commission processed in PTS" },
      {
        ...note(5, start, 18),
        content: `${PTS_CLAIM_NOTE_PREFIX}private${PTS_CLAIM_NOTE_SUFFIX} extra`,
      },
      {
        ...note(6, start, 19),
        content: `[system] Commission processed in PTS by private${PTS_CLAIM_NOTE_SUFFIX}`,
      },
    ];
    const fixture = selectFixture(source);
    const guard = vi.fn(async () => {});
    const december = await readPtsFileIncomeReport(
      { year: 2026 },
      {
        db: fixture.db,
        guard,
        now: () => new Date(end),
      }
    );
    expect(december.months[11]).toMatchObject({
      eligibleFileCount: 1,
      grossMinor: 500,
      netMinor: 417,
    });
    const january = await readPtsFileIncomeReport(
      { year: 2027 },
      {
        db: fixture.db,
        guard,
        now: () => new Date("2027-01-31T23:59:59.999Z"),
      }
    );
    expect(january.months[0]).toMatchObject({
      eligibleFileCount: 1,
      netMinor: 417,
    });
    expect(fixture.query).toHaveBeenCalledTimes(2);
    expect(guard).toHaveBeenCalledTimes(4);
    expectAggregateOnly(december);
    expectAggregateOnly(january);
  });
  it("successful empty December SELECT is available zero rather than unknown", async () => {
    const fixture = selectFixture([]);
    const result = await readPtsFileIncomeReport(
      { year: 2026 },
      {
        db: fixture.db,
        guard: async () => {},
        now: () => new Date(start),
      }
    );
    expectBeforeDecember(result);
    expect(result.months[11]).toMatchObject({
      status: "available",
      ...zero,
      yearToDate: zero,
    });
    expect(fixture.query).toHaveBeenCalledOnce();
  });
  it.each(["failure", "duplicate ID", "over limit"])(
    "keeps December unknown on %s, not a partial zero",
    async reason => {
      const guard = vi.fn(async () => {});
      const result = await readPtsFileIncomeReport(
        { year: 2026 },
        {
          db: null,
          guard,
          now: () => new Date(end),
          reader: async () => {
            if (reason === "failure") throw Error("private database failure");
            if (reason === "duplicate ID")
              return [event(1, start), event(2, end, 1)];
            return Array.from(
              { length: PTS_CLAIM_EVIDENCE_LIMIT + 1 },
              (_, i) => event(i + 1, start)
            );
          },
        }
      );
      expectBeforeDecember(result);
      expect(result.months[11]).toMatchObject({
        status: "unavailable",
        ...unknown,
        yearToDate: unknown,
      });
      expect(guard).toHaveBeenCalledTimes(2);
      expectAggregateOnly(result);
    }
  );
  it.each([false, true])(
    "revocation during December read still rejects (source failure=%s)",
    async failure => {
      let allowed = true;
      await expect(
        readPtsFileIncomeReport(
          { year: 2026 },
          {
            db: null,
            now: () => new Date(end),
            guard: async () => {
              if (!allowed) throw Error("private revoked");
            },
            reader: async () => {
              allowed = false;
              if (failure) throw Error("private source failed");
              return [event(1, start)];
            },
          }
        )
      ).rejects.toEqual(new PtsFileIncomeError("AUTH_DENIED"));
    }
  );
  it("preserves the exact eight-second deadline and ignores late December evidence", async () => {
    vi.useFakeTimers();
    let resolve!: (items: PtsClaimEvidence[]) => void;
    const reader = vi.fn(
      () =>
        new Promise<PtsClaimEvidence[]>(r => {
          resolve = r;
        })
    );
    const pending = readPtsFileIncomeReport(
      { year: 2026 },
      {
        db: null,
        guard: async () => {},
        reader,
        now: () => new Date(end),
      }
    );
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(PTS_CLAIM_READ_DEADLINE_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    const snapshot = structuredClone(result);
    expect(result.months[11]).toMatchObject({
      status: "unavailable",
      ...unknown,
      yearToDate: unknown,
    });
    resolve([event(1, start)]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(result).toEqual(snapshot);
    expect(reader).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("does not infer reversals or cash from current cancelled/payment status", async () => {
    const result = await read([
      {
        ...event(1, start),
        status: "cancelled",
        paidAt: next,
      } as PtsClaimEvidence,
    ]);
    expect(result.months[11]).toMatchObject({
      eligibleFileCount: 1,
      grossMinor: 500,
      netMinor: 417,
    });
    expectAggregateOnly(result);
  });
});

describe("December real protected management HQ RPC", () => {
  function setup(
    source: SyntheticNote[],
    fresh: () => any = () => actor,
    afterNotes: () => void = () => {}
  ) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(end));
    const fixture = selectFixture(source, fresh, afterNotes);
    rpcState.db = fixture.db;
    rpcState.getDb.mockImplementation(async () => rpcState.db);
    return fixture;
  }
  it("returns real December income through the existing router, without pool or business writes", async () => {
    const fixture = setup([note(1, start), note(2, end)]);
    const result = await caller().ptsFileIncome({ year: 2026 });
    expect(Object.keys(result).sort()).toEqual(["actorId", "report"]);
    expect(result.actorId).toBe(47);
    expect(result.report).toMatchObject({
      effectiveFrom: "2026-12-01",
      asOf: end,
    });
    expectBeforeDecember(result.report);
    expect(result.report.months[11]).toMatchObject({
      status: "available",
      eligibleFileCount: 2,
      grossMinor: 1000,
      netMinor: 834,
      invoiceYear: 2026,
      invoiceMonth: 12,
      yearToDate: { eligibleFileCount: 2, grossMinor: 1000, netMinor: 834 },
    });
    expectAggregateOnly(result.report);
    expect(
      fixture.query.mock.calls.filter(([q]) => q.sql.includes("from `notes`"))
    ).toHaveLength(1);
    expect(
      fixture.query.mock.calls.filter(([q]) => q.sql.includes("from `users`"))
    ).toHaveLength(6);
    expect(rpcState.pool).not.toHaveBeenCalled();
  });
  it("retains genuine reviewed read-only bot access to December aggregate only", async () => {
    const bot = {
      ...actor,
      email: "1t0pbsh3@mail.grokbot.com",
      portalStatus: "onboarding",
      readOnly: true,
    };
    setup([note(1, start)], () => bot);
    const result = await caller(bot).ptsFileIncome({ year: 2026 });
    expect(result.report.months[11]).toMatchObject({
      eligibleFileCount: 1,
      netMinor: 417,
      invoiceYear: 2026,
      invoiceMonth: 12,
    });
    expectAggregateOnly(result.report);
    expect(rpcState.pool).not.toHaveBeenCalled();
  });
  it("uses the real fresh authority guard to withhold December figures after revocation", async () => {
    let allowed = true;
    setup(
      [note(1, start)],
      () => ({ ...actor, isActive: allowed }),
      () => {
        allowed = false;
      }
    );
    await expect(caller().ptsFileIncome({ year: 2026 })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Active Super Admin access required.",
    });
    expect(rpcState.pool).not.toHaveBeenCalled();
  });
  it("denies anonymous December RPC before any database acquisition", async () => {
    const fixture = setup([note(1, start)]);
    await expect(
      caller(null).ptsFileIncome({ year: 2026 })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(rpcState.getDb).not.toHaveBeenCalled();
    expect(fixture.query).not.toHaveBeenCalled();
  });
  it("retains strict RPC input and does not accept manual December count fields", async () => {
    const fixture = setup([note(1, start)]);
    await expect(
      caller().ptsFileIncome({ year: 2026, eligibleFileCount: 99 } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      fixture.query.mock.calls.filter(([q]) => q.sql.includes("from `notes`"))
    ).toHaveLength(0);
    expect(rpcState.pool).not.toHaveBeenCalled();
  });
});
