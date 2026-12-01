import { describe, expect, it } from "vitest";
import {
  buildHqAttention,
  HQ_ATTENTION_KEYS,
  type HqAttentionInput,
} from "../shared/management-hq-attention";
import { emptyHqTargetPlan } from "../shared/management-hq-targets";
import type { HqBusinessOverview } from "../shared/management-hq-business-overview";
import type {
  HqPortalSection,
  HqPortalSectionData,
} from "../shared/management-hq-portal-overview";
import type {
  StaffWorkDomain,
  StaffWorkSummary,
} from "../shared/staff-workload";

const summary = (domain: StaffWorkDomain): StaffWorkSummary => ({
  domain,
  received: 1000,
  completed: 900,
  reprocessed: 100,
  paid: 0,
  rejected: 0,
  touched: 0,
  outstanding: 0,
  waiting: 0,
  unassigned: domain === "flight" ? null : 0,
  urgent: 0,
  overdueFollowUps: 0,
  oldestDays: null,
  medianTurnaroundHours: null,
  turnaroundSampleCount: 0,
});
function input(): HqAttentionInput {
  const portalData: Pick<
    HqPortalSectionData,
    "workload" | "membership" | "academy"
  > = {
    workload: {
      summaries: [
        summary("flight"),
        summary("amendment"),
        summary("reimbursement"),
      ],
      coverage: [],
      historyTrackingReady: false,
      warnings: ["SECRET DATABASE HOST"],
    },
    membership: {
      active: 0,
      paused: 0,
      inNotice: 0,
      cancelled: 0,
      tiers: [],
      activeSubscriptions: 0,
      activeGbpSubscriptions: 0,
      activeGbpSubscriptionMinor: null,
      otherActiveSubscriptions: 0,
      accountsWithPaymentFailures: 0,
    },
    academy: {
      enrolments: {
        total: 0,
        uniqueLearners: 0,
        assigned: 0,
        inProgress: 0,
        completed: 0,
        waived: 0,
      },
      due: { overdue: 0, dueSoon: 0, dueSoonDays: 7 },
      inactivity: {
        inactive7Plus: 0,
        inactive14Plus: 0,
        inactive30Plus: 0,
        noRecordedActivity: 0,
      },
      assessments: {
        awaitingMarking: 0,
        feedbackPending: 0,
        feedbackAcknowledged: 0,
        supportLocks: 0,
      },
    },
  };
  const coverage = {
    knownSum: "100.00",
    eligibleCount: 2,
    coveredCount: 2,
    missingCount: 0,
    estimatedCount: 0,
    actualRecordedCount: 2,
  };
  const data = {
    status: "available",
    updateState: "idle",
    provisionalActiveBookingOwnerCount: 2,
    report: {
      status: "available",
      stale: false,
      filters: { year: 2026, month: null },
      totals: {
        bookingCount: 2,
        grossSales: coverage,
        grossProfit: { ...coverage, knownSum: "10.00" },
        weightedMargin: {
          fraction: "0.1",
          coveredCount: 2,
          coveredGross: "100.00",
          coveredProfit: "10.00",
        },
      },
    },
  } as HqBusinessOverview;
  const plan = emptyHqTargetPlan(2026);
  plan.revision = 1;
  const portal = Object.fromEntries(
    Object.entries(portalData).map(([section, data]) => [
      section,
      {
        data: {
          section,
          status: "available",
          data,
          reason: null,
          asOf: "2026-12-01T12:00:00.000Z",
          period: {
            year: 2026,
            month: null,
            rangeStart: "2026-01-01",
            rangeEnd: "2026-12-02",
            timezone: "Europe/London",
          },
        },
      },
    ])
  );
  return { year: 2026, now: "2026-12-01T12:00:00.000Z", data, plan, portal };
}
function work(i: HqAttentionInput, domain: StaffWorkDomain) {
  return (
    i.portal!.workload!.data!.data as HqPortalSectionData["workload"]
  ).summaries.find(row => row.domain === domain)!;
}
function academy(i: HqAttentionInput) {
  return i.portal!.academy!.data!.data as HqPortalSectionData["academy"];
}
const keys = (i: HqAttentionInput) =>
  buildHqAttention(i).items.map(row => row.key);

describe("pure Management HQ attention model", () => {
  it("does not turn genuine zero counts or period activity into queue alerts", () => {
    expect(buildHqAttention(input())).toEqual({
      items: [],
      notices: [],
      incomplete: false,
    });
  });
  it("uses deterministic fixed risk order, not summary order or magnitude", () => {
    const i = input();
    work(i, "flight").urgent = 1;
    work(i, "amendment").urgent = 100;
    expect(keys(i)).toEqual(["flight-deadline", "amendment-departure"]);
  });
  it("does not infer flight assignment from null", () => {
    expect(JSON.stringify(buildHqAttention(input()))).not.toContain(
      "unassigned flights"
    );
  });
  it("does not duplicate reimbursement urgent and follow-up signals", () => {
    const i = input();
    work(i, "reimbursement").urgent = 4;
    work(i, "reimbursement").overdueFollowUps = 4;
    expect(keys(i)).toEqual(["reimbursement-followup"]);
  });
  it("reports oldest age without inventing an aged item count", () => {
    const i = input();
    Object.assign(work(i, "reimbursement"), { outstanding: 20, oldestDays: 8 });
    const item = buildHqAttention(i).items[0];
    expect(item).toMatchObject({
      key: "reimbursement-aged",
      count: null,
      detail: "Oldest outstanding item: 8 days",
    });
  });
  it("does not flag age below seven elapsed days", () => {
    const i = input();
    Object.assign(work(i, "reimbursement"), { outstanding: 20, oldestDays: 6 });
    expect(keys(i)).toEqual([]);
  });
  it("does not label missing intake age as zero", () => {
    const i = input();
    work(i, "reimbursement").outstanding = 1;
    expect(buildHqAttention(i).notices.join()).toContain(
      "queue age unavailable"
    );
  });
  it("does not use stale oldest age when there is no outstanding queue", () => {
    const i = input();
    work(i, "reimbursement").oldestDays = 99;
    expect(keys(i)).toEqual([]);
  });
  it("uses membership accounts rather than active subscription counts", () => {
    const i = input();
    const m = i.portal!.membership!.data!
      .data as HqPortalSectionData["membership"];
    m.accountsWithPaymentFailures = 2;
    m.activeSubscriptions = 999;
    expect(buildHqAttention(i).items[0]).toMatchObject({
      key: "membership-failure",
      count: 2,
    });
  });
  it("never adds nested Academy inactivity buckets", () => {
    const i = input();
    Object.assign(academy(i).inactivity, {
      inactive7Plus: 7,
      inactive14Plus: 5,
      inactive30Plus: 3,
    });
    expect(buildHqAttention(i).items).toHaveLength(1);
    expect(buildHqAttention(i).items[0].count).toBe(7);
  });
  it("keeps no-recorded-activity separate from seven-day inactivity", () => {
    const i = input();
    Object.assign(academy(i).inactivity, {
      inactive7Plus: 7,
      noRecordedActivity: 2,
    });
    expect(buildHqAttention(i).items.map(row => row.count)).toEqual([7, 2]);
    expect(buildHqAttention(i)).not.toHaveProperty("total");
  });
  it("uses current pending marking count independently of feedback", () => {
    const i = input();
    Object.assign(academy(i).assessments, {
      awaitingMarking: 3,
      feedbackPending: 44,
    });
    expect(buildHqAttention(i).items[0]).toMatchObject({
      key: "academy-marking",
      count: 3,
    });
  });
  it.each(["workload", "membership", "academy"] as const)(
    "isolates %s failure without suppressing healthy sections",
    section => {
      const i = input();
      work(i, "flight").urgent = 2;
      academy(i).assessments.awaitingMarking = 3;
      i.portal![section]!.error = new Error("SECRET SQL");
      const result = buildHqAttention(i);
      expect(result.incomplete).toBe(true);
      expect(result.items.length).toBeGreaterThan(0);
      expect(JSON.stringify(result)).not.toContain("SECRET");
    }
  );
  it("rejects an entire mismatched-period section", () => {
    const i = input();
    work(i, "flight").urgent = 2;
    i.portal!.workload!.data!.period.year = 2025;
    expect(keys(i)).toEqual([]);
    expect(buildHqAttention(i).incomplete).toBe(true);
  });
  it("rejects cross-section payloads", () => {
    const i = input();
    (i.portal as any).workload = i.portal!.membership;
    expect(buildHqAttention(i).notices.join()).toContain(
      "Workload checks unavailable"
    );
  });
  it("withholds cached section data during loading", () => {
    const i = input();
    work(i, "flight").urgent = 2;
    i.portal!.workload!.isLoading = true;
    expect(keys(i)).toEqual([]);
    expect(buildHqAttention(i).notices.join()).toContain("loading");
  });
  it("handles unavailable future workload honestly", () => {
    const i = input();
    (i.portal as any).workload.data = {
      ...i.portal!.workload!.data,
      status: "unavailable",
      reason: "PERIOD_NOT_STARTED",
      data: null,
    };
    expect(buildHqAttention(i).notices.join()).toContain("has not started");
  });
  it("missing sections are unavailable rather than zero or all-clear", () => {
    const i = input();
    i.portal = {};
    expect(buildHqAttention(i).notices).toHaveLength(3);
    expect(buildHqAttention(i).incomplete).toBe(true);
  });
  it("invalid individual count leaves independent queue checks intact", () => {
    const i = input();
    work(i, "flight").urgent = NaN;
    work(i, "amendment").urgent = 1;
    expect(keys(i)).toEqual(["amendment-departure"]);
    expect(buildHqAttention(i).incomplete).toBe(true);
  });
  it("links every flagged queue internally with an allowlisted preset", () => {
    const i = input();
    work(i, "flight").urgent = 1;
    work(i, "amendment").urgent = 1;
    for (const item of buildHqAttention(i).items) {
      expect(item.href).toMatch(/^\/(?!\/)/);
      expect(HQ_ATTENTION_KEYS).toContain(item.key);
    }
  });
  it("compares exact money without float rounding", () => {
    const i = input();
    i.plan!.annual.grossSales = "100.01";
    expect(buildHqAttention(i).items[0]).toMatchObject({
      key: "target-grossSales",
      count: null,
      detail: "£0.01 below annual target",
    });
  });
  it("keeps actual zero distinct from unavailable", () => {
    const i = input();
    i.data!.report!.totals.bookingCount = 0;
    i.plan!.annual.bookingCount = 5;
    expect(buildHqAttention(i).items[0].detail).toBe("5 below annual target");
  });
  it("zero target does not invent a shortfall or divide by zero", () => {
    const i = input();
    i.plan!.annual.grossSales = "0.00";
    expect(keys(i)).toEqual([]);
    expect(buildHqAttention(i).incomplete).toBe(false);
  });
  it.each(["grossSales", "grossProfit"] as const)(
    "does not compare incomplete %s as a complete total",
    metric => {
      const i = input();
      i.plan!.annual[metric] = "1000.00";
      i.data!.report!.totals[metric].missingCount = 1;
      expect(keys(i)).toEqual([]);
      expect(buildHqAttention(i).notices.join()).toContain(
        "complete comparable actuals"
      );
    }
  );
  it("does not compare estimated financial coverage", () => {
    const i = input();
    i.plan!.annual.grossProfit = "1000.00";
    i.data!.report!.totals.grossProfit.estimatedCount = 1;
    expect(keys(i)).toEqual([]);
  });
  it("stale Orbit blocks only target comparisons, not independent queues", () => {
    const i = input();
    i.plan!.annual.bookingCount = 10;
    i.data!.report!.stale = true;
    work(i, "flight").urgent = 3;
    expect(keys(i)).toEqual(["flight-deadline"]);
    expect(buildHqAttention(i).notices.join()).toContain(
      "current verified summary"
    );
  });
  it("unknown source freshness does not masquerade as current target attainment", () => {
    const i = input();
    i.plan!.annual.bookingCount = 10;
    delete i.data!.report!.stale;
    expect(keys(i)).toEqual([]);
    expect(buildHqAttention(i).incomplete).toBe(true);
  });
  it("does not compare a cached wrong-period commercial report", () => {
    const i = input();
    i.plan!.annual.bookingCount = 10;
    i.data!.report!.filters.month = 2;
    expect(keys(i)).toEqual([]);
  });
  it("never treats suggested/unsaved target values as saved goals", () => {
    const i = input();
    i.plan!.revision = null;
    i.plan!.annual.bookingCount = 99;
    expect(keys(i)).toEqual([]);
    expect(buildHqAttention(i).notices.join()).toContain("No saved targets");
  });
  it("does not infer monthly targets from the annual plan", () => {
    const i = input();
    i.month = 11;
    i.plan!.annual.bookingCount = 100;
    i.data!.report!.filters.month = 11;
    i.portal = {};
    expect(keys(i)).toEqual([]);
  });
  it("does not label a future period as an achieved target shortfall", () => {
    const i = input();
    i.now = "2025-12-01T12:00:00Z";
    i.plan!.annual.bookingCount = 10;
    expect(keys(i)).toEqual([]);
    expect(buildHqAttention(i).notices.join()).toContain("has not started");
  });
  it("does not fabricate combined quote-or-booked activity or ABV actuals", () => {
    const i = input();
    i.plan!.annual.activeAgents = 10;
    i.plan!.annual.averageBookingValue = "200.00";
    expect(keys(i)).toEqual([]);
    expect(buildHqAttention(i).notices).toHaveLength(2);
  });
  it("compares complete weighted margin in percentage points only", () => {
    const i = input();
    i.plan!.annual.grossMarginPct = "11.00";
    expect(buildHqAttention(i).items[0].detail).toBe(
      "1.00 percentage points below annual target"
    );
  });
  it("retains provisional owner basis for agent targets", () => {
    const i = input();
    i.plan!.annual.bookingAgents = 5;
    expect(buildHqAttention(i).items[0].basis).toContain(
      "not verified original sellers"
    );
  });
  it("never mutates loaded summaries or target plans", () => {
    const i = input();
    const before = structuredClone(i);
    buildHqAttention(i);
    expect(i).toEqual(before);
  });
  it("rejects invalid period or source timestamps without throwing", () => {
    const i = input();
    i.year = 4000;
    i.portal!.academy!.data!.asOf = "invalid";
    expect(() => buildHqAttention(i)).not.toThrow();
    expect(buildHqAttention(i).incomplete).toBe(true);
  });
});
