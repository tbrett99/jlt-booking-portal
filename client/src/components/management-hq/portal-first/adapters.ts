import type {
  HqPortalFinanceResult,
  HqPortalFinanceValues,
} from "@shared/management-hq-portal-finance";
import type { HqPortalPeopleResult } from "@shared/management-hq-portal-people";
import { hqMembershipGrowthSchema } from "@shared/management-hq-membership-growth";
import {
  hqIncomeComparisonSchema,
  type HqIncomeComparison,
} from "@shared/management-hq-income-performance";
import { staffWorkLondonMidnight } from "@shared/staff-workload-periods";
import {
  safeHref,
  validCount,
  type FinanceIncomeTotals,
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
/** Validate the new fields without creating a second income calculation. Old
 * gross-only fixtures must never become ex-VAT or cumulative income. */
function incomeValues(row: HqPortalFinanceValues) {
  const gc = sourceAvailable(row, "gc");
  const commission = sourceAvailable(row, "commission");
  const gross = gc ? minorDecimal(row.gcGrossMinor) : null;
  const vat = gc ? minorDecimal(row.gcVatMinor) : null;
  const net = gc ? minorDecimal(row.gcExVatMinor) : null;
  const share = commission ? minorDecimal(row.commissionMinor) : null;
  return {
    goCardless: gross,
    goCardlessVat: vat,
    goCardlessExVat: net,
    remittance: share,
    incomeAfterVat:
      row.status === "available" &&
      gross !== null &&
      vat !== null &&
      net !== null &&
      share !== null
        ? minorDecimal(row.incomeAfterVatMinor)
        : null,
  };
}
function incomePeriod(
  row: HqPortalFinanceResult["months"][number],
  year: number,
  asOf: string
) {
  const from = staffWorkLondonMidnight(
    new Date(Date.UTC(year, row.month - 1, 1)).toISOString().slice(0, 10)
  ).toISOString();
  const end = staffWorkLondonMidnight(
    new Date(Date.UTC(year, row.month, 1)).toISOString().slice(0, 10)
  ).getTime();
  const cutoff = Math.min(end, Date.parse(asOf));
  return (
    row.period !== "not_started" &&
    row.from === from &&
    row.to === new Date(cutoff).toISOString() &&
    cutoff > Date.parse(from)
  );
}
function cumulativeIncome(
  row: HqPortalFinanceResult["months"][number],
  year: number,
  asOf: string
): FinanceIncomeTotals | undefined {
  const value = row.yearToDate;
  if (
    !value ||
    !incomePeriod(row, year, asOf) ||
    value.from !== `${year}-01-01T00:00:00.000Z` ||
    value.to !== row.to
  )
    return;
  return {
    from: value.from,
    toExclusive: value.to,
    ...incomeValues(value),
    goCardlessNote: sourceNote(value.gcReason),
  };
}
/** Optional analysis must be bound to the same validated source periods and
 * values as the visible figures. No client-side income/delta reconstruction. */
function incomeComparison(
  row: HqPortalFinanceResult["months"][number],
  raw: HqPortalFinanceResult
): HqIncomeComparison | undefined {
  const parsed = hqIncomeComparisonSchema.safeParse(row.incomeComparison);
  if (!parsed.success || !incomePeriod(row, raw.year, raw.asOf)) return;
  const comparison = parsed.data;
  const matches = (
    values: HqIncomeComparison["current"]["values"],
    source: HqPortalFinanceValues
  ) => {
    const expected = incomeValues(source);
    return (
      values.goCardlessExVat === expected.goCardlessExVat &&
      values.retainedCommission === expected.remittance &&
      values.incomeAfterVat === expected.incomeAfterVat
    );
  };
  if (
    comparison.current.from !== row.from ||
    comparison.current.toExclusive !== row.to ||
    !matches(comparison.current.values, row)
  )
    return;
  if (comparison.basis === "matched_elapsed_time") {
    const prior = row.comparisons?.previousMonth;
    if (
      row.period !== "month_to_date" ||
      prior?.basis !== "matched_elapsed_time" ||
      prior.from !== comparison.previous.from ||
      prior.to !== comparison.previous.toExclusive ||
      prior.elapsedMilliseconds !==
        Date.parse(row.to!) - Date.parse(row.from) ||
      !matches(comparison.previous.values, prior)
    )
      return;
  } else {
    const prior = raw.months.find(value => value.month === row.month - 1);
    if (
      row.period !== "complete" ||
      prior?.period !== "complete" ||
      !incomePeriod(prior, raw.year, raw.asOf) ||
      prior.from !== comparison.previous.from ||
      prior.to !== comparison.previous.toExclusive ||
      prior.to !== row.from ||
      !matches(comparison.previous.values, prior)
    )
      return;
  }
  return comparison;
}
function currencyBreakdown(row: HqPortalFinanceResult["months"][number]) {
  const values = row.commissionByCurrency;
  if (
    row.commissionStatus !== "unavailable" ||
    row.commissionReason !== "non_gbp_income" ||
    !Array.isArray(values) ||
    !values.length ||
    values.length > 8 ||
    new Set(values.map(value => value?.currency)).size !== values.length ||
    values.some(
      value =>
        !value ||
        typeof value.currency !== "string" ||
        !/^[A-Z]{3}$/.test(value.currency) ||
        minorDecimal(value.minor) === null
    )
  )
    return undefined;
  return values.map(value => ({
    currency: value.currency,
    amount: minorDecimal(value.minor)!,
  }));
}
function sourceNote(reason: unknown): string | undefined {
  switch (reason) {
    case "provider_timeout":
      return "GoCardless read timed out · retry Finance";
    case "provider_not_configured":
      return "GoCardless reporting connection needs attention";
    case "provider_unavailable":
      return "GoCardless could not be reached · retry Finance";
    case "history_unavailable":
      return "Outside GoCardless’s available reporting history";
    case "invalid_payout_evidence":
    case "missing_payment_evidence":
    case "conflicting_payment_evidence":
      return "Payout records need review before a total can be shown";
    case "conflicting_payment_dates":
      return "Duplicate saved payment dates cross this period’s boundary · total withheld";
    case "non_gbp_income":
      return "Records contain a non-GBP currency · no conversion applied";
    case "invalid_commission":
      return "Remittance records need review before a total can be shown";
    case "too_many_events":
      return "Reporting volume exceeds this read’s limit";
    case "no_recorded_payments":
      return "No saved paid-out payments for this period";
    case "invalid_date_evidence":
      return "Recorded dates need review before a total can be shown";
    default:
      return undefined;
  }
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
  const recorded = raw.gcSource === "portal_recorded_payments";
  const breakdown = (row: HqPortalFinanceResult["months"][number]) =>
    recorded ? undefined : currencyBreakdown(row);
  const recordedNote = (row: HqPortalFinanceResult["months"][number]) => {
    const excluded = row.excludedNonGbpPaymentCount;
    return recorded && sourceAvailable(row, "gc")
      ? `Recorded GBP payments${validCount(excluded) && excluded > 0 ? ` · ${excluded} non-GBP payment${excluded === 1 ? "" : "s"} excluded` : ""}`
      : sourceNote(row.gcReason);
  };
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
      : recorded
        ? "Portal · shared recorded GBP financials"
        : "Portal · recorded evidence",
    goCardlessSource: provider
      ? "GoCardless · paid-out events"
      : recorded
        ? "Portal · saved payment records"
        : "Portal · payout records",
    recordedHistoryUnverified: recorded ? true : undefined,
    warnings: [
      provider
        ? "GoCardless paid-out events and separate Portal remittance records; not bank reconciliation."
        : recorded
          ? "Saved Portal GBP payment history may be incomplete; excluded non-GBP payments are not converted. Remittance shares are recorded GBP values, not the raw CSV currency label."
          : "Recorded local payment and remittance evidence only; not bank reconciliation.",
      ...raw.months
        .filter(row => row.status === "unavailable")
        .map(
          row =>
            `Month ${row.month}: ${sourceAvailable(row, "gc") ? "GoCardless available" : "GoCardless unavailable"}; ${breakdown(row) ? "remittance shown by original currency, not combined" : sourceAvailable(row, "commission") ? "remittance available" : "remittance unavailable"}.`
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
      goCardlessVat: incomePeriod(row, year, raw.asOf)
        ? incomeValues(row).goCardlessVat
        : null,
      goCardlessExVat: incomePeriod(row, year, raw.asOf)
        ? incomeValues(row).goCardlessExVat
        : null,
      incomeAfterVat: incomePeriod(row, year, raw.asOf)
        ? incomeValues(row).incomeAfterVat
        : null,
      yearToDate: cumulativeIncome(row, year, raw.asOf),
      incomeComparison: incomeComparison(row, raw),
      remittanceByCurrency: breakdown(row),
      goCardlessNote: recordedNote(row),
      remittanceNote:
        recorded && sourceAvailable(row, "commission")
          ? "Recorded GBP JLT share · remittance batch date"
          : sourceNote(row.commissionReason),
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
  const parsedGrowth =
    raw.growth?.status === "available"
      ? hqMembershipGrowthSchema.safeParse(raw.growth.data)
      : undefined;
  const growth =
    parsedGrowth?.success &&
    parsedGrowth.data.period.year === year &&
    parsedGrowth.data.period.month === month &&
    parsedGrowth.data.period.mode === "month" &&
    parsedGrowth.data.period.rangeStart === raw.period.rangeStart &&
    parsedGrowth.data.period.rangeEnd === raw.period.rangeEnd &&
    parsedGrowth.data.period.cutoffAt === raw.period.cutoffAt &&
    (!movements || parsedGrowth.data.joined.current === movements.joined)
      ? parsedGrowth.data
      : undefined;
  return {
    year,
    month,
    asOf: raw.asOf,
    priorities,
    warnings,
    movements,
    groups,
    growth,
  };
}
