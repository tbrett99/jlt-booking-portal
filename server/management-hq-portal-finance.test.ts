import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { readHqGoCardlessWindows } from "./management-hq-gocardless-windows";

vi.mock("./management-hq-gocardless-windows", () => ({
  readHqGoCardlessWindows: vi.fn(),
}));
const provider = vi.mocked(readHqGoCardlessWindows);
beforeEach(() => {
  provider.mockReset();
  provider.mockResolvedValue({ payments: [], unavailableRanges: [] });
});
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { FINANCIALS_EVENT_LIMIT } from "../shared/financials-income";
import { createHqPortalFinanceResult } from "../shared/management-hq-portal-finance";
import {
  aggregateRecordedFinance,
  readRecordedFinanceEvidence,
} from "./recorded-finance-summary";
import {
  readHqPortalFinance,
  type HqPortalFinancePayment,
  type HqPortalFinanceCommission,
} from "./management-hq-portal-finance";

const AS_OF = new Date("2026-12-04T16:00:00.000Z");
const payment = (
  paymentId = "PM-A",
  amount: number | null = 3999,
  currency: string | null = "GBP",
  occurredAt = "2026-12-02T12:00:00.000Z"
): HqPortalFinancePayment => ({ paymentId, amount, currency, occurredAt });
const commission = (
  jlt20: string | number | null = "50.25",
  currency: string | null = "GBP",
  createdAt = "2026-12-02T12:00:00.000Z"
): HqPortalFinanceCommission => ({ jlt20, currency, createdAt });
function fixture(
  payments: HqPortalFinancePayment[] = [],
  commissions: HqPortalFinanceCommission[] = [],
  now = AS_OF
) {
  const readers = {
    payments: vi.fn(async () => payments),
    commissions: vi.fn(async () => commissions),
  };
  const guard = vi.fn(async () => {});
  const options = { db: null, guard, now: () => now, readers };
  return {
    readers,
    guard,
    options,
    read: (year = 2026) => readHqPortalFinance({ year }, options),
  };
}
function database(
  commissions: HqPortalFinanceCommission[] = [],
  transactional = true,
  payments: HqPortalFinancePayment[] = []
) {
  const seen: any[] = [];
  const db: any = {
    select: vi.fn((projection: any) => {
      const record: any = { projection: Object.keys(projection) };
      seen.push(record);
      const query: any = {
        from: vi.fn((table: any) => {
          record.table = getTableName(table);
          return query;
        }),
        innerJoin: vi.fn((table: any, condition: any) => {
          record.join = getTableName(table);
          record.joinCondition = condition;
          return query;
        }),
        where: vi.fn((condition: any) => {
          record.condition = condition;
          return query;
        }),
        limit: vi.fn(async (limit: number) => {
          record.limit = limit;
          return record.table === "gc_payment_events" ? payments : commissions;
        }),
      };
      return query;
    }),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    execute: vi.fn(),
  };
  if (transactional) db.transaction = vi.fn(async (fn: any) => fn(db));
  return { db, seen };
}

describe("HQ Portal finance London period contract", () => {
  it("returns exactly 12 ordered months with exclusive MTD cutoff and no implicit closed-month comparisons", () => {
    const result = createHqPortalFinanceResult({ year: 2026 }, AS_OF);
    expect(result).toMatchObject({
      year: 2026,
      asOf: AS_OF.toISOString(),
      timezone: "Europe/London",
      coverage: "recorded_evidence_only",
    });
    expect(result.months.map(m => m.month)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    expect(result.months[10]).toMatchObject({
      period: "complete",
      comparisons: null,
      to: "2026-12-01T00:00:00.000Z",
    });
    expect(result.months[11]).toMatchObject({
      period: "month_to_date",
      from: "2026-12-01T00:00:00.000Z",
      to: AS_OF.toISOString(),
    });
    expect(result.months[11].comparisons).toMatchObject({
      previousMonth: {
        basis: "matched_elapsed_time",
        from: "2026-11-01T00:00:00.000Z",
        to: "2026-11-04T16:00:00.000Z",
      },
      previousYear: {
        basis: "matched_elapsed_time",
        from: "2025-12-01T00:00:00.000Z",
        to: "2025-12-04T16:00:00.000Z",
      },
    });
  });
  it("uses BST month starts, not midnight UTC, and exact elapsed comparison windows", () => {
    const result = createHqPortalFinanceResult(
      { year: 2026 },
      new Date("2026-10-26T12:00:00.000Z")
    );
    expect(result.months[9].from).toBe("2026-09-30T23:00:00.000Z");
    expect(result.months[9].comparisons?.previousMonth).toMatchObject({
      from: "2026-08-31T23:00:00.000Z",
      to: "2026-09-26T12:00:00.000Z",
    });
    for (const prior of Object.values(result.months[9].comparisons!)) {
      expect(Date.parse(prior.to!) - Date.parse(prior.from)).toBe(
        Date.parse(result.months[9].to!) - Date.parse(result.months[9].from)
      );
    }
  });
  it("withholds a prior month too short for the MTD window rather than comparing to its whole month", () => {
    const march = createHqPortalFinanceResult(
      { year: 2026 },
      new Date("2026-03-31T12:00:00.000Z")
    ).months[2];
    expect(march.comparisons?.previousMonth).toMatchObject({
      status: "unavailable",
      reason: "unmatched_elapsed_window",
      to: null,
      gcGrossMinor: null,
    });
    expect(march.comparisons?.previousYear.to).not.toBeNull();
    const leap = createHqPortalFinanceResult(
      { year: 2028 },
      new Date("2028-02-29T12:00:00.000Z")
    ).months[1];
    expect(leap.comparisons?.previousYear.reason).toBe(
      "unmatched_elapsed_window"
    );
  });
  it("recognizes the London current month when UTC is still in the preceding month", () => {
    const result = createHqPortalFinanceResult(
      { year: 2026 },
      new Date("2026-06-30T23:30:00.000Z")
    );
    expect(result.months[5].period).toBe("complete");
    expect(result.months[6]).toMatchObject({
      period: "month_to_date",
      from: "2026-06-30T23:00:00.000Z",
      to: "2026-06-30T23:30:00.000Z",
    });
  });
  it("never makes a future month available or gives it a zero, including the exact opening instant", async () => {
    const f = fixture([], [], new Date("2026-06-30T23:00:00.000Z"));
    const result = await f.read();
    expect(result.months[5].gcReason).toBe("no_recorded_payments");
    expect(result.months[5].commissionStatus).toBe("available");
    expect(result.months[6]).toMatchObject({
      status: "not_started",
      period: "not_started",
      to: null,
      gcGrossMinor: null,
      paymentCount: null,
      comparisons: null,
    });
    expect(result.months.slice(6).every(m => m.status === "not_started")).toBe(
      true
    );
  });
  it("does no data reads for wholly future years and fetches only the selected range for past years", async () => {
    const future = fixture();
    expect(
      (await future.read(2027)).months.every(m => m.status === "not_started")
    ).toBe(true);
    expect(future.readers.payments).not.toHaveBeenCalled();
    expect(future.guard).toHaveBeenCalledTimes(2);
    const past = fixture();
    const result = await past.read(2024);
    expect(
      result.months.every(
        m => m.period === "complete" && m.comparisons === null
      )
    ).toBe(true);
    expect(past.readers.payments.mock.calls[0][0]).toEqual([
      {
        from: new Date("2024-01-01T00:00:00Z"),
        to: new Date("2025-01-01T00:00:00Z"),
      },
    ]);
  });
  it.each([1999, 2101, 2026.5, NaN])(
    "rejects invalid year %s without data reads",
    async year => {
      const f = fixture();
      await expect(f.read(year)).rejects.toThrow();
      expect(f.readers.payments).not.toHaveBeenCalled();
    }
  );
});

describe("HQ Portal finance exact recorded evidence", () => {
  it("preserves pence, signed commission and per-payment VAT without combining the two series", async () => {
    const f = fixture(
      [payment(), payment("PM-B", 3), payment("PM-B", 3), payment("PM-C", 3)],
      [commission(), commission("-0.01")]
    );
    const result = await f.read();
    expect(result.months[11]).toMatchObject({
      status: "available",
      reason: null,
      gcGrossMinor: 4005,
      gcVatMinor: 669,
      gcExVatMinor: 3336,
      commissionMinor: 5024,
      paymentCount: 3,
    });
    expect(JSON.stringify(result)).not.toMatch(/grossIncomeMinor|PM-A|3999/);
    expect(result.months[0]).toMatchObject({
      status: "unavailable",
      gcStatus: "unavailable",
      gcReason: "no_recorded_payments",
      gcGrossMinor: null,
      commissionStatus: "available",
      commissionMinor: 0,
      paymentCount: null,
      excludedNonGbpPaymentCount: 0,
    });
  });
  it("fills absent immutable fields from copies and deduplicates before rounding VAT", async () => {
    const result = await fixture([
      payment("PM-A", null, null),
      payment("PM-A", 3),
      payment("PM-A", null, "GBP"),
    ]).read();
    expect(result.months[11]).toMatchObject({
      status: "available",
      gcGrossMinor: 3,
      gcVatMinor: 1,
      gcExVatMinor: 2,
      paymentCount: 1,
    });
  });
  it.each([
    [payment("", 10), "missing_payment_evidence"],
    [payment(" PM-A", 10), "missing_payment_evidence"],
    [payment("PM-A", null), "missing_payment_evidence"],
    [payment("PM-A", 10, null), "missing_payment_evidence"],
    [payment("PM-A", -1), "missing_payment_evidence"],
    [payment("PM-A", 1.5), "missing_payment_evidence"],
    [payment("PM-A", 10, "gbp"), "missing_payment_evidence"],
  ])("withholds unknown payment evidence %#", async (bad, reason) => {
    const result = await fixture([bad as HqPortalFinancePayment]).read();
    expect(result.months[11]).toMatchObject({
      status: "unavailable",
      reason,
      gcGrossMinor: null,
      commissionMinor: 0,
      commissionStatus: "available",
      gcStatus: "unavailable",
      gcReason: reason,
      paymentCount: null,
    });
    expect(result.months[10].gcReason).toBe("no_recorded_payments");
  });
  it.each([
    [payment("PM-A", 1), payment("PM-A", 2)],
    [payment("PM-A", 1, "GBP"), payment("PM-A", 1, "USD")],
  ])("rejects contradictory immutable fields %#", async (a, b) => {
    expect((await fixture([a, b]).read()).months[11].reason).toBe(
      "conflicting_payment_evidence"
    );
  });
  it("detects duplicate payments across months before allocation, withholding both affected months", async () => {
    const result = await fixture([
      payment(),
      payment("PM-A", 3999, "GBP", "2026-11-02T12:00:00.000Z"),
    ]).read();
    expect(result.months[10]).toMatchObject({
      status: "unavailable",
      reason: "conflicting_payment_dates",
      paymentCount: null,
    });
    expect(result.months[11]).toMatchObject({
      status: "unavailable",
      reason: "conflicting_payment_dates",
    });
    expect(result.months[11].comparisons?.previousMonth.reason).toBe(
      "conflicting_payment_dates"
    );
    expect(result.months[0].gcReason).toBe("no_recorded_payments");
  });
  it("counts unambiguous same-month dates once and withholds cross-year date membership", async () => {
    expect(
      (
        await fixture([
          payment(),
          payment("PM-A", 3999, "GBP", "2026-12-03T12:00:00.000Z"),
        ]).read()
      ).months[11]
    ).toMatchObject({
      gcStatus: "available",
      gcGrossMinor: 3999,
      paymentCount: 1,
    });
    const result = await fixture([
      payment(),
      payment("PM-A", 3999, "GBP", "2025-12-02T12:00:00.000Z"),
    ]).read();
    expect(result.months[11].reason).toBe("conflicting_payment_dates");
    expect(result.months[11].comparisons?.previousYear.reason).toBe(
      "conflicting_payment_dates"
    );
  });
  it.each([
    commission(null),
    commission("1.001"),
    commission("1e2"),
    commission(" 1.00"),
  ])("withholds invalid saved GBP share evidence %#", async bad => {
    const result = await fixture([payment()], [bad]).read();
    expect(result.months[11]).toMatchObject({
      status: "unavailable",
      gcStatus: "available",
      gcReason: null,
      gcGrossMinor: 3999,
      commissionStatus: "unavailable",
      commissionReason: "invalid_commission",
      commissionMinor: null,
      paymentCount: 1,
    });
  });
  it("allocates timestamp evidence at London month boundaries and DST changes", async () => {
    const result = await fixture(
      [
        payment("PM-MARCH", 100, "GBP", "2026-03-31T22:59:59.000Z"),
        payment("PM-APRIL", 200, "GBP", "2026-03-31T23:00:00.000Z"),
        payment("PM-FOLD-A", 300, "GBP", "2026-10-25T00:30:00.000Z"),
        payment("PM-FOLD-B", 400, "GBP", "2026-10-25T01:30:00.000Z"),
      ],
      [commission("0.01", "GBP", "2026-03-31T23:00:00.000Z")]
    ).read();
    expect(result.months[2].gcGrossMinor).toBe(100);
    expect(result.months[3]).toMatchObject({
      gcGrossMinor: 200,
      commissionMinor: 1,
    });
    expect(result.months[9]).toMatchObject({
      gcGrossMinor: 700,
      paymentCount: 2,
    });
  });
  it("includes only equally elapsed comparison evidence, not the whole prior month", async () => {
    const result = await fixture([
      payment("PM-PREV-IN", 100, "GBP", "2026-11-02T12:00:00.000Z"),
      payment("PM-PREV-OUT", 200, "GBP", "2026-11-20T12:00:00.000Z"),
      payment("PM-YEAR-IN", 300, "GBP", "2025-12-04T15:59:59.000Z"),
    ]).read();
    expect(result.months[10].gcGrossMinor).toBe(300);
    expect(result.months[11].comparisons?.previousMonth.gcGrossMinor).toBe(100);
    expect(result.months[11].comparisons?.previousYear.gcGrossMinor).toBe(300);
  });
  it("treats matched comparison cutoffs as exclusive for both series", async () => {
    const cutoff = "2026-11-04T16:00:00.000Z";
    const result = await fixture(
      [payment("PM-AT-CUTOFF", 300, "GBP", cutoff)],
      [commission("1.00", "GBP", cutoff)]
    ).read();
    expect(result.months[10]).toMatchObject({
      gcGrossMinor: 300,
      commissionMinor: 100,
      paymentCount: 1,
    });
    expect(result.months[11].comparisons?.previousMonth).toMatchObject({
      status: "unavailable",
      gcStatus: "unavailable",
      gcReason: "no_recorded_payments",
      gcGrossMinor: null,
      commissionStatus: "available",
      commissionMinor: 0,
      paymentCount: null,
      excludedNonGbpPaymentCount: 0,
    });
  });
  it("withholds invalid or out-of-range remittance batch dates rather than silently dropping them", async () => {
    const bad = commission();
    bad.createdAt = new Date("invalid");
    for (const line of [
      bad,
      commission("1.00", "GBP", "2027-01-01T00:00:00.000Z"),
    ]) {
      expect((await fixture([], [line]).read()).months[11]).toMatchObject({
        status: "unavailable",
        commissionReason: "invalid_date_evidence",
        commissionMinor: null,
      });
    }
  });
  it("accepts exactly the source bound, including duplicate copies without double counting", async () => {
    const result = await fixture(
      Array.from({ length: FINANCIALS_EVENT_LIMIT }, () => payment("PM-ONE", 3))
    ).read();
    expect(result.months[11]).toMatchObject({
      status: "available",
      gcGrossMinor: 3,
      gcVatMinor: 1,
      paymentCount: 1,
    });
  });
  it.each([
    "2026-02-30T12:00:00.000Z",
    "2026-12-02 12:00:00",
    "2026-12-02T12:00:00+00:00",
    "invalid",
    "2026-12-04T16:00:00.000Z",
    "2026-12-05T12:00:00.000Z",
  ])(
    "fails closed for malformed, ambiguous or outside-cutoff date %s",
    async occurredAt => {
      const result = await fixture([
        payment("PM-BAD", 100, "GBP", occurredAt),
      ]).read();
      expect(result.months[11]).toMatchObject({
        status: "unavailable",
        reason: "invalid_date_evidence",
      });
    }
  );
  it("accepts Date objects and canonical second-resolution UTC timestamps", async () => {
    const p = payment();
    p.occurredAt = new Date(p.occurredAt);
    expect(
      (
        await fixture([
          p,
          payment("PM-B", 100, "GBP", "2026-12-02T13:00:00Z"),
        ]).read()
      ).months[11].paymentCount
    ).toBe(2);
  });
  it("bounds both source evidence sets independently and never turns truncation into a total", async () => {
    const payments = Array.from(
      { length: FINANCIALS_EVENT_LIMIT + 1 },
      (_, i) => payment(`PM-${i}`)
    );
    const commissions = Array.from({ length: FINANCIALS_EVENT_LIMIT + 1 }, () =>
      commission()
    );
    const gcLimited = await fixture(payments, [commission()]).read();
    expect(gcLimited.months[11]).toMatchObject({
      status: "unavailable",
      gcStatus: "unavailable",
      gcReason: "too_many_events",
      paymentCount: null,
      commissionStatus: "available",
      commissionMinor: 5025,
    });
    const commissionLimited = await fixture([payment()], commissions).read();
    expect(commissionLimited.months[11]).toMatchObject({
      status: "unavailable",
      commissionStatus: "unavailable",
      commissionReason: "too_many_events",
      commissionMinor: null,
      gcStatus: "available",
      gcGrossMinor: 3999,
      paymentCount: 1,
    });
    expect(gcLimited.months[0].gcReason).toBe("too_many_events");
    expect(commissionLimited.months[0].commissionReason).toBe(
      "too_many_events"
    );
  });
  it("withholds arithmetic overflow without mutating source evidence", async () => {
    const payments = [
      payment("PM-A", Number.MAX_SAFE_INTEGER),
      payment("PM-B", Number.MAX_SAFE_INTEGER),
    ];
    const before = JSON.stringify(payments);
    const result = await fixture(payments).read();
    expect(result.months[11]).toMatchObject({
      status: "unavailable",
      reason: "unavailable",
    });
    expect(JSON.stringify(payments)).toBe(before);
  });
});

describe("HQ Portal finance bounded read-only service and guards", () => {
  it("uses two projected bounded local SELECTs and no provider or shared transaction", async () => {
    const { db, seen } = database([commission()], true, [payment()]);
    const result = await readHqPortalFinance(
      { year: 2026 },
      { db, guard: async () => {}, now: () => AS_OF }
    );
    expect(result).toMatchObject({
      gcSource: "portal_recorded_payments",
      coverage: "recorded_evidence_only",
      gcCoverage: "recorded_history_unverified",
    });
    expect(result.months[11]).toMatchObject({
      status: "available",
      gcStatus: "available",
      commissionStatus: "available",
      gcGrossMinor: 3999,
      commissionMinor: 5025,
      excludedNonGbpPaymentCount: 0,
    });
    expect(provider).not.toHaveBeenCalled();
    expect(db.select).toHaveBeenCalledTimes(2);
    expect(db.transaction).not.toHaveBeenCalled();
    const gc = seen.find(q => q.table === "gc_payment_events");
    const pts = seen.find(q => q.table === "remittance_lines");
    expect(gc.projection).toEqual([
      "paymentId",
      "amount",
      "currency",
      "occurredAt",
    ]);
    expect(pts.projection).toEqual(["jlt20", "createdAt"]);
    expect(pts.join).toBe("remittance_batches");
    expect(gc.limit).toBe(20001);
    expect(pts.limit).toBe(20001);
    const dialect = new MySqlDialect();
    const gcSql = dialect.sqlToQuery(gc.condition);
    expect(gcSql.params).toContain("payments_paid_out");
    expect(gcSql.sql).toContain("`gc_payment_events`.`eventType` = ?");
    expect(gcSql.sql).toContain("`gc_payment_events`.`occurredAt` >= ?");
    expect(gcSql.sql).toContain("`gc_payment_events`.`occurredAt` < ?");
    const sql = dialect.sqlToQuery(pts.condition);
    expect(sql.params).toEqual([
      "2025-12-01 00:00:00.000",
      "2025-12-04 16:00:00.000",
      "2026-01-01 00:00:00.000",
      "2026-12-04 16:00:00.000",
    ]);
    expect(sql.sql).toContain("`remittance_batches`.`createdAt` >= ?");
    expect(sql.sql).toContain("`remittance_batches`.`createdAt` < ?");
    expect(gcSql.params).toEqual(["payments_paid_out", ...sql.params]);
    for (const method of ["insert", "update", "delete", "execute"])
      expect(db[method]).not.toHaveBeenCalled();
    expect(
      Buffer.byteLength(JSON.stringify(result), "utf8")
    ).toBeLessThanOrEqual(32768);
  });
  it("does not need transactions or add extra local data queries", async () => {
    const { db } = database([], false);
    const result = await readHqPortalFinance(
      { year: 2026 },
      { db, guard: async () => {}, now: () => AS_OF }
    );
    expect(result.months[11]).toMatchObject({
      status: "unavailable",
      gcStatus: "unavailable",
      gcReason: "no_recorded_payments",
      gcGrossMinor: null,
      commissionStatus: "available",
      commissionMinor: 0,
      paymentCount: null,
      excludedNonGbpPaymentCount: 0,
    });
    expect(db.select).toHaveBeenCalledTimes(2);
  });
  it("makes January prior-month and prior-year ranges exact and bounded, without fetching intervening history", async () => {
    const f = fixture([], [], new Date("2026-01-05T12:00:00.000Z"));
    await f.read();
    expect(f.readers.payments.mock.calls[0][0]).toEqual([
      {
        from: new Date("2025-01-01T00:00:00Z"),
        to: new Date("2025-01-05T12:00:00Z"),
      },
      {
        from: new Date("2025-12-01T00:00:00Z"),
        to: new Date("2025-12-05T12:00:00Z"),
      },
      {
        from: new Date("2026-01-01T00:00:00Z"),
        to: new Date("2026-01-05T12:00:00Z"),
      },
    ]);
    expect(f.readers.payments).toHaveBeenCalledTimes(1);
    expect(f.readers.commissions).toHaveBeenCalledTimes(1);
  });
  it("never retries a failed commission SELECT or leaks raw SQL, while preserving recorded payments", async () => {
    const { db } = database([], true, [payment()]);
    const select = db.select.getMockImplementation()!;
    db.select.mockImplementation((projection: any) => {
      if ("jlt20" in projection)
        throw new Error("SQL raw_payload private@example.invalid");
      return select(projection);
    });
    const result = await readHqPortalFinance(
      { year: 2026 },
      { db, guard: async () => {}, now: () => AS_OF }
    );
    expect(result.months[11]).toMatchObject({
      status: "unavailable",
      reason: "unavailable",
      commissionStatus: "unavailable",
      commissionReason: "unavailable",
      commissionMinor: null,
      gcStatus: "available",
      gcReason: null,
      gcGrossMinor: 3999,
      paymentCount: 1,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /SQL|raw_payload|private@example/
    );
    expect(db.select).toHaveBeenCalledTimes(2);
    expect(db.transaction).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
  });
  it("withholds only the failed source and leaves future months not_started", async () => {
    const f = fixture(
      Array.from({ length: 6 }, (_, i) =>
        payment(
          `PM-${i}`,
          100,
          "GBP",
          `2026-${String(i + 1).padStart(2, "0")}-02T12:00:00.000Z`
        )
      ),
      [],
      new Date("2026-06-15T12:00:00Z")
    );
    f.readers.commissions.mockRejectedValue(new Error("private SQL"));
    const result = await f.read();
    expect(
      result.months
        .slice(0, 6)
        .every(
          m =>
            m.status === "unavailable" &&
            m.commissionStatus === "unavailable" &&
            m.gcStatus === "available" &&
            m.gcReason === null &&
            m.paymentCount === 1
        )
    ).toBe(true);
    expect(
      result.months
        .slice(6)
        .every(
          m =>
            m.status === "not_started" &&
            m.gcStatus === "not_started" &&
            m.commissionStatus === "not_started" &&
            m.commissionMinor === null &&
            m.gcGrossMinor === null
        )
    ).toBe(true);
  });
  it("does no read when initial authorization fails", async () => {
    const f = fixture();
    const revoked = new Error("ACCESS_REVOKED");
    f.guard.mockRejectedValue(revoked);
    await expect(f.read()).rejects.toBe(revoked);
    expect(f.readers.payments).not.toHaveBeenCalled();
    expect(f.guard).toHaveBeenCalledTimes(1);
  });
  it("latches post-read authorization failure permanently even if a later guard call would pass", async () => {
    const f = fixture([payment()]);
    const revoked = new Error("ACCESS_REVOKED");
    let deny = false;
    let denialCall = 0;
    f.guard.mockImplementation(async () => {
      if (deny) {
        deny = false; // The underlying authority would pass on a later call.
        denialCall = f.guard.mock.calls.length;
        throw revoked;
      }
    });
    f.readers.payments.mockImplementation(async () => {
      deny = true;
      return [payment()];
    });
    await expect(f.read()).rejects.toBe(revoked);
    expect(denialCall).toBeGreaterThan(1);
    expect(f.guard).toHaveBeenCalledTimes(denialCall);
    expect(f.readers.payments).toHaveBeenCalledTimes(1);
    expect(f.readers.commissions.mock.calls.length).toBeLessThanOrEqual(1);
  });
  it("also protects the final assembled DTO and latches failure there", async () => {
    const f = fixture([payment()]);
    const revoked = new Error("ACCESS_REVOKED");
    let deny = false;
    f.guard.mockImplementation(async () => {
      if (deny) throw revoked;
    });
    const byteLength = Buffer.byteLength;
    const gate = vi
      .spyOn(Buffer, "byteLength")
      .mockImplementation((...args) => {
        const length = byteLength(...args);
        deny = true;
        return length;
      });
    try {
      await expect(f.read()).rejects.toBe(revoked);
    } finally {
      gate.mockRestore();
    }
    expect(f.readers.payments).toHaveBeenCalledTimes(1);
    expect(f.readers.commissions).toHaveBeenCalledTimes(1);
  });
  it("blocks both not-yet-started source reads when a pre-read guard denies", async () => {
    const f = fixture();
    const revoked = new Error("ACCESS_REVOKED");
    f.guard
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(revoked)
      .mockResolvedValue(undefined);
    await expect(f.read()).rejects.toBe(revoked);
    expect(f.readers.payments).not.toHaveBeenCalled();
    expect(f.readers.commissions).not.toHaveBeenCalled();
  });
  it.each(["payments", "commissions"] as const)(
    "checks authorization even after a failed %s await",
    async source => {
      const f = fixture();
      const revoked = new Error("ACCESS_REVOKED");
      let deny = false;
      f.guard.mockImplementation(async () => {
        if (deny) throw revoked;
      });
      f.readers[source].mockImplementation(async () => {
        deny = true;
        throw new Error(
          "private source error must not override authority denial"
        );
      });
      await expect(f.read()).rejects.toBe(revoked);
      expect(f.readers[source]).toHaveBeenCalledTimes(1);
    }
  );
  it("does not reuse evidence across reads or selected years", async () => {
    const f = fixture([payment()]);
    expect((await f.read()).months[11].paymentCount).toBe(1);
    f.readers.payments.mockResolvedValue([]);
    expect((await f.read(2025)).months[11].paymentCount).toBeNull();
    expect((await fixture().read(2025)).months[11].gcReason).toBe(
      "no_recorded_payments"
    );
    expect(f.readers.payments).toHaveBeenCalledTimes(2);
  });
});

describe("HQ Portal finance independent source regressions", () => {
  it("bounds a stalled commission SELECT at eight seconds, preserving recorded money and discarding late rows", async () => {
    vi.useFakeTimers();
    try {
      let resolve: (rows: HqPortalFinanceCommission[]) => void = () => {};
      const pending = new Promise<HqPortalFinanceCommission[]>(done => {
        resolve = done;
      });
      const { db } = database([], true, [payment()]);
      const select = db.select.getMockImplementation()!;
      db.select.mockImplementation((projection: any) => {
        if (!("jlt20" in projection)) return select(projection);
        const query: any = {
          from: () => query,
          innerJoin: () => query,
          where: () => query,
          limit: vi.fn(() => pending),
        };
        return query;
      });
      const guard = vi.fn(async () => {});
      let settled = false;
      const reading = readHqPortalFinance(
        { year: 2026 },
        { db, guard, now: () => AS_OF }
      );
      void reading.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(7_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const result = await reading;
      expect(result.months[11]).toMatchObject({
        status: "unavailable",
        gcStatus: "available",
        gcReason: null,
        gcGrossMinor: 3999,
        paymentCount: 1,
        commissionStatus: "unavailable",
        commissionReason: "unavailable",
        commissionMinor: null,
      });
      const before = JSON.stringify(result);
      resolve([commission()]);
      await vi.advanceTimersByTimeAsync(0);
      expect(JSON.stringify(result)).toBe(before);
      expect(db.select).toHaveBeenCalledTimes(2);
      expect(db.transaction).not.toHaveBeenCalled();
      expect(guard.mock.calls.length).toBeGreaterThanOrEqual(7);
      expect(vi.getTimerCount()).toBe(0);
      expect(provider).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("keeps valid GC money when commission evidence is invalid, and vice versa", async () => {
    const invalidCommission = await fixture(
      [payment()],
      [commission(null)]
    ).read();
    expect(invalidCommission.months[11]).toMatchObject({
      status: "unavailable",
      gcStatus: "available",
      gcReason: null,
      gcGrossMinor: 3999,
      gcVatMinor: 667,
      gcExVatMinor: 3332,
      paymentCount: 1,
      commissionStatus: "unavailable",
      commissionReason: "invalid_commission",
      commissionMinor: null,
    });
    const invalidGc = await fixture(
      [payment("PM-A", null)],
      [commission()]
    ).read();
    expect(invalidGc.months[11]).toMatchObject({
      status: "unavailable",
      gcStatus: "unavailable",
      gcReason: "missing_payment_evidence",
      gcGrossMinor: null,
      gcVatMinor: null,
      gcExVatMinor: null,
      paymentCount: null,
      commissionStatus: "available",
      commissionReason: null,
      commissionMinor: 5025,
    });
    expect(invalidGc.gcSource).toBe("portal_recorded_payments");
    expect(provider).not.toHaveBeenCalled();
  });
  it("keeps commission when the payment reader fails and captures simultaneous failures separately", async () => {
    const f = fixture([], [commission()]);
    f.readers.payments.mockRejectedValue(new Error("private upstream payload"));
    const result = await f.read();
    expect(result.months[11]).toMatchObject({
      status: "unavailable",
      gcStatus: "unavailable",
      gcReason: "unavailable",
      commissionStatus: "available",
      commissionMinor: 5025,
    });
    f.readers.commissions.mockRejectedValue(new Error("private SQL"));
    const both = await f.read();
    expect(both.months[11]).toMatchObject({
      gcReason: "unavailable",
      commissionReason: "unavailable",
      gcGrossMinor: null,
      commissionMinor: null,
    });
    expect(JSON.stringify(both)).not.toMatch(/private|payload|SQL/);
  });
  it("invalid timestamps withhold only their own source, not valid counterpart money or comparisons", async () => {
    const badGc = await fixture(
      [payment("PM-BAD", 100, "GBP", "invalid")],
      [commission(), commission("2.00", "GBP", "2025-12-02T12:00:00.000Z")]
    ).read();
    expect(badGc.months[11]).toMatchObject({
      gcStatus: "unavailable",
      gcReason: "invalid_date_evidence",
      commissionStatus: "available",
      commissionMinor: 5025,
    });
    expect(badGc.months[11].comparisons?.previousYear).toMatchObject({
      gcStatus: "unavailable",
      gcReason: "invalid_date_evidence",
      commissionStatus: "available",
      commissionMinor: 200,
    });
    const badCommission = await fixture(
      [payment(), payment("PM-PRIOR", 300, "GBP", "2025-12-02T12:00:00.000Z")],
      [commission("1.00", "GBP", "2027-01-01T00:00:00.000Z")]
    ).read();
    expect(badCommission.months[11]).toMatchObject({
      gcStatus: "available",
      gcGrossMinor: 3999,
      commissionStatus: "unavailable",
      commissionReason: "invalid_date_evidence",
    });
    expect(badCommission.months[11].comparisons?.previousYear).toMatchObject({
      gcStatus: "available",
      gcGrossMinor: 300,
      commissionStatus: "unavailable",
      commissionReason: "invalid_date_evidence",
    });
  });
  it("isolates monetary failures to the affected comparison window and source", async () => {
    const result = await fixture(
      [payment(), payment("PM-PRIOR", 300, "GBP", "2025-12-02T12:00:00.000Z")],
      [commission(), commission(null, "GBP", "2025-12-02T12:00:00.000Z")]
    ).read();
    expect(result.months[11]).toMatchObject({
      status: "available",
      gcGrossMinor: 3999,
      commissionMinor: 5025,
    });
    expect(result.months[11].comparisons?.previousYear).toMatchObject({
      status: "unavailable",
      gcStatus: "available",
      gcGrossMinor: 300,
      commissionStatus: "unavailable",
      commissionReason: "invalid_commission",
    });
    expect(result.months[11].comparisons?.previousMonth.gcReason).toBe(
      "no_recorded_payments"
    );
  });
  it("keeps sparse recorded history unavailable only where empty, preserving other months and commission", async () => {
    const { db } = database(
      [commission(), commission("1.00", "EUR", "2025-12-02T12:00:00.000Z")],
      true,
      [payment()]
    );
    const result = await readHqPortalFinance(
      { year: 2026 },
      { db, guard: async () => {}, now: () => AS_OF }
    );
    expect(result.months[0]).toMatchObject({
      status: "unavailable",
      gcReason: "no_recorded_payments",
      gcGrossMinor: null,
      commissionStatus: "available",
      commissionMinor: 0,
    });
    expect(result.months[1].gcReason).toBe("no_recorded_payments");
    expect(result.months[11]).toMatchObject({
      status: "available",
      gcGrossMinor: 3999,
      commissionMinor: 5025,
    });
    expect(result.months[11].comparisons?.previousYear).toMatchObject({
      status: "unavailable",
      gcReason: "no_recorded_payments",
      gcGrossMinor: null,
      commissionStatus: "available",
      commissionMinor: 100,
    });
    expect(result.months[11].comparisons?.previousMonth.gcReason).toBe(
      "no_recorded_payments"
    );
    expect(provider).not.toHaveBeenCalled();
  });
  it.each([
    "provider_not_configured",
    "provider_timeout",
    "provider_unavailable",
    "invalid_payout_evidence",
    "too_many_events",
  ])(
    "ignores unused provider failure %s without withholding either recorded source",
    async reason => {
      provider.mockRejectedValue(new Error(reason));
      const { db } = database([commission()], true, [payment()]);
      const result = await readHqPortalFinance(
        { year: 2026 },
        { db, guard: async () => {}, now: () => AS_OF }
      );
      expect(result.months[11]).toMatchObject({
        status: "available",
        gcStatus: "available",
        gcReason: null,
        gcGrossMinor: 3999,
        commissionStatus: "available",
        commissionReason: null,
        commissionMinor: 5025,
      });
      expect(db.select).toHaveBeenCalledTimes(2);
      expect(provider).not.toHaveBeenCalled();
    }
  );
  it("provider configuration cannot cause network reads or block either local source", async () => {
    const fetch = vi.fn(() => {
      throw new Error("network forbidden");
    });
    vi.stubGlobal("fetch", fetch);
    vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", "");
    try {
      const { db } = database([commission()], true, [payment()]);
      const result = await readHqPortalFinance(
        { year: 2026 },
        { db, guard: async () => {}, now: () => AS_OF }
      );
      expect(result.months[11]).toMatchObject({
        gcStatus: "available",
        gcGrossMinor: 3999,
        commissionStatus: "available",
        commissionMinor: 5025,
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(provider).not.toHaveBeenCalled();
      expect(db.select).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
  it("passes a latched guard into shared recorded reads and never reads again after denial", async () => {
    const revoked = new Error("ACCESS_REVOKED");
    let deny = false;
    const guard = vi.fn(async () => {
      if (deny) throw revoked;
    });
    const f = fixture();
    f.readers.payments.mockImplementation(async () => {
      deny = true;
      return [];
    });
    await expect(
      readHqPortalFinance({ year: 2026 }, { ...f.options, guard })
    ).rejects.toBe(revoked);
    expect(guard.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(f.readers.payments).toHaveBeenCalledTimes(1);
    expect(provider).not.toHaveBeenCalled();
  });
  it("does not invoke the default provider or commission SELECT after initial denial", async () => {
    const { db } = database();
    const revoked = new Error("ACCESS_REVOKED");
    await expect(
      readHqPortalFinance(
        { year: 2026 },
        {
          db,
          guard: async () => {
            throw revoked;
          },
          now: () => AS_OF,
        }
      )
    ).rejects.toBe(revoked);
    expect(provider).not.toHaveBeenCalled();
    expect(db.select).not.toHaveBeenCalled();
  });
  it("rounds the production cutoff down to five minutes but preserves injected clocks exactly", async () => {
    const now = new Date("2026-12-04T16:04:59.987Z");
    const clock = vi.spyOn(Date, "now").mockReturnValue(now.getTime());
    try {
      const { db } = database();
      const result = await readHqPortalFinance(
        { year: 2026 },
        { db, guard: async () => {} }
      );
      expect(result.asOf).toBe("2026-12-04T16:00:00.000Z");
      expect(result.months[11].to).toBe(result.asOf);
      expect(provider).not.toHaveBeenCalled();
      const exact = await fixture([], [], now).read();
      expect(exact.asOf).toBe(now.toISOString());
      expect(exact.months[11].comparisons?.previousMonth.to).toBe(
        "2026-11-04T16:04:59.987Z"
      );
    } finally {
      clock.mockRestore();
    }
  });
  it("populates both source fields on every month and comparison, including unavailable and future scaffolds", async () => {
    const result = await fixture(
      [],
      [],
      new Date("2026-06-15T12:00:00Z")
    ).read();
    for (const month of result.months) {
      for (const window of [month, ...Object.values(month.comparisons ?? {})]) {
        expect(window).toHaveProperty("gcStatus");
        expect(window).toHaveProperty("gcReason");
        expect(window).toHaveProperty("commissionStatus");
        expect(window).toHaveProperty("commissionReason");
      }
    }
  });
});

// Historical suite identity retained; native/provider behavior below is intentionally superseded.
describe("HQ Portal finance native commission and provider-window follow-up", () => {
  it("keeps recorded November/July GBP shares and December commission regardless of unused provider timeouts", async () => {
    provider.mockRejectedValue(new Error("provider_timeout"));
    const { db } = database([
      commission(),
      commission("10.25", "EUR", "2026-11-02T12:00:00.000Z"),
      commission("-2.00", "USD", "2026-07-02T12:00:00.000Z"),
    ]);
    const result = await readHqPortalFinance(
      { year: 2026 },
      { db, guard: async () => {}, now: () => AS_OF }
    );
    expect(
      result.months.every(month => month.gcReason === "no_recorded_payments")
    ).toBe(true);
    expect(result.months[11]).toMatchObject({
      status: "unavailable",
      gcStatus: "unavailable",
      gcReason: "no_recorded_payments",
      gcGrossMinor: null,
      commissionStatus: "available",
      commissionReason: null,
      commissionMinor: 5025,
    });
    expect(result.months[10]).toMatchObject({
      commissionStatus: "available",
      commissionReason: null,
      commissionMinor: 1025,
    });
    expect(result.months[6]).toMatchObject({
      commissionStatus: "available",
      commissionReason: null,
      commissionMinor: -200,
    });
    expect(result.months[11].comparisons?.previousMonth).toMatchObject({
      gcReason: "no_recorded_payments",
      commissionMinor: 1025,
    });
    expect(JSON.stringify(result)).not.toContain("commissionByCurrency");
    expect(provider).not.toHaveBeenCalled();
  });

  it("sums saved GBP shares despite GBP/EUR/USD raw labels, without FX or commission VAT", async () => {
    const lines = [
      commission("10.25", "GBP"),
      commission("0.10", "EUR"),
      commission("0.20", "EUR"),
      commission("7.01", "USD"),
      commission("-0.01", "USD"),
      commission("-1.25", "GBP"),
    ];
    const before = JSON.stringify(lines);
    const result = await fixture([payment()], lines).read();
    expect(result.months[11]).toMatchObject({
      status: "available",
      reason: null,
      gcStatus: "available",
      gcGrossMinor: 3999,
      gcVatMinor: 667,
      commissionStatus: "available",
      commissionReason: null,
      commissionMinor: 1630,
    });
    expect(JSON.stringify(lines)).toBe(before);
    expect(result.months[11]).not.toHaveProperty("commissionByCurrency");
  });

  it.each(["EUR", "USD"])(
    "treats a single raw %s label as unrelated to saved GBP share denomination",
    async currency => {
      const month = (await fixture([], [commission("12.34", currency)]).read())
        .months[11];
      expect(month).toMatchObject({
        commissionStatus: "available",
        commissionReason: null,
        commissionMinor: 1234,
      });
    }
  );

  it("preserves signed and zero saved GBP adjustments irrespective of raw currency labels", async () => {
    const month = (
      await fixture(
        [],
        [
          commission("1.01", "EUR"),
          commission("-1.01", "EUR"),
          commission("0.00", "USD"),
          commission("-2.01", "GBP"),
        ]
      ).read()
    ).months[11];
    expect(month).toMatchObject({
      commissionStatus: "available",
      commissionMinor: -201,
    });
  });

  it("omits legacy currency breakdown for empty/GBP-only windows and all not-started windows", async () => {
    const result = await fixture([], [commission()]).read();
    expect(result.months[0].commissionMinor).toBe(0);
    expect(result.months[11].commissionMinor).toBe(5025);
    for (const month of result.months)
      expect(month).not.toHaveProperty("commissionByCurrency");
    const future = await fixture().read(2027);
    for (const month of future.months)
      expect(month).not.toHaveProperty("commissionByCurrency");
  });

  it.each([
    commission(null, "EUR"),
    commission("1.001", "EUR"),
    commission("1e2", "USD"),
    commission(" 1.00", "EUR"),
    commission("90071992547409.92", "USD"),
    commission(Number.POSITIVE_INFINITY, "EUR"),
  ])(
    "does not expose partial saved GBP totals after invalid/null/overflow share %#",
    async bad => {
      for (const lines of [
        [commission("2.00", "EUR"), bad, commission("3.00", "GBP")],
        [bad, commission("2.00", "EUR")],
      ]) {
        const month = (await fixture([], lines).read()).months[11];
        expect(month.commissionStatus).toBe("unavailable");
        expect(month.commissionMinor).toBeNull();
        expect(month).not.toHaveProperty("commissionByCurrency");
        expect(month.gcReason).toBe("no_recorded_payments");
      }
    }
  );

  it("does not leak a partial total for a null source row", async () => {
    const month = (
      await fixture([], [commission("1.00", "EUR"), null as any]).read()
    ).months[11];
    expect(month.commissionStatus).toBe("unavailable");
    expect(month.commissionMinor).toBeNull();
    expect(month).not.toHaveProperty("commissionByCurrency");
  });

  it("allows exact saved GBP cancellation across differently labelled CSV rows before final overflow check", async () => {
    const month = (
      await fixture(
        [],
        [
          commission("90071992547409.91", "EUR"),
          commission("0.01", "EUR"),
          commission("-1.00", "USD"),
        ]
      ).read()
    ).months[11];
    expect(month.commissionMinor).toBe(Number.MAX_SAFE_INTEGER - 99);
    expect(month.commissionStatus).toBe("available");
    expect(month).not.toHaveProperty("commissionByCurrency");
  });

  it("sums saved GBP amounts with BigInt before safe final conversion regardless of raw labels", async () => {
    const month = (
      await fixture(
        [],
        [
          commission("90071992547409.91", "EUR"),
          commission("0.01", "EUR"),
          commission("-0.01", "EUR"),
          commission("-90071992547409.91", "USD"),
        ]
      ).read()
    ).months[11];
    expect(month).toMatchObject({
      commissionStatus: "available",
      commissionMinor: 0,
    });
  });

  it("does not impose an eight-CSV-currency limit on saved GBP shares", async () => {
    const currencies = [
      "GBP",
      "EUR",
      "USD",
      "CAD",
      "AUD",
      "NZD",
      "CHF",
      "SEK",
      "NOK",
    ];
    const eight = (
      await fixture(
        [],
        currencies.slice(0, 8).map(currency => commission("1.00", currency))
      ).read()
    ).months[11];
    expect(eight.commissionMinor).toBe(800);
    expect(eight).not.toHaveProperty("commissionByCurrency");
    const nine = (
      await fixture(
        [],
        currencies.map(currency => commission("1.00", currency))
      ).read()
    ).months[11];
    expect(nine).toMatchObject({
      commissionStatus: "available",
      commissionMinor: 900,
      commissionReason: null,
    });
    expect(nine).not.toHaveProperty("commissionByCurrency");
  });

  it("keeps comparison cutoffs exact and does not let an invalid full month erase a valid elapsed GBP share", async () => {
    const result = await fixture(
      [],
      [
        commission("1.10", "EUR", "2026-11-02T12:00:00.000Z"),
        commission(null, "EUR", "2026-11-04T16:00:00.000Z"),
        commission("3.00", "USD", "2025-12-02T12:00:00.000Z"),
      ]
    ).read();
    expect(result.months[10]).not.toHaveProperty("commissionByCurrency");
    expect(result.months[11].comparisons?.previousMonth).toMatchObject({
      commissionStatus: "available",
      commissionMinor: 110,
    });
    expect(result.months[11].comparisons?.previousYear).toMatchObject({
      commissionStatus: "available",
      commissionMinor: 300,
    });
  });

  it("keeps all active saved GBP windows under the strict response budget without exposing raw currency data", async () => {
    const currencies = ["GBP", "EUR", "USD", "CAD", "AUD", "NZD", "CHF", "SEK"];
    const dates = Array.from(
      { length: 12 },
      (_, index) =>
        `2026-${String(index + 1).padStart(2, "0")}-02T12:00:00.000Z`
    ).concat("2025-12-02T12:00:00.000Z");
    const result = await fixture(
      [],
      dates.flatMap(date =>
        currencies.map(currency => commission("1.01", currency, date))
      )
    ).read();
    for (const month of result.months) {
      for (const window of [month, ...Object.values(month.comparisons ?? {})]) {
        expect(window).not.toHaveProperty("commissionByCurrency");
        expect(window.commissionMinor).toBe(808);
      }
    }
    expect(
      Buffer.byteLength(JSON.stringify(result), "utf8")
    ).toBeLessThanOrEqual(32768);
  });

  it("retains the 20,000-row commission cap without publishing truncated saved GBP totals", async () => {
    const rows = Array.from({ length: FINANCIALS_EVENT_LIMIT }, () =>
      commission("0.01", "EUR")
    );
    const exact = (await fixture([], rows).read()).months[11];
    expect(exact.commissionMinor).toBe(20000);
    expect(exact).not.toHaveProperty("commissionByCurrency");
    const overflow = (
      await fixture([], rows.concat(commission("0.01", "EUR"))).read()
    ).months[11];
    expect(overflow.commissionReason).toBe("too_many_events");
    expect(overflow.commissionMinor).toBeNull();
    expect(overflow).not.toHaveProperty("commissionByCurrency");
  });

  it.each([
    "history_unavailable",
    "provider_timeout",
    "provider_unavailable",
    "provider_not_configured",
    "invalid_payout_evidence",
    "too_many_events",
  ] as const)(
    "ignores unused provider range reason %s and aggregates recorded windows instead",
    async reason => {
      provider.mockResolvedValue({
        payments: [
          payment() as any,
          payment("PM-NOV-LATE", 300, "GBP", "2026-11-20T12:00:00.000Z") as any,
        ],
        unavailableRanges: [
          {
            from: new Date("2026-11-10T00:00:00Z"),
            to: new Date("2026-11-11T00:00:00Z"),
            reason,
          } as any,
        ],
      });
      const { db } = database([commission()], true, [
        payment(),
        payment("PM-NOV-LATE", 300, "GBP", "2026-11-20T12:00:00.000Z"),
      ]);
      const result = await readHqPortalFinance(
        { year: 2026 },
        { db, guard: async () => {}, now: () => AS_OF }
      );
      expect(result.months[10]).toMatchObject({
        gcStatus: "available",
        gcReason: null,
        gcGrossMinor: 300,
        paymentCount: 1,
      });
      expect(result.months[11]).toMatchObject({
        status: "available",
        gcGrossMinor: 3999,
        commissionMinor: 5025,
      });
      expect(result.months[11].comparisons?.previousMonth).toMatchObject({
        gcStatus: "unavailable",
        gcReason: "no_recorded_payments",
        gcGrossMinor: null,
      });
      expect(result.months[9].gcReason).toBe("no_recorded_payments");
      expect(provider).not.toHaveBeenCalled();
    }
  );

  it("unused provider range boundaries cannot suppress local money or alter exact comparison windows", async () => {
    provider.mockResolvedValue({
      payments: [payment() as any],
      unavailableRanges: [
        {
          from: new Date("2026-11-01T00:00:00Z"),
          to: new Date("2026-12-01T00:00:00Z"),
          reason: "provider_timeout",
        } as any,
      ],
    });
    const { db } = database([commission()], true, [payment()]);
    const result = await readHqPortalFinance(
      { year: 2026 },
      { db, guard: async () => {}, now: () => AS_OF }
    );
    expect(result.months[9].gcReason).toBe("no_recorded_payments");
    expect(provider).not.toHaveBeenCalled();
    expect(result.months[10].gcReason).toBe("no_recorded_payments");
    expect(result.months[11].gcStatus).toBe("available");
    expect(result.months[11].comparisons?.previousMonth.gcReason).toBe(
      "no_recorded_payments"
    );
    expect(result.months[11].comparisons?.previousYear.gcReason).toBe(
      "no_recorded_payments"
    );
    expect(provider).not.toHaveBeenCalled();
  });

  it.each([
    {
      from: "2026-11-01T00:00:00Z",
      to: "2026-12-01T00:00:00Z",
      reason: "private upstream secret",
    },
    {
      from: "2026-11-01T00:00:00Z",
      to: "2026-12-01T00:00:00Z",
      reason: "non_gbp_income",
    },
    { from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z", reason: null },
    {
      from: "2026-11-01T00:00:00Z",
      to: "2026-11-01T00:00:00Z",
      reason: "provider_timeout",
    },
    {
      from: "2026-12-01T00:00:00Z",
      to: "2026-11-01T00:00:00Z",
      reason: "provider_timeout",
    },
    {
      from: "2026-02-30T00:00:00Z",
      to: "2026-03-04T00:00:00Z",
      reason: "provider_timeout",
    },
    {
      from: "2026-11-01 00:00:00",
      to: "2026-12-01T00:00:00Z",
      reason: "provider_timeout",
    },
    {
      from: "2024-11-01T00:00:00Z",
      to: "2026-12-01T00:00:00Z",
      reason: "provider_timeout",
    },
    {
      from: "2025-12-02T00:00:00Z",
      to: "2026-01-02T00:00:00Z",
      reason: "provider_timeout",
    },
    {
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-04T16:00:00.001Z",
      reason: "provider_timeout",
    },
    null,
  ])(
    "does not consult untrusted unused provider range metadata or leak it into local results %#",
    async range => {
      provider.mockResolvedValue({
        payments: [payment() as any],
        unavailableRanges: [range as any],
      });
      const { db } = database([commission()], true, [payment()]);
      const result = await readHqPortalFinance(
        { year: 2026 },
        { db, guard: async () => {}, now: () => AS_OF }
      );
      expect(provider).not.toHaveBeenCalled();
      expect(
        result.months
          .slice(0, 11)
          .every(month => month.gcReason === "no_recorded_payments")
      ).toBe(true);
      expect(result.months[11]).toMatchObject({
        gcStatus: "available",
        gcReason: null,
        gcGrossMinor: 3999,
        commissionStatus: "available",
        commissionMinor: 5025,
      });
      expect(JSON.stringify(result)).not.toContain("private upstream secret");
    }
  );
});

describe("HQ Portal finance shared recorded-source parity", () => {
  it("combines November saved GBP shares to £21,607.34 despite a foreign CSV label, independently of GC", async () => {
    const result = await fixture(
      [payment("PM-NOV", 3999, "GBP", "2026-11-02T12:00:00.000Z")],
      [
        commission("12000.00", "GBP", "2026-11-02T12:00:00.000Z"),
        commission("9607.34", "EUR", "2026-11-03T12:00:00.000Z"),
      ]
    ).read();
    expect(result.months[10]).toMatchObject({
      status: "available",
      gcGrossMinor: 3999,
      gcVatMinor: 667,
      commissionStatus: "available",
      commissionReason: null,
      commissionMinor: 2160734,
    });
    expect(result.months[11].comparisons?.previousMonth.commissionMinor).toBe(
      2160734
    );
    expect(result.months[11].commissionMinor).toBe(0);
    expect(JSON.stringify(result)).not.toContain("commissionByCurrency");
    expect(provider).not.toHaveBeenCalled();
  });

  it.each([null, "", "eur", "EURO", "E1R", " EUR", undefined])(
    "ignores raw CSV label %s rather than invalidating a saved GBP share",
    async currency => {
      const line = {
        jlt20: "1.00",
        currency,
        createdAt: "2026-12-02T12:00:00.000Z",
      };
      const result = await fixture([payment()], [line]).read();
      expect(result.months[11]).toMatchObject({
        status: "available",
        commissionMinor: 100,
        commissionReason: null,
      });
      expect(result.months[11]).not.toHaveProperty("commissionByCurrency");
    }
  );

  it("excludes actual foreign GC payments without hiding valid GBP or relabelling, deduplicated per exact window", async () => {
    const foreign = payment("PM-EUR", 99999, "EUR");
    const result = await fixture(
      [
        payment(),
        foreign,
        { ...foreign },
        payment("PM-USD-NOV", 500, "USD", "2026-11-04T16:00:00.000Z"),
        payment("PM-GBP-NOV", 200, "GBP", "2026-11-02T12:00:00.000Z"),
        payment("PM-FOREIGN-PRIOR", 600, "EUR", "2025-12-02T12:00:00.000Z"),
      ],
      [commission("50.25", "EUR")]
    ).read();
    expect(result).toMatchObject({
      gcSource: "portal_recorded_payments",
      gcCoverage: "recorded_history_unverified",
    });
    expect(result.months[11]).toMatchObject({
      status: "available",
      gcGrossMinor: 3999,
      gcVatMinor: 667,
      gcExVatMinor: 3332,
      paymentCount: 1,
      excludedNonGbpPaymentCount: 1,
      commissionMinor: 5025,
    });
    expect(result.months[10]).toMatchObject({
      gcGrossMinor: 200,
      paymentCount: 1,
      excludedNonGbpPaymentCount: 1,
    });
    expect(result.months[11].comparisons?.previousMonth).toMatchObject({
      gcGrossMinor: 200,
      excludedNonGbpPaymentCount: 0,
    });
    expect(result.months[11].comparisons?.previousYear).toMatchObject({
      gcStatus: "available",
      gcReason: null,
      gcGrossMinor: 0,
      paymentCount: 0,
      excludedNonGbpPaymentCount: 1,
      commissionStatus: "available",
      commissionMinor: 0,
    });
    expect(result.months[0]).toMatchObject({
      gcReason: "no_recorded_payments",
      excludedNonGbpPaymentCount: 0,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /PM-EUR|99999|commissionByCurrency/
    );
  });

  it("matches shared aggregation in every month and matched-MTD comparison using one bounded evidence union", async () => {
    const payments = [
      payment(),
      payment("PM-EUR", 2000, "EUR"),
      payment("PM-NOV", 100, "GBP", "2026-11-02T12:00:00.000Z"),
      payment("PM-PRIOR", 300, "GBP", "2025-12-02T12:00:00.000Z"),
    ];
    const commissions = [
      commission("10.25", "EUR"),
      commission("-0.01", null),
      commission("2.30", "USD", "2026-11-02T12:00:00.000Z"),
      commission("1.01", "GBP", "2025-12-02T12:00:00.000Z"),
    ];
    const f = fixture(payments, commissions);
    const result = await f.read();
    const ranges = f.readers.payments.mock.calls[0][0];
    expect(f.readers.commissions.mock.calls[0][0]).toEqual(ranges);
    const evidence = await readRecordedFinanceEvidence(
      {
        db: null,
        readers: {
          payments: async () => payments,
          commissions: async () => commissions,
        },
      },
      ranges
    );
    for (const month of result.months) {
      for (const window of [month, ...Object.values(month.comparisons ?? {})]) {
        if (!window.to) continue;
        const expected = aggregateRecordedFinance(evidence, {
          from: new Date(window.from),
          to: new Date(window.to),
        });
        expect(window).toMatchObject({
          gcStatus: expected.gc.status,
          gcReason: expected.gc.reason,
          gcGrossMinor: expected.gc.grossMinor,
          gcVatMinor: expected.gc.vatMinor,
          gcExVatMinor: expected.gc.exVatMinor,
          paymentCount: expected.gc.paymentCount,
          excludedNonGbpPaymentCount: expected.gc.excludedNonGbpPaymentCount,
          commissionStatus: expected.commission.status,
          commissionReason: expected.commission.reason,
          commissionMinor: expected.commission.minor,
        });
        expect(window).not.toHaveProperty("commissionByCurrency");
      }
    }
    expect(f.readers.payments).toHaveBeenCalledTimes(1);
    expect(f.readers.commissions).toHaveBeenCalledTimes(1);
    expect(provider).not.toHaveBeenCalled();
  });

  it("withholds an over-budget final DTO rather than returning it", async () => {
    const f = fixture([payment()]);
    const gate = vi.spyOn(Buffer, "byteLength").mockReturnValue(32769);
    try {
      await expect(f.read()).rejects.toThrow("FINANCE_UNAVAILABLE");
    } finally {
      gate.mockRestore();
    }
  });

  it("bounds a stalled recorded payment reader at eight seconds without losing saved commission", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture([], [commission("12.34", "EUR")]);
      let resolve: (rows: HqPortalFinancePayment[]) => void = () => {};
      f.readers.payments.mockImplementation(
        () =>
          new Promise(done => {
            resolve = done;
          })
      );
      const reading = f.read();
      await vi.advanceTimersByTimeAsync(8000);
      const result = await reading;
      expect(result.months[11]).toMatchObject({
        gcStatus: "unavailable",
        gcReason: "unavailable",
        gcGrossMinor: null,
        commissionStatus: "available",
        commissionMinor: 1234,
      });
      const before = JSON.stringify(result);
      resolve([payment()]);
      await vi.advanceTimersByTimeAsync(0);
      expect(JSON.stringify(result)).toBe(before);
      expect(f.readers.payments).toHaveBeenCalledTimes(1);
      expect(provider).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
