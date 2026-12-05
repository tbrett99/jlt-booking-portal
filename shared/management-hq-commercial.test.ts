import {
  beforeAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { HqBusinessOverview } from "./management-hq-business-overview";
import type { HqMoneyCoverage, HqReport } from "./management-hq-report";
import type { HqWireBookingPayload, HqWireEntity } from "./management-hq-wire";
import {
  buildHqCommercialView,
  completeHqCommercialSales,
  hqCommercialAverage,
  validateHqCommercialBreakdown,
  type HqCommercialBreakdown,
} from "./management-hq-commercial";
import {
  createHqImplementedSampleDirectory,
  runHqImplementedSampleScenario,
  type HqImplementedSampleStage,
} from "../server/management-hq-implemented-fixtures";
import { canonicalHqJson, getHqReport } from "../server/management-hq-engine";
import { validateHqWireEntity } from "../server/management-hq-wire-contract";

const databaseKeys = [
  "DATABASE_URL",
  "DRIZZLE_DATABASE_URL",
  "MYSQL_URL",
  "DB_HOST",
  "TEST_DATABASE_URL",
];
beforeAll(() =>
  databaseKeys.forEach(key =>
    expect(process.env[key], `${key} must be absent`).toBeUndefined()
  )
);
const noNetwork = vi.fn(() => {
  throw new Error("Network forbidden in pure commercial tests");
});
beforeEach(() => {
  noNetwork.mockClear();
  vi.stubGlobal("fetch", noNetwork);
});
afterEach(() => {
  expect(noNetwork).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
const input = { year: 2026, month: 2 };
const now = new Date("2026-11-22T12:00:00.000Z");
const coverage = (
  knownSum: string | null,
  eligibleCount = 1
): HqMoneyCoverage => ({
  knownSum,
  coveredCount: knownSum === null ? 0 : eligibleCount,
  eligibleCount,
  missingCount: knownSum === null ? eligibleCount : 0,
  notApplicableCount: 0,
  estimatedCount: 0,
  actualRecordedCount: 0,
});
function overviewFor(report: HqReport, at = now): HqBusinessOverview {
  // Fixture reports are not live publications. This explicit synthetic envelope
  // tests the selector boundary only; it does not certify the sample as live.
  // The actual durable compact overview also strips summary agent rows.
  return {
    status: "available",
    report: { ...report, agents: [], sourceMode: "live", stateVersion: 1 },
    summaryBuiltAt: at.toISOString(),
    sourceVersion: 1,
    cache: "saved",
    reason: null,
    updateState: "idle",
    provisionalCurrentOwnerParticipationCount: 1,
    provisionalActiveBookingOwnerCount: Math.min(1, report.totals.bookingCount),
  };
}
async function actualOverview(
  stage: HqImplementedSampleStage = "initial",
  annualPeriods = false
) {
  const state = await runHqImplementedSampleScenario(stage);
  const report = await getHqReport(
    state,
    createHqImplementedSampleDirectory(),
    { year: 2026 },
    {
      details: { kind: "summary" },
      ...(annualPeriods ? { includeYearPeriods: true } : {}),
    }
  );
  return overviewFor(report);
}
async function syntheticReport(
  entries: Array<{
    month: number;
    pending?: boolean;
    veto?: boolean;
    gross?: number | null;
  }>
) {
  const state = await runHqImplementedSampleScenario("initial");
  const base = structuredClone(state.entities["booking:1"].entity);
  delete state.entities["booking:1"];
  entries.forEach((entry, index) => {
    const entity = structuredClone(base) as HqWireEntity;
    entity.entityId = index + 1;
    const p = entity.payload as HqWireBookingPayload;
    p.orbitBookingId = index + 1;
    p.bookingRef = `SYNTHETIC-COMMERCIAL-${index + 1}`;
    const date = `2026-${String(entry.month).padStart(2, "0")}-10`;
    p.bookedOn = date;
    Object.assign(p.dates, {
      bookedOn: date,
      managementDate: date,
      month: date.slice(0, 7),
      dateSource: "booked_on",
    });
    if (entry.pending) {
      p.status = "pending";
      p.financials.bookingStatus = "pending";
      p.eligibility.pending = true;
      p.eligibility.activeSalesHeadline = false;
      p.portalRegisteredAt = `${date}T09:00:00.000Z`;
      Object.assign(p.dates, {
        portalRegisteredAt: p.portalRegisteredAt,
        dateSource: "portal_registered_at",
      });
    }
    if (entry.veto) p.financials.headlineEligible = false;
    if (entry.gross !== undefined) {
      p.financials.grossBookingValue = entry.gross;
      p.financials.headlineGrossBookingValue = entry.gross;
    }
    const validated = validateHqWireEntity(entity);
    state.entities[`booking:${entity.entityId}`] = {
      entity: validated,
      canonicalPayload: canonicalHqJson(validated),
      absent: false,
    };
  });
  state.metadata.counts.bookingCount = entries.length;
  return overviewFor(
    await getHqReport(
      state,
      createHqImplementedSampleDirectory(),
      { year: 2026 },
      { details: { kind: "summary" }, includeYearPeriods: true }
    )
  );
}
async function pair() {
  return syntheticReport([{ month: 1 }, { month: 2, gross: 11000 }]);
}
function available(overview: HqBusinessOverview, selected = input, at = now) {
  const view = buildHqCommercialView(overview, selected, at);
  expect(view.status, view.reason ?? "Available commercial view expected").toBe(
    "available"
  );
  if (view.status !== "available") throw new Error(view.reason);
  return view;
}
function setObservation(
  overview: HqBusinessOverview,
  from: string,
  to = from,
  published = to,
  at = published
) {
  Object.assign(overview.report!, {
    sourceObservationWindow: { from, to },
    publishedAt: published,
    sourceAgeSeconds: Math.max(
      0,
      Math.floor((Date.parse(at) - Date.parse(to)) / 1000)
    ),
    stale: false,
  });
  overview.summaryBuiltAt = at;
  return new Date(at);
}

describe("commercial exact reporting average and aligned coverage", () => {
  it.each([
    ["100.00", 3, "33.33"],
    ["0.01", 2, "0.01"],
    ["-0.01", 2, "-0.01"],
    ["-100.00", 3, "-33.33"],
    ["0.00", 1, "0.00"],
    ["-0.01", 3, "0.00"],
    ["999999999999999.99", 3, "333333333333333.33"],
  ])("rounds %s over %i exactly to %s", (sum, bookings, expected) => {
    expect(
      hqCommercialAverage(
        coverage(sum as string, bookings as number),
        bookings as number
      )
    ).toBe(expected);
  });
  it("allows evidenced not-applicable counts overlapping covered zero", () => {
    const value = { ...coverage("0.00", 2), notApplicableCount: 2 };
    expect(completeHqCommercialSales(value, 2)).toBe(true);
    expect(hqCommercialAverage(value, 2)).toBe("0.00");
  });
  it.each([
    [coverage(null, 0), 0],
    [coverage(null), 1],
    [coverage("10.00"), 2],
    [{ ...coverage("10.00"), estimatedCount: 1 }, 1],
    [{ ...coverage("10.00", 2), coveredCount: 1, missingCount: 1 }, 2],
    [{ ...coverage("10.00"), coveredCount: 2 }, 1],
    [{ ...coverage("10.00"), actualRecordedCount: 2 }, 1],
    [{ ...coverage("10.00"), missingCount: 0.5 }, 1],
    [{ ...coverage("10.00"), notApplicableCount: 2 }, 1],
    [coverage("1000000000000000.00"), 1],
    [coverage("1e3"), 1],
    [coverage("01.00"), 1],
    [coverage("1.001"), 1],
    [coverage("Infinity"), 1],
    [coverage("1.00"), 1.5],
    [coverage("1.00"), Number.MAX_SAFE_INTEGER + 1],
    [coverage("1.00"), Number.NaN],
    [coverage("1.00"), -1],
    [{ ...coverage("1.00"), knownSum: 1 }, 1],
  ])(
    "withholds invalid, empty, incomplete, estimated or oversized average %#",
    (c, bookings) => {
      expect(hqCommercialAverage(c as HqMoneyCoverage, bookings)).toBeNull();
      expect(completeHqCommercialSales(c as HqMoneyCoverage, bookings)).toBe(
        false
      );
    }
  );
});

describe("commercial selector consumes real implemented report totals only", () => {
  it.each(["initial", "amended", "cancelled", "registered"] as const)(
    "preserves source %s cohort and monetary coverage",
    async stage => {
      const overview = await actualOverview(stage, true);
      const selectedMonth = stage === "registered" ? 2 : 1;
      const view = available(overview, { year: 2026, month: selectedMonth });
      const expected = overview.report!.monthly[selectedMonth - 1].totals;
      expect(view.selected.totals).toEqual({
        bookingCount: expected.bookingCount,
        grossSales: expected.grossSales,
        grossProfit: expected.grossProfit,
        baselineJltRetainedCommission: expected.baselineJltRetainedCommission,
        completeJltRetainedCommission: expected.completeJltRetainedCommission,
        settledJltIncome: expected.settledJltIncome,
      });
      expect(view.selected.averageBookingValue).toBe(
        stage === "initial"
          ? "10000.00"
          : stage === "amended"
            ? "11000.00"
            : null
      );
      expect(view.source.historyCoverage).toBe("unknown");
      expect(view.monthly).toHaveLength(12);
      expect(view.selected.totals.settledJltIncome.knownSum).toBeNull();
      expect(
        view.selected.totals.baselineJltRetainedCommission.estimatedCount
      ).toBe(stage === "initial" || stage === "amended" ? 1 : 0);
    }
  );
  it("accepts summary without optional year periods and never uses those optional periods instead of monthly", async () => {
    const overview = await actualOverview();
    expect(overview.report!.yearSummaryPeriods).toBeUndefined();
    expect(
      available(overview, { year: 2026, month: 1 }).selected.averageBookingValue
    ).toBe("10000.00");
    (
      overview.report! as unknown as Record<string, unknown>
    ).yearSummaryPeriods = {
      annual: { totals: { grossSales: coverage("999.00") } },
    };
    expect(
      available(overview, { year: 2026, month: 1 }).selected.averageBookingValue
    ).toBe("10000.00");
  });
  it("keeps registered pending count/gross separate from confirmed-only income", async () => {
    const view = available(
      await syntheticReport([{ month: 2, pending: true }])
    );
    expect(view.selected.totals.bookingCount).toBe(1);
    expect(view.selected.averageBookingValue).toBe("10000.00");
    expect(view.selected.totals.grossProfit.knownSum).toBeNull();
    expect(view.selected.totals.grossProfit.eligibleCount).toBe(0);
  });
  it("does not override an explicit source gross veto or count partial gross as the complete population", async () => {
    const veto = available(
      await syntheticReport([{ month: 2, pending: true, veto: true }])
    );
    expect(veto.selected.totals.bookingCount).toBe(1);
    expect(veto.selected.totals.grossSales.eligibleCount).toBe(0);
    expect(veto.selected.averageBookingValue).toBeNull();
    const partial = available(
      await syntheticReport([
        { month: 2, pending: true },
        { month: 2, pending: true, gross: null },
      ])
    );
    expect(partial.selected.totals.grossSales.knownSum).toBe("10000.00");
    expect(partial.selected.totals.grossSales.missingCount).toBe(1);
    expect(partial.selected.averageBookingValue).toBeNull();
  });
  it("distinguishes known zero from missing gross without inventing profit", async () => {
    const zero = available(
      await syntheticReport([{ month: 2, pending: true, gross: 0 }])
    );
    const missing = available(
      await syntheticReport([{ month: 2, pending: true, gross: null }])
    );
    expect(zero.selected.averageBookingValue).toBe("0.00");
    expect(missing.selected.averageBookingValue).toBeNull();
    expect(zero.selected.totals.grossProfit.knownSum).toBeNull();
  });
  it("keeps London registration cohort at the summer UTC month boundary", async () => {
    const state = await runHqImplementedSampleScenario("initial");
    const record = state.entities["booking:1"];
    const p = record.entity.payload as HqWireBookingPayload;
    p.status = "pending";
    p.financials.bookingStatus = "pending";
    p.eligibility.pending = true;
    p.eligibility.activeSalesHeadline = false;
    Object.assign(p.dates, {
      portalRegisteredAt: "2026-07-31T23:30:00.000Z",
      dateSource: "portal_registered_at",
      managementDate: "2026-08-01",
      month: "2026-08",
    });
    record.entity = validateHqWireEntity(record.entity);
    record.canonicalPayload = canonicalHqJson(record.entity);
    const overview = overviewFor(
      await getHqReport(
        state,
        createHqImplementedSampleDirectory(),
        { year: 2026 },
        { details: { kind: "summary" }, includeYearPeriods: true }
      )
    );
    const view = available(overview, { year: 2026, month: 8 });
    expect(view.monthly[6].totals.bookingCount).toBe(0);
    expect(view.selected.totals.bookingCount).toBe(1);
    expect(view.selected.averageBookingValue).toBe("10000.00");
  });
  it("freezes all 12 periods and independent selected/source copies without freezing or mutating input", async () => {
    const overview = await pair();
    const before = structuredClone(overview);
    const view = available(overview);
    expect(overview).toEqual(before);
    expect(Object.isFrozen(overview.report!.monthly)).toBe(false);
    expect(Object.isFrozen(view)).toBe(true);
    expect(Object.isFrozen(view.monthly)).toBe(true);
    view.monthly.forEach(row => {
      expect(Object.isFrozen(row)).toBe(true);
      expect(Object.isFrozen(row.totals.grossSales)).toBe(true);
    });
    expect(view.selected).not.toBe(view.monthly[1]);
    expect(view.selected.totals.grossSales).not.toBe(
      view.monthly[1].totals.grossSales
    );
    overview.report!.monthly[1].totals.grossSales.knownSum = "1.00";
    expect(view.selected.totals.grossSales.knownSum).toBe("11000.00");
  });
});

describe("commercial fail-closed source and period boundary", () => {
  it.each([
    (o: HqBusinessOverview) => {
      o.status = "unavailable";
    },
    (o: HqBusinessOverview) => {
      o.report = null;
    },
    (o: HqBusinessOverview) => {
      o.report!.status = "unavailable";
    },
    (o: HqBusinessOverview) => {
      o.report!.filters.year = 2025;
    },
    (o: HqBusinessOverview) => {
      o.report!.filters.month = 2;
    },
    (o: HqBusinessOverview) => {
      o.report!.sourceMode = "sample";
    },
    (o: HqBusinessOverview) => {
      o.report!.sourceContract = "legacy_internal";
    },
    (o: HqBusinessOverview) => {
      o.sourceVersion = 2;
    },
    (o: HqBusinessOverview) => {
      o.report!.generationId = 2;
    },
    (o: HqBusinessOverview) => {
      o.report!.stateVersion = 0;
    },
    (o: HqBusinessOverview) => {
      o.report!.monthly.pop();
    },
    (o: HqBusinessOverview) => {
      o.report!.monthly[1].month = 1;
    },
    (o: HqBusinessOverview) => {
      o.report!.monthly[1].month = 13;
    },
    (o: HqBusinessOverview) => {
      o.report!.monthly[1].totals.bookingCount = 1.5;
    },
    (o: HqBusinessOverview) => {
      o.report!.totals.bookingCount += 1;
    },
    (o: HqBusinessOverview) => {
      o.report!.monthly[1].totals.grossSales.knownSum = "1".repeat(120) + ".00";
    },
    (o: HqBusinessOverview) => {
      o.report!.monthly[1].totals.grossSales.actualRecordedCount = 20;
    },
    (o: HqBusinessOverview) => {
      o.report!.monthly[1].totals.grossSales = coverage("1.00", 2);
    },
    (o: HqBusinessOverview) => {
      o.report!.sourceObservationWindow!.from = "not-a-date";
    },
    (o: HqBusinessOverview) => {
      o.report!.sourceObservationWindow!.from = "2026-12-01T00:00:00.000Z";
    },
    (o: HqBusinessOverview) => {
      o.report!.publishedAt = "2026-01-01T00:00:00.000Z";
    },
    (o: HqBusinessOverview) => {
      o.summaryBuiltAt = "2026-11-22T12:01:00.000Z";
    },
    (o: HqBusinessOverview) => {
      o.report!.sourceAgeSeconds = 901;
    },
    (o: HqBusinessOverview) => {
      o.report!.freshnessTargetSeconds = 0;
    },
    (o: HqBusinessOverview) => {
      o.report!.sourceAgeSeconds = 0.5;
    },
    (o: HqBusinessOverview) => {
      o.report!.sourceAgeSeconds = Number.POSITIVE_INFINITY;
    },
  ])(
    "returns unavailable with a reason, never zeroed available totals %#",
    async mutate => {
      const overview = await pair();
      mutate(overview);
      expect(buildHqCommercialView(overview, input, now)).toMatchObject({
        status: "unavailable",
        reason: expect.any(String),
        source: null,
        selected: null,
        monthly: [],
        comparison: null,
      });
    }
  );
  it.each([
    { year: 1999, month: 2 },
    { year: 2101, month: 2 },
    { year: 2026, month: 0 },
    { year: 2026, month: 13 },
    { year: 2026, month: 2.5 },
  ])("rejects invalid period %j", async selected => {
    expect(buildHqCommercialView(await pair(), selected, now).status).toBe(
      "unavailable"
    );
  });
  it("rejects invalid now and accepts unordered unique months by sorted immutable output", async () => {
    const overview = await pair();
    expect(
      buildHqCommercialView(overview, input, new Date("invalid")).status
    ).toBe("unavailable");
    overview.report!.monthly.reverse();
    expect(available(overview).monthly.map(row => row.month)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1)
    );
  });
});

describe("commercial adjacent completed imported-cohort comparisons", () => {
  it("compares exact gross/count/average but calls it cohort change, never history coverage", async () => {
    const view = available(await pair());
    expect(view.comparison).toEqual({
      status: "cohort_change",
      reason: null,
      previousMonth: 1,
      grossSalesDelta: "1000.00",
      bookingCountDelta: 0,
      grossProfitDelta: "0.00",
      averageBookingValueDelta: "1000.00",
    });
    expect(view.source.historyCoverage).toBe("unknown");
  });
  it("withholds oversized derived deltas instead of overflowing source display bounds", async () => {
    const overview = await pair();
    overview.report!.monthly[0].totals.grossSales.knownSum =
      "-999999999999999.99";
    overview.report!.monthly[1].totals.grossSales.knownSum =
      "999999999999999.99";
    const view = available(overview);
    expect(view.selected.averageBookingValue).toBe("999999999999999.99");
    expect(view.comparison).toMatchObject({
      status: "not_comparable",
      reason: "COMPARISON_DISPLAY_BOUND_EXCEEDED",
      grossSalesDelta: null,
      averageBookingValueDelta: null,
      bookingCountDelta: null,
      grossProfitDelta: null,
    });
  });
  it("computes average delta from exact unrounded rationals", async () => {
    const overview = await syntheticReport([
      { month: 1, pending: true, gross: 0.01 },
      { month: 1, pending: true, gross: 0 },
      { month: 2, pending: true, gross: 0.01 },
    ]);
    const view = available(overview);
    expect(view.selected.averageBookingValue).toBe("0.01");
    expect(view.monthly[0].averageBookingValue).toBe("0.01");
    expect(view.comparison.averageBookingValueDelta).toBe("0.01");
  });
  it("preserves confirmed profit basis even when active gross includes pending bookings", async () => {
    const overview = await syntheticReport([
      { month: 1 },
      { month: 1, pending: true },
      { month: 2 },
      { month: 2, pending: true },
      { month: 2, pending: true },
    ]);
    const view = available(overview);
    expect(view.selected.totals.bookingCount).toBe(3);
    expect(view.selected.totals.grossProfit.eligibleCount).toBe(1);
    expect(view.comparison.status).toBe("cohort_change");
    expect(view.comparison.grossProfitDelta).toBe("0.00");
  });
  it("withholds partial or estimated profit independently without suppressing comparable gross", async () => {
    const overview = await pair();
    overview.report!.monthly[1].totals.grossProfit = {
      ...coverage("1500.00"),
      estimatedCount: 1,
    };
    expect(available(overview).comparison).toMatchObject({
      status: "cohort_change",
      grossProfitDelta: null,
      grossSalesDelta: "1000.00",
    });
    overview.report!.monthly[1].totals.grossProfit = coverage(null);
    expect(available(overview).comparison.grossProfitDelta).toBeNull();
  });
  it("withholds all deltas for January, unsupported currency, estimated gross and empty prior population", async () => {
    const overview = await pair();
    expect(
      available(overview, { year: 2026, month: 1 }).comparison
    ).toMatchObject({
      reason: "PREVIOUS_MONTH_OUTSIDE_SELECTED_YEAR",
      previousMonth: null,
      grossSalesDelta: null,
    });
    overview.report!.cohorts.unsupportedCurrencyCount = 1;
    expect(available(overview).comparison.reason).toBe(
      "UNSUPPORTED_CURRENCY_COHORT"
    );
    // Current implemented wire has a literal GBP currency contract. Exercise a
    // defensive future/unexpected overview diagnostic, not an invalid wire fixture.
    const unsupportedOverview = await syntheticReport([
      { month: 1 },
      { month: 2, pending: true, gross: null },
    ]);
    unsupportedOverview.report!.cohorts.unsupportedCurrencyCount = 1;
    const unsupported = available(unsupportedOverview);
    expect(unsupported.selected.averageBookingValue).toBeNull();
    expect(unsupported.comparison.reason).toBe("UNSUPPORTED_CURRENCY_COHORT");
    overview.report!.cohorts.unsupportedCurrencyCount = 0;
    overview.report!.monthly[1].totals.grossSales.estimatedCount = 1;
    expect(available(overview).comparison.reason).toBe(
      "GROSS_SALES_COVERAGE_INCOMPLETE"
    );
    expect(
      available(await syntheticReport([{ month: 2 }])).comparison.status
    ).toBe("not_comparable");
  });
  it("keeps stale saved values visible but withholds stale comparison and advances source age safely", async () => {
    const overview = await pair();
    overview.report!.stale = true;
    expect(available(overview).comparison.reason).toBe("SOURCE_STALE");
    overview.report!.stale = false;
    const later = new Date("2026-11-22T12:15:01.000Z");
    const view = available(overview, input, later);
    expect(view.source).toMatchObject({ stale: true, sourceAgeSeconds: 901 });
    expect(view.comparison.reason).toBe("SOURCE_STALE");
  });
  it.each([
    [3, "2026-03-31T22:59:59.999Z", "open"],
    [3, "2026-03-31T23:00:00.000Z", "closed"],
    [7, "2026-07-31T22:59:59.999Z", "open"],
    [7, "2026-07-31T23:00:00.000Z", "closed"],
    [10, "2026-10-31T23:59:59.999Z", "open"],
    [10, "2026-11-01T00:00:00.000Z", "closed"],
    [12, "2027-01-01T00:00:00.000Z", "closed"],
  ])(
    "uses London-exclusive end for month %i at %s",
    async (month, timestamp, calendar) => {
      const overview = await syntheticReport([{ month: month - 1 }, { month }]);
      const at = setObservation(overview, timestamp);
      const view = available(overview, { year: 2026, month }, at);
      expect(view.selected.calendar).toBe(calendar);
      expect(view.comparison.status).toBe(
        calendar === "closed" ? "cohort_change" : "not_comparable"
      );
    }
  );
  it("withholds open/future months and retains whole-month totals without inventing an MTD cutoff", async () => {
    const overview = await syntheticReport([
      { month: 2 },
      { month: 12, pending: true },
    ]);
    const at = setObservation(overview, "2026-12-05T12:00:00.000Z");
    const view = available(overview, { year: 2026, month: 12 }, at);
    expect(view.selected.calendar).toBe("open");
    expect(view.selected.totals.grossSales.knownSum).toBe("10000.00");
    expect(view.comparison.reason).toBe("SELECTED_MONTH_OPEN");
    const early = setObservation(overview, "2026-01-31T23:30:00.000Z");
    const future = available(overview, input, early);
    expect(future.selected.calendar).toBe("future");
    expect(future.comparison.reason).toBe("SELECTED_MONTH_FUTURE");
  });
  it("requires observation start, not observation completion/publication, to reach the London period end", async () => {
    const overview = await syntheticReport([{ month: 2 }, { month: 3 }]);
    const at = setObservation(
      overview,
      "2026-03-31T22:59:59.999Z",
      "2026-03-31T23:00:00.000Z"
    );
    expect(
      available(overview, { year: 2026, month: 3 }, at).comparison.reason
    ).toBe("SOURCE_OBSERVATION_BEFORE_PERIOD_END");
    const accepted = setObservation(overview, "2026-03-31T23:00:00.000Z");
    expect(
      available(overview, { year: 2026, month: 3 }, accepted).comparison.status
    ).toBe("cohort_change");
  });
  it("does not read manual targets or unrelated inputs as actuals", async () => {
    const overview = await pair();
    const selected = {
      ...input,
      grossSales: "999999.00",
      target: { averageBookingValue: "1.00" },
    };
    const view = available(overview, selected);
    expect(view.selected.totals.grossSales.knownSum).toBe("11000.00");
    expect(view.selected.averageBookingValue).toBe("11000.00");
  });
});

function breakdown(): HqCommercialBreakdown {
  return {
    status: "available",
    reason: null,
    year: 2026,
    month: 2,
    calculatedAt: now.toISOString(),
    source: {
      publishedVersion: 1,
      generationId: 1,
      observedFrom: "2026-11-22T11:59:59.000Z",
      observedTo: now.toISOString(),
      publishedAt: now.toISOString(),
      sourceAgeSeconds: 0,
      stale: false,
      updateState: "idle",
      historyCoverage: "unknown",
    },
    owners: [
      {
        userId: 101,
        name: "Synthetic owner",
        attribution: "provisional_current_owner",
        bookingCount: 2,
        grossSales: coverage("20.00", 2),
        grossProfit: coverage("3.00"),
        averageBookingValue: "10.00",
      },
    ],
    suppliers: [
      {
        key: "source:1",
        name: "Synthetic supplier",
        listedOnActiveBookings: 2,
        identity: "source_id",
      },
    ],
    ownerGroups: 1,
    supplierGroups: 1,
    shownLimit: 10,
    activeBookings: 2,
    unresolvedActiveBookings: 0,
    supplierIdentityWarnings: 0,
    basis: "saved_reporting_date_cohort",
  };
}
describe("commercial defensive breakdown response boundary", () => {
  it("returns a strict copied frozen valid breakdown including confirmed-only profit", () => {
    const original = breakdown();
    const validated = validateHqCommercialBreakdown(original, 2026, 2)!;
    expect(validated).toEqual(original);
    expect(validated).not.toBe(original);
    expect(Object.isFrozen(validated.owners[0].grossSales)).toBe(true);
    original.owners[0].name = "Changed";
    expect(validated.owners[0].name).toBe("Synthetic owner");
  });
  it("accepts unavailable only as null/empty unavailable evidence, never zero actuals", () => {
    const value: HqCommercialBreakdown = {
      ...breakdown(),
      status: "unavailable",
      reason: "SAVED_PUBLICATION_UNAVAILABLE",
      source: null,
      owners: [],
      suppliers: [],
      ownerGroups: 0,
      supplierGroups: 0,
      activeBookings: null,
      unresolvedActiveBookings: null,
      supplierIdentityWarnings: 0,
    };
    expect(validateHqCommercialBreakdown(value, 2026, 2)).toEqual(value);
    value.activeBookings = 0;
    expect(validateHqCommercialBreakdown(value, 2026, 2)).toBeUndefined();
  });
  it.each([
    (b: HqCommercialBreakdown) => {
      b.year = 2025;
    },
    (b: HqCommercialBreakdown) => {
      b.month = 1;
    },
    (b: HqCommercialBreakdown) => {
      b.reason = "unexpected available reason";
    },
    (b: HqCommercialBreakdown) => {
      b.source = null;
    },
    (b: HqCommercialBreakdown) => {
      b.source!.observedFrom = "2026-12-01T00:00:00.000Z";
    },
    (b: HqCommercialBreakdown) => {
      b.source!.publishedVersion = 0;
    },
    (b: HqCommercialBreakdown) => {
      b.source!.sourceAgeSeconds = 0.5;
    },
    (b: HqCommercialBreakdown) => {
      b.calculatedAt = "2026-11-22T12:00:10.000Z";
    },
    (b: HqCommercialBreakdown) => {
      b.source!.historyCoverage = "complete" as "unknown";
    },
    (b: HqCommercialBreakdown) => {
      b.owners[0].averageBookingValue = "20.00";
    },
    (b: HqCommercialBreakdown) => {
      b.owners[0].grossSales.knownSum = "1000000000000000.00";
    },
    (b: HqCommercialBreakdown) => {
      b.owners[0].grossSales.estimatedCount = 1;
    },
    (b: HqCommercialBreakdown) => {
      b.owners[0].grossSales.coveredCount = 3;
    },
    (b: HqCommercialBreakdown) => {
      b.owners[0].bookingCount = 1.1;
    },
    (b: HqCommercialBreakdown) => {
      b.owners[0].attribution =
        "verified_original_seller" as "provisional_current_owner";
    },
    (b: HqCommercialBreakdown) => {
      b.suppliers[0].listedOnActiveBookings = 3;
    },
    (b: HqCommercialBreakdown) => {
      b.unresolvedActiveBookings = 3;
    },
    (b: HqCommercialBreakdown) => {
      b.ownerGroups = 11;
    },
    (b: HqCommercialBreakdown) => {
      b.supplierIdentityWarnings = 2;
    },
    (b: HqCommercialBreakdown) => {
      b.suppliers.push({ ...b.suppliers[0] });
      b.supplierGroups = 2;
    },
    (b: HqCommercialBreakdown) => {
      (b as unknown as Record<string, unknown>).bookingRef =
        "PRIVATE_UNEXPECTED";
    },
  ])(
    "rejects invalid/mismatched response instead of returning partial or zeroed values %#",
    mutate => {
      const value = breakdown();
      mutate(value);
      expect(validateHqCommercialBreakdown(value, 2026, 2)).toBeUndefined();
    }
  );
  it("rejects null and invalid requested periods", () => {
    expect(validateHqCommercialBreakdown(null, 2026, 2)).toBeUndefined();
    expect(
      validateHqCommercialBreakdown(breakdown(), 2026, 13)
    ).toBeUndefined();
  });
});
