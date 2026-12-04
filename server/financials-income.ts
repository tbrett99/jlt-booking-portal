import type { getDb } from "./db";
import {
  unavailableFinancialsIncome,
  type FinancialsIncome,
} from "../shared/financials-income";
import {
  aggregateRecordedFinance,
  readRecordedFinanceEvidence,
  type RecordedFinanceReason,
} from "./recorded-finance-summary";

/** Combine ONLY independently valid sources, using exact minor values. This
 * adapter is shared by reports that read multiple periods in a single union.
 * Additional recorded date/history reasons are carried as optional metadata;
 * the original strict provider/evidence helper contract remains unchanged. */
export function financialsIncomeFromRecordedSummary(
  summary: ReturnType<typeof aggregateRecordedFinance>
): FinancialsIncome {
  const coverage = "portal_recorded_history_unverified" as const;
  const { gc, commission } = summary;
  const excluded =
    gc.excludedNonGbpPaymentCount === null
      ? {}
      : { excludedNonGbpPaymentCount: gc.excludedNonGbpPaymentCount };
  const unavailable = (reason: RecordedFinanceReason): FinancialsIncome => ({
    ...unavailableFinancialsIncome(
      reason === "conflicting_payment_dates" ||
        reason === "invalid_date_evidence" ||
        reason === "no_recorded_payments"
        ? "unavailable"
        : reason
    ),
    recordedReason: reason,
    coverage,
    ...excluded,
  });
  if (gc.status !== "available" || commission.status !== "available")
    return unavailable(gc.reason ?? commission.reason ?? "unavailable");
  // No floating-point pounds, commission VAT, rate reconstruction or rounded
  // legacy fallback. Nulls cannot become zero even in a malformed summary.
  if (
    [
      gc.grossMinor,
      gc.vatMinor,
      gc.exVatMinor,
      gc.paymentCount,
      commission.minor,
    ].some(value => value === null || !Number.isSafeInteger(value))
  )
    return unavailable("unavailable");
  const gross = BigInt(gc.grossMinor!) + BigInt(commission.minor!);
  const afterVat = BigInt(gc.exVatMinor!) + BigInt(commission.minor!);
  if (![gross, afterVat].every(value => Number.isSafeInteger(Number(value))))
    return unavailable("unavailable");
  return {
    available: true,
    reason: null,
    gcGrossMinor: gc.grossMinor,
    gcVatMinor: gc.vatMinor,
    gcExVatMinor: gc.exVatMinor,
    commissionMinor: commission.minor,
    grossIncomeMinor: Number(gross),
    incomeAfterVatMinor: Number(afterVat),
    paymentCount: gc.paymentCount!,
    coverage,
    ...excluded,
  };
}

/** Recorded GBP income from the shared bounded local selector. Neither source
 * establishes complete provider history, bank settlement, net cash or profit.
 * Per-source availability remains independent in aggregateRecordedFinance. */
export async function readFinancialsIncome(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  from: Date,
  to: Date
): Promise<FinancialsIncome> {
  const range = { from, to };
  const evidence = await readRecordedFinanceEvidence({ db }, [range]);
  return financialsIncomeFromRecordedSummary(
    aggregateRecordedFinance(evidence, range)
  );
}
