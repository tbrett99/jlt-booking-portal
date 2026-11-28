// @vitest-environment happy-dom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HqBusinessOverview,
  HQ_PORTAL_UNAVAILABLE,
  hqOverviewMoney,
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
  it("renders the five owner sections", async () => {
    await render();
    for (const title of [
      "Commercial performance",
      "Money and membership",
      "People and growth",
      "Operational pressure now",
      "Attention list",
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
    expect(dom.text()).toContain(
      "Quoting or booking agents — actual not yet available"
    );
    expect(dom.text()).toContain("Quote activity is not present");
  });
  it("uses only active booking-owner count, not all-cohort participant count", async () => {
    await render();
    const card = [...document.querySelectorAll("dt")].find(node =>
      node.textContent?.startsWith("Booking participants")
    )!.parentElement!;
    expect(card.querySelector("dd")?.textContent).toBe("3");
    expect(card.textContent).toContain("not proven original sellers");
  });
  it("does not infer booking owners from empty agent arrays", async () => {
    props.data!.provisionalActiveBookingOwnerCount = null;
    await render();
    const card = [...document.querySelectorAll("dt")].find(node =>
      node.textContent?.startsWith("Booking participants")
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
      "partial financial coverage; not exact target achievement"
    );
    const metric = [...document.querySelectorAll("dt")].find(
      node => node.textContent === "Gross margin"
    )!.parentElement!;
    expect(metric.textContent).toContain(
      "partial economics coverage; not exact target achievement"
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
      "/admin/academy/actions",
      "/admin/staff-calls",
      "/admin/tasks",
    ])
      expect(document.querySelector(`a[href="${path}"]`)).not.toBeNull();
    expect(dom.text()).toContain("Undated booking records: 2");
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
    expect(card.textContent).toContain("not expanded active sales");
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
    expect(dom.text()).toContain("Source data is stale");
    expect(dom.text()).toContain("345,600 seconds");
    expect(dom.text()).toContain("Selected-period pending: 4 · cancelled: 1");
    expect(dom.text()).toContain("123");
    expect(dom.text()).toContain("including eligible pending");
  });
});
