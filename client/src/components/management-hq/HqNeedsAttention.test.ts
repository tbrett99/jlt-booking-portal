// @vitest-environment happy-dom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HqNeedsAttention,
  type HqNeedsAttentionProps,
} from "./HqNeedsAttention";
import type { HqAttentionInput } from "@shared/management-hq-attention";
import { HqDom, testPortal, testOverview, testPlan } from "./hq-test-support";

let dom: HqDom;
let input: HqAttentionInput;
let retry: ReturnType<typeof vi.fn>;
function work() {
  return (input.portal!.workload!.data! as any).data;
}
function summary(domain: string) {
  return work().summaries.find((row: any) => row.domain === domain);
}
function academy() {
  return (input.portal!.academy!.data! as any).data;
}
function membership() {
  return (input.portal!.membership!.data! as any).data;
}
function card(key: string) {
  return dom.container.querySelector(`[data-attention="${key}"]`);
}
async function render(extra: Partial<HqNeedsAttentionProps> = {}) {
  await dom.render(
    React.createElement(HqNeedsAttention, { input, onRetry: retry, ...extra })
  );
}
function flagAll() {
  summary("flight").urgent = 3;
  summary("amendment").urgent = 2;
  summary("amendment").unassigned = 4;
  summary("reimbursement").overdueFollowUps = 5;
  summary("reimbursement").unassigned = 6;
  summary("reimbursement").outstanding = 7;
  summary("reimbursement").oldestDays = 9;
  membership().accountsWithPaymentFailures = 8;
  academy().due.overdue = 9;
  academy().assessments.awaitingMarking = 10;
  academy().inactivity.inactive7Plus = 11;
  academy().inactivity.noRecordedActivity = 12;
}
beforeEach(() => {
  dom = new HqDom();
  retry = vi.fn();
  const data = testOverview();
  data.report!.stale = false;
  const plan = testPlan();
  plan.revision = 1;
  input = {
    year: 2026,
    now: "2026-12-01T10:00:00Z",
    data,
    plan,
    portal: {
      workload: { data: testPortal("workload") },
      membership: { data: testPortal("membership") },
      academy: { data: testPortal("academy") },
    },
  };
  work().summaries = ["amendment", "flight", "reimbursement"].map(domain => ({
    ...work().summaries[0],
    domain,
    urgent: 0,
    unassigned: domain === "flight" ? null : 0,
    overdueFollowUps: 0,
    outstanding: 0,
    oldestDays: 0,
  }));
  academy().due.overdue = 0;
  academy().assessments.awaitingMarking = 0;
  academy().inactivity.inactive7Plus = 0;
  academy().inactivity.noRecordedActivity = 0;
  membership().accountsWithPaymentFailures = 0;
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Needs Attention actual React DOM", () => {
  it("retains every queue category behind More checks and opens the native disclosure", async () => {
    flagAll();
    await render();
    expect(dom.container.querySelectorAll("[data-attention]")).toHaveLength(11);
    const shortlist = dom.container.querySelector(
      'ol[aria-label="Current risk shortlist"]'
    )!;
    expect(shortlist.children).toHaveLength(3);
    expect(shortlist.querySelector("details")!.open).toBe(false);
    const more = dom.container.querySelector<HTMLDetailsElement>(
      "details[data-attention-more]"
    )!;
    expect(more.open).toBe(false);
    expect(more.querySelectorAll("[data-attention]")).toHaveLength(8);
    await React.act(async () => more.querySelector("summary")!.click());
    expect(more.open).toBe(true);
    expect(card("academy-no-activity")).not.toBeNull();
    expect(dom.text()).toContain("not a calculated priority score");
  });
  it("keeps consequential missing checks visible ahead of the shortlist with explanation on demand", async () => {
    flagAll();
    input.portal!.workload!.error = new Error("PRIVATE");
    await render();
    const availability = dom.container.querySelector(
      '[aria-label="Attention check availability"]'
    )!;
    expect(availability.closest("details")).toBeNull();
    expect(availability.querySelector("p")!.textContent).toContain(
      "Affected: Workload"
    );
    expect(availability.querySelector("p")!.textContent).toContain(
      "not an all-clear"
    );
    const detail = availability.querySelector("details")!;
    expect(detail.open).toBe(false);
    expect(detail.textContent).toContain("Workload checks unavailable");
    expect(dom.text()).not.toContain("PRIVATE");
    expect(card("membership-failure")).not.toBeNull();
  });
  it("has one named compact section and no giant warning banner", async () => {
    await render();
    expect(
      dom.container.querySelectorAll('section[aria-label="Needs attention"]')
    ).toHaveLength(1);
    expect(dom.container.querySelector("h2")?.textContent).toBe(
      "Needs attention"
    );
    expect(dom.container.querySelector('[role="alert"]')).toBeNull();
  });
  it("states scope and overlapping categories without a total", async () => {
    flagAll();
    await render();
    expect(dom.text()).toContain(
      "Categories can overlap; do not add them together"
    );
    expect(dom.text()).toContain(
      "current snapshots, not selected-period activity"
    );
    expect(dom.text()).not.toContain("80 items");
  });
  it("renders accessible no-flags state only when checks are known", async () => {
    await render();
    expect(dom.text()).toContain("No flagged items in these checks");
    expect(dom.container.querySelectorAll("[data-attention]")).toHaveLength(0);
  });
  it("does not claim all clear when all sources are missing", async () => {
    input.portal = {};
    input.plan = null;
    await render();
    expect(dom.text()).toContain(
      "Some checks are unknown; this is not an all-clear"
    );
    expect(dom.text()).not.toContain("No flagged items in these checks.");
  });
  it.each(["workload", "membership", "academy"] as const)(
    "keeps independent checks while %s is loading",
    async name => {
      flagAll();
      input.portal![name]!.isLoading = true;
      await render();
      expect(dom.text()).toContain("checks loading");
      expect(
        card(name === "membership" ? "academy-marking" : "membership-failure")
      ).not.toBeNull();
      if (name === "workload") expect(card("flight-deadline")).toBeNull();
    }
  );
  it.each(["workload", "membership", "academy"] as const)(
    "hides cached %s values on failure, not zero or a secret",
    async name => {
      flagAll();
      input.portal![name]!.error = new Error("PRIVATE SQL TOKEN");
      await render();
      expect(dom.text()).not.toContain("PRIVATE");
      expect(dom.text()).toContain("checks unavailable");
      expect(
        card(name === "membership" ? "academy-marking" : "membership-failure")
      ).not.toBeNull();
    }
  );
  it("rejects wrong period without substituting zero", async () => {
    flagAll();
    input.year = 2027;
    await render();
    expect(dom.container.querySelectorAll("[data-attention]")).toHaveLength(0);
    expect(dom.text()).toContain("checks unavailable");
  });
  it("rejects an available payload carrying the wrong section", async () => {
    flagAll();
    input.portal!.workload!.data = testPortal("academy") as any;
    await render();
    expect(card("flight-deadline")).toBeNull();
    expect(card("membership-failure")).not.toBeNull();
  });
  it("retains deterministic priorities independent of queue magnitude or input order", async () => {
    flagAll();
    work().summaries.reverse();
    await render();
    expect(
      [...dom.container.querySelectorAll("[data-attention]")]
        .slice(0, 3)
        .map(node => node.getAttribute("data-attention"))
    ).toEqual([
      "flight-deadline",
      "amendment-departure",
      "reimbursement-followup",
    ]);
  });
  it("caps primary cards at three and collapses later categories", async () => {
    flagAll();
    await render();
    expect(
      dom.container.querySelector('ol[aria-label="Current risk shortlist"]')
        ?.children
    ).toHaveLength(3);
    const details = dom.container.querySelector(
      "details[data-attention-more]"
    ) as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe(
      "More checks (8 categories)"
    );
  });
  it("links exact supported urgency filters", async () => {
    flagAll();
    await render();
    expect(
      card("flight-deadline")?.querySelector("a")?.getAttribute("href")
    ).toBe("/flights?attention=urgent");
    expect(
      card("amendment-departure")?.querySelector("a")?.getAttribute("href")
    ).toBe("/amendments?attention=urgent");
    expect(
      card("reimbursement-followup")?.querySelector("a")?.getAttribute("href")
    ).toBe("/admin/reimbursements?attention=followup");
  });
  it("links precise payment, Academy marking and inactive destinations", async () => {
    flagAll();
    await render();
    expect(
      card("membership-failure")?.querySelector("a")?.getAttribute("href")
    ).toBe("/crm/memberships?attention=payment-failures");
    expect(
      card("academy-marking")?.querySelector("a")?.getAttribute("href")
    ).toBe("/admin/academy/insights?attention=marking");
    expect(
      card("academy-inactive")?.querySelector("a")?.getAttribute("href")
    ).toBe("/admin/academy/insights?attention=inactive");
    expect(card("membership-failure")?.textContent).toContain(
      "Review payment issues"
    );
    expect(card("membership-failure")?.textContent).toContain(
      "wider account review"
    );
    expect(card("academy-marking")?.textContent).toContain(
      "Open wider assessment review"
    );
    expect(card("academy-inactive")?.textContent).toContain(
      "Open wider learner review"
    );
    expect(card("academy-no-activity")?.textContent).toContain(
      "Open wider learner review"
    );
  });
  it("shows aged queue as an age, not a fabricated aged-item count", async () => {
    summary("reimbursement").outstanding = 4;
    summary("reimbursement").oldestDays = 12;
    await render();
    expect(card("reimbursement-aged")?.textContent).toContain(
      "Oldest outstanding item: 12 days"
    );
    expect(card("reimbursement-aged")?.textContent).toContain(
      "number of aged items is not supplied"
    );
  });
  it("does not add nested inactivity buckets or duplicate reimbursement urgency", async () => {
    academy().inactivity.inactive7Plus = 7;
    academy().inactivity.inactive14Plus = 6;
    academy().inactivity.inactive30Plus = 4;
    summary("reimbursement").urgent = 9;
    summary("reimbursement").overdueFollowUps = 9;
    await render();
    expect(card("academy-inactive")?.querySelector("a span")?.textContent).toBe(
      "7"
    );
    expect(
      [...dom.container.querySelectorAll("[data-attention]")].filter(node =>
        node.getAttribute("data-attention")!.includes("reimbursement")
      )
    ).toHaveLength(1);
  });
  it("keeps no-activity learning separate from known inactivity", async () => {
    academy().inactivity.inactive7Plus = 7;
    academy().inactivity.noRecordedActivity = 5;
    await render();
    expect(card("academy-inactive")?.querySelector("a span")?.textContent).toBe(
      "7"
    );
    expect(
      card("academy-no-activity")?.querySelector("a span")?.textContent
    ).toBe("5");
  });
  it("never infers unassigned flights from unsupported assignment", async () => {
    summary("flight").unassigned = 0;
    await render();
    expect(card("flight-unassigned")).toBeNull();
    expect(dom.text()).toContain("unassigned flights are unknown, not zero");
  });
  it.each([undefined, null, -1, NaN, Infinity])(
    "treats invalid urgency %s as unknown, not zero",
    async value => {
      summary("flight").urgent = value;
      await render();
      expect(card("flight-deadline")).toBeNull();
      expect(dom.text()).toContain("count unavailable");
      expect(dom.text()).toContain("not an all-clear");
    }
  );
  it("keeps whole-calendar sales gaps out of current-risk attention", async () => {
    input.plan!.annual.grossSales = "1200.00";
    await render();
    expect(card("target-grossSales")).toBeNull();
    expect(dom.text()).not.toContain("below annual target");
    expect(dom.text()).toContain("No flagged items in these checks");
  });
  it("withholds sales shortfall for incomplete money without suppressing queue checks", async () => {
    input.plan!.annual.grossSales = "1200.00";
    input.data!.report!.totals.grossSales.missingCount = 1;
    membership().accountsWithPaymentFailures = 3;
    await render();
    expect(card("target-grossSales")).toBeNull();
    expect(card("membership-failure")).not.toBeNull();
    expect(dom.text()).not.toContain("target comparison");
  });
  it("withholds target comparisons for stale source and retains portal checks", async () => {
    input.plan!.annual.bookingCount = 10;
    input.data!.report!.stale = true;
    academy().due.overdue = 3;
    await render();
    expect(card("target-bookingCount")).toBeNull();
    expect(card("academy-overdue")).not.toBeNull();
    expect(dom.text()).not.toContain("target comparison");
  });
  it("does not substitute suggested or absent targets", async () => {
    input.plan!.revision = null;
    await render();
    expect(dom.text()).toContain("No flagged items in these checks");
    expect(
      [...dom.container.querySelectorAll("[data-attention]")].some(node =>
        node.getAttribute("data-attention")!.startsWith("target-")
      )
    ).toBe(false);
  });
  it("leaves provisional owner target differences in commercial performance", async () => {
    input.plan!.annual.bookingAgents = 10;
    await render();
    expect(card("target-bookingAgents")).toBeNull();
    expect(dom.text()).toContain("No flagged items in these checks");
  });
  it("does not duplicate quote or ABV target comparisons in queue checks", async () => {
    input.plan!.annual.activeAgents = 10;
    input.plan!.annual.averageBookingValue = "1000.00";
    await render();
    expect(card("target-activeAgents")).toBeNull();
    expect(card("target-averageBookingValue")).toBeNull();
    expect(dom.text()).not.toContain("target comparison");
  });
  it("does not expose provider warnings, personal details or injected hrefs", async () => {
    flagAll();
    Object.assign(work(), {
      href: "javascript:alert(1)",
      notes: "PRIVATE NOTE",
      warnings: ["PRIVATE RAW"],
    });
    await render();
    expect(dom.text()).not.toContain("PRIVATE");
    for (const a of dom.container.querySelectorAll("a"))
      expect(a.getAttribute("href")).toMatch(/^\/(?!\/)/);
  });
  it("retains keyboard-focusable review links and a native disclosure", async () => {
    flagAll();
    await render();
    const a = card("flight-deadline")!.querySelector("a")!;
    a.focus();
    expect(document.activeElement).toBe(a);
    expect(a.className).toContain("focus-visible:ring-2");
    expect(dom.container.querySelector("details > summary")).not.toBeNull();
  });
  it("refreshes only on an explicit button click, never mount or elapsed time", async () => {
    await render();
    await render();
    window.dispatchEvent(new Event("focus"));
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(86400000);
    vi.useRealTimers();
    expect(retry).not.toHaveBeenCalled();
    await dom.click("Refresh attention checks");
    expect(retry).toHaveBeenCalledTimes(1);
  });
  it("disables repeated refresh when parent marks the read busy", async () => {
    await render({ isRefreshing: true });
    expect(dom.button("Refreshing attention checks…").disabled).toBe(true);
    await dom.click("Refreshing attention checks…");
    expect(retry).not.toHaveBeenCalled();
  });
});
