import { z } from "zod";
import type { HqReportTotals } from "./management-hq-report";
import {
  addStaffWorkDays,
  createPreviousStaffWorkPeriod,
  staffWorkLondonDate,
} from "./staff-workload-periods";

export const hqComparisonsInput = z
  .object({
    year: z.number().int().min(2000).max(2100),
    month: z.number().int().min(1).max(12).optional(),
  })
  .strict();
export type HqComparisonsInput = z.infer<typeof hqComparisonsInput>;
export type HqComparisonMetric = "bookingCount" | "grossSales" | "grossProfit";
export type HqComparisonTotals = Pick<HqReportTotals, HqComparisonMetric>;
export interface HqComparisonCalendar {
  id: string;
  from: string;
  toExclusive: string;
  timezone: "Europe/London";
  calendarState: "completed" | "open" | "not_started";
}
export interface HqComparisonPeriod extends HqComparisonCalendar {
  status: "available" | "unavailable";
  reason: string | null;
  totals: HqComparisonTotals | null;
  diagnostics: {
    /** Whole-source count, not assigned to any calendar period. */
    undatedSourceCount: number;
    cancelledCount: number;
    pendingCount: number;
    unsupportedCurrencyCount: number;
    grossSalesExclusionCount: number;
    excludedDemoSourceCount: number;
    tombstoneSourceCount: number;
  } | null;
  observation:
    | "reaches_period_end"
    | "before_period_end"
    | "straddles_period_end"
    | "period_not_closed"
    | "unavailable";
  historyCoverage: "unknown";
  warnings: string[];
}
export interface HqComparisonChange {
  delta: string | null;
  /** Exact percent: numerator / denominator; presentation alone may round. */
  percent: { numerator: string; denominator: string } | null;
  status: "cohort_change" | "not_comparable";
  reasons: string[];
}
export interface HqComparisonPair {
  id: "last_completed_week" | "preceding_month" | "prior_year_month";
  label: string;
  currentId: string;
  priorId: string;
  metrics: Record<HqComparisonMetric, HqComparisonChange>;
}
export interface HqComparisonSource {
  publishedVersion: number;
  generationId: number;
  observedFrom: string;
  observedTo: string;
  publishedAt: string;
  sourceAgeSeconds: number;
  freshnessTargetSeconds: number;
  stale: boolean;
  updateState: "idle" | "updating" | "attention";
}
export interface HqComparisons {
  status: "available" | "unavailable";
  reason: string | null;
  input: HqComparisonsInput;
  calculatedAt: string;
  source: HqComparisonSource | null;
  periods: HqComparisonPeriod[];
  comparisons: HqComparisonPair[];
  warnings: string[];
}
export const HQ_COMPARISON_COHORT_LABEL =
  "Change in imported reporting-date cohorts; full business-history coverage not established.";
export const HQ_COMPARISON_OPEN_LABEL =
  "Open selected month; full prior calendar period, not like-for-like elapsed comparison.";

/** Exactly two weekly ranges plus, optionally, three full calendar months.
 * The weekly anchor is server now, never the selected month or a duration in UTC.
 */
export function createHqComparisonCalendar(
  input: HqComparisonsInput,
  now: Date
): {
  periods: HqComparisonCalendar[];
  pairs: Omit<HqComparisonPair, "metrics">[];
} {
  const parsed = hqComparisonsInput.parse(input);
  const today = staffWorkLondonDate(now);
  const periods: HqComparisonCalendar[] = [];
  const add = (from: string, toExclusive: string) => {
    const id = `${from}/${toExclusive}`;
    if (!periods.some(period => period.id === id))
      periods.push({
        id,
        from,
        toExclusive,
        timezone: "Europe/London",
        calendarState:
          toExclusive <= today
            ? "completed"
            : from > today
              ? "not_started"
              : "open",
      });
    return id;
  };
  const week = createPreviousStaffWorkPeriod("week", now);
  const currentId = add(week.rangeStart, week.rangeEnd);
  const priorId = add(addStaffWorkDays(week.rangeStart, -7), week.rangeStart);
  const pairs: Omit<HqComparisonPair, "metrics">[] = [
    {
      id: "last_completed_week",
      label: "Last completed week versus preceding week",
      currentId,
      priorId,
    },
  ];
  if (parsed.month !== undefined) {
    const monthStart = (year: number, month: number) =>
      `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
    const from = monthStart(parsed.year, parsed.month);
    const to =
      parsed.month === 12
        ? monthStart(parsed.year + 1, 1)
        : monthStart(parsed.year, parsed.month + 1);
    const selected = add(from, to);
    const preceding = add(
      parsed.month === 1
        ? monthStart(parsed.year - 1, 12)
        : monthStart(parsed.year, parsed.month - 1),
      from
    );
    const priorYear = add(
      monthStart(parsed.year - 1, parsed.month),
      parsed.month === 12
        ? monthStart(parsed.year, 1)
        : monthStart(parsed.year - 1, parsed.month + 1)
    );
    pairs.push(
      {
        id: "preceding_month",
        label: "Selected month versus preceding full calendar month",
        currentId: selected,
        priorId: preceding,
      },
      {
        id: "prior_year_month",
        label: "Selected month versus full same month a year earlier",
        currentId: selected,
        priorId: priorYear,
      }
    );
  }
  return { periods, pairs };
}

/** Explicit source/reporting bounds; an exclusive 2101-01-01 is valid. */
export function hqComparisonWithinBounds(
  period: HqComparisonCalendar
): boolean {
  return period.from >= "2000-01-01" && period.toExclusive <= "2101-01-01";
}

/** Display rounding only. Never convert exact large rational values to floats. */
export function hqComparisonPercentText(
  percent: HqComparisonChange["percent"]
): string {
  if (!percent) return "Percentage unavailable";
  const n = BigInt(percent.numerator),
    d = BigInt(percent.denominator);
  if (d <= BigInt(0)) return "Percentage unavailable";
  const scaled = ((n < BigInt(0) ? -n : n) * BigInt(100) + d / BigInt(2)) / d;
  return `${n < BigInt(0) && scaled !== BigInt(0) ? "−" : ""}${scaled / BigInt(100)}.${String(scaled % BigInt(100)).padStart(2, "0")}%`;
}
