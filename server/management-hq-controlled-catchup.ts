import type { Pool } from "mysql2/promise";
import { performance } from "node:perf_hooks";
import type { HqInitialValidationResult } from "../shared/management-hq-initial-validation";
import type { HqWireReader } from "../shared/management-hq-wire";
import {
  validateHqImplementedSyncStateAsync,
  type HqImplementedState,
  type HqImplementedSyncState,
} from "./management-hq-ingestion";
import { validateHqInitialPublication } from "./management-hq-initial-validation";
import type { HqLiveConfig } from "./management-hq-live-config";
import {
  createHqLiveService,
  HQ_LIVE_METHOD_START_DEADLINE_MS,
  type HqLiveService,
  type HqLiveServiceOptions,
  type HqLiveStatusDto,
} from "./management-hq-live-service";
import {
  createHqLiveStore,
  HqLiveError,
  safeHqLiveErrorCode,
  type HqLiveStore,
} from "./management-hq-live-store";
import { createHqCpuCheckpoint } from "./management-hq-cooperative";
import {
  HQ_LIVE_V2_VALIDATION_OPTIONS,
  hqJsonUtf8BytesAsync,
} from "./management-hq-storage-v2";

export type HqControlledCatchupResult = {
  status:
    | "applied"
    | "progress"
    | "notdue"
    | "busy"
    | "needs_attention"
    | "full_backfill_required";
  checkedAt: string;
  errorCode: string | null;
  nextDueAt: string | null;
  validation: HqInitialValidationResult | null;
};

/** Server fixtures only. No option is an RPC argument or a user-selected binding. */
type Options = {
  config: HqLiveConfig;
  db: unknown;
  pool: Pool;
  /** Parent supplies fresh Super Admin authority and its permanently latched raw-settings binding. */
  guard: () => Promise<void>;
  createStore?: (
    pool: Pool,
    config: HqLiveConfig,
    options: { cooperativeGuard: () => Promise<void> }
  ) => HqLiveStore | Promise<HqLiveStore>;
  createReader?: (config: HqLiveConfig) => HqWireReader;
  createService?: (options: HqLiveServiceOptions) => HqLiveService;
};

/** Bracket each SQL await, not only store calls: denial after a root UPDATE must
 * stop subsequent chunk DELETE/control cleanup and roll the transaction back.
 * Rollback/release are intentionally allowed after denial to discard provisional
 * SQL and unlock the connection; they never reset/release the native saved lease.
 */
function guardPool(
  pool: Pool,
  around: <T>(work: () => Promise<T>) => Promise<T>
): Pool {
  const wrap = (target: object, connection = false): any =>
    new Proxy(target, {
      get(object, key) {
        const value = Reflect.get(object, key, object);
        if (typeof value !== "function") return value;
        if (key === "getConnection")
          return async () => {
            let acquired: { release: () => void } | undefined;
            try {
              return await around(async () => {
                acquired = await value.call(object);
                return wrap(acquired!, true);
              });
            } catch (error) {
              acquired?.release();
              throw error;
            }
          };
        if (
          key === "execute" ||
          key === "query" ||
          (connection && (key === "beginTransaction" || key === "commit"))
        )
          return (...args: unknown[]) =>
            around(() => value.apply(object, args));
        return value.bind(object);
      },
    });
  return wrap(pool);
}

function currentPin(
  status: HqLiveStatusDto,
  state: HqImplementedState
): boolean {
  const now = Date.now();
  const m = state.metadata;
  const observed = Date.parse(m.sourceObservationWindow.to);
  const checked = Date.parse(status.lastSuccessfulCheckAt ?? "");
  const published = Date.parse(m.publishedAt);
  const expires = Date.parse(m.expiresAt);
  const target = Math.min(
    900,
    m.freshnessTargetSeconds,
    status.freshnessTargetSeconds
  );
  return (
    status.configured === true &&
    status.configurationCode === null &&
    status.syncEnabled === true &&
    status.readEnabled === false &&
    status.payloadIntegrity === "validated" &&
    status.hasPublished === true &&
    status.health === "ready" &&
    ["idle", "applied"].includes(status.stageStatus) &&
    status.progress === null &&
    status.lastErrorCode === null &&
    status.recoveryGuidance === null &&
    status.isStale === false &&
    m.stale === false &&
    Number.isSafeInteger(status.stateVersion) &&
    status.stateVersion! >= state.version &&
    status.generationId === m.generationId &&
    status.sourcePublishedAt === m.publishedAt &&
    status.sourceObservationAt === m.sourceObservationWindow.to &&
    Number.isSafeInteger(status.sourceAgeSeconds) &&
    status.sourceAgeSeconds! >= 0 &&
    Number.isSafeInteger(target) &&
    target > 0 &&
    [observed, checked, published, expires].every(Number.isFinite) &&
    observed <= now &&
    checked <= now &&
    published <= now &&
    expires > now &&
    Math.max(
      m.sourceAgeSeconds,
      status.sourceAgeSeconds!,
      Math.floor((now - observed) / 1000),
      m.sourceAgeSeconds + Math.floor((now - checked) / 1000)
    ) <= target
  );
}

/** Exactly one original bounded native invocation per click. Never backfills,
 * schedules, enables reporting, accepts manual evidence or retries an error.
 * Authority/configuration denial is rethrown, not converted into a result DTO.
 */
export async function runHqControlledCatchup(
  options: Options
): Promise<HqControlledCatchupResult> {
  if (typeof options.guard !== "function")
    throw new HqLiveError("CONFIG_INVALID");
  let denial: { error: unknown } | null = null;
  let fullBackfill = false;
  let nextDueAt: string | null = null;
  let releasePin: {
    status: HqLiveStatusDto;
    state: HqImplementedState;
  } | null = null;
  const authority = async () => {
    try {
      await options.guard();
    } catch (error) {
      denial ??= { error };
    }
    if (denial) throw denial.error;
  };
  const gate = async () => {
    await authority();
    if (fullBackfill) throw new HqLiveError("SOURCE_EXPIRED");
  };
  const around = async <T>(work: () => Promise<T>): Promise<T> => {
    await gate();
    let outcome: { ok: true; value: T } | { ok: false; error: unknown };
    try {
      outcome = { ok: true, value: await work() };
    } catch (error) {
      outcome = { ok: false, error };
    }
    await gate();
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  };
  const refuse = (): never => {
    fullBackfill = true;
    throw new HqLiveError("SOURCE_EXPIRED");
  };
  const validateExisting = async (
    sync: HqImplementedSyncState | null,
    checkpointGuard = gate
  ) => {
    const cpu = createHqCpuCheckpoint(checkpointGuard);
    await validateHqImplementedSyncStateAsync(
      sync,
      {
        ...HQ_LIVE_V2_VALIDATION_OPTIONS,
        measureStateBytesAsync: (value, maximum) =>
          hqJsonUtf8BytesAsync(value, maximum, cpu),
      },
      cpu
    );
    await gate();
    if (
      !sync?.published ||
      (sync.stage !== null && sync.stage.kind !== "catchup")
    )
      refuse();
  };
  const result = (
    status: HqControlledCatchupResult["status"],
    errorCode: string | null = null,
    validation: HqInitialValidationResult | null = null
  ): HqControlledCatchupResult => ({
    status,
    checkedAt: new Date().toISOString(),
    errorCode,
    nextDueAt,
    validation,
  });
  let dto: HqControlledCatchupResult;
  try {
    await authority();
    const settings = options.config.status();
    if (
      !settings.configured ||
      settings.configurationCode !== null ||
      !settings.syncEnabled ||
      settings.readEnabled
    ) {
      dto = result(
        "needs_attention",
        settings.configurationCode === "CONFIG_INCOMPLETE"
          ? "CONFIG_INCOMPLETE"
          : "CONFIG_INVALID"
      );
    } else {
      const raw = await around(() =>
        Promise.resolve(
          (options.createStore ?? createHqLiveStore)(
            guardPool(options.pool, around),
            options.config,
            { cooperativeGuard: gate }
          )
        )
      );
      const before = await around(() => raw.readSnapshot());
      await validateExisting(before.sync);
      nextDueAt = before.control
        ? new Date(before.control.nextDueAtMs).toISOString()
        : null;
      if (
        before.control?.lastErrorCode ||
        ["backoff", "needs_attention"].includes(
          before.control?.stageStatus ?? ""
        )
      ) {
        dto = result(
          "needs_attention",
          safeHqLiveErrorCode(before.control?.lastErrorCode)
        );
      } else {
        let validationHolder: {
          lease: Parameters<HqLiveStore["renew"]>[0];
          checkpointGuard: () => Promise<void>;
        } | null = null;
        const store: HqLiveStore = {
          readSnapshot: () => around(() => raw.readSnapshot()),
          readPublished: () => around(() => raw.readPublished()),
          async acquire() {
            const acquired = await around(() => raw.acquire());
            if (acquired.status === "acquired") {
              // Prove the actual acquired fence, then cold/strong recheck the
              // existing publication. Preflight alone cannot cover an acquire race.
              await around(() => raw.renew(acquired.lease));
              let renewedAt = performance.now();
              let failure: { error: unknown } | null = null;
              const checkpointGuard = async () => {
                await gate();
                if (failure) throw failure.error;
                if (performance.now() - renewedAt >= 8000) {
                  try {
                    // Keep SQL/cooperativeGuard gate-only: renewal must never
                    // recursively call this lease-bearing checkpoint callback.
                    await around(() =>
                      raw.renewCooperative
                        ? raw.renewCooperative(acquired.lease)
                        : raw.renew(acquired.lease)
                    );
                    renewedAt = performance.now();
                  } catch (error) {
                    failure ??= { error };
                    throw failure.error;
                  }
                }
              };
              validationHolder = { lease: acquired.lease, checkpointGuard };
              try {
                await validateExisting(
                  await around(() =>
                    raw.fencedSyncStore(acquired.lease).readSync()
                  ),
                  checkpointGuard
                );
              } catch (error) {
                validationHolder = null;
                throw error;
              }
            }
            return acquired;
          },
          renew: lease => around(() => raw.renew(lease)),
          ...(raw.renewCooperative
            ? {
                renewCooperative: (
                  lease: Parameters<HqLiveStore["renew"]>[0]
                ) => around(() => raw.renewCooperative!(lease)),
              }
            : {}),
          fencedSyncStore(lease) {
            const fenced = raw.fencedSyncStore(lease);
            return {
              async readSync() {
                const sync = await around(() => fenced.readSync());
                await validateExisting(
                  sync,
                  validationHolder?.lease === lease
                    ? validationHolder.checkpointGuard
                    : gate
                );
                return sync;
              },
              compareAndSwapSync(expected, next) {
                // Synchronous rejection BEFORE codec/SQL, including native 410 intent.
                if (
                  !next.published ||
                  (next.stage !== null && next.stage.kind !== "catchup")
                )
                  refuse();
                return around(() => fenced.compareAndSwapSync(expected, next));
              },
            };
          },
          async complete(lease, completion) {
            try {
              await around(() => raw.complete(lease, completion));
            } finally {
              validationHolder = null;
            }
          },
        };
        let invokedAt = Date.now();
        const service = (options.createService ?? createHqLiveService)({
          config: options.config,
          createStore: () => store,
          onlyInitialPublication: false,
          controlledCatchupGuard: gate,
          createReader: config => {
            const source = (options.createReader ?? (c => c.createReader()))(
              config
            );
            const sourceCall = async <T>(work: () => Promise<T>): Promise<T> =>
              around(async () => {
                try {
                  // Wrapper authority awaits also consume the start budget.
                  // This conservative ceiling begins before native acquire and
                  // can only shorten, never extend, the native75s ceiling.
                  if (
                    Date.now() - invokedAt >=
                    HQ_LIVE_METHOD_START_DEADLINE_MS
                  )
                    throw new HqLiveError("TIMEOUT");
                  return await work();
                } catch (error) {
                  const candidate = error as {
                    code?: unknown;
                    status?: unknown;
                  };
                  // The original adapter's RESTART_REQUIRED error is intercepted
                  // before the native engine can persist its full-backfill intent.
                  if (
                    candidate?.code === "RESTART_REQUIRED" ||
                    candidate?.status === 410
                  )
                    refuse();
                  throw error;
                }
              });
            return {
              status: () => sourceCall(() => source.status()),
              capabilities: () => sourceCall(() => source.capabilities()),
              changes: (cursor, limit) =>
                sourceCall(() => source.changes(cursor, limit)),
              bookings: async () => refuse(),
              businessMappings: async () => refuse(),
              catalogue: async () => refuse(),
            };
          },
        });
        invokedAt = Date.now();
        const invocation = await around(() => service.invoke()).finally(() => {
          validationHolder = null;
        });
        if (invocation.status === "notdue" || invocation.status === "busy") {
          dto = result(invocation.status);
        } else if (
          invocation.errorCode ||
          invocation.status === "needs_attention"
        ) {
          dto = result(
            "needs_attention",
            safeHqLiveErrorCode(invocation.errorCode)
          );
        } else if (invocation.status === "progress") {
          const snapshot = await around(() => store.readSnapshot());
          nextDueAt = snapshot.control
            ? new Date(snapshot.control.nextDueAtMs).toISOString()
            : null;
          dto = result("progress");
        } else if (
          invocation.status !== "applied" ||
          !service.getValidationStatus
        ) {
          dto = result("needs_attention", "STORE_UNAVAILABLE");
        } else {
          // No getStatus fallback: unchecked progress is not validation evidence.
          const status = await around(() => service.getValidationStatus!());
          nextDueAt = status.nextDueAt;
          const state = await around(() => service.readValidationSnapshot());
          if (!state || !currentPin(status, state)) {
            dto = result("needs_attention", "checks_not_current");
          } else {
            const validation = await around(() =>
              validateHqInitialPublication(state, options.db, status, gate)
            );
            const after = await around(() => service.getValidationStatus!());
            if (
              validation.status !== "checks_ready" ||
              !currentPin(after, state) ||
              after.stateVersion !== status.stateVersion ||
              after.generationId !== status.generationId ||
              after.sourcePublishedAt !== status.sourcePublishedAt ||
              after.lastSuccessfulCheckAt !== status.lastSuccessfulCheckAt ||
              validation.generationId !== state.metadata.generationId ||
              validation.sourcePublishedAt !== state.metadata.publishedAt
            ) {
              dto = result("needs_attention", "checks_not_current");
            } else {
              dto = result("applied", null, validation);
              releasePin = { status: after, state };
            }
          }
        }
      }
    }
  } catch (error) {
    dto = fullBackfill
      ? result("full_backfill_required", "full_backfill_requested")
      : result(
          "needs_attention",
          safeHqLiveErrorCode((error as HqLiveError)?.code)
        );
  }
  // Sanitized engine/validator outcomes and temporary authority restoration must
  // never clear the first denial. Refusal itself remains a safe bounded DTO.
  await authority();
  if (releasePin && !currentPin(releasePin.status, releasePin.state))
    return result("needs_attention", "checks_not_current");
  return dto;
}
