import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import type {
  Pool,
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";
import {
  HQ_REGULAR_REQUIRED_SETTINGS,
  HQ_REGULAR_UPDATES_DATASET_ID,
  HQ_REGULAR_UPDATES_FORMAT,
  HQ_REGULAR_UPDATES_MAX_BYTES,
  type HqRegularUpdatesIntent,
  type HqRegularUpdatesOutcome,
  type HqRegularUpdatesStatusDto,
  type HqRegularUpdatesRunResult,
} from "../shared/management-hq-regular-updates";
import type { HqImplementedSyncState } from "./management-hq-ingestion";
import {
  createHqLiveConfig,
  type HqLiveConfig,
} from "./management-hq-live-config";
import {
  createHqLiveService,
  type HqLiveServiceOptions,
  type HqLiveService,
} from "./management-hq-live-service";
import {
  createHqLiveStore,
  HqLiveError,
  safeHqLiveErrorCode,
  type HqLiveStore,
} from "./management-hq-live-store";
import { HQ_BACKGROUND_DATASET_ID } from "./management-hq-background-store";
import { hqReadDeadline } from "./management-hq-read-deadline";

const MAX_VERSION = 2_147_483_646;
export function hqRegularUpdatesEnabled(env: NodeJS.ProcessEnv = process.env) {
  const value = env.HQ_REGULAR_BACKGROUND_SYNC_ENABLED;
  if (value !== undefined && value !== "true" && value !== "false")
    throw new HqLiveError("CONFIG_INVALID");
  return value === "true";
}
export function hqRegularUpdatesBinding(env: NodeJS.ProcessEnv = process.env) {
  return createHash("sha256")
    .update(JSON.stringify(HQ_REGULAR_REQUIRED_SETTINGS.map(key => env[key])))
    .digest("hex");
}

type RegularRow = RowDataPacket & {
  datasetId: string;
  mode: string;
  ownerUserId: number | string;
  stateVersion: number | string;
  state: string | object | null;
  stateBytes?: number | string | null;
};
/** All injections are server-only offline/test capabilities, never RPC arguments.
 * A disabled status/run can be constructed without a pool; the router may lazily supply it. */
export type HqRegularUpdatesOptions = {
  pool?: Pool;
  authorize: (actorId: number) => Promise<void>;
  config?: HqLiveConfig;
  env?: NodeJS.ProcessEnv;
  createStore?: (
    pool: Pool,
    config: HqLiveConfig,
    options: {
      cooperativeGuard: () => Promise<void>;
      cooperativeYieldGuard: () => Promise<void>;
      reuseCommittedPublicationWrites: true;
    }
  ) => HqLiveStore | Promise<HqLiveStore>;
  createReader?: HqLiveServiceOptions["createReader"];
  createService?: (options: HqLiveServiceOptions) => HqLiveService;
  /** Content-free, in-memory diagnostic sink; never persisted or returned by RPC. */
  onTimeoutDiagnostic?: HqLiveServiceOptions["onTimeoutDiagnostic"];
};
const integer = (value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value >= min &&
  value <= max;
const columnInteger = (value: unknown) =>
  typeof value === "number"
    ? value
    : typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value)
      ? Number(value)
      : NaN;
const asJson = (value: unknown) => {
  try {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    if (!text || Buffer.byteLength(text, "utf8") > HQ_REGULAR_UPDATES_MAX_BYTES)
      throw new Error();
    return JSON.parse(text) as unknown;
  } catch {
    throw new HqLiveError("INVALID_PERSISTED_STATE");
  }
};
const OUTCOMES = new Set<Exclude<HqRegularUpdatesOutcome, null>>([
  "applied",
  "progress",
  "notdue",
  "busy",
  "needs_attention",
  "full_backfill_required",
  "disabled",
  "config_invalid",
  "initial_import_active",
  "noop",
]);
function parseIntent(row: RegularRow): HqRegularUpdatesIntent {
  const version = columnInteger(row.stateVersion),
    value = asJson(row.state) as Record<string, unknown>;
  const keys = [
    "format",
    "version",
    "sourceBinding",
    "actorId",
    "status",
    "createdAtMs",
    "updatedAtMs",
    "lastRunAtMs",
    "lastOutcome",
  ];
  if (
    row.datasetId !== HQ_REGULAR_UPDATES_DATASET_ID ||
    row.mode !== "live" ||
    columnInteger(row.ownerUserId) !== 0 ||
    (row.stateBytes !== undefined &&
      !integer(
        columnInteger(row.stateBytes),
        1,
        HQ_REGULAR_UPDATES_MAX_BYTES
      )) ||
    !integer(version, 1, MAX_VERSION) ||
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    keys.some(key => !Object.hasOwn(value, key)) ||
    value.format !== HQ_REGULAR_UPDATES_FORMAT ||
    value.version !== version ||
    typeof value.sourceBinding !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.sourceBinding) ||
    !integer(value.actorId, 1) ||
    (value.status !== "enabled" && value.status !== "paused") ||
    !integer(value.createdAtMs, 1, 8_640_000_000_000_000) ||
    !integer(
      value.updatedAtMs,
      value.createdAtMs as number,
      8_640_000_000_000_000
    ) ||
    (value.lastRunAtMs !== null &&
      !integer(
        value.lastRunAtMs,
        value.createdAtMs as number,
        value.updatedAtMs as number
      )) ||
    (value.lastOutcome !== null &&
      (typeof value.lastOutcome !== "string" ||
        !OUTCOMES.has(value.lastOutcome as any)))
  )
    throw new HqLiveError("INVALID_PERSISTED_STATE");
  return value as HqRegularUpdatesIntent;
}

/** SQL awaits (including COMMIT) are fenced before AND after. Rollback and
 * connection release alone remain available after denial, not a native lease reset.
 * The underlying native store still independently validates every saved byte and
 * owns its cooperative lease renewals; this adapter introduces no CPU timers. */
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
            let acquired: PoolConnection | undefined;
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
export function createHqRegularUpdatesController(
  options: HqRegularUpdatesOptions
) {
  const env = options.env ?? process.env;
  const config = options.config ?? createHqLiveConfig(env);
  let stopped = false;
  const pool = () => {
    if (!options.pool) throw new HqLiveError("STORE_UNAVAILABLE");
    return options.pool;
  };
  const stopGuard = () => {
    if (stopped) throw new HqLiveError("AUTH_DENIED");
  };
  const ready = () => {
    const c = createHqLiveConfig(env).status(),
      injected = config.status();
    return (
      hqRegularUpdatesEnabled(env) &&
      c.configured &&
      c.syncEnabled &&
      c.readEnabled &&
      injected.configured &&
      injected.syncEnabled &&
      injected.readEnabled
    );
  };
  const dto = (
    intent: HqRegularUpdatesIntent | null
  ): HqRegularUpdatesStatusDto => {
    const configured = ready();
    const currentBindingMatches = intent
      ? intent.sourceBinding === hqRegularUpdatesBinding(env)
      : null;
    const intervalSeconds = configured
      ? createHqLiveConfig(env).status().intervalSeconds
      : null;
    const now = Date.now();
    const lastRun = intent?.lastRunAtMs ?? null;
    // v1 deliberately retains history on Start/Pause, including rebinding.
    // It cannot prove which binding produced this run. Time recency is a
    // separate observation, never proof of current-binding success/fresh data.
    const recency =
      lastRun === null && !intent?.lastOutcome
        ? "none"
        : lastRun === null ||
            !intent?.lastOutcome ||
            !currentBindingMatches ||
            intervalSeconds === null ||
            !integer(now, 1) ||
            lastRun > now ||
            intent.updatedAtMs !== lastRun ||
            intent.updatedAtMs > now
          ? "unverified"
          : now - lastRun <= intervalSeconds * 1000
            ? "recent"
            : "overdue";
    return {
      enabledByConfiguration: hqRegularUpdatesEnabled(env),
      configured,
      revision: intent?.version ?? null,
      enabled: intent?.status === "enabled",
      actorId: intent?.actorId ?? null,
      lastRunAt: lastRun === null ? null : new Date(lastRun).toISOString(),
      lastOutcome: intent?.lastOutcome ?? null,
      currentBindingMatches,
      lastCheck: {
        bindingEvidence: "historical_unverified",
        recency,
        intervalSeconds,
      },
      requiredSettings: [...HQ_REGULAR_REQUIRED_SETTINGS],
    };
  };
  const read = async (connection?: PoolConnection, locked = false) => {
    const query = () =>
      (connection ?? pool()).execute<RegularRow[]>(
        "SELECT datasetId,mode,ownerUserId,stateVersion,OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) AS stateBytes,CASE WHEN OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) <= 4096 THEN state ELSE NULL END AS state FROM management_hq_datasets WHERE datasetId = ?" +
          (locked ? " FOR UPDATE" : " LIMIT 1"),
        [HQ_REGULAR_UPDATES_DATASET_ID]
      );
    // A result deadline applies only to unlocked observations, never a held
    // transaction, write or COMMIT whose real settlement still owns cleanup.
    const [rows] = await (connection ? query() : hqReadDeadline(query));
    if (rows.length > 1) throw new HqLiveError("INVALID_PERSISTED_STATE");
    return rows.length ? parseIntent(rows[0]) : null;
  };
  const initialActive = async () => {
    const [rows] = await hqReadDeadline(() =>
      pool().execute<RegularRow[]>(
        "SELECT CASE WHEN OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) <= 4096 THEN state ELSE NULL END AS state FROM management_hq_datasets WHERE datasetId = ? AND mode = 'live' AND ownerUserId = 0 LIMIT 1",
        [HQ_BACKGROUND_DATASET_ID]
      )
    );
    if (rows.length > 1) throw new HqLiveError("INVALID_PERSISTED_STATE");
    if (!rows.length) return false;
    const value = asJson(rows[0].state) as Record<string, unknown>;
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      !["queued", "running", "paused", "completed", "failed"].includes(
        value.status as string
      )
    )
      throw new HqLiveError("INVALID_PERSISTED_STATE");
    return value.status === "queued" || value.status === "running";
  };
  // A latch is action-local: a denied invocation cannot be restored, but does
  // not prevent a separate protected Pause from revoking the durable intent.
  const authority = (
    actorId: number,
    binding: string,
    live: boolean,
    pin?: () => HqRegularUpdatesIntent
  ) => {
    let denial: unknown;
    const retain = (error: unknown): never => {
      denial ??=
        error instanceof HqLiveError ? error : new HqLiveError("AUTH_DENIED");
      throw denial;
    };
    const synchronous = () => {
      if (denial) throw denial;
      try {
        stopGuard();
        if (!integer(actorId, 1)) throw new HqLiveError("AUTH_DENIED");
        if (hqRegularUpdatesBinding(env) !== binding || (live && !ready()))
          throw new HqLiveError("CONFIG_INVALID");
      } catch (error) {
        retain(error);
      }
    };
    const fresh = async () => {
      try {
        synchronous();
        await options.authorize(actorId);
        synchronous();
        if (pin) {
          const expected = pin(),
            current = await read();
          synchronous();
          if (
            !current ||
            current.version !== expected.version ||
            current.status !== expected.status ||
            current.actorId !== expected.actorId ||
            current.sourceBinding !== expected.sourceBinding
          )
            throw new HqLiveError("REVISION_CONFLICT");
          await options.authorize(actorId);
          synchronous();
        }
      } catch (error) {
        retain(error);
      }
    };
    // CPU callbacks may check a prior denial and raw settings without SQL.
    // Existing callers keep the same independently fresh awaitable function.
    return Object.assign(fresh, { synchronous });
  };
  const bracket =
    (guard: () => Promise<void>) =>
    async <T>(work: () => Promise<T>): Promise<T> => {
      await guard();
      let result: { ok: true; value: T } | { ok: false; error: unknown };
      try {
        result = { ok: true, value: await work() };
      } catch (error) {
        result = { ok: false, error };
      }
      await guard();
      if (!result.ok) throw result.error;
      return result.value;
    };
  const mutate = async (
    actorId: number,
    expected: number | undefined,
    live: boolean,
    action: (
      current: HqRegularUpdatesIntent | null,
      now: number
    ) => HqRegularUpdatesIntent,
    runPin?: HqRegularUpdatesIntent
  ) => {
    let pinned = runPin;
    const guard = authority(
      actorId,
      runPin?.sourceBinding ?? hqRegularUpdatesBinding(env),
      live,
      runPin ? () => pinned! : undefined
    );
    const around = bracket(guard);
    let connection: PoolConnection | undefined;
    try {
      await around(async () => {
        connection = await pool().getConnection();
      });
      await around(() => connection!.beginTransaction());
      const current = await around(() => read(connection, true));
      if (expected !== undefined && current?.version !== expected)
        throw new HqLiveError("REVISION_CONFLICT");
      const [nowRows] = await around(() =>
        connection!.execute<RowDataPacket[]>(
          "SELECT CAST(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000 AS UNSIGNED) AS nowMs"
        )
      );
      const now = Number(nowRows[0]?.nowMs);
      if (!integer(now, 1)) throw new HqLiveError("STORE_UNAVAILABLE");
      const next = action(current, now);
      if (!integer(next.version, 1, MAX_VERSION))
        throw new HqLiveError("VERSION_EXHAUSTED");
      const text = JSON.stringify(next);
      if (Buffer.byteLength(text) > HQ_REGULAR_UPDATES_MAX_BYTES)
        throw new HqLiveError("STATE_BYTE_CAP_EXCEEDED");
      // Idempotent Start/Pause need not UPDATE an identical revision.
      if (!current || text !== JSON.stringify(current)) {
        const [result] = await around(() =>
          connection!.execute<ResultSetHeader>(
            current
              ? "UPDATE management_hq_datasets SET stateVersion = ?,state = ?,updatedAt = UTC_TIMESTAMP(3) WHERE datasetId = ? AND mode = 'live' AND ownerUserId = 0 AND stateVersion = ?"
              : "INSERT IGNORE INTO management_hq_datasets (datasetId,mode,ownerUserId,stateVersion,state,updatedAt) VALUES (?,'live',0,1,?,UTC_TIMESTAMP(3))",
            current
              ? [
                  next.version,
                  text,
                  HQ_REGULAR_UPDATES_DATASET_ID,
                  current.version,
                ]
              : [HQ_REGULAR_UPDATES_DATASET_ID, text]
          )
        );
        if (result.affectedRows !== 1)
          throw new HqLiveError("REVISION_CONFLICT");
      }
      await guard();
      await connection!.commit();
      // A successful commit advances our own intent pin, never clears a denial.
      // An uncertain COMMIT is never retried (native source work is already done).
      pinned = next;
      await guard();
      return next;
    } catch (error) {
      try {
        await connection?.rollback();
      } catch {
        /* cleanup only */
      }
      throw error instanceof HqLiveError
        ? error
        : new HqLiveError("STORE_UNAVAILABLE");
    } finally {
      connection?.release();
    }
  };
  return {
    stop() {
      stopped = true;
    },
    async status(): Promise<HqRegularUpdatesStatusDto> {
      stopGuard();
      if (!options.pool) return dto(null);
      return dto(await read());
    },
    async start(actorId: number, expectedRevision?: number) {
      if (
        expectedRevision !== undefined &&
        !integer(expectedRevision, 1, MAX_VERSION)
      )
        throw new HqLiveError("REVISION_CONFLICT");
      const guard = authority(actorId, hqRegularUpdatesBinding(env), true);
      if (await bracket(guard)(initialActive))
        throw new HqLiveError("STAGED_MODE_MISMATCH");
      const next = await mutate(
        actorId,
        expectedRevision,
        true,
        (current, now) => {
          // A binding rotation is not automatic activation. The owner must
          // first Pause, then explicitly Start under fresh current authority.
          if (
            current?.status === "enabled" &&
            current.sourceBinding !== hqRegularUpdatesBinding(env)
          )
            throw new HqLiveError("CONFIG_INVALID");
          if (current?.status === "enabled") return current;
          return {
            format: HQ_REGULAR_UPDATES_FORMAT,
            version: (current?.version ?? 0) + 1,
            sourceBinding: hqRegularUpdatesBinding(env),
            actorId,
            status: "enabled",
            createdAtMs: current?.createdAtMs ?? now,
            updatedAtMs: now,
            // Historical last run/outcome, not a run under this new binding.
            lastRunAtMs: current?.lastRunAtMs ?? null,
            lastOutcome: current?.lastOutcome ?? null,
          };
        }
      );
      return dto(next);
    },
    async pause(actorId: number, expectedRevision?: number) {
      if (
        expectedRevision !== undefined &&
        !integer(expectedRevision, 1, MAX_VERSION)
      )
        throw new HqLiveError("REVISION_CONFLICT");
      const next = await mutate(
        actorId,
        expectedRevision,
        false,
        (current, now) => {
          if (!current) throw new HqLiveError("REVISION_CONFLICT");
          return current.status === "paused"
            ? current
            : {
                ...current,
                version: current.version + 1,
                updatedAtMs: now,
                status: "paused",
              };
        }
      );
      return dto(next);
    },
    async run(): Promise<HqRegularUpdatesRunResult> {
      stopGuard();
      if (
        !hqRegularUpdatesEnabled(env) ||
        env.HQ_LIVE_SYNC_ENABLED === undefined ||
        env.HQ_LIVE_SYNC_ENABLED === "false"
      )
        return { status: "disabled" };
      if (!ready()) return { status: "config_invalid" };
      const current = await read(),
        binding = hqRegularUpdatesBinding(env);
      if (!current || current.status !== "enabled") return { status: "noop" };
      if (current.sourceBinding !== binding)
        return { status: "config_invalid" };
      const auth = authority(current.actorId, binding, true, () => current);
      const authorized = bracket(auth);
      if (await authorized(initialActive))
        return { status: "initial_import_active" };
      let fullBackfill = false;
      const refuse = (): never => {
        fullBackfill = true;
        throw new HqLiveError("SOURCE_EXPIRED");
      };
      let cpuDenial: { error: unknown } | undefined;
      const gate = async () => {
        if (cpuDenial) throw cpuDenial.error;
        await auth();
        if (fullBackfill) throw new HqLiveError("SOURCE_EXPIRED");
      };
      let lastCpuAuthorityAt = -Infinity;
      const cpuGate = async () => {
        const synchronous = () => {
          if (cpuDenial) throw cpuDenial.error;
          auth.synchronous(); // stop, raw settings/binding, permanent authority denial
          if (fullBackfill) throw new HqLiveError("SOURCE_EXPIRED");
        };
        try {
          synchronous();
          // Pure CPU only. Every source request, SQL await, CAS and COMMIT
          // still uses gate independently, including inside this same second.
          if (performance.now() - lastCpuAuthorityAt >= 1000) {
            await gate();
            lastCpuAuthorityAt = performance.now();
          }
          synchronous();
        } catch (error) {
          cpuDenial ??= { error };
          throw cpuDenial.error;
        }
      };
      const around = bracket(gate);
      const existing = (sync: HqImplementedSyncState | null) => {
        // Strong reads are the native store's responsibility. Only policy/pin
        // checks here: no duplicate validator, codec, or full entity-tree walk.
        if (
          !sync?.published ||
          (sync.stage !== null &&
            (sync.stage.kind !== "catchup" ||
              sync.stage.basePublishedVersion !== sync.published.version))
        )
          refuse();
      };
      let result: HqRegularUpdatesRunResult;
      try {
        const raw = await around(() =>
          Promise.resolve(
            (options.createStore ?? createHqLiveStore)(
              guardPool(pool(), around),
              config,
              {
                cooperativeGuard: gate,
                cooperativeYieldGuard: cpuGate,
                reuseCommittedPublicationWrites: true,
              }
            )
          )
        );
        const before = await around(() => raw.readSnapshot());
        existing(before.sync); // strong pre-acquisition read
        if (
          before.control?.stageStatus === "needs_attention" &&
          before.control.lastErrorCode === "STATE_BYTE_CAP_EXCEEDED" &&
          before.control.catchupCapacityRepair === undefined &&
          before.sync?.stage?.storageMode === "sparse-catchup-v1" &&
          typeof raw.repairCatchupCapacity === "function"
        ) {
          // Separate one-use recovery, never an ordinary-acquire reset. The
          // store independently cold-validates the exact saved versions, old
          // capacity evidence, live binding, due time, no-lease state and fresh
          // authority under its lock. Only control changes; saved source bytes,
          // publication, cursors and progress remain untouched.
          const repair = await around(() =>
            raw.repairCatchupCapacity!(
              before.control!.version,
              before.sync!.version,
              gate
            )
          );
          if (repair === "busy" || repair === "notdue")
            return { status: repair };
          if (repair !== "repaired")
            throw new HqLiveError("STATE_BYTE_CAP_EXCEEDED");
          existing((await around(() => raw.readSnapshot())).sync);
        }
        const store: HqLiveStore = {
          readSnapshot: () => around(() => raw.readSnapshot()),
          readPublished: () => around(() => raw.readPublished()),
          // Native acquire still validates all saved bytes. The engine's first
          // independent fenced read below enforces acquired-state policy once.
          acquire: () => around(() => raw.acquire()),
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
                existing(sync);
                return sync;
              },
              compareAndSwapSync(expected, next) {
                existing(next); // BEFORE native codec/SQL, including restart intent
                return around(() => fenced.compareAndSwapSync(expected, next));
              },
            };
          },
          complete: (lease, completion) =>
            around(() => raw.complete(lease, completion)),
        };
        const service = (options.createService ?? createHqLiveService)({
          config,
          createStore: () => store,
          controlledCatchupGuard: gate,
          controlledCatchupCpuGuard: cpuGate,
          controlledCatchupStatusOnlyResult: true,
          onTimeoutDiagnostic: options.onTimeoutDiagnostic,
          createReader: c => {
            // The service may build this inert adapter before engine.readSync().
            // Construct the real reader only inside its first guarded method,
            // after the acquired publication/stage policy has passed.
            let source: ReturnType<
              NonNullable<HqLiveServiceOptions["createReader"]>
            >;
            const getSource = () =>
              (source ??= (options.createReader ?? (c => c.createReader()))(c));
            const call = <T>(work: () => Promise<T>) =>
              around(async () => {
                try {
                  return await work();
                } catch (error) {
                  const candidate = error as {
                    code?: unknown;
                    status?: unknown;
                  };
                  if (
                    candidate?.code === "RESTART_REQUIRED" ||
                    candidate?.status === 410
                  )
                    refuse();
                  throw error;
                }
              });
            return {
              status: () => call(() => getSource().status()),
              capabilities: () => call(() => getSource().capabilities()),
              changes: (cursor, limit) =>
                call(() => getSource().changes(cursor, limit)),
              bookings: async () => refuse(),
              businessMappings: async () => refuse(),
              catalogue: async () => refuse(),
            };
          },
        });
        const invocation = await around(() => service.invoke()); // exactly one bounded native invocation
        // These are scheduling/lease decisions, not completed source checks.
        // Advancing the intent here could revoke a concurrent pinned worker;
        // retain its last completed history rather than write a fake heartbeat.
        if (invocation.status === "busy" || invocation.status === "notdue")
          return { status: invocation.status };
        result =
          invocation.status === "already_complete"
            ? { status: "needs_attention", errorCode: "STORE_UNAVAILABLE" }
            : {
                status: invocation.status,
                ...(invocation.errorCode
                  ? { errorCode: invocation.errorCode }
                  : {}),
              };
      } catch (error) {
        result = fullBackfill
          ? { status: "full_backfill_required", errorCode: "SOURCE_EXPIRED" }
          : {
              status: "needs_attention",
              errorCode: safeHqLiveErrorCode((error as HqLiveError)?.code),
            };
      }
      await auth(); // sanitized native errors cannot clear a revoked action's latch
      await mutate(
        current.actorId,
        current.version,
        true,
        (latest, now) => {
          if (!latest) throw new HqLiveError("REVISION_CONFLICT");
          return {
            ...latest,
            version: latest.version + 1,
            updatedAtMs: now,
            lastRunAtMs: now,
            lastOutcome: result.status,
            status: fullBackfill ? "paused" : latest.status,
          };
        },
        current
      );
      return result;
    },
  };
}
