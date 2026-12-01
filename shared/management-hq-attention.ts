import type { HqBusinessOverview } from "./management-hq-business-overview";
import type {
  HqPortalOverviewResult,
  HqPortalSection,
} from "./management-hq-portal-overview";
import type { HqMoneyCoverage } from "./management-hq-report";
import {
  formatHqTargetRational,
  hqTargetRate,
  hqTargetVariance,
  HQ_TARGET_METRICS,
  type HqTargetPlan,
  type HqTargetMetric,
  type HqTargetRational,
} from "./management-hq-targets";
import { staffWorkLondonDate } from "./staff-workload-periods";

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
  "target-grossSales",
  "target-bookingCount",
  "target-grossProfit",
  "target-grossMarginPct",
  "target-averageBookingValue",
  "target-bookingAgents",
  "target-activeAgents",
] as const;
export type HqAttentionKey = (typeof HQ_ATTENTION_KEYS)[number];
export interface HqAttentionItem {
  key: HqAttentionKey;
  severity: "high" | "medium" | "low";
  title: string;
  /** Null for a metric such as oldest age or an exact monetary shortfall, never a fabricated count. */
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
  /** Explicit clock keeps this function deterministic and makes future-period handling testable. */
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
const amount = /^-?(0|[1-9][0-9]{0,14})\.[0-9]{2}$/;
const number = (v: number) => v.toLocaleString("en-GB");
const complete = (
  v?: HqMoneyCoverage
): v is HqMoneyCoverage & { knownSum: string } =>
  !!v &&
  typeof v.knownSum === "string" &&
  amount.test(v.knownSum) &&
  validCount(v.eligibleCount) &&
  validCount(v.coveredCount) &&
  v.coveredCount === v.eligibleCount &&
  v.missingCount === 0 &&
  v.estimatedCount === 0;
const labels: Record<HqTargetMetric, string> = {
  grossSales: "Gross sales",
  bookingCount: "Bookings",
  grossProfit: "Booking gross profit",
  grossMarginPct: "Gross margin",
  averageBookingValue: "Average booking value",
  bookingAgents: "Agents assigned to active bookings (provisional)",
  activeAgents: "Agents who quoted or booked",
};

/** Uses only already loaded summaries. Current queues are never inferred from period activity.
 * Categories overlap; deliberately no total is returned. Caller renders one existing HQ slot. */
export function buildHqAttention(input: HqAttentionInput): HqAttentionModel {
  const items: HqAttentionItem[] = [],
    notices: string[] = [];
  const notice = (message: string) => {
    if (!notices.includes(message)) notices.push(message);
  };
  const now = new Date(input.now);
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
      "Current assessment marking queue; opens the existing assessments workspace.",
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

  const plan = input.plan;
  if (input.targetsLoading) notice("Saved target checks loading…");
  else if (
    input.targetsError ||
    !plan ||
    plan.year !== input.year ||
    !periodValid
  )
    notice(
      "Saved target checks unavailable. No suggested targets have been substituted."
    );
  else if (plan.revision === null)
    notice("No saved targets; target shortfall checks are unavailable.");
  else {
    const londonDate = Number.isFinite(now.getTime())
      ? staffWorkLondonDate(now)
      : null;
    const periodStart = `${input.year}-${String(input.month ?? 1).padStart(2, "0")}-01`;
    if (!londonDate || periodStart > londonDate)
      notice(
        "Target shortfall checks unavailable: the selected period has not started yet or its date is unavailable."
      );
    else {
      const report = input.data?.report;
      const available =
        !input.isLoading &&
        !input.error &&
        input.data?.status === "available" &&
        report?.status === "available" &&
        report.filters.year === input.year &&
        report.filters.month === (input.month ?? null);
      const targets = input.month ? plan.months[input.month - 1] : plan.annual;
      const specified = HQ_TARGET_METRICS.filter(
        metric => targets?.[metric] != null
      );
      if (
        specified.length &&
        (!available ||
          report?.stale !== false ||
          input.data?.updateState === "attention")
      )
        notice(
          "Commercial target comparisons unavailable: a matching, current verified summary is required. Portal checks remain independent."
        );
      else if (available && report && targets) {
        for (const metric of specified) {
          const totals = report.totals;
          let actual: string | number | HqTargetRational | null = null;
          if (metric === "grossSales" || metric === "grossProfit")
            actual = complete(totals[metric]) ? totals[metric].knownSum : null;
          else if (metric === "bookingCount")
            actual = validCount(totals.bookingCount)
              ? totals.bookingCount
              : null;
          else if (metric === "bookingAgents")
            actual = validCount(input.data?.provisionalActiveBookingOwnerCount)
              ? input.data.provisionalActiveBookingOwnerCount
              : null;
          else if (
            metric === "grossMarginPct" &&
            complete(totals.grossProfit) &&
            totals.weightedMargin?.coveredCount ===
              totals.grossProfit.eligibleCount
          ) {
            const weighted = totals.weightedMargin;
            if (
              weighted.fraction !== null &&
              weighted.coveredProfit &&
              weighted.coveredGross &&
              amount.test(weighted.coveredProfit) &&
              amount.test(weighted.coveredGross)
            ) {
              try {
                actual = hqTargetRate(
                  weighted.coveredProfit.replace(".", ""),
                  weighted.coveredGross.replace(".", "")
                );
              } catch {
                /* Unavailable, never zero. */
              }
            }
          }
          // No quote data, ABV approximation, proration, Orbit financial recalculation, or annual-to-month inference.
          if (actual === null) {
            notice(
              `${labels[metric]} target comparison unavailable: complete comparable actuals are not supplied.`
            );
            continue;
          }
          try {
            const variance = hqTargetVariance(metric, actual, targets[metric]);
            const negative =
              variance.delta?.startsWith("-") ||
              variance.percentagePoints?.numerator.startsWith("-");
            if (!negative) continue;
            const difference = variance.percentagePoints
              ? `${formatHqTargetRational({ ...variance.percentagePoints, numerator: variance.percentagePoints.numerator.replace("-", "") })} percentage points`
              : `${["grossSales", "grossProfit", "averageBookingValue"].includes(metric) ? "£" : ""}${variance.delta!.slice(1)}`;
            items.push({
              key: `target-${metric}`,
              severity: "low",
              title: `${labels[metric]} below saved target`,
              count: null,
              detail: `${difference} below ${input.month ? "monthly" : "annual"} target`,
              basis: `Selected full calendar period actual versus its explicitly saved target; not a pace forecast or a current queue.${metric === "bookingAgents" ? " Actual is provisional current booking owners, not verified original sellers." : ""}${metric === "grossProfit" ? " Booking gross profit is not retained income or business profit." : ""}`,
              href: "/admin/management-hq#hq-targets",
            });
          } catch {
            notice(
              `${labels[metric]} target comparison unavailable: complete comparable actuals are not supplied.`
            );
          }
        }
      }
    }
  }
  return { items, notices, incomplete: notices.length > 0 };
}
