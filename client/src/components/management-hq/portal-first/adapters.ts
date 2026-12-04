import type { HqPortalFinanceResult } from "@shared/management-hq-portal-finance";
import type { HqPortalPeopleResult } from "@shared/management-hq-portal-people";
import {
  safeHref,
  validCount,
  type PortalFinanceView,
  type PortalPeopleView,
  type PeoplePriority,
} from "./contracts";
/** Exact pennies-to-decimal string; conversion to chart numbers happens only at render time. */
export function minorDecimal(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return null;
  const pennies = BigInt(value),
    absolute = pennies < BigInt(0) ? -pennies : pennies;
  return `${pennies < BigInt(0) ? "-" : ""}${absolute / BigInt(100)}.${String(absolute % BigInt(100)).padStart(2, "0")}`;
}
const date = (value: unknown) =>
  typeof value === "string" && Number.isFinite(Date.parse(value));
// Optional source fields permit old saved fixtures; an explicit unknown status
// never falls back to the combined status or exposes a withheld amount.
function sourceAvailable(row: any, source: "gc" | "commission") {
  const status = row?.[`${source}Status`];
  return (status === undefined ? row?.status : status) === "available";
}
export function financeView(
  raw: HqPortalFinanceResult | undefined,
  year: number,
  month: number
): PortalFinanceView | undefined {
  if (
    !raw ||
    raw.year !== year ||
    raw.timezone !== "Europe/London" ||
    raw.coverage !== "recorded_evidence_only" ||
    !date(raw.asOf) ||
    !Array.isArray(raw.months) ||
    raw.months.length !== 12 ||
    raw.months.some(row => !row) ||
    new Set(raw.months.map(row => row.month)).size !== 12
  )
    return;
  if (
    raw.months.some(
      row =>
        !row ||
        !Number.isInteger(row.month) ||
        row.month < 1 ||
        row.month > 12 ||
        !["available", "unavailable", "not_started"].includes(row.status) ||
        !["complete", "month_to_date", "not_started"].includes(row.period)
    )
  )
    return;
  const current = raw.months.find(row => row.month === month);
  const prior = current?.comparisons?.previousMonth;
  let comparison: PortalFinanceView["comparison"];
  if (
    current &&
    prior &&
    prior.basis === "matched_elapsed_time" &&
    date(prior.from) &&
    date(prior.to) &&
    date(current.from) &&
    date(current.to) &&
    Date.parse(current.to!) - Date.parse(current.from) ===
      prior.elapsedMilliseconds &&
    Date.parse(prior.to!) - Date.parse(prior.from) ===
      prior.elapsedMilliseconds &&
    prior.elapsedMilliseconds > 0
  ) {
    const delta = (a: unknown, b: unknown) =>
      typeof a === "number" &&
      typeof b === "number" &&
      Number.isSafeInteger(a) &&
      Number.isSafeInteger(b) &&
      Number.isSafeInteger(a - b)
        ? minorDecimal(a - b)
        : null;
    comparison = {
      month,
      label: "vs previous month · matched elapsed time",
      goCardlessChange:
        sourceAvailable(current, "gc") && sourceAvailable(prior, "gc")
          ? delta(current.gcGrossMinor, prior.gcGrossMinor)
          : null,
      remittanceChange:
        sourceAvailable(current, "commission") &&
        sourceAvailable(prior, "commission")
          ? delta(current.commissionMinor, prior.commissionMinor)
          : null,
    };
  }
  const provider = raw.gcSource === "gocardless_paid_out_events";
  const coverage = (
    row: HqPortalFinanceResult["months"][number],
    available: boolean
  ) =>
    !available
      ? ("unavailable" as const)
      : row.period === "complete"
        ? ("full_month" as const)
        : ("partial_month" as const);
  return {
    year,
    asOf: raw.asOf,
    sourceLabel: provider
      ? "GoCardless payouts · Portal remittances"
      : "Portal · recorded evidence",
    goCardlessSource: provider
      ? "GoCardless · paid-out events"
      : "Portal · payout records",
    warnings: [
      provider
        ? "GoCardless paid-out events and separate Portal remittance records; not bank reconciliation."
        : "Recorded local payment and remittance evidence only; not bank reconciliation.",
      ...raw.months
        .filter(row => row.status === "unavailable")
        .map(
          row =>
            `Month ${row.month}: ${sourceAvailable(row, "gc") ? "GoCardless available" : "GoCardless unavailable"}; ${sourceAvailable(row, "commission") ? "remittance available" : "remittance unavailable"}.`
        ),
    ],
    months: raw.months.map(row => ({
      month: row.month,
      goCardless: sourceAvailable(row, "gc")
        ? minorDecimal(row.gcGrossMinor)
        : null,
      remittance: sourceAvailable(row, "commission")
        ? minorDecimal(row.commissionMinor)
        : null,
      coverage: coverage(
        row,
        sourceAvailable(row, "gc") || sourceAvailable(row, "commission")
      ),
      goCardlessCoverage: coverage(row, sourceAvailable(row, "gc")),
      remittanceCoverage: coverage(row, sourceAvailable(row, "commission")),
      from: row.from,
      toExclusive: row.to ?? undefined,
    })),
    comparison,
  };
}
export function peopleView(
  raw: HqPortalPeopleResult | undefined,
  year: number,
  month: number
): PortalPeopleView | undefined {
  if (
    !raw ||
    raw.period?.year !== year ||
    raw.period.month !== month ||
    raw.period.mode !== "month" ||
    raw.period.timezone !== "Europe/London" ||
    !date(raw.asOf)
  )
    return;
  const priorities: PeoplePriority[] = [];
  const warnings: string[] = [];
  let available = false;
  if (
    raw.learning?.status === "available" &&
    Array.isArray(raw.learning.data?.stalledLearners?.rows)
  ) {
    available = true;
    if (Array.isArray(raw.learning.data.warnings))
      warnings.push(
        ...raw.learning.data.warnings.filter(value => typeof value === "string")
      );
    for (const row of raw.learning.data.stalledLearners.rows)
      if (
        row &&
        typeof row.name === "string" &&
        safeHref(row.href) &&
        validCount(row.inactiveDays) &&
        validCount(row.openEnrolments)
      )
        priorities.push({
          id: `learning-${row.userId}`,
          name: row.name,
          detail: `${row.inactiveDays} days without recorded learning activity · ${row.openEnrolments} open enrolment${row.openEnrolments === 1 ? "" : "s"}`,
          href: row.href,
          kind: "learning",
        });
  }
  if (
    raw.newMembers?.status === "available" &&
    Array.isArray(raw.newMembers.data?.rows)
  ) {
    available = true;
    for (const row of raw.newMembers.data.rows)
      if (
        row &&
        typeof row.name === "string" &&
        safeHref(row.href) &&
        typeof row.dateJoined === "string"
      )
        priorities.push({
          id: `joined-${row.userId}`,
          name: row.name,
          detail: `Joined ${row.dateJoined} · check onboarding and development plan`,
          href: row.href,
          kind: "membership",
        });
  }
  const movementData =
    raw.movements?.status === "available" ? raw.movements.data : undefined;
  const movements =
    movementData &&
    [
      movementData.joinedPersons,
      movementData.noticePersons,
      movementData.cancellationPersons,
    ].every(validCount)
      ? {
          joined: movementData.joinedPersons,
          notices: movementData.noticePersons,
          cancellations: movementData.cancellationPersons,
        }
      : undefined;
  const memberData =
    raw.membership?.status === "available" ? raw.membership.data : undefined;
  const groups =
    memberData &&
    [
      memberData.totalPersons,
      memberData.linkedGroups,
      memberData.ungroupedPersons,
    ].every(validCount)
      ? {
          persons: memberData.totalPersons,
          linkedGroups: memberData.linkedGroups,
          ungrouped: memberData.ungroupedPersons,
        }
      : undefined;
  if (movements || groups) available = true;
  if (!available) return;
  return {
    year,
    month,
    asOf: raw.asOf,
    priorities,
    warnings,
    movements,
    groups,
  };
}
