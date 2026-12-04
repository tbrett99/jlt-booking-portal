import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  readHqPortalFinance,
  type HqPortalFinanceRange,
} from "./management-hq-portal-finance";
import {
  aggregateRecordedFinance,
  type RecordedCommissionRow,
  type RecordedFinanceRange,
  type RecordedFinanceRead,
  type RecordedPaymentRow,
} from "./recorded-finance-summary";

// Synthetic local evidence only: no operational modules, provider mocks or DB.
const AS_OF = new Date("2026-12-04T16:00:00.987Z");
const range = (from: string, to: string): RecordedFinanceRange => ({
  from: new Date(from),
  to: new Date(to),
});
const NOVEMBER = range("2026-11-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
const DECEMBER = range("2026-12-01T00:00:00.000Z", AS_OF.toISOString());
const YEAR_TO_DATE = range("2026-01-01T00:00:00.000Z", AS_OF.toISOString());
const payment = (
  paymentId: string,
  occurredAt: Date | string,
  amount: number | null = 3,
  currency: string | null = "GBP"
): RecordedPaymentRow => ({ paymentId, amount, currency, occurredAt });
const share = (
  createdAt = "2026-11-02T12:00:00.000Z",
  jlt20: string | number | null = "1.01",
  currency = "EUR"
): RecordedCommissionRow => ({ createdAt, jlt20, currency });
const evidence = (
  payments: RecordedPaymentRow[],
  commissions: RecordedCommissionRow[] = []
): RecordedFinanceRead => ({
  payments: { ok: true, rows: payments },
  commissions: { ok: true, rows: commissions },
});
const summarize = (
  payments: RecordedPaymentRow[],
  window = NOVEMBER,
  commissions: RecordedCommissionRow[] = []
) => aggregateRecordedFinance(evidence(payments, commissions), window);
const ONE_PAYMENT = {
  status: "available",
  reason: null,
  grossMinor: 3,
  vatMinor: 1,
  exVatMinor: 2,
  paymentCount: 1,
  excludedNonGbpPaymentCount: 0,
};
const CONFLICTING_DATES = {
  status: "unavailable",
  reason: "conflicting_payment_dates",
  grossMinor: null,
  vatMinor: null,
  exVatMinor: null,
  paymentCount: null,
  excludedNonGbpPaymentCount: null,
};

function inRanges(at: Date | string, ranges: readonly HqPortalFinanceRange[]) {
  const time = new Date(at).getTime();
  // Malformed timestamps reach the real validator, rather than disappearing.
  return (
    !Number.isFinite(time) ||
    ranges.some(r => time >= r.from.getTime() && time < r.to.getTime())
  );
}
function fixture(
  payments: RecordedPaymentRow[] = [],
  commissions: RecordedCommissionRow[] = [],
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
      throw new Error(
        "Database access is forbidden in period-membership tests"
      );
    }),
  };
  const guard = vi.fn(async () => {});
  return {
    db,
    readers,
    guard,
    read: (year = 2026) =>
      readHqPortalFinance({ year }, { db, guard, now: () => now, readers }),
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
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network access is forbidden in period-membership tests");
    })
  );
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("recorded payment membership across all saved dates", () => {
  it("deduplicates exact timestamps represented as both Date and ISO copies", () => {
    expect(
      summarize([
        payment("SYNTH-ONE", "2026-11-02T12:00:00.000Z"),
        payment("SYNTH-ONE", new Date("2026-11-02T12:00:00.000Z")),
        payment("SYNTH-ONE", "2026-11-02T12:00:00Z"),
      ]).gc
    ).toEqual(ONE_PAYMENT);
  });

  it("counts different valid dates inside the same month exactly once", () => {
    const rows = [
      payment("SYNTH-ONE", "2026-11-01T00:00:00.000Z"),
      payment("SYNTH-ONE", "2026-11-17T12:00:00.000Z"),
      payment("SYNTH-ONE", "2026-11-30T23:59:59.999Z"),
    ];
    expect(summarize(rows).gc).toEqual(ONE_PAYMENT);
    expect(summarize(rows, YEAR_TO_DATE).gc).toEqual(ONE_PAYMENT);
  });

  it("counts dates in different months inside a full year exactly once", () => {
    const rows = [
      payment("SYNTH-YEAR", "2026-01-01T00:00:00.000Z"),
      payment("SYNTH-YEAR", "2026-06-02T12:00:00.000Z"),
      payment("SYNTH-YEAR", "2026-12-31T23:59:59.999Z"),
    ];
    expect(
      summarize(
        rows,
        range("2026-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z")
      ).gc
    ).toEqual(ONE_PAYMENT);
  });

  it("deduplicates multiple copies per identity and extracts VAT separately for each 3p payment", () => {
    const rows = [
      payment("SYNTH-A", "2026-11-02T12:00:00.000Z"),
      payment("SYNTH-A", "2026-11-03T12:00:00.000Z"),
      payment("SYNTH-A", "2026-11-03T12:00:00.000Z"),
      payment("SYNTH-B", "2026-11-04T12:00:00.000Z"),
      payment("SYNTH-B", "2026-11-05T12:00:00.000Z"),
      payment("SYNTH-B", "2026-11-05T12:00:00.000Z"),
    ];
    const before = JSON.stringify(rows);
    expect(summarize(rows).gc).toEqual({
      ...ONE_PAYMENT,
      grossMinor: 6,
      vatMinor: 2,
      exVatMinor: 4,
      paymentCount: 2,
    });
    // Rounding once on combined gross would produce only 1p VAT.
    expect(summarize(rows).gc.vatMinor).not.toBe(1);
    expect(JSON.stringify(rows)).toBe(before);
  });

  it("never chooses first, last, earliest or latest as a canonical date, regardless of copy order", () => {
    const rows = [
      payment("SYNTH-ORDER", "2026-01-02T12:00:00.000Z"),
      payment("SYNTH-ORDER", "2026-11-02T12:00:00.000Z"),
      payment("SYNTH-ORDER", "2026-12-02T12:00:00.000Z"),
    ];
    for (const order of [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ]) {
      const permuted = order.map(i => rows[i]);
      expect(summarize(permuted, YEAR_TO_DATE).gc).toEqual(ONE_PAYMENT);
      expect(summarize(permuted, NOVEMBER).gc).toEqual(CONFLICTING_DATES);
      expect(summarize(permuted, DECEMBER).gc).toEqual(CONFLICTING_DATES);
    }
  });

  it("ignores a group with no dates inside, even when its dates surround the entire window", () => {
    expect(
      summarize([
        payment("SYNTH-OUTSIDE", "2026-10-31T23:59:59.999Z", null),
        payment("SYNTH-OUTSIDE", "2026-12-01T00:00:00.000Z", 9, "USD"),
        payment("SYNTH-INSIDE", "2026-11-02T12:00:00.000Z"),
      ]).gc
    ).toEqual(ONE_PAYMENT);
  });

  it("reports no recorded payments, not zero or a date conflict, when every group is outside", () => {
    expect(
      summarize([
        payment("SYNTH-OUTSIDE", "2026-10-31T23:59:59.999Z"),
        payment("SYNTH-OUTSIDE", "2026-12-01T00:00:00.000Z"),
      ]).gc
    ).toEqual({
      status: "unavailable",
      reason: "no_recorded_payments",
      grossMinor: null,
      vatMinor: null,
      exVatMinor: null,
      paymentCount: null,
      excludedNonGbpPaymentCount: 0,
    });
  });

  it.each([
    ["inclusive start", "2026-10-31T23:59:59.999Z", "2026-11-01T00:00:00.000Z"],
    ["exclusive end", "2026-11-30T23:59:59.999Z", "2026-12-01T00:00:00.000Z"],
  ])(
    "withholds a group straddling the exact %s by one millisecond",
    (_label, before, at) => {
      expect(
        summarize([payment("SYNTH-EDGE", before), payment("SYNTH-EDGE", at)]).gc
      ).toEqual(CONFLICTING_DATES);
    }
  );

  it("withholds a duplicate straddling the exact current partial cutoff rather than rounding milliseconds", () => {
    expect(
      summarize(
        [
          payment("SYNTH-CUTOFF", "2026-12-04T16:00:00.986Z"),
          payment("SYNTH-CUTOFF", AS_OF.toISOString()),
        ],
        DECEMBER
      ).gc
    ).toEqual(CONFLICTING_DATES);
  });

  it.each([
    {
      label: "inconsistent amounts",
      rows: [
        payment("SYNTH-BAD", "2026-11-02T12:00:00.000Z", 3),
        payment("SYNTH-BAD", "2026-11-03T12:00:00.000Z", 4),
      ],
      reason: "conflicting_payment_evidence",
    },
    {
      label: "inconsistent currencies",
      rows: [
        payment("SYNTH-BAD", "2026-11-02T12:00:00.000Z"),
        payment("SYNTH-BAD", "2026-11-03T12:00:00.000Z", 3, "EUR"),
      ],
      reason: "conflicting_payment_evidence",
    },
    {
      label: "missing amounts on every copy",
      rows: [
        payment("SYNTH-BAD", "2026-11-02T12:00:00.000Z", null),
        payment("SYNTH-BAD", "2026-11-03T12:00:00.000Z", null),
      ],
      reason: "missing_payment_evidence",
    },
    {
      label: "malformed non-null amount on one copy",
      rows: [
        payment("SYNTH-BAD", "2026-11-02T12:00:00.000Z"),
        payment("SYNTH-BAD", "2026-11-03T12:00:00.000Z", 1.5),
      ],
      reason: "missing_payment_evidence",
    },
  ])(
    "does not relax $label merely because all dates are inside",
    ({ rows, reason }) => {
      const result = summarize(
        [...rows, payment("SYNTH-GOOD", "2026-11-04T12:00:00.000Z")],
        NOVEMBER,
        [share()]
      );
      expect(result.gc).toEqual({ ...CONFLICTING_DATES, reason });
      expect(result.commission).toEqual({
        status: "available",
        reason: null,
        minor: 101,
      });
    }
  );

  it("retains the existing nonconflicting-copy rule for missing immutable fields across inside dates", () => {
    expect(
      summarize([
        payment("SYNTH-FILL", "2026-11-02T12:00:00.000Z", null),
        payment("SYNTH-FILL", "2026-11-03T12:00:00.000Z", 3, null),
      ]).gc
    ).toEqual(ONE_PAYMENT);
  });

  it("excludes each known foreign identity once across different inside dates without conversion", () => {
    expect(
      summarize([
        payment("SYNTH-GBP", "2026-11-02T12:00:00.000Z"),
        payment("SYNTH-GBP", "2026-11-03T12:00:00.000Z"),
        payment("SYNTH-EUR", "2026-11-02T12:00:00.000Z", 99999, "EUR"),
        payment("SYNTH-EUR", "2026-11-03T12:00:00.000Z", 99999, "EUR"),
        payment("SYNTH-USD", "2026-11-04T12:00:00.000Z", 88888, "USD"),
        payment("SYNTH-USD", "2026-11-05T12:00:00.000Z", 88888, "USD"),
      ]).gc
    ).toEqual({ ...ONE_PAYMENT, excludedNonGbpPaymentCount: 2 });
  });

  it("does not hide a foreign date straddle as a confirmed monthly exclusion", () => {
    const rows = [
      payment("SYNTH-EUR", "2026-11-02T12:00:00.000Z", 99999, "EUR"),
      payment("SYNTH-EUR", "2026-12-02T12:00:00.000Z", 99999, "EUR"),
    ];
    expect(summarize(rows).gc).toEqual(CONFLICTING_DATES);
    expect(summarize(rows, YEAR_TO_DATE).gc).toEqual({
      ...ONE_PAYMENT,
      grossMinor: 0,
      vatMinor: 0,
      exVatMinor: 0,
      paymentCount: 0,
      excludedNonGbpPaymentCount: 1,
    });
  });

  it.each([
    "not-an-instant",
    "2026-11-31T12:00:00.000Z",
    "2026-11-02 12:00:00",
    new Date(NaN),
  ])(
    "still fails closed on an invalid duplicate timestamp %s instead of salvaging a valid copy",
    bad => {
      const result = summarize(
        [
          payment("SYNTH-DATE", "2026-11-02T12:00:00.000Z"),
          payment("SYNTH-DATE", bad),
        ],
        NOVEMBER,
        [share()]
      );
      expect(result.gc).toEqual({
        ...CONFLICTING_DATES,
        reason: "invalid_date_evidence",
      });
      expect(result.commission).toEqual({
        status: "available",
        reason: null,
        minor: 101,
      });
    }
  );

  it("keeps empty recorded payments unavailable while successful empty commission remains zero", () => {
    expect(summarize([])).toEqual({
      gc: {
        ...CONFLICTING_DATES,
        reason: "no_recorded_payments",
        excludedNonGbpPaymentCount: 0,
      },
      commission: { status: "available", reason: null, minor: 0 },
    });
  });
});

describe("HQ reader uses direct period membership, not sums of monthly availability", () => {
  it("withholds both cross-month owners but publishes exact direct YTD once with independent saved commission", async () => {
    const f = fixture(
      [
        payment("SYNTH-CROSS-MONTH", "2026-11-02T12:00:00.000Z"),
        payment("SYNTH-CROSS-MONTH", "2026-12-02T12:00:00.000Z"),
        payment("SYNTH-CROSS-MONTH", "2026-12-02T12:00:00.000Z"),
        payment("SYNTH-OTHER", "2026-10-02T12:00:00.000Z"),
      ],
      [share(), share("2026-12-02T12:00:00.000Z", "-0.01", "USD")]
    );
    const result = await f.read();
    for (const [index, commissionMinor] of [
      [10, 101],
      [11, -1],
    ]) {
      expect(result.months[index]).toMatchObject({
        status: "unavailable",
        gcReason: "conflicting_payment_dates",
        gcGrossMinor: null,
        gcVatMinor: null,
        gcExVatMinor: null,
        paymentCount: null,
        incomeAfterVatMinor: null,
        commissionStatus: "available",
        commissionMinor,
      });
    }
    expect(result.months[10].yearToDate?.gcReason).toBe(
      "conflicting_payment_dates"
    );
    expect(result.months[11].yearToDate).toMatchObject({
      from: YEAR_TO_DATE.from.toISOString(),
      to: AS_OF.toISOString(),
      status: "available",
      reason: null,
      gcStatus: "available",
      gcReason: null,
      gcGrossMinor: 6,
      gcVatMinor: 2,
      gcExVatMinor: 4,
      paymentCount: 2,
      commissionMinor: 100,
      incomeAfterVatMinor: 104,
    });
    expect(result.months[9].gcGrossMinor).toBe(3);
    expect(f.readers.payments).toHaveBeenCalledTimes(1);
    expect(f.readers.commissions).toHaveBeenCalledTimes(1);
    expect(f.readers.payments.mock.calls[0][0]).toEqual([
      range("2025-12-01T00:00:00.000Z", "2025-12-04T16:00:00.987Z"),
      YEAR_TO_DATE,
    ]);
    expect(f.readers.commissions.mock.calls[0][0]).toEqual(
      f.readers.payments.mock.calls[0][0]
    );
    expect(f.db.select).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("SYNTH-");
  });

  it("still withholds cross-year duplicates in current YTD and the owning prior-year comparison", async () => {
    const result = await fixture(
      [
        payment("SYNTH-CROSS-YEAR", "2025-12-02T12:00:00.000Z"),
        payment("SYNTH-CROSS-YEAR", "2026-12-02T12:00:00.000Z"),
      ],
      [share("2026-12-02T12:00:00.000Z")]
    ).read();
    for (const window of [
      result.months[11],
      result.months[11].yearToDate!,
      result.months[11].comparisons!.previousYear,
    ]) {
      expect(window).toMatchObject({
        status: "unavailable",
        gcReason: "conflicting_payment_dates",
        gcGrossMinor: null,
        paymentCount: null,
        incomeAfterVatMinor: null,
        commissionStatus: "available",
      });
    }
    expect(result.months[11].yearToDate?.commissionMinor).toBe(101);
  });

  it("keeps a full previous month and YTD exact while its matched elapsed comparison straddles an exclusive cutoff", async () => {
    const result = await fixture([
      payment("SYNTH-ELAPSED", "2026-11-04T16:00:00.986Z"),
      payment("SYNTH-ELAPSED", "2026-11-04T16:00:00.987Z"),
    ]).read();
    expect(result.months[10]).toMatchObject({
      status: "available",
      gcGrossMinor: 3,
      paymentCount: 1,
    });
    expect(result.months[11].comparisons?.previousMonth).toMatchObject({
      to: "2026-11-04T16:00:00.987Z",
      gcReason: "conflicting_payment_dates",
      gcGrossMinor: null,
      incomeAfterVatMinor: null,
    });
    expect(result.months[11].yearToDate).toMatchObject({
      status: "available",
      gcGrossMinor: 3,
      gcVatMinor: 1,
      gcExVatMinor: 2,
      paymentCount: 1,
      incomeAfterVatMinor: 2,
    });
  });

  it("does not broaden the current evidence union beyond the exact partial cutoff to discover later copies", async () => {
    const f = fixture([
      payment("SYNTH-CURRENT", "2026-12-04T16:00:00.985Z"),
      payment("SYNTH-CURRENT", "2026-12-04T16:00:00.986Z"),
      payment("SYNTH-CURRENT", AS_OF.toISOString()),
      payment("SYNTH-CURRENT", "2026-12-04T16:00:00.988Z"),
    ]);
    const result = await f.read();
    for (const window of [result.months[11], result.months[11].yearToDate!]) {
      expect(window).toMatchObject({
        to: AS_OF.toISOString(),
        status: "available",
        gcGrossMinor: 3,
        gcVatMinor: 1,
        paymentCount: 1,
        incomeAfterVatMinor: 2,
      });
    }
    expect(await f.readers.payments.mock.results[0].value).toHaveLength(2);
    expect(f.readers.payments).toHaveBeenCalledTimes(1);
    expect(f.db.select).not.toHaveBeenCalled();
  });

  it("uses London BST month ends: a March/April straddle withholds both months but not April YTD", async () => {
    const result = await fixture([
      payment("SYNTH-BST", "2026-03-31T22:59:59.999Z"),
      payment("SYNTH-BST", "2026-03-31T23:00:00.000Z"),
    ]).read();
    expect(result.months[2]).toMatchObject({
      to: "2026-03-31T23:00:00.000Z",
      gcReason: "conflicting_payment_dates",
    });
    expect(result.months[3]).toMatchObject({
      from: "2026-03-31T23:00:00.000Z",
      gcReason: "conflicting_payment_dates",
    });
    expect(result.months[2].yearToDate?.gcReason).toBe(
      "conflicting_payment_dates"
    );
    expect(result.months[3].yearToDate).toMatchObject({
      to: "2026-04-30T23:00:00.000Z",
      status: "available",
      gcGrossMinor: 3,
      gcVatMinor: 1,
      paymentCount: 1,
      incomeAfterVatMinor: 2,
    });
  });

  it("counts the two distinct autumn repeated-hour instants once when both belong to the same London month", async () => {
    const result = await fixture([
      payment("SYNTH-FOLD", "2026-10-25T00:30:00.000Z"),
      payment("SYNTH-FOLD", "2026-10-25T01:30:00.000Z"),
    ]).read();
    for (const window of [result.months[9], result.months[9].yearToDate!]) {
      expect(window).toMatchObject({
        status: "available",
        gcGrossMinor: 3,
        gcVatMinor: 1,
        gcExVatMinor: 2,
        paymentCount: 1,
        incomeAfterVatMinor: 2,
      });
    }
    expect(result.months[9]).toMatchObject({
      from: "2026-09-30T23:00:00.000Z",
      to: "2026-11-01T00:00:00.000Z",
    });
  });

  it("fails closed through the actual reader on malformed duplicate dates without erasing independent commission", async () => {
    const result = await fixture(
      [
        payment("SYNTH-INVALID", "2026-12-02T12:00:00.000Z"),
        payment("SYNTH-INVALID", "not-an-instant"),
      ],
      [share("2026-12-02T12:00:00.000Z")]
    ).read();
    for (const window of [result.months[11], result.months[11].yearToDate!]) {
      expect(window).toMatchObject({
        gcReason: "invalid_date_evidence",
        gcGrossMinor: null,
        incomeAfterVatMinor: null,
        commissionStatus: "available",
        commissionMinor: 101,
      });
    }
  });
});
