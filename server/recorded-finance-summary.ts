import { and, eq, gte, lt, or } from "drizzle-orm";
import {
  gcPaymentEvents,
  remittanceBatches,
  remittanceLines,
} from "../drizzle/schema";
import {
  buildFinancialsIncome,
  FINANCIALS_EVENT_LIMIT,
  type FinancialsIncomeReason,
  type FinancialsPaymentEvidence,
} from "../shared/financials-income";
import { hqReadDeadline } from "./management-hq-read-deadline";

// A three-letter shape alone is not evidence of an actual denomination.
// Use the runtime ICU monetary-currency catalogue, never a network lookup.
// An unavailable catalogue fails closed for foreign exclusions, not GBP.
const knownPaymentCurrencies = new Set(
  typeof Intl.supportedValuesOf === "function"
    ? Intl.supportedValuesOf("currency")
    : []
);

export type RecordedFinanceRange = { from: Date; to: Date };
export type RecordedPaymentRow = {
  paymentId: string | null;
  amount: number | null;
  currency: string | null;
  occurredAt: Date | string;
};
export type RecordedCommissionRow = {
  jlt20: string | number | null;
  createdAt: Date | string;
  currency?: string | null;
};
export type RecordedFinanceReason =
  | FinancialsIncomeReason
  | "conflicting_payment_dates"
  | "invalid_date_evidence"
  | "no_recorded_payments";
export type RecordedFinanceRead = {
  payments:
    | { ok: true; rows: RecordedPaymentRow[] }
    | { ok: false; reason: RecordedFinanceReason };
  commissions:
    | { ok: true; rows: RecordedCommissionRow[] }
    | { ok: false; reason: RecordedFinanceReason };
};
type RecordedFinanceOptions = {
  db: any;
  guard?: () => Promise<void>;
  readers?: {
    payments?: (
      ranges: readonly RecordedFinanceRange[]
    ) => Promise<RecordedPaymentRow[]>;
    commissions?: (
      ranges: readonly RecordedFinanceRange[]
    ) => Promise<RecordedCommissionRow[]>;
  };
};

/** Date evidence must be an actual instant, never an ambiguous local/SQL date.
 * Reject normalized invalid calendar dates as well as invalid Date objects. */
function millis(value: unknown): number {
  if (value instanceof Date) {
    const at = value.getTime();
    if (Number.isFinite(at)) return at;
  } else if (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
  ) {
    const at = Date.parse(value);
    if (
      Number.isFinite(at) &&
      new Date(at).toISOString() ===
        (value.includes(".") ? value : value.replace(/Z$/, ".000Z"))
    )
      return at;
  }
  throw new Error("invalid_date_evidence");
}
function validRange(range: RecordedFinanceRange): { from: number; to: number } {
  if (!range || !(range.from instanceof Date) || !(range.to instanceof Date))
    throw new Error("invalid_date_evidence");
  const from = millis(range.from),
    to = millis(range.to);
  if (from >= to) throw new Error("invalid_date_evidence");
  return { from, to };
}
function unionRanges(
  ranges: readonly RecordedFinanceRange[]
): RecordedFinanceRange[] {
  if (!Array.isArray(ranges)) throw new Error("invalid_date_evidence");
  const sorted = ranges.map(validRange).sort((a, b) => a.from - b.from);
  const merged: Array<{ from: number; to: number }> = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else merged.push({ ...range });
  }
  return merged.map(r => ({ from: new Date(r.from), to: new Date(r.to) }));
}
function safeReason(error: unknown): RecordedFinanceReason {
  return error instanceof Error &&
    (error.message === "invalid_date_evidence" ||
      error.message === "too_many_events")
    ? error.message
    : "unavailable";
}

/** TWO independent read-only SELECTs over the exact union, at most 20k+1 rows
 * each. No provider, private payload, identity joins, sync, transaction or cache.
 * The supplied guard surrounds even rejected/timed-out reads. Guard denials are
 * permanently latched across both concurrent sources and are NEVER source data.
 * A read deadline abandons the result; it does not cancel or retry the query. */
export async function readRecordedFinanceEvidence(
  options: RecordedFinanceOptions,
  ranges: readonly RecordedFinanceRange[]
): Promise<RecordedFinanceRead> {
  const suppliedGuard = options.guard;
  const readers = { ...options.readers };
  const db = options.db;
  let denial: { error: unknown } | undefined;
  let guardTail: Promise<void> = Promise.resolve();
  const assertAuthority = () => {
    if (denial) throw denial.error;
  };
  const guard = (): Promise<void> => {
    // A failed async guard can yield before its catch latches. Serialize fresh
    // checks so a concurrent source cannot call a recovering supplied guard.
    const checkpoint = guardTail.then(async () => {
      assertAuthority();
      try {
        await suppliedGuard?.();
      } catch (error) {
        denial ??= { error };
        throw denial.error;
      }
      assertAuthority();
    });
    guardTail = checkpoint.catch(() => {});
    return checkpoint;
  };
  await guard();
  let union: RecordedFinanceRange[];
  try {
    union = unionRanges(ranges);
  } catch {
    await guard();
    return {
      payments: { ok: false, reason: "invalid_date_evidence" },
      commissions: { ok: false, reason: "invalid_date_evidence" },
    };
  }
  // Capture the range instants independently of mutable caller/fixture Dates.
  const bounds = union.map(r => ({
    from: r.from.getTime(),
    to: r.to.getTime(),
  }));
  const freshRanges = () =>
    bounds.map(r => ({ from: new Date(r.from), to: new Date(r.to) }));
  const withinRead = (at: number) =>
    bounds.some(r => at >= r.from && at < r.to);
  const selectPayments = async (): Promise<RecordedPaymentRow[]> =>
    db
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
            ...freshRanges().map(r =>
              and(
                gte(gcPaymentEvents.occurredAt, r.from),
                lt(gcPaymentEvents.occurredAt, r.to)
              )
            )
          )
        )
      )
      .limit(FINANCIALS_EVENT_LIMIT + 1);
  const selectCommissions = async (): Promise<RecordedCommissionRow[]> =>
    db
      .select({
        jlt20: remittanceLines.jlt20,
        createdAt: remittanceBatches.createdAt,
      })
      .from(remittanceLines)
      .innerJoin(
        remittanceBatches,
        eq(remittanceLines.batchId, remittanceBatches.id)
      )
      .where(
        or(
          ...freshRanges().map(r =>
            and(
              gte(remittanceBatches.createdAt, r.from),
              lt(remittanceBatches.createdAt, r.to)
            )
          )
        )
      )
      .limit(FINANCIALS_EVENT_LIMIT + 1);
  const capture = async <T extends RecordedPaymentRow | RecordedCommissionRow>(
    read: () => Promise<T[]>,
    date: "occurredAt" | "createdAt"
  ): Promise<
    { ok: true; rows: T[] } | { ok: false; reason: RecordedFinanceReason }
  > => {
    try {
      await guard();
      let rows: T[];
      try {
        rows = await hqReadDeadline(() => {
          assertAuthority();
          return bounds.length ? read() : Promise.resolve([]);
        }, 8_000);
      } finally {
        await guard();
      }
      if (!Array.isArray(rows)) throw new Error("unavailable");
      if (rows.length > FINANCIALS_EVENT_LIMIT)
        throw new Error("too_many_events");
      for (const row of rows) {
        if (!row || !withinRead(millis((row as any)[date])))
          throw new Error("invalid_date_evidence");
      }
      return { ok: true, rows };
    } catch (error) {
      assertAuthority();
      return { ok: false, reason: safeReason(error) };
    }
  };
  const [payments, commissions] = await Promise.all([
    capture(
      () =>
        readers.payments ? readers.payments(freshRanges()) : selectPayments(),
      "occurredAt"
    ),
    capture(
      () =>
        readers.commissions
          ? readers.commissions(freshRanges())
          : selectCommissions(),
      "createdAt"
    ),
  ]);
  await guard();
  return { payments, commissions };
}

function unavailableGc(reason: RecordedFinanceReason) {
  return {
    status: "unavailable" as const,
    reason,
    grossMinor: null,
    vatMinor: null,
    exVatMinor: null,
    paymentCount: null,
    excludedNonGbpPaymentCount: reason === "no_recorded_payments" ? 0 : null,
  };
}
function unavailableCommission(reason: RecordedFinanceReason) {
  return { status: "unavailable" as const, reason, minor: null };
}
export type RecordedFinanceAggregate = {
  gc: {
    status: "available" | "unavailable";
    reason: RecordedFinanceReason | null;
    grossMinor: number | null;
    vatMinor: number | null;
    exVatMinor: number | null;
    paymentCount: number | null;
    excludedNonGbpPaymentCount: number | null;
  };
  commission: {
    status: "available" | "unavailable";
    reason: RecordedFinanceReason | null;
    minor: number | null;
  };
};

/** Recorded GBP income; history is NOT verified complete or bank-reconciled.
 * Duplicate evidence is grouped by payment identity across the entire read so
 * conflicting amounts/currencies withhold every owner period. Different saved
 * dates withhold a period only when they straddle its boundary: membership is
 * unambiguous if every observed date is inside it. No canonical date is guessed and a
 * payment is still counted once. Foreign payments are explicitly excluded.
 * jlt20 is the already-calculated GBP share, regardless of the CSV currency
 * label. Never convert it, re-VAT it, or recompute any agent/portal share. */
export function aggregateRecordedFinance(
  evidence: RecordedFinanceRead,
  range: RecordedFinanceRange
): RecordedFinanceAggregate {
  let bounds: { from: number; to: number };
  try {
    bounds = validRange(range);
  } catch {
    return {
      gc: unavailableGc("invalid_date_evidence"),
      commission: unavailableCommission("invalid_date_evidence"),
    };
  }
  const within = (at: number) => at >= bounds.from && at < bounds.to;
  let gc: RecordedFinanceAggregate["gc"];
  if (!evidence.payments.ok) gc = unavailableGc(evidence.payments.reason);
  else {
    try {
      const rows = evidence.payments.rows;
      if (!Array.isArray(rows)) throw new Error("unavailable");
      if (rows.length > FINANCIALS_EVENT_LIMIT)
        throw new Error("too_many_events");
      const groups = new Map<
        string | symbol,
        { times: Set<number>; copies: FinancialsPaymentEvidence[] }
      >();
      for (const row of rows) {
        if (!row) throw new Error("invalid_date_evidence");
        const at = millis(row.occurredAt);
        const key = row.paymentId || Symbol();
        let group = groups.get(key);
        if (!group) {
          group = { times: new Set(), copies: [] };
          groups.set(key, group);
        }
        group.times.add(at);
        group.copies.push({
          paymentId: row.paymentId,
          amount: row.amount,
          currency: row.currency,
        });
      }
      const gbp: FinancialsPaymentEvidence[] = [];
      let excluded = 0,
        owners = 0,
        failure: RecordedFinanceReason | null = null;
      for (const group of Array.from(groups.values())) {
        if (!Array.from(group.times).some(within)) continue;
        owners++;
        if (!Array.from(group.times).every(within)) {
          failure = "conflicting_payment_dates";
          break;
        }
        // Reuse the original strict amount/currency validator and per-payment
        // VAT parser; a non-GBP result is exclusion, NOT permission to convert.
        const parsed = buildFinancialsIncome(0, group.copies);
        if (parsed.reason === "non_gbp_income") {
          if (
            group.copies.some(
              copy =>
                copy.currency && !knownPaymentCurrencies.has(copy.currency)
            )
          ) {
            failure = "missing_payment_evidence";
            break;
          }
          excluded++;
          continue;
        }
        if (!parsed.available) {
          failure = parsed.reason ?? "unavailable";
          break;
        }
        gbp.push(...group.copies);
      }
      if (failure) gc = unavailableGc(failure);
      else if (!owners) gc = unavailableGc("no_recorded_payments");
      else {
        const total = buildFinancialsIncome(0, gbp);
        gc = total.available
          ? {
              status: "available",
              reason: null,
              grossMinor: total.gcGrossMinor,
              vatMinor: total.gcVatMinor,
              exVatMinor: total.gcExVatMinor,
              paymentCount: total.paymentCount,
              excludedNonGbpPaymentCount: excluded,
            }
          : unavailableGc(total.reason ?? "unavailable");
      }
    } catch (error) {
      gc = unavailableGc(safeReason(error));
    }
  }
  let commission: RecordedFinanceAggregate["commission"];
  if (!evidence.commissions.ok)
    commission = unavailableCommission(evidence.commissions.reason);
  else {
    try {
      const rows = evidence.commissions.rows;
      if (!Array.isArray(rows)) throw new Error("unavailable");
      if (rows.length > FINANCIALS_EVENT_LIMIT)
        throw new Error("too_many_events");
      let total = BigInt(0),
        invalid = false;
      for (const row of rows) {
        if (!row) throw new Error("invalid_date_evidence");
        if (!within(millis(row.createdAt))) continue;
        if (typeof row.jlt20 !== "string" && typeof row.jlt20 !== "number") {
          invalid = true;
          continue;
        }
        const parsed = buildFinancialsIncome(row.jlt20, []);
        if (!parsed.available || parsed.commissionMinor === null) {
          invalid = true;
          continue;
        }
        total += BigInt(parsed.commissionMinor);
      }
      commission =
        invalid || !Number.isSafeInteger(Number(total))
          ? unavailableCommission("invalid_commission")
          : { status: "available", reason: null, minor: Number(total) };
    } catch (error) {
      commission = unavailableCommission(safeReason(error));
    }
  }
  return { gc, commission };
}
