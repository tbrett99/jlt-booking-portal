import {
  createHqComparisonCalendar,
  hqComparisonWithinBounds,
  hqComparisonsInput,
  HQ_COMPARISON_COHORT_LABEL,
  HQ_COMPARISON_OPEN_LABEL,
  type HqComparisonChange,
  type HqComparisonMetric,
  type HqComparisonPeriod,
  type HqComparisons,
  type HqComparisonsInput,
  type HqComparisonSource,
} from "../shared/management-hq-comparisons";
import type { HqMoneyCoverage } from "../shared/management-hq-report";
import { staffWorkLondonMidnight } from "../shared/staff-workload-periods";
import type { HqImplementedState } from "./management-hq-ingestion";
import {
  getHqComparisonTotals,
  hqDecimal,
  hqPennies,
  type HqIdentityDirectory,
} from "./management-hq-engine";
import { hqReadDeadline } from "./management-hq-read-deadline";

export const HQ_COMPARISON_LIMITS = Object.freeze({
  periods: 5,
  outputBytes: 64 * 1024,
});
export interface HqComparisonsReadDependencies {
  /** One cold-validated publication supplied by withHqGrowthPublication. */
  state: HqImplementedState;
  /** Real strict existing-person directory; sample/fallback inference is forbidden. */
  directory: HqIdentityDirectory;
  guard: () => Promise<void>;
  now?: Date;
  /** Fresh request-bound read-only status/config metadata, never an unbound second report. */
  source: {
    updateState: HqComparisonSource["updateState"];
    freshnessTargetSeconds?: number;
    sourceAgeSeconds?: number;
    stale?: boolean;
  };
}
const invalid = (): never => {
  throw new Error("HQ_COMPARISONS_INVALID_OR_OVER_CAP");
};
function instant(value: unknown): number {
  if (
    typeof value !== "string" ||
    value.length > 40 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value
    )
  )
    return invalid();
  const time = Date.parse(value);
  if (
    !Number.isFinite(time) ||
    new Date(`${value.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) !==
      value.slice(0, 10)
  )
    return invalid();
  return time;
}
function comparisonSource(
  deps: HqComparisonsReadDependencies,
  now: Date
): HqComparisonSource {
  const state = deps.state,
    m = state?.metadata,
    status = deps.source;
  if (
    !state ||
    state.wireVersion !== "1.0.0" ||
    state.scope !== "company_all_real_and_unattributed" ||
    !Number.isSafeInteger(state.version) ||
    state.version < 1 ||
    !m ||
    m.scope !== state.scope ||
    m.projectionVersion !== state.wireVersion ||
    !Number.isSafeInteger(m.generationId) ||
    m.generationId < 1 ||
    !Number.isFinite(now.getTime()) ||
    !status ||
    !["idle", "updating", "attention"].includes(status.updateState)
  )
    return invalid();
  const from = instant(m.sourceObservationWindow?.from),
    to = instant(m.sourceObservationWindow?.to),
    published = instant(m.publishedAt);
  if (
    from > to ||
    to > published ||
    published > now.getTime() ||
    typeof m.stale !== "boolean" ||
    !Number.isFinite(m.sourceAgeSeconds) ||
    m.sourceAgeSeconds < 0 ||
    !Number.isSafeInteger(m.freshnessTargetSeconds) ||
    m.freshnessTargetSeconds < 1 ||
    (status.freshnessTargetSeconds !== undefined &&
      (!Number.isSafeInteger(status.freshnessTargetSeconds) ||
        status.freshnessTargetSeconds < 1)) ||
    (status.sourceAgeSeconds !== undefined &&
      (!Number.isFinite(status.sourceAgeSeconds) ||
        status.sourceAgeSeconds < 0)) ||
    (status.stale !== undefined && typeof status.stale !== "boolean")
  )
    return invalid();
  const freshnessTargetSeconds = Math.min(
    m.freshnessTargetSeconds,
    status.freshnessTargetSeconds ?? m.freshnessTargetSeconds
  );
  const sourceAgeSeconds = Math.min(
    Number.MAX_SAFE_INTEGER,
    Math.max(
      m.sourceAgeSeconds + Math.floor((now.getTime() - published) / 1000),
      Math.floor((now.getTime() - to) / 1000),
      status.sourceAgeSeconds ?? 0
    )
  );
  return {
    publishedVersion: state.version,
    generationId: m.generationId,
    observedFrom: m.sourceObservationWindow.from,
    observedTo: m.sourceObservationWindow.to,
    publishedAt: m.publishedAt,
    sourceAgeSeconds,
    freshnessTargetSeconds,
    stale:
      m.stale ||
      status.stale === true ||
      sourceAgeSeconds > freshnessTargetSeconds,
    updateState: status.updateState,
  };
}
const safeCount = (value: number) => Number.isSafeInteger(value) && value >= 0;
const fullMoney = (value: HqMoneyCoverage) =>
  value.knownSum !== null &&
  [
    value.coveredCount,
    value.eligibleCount,
    value.missingCount,
    value.estimatedCount,
  ].every(safeCount) &&
  value.coveredCount === value.eligibleCount &&
  value.missingCount === 0 &&
  value.estimatedCount === 0;
/** Reporting arithmetic only, over engine-produced periods; no financial policy. */
export function compareHqComparisonMetric(
  current: HqComparisonPeriod,
  prior: HqComparisonPeriod,
  metric: HqComparisonMetric
): HqComparisonChange {
  const reasons: string[] = [];
  for (const [side, period] of [
    ["Current", current],
    ["Prior", prior],
  ] as const) {
    if (period.totals && !safeCount(period.totals.bookingCount)) invalid();
    if (period.status !== "available" || !period.totals)
      reasons.push(
        `${side} period unavailable: ${period.reason ?? "source unavailable"}.`
      );
    if (period.calendarState !== "completed")
      reasons.push(
        period.calendarState === "open"
          ? HQ_COMPARISON_OPEN_LABEL
          : `${side} period has not started.`
      );
    if (period.observation !== "reaches_period_end")
      reasons.push(
        `${side} period is not fully observed after its London end boundary (${period.observation}).`
      );
    if (metric !== "bookingCount" && period.totals) {
      if (!fullMoney(period.totals[metric]))
        reasons.push(
          `${side} ${metric === "grossSales" ? "gross sales" : "confirmed gross profit"} has missing, estimated or partial imported-cohort coverage.`
        );
      if (period.diagnostics?.grossSalesExclusionCount)
        reasons.push(
          `${side} period has explicit source gross-sales exclusions; count and finance populations differ.`
        );
      if (period.diagnostics?.unsupportedCurrencyCount)
        reasons.push(
          `${side} period includes unsupported or unverified currency.`
        );
    }
  }
  if (reasons.length || !current.totals || !prior.totals)
    return {
      status: "not_comparable",
      delta: null,
      percent: null,
      reasons: Array.from(new Set(reasons)),
    };
  const c =
    metric === "bookingCount"
      ? BigInt(current.totals.bookingCount)
      : hqPennies(current.totals[metric].knownSum!);
  const p =
    metric === "bookingCount"
      ? BigInt(prior.totals.bookingCount)
      : hqPennies(prior.totals[metric].knownSum!);
  const delta = c - p;
  if (p === BigInt(0)) reasons.push("No percentage for zero baseline.");
  if (p < BigInt(0)) reasons.push("No percentage for negative baseline.");
  return {
    status: "cohort_change",
    delta: metric === "bookingCount" ? delta.toString() : hqDecimal(delta),
    percent:
      p > BigInt(0)
        ? {
            numerator: (delta * BigInt(100)).toString(),
            denominator: p.toString(),
          }
        : null,
    reasons,
  };
}

/** No providers, stores, SQL, cache or writes. Caller MUST wrap this in the strong
 * publication/anchor helper. Guard denials permanently latch and a timeout abandons
 * the result and blocks all follow-on directory reads, not just the final response.
 */
export async function readHqComparisons(
  input: HqComparisonsInput,
  deps: HqComparisonsReadDependencies
): Promise<HqComparisons> {
  const parsed = hqComparisonsInput.parse(input);
  if (typeof deps.guard !== "function") invalid();
  const now = deps.now ? new Date(deps.now) : new Date();
  let settled = false,
    denied = false,
    failure: unknown;
  const guard = async () => {
    if (denied) throw failure;
    if (settled) throw new Error("HQ_COMPARISONS_REQUEST_SETTLED");
    try {
      await deps.guard();
    } catch (error) {
      denied = true;
      failure = error;
      throw error;
    }
    if (settled) throw new Error("HQ_COMPARISONS_REQUEST_SETTLED");
  };
  const around = async <T>(work: () => Promise<T>): Promise<T> => {
    await guard();
    try {
      return await hqReadDeadline(work);
    } finally {
      await guard();
    }
  };
  try {
    await guard();
    const source = comparisonSource(deps, now);
    const calendar = createHqComparisonCalendar(parsed, now);
    const directory = deps.directory;
    if (
      !directory ||
      typeof directory.resolve !== "function" ||
      typeof directory.resolveCurrentOwner !== "function" ||
      typeof directory.resolveAssignedStaff !== "function"
    )
      invalid();
    // Source-link candidate/coherence checks still run for EVERY booking in the
    // shared engine. Only identical awaited directory work is request-memoized.
    const memo = (
      resolve: NonNullable<HqIdentityDirectory["resolveCurrentOwner"]>
    ) => {
      const links = new Map<string, ReturnType<typeof resolve>>();
      return (link: Parameters<typeof resolve>[0]) => {
        const key = JSON.stringify(link);
        if (!links.has(key))
          links.set(
            key,
            around(() => resolve(link))
          );
        return links.get(key)!;
      };
    };
    const strictDirectory: HqIdentityDirectory = {
      resolve: evidence => around(() => directory.resolve(evidence)),
      resolveCurrentOwner: memo(link => directory.resolveCurrentOwner!(link)),
      resolveAssignedStaff: memo(link => directory.resolveAssignedStaff!(link)),
    };
    const reduced = await around(() =>
      getHqComparisonTotals(
        deps.state,
        strictDirectory,
        calendar.periods.filter(hqComparisonWithinBounds),
        guard
      )
    );
    const periods: HqComparisonPeriod[] = calendar.periods.map(period => {
      const data = reduced.find(value => value.id === period.id);
      if (!data)
        return {
          ...period,
          status: "unavailable",
          reason: "PERIOD_OUTSIDE_APPROVED_REPORTING_YEARS",
          totals: null,
          diagnostics: null,
          observation: "unavailable",
          historyCoverage: "unknown",
          warnings: [
            "This comparator is outside the approved 2000–2100 reporting years; no outside-range query was made.",
          ],
        };
      const end = staffWorkLondonMidnight(period.toExclusive).getTime();
      const observation =
        period.calendarState !== "completed"
          ? "period_not_closed"
          : instant(source.observedTo) < end
            ? "before_period_end"
            : instant(source.observedFrom) < end
              ? "straddles_period_end"
              : "reaches_period_end";
      const warnings: string[] = [];
      if (period.calendarState === "open")
        warnings.push(HQ_COMPARISON_OPEN_LABEL);
      if (period.calendarState === "not_started")
        warnings.push(
          "Period has not started; any future-dated source records do not establish elapsed activity."
        );
      if (observation === "before_period_end")
        warnings.push(
          "The saved source observation does not reach this period end; differences are withheld."
        );
      if (observation === "straddles_period_end")
        warnings.push(
          "Per-page source observation straddles this period end; a completed run is not a run-wide snapshot. Differences are withheld."
        );
      if (data.diagnostics.undatedSourceCount)
        warnings.push(
          "Undated source bookings cannot be allocated to any period; whole-source count shown separately."
        );
      if (data.diagnostics.grossSalesExclusionCount)
        warnings.push(
          "Explicit source gross-sales veto retained; active counts and financial populations differ."
        );
      if (data.diagnostics.unsupportedCurrencyCount)
        warnings.push(
          "Unsupported or unverified currency is excluded from GBP financial sums."
        );
      return {
        ...period,
        status: "available",
        reason: null,
        totals: data.totals,
        diagnostics: data.diagnostics,
        observation,
        historyCoverage: "unknown",
        warnings,
      };
    });
    const comparisons = calendar.pairs.map(pair => {
      const current = periods.find(p => p.id === pair.currentId)!,
        prior = periods.find(p => p.id === pair.priorId)!;
      return {
        ...pair,
        metrics: {
          bookingCount: compareHqComparisonMetric(
            current,
            prior,
            "bookingCount"
          ),
          grossSales: compareHqComparisonMetric(current, prior, "grossSales"),
          grossProfit: compareHqComparisonMetric(current, prior, "grossProfit"),
        },
      };
    });
    const warnings = [
      HQ_COMPARISON_COHORT_LABEL,
      "Current restated values, not an amendment/event ledger. Source amendments restate the original selected reporting-date cohort.",
      "Business-history coverage is unknown; observation dates do not establish historical inception or completeness.",
      "Source observation is per-page, not a run-wide point-in-time snapshot. Active sales are not earned income or settled cash; confirmed profit uses a narrower source-eligible population. Current-owner membership, if resolved, is provisional and not original-seller history.",
    ];
    if (source.stale)
      warnings.push(
        "Saved Orbit publication is stale; dated cohort values are shown with no freshness guarantee."
      );
    if (source.updateState === "updating")
      warnings.push(
        "Source update in progress; using one last complete verified publication."
      );
    if (source.updateState === "attention")
      warnings.push(
        "Source needs attention; values belong only to the displayed verified publication."
      );
    if (parsed.month === undefined)
      warnings.push("Choose a month for month-to-month comparisons.");
    const result: HqComparisons = {
      status: "available",
      reason: null,
      input: parsed,
      calculatedAt: now.toISOString(),
      source,
      periods,
      comparisons,
      warnings,
    };
    if (
      periods.length > HQ_COMPARISON_LIMITS.periods ||
      Buffer.byteLength(JSON.stringify(result)) >
        HQ_COMPARISON_LIMITS.outputBytes
    )
      invalid();
    await guard();
    return result;
  } finally {
    settled = true;
  }
}
