// @vitest-environment happy-dom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HqBusinessOverview,
  HQ_PORTAL_UNAVAILABLE,
  HQ_WORKLOAD_NOT_STARTED,
  hqOverviewMoney,
  hqOverviewSourceAge,
  hqOverviewWorkloadDates,
  type HqBusinessOverviewProps,
  type HqPortalStates,
} from "./HqBusinessOverview";
import { HQ_PORTAL_SECTIONS } from "@shared/management-hq-portal-overview";
import {
  emptyHqHistoricalBaseline,
  hqHistoricalBaselineSchema,
  HQ_HISTORY_DEFINITIONS,
  hqHistoryMonthBounds,
  type HqHistoricalBaseline as Baseline,
  type HqHistoryMetric,
} from "@shared/management-hq-history";
import {
  HqDom,
  testCoverage,
  testOverview,
  testPlan,
  testPortal,
} from "./hq-test-support";
let dom: HqDom;
let props: HqBusinessOverviewProps;
async function render(patch: Partial<HqBusinessOverviewProps> = {}) {
  props = { ...props, ...patch };
  await dom.render(React.createElement(HqBusinessOverview, props));
}
beforeEach(() => {
  dom = new HqDom();
  props = {
    data: testOverview(),
    year: 2026,
    now: "2026-12-01T10:00:00Z",
    plan: testPlan(),
    portal: Object.fromEntries(
      HQ_PORTAL_SECTIONS.map(section => [
        section,
        { data: testPortal(section) },
      ])
    ) as HqPortalStates,
    onRefresh: vi.fn(),
    onOpenReports: vi.fn(),
    onEditTargets: vi.fn(),
  };
});
afterEach(async () => {
  await dom.destroy();
});
function manualBaseline(
  entries: [number, HqHistoryMetric, string | number][] = [
    [6, "grossSales", "2408634.58"],
  ]
): Baseline {
  const baseline = emptyHqHistoricalBaseline();
  Object.assign(baseline, {
    revision: 1,
    reason: "Saved legacy figures",
    updatedAt: "2026-12-01T10:00:00.000Z",
    updatedBy: 47,
  });
  for (const [month, metric, value] of entries) {
    const bounds = hqHistoryMonthBounds(month);
    Object.assign(baseline.months[month - 1][metric], {
      value,
      status: "provisional",
      coverage: "full_month",
      coveredFrom: bounds.from,
      coveredToExclusive: bounds.toExclusive,
      definitionVersion: HQ_HISTORY_DEFINITIONS[metric],
      sourceReference: "Legacy monthly report",
      changedRevision: 1,
      updatedAt: baseline.updatedAt,
      updatedBy: baseline.updatedBy,
    });
  }
  expect(hqHistoricalBaselineSchema.safeParse(baseline).success).toBe(true);
  return baseline;
}
function commercialCard(label: string) {
  return [...dom.container.querySelectorAll("dt")].find(node =>
    node.textContent?.startsWith(label)
  )!.parentElement!;
}
function dataDetails() {
  return dom.container.querySelector<HTMLDetailsElement>(
    'details[aria-label="Data details"]'
  )!;
}
function financialDetails() {
  return dom.container.querySelector(
    '[aria-label="Financial definitions and coverage"]'
  )!;
}
function juneOverview() {
  const overview = testOverview(2026, 6);
  overview.report!.totals.grossSales = testCoverage("1276906.46");
  overview.report!.monthly[0].month = 6;
  return overview;
}
function annualOverview() {
  const overview = testOverview();
  overview.report!.monthly = Array.from({ length: 12 }, (_, index) => {
    const row = structuredClone(testOverview().report!.monthly[0]);
    row.month = index + 1;
    row.totals.grossSales.knownSum = row.month === 6 ? "1276906.46" : "1000.01";
    return row;
  });
  overview.report!.totals.grossSales.knownSum = "1287906.57";
  overview.report!.totals.grossProfit.knownSum = "1200.00";
  overview.report!.totals.bookingCount = 24;
  return overview;
}
describe("recorded manual 2026 overview", () => {
  it("shows June's entered £2,408,634.58 instead of Orbit's £1,276,906.46 in both headline and monthly table", async () => {
    const data = juneOverview();
    const original = structuredClone(data);
    const baseline = manualBaseline();
    const saved = structuredClone(baseline);
    await render({ data, month: 6, manualBaseline: baseline });
    const sales = commercialCard("Gross sales");
    expect(sales.querySelector("dd")!.textContent).toBe("£2,408,634.58");
    expect(sales.textContent).toContain("Manual 2026");
    const june = [...dom.container.querySelectorAll("tbody tr")].find(
      row => row.querySelector("th")?.textContent === "Jun"
    )!;
    expect(june.children[1].textContent).toContain("£2,408,634.58");
    expect(june.children[1].textContent).not.toContain("£1,276,906.46");
    expect(june.children[1].textContent).toContain("Manual 2026");
    expect(commercialCard("Bookings").textContent).toContain("Orbit");
    expect(commercialCard("Booking gross profit").textContent).toContain(
      "Orbit"
    );
    expect(data).toEqual(original);
    expect(baseline).toEqual(saved);
  });
  it.each([
    ["grossSales", "0.00", "Gross sales", "£0.00"],
    ["grossProfit", "-0.01", "Booking gross profit", "£-0.01"],
    ["bookingCount", 0, "Bookings", "0"],
  ] as const)(
    "uses explicit manual %s independently, including zero and signed profit",
    async (metric, value, label, formatted) => {
      await render({
        data: juneOverview(),
        month: 6,
        manualBaseline: manualBaseline([[6, metric, value]]),
      });
      expect(commercialCard(label).querySelector("dd")!.textContent).toBe(
        formatted
      );
      expect(commercialCard(label).textContent).toContain("Manual 2026");
      for (const [other, otherLabel] of [
        ["grossSales", "Gross sales"],
        ["grossProfit", "Booking gross profit"],
        ["bookingCount", "Bookings"],
      ])
        if (other !== metric)
          expect(commercialCard(otherLabel).textContent).toContain("Orbit");
      expect(
        commercialCard("Gross margin").querySelector("dd")!.textContent
      ).toBe("Unavailable");
      expect(
        commercialCard("Average booking value").querySelector("dd")!.textContent
      ).toBe("Unavailable");
    }
  );
  it("treats blank/cleared cells as Orbit fallback after a settled valid read", async () => {
    const baseline = manualBaseline();
    const june = baseline.months[5].grossSales;
    Object.assign(june, {
      value: null,
      status: "withdrawn",
      coverage: "missing",
      coveredFrom: null,
      coveredToExclusive: null,
    });
    expect(hqHistoricalBaselineSchema.safeParse(baseline).success).toBe(true);
    await render({
      data: juneOverview(),
      month: 6,
      manualBaseline: baseline,
      manualLoading: false,
    });
    expect(commercialCard("Gross sales").querySelector("dd")!.textContent).toBe(
      "£1,276,906.46"
    );
    expect(commercialCard("Gross sales").textContent).toContain("Orbit");
    await render({ manualBaseline: emptyHqHistoricalBaseline() });
    expect(commercialCard("Gross sales").querySelector("dd")!.textContent).toBe(
      "£1,276,906.46"
    );
  });
  it("does not replace unchanged annual Orbit totals when the valid manual baseline is empty", async () => {
    await render({
      manualBaseline: emptyHqHistoricalBaseline(),
      manualLoading: false,
    });
    expect(commercialCard("Gross sales").querySelector("dd")!.textContent).toBe(
      "£1,000.00"
    );
    expect(commercialCard("Gross sales").textContent).toContain("Orbit");
    expect(
      commercialCard("Gross margin").querySelector("dd")!.textContent
    ).toBe("10.00%");
    expect(
      commercialCard("Average booking value").querySelector("dd")!.textContent
    ).toBe("£500.00");
  });
  it("replaces June once in annual sales with an exact £1,131,728.12 change, retaining unrelated profit and count", async () => {
    const data = annualOverview();
    const original = structuredClone(data);
    await render({ data, manualBaseline: manualBaseline() });
    const sales = commercialCard("Gross sales");
    expect(sales.querySelector("dd")!.textContent).toBe("£2,419,634.69");
    expect(sales.textContent).toContain("Manual 2026 + Orbit");
    expect(financialDetails().textContent).toContain(
      "1 entered month; 11 complete Orbit months"
    );
    expect(financialDetails().textContent).toContain("Each month counted once");
    expect(sales.textContent).not.toContain("partial total");
    expect(
      commercialCard("Booking gross profit").querySelector("dd")!.textContent
    ).toBe("£1,200.00");
    expect(commercialCard("Bookings").querySelector("dd")!.textContent).toBe(
      "24"
    );
    const june = [...dom.container.querySelectorAll("tbody tr")].find(
      row => row.querySelector("th")?.textContent === "Jun"
    )!;
    expect(june.children[1].textContent).toContain("£2,408,634.58");
    expect(june.children[2].textContent).toContain("£100.00");
    expect(june.children[2].textContent).toContain("Orbit");
    expect(data).toEqual(original);
  });
  it("chooses manual or Orbit independently for every annual metric and month, never adding both", async () => {
    const data = annualOverview();
    const original = structuredClone(data);
    await render({
      data,
      manualBaseline: manualBaseline([
        [6, "grossSales", "0.00"],
        [7, "grossSales", "0.02"],
        [6, "grossProfit", "-0.01"],
        [7, "bookingCount", 0],
      ]),
    });
    expect(commercialCard("Gross sales").querySelector("dd")!.textContent).toBe(
      "£10,000.12"
    );
    expect(financialDetails().textContent).toContain(
      "2 entered months; 10 complete Orbit months"
    );
    expect(
      commercialCard("Booking gross profit").querySelector("dd")!.textContent
    ).toBe("£1,099.99");
    expect(financialDetails().textContent).toContain(
      "1 entered month; 11 complete Orbit months"
    );
    expect(commercialCard("Bookings").querySelector("dd")!.textContent).toBe(
      "22"
    );
    expect(financialDetails().textContent).toContain(
      "1 entered month; 11 complete Orbit months"
    );
    expect(data).toEqual(original);
  });
  it("sums annual manual money and counts without binary precision loss or unsafe integer overflow", async () => {
    await render({
      data: null,
      manualBaseline: manualBaseline([
        [1, "grossSales", "999999999999999.99"],
        [2, "grossSales", "0.02"],
        [1, "grossProfit", "-0.02"],
        [2, "grossProfit", "0.01"],
        [1, "bookingCount", Number.MAX_SAFE_INTEGER],
        [2, "bookingCount", Number.MAX_SAFE_INTEGER],
      ]),
    });
    expect(commercialCard("Gross sales").querySelector("dd")!.textContent).toBe(
      "£1,000,000,000,000,000.01"
    );
    expect(
      commercialCard("Booking gross profit").querySelector("dd")!.textContent
    ).toBe("£-0.01");
    expect(commercialCard("Bookings").querySelector("dd")!.textContent).toBe(
      "18,014,398,509,481,982"
    );
    expect(commercialCard("Gross sales").textContent).toContain(
      "partial total"
    );
  });
  it.each(["missing", "partial", "estimated", "unknown"] as const)(
    "marks the annual subtotal partial when an Orbit fallback month is %s",
    async mode => {
      const data = annualOverview();
      if (mode === "missing")
        data.report!.monthly = data.report!.monthly.filter(
          row => row.month !== 1
        );
      else if (mode === "partial")
        data.report!.monthly[0].totals.grossSales.missingCount = 1;
      else if (mode === "estimated")
        data.report!.monthly[0].totals.grossSales.estimatedCount = 1;
      else data.report!.monthly[0].totals.grossSales.knownSum = null;
      props.plan!.annual.grossSales = "2419634.69";
      await render({ data, manualBaseline: manualBaseline() });
      const sales = commercialCard("Gross sales");
      expect(sales.querySelector("dd")!.textContent).toBe("£2,418,634.68");
      expect(sales.textContent).toContain("partial total");
      expect(financialDetails().textContent).toContain(
        "1 month unavailable or incomplete"
      );
      expect(sales.textContent).toContain(
        "Exact target comparison unavailable"
      );
      expect(sales.textContent).not.toContain("vs target");
    }
  );
  it("mounts all 12 manual month rows and shows manual data even without an Orbit report", async () => {
    await render({
      data: null,
      manualBaseline: manualBaseline(),
      commercialInsights: React.createElement(
        "div",
        null,
        "Independent manual editor"
      ),
    });
    expect(commercialCard("Gross sales").querySelector("dd")!.textContent).toBe(
      "£2,408,634.58"
    );
    expect(commercialCard("Bookings").querySelector("dd")!.textContent).toBe(
      "Unavailable"
    );
    expect(
      commercialCard("Booking gross profit").querySelector("dd")!.textContent
    ).toBe("Unavailable");
    expect(
      commercialCard("Agents assigned").querySelector("dd")!.textContent
    ).toBe("Unavailable");
    expect(
      dom.container.querySelectorAll(
        '[data-overview-detail="Monthly commercial trend"] tbody tr'
      )
    ).toHaveLength(12);
    expect(dom.text()).toContain("Orbit commercial data unavailable");
    expect(dom.text()).toContain("Independent manual editor");
    expect(dom.text()).toContain("Active memberships123");
    expect(
      dom.container.querySelector('[aria-label="Commercial source freshness"]')
    ).toBeNull();
    await render({ month: 6 });
    expect(commercialCard("Gross sales").querySelector("dd")!.textContent).toBe(
      "£2,408,634.58"
    );
    expect(
      dom.container.querySelectorAll(
        '[data-overview-detail="Monthly commercial trend"] tbody tr'
      )
    ).toHaveLength(1);
  });
  it.each([
    { manualLoading: true },
    { manualError: new Error("SECRET MANUAL TOKEN") },
    { manualBaseline: null, manualLoading: false },
    {
      manualBaseline: {
        ...emptyHqHistoricalBaseline(),
        revision: 1,
      } as Baseline,
    },
  ])(
    "withholds conflicting figures for unsettled or invalid manual reads (%j), not independent panels",
    async patch => {
      await render({
        data: juneOverview(),
        month: 6,
        manualBaseline: manualBaseline(),
        commercialInsights: React.createElement(
          "div",
          null,
          "Independent manual editor"
        ),
        ...patch,
      });
      expect(
        dom.container.querySelector('[aria-label="Commercial headline"]')
      ).toBeNull();
      expect(dom.text()).toContain(
        patch.manualLoading
          ? "Loading Manual 2026 figures"
          : "Manual 2026 figures unavailable"
      );
      expect(dom.text()).not.toContain("£1,276,906.46");
      expect(dom.text()).not.toContain("£2,408,634.58");
      expect(dom.text()).not.toContain("SECRET MANUAL TOKEN");
      expect(
        commercialCard("Agents assigned").querySelector("dd")!.textContent
      ).toBe("Unavailable");
      expect(dom.text()).toContain("Independent manual editor");
      expect(dom.text()).toContain("Active memberships123");
    }
  );
  it("recovers from manual loading and error only when a valid read settles", async () => {
    await render({
      data: juneOverview(),
      month: 6,
      manualBaseline: manualBaseline(),
      manualLoading: true,
    });
    expect(
      dom.container.querySelector('[aria-label="Commercial headline"]')
    ).toBeNull();
    await render({ manualLoading: false, manualError: true });
    expect(
      dom.container.querySelector('[aria-label="Commercial headline"]')
    ).toBeNull();
    await render({ manualError: undefined });
    expect(commercialCard("Gross sales").querySelector("dd")!.textContent).toBe(
      "£2,408,634.58"
    );
  });
  it("does not apply a different month's manual values, or any manual values/flags in 2027", async () => {
    await render({
      data: testOverview(2026, 7),
      month: 7,
      manualBaseline: manualBaseline(),
    });
    expect(commercialCard("Gross sales").querySelector("dd")!.textContent).toBe(
      "£1,000.00"
    );
    expect(commercialCard("Gross sales").textContent).toContain("Orbit");
    await render({
      year: 2027,
      month: 6,
      data: testOverview(2027, 6),
      manualLoading: true,
      manualError: true,
    });
    expect(commercialCard("Gross sales").querySelector("dd")!.textContent).toBe(
      "£1,000.00"
    );
    expect(dom.text()).not.toContain("Manual 2026");
    expect(
      commercialCard("Gross margin").querySelector("dd")!.textContent
    ).toBe("10.00%");
    expect(
      commercialCard("Average booking value").querySelector("dd")!.textContent
    ).toBe("£500.00");
  });
  it("withholds Orbit-weighted margin and a mixed-basis average when any headline cell is overridden", async () => {
    await render({
      data: juneOverview(),
      month: 6,
      manualBaseline: manualBaseline(),
    });
    expect(
      commercialCard("Gross margin").querySelector("dd")!.textContent
    ).toBe("Unavailable");
    expect(financialDetails().textContent).toContain(
      "Orbit booking-level margin is not recalculated from manual totals"
    );
    expect(commercialCard("Gross margin").textContent).not.toContain(
      "Matching confirmed-booking margin"
    );
    expect(
      commercialCard("Average booking value").querySelector("dd")!.textContent
    ).toBe("Unavailable");
    expect(financialDetails().textContent).toContain(
      "No mixed manual/Orbit average"
    );
  });
  it("derives a manual monthly ABV only from full, known-basis manual sales and a positive same-month manual count", async () => {
    const baseline = manualBaseline([
      [6, "grossSales", "100.01"],
      [6, "bookingCount", 3],
    ]);
    await render({ data: null, month: 6, manualBaseline: baseline });
    expect(
      commercialCard("Average booking value").querySelector("dd")!.textContent
    ).toBe("£33.34");
    expect(commercialCard("Average booking value").textContent).toContain(
      "Manual 2026"
    );
    await render({
      manualBaseline: manualBaseline([
        [6, "grossSales", "0.00"],
        [6, "bookingCount", 3],
      ]),
    });
    expect(
      commercialCard("Average booking value").querySelector("dd")!.textContent
    ).toBe("£0.00");
    await render({
      manualBaseline: manualBaseline([
        [6, "grossSales", "100.01"],
        [6, "bookingCount", 0],
      ]),
    });
    expect(
      commercialCard("Average booking value").querySelector("dd")!.textContent
    ).toBe("Unavailable");
    const partial = structuredClone(baseline);
    partial.months[5].grossSales.coverage = "partial_month";
    await render({ manualBaseline: partial });
    expect(
      commercialCard("Average booking value").querySelector("dd")!.textContent
    ).toBe("Unavailable");
    const unknown = structuredClone(baseline);
    unknown.months[5].grossSales.definitionVersion = "basis_unknown";
    await render({ manualBaseline: unknown });
    expect(
      commercialCard("Average booking value").querySelector("dd")!.textContent
    ).toBe("Unavailable");
    await render({ month: undefined, manualBaseline: baseline });
    expect(
      commercialCard("Average booking value").querySelector("dd")!.textContent
    ).toBe("Unavailable");
  });
  it("uses labelled full-month manual actuals for exact targets without upgrading provisional source metadata", async () => {
    const baseline = manualBaseline();
    props.plan!.months[5].grossSales = "2408634.59";
    await render({ data: juneOverview(), month: 6, manualBaseline: baseline });
    expect(commercialCard("Gross sales").textContent).toContain(
      "-0.01 vs target"
    );
    expect(financialDetails().textContent).toContain("recorded provisional");
    const basis = dom.container.querySelector(
      '[aria-label="2026 display basis"]'
    )!;
    expect(basis.textContent).toContain(
      "Your saved 2026 figures are used where entered"
    );
    expect(basis.textContent).toContain(
      "Underlying booking records are unchanged"
    );
    expect(basis.textContent).toContain(
      "not Orbit-verified financial coverage"
    );
    expect(dom.container.querySelector("tbody tr")!.textContent).not.toContain(
      "Orbit-verified"
    );
    expect(baseline.months[5].grossSales.status).toBe("provisional");
  });
  it("displays legacy partial/unknown provisional cells as recorded partials without silently changing their metadata", async () => {
    const baseline = manualBaseline();
    const cell = baseline.months[5].grossSales;
    Object.assign(cell, {
      coverage: "unknown",
      coveredFrom: null,
      coveredToExclusive: null,
      definitionVersion: "basis_unknown",
    });
    expect(hqHistoricalBaselineSchema.safeParse(baseline).success).toBe(true);
    const original = structuredClone(baseline);
    props.plan!.months[5].grossSales = "2408634.58";
    await render({ data: juneOverview(), month: 6, manualBaseline: baseline });
    const sales = commercialCard("Gross sales");
    expect(sales.querySelector("dt")!.textContent).toContain("partial total");
    expect(sales.querySelector("dd")!.textContent).toBe("£2,408,634.58");
    expect(financialDetails().textContent).toContain("recorded provisional");
    expect(financialDetails().textContent).toContain("coverage unknown");
    expect(financialDetails().textContent).toContain("definition unknown");
    expect(sales.textContent).toContain("Exact target comparison unavailable");
    expect(sales.textContent).not.toContain("vs target");
    expect(baseline).toEqual(original);
  });
  it("labels the independent prior-year block as Orbit only rather than a manual comparison", async () => {
    await render({
      data: juneOverview(),
      month: 6,
      manualBaseline: manualBaseline(),
      compare: true,
      prior: testOverview(2025, 6),
    });
    const prior = dom.container.querySelector(
      '[aria-label="Prior year comparison"]'
    )!;
    expect(prior.textContent).toContain(
      "Prior-year figures below are Orbit only, not Manual 2026"
    );
    expect(prior.textContent).toContain(
      "No difference from the manual/mixed headline is calculated"
    );
    expect(prior.textContent).not.toContain("£2,408,634.58");
  });
  it("does not assign manual figures to agent counts when the Orbit report cannot be used", async () => {
    await render({
      data: juneOverview(),
      year: 2026,
      month: 7,
      manualBaseline: manualBaseline([[7, "grossSales", "2408634.58"]]),
    });
    expect(commercialCard("Gross sales").querySelector("dd")!.textContent).toBe(
      "£2,408,634.58"
    );
    expect(
      commercialCard("Agents assigned").querySelector("dd")!.textContent
    ).toBe("Unavailable");
    expect(commercialCard("Agents assigned").textContent).toContain(
      "no manual totals assigned to agents"
    );
  });
  it("keeps dated Orbit staleness/failure notices explicitly separate from manual provenance", async () => {
    const data = juneOverview();
    data.updateState = "attention";
    data.report!.stale = true;
    data.report!.sourceObservationWindow = {
      from: "2026-11-24T17:00:00.000Z",
      to: "2026-11-24T18:00:00.000Z",
    };
    await render({ data, month: 6, manualBaseline: manualBaseline() });
    const source = dom.container.querySelector(
      '[aria-label="Commercial source freshness"]'
    )!;
    expect(dataDetails().textContent).toContain("Orbit source metadata only");
    expect(dataDetails().textContent).toContain(
      "does not verify Manual 2026 entries"
    );
    expect(source.textContent).toContain("Manual 2026 entries are separate");
    expect(source.textContent).toContain("Orbit data is out of date");
    expect(source.textContent).toContain("The latest update needs attention");
    expect(source.textContent).toContain("24 November 2026 at 18:00 (London)");
    expect(commercialCard("Gross sales").querySelector("dd")!.textContent).toBe(
      "£2,408,634.58"
    );
  });
});
describe("owner business overview", () => {
  it("uses one closed Data details disclosure instead of repeating financial explanations on cards", async () => {
    await render();
    expect(
      dom.container.querySelectorAll('details[aria-label="Data details"]')
    ).toHaveLength(1);
    expect(dataDetails().open).toBe(false);
    expect(dataDetails().querySelector("summary")!.textContent).toBe(
      "Data details"
    );
    expect(financialDetails().closest("details")).toBe(dataDetails());
    expect(dataDetails().textContent).toContain("source observations");
    const headline = dom.container.querySelector(
      '[aria-label="Commercial headline"]'
    )!;
    expect(headline.children).toHaveLength(3);
    expect(headline.querySelectorAll("details")).toHaveLength(0);
    expect(headline.textContent).not.toContain("Financial data available");
    const limits = [...dom.container.querySelectorAll("details")].find(
      node => node.querySelector("summary")?.textContent === "Reporting limits"
    )!;
    expect(limits.open).toBe(false);
    expect(limits.textContent).toContain("does not include quote activity");
    expect(headline.textContent).not.toContain("quote activity");
  });
  it("keeps a dated stale warning and incomplete amount consequences outside every closed disclosure", async () => {
    props.data!.report!.stale = true;
    props.data!.updateState = "attention";
    props.data!.report!.sourceObservationWindow = {
      from: "2026-11-24T17:00:00Z",
      to: "2026-11-24T18:00:00Z",
    };
    props.data!.report!.totals.grossSales.missingCount = 1;
    await render();
    const strip = dom.container.querySelector(
      '[aria-label="Commercial source freshness"]'
    )!;
    expect(strip.closest("details")).toBeNull();
    expect(strip.querySelectorAll("p")).toHaveLength(2);
    expect(strip.textContent).toContain("24 November 2026 at 18:00 (London)");
    expect(strip.textContent).toContain("needs attention");
    expect(strip.textContent).toContain("out of date");
    expect(
      commercialCard("Gross sales").querySelector("dt")!.textContent
    ).toContain("partial total");
    expect(commercialCard("Gross sales").textContent).toContain(
      "missing amounts are not zero"
    );
    expect(
      dom.container
        .querySelector('[aria-label="Partial financial totals"]')!
        .closest("details")
    ).toBeNull();
  });
  it("keeps per-cell manual and Orbit sources readable and places attention before trend detail", async () => {
    await render({
      month: 6,
      data: juneOverview(),
      manualBaseline: manualBaseline(),
      commercialInsights: React.createElement(
        "div",
        { "data-manual-editor": true },
        "Manual editor"
      ),
    });
    const headline = dom.container.querySelector(
      '[aria-label="Commercial headline"]'
    )!;
    expect(commercialCard("Gross sales").querySelector("dd")!.textContent).toBe(
      "£2,408,634.58"
    );
    expect(commercialCard("Gross sales").textContent).toContain("Manual 2026");
    expect(commercialCard("Bookings").textContent).toContain("Orbit");
    const attention = dom.container.querySelector(
      '[aria-label="Needs attention"]'
    )!;
    const trend = dom.container.querySelector(
      '[data-overview-detail="Monthly commercial trend"]'
    )!;
    expect(
      headline.compareDocumentPosition(attention) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      attention.compareDocumentPosition(trend) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      attention.compareDocumentPosition(
        dom.container.querySelector("[data-manual-editor]")!
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    const row = trend.querySelector("tbody tr")!;
    expect(row.children[1].textContent).toContain("Manual 2026");
    expect(row.children[2].textContent).toContain("Orbit");
    expect(row.textContent).not.toContain("Financial data available");
    expect(trend.closest("details")).toBe(trend);
    expect((trend as HTMLDetailsElement).open).toBe(false);
  });

  it("puts the commercial headline before current risks and supporting disclosures", async () => {
    await render();
    const headings = [...dom.container.querySelectorAll("h2")].map(
      node => node.textContent
    );
    expect(headings.slice(0, 3)).toEqual([
      "Commercial performance",
      "Needs attention",
      "Explore the detail",
    ]);
    const headline = dom.container.querySelector(
      '[aria-label="Commercial headline"]'
    )!;
    expect(headline.children).toHaveLength(3);
    expect(headline.textContent).not.toContain("Provisional current owners");
    expect(headline.textContent).toContain("Confirmed bookings only");
    expect(
      [...dom.container.querySelectorAll("dt")].some(
        node => node.textContent === "Agents who quoted or booked"
      )
    ).toBe(false);
    const definitions = document
      .getElementById("hq-targets")!
      .querySelector("details")!;
    expect(definitions.open).toBe(false);
    expect(definitions.textContent).toContain(
      "does not include quote activity"
    );
    expect(definitions.textContent).toContain("monthly-average");
    expect(definitions.textContent).toContain("not an annual distinct count");
  });
  it("keeps all supporting figures mounted behind closed, focusable native disclosures", async () => {
    await render();
    const panels = [
      ...dom.container.querySelectorAll<HTMLDetailsElement>(
        "details[data-overview-detail]"
      ),
    ];
    expect(panels.map(node => node.dataset.overviewDetail)).toEqual([
      "Monthly commercial trend",
      "Money and membership",
      "People and growth",
      "Operational pressure now",
      "Data checks and call follow-up",
    ]);
    for (const panel of panels) {
      expect(panel.open).toBe(false);
      const summary = panel.querySelector("summary")!;
      summary.focus();
      expect(document.activeElement).toBe(summary);
      expect(summary.className).toContain("focus-visible:ring-2");
    }
    expect(panels[0].querySelector("table tbody")!.textContent).toContain(
      "£1,000.00"
    );
    expect(panels[1].textContent).toContain("Active memberships123");
    expect(panels[2].textContent).toContain("Completed enrolments8");
    expect(panels[3].textContent).toContain("Scheduled sessions20");
    expect(panels[4].textContent).toContain("Undated booking records: 2");
    await React.act(async () => panels[0].querySelector("summary")!.click());
    expect(panels[0].open).toBe(true);
    expect(panels[0].querySelector('th[scope="row"]')!.textContent).toBe("Jan");
  });
  it("leaves stale and incomplete consequences visible while technical source metadata is collapsed", async () => {
    props.data!.report!.stale = true;
    props.data!.report!.sourceObservationWindow = {
      from: "2026-11-30T10:00:00Z",
      to: "2026-12-01T09:30:00Z",
    };
    props.data!.report!.totals.grossSales.missingCount = 1;
    await render();
    const trust = dom.container.querySelector(
      '[aria-label="Commercial source freshness"]'
    )!;
    expect(trust.querySelector("p")!.textContent).toContain(
      "Orbit source as of: 1 December 2026 at 09:30 (London)"
    );
    expect(dataDetails().open).toBe(false);
    expect(trust.querySelector("details")).toBeNull();
    expect(
      [...trust.children]
        .filter(node => node.tagName === "P")
        .map(node => node.textContent)
        .join(" ")
    ).toContain("Orbit data is out of date");
    const warning = dom.container.querySelector(
      '[aria-label="Partial financial totals"]'
    )!;
    expect(warning.closest("details")).toBeNull();
    expect(warning.textContent).toContain(
      "cannot assess target progress reliably"
    );
    expect(warning.querySelector("details")).toBeNull();
    expect(dataDetails().textContent).toContain(
      "missing or estimated financial data"
    );
  });
  it.each([
    [
      2026,
      12,
      "2026-12-01T12:00:00Z",
      "Progress toward full-month goal — pace not assessed",
    ],
    [
      2026,
      undefined,
      "2026-12-01T12:00:00Z",
      "Progress toward full-year goal — pace not assessed",
    ],
    [2026, 11, "2026-12-01T12:00:00Z", "Completed calendar month"],
    [2025, undefined, "2026-12-01T12:00:00Z", "Completed calendar year"],
    [
      2027,
      1,
      "2026-12-01T12:00:00Z",
      "Selected calendar period has not started",
    ],
    [
      2026,
      7,
      "2026-06-30T23:30:00Z",
      "Progress toward full-month goal — pace not assessed",
    ],
  ] as const)(
    "labels full-calendar progress safely for %s/%s at %s",
    async (year, month, now, expected) => {
      await render({
        year,
        month,
        now,
        data: testOverview(year, month ?? null),
        plan: testPlan(year),
      });
      expect(
        dom.container.querySelector('[aria-label="Target progress basis"]')!
          .textContent
      ).toContain(expected);
      expect(dom.text()).toContain("not an elapsed-to-date report or forecast");
      expect(dom.text()).not.toMatch(/MTD|YTD|behind schedule|off track/i);
    }
  );
  it("uses the existing complete ABV actual in exact target comparison", async () => {
    props.plan!.annual.averageBookingValue = "400.00";
    await render();
    const card = [...dom.container.querySelectorAll("dt")].find(
      node => node.textContent === "Average booking value"
    )!.parentElement!;
    expect(card.querySelector("dd")!.textContent).toBe("£500.00");
    expect(card.textContent).toContain("100.00 vs target (25.00%)");
  });
  it("retains exact penny and confirmed-margin target differences commercially, never as queue risks", async () => {
    props.plan!.annual.grossSales = "1000.01";
    props.plan!.annual.grossMarginPct = "11.00";
    await render();
    const commercial = dom.container.querySelector(
      '[aria-label="Commercial headline"]'
    )!;
    expect(commercial.textContent).toContain("-0.01 vs target");
    expect(commercialCard("Gross margin").textContent).toContain(
      "-1.00 percentage points vs target"
    );
    expect(
      dom.container.querySelector('[aria-label="Needs attention"]')!.textContent
    ).not.toContain("target");
    expect(
      dom.container.querySelector('[data-attention^="target-"]')
    ).toBeNull();
  });
  it("never divides an active-agent target by an unrelated membership or current-owner population", async () => {
    props.plan!.annual.activeAgents = 350;
    await render();
    const definitions = document
      .getElementById("hq-targets")!
      .querySelector("details")!;
    expect(definitions.textContent).toContain("Annual target: 350");
    expect(definitions.textContent).toContain(
      "Exact target comparison unavailable"
    );
    expect(definitions.textContent).not.toContain("vs target");
  });
  it("labels full prior-year scope without an elapsed comparison or calculated percentage change", async () => {
    await render({
      month: 12,
      data: testOverview(2026, 12),
      compare: true,
      prior: testOverview(2025, 12),
    });
    const prior = dom.container.querySelector(
      '[aria-label="Prior year comparison"]'
    )!;
    expect(prior.textContent).toContain("Full same calendar month in 2025");
    expect(prior.textContent).toContain("not an elapsed-to-date comparison");
    expect(prior.textContent).toContain("No percentage change is assessed");
    expect(prior.textContent).not.toContain("%");
  });
  it("keeps verified saved figures visible while a newer update is being prepared", async () => {
    props.data!.updateState = "updating";
    await render();
    expect(dom.text()).toContain(
      "An update is being prepared. Showing the last verified publication."
    );
    expect(dom.text()).toContain("£1,000.00");
    expect(dom.text()).toContain("Last Orbit update:");
  });
  it("retains both progress and stale-source warnings in the same visible strip", async () => {
    props.data!.updateState = "updating";
    props.data!.report!.stale = true;
    await render();
    const source = dom.container.querySelector(
      '[aria-label="Commercial source freshness"]'
    )!;
    expect(source.textContent).toContain("An update is being prepared.");
    expect(source.textContent).toContain("Orbit data is out of date.");
    expect(source.closest("details")).toBeNull();
    expect(dom.text()).toContain("£1,000.00");
    expect(dom.text()).not.toContain(
      "Orbit data is within its expected update window."
    );
  });
  it("labels a failed update without turning last verified values into zero or claiming freshness", async () => {
    props.data!.updateState = "attention";
    props.data!.report!.stale = true;
    await render();
    expect(dom.text()).toContain(
      "The latest update needs attention. Orbit data is out of date. Showing the last verified publication."
    );
    expect(dom.text()).toContain("£1,000.00");
    expect(dom.text()).toContain("Orbit data is out of date.");
  });
  it("does not affirm freshness after a failed update even when the saved source age is within its window", async () => {
    props.data!.updateState = "attention";
    props.data!.report!.stale = false;
    await render();
    expect(dom.text()).toContain("£1,000.00");
    expect(dom.text()).toContain(
      "The latest update needs attention. Current source freshness has not been verified."
    );
    expect(dom.text()).not.toContain(
      "Orbit data is within its expected update window."
    );
  });
  it("never presents a saved-publication notice as a substitute for a missing verified report", async () => {
    props.data!.updateState = "attention";
    await render({ error: new Error("PRIVATE DATABASE FAILURE") });
    expect(dom.text()).not.toContain("£1,000.00");
    expect(dom.text()).not.toContain(
      "These figures are from the last complete"
    );
    expect(dom.text()).not.toContain("PRIVATE DATABASE FAILURE");
  });
  it("renders the five owner sections", async () => {
    await render();
    for (const title of [
      "Commercial performance",
      "Money and membership",
      "People and growth",
      "Operational pressure now",
      "Data checks and call follow-up",
    ])
      expect(dom.text()).toContain(title);
  });
  it("does not render the full booking table or people", async () => {
    props.data!.report!.bookings = [
      {
        bookingRef: "PRIVATE BOOKING",
        seller: { name: "PRIVATE PERSON" },
      } as any,
    ];
    await render();
    expect(dom.text()).not.toContain("PRIVATE BOOKING");
    expect(dom.text()).not.toContain("PRIVATE PERSON");
  });
  it("shows saved revision not suggestions", async () => {
    props.plan!.revision = 6;
    await render();
    expect(dom.text()).toContain("Saved targets · revision 6");
    expect(dom.text()).not.toContain("37,500,000");
  });
  it("does not fabricate a target when target read fails", async () => {
    await render({ targetsError: new Error("SECRET ERROR") });
    expect(dom.text()).toContain("Saved targets unavailable");
    expect(dom.button("Edit targets").disabled).toBe(true);
    expect(dom.text()).not.toContain("SECRET ERROR");
  });
  it("labels unsaved plan", async () => {
    await render();
    expect(dom.text()).toContain("No saved targets");
  });
  it("labels active-agent actual unavailable", async () => {
    await render();
    expect(dom.text()).toContain("Agents who quoted or booked");
    expect(dom.text()).toContain(
      "the Orbit feed does not include quote activity"
    );
  });
  it("uses only active booking-owner count, not all-cohort participant count", async () => {
    await render();
    const card = [...document.querySelectorAll("dt")].find(node =>
      node.textContent?.startsWith("Agents assigned to active bookings")
    )!.parentElement!;
    expect(card.querySelector("dd")?.textContent).toBe("3");
    expect(card.textContent).toContain(
      "Provisional count of current booking owners"
    );
    expect(card.textContent).toContain("not verified original sellers");
  });
  it("does not infer booking owners from empty agent arrays", async () => {
    props.data!.provisionalActiveBookingOwnerCount = null;
    await render();
    const card = [...document.querySelectorAll("dt")].find(node =>
      node.textContent?.startsWith("Agents assigned to active bookings")
    )!.parentElement!;
    expect(card.querySelector("dd")?.textContent).toBe("Unavailable");
  });
  it("displays margin with complete exact coverage", async () => {
    await render();
    expect(dom.text()).toContain("10.00%");
  });
  it("does not claim exact margin achievement with partial financial coverage", async () => {
    props.data!.report!.totals.grossProfit = testCoverage("90.00", {
      coveredCount: 1,
      missingCount: 1,
    });
    await render();
    expect(dom.text()).toContain(
      "Incomplete coverage; exact target comparison unavailable"
    );
    const metric = [...document.querySelectorAll("dt")].find(
      node => node.textContent === "Gross margin"
    )!.parentElement!;
    expect(metric.textContent).toContain("incomplete margin coverage");
    expect(financialDetails().textContent).toContain(
      "Incomplete margin coverage; exact target comparison unavailable"
    );
  });
  it("does not claim target achievement from estimated money", async () => {
    props.plan!.annual.grossSales = "900.00";
    props.data!.report!.totals.grossSales.estimatedCount = 1;
    await render();
    expect(dom.text()).toContain("Exact target comparison unavailable");
    expect(dom.text()).not.toContain("11.11%");
  });
  it("shows exact sales variance for covered money", async () => {
    props.plan!.annual.grossSales = "800.00";
    await render();
    expect(dom.text()).toContain("200.00 vs target (25.00%)");
  });
  it("handles an explicit zero target without a fabricated percentage", async () => {
    props.plan!.annual.grossSales = "0.00";
    await render();
    expect(dom.text()).toContain("percentage unavailable for zero target");
  });
  it("never infers monthly targets from an annual target", async () => {
    props.plan!.annual.grossSales = "12000.00";
    props.data = testOverview(2026, 1);
    await render({ month: 1 });
    expect(dom.text()).toContain("Monthly target: Target not set");
    expect(dom.text()).not.toContain("Monthly target: £1,000.00");
  });
  it("shows only the selected monthly target", async () => {
    props.plan!.annual.grossSales = "12000.00";
    props.plan!.months[0].grossSales = "500.00";
    props.data = testOverview(2026, 1);
    await render({ month: 1 });
    expect(dom.text()).toContain("Monthly target: £500.00");
  });
  it("does not display a report for a different selected year", async () => {
    await render({ year: 2027 });
    expect(dom.text()).toContain("Commercial data unavailable");
    expect(dom.text()).not.toContain("£1,000.00");
  });
  it("hides cached commercial data during initial loading", async () => {
    await render({ isLoading: true });
    expect(dom.text()).toContain("Loading commercial summary");
    expect(dom.text()).not.toContain("£1,000.00");
    expect(dom.text()).toContain("123");
  });
  it("rejects commercial error text but preserves independent membership", async () => {
    await render({ error: new Error("TOKEN SECRET") });
    expect(dom.text()).not.toContain("TOKEN SECRET");
    expect(dom.text()).not.toContain("£1,000.00");
    expect(dom.text()).toContain("123");
  });
  it.each(HQ_PORTAL_SECTIONS)("isolates %s loading", async section => {
    await render({
      portal: {
        ...props.portal,
        [section]: { data: testPortal(section), isLoading: true },
      },
    });
    expect(dom.text()).toContain(`Loading ${section} summary`);
    expect(dom.text()).toContain("£1,000.00");
    expect(dom.text()).not.toContain(HQ_PORTAL_UNAVAILABLE[section]);
  });
  it.each(HQ_PORTAL_SECTIONS)(
    "isolates %s failure and hides arbitrary errors",
    async section => {
      await render({
        portal: {
          ...props.portal,
          [section]: { error: new Error("UNSAFE TOKEN RAW") },
        },
      });
      expect(dom.text()).toContain(HQ_PORTAL_UNAVAILABLE[section]);
      expect(dom.text()).not.toContain("UNSAFE TOKEN RAW");
      expect(dom.text()).toContain("£1,000.00");
    }
  );
  it("never gates membership on slow Academy", async () => {
    await render({ portal: { ...props.portal, academy: { isLoading: true } } });
    expect(dom.text()).toContain("123");
    expect(dom.text()).toContain("Recorded gross income");
    expect(dom.text()).toContain("Loading academy summary");
  });
  it("does not show provider warnings", async () => {
    await render();
    expect(dom.text()).not.toContain("SECRET PROVIDER ERROR");
    expect(dom.text()).not.toContain("SECRET CALL RAW");
  });
  it("labels active subscription amounts as not verified MRR", async () => {
    await render();
    expect(dom.text()).toContain("Recorded active GBP subscription amounts");
    expect(dom.text()).toContain("not verified MRR");
    expect(dom.text()).not.toContain("Monthly GBP subscriptions");
  });
  it("labels income not cash or profit", async () => {
    await render();
    expect(dom.text()).toContain(
      "not bank reconciliation, cash forecast or profit"
    );
  });
  it("does not turn unavailable financial income into zero", async () => {
    const income = testPortal("income");
    if (income.status === "available") income.data.available = false;
    await render({ portal: { ...props.portal, income: { data: income } } });
    expect(dom.text()).toContain(HQ_PORTAL_UNAVAILABLE.income);
    expect(dom.text()).not.toContain("£135.00");
  });
  it("labels recruitment event basis without conversion claims", async () => {
    await render();
    expect(dom.text()).toContain("Application submissions");
    expect(dom.text()).toContain("Not inferred enquiry conversion");
    expect(dom.text()).toContain("Current pipeline is a snapshot");
  });
  it("labels calls scheduled and manual attendance", async () => {
    await render();
    expect(dom.text()).toContain(
      "full selected calendar period, scheduled basis"
    );
    expect(dom.text()).toContain(
      "Recorded manual attendance, not all-channel coverage"
    );
  });
  it("renders usable protected attention links", async () => {
    await render();
    for (const path of [
      "/crm/memberships",
      "/admin/academy/insights?attention=overdue",
      "/admin/staff-calls",
      "/admin/tasks",
    ])
      expect(document.querySelector(`a[href="${path}"]`)).not.toBeNull();
    expect(dom.text()).toContain("Undated booking records: 2");
    expect(
      document.querySelectorAll('section[aria-label="Needs attention"]')
    ).toHaveLength(1);
    expect(document.getElementById("hq-targets")).not.toBeNull();
  });
  it("shows responsive monthly trend with row headings", async () => {
    await render();
    expect(document.querySelector("table caption")?.textContent).toContain(
      "Monthly commercial trend"
    );
    expect(document.querySelector('th[scope="row"]')?.textContent).toBe("Jan");
    expect(document.querySelector("table")?.parentElement?.className).toContain(
      "overflow-x-auto"
    );
  });
  it("requires explicit prior comparison action", async () => {
    const callback = vi.fn();
    await render({ onCompare: callback });
    await dom.click("Show full 2025 calendar period");
    expect(callback).toHaveBeenCalledOnce();
    expect(dom.text()).not.toContain("Prior year comparison");
  });
  it("labels missing prior-year data unavailable", async () => {
    await render({ compare: true, prior: null });
    expect(dom.text()).toContain(
      "Full prior-year calendar-period summary unavailable"
    );
  });
  it("does not accept a noncomparable prior period", async () => {
    await render({ compare: true, prior: testOverview(2024) });
    expect(dom.text()).toContain("No difference has been invented");
  });
  it("loads prior-year data independently", async () => {
    await render({ compare: true, priorLoading: true });
    expect(dom.text()).toContain("Loading full 2025 calendar period");
    expect(dom.text()).toContain("123");
  });
  it("shows explicit comparable prior-year values", async () => {
    await render({ compare: true, prior: testOverview(2025) });
    expect(dom.text()).toContain("2025 gross sales");
  });
  it("refresh, edit and details buttons invoke callbacks", async () => {
    await render();
    await dom.click("Refresh overview");
    await dom.click("Edit targets");
    await dom.click("Open detailed reports");
    expect(props.onRefresh).toHaveBeenCalledOnce();
    expect(props.onEditTargets).toHaveBeenCalledOnce();
    expect(props.onOpenReports).toHaveBeenCalledOnce();
  });
  it("primary actions are keyboard-focusable buttons", async () => {
    await render();
    dom.button("Edit targets").focus();
    expect(document.activeElement).toBe(dom.button("Edit targets"));
    expect(dom.button("Open detailed reports").tagName).toBe("BUTTON");
  });
  it.each([
    [null, "Unavailable"],
    ["0.00", "£0.00"],
    ["123456789012345.67", "£123,456,789,012,345.67"],
    ["unsafe", "Unavailable"],
  ])("formats %s safely without numeric precision loss", (input, expected) => {
    expect(hqOverviewMoney(input)).toBe(expected);
  });
  it("uses existing confirmed economics weighted margin rather than profit over expanded pending sales", async () => {
    props.data!.report!.totals.grossSales.knownSum = "10000.00";
    props.data!.report!.totals.weightedMargin = {
      fraction: "0.2",
      coveredCount: 2,
      coveredGross: "500.00",
      coveredProfit: "100.00",
    };
    await render();
    const card = [...document.querySelectorAll("dt")].find(
      node => node.textContent === "Gross margin"
    )!.parentElement!;
    expect(card.querySelector("dd")!.textContent).toBe("20.00%");
    expect(financialDetails().textContent).toContain(
      "confirmed bookings with both figures available"
    );
    expect(financialDetails().textContent).toContain(
      "2 bookings covered, not all active sales"
    );
  });
  it("does not invent a rate when the weighted source population is missing", async () => {
    props.data!.report!.totals.weightedMargin = {
      fraction: null,
      coveredCount: 0,
      coveredGross: null,
      coveredProfit: null,
    };
    await render();
    const card = [...document.querySelectorAll("dt")].find(
      node => node.textContent === "Gross margin"
    )!.parentElement!;
    expect(card.querySelector("dd")!.textContent).toBe("Unavailable");
  });
  it("warns about stale source separately from summary build and Portal counts", async () => {
    props.data!.report!.stale = true;
    props.data!.report!.publishedAt = "2026-11-24T18:00:00.000Z";
    props.data!.report!.sourceObservationWindow = {
      from: "2026-11-24T17:00:00.000Z",
      to: "2026-11-24T18:00:00.000Z",
    };
    props.data!.report!.sourceAgeSeconds = 345600;
    await render();
    expect(dom.text()).toContain("Orbit data is out of date");
    expect(dom.text()).toContain("4 days ago");
    expect(dom.text()).not.toContain("345,600 seconds");
    expect(dom.text()).toContain("Selected-period pending: 4 · cancelled: 1");
    expect(dom.text()).toContain("123");
    expect(dom.text()).toContain("including eligible pending");
  });
  it("explains the screenshot's partial totals without inventing an average or full-period achievement", async () => {
    const totals = props.data!.report!.totals;
    totals.bookingCount = 5598;
    totals.grossSales = testCoverage("13939555.12", {
      coveredCount: 3606,
      eligibleCount: 5598,
      missingCount: 1992,
      actualRecordedCount: 3606,
    });
    totals.grossProfit = testCoverage("1054724.93", {
      coveredCount: 3213,
      eligibleCount: 5469,
      missingCount: 2256,
      actualRecordedCount: 3213,
    });
    props.plan!.annual.grossSales = "20000000.00";
    await render();
    const card = (label: string) =>
      [...document.querySelectorAll("dt")].find(
        node => node.textContent === label
      )!.parentElement!;
    const sales = card("Gross sales · partial total");
    expect(sales.querySelector("dd")?.textContent).toBe("£13,939,555.12");
    expect(financialDetails().textContent).toContain(
      "Financial data available for 3,606 of 5,598 eligible bookings · 1,992 missing"
    );
    expect(sales.textContent).toContain("Exact target comparison unavailable");
    const profit = card("Booking gross profit · partial total");
    expect(profit.querySelector("dd")?.textContent).toBe("£1,054,724.93");
    expect(financialDetails().textContent).toContain(
      "Financial data available for 3,213 of 5,469 eligible bookings · 2,256 missing"
    );
    expect(financialDetails().textContent).toContain("not JLT retained income");
    expect(dom.text()).toContain(
      "Partial financial totals — not full sales or profit"
    );
    expect(dom.text()).toContain("missing amounts are not treated as £0");
    expect(dom.text()).toContain(
      "profit covers eligible confirmed bookings only"
    );
    const abv = card("Average booking value");
    expect(abv.querySelector("dd")?.textContent).toBe("Unavailable");
    expect(financialDetails().textContent).toContain(
      "sales data is incomplete"
    );
    expect(
      dataDetails().querySelector('[aria-label="Monthly financial coverage"]')
        ?.textContent
    ).toContain("3,213 of 5,469");
    expect(document.querySelector("table tbody")?.textContent).not.toContain(
      "Financial data available"
    );
  });
  it("keeps explicit zero financial amounts and a zero average for qualifying bookings", async () => {
    props.data!.report!.totals.grossSales = testCoverage("0.00");
    props.data!.report!.totals.grossProfit = testCoverage("0.00");
    await render();
    for (const label of [
      "Gross sales",
      "Booking gross profit",
      "Average booking value",
    ]) {
      const card = [...document.querySelectorAll("dt")].find(
        node => node.textContent === label
      )!.parentElement!;
      expect(card.querySelector("dd")?.textContent).toBe("£0.00");
    }
    expect(
      document.querySelector('[aria-label="Partial financial totals"]')
    ).toBeNull();
  });
  it("explains no qualifying bookings without inventing an average or missing-data warning", async () => {
    props.data!.report!.totals.bookingCount = 0;
    props.data!.report!.totals.grossSales = testCoverage(null, {
      eligibleCount: 0,
      coveredCount: 0,
      actualRecordedCount: 0,
    });
    props.data!.report!.totals.grossProfit = testCoverage(null, {
      eligibleCount: 0,
      coveredCount: 0,
      actualRecordedCount: 0,
    });
    await render();
    const card = [...document.querySelectorAll("dt")].find(
      node => node.textContent === "Average booking value"
    )!.parentElement!;
    expect(card.querySelector("dd")?.textContent).toBe("Unavailable");
    expect(financialDetails().textContent).toContain(
      "No qualifying bookings in this period"
    );
    expect(
      document.querySelector('[aria-label="Partial financial totals"]')
    ).toBeNull();
  });
  it("shows the correct average only for complete sales across the qualifying booking population", async () => {
    await render();
    const card = [...document.querySelectorAll("dt")].find(
      node => node.textContent === "Average booking value"
    )!.parentElement!;
    expect(card.querySelector("dd")?.textContent).toBe("£500.00");
    expect(financialDetails().textContent).toContain(
      "Total sales divided by qualifying bookings"
    );
  });
  it("does not divide complete sales for a smaller population by all active bookings", async () => {
    props.data!.report!.totals.bookingCount = 3;
    await render();
    const card = [...document.querySelectorAll("dt")].find(
      node => node.textContent === "Average booking value"
    )!.parentElement!;
    expect(card.querySelector("dd")?.textContent).toBe("Unavailable");
    expect(financialDetails().textContent).toContain(
      "Sales coverage and the active booking population differ"
    );
  });
  it("does not turn missing sales for qualifying bookings into a zero average", async () => {
    props.data!.report!.totals.grossSales = testCoverage(null, {
      coveredCount: 0,
      actualRecordedCount: 0,
      missingCount: 2,
    });
    await render();
    const card = [...document.querySelectorAll("dt")].find(
      node => node.textContent === "Average booking value"
    )!.parentElement!;
    expect(card.querySelector("dd")?.textContent).toBe("Unavailable");
    expect(financialDetails().textContent).toContain(
      "Missing amounts are not treated as zero"
    );
  });
  it("uses the exact source observation date, not Portal publication or summary build, as the last Orbit update", async () => {
    props.data!.summaryBuiltAt = "2026-12-01T14:00:59.000Z";
    props.data!.report!.lastPublishedAt = "2026-12-01T13:00:58.000Z";
    props.data!.report!.publishedAt = "2026-11-25T20:00:57.000Z";
    props.data!.report!.sourceObservationWindow = {
      from: "2026-11-24T17:00:55.000Z",
      to: "2026-11-24T18:30:56.000Z",
    };
    props.data!.report!.sourceAgeSeconds = 345600;
    await render();
    const freshness = dataDetails().querySelector(
      '[aria-label="Orbit source details"]'
    )!;
    expect(freshness.textContent).toContain(
      "Last Orbit update: 24 November 2026 at 18:30 (London)"
    );
    expect(freshness.textContent).toContain(
      "4 days ago · Latest source observation"
    );
    expect(freshness.textContent).toContain(
      "Orbit publication: 25 November 2026 at 20:00 (London)"
    );
    expect(freshness.textContent).not.toContain("1 December");
    expect(freshness.textContent).not.toContain("18:30:56");
    expect(dom.text()).not.toContain("Commercial summary built");
  });
  it("labels the source publication fallback without claiming it is a source observation", async () => {
    props.data!.report!.publishedAt = "2026-11-24T18:00:09.000Z";
    props.data!.report!.sourceAgeSeconds = 3600;
    await render();
    const freshness = dataDetails().querySelector(
      '[aria-label="Orbit source details"]'
    )!;
    expect(freshness.textContent).toContain(
      "Last Orbit update: 24 November 2026 at 18:00 (London)"
    );
    expect(freshness.textContent).toContain("1 hour ago · Source publication");
    expect(freshness.textContent).not.toContain("Latest source observation");
  });
  it("does not use Portal lastPublishedAt or summaryBuiltAt when Orbit metadata is absent", async () => {
    props.data!.report!.lastPublishedAt = "2026-12-01T14:00:00.000Z";
    await render();
    const freshness = dataDetails().querySelector(
      '[aria-label="Orbit source details"]'
    )!;
    expect(freshness.textContent).toContain("Last Orbit update: unavailable");
    expect(freshness.textContent).toContain("Age unavailable");
    expect(freshness.textContent).not.toContain("1 December");
    expect(freshness.textContent).not.toContain("28 November");
  });
  it("formats source timestamps in London time without seconds", async () => {
    props.data!.report!.publishedAt = "2026-07-01T23:30:59.000Z";
    props.data!.report!.stale = false;
    await render();
    expect(dom.text()).toContain(
      "Last Orbit update: 2 July 2026 at 00:30 (London)"
    );
    expect(dom.text()).toContain(
      "Orbit data is within its expected update window"
    );
  });
  it.each([
    [undefined, "Age unavailable"],
    [null, "Age unavailable"],
    [-1, "Age unavailable"],
    [NaN, "Age unavailable"],
    [Infinity, "Age unavailable"],
    [0, "Less than 1 hour ago"],
    [3599, "Less than 1 hour ago"],
    [3600, "1 hour ago"],
    [86399, "23 hours ago"],
    [86400, "1 day ago"],
    [345600, "4 days ago"],
  ])(
    "formats source age %s without using the local clock",
    (seconds, expected) => {
      expect(hqOverviewSourceAge(seconds)).toBe(expected);
    }
  );
  it.each([
    [
      "2026-01-01",
      "2026-12-02",
      "Activity: 1 January 2026 to 1 December 2026 (London dates)",
    ],
    [
      "2026-12-01",
      "2026-12-02",
      "Activity: 1 December 2026 to 1 December 2026 (London dates)",
    ],
    [
      "2026-11-01",
      "2026-12-01",
      "Activity: 1 November 2026 to 30 November 2026 (London dates)",
    ],
    [
      "2024-02-01",
      "2024-03-01",
      "Activity: 1 February 2024 to 29 February 2024 (London dates)",
    ],
    ["2026-12-02", "2026-12-02", "Activity dates unavailable"],
    ["2026-12-03", "2026-12-02", "Activity dates unavailable"],
    ["2026-02-30", "2026-03-03", "Activity dates unavailable"],
    ["unsafe", "2026-12-02", "Activity dates unavailable"],
  ])(
    "formats workload dates %s–%s from the exclusive backend end",
    (from, to, expected) => {
      expect(hqOverviewWorkloadDates(from, to)).toBe(expected);
    }
  );
  it("distinguishes current queues from workload activity up to the backend's returned end date", async () => {
    const workload = testPortal("workload");
    workload.period.rangeEnd = "2026-12-02";
    await render({ portal: { ...props.portal, workload: { data: workload } } });
    expect(dom.text()).toContain(
      "Workload · current queues and selected-period activity"
    );
    expect(dom.text()).toContain(
      "Queues show what is outstanding now, regardless of the selected period"
    );
    expect(
      document.querySelector('[aria-label="Workload activity dates"]')
        ?.textContent
    ).toBe("Activity: 1 January 2026 to 1 December 2026 (London dates)");
    expect(dom.text()).toContain("Work waiting now");
    expect(dom.text()).toContain("Work recorded in the activity period");
    expect(dom.text()).toContain(
      "full selected calendar period, scheduled basis"
    );
  });
  it("distinguishes a future workload period from a load failure without inventing zero queues", async () => {
    const workload = {
      ...testPortal("workload", 2027),
      status: "unavailable" as const,
      data: null,
      reason: "PERIOD_NOT_STARTED" as const,
    };
    await render({ portal: { ...props.portal, workload: { data: workload } } });
    expect(dom.text()).toContain(HQ_WORKLOAD_NOT_STARTED);
    expect(dom.text()).not.toContain(HQ_PORTAL_UNAVAILABLE.workload);
    expect(dom.text()).not.toContain("Work waiting now");
    expect(
      document.querySelector('[aria-label="Workload activity dates"]')
    ).toBeNull();
    expect(dom.text()).toContain("123");
    expect(dom.text()).toContain("£1,000.00");
  });
  it("shows a load error rather than future-period wording when the workload request fails", async () => {
    await render({
      portal: {
        ...props.portal,
        workload: { error: new Error("SELECT secret FROM private") },
      },
    });
    expect(dom.text()).toContain(
      "We could not load the workload summary. Refresh overview to retry."
    );
    expect(dom.text()).not.toContain(HQ_WORKLOAD_NOT_STARTED);
    expect(dom.text()).not.toContain("SELECT secret");
  });
  it("gives each workload number its own label and separates current queues from dated activity", async () => {
    await render();
    const card = dom.container.querySelector(
      '[data-workload-domain="amendment"]'
    )!;
    expect(card).not.toBeNull();
    const pairs = [...card.querySelectorAll("dt")].map(node => [
      node.textContent,
      node.nextElementSibling?.textContent,
    ]);
    expect(pairs).toContainEqual(["Outstanding now", "9"]);
    expect(pairs).toContainEqual(["Waiting now", "3"]);
    expect(pairs).toContainEqual(["Urgent departures", "2"]);
    expect(pairs).toContainEqual(["Unassigned now", "Unavailable"]);
    expect(pairs).toContainEqual(["Received", "7"]);
    expect(pairs).toContainEqual(["Completed", "5"]);
    expect(card.textContent).toContain("Work waiting now");
    expect(card.textContent).toContain("Work recorded in the activity period");
    expect(card.textContent).toContain("Waiting is included in outstanding");
    expect(card.textContent).not.toMatch(/9\s*\/\s*3|7\s*\/\s*5/);
  });
  it("shows reimbursement follow-ups once and describes processing as scheduled, not paid", async () => {
    const workload = testPortal("workload");
    if (workload.status === "available") {
      workload.data.summaries[0] = {
        ...workload.data.summaries[0],
        domain: "reimbursement",
        urgent: 6,
        overdueFollowUps: 6,
        completed: 221,
      };
    }
    await render({ portal: { ...props.portal, workload: { data: workload } } });
    const card = dom.container.querySelector(
      '[data-workload-domain="reimbursement"]'
    )!;
    const pairs = [...card.querySelectorAll("dt")].map(node => [
      node.textContent,
      node.nextElementSibling?.textContent,
    ]);
    expect(pairs).toContainEqual(["Overdue follow-ups", "6"]);
    expect(
      pairs.filter(([label]) => /Urgent|overdue/i.test(label ?? ""))
    ).toHaveLength(1);
    expect(pairs).toContainEqual(["Processed for payment", "221"]);
    expect(card.textContent).toContain(
      "Scheduled for payment; not confirmation that money has been paid"
    );
  });
  it("explains unavailable flight assignment rather than suggesting no unassigned work", async () => {
    const workload = testPortal("workload");
    if (workload.status === "available")
      workload.data.summaries[0].domain = "flight";
    await render({ portal: { ...props.portal, workload: { data: workload } } });
    const card = dom.container.querySelector(
      '[data-workload-domain="flight"]'
    )!;
    expect(card.textContent).toContain(
      "Current flight assignment is not recorded in this report"
    );
    expect(card.textContent).toContain("Ticketing deadlines due");
  });
  it("explains exactly how many booking values are missing without fabricating an average", async () => {
    props.data!.report!.totals.grossSales = testCoverage("750.00", {
      coveredCount: 1,
      missingCount: 1,
    });
    await render();
    const card = [...dom.container.querySelectorAll("dt")].find(
      n => n.textContent === "Average booking value"
    )!.parentElement!;
    expect(card.querySelector("dd")!.textContent).toBe("Unavailable");
    expect(financialDetails().textContent).toContain(
      "Sales values available for 1 of 2 qualifying bookings; 1 missing"
    );
    expect(financialDetails().textContent).toContain(
      "A partial sales total divided by every booking would understate the average"
    );
  });
  it("distinguishes estimated amounts from missing booking values", async () => {
    props.data!.report!.totals.grossSales.estimatedCount = 1;
    await render();
    const card = [...dom.container.querySelectorAll("dt")].find(
      n => n.textContent === "Average booking value"
    )!.parentElement!;
    expect(card.querySelector("dd")!.textContent).toBe("Unavailable");
    expect(financialDetails().textContent).toContain("1 estimated sales value");
    expect(financialDetails().textContent).toContain(
      "Verified full-period average withheld"
    );
  });
  it("omits developer implementation disclaimers without exposing raw booking or provider data", async () => {
    await render();
    expect(dom.text()).not.toContain("raw provider errors");
    expect(dom.text()).not.toContain("personal details");
    expect(dom.text()).not.toContain("SECRET PROVIDER ERROR");
  });
});

describe("business-link verification wording", () => {
  it("labels 5,777 as booking records, not separate businesses or failed agents", async () => {
    props.data!.report!.cohorts.unmatchedBusinessCount = 5777;
    await render();
    expect(dom.text()).toContain(
      "Business-link verification not provided: 5,777 booking records"
    );
    expect(dom.text()).toContain(
      "Not a count of separate businesses or failed agent matches"
    );
    expect(dom.text()).toContain("eligible bookings remain in company totals");
    expect(dom.text()).not.toContain("Unmatched businesses:");
  });
  it("does not manufacture an attribution failure from business verification", async () => {
    props.data!.report!.cohorts.unmatchedBusinessCount = 5777;
    props.data!.report!.cohorts.unattributedCount = 0;
    await render();
    expect(dom.text()).not.toContain("Unattributed booking records:");
    expect(dom.text()).toContain("£1,000");
  });
  it("retains an independent unresolved-attribution count", async () => {
    props.data!.report!.cohorts.unmatchedBusinessCount = 5777;
    props.data!.report!.cohorts.unattributedCount = 17;
    await render();
    expect(dom.text()).toContain("Unattributed booking records: 17");
    expect(dom.text()).toContain("5,777 booking records");
  });
});
