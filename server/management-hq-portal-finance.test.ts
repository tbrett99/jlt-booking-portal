import { describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { FINANCIALS_EVENT_LIMIT } from "../shared/financials-income";
import { createHqPortalFinanceResult } from "../shared/management-hq-portal-finance";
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
  payments: HqPortalFinancePayment[] = [],
  commissions: HqPortalFinanceCommission[] = [],
  transactional = true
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
    expect(result.months[5].status).toBe("available");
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
    expect(JSON.stringify(result)).not.toMatch(
      /grossIncomeMinor|incomeAfterVatMinor|PM-A|3999/
    );
    expect(result.months[0]).toMatchObject({
      status: "available",
      gcGrossMinor: 0,
      commissionMinor: 0,
      paymentCount: 0,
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
    [payment("PM-A", 10, "EUR"), "non_gbp_income"],
  ])(
    "withholds unknown or non-GBP payment evidence %#",
    async (bad, reason) => {
      const result = await fixture([bad as HqPortalFinancePayment]).read();
      expect(result.months[11]).toMatchObject({
        status: "unavailable",
        reason,
        gcGrossMinor: null,
        commissionMinor: null,
        paymentCount: null,
      });
      expect(result.months[10].status).toBe("available");
    }
  );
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
    expect(result.months[0].status).toBe("available");
  });
  it("detects conflicting dates even inside one month and across the current/prior-year query ranges", async () => {
    expect(
      (
        await fixture([
          payment(),
          payment("PM-A", 3999, "GBP", "2026-12-03T12:00:00.000Z"),
        ]).read()
      ).months[11].reason
    ).toBe("conflicting_payment_dates");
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
    commission("1.00", null),
    commission("1.00", "EUR"),
  ])("withholds invalid/foreign remittance evidence %#", async bad => {
    const result = await fixture([], [bad]).read();
    expect(result.months[11]).toMatchObject({
      status: "unavailable",
      gcGrossMinor: null,
      commissionMinor: null,
      paymentCount: null,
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
      status: "available",
      gcGrossMinor: 0,
      commissionMinor: 0,
      paymentCount: 0,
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
        reason: "invalid_date_evidence",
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
    for (const f of [fixture(payments), fixture([], commissions)]) {
      const result = await f.read();
      expect(result.months[11]).toMatchObject({
        status: "unavailable",
        reason: "too_many_events",
        paymentCount: null,
      });
      expect(result.months[0].status).toBe("unavailable");
    }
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
  it("uses just two projected bounded reads in a repeatable read read-only transaction", async () => {
    const { db, seen } = database([payment()], [commission()]);
    const result = await readHqPortalFinance(
      { year: 2026 },
      { db, guard: async () => {}, now: () => AS_OF }
    );
    expect(result.months[11].status).toBe("available");
    expect(db.select).toHaveBeenCalledTimes(2);
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(db.transaction.mock.calls[0][1]).toEqual({
      isolationLevel: "repeatable read",
      accessMode: "read only",
    });
    expect(seen.map(q => q.projection)).toEqual([
      ["paymentId", "amount", "currency", "occurredAt"],
      ["jlt20", "currency", "createdAt"],
    ]);
    expect(seen.map(q => q.limit)).toEqual([20001, 20001]);
    expect(seen[1].join).toBe("remittance_batches");
    const sql = new MySqlDialect().sqlToQuery(seen[0].condition);
    expect(sql.sql).toContain("`eventType` = ?");
    expect(sql.sql).toContain("`occurredAt` >= ?");
    expect(sql.sql).toContain("`occurredAt` < ?");
    expect(sql.params).toEqual([
      "payments_paid_out",
      "2025-12-01 00:00:00.000",
      "2025-12-04 16:00:00.000",
      "2026-01-01 00:00:00.000",
      "2026-12-04 16:00:00.000",
    ]);
    const commissionSql = new MySqlDialect().sqlToQuery(seen[1].condition);
    expect(commissionSql.params).toEqual(sql.params.slice(1));
    expect(commissionSql.sql).toContain("`remittance_batches`.`createdAt`");
    for (const method of ["insert", "update", "delete", "execute"])
      expect(db[method]).not.toHaveBeenCalled();
    expect(JSON.stringify(result).length).toBeLessThan(32768);
  });
  it("works with an adapter lacking transactions, without adding extra data queries", async () => {
    const { db } = database([], [], false);
    const result = await readHqPortalFinance(
      { year: 2026 },
      { db, guard: async () => {}, now: () => AS_OF }
    );
    expect(result.months[11]).toMatchObject({
      status: "available",
      gcGrossMinor: 0,
      commissionMinor: 0,
      paymentCount: 0,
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
  it("never retries a failed snapshot or returns raw SQL/private data", async () => {
    const { db } = database();
    db.transaction.mockRejectedValue(
      new Error("SQL raw_payload private@example.invalid")
    );
    const guard = vi.fn(async () => {});
    const result = await readHqPortalFinance(
      { year: 2026 },
      { db, guard, now: () => AS_OF }
    );
    expect(result.months[11]).toMatchObject({
      status: "unavailable",
      reason: "unavailable",
      gcGrossMinor: null,
      paymentCount: null,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /SQL|raw_payload|private@example/
    );
    expect(db.select).not.toHaveBeenCalled();
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(guard).toHaveBeenCalledTimes(2);
  });
  it("withholds all active periods when one source read fails but leaves future months not_started", async () => {
    const f = fixture([], [], new Date("2026-06-15T12:00:00Z"));
    f.readers.commissions.mockRejectedValue(new Error("private SQL"));
    const result = await f.read();
    expect(
      result.months
        .slice(0, 6)
        .every(m => m.status === "unavailable" && m.paymentCount === null)
    ).toBe(true);
    expect(result.months.slice(6).every(m => m.status === "not_started")).toBe(
      true
    );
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
    f.guard
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(revoked)
      .mockResolvedValue(undefined);
    await expect(f.read()).rejects.toBe(revoked);
    expect(f.guard).toHaveBeenCalledTimes(2);
  });
  it("also protects the final assembled DTO and latches failure there", async () => {
    const f = fixture([payment()]);
    const revoked = new Error("ACCESS_REVOKED");
    f.guard
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(revoked)
      .mockResolvedValue(undefined);
    await expect(f.read()).rejects.toBe(revoked);
    expect(f.guard).toHaveBeenCalledTimes(3);
  });
  it("does not reuse evidence across reads or selected years", async () => {
    const f = fixture([payment()]);
    expect((await f.read()).months[11].paymentCount).toBe(1);
    f.readers.payments.mockResolvedValue([]);
    expect((await f.read(2025)).months[11].paymentCount).toBe(0);
    expect(f.readers.payments).toHaveBeenCalledTimes(2);
  });
});
