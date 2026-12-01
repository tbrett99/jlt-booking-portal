import type { HqBusinessOverview } from "./management-hq-business-overview";
import type {
  HqPortalOverviewResult,
  HqPortalSection,
} from "./management-hq-portal-overview";
import type { HqTargetPlan } from "./management-hq-targets";

export const HQ_ATTENTION_KEYS = [
  "flight-deadline",
  "amendment-departure",
  "reimbursement-followup",
  "reimbursement-aged",
  "amendment-unassigned",
  "reimbursement-unassigned",
  "membership-failure",
  "academy-overdue",
  "academy-marking",
  "academy-inactive",
  "academy-no-activity",
] as const;
export type HqAttentionKey = (typeof HQ_ATTENTION_KEYS)[number];
export interface HqAttentionItem {
  key: HqAttentionKey;
  severity: "high" | "medium" | "low";
  title: string;
  /** Null for an oldest-age observation, never a fabricated queue count. */
  count: number | null;
  detail: string;
  basis: string;
  href: string;
}
export type HqAttentionPortalStates = {
  [S in HqPortalSection]?: {
    data?: HqPortalOverviewResult<S> | null;
    isLoading?: boolean;
    error?: unknown;
  };
};
export interface HqAttentionInput {
  year: number;
  month?: number;
  /** Retained caller context; queue recency comes from each returned snapshot, not period arithmetic. */
  now: Date | string;
  data?: HqBusinessOverview | null;
  isLoading?: boolean;
  error?: unknown;
  plan?: HqTargetPlan | null;
  targetsLoading?: boolean;
  targetsError?: unknown;
  portal?: HqAttentionPortalStates;
}
export interface HqAttentionModel {
  items: HqAttentionItem[];
  notices: string[];
  incomplete: boolean;
}
const validCount = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const number = (v: number) => v.toLocaleString("en-GB");

/** Uses only already loaded summaries. Current queues are never inferred from period activity.
 * Categories overlap; deliberately no total is returned. No target or commercial-source state can turn a queue check into a risk. */
export function buildHqAttention(input: HqAttentionInput): HqAttentionModel {
  const items: HqAttentionItem[] = [],
    notices: string[] = [];
  const notice = (message: string) => {
    if (!notices.includes(message)) notices.push(message);
  };
  const periodValid =
    Number.isInteger(input.year) &&
    input.year >= 2000 &&
    input.year <= 2100 &&
    (input.month === undefined ||
      (Number.isInteger(input.month) && input.month >= 1 && input.month <= 12));
  function section<S extends "workload" | "membership" | "academy">(name: S) {
    const state = input.portal?.[name];
    const label =
      name === "academy"
        ? "Academy"
        : name === "membership"
          ? "Membership"
          : "Workload";
    if (state?.isLoading) {
      notice(`${label} checks loading…`);
      return null;
    }
    const result = state?.data;
    if (
      !periodValid ||
      state?.error ||
      !result ||
      result.section !== name ||
      result.period.year !== input.year ||
      result.period.month !== (input.month ?? null) ||
      result.status !== "available" ||
      !Number.isFinite(Date.parse(result.asOf))
    ) {
      notice(
        name === "workload" &&
          !state?.error &&
          result?.status === "unavailable" &&
          result.reason === "PERIOD_NOT_STARTED"
          ? "Workload checks unavailable: the selected period has not started yet."
          : `${label} checks unavailable. Refresh overview to retry.`
      );
      return null;
    }
    return result.data;
  }
  function add(
    key: HqAttentionKey,
    severity: HqAttentionItem["severity"],
    title: string,
    value: unknown,
    basis: string,
    href: string
  ) {
    if (!validCount(value))
      notice(`${title}: count unavailable. Refresh overview to retry.`);
    else if (value > 0)
      items.push({
        key,
        severity,
        title,
        count: value,
        detail: `${number(value)} ${value === 1 ? "item" : "items"}`,
        basis,
        href,
      });
  }
  const workload = section("workload"),
    membership = section("membership"),
    academy = section("academy");
  if (workload) {
    const flight = workload.summaries.find(row => row.domain === "flight");
    const amendment = workload.summaries.find(
      row => row.domain === "amendment"
    );
    const reimbursement = workload.summaries.find(
      row => row.domain === "reimbursement"
    );
    add(
      "flight-deadline",
      "high",
      "Flight ticketing deadlines overdue or within 24 hours",
      flight?.urgent,
      "Current outstanding requests; either ticketing deadline for combined requests. Includes overdue deadlines, not tickets or travellers.",
      "/flights?attention=urgent"
    );
    add(
      "amendment-departure",
      "high",
      "Urgent amendments",
      amendment?.urgent,
      "Current outstanding amendments departing today through the next 7 London calendar days, inclusive.",
      "/amendments?attention=urgent"
    );
    add(
      "reimbursement-followup",
      "medium",
      "Overdue reimbursement follow-ups",
      reimbursement?.overdueFollowUps,
      "Current pending or awaiting-agent items with follow-up strictly earlier than the workload snapshot. The urgent reimbursement signal is the same check, not an additional queue.",
      "/admin/reimbursements?attention=followup"
    );
    if (!validCount(reimbursement?.outstanding))
      notice("Reimbursement queue age unavailable. Refresh overview to retry.");
    else if (reimbursement.outstanding > 0) {
      if (!validCount(reimbursement.oldestDays))
        notice(
          "Reimbursement queue age unavailable. Refresh overview to retry."
        );
      else if (reimbursement.oldestDays >= 7)
        items.push({
          key: "reimbursement-aged",
          severity: "medium",
          title: "Aged reimbursement queue",
          count: null,
          detail: `Oldest outstanding item: ${number(reimbursement.oldestDays)} days`,
          basis:
            "Oldest recorded intake age among current pending/awaiting-agent items; at least 7 elapsed days. The number of aged items is not supplied. Missing intake dates are not zero age.",
          href: "/admin/reimbursements?attention=aged",
        });
    }
    add(
      "amendment-unassigned",
      "medium",
      "Unassigned amendments",
      amendment?.unassigned,
      "Current outstanding amendments with no recorded assignee.",
      "/amendments?attention=unassigned"
    );
    add(
      "reimbursement-unassigned",
      "medium",
      "Unassigned reimbursements",
      reimbursement?.unassigned,
      "Current pending/awaiting-agent items with no recorded assignee.",
      "/admin/reimbursements?attention=unassigned"
    );
    // Flight assignment is unsupported, not an inferred zero or an additional flag.
  }
  if (membership)
    add(
      "membership-failure",
      "medium",
      "Membership accounts with payment failures",
      membership.accountsWithPaymentFailures,
      "Current accounts with recorded consecutive payment failures, not payment count, arrears amount or selected-period cash flow. Opens current payment issues for review.",
      "/crm/memberships?attention=payment-failures"
    );
  if (academy) {
    add(
      "academy-overdue",
      "medium",
      "Overdue Academy enrolments",
      academy.due.overdue,
      "Current overdue enrolments, not distinct learners or selected-period recruitment.",
      "/admin/academy/insights?attention=overdue"
    );
    add(
      "academy-marking",
      "medium",
      "Academy assessments awaiting marking",
      academy.assessments.awaitingMarking,
      "Current assessment marking queue; opens a wider assessment-action review that also includes feedback and support locks, not only awaiting marking.",
      "/admin/academy/insights?attention=marking"
    );
    add(
      "academy-inactive",
      "low",
      "Academy learning inactive for 7+ days",
      academy.inactivity.inactive7Plus,
      "In-progress enrolments with recorded activity at least 7 days ago. The nested 14+/30+ day buckets are included, never added. Opens the wider existing inactive learner review.",
      "/admin/academy/insights?attention=inactive"
    );
    add(
      "academy-no-activity",
      "low",
      "Academy learning with no recorded activity",
      academy.inactivity.noRecordedActivity,
      "In-progress enrolments with no recorded activity; separate from the recorded-activity 7+ day bucket. Opens the wider existing inactive learner review; no combined total is inferred.",
      "/admin/academy/insights?attention=inactive"
    );
  }

  // Commercial target differences belong with the full-period scorecard, never current-risk queues.

  return { items, notices, incomplete: notices.length > 0 };
}
