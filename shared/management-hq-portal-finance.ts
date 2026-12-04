import { z } from "zod";
import type { FinancialsIncomeReason } from "./financials-income";
import type { HqIncomeComparison } from "./management-hq-income-performance";
import {
  staffWorkLondonMidnight,
  staffWorkLondonDate,
} from "./staff-workload-periods";

export const hqPortalFinanceInput = z
  .object({ year: z.number().int().min(2000).max(2100) })
  .strict();
export type HqPortalFinanceInput = z.infer<typeof hqPortalFinanceInput>;
export type HqPortalFinanceReason =
  | FinancialsIncomeReason
  | "conflicting_payment_dates"
  | "invalid_date_evidence"
  | "no_recorded_payments"
  | "provider_not_configured"
  | "provider_timeout"
  | "provider_unavailable"
  | "history_unavailable"
  | "invalid_payout_evidence"
  | "period_not_started"
  | "unmatched_elapsed_window";
export type HqPortalFinanceStatus = "available" | "unavailable" | "not_started";
export interface HqPortalFinanceValues {
  status: HqPortalFinanceStatus;
  reason: HqPortalFinanceReason | null;
  /** Optional only for compatibility with previously saved fixtures. */
  gcStatus?: HqPortalFinanceStatus;
  gcReason?: HqPortalFinanceReason | null;
  commissionStatus?: HqPortalFinanceStatus;
  commissionReason?: HqPortalFinanceReason | null;
  gcGrossMinor: number | null;
  gcVatMinor: number | null;
  gcExVatMinor: number | null;
  commissionMinor: number | null;
  /** Recorded GC ex-VAT plus saved JLT share; null unless both are valid. */
  incomeAfterVatMinor?: number | null;
  /** Legacy saved fixtures only. The recorded path never emits currency splits:
   * saved jlt20 is GBP irrespective of the raw CSV transaction currency. */
  commissionByCurrency?: Array<{ currency: string; minor: number }>;
  /** Unique recorded GBP paid-out payment IDs; null when unavailable. */
  paymentCount: number | null;
  /** Unique actual foreign-currency payments excluded without FX or relabelling. */
  excludedNonGbpPaymentCount?: number | null;
}
export interface HqPortalFinanceComparison extends HqPortalFinanceValues {
  basis: "matched_elapsed_time";
  from: string;
  /** Exclusive cutoff; null if an equally elapsed window will not fit. */
  to: string | null;
  elapsedMilliseconds: number;
}
export interface HqPortalFinanceCumulative extends HqPortalFinanceValues {
  /** London January 1, inclusive; saved history is not verified complete. */
  from: string;
  /** Same exclusive cutoff as the owning month. */
  to: string | null;
}
export interface HqPortalFinanceMonth extends HqPortalFinanceValues {
  month: number;
  period: "complete" | "month_to_date" | "not_started";
  from: string;
  /** Exclusive cutoff, clipped to asOf; null for months not yet started. */
  to: string | null;
  /** Direct recorded-evidence aggregate, not a sum of monthly values. */
  yearToDate?: HqPortalFinanceCumulative;
  /** Optional display-only projection over already aggregated monthly windows. */
  incomeComparison?: HqIncomeComparison;
  /** Only the current month has comparisons. Never compare its MTD to a full month. */
  comparisons: {
    previousMonth: HqPortalFinanceComparison;
    previousYear: HqPortalFinanceComparison;
  } | null;
}
export interface HqPortalFinanceResult {
  year: number;
  asOf: string;
  timezone: "Europe/London";
  coverage: "recorded_evidence_only";
  gcSource?: "gocardless_paid_out_events" | "portal_recorded_payments";
  /** Saved local history does not establish complete GoCardless coverage. */
  gcCoverage?: "recorded_history_unverified";
  months: HqPortalFinanceMonth[];
}

export function emptyHqPortalFinanceValues(
  status: Exclude<HqPortalFinanceStatus, "available">,
  reason: HqPortalFinanceReason
): HqPortalFinanceValues {
  return {
    status,
    reason,
    gcStatus: status,
    gcReason: reason,
    commissionStatus: status,
    commissionReason: reason,
    gcGrossMinor: null,
    gcVatMinor: null,
    gcExVatMinor: null,
    commissionMinor: null,
    incomeAfterVatMinor: null,
    paymentCount: null,
    excludedNonGbpPaymentCount: null,
  };
}
function monthStart(year: number, month: number): Date {
  const calendar = new Date(Date.UTC(year, month - 1, 1))
    .toISOString()
    .slice(0, 10);
  return staffWorkLondonMidnight(calendar);
}
function comparison(
  year: number,
  month: number,
  elapsedMilliseconds: number
): HqPortalFinanceComparison {
  const from = monthStart(year, month),
    end = monthStart(year, month + 1);
  const fits = elapsedMilliseconds <= end.getTime() - from.getTime();
  return {
    ...emptyHqPortalFinanceValues(
      "unavailable",
      fits ? "unavailable" : "unmatched_elapsed_window"
    ),
    basis: "matched_elapsed_time",
    from: from.toISOString(),
    to: fits
      ? new Date(from.getTime() + elapsedMilliseconds).toISOString()
      : null,
    elapsedMilliseconds,
  };
}
/** Period scaffolding only: each source is filled after its own successful
 * bounded read. London boundaries account for BST; comparison
 * durations are exact elapsed milliseconds, not assumed 24-hour calendar days.
 * A shorter comparison month is unavailable rather than a misleading full month.
 */
export function createHqPortalFinanceResult(
  raw: HqPortalFinanceInput,
  asOf: Date
): HqPortalFinanceResult {
  const { year } = hqPortalFinanceInput.parse(raw);
  if (!Number.isFinite(asOf.getTime())) throw new Error("FINANCE_UNAVAILABLE");
  const today = staffWorkLondonDate(asOf),
    currentYear = Number(today.slice(0, 4)),
    currentMonth = Number(today.slice(5, 7));
  const yearFrom = monthStart(year, 1).toISOString();
  const months = Array.from({ length: 12 }, (_, i): HqPortalFinanceMonth => {
    const month = i + 1,
      from = monthStart(year, month),
      end = monthStart(year, month + 1);
    const started = from.getTime() < asOf.getTime(),
      complete = end.getTime() <= asOf.getTime();
    const isCurrent = started && year === currentYear && month === currentMonth;
    const elapsed = asOf.getTime() - from.getTime();
    const to = started
      ? new Date(Math.min(end.getTime(), asOf.getTime())).toISOString()
      : null;
    return {
      ...emptyHqPortalFinanceValues(
        started ? "unavailable" : "not_started",
        started ? "unavailable" : "period_not_started"
      ),
      month,
      period: !started
        ? "not_started"
        : complete
          ? "complete"
          : "month_to_date",
      from: from.toISOString(),
      to,
      ...(started
        ? {
            yearToDate: {
              ...emptyHqPortalFinanceValues("unavailable", "unavailable"),
              from: yearFrom,
              to,
            },
          }
        : {}),
      comparisons: isCurrent
        ? {
            previousMonth: comparison(year, month - 1, elapsed),
            previousYear: comparison(year - 1, month, elapsed),
          }
        : null,
    };
  });
  return {
    year,
    asOf: asOf.toISOString(),
    timezone: "Europe/London",
    coverage: "recorded_evidence_only",
    months,
  };
}
