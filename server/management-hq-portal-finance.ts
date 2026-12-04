import { and, eq, gte, lt, or } from "drizzle-orm";
import {
  gcPaymentEvents,
  remittanceBatches,
  remittanceLines,
} from "../drizzle/schema";
import {
  buildFinancialsIncomeFromEvidence,
  FINANCIALS_EVENT_LIMIT,
  type FinancialsCommissionEvidence,
  type FinancialsPaymentEvidence,
} from "../shared/financials-income";
import {
  createHqPortalFinanceResult,
  emptyHqPortalFinanceValues,
  hqPortalFinanceInput,
  type HqPortalFinanceInput,
  type HqPortalFinanceResult,
  type HqPortalFinanceValues,
  type HqPortalFinanceReason,
} from "../shared/management-hq-portal-finance";

export { hqPortalFinanceInput };
export type HqPortalFinanceRange = { from: Date; to: Date };
export type HqPortalFinancePayment = FinancialsPaymentEvidence & {
  occurredAt: Date | string;
};
export type HqPortalFinanceCommission = FinancialsCommissionEvidence & {
  createdAt: Date | string;
};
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
function rangesFor(result: HqPortalFinanceResult): HqPortalFinanceRange[] {
  const windows: { from: string; to: string | null }[] = [];
  for (const month of result.months) {
    windows.push(month);
    if (month.comparisons)
      windows.push(
        month.comparisons.previousMonth,
        month.comparisons.previousYear
      );
  }
  const sorted = windows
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
async function readEvidence(
  db: any,
  ranges: HqPortalFinanceRange[],
  readers: HqPortalFinanceOptions["readers"]
) {
  const read = async (tx: any) => {
    const [payments, commissions] = await Promise.all([
      readers?.payments
        ? readers.payments(ranges)
        : tx
            .select({
              paymentId: gcPaymentEvents.paymentId,
              amount: gcPaymentEvents.amount,
              currency: gcPaymentEvents.currency,
              occurredAt: gcPaymentEvents.occurredAt,
            })
            .from(gcPaymentEvents)
            .where(
              and(
                eq(gcPaymentEvents.eventType, "payments_paid_out"),
                or(
                  ...ranges.map(r =>
                    and(
                      gte(gcPaymentEvents.occurredAt, r.from),
                      lt(gcPaymentEvents.occurredAt, r.to)
                    )
                  )
                )
              )
            )
            .limit(FINANCIALS_EVENT_LIMIT + 1),
      readers?.commissions
        ? readers.commissions(ranges)
        : tx
            .select({
              jlt20: remittanceLines.jlt20,
              currency: remittanceLines.currency,
              createdAt: remittanceBatches.createdAt,
            })
            .from(remittanceLines)
            .innerJoin(
              remittanceBatches,
              eq(remittanceLines.batchId, remittanceBatches.id)
            )
            .where(
              or(
                ...ranges.map(r =>
                  and(
                    gte(remittanceBatches.createdAt, r.from),
                    lt(remittanceBatches.createdAt, r.to)
                  )
                )
              )
            )
            .limit(FINANCIALS_EVENT_LIMIT + 1),
    ]);
    return {
      payments: payments as HqPortalFinancePayment[],
      commissions: commissions as HqPortalFinanceCommission[],
    };
  };
  // A transaction failure never falls back to a non-snapshot retry. Mocks and
  // local adapters without transaction support may provide just the two reads.
  if (typeof db?.transaction === "function") {
    return db.transaction(read, {
      isolationLevel: "repeatable read",
      accessMode: "read only",
    });
  }
  return read(db);
}
function millis(value: unknown): number {
  if (
    !(value instanceof Date) &&
    !(
      typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
    )
  ) {
    throw new Error("invalid_date_evidence");
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()))
    throw new Error("invalid_date_evidence");
  // Reject calendar normalization (e.g. 30 February), and naive/local strings.
  if (
    typeof value === "string" &&
    date.toISOString() !==
      (value.includes(".") ? value : value.replace(/Z$/, ".000Z"))
  ) {
    throw new Error("invalid_date_evidence");
  }
  return date.getTime();
}
interface PaymentGroup {
  times: Set<number>;
  copies: FinancialsPaymentEvidence[];
  reason: HqPortalFinanceReason | null;
}
function aggregate(
  result: HqPortalFinanceResult,
  ranges: HqPortalFinanceRange[],
  payments: HqPortalFinancePayment[],
  commissions: HqPortalFinanceCommission[]
): void {
  if (!Array.isArray(payments) || !Array.isArray(commissions))
    throw new Error("unavailable");
  if (
    payments.length > FINANCIALS_EVENT_LIMIT ||
    commissions.length > FINANCIALS_EVENT_LIMIT
  )
    throw new Error("too_many_events");
  const withinRead = (at: number) =>
    ranges.some(r => at >= r.from.getTime() && at < r.to.getTime());
  const grouped = new Map<unknown, PaymentGroup>();
  payments.forEach((row, index) => {
    const at = millis(row.occurredAt);
    if (!withinRead(at)) throw new Error("invalid_date_evidence");
    // Missing IDs must not combine into a fabricated unique payment.
    const key = row.paymentId || Symbol(index);
    let group = grouped.get(key);
    if (!group) {
      group = { times: new Set(), copies: [], reason: null };
      grouped.set(key, group);
    }
    group.times.add(at);
    group.copies.push({
      paymentId: row.paymentId,
      amount: row.amount,
      currency: row.currency,
    });
  });
  for (const group of Array.from(grouped.values())) {
    const checked = buildFinancialsIncomeFromEvidence([], group.copies);
    group.reason =
      group.times.size > 1 ? "conflicting_payment_dates" : checked.reason;
  }
  const datedCommissions = commissions.map(row => {
    const at = millis(row.createdAt);
    if (!withinRead(at)) throw new Error("invalid_date_evidence");
    return { at, evidence: { jlt20: row.jlt20, currency: row.currency } };
  });
  const fill = (
    window: HqPortalFinanceValues & { from: string; to: string | null }
  ) => {
    if (!window.to) return;
    const from = Date.parse(window.from),
      to = Date.parse(window.to);
    const inWindow = (at: number) => at >= from && at < to;
    const events: FinancialsPaymentEvidence[] = [];
    for (const group of Array.from(grouped.values())) {
      if (!Array.from(group.times).some(inWindow)) continue;
      if (group.reason) {
        Object.assign(
          window,
          emptyHqPortalFinanceValues("unavailable", group.reason)
        );
        return;
      }
      events.push(...group.copies);
    }
    const income = buildFinancialsIncomeFromEvidence(
      datedCommissions.filter(row => inWindow(row.at)).map(row => row.evidence),
      events
    );
    if (!income.available) {
      Object.assign(
        window,
        emptyHqPortalFinanceValues("unavailable", income.reason!)
      );
      return;
    }
    Object.assign(window, {
      status: "available",
      reason: null,
      gcGrossMinor: income.gcGrossMinor,
      gcVatMinor: income.gcVatMinor,
      gcExVatMinor: income.gcExVatMinor,
      commissionMinor: income.commissionMinor,
      paymentCount: income.paymentCount,
    });
  };
  for (const month of result.months) {
    fill(month);
    if (month.comparisons) {
      fill(month.comparisons.previousMonth);
      fill(month.comparisons.previousYear);
    }
  }
}
function withhold(
  result: HqPortalFinanceResult,
  reason: HqPortalFinanceReason
) {
  for (const month of result.months) {
    if (month.to)
      Object.assign(month, emptyHqPortalFinanceValues("unavailable", reason));
    if (month.comparisons) {
      for (const comparison of Object.values(month.comparisons)) {
        if (comparison.to)
          Object.assign(
            comparison,
            emptyHqPortalFinanceValues("unavailable", reason)
          );
      }
    }
  }
}
/** Bounded local recorded evidence ONLY. GC paid-out dates are not verified
 * collected membership, bank cash, complete MRR or profit. Commission uses the
 * recorded jlt20 share at batch creation, NOT Orbit expected commission or
 * settlement. No provider calls, historical coverage claims, or summed headline.
 * Successful empty reads mean zero recorded evidence, not complete source history.
 */
export async function readHqPortalFinance(
  raw: HqPortalFinanceInput,
  options: HqPortalFinanceOptions
): Promise<HqPortalFinanceResult> {
  const input = hqPortalFinanceInput.parse(raw);
  let failure: { error: unknown } | null = null;
  const guard = async () => {
    if (failure) throw failure.error;
    try {
      await options.guard();
    } catch (error) {
      failure = { error };
      throw error;
    }
  };
  await guard();
  const result = createHqPortalFinanceResult(
    input,
    options.now?.() ?? new Date()
  );
  try {
    const ranges = rangesFor(result);
    if (ranges.length) {
      const { payments, commissions } = await readEvidence(
        options.db,
        ranges,
        options.readers
      );
      await guard();
      aggregate(result, ranges, payments, commissions);
    }
    if (Buffer.byteLength(JSON.stringify(result), "utf8") > 32_768)
      throw new Error("unavailable");
    await guard();
    return result;
  } catch (error) {
    await guard();
    // Only internal fixed reason tokens leave the service; never SQL details.
    const reason =
      error instanceof Error &&
      ["too_many_events", "invalid_date_evidence"].includes(error.message)
        ? (error.message as HqPortalFinanceReason)
        : "unavailable";
    withhold(result, reason);
    return result;
  }
}
