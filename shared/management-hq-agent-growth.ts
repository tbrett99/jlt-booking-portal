import { z } from "zod";

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(value => {
    const time = Date.parse(`${value}T00:00:00Z`);
    return (
      Number.isFinite(time) &&
      new Date(time).toISOString().slice(0, 10) === value
    );
  }, "A real calendar date is required");
const choices = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[^\u0000-\u001f\u007f]+$/)
  )
  .max(20);
export const hqAgentGrowthSegments = [
  "booking_regularly",
  "growing",
  "slowing",
  "first_booking",
  "repeat_booking",
  "no_observed_bookings",
  "review_link",
] as const;
export type HqAgentGrowthSegment = (typeof hqAgentGrowthSegments)[number];
export const hqAgentGrowthInput = z
  .object({
    page: z.number().int().min(0).max(199).default(0),
    search: z
      .string()
      .trim()
      .max(100)
      .regex(/^[^\u0000-\u001f\u007f]*$/)
      .optional(),
    membershipTiers: choices.optional(),
    membershipStatuses: choices.optional(),
    joinedFrom: day.optional(),
    joinedTo: day.optional(),
    segment: z.enum(hqAgentGrowthSegments).optional(),
  })
  .strict()
  .refine(
    value =>
      !value.joinedFrom ||
      !value.joinedTo ||
      value.joinedFrom <= value.joinedTo,
    "Joined date range is reversed"
  )
  .optional()
  .transform(value => value ?? { page: 0 });
export type HqAgentGrowthInput = z.input<typeof hqAgentGrowthInput>;
export type HqAgentGrowthFilters = z.output<typeof hqAgentGrowthInput>;
export interface HqAgentGrowthMoney {
  knownSum: string | null;
  eligibleCount: number;
  coveredCount: number;
  missingCount: number;
}
export interface HqAgentGrowthAcademy {
  enrollmentCount: number;
  assignedCount: number;
  inProgressCount: number;
  completedCount: number;
  waivedCount: number;
  trackedLessonCount: number;
  completedLessonCount: number;
  lastActivityAt: string | null;
}
export interface HqAgentGrowthRow {
  userId: number;
  name: string;
  uniqueAgentId: string | null;
  currentMembership: {
    tier: string | null;
    status: string | null;
    portalStatus: string | null;
    isActive: boolean;
    trainingStage: string | null;
    statusFilterBasis?:
      | "crm_status"
      | "portal_status_fallback"
      | "legacy_active_fallback";
  };
  joinedDate: string | null;
  joinedDateBasis: "crm_date_joined" | "unknown";
  academy: HqAgentGrowthAcademy;
  counts: {
    current30: number;
    previous30: number;
    trailing60: number;
    trailing90: number;
    availableHistory: number;
    repeatInAvailableHistory: number;
    repeatCurrent30: number;
  };
  grossSales: {
    current30: HqAgentGrowthMoney;
    previous30: HqAgentGrowthMoney;
    trailing60: HqAgentGrowthMoney;
    trailing90: HqAgentGrowthMoney;
  };
  firstBookingDate: string | null;
  lastBookingDate: string | null;
  segment: HqAgentGrowthSegment;
  trend: "growing" | "slowing" | "steady" | "no_recent_observation";
  flags: (
    | "provisional_current_owner"
    | "ownership_link_coverage_incomplete"
    | "unknown_join_date"
    | "current_context_only"
  )[];
  priorityKind: "sales" | "mapping_review" | "observation_only";
  reason: string;
  crmHref: string;
}
export interface HqAgentGrowthMapping {
  eligibleBookingCount: number;
  linkedBookingCount: number;
  unresolvedBookingCount: number;
  resolvedOwnerCount: number;
  ownerLookupCount: number;
  ownershipLinkCoverage: "incomplete";
  reviewKind: "mapping_review";
}
export interface HqAgentGrowth {
  source: {
    generationId: number;
    stateVersion: number;
    publishedAt: string;
    sourceObservationWindow: { from: string; to: string };
    sourceAgeSeconds: number;
    freshnessTargetSeconds: number;
    stale: boolean;
    freshnessBasis: "saved_publication_metadata_not_a_live_source_check";
  };
  currentContextAsOf: string;
  windows: {
    timezone: "Europe/London";
    asOf: string;
    endDate: string;
    current30From: string;
    previous30From: string;
    previous30To: string;
    trailing60From: string;
    trailing90From: string;
  };
  mapping: HqAgentGrowthMapping;
  limitations: string[];
  filters: HqAgentGrowthFilters;
  filteredTotal: number;
  page: number;
  pageSize: 25;
  segmentCounts: Record<HqAgentGrowthSegment, number>;
  rows: HqAgentGrowthRow[];
}
