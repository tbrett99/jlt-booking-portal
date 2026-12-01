// @vitest-environment happy-dom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HqAgentGrowth, type HqAgentGrowthProps } from "./HqAgentGrowth";
import type {
  HqAgentGrowth as Growth,
  HqAgentGrowthRow,
} from "@shared/management-hq-agent-growth";
import { HqDom } from "./hq-test-support";
import {
  CRM_MEMBERSHIP_OPTIONS,
  CRM_STATUS_OPTIONS,
} from "@shared/crm-list-filters";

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
function detailValue(label: string) {
  const term = Array.from(cell(3)?.querySelectorAll("dt") ?? []).find(
    node => node.textContent === label
  );
  if (!term) throw new Error(`Missing row detail ${label}`);
  return term.nextElementSibling!;
}
async function openMoreFilters() {
  const summary = Array.from(dom.container.querySelectorAll("summary")).find(
    node => node.textContent === "More filters"
  )!;
  await React.act(async () => {
    if (!summary.parentElement?.hasAttribute("open")) summary.click();
  });
}
async function choose(label: string, value: string) {
  await openMoreFilters();
  const fieldset = Array.from(dom.container.querySelectorAll("fieldset")).find(
    node => node.querySelector("legend")?.textContent === label
  )!;
  const checkbox = Array.from(
    fieldset.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
  ).find(node => node.value === value);
  if (!checkbox) throw new Error(`Missing checkbox ${label}: ${value}`);
  await React.act(async () => checkbox.click());
}
async function editFilter(label: string, value: string) {
  if (label === "Membership type" || label === "Membership status")
    await choose(label, value);
  else {
    if (label.startsWith("Joined")) await openMoreFilters();
    await dom.field(label, value);
  }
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
    expect(dom.container.querySelectorAll('th[scope="col"]')).toHaveLength(4);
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
      'a[aria-label="CRM context for Alex Agent"]'
    )!;
    expect(a.getAttribute("href")).toBe(
      "/crm/agents?agent=47&tab=relationship"
    );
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
      "/crm/agents?agent=47&tab=relationship"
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
    expect(cell(0)?.textContent).toContain("Business Class");
    expect(cell(0)?.textContent).toContain("Active");
  });
  it("shows explicit CRM joining date", async () => {
    await render();
    expect(detailValue("Explicit CRM joining date").textContent).toBe(
      "8 Jan 2026"
    );
  });
  it("does not infer a joining date from observed bookings", async () => {
    props.data!.rows[0].joinedDateBasis = "unknown";
    await render();
    expect(detailValue("Explicit CRM joining date").textContent).toBe(
      "Unknown"
    );
    expect(dom.text()).toContain("not inferred from account creation");
  });
  it.each([null, "2026-02-30", "not-a-date"])(
    "renders missing or malformed explicit joining date %s as unknown",
    async value => {
      props.data!.rows[0].joinedDate = value;
      await render();
      expect(detailValue("Explicit CRM joining date").textContent).toBe(
        "Unknown"
      );
    }
  );
  it("shows Academy state and tracked completion coverage", async () => {
    await render();
    expect(detailValue("Academy").textContent).toContain("In progress");
    expect(detailValue("Academy").textContent).toContain(
      "1 / 3 enrolments completed"
    );
    expect(detailValue("Academy").textContent).toContain(
      "4 / 10 tracked lessons completed"
    );
  });
  it("shows no recorded Academy enrolment without claiming completion", async () => {
    props.data!.rows[0].academy.enrollmentCount = 0;
    await render();
    expect(detailValue("Academy").textContent).toBe("No recorded enrolment");
  });
  it("shows independent Academy unavailability without hiding bookings", async () => {
    (props.data!.rows[0] as any).academy = null;
    await render();
    expect(detailValue("Academy").textContent).toBe("Unavailable");
    expect(cell(1)?.textContent).toContain("Current 30 days: 3");
  });
  it("shows current/prior counts, signed absolute trend and latest observed active date", async () => {
    await render();
    expect(cell(1)?.textContent).toContain("Current 30 days: 3");
    expect(cell(1)?.textContent).toContain("Prior 30 days: 1");
    expect(cell(1)?.textContent).toContain("+2 bookings vs prior 30 days");
    expect(cell(2)?.textContent).toBe("28 Nov 2026");
  });
  it("shows falling trend without inventing a conversion rate", async () => {
    props.data!.rows[0].counts.current30 = 0;
    await render();
    expect(cell(1)?.textContent).toContain("-1 bookings vs prior 30 days");
    expect(cell(1)?.textContent).not.toContain("%");
  });
  it("shows zero-prior trend as an absolute count, not infinite percent", async () => {
    props.data!.rows[0].counts.previous30 = 0;
    await render();
    expect(cell(1)?.textContent).toContain("+3 bookings");
    expect(dom.text()).not.toContain("Infinity");
  });
  it("shows precise known money and incomplete coverage without zero substitution", async () => {
    await render();
    expect(cell(1)?.textContent).toContain("£1,234.50");
    expect(cell(1)?.textContent).toContain("2 / 3 amounts covered · 1 missing");
    expect(dom.text()).toContain("missing is not £0");
  });
  it("does not render unavailable known sales as zero", async () => {
    props.data!.rows[0].grossSales.current30.knownSum = null;
    await render();
    expect(cell(1)?.textContent).toContain("known sales: Unavailable");
  });
  it("renders 60/90-day and history counts in a compact disclosure", async () => {
    await render();
    const details = cell(3)?.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain("Trailing 60 days: 4");
    expect(details.textContent).toContain("trailing 90 days: 7");
    expect(details.textContent).toContain("available history: 9");
  });
  it("shows the practical reason as well as segment label", async () => {
    await render();
    expect(cell(3)?.textContent).toContain("More linked active bookings");
    expect(cell(3)?.textContent).toContain("More recent bookings");
  });
  it("labels first observed and provisional ownership explicitly", async () => {
    props.data!.rows[0].segment = "first_booking";
    await render();
    expect(cell(3)?.textContent).toContain("First observed booking");
    expect(cell(3)?.textContent).toContain("First observed: 9 Apr 2026");
    expect(dom.text()).toContain("Provisional current-owner attribution");
    expect(dom.text()).toContain("not first ever");
  });
  it("labels no-linked observations without claiming no sales", async () => {
    props.data!.rows[0].segment = "no_observed_bookings";
    await render();
    expect(cell(3)?.textContent).toContain("No linked bookings");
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
    ["Observation segment", "first_booking"],
    ["Membership type", "business_class"],
    ["Membership status", "paused"],
    ["Joined from", "2026-01-01"],
    ["Joined to", "2026-12-01"],
  ])(
    "keeps %s edits local until explicit Apply, then resets page",
    async (label, value) => {
      props.data!.page = 2;
      await render({ input: { page: 2 } });
      await editFilter(label, value);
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
    await dom.field("Observation segment", "repeat_booking");
    await choose("Membership type", "core");
    await choose("Membership status", "active");
    await dom.field("Joined from", "2026-01-01");
    await dom.field("Joined to", "2026-11-30");
    expect(props.onInputChange).not.toHaveBeenCalled();
    await dom.click("Apply filters");
    expect(props.onInputChange).toHaveBeenCalledTimes(1);
    expect(props.onInputChange).toHaveBeenCalledWith({
      page: 0,
      search: "JLT",
      segment: "repeat_booking",
      membershipTiers: ["core"],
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
    await choose("Membership type", "first_class");
    await choose("Membership type", "first_class_duo");
    await choose("Membership status", "active");
    await choose("Membership status", "paused");
    expect(props.onInputChange).not.toHaveBeenCalled();
    await dom.click("Apply filters");
    expect(props.onInputChange).toHaveBeenCalledTimes(1);
    expect(props.onInputChange).toHaveBeenCalledWith({
      page: 0,
      membershipTiers: ["first_class", "first_class_duo"],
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
  it("starts with search and observation while advanced filters are collapsed", async () => {
    await render();
    const form = dom.container.querySelector(
      'form[aria-label="Agent growth filters"]'
    )!;
    const details = form.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe("More filters");
    expect(
      form.querySelector('[aria-label="Search agents"]')?.closest("details")
    ).toBeNull();
    expect(
      form
        .querySelector('[aria-label="Observation segment"]')
        ?.closest("details")
    ).toBeNull();
    for (const label of [
      "Joined from",
      "Joined to",
      "Search membership type",
      "Search membership status",
    ])
      expect(
        form.querySelector(`[aria-label="${label}"]`)?.closest("details")
      ).toBe(details);
    expect(form.querySelector("select[multiple]")).toBeNull();
    expect(dom.text()).not.toMatch(/Command|Ctrl/);
    await openMoreFilters();
    expect(details.open).toBe(true);
  });
  it("offers every canonical CRM checkbox including unknown and unset with no dynamic row-derived options", async () => {
    props.data!.rows[0].currentMembership.tier = "UNTRUSTED TIER";
    await render();
    await openMoreFilters();
    const groups = dom.container.querySelectorAll("fieldset");
    for (const [index, options] of [
      CRM_MEMBERSHIP_OPTIONS,
      CRM_STATUS_OPTIONS,
    ].entries()) {
      const checkboxes = Array.from(
        groups[index].querySelectorAll<HTMLInputElement>(
          'input[type="checkbox"]'
        )
      );
      expect(checkboxes.map(node => node.value)).toEqual(
        options.map(option => option.value)
      );
      for (const [i, checkbox] of checkboxes.entries()) {
        const label = groups[index].querySelector(
          `label[for="${checkbox.id}"]`
        )!;
        expect(label.textContent?.trim()).toBe(options[i].label);
        expect(checkbox.checked).toBe(false);
      }
    }
    await choose("Membership type", "unknown");
    await choose("Membership type", "unset");
    await choose("Membership status", "unknown");
    expect(props.onInputChange).not.toHaveBeenCalled();
    await dom.click("Apply filters");
    expect(props.onInputChange).toHaveBeenCalledWith({
      page: 0,
      membershipTiers: ["unknown", "unset"],
      membershipStatuses: ["unknown"],
    });
  });
  it("searches each checkbox group locally without changing filters or losing selections", async () => {
    await render();
    await choose("Membership type", "business_class");
    await dom.field("Search membership type", "Duo");
    expect(
      dom.container.querySelectorAll(
        'fieldset:first-of-type input[type="checkbox"]'
      )
    ).toHaveLength(2);
    await choose("Membership type", "first_class_duo");
    await dom.field("Search membership status", "paus");
    expect(
      dom.container.querySelectorAll(
        'fieldset:nth-of-type(2) input[type="checkbox"]'
      )
    ).toHaveLength(1);
    await choose("Membership status", "paused");
    await dom.field("Search membership type", "not present");
    expect(dom.text()).toContain("No matching choices.");
    expect(props.onInputChange).not.toHaveBeenCalled();
    await dom.field("Search membership type", "");
    const selected = Array.from(
      dom.container.querySelectorAll<HTMLInputElement>(
        "fieldset:first-of-type input:checked"
      )
    ).map(node => node.value);
    expect(selected).toEqual(["business_class", "first_class_duo"]);
    await dom.click("Apply filters");
    expect(props.onInputChange).toHaveBeenCalledTimes(1);
    expect(props.onInputChange).toHaveBeenCalledWith({
      page: 0,
      membershipTiers: ["business_class", "first_class_duo"],
      membershipStatuses: ["paused"],
    });
  });
  it("searching available checkbox choices alone never enables Apply or calls the parent", async () => {
    await render();
    await openMoreFilters();
    await dom.field("Search membership type", "First");
    await dom.field("Search membership status", "Act");
    expect(dom.button("Apply filters").disabled).toBe(true);
    expect(props.onInputChange).not.toHaveBeenCalled();
    expect(props.onRetry).not.toHaveBeenCalled();
  });
  it.each([
    ["Search: Alex", "search"],
    ["Observation: More recent bookings", "segment"],
    ["Membership: Business Class", "membershipTiers"],
    ["Status: Active", "membershipStatuses"],
    ["Joined from: 1 Jan 2026", "joinedFrom"],
    ["Joined to: 30 Nov 2026", "joinedTo"],
  ])("removes %s as a pending draft only until Apply", async (label, key) => {
    const committed = {
      page: 0,
      search: "Alex",
      segment: "growing" as const,
      membershipTiers: ["business_class"],
      membershipStatuses: ["active"],
      joinedFrom: "2026-01-01",
      joinedTo: "2026-11-30",
    };
    await render({ input: committed });
    expect(
      dom.container.querySelector('[aria-label="Selected filters"]')
        ?.textContent
    ).toContain("Applied filters");
    const remove = dom.container.querySelector<HTMLButtonElement>(
      `button[aria-label="Remove ${label}"]`
    )!;
    expect(remove.type).toBe("button");
    await React.act(async () => remove.click());
    expect(props.onInputChange).not.toHaveBeenCalled();
    expect(
      dom.container.querySelector('[aria-label="Selected filters"]')
        ?.textContent
    ).toContain("Pending selections");
    expect(dom.text()).toContain("Results below use the last applied filters");
    expect(dom.button("Next agents").disabled).toBe(true);
    expect(dom.text()).toContain("Alex Agent");
    await dom.click("Apply filters");
    expect(props.onInputChange).toHaveBeenCalledTimes(1);
    expect(props.onInputChange).toHaveBeenCalledWith({
      ...committed,
      [key]: key.startsWith("membership") ? [] : undefined,
    });
  });
  it("clearing resets applied and pending advanced filters even while collapsed", async () => {
    props.data!.page = 2;
    await render({
      input: {
        page: 2,
        search: "Alex",
        membershipTiers: ["core"],
        membershipStatuses: ["paused"],
        joinedFrom: "2026-01-01",
        joinedTo: "2026-12-01",
        segment: "growing",
      },
    });
    await dom.field("Search agents", "pending");
    await dom.click("Clear filters");
    expect(props.onInputChange).toHaveBeenCalledTimes(1);
    expect(props.onInputChange).toHaveBeenCalledWith({ page: 0 });
    expect(
      dom.container.querySelector('[aria-label="Selected filters"]')
    ).toBeNull();
    expect(
      dom.container.querySelectorAll('input[type="checkbox"]:checked')
    ).toHaveLength(0);
    for (const label of ["Search agents", "Joined from", "Joined to"])
      expect(
        dom.container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)
          ?.value
      ).toBe("");
  });
  it("normalizes legacy saved choice labels without silently committing on mount", async () => {
    await render({
      input: {
        page: 0,
        membershipTiers: ["Business Class Duo"],
        membershipStatuses: ["In Notice"],
      },
    });
    expect(
      dom.container.querySelector<HTMLInputElement>(
        'input[value="business_duo"]'
      )?.checked
    ).toBe(true);
    expect(
      dom.container.querySelector<HTMLInputElement>('input[value="in_notice"]')
        ?.checked
    ).toBe(true);
    expect(dom.text()).toContain("Membership: Business Duo");
    expect(dom.text()).toContain("Status: In Notice");
    expect(props.onInputChange).not.toHaveBeenCalled();
    await choose("Membership type", "business_duo");
    await choose("Membership status", "in_notice");
    await dom.click("Apply filters");
    expect(props.onInputChange).toHaveBeenCalledWith({
      page: 0,
      membershipTiers: [],
      membershipStatuses: [],
    });
  });
  it.each([
    [" In Notice ", "paused", "In Notice", "Recorded CRM status"],
    [null, "paused", "Paused", "Portal status fallback"],
    [null, "onboarding", "Active", "Portal status fallback"],
    [null, null, "Active", "Legacy active fallback"],
    ["not recognized", "active", "Other / unknown", "Recorded CRM status"],
  ])(
    "displays server-normalized CRM status %s / %s",
    async (status, portalStatus, label, basis) => {
      Object.assign(props.data!.rows[0].currentMembership, {
        status,
        portalStatus,
      });
      await render();
      expect(cell(0)?.textContent).toContain(`Business Class · ${label}`);
      expect(detailValue("Current relationship context").textContent).toContain(
        basis
      );
    }
  );
  it.each([
    ["Business Class Duo", "Business Duo"],
    [null, "Not set"],
    ["Legacy tier", "Other / unknown"],
  ])(
    "normalizes displayed membership %s while preserving raw context",
    async (raw, label) => {
      props.data!.rows[0].currentMembership.tier = raw;
      await render();
      expect(cell(0)?.textContent).toContain(label);
      expect(detailValue("Current relationship context").textContent).toContain(
        `Recorded membership: ${raw ?? "Not set"}`
      );
    }
  );
  it("does not offer the never-assigned ownership review person segment", async () => {
    await render();
    const select = dom.container.querySelector<HTMLSelectElement>(
      '[aria-label="Observation segment"]'
    )!;
    expect(Array.from(select.options).map(option => option.value)).toEqual([
      "all",
      "booking_regularly",
      "growing",
      "slowing",
      "first_booking",
      "repeat_booking",
      "no_observed_bookings",
    ]);
    expect(select.textContent).not.toMatch(
      /Growing|Slowing|Booking regularly|Review ownership/
    );
  });
  it.each([
    ["growing", "More recent bookings"],
    ["slowing", "Fewer recent bookings"],
    ["booking_regularly", "Same positive count"],
    ["repeat_booking", "Repeat observed bookings"],
  ] as const)("uses observational wording for %s", async (segment, label) => {
    props.data!.rows[0].segment = segment;
    await render();
    expect(
      cell(3)?.querySelector('[data-slot="badge"]')?.textContent ??
        cell(3)?.textContent
    ).toContain(label);
    expect(dom.container.querySelector("caption")?.textContent).toContain(
      "Agent observation review"
    );
  });
  it("keeps company and stale warnings visible once, outside closed technical details", async () => {
    props.data!.rows.push({ ...row(), userId: 48 });
    props.data!.source.stale = true;
    await render();
    const coverage = dom.container.querySelector(
      '[aria-label="Agent growth source and coverage"]'
    )!;
    const warning = Array.from(coverage.querySelectorAll("p")).find(node =>
      node.textContent?.startsWith(
        "Company ownership-link coverage is incomplete"
      )
    )!;
    expect(warning.closest("details")).toBeNull();
    expect(
      dom.text().match(/Company ownership-link coverage is incomplete/g)
    ).toHaveLength(1);
    expect(dom.container.querySelector("tbody")?.textContent).not.toContain(
      "Company ownership-link coverage"
    );
    const stale = Array.from(coverage.querySelectorAll("p")).find(node =>
      node.textContent?.startsWith("Source data is out of date")
    )!;
    expect(stale.closest("details")).toBeNull();
    expect(cell(1)?.textContent).toContain("1 missing");
    expect(
      Array.from(cell(1)?.querySelectorAll("p") ?? [])
        .find(node => node.textContent?.includes("1 missing"))
        ?.closest("details")
    ).toBeNull();
  });
  it("states both ends of both inclusive comparison windows and exposes observation start and end", async () => {
    await render();
    const coverage = dom.container.querySelector(
      '[aria-label="Agent growth source and coverage"]'
    )!;
    const windows = Array.from(coverage.querySelectorAll("p")).find(node =>
      node.textContent?.startsWith("Current 30 days:")
    )!;
    expect(windows.textContent).toBe(
      "Current 30 days: 1 Nov 2026 to 1 Dec 2026 · Prior 30 days: 2 Oct 2026 to 31 Oct 2026. London reporting dates, inclusive."
    );
    expect(windows.closest("details")).toBeNull();
    const details = coverage.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain("09:00:00");
    expect(details.textContent).toContain("09:55:00");
    expect(details.textContent).toContain("Orbit publication:");
  });
  it("expands one compact row for joining, Academy and every extended booking measure", async () => {
    props.data!.rows[0].academy.lastActivityAt = "2026-11-30T12:00:00Z";
    await render();
    expect(dom.container.querySelectorAll("tbody tr")).toHaveLength(1);
    const details = cell(3)?.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(detailValue("Academy").closest("details")).toBe(details);
    expect(detailValue("Explicit CRM joining date").closest("details")).toBe(
      details
    );
    await React.act(async () => details.querySelector("summary")!.click());
    expect(details.open).toBe(true);
    for (const text of [
      "Trailing 60 days: 4",
      "trailing 90 days: 7",
      "available history: 9",
      "Repeat observations in available history: 8",
      "current 30 days: 2",
      "Prior 30-day known sales",
      "Trailing 60-day known sales",
      "Trailing 90-day known sales",
      "1 assigned",
      "1 in progress",
      "0 waived",
      "Last Academy activity:",
      "Training stage: Training",
    ])
      expect(details.textContent).toContain(text);
  });
  it("retains page 199 safety bound even if a larger total is supplied", async () => {
    props.data!.page = 199;
    props.data!.filteredTotal = 10000;
    await render({ input: { page: 199 } });
    expect(dom.button("Next agents").disabled).toBe(true);
    await dom.click("Next agents");
    expect(props.onInputChange).not.toHaveBeenCalled();
    expect(
      dom.container.querySelector<HTMLInputElement>(
        '[aria-label="Search agents"]'
      )?.maxLength
    ).toBe(100);
  });
  it("renders untrusted identity and raw context as text and ignores raw technical messages", async () => {
    const payload = '<img src=x onerror="alert(1)">';
    Object.assign(props.data!.rows[0], {
      name: payload,
      reason: payload,
      segment: "toString",
    });
    Object.assign(props.data!.rows[0].currentMembership, {
      tier: payload,
      status: payload,
    });
    await render();
    expect(dom.container.querySelector("img,script")).toBeNull();
    expect(cell(0)?.textContent).toContain(payload);
    expect(cell(3)?.textContent).toContain("Unknown observation");
    expect(dom.text()).not.toContain("PRIVATE RAW WARNING");
    expect(dom.container.querySelector("a")?.getAttribute("href")).toBe(
      "/crm/agents?agent=47&tab=relationship"
    );
  });
  it("keeps checkbox additions within the existing 20-choice bound and still permits removal", async () => {
    await render({
      input: {
        page: 0,
        membershipTiers: [
          "core",
          ...Array.from({ length: 19 }, (_, i) => `legacy-${i}`),
        ],
      },
    });
    await openMoreFilters();
    const selected = dom.container.querySelector<HTMLInputElement>(
      'input[value="core"]'
    )!;
    const unselected = dom.container.querySelector<HTMLInputElement>(
      'input[value="business_class"]'
    )!;
    expect(selected.disabled).toBe(false);
    expect(unselected.disabled).toBe(true);
    await React.act(async () => unselected.click());
    expect(props.onInputChange).not.toHaveBeenCalled();
    expect(dom.button("Apply filters").disabled).toBe(true);
    await React.act(async () => selected.click());
    expect(unselected.disabled).toBe(false);
    await React.act(async () => unselected.click());
    await dom.click("Apply filters");
    expect(props.onInputChange).toHaveBeenCalledTimes(1);
    const committed = vi.mocked(props.onInputChange).mock.calls[0][0];
    expect(committed.membershipTiers).toHaveLength(20);
    expect(committed.membershipTiers).not.toContain("core");
    expect(committed.membershipTiers).toContain("business_class");
  });
  it("keeps malformed counts and sales unknown instead of making zero or a numeric assessment", async () => {
    props.data!.rows[0].counts.current30 = NaN;
    props.data!.rows[0].grossSales.current30.knownSum = "<script>1</script>";
    await render();
    expect(cell(1)?.textContent).toContain("Current 30 days: Unknown");
    expect(cell(1)?.textContent).toContain("Comparison unknown");
    expect(cell(1)?.textContent).toContain("known sales: Unavailable");
    expect(dom.container.querySelector("script")).toBeNull();
  });
});
