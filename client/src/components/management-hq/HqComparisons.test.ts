// @vitest-environment happy-dom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HqComparisons, hqComparisonMoney } from "./HqComparisons";
import { HqDom } from "./hq-test-support";
import {
  createHqComparisonCalendar,
  type HqComparisons as Dto,
} from "@shared/management-hq-comparisons";

let dom: HqDom;
function fixture(month?: number): Dto {
  const input = { year: 2026, ...(month === undefined ? {} : { month }) };
  const calendar = createHqComparisonCalendar(
    input,
    new Date("2026-12-01T12:00:00Z")
  );
  const money = {
    knownSum: "9007199254740993.01",
    coveredCount: 2,
    eligibleCount: 3,
    missingCount: 1,
    estimatedCount: 0,
    actualRecordedCount: 0,
  };
  const withheld = {
    delta: null,
    percent: null,
    status: "not_comparable" as const,
    reasons: ["Missing finance: difference withheld."],
  };
  return {
    status: "available",
    reason: null,
    input,
    calculatedAt: "2026-12-01T12:00:00Z",
    source: {
      publishedVersion: 8,
      generationId: 7,
      observedFrom: "2026-12-01T10:00:00Z",
      observedTo: "2026-12-01T10:01:00Z",
      publishedAt: "2026-12-01T10:02:00Z",
      sourceAgeSeconds: 7200,
      freshnessTargetSeconds: 900,
      stale: true,
      updateState: "updating",
    },
    periods: calendar.periods.map(p => ({
      ...p,
      status: "available",
      reason: null,
      totals: {
        bookingCount: 2,
        grossSales: { ...money },
        grossProfit: { ...money, knownSum: "-1.01" },
      },
      diagnostics: {
        undatedSourceCount: 4,
        cancelledCount: 1,
        pendingCount: 1,
        unsupportedCurrencyCount: 0,
        grossSalesExclusionCount: 0,
        excludedDemoSourceCount: 0,
        tombstoneSourceCount: 0,
      },
      observation: "reaches_period_end",
      historyCoverage: "unknown",
      warnings: ["Current restated cohort, not an event ledger."],
    })),
    comparisons: calendar.pairs.map(p => ({
      ...p,
      metrics: {
        bookingCount: {
          delta: "1",
          percent: { numerator: "100", denominator: "3" },
          status: "cohort_change",
          reasons: [],
        },
        grossSales: { ...withheld },
        grossProfit: {
          delta: "-0.01",
          percent: null,
          status: "cohort_change",
          reasons: ["No percentage for negative baseline."],
        },
      },
    })),
    warnings: [
      "Change in imported reporting-date cohorts; full business-history coverage not established.",
      "Saved Orbit publication is stale.",
      "Source update in progress; using one last complete verified publication.",
    ],
  };
}
beforeEach(() => {
  dom = new HqDom();
});
afterEach(async () => {
  await dom.destroy();
});
const render = (props: React.ComponentProps<typeof HqComparisons>) =>
  dom.render(React.createElement(HqComparisons, props));
describe("display-only imported cohort comparisons", () => {
  it("has explicit completed-week/full-month dates, exact pounds, per-side coverage and source warnings", async () => {
    await render({ year: 2026, month: 11, data: fixture(11) });
    const text = dom.container.textContent!;
    expect(text).toContain("2026-11-23 to 2026-11-29");
    expect(text).toContain("end exclusive 2026-11-30");
    expect(text).toContain("2026-11-01 to 2026-11-30");
    expect(text).toContain("£9,007,199,254,740,993.01");
    expect(text).toContain(
      "2 of 3 eligible bookings covered; 1 missing; 0 estimated"
    );
    expect(text).toContain("−£1.01");
    expect(text).toContain("33.33% (rounded for display)");
    expect(text).toContain("No percentage for negative baseline");
    expect(text).toContain("Orbit publication 8; generation 7");
    expect(text).toContain("stale; update state: updating");
    expect(text).toContain("business-history coverage unknown");
    expect(text).toContain("Difference withheld");
    expect(text).toContain("Whole source, not period-allocated: 4 undated");
    expect(dom.container.querySelectorAll("table")).toHaveLength(3);
    expect(dom.container.querySelector('th[scope="row"]')!.textContent).toBe(
      "Active bookings"
    );
  });
  it("annual selection keeps only independent weeks and asks for a month", async () => {
    await render({ year: 2026, data: fixture() });
    expect(dom.container.textContent).toContain(
      "Choose a month for month-to-month comparisons."
    );
    expect(dom.container.querySelectorAll("table")).toHaveLength(1);
  });
  it.each(["selection", "loading", "error", "unavailable"])(
    "never renders retained figures for %s",
    async why => {
      const data = fixture(11);
      if (why === "unavailable") {
        data.status = "unavailable";
        data.reason = "Source not ready";
      }
      await render({
        year: 2026,
        month: why === "selection" ? 12 : 11,
        data,
        loading: why === "loading",
        error: why === "error" ? "Read failed" : null,
      });
      expect(dom.container.querySelectorAll("table")).toHaveLength(0);
      expect(dom.container.textContent).not.toContain("9,007,199");
      expect(dom.container.textContent).toMatch(
        /unavailable, not zero|Previous values are hidden/
      );
    }
  );
  it("explicit load uses only the parent's action and loading disables it", async () => {
    const onLoad = vi.fn();
    await render({ year: 2026, onLoad });
    await React.act(async () =>
      (dom.container.querySelector("button") as HTMLButtonElement).click()
    );
    expect(onLoad).toHaveBeenCalledTimes(1);
    await render({ year: 2026, onLoad, loading: true });
    expect(
      (dom.container.querySelector("button") as HTMLButtonElement).disabled
    ).toBe(true);
  });
  it("does not turn null into money zero and preserves exact zero and signed pounds", () => {
    expect(hqComparisonMoney(null)).toBe("Unavailable, not zero");
    expect(hqComparisonMoney("0.00")).toBe("£0.00");
    expect(hqComparisonMoney("-12.01")).toBe("−£12.01");
    expect(hqComparisonMoney("NaN")).toBe("Unavailable, not zero");
  });
});
