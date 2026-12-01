import type { FinancialsIncome } from "./financials-income";
import type {
  StaffWorkCoverage,
  StaffWorkDay,
  StaffWorkStaffRow,
  StaffWorkSummary,
} from "./staff-workload";
import type { StaffCallReportCounts } from "./staff-call-reporting";

export const HQ_PORTAL_SECTIONS = [
  "workload",
  "membership",
  "income",
  "recruitment",
  "academy",
  "calls",
] as const;
export type HqPortalSection = (typeof HQ_PORTAL_SECTIONS)[number];
export interface HqPortalPeriod {
  year: number;
  month: number | null;
  rangeStart: string;
  rangeEnd: string;
  timezone: "Europe/London";
}
export interface HqPortalSectionData {
  workload: {
    summaries: StaffWorkSummary[];
    coverage: StaffWorkCoverage[];
    /** Complete elapsed London calendar; activity is not historical backlog. */
    daily?: StaffWorkDay[];
    /** First 20 rows in the existing report's name order, not a ranking. */
    staff?: StaffWorkStaffRow[];
    /** Exact full report row count before the staff preview is clipped. */
    staffTotal?: number;
    historyTrackingReady: boolean;
    warnings: string[];
  };
  membership: {
    active: number;
    paused: number;
    inNotice: number;
    cancelled: number;
    tiers: Array<{ tier: string; count: number }>;
    activeSubscriptions: number;
    activeGbpSubscriptions: number;
    activeGbpSubscriptionMinor: number | null;
    otherActiveSubscriptions: number;
    accountsWithPaymentFailures: number;
  };
  income: FinancialsIncome;
  recruitment: {
    enquiries: number;
    applicationSubmissions: number;
    recordedWonProspects: number;
    currentPipeline: Array<{ stage: string; count: number }>;
    enquirySources: Array<{ source: string; count: number }>;
  };
  academy: {
    enrolments: {
      total: number;
      uniqueLearners: number;
      assigned: number;
      inProgress: number;
      completed: number;
      waived: number;
    };
    due: { overdue: number; dueSoon: number; dueSoonDays: number };
    inactivity: {
      inactive7Plus: number;
      inactive14Plus: number;
      inactive30Plus: number;
      noRecordedActivity: number;
    };
    assessments: {
      awaitingMarking: number;
      feedbackPending: number;
      feedbackAcknowledged: number;
      supportLocks: number;
    };
  };
  calls: {
    counts: StaffCallReportCounts;
    byReason: Array<StaffCallReportCounts & { reasonKey: string }>;
    warnings: string[];
    basis: "scheduled";
  };
}
export type HqPortalOverviewResult<
  S extends HqPortalSection = HqPortalSection,
> =
  | {
      section: S;
      period: HqPortalPeriod;
      asOf: string;
      status: "available";
      data: HqPortalSectionData[S];
      reason: null;
    }
  | {
      section: S;
      period: HqPortalPeriod;
      asOf: string;
      status: "unavailable";
      data: null;
      reason: "SECTION_UNAVAILABLE" | "PERIOD_NOT_STARTED";
    };
