import type { HqMembershipGrowth } from "./management-hq-membership-growth";

/** Portal evidence only: current persons are not paying accounts or historical member stocks. */
export interface HqPortalPeopleInput {
  year: number;
  month?: number;
  mode?: "month" | "week";
}
export type HqPeopleSection<T> =
  | { status: "available"; data: T; reason: null }
  | {
      status: "unavailable";
      data: null;
      reason: "SOURCE_UNAVAILABLE" | "ROW_LIMIT" | "PERIOD_NOT_STARTED";
    };
export interface HqPeopleList<T> {
  rows: T[];
  total: number;
  limit: 20;
  truncated: boolean;
}
export interface HqPeoplePerson {
  userId: number;
  uniqueAgentId: string | null;
  name: string;
  tier: string | null;
  tierSource: "crm" | "team" | "unknown";
  /** Existing CRM route, keyed by Portal user ID, not an Orbit owner. */
  href: string;
}
export interface HqPeopleMembership {
  basis: "current_crm_persons";
  totalPersons: number;
  statuses: Array<{ status: string; count: number }>;
  /** Active, paused and in-notice persons; includes exempt Duo/Trio secondaries. */
  tiers: Array<{ tier: string; count: number }>;
  linkedGroups: number;
  ungroupedPersons: number;
  missingLinkedGroups: number;
  groupsByTier: Array<{ tier: string; count: number }>;
  warnings: string[];
}
export interface HqPeopleMovements {
  basis: "recorded_dates_not_retention";
  /** Distinct persons with a valid explicit CRM dateJoined in the selected range. */
  joinedPersons: number;
  missingOrInvalidJoinDate: number;
  /** Separate event throughput, dated by immutable event createdAt, not effective departure. */
  noticeEvents: number;
  noticePersons: number;
  cancellationEvents: number;
  cancellationPersons: number;
  comparison: null;
  warnings: string[];
}
export interface HqPeopleNewMember extends HqPeoplePerson {
  dateJoined: string;
  currentStatus: string;
}
export interface HqPeopleLearningPriority extends HqPeoplePerson {
  lastActivityAt: string | null;
  /** Days since last recorded learning activity; if none, days since earliest open enrolment. */
  inactiveDays: number;
  openEnrolments: number;
  completedLessons: number;
  latestCompletedLesson: {
    id: number;
    title: string;
    completedAt: string;
  } | null;
  latestCompletedCourse: {
    id: number;
    title: string;
    completedAt: string;
  } | null;
  completionEvidence: "recorded_may_include_migration_or_staff_credit";
}
export interface HqPeopleLearning {
  basis: "current_recorded_learning";
  enrolments: {
    total: number;
    uniqueLearners: number;
    assigned: number;
    inProgress: number;
    completed: number;
    waived: number;
  };
  progress: { records: number; completedLessons: number };
  assessments: {
    attempts: number;
    awaitingMarkingAttempts: number;
    feedbackPendingAttempts: number;
  };
  stalledLearners: HqPeopleList<HqPeopleLearningPriority>;
  stallDays: 14;
  warnings: string[];
}
export interface HqPortalPeopleResult {
  asOf: string;
  period: {
    year: number;
    month: number | null;
    mode: "month" | "week";
    rangeStart: string;
    rangeEnd: string;
    timezone: "Europe/London";
    /** Exclusive timestamp cutoff for timestamp events; date-only joins include the current London date. */
    cutoffAt: string;
    partial: boolean;
  };
  membership: HqPeopleSection<HqPeopleMembership>;
  movements: HqPeopleSection<HqPeopleMovements>;
  /** Selected-range date-recorded joins, current identity/tier/status. Latest join first. */
  newMembers: HqPeopleSection<HqPeopleList<HqPeopleNewMember>>;
  learning: HqPeopleSection<HqPeopleLearning>;
  /** Optional pure directory analysis, never a certified historical stock or retention measure. */
  growth?: HqPeopleSection<HqMembershipGrowth>;
}
