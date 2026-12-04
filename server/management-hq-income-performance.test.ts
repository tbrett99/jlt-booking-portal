import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  buildHqIncomeComparison,
  hqIncomeComparisonSchema,
  incomeTargetProgress,
  type HqIncomeComparison,
} from "../shared/management-hq-income-performance";
import {
  createHqPortalFinanceResult,
  type HqPortalFinanceResult,
  type HqPortalFinanceValues,
} from "../shared/management-hq-portal-finance";
import {
  readHqPortalFinance,
  type HqPortalFinanceCommission,
  type HqPortalFinancePayment,
  type HqPortalFinanceRange,
} from "./management-hq-portal-finance";
import { readHqGoCardlessWindows } from "./management-hq-gocardless-windows";

vi.mock("./management-hq-gocardless-windows", () => ({
  readHqGoCardlessWindows: vi.fn(() => {
    throw new Error("Provider must not be consulted");
  }),
}));
beforeAll(() => {
  for (const name of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    expect(process.env[name], `${name} must be absent`).toBeUndefined();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const AS_OF = "2026-12-04T16:00:00.123Z";
function payment(
  paymentId: string,
  amount: number | null,
  occurredAt: string,
  currency = "GBP"
): HqPortalFinancePayment {
  return { paymentId, amount, occurredAt, currency };
}
function commission(
  jlt20: string | null,
  createdAt: string
): HqPortalFinanceCommission {
  return { jlt20, createdAt };
}
function fixture(
  payments: HqPortalFinancePayment[] = [],
  commissions: HqPortalFinanceCommission[] = [],
  asOf = AS_OF
) {
  const readers = {
    payments: vi.fn(
      async (_ranges: readonly HqPortalFinanceRange[]) => payments
    ),
    commissions: vi.fn(
      async (_ranges: readonly HqPortalFinanceRange[]) => commissions
    ),
  };
  const guard = vi.fn(async () => {});
  return {
    readers,
    guard,
    read: (year = Number(asOf.slice(0, 4))) =>
      readHqPortalFinance(
        { year },
        { db: null, guard, readers, now: () => new Date(asOf) }
      ),
  };
}
const money = {
  status: "available",
  reason: null,
  gcStatus: "available",
  gcReason: null,
  commissionStatus: "available",
  commissionReason: null,
  gcGrossMinor: 120,
  gcVatMinor: 20,
  gcExVatMinor: 100,
  commissionMinor: 200,
  incomeAfterVatMinor: 300,
  paymentCount: 1,
} satisfies HqPortalFinanceValues;
function projected(asOf = AS_OF) {
  const result = createHqPortalFinanceResult(
    { year: Number(asOf.slice(0, 4)) },
    new Date(asOf)
  );
  for (const month of result.months) {
    if (month.to) Object.assign(month, money);
    if (month.comparisons) {
      Object.assign(month.comparisons.previousMonth, money);
      Object.assign(month.comparisons.previousYear, money);
    }
  }
  return result;
}
function current(result: HqPortalFinanceResult) {
  return result.months.find(month => month.period === "month_to_date")!;
}
function validComparison(): HqIncomeComparison {
  const result = projected();
  return buildHqIncomeComparison(result, current(result))!;
}

describe("HQ income comparison actual recorded reader", () => {
  it("compares MTD only with existing matched previous-month evidence and exact exclusive cutoffs", async () => {
    const cutoff = "2026-11-04T16:00:00.123Z";
    const f = fixture(
      [
        payment("CURRENT", 12000, "2026-12-02T12:00:00.000Z"),
        payment("PRIOR", 6000, "2026-11-02T12:00:00.000Z"),
        payment("AT-PRIOR-END", 12000, cutoff),
        payment("LATE-PRIOR", 24000, "2026-11-20T12:00:00.000Z"),
      ],
      [
        commission("20.00", "2026-12-02T12:00:00.000Z"),
        commission("10.00", "2026-11-02T12:00:00.000Z"),
        commission(null, cutoff),
      ]
    );
    const result = await f.read();
    expect(result.months[10].commissionStatus).toBe("unavailable");
    expect(result.months[11].incomeComparison).toEqual({
      basis: "matched_elapsed_time",
      current: {
        from: "2026-12-01T00:00:00.000Z",
        toExclusive: AS_OF,
        values: {
          goCardlessExVat: "100.00",
          retainedCommission: "20.00",
          incomeAfterVat: "120.00",
        },
      },
      previous: {
        from: "2026-11-01T00:00:00.000Z",
        toExclusive: cutoff,
        values: {
          goCardlessExVat: "50.00",
          retainedCommission: "10.00",
          incomeAfterVat: "60.00",
        },
      },
      change: {
        goCardlessExVat: "50.00",
        retainedCommission: "10.00",
        incomeAfterVat: "60.00",
      },
      percent: {
        goCardlessExVat: "100.00",
        retainedCommission: "100.00",
        incomeAfterVat: "100.00",
      },
    });
    expect(result.months[11].comparisons?.previousMonth.commissionMinor).toBe(
      1000
    );
    expect(f.readers.payments).toHaveBeenCalledTimes(1);
    expect(f.readers.commissions).toHaveBeenCalledTimes(1);
    expect(f.readers.payments.mock.calls[0][0]).toEqual([
      {
        from: new Date("2025-12-01T00:00:00.000Z"),
        to: new Date("2025-12-04T16:00:00.123Z"),
      },
      { from: new Date("2026-01-01T00:00:00.000Z"), to: new Date(AS_OF) },
    ]);
    expect(f.readers.commissions.mock.calls[0][0]).toEqual(
      f.readers.payments.mock.calls[0][0]
    );
    expect(readHqGoCardlessWindows).not.toHaveBeenCalled();
    expect(JSON.stringify(result.months[11].incomeComparison)).not.toMatch(
      /CURRENT|PRIOR|LATE/
    );
  });

  it("compares completed consecutive months as full calendar months, not equal durations", async () => {
    const result = await fixture(
      [
        payment("JAN", 1200, "2026-01-31T23:59:59.999Z"),
        payment("FEB", 2400, "2026-02-01T00:00:00.000Z"),
      ],
      [
        commission("1.00", "2026-01-31T23:59:59.999Z"),
        commission("-2.00", "2026-02-01T00:00:00.000Z"),
      ]
    ).read();
    const feb = result.months[1];
    expect(feb.comparisons).toBeNull();
    expect(feb.incomeComparison).toMatchObject({
      basis: "full_calendar_months",
      current: {
        from: "2026-02-01T00:00:00.000Z",
        toExclusive: "2026-03-01T00:00:00.000Z",
        values: {
          goCardlessExVat: "20.00",
          retainedCommission: "-2.00",
          incomeAfterVat: "18.00",
        },
      },
      previous: {
        from: "2026-01-01T00:00:00.000Z",
        toExclusive: "2026-02-01T00:00:00.000Z",
        values: {
          goCardlessExVat: "10.00",
          retainedCommission: "1.00",
          incomeAfterVat: "11.00",
        },
      },
      change: { retainedCommission: "-3.00", incomeAfterVat: "7.00" },
      percent: { retainedCommission: "-300.00", incomeAfterVat: "63.64" },
    });
    expect(result.months[0]).not.toHaveProperty("incomeComparison");
  });

  it("does not fetch a prior December for completed January in a past annual result", async () => {
    const f = fixture([], [], "2026-12-04T16:00:00.000Z");
    const result = await f.read(2024);
    expect(result.months[0].incomeComparison).toBeUndefined();
    expect(
      result.months
        .slice(1)
        .every(m => m.incomeComparison?.basis === "full_calendar_months")
    ).toBe(true);
    expect(result.months.every(m => m.comparisons === null)).toBe(true);
    expect(f.readers.payments.mock.calls[0][0]).toEqual([
      {
        from: new Date("2024-01-01T00:00:00.000Z"),
        to: new Date("2025-01-01T00:00:00.000Z"),
      },
    ]);
  });

  it("uses the existing January MTD December window across the year, not absent full December", async () => {
    const f = fixture(
      [
        payment("DEC", 1200, "2025-12-02T12:00:00.000Z"),
        payment("JAN", 2400, "2026-01-02T12:00:00.000Z"),
      ],
      [],
      "2026-01-05T12:00:00.000Z"
    );
    const result = await f.read();
    expect(result.months[0].incomeComparison).toMatchObject({
      basis: "matched_elapsed_time",
      previous: {
        from: "2025-12-01T00:00:00.000Z",
        toExclusive: "2025-12-05T12:00:00.000Z",
        values: { incomeAfterVat: "10.00" },
      },
      current: { values: { incomeAfterVat: "20.00" } },
    });
    expect(f.readers.payments.mock.calls[0][0]).toHaveLength(3);
    expect(
      result.months.slice(1).every(m => m.incomeComparison === undefined)
    ).toBe(true);
  });

  it.each(["2026-03-31T12:00:00.000Z", "2028-03-30T12:00:00.000Z"])(
    "never falls back to the whole shorter preceding month at %s",
    async asOf => {
      const result = await fixture([], [], asOf).read();
      const month = current(result);
      expect(month.comparisons?.previousMonth.to).toBeNull();
      expect(month.comparisons?.previousMonth.reason).toBe(
        "unmatched_elapsed_window"
      );
      expect(month.incomeComparison).toBeUndefined();
      expect(result.months[1].period).toBe("complete");
    }
  );

  it.each([
    [
      "2026-10-26T12:00:00.321Z",
      "2026-09-30T23:00:00.000Z",
      "2026-08-31T23:00:00.000Z",
      "2026-09-26T12:00:00.321Z",
    ],
    ["2026-03-30T00:00:00.000Z", "2026-03-01T00:00:00.000Z", null, null],
    [
      "2028-02-29T12:00:00.000Z",
      "2028-02-01T00:00:00.000Z",
      "2028-01-01T00:00:00.000Z",
      "2028-01-29T12:00:00.000Z",
    ],
    [
      "2026-06-30T23:30:00.000Z",
      "2026-06-30T23:00:00.000Z",
      "2026-05-31T23:00:00.000Z",
      "2026-05-31T23:30:00.000Z",
    ],
  ])(
    "retains exact DST/leap/UK-midnight bounds at %s",
    async (asOf, from, previousFrom, previousTo) => {
      const result = await fixture([], [], asOf!).read();
      const month = current(result);
      expect(month.from).toBe(from);
      if (!previousFrom) {
        expect(month.incomeComparison).toBeUndefined();
        return;
      }
      const comparison = month.incomeComparison!;
      expect(comparison).toMatchObject({
        basis: "matched_elapsed_time",
        current: { from, toExclusive: asOf },
        previous: { from: previousFrom, toExclusive: previousTo },
      });
      expect(
        Date.parse(comparison.current.toExclusive) -
          Date.parse(comparison.current.from)
      ).toBe(
        Date.parse(comparison.previous.toExclusive) -
          Date.parse(comparison.previous.from)
      );
      expect(hqIncomeComparisonSchema.safeParse(comparison).success).toBe(true);
    }
  );

  it("labels closed DST and leap months as full calendars even with different elapsed lengths", async () => {
    for (const [year, asOf, index] of [
      [2026, "2026-12-04T12:00:00.000Z", 9],
      [2028, "2028-04-02T12:00:00.000Z", 2],
    ] as const) {
      const result = await fixture([], [], asOf).read(year);
      const value = result.months[index].incomeComparison!;
      expect(value.basis).toBe("full_calendar_months");
      expect(hqIncomeComparisonSchema.safeParse(value).success).toBe(true);
      expect(
        Date.parse(value.current.toExclusive) - Date.parse(value.current.from)
      ).not.toBe(
        Date.parse(value.previous.toExclusive) - Date.parse(value.previous.from)
      );
    }
  });

  it("at an exact month opening keeps the new month not started and the old month fully closed", async () => {
    const result = await fixture([], [], "2026-06-30T23:00:00.000Z").read();
    expect(result.months[6]).toMatchObject({
      period: "not_started",
      to: null,
      comparisons: null,
    });
    expect(result.months[6].incomeComparison).toBeUndefined();
    expect(result.months[5].incomeComparison).toMatchObject({
      basis: "full_calendar_months",
      current: { toExclusive: "2026-06-30T23:00:00.000Z" },
    });
  });

  it("makes no reads or comparisons for a wholly future year", async () => {
    const f = fixture();
    const result = await f.read(2027);
    expect(result.months.every(m => m.incomeComparison === undefined)).toBe(
      true
    );
    expect(f.readers.payments).not.toHaveBeenCalled();
    expect(f.readers.commissions).not.toHaveBeenCalled();
    expect(f.guard).toHaveBeenCalledTimes(2);
  });

  it("preserves independent components when one source is unknown instead of inventing combined income", async () => {
    const result = await fixture(
      [
        payment("DEC", 120, "2026-12-02T12:00:00.000Z"),
        payment("NOV", 120, "2026-11-02T12:00:00.000Z"),
      ],
      [
        commission(null, "2026-12-02T12:00:00.000Z"),
        commission("1.00", "2026-11-02T12:00:00.000Z"),
      ]
    ).read();
    expect(result.months[11]).toMatchObject({
      gcStatus: "available",
      commissionStatus: "unavailable",
      incomeAfterVatMinor: null,
    });
    expect(result.months[11].incomeComparison).toMatchObject({
      current: {
        values: {
          goCardlessExVat: "1.00",
          retainedCommission: null,
          incomeAfterVat: null,
        },
      },
      change: {
        goCardlessExVat: "0.00",
        retainedCommission: null,
        incomeAfterVat: null,
      },
      percent: {
        goCardlessExVat: "0.00",
        retainedCommission: null,
        incomeAfterVat: null,
      },
    });
    const reverse = await fixture(
      [payment("UNKNOWN", null, "2026-12-02T12:00:00.000Z")],
      [
        commission("-1.01", "2026-12-02T12:00:00.000Z"),
        commission("2.00", "2026-11-02T12:00:00.000Z"),
      ]
    ).read();
    expect(reverse.months[11].incomeComparison).toMatchObject({
      current: {
        values: {
          goCardlessExVat: null,
          retainedCommission: "-1.01",
          incomeAfterVat: null,
        },
      },
      change: { retainedCommission: "-3.01" },
      percent: { retainedCommission: "-150.50" },
    });
  });

  it("keeps the other source when an actual reader fails and never leaks raw error text", async () => {
    const f = fixture([], [commission("1.01", "2026-12-02T12:00:00.000Z")]);
    f.readers.payments.mockRejectedValue(
      new Error("SQL secret private@example.invalid")
    );
    const result = await f.read();
    expect(result.months[11].incomeComparison?.current.values).toEqual({
      goCardlessExVat: null,
      retainedCommission: "1.01",
      incomeAfterVat: null,
    });
    expect(JSON.stringify(result)).not.toMatch(/SQL|secret|private@example/);
    expect(f.readers.payments).toHaveBeenCalledTimes(1);
    expect(f.readers.commissions).toHaveBeenCalledTimes(1);
  });

  it("permits a positive change from a negative base but never a misleading percent", async () => {
    const result = await fixture(
      [
        payment("DEC", 0, "2026-12-02T12:00:00.000Z"),
        payment("NOV", 0, "2026-11-02T12:00:00.000Z"),
      ],
      [
        commission("1.00", "2026-12-02T12:00:00.000Z"),
        commission("-2.00", "2026-11-02T12:00:00.000Z"),
      ]
    ).read();
    expect(result.months[11].incomeComparison).toMatchObject({
      change: {
        goCardlessExVat: "0.00",
        retainedCommission: "3.00",
        incomeAfterVat: "3.00",
      },
      percent: {
        goCardlessExVat: null,
        retainedCommission: null,
        incomeAfterVat: null,
      },
    });
  });

  it("withholds a difference outside safe minor units, independently of valid signed source amounts", async () => {
    const result = await fixture(
      [],
      [
        commission("90071992547409.91", "2026-12-02T12:00:00.000Z"),
        commission("-90071992547409.91", "2026-11-02T12:00:00.000Z"),
      ]
    ).read();
    const comparison = result.months[11].incomeComparison!;
    expect(comparison.current.values.retainedCommission).toBe(
      "90071992547409.91"
    );
    expect(comparison.previous.values.retainedCommission).toBe(
      "-90071992547409.91"
    );
    expect(comparison.change.retainedCommission).toBeNull();
    expect(comparison.percent.retainedCommission).toBeNull();
    expect(hqIncomeComparisonSchema.safeParse(comparison).success).toBe(true);
  });

  it("does not expose combined income after its own overflow or fill it from otherwise valid components", async () => {
    const result = await fixture(
      [
        payment("DEC", 120, "2026-12-02T12:00:00.000Z"),
        payment("NOV", 120, "2026-11-02T12:00:00.000Z"),
      ],
      [
        commission("90071992547409.91", "2026-12-02T12:00:00.000Z"),
        commission("0.00", "2026-11-02T12:00:00.000Z"),
      ]
    ).read();
    expect(result.months[11]).toMatchObject({
      gcStatus: "available",
      commissionStatus: "available",
      status: "unavailable",
      incomeAfterVatMinor: null,
    });
    expect(result.months[11].incomeComparison?.current.values).toEqual({
      goCardlessExVat: "1.00",
      retainedCommission: "90071992547409.91",
      incomeAfterVat: null,
    });
  });

  it("retains per-payment rounding and direct YTD rather than deriving either from comparison or monthly sums", async () => {
    const result = await fixture([
      payment("JAN", 3, "2026-01-02T12:00:00.000Z"),
      payment("NOV", 3, "2026-11-02T12:00:00.000Z"),
      payment("DEC-A", 3, "2026-12-02T12:00:00.000Z"),
      payment("DEC-B", 3, "2026-12-02T12:00:00.000Z"),
    ]).read();
    expect(
      result.months[11].incomeComparison?.current.values.incomeAfterVat
    ).toBe("0.04");
    expect(result.months[11].yearToDate?.incomeAfterVatMinor).toBe(8);
    expect(result.months[1].incomeAfterVatMinor).toBeNull();
    expect(result.months[11].gcVatMinor).toBe(2);
  });

  it("leaves two bounded SELECTs, projections, union, row caps, guards and provider isolation unchanged", async () => {
    const seen: any[] = [];
    const db: any = {
      insert: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      execute: vi.fn(),
      transaction: vi.fn(),
    };
    db.select = vi.fn((projection: any) => {
      const record: any = { projection: Object.keys(projection) };
      seen.push(record);
      const query: any = {
        from: (table: any) => {
          record.table = getTableName(table);
          return query;
        },
        innerJoin: (table: any) => {
          record.join = getTableName(table);
          return query;
        },
        where: (condition: any) => {
          record.condition = condition;
          return query;
        },
        limit: async (limit: number) => {
          record.limit = limit;
          return [];
        },
      };
      return query;
    });
    const network = vi.fn(() => {
      throw new Error("Network forbidden");
    });
    vi.stubGlobal("fetch", network);
    const guard = vi.fn(async () => {});
    const result = await readHqPortalFinance(
      { year: 2026 },
      { db, guard, now: () => new Date(AS_OF) }
    );
    expect(db.select).toHaveBeenCalledTimes(2);
    expect(guard).toHaveBeenCalledTimes(9);
    const gc = seen.find(row => row.table === "gc_payment_events");
    const share = seen.find(row => row.table === "remittance_lines");
    expect(gc.projection).toEqual([
      "paymentId",
      "amount",
      "currency",
      "occurredAt",
    ]);
    expect(share.projection).toEqual(["jlt20", "createdAt"]);
    expect(share.join).toBe("remittance_batches");
    expect(seen.every(row => row.limit === 20001)).toBe(true);
    const dialect = new MySqlDialect();
    expect(dialect.sqlToQuery(share.condition).params).toEqual([
      "2025-12-01 00:00:00.000",
      "2025-12-04 16:00:00.123",
      "2026-01-01 00:00:00.000",
      "2026-12-04 16:00:00.123",
    ]);
    expect(dialect.sqlToQuery(gc.condition).params).toEqual([
      "payments_paid_out",
      ...dialect.sqlToQuery(share.condition).params,
    ]);
    for (const method of [
      "insert",
      "update",
      "delete",
      "execute",
      "transaction",
    ])
      expect(db[method]).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
    expect(readHqGoCardlessWindows).not.toHaveBeenCalled();
    expect(
      Buffer.byteLength(JSON.stringify(result), "utf8")
    ).toBeLessThanOrEqual(32768);
  });

  it("keeps the final DTO budget even for large exact values in all months and cumulative windows", async () => {
    const dates = Array.from(
      { length: 12 },
      (_, i) => `2026-${String(i + 1).padStart(2, "0")}-02T12:00:00.000Z`
    ).concat("2025-12-02T12:00:00.000Z");
    const result = await fixture(
      dates.map((date, i) => payment(`SAFE-${i}`, 120000000000000, date)),
      dates.map(date => commission("100000000000.01", date))
    ).read();
    expect(result.months.slice(1).every(m => !!m.incomeComparison)).toBe(true);
    expect(
      Buffer.byteLength(JSON.stringify(result), "utf8")
    ).toBeLessThanOrEqual(32768);
  });

  it.each(["max-gc", "max-commission", "alternating-sign", "tiny-prior"])(
    "keeps maximum-safe annual amounts and largest percentage scenarios under budget: %s",
    async mode => {
      const dates = Array.from(
        { length: 12 },
        (_, i) => `2026-${String(i + 1).padStart(2, "0")}-02T12:00:00.000Z`
      ).concat("2025-12-02T12:00:00.000Z");
      const result = await fixture(
        dates.map((date, i) =>
          payment(
            `MAX-${i}`,
            mode === "max-gc"
              ? Number.MAX_SAFE_INTEGER
              : mode === "tiny-prior" && i % 2 === 0
                ? 1
                : 120,
            date
          )
        ),
        dates.map((date, i) =>
          commission(
            mode === "max-gc"
              ? "-100.01"
              : mode === "alternating-sign" && i % 2 === 0
                ? "-90071992547409.91"
                : mode === "tiny-prior" && i % 2 === 0
                  ? "0.01"
                  : "90071992547409.91",
            date
          )
        )
      ).read();
      expect(result.months).toHaveLength(12);
      expect(result.months.slice(1).every(m => !!m.incomeComparison)).toBe(
        true
      );
      expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThan(
        19000
      );
    }
  );

  it("withholds only optional analysis if it could exceed budget, preserving original figures and final guard", async () => {
    const gate = vi
      .spyOn(Buffer, "byteLength")
      .mockReturnValueOnce(32769)
      .mockReturnValueOnce(10000);
    const f = fixture([payment("CURRENT", 120, "2026-12-02T12:00:00.000Z")]);
    const result = await f.read();
    expect(gate).toHaveBeenCalledTimes(2);
    expect(result.months.every(m => m.incomeComparison === undefined)).toBe(
      true
    );
    expect(result.months[11]).toMatchObject({
      gcExVatMinor: 100,
      incomeAfterVatMinor: 100,
    });
    expect(f.guard).toHaveBeenCalledTimes(9);
    expect(f.readers.payments).toHaveBeenCalledTimes(1);
    expect(f.readers.commissions).toHaveBeenCalledTimes(1);
  });
});

describe("HQ income comparison pure validation and legacy compatibility", () => {
  it("does not mutate aggregates or original comparisons", () => {
    const result = projected();
    const before = JSON.stringify(result);
    expect(buildHqIncomeComparison(result, current(result))).not.toBeNull();
    expect(JSON.stringify(result)).toBe(before);
  });

  it("leaves legacy payloads without new comparison and combined fields compatible and never reconstructs income", () => {
    const result = projected();
    const month = current(result);
    delete month.incomeAfterVatMinor;
    expect(month.incomeComparison).toBeUndefined();
    expect(buildHqIncomeComparison(result, month)?.current.values).toEqual({
      goCardlessExVat: "1.00",
      retainedCommission: "2.00",
      incomeAfterVat: null,
    });
    delete month.gcStatus;
    delete month.commissionStatus;
    expect(buildHqIncomeComparison(result, month)?.current.values).toEqual({
      goCardlessExVat: null,
      retainedCommission: null,
      incomeAfterVat: null,
    });
  });

  it.each(["unavailable", "not_started", "unexpected", null])(
    "never replaces explicit unknown per-source status %s with combined status",
    status => {
      const result = projected();
      const month = current(result);
      (month as any).commissionStatus = status;
      expect(buildHqIncomeComparison(result, month)?.current.values).toEqual({
        goCardlessExVat: "1.00",
        retainedCommission: null,
        incomeAfterVat: null,
      });
    }
  );

  it.each([
    null,
    undefined,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    1.01,
    "1.00",
  ])("withholds unsafe raw numeric source values %s", value => {
    const result = projected();
    const month = current(result);
    (month as any).gcExVatMinor = value;
    expect(buildHqIncomeComparison(result, month)?.current.values).toEqual({
      goCardlessExVat: null,
      retainedCommission: "2.00",
      incomeAfterVat: null,
    });
  });

  it("keeps the recorded combined aggregate authoritative without a second derivation", () => {
    const result = projected();
    current(result).incomeAfterVatMinor = 999;
    expect(
      buildHqIncomeComparison(result, current(result))?.current.values
        .incomeAfterVat
    ).toBe("9.99");
    current(result).gcReason = "unavailable";
    expect(
      buildHqIncomeComparison(result, current(result))?.current.values
        .incomeAfterVat
    ).toBeNull();
  });

  it("withholds percent as well as change when an exact positive-base difference overflows", () => {
    const result = projected();
    const month = current(result);
    month.commissionMinor = -Number.MAX_SAFE_INTEGER;
    month.comparisons!.previousMonth.commissionMinor = Number.MAX_SAFE_INTEGER;
    const value = buildHqIncomeComparison(result, month)!;
    expect(value.change.retainedCommission).toBeNull();
    expect(value.percent.retainedCommission).toBeNull();
  });

  it.each([
    [1, 3, "-0.02", "-66.67"],
    [20001, 20000, "0.01", "0.01"],
    [19999, 20000, "-0.01", "-0.01"],
    [Number.MAX_SAFE_INTEGER, 1, "90071992547409.90", "900719925474099000.00"],
    [1, 0, "0.01", null],
    [1, -1, "0.02", null],
  ])(
    "rounds comparison %s versus %s exactly, with nonpositive percent bases withheld",
    (amount, prior, delta, percent) => {
      const result = projected();
      const month = current(result);
      month.commissionMinor = amount;
      month.comparisons!.previousMonth.commissionMinor = prior;
      const value = buildHqIncomeComparison(result, month)!;
      expect(value.change.retainedCommission).toBe(delta);
      expect(value.percent.retainedCommission).toBe(percent);
      expect(hqIncomeComparisonSchema.safeParse(value).success).toBe(true);
    }
  );

  it.each([
    (r: HqPortalFinanceResult) => {
      current(r).to = current(r).from;
    },
    (r: HqPortalFinanceResult) => {
      current(r).from = "2026-02-30T00:00:00.000Z";
    },
    (r: HqPortalFinanceResult) => {
      current(r).to = "2026-12-05T00:00:00.000Z";
    },
    (r: HqPortalFinanceResult) => {
      current(r).comparisons!.previousMonth.elapsedMilliseconds++;
    },
    (r: HqPortalFinanceResult) => {
      current(r).comparisons!.previousMonth.to = "2026-11-30T00:00:00.000Z";
    },
    (r: HqPortalFinanceResult) => {
      current(r).comparisons = null;
    },
    (r: HqPortalFinanceResult) => {
      current(r).period = "not_started";
    },
    (r: HqPortalFinanceResult) => {
      current(r).month = 11;
    },
    (r: HqPortalFinanceResult) => {
      r.year = 2025;
    },
    (r: HqPortalFinanceResult) => {
      r.asOf = "invalid";
    },
  ])("rejects invalid or unmatched source windows %#", change => {
    const result = projected();
    const month = current(result);
    change(result);
    expect(buildHqIncomeComparison(result, month)).toBeNull();
  });

  it("rejects absent, partial or duplicated prior annual months without trying another source", () => {
    for (const mode of ["absent", "partial", "duplicate"] as const) {
      const result = projected();
      const month = result.months[2];
      if (mode === "absent") result.months.splice(1, 1);
      if (mode === "partial") result.months[1].to = "2026-02-15T00:00:00.000Z";
      if (mode === "duplicate") result.months.push({ ...result.months[1] });
      expect(buildHqIncomeComparison(result, month)).toBeNull();
    }
  });

  it("validates strict display contract and exact rounded arithmetic", () => {
    const value = validComparison();
    expect(hqIncomeComparisonSchema.safeParse(value).success).toBe(true);
    expect(Object.keys(value).sort()).toEqual([
      "basis",
      "change",
      "current",
      "percent",
      "previous",
    ]);
    expect(hqIncomeComparisonSchema.safeParse(undefined).success).toBe(false);
    expect(hqIncomeComparisonSchema.safeParse(null).success).toBe(false);
  });

  it.each([
    (v: any) => {
      v.extra = "private";
    },
    (v: any) => {
      v.current.extra = "private";
    },
    (v: any) => {
      v.current.values.extra = "private";
    },
    (v: any) => {
      v.change.extra = "private";
    },
    (v: any) => {
      v.basis = "equal_calendar_days";
    },
    (v: any) => {
      delete v.percent;
    },
    (v: any) => {
      delete v.current.values.incomeAfterVat;
    },
    (v: any) => {
      v.current.values.retainedCommission = "<script>secret</script>";
    },
    (v: any) => {
      v.current.values.retainedCommission = "1e3";
    },
    (v: any) => {
      v.current.values.retainedCommission = "NaN";
    },
    (v: any) => {
      v.current.values.retainedCommission = "Infinity";
    },
    (v: any) => {
      v.current.values.retainedCommission = "1.001";
    },
    (v: any) => {
      v.current.values.retainedCommission = " 1.00";
    },
    (v: any) => {
      v.current.values.retainedCommission = "+1.00";
    },
    (v: any) => {
      v.current.values.retainedCommission = "01.00";
    },
    (v: any) => {
      v.current.values.retainedCommission = "-0.00";
    },
    (v: any) => {
      v.current.values.retainedCommission = 1;
    },
    (v: any) => {
      v.current.values.retainedCommission = "90071992547409.92";
    },
    (v: any) => {
      v.current.values.goCardlessExVat = "-1.00";
    },
    (v: any) => {
      v.change.incomeAfterVat = "1.00";
    },
    (v: any) => {
      v.percent.incomeAfterVat = "1.00";
    },
    (v: any) => {
      v.previous.values.incomeAfterVat = "0.00";
      v.change.incomeAfterVat = "3.00";
      v.percent.incomeAfterVat = "Infinity";
    },
    (v: any) => {
      v.current.from = "2026-02-30T00:00:00.000Z";
    },
    (v: any) => {
      v.current.from = "2026-12-01 00:00:00";
    },
    (v: any) => {
      v.current.from = "2026-12-01T00:00:00+00:00";
    },
    (v: any) => {
      v.current.from = "1800-12-01T00:00:00.000Z";
    },
    (v: any) => {
      v.current.from = "9999-12-01T00:00:00.000Z";
    },
    (v: any) => {
      v.current.toExclusive = v.current.from;
    },
    (v: any) => {
      v.current.toExclusive = "2026-11-30T00:00:00.000Z";
    },
    (v: any) => {
      v.previous.toExclusive = "2026-11-04T16:00:00.124Z";
    },
    (v: any) => {
      v.previous.from = "2025-11-01T00:00:00.000Z";
    },
    (v: any) => {
      v.basis = "full_calendar_months";
    },
  ])("fails closed on malformed display contract %#", change => {
    const value = validComparison();
    change(value);
    expect(() => hqIncomeComparisonSchema.safeParse(value)).not.toThrow();
    expect(hqIncomeComparisonSchema.safeParse(value).success).toBe(false);
  });
});

describe("incomeTargetProgress exact target analysis only", () => {
  it.each([
    [
      "75.25",
      "100",
      {
        target: "100.00",
        actual: "75.25",
        remaining: "24.75",
        surplus: "0.00",
        achievedPercent: "75.25",
      },
    ],
    [
      "125.25",
      "100.00",
      {
        target: "100.00",
        actual: "125.25",
        remaining: "0.00",
        surplus: "25.25",
        achievedPercent: "125.25",
      },
    ],
    [
      "100.00",
      "100.00",
      {
        target: "100.00",
        actual: "100.00",
        remaining: "0.00",
        surplus: "0.00",
        achievedPercent: "100.00",
      },
    ],
    [
      "-1.01",
      "2",
      {
        target: "2.00",
        actual: "-1.01",
        remaining: "3.01",
        surplus: "0.00",
        achievedPercent: "-50.50",
      },
    ],
    [
      "0",
      "0",
      {
        target: "0.00",
        actual: "0.00",
        remaining: "0.00",
        surplus: "0.00",
        achievedPercent: null,
      },
    ],
    [
      "10.01",
      "0",
      {
        target: "0.00",
        actual: "10.01",
        remaining: "0.00",
        surplus: "10.01",
        achievedPercent: null,
      },
    ],
    [
      "-10.01",
      "0",
      {
        target: "0.00",
        actual: "-10.01",
        remaining: "10.01",
        surplus: "0.00",
        achievedPercent: null,
      },
    ],
    [
      "1",
      "6",
      {
        target: "6.00",
        actual: "1.00",
        remaining: "5.00",
        surplus: "0.00",
        achievedPercent: "16.67",
      },
    ],
    [
      "-1",
      "6",
      {
        target: "6.00",
        actual: "-1.00",
        remaining: "7.00",
        surplus: "0.00",
        achievedPercent: "-16.67",
      },
    ],
    [
      "0.01",
      "200",
      {
        target: "200.00",
        actual: "0.01",
        remaining: "199.99",
        surplus: "0.00",
        achievedPercent: "0.01",
      },
    ],
    [
      "-0.01",
      "200",
      {
        target: "200.00",
        actual: "-0.01",
        remaining: "200.01",
        surplus: "0.00",
        achievedPercent: "-0.01",
      },
    ],
    [
      "0.01",
      "201",
      {
        target: "201.00",
        actual: "0.01",
        remaining: "200.99",
        surplus: "0.00",
        achievedPercent: "0.00",
      },
    ],
    [
      "0001.2",
      "0002.0",
      {
        target: "2.00",
        actual: "1.20",
        remaining: "0.80",
        surplus: "0.00",
        achievedPercent: "60.00",
      },
    ],
  ])(
    "calculates signed actual %s against target %s with exact fixed-two rounding",
    (actual, target, expected) => {
      expect(incomeTargetProgress(actual, target)).toEqual(expected);
    }
  );

  it("handles values well beyond Number precision without losing pennies", () => {
    expect(
      incomeTargetProgress(
        "900719925474099312345.68",
        "900719925474099312345.67"
      )
    ).toEqual({
      target: "900719925474099312345.67",
      actual: "900719925474099312345.68",
      remaining: "0.00",
      surplus: "0.01",
      achievedPercent: "100.00",
    });
    expect(
      incomeTargetProgress(
        "-900719925474099312345.68",
        "900719925474099312345.67"
      ).remaining
    ).toBe("1801439850948198624691.35");
  });

  it.each([
    null,
    undefined,
    "",
    "1e2",
    " 1.00",
    "1.001",
    "NaN",
    "Infinity",
    "+1.00",
    "£1.00",
    "1,000.00",
    "<img>",
    "1".repeat(1025),
  ])(
    "keeps invalid actual %s unavailable, without discarding a valid target",
    actual => {
      expect(incomeTargetProgress(actual, "10.00")).toEqual({
        target: "10.00",
        actual: null,
        remaining: null,
        surplus: null,
        achievedPercent: null,
      });
    }
  );

  it.each([
    null,
    undefined,
    "",
    "-0.01",
    "-100",
    "1e2",
    " 1.00",
    "1.001",
    "NaN",
    "Infinity",
    "+1.00",
    "<script>",
  ])(
    "keeps invalid or negative target %s unavailable, without discarding a valid signed actual",
    target => {
      expect(incomeTargetProgress("-1.01", target)).toEqual({
        target: null,
        actual: "-1.01",
        remaining: null,
        surplus: null,
        achievedPercent: null,
      });
    }
  );

  it("normalizes negative zero and returns only the five analysis fields, not pacing forecasts", () => {
    expect(incomeTargetProgress("-0.00", "-0")).toEqual({
      target: "0.00",
      actual: "0.00",
      remaining: "0.00",
      surplus: "0.00",
      achievedPercent: null,
    });
    expect(Object.keys(incomeTargetProgress(null, undefined)).sort()).toEqual([
      "achievedPercent",
      "actual",
      "remaining",
      "surplus",
      "target",
    ]);
  });
});
