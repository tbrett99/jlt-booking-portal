// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type {
  HqCommercialBreakdown,
  HqCommercialPeriod,
  HqCommercialSource,
  HqCommercialView,
} from "@shared/management-hq-commercial";
import type { HqMoneyCoverage } from "@shared/management-hq-report";
import { emptyHqTargetPlan } from "@shared/management-hq-targets";
import { BookingPerformance } from "./BookingPerformance";

(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
type Props = React.ComponentProps<typeof BookingPerformance>;
type Available = Extract<HqCommercialView, { status: "available" }>;
const views: Array<{ root: ReturnType<typeof createRoot>; host: HTMLElement }> =
  [];
const network = vi.fn(() => {
  throw new Error("SYNTHETIC booking performance tests forbid network");
});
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
      `${name} must be absent for offline tests`
    ).toBeUndefined();
});
beforeEach(() => {
  network.mockClear();
  vi.stubGlobal("fetch", network);
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      constructor() {
        throw new Error("XHR forbidden");
      }
    }
  );
});
afterEach(() => {
  for (const { root, host } of views.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
  expect(network).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// SYNTHETIC regression DTOs only. No production source, database, provider or manual actuals.
function coverage(
  knownSum: string | null = "10000.00",
  patch: Partial<HqMoneyCoverage> = {}
): HqMoneyCoverage {
  return {
    knownSum,
    coveredCount: knownSum === null ? 0 : 4,
    eligibleCount: 4,
    missingCount: knownSum === null ? 4 : 0,
    estimatedCount: 0,
    actualRecordedCount: knownSum === null ? 0 : 4,
    ...patch,
  };
}
function source(patch: Partial<HqCommercialSource> = {}): HqCommercialSource {
  return {
    publishedVersion: 4,
    generationId: 7,
    observedFrom: "2026-12-05T08:59:00.000Z",
    observedTo: "2026-12-05T09:00:00.000Z",
    publishedAt: "2026-12-05T09:00:10.000Z",
    sourceAgeSeconds: 60,
    stale: false,
    updateState: "idle",
    historyCoverage: "unknown",
    ...patch,
  };
}
function month(monthNumber: number): HqCommercialPeriod {
  return {
    month: monthNumber,
    calendar: monthNumber === 12 ? "open" : "closed",
    totals: {
      bookingCount: 4,
      grossSales: coverage(),
      grossProfit: coverage("1200.00"),
      baselineJltRetainedCommission: coverage("333.33", {
        estimatedCount: 4,
        actualRecordedCount: 0,
      }),
      completeJltRetainedCommission: coverage("777.77"),
      settledJltIncome: coverage("888.88"),
    },
    averageBookingValue: "2500.00",
    averageReason: null,
    completeSalesPopulation: true,
  };
}
function fixture(monthNumber = 12): Available {
  const monthly = Array.from({ length: 12 }, (_, index) => month(index + 1));
  return {
    status: "available",
    reason: null,
    year: 2026,
    month: monthNumber,
    source: source(),
    selected: structuredClone(monthly[monthNumber - 1]),
    monthly,
    comparison:
      monthNumber === 12
        ? {
            status: "not_comparable",
            reason: "SELECTED_MONTH_OPEN",
            previousMonth: 11,
            grossSalesDelta: null,
            bookingCountDelta: null,
            averageBookingValueDelta: null,
            grossProfitDelta: null,
          }
        : {
            status: "cohort_change",
            reason: null,
            previousMonth: monthNumber - 1,
            grossSalesDelta: "-2000.00",
            bookingCountDelta: -1,
            averageBookingValueDelta: "-500.00",
            grossProfitDelta: "-999.99",
          },
  };
}
function emptyFixture(
  monthNumber = 12,
  sourcePatch: Partial<HqCommercialSource> = {
    stale: true,
    updateState: "attention",
  }
): Available {
  const data = fixture(monthNumber);
  data.source = source(sourcePatch);
  data.selected.totals.bookingCount = 0;
  for (const key of [
    "grossSales",
    "grossProfit",
    "baselineJltRetainedCommission",
    "completeJltRetainedCommission",
    "settledJltIncome",
  ] as const)
    data.selected.totals[key] = coverage(null, {
      eligibleCount: 0,
      missingCount: 0,
    });
  data.selected.averageBookingValue = null;
  data.selected.averageReason = "NO_ACTIVE_BOOKINGS";
  data.selected.completeSalesPopulation = false;
  data.monthly[monthNumber - 1] = structuredClone(data.selected);
  return data;
}
function plan(monthNumber = 12) {
  const data = emptyHqTargetPlan(2026);
  data.revision = 4;
  data.annual.grossSales = "99999999.00";
  data.annual.jltIncome = "987654.32";
  Object.assign(data.months[0], {
    grossSales: "123456.78",
    bookingCount: 99,
    averageBookingValue: "1234.00",
    grossProfit: "2222.00",
  });
  Object.assign(data.months[monthNumber - 1], {
    grossSales: "15000.00",
    bookingCount: 6,
    averageBookingValue: "3000.00",
    grossProfit: "2000.00",
    jltIncome: "4321.99",
  });
  return data;
}
function breakdown(monthNumber = 12): HqCommercialBreakdown {
  return {
    status: "available",
    reason: null,
    year: 2026,
    month: monthNumber,
    calculatedAt: "2026-12-05T09:01:00.000Z",
    source: source(),
    owners: [
      {
        userId: 47,
        name: "SYNTHETIC Current Owner",
        attribution: "provisional_current_owner",
        bookingCount: 4,
        grossSales: coverage(),
        grossProfit: coverage("1200.00"),
        averageBookingValue: "2500.00",
      },
    ],
    suppliers: [
      {
        key: "SYNTHETIC-supplier",
        name: "SYNTHETIC Supplier",
        listedOnActiveBookings: 3,
        identity: "name_only",
      },
    ],
    ownerGroups: 1,
    supplierGroups: 1,
    shownLimit: 10,
    activeBookings: 5,
    unresolvedActiveBookings: 1,
    supplierIdentityWarnings: 1,
    basis: "saved_reporting_date_cohort",
  };
}
function mount(patch: Partial<Props> = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  views.push({ host, root });
  let props: Props = {
    period: { year: 2026, month: 12, mode: "month-to-date" },
    commercial: { data: fixture() },
    targets: { data: plan() },
    now: new Date("2026-12-05T09:01:00.000Z"),
    ...patch,
  };
  const render = (next: Partial<Props> = {}) => {
    props = { ...props, ...next };
    act(() => root.render(React.createElement(BookingPerformance, props)));
  };
  render();
  const scope = (label: string) => {
    const element = host.querySelector<HTMLElement>(`[aria-label="${label}"]`);
    expect(element, `Missing scope ${label}`).toBeTruthy();
    return element!;
  };
  return { host, render, scope };
}
function stat(scope: HTMLElement) {
  return scope.querySelector("dd")?.textContent;
}
function button(host: HTMLElement, label: string) {
  const value = Array.from(host.querySelectorAll("button")).find(
    node => node.textContent === label
  );
  expect(value, `Missing button ${label}`).toBeTruthy();
  return value!;
}
function click(host: HTMLElement, label: string) {
  act(() => button(host, label).click());
}
function closed(patch: Partial<Props> = {}) {
  return mount({
    period: { year: 2026, month: 11, mode: "previous-month" },
    commercial: { data: fixture(11) },
    targets: { data: plan(11) },
    ...patch,
  });
}

describe("BookingPerformance saved Orbit DTO presentation (SYNTHETIC offline)", () => {
  it("shows three compact active cohort metrics separately from manual records, actual income, cash and the estimate", () => {
    const v = mount();
    expect(stat(v.scope("Active gross sales"))).toBe("£10,000.00");
    expect(stat(v.scope("Active bookings"))).toBe("4");
    expect(stat(v.scope("Average booking value (ABV)"))).toBe("£2,500.00");
    expect(v.scope("Average booking value (ABV)").textContent).toContain(
      "Recorded gross sales ÷ active bookings"
    );
    expect(v.scope("Average booking value (ABV)").textContent).not.toContain(
      "Source-supplied average"
    );
    expect(stat(v.scope("Source confirmed gross booking profit"))).toBe(
      "£1,200.00"
    );
    expect(stat(v.scope("Baseline JLT estimate"))).toBe("£333.33");
    expect(v.host.textContent).toContain(
      "Orbit imported records • separate from Manual 2026"
    );
    expect(v.host.textContent).toContain(
      "Manual 2026 figures remain separate and unchanged"
    );
    expect(v.scope("Baseline JLT estimate").textContent).toContain("ESTIMATE");
    expect(v.scope("Baseline JLT estimate").textContent).toContain(
      "not actual JLT income, settled cash"
    );
    expect(v.host.textContent).not.toContain("£888.88");
    expect(v.host.textContent).not.toContain("£777.77");
    expect(v.host.textContent).not.toContain("£4,321.99");
    expect(v.host.querySelector("input")).toBeNull();
  });

  it("labels the open month whole saved cohort, not certified MTD, and refuses supplied full prior-month changes", () => {
    const data = fixture();
    data.comparison = fixture(11).comparison;
    const v = mount({ commercial: { data } });
    expect(v.host.textContent).toContain("Saved reporting-date cohort");
    expect(v.host.textContent).toContain("not certified month-to-date");
    expect(v.host.textContent).toContain(
      "Open month · partial calendar period"
    );
    expect(v.scope("Orbit cohort comparison").textContent).toContain(
      "Like-for-like month-to-date comparison is not supplied yet"
    );
    expect(v.scope("Orbit cohort comparison").textContent).not.toContain(
      "-£2,000.00"
    );
    expect(v.host.textContent).toContain("pace not assessed");
    expect(v.scope("Active gross sales").textContent).toContain(
      "Full-month target: £15,000.00"
    );
    expect(v.scope("Active gross sales").textContent).toContain(
      "-£5,000.00 vs target · -33.33% variance"
    );
    expect(v.scope("Active gross sales").textContent).toContain(
      "66.67% of target"
    );
  });

  it("uses only provided gross/bookings/ABV closed-cohort changes, never gross profit or reconstructed changes", () => {
    const v = closed();
    const text = v.scope("Orbit cohort comparison").textContent;
    expect(text).toContain("Vs October · closed saved cohorts");
    expect(text).toContain("Gross sales change-£2,000.00");
    expect(text).toContain("Active bookings change-1");
    expect(text).toContain("ABV change-£500.00");
    expect(text).not.toContain("999.99");
    const data = fixture(11);
    data.comparison.grossSalesDelta = null;
    data.comparison.averageBookingValueDelta = null;
    v.render({ commercial: { data } });
    expect(v.scope("Orbit cohort comparison").textContent).not.toContain(
      "Gross sales change"
    );
    expect(v.scope("Orbit cohort comparison").textContent).not.toContain(
      "ABV change"
    );
    expect(v.scope("Orbit cohort comparison").textContent).toContain(
      "Active bookings change-1"
    );
  });

  it("reads exactly the saved monthly target slots for sales, count, ABV and confirmed gross profit", () => {
    const v = closed();
    expect(v.scope("Active gross sales").textContent).toContain("£15,000.00");
    expect(v.scope("Active bookings").textContent).toContain(
      "Full-month target: 6"
    );
    expect(v.scope("Active bookings").textContent).toContain("-2 vs target");
    expect(v.scope("Average booking value (ABV)").textContent).toContain(
      "Full-month target: £3,000.00"
    );
    expect(v.scope("Average booking value (ABV)").textContent).toContain(
      "-£500.00 vs target"
    );
    expect(
      v.scope("Source confirmed gross booking profit").textContent
    ).toContain("Full-month target: £2,000.00");
    expect(
      v.scope("Source confirmed gross booking profit").textContent
    ).toContain("-£800.00 vs target");
    expect(v.host.textContent).not.toContain("123,456.78");
    expect(v.host.textContent).not.toContain("99,999,999.00");
    expect(v.scope("Baseline JLT estimate").textContent).not.toContain(
      "target:"
    );
  });

  it("keeps known partial subtotals and covered/eligible notes but withholds ABV and financial target gaps", () => {
    const data = fixture();
    data.selected.totals.grossSales = coverage("6000.00", {
      coveredCount: 2,
      missingCount: 2,
      actualRecordedCount: 2,
    });
    data.selected.totals.grossProfit = coverage("600.00", {
      coveredCount: 2,
      missingCount: 2,
      actualRecordedCount: 2,
    });
    data.selected.completeSalesPopulation = false;
    data.selected.averageBookingValue = null;
    data.selected.averageReason = "SYNTHETIC source incomplete sales";
    const v = mount({ commercial: { data } });
    expect(stat(v.scope("Active gross sales"))).toBe("£6,000.00");
    expect(v.scope("Active gross sales").textContent).toContain(
      "Known subtotal only · incomplete coverage · 2 covered / 4 eligible · 2 missing"
    );
    expect(stat(v.scope("Average booking value (ABV)"))).toBe("Unavailable");
    expect(v.scope("Average booking value (ABV)").textContent).toContain(
      "SYNTHETIC source incomplete sales"
    );
    expect(v.scope("Active gross sales").textContent).not.toContain(
      "vs target ·"
    );
    expect(
      v.scope("Source confirmed gross booking profit").textContent
    ).not.toContain("vs target ·");
    expect(v.scope("Active bookings").textContent).toContain("-2 vs target");
  });

  it("does not mistake full estimated coverage for source-confirmed financial target eligibility", () => {
    const data = fixture();
    data.selected.totals.grossProfit = coverage("1200.00", {
      estimatedCount: 4,
      actualRecordedCount: 0,
    });
    const v = mount({ commercial: { data } });
    expect(
      v.scope("Source confirmed gross booking profit").textContent
    ).toContain("4 estimated");
    expect(
      v.scope("Source confirmed gross booking profit").textContent
    ).not.toContain("-£800.00");
    expect(v.scope("Baseline JLT estimate").textContent).toContain(
      "Full financial coverage · 4 covered / 4 eligible"
    );
  });

  it("preserves genuine zero sales and targets without fabricating zero-base percentages", () => {
    const data = fixture();
    data.selected.totals.grossSales = coverage("0.00");
    data.selected.averageBookingValue = "0.00";
    const targets = plan();
    targets.months[11].grossSales = "0.00";
    targets.months[11].averageBookingValue = "0.00";
    const v = mount({ commercial: { data }, targets: { data: targets } });
    expect(stat(v.scope("Active gross sales"))).toBe("£0.00");
    expect(stat(v.scope("Average booking value (ABV)"))).toBe("£0.00");
    expect(v.scope("Active gross sales").textContent).toContain(
      "£0.00 vs target · percentage unavailable for zero target"
    );
    expect(v.scope("Active gross sales").textContent).not.toContain(
      "% of target"
    );
    targets.months[11].grossSales = "5000.00";
    data.selected.totals.grossSales = coverage("10000.00");
    v.render({ commercial: { data }, targets: { data: targets } });
    expect(v.scope("Active gross sales").textContent).toContain(
      "£5,000.00 vs target · 100.00% variance"
    );
    expect(v.scope("Active gross sales").textContent).toContain(
      "200.00% of target"
    );
  });

  it("distinguishes empty active populations and null money from zero, keeping ABV undefined", () => {
    const data = fixture();
    Object.assign(data.selected, {
      averageBookingValue: null,
      averageReason: null,
      completeSalesPopulation: false,
    });
    data.selected.totals.bookingCount = 0;
    for (const key of [
      "grossSales",
      "grossProfit",
      "baselineJltRetainedCommission",
    ] as const)
      data.selected.totals[key] = coverage(null, {
        eligibleCount: 0,
        missingCount: 0,
      });
    const v = mount({ commercial: { data } });
    expect(stat(v.scope("Active bookings"))).toBe("0");
    expect(stat(v.scope("Active gross sales"))).toBe("Unavailable");
    expect(stat(v.scope("Average booking value (ABV)"))).toBe("Unavailable");
    expect(v.scope("Average booking value (ABV)").textContent).toContain(
      "ABV is undefined, not zero"
    );
    expect(v.scope("Active gross sales").textContent).toContain(
      "No booking amounts in the saved report"
    );
  });

  it("keeps target gaps unset when the monthly plan is missing despite a large annual plan", () => {
    const targets = plan();
    targets.months[11].grossSales = null;
    targets.months[11].bookingCount = null;
    targets.months[11].averageBookingValue = null;
    targets.months[11].grossProfit = null;
    const v = mount({ targets: { data: targets } });
    for (const label of [
      "Active gross sales",
      "Active bookings",
      "Average booking value (ABV)",
      "Source confirmed gross booking profit",
    ]) {
      expect(v.scope(label).textContent).toContain(
        "Full-month target: Not set"
      );
      expect(v.scope(label).textContent).not.toContain("% of target");
    }
    expect(v.host.textContent).not.toContain("999,999");
  });

  it("withholds target state on pending, failed, mismatched-year and malformed saved plans without hiding Orbit actuals", () => {
    const v = mount();
    const bad = plan();
    bad.months.pop();
    const other = plan();
    other.year = 2027;
    for (const state of [
      { data: plan(), loading: true },
      { data: plan(), refreshing: true },
      { data: plan(), error: true },
      { data: other },
      { data: bad },
    ]) {
      v.render({ targets: state });
      expect(stat(v.scope("Active gross sales"))).toBe("£10,000.00");
      expect(v.scope("Active gross sales").textContent).not.toContain(
        "£15,000.00"
      );
      expect(v.scope("Active gross sales").textContent).not.toContain("66.67%");
    }
    const retry = vi.fn();
    v.render({ targets: { error: true, onRetry: retry } });
    click(v.host, "Retry orbit commercial targets");
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("shows stale, attention and updating warnings visibly, never positive target outcomes or supplied comparisons", () => {
    const v = closed();
    for (const patch of [
      { stale: true },
      { updateState: "attention" as const },
      { updateState: "updating" as const },
    ]) {
      const data = fixture(11);
      data.source = source(patch);
      v.render({ commercial: { data } });
      expect(stat(v.scope("Active gross sales"))).toBe("£10,000.00");
      expect(
        v.host.querySelector('[role="alert"], [role="status"]')
      ).toBeTruthy();
      expect(v.scope("Active gross sales").textContent).toContain(
        "Source not ready · target gap not assessed"
      );
      expect(v.scope("Active gross sales").textContent).not.toContain(
        "% of target"
      );
      expect(v.scope("Orbit cohort comparison").textContent).toContain(
        "cohort changes not assessed"
      );
      expect(v.scope("Orbit cohort comparison").textContent).not.toContain(
        "-£2,000.00"
      );
    }
  });

  it("discards stale available data during loading, refresh, failure and hung reads with independent local retry", () => {
    const retry = vi.fn();
    const v = mount();
    vi.useFakeTimers();
    v.render({
      commercial: { data: fixture(), loading: true, onRetry: retry },
    });
    expect(v.host.textContent).not.toContain("£10,000.00");
    expect(v.host.textContent).toContain("Loading orbit booking performance");
    act(() => vi.advanceTimersByTime(15001));
    expect(v.host.textContent).toContain(
      "Orbit booking performance is taking too long"
    );
    click(v.host, "Retry orbit booking performance");
    expect(retry).toHaveBeenCalledTimes(1);
    v.render({ commercial: { data: fixture(), refreshing: true } });
    expect(v.host.textContent).not.toContain("£10,000.00");
    v.render({ commercial: { data: fixture(), error: true } });
    expect(v.host.textContent).not.toContain("£10,000.00");
    expect(v.host.textContent).toContain(
      "Orbit booking performance is unavailable"
    );
  });

  it("expands source from/to/as-of/version/generation and explains future-dated current-month cohort rules", () => {
    const v = mount();
    const toggle = button(v.host, "Source and cohort details");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(v.host.textContent).not.toContain("generation 7");
    click(v.host, "Source and cohort details");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const details = document.getElementById(
      toggle.getAttribute("aria-controls")!
    )!;
    expect(details.textContent).toContain(
      "As of publication: 5 Dec 2026, 09:00"
    );
    expect(details.textContent).toContain(
      "Observed from 5 Dec 2026, 08:59 to 5 Dec 2026, 09:00"
    );
    expect(details.textContent).toContain("Published version 4 · generation 7");
    expect(details.textContent).toContain(
      "future-dated bookings within that month"
    );
    expect(details.textContent).toContain("not an elapsed-to-today cutoff");
    expect(details.textContent).toContain(
      "No VAT, commission split, FX or cash calculation"
    );
  });

  it("renders twelve bar slots with null gaps, real zero and complete/partial status; exact table stays source-string based", () => {
    const data = fixture();
    data.monthly[0].totals.grossSales = coverage(null);
    data.monthly[1].totals.grossSales = coverage("0.00");
    data.monthly[2].totals.grossSales = coverage("1234.56", {
      coveredCount: 2,
      missingCount: 2,
      actualRecordedCount: 2,
    });
    data.monthly[2].completeSalesPopulation = false;
    const v = mount({ commercial: { data } });
    const chart = v.host.querySelector('[data-testid="orbit-sales-chart"]')!;
    expect(chart.children).toHaveLength(12);
    expect(
      chart.querySelector('[data-month="1"]')?.getAttribute("data-coverage")
    ).toBe("unavailable");
    expect(
      chart.querySelector('[data-month="1"]')?.getAttribute("data-value")
    ).toBe("missing");
    expect(
      chart.querySelector('[data-month="2"]')?.getAttribute("data-value")
    ).toBe("0.00");
    expect(
      chart.querySelector('[data-month="2"]')?.getAttribute("data-coverage")
    ).toBe("complete");
    expect(
      chart.querySelector('[data-month="3"]')?.getAttribute("data-coverage")
    ).toBe("partial");
    expect(v.host.querySelector("table")).toBeNull();
    click(v.host, "View exact sales table");
    const table = v.scope("12 month Orbit gross sales").querySelector("table")!;
    expect(table.querySelectorAll("tbody tr")).toHaveLength(12);
    const rows = Array.from(table.querySelectorAll("tbody tr"));
    expect(rows[0].textContent).toContain("JanuaryUnavailable");
    expect(rows[1].textContent).toContain("February£0.00");
    expect(rows[2].textContent).toContain("March£1,234.56");
    expect(rows[2].textContent).toContain("2 covered / 4 eligible");
    expect(rows[11].textContent).toContain(
      "Open month · partial calendar period"
    );
    expect(table.closest("div")?.className).toContain("overflow-x-auto");
    expect(
      button(v.host, "Show sales chart").getAttribute("aria-pressed")
    ).toBe("true");
    click(v.host, "Show sales chart");
    expect(
      v.scope("12 month Orbit gross sales").querySelector("table")
    ).toBeNull();
  });

  it("does not load or start a breakdown deadline until explicit opening; calls once and retains parent-owned read state", () => {
    vi.useFakeTimers();
    const load = vi.fn();
    const v = mount({ breakdown: { loading: true }, onLoadBreakdown: load });
    expect(load).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(20000));
    expect(v.host.textContent).not.toContain(
      "Orbit owner and supplier details is taking too long"
    );
    expect(v.host.textContent).not.toContain(
      "Loading orbit owner and supplier details"
    );
    const toggle = button(v.host, "Owner and supplier details");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    click(v.host, "Owner and supplier details");
    expect(load).toHaveBeenCalledTimes(1);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(v.host.textContent).toContain(
      "Loading orbit owner and supplier details"
    );
    expect(
      document.getElementById(toggle.getAttribute("aria-controls")!)
    ).toBeTruthy();
    act(() => vi.advanceTimersByTime(15001));
    expect(v.host.textContent).toContain(
      "Orbit owner and supplier details is taking too long"
    );
    v.render({ breakdown: { data: breakdown() } });
    expect(v.host.textContent).toContain("SYNTHETIC Current Owner");
    click(v.host, "Owner and supplier details");
    click(v.host, "Owner and supplier details");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("shows provisional owner active count/gross coverage/ABV without unsupported individual routes and non-additive supplier identities", () => {
    const v = mount({ breakdown: { data: breakdown() } });
    click(v.host, "Owner and supplier details");
    const owners = v.scope("Provisional current owners");
    expect(owners.textContent).toContain("not the original selling agent");
    expect(owners.textContent).toContain("SYNTHETIC Current Owner4£10,000.00");
    expect(owners.textContent).toContain("£2,500.00");
    expect(owners.textContent).toContain(
      "1 active bookings have unresolved owner grouping"
    );
    expect(owners.querySelector("a")).toBeNull();
    const suppliers = v.scope("Suppliers listed on active bookings");
    expect(suppliers.textContent).toContain("Non-additive counts");
    expect(suppliers.textContent).toContain(
      "Saved child activity is not certified"
    );
    expect(suppliers.textContent).toContain("not a financial table");
    expect(suppliers.textContent).toContain("1 supplier identity warnings");
    expect(suppliers.textContent).toContain(
      "SYNTHETIC Supplier3name only · identity warning"
    );
    expect(suppliers.querySelector("table")?.textContent).not.toContain("£");
  });

  it("blocks stale breakdown rows for mismatch, changed publication, loading, refresh and error; retry is local", () => {
    const v = mount({ breakdown: { data: breakdown() } });
    click(v.host, "Owner and supplier details");
    const mismatch = breakdown();
    mismatch.month = 11;
    const changed = breakdown();
    changed.source!.generationId = 8;
    for (const state of [
      { data: mismatch },
      { data: changed },
      { data: breakdown(), loading: true },
      { data: breakdown(), refreshing: true },
      { data: breakdown(), error: true },
    ]) {
      v.render({ breakdown: state });
      expect(v.host.textContent).not.toContain("SYNTHETIC Current Owner");
      expect(v.host.textContent).not.toContain("SYNTHETIC Supplier");
      expect(stat(v.scope("Active gross sales"))).toBe("£10,000.00");
    }
    const retry = vi.fn();
    v.render({ breakdown: { error: true, onRetry: retry } });
    click(v.host, "Retry orbit owner and supplier details");
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("shows genuine empty breakdown groups without asserting zero supplier business", () => {
    const empty = breakdown();
    Object.assign(empty, {
      owners: [],
      suppliers: [],
      ownerGroups: 0,
      supplierGroups: 0,
      activeBookings: 0,
      unresolvedActiveBookings: 0,
      supplierIdentityWarnings: 0,
    });
    const v = mount({ breakdown: { data: empty } });
    click(v.host, "Owner and supplier details");
    expect(v.host.textContent).toContain(
      "No resolved current owner rows are available"
    );
    expect(v.host.textContent).toContain(
      "Missing child activity is not zero supplier business"
    );
  });

  it("fails locally on invalid selections, year/month mismatch and malformed monthly coverage rather than reusing prior numbers", () => {
    const v = mount();
    for (const period of [
      { year: 2026, month: 13, mode: "custom" as const },
      { year: 1999, month: 12, mode: "custom" as const },
      { year: 2026, month: 1.5, mode: "custom" as const },
    ]) {
      v.render({ period });
      expect(v.host.textContent).toContain("Invalid reporting period");
      expect(v.host.textContent).not.toContain("£10,000.00");
    }
    v.render({ period: { year: 2027, month: 12, mode: "custom" } });
    expect(v.host.textContent).toContain("does not match the selected period");
    expect(v.host.textContent).not.toContain("£10,000.00");
    v.render({ period: { year: 2026, month: 11, mode: "previous-month" } });
    expect(v.host.textContent).not.toContain("£10,000.00");
    const bad = fixture();
    bad.monthly[0].totals.grossSales.knownSum = "NaN";
    v.render({
      period: { year: 2026, month: 12, mode: "month-to-date" },
      commercial: { data: bad },
    });
    expect(v.host.textContent).not.toContain("£10,000.00");
    expect(v.host.textContent).toContain("invalid coverage");
  });

  it("reports unavailable DTOs, weekly and unsupported quarter selections without monthly targets or fabricated Orbit math", () => {
    const load = vi.fn();
    const v = mount({ onLoadBreakdown: load });
    v.render({ period: { year: 2026, month: 12, mode: "week" } });
    expect(v.host.textContent).toContain(
      "Weekly Orbit reporting is not supported"
    );
    expect(v.host.textContent).not.toContain("£");
    expect(v.host.textContent).not.toContain("December");
    v.render({
      period: {
        year: 2026,
        month: 12,
        mode: "quarter" as Props["period"]["mode"],
      },
    });
    expect(v.host.textContent).toContain("Quarter reporting is not supported");
    expect(v.host.textContent).not.toContain("£");
    v.render({
      period: { year: 2026, month: 12, mode: "month-to-date" },
      commercial: {
        data: {
          status: "unavailable",
          reason: "SYNTHETIC source unavailable",
          year: 2026,
          month: 12,
          source: null,
          selected: null,
          monthly: [],
          comparison: null,
        },
      },
    });
    expect(v.host.textContent).toContain("SYNTHETIC source unavailable");
    expect(v.host.textContent).not.toContain("£");
    expect(load).not.toHaveBeenCalled();
  });

  it("does not assess future-month headline values or target outcomes", () => {
    const data = fixture();
    data.selected.calendar = "future";
    const v = mount({
      commercial: { data },
      now: new Date("2026-11-05T09:00:00.000Z"),
    });
    expect(stat(v.scope("Active gross sales"))).toBe("Unavailable");
    expect(stat(v.scope("Active bookings"))).toBe("Unavailable");
    expect(stat(v.scope("Average booking value (ABV)"))).toBe("Unavailable");
    expect(v.host.textContent).toContain(
      "Future month · performance and target outcomes are not assessed"
    );
    expect(v.scope("Active gross sales").textContent).not.toContain(
      "% of target"
    );
  });

  it("replaces the December stale attention empty state with one compact notice and no zero or action claims", () => {
    const retry = vi.fn();
    const load = vi.fn();
    const v = mount({
      commercial: { data: emptyFixture(), onRetry: retry },
      targets: { error: true, onRetry: retry },
      onLoadBreakdown: load,
    });
    const notice = v.scope("Saved month figures unavailable");
    expect(notice.querySelector("h3")?.textContent).toBe(
      "December figures are not available yet"
    );
    expect(notice.textContent).toContain(
      "saved Orbit report has no active bookings for this month and is not current"
    );
    expect(notice.textContent).toContain(
      "not evidence of zero sales or zero bookings"
    );
    expect(notice.textContent).toContain(
      "This section shows booking sales and booking numbers, not JLT income."
    );
    expect(notice.textContent).toContain(
      "Current December performance is unknown."
    );
    expect(notice.textContent).toContain("The report is marked out of date");
    expect(notice.textContent).toContain("Update status: needs attention");
    expect(v.host.querySelectorAll("article")).toHaveLength(0);
    expect(v.host.querySelector("dd")).toBeNull();
    expect(
      v.host.querySelector('[aria-label="Orbit cohort comparison"]')
    ).toBeNull();
    expect(v.host.textContent).not.toMatch(
      /target|cohort changes|NO_ACTIVE_BOOKINGS|£0\.00|0 bookings/i
    );
    expect(
      Array.from(v.host.querySelectorAll("button"), node => node.textContent)
    ).toEqual(["Source and cohort details", "View saved sales history"]);
    expect(retry).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  it("uses neutral update wording for empty updating and attention reports without inventing a backend cause", () => {
    const v = mount({
      commercial: { data: emptyFixture(12, { updateState: "updating" }) },
    });
    expect(v.scope("Saved month figures unavailable").textContent).toContain(
      "Update status: update in progress"
    );
    expect(v.host.textContent).not.toContain("marked out of date");
    v.render({
      commercial: { data: emptyFixture(12, { updateState: "attention" }) },
    });
    expect(v.scope("Saved month figures unavailable").textContent).toContain(
      "Update status: needs attention"
    );
    expect(v.host.textContent).not.toMatch(
      /failed|broken|database|credentials|retry|repair|bootstrap/i
    );
  });

  it("withholds historical empty figures when an idle nonstale source observation predates the selected month", () => {
    const data = emptyFixture(11, {
      observedFrom: "2025-10-31T23:59:00.000Z",
      observedTo: "2025-10-31T23:59:59.000Z",
      stale: false,
      updateState: "idle",
    });
    const v = closed({ commercial: { data } });
    const notice = v.scope("Saved month figures unavailable");
    expect(notice.textContent).toContain(
      "November figures are not available yet"
    );
    expect(notice.textContent).toContain(
      "This observation predates November 2026"
    );
    expect(notice.textContent).toContain(
      "Update status: no update in progress"
    );
    expect(notice.textContent).not.toContain("marked out of date");
    expect(v.host.querySelector("article")).toBeNull();
  });

  it("visibly reports the exact last observation in London time rather than the later publication time", () => {
    const data = emptyFixture(7, {
      observedFrom: "2026-06-30T23:14:00.000Z",
      observedTo: "2026-06-30T23:15:42.123Z",
      publishedAt: "2026-12-05T09:00:10.000Z",
      stale: true,
      updateState: "idle",
    });
    const v = mount({
      period: { year: 2026, month: 7, mode: "custom" },
      commercial: { data },
    });
    const notice = v.scope("Saved month figures unavailable");
    const time = notice.querySelector("time")!;
    expect(time.getAttribute("datetime")).toBe(data.source.observedTo);
    expect(time.textContent).toBe("1 Jul 2026, 00:15:42.123 (London)");
    expect(notice.textContent).toContain("Last source observation:");
    expect(notice.textContent).not.toContain("predates July");
    expect(v.host.textContent).not.toContain("5 Dec 2026");
    expect(v.host.textContent).not.toContain("As of publication");
  });

  it("compares observation months in London including the summer UTC month boundary", () => {
    const make = (observedTo: string) =>
      emptyFixture(7, {
        observedFrom: "2026-06-30T22:58:00.000Z",
        observedTo,
        stale: false,
        updateState: "idle",
      });
    const v = mount({
      period: { year: 2026, month: 7, mode: "custom" },
      commercial: { data: make("2026-06-30T23:00:00.000Z") },
    });
    expect(stat(v.scope("Active bookings"))).toBe("0");
    expect(
      v.host.querySelector('[aria-label="Saved month figures unavailable"]')
    ).toBeNull();
    v.render({ commercial: { data: make("2026-06-30T22:59:59.999Z") } });
    expect(v.scope("Saved month figures unavailable").textContent).toContain(
      "This observation predates July 2026"
    );
  });

  it("preserves nonempty stale partial subtotals and source coverage instead of collapsing them", () => {
    const data = emptyFixture();
    data.selected.totals.bookingCount = 4;
    data.selected.totals.grossSales = coverage("6000.00", {
      coveredCount: 2,
      actualRecordedCount: 2,
      missingCount: 2,
    });
    const v = mount({ commercial: { data } });
    expect(stat(v.scope("Active gross sales"))).toBe("£6,000.00");
    expect(stat(v.scope("Active bookings"))).toBe("4");
    expect(v.scope("Active gross sales").textContent).toContain(
      "2 covered / 4 eligible · 2 missing"
    );
    expect(v.host.textContent).toContain("Saved Orbit source is stale");
    expect(v.scope("Active gross sales").textContent).toContain(
      "Source not ready · target gap not assessed"
    );
    expect(
      v.host.querySelector('[aria-label="Saved month figures unavailable"]')
    ).toBeNull();
    data.selected.totals.grossSales = coverage(null);
    v.render({ commercial: { data } });
    expect(stat(v.scope("Active bookings"))).toBe("4");
    expect(stat(v.scope("Active gross sales"))).toBe("Unavailable");
  });

  it("keeps a current fresh idle empty report on the existing zero-count path with missing amounts not zero", () => {
    const v = mount({ commercial: { data: emptyFixture(12, {}) } });
    expect(stat(v.scope("Active bookings"))).toBe("0");
    expect(stat(v.scope("Active gross sales"))).toBe("Unavailable");
    expect(stat(v.scope("Average booking value (ABV)"))).toBe("Unavailable");
    expect(v.scope("Active gross sales").textContent).toContain(
      "No booking amounts in the saved report"
    );
    expect(v.scope("Average booking value (ABV)").textContent).toContain(
      "No active bookings · ABV is undefined, not zero"
    );
    expect(v.host.textContent).not.toContain("NO_ACTIVE_BOOKINGS");
    expect(v.host.querySelectorAll("article")).toHaveLength(5);
    expect(
      v.host.querySelector('[data-testid="orbit-sales-chart"]')
    ).toBeTruthy();
  });

  it("retains genuine recorded zero amounts even when the remaining stale empty totals are unknown", () => {
    const v = mount();
    for (const [key, label] of [
      ["grossSales", "Active gross sales"],
      ["grossProfit", "Source confirmed gross booking profit"],
      ["baselineJltRetainedCommission", "Baseline JLT estimate"],
    ] as const) {
      const data = emptyFixture();
      data.selected.totals[key] = coverage("0.00", {
        coveredCount: 0,
        eligibleCount: 0,
        actualRecordedCount: 0,
      });
      v.render({ commercial: { data } });
      expect(stat(v.scope(label))).toBe("£0.00");
      expect(
        v.host.querySelector('[aria-label="Saved month figures unavailable"]')
      ).toBeNull();
    }
  });

  it("does not collapse unusual zero-count rows with any known complete commission or settled income amount", () => {
    const v = mount();
    for (const key of [
      "completeJltRetainedCommission",
      "settledJltIncome",
    ] as const) {
      for (const knownSum of ["0.00", "42.01"]) {
        const data = emptyFixture();
        data.selected.totals[key] = coverage(knownSum);
        v.render({ commercial: { data } });
        expect(
          v.host.querySelector('[aria-label="Saved month figures unavailable"]')
        ).toBeNull();
        expect(v.host.querySelectorAll("article")).toHaveLength(5);
        expect(stat(v.scope("Active bookings"))).toBe("0");
        expect(v.host.textContent).not.toContain("£42.01");
      }
    }
  });

  it("retains saved prior sales chart and exact table only behind the empty-state history disclosure without automatic detail reads", () => {
    vi.useFakeTimers();
    const load = vi.fn();
    const data = emptyFixture();
    data.monthly[10].totals.grossSales = coverage("1234.56");
    const before = structuredClone(data);
    const v = mount({
      commercial: { data },
      onLoadBreakdown: load,
      breakdown: { loading: true },
    });
    const toggle = button(v.host, "View saved sales history");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(
      v.host.querySelector('[data-testid="orbit-sales-chart"]')
    ).toBeNull();
    expect(v.host.querySelector("table")).toBeNull();
    act(() => vi.advanceTimersByTime(20000));
    click(v.host, "View saved sales history");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      document.getElementById(toggle.getAttribute("aria-controls")!)
    ).toBeTruthy();
    const chart = v.host.querySelector('[data-testid="orbit-sales-chart"]')!;
    expect(chart.children).toHaveLength(12);
    expect(
      chart.querySelector('[data-month="11"]')?.getAttribute("data-value")
    ).toBe("1234.56");
    expect(
      chart.querySelector('[data-month="12"]')?.getAttribute("data-value")
    ).toBe("missing");
    click(v.host, "View exact sales table");
    const rows = v.host.querySelectorAll("tbody tr");
    expect(rows[10].textContent).toContain("November£1,234.56");
    expect(rows[11].querySelectorAll("td")[1].textContent).toBe("Unavailable");
    click(v.host, "View saved sales history");
    expect(v.host.querySelector("table")).toBeNull();
    expect(load).not.toHaveBeenCalled();
    expect(v.host.textContent).not.toContain("taking too long");
    expect(data).toEqual(before);
  });

  it("withholds empty annual table booking zeros for stale updating attention and pre-month observations but retains ready zeros", () => {
    const v = mount();
    click(v.host, "View exact sales table");
    for (const [patch, status] of [
      [{ stale: true }, "report marked out of date"],
      [{ updateState: "updating" }, "update in progress"],
      [{ updateState: "attention" }, "update needs attention"],
      [
        {
          observedFrom: "2026-10-31T23:58:00.000Z",
          observedTo: "2026-10-31T23:59:00.000Z",
        },
        "observation predates this month",
      ],
      [{}, null],
    ] as Array<[Partial<HqCommercialSource>, string | null]>) {
      const data = fixture();
      data.source = source(patch);
      data.monthly[10] = emptyFixture(11).selected;
      const before = structuredClone(data);
      v.render({ commercial: { data } });
      const row = v.host.querySelectorAll("tbody tr")[10];
      const cells = row.querySelectorAll("td");
      expect(cells[0].textContent).toBe("Unavailable");
      expect(cells[1].textContent).toBe(status ? "Unavailable" : "0");
      expect(cells[2].textContent).toBe(
        "No booking amounts in the saved report"
      );
      if (status) expect(cells[3].textContent).toContain(status);
      expect(
        v.host.querySelectorAll("tbody tr")[0].querySelectorAll("td")[1]
          .textContent
      ).toBe("4");
      expect(data).toEqual(before);
    }
  });

  it("toggles source and history details locally and resets both disclosures and exact-table mode on a month switch", () => {
    const load = vi.fn();
    const v = mount({
      commercial: { data: emptyFixture() },
      onLoadBreakdown: load,
    });
    const sourceToggle = button(v.host, "Source and cohort details");
    expect(sourceToggle.getAttribute("aria-expanded")).toBe("false");
    expect(v.host.textContent).not.toContain("generation 7");
    click(v.host, "Source and cohort details");
    expect(sourceToggle.getAttribute("aria-expanded")).toBe("true");
    expect(v.host.textContent).toContain("Published version 4 · generation 7");
    click(v.host, "Source and cohort details");
    expect(v.host.textContent).not.toContain("generation 7");
    click(v.host, "Source and cohort details");
    click(v.host, "View saved sales history");
    click(v.host, "View exact sales table");
    v.render({
      period: { year: 2026, month: 11, mode: "previous-month" },
      commercial: { data: emptyFixture(11) },
    });
    expect(v.scope("Saved month figures unavailable").textContent).toContain(
      "November figures are not available yet"
    );
    expect(
      button(v.host, "Source and cohort details").getAttribute("aria-expanded")
    ).toBe("false");
    expect(
      button(v.host, "View saved sales history").getAttribute("aria-expanded")
    ).toBe("false");
    expect(v.host.querySelector("table")).toBeNull();
    expect(v.host.textContent).not.toContain("generation 7");
    click(v.host, "View saved sales history");
    expect(
      v.host.querySelector('[data-testid="orbit-sales-chart"]')
    ).toBeTruthy();
    expect(load).not.toHaveBeenCalled();
  });

  it("leaves future empty month handling unavailable rather than applying the nonfuture notice", () => {
    const data = emptyFixture();
    data.selected.calendar = "future";
    const v = mount({
      commercial: { data },
      now: new Date("2026-11-05T09:00:00.000Z"),
    });
    expect(
      v.host.querySelector('[aria-label="Saved month figures unavailable"]')
    ).toBeNull();
    expect(stat(v.scope("Active bookings"))).toBe("Unavailable");
    expect(stat(v.scope("Active gross sales"))).toBe("Unavailable");
    expect(v.host.textContent).toContain(
      "Future month · performance and target outcomes are not assessed"
    );
    expect(v.host.querySelectorAll("article")).toHaveLength(5);
    expect(v.host.textContent).not.toContain("View saved sales history");
  });

  it("translates production average reason codes without hiding unrecognized safe source messages", () => {
    const data = fixture();
    data.selected.averageBookingValue = null;
    data.selected.completeSalesPopulation = false;
    const v = mount();
    for (const [reason, message] of [
      ["NO_ACTIVE_BOOKINGS", "No active bookings · ABV is undefined, not zero"],
      [
        "GROSS_SALES_COVERAGE_INCOMPLETE",
        "Some booking sales amounts are missing · average booking value is unavailable",
      ],
      ["SYNTHETIC <b>source note</b>", "SYNTHETIC <b>source note</b>"],
    ]) {
      data.selected.averageReason = reason;
      v.render({ commercial: { data } });
      expect(v.scope("Average booking value (ABV)").textContent).toContain(
        message
      );
      expect(v.host.textContent).not.toMatch(
        /NO_ACTIVE_BOOKINGS|GROSS_SALES_COVERAGE_INCOMPLETE/
      );
      expect(
        v.scope("Average booking value (ABV)").querySelector("b")
      ).toBeNull();
    }
  });
});
