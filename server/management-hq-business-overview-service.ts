import type {
  HqBusinessOverview,
  HqBusinessOverviewInput,
} from "../shared/management-hq-business-overview";
import type {
  HqLiveService,
  HqLiveStatusDto,
} from "./management-hq-live-service";
import { getHqLiveReport } from "./management-hq-live-report";
import { hqReadDeadline } from "./management-hq-read-deadline";
import { encodeHqLiveV2SyncAsync } from "./management-hq-storage-v2";
import { createHqCpuCheckpoint } from "./management-hq-cooperative";
import {
  HQ_OVERVIEW_CALCULATION_VERSION,
  hqOverviewCacheId,
  hqOverviewHash,
  sameHqOverviewAnchor,
  stripHqOverviewReport,
  validateHqOverviewDocument,
  type HqBusinessOverviewStore,
  type HqOverviewDocument,
  type HqOverviewPublicationAnchor,
} from "./management-hq-business-overview-store";

export interface HqOverviewBinding {
  /** Existing live config's private source fingerprint. Never returned to clients. */
  sourceFingerprint: string;
  /** SHA256 of exact raw settings, database/pool identity and mode. Must refresh
   * synchronously, not use a once-created frozen live configuration. */
  privateBindingHash: string;
}
/** Parent-only helper: include exact raw settings/DB binding and an opaque pool
 * identity if pools can change without DATABASE_URL changing. Never return it. */
export function hqOverviewPrivateBindingHash(
  env: NodeJS.ProcessEnv,
  databaseIdentity: string
): string {
  if (!databaseIdentity) throw new Error("HQ_OVERVIEW_BINDING_REQUIRED");
  return hqOverviewHash([
    "live-company-overview-v1",
    databaseIdentity,
    ...[
      "DATABASE_URL",
      "HQ_ORBIT_REPORTING_BASE_URL",
      "HQ_ORBIT_REPORTING_API_KEY",
      "HQ_PORTAL_SYNC_TOKEN",
      "HQ_LIVE_SYNC_ENABLED",
      "HQ_LIVE_READ_ENABLED",
      "HQ_LIVE_INTERVAL_SECONDS",
      "HQ_LIVE_FRESHNESS_SECONDS",
    ].map(k => env[k] ?? null),
  ]);
}
export interface HqBusinessOverviewServiceOptions {
  live: Pick<HqLiveService, "readPublished" | "readOverviewPublication"> & {
    getDashboardStatus(): Promise<HqLiveStatusDto>;
  };
  store: HqBusinessOverviewStore;
  /** Actual Portal DB used by the mandatory existing-person directory. */
  db: unknown;
  /** Caller-owned fresh authority/settings gate. No actors/closures cached. */
  guard: () => Promise<void>;
  binding: () => HqOverviewBinding;
  now?: () => number;
  readDeadlineMs?: number;
}
export interface HqBusinessOverviewService {
  read(input: HqBusinessOverviewInput): Promise<HqBusinessOverview>;
}
const safeHash = (s: unknown): s is string =>
  typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const unavailable = (reason: string): HqBusinessOverview => ({
  status: "unavailable",
  report: null,
  summaryBuiltAt: null,
  sourceVersion: null,
  cache: "built",
  reason,
  provisionalCurrentOwnerParticipationCount: null,
  provisionalActiveBookingOwnerCount: null,
});
const timestamp = (s: unknown): s is string =>
  typeof s === "string" && Number.isFinite(Date.parse(s));
// Only operational source-update failures may coexist with a complete saved
// publication. Binding, authority, persisted-state and semantic errors reject.
const safeUpdateErrors = new Set<HqLiveStatusDto["lastErrorCode"]>([
  "RATE_LIMITED",
  "TIMEOUT",
  "UNAVAILABLE",
  "TRANSPORT_FAILURE",
  "SOURCE_NOT_READY",
  "SOURCE_EXPIRED",
  "LEASE_LOST",
  "CAS_CONFLICT",
  // A rejected oversized update does not invalidate the last complete saved
  // publication. Exact anchor, persisted-document and authority checks below
  // still apply; this neither raises storage limits nor certifies freshness.
  "STATE_BYTE_CAP_EXCEEDED",
]);
function updatePending(status: HqLiveStatusDto): boolean {
  return (
    status.lastErrorCode !== null ||
    status.health === "backoff" ||
    status.health === "needs_attention" ||
    status.stageStatus === "running" ||
    status.stageStatus === "progress" ||
    status.stageStatus === "backoff" ||
    status.progress !== null
  );
}
function statusAdmits(
  status: HqLiveStatusDto,
  anchor: HqOverviewPublicationAnchor
): boolean {
  // Dashboard progress headers may be unchecked: they are ONLY a fail-closed
  // gate. No generation, dates, source age or financial values come from them.
  return (
    status.configured === true &&
    status.readEnabled === true &&
    status.configurationCode === null &&
    status.hasPublished === true &&
    Number.isSafeInteger(status.stateVersion) &&
    status.stateVersion! >= anchor.publishedVersion &&
    (status.lastErrorCode === null ||
      safeUpdateErrors.has(status.lastErrorCode)) &&
    (status.health !== "needs_attention" ||
      safeUpdateErrors.has(status.lastErrorCode)) &&
    (status.stageStatus !== "needs_attention" ||
      safeUpdateErrors.has(status.lastErrorCode)) &&
    status.health !== "disabled"
  );
}
function documentMatches(
  d: HqOverviewDocument,
  anchor: HqOverviewPublicationAnchor,
  binding: HqOverviewBinding,
  input: HqBusinessOverviewInput
): boolean {
  return (
    d.bindingHash === binding.privateBindingHash &&
    d.anchor.sourceFingerprint === binding.sourceFingerprint &&
    sameHqOverviewAnchor(d.anchor, anchor) &&
    d.report.filters.year === input.year &&
    d.report.filters.month === null
  );
}
function resultFor(
  d: HqOverviewDocument,
  cache: "saved" | "built",
  status: HqLiveStatusDto,
  nowMs: number,
  input: HqBusinessOverviewInput
): HqBusinessOverview {
  const metadata = d.metadata;
  const selected = input.month === undefined ? d : d.months[input.month - 1];
  // Advance only strongly proven publication dates/age, never unchecked headers.
  const age = Math.min(
    Number.MAX_SAFE_INTEGER,
    Math.max(
      0,
      Math.floor(
        (nowMs - Date.parse(metadata.sourceObservationWindow.to)) / 1000
      ),
      metadata.sourceAgeSeconds +
        Math.floor(Math.max(0, nowMs - Date.parse(metadata.publishedAt)) / 1000)
    )
  );
  const target = Math.min(
    metadata.freshnessTargetSeconds,
    status.freshnessTargetSeconds
  );
  if (!Number.isSafeInteger(age) || !Number.isSafeInteger(target) || target < 1)
    throw new Error("HQ_OVERVIEW_UNAVAILABLE");
  const pending = updatePending(status);
  return {
    status: "available",
    updateState:
      status.lastErrorCode !== null ||
      status.health === "backoff" ||
      status.health === "needs_attention"
        ? "attention"
        : pending
          ? "updating"
          : "idle",
    report: {
      ...structuredClone(selected.report),
      sourceAgeSeconds: age,
      freshnessTargetSeconds: target,
      stale: metadata.stale || age > target,
      limitations: [
        ...selected.report.limitations,
        ...(pending
          ? [
              "Source update is in progress or did not complete; showing the last complete, unchanged publication. Freshness is not certified.",
            ]
          : []),
      ],
      // These are observations, not source metadata/financial certification.
      lastSuccessfulCheckAt: timestamp(status.lastSuccessfulCheckAt)
        ? status.lastSuccessfulCheckAt
        : null,
      lastPublishedAt: timestamp(status.lastPublishedAt)
        ? status.lastPublishedAt
        : null,
    },
    summaryBuiltAt: d.summaryBuiltAt,
    sourceVersion: d.anchor.publishedVersion,
    cache,
    reason: null,
    provisionalCurrentOwnerParticipationCount:
      selected.provisionalCurrentOwnerParticipationCount,
    provisionalActiveBookingOwnerCount:
      selected.provisionalActiveBookingOwnerCount,
  };
}
/** No process cache/singleflight: each accepted request has its own authorization
 * latch. Durable results survive a browser unmount/new service instance. A cold
 * miss still does ONE full strong read, the entire existing report projection,
 * and real identity resolution. The compatible readPublished fallback adds a
 * canonical commitment pass; atomic readOverviewPublication skips that pass. No
 * cold-first-build or production SLA is claimed. One annual engine pass emits
 * all 12 months. Fixed 2000..2100 year IDs avoid year/month overwrite thrash;
 * only the requested year's document is built, never 101 years at once.
 * Warm reuse performs only fixed bounded SQL and cheap dashboard status calls.
 * Requests are not physically canceled; metadata deadlines abandon results only.
 */
export function createHqBusinessOverviewService(
  options: HqBusinessOverviewServiceOptions
): HqBusinessOverviewService {
  if (
    !options.db ||
    typeof options.guard !== "function" ||
    typeof options.binding !== "function" ||
    typeof options.live.getDashboardStatus !== "function"
  )
    throw new Error("HQ_OVERVIEW_DEPENDENCIES_REQUIRED");
  const timeout = options.readDeadlineMs ?? 10000;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 10000)
    throw new Error("HQ_OVERVIEW_INVALID_DEADLINE");
  const now = options.now ?? Date.now;
  return {
    async read(rawInput) {
      let input: HqBusinessOverviewInput;
      try {
        // Copy safe scalar inputs only. Parent additionally supplies its strict RPC schema.
        if (
          !rawInput ||
          Object.keys(rawInput).some(k => k !== "year" && k !== "month")
        )
          return unavailable("INVALID_QUERY");
        input = {
          year: rawInput.year,
          ...(rawInput.month === undefined ? {} : { month: rawInput.month }),
        };
        hqOverviewCacheId(input);
      } catch {
        return unavailable("INVALID_QUERY");
      }
      let denied = false;
      let denial: unknown;
      let binding: HqOverviewBinding | undefined;
      const current = (): HqOverviewBinding => {
        const b = options.binding();
        if (!safeHash(b.sourceFingerprint) || !safeHash(b.privateBindingHash))
          throw new Error("HQ_OVERVIEW_BINDING_CHANGED");
        if (
          binding &&
          (b.sourceFingerprint !== binding.sourceFingerprint ||
            b.privateBindingHash !== binding.privateBindingHash)
        )
          throw new Error("HQ_OVERVIEW_BINDING_CHANGED");
        return {
          sourceFingerprint: b.sourceFingerprint,
          privateBindingHash: b.privateBindingHash,
        };
      };
      const guard = async () => {
        // Once denied, restoration cannot authorize this suspended action.
        if (denied) throw denial;
        try {
          const opening = current();
          binding ??= opening;
          await options.guard();
          current();
        } catch (error) {
          if (!denied) {
            denied = true;
            denial = error;
          }
          throw denial;
        }
      };
      const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
        await guard();
        let result: T;
        try {
          result = await work();
        } finally {
          await guard();
        }
        return result!;
      };
      const status = () =>
        guarded(() =>
          hqReadDeadline(() => options.live.getDashboardStatus(), timeout)
        );
      const read = () =>
        guarded(() =>
          hqReadDeadline(
            () => options.store.read(input, binding!.sourceFingerprint),
            timeout
          )
        );
      try {
        await guard();
        const beforeStatus = await status();
        if (
          !beforeStatus.configured ||
          !beforeStatus.readEnabled ||
          !beforeStatus.hasPublished ||
          (beforeStatus.lastErrorCode !== null &&
            !safeUpdateErrors.has(beforeStatus.lastErrorCode))
        )
          return unavailable("SOURCE_UNAVAILABLE");
        const before = await read();
        if (!before.anchor || !statusAdmits(beforeStatus, before.anchor))
          return unavailable("SOURCE_CHANGED");
        if (before.document) {
          const document = validateHqOverviewDocument(before.document);
          if (documentMatches(document, before.anchor, binding!, input)) {
            const afterStatus = await status();
            const after = await read();
            await guard();
            if (
              !sameHqOverviewAnchor(before.anchor, after.anchor) ||
              !statusAdmits(afterStatus, before.anchor) ||
              !after.document ||
              hqOverviewHash(after.document) !== hqOverviewHash(document)
            )
              return unavailable("SOURCE_CHANGED");
            return resultFor(document, "saved", afterStatus, now(), input);
          }
        }
        // Only this read is allowed to establish financial provenance. No source
        // provider/reader, status-only certification, fixture fallback or fee math.
        const atomic =
          typeof options.live.readOverviewPublication === "function";
        const proof = atomic
          ? await guarded(() => options.live.readOverviewPublication!())
          : null;
        const state = atomic
          ? (proof?.state ?? null)
          : await guarded(() => options.live.readPublished());
        // New atomic readers bind the strongly read state to the exact stable
        // publication commitments. Legacy injected readers remain fail-closed
        // behind their original exact-root proof; neither path re-encodes state.
        if (
          atomic &&
          (!proof ||
            (proof.publishedSkeletonHash !== undefined ||
            proof.publishedGroupsHash !== undefined
              ? proof.publishedSkeletonHash !==
                  before.anchor.publishedSkeletonHash ||
                proof.publishedGroupsHash !== before.anchor.publishedGroupsHash
              : proof.syncVersion !== before.syncVersion ||
                proof.manifestHash !== before.manifestHash))
        )
          return unavailable("SOURCE_CHANGED");
        if (
          !state ||
          state.version !== before.anchor.publishedVersion ||
          hqOverviewHash({
            wireVersion: state.wireVersion,
            version: state.version,
            scope: state.scope,
            resumeCursor: state.resumeCursor,
            metadata: state.metadata,
          }) !== before.anchor.publishedSkeletonHash
        )
          return unavailable("SOURCE_CHANGED");
        // Metadata equality alone cannot prove which entities were read. Re-emit
        // the canonical compact publication via the existing codec and compare
        // every published group commitment, including auxiliary conflict proofs.
        // CPU-only cold build cost; no second SQL/raw-chunk read. Reuse never does
        // this work. The existing codec retains its own bounded capacity limits.
        // The atomic capability instead returns exact publication commitments
        // alongside owned strongly validated state under one control lock.
        // That proof needs no second clone, re-encode or raw-source SQL call.
        if (!atomic) {
          const groupsHash = await guarded(async () => {
            const encoded = await encodeHqLiveV2SyncAsync(
              {
                version: before.anchor!.publishedVersion,
                published: state,
                stage: null,
              },
              binding!.sourceFingerprint,
              createHqCpuCheckpoint(guard)
            );
            return hqOverviewHash(encoded.manifest.groups);
          });
          if (groupsHash !== before.anchor.publishedGroupsHash)
            return unavailable("SOURCE_CHANGED");
        }
        const report = await guarded(() =>
          getHqLiveReport(state, options.db, { year: input.year }, guard, {
            details: { kind: "summary" },
            includeYearPeriods: true,
          })
        );
        const periods = report.yearSummaryPeriods;
        if (!periods || periods.months.length !== 12)
          return unavailable("OVERVIEW_UNAVAILABLE");
        const metadata = {
          generationId: state.metadata.generationId,
          sourceObservationWindow: {
            ...state.metadata.sourceObservationWindow,
          },
          publishedAt: state.metadata.publishedAt,
          sourceAgeSeconds: state.metadata.sourceAgeSeconds,
          freshnessTargetSeconds: state.metadata.freshnessTargetSeconds,
          stale: state.metadata.stale,
        };
        const document = validateHqOverviewDocument({
          format: "hq-business-overview-v2",
          calculationVersion: HQ_OVERVIEW_CALCULATION_VERSION,
          bindingHash: binding!.privateBindingHash,
          anchor: before.anchor,
          metadata,
          summaryBuiltAt: new Date(now()).toISOString(),
          report: stripHqOverviewReport(report, before.anchor.publishedVersion),
          provisionalCurrentOwnerParticipationCount:
            periods.annual.provisionalCurrentOwnerParticipationCount,
          provisionalActiveBookingOwnerCount:
            periods.annual.provisionalActiveBookingOwnerCount,
          months: periods.months.map(p => ({
            report: stripHqOverviewReport(
              {
                ...report,
                filters: p.filters,
                totals: p.totals,
                cohorts: p.cohorts,
                monthly: p.monthly,
                exportComplete: p.exportComplete,
              },
              before.anchor!.publishedVersion
            ),
            provisionalCurrentOwnerParticipationCount:
              p.provisionalCurrentOwnerParticipationCount,
            provisionalActiveBookingOwnerCount:
              p.provisionalActiveBookingOwnerCount,
          })),
        });
        const builtStatus = await status();
        const builtObservation = await read();
        if (
          !sameHqOverviewAnchor(before.anchor, builtObservation.anchor) ||
          !statusAdmits(builtStatus, before.anchor)
        )
          return unavailable("SOURCE_CHANGED");
        const published = await guarded(() =>
          options.store.publish(input, document, guard)
        );
        if (!published) return unavailable("SOURCE_CHANGED");
        const finalStatus = await status();
        const finalObservation = await read();
        await guard();
        if (
          !sameHqOverviewAnchor(before.anchor, finalObservation.anchor) ||
          !statusAdmits(finalStatus, before.anchor) ||
          !finalObservation.document ||
          hqOverviewHash(finalObservation.document) !== hqOverviewHash(document)
        )
          return unavailable("SOURCE_CHANGED");
        return resultFor(document, "built", finalStatus, now(), input);
      } catch {
        // No provider/raw exception text, unverified values, partial report or
        // stale last-good fallback. Writes never raced against a read timeout.
        return unavailable(
          denied ? "AUTHORITY_OR_SETTINGS_CHANGED" : "OVERVIEW_UNAVAILABLE"
        );
      }
    },
  };
}
