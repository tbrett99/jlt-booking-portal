import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { emptyHqTargetPlan } from "@shared/management-hq-targets";
import type { HqBusinessOverview } from "@shared/management-hq-business-overview";
import type {
  HqMoneyCoverage,
  HqReportTotals,
} from "@shared/management-hq-report";
import type {
  HqPortalOverviewResult,
  HqPortalSection,
  HqPortalSectionData,
} from "@shared/management-hq-portal-overview";
(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
export const testActor = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
export function testCoverage(
  sum: string | null = "1000.00",
  overrides: Partial<HqMoneyCoverage> = {}
): HqMoneyCoverage {
  return {
    knownSum: sum,
    coveredCount: 2,
    eligibleCount: 2,
    missingCount: 0,
    actualRecordedCount: 2,
    estimatedCount: 0,
    ...overrides,
  };
}
export function testTotals(): HqReportTotals {
  return {
    bookingCount: 2,
    passengerCount: 4,
    unknownPassengerCount: 0,
    grossSales: testCoverage(),
    grossProfit: testCoverage("100.00"),
    weightedMargin: {
      fraction: "0.1",
      coveredCount: 2,
      coveredGross: "1000.00",
      coveredProfit: "100.00",
    },
    ...Object.fromEntries(
      [
        "supplierNetCost",
        "knownSupplierNetSubtotal",
        "applicableVat",
        "ptsFees",
        "actualCardFees",
        "estimatedCardFees",
        "baselineAgentCommission",
        "baselineJltRetainedCommission",
        "completeAgentCommission",
        "completeJltRetainedCommission",
        "settledJltIncome",
      ].map(key => [key, testCoverage(null)])
    ),
  } as HqReportTotals;
}
export function testOverview(
  year = 2026,
  month: number | null = null
): HqBusinessOverview {
  const totals = testTotals();
  return {
    status: "available",
    summaryBuiltAt: "2026-11-28T18:00:00.000Z",
    sourceVersion: 1,
    cache: "saved",
    reason: null,
    provisionalCurrentOwnerParticipationCount: 8,
    provisionalActiveBookingOwnerCount: 3,
    report: {
      status: "available",
      unavailableReason: null,
      liveReady: false,
      scopeId: "company",
      watermark: "",
      snapshotId: "1",
      filters: { year, month },
      currency: "GBP",
      totals,
      cohorts: {
        pendingCount: 4,
        cancelledCount: 1,
        exceptionCount: 2,
        undatedCount: 2,
        unmatchedBusinessCount: 1,
        unattributedCount: 3,
        excludedDemoCount: 0,
        tombstoneCount: 0,
        unsupportedCurrencyCount: 0,
      },
      monthly: [
        {
          month: 1,
          totals,
          pendingCount: 1,
          cancelledCount: 0,
          exceptionCount: 0,
        },
      ],
      agents: [],
      bookings: [],
      undatedExceptions: [],
      exportComplete: true,
      detailMode: "summary",
      limitations: [],
    },
  };
}
export const testPortalData: HqPortalSectionData = {
  workload: {
    summaries: [
      {
        domain: "amendment",
        received: 7,
        completed: 5,
        reprocessed: 0,
        paid: 0,
        rejected: 0,
        touched: 5,
        outstanding: 9,
        waiting: 3,
        unassigned: null,
        urgent: 2,
        overdueFollowUps: 1,
        oldestDays: 8,
        medianTurnaroundHours: null,
        turnaroundSampleCount: 0,
      },
    ],
    coverage: [],
    historyTrackingReady: false,
    warnings: ["SECRET PROVIDER ERROR"],
  },
  membership: {
    active: 123,
    paused: 4,
    inNotice: 2,
    cancelled: 7,
    tiers: [],
    activeSubscriptions: 110,
    activeGbpSubscriptions: 100,
    activeGbpSubscriptionMinor: 900000,
    otherActiveSubscriptions: 10,
    accountsWithPaymentFailures: 5,
  },
  income: {
    available: true,
    reason: null,
    gcGrossMinor: 12000,
    gcVatMinor: 2000,
    gcExVatMinor: 10000,
    commissionMinor: 1500,
    grossIncomeMinor: 13500,
    incomeAfterVatMinor: 11500,
    paymentCount: 2,
  },
  recruitment: {
    enquiries: 10,
    applicationSubmissions: 6,
    recordedWonProspects: 2,
    currentPipeline: [{ stage: "qualified", count: 4 }],
    enquirySources: [],
  },
  academy: {
    enrolments: {
      total: 40,
      uniqueLearners: 22,
      assigned: 5,
      inProgress: 25,
      completed: 8,
      waived: 2,
    },
    due: { overdue: 3, dueSoon: 4, dueSoonDays: 7 },
    inactivity: {
      inactive7Plus: 7,
      inactive14Plus: 6,
      inactive30Plus: 2,
      noRecordedActivity: 1,
    },
    assessments: {
      awaitingMarking: 5,
      feedbackPending: 2,
      feedbackAcknowledged: 1,
      supportLocks: 2,
    },
  },
  calls: {
    counts: {
      sessions: 20,
      bookedSessions: 18,
      cancelledSessions: 2,
      pendingSessions: 1,
      recoverySessions: 2,
      sessionsWithAttendance: 8,
      rescheduledSessions: 1,
      participantInvitations: 40,
      bookedParticipants: 30,
      cancelledParticipants: 2,
      attended: 12,
      noShow: 3,
      excused: 1,
      notHeld: 1,
      awaitingOutcome: 8,
      attendanceDenominator: 15,
      attendanceRate: 80,
    },
    byReason: [],
    warnings: ["SECRET CALL RAW"],
    basis: "scheduled",
  },
};
export function testPortal<S extends HqPortalSection>(
  section: S,
  year = 2026,
  month: number | null = null
): HqPortalOverviewResult<S> {
  return {
    section,
    period: {
      year,
      month,
      rangeStart: `${year}-01-01`,
      rangeEnd: `${year + 1}-01-01`,
      timezone: "Europe/London",
    },
    asOf: "2026-11-28T18:00:00.000Z",
    status: "available",
    reason: null,
    data: structuredClone(testPortalData[section]),
  };
}
export function testPlan(year = 2026) {
  return emptyHqTargetPlan(year);
}
export class HqDom {
  container = document.createElement("div");
  root: Root;
  constructor() {
    document.body.append(this.container);
    this.root = createRoot(this.container);
  }
  async render(element: React.ReactNode) {
    await act(async () => {
      this.root.render(element);
      await Promise.resolve();
    });
  }
  async destroy() {
    await act(async () => this.root.unmount());
    this.container.remove();
  }
  text() {
    return document.body.textContent ?? "";
  }
  button(label: string) {
    const button = Array.from(document.querySelectorAll("button")).find(
      node => node.textContent?.trim() === label
    );
    if (!button) throw new Error(`Missing button ${label}`);
    return button as HTMLButtonElement;
  }
  async click(label: string) {
    await act(async () => {
      this.button(label).click();
      await Promise.resolve();
    });
  }
  async field(label: string, value: string) {
    const node = document.querySelector(`[aria-label="${label}"]`) as
      | HTMLInputElement
      | HTMLTextAreaElement
      | HTMLSelectElement;
    if (!node) throw new Error(`Missing field ${label}`);
    await act(async () => {
      const proto =
        node instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : node instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value);
      node.dispatchEvent(
        new Event(node instanceof HTMLSelectElement ? "change" : "input", {
          bubbles: true,
        })
      );
      await Promise.resolve();
    });
  }
}
