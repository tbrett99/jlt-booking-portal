// @vitest-environment happy-dom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HqAgentGrowth, type HqAgentGrowthProps } from "./HqAgentGrowth";
import type {
  HqAgentGrowth as Growth,
  HqAgentGrowthRow,
} from "@shared/management-hq-agent-growth";
import { HqDom } from "./hq-test-support";

let dom: HqDom;
let props: HqAgentGrowthProps;
function row(): HqAgentGrowthRow {
  const money = {
    knownSum: "1234.50",
    coveredCount: 2,
    eligibleCount: 3,
    missingCount: 1,
  };
  return {
    userId: 47,
    name: "Alex Agent",
    uniqueAgentId: "JLT0047",
    currentMembership: {
      tier: "Business Class",
      status: "active",
      portalStatus: "active",
      isActive: true,
      trainingStage: "Training",
    },
    joinedDate: "2026-01-08",
    joinedDateBasis: "crm_date_joined",
    academy: {
      enrollmentCount: 3,
      assignedCount: 1,
      inProgressCount: 1,
      completedCount: 1,
      waivedCount: 0,
      trackedLessonCount: 10,
      completedLessonCount: 4,
      lastActivityAt: null,
    },
    counts: {
      current30: 3,
      previous30: 1,
      trailing60: 4,
      trailing90: 7,
      availableHistory: 9,
      repeatInAvailableHistory: 8,
      repeatCurrent30: 2,
    },
    grossSales: {
      current30: { ...money },
      previous30: { ...money },
      trailing60: { ...money },
      trailing90: { ...money },
    },
    firstBookingDate: "2026-04-09",
    lastBookingDate: "2026-11-28",
    segment: "growing",
    trend: "growing",
    flags: ["provisional_current_owner", "ownership_link_coverage_incomplete"],
    priorityKind: "sales",
    reason: "More linked active bookings in the current 30-day window.",
    crmHref: "/crm/agents?agent=47",
  };
}
function data(): Growth {
  return {
    source: {
      generationId: 3,
      stateVersion: 4,
      publishedAt: "2026-12-01T10:00:00Z",
      sourceObservationWindow: {
        from: "2026-12-01T09:00:00Z",
        to: "2026-12-01T09:55:00Z",
      },
      sourceAgeSeconds: 300,
      freshnessTargetSeconds: 900,
      stale: false,
      freshnessBasis: "saved_publication_metadata_not_a_live_source_check",
    },
    currentContextAsOf: "2026-12-01T10:10:00Z",
    windows: {
      timezone: "Europe/London",
      asOf: "2026-12-01T10:10:00Z",
      endDate: "2026-12-01",
      current30From: "2026-11-01",
      previous30From: "2026-10-02",
      previous30To: "2026-10-31",
      trailing60From: "2026-10-02",
      trailing90From: "2026-09-02",
    },
    mapping: {
      eligibleBookingCount: 18,
      linkedBookingCount: 13,
      unresolvedBookingCount: 5,
      resolvedOwnerCount: 4,
      ownerLookupCount: 7,
      ownershipLinkCoverage: "incomplete",
      reviewKind: "mapping_review",
    },
    limitations: ["PRIVATE RAW WARNING"],
    filters: { page: 0 },
    filteredTotal: 51,
    page: 0,
    pageSize: 25,
    segmentCounts: {
      booking_regularly: 0,
      growing: 1,
      slowing: 0,
      first_booking: 0,
      repeat_booking: 0,
      no_observed_bookings: 0,
      review_link: 0,
    },
    rows: [row()],
  };
}
async function render(patch: Partial<HqAgentGrowthProps> = {}) {
  Object.assign(props, patch);
  await dom.render(React.createElement(HqAgentGrowth, props));
}
function cell(index: number) {
  return dom.container.querySelectorAll("tbody tr")[0]?.children[index];
}
beforeEach(() => {
  dom = new HqDom();
  props = {
    input: { page: 0 },
    data: data(),
    onInputChange: vi.fn(),
    onRetry: vi.fn(),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network prohibited");
    })
  );
});
afterEach(async () => {
  await dom.destroy();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("Agent Growth actual React DOM", () => {
  it("has named accessible region, heading, table caption and scoped headers", async () => {
    await render();
    expect(
      dom.container.querySelector('section[aria-label="Agent growth"]')
    ).not.toBeNull();
    expect(dom.container.querySelector("h1")?.textContent).toBe("Agent growth");
    expect(dom.container.querySelector("caption")?.textContent).toContain(
      "25 per page"
    );
    expect(dom.container.querySelectorAll('th[scope="col"]')).toHaveLength(7);
    expect(dom.container.querySelector('th[scope="row"]')).not.toBeNull();
  });
  it("associates all filter fields with visible labels", async () => {
    await render();
    for (const field of dom.container.querySelectorAll("input,select"))
      expect(
        dom.container.querySelector(`label[for="${field.id}"]`)
      ).not.toBeNull();
  });
  it("shows identity and a safe exact CRM deep link", async () => {
    await render();
    const a = dom.container.querySelector(
      'a[aria-label="Open CRM for Alex Agent"]'
    )!;
    expect(a.getAttribute("href")).toBe("/crm/agents?agent=47");
    expect(cell(0)?.textContent).toContain("JLT0047");
  });
  it.each([
    "javascript:alert(1)",
    "//evil.invalid/path",
    "https://evil.invalid/",
    "/crm/agents?agent=999",
  ])("ignores malicious or incorrect DTO CRM href %s", async href => {
    props.data!.rows[0].crmHref = href;
    await render();
    expect(dom.container.querySelector("a")?.getAttribute("href")).toBe(
      "/crm/agents?agent=47"
    );
  });
  it.each([-1, 0, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "withholds unsafe CRM identity %s",
    async value => {
      props.data!.rows[0].userId = value;
      await render();
      expect(dom.container.querySelector("a")).toBeNull();
      expect(dom.text()).toContain("CRM link unavailable");
    }
  );
  it("shows membership type and status", async () => {
    await render();
    expect(cell(1)?.textContent).toContain("Business Class");
    expect(cell(1)?.textContent).toContain("Active");
  });
  it("shows explicit CRM joining date", async () => {
    await render();
    expect(cell(2)?.textContent).toBe("8 Jan 2026");
  });
  it("does not infer a joining date from observed bookings", async () => {
    props.data!.rows[0].joinedDateBasis = "unknown";
    await render();
    expect(cell(2)?.textContent).toBe("Unknown");
    expect(dom.text()).toContain("not inferred from account creation");
  });
  it.each([null, "2026-02-30", "not-a-date"])(
    "renders missing or malformed explicit joining date %s as unknown",
    async value => {
      props.data!.rows[0].joinedDate = value;
      await render();
      expect(cell(2)?.textContent).toBe("Unknown");
    }
  );
  it("shows Academy state and tracked completion coverage", async () => {
    await render();
    expect(cell(3)?.textContent).toContain("In progress");
    expect(cell(3)?.textContent).toContain("1 / 3 enrolments completed");
    expect(cell(3)?.textContent).toContain("4 / 10 tracked lessons completed");
  });
  it("shows no recorded Academy enrolment without claiming completion", async () => {
    props.data!.rows[0].academy.enrollmentCount = 0;
    await render();
    expect(cell(3)?.textContent).toBe("No recorded enrolment");
  });
  it("shows independent Academy unavailability without hiding bookings", async () => {
    (props.data!.rows[0] as any).academy = null;
    await render();
    expect(cell(3)?.textContent).toBe("Unavailable");
    expect(cell(4)?.textContent).toContain("Current 30 days: 3");
  });
  it("shows current/prior counts, signed absolute trend and latest observed active date", async () => {
    await render();
    expect(cell(4)?.textContent).toContain("Current 30 days: 3");
    expect(cell(4)?.textContent).toContain("Prior 30 days: 1");
    expect(cell(4)?.textContent).toContain("+2 bookings vs prior 30 days");
    expect(cell(5)?.textContent).toBe("28 Nov 2026");
  });
  it("shows falling trend without inventing a conversion rate", async () => {
    props.data!.rows[0].counts.current30 = 0;
    await render();
    expect(cell(4)?.textContent).toContain("-1 bookings vs prior 30 days");
    expect(cell(4)?.textContent).not.toContain("%");
  });
  it("shows zero-prior trend as an absolute count, not infinite percent", async () => {
    props.data!.rows[0].counts.previous30 = 0;
    await render();
    expect(cell(4)?.textContent).toContain("+3 bookings");
    expect(dom.text()).not.toContain("Infinity");
  });
  it("shows precise known money and incomplete coverage without zero substitution", async () => {
    await render();
    expect(cell(4)?.textContent).toContain("£1,234.50");
    expect(cell(4)?.textContent).toContain("2 / 3 amounts covered · 1 missing");
    expect(cell(4)?.textContent).toContain("missing is not £0");
  });
  it("does not render unavailable known sales as zero", async () => {
    props.data!.rows[0].grossSales.current30.knownSum = null;
    await render();
    expect(cell(4)?.textContent).toContain("known sales: Unavailable");
  });
  it("renders 60/90-day and history counts in a compact disclosure", async () => {
    await render();
    const details = cell(4)?.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain("Trailing 60 days: 4");
    expect(details.textContent).toContain("trailing 90 days: 7");
    expect(details.textContent).toContain("available history: 9");
  });
  it("shows the practical reason as well as segment label", async () => {
    await render();
    expect(cell(6)?.textContent).toContain("More linked active bookings");
    expect(cell(6)?.textContent).toContain("Growing");
  });
  it("labels first observed and provisional ownership explicitly", async () => {
    props.data!.rows[0].segment = "first_booking";
    await render();
    expect(cell(6)?.textContent).toContain("First observed booking");
    expect(cell(6)?.textContent).toContain("First observed: 9 Apr 2026");
    expect(dom.text()).toContain("Provisional current-owner attribution");
    expect(dom.text()).toContain("not first ever");
  });
  it("labels no-linked observations without claiming no sales", async () => {
    props.data!.rows[0].segment = "no_observed_bookings";
    await render();
    expect(cell(6)?.textContent).toContain("No linked bookings");
    expect(dom.text()).toContain("No linked bookings does not mean no sales");
  });
  it("keeps unresolved booking coverage distinct from filtered agent counts", async () => {
    await render();
    const coverage = dom.container.querySelector(
      '[aria-label="Agent growth source and coverage"]'
    )!;
    expect(coverage.textContent).toContain("Distinct unresolved owners");
    expect(coverage.textContent).toContain("Unknown");
    expect(coverage.textContent).toContain(
      "Bookings with unresolved ownership5"
    );
    expect(coverage.textContent).toContain(
      "separate from the filtered agent list"
    );
  });
  it("shows source observation, publication and current-context timestamps", async () => {
    await render();
    expect(dom.text()).toContain("Source data as of:");
    expect(dom.text()).toContain("09:55:00");
    expect(dom.text()).toContain("Orbit publication:");
    expect(dom.text()).toContain("not a live source check");
    expect(dom.text()).not.toContain("PRIVATE RAW WARNING");
  });
  it("marks stale source observations and retains provisional warning", async () => {
    props.data!.source.stale = true;
    await render();
    expect(dom.text()).toContain("Source data is out of date");
    expect(dom.text()).toContain("not a current sales assessment");
    expect(dom.text()).toContain("Provisional current-owner attribution");
  });
  it("does not issue a fresh-source promise when freshness is unknown", async () => {
    (props.data!.source as any).stale = null;
    await render();
    expect(dom.text()).toContain("Source freshness is unknown");
    expect(dom.text()).not.toContain("within its expected update window");
  });
  it.each(["isLoading", "isRefreshing"] as const)(
    "hides old values while %s",
    async key => {
      await render({ [key]: true });
      expect(dom.container.querySelector("table")).toBeNull();
      expect(dom.text()).not.toContain("Alex Agent");
      expect(dom.container.querySelector('[role="status"]')).not.toBeNull();
    }
  );
  it("hides cached figures on error and only retries explicitly", async () => {
    await render({ error: new Error("PRIVATE SQL TOKEN") });
    expect(dom.text()).toContain("Missing data has not been treated as zero");
    expect(dom.text()).not.toContain("PRIVATE");
    expect(dom.container.querySelector("table")).toBeNull();
    expect(props.onRetry).not.toHaveBeenCalled();
    await dom.click("Retry agent growth");
    expect(props.onRetry).toHaveBeenCalledTimes(1);
  });
  it("withholds a page that does not match the committed query", async () => {
    await render({ input: { page: 1 } });
    expect(dom.container.querySelector("table")).toBeNull();
    expect(dom.text()).toContain("Agent growth is unavailable");
  });
  it("has a stable no-agent empty state distinct from failure", async () => {
    props.data!.rows = [];
    props.data!.filteredTotal = 0;
    await render();
    expect(dom.text()).toContain(
      "No agents are available in this reporting view yet"
    );
    expect(dom.container.querySelector('[role="alert"]')).toBeNull();
  });
  it("has a filter-empty state with a clear way back", async () => {
    props.data!.rows = [];
    props.data!.filteredTotal = 0;
    await render({ input: { page: 0, search: "nobody" } });
    expect(dom.text()).toContain("No agents match these filters");
    expect(dom.button("Clear filters").disabled).toBe(false);
  });
  it("does not query or commit on mount, rerender, focus, or elapsed time", async () => {
    await render();
    await render();
    window.dispatchEvent(new Event("focus"));
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(86400000);
    vi.useRealTimers();
    expect(props.onInputChange).not.toHaveBeenCalled();
    expect(props.onRetry).not.toHaveBeenCalled();
  });
  it.each([
    ["Search agents", "Alex"],
    ["Segment / reason", "first_booking"],
    ["Membership type", "Business Class"],
    ["Membership status", "paused"],
    ["Joined from", "2026-01-01"],
    ["Joined to", "2026-12-01"],
  ])(
    "keeps %s edits local until explicit Apply, then resets page",
    async (label, value) => {
      props.data!.page = 2;
      await render({ input: { page: 2 } });
      await dom.field(label, value);
      expect(props.onInputChange).not.toHaveBeenCalled();
      expect(dom.text()).toContain("Filters have not been applied");
      expect(dom.button("Previous agents").disabled).toBe(true);
      await dom.click("Apply filters");
      expect(props.onInputChange).toHaveBeenCalledTimes(1);
      expect(vi.mocked(props.onInputChange).mock.calls[0][0].page).toBe(0);
    }
  );
  it("commits all six combined filters in exactly one explicit callback", async () => {
    await render();
    await dom.field("Search agents", "JLT");
    await dom.field("Segment / reason", "repeat_booking");
    await dom.field("Membership type", "CORE");
    await dom.field("Membership status", "active");
    await dom.field("Joined from", "2026-01-01");
    await dom.field("Joined to", "2026-11-30");
    expect(props.onInputChange).not.toHaveBeenCalled();
    await dom.click("Apply filters");
    expect(props.onInputChange).toHaveBeenCalledTimes(1);
    expect(props.onInputChange).toHaveBeenCalledWith({
      page: 0,
      search: "JLT",
      segment: "repeat_booking",
      membershipTiers: ["CORE"],
      membershipStatuses: ["active"],
      joinedFrom: "2026-01-01",
      joinedTo: "2026-11-30",
    });
  });
  it("blocks reversed dates with a plain accessible validation message", async () => {
    await render();
    await dom.field("Joined from", "2026-12-01");
    await dom.field("Joined to", "2026-01-01");
    expect(dom.button("Apply filters").disabled).toBe(true);
    expect(
      dom.container.querySelector('[role="alert"]')?.textContent
    ).toContain("Joined from must be on or before Joined to");
    await dom.click("Apply filters");
    expect(props.onInputChange).not.toHaveBeenCalled();
  });
  it("combines multiple membership types and statuses only after Apply", async () => {
    await render();
    const tiers = dom.container.querySelector(
      '[aria-label="Membership type"]'
    ) as HTMLSelectElement;
    const statuses = dom.container.querySelector(
      '[aria-label="Membership status"]'
    ) as HTMLSelectElement;
    expect(tiers.multiple).toBe(true);
    expect(statuses.multiple).toBe(true);
    await React.act(async () => {
      for (const option of tiers.options)
        option.selected = ["First Class", "First Class Duo"].includes(
          option.value
        );
      tiers.dispatchEvent(new Event("change", { bubbles: true }));
      for (const option of statuses.options)
        option.selected = ["active", "paused"].includes(option.value);
      statuses.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(props.onInputChange).not.toHaveBeenCalled();
    await dom.click("Apply filters");
    expect(props.onInputChange).toHaveBeenCalledTimes(1);
    expect(props.onInputChange).toHaveBeenCalledWith({
      page: 0,
      membershipTiers: ["First Class", "First Class Duo"],
      membershipStatuses: ["active", "paused"],
    });
  });
  it("resynchronises draft filters when committed parent input changes", async () => {
    await render();
    await dom.field("Search agents", "draft");
    await render({ input: { page: 0, search: "parent" } });
    expect(
      (
        dom.container.querySelector(
          '[aria-label="Search agents"]'
        ) as HTMLInputElement
      ).value
    ).toBe("parent");
    expect(dom.button("Apply filters").disabled).toBe(true);
  });
  it("clear filters commits the default input and resets page", async () => {
    props.data!.page = 1;
    await render({ input: { page: 1, search: "Alex", segment: "growing" } });
    await dom.click("Clear filters");
    expect(props.onInputChange).toHaveBeenCalledTimes(1);
    expect(props.onInputChange).toHaveBeenCalledWith({ page: 0 });
  });
  it("shows human page numbers and sends server zero-based next page with committed filters", async () => {
    await render({ input: { page: 0, search: "Alex" } });
    expect(dom.text()).toContain("Page 1 of 3");
    expect(dom.button("Previous agents").disabled).toBe(true);
    await dom.click("Next agents");
    expect(props.onInputChange).toHaveBeenCalledTimes(1);
    expect(props.onInputChange).toHaveBeenCalledWith({
      page: 1,
      search: "Alex",
    });
  });
  it("last page disables next and previous preserves committed filters", async () => {
    props.data!.page = 2;
    await render({ input: { page: 2, segment: "growing" } });
    expect(dom.button("Next agents").disabled).toBe(true);
    await dom.click("Previous agents");
    expect(props.onInputChange).toHaveBeenCalledTimes(1);
    expect(props.onInputChange).toHaveBeenCalledWith({
      page: 1,
      segment: "growing",
    });
  });
  it("keeps links keyboard focusable and decorative icons hidden", async () => {
    await render();
    const link = dom.container.querySelector("a")!;
    link.focus();
    expect(document.activeElement).toBe(link);
    expect(link.className).toContain("focus-visible:ring-2");
    expect(link.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });
});
