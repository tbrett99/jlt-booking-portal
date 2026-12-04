import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createHqPortalFinanceResult } from "../shared/management-hq-portal-finance";
import { financialsIncomeFromRecordedSummary } from "./financials-income";
import {
  readHqPortalFinance,
  type HqPortalFinanceCommission,
  type HqPortalFinancePayment,
  type HqPortalFinanceRange,
} from "./management-hq-portal-finance";
import {
  aggregateRecordedFinance,
  type RecordedFinanceRead,
} from "./recorded-finance-summary";
import { readHqGoCardlessWindows } from "./management-hq-gocardless-windows";

vi.mock("./management-hq-gocardless-windows", () => ({
  readHqGoCardlessWindows: vi.fn(() => {
    throw new Error("Provider access is forbidden in running-income tests");
  }),
}));

const AS_OF = new Date("2026-12-04T16:00:00.987Z");
const payment = (
  paymentId: string,
  amount: number | null,
  occurredAt = "2026-12-02T12:00:00.000Z",
  currency: string | null = "GBP"
): HqPortalFinancePayment => ({ paymentId, amount, currency, occurredAt });
const commission = (
  jlt20: string | number | null,
  createdAt = "2026-12-02T12:00:00.000Z",
  currency: string | null = "GBP"
): HqPortalFinanceCommission => ({ jlt20, createdAt, currency });

function inRanges(at: Date | string, ranges: readonly HqPortalFinanceRange[]) {
  const time = new Date(at).getTime();
  // Return malformed timestamps to the real core so it must fail closed.
  return (
    !Number.isFinite(time) ||
    ranges.some(r => time >= r.from.getTime() && time < r.to.getTime())
  );
}
function fixture(
  payments: HqPortalFinancePayment[] = [],
  commissions: HqPortalFinanceCommission[] = [],
  now = AS_OF
) {
  const readers = {
    payments: vi.fn(async (ranges: readonly HqPortalFinanceRange[]) =>
      payments.filter(p => inRanges(p.occurredAt, ranges)).map(p => ({ ...p }))
    ),
    commissions: vi.fn(async (ranges: readonly HqPortalFinanceRange[]) =>
      commissions
        .filter(c => inRanges(c.createdAt, ranges))
        .map(c => ({ ...c }))
    ),
  };
  const db = {
    select: vi.fn(() => {
      throw new Error("Database access is forbidden in running-income tests");
    }),
  };
  const guard = vi.fn(async () => {});
  const options = { db, guard, now: () => now, readers };
  return {
    readers,
    db,
    guard,
    options,
    read: (year = 2026) => readHqPortalFinance({ year }, options),
  };
}

beforeAll(() => {
  for (const name of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    expect(
      process.env[name],
      `${name} must be removed for offline tests`
    ).toBeUndefined();
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network is forbidden in running-income tests");
    })
  );
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  expect(readHqGoCardlessWindows).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("HQ Portal recorded running income", () => {
  it("preserves exact pennies, per-payment VAT, duplicate identity and signed saved shares in all window types", async () => {
    const duplicate = payment("DEC-B", 3);
    const f = fixture(
      [
        payment("NOV-A", 3999, "2026-11-02T12:00:00.000Z"),
        duplicate,
        { ...duplicate },
        payment("DEC-C", 3),
        payment("PRIOR-YEAR", 6001, "2025-12-02T12:00:00.000Z"),
      ],
      [
        commission("50.25", "2026-11-02T12:00:00.000Z", "EUR"),
        commission("-0.01", undefined, "USD"),
        commission("1.01", "2025-12-02T12:00:00.000Z"),
        commission("-0.01", "2025-12-03T12:00:00.000Z"),
      ]
    );
    const result = await f.read();
    expect(result.months[11]).toMatchObject({
      status: "available",
      gcGrossMinor: 6,
      gcVatMinor: 2,
      gcExVatMinor: 4,
      commissionMinor: -1,
      paymentCount: 2,
      incomeAfterVatMinor: 3,
      yearToDate: {
        from: "2026-01-01T00:00:00.000Z",
        to: AS_OF.toISOString(),
        status: "available",
        reason: null,
        gcGrossMinor: 4005,
        gcVatMinor: 669,
        gcExVatMinor: 3336,
        commissionMinor: 5024,
        paymentCount: 3,
        incomeAfterVatMinor: 8360,
      },
    });
    // VAT rounded from total gross would be 668, not the correct per-payment 669.
    expect(result.months[11].yearToDate?.gcVatMinor).not.toBe(668);
    expect(result.months[10].incomeAfterVatMinor).toBe(8357);
    expect(
      result.months[11].comparisons?.previousMonth.incomeAfterVatMinor
    ).toBe(8357);
    expect(
      result.months[11].comparisons?.previousYear.incomeAfterVatMinor
    ).toBe(5101);
    expect(f.readers.payments).toHaveBeenCalledTimes(1);
    expect(f.readers.commissions).toHaveBeenCalledTimes(1);
    expect(f.db.select).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toMatch(
      /NOV-A|DEC-B|PRIOR-YEAR|commissionByCurrency|grossIncomeMinor/
    );
  });

  it("directly aggregates a later recorded Jan-to-date subset without treating earlier unavailable months as zero", async () => {
    const result = await fixture(
      [payment("NOV", 3999, "2026-11-02T12:00:00.000Z")],
      [
        commission("2.00", "2026-01-02T12:00:00.000Z"),
        commission("50.25", "2026-11-02T12:00:00.000Z"),
      ]
    ).read();
    expect(result).toMatchObject({
      coverage: "recorded_evidence_only",
      gcCoverage: "recorded_history_unverified",
      gcSource: "portal_recorded_payments",
    });
    expect(result.months[0].yearToDate).toMatchObject({
      status: "unavailable",
      gcReason: "no_recorded_payments",
      gcGrossMinor: null,
      incomeAfterVatMinor: null,
      commissionStatus: "available",
      commissionMinor: 200,
    });
    expect(result.months[9].yearToDate?.gcReason).toBe("no_recorded_payments");
    expect(result.months[10].yearToDate).toMatchObject({
      status: "available",
      gcGrossMinor: 3999,
      gcVatMinor: 667,
      gcExVatMinor: 3332,
      commissionMinor: 5225,
      incomeAfterVatMinor: 8557,
      paymentCount: 1,
    });
    expect(result.months[11]).toMatchObject({
      gcReason: "no_recorded_payments",
      incomeAfterVatMinor: null,
      yearToDate: {
        status: "available",
        commissionMinor: 5225,
        incomeAfterVatMinor: 8557,
        paymentCount: 1,
      },
    });
  });

  it.each([
    [
      "missing amount",
      [payment("BAD", null, "2026-02-02T12:00:00.000Z")],
      "missing_payment_evidence",
    ],
    [
      "fractional amount",
      [payment("BAD", 1.5, "2026-02-02T12:00:00.000Z")],
      "missing_payment_evidence",
    ],
    [
      "conflicting amount",
      [
        payment("BAD", 3, "2026-02-02T12:00:00.000Z"),
        payment("BAD", 4, "2026-02-02T12:00:00.000Z"),
      ],
      "conflicting_payment_evidence",
    ],
    [
      "conflicting dates",
      [
        payment("BAD", 3, "2026-02-02T12:00:00.000Z"),
        payment("BAD", 3, "2025-12-02T12:00:00.000Z"),
      ],
      "conflicting_payment_dates",
    ],
  ] as const)(
    "withholds all later cumulative GC and income after %s, not unrelated monthly money or commission",
    async (_label, bad, reason) => {
      const result = await fixture(
        [
          payment("JAN", 3, "2026-01-02T12:00:00.000Z"),
          ...bad,
          payment("MARCH", 3, "2026-03-02T12:00:00.000Z"),
          payment("DEC", 3),
        ],
        [
          commission("1.01", "2026-01-02T12:00:00.000Z"),
          commission("-0.01", "2026-02-02T12:00:00.000Z"),
        ]
      ).read();
      expect(result.months[0].yearToDate).toMatchObject({
        status: "available",
        incomeAfterVatMinor: 103,
      });
      expect(result.months[1].gcReason).toBe(reason);
      expect(result.months[2]).toMatchObject({
        status: "available",
        incomeAfterVatMinor: 2,
      });
      expect(result.months[11]).toMatchObject({
        status: "available",
        incomeAfterVatMinor: 2,
      });
      for (const month of result.months.slice(1)) {
        expect(month.yearToDate).toMatchObject({
          status: "unavailable",
          reason,
          gcStatus: "unavailable",
          gcReason: reason,
          gcGrossMinor: null,
          gcVatMinor: null,
          gcExVatMinor: null,
          paymentCount: null,
          incomeAfterVatMinor: null,
          commissionStatus: "available",
          commissionReason: null,
          commissionMinor: 100,
        });
      }
    }
  );

  it("preserves the core's fail-closed invalid-date policy across the evidence union while retaining independent shares", async () => {
    const result = await fixture(
      [payment("BAD-DATE", 3, "2026-02-30T12:00:00.000Z"), payment("DEC", 3)],
      [commission("1.01", "2026-01-02T12:00:00.000Z")]
    ).read();
    for (const month of result.months) {
      expect(month.yearToDate).toMatchObject({
        gcReason: "invalid_date_evidence",
        gcGrossMinor: null,
        incomeAfterVatMinor: null,
        commissionStatus: "available",
        commissionMinor: 101,
      });
    }
    expect(result.months[11].gcReason).toBe("invalid_date_evidence");
  });

  it("withholds only cumulative saved shares and combined income after an invalid earlier share", async () => {
    const result = await fixture(
      [payment("JAN", 3, "2026-01-02T12:00:00.000Z"), payment("DEC", 3)],
      [commission(null, "2026-02-02T12:00:00.000Z"), commission("0.01")]
    ).read();
    expect(result.months[0].yearToDate?.status).toBe("available");
    expect(result.months[11]).toMatchObject({
      status: "available",
      commissionMinor: 1,
      incomeAfterVatMinor: 3,
      yearToDate: {
        status: "unavailable",
        gcStatus: "available",
        gcGrossMinor: 6,
        gcVatMinor: 2,
        gcExVatMinor: 4,
        paymentCount: 2,
        commissionReason: "invalid_commission",
        commissionMinor: null,
        incomeAfterVatMinor: null,
      },
    });
  });

  it.each(["payments", "commissions"] as const)(
    "keeps independent evidence after a %s outage and never blends it as zero",
    async source => {
      const f = fixture(
        [payment("JAN", 3, "2026-01-02T12:00:00.000Z"), payment("DEC", 3)],
        [commission("1.01", "2026-01-02T12:00:00.000Z"), commission("-0.01")]
      );
      f.readers[source].mockRejectedValue(
        new Error("private diagnostic must not escape")
      );
      const result = await f.read();
      const running = result.months[11].yearToDate!;
      expect(running).toMatchObject({
        status: "unavailable",
        reason: "unavailable",
        incomeAfterVatMinor: null,
      });
      if (source === "payments") {
        expect(running).toMatchObject({
          gcStatus: "unavailable",
          gcGrossMinor: null,
          paymentCount: null,
          commissionStatus: "available",
          commissionMinor: 100,
        });
      } else {
        expect(running).toMatchObject({
          gcStatus: "available",
          gcGrossMinor: 6,
          gcVatMinor: 2,
          gcExVatMinor: 4,
          paymentCount: 2,
          commissionStatus: "unavailable",
          commissionMinor: null,
        });
      }
      expect(result.months[11].incomeAfterVatMinor).toBeNull();
      expect(f.readers.payments).toHaveBeenCalledTimes(1);
      expect(f.readers.commissions).toHaveBeenCalledTimes(1);
      expect(f.db.select).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).not.toContain("private diagnostic");
    }
  );

  it("matches the shared core and income adapter for every monthly, comparison and direct cumulative window without rereading", async () => {
    const duplicate = payment("NOV", 3999, "2026-11-02T12:00:00.000Z");
    const f = fixture(
      [
        duplicate,
        { ...duplicate },
        payment("JAN", 3, "2026-01-02T12:00:00.000Z"),
        payment("DEC", 3),
        payment("EUR", 99999, undefined, "EUR"),
        payment("PRIOR", 3, "2025-12-02T12:00:00.000Z"),
      ],
      [
        commission("50.25", "2026-11-02T12:00:00.000Z", "EUR"),
        commission("-0.01"),
        commission("0.01", "2025-12-02T12:00:00.000Z"),
      ]
    );
    const result = await f.read();
    const evidence: RecordedFinanceRead = {
      payments: {
        ok: true,
        rows: await f.readers.payments.mock.results[0].value,
      },
      commissions: {
        ok: true,
        rows: await f.readers.commissions.mock.results[0].value,
      },
    };
    for (const month of result.months) {
      expect(month.yearToDate?.from).toBe("2026-01-01T00:00:00.000Z");
      expect(month.yearToDate?.to).toBe(month.to);
      for (const window of [
        month,
        month.yearToDate!,
        ...Object.values(month.comparisons ?? {}),
      ]) {
        if (!window.to) continue;
        const summary = aggregateRecordedFinance(evidence, {
          from: new Date(window.from),
          to: new Date(window.to),
        });
        const income = financialsIncomeFromRecordedSummary(summary);
        expect(window).toMatchObject({
          status: income.available ? "available" : "unavailable",
          reason:
            summary.gc.reason ?? summary.commission.reason ?? income.reason,
          gcStatus: summary.gc.status,
          gcReason: summary.gc.reason,
          gcGrossMinor: summary.gc.grossMinor,
          gcVatMinor: summary.gc.vatMinor,
          gcExVatMinor: summary.gc.exVatMinor,
          paymentCount: summary.gc.paymentCount,
          excludedNonGbpPaymentCount: summary.gc.excludedNonGbpPaymentCount,
          commissionStatus: summary.commission.status,
          commissionReason: summary.commission.reason,
          commissionMinor: summary.commission.minor,
          incomeAfterVatMinor: income.incomeAfterVatMinor,
        });
      }
    }
    expect(result.months[11].yearToDate?.excludedNonGbpPaymentCount).toBe(1);
    expect(f.readers.payments).toHaveBeenCalledTimes(1);
    expect(f.readers.commissions).toHaveBeenCalledTimes(1);
    expect(f.readers.commissions.mock.calls[0][0]).toEqual(
      f.readers.payments.mock.calls[0][0]
    );
    expect(f.readers.payments.mock.calls[0][0]).toEqual([
      {
        from: new Date("2025-12-01T00:00:00.000Z"),
        to: new Date("2025-12-04T16:00:00.987Z"),
      },
      { from: new Date("2026-01-01T00:00:00.000Z"), to: AS_OF },
    ]);
    expect(f.db.select).not.toHaveBeenCalled();
  });

  it("withholds adapter overflow while retaining each independently valid source", async () => {
    const result = await fixture(
      [payment("DEC", 3)],
      [commission("90071992547409.91")]
    ).read();
    for (const window of [result.months[11], result.months[11].yearToDate!]) {
      expect(window).toMatchObject({
        status: "unavailable",
        reason: "unavailable",
        gcStatus: "available",
        gcExVatMinor: 2,
        commissionStatus: "available",
        commissionMinor: Number.MAX_SAFE_INTEGER,
        incomeAfterVatMinor: null,
      });
    }
  });

  it("does not clamp a valid negative recorded running income to zero", async () => {
    const result = await fixture(
      [payment("DEC", 3)],
      [commission("-0.03")]
    ).read();
    expect(result.months[11].incomeAfterVatMinor).toBe(-1);
    expect(result.months[11].yearToDate).toMatchObject({
      status: "available",
      gcExVatMinor: 2,
      commissionMinor: -3,
      incomeAfterVatMinor: -1,
    });
  });
});

describe("HQ Portal cumulative London boundaries and bounded lifecycle", () => {
  it("does not carry current totals into any future month or future year, including the exact London opening instant", async () => {
    const f = fixture(
      [payment("JUNE", 3, "2026-06-02T12:00:00.000Z")],
      [commission("0.01", "2026-06-02T12:00:00.000Z")],
      new Date("2026-06-30T23:00:00.000Z")
    );
    const result = await f.read();
    expect(result.months[5].yearToDate?.incomeAfterVatMinor).toBe(3);
    for (const month of result.months.slice(6)) {
      expect(month).toMatchObject({
        status: "not_started",
        reason: "period_not_started",
        to: null,
        gcGrossMinor: null,
        commissionMinor: null,
        incomeAfterVatMinor: null,
      });
      expect(month.yearToDate).toBeUndefined();
    }
    f.readers.payments.mockClear();
    f.readers.commissions.mockClear();
    const future = await f.read(2027);
    expect(
      future.months.every(
        m => m.status === "not_started" && m.yearToDate === undefined
      )
    ).toBe(true);
    expect(f.readers.payments).not.toHaveBeenCalled();
    expect(f.readers.commissions).not.toHaveBeenCalled();
  });

  it("resets London January 1 across a year change without including prior-year comparison amounts in the running total", async () => {
    const f = fixture(
      [
        payment("OLD", 3, "2026-12-31T23:59:59.999Z"),
        payment("NEW", 3, "2027-01-01T00:00:00.000Z"),
        payment("PRIOR-COMP", 3, "2026-01-01T00:00:00.000Z"),
      ],
      [
        commission("0.01", "2026-12-31T23:59:59.999Z"),
        commission("-0.01", "2027-01-01T00:00:00.000Z"),
      ],
      new Date("2027-01-01T00:00:00.001Z")
    );
    const result = await f.read(2027);
    expect(result.months[0].yearToDate).toMatchObject({
      from: "2027-01-01T00:00:00.000Z",
      to: "2027-01-01T00:00:00.001Z",
      gcGrossMinor: 3,
      gcExVatMinor: 2,
      commissionMinor: -1,
      paymentCount: 1,
      incomeAfterVatMinor: 1,
    });
    expect(result.months.slice(1).every(m => m.yearToDate === undefined)).toBe(
      true
    );
    expect(f.readers.payments.mock.calls[0][0]).toEqual([
      {
        from: new Date("2026-01-01T00:00:00.000Z"),
        to: new Date("2026-01-01T00:00:00.001Z"),
      },
      {
        from: new Date("2026-12-01T00:00:00.000Z"),
        to: new Date("2026-12-01T00:00:00.001Z"),
      },
      {
        from: new Date("2027-01-01T00:00:00.000Z"),
        to: new Date("2027-01-01T00:00:00.001Z"),
      },
    ]);
    const past = await f.read(2026);
    expect(past.months[11].yearToDate).toMatchObject({
      from: "2026-01-01T00:00:00.000Z",
      to: "2027-01-01T00:00:00.000Z",
      gcGrossMinor: 6,
      paymentCount: 2,
      commissionMinor: 1,
      incomeAfterVatMinor: 5,
    });
  });

  it("has no cumulative reads at the exact January 1 opening instant", async () => {
    const f = fixture([], [], new Date("2027-01-01T00:00:00.000Z"));
    const result = await f.read(2027);
    expect(
      result.months.every(
        m => m.status === "not_started" && m.yearToDate === undefined
      )
    ).toBe(true);
    expect(f.readers.payments).not.toHaveBeenCalled();
    expect(f.readers.commissions).not.toHaveBeenCalled();
    expect(f.guard).toHaveBeenCalledTimes(2);
  });

  it("clips direct cumulative cutoffs at London BST month starts and includes both autumn repeated hours once", async () => {
    const result = await fixture(
      [
        payment("MARCH", 100, "2026-03-31T22:59:59.999Z"),
        payment("APRIL", 200, "2026-03-31T23:00:00.000Z"),
        payment("FOLD-A", 300, "2026-10-25T00:30:00.000Z"),
        payment("FOLD-B", 400, "2026-10-25T01:30:00.000Z"),
      ],
      [commission("0.01", "2026-03-31T23:00:00.000Z")]
    ).read();
    expect(result.months[2].yearToDate).toMatchObject({
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-03-31T23:00:00.000Z",
      gcGrossMinor: 100,
      paymentCount: 1,
      commissionMinor: 0,
    });
    expect(result.months[3].yearToDate).toMatchObject({
      to: "2026-04-30T23:00:00.000Z",
      gcGrossMinor: 300,
      gcExVatMinor: 250,
      commissionMinor: 1,
      incomeAfterVatMinor: 251,
      paymentCount: 2,
    });
    expect(result.months[9].yearToDate).toMatchObject({
      to: "2026-11-01T00:00:00.000Z",
      gcGrossMinor: 1000,
      gcVatMinor: 167,
      gcExVatMinor: 833,
      commissionMinor: 1,
      incomeAfterVatMinor: 834,
      paymentCount: 4,
    });
  });

  it("retains exact elapsed BST comparison bounds and withholds unmatched comparison income", async () => {
    const f = fixture([], [], new Date("2026-10-26T12:00:00.000Z"));
    const result = await f.read();
    const october = result.months[9];
    expect(october.from).toBe("2026-09-30T23:00:00.000Z");
    expect(october.yearToDate?.to).toBe("2026-10-26T12:00:00.000Z");
    expect(october.comparisons?.previousMonth).toMatchObject({
      from: "2026-08-31T23:00:00.000Z",
      to: "2026-09-26T12:00:00.000Z",
    });
    for (const prior of Object.values(october.comparisons!))
      expect(Date.parse(prior.to!) - Date.parse(prior.from)).toBe(
        Date.parse(october.to!) - Date.parse(october.from)
      );
    const march = await fixture(
      [],
      [],
      new Date("2026-03-31T12:00:00.000Z")
    ).read();
    expect(march.months[2].comparisons?.previousMonth).toMatchObject({
      status: "unavailable",
      reason: "unmatched_elapsed_window",
      to: null,
      incomeAfterVatMinor: null,
    });
  });

  it("excludes cutoff rows for current, matched and cumulative windows without broadening the evidence read", async () => {
    const f = fixture(
      [
        payment("BEFORE", 3, "2026-12-04T16:00:00.986Z"),
        payment("AT", 600, AS_OF.toISOString()),
        payment("AFTER", 1200, "2026-12-04T16:00:00.988Z"),
        payment("PRIOR-BEFORE", 3, "2026-11-04T16:00:00.986Z"),
        payment("PRIOR-AT", 3, "2026-11-04T16:00:00.987Z"),
      ],
      [
        commission("-0.01", "2026-12-04T16:00:00.986Z"),
        commission("100.00", AS_OF.toISOString()),
      ]
    );
    const result = await f.read();
    expect(result.asOf).toBe(AS_OF.toISOString());
    expect(result.months[11]).toMatchObject({
      gcGrossMinor: 3,
      commissionMinor: -1,
      incomeAfterVatMinor: 1,
      yearToDate: {
        to: AS_OF.toISOString(),
        gcGrossMinor: 9,
        gcVatMinor: 3,
        paymentCount: 3,
        incomeAfterVatMinor: 5,
      },
    });
    expect(result.months[11].comparisons?.previousMonth).toMatchObject({
      gcGrossMinor: 3,
      paymentCount: 1,
      incomeAfterVatMinor: 2,
    });
    expect(f.readers.payments).toHaveBeenCalledTimes(1);
  });

  it("keeps the five-minute production cutoff for running income without rounding explicit test clocks", async () => {
    vi.spyOn(Date, "now").mockReturnValue(
      new Date("2026-12-04T16:04:59.987Z").getTime()
    );
    const f = fixture(
      [
        payment("IN", 3, "2026-12-04T15:59:59.999Z"),
        payment("AT", 600, "2026-12-04T16:00:00.000Z"),
      ],
      [commission("-0.01", "2026-12-04T15:59:59.999Z")]
    );
    const { now: _now, ...production } = f.options;
    const result = await readHqPortalFinance({ year: 2026 }, production);
    expect(result.asOf).toBe("2026-12-04T16:00:00.000Z");
    expect(result.months[11].yearToDate).toMatchObject({
      to: result.asOf,
      gcGrossMinor: 3,
      incomeAfterVatMinor: 1,
    });
  });

  it("keeps all twelve cumulative scaffolds and worst-case numeric values inside the unchanged 32KiB budget", async () => {
    const dates = Array.from(
      { length: 12 },
      (_, i) => `2026-${String(i + 1).padStart(2, "0")}-02T12:00:00.000Z`
    );
    dates.push("2025-12-02T12:00:00.000Z");
    const f = fixture(
      dates.map((at, i) => payment(`ROW-${i}`, 600_000_000_000_003, at)),
      dates.map(at => commission("100000000000.01", at))
    );
    const result = await f.read();
    expect(result.months.every(m => m.yearToDate?.status === "available")).toBe(
      true
    );
    expect(
      Buffer.byteLength(JSON.stringify(result), "utf8")
    ).toBeLessThanOrEqual(32_768);
    expect(f.readers.payments).toHaveBeenCalledTimes(1);
    expect(f.readers.commissions).toHaveBeenCalledTimes(1);
    for (const month of createHqPortalFinanceResult({ year: 2026 }, AS_OF)
      .months) {
      expect(month.yearToDate).toMatchObject({
        status: "unavailable",
        incomeAfterVatMinor: null,
        from: "2026-01-01T00:00:00.000Z",
        to: month.to,
      });
    }
  });
});
