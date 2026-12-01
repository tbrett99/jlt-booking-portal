import { describe, expect, it, vi, afterEach } from "vitest";
import {
  createHqComparisonCalendar,
  hqComparisonPercentText,
  hqComparisonsInput,
  type HqComparisonPeriod,
} from "../shared/management-hq-comparisons";
import { staffWorkLondonMidnight } from "../shared/staff-workload-periods";
import type { HqWireBookingPayload } from "../shared/management-hq-wire";
import type { HqImplementedState } from "./management-hq-ingestion";
import {
  createHqImplementedSampleDirectory,
  runHqImplementedSampleScenario,
} from "./management-hq-implemented-fixtures";
import { canonicalHqJson, getHqReport } from "./management-hq-engine";
import {
  compareHqComparisonMetric,
  readHqComparisons,
} from "./management-hq-comparisons";
import { withHqGrowthPublication } from "./management-hq-agent-growth-publication";
import { createHqLargeSyntheticReader } from "./management-hq-large-fixtures";

const NOW = new Date("2026-12-01T19:00:00Z");
const dir = createHqImplementedSampleDirectory;
const read = (
  state: HqImplementedState,
  month?: number,
  patch: Record<string, unknown> = {}
) =>
  readHqComparisons(
    { year: 2026, ...(month === undefined ? {} : { month }) },
    {
      state,
      directory: dir(),
      guard: async () => {},
      now: NOW,
      source: { updateState: "idle" },
      ...patch,
    }
  );
const period = (result: Awaited<ReturnType<typeof read>>, from: string) =>
  result.periods.find(p => p.from === from)!;
function observed(
  state: HqImplementedState,
  from = "2026-12-01T10:00:00Z",
  to = "2026-12-01T10:01:00Z"
) {
  state.metadata.sourceObservationWindow = { from, to };
  state.metadata.publishedAt = to;
  return state;
}
function payload(state: HqImplementedState, id = 1) {
  return state.entities[`booking:${id}`].entity.payload as HqWireBookingPayload;
}
function move(p: HqWireBookingPayload, date: string, registered = true) {
  p.portalRegisteredAt = registered ? `${date}T10:00:00Z` : null;
  p.bookedOn = "2026-01-10";
  p.dates = {
    ...p.dates,
    portalRegisteredAt: p.portalRegisteredAt,
    bookedOn: p.bookedOn,
    managementDate: registered ? date : p.bookedOn,
    dateSource: registered ? "portal_registered_at" : "booked_on",
    month: (registered ? date : p.bookedOn).slice(0, 7),
  };
}
function cloneBooking(state: HqImplementedState, id: number, date: string) {
  const r = structuredClone(state.entities["booking:1"]);
  r.entity.entityId = id;
  const p = r.entity.payload as HqWireBookingPayload;
  p.orbitBookingId = id;
  p.bookingRef = `SYN-${id}`;
  move(p, date);
  state.entities[`booking:${id}`] = r;
  return p;
}
function amountPeriod(value: string, bookingCount = 1): HqComparisonPeriod {
  const money = {
    knownSum: value,
    coveredCount: 1,
    eligibleCount: 1,
    missingCount: 0,
    estimatedCount: 0,
    actualRecordedCount: 0,
  };
  return {
    id: "synthetic",
    from: "2026-01-01",
    toExclusive: "2026-02-01",
    timezone: "Europe/London",
    calendarState: "completed",
    status: "available",
    reason: null,
    totals: {
      bookingCount,
      grossSales: { ...money },
      grossProfit: { ...money },
    },
    diagnostics: {
      undatedSourceCount: 0,
      cancelledCount: 0,
      pendingCount: 0,
      unsupportedCurrencyCount: 0,
      grossSalesExclusionCount: 0,
      excludedDemoSourceCount: 0,
      tombstoneSourceCount: 0,
    },
    observation: "reaches_period_end",
    historyCoverage: "unknown",
    warnings: [],
  };
}
afterEach(() => vi.useRealTimers());

describe("London comparison calendar", () => {
  it("uses the exact review weeks, independent of selector and annual input", () => {
    for (const input of [
      { year: 2026 },
      { year: 2026, month: 1 },
      { year: 2027, month: 12 },
    ]) {
      const c = createHqComparisonCalendar(input, NOW);
      expect(c.periods.slice(0, 2).map(p => [p.from, p.toExclusive])).toEqual([
        ["2026-11-23", "2026-11-30"],
        ["2026-11-16", "2026-11-23"],
      ]);
      expect(c.periods.length).toBe(input.month ? 5 : 2);
    }
  });
  it.each([
    ["2026-11-29T23:59:59Z", "2026-11-16", "2026-11-23"],
    ["2026-11-30T00:00:00Z", "2026-11-23", "2026-11-30"],
    ["2026-07-05T23:00:00Z", "2026-06-29", "2026-07-06"],
    ["2027-01-04T00:00:00Z", "2026-12-28", "2027-01-04"],
  ])("completed Monday boundary at %s", (now, from, toExclusive) => {
    expect(
      createHqComparisonCalendar({ year: 2026 }, new Date(now)).periods[0]
    ).toMatchObject({ from, toExclusive, calendarState: "completed" });
  });
  it.each([
    ["2026-03-30T00:00:00Z", 167],
    ["2026-10-26T00:00:00Z", 169],
  ])("uses calendar dates across DST %s", (now, hours) => {
    const p = createHqComparisonCalendar({ year: 2026 }, new Date(now))
      .periods[0];
    expect(
      (staffWorkLondonMidnight(p.toExclusive).getTime() -
        staffWorkLondonMidnight(p.from).getTime()) /
        3600000
    ).toBe(hours);
  });
  it("has full leap months, January year rollover, open and future calendar states", () => {
    const leap = createHqComparisonCalendar({ year: 2024, month: 2 }, NOW);
    expect(leap.periods[2]).toMatchObject({
      from: "2024-02-01",
      toExclusive: "2024-03-01",
    });
    expect(leap.periods[4]).toMatchObject({
      from: "2023-02-01",
      toExclusive: "2023-03-01",
    });
    const jan = createHqComparisonCalendar({ year: 2027, month: 1 }, NOW);
    expect(jan.periods[3]).toMatchObject({
      from: "2026-12-01",
      toExclusive: "2027-01-01",
    });
    expect(jan.periods[2].calendarState).toBe("not_started");
    expect(
      createHqComparisonCalendar({ year: 2026, month: 12 }, NOW).periods[2]
        .calendarState
    ).toBe("open");
  });
  it("strictly bounds inputs and rejects hidden filters", () => {
    for (const value of [
      { year: 1999 },
      { year: 2101 },
      { year: 2026, month: 0 },
      { year: 2026, month: 13 },
      { year: 2026, agentId: 1 },
    ])
      expect(hqComparisonsInput.safeParse(value).success).toBe(false);
  });
});

describe("one-publication engine parity and restated cohorts", () => {
  it("reduces all 8115 full financial bookings to a bounded monthly DTO and preserves canonical records", async () => {
    const reader = createHqLargeSyntheticReader({
      bookingCount: 8115,
      paddingBytes: 8000,
    });
    const { ready: _ready, ...metadata } = await reader.status();
    const state: HqImplementedState = {
      wireVersion: "1.0.0",
      version: 1,
      scope: metadata.scope,
      metadata,
      resumeCursor: "",
      seqProofs: {},
      entities: {},
    };
    for (const load of [reader.bookings, reader.businessMappings]) {
      let cursor: string | undefined;
      for (;;) {
        const page = await load(cursor ? { cursor } : undefined);
        for (const entity of page.items)
          state.entities[`${entity.entityType}:${entity.entityId}`] = {
            entity,
            canonicalPayload: canonicalHqJson(entity),
            absent: false,
          };
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
    }
    observed(state);
    const first = state.entities["booking:810000001"].canonicalPayload;
    const result = await read(state, 1);
    expect(period(result, "2026-01-01").totals).toMatchObject({
      bookingCount: 3246,
      grossSales: { knownSum: "3895200.00" },
      grossProfit: { knownSum: "973800.00" },
    });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(65536);
    expect(Object.keys(state.entities)).toHaveLength(8118);
    expect(state.entities["booking:810000001"].canonicalPayload).toBe(first);
    expect(
      Object.values(state.entities).every(
        r => r.canonicalPayload === canonicalHqJson(r.entity)
      )
    ).toBe(true);
  }, 30000);
  it("matches ordinary monthly and annual company summaries exactly and returns bounded aggregates only", async () => {
    const state = observed(await runHqImplementedSampleScenario("initial"));
    move(payload(state), "2026-11-23");
    cloneBooking(state, 2, "2026-10-31");
    const before = canonicalHqJson(state);
    const result = await read(state, 11);
    const report = await getHqReport(
      state,
      dir(),
      { year: 2026 },
      { details: { kind: "summary" }, includeYearPeriods: true }
    );
    expect(result.status).toBe("available");
    for (const [month, from] of [
      [11, "2026-11-01"],
      [10, "2026-10-01"],
    ] as const) {
      const normal = await getHqReport(
        state,
        dir(),
        { year: 2026, month },
        { details: { kind: "summary" } }
      );
      for (const key of [
        "bookingCount",
        "grossSales",
        "grossProfit",
      ] as const) {
        expect(period(result, from).totals![key]).toEqual(normal.totals[key]);
        expect(period(result, from).totals![key]).toEqual(
          report.yearSummaryPeriods!.months[month - 1].totals[key]
        );
      }
    }
    expect(result.periods).toHaveLength(5);
    expect(JSON.stringify(result).length).toBeLessThan(65536);
    expect(JSON.stringify(result)).not.toMatch(
      /SYN-HQ|Synthetic Current Owner|ownerTenantUserId|publishedSkeletonHash/
    );
    expect(canonicalHqJson(state)).toBe(before);
  });
  it("selects reporting date, not amendment time; amendments and cancellations restate original January", async () => {
    for (const [stage, gross, count] of [
      ["initial", "10000.00", 1],
      ["amended", "11000.00", 1],
      ["cancelled", null, 0],
    ] as const) {
      const state = await runHqImplementedSampleScenario(stage);
      const result = await read(state, 1);
      expect(period(result, "2026-01-01").totals).toMatchObject({
        bookingCount: count,
        grossSales: { knownSum: gross },
      });
      const normal = await getHqReport(
        state,
        dir(),
        { year: 2026, month: 1 },
        { details: { kind: "summary" } }
      );
      expect(period(result, "2026-01-01").totals!.grossProfit).toEqual(
        normal.totals.grossProfit
      );
    }
  });
  it("weekly inclusive/exclusive selected dates, registration precedence, fallback and undated diagnostics", async () => {
    const state = observed(await runHqImplementedSampleScenario("initial"));
    move(payload(state), "2026-11-23");
    cloneBooking(state, 2, "2026-11-29");
    cloneBooking(state, 3, "2026-11-30");
    cloneBooking(state, 4, "2026-11-22");
    const fallback = cloneBooking(state, 5, "2026-11-25");
    move(fallback, "2026-11-25", false);
    const undated = cloneBooking(state, 6, "2026-11-25");
    undated.dates = {
      ...undated.dates,
      portalRegisteredAt: null,
      bookedOn: null,
      managementDate: null,
      dateSource: "unavailable",
      month: null,
    };
    undated.eligibility.undated = true;
    const result = await read(state, 11);
    expect(period(result, "2026-11-23").totals!.bookingCount).toBe(2);
    expect(period(result, "2026-11-16").totals!.bookingCount).toBe(1);
    expect(period(result, "2026-11-01").totals!.bookingCount).toBe(4);
    expect(period(result, "2026-11-01").diagnostics!.undatedSourceCount).toBe(
      1
    );
    expect(
      period(await read(state, 1), "2026-01-01").totals!.bookingCount
    ).toBe(1);
    move(payload(state), "2026-10-31");
    expect(
      period(await read(state, 11), "2026-11-23").totals!.bookingCount
    ).toBe(1);
  });
  it("registered pending remains active known sales, never invented profit; explicit gross veto is visible", async () => {
    const state = observed(await runHqImplementedSampleScenario("initial"));
    const p = payload(state);
    move(p, "2026-11-23");
    p.status = "pending";
    p.financials.bookingStatus = "pending";
    p.eligibility.pending = true;
    p.eligibility.activeSalesHeadline = false;
    let result = await read(state, 11);
    expect(period(result, "2026-11-23").totals).toMatchObject({
      bookingCount: 1,
      grossSales: { knownSum: "10000.00" },
      grossProfit: { knownSum: null, eligibleCount: 0 },
    });
    p.financials.headlineEligible = false;
    result = await read(state, 11);
    expect(period(result, "2026-11-23").totals).toMatchObject({
      bookingCount: 1,
      grossSales: { knownSum: null },
    });
    expect(
      period(result, "2026-11-23").diagnostics!.grossSalesExclusionCount
    ).toBe(1);
    expect(result.comparisons[0].metrics.grossSales.delta).toBeNull();
  });
  it("empty imported cohorts preserve null money and unknown history; no business-zero claim", async () => {
    const result = await read(
      await runHqImplementedSampleScenario("initial"),
      10
    );
    expect(period(result, "2026-10-01").totals).toMatchObject({
      bookingCount: 0,
      grossSales: { knownSum: null },
      grossProfit: { knownSum: null },
    });
    expect(
      result.comparisons.find(p => p.id === "preceding_month")!.metrics
        .bookingCount
    ).toMatchObject({ delta: "0", percent: null });
    expect(result.periods.every(p => p.historyCoverage === "unknown")).toBe(
      true
    );
  });
  it("calendar/open/future and source cutoff/straddling gates remain independent", async () => {
    const state = observed(
      await runHqImplementedSampleScenario("initial"),
      "2026-11-29T23:59:00Z",
      "2026-11-30T00:01:00Z"
    );
    let result = await read(state, 12);
    expect(result.comparisons[0].metrics.bookingCount.delta).toBeNull();
    expect(period(result, "2026-11-23").observation).toBe(
      "straddles_period_end"
    );
    expect(result.comparisons[1].metrics.bookingCount.delta).toBeNull();
    expect(period(result, "2026-12-01").calendarState).toBe("open");
    observed(state, "2026-11-29T20:00:00Z", "2026-11-29T21:00:00Z");
    result = await read(state, 11);
    expect(period(result, "2026-11-23").observation).toBe("before_period_end");
    const future = await readHqComparisons(
      { year: 2027, month: 1 },
      {
        state,
        directory: dir(),
        guard: async () => {},
        now: NOW,
        source: { updateState: "updating" },
      }
    );
    expect(future.comparisons[1].metrics.bookingCount.delta).toBeNull();
    expect(future.source!.stale).toBe(true);
    expect(future.warnings.join(" ")).toContain(
      "last complete verified publication"
    );
  });
  it("explicitly marks boundary comparators unavailable and exposes no outside-range values", async () => {
    const result = await readHqComparisons(
      { year: 2000, month: 1 },
      {
        state: await runHqImplementedSampleScenario("initial"),
        directory: dir(),
        guard: async () => {},
        now: NOW,
        source: { updateState: "idle" },
      }
    );
    expect(result.periods.filter(p => p.from < "2000-01-01")).toHaveLength(2);
    expect(
      result.periods
        .filter(p => p.from < "2000-01-01")
        .every(p => p.totals === null && p.status === "unavailable")
    ).toBe(true);
  });
});

describe("exact reporting arithmetic and coverage", () => {
  it("retains exact penny pounds, rational percentages and signed negative profit deltas", () => {
    const c = amountPeriod("9007199254740993.03"),
      p = amountPeriod("9007199254740993.01");
    expect(compareHqComparisonMetric(c, p, "grossSales")).toMatchObject({
      delta: "0.02",
      percent: { numerator: "200", denominator: "900719925474099301" },
    });
    expect(
      compareHqComparisonMetric(
        amountPeriod("-2.01"),
        amountPeriod("3.02"),
        "grossProfit"
      )
    ).toMatchObject({
      delta: "-5.03",
      percent: { numerator: "-50300", denominator: "302" },
    });
    expect(
      hqComparisonPercentText({ numerator: "100", denominator: "3" })
    ).toBe("33.33%");
    expect(
      hqComparisonPercentText({ numerator: "-100", denominator: "6" })
    ).toBe("−16.67%");
  });
  it.each([
    ["0.00", "zero"],
    ["-1.00", "negative"],
  ])(
    "suppresses %s baseline percent but preserves exact delta",
    (baseline, why) => {
      const result = compareHqComparisonMetric(
        amountPeriod("2.00"),
        amountPeriod(baseline),
        "grossProfit"
      );
      expect(result.delta).not.toBeNull();
      expect(result.percent).toBeNull();
      expect(result.reasons.join()).toContain(why);
    }
  );
  it.each([
    "missing",
    "estimated",
    "partial",
    "null",
    "veto",
    "currency",
    "open",
    "future",
    "observation",
  ])("withholds arithmetic for %s", why => {
    const c = amountPeriod("2.00"),
      p = amountPeriod("1.00");
    if (why === "missing") c.totals!.grossProfit.missingCount = 1;
    if (why === "estimated") c.totals!.grossProfit.estimatedCount = 1;
    if (why === "partial") c.totals!.grossProfit.eligibleCount = 2;
    if (why === "null") c.totals!.grossProfit.knownSum = null;
    if (why === "veto") c.diagnostics!.grossSalesExclusionCount = 1;
    if (why === "currency") c.diagnostics!.unsupportedCurrencyCount = 1;
    if (why === "open") c.calendarState = "open";
    if (why === "future") c.calendarState = "not_started";
    if (why === "observation") c.observation = "before_period_end";
    expect(compareHqComparisonMetric(c, p, "grossProfit")).toMatchObject({
      status: "not_comparable",
      delta: null,
      percent: null,
    });
  });
  it("rejects unsafe counts and preserves exact count differences", () => {
    expect(
      compareHqComparisonMetric(
        amountPeriod("0.00", Number.MAX_SAFE_INTEGER),
        amountPeriod("0.00", 0),
        "bookingCount"
      ).delta
    ).toBe(String(Number.MAX_SAFE_INTEGER));
    expect(() =>
      compareHqComparisonMetric(
        amountPeriod("0.00", Number.MAX_SAFE_INTEGER + 1),
        amountPeriod("0.00"),
        "bookingCount"
      )
    ).toThrow();
  });
});

describe("read-only safety and existing-person validation", () => {
  it("requires the strict directory and validates undated rows as well as all selected rows", async () => {
    const state = await runHqImplementedSampleScenario("initial");
    await expect(
      read(state, 1, { directory: { resolve: async () => null } })
    ).rejects.toThrow();
    const d = dir(),
      owner = vi.spyOn(d, "resolveCurrentOwner");
    await read(state, 1, { directory: d });
    expect(owner).toHaveBeenCalled();
    payload(state).bookingRef = "x".repeat(513);
    await expect(read(state, 1)).rejects.toThrow("REPORT_FIELD_CAP_EXCEEDED");
    const p = payload(state);
    p.dates.managementDate = null;
    p.eligibility.dated = false;
    await expect(read(state, 11)).rejects.toThrow("REPORT_FIELD_CAP_EXCEEDED");
  });
  it("directory failures and authority revocation during an awaited lookup cannot return values", async () => {
    const state = await runHqImplementedSampleScenario("initial"),
      d = dir();
    d.resolveCurrentOwner = async () => {
      throw new Error("lookup failed");
    };
    await expect(read(state, 1, { directory: d })).rejects.toThrow(
      "lookup failed"
    );
    let allowed = true;
    d.resolveCurrentOwner = async () => {
      allowed = false;
      return null;
    };
    await expect(
      read(state, 1, {
        directory: d,
        guard: async () => {
          if (!allowed) throw new Error("revoked");
        },
      })
    ).rejects.toThrow("revoked");
  });
  it("timed-out identity read is abandoned and no assigned-staff read follows later completion", async () => {
    vi.useFakeTimers();
    const state = await runHqImplementedSampleScenario("initial"),
      d = dir();
    let resolve!: (value: null) => void;
    d.resolveCurrentOwner = () =>
      new Promise(r => {
        resolve = r;
      });
    const staff = vi.spyOn(d, "resolveAssignedStaff");
    const pending = read(state, 1, { directory: d });
    const assertion = expect(pending).rejects.toThrow("HQ_READ_DEADLINE");
    await vi.advanceTimersByTimeAsync(10001);
    await assertion;
    resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(staff).not.toHaveBeenCalled();
  });
  it("one saved publication with final anchor check; replacement rejects and staging-only change does not", async () => {
    const state = await runHqImplementedSampleScenario("initial");
    const hash = "a".repeat(64),
      fp = "f".repeat(64);
    const anchor = {
      sourceFingerprint: fp,
      publishedVersion: state.version,
      publishedSkeletonHash: hash,
      publishedGroupsHash: hash,
    };
    const live = {
      readOverviewPublication: vi.fn(async () => ({
        state,
        syncVersion: 9,
        manifestHash: hash,
        publishedSkeletonHash: hash,
        publishedGroupsHash: hash,
      })),
    };
    const readAnchor = vi.fn(async () => anchor);
    await withHqGrowthPublication(
      { live, sourceFingerprint: fp, guard: async () => {}, readAnchor },
      (state, guard) => read(state, 1, { guard })
    );
    expect(live.readOverviewPublication).toHaveBeenCalledTimes(1);
    expect(readAnchor).toHaveBeenCalledTimes(1);
    readAnchor.mockResolvedValue({
      ...anchor,
      publishedVersion: state.version + 1,
    });
    await expect(
      withHqGrowthPublication(
        { live, sourceFingerprint: fp, guard: async () => {}, readAnchor },
        (state, guard) => read(state, 1, { guard })
      )
    ).rejects.toThrow("HQ_GROWTH_PUBLICATION_CHANGED");
  });
  it("rejects corrupt metadata and over-cap publication rather than returning zeros", async () => {
    const state = await runHqImplementedSampleScenario("initial");
    state.metadata.sourceObservationWindow.from = "2026-12-31T00:00:00Z";
    await expect(read(state, 1)).rejects.toThrow();
    observed(state);
    const record = state.entities["booking:1"];
    state.entities = Object.fromEntries(
      Array.from({ length: 20001 }, (_, i) => [`booking:${i}`, record])
    );
    await expect(read(state, 1)).rejects.toThrow("REPORT_ROW_CAP_EXCEEDED");
  });
});
