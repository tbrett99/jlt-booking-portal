import { describe, expect, it } from "vitest";
import {
  HQ_HISTORY_DEFINITIONS,
  HQ_HISTORY_METRICS,
  HQ_HISTORY_MAX_RECORD_BYTES,
  emptyHqHistoricalBaseline,
  editableHqHistoryMonths,
  hqHistoryClientSaveSchema,
  hqHistoricalBaselineSchema,
  hqHistorySubtotals,
  validateHqHistorySave,
  compareHq2027ToManual2026,
  type HqHistoricalBaseline,
  type HqHistoryActualMonth,
} from "../shared/management-hq-history";

function save() {
  return {
    year: 2026 as const,
    expectedRevision: null,
    months: editableHqHistoryMonths(emptyHqHistoricalBaseline().months),
    reason: "Reviewed original report",
  };
}
function baseline(): HqHistoricalBaseline {
  const b = emptyHqHistoricalBaseline();
  Object.assign(b, {
    revision: 3,
    updatedAt: "2027-02-01T12:00:00.000Z",
    updatedBy: 7,
    reason: "Reviewed original source",
  });
  for (const metric of HQ_HISTORY_METRICS)
    Object.assign(b.months[0][metric], {
      value:
        metric === "bookingCount"
          ? 3
          : metric === "grossProfit"
            ? "-100.01"
            : "100.03",
      status: "user_confirmed",
      coverage: "full_month",
      definitionVersion: HQ_HISTORY_DEFINITIONS[metric],
      sourceReference: "January legacy report",
      changedRevision: 3,
      updatedAt: b.updatedAt,
      updatedBy: 7,
    });
  return b;
}
function actual(): HqHistoryActualMonth {
  const money = (knownSum: string) => ({
    knownSum,
    eligibleCount: 2,
    coveredCount: 2,
    missingCount: 0,
    estimatedCount: 0,
    actualRecordedCount: 2,
  });
  return {
    year: 2027,
    month: 1,
    scope: "company",
    currency: "GBP",
    calendarState: "completed",
    source: {
      status: "available",
      publishedVersion: 17,
      generationId: 4,
      observedThroughPeriodEnd: true,
      stale: false,
    },
    totals: {
      bookingCount: 4,
      grossSales: money("101.02"),
      grossProfit: money("-90.00"),
    },
    definitionVersions: { ...HQ_HISTORY_DEFINITIONS },
    scopeCompatible: {
      grossSales: true,
      bookingCount: true,
      grossProfit: true,
    },
  };
}
const compare = (b = baseline(), a = actual()) =>
  compareHq2027ToManual2026({
    baselineSelection: "manual_legacy",
    baseline: b,
    actual: a,
  });
describe("strict manual history schema", () => {
  it("initial state contains exactly 12 identified empty company GBP months, no figures", () => {
    const b = emptyHqHistoricalBaseline();
    expect(hqHistoricalBaselineSchema.safeParse(b).success).toBe(true);
    expect(b.months.map(m => m.month)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1)
    );
    expect(
      b.months.every(m => HQ_HISTORY_METRICS.every(k => m[k].value === null))
    ).toBe(true);
  });
  it.each([
    (s: ReturnType<typeof save>) => {
      (s as any).year = 2027;
    },
    (s: ReturnType<typeof save>) => {
      (s as any).currency = "USD";
    },
    (s: ReturnType<typeof save>) => {
      s.months.pop();
    },
    (s: ReturnType<typeof save>) => {
      s.months[1].month = 1;
    },
    (s: ReturnType<typeof save>) => {
      (s.months[0] as any).weekly = 1;
    },
    (s: ReturnType<typeof save>) => {
      (s.months[0].grossSales as any).updatedBy = 99;
    },
    (s: ReturnType<typeof save>) => {
      s.reason = "";
    },
    (s: ReturnType<typeof save>) => {
      s.reason = "unsafe\nreason";
    },
    (s: ReturnType<typeof save>) => {
      s.reason = "x".repeat(501);
    },
    (s: ReturnType<typeof save>) => {
      (s as any).actorId = 99;
    },
  ])("rejects unsupported/spoofed fields and bad shape", mutate => {
    const s = save();
    mutate(s);
    expect(hqHistoryClientSaveSchema.safeParse(s).success).toBe(false);
  });
  it.each([
    "1.001",
    "1e2",
    "01.00",
    "-1.00",
    "-0.00",
    1.1,
    "1000000000000000.00",
  ])("rejects noncanonical or negative gross sales %s", value => {
    const s = save();
    Object.assign(s.months[0].grossSales, {
      value,
      status: "provisional",
      coverage: "unknown",
      sourceReference: "Legacy",
    });
    expect(hqHistoryClientSaveSchema.safeParse(s).success).toBe(false);
  });
  it("zero, null and signed profit are distinct; source is mandatory for an entered cell", () => {
    const s = save();
    Object.assign(s.months[0].grossProfit, {
      value: "-0.01",
      status: "user_confirmed",
      coverage: "full_month",
      sourceReference: "Ledger",
    });
    Object.assign(s.months[0].bookingCount, {
      value: 0,
      status: "provisional",
      coverage: "unknown",
      sourceReference: "Ledger",
    });
    expect(hqHistoryClientSaveSchema.safeParse(s).success).toBe(true);
    expect(s.months[0].grossSales.value).toBeNull();
    s.months[0].grossProfit.sourceReference = " ";
    expect(hqHistoryClientSaveSchema.safeParse(s).success).toBe(false);
  });
  it.each([-1, 0.1, Number.MAX_SAFE_INTEGER + 1, "0"])(
    "counts must be nonnegative safe integers %s",
    value => {
      const s = save();
      Object.assign(s.months[0].bookingCount, {
        value,
        status: "provisional",
        coverage: "unknown",
        sourceReference: "Ledger",
      });
      expect(hqHistoryClientSaveSchema.safeParse(s).success).toBe(false);
    }
  );
  it("coverage dates must be paired, real, within month and full coverage exact", () => {
    const s = save(),
      cell = s.months[1].grossSales;
    Object.assign(cell, {
      value: "1.00",
      status: "provisional",
      coverage: "partial_month",
      sourceReference: "Ledger",
      coveredFrom: "2026-02-01",
      coveredToExclusive: "2026-02-15",
    });
    expect(hqHistoryClientSaveSchema.safeParse(s).success).toBe(true);
    cell.coveredToExclusive = "2026-02-29";
    expect(hqHistoryClientSaveSchema.safeParse(s).success).toBe(false);
    cell.coveredToExclusive = "2026-03-02";
    expect(hqHistoryClientSaveSchema.safeParse(s).success).toBe(false);
    cell.coveredToExclusive = null;
    expect(hqHistoryClientSaveSchema.safeParse(s).success).toBe(false);
    cell.coveredToExclusive = "2026-02-15";
    cell.coverage = "full_month";
    expect(hqHistoryClientSaveSchema.safeParse(s).success).toBe(false);
    cell.coveredToExclusive = "2026-03-01";
    expect(hqHistoryClientSaveSchema.safeParse(s).success).toBe(true);
  });
  it("rejects wrong metric definition, unsafe text and bounds whole document by UTF-8 bytes", () => {
    const s = save();
    s.months[0].grossSales.definitionVersion =
      HQ_HISTORY_DEFINITIONS.bookingCount as never;
    expect(hqHistoryClientSaveSchema.safeParse(s).success).toBe(false);
    s.months[0].grossSales.definitionVersion = "basis_unknown";
    s.months[0].grossSales.note = "<script>";
    expect(hqHistoryClientSaveSchema.safeParse(s).success).toBe(false);
    for (const month of s.months)
      for (const metric of HQ_HISTORY_METRICS) {
        month[metric].note = "界".repeat(500);
        month[metric].sourceReference = "界".repeat(200);
      }
    expect(new TextEncoder().encode(JSON.stringify(s)).length).toBeGreaterThan(
      HQ_HISTORY_MAX_RECORD_BYTES
    );
    expect(() => validateHqHistorySave({ ...s, actorId: 7 })).toThrow(
      "INPUT_INVALID"
    );
  });
});
describe("manual annual subtotals never stitch Orbit", () => {
  it("separates entered and comparable counts per metric; unknown/partial remains a subtotal", () => {
    const b = baseline();
    b.months[0].grossSales.coverage = "partial_month";
    b.months[0].grossProfit.definitionVersion = "basis_unknown";
    expect(hqHistorySubtotals(b)).toMatchObject({
      grossSales: {
        total: "100.03",
        enteredMonths: 1,
        comparableMonths: 0,
        fullYearAttested: false,
      },
      grossProfit: { total: "-100.01", enteredMonths: 1, comparableMonths: 0 },
      bookingCount: { total: "3", enteredMonths: 1, comparableMonths: 1 },
    });
    expect(
      hqHistorySubtotals(emptyHqHistoricalBaseline()).grossSales.total
    ).toBeNull();
  });
  it("requires all 12 confirmed same-basis full months for full-year attestation and exact count sums", () => {
    const b = baseline();
    b.months = Array.from({ length: 12 }, (_, index) => ({
      ...structuredClone(b.months[0]),
      month: index + 1,
    }));
    for (const month of b.months)
      month.bookingCount.value = Number.MAX_SAFE_INTEGER;
    const s = hqHistorySubtotals(b);
    expect(s.grossSales).toMatchObject({
      total: "1200.36",
      fullYearAttested: true,
      comparableMonths: 12,
    });
    expect(s.bookingCount.total).toBe(
      String(BigInt(Number.MAX_SAFE_INTEGER) * BigInt(12))
    );
    b.months[11].grossSales.status = "provisional";
    expect(hqHistorySubtotals(b).grossSales.fullYearAttested).toBe(false);
  });
});
describe("explicit 2027 same-month attested manual comparison", () => {
  it("exact signed deltas and rational percent keep manual revision and Orbit publication separate", () => {
    const result = compare();
    expect(result).toMatchObject({
      baselineSource: "manual_legacy",
      baselineYear: 2026,
      baselineRevision: 3,
      currentYear: 2027,
      month: 1,
      source: { publishedVersion: 17, generationId: 4 },
    });
    expect(result.metrics.grossSales).toMatchObject({
      delta: "0.99",
      percent: { numerator: "9900", denominator: "10003" },
    });
    expect(result.metrics.grossProfit).toMatchObject({
      delta: "10.01",
      percent: null,
      reasons: ["no_percentage_for_negative_baseline"],
    });
    expect(result.metrics.bookingCount.delta).toBe("1");
    expect(result.warnings.join(" ")).toContain("not Orbit verified");
    expect(result).not.toHaveProperty("bookings");
    expect(result).not.toHaveProperty("weekly");
  });
  it.each(["partial_month", "unknown"] as const)(
    "%s manual coverage suppresses arithmetic only for affected metric",
    coverage => {
      const b = baseline();
      b.months[0].grossSales.coverage = coverage;
      const c = compare(b);
      expect(c.metrics.grossSales).toMatchObject({
        baseline: "100.03",
        current: "101.02",
        delta: null,
        percent: null,
      });
      expect(c.metrics.bookingCount.delta).toBe("1");
    }
  );
  it.each(["provisional", "missing", "withdrawn", "basis_unknown"])(
    "%s never qualifies as full comparator",
    state => {
      const b = baseline(),
        cell = b.months[0].grossSales;
      if (state === "basis_unknown") cell.definitionVersion = "basis_unknown";
      else if (state === "provisional") cell.status = "provisional";
      else {
        cell.status = state as "missing" | "withdrawn";
        cell.value = null;
        cell.coverage = "missing";
      }
      expect(compare(b).metrics.grossSales.delta).toBeNull();
    }
  );
  it.each(["open", "not_started"] as const)(
    "%s current month suppresses all deltas",
    calendarState => {
      const a = actual();
      a.calendarState = calendarState;
      expect(compare(baseline(), a).metrics.bookingCount.delta).toBeNull();
    }
  );
  it.each([
    "unobserved",
    "partial",
    "estimated",
    "scope",
    "definition",
    "unavailable",
  ])("source %s gates exact comparisons", state => {
    const a = actual();
    if (state === "unobserved") a.source.observedThroughPeriodEnd = false;
    if (state === "partial") {
      a.totals!.grossSales.missingCount = 1;
      a.totals!.grossSales.coveredCount = 1;
    }
    if (state === "estimated") a.totals!.grossSales.estimatedCount = 1;
    if (state === "scope") a.scopeCompatible.grossSales = false;
    if (state === "definition") a.definitionVersions.grossSales = "different";
    if (state === "unavailable") a.source.status = "unavailable";
    const c = compare(baseline(), a);
    expect(c.metrics.grossSales.delta).toBeNull();
    if (state === "unavailable")
      expect(c.metrics.grossSales.current).toBeNull();
  });
  it("zero prior has exact delta but no percent; missing does not become zero or Orbit fallback", () => {
    const b = baseline();
    b.months[0].grossSales.value = "0.00";
    expect(compare(b).metrics.grossSales).toMatchObject({
      delta: "101.02",
      percent: null,
      reasons: ["no_percentage_for_zero_baseline"],
    });
    expect(
      compare(emptyHqHistoricalBaseline()).metrics.grossSales
    ).toMatchObject({ baseline: null, current: "101.02", delta: null });
  });
  it("requires explicit manual selection and only 2027 same-month comparison", () => {
    expect(() =>
      compareHq2027ToManual2026({
        actual: actual(),
        baseline: baseline(),
      } as never)
    ).toThrow("INPUT_INVALID");
    const a = actual();
    a.year = 2026;
    expect(() => compare(baseline(), a)).toThrow("INPUT_INVALID");
  });
});
