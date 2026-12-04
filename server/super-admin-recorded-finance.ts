import { createHqPortalFinanceResult } from "../shared/management-hq-portal-finance";
import {
  addStaffWorkDays,
  staffWorkLondonDate,
  staffWorkLondonMidnight,
} from "../shared/staff-workload-periods";
import { financialsIncomeFromRecordedSummary } from "./financials-income";
import {
  aggregateRecordedFinance,
  readRecordedFinanceEvidence,
  type RecordedFinanceAggregate,
  type RecordedFinanceRange,
} from "./recorded-finance-summary";

export const RECORDED_FINANCE_COVERAGE =
  "portal_recorded_history_unverified" as const;
type ReadOptions = Parameters<typeof readRecordedFinanceEvidence>[0];
export type RecordedReportRange = RecordedFinanceRange | null;

/** Production reports share HQ's five-minute snapshot; explicit fixture clocks
 * remain exact so DST boundaries and exclusive cutoffs are reproducible. */
export function recordedFinanceAsOf(): Date {
  return new Date(Math.floor(Date.now() / 300_000) * 300_000);
}
const pounds = (minor: number | null): number | null =>
  minor === null ? null : minor / 100;
function unavailableSummary(): RecordedFinanceAggregate {
  return {
    gc: {
      status: "unavailable",
      reason: "unavailable",
      grossMinor: null,
      vatMinor: null,
      exVatMinor: null,
      paymentCount: null,
      excludedNonGbpPaymentCount: null,
    },
    commission: { status: "unavailable", reason: "unavailable", minor: null },
  };
}
function reportValue(
  summary: RecordedFinanceAggregate,
  range: RecordedReportRange
) {
  const incomeAfterVat = financialsIncomeFromRecordedSummary(summary);
  return {
    summary,
    incomeAfterVat,
    paidOutGbp: pounds(summary.gc.grossMinor),
    commissionGbp: pounds(summary.commission.minor),
    totalGrossGbp: pounds(incomeAfterVat.grossIncomeMinor),
    paymentCount: summary.gc.paymentCount,
    metadata: {
      source: "portal_recorded_payments" as const,
      commissionSource: "recorded_jlt20_gbp" as const,
      coverage: RECORDED_FINANCE_COVERAGE,
      timezone: "Europe/London" as const,
      from: range?.from.toISOString() ?? null,
      to: range?.to.toISOString() ?? null,
      gcStatus: summary.gc.status,
      gcReason: summary.gc.reason,
      commissionStatus: summary.commission.status,
      commissionReason: summary.commission.reason,
      excludedNonGbpPaymentCount: summary.gc.excludedNonGbpPaymentCount,
    },
  };
}
/** One bounded two-source read over the union for cards, charts, and tables. */
export async function readSuperAdminRecordedFinance(
  options: ReadOptions,
  ranges: readonly RecordedReportRange[]
) {
  const evidence = await readRecordedFinanceEvidence(
    options,
    ranges.filter((range): range is RecordedFinanceRange => range !== null)
  );
  return ranges.map(range =>
    reportValue(
      range ? aggregateRecordedFinance(evidence, range) : unavailableSummary(),
      range
    )
  );
}
export type SuperAdminRecordedValue = Awaited<
  ReturnType<typeof readSuperAdminRecordedFinance>
>[number];

function monthCalendar(year: number, month: number): string {
  return new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10);
}
function bounded(from: Date, end: Date, asOf: Date): RecordedReportRange {
  const to = new Date(Math.min(end.getTime(), asOf.getTime()));
  return from < to ? { from, to } : null;
}
export function superAdminWeeklyFinancePeriods(weekStart: string, asOf: Date) {
  const from = staffWorkLondonMidnight(weekStart);
  const end = staffWorkLondonMidnight(addStaffWorkDays(weekStart, 7));
  const previousFrom = staffWorkLondonMidnight(addStaffWorkDays(weekStart, -7));
  const current = bounded(from, end, asOf);
  const partial = current !== null && current.to < end;
  const previousEnd = partial
    ? new Date(previousFrom.getTime() + current!.to.getTime() - from.getTime())
    : from;
  // The elapsed duration must fit the previous UK week (DST weeks differ).
  const previous =
    previousEnd <= from ? bounded(previousFrom, previousEnd, asOf) : null;
  return { current, previous, partial, from, end, previousFrom };
}
export async function readSuperAdminWeeklyFinance(
  options: ReadOptions,
  weekStart: string,
  asOf: Date = recordedFinanceAsOf()
) {
  const periods = superAdminWeeklyFinancePeriods(weekStart, asOf);
  const [current, previous] = await readSuperAdminRecordedFinance(options, [
    periods.current,
    periods.previous,
  ]);
  return {
    current,
    previous,
    partial: periods.partial,
    asOf: asOf.toISOString(),
  };
}
/** Same month scaffolding/cutoff as HQ, including exact matched elapsed MTD. */
export function superAdminMonthlyFinancePeriods(
  monthStart: string,
  asOf: Date
) {
  staffWorkLondonMidnight(monthStart); // strict calendar validation
  const year = Number(monthStart.slice(0, 4)),
    month = Number(monthStart.slice(5, 7));
  const annual = createHqPortalFinanceResult({ year }, asOf);
  const selected = annual.months[month - 1];
  if (!selected) throw new Error("Choose a valid report month.");
  const range = (value: {
    from: string;
    to: string | null;
  }): RecordedReportRange =>
    value.to && value.from < value.to
      ? { from: new Date(value.from), to: new Date(value.to) }
      : null;
  const previousCalendar = monthCalendar(year, month - 1);
  const previousYear = Number(previousCalendar.slice(0, 4));
  const previousAnnual =
    previousYear === year
      ? annual
      : createHqPortalFinanceResult({ year: previousYear }, asOf);
  const previousMonth =
    previousAnnual.months[Number(previousCalendar.slice(5, 7)) - 1];
  const previous = selected.comparisons
    ? range(selected.comparisons.previousMonth)
    : range(previousMonth);
  const months = Array.from({ length: 12 }, (_, i) => {
    const calendar = monthCalendar(year, month - 11 + i);
    const y = Number(calendar.slice(0, 4)),
      m = Number(calendar.slice(5, 7));
    const scaffold = (
      y === year ? annual : createHqPortalFinanceResult({ year: y }, asOf)
    ).months[m - 1];
    return {
      label: new Date(`${calendar}T12:00:00Z`).toLocaleDateString("en-GB", {
        timeZone: "Europe/London",
        month: "short",
        year: "2-digit",
      }),
      start: staffWorkLondonMidnight(calendar),
      end: staffWorkLondonMidnight(monthCalendar(y, m + 1)),
      range: range(scaffold),
      partial: scaffold.period === "month_to_date",
    };
  });
  return {
    current: range(selected),
    previous,
    partial: selected.period === "month_to_date",
    months,
  };
}
export async function readSuperAdminMonthlyFinance(
  options: ReadOptions,
  monthStart: string,
  asOf: Date = recordedFinanceAsOf()
) {
  const periods = superAdminMonthlyFinancePeriods(monthStart, asOf);
  const values = await readSuperAdminRecordedFinance(options, [
    periods.current,
    periods.previous,
    ...periods.months.map(month => month.range),
  ]);
  return {
    current: values[0],
    previous: values[1],
    partial: periods.partial,
    asOf: asOf.toISOString(),
    months: periods.months.map((month, i) => ({
      ...month,
      finance: values[i + 2],
    })),
  };
}
/** Financial comparison periods use UK midnight without changing legacy
 * operational bucketing. Current windows stop at the captured asOf instant. */
export function superAdminComparisonFinanceRanges(
  periods: readonly { start: Date; end: Date }[],
  asOf: Date
): RecordedReportRange[] {
  return periods.map(period =>
    bounded(
      staffWorkLondonMidnight(period.start.toISOString().slice(0, 10)),
      staffWorkLondonMidnight(period.end.toISOString().slice(0, 10)),
      asOf
    )
  );
}
export function superAdminWeeklyTrendPeriods(asOf: Date) {
  const today = staffWorkLondonDate(asOf);
  const day = new Date(`${today}T00:00:00Z`).getUTCDay();
  const monday = addStaffWorkDays(today, -(day + 6) % 7);
  return Array.from({ length: 13 }, (_, i) => {
    const calendar = addStaffWorkDays(monday, (i - 12) * 7);
    const start = staffWorkLondonMidnight(calendar),
      end = staffWorkLondonMidnight(addStaffWorkDays(calendar, 7));
    return {
      label: start.toLocaleDateString("en-GB", {
        timeZone: "Europe/London",
        day: "numeric",
        month: "short",
      }),
      start,
      end,
      range: bounded(start, end, asOf),
    };
  });
}
