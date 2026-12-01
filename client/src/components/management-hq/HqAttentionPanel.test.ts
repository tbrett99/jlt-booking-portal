// @vitest-environment happy-dom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HqPortalStates } from "./HqBusinessOverview";
import type { StaffWorkSummary } from "@shared/staff-workload";
import { HqAttentionPanel } from "./HqAttentionPanel";
import { HqDom, testPortal } from "./hq-test-support";

let dom: HqDom;
let portal: HqPortalStates;
function workload() {
  const result = portal.workload!.data!;
  if (result.status !== "available") throw new Error("fixture unavailable");
  return result.data;
}
function summary(domain: StaffWorkSummary["domain"]) {
  return workload().summaries.find(row => row.domain === domain)!;
}
function academy() {
  const result = portal.academy!.data!;
  if (result.status !== "available") throw new Error("fixture unavailable");
  return result.data;
}
function membership() {
  const result = portal.membership!.data!;
  if (result.status !== "available") throw new Error("fixture unavailable");
  return result.data;
}
async function render(extra: { year?: number; month?: number } = {}) {
  await dom.render(React.createElement(HqAttentionPanel, { portal, ...extra }));
}
function card(key: string) {
  return document.querySelector(`[data-attention="${key}"]`);
}
function flagAll() {
  summary("flight").urgent = 3;
  summary("amendment").urgent = 2;
  summary("amendment").unassigned = 4;
  summary("reimbursement").overdueFollowUps = 5;
  summary("reimbursement").urgent = 5;
  summary("reimbursement").unassigned = 6;
  academy().due.overdue = 7;
  academy().assessments.awaitingMarking = 8;
  membership().accountsWithPaymentFailures = 9;
}
beforeEach(() => {
  dom = new HqDom();
  portal = {
    workload: { data: testPortal("workload") },
    academy: { data: testPortal("academy") },
    membership: { data: testPortal("membership") },
  };
  const original = workload().summaries[0];
  workload().summaries = (
    ["amendment", "flight", "reimbursement"] as const
  ).map(domain => ({
    ...original,
    domain,
    urgent: 0,
    overdueFollowUps: 0,
    unassigned: domain === "flight" ? null : 0,
  }));
  academy().due.overdue = 0;
  academy().assessments.awaitingMarking = 0;
  membership().accountsWithPaymentFailures = 0;
});
afterEach(async () => {
  await dom.destroy();
});

describe("Needs attention render", () => {
  it("has a stable named region and no mutation controls", async () => {
    await render();
    expect(
      document.querySelector('section[aria-label="Needs attention"]')
    ).not.toBeNull();
    expect(document.querySelector("button,form,input")).toBeNull();
  });
  it("omits all zero-count cards while retaining explicit scope", async () => {
    await render();
    expect(document.querySelectorAll("[data-attention]")).toHaveLength(0);
    expect(dom.text()).toContain("No flagged items in these checks");
    expect(dom.text()).toContain("Current queues, not selected-period counts");
  });
  it("fixes priority independently of count and service domain order", async () => {
    flagAll();
    workload().summaries.reverse();
    await render();
    expect(
      [...document.querySelectorAll("[data-attention]")].map(node =>
        node.getAttribute("data-attention")
      )
    ).toEqual([
      "flight-deadline",
      "amendment-departure",
      "reimbursement-followup",
      "amendment-unassigned",
      "reimbursement-unassigned",
      "academy-overdue",
      "academy-marking",
      "membership-failure",
    ]);
  });
  it("shows exact per-rule counts with no grand total", async () => {
    flagAll();
    await render();
    expect(card("flight-deadline")?.querySelector("a span")?.textContent).toBe(
      "3"
    );
    expect(
      card("membership-failure")?.querySelector("a span")?.textContent
    ).toBe("9");
    expect(dom.text()).toContain(
      "Categories can overlap; do not add them together"
    );
    expect(dom.text()).not.toContain("44 items");
  });
  it("never duplicates reimbursement urgent and overdue follow-up", async () => {
    summary("reimbursement").urgent = 11;
    summary("reimbursement").overdueFollowUps = 11;
    await render();
    expect(document.querySelectorAll("[data-attention]")).toHaveLength(1);
    expect(card("reimbursement-followup")?.textContent).toContain("11");
    expect(dom.text()).not.toContain("Urgent reimbursements");
  });
  it("does not substitute urgent for a missing overdue follow-up count", async () => {
    summary("reimbursement").urgent = 11;
    (summary("reimbursement") as any).overdueFollowUps = undefined;
    await render();
    expect(card("reimbursement-followup")).toBeNull();
    expect(dom.text()).toContain(
      "Overdue reimbursement follow-ups: count unavailable"
    );
  });
  it("explains London-day amendment and overdue-inclusive flight urgency", async () => {
    flagAll();
    await render();
    expect(card("amendment-departure")?.textContent).toContain(
      "today through the next 7 London calendar days, inclusive"
    );
    expect(card("flight-deadline")?.textContent).toContain(
      "overdue or within 24 hours"
    );
    expect(card("flight-deadline")?.textContent).toContain(
      "either deadline for a combined request"
    );
  });
  it("uses real full-queue destinations without invented filters", async () => {
    flagAll();
    await render();
    const paths = [...document.querySelectorAll("a")].map(a =>
      a.getAttribute("href")
    );
    expect(paths).toEqual([
      "/flights",
      "/amendments",
      "/admin/reimbursements",
      "/amendments",
      "/admin/reimbursements",
      "/admin/academy/actions",
      "/admin/academy/insights",
      "/crm/memberships",
    ]);
    expect(
      [...document.querySelectorAll("a")].every(a =>
        a.textContent?.includes("Open full")
      )
    ).toBe(true);
  });
  it("keeps at most six primary cards and collapses additional categories", async () => {
    flagAll();
    await render();
    expect(
      document.querySelector('ol[aria-label="Prioritised attention checks"]')
        ?.children
    ).toHaveLength(6);
    const details = document.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe(
      "More checks (2 categories)"
    );
    expect(details.querySelectorAll("li")).toHaveLength(2);
  });
  it("retains keyboard-accessible count links", async () => {
    flagAll();
    await render();
    const anchor = card("flight-deadline")!.querySelector("a")!;
    anchor.focus();
    expect(document.activeElement).toBe(anchor);
    expect(anchor.className).toContain("focus-visible:ring-2");
  });
  it("treats flight assignment as unknown even if a payload claims zero", async () => {
    summary("flight").unassigned = 0;
    await render();
    expect(dom.text()).toContain("unassigned flights are unknown, not zero");
    expect(card("flight-unassigned")).toBeNull();
  });
  it.each(["workload", "academy", "membership"] as const)(
    "withholds cached %s values during loading independently",
    async section => {
      flagAll();
      portal[section]!.isLoading = true;
      await render();
      expect(dom.text()).toContain("checks loading");
      if (section === "workload") expect(card("flight-deadline")).toBeNull();
      else
        expect(
          card(section === "academy" ? "academy-marking" : "membership-failure")
        ).toBeNull();
      expect(
        card(
          section === "membership" ? "academy-marking" : "membership-failure"
        )
      ).not.toBeNull();
    }
  );
  it.each(["workload", "academy", "membership"] as const)(
    "withholds cached %s on errors without exposing raw messages",
    async section => {
      flagAll();
      portal[section]!.error = new Error("SECRET SQL PROVIDER TOKEN");
      await render();
      expect(dom.text()).toContain(
        "checks unavailable. Refresh overview to retry"
      );
      expect(dom.text()).not.toContain("SECRET");
      expect(
        card(
          section === "membership" ? "academy-marking" : "membership-failure"
        )
      ).not.toBeNull();
    }
  );
  it("does not issue an all-clear when all sections are missing", async () => {
    portal = {};
    await render();
    expect(dom.text()).toContain(
      "Some checks are unknown; this is not an all-clear"
    );
    expect(dom.text()).not.toContain("No flagged items in these checks.");
  });
  it("distinguishes a future workload period from failure", async () => {
    portal.workload!.data = {
      ...testPortal("workload"),
      status: "unavailable",
      data: null,
      reason: "PERIOD_NOT_STARTED",
    };
    membership().accountsWithPaymentFailures = 4;
    await render();
    expect(dom.text()).toContain("selected period has not started yet");
    expect(card("membership-failure")).not.toBeNull();
    expect(dom.text()).not.toContain("Workload checks unavailable. Refresh");
  });
  it("rejects mismatched available section discriminators", async () => {
    portal.workload = { data: testPortal("membership") as any };
    await render();
    expect(card("flight-deadline")).toBeNull();
    expect(dom.text()).toContain("Workload checks unavailable");
  });
  it("can additionally guard the selected year and month", async () => {
    flagAll();
    await render({ year: 2027 });
    expect(document.querySelectorAll("[data-attention]")).toHaveLength(0);
    expect(dom.text()).toContain("checks unavailable");
    await render({ year: 2026, month: 1 });
    expect(document.querySelectorAll("[data-attention]")).toHaveLength(0);
  });
  it("does not treat missing domain summaries as zero", async () => {
    workload().summaries = [];
    await render();
    expect(dom.text()).toContain("Urgent amendments: count unavailable");
    expect(dom.text()).toContain("Some checks are unknown");
  });
  it.each([null, undefined, -1, NaN, Infinity])(
    "does not display invalid amendment urgency %s as zero",
    async value => {
      (summary("amendment") as any).urgent = value;
      await render();
      expect(card("amendment-departure")).toBeNull();
      expect(dom.text()).toContain("Urgent amendments: count unavailable");
    }
  );
  it("does not expose unrelated financial, booking or provider fields", async () => {
    flagAll();
    portal.income = { error: new Error("PRIVATE INCOME") };
    Object.assign(workload(), {
      clientName: "PRIVATE CLIENT",
      reference: "PRIVATE REF",
      notes: "PRIVATE NOTE",
    });
    await render();
    for (const secret of ["PRIVATE", "SECRET PROVIDER", "Orbit", "£"])
      expect(dom.text()).not.toContain(secret);
  });
});
