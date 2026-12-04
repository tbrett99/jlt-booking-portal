import {
  incomeHistoryFloor,
  londonDate,
  londonMidnight,
} from "../shared/gocardless-income-report";
import {
  hqGoCardlessPayoutFingerprint,
  readHqGoCardlessPayments,
} from "./management-hq-gocardless";

type Range = { from: Date; to: Date };
type Payment = Awaited<
  ReturnType<typeof readHqGoCardlessPayments>
>["payments"][number];
export type HqGoCardlessUnavailableReason =
  | "history_unavailable"
  | "provider_not_configured"
  | "provider_timeout"
  | "provider_unavailable"
  | "too_many_events"
  | "invalid_payout_evidence";
export type HqGoCardlessWindowsResult = {
  payments: Payment[];
  unavailableRanges: (Range & { reason: HqGoCardlessUnavailableReason })[];
};
type Options = { guard: () => Promise<void>; now?: () => Date };
const TOTAL_MS = 20_000;
// Provider work stops early enough for fresh asynchronous post/final authority
// checks. Exhausting provider time is an unavailable window, not a denial.
const AUTHORITY_HEADROOM_MS = 1_000;
const READ_MS = 12_000;
const MAX_PAYMENTS = 20_000;
const CONCURRENCY = 3;
const bindingKeys = [
  "GOCARDLESS_ACCESS_TOKEN",
  "GOCARDLESS_ENVIRONMENT",
  "DATABASE_URL",
  "DRIZZLE_DATABASE_URL",
  "MYSQL_URL",
  "DB_HOST",
  "TEST_DATABASE_URL",
] as const;
const providerReasons = new Set<HqGoCardlessUnavailableReason>([
  "provider_not_configured",
  "provider_timeout",
  "provider_unavailable",
  "too_many_events",
  "invalid_payout_evidence",
]);
function reason(error: unknown): HqGoCardlessUnavailableReason {
  return error instanceof Error &&
    providerReasons.has(error.message as HqGoCardlessUnavailableReason)
    ? (error.message as HqGoCardlessUnavailableReason)
    : "provider_unavailable";
}

function normalize(ranges: readonly Range[]) {
  const cuts = new Set<number>();
  const sorted = ranges
    .map(({ from, to }) => {
      if (
        !(from instanceof Date) ||
        !(to instanceof Date) ||
        !Number.isFinite(from.getTime()) ||
        !Number.isFinite(to.getTime()) ||
        from >= to
      )
        throw new Error("invalid_payout_evidence");
      cuts.add(from.getTime());
      cuts.add(to.getTime());
      return { from: new Date(from), to: new Date(to) };
    })
    .sort((a, b) => a.from.getTime() - b.from.getTime());
  const union: Range[] = [];
  for (const range of sorted) {
    const last = union[union.length - 1];
    if (last && range.from <= last.to) {
      if (range.to > last.to) last.to = range.to;
    } else union.push(range);
  }
  return { union, cuts: Array.from(cuts).sort((a, b) => a - b) };
}

/** Exact half-open London months, retaining input comparison-fragment edges. */
function split(range: Range, cuts: number[]): Range[] {
  const edges = new Set<number>([range.from.getTime(), range.to.getTime()]);
  for (const cut of cuts)
    if (cut > range.from.getTime() && cut < range.to.getTime()) edges.add(cut);
  const [year, month] = londonDate(range.from).split("-").map(Number);
  const next = new Date(0);
  next.setUTCFullYear(year, month, 1);
  next.setUTCHours(0, 0, 0, 0);
  for (;;) {
    const boundary = londonMidnight(next.toISOString().slice(0, 10)).getTime();
    if (boundary >= range.to.getTime()) break;
    if (boundary > range.from.getTime()) edges.add(boundary);
    next.setUTCMonth(next.getUTCMonth() + 1);
  }
  const sorted = Array.from(edges).sort((a, b) => a - b);
  return sorted.slice(1).map((to, index) => ({
    from: new Date(sorted[index]),
    to: new Date(to),
  }));
}

/** No retries, identity enrichment, raw/in-flight cache, or writes. Only complete
 * exact windows survive; one provider failure cannot erase other months. */
export async function readHqGoCardlessWindows(
  ranges: readonly Range[],
  options: Options
): Promise<HqGoCardlessWindowsResult> {
  const deadline = performance.now() + TOTAL_MS;
  const readDeadline = deadline - AUTHORITY_HEADROOM_MS;
  // Request-local only; never cache/disclose credentials or database bindings.
  // All monthly reads must share the exact original account/source scope.
  const binding = bindingKeys.map(key => process.env[key]);
  // This latch is deliberately independent of error messages: even a guard
  // throwing a provider-looking error must reject the entire coordinator.
  let denial: { error: unknown } | undefined;
  const assertAuthority = () => {
    if (denial) throw denial.error;
    if (bindingKeys.some((key, index) => process.env[key] !== binding[index])) {
      denial = { error: new Error("provider_not_configured") };
      throw denial.error;
    }
  };
  const guard = async () => {
    assertAuthority();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (performance.now() >= deadline) throw new Error("provider_timeout");
      await Promise.race([
        Promise.resolve().then(async () => {
          assertAuthority();
          if (performance.now() >= deadline)
            throw new Error("provider_timeout");
          try {
            await options.guard();
          } catch (error) {
            denial ??= { error };
            throw denial.error;
          }
          assertAuthority();
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("provider_timeout")),
            Math.max(0, deadline - performance.now())
          );
        }),
      ]);
      assertAuthority();
    } catch (error) {
      denial ??= { error };
      throw denial.error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  await guard();
  try {
    // One wall-clock snapshot keeps every monthly archive floor identical;
    // elapsed deadlines and the provider's cache remain strictly monotonic.
    const now = new Date(options.now?.() ?? new Date());
    if (!Number.isFinite(now.getTime()))
      throw new Error("invalid_payout_evidence");
    const floor = londonMidnight(incomeHistoryFloor(now));
    const { union, cuts } = normalize(ranges);
    const unavailableRanges: HqGoCardlessWindowsResult["unavailableRanges"] =
      [];
    const windows: Range[] = [];
    for (const range of union) {
      if (range.from < floor)
        unavailableRanges.push({
          from: new Date(range.from),
          to: new Date(Math.min(range.to.getTime(), floor.getTime())),
          reason: "history_unavailable",
        });
      if (range.to > floor)
        windows.push(
          ...split(
            {
              from: new Date(Math.max(range.from.getTime(), floor.getTime())),
              to: new Date(range.to),
            },
            cuts
          )
        );
    }
    windows.sort((a, b) => b.from.getTime() - a.from.getTime());
    const outcomes: (
      | { payments: Payment[] }
      | { reason: HqGoCardlessUnavailableReason }
    )[] = [];
    let next = 0;
    await Promise.all(
      Array.from(
        { length: Math.min(CONCURRENCY, windows.length) },
        async () => {
          while (next < windows.length) {
            assertAuthority();
            const index = next++;
            const range = windows[index];
            if (performance.now() >= readDeadline) {
              outcomes[index] = { reason: "provider_timeout" };
              continue;
            }
            await guard();
            // Floor rather than round up: no launched read receives a deadline
            // beyond the provider budget; final authority has reserved headroom.
            const remaining = Math.floor(readDeadline - performance.now());
            if (remaining <= 0) {
              outcomes[index] = { reason: "provider_timeout" };
              continue;
            }
            try {
              const result = await readHqGoCardlessPayments([range], {
                guard,
                now: () => new Date(now),
                budgetMs: Math.min(READ_MS, remaining),
              });
              await guard();
              outcomes[index] = { payments: result.payments };
              unavailableRanges.push(...result.unavailableRanges);
            } catch (error) {
              await guard();
              assertAuthority();
              outcomes[index] = { reason: reason(error) };
            }
          }
        }
      )
    );

    // Sanitized copies can recur across disjoint event windows. Do not double
    // count them, nor conceal conflicting copies in otherwise complete totals.
    const owners = new Map<string, { payment: Payment; indices: number[] }>();
    const conflicts = new Set<number>();
    outcomes.forEach((outcome, index) => {
      if (!("payments" in outcome)) return;
      for (const payment of outcome.payments) {
        const previous = owners.get(payment.paymentId);
        if (previous) {
          previous.indices.push(index);
          if (
            previous.payment.amount !== payment.amount ||
            previous.payment.currency !== payment.currency ||
            hqGoCardlessPayoutFingerprint(previous.payment) !==
              hqGoCardlessPayoutFingerprint(payment)
          )
            previous.indices.forEach(owner => conflicts.add(owner));
        } else owners.set(payment.paymentId, { payment, indices: [index] });
      }
    });
    // Mark every owner of a conflict, including matching copies encountered
    // after the first mismatch.
    for (const { indices } of Array.from(owners.values()))
      if (indices.some(index => conflicts.has(index)))
        indices.forEach(index => conflicts.add(index));
    const payments = new Map<string, Payment>();
    outcomes.forEach((outcome, index) => {
      let unavailable: HqGoCardlessUnavailableReason | undefined =
        conflicts.has(index)
          ? "invalid_payout_evidence"
          : "reason" in outcome
            ? outcome.reason
            : undefined;
      if (!unavailable && "payments" in outcome) {
        const additions = outcome.payments.filter(
          payment => !payments.has(payment.paymentId)
        );
        if (payments.size + additions.length > MAX_PAYMENTS)
          unavailable = "too_many_events";
        else
          for (const payment of outcome.payments) {
            const prior = payments.get(payment.paymentId);
            if (!prior || payment.occurredAt < prior.occurredAt)
              payments.set(payment.paymentId, { ...payment });
          }
      }
      if (unavailable)
        unavailableRanges.push({ ...windows[index], reason: unavailable });
    });
    return {
      payments: Array.from(payments.values()).sort(
        (a, b) =>
          a.occurredAt.localeCompare(b.occurredAt) ||
          a.paymentId.localeCompare(b.paymentId)
      ),
      unavailableRanges: unavailableRanges.sort(
        (a, b) => b.from.getTime() - a.from.getTime()
      ),
    };
  } finally {
    await guard();
  }
}
