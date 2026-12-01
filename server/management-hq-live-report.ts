import type { HqReport, HqReportOptions } from "../shared/management-hq-report";
import type { HqWireMemberLink } from "../shared/management-hq-wire";
import { getHqReport, type HqIdentityDirectory } from "./management-hq-engine";
import { createPortalHqImplementedDirectory } from "./management-hq-identity";
import type { HqImplementedState } from "./management-hq-ingestion";
import type { HqLiveConfigurationStatus } from "./management-hq-live-config";

/** Only a single report owns this cache. Rejections propagate; never salvage a failed merge. */
export function memoizeHqReportDirectory(
  directory: HqIdentityDirectory,
  guard?: () => Promise<void>
): HqIdentityDirectory {
  const guarded = <T>(work: () => Promise<T>): Promise<T> => {
    if (!guard) return work();
    return (async () => {
      await guard();
      try {
        return await work();
      } finally {
        await guard();
      }
    })();
  };
  const memo = (
    resolve: NonNullable<HqIdentityDirectory["resolveCurrentOwner"]>
  ) => {
    const links = new Map<string, ReturnType<typeof resolve>>();
    return (link: HqWireMemberLink) => {
      const key = JSON.stringify(link);
      if (!links.has(key))
        links.set(
          key,
          guarded(() => resolve(link))
        );
      return links.get(key)!;
    };
  };
  return {
    resolve: evidence => guarded(() => directory.resolve(evidence)),
    ...(directory.resolveCurrentOwner
      ? {
          resolveCurrentOwner: memo(link =>
            directory.resolveCurrentOwner!(link)
          ),
        }
      : {}),
    ...(directory.resolveAssignedStaff
      ? {
          resolveAssignedStaff: memo(link =>
            directory.resolveAssignedStaff!(link)
          ),
        }
      : {}),
  };
}

export async function getHqLiveReport(
  state: HqImplementedState,
  db: unknown,
  range: { year: number; month?: number },
  guard?: () => Promise<void>,
  options?: HqReportOptions,
  directory?: HqIdentityDirectory
): Promise<HqReport> {
  // The real existing-person directory is mandatory. No fixture directory in live mode.
  const report = await getHqReport(
    state,
    memoizeHqReportDirectory(
      directory ?? createPortalHqImplementedDirectory(db, undefined, guard),
      guard
    ),
    range,
    options
  );
  if (report.status !== "available") throw new Error("HQ_REPORT_UNAVAILABLE");
  return report;
}

/** Saved metadata from the strongly validated publication is the only source
 * freshness evidence. Reading/unchecked dashboard status cannot make it newer.
 * Operational successful-check/publication clocks are unavailable in this read,
 * not replaced with source timestamps or now. Certification is added by the
 * router only after its final exact publication-anchor comparison succeeds.
 */
export function withHqLiveReportMetadata(
  report: HqReport,
  state: HqImplementedState,
  configuration: Pick<
    HqLiveConfigurationStatus,
    "configured" | "readEnabled" | "freshnessSeconds"
  >,
  nowMs = Date.now()
): HqReport {
  const metadata = state.metadata;
  const from = Date.parse(metadata.sourceObservationWindow.from);
  const to = Date.parse(metadata.sourceObservationWindow.to);
  const published = Date.parse(metadata.publishedAt);
  if (
    !configuration.configured ||
    !configuration.readEnabled ||
    !Number.isSafeInteger(state.version) ||
    state.version < 1 ||
    !Number.isFinite(nowMs) ||
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    !Number.isFinite(published) ||
    from > to ||
    to > published ||
    !Number.isSafeInteger(metadata.sourceAgeSeconds) ||
    metadata.sourceAgeSeconds < 0 ||
    typeof metadata.stale !== "boolean"
  )
    throw new Error("HQ_REPORT_UNAVAILABLE");
  const target = Math.min(
    metadata.freshnessTargetSeconds,
    configuration.freshnessSeconds
  );
  const age = Math.min(
    Number.MAX_SAFE_INTEGER,
    Math.max(
      0,
      Math.floor((nowMs - to) / 1000),
      metadata.sourceAgeSeconds +
        Math.floor(Math.max(0, nowMs - published) / 1000)
    )
  );
  if (!Number.isSafeInteger(target) || target < 1 || !Number.isSafeInteger(age))
    throw new Error("HQ_REPORT_UNAVAILABLE");
  return {
    ...report,
    sourceMode: "live",
    liveReady: false,
    sourceAgeSeconds: age,
    freshnessTargetSeconds: target,
    stale: metadata.stale || age > target,
    stateVersion: state.version,
    lastSuccessfulCheckAt: null,
    lastPublishedAt: null,
    limitations: report.limitations.map(note =>
      note ===
      "Implemented 1.0.0 source projection; offline local examples only, no verified live deployment."
        ? "Orbit reporting import through production wiring; live semantic acceptance is not yet verified."
        : note
    ),
  };
}
