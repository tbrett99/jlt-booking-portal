import { and, eq, gte, lt, or } from "drizzle-orm";
import { remittanceBatches, remittanceLines } from "../drizzle/schema";
import {
  buildFinancialsIncome,
  buildFinancialsIncomeFromEvidence,
  FINANCIALS_EVENT_LIMIT,
  type FinancialsCommissionEvidence,
  type FinancialsPaymentEvidence,
} from "../shared/financials-income";
import {
  createHqPortalFinanceResult,
  hqPortalFinanceInput,
  type HqPortalFinanceInput,
  type HqPortalFinanceResult,
  type HqPortalFinanceValues,
  type HqPortalFinanceReason,
} from "../shared/management-hq-portal-finance";
import { readHqGoCardlessWindows } from "./management-hq-gocardless-windows";
import { hqReadDeadline } from "./management-hq-read-deadline";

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
type FinanceWindow = HqPortalFinanceValues & {
  from: string;
  to: string | null;
};
type Source = "gc" | "commission";
const SAFE_PROVIDER_REASONS = [
  "history_unavailable",
  "provider_timeout",
  "provider_unavailable",
  "provider_not_configured",
  "invalid_payout_evidence",
  "too_many_events",
] as const;
type SafeProviderReason = (typeof SAFE_PROVIDER_REASONS)[number];
type PaymentRead = {
  payments: HqPortalFinancePayment[];
  unavailableRanges: Array<
    HqPortalFinanceRange & { reason: SafeProviderReason }
  >;
};
type ReadResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: HqPortalFinanceReason };

function windowsFor(result: HqPortalFinanceResult): FinanceWindow[] {
  const windows: FinanceWindow[] = [];
  for (const month of result.months) {
    windows.push(month);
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
/** One SELECT is a coherent, bounded local source read. There is deliberately no
 * shared transaction, fallback retry, or local GC payment-event query. */
async function readCommissions(
  options: HqPortalFinanceOptions,
  ranges: HqPortalFinanceRange[]
): Promise<HqPortalFinanceCommission[]> {
  if (options.readers?.commissions) return options.readers.commissions(ranges);
  return options.db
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
    .limit(FINANCIALS_EVENT_LIMIT + 1);
}
function millis(value: unknown): number {
  if (
    !(value instanceof Date) &&
    !(
      typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
    )
  )
    throw new Error("invalid_date_evidence");
  const date = new Date(value as string | Date);
  if (!Number.isFinite(date.getTime()))
    throw new Error("invalid_date_evidence");
  // Reject calendar normalization (e.g. 30 February), and naive/local strings.
  if (
    typeof value === "string" &&
    date.toISOString() !==
      (value.includes(".") ? value : value.replace(/Z$/, ".000Z"))
  )
    throw new Error("invalid_date_evidence");
  return date.getTime();
}
function safeReason(error: unknown, source: Source): HqPortalFinanceReason {
  const token = error instanceof Error ? error.message : null;
  const common: HqPortalFinanceReason[] = [
    "too_many_events",
    "invalid_date_evidence",
  ];
  if (
    token &&
    [...common, ...(source === "gc" ? SAFE_PROVIDER_REASONS : [])].includes(
      token as HqPortalFinanceReason
    )
  )
    return token as HqPortalFinanceReason;
  return source === "gc" ? "provider_unavailable" : "unavailable";
}
async function capture<T>(
  read: () => Promise<T>,
  source: Source
): Promise<ReadResult<T>> {
  try {
    return { ok: true, value: await read() };
  } catch (error) {
    return { ok: false, reason: safeReason(error, source) };
  }
}
function overall(window: FinanceWindow) {
  window.status =
    window.gcStatus === "available" && window.commissionStatus === "available"
      ? "available"
      : "unavailable";
  window.reason = window.gcReason ?? window.commissionReason ?? null;
}
function withholdWindow(
  window: FinanceWindow,
  source: Source,
  reason: HqPortalFinanceReason
) {
  if (source === "gc") {
    Object.assign(window, {
      gcStatus: "unavailable",
      gcReason: reason,
      gcGrossMinor: null,
      gcVatMinor: null,
      gcExVatMinor: null,
      paymentCount: null,
    });
  } else {
    delete window.commissionByCurrency;
    Object.assign(window, {
      commissionStatus: "unavailable",
      commissionReason: reason,
      commissionMinor: null,
    });
  }
  overall(window);
}
function withhold(
  result: HqPortalFinanceResult,
  source: Source,
  reason: HqPortalFinanceReason
) {
  for (const window of windowsFor(result)) {
    if (window.to) withholdWindow(window, source, reason);
  }
}
interface PaymentGroup {
  times: Set<number>;
  copies: FinancialsPaymentEvidence[];
  reason: HqPortalFinanceReason | null;
}
function aggregatePayments(
  result: HqPortalFinanceResult,
  ranges: HqPortalFinanceRange[],
  read: PaymentRead
) {
  const { payments, unavailableRanges } = read;
  if (!Array.isArray(payments) || !Array.isArray(unavailableRanges))
    throw new Error("invalid_payout_evidence");
  if (payments.length > FINANCIALS_EVENT_LIMIT)
    throw new Error("too_many_events");
  const withinRead = (at: number) =>
    ranges.some(r => at >= r.from.getTime() && at < r.to.getTime());
  // Validate the source completely before mutating any of its windows.
  const unavailable = unavailableRanges.map(range => {
    // Provider failure metadata is evidence too: reject unknown tokens, bad
    // dates and ranges spanning unread gaps before trusting any source window.
    try {
      if (!range || !SAFE_PROVIDER_REASONS.includes(range.reason))
        throw new Error("invalid_payout_evidence");
      const from = millis(range.from),
        to = millis(range.to);
      if (
        from >= to ||
        !ranges.some(r => from >= r.from.getTime() && to <= r.to.getTime())
      )
        throw new Error("invalid_payout_evidence");
      return { from, to, reason: range.reason };
    } catch {
      throw new Error("invalid_payout_evidence");
    }
  });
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
  for (const window of windowsFor(result)) {
    if (!window.to) continue;
    const from = Date.parse(window.from),
      to = Date.parse(window.to);
    const failedRange = unavailable.find(
      range => range.from < to && range.to > from
    );
    if (failedRange) {
      withholdWindow(window, "gc", failedRange.reason);
      continue;
    }
    const inWindow = (at: number) => at >= from && at < to;
    const events: FinancialsPaymentEvidence[] = [];
    let conflict: HqPortalFinanceReason | null = null;
    for (const group of Array.from(grouped.values())) {
      if (!Array.from(group.times).some(inWindow)) continue;
      if (group.reason) {
        conflict = group.reason;
        break;
      }
      events.push(...group.copies);
    }
    const income = conflict
      ? null
      : buildFinancialsIncomeFromEvidence([], events);
    if (!income?.available) {
      withholdWindow(window, "gc", conflict ?? income?.reason ?? "unavailable");
      continue;
    }
    Object.assign(window, {
      gcStatus: "available",
      gcReason: null,
      gcGrossMinor: income.gcGrossMinor,
      gcVatMinor: income.gcVatMinor,
      gcExVatMinor: income.gcExVatMinor,
      paymentCount: income.paymentCount,
    });
    overall(window);
  }
}
/** No conversion or cross-currency netting: the legacy GBP helper is used only
 * as an exact decimal-to-minor parser for each native recorded amount. All rows
 * must validate before ANY subtotal is published, including zero/negative rows. */
function nativeCommissionSubtotals(
  commissions: FinancialsCommissionEvidence[]
): HqPortalFinanceValues["commissionByCurrency"] {
  const totals = new Map<string, bigint>();
  for (const row of commissions) {
    if (
      !row ||
      typeof row.currency !== "string" ||
      !/^[A-Z]{3}$/.test(row.currency) ||
      (typeof row.jlt20 !== "string" && typeof row.jlt20 !== "number")
    )
      return undefined;
    const parsed = buildFinancialsIncome(row.jlt20, []);
    if (!parsed.available || parsed.commissionMinor === null) return undefined;
    totals.set(
      row.currency,
      (totals.get(row.currency) ?? BigInt(0)) + BigInt(parsed.commissionMinor)
    );
    if (totals.size > 8) return undefined;
  }
  if (
    !totals.size ||
    !Array.from(totals.keys()).some(currency => currency !== "GBP")
  )
    return undefined;
  if (
    !Array.from(totals.values()).every(total =>
      Number.isSafeInteger(Number(total))
    )
  )
    return undefined;
  return Array.from(totals)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, minor]) => ({ currency, minor: Number(minor) }));
}
function aggregateCommissions(
  result: HqPortalFinanceResult,
  ranges: HqPortalFinanceRange[],
  commissions: HqPortalFinanceCommission[]
) {
  if (!Array.isArray(commissions)) throw new Error("unavailable");
  if (commissions.length > FINANCIALS_EVENT_LIMIT)
    throw new Error("too_many_events");
  const dated = commissions.map(row => {
    const at = millis(row.createdAt);
    if (!ranges.some(r => at >= r.from.getTime() && at < r.to.getTime()))
      throw new Error("invalid_date_evidence");
    return { at, evidence: { jlt20: row.jlt20, currency: row.currency } };
  });
  for (const window of windowsFor(result)) {
    if (!window.to) continue;
    const from = Date.parse(window.from),
      to = Date.parse(window.to);
    const evidence = dated
      .filter(row => row.at >= from && row.at < to)
      .map(row => row.evidence);
    const income = buildFinancialsIncomeFromEvidence(evidence, []);
    if (!income.available) {
      withholdWindow(window, "commission", income.reason ?? "unavailable");
      if (income.reason === "non_gbp_income") {
        const breakdown = nativeCommissionSubtotals(evidence);
        if (breakdown) window.commissionByCurrency = breakdown;
      }
      continue;
    }
    Object.assign(window, {
      commissionStatus: "available",
      commissionReason: null,
      commissionMinor: income.commissionMinor,
    });
    overall(window);
  }
}
/** Independent paid-out provider evidence and recorded local jlt20 commission.
 * Neither series establishes bank cash, complete MRR, settlement or profit, and
 * failure/limits in one source must never erase valid evidence in the other. */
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
    // Another concurrent provider guard may already have latched a denial.
    assertAuthority();
  };
  const guardedRead = async <T>(read: () => Promise<T>): Promise<T> => {
    await guard();
    try {
      return await read();
    } finally {
      // A failed source still requires a post-await authority/config check.
      await guard();
    }
  };
  await guard();
  // Production cutoffs are truthful five-minute cache boundaries. Explicit test
  // clocks retain their exact instant, including milliseconds and DST edges.
  const asOf =
    options.now?.() ?? new Date(Math.floor(Date.now() / 300_000) * 300_000);
  const result = createHqPortalFinanceResult(input, asOf);
  if (!options.readers?.payments)
    result.gcSource = "gocardless_paid_out_events";
  const ranges = rangesFor(result);
  if (ranges.length) {
    // Reads are independent; every await is guarded, including source failures.
    // A denied concurrent guard prevents any not-yet-started read or retry.
    const commissionRead = capture(
      () =>
        guardedRead(() =>
          hqReadDeadline(() => {
            assertAuthority();
            return readCommissions(options, ranges);
          }, 8_000)
        ),
      "commission"
    );
    const paymentRead = capture<PaymentRead>(
      () =>
        guardedRead(async () =>
          options.readers?.payments
            ? {
                payments: await options.readers.payments(ranges),
                unavailableRanges: [],
              }
            : readHqGoCardlessWindows(ranges, {
                guard,
                now: () => new Date(result.asOf),
              })
        ),
      "gc"
    );
    const [payments, commissions] = await Promise.all([
      paymentRead,
      commissionRead,
    ]);
    await guard();
    if (payments.ok) {
      try {
        aggregatePayments(result, ranges, payments.value);
      } catch (error) {
        withhold(result, "gc", safeReason(error, "gc"));
      }
    } else withhold(result, "gc", payments.reason);
    if (commissions.ok) {
      try {
        aggregateCommissions(result, ranges, commissions.value);
      } catch (error) {
        withhold(result, "commission", safeReason(error, "commission"));
      }
    } else withhold(result, "commission", commissions.reason);
  }
  // The fixed, aggregate-only DTO has a strict response budget; never leak rows
  // or arbitrary error messages if this contract is changed in the future.
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > 32_768)
    throw new Error("FINANCE_UNAVAILABLE");
  await guard();
  return result;
}
