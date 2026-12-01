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
describe("owner business overview", () => {
  it("keeps verified saved figures visible while a newer update is being prepared", async () => {
    props.data!.updateState = "updating";
    await render();
    expect(dom.text()).toContain(
      "An update is being prepared. These figures are from the last complete, verified publication."
    );
    expect(dom.text()).toContain("£1,000.00");
    expect(dom.text()).toContain("Last Orbit update:");
  });
  it("labels a failed update without turning last verified values into zero or claiming freshness", async () => {
    props.data!.updateState = "attention";
    props.data!.report!.stale = true;
    await render();
    expect(dom.text()).toContain(
      "The latest update needs attention. These figures are from the last complete, verified publication, not a successful new update."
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
      "The latest update needs attention; current source freshness has not been verified."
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
    expect(metric.textContent).toContain(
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
    expect(dom.text()).toContain("Monthly target: Unset");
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
    await dom.click("Compare with 2025");
    expect(callback).toHaveBeenCalledOnce();
    expect(dom.text()).not.toContain("Prior year comparison");
  });
  it("labels missing prior-year data unavailable", async () => {
    await render({ compare: true, prior: null });
    expect(dom.text()).toContain("Comparable prior-year summary unavailable");
  });
  it("does not accept a noncomparable prior period", async () => {
    await render({ compare: true, prior: testOverview(2024) });
    expect(dom.text()).toContain("No difference has been invented");
  });
  it("loads prior-year data independently", async () => {
    await render({ compare: true, priorLoading: true });
    expect(dom.text()).toContain("Loading comparable 2025 period");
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
    expect(card.textContent).toContain(
      "confirmed bookings with both figures available"
    );
    expect(card.textContent).toContain(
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
    expect(sales.textContent).toContain(
      "Financial data available for 3,606 of 5,598 eligible bookings · 1,992 missing"
    );
    expect(sales.textContent).toContain("Exact target comparison unavailable");
    const profit = card("Booking gross profit · partial total");
    expect(profit.querySelector("dd")?.textContent).toBe("£1,054,724.93");
    expect(profit.textContent).toContain(
      "Financial data available for 3,213 of 5,469 eligible bookings · 2,256 missing"
    );
    expect(profit.textContent).toContain("not JLT retained income");
    expect(dom.text()).toContain(
      "Partial financial totals — not full sales or profit"
    );
    expect(dom.text()).toContain("missing amounts are not treated as £0");
    expect(dom.text()).toContain(
      "profit covers eligible confirmed bookings only"
    );
    const abv = card("Average booking value");
    expect(abv.querySelector("dd")?.textContent).toBe("Unavailable");
    expect(abv.textContent).toContain("sales data is incomplete");
    expect(document.querySelector("table tbody")?.textContent).toContain(
      "3,213 of 5,469"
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
    expect(card.textContent).toContain("No qualifying bookings in this period");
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
    expect(card.textContent).toContain(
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
    expect(card.textContent).toContain(
      "sales data is incomplete for the qualifying bookings"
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
    expect(card.textContent).toContain(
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
    const freshness = document.querySelector(
      '[aria-label="Commercial source freshness"]'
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
    const freshness = document.querySelector(
      '[aria-label="Commercial source freshness"]'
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
    const freshness = document.querySelector(
      '[aria-label="Commercial source freshness"]'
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
    expect(dom.text()).toContain("Outstanding / waiting now");
    expect(dom.text()).toContain("Received / completed in activity period");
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
    expect(dom.text()).not.toContain("Outstanding / waiting now");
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
