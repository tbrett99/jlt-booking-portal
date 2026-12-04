import {
  createHqPortalFinanceResult,
  hqPortalFinanceInput,
  type HqPortalFinanceInput,
  type HqPortalFinanceResult,
  type HqPortalFinanceValues,
} from "../shared/management-hq-portal-finance";
import { buildHqIncomeComparison } from "../shared/management-hq-income-performance";
import {
  aggregateRecordedFinance,
  readRecordedFinanceEvidence,
  type RecordedFinanceRange,
  type RecordedPaymentRow,
  type RecordedCommissionRow,
} from "./recorded-finance-summary";
import { financialsIncomeFromRecordedSummary } from "./financials-income";

export { hqPortalFinanceInput };
export type HqPortalFinanceRange = RecordedFinanceRange;
export type HqPortalFinancePayment = RecordedPaymentRow;
export type HqPortalFinanceCommission = RecordedCommissionRow;
export interface HqPortalFinanceOptions {
  db: any;
  guard: () => Promise<void>;
  now?: () => Date;
  /** Offline fixtures only; each reader must return the whole bounded union of ranges. */
  readers?: {
    payments?: (
      ranges: readonly HqPortalFinanceRange[]
    ) => Promise<HqPortalFinancePayment[]>;
    commissions?: (
      ranges: readonly HqPortalFinanceRange[]
    ) => Promise<HqPortalFinanceCommission[]>;
  };
}
type FinanceWindow = HqPortalFinanceValues & {
  from: string;
  to: string | null;
};

function windowsFor(result: HqPortalFinanceResult): FinanceWindow[] {
  const windows: FinanceWindow[] = [];
  for (const month of result.months) {
    windows.push(month);
    if (month.yearToDate) windows.push(month.yearToDate);
    if (month.comparisons)
      windows.push(
        month.comparisons.previousMonth,
        month.comparisons.previousYear
      );
  }
  return windows;
}
function rangesFor(result: HqPortalFinanceResult): HqPortalFinanceRange[] {
  const sorted = windowsFor(result)
    .filter(w => w.to !== null)
    .map(w => ({ from: new Date(w.from), to: new Date(w.to!) }))
    .sort((a, b) => a.from.getTime() - b.from.getTime());
  const merged: HqPortalFinanceRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.from <= last.to) {
      if (range.to > last.to) last.to = range.to;
    } else merged.push(range);
  }
  return merged;
}

/** Recorded GBP payments by event occurredAt and saved GBP retained shares by
 * remittance batch createdAt. Raw CSV currency is not the denomination of jlt20.
 * These independent management series are not bank reconciliation, complete
 * payment history, settlement, MRR or profit. No provider is read by this path. */
export async function readHqPortalFinance(
  raw: HqPortalFinanceInput,
  options: HqPortalFinanceOptions
): Promise<HqPortalFinanceResult> {
  const input = hqPortalFinanceInput.parse(raw);
  const authority: { failure?: { error: unknown } } = {};
  const assertAuthority = () => {
    if (authority.failure) throw authority.failure.error;
  };
  const guard = async () => {
    assertAuthority();
    try {
      await options.guard();
    } catch (error) {
      authority.failure ??= { error };
      throw error;
    }
    // A concurrent source guard may already have latched a denial.
    assertAuthority();
  };
  await guard();
  // Production cutoffs are truthful five-minute cache boundaries. Explicit test
  // clocks retain their exact instant, including milliseconds and DST edges.
  const asOf =
    options.now?.() ?? new Date(Math.floor(Date.now() / 300_000) * 300_000);
  const result = createHqPortalFinanceResult(input, asOf);
  result.gcSource = "portal_recorded_payments";
  result.gcCoverage = "recorded_history_unverified";
  const ranges = rangesFor(result);
  if (ranges.length) {
    // The shared core owns the two bounded, independent local SELECTs, source
    // validation, deadlines and per-source guard checks. HQ retains its fresh
    // actor/config guard before reading, after evidence and at the final gate.
    const evidence = await readRecordedFinanceEvidence(
      { db: options.db, guard, readers: options.readers },
      ranges
    );
    await guard();
    for (const window of windowsFor(result)) {
      if (!window.to) continue;
      // Cumulative windows use the same evidence directly: an empty earlier
      // month is not a zero, and invalid earlier evidence cannot be skipped.
      const summary = aggregateRecordedFinance(evidence, {
        from: new Date(window.from),
        to: new Date(window.to),
      });
      const { gc, commission } = summary;
      const income = financialsIncomeFromRecordedSummary(summary);
      Object.assign(window, {
        status: income.available ? "available" : "unavailable",
        reason: gc.reason ?? commission.reason ?? income.reason,
        gcStatus: gc.status,
        gcReason: gc.reason,
        commissionStatus: commission.status,
        commissionReason: commission.reason,
        gcGrossMinor: gc.grossMinor,
        gcVatMinor: gc.vatMinor,
        gcExVatMinor: gc.exVatMinor,
        commissionMinor: commission.minor,
        incomeAfterVatMinor: income.incomeAfterVatMinor,
        paymentCount: gc.paymentCount,
        excludedNonGbpPaymentCount: gc.excludedNonGbpPaymentCount,
      });
    }
  }
  // Display projection only: reuse these aggregates, including independent
  // source availability. No evidence reads, new windows, or YTD summation.
  for (const month of result.months) {
    const comparison = buildHqIncomeComparison(result, month);
    if (comparison) month.incomeComparison = comparison;
  }
  // The fixed, aggregate-only DTO has a strict response budget; never leak rows
  // or arbitrary error messages if this contract is changed in the future.
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > 32_768) {
    // Optional analysis must not make otherwise valid original figures fail.
    // Preserve the original strict failure if even those figures are too large.
    for (const month of result.months) delete month.incomeComparison;
    if (Buffer.byteLength(JSON.stringify(result), "utf8") > 32_768)
      throw new Error("FINANCE_UNAVAILABLE");
  }
  await guard();
  return result;
}
