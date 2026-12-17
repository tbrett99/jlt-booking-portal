import { randomUUID } from "node:crypto";
import type {
  Pool,
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";

export const MEMBERSHIP_PAYMENT_WORKER_KEY = "membership-payment-worker-v1";
export const MEMBERSHIP_PAYMENT_WORKER_LAUNCH_BUDGET_MS = 240_000;
export const MEMBERSHIP_PAYMENT_WORKER_STALE_MS = 10 * 60_000;
export type MembershipPaymentWorkerErrorCode =
  | "RECOVERY_REVIEW_REQUIRED"
  | "RECONCILIATION_FAILED"
  | "WORKER_STOPPED"
  | "WORKER_TIMEOUT"
  | "WORKER_CONFIGURATION_CHANGED"
  | "WORKER_RECORD_INVALID"
  | "WORKER_LEASE_LOST"
  | "WORKER_STORAGE_FAILED";
export interface MembershipPaymentWorkerRecord {
  schemaVersion: 1;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastSuccessfulAt: string | null;
  status: "running" | "completed" | "review_required" | "failed" | "stopped";
  runId: string;
  processedEvents: number;
  failedEvents: number;
  pendingEvents: number;
  errorCode: MembershipPaymentWorkerErrorCode | null;
}
const statuses = new Set([
  "running",
  "completed",
  "review_required",
  "failed",
  "stopped",
]);
const codes = new Set([
  "RECOVERY_REVIEW_REQUIRED",
  "RECONCILIATION_FAILED",
  "WORKER_STOPPED",
  "WORKER_TIMEOUT",
  "WORKER_CONFIGURATION_CHANGED",
  "WORKER_RECORD_INVALID",
  "WORKER_LEASE_LOST",
  "WORKER_STORAGE_FAILED",
]);
const integer = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const iso = (value: unknown): value is string | null =>
  value === null ||
  (typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value);

/** Strict shared record reader. Invalid/misbound rows are not a healthy worker. */
export function parseMembershipPaymentWorkerRecord(
  value: unknown
): MembershipPaymentWorkerRecord | null {
  try {
    const v = typeof value === "string" ? JSON.parse(value) : value;
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const keys = [
      "schemaVersion",
      "lastStartedAt",
      "lastFinishedAt",
      "lastSuccessfulAt",
      "status",
      "runId",
      "processedEvents",
      "failedEvents",
      "pendingEvents",
      "errorCode",
    ];
    if (
      Object.keys(v).length !== keys.length ||
      keys.some(key => !Object.hasOwn(v, key))
    )
      return null;
    if (
      v.schemaVersion !== 1 ||
      !iso(v.lastStartedAt) ||
      !iso(v.lastFinishedAt) ||
      !iso(v.lastSuccessfulAt) ||
      !statuses.has(v.status) ||
      typeof v.runId !== "string" ||
      !/^[A-Za-z0-9_-]{1,80}$/.test(v.runId) ||
      !integer(v.processedEvents) ||
      !integer(v.failedEvents) ||
      !integer(v.pendingEvents) ||
      (v.errorCode !== null && !codes.has(v.errorCode))
    )
      return null;
    if (
      !v.lastStartedAt ||
      (v.status === "running"
        ? v.lastFinishedAt !== null || v.errorCode !== null
        : !v.lastFinishedAt)
    )
      return null;
    if (v.lastFinishedAt && v.lastFinishedAt < v.lastStartedAt) return null;
    if (
      v.lastSuccessfulAt &&
      v.lastFinishedAt &&
      v.lastSuccessfulAt > v.lastFinishedAt
    )
      return null;
    if (
      v.status === "completed" &&
      (v.errorCode !== null ||
        v.pendingEvents !== 0 ||
        v.failedEvents !== 0 ||
        v.lastSuccessfulAt !== v.lastFinishedAt)
    )
      return null;
    if (
      v.status === "running" &&
      v.lastSuccessfulAt &&
      v.lastSuccessfulAt > v.lastStartedAt
    )
      return null;
    if (
      ["failed", "stopped", "review_required"].includes(v.status) &&
      v.errorCode === null
    )
      return null;
    return v as MembershipPaymentWorkerRecord;
  } catch {
    return null;
  }
}

export interface MembershipPaymentWorkerStore {
  start(runId: string, at: string): Promise<boolean>;
  finish(
    runId: string,
    outcome: Pick<
      MembershipPaymentWorkerRecord,
      | "status"
      | "processedEvents"
      | "failedEvents"
      | "pendingEvents"
      | "errorCode"
    >,
    at: string
  ): Promise<boolean>;
  close(): Promise<void>;
}

/** A session lock protects the whole invocation, including stale-run takeover.
 * The durable CAS additionally binds every final update to its original runId.
 * This owns only the worker dataset, not any payment control/decision/ledger. */
export function createMembershipPaymentWorkerStore(
  pool: Pool
): MembershipPaymentWorkerStore {
  let connection: PoolConnection | undefined;
  let locked = false;
  let version = 0;
  let record: MembershipPaymentWorkerRecord | undefined;
  let closing: Promise<void> | undefined;
  async function close() {
    if (!connection) return;
    const held = connection;
    connection = undefined;
    try {
      if (locked) {
        const [rows] = await held.query<RowDataPacket[]>(
          "SELECT RELEASE_LOCK(?) AS released",
          [MEMBERSHIP_PAYMENT_WORKER_KEY]
        );
        if (Number(rows[0]?.released) !== 1)
          throw new Error("WORKER_LEASE_LOST");
      }
      held.release();
    } catch {
      held.destroy();
    } finally {
      locked = false;
    }
  }
  return {
    async start(runId, at) {
      if (
        connection ||
        record ||
        !/^[A-Za-z0-9_-]{1,80}$/.test(runId) ||
        !iso(at) ||
        at === null
      )
        throw new Error("WORKER_RECORD_INVALID");
      connection = await pool.getConnection();
      try {
        const [lease] = await connection.query<RowDataPacket[]>(
          "SELECT GET_LOCK(?, 0) AS acquired",
          [MEMBERSHIP_PAYMENT_WORKER_KEY]
        );
        locked = Number(lease[0]?.acquired) === 1;
        if (!locked && Number(lease[0]?.acquired) !== 0)
          throw new Error("WORKER_LEASE_LOST");
      } catch (error) {
        // An interrupted GET_LOCK may have succeeded server-side. Terminate the
        // session rather than reuse a connection with uncertain lock ownership.
        connection.destroy();
        connection = undefined;
        throw error;
      }
      if (!locked) return false;
      const [rows] = await connection.execute<RowDataPacket[]>(
        "SELECT datasetId,mode,ownerUserId,stateVersion,OCTET_LENGTH(CAST(state AS CHAR)) AS stateBytes,CASE WHEN OCTET_LENGTH(CAST(state AS CHAR)) <= 8192 THEN state ELSE NULL END AS state FROM management_hq_datasets WHERE datasetId = ?",
        [MEMBERSHIP_PAYMENT_WORKER_KEY]
      );
      const row = rows[0];
      let previous: MembershipPaymentWorkerRecord | null = null;
      if (row) {
        previous = parseMembershipPaymentWorkerRecord(row.state);
        if (
          rows.length !== 1 ||
          row.datasetId !== MEMBERSHIP_PAYMENT_WORKER_KEY ||
          row.mode !== "live" ||
          row.ownerUserId !== 0 ||
          !Number.isSafeInteger(row.stateVersion) ||
          row.stateVersion < 1 ||
          row.stateVersion >= 2_000_000_000 ||
          Number(row.stateBytes) > 8192 ||
          !previous
        )
          throw new Error("WORKER_RECORD_INVALID");
        // A recent orphan is still running until the conservative lease expires.
        // Even an aged row cannot be taken over while its session lock is held.
        if (
          previous.status === "running" &&
          Date.parse(at) - Date.parse(previous.lastStartedAt!) <
            MEMBERSHIP_PAYMENT_WORKER_STALE_MS
        )
          return false;
        if (previous.lastFinishedAt && at < previous.lastFinishedAt)
          throw new Error("WORKER_RECORD_INVALID");
        version = row.stateVersion;
      }
      const next: MembershipPaymentWorkerRecord = {
        schemaVersion: 1,
        lastStartedAt: at,
        lastFinishedAt: null,
        lastSuccessfulAt: previous?.lastSuccessfulAt ?? null,
        status: "running",
        runId,
        processedEvents: 0,
        failedEvents: 0,
        pendingEvents: 0,
        errorCode: null,
      };
      if (!parseMembershipPaymentWorkerRecord(next))
        throw new Error("WORKER_RECORD_INVALID");
      if (row) {
        const [updated] = await connection.execute<ResultSetHeader>(
          "UPDATE management_hq_datasets SET stateVersion = stateVersion + 1,state = ?,updatedAt = CURRENT_TIMESTAMP(3) WHERE datasetId = ? AND mode = 'live' AND ownerUserId = 0 AND stateVersion = ?",
          [JSON.stringify(next), MEMBERSHIP_PAYMENT_WORKER_KEY, version]
        );
        if (updated.affectedRows !== 1) throw new Error("WORKER_LEASE_LOST");
        version++;
      } else {
        await connection.execute(
          "INSERT INTO management_hq_datasets (datasetId,mode,ownerUserId,stateVersion,state,updatedAt) VALUES (?,'live',0,1,?,CURRENT_TIMESTAMP(3))",
          [MEMBERSHIP_PAYMENT_WORKER_KEY, JSON.stringify(next)]
        );
        version = 1;
      }
      record = next;
      return true;
    },
    async finish(runId, outcome, at) {
      if (
        !connection ||
        !locked ||
        !record ||
        record.runId !== runId ||
        outcome.status === "running"
      )
        return false;
      const next = {
        ...record,
        ...outcome,
        lastFinishedAt: at,
        lastSuccessfulAt:
          outcome.status === "completed" ? at : record.lastSuccessfulAt,
      };
      if (!parseMembershipPaymentWorkerRecord(next))
        throw new Error("WORKER_RECORD_INVALID");
      const [updated] = await connection.execute<ResultSetHeader>(
        "UPDATE management_hq_datasets SET stateVersion = stateVersion + 1,state = ?,updatedAt = CURRENT_TIMESTAMP(3) WHERE datasetId = ? AND mode = 'live' AND ownerUserId = 0 AND stateVersion = ? AND JSON_UNQUOTE(JSON_EXTRACT(state,'$.runId')) = ?",
        [JSON.stringify(next), MEMBERSHIP_PAYMENT_WORKER_KEY, version, runId]
      );
      if (updated.affectedRows !== 1) return false;
      record = next;
      version++;
      return true;
    },
    close() {
      return (closing ??= close());
    },
  };
}

export interface MembershipPaymentEnforcementWorkerRuntime {
  store: MembershipPaymentWorkerStore;
  run(canRun: () => boolean): Promise<unknown>;
  close(): Promise<void>;
}
export interface MembershipPaymentEnforcementWorkerResult {
  status:
    | "disabled"
    | "misconfigured"
    | "concurrent_skip"
    | "completed"
    | "review_required"
    | "failed"
    | "stopped";
  exitCode: 0 | 1;
  processedEvents: number;
  failedEvents: number;
  pendingEvents: number;
  errorCode: MembershipPaymentWorkerErrorCode | null;
}
interface WorkerSignals {
  on(signal: "SIGINT" | "SIGTERM", listener: () => void): unknown;
  removeListener(signal: "SIGINT" | "SIGTERM", listener: () => void): unknown;
}
export interface MembershipPaymentEnforcementWorkerDependencies {
  env?: Record<string, string | undefined>;
  loadRuntime: (
    canRun: () => boolean
  ) => Promise<MembershipPaymentEnforcementWorkerRuntime>;
  monotonic?: () => number;
  now?: () => Date;
  runId?: () => string;
  signals?: WorkerSignals;
  log?: (result: Readonly<MembershipPaymentEnforcementWorkerResult>) => void;
}
const count = (value: unknown) => (integer(value) ? value : 0);
function result(
  status: MembershipPaymentEnforcementWorkerResult["status"],
  errorCode: MembershipPaymentWorkerErrorCode | null = null,
  progress?: any
): MembershipPaymentEnforcementWorkerResult {
  return {
    status,
    exitCode: ["disabled", "concurrent_skip", "completed"].includes(status)
      ? 0
      : 1,
    processedEvents: count(progress?.completed),
    failedEvents: Math.max(count(progress?.failed), count(progress?.errors)),
    pendingEvents: count(progress?.pending),
    errorCode,
  };
}
function report(
  deps: MembershipPaymentEnforcementWorkerDependencies,
  value: MembershipPaymentEnforcementWorkerResult
) {
  try {
    if (deps.log) deps.log({ ...value });
    else
      console.log(
        `[membership payment enforcement worker] status=${value.status} processed=${value.processedEvents} failed=${value.failedEvents} pending=${value.pendingEvents} error=${value.errorCode ?? "none"}`
      );
  } catch {
    /* Fixed result only; logging cannot prevent cleanup. */
  }
  return value;
}

/** Exact explicit opt-in, one run, no activation/catch-up/provider mutation.
 * A launch budget stops new work but awaits in-flight canonical operations;
 * uncertain payment/notification effects are never raced or automatically retried. */
export async function runMembershipPaymentEnforcementWorker(
  deps: MembershipPaymentEnforcementWorkerDependencies
): Promise<MembershipPaymentEnforcementWorkerResult> {
  const env = deps.env ?? process.env;
  let captured: (string | undefined)[];
  try {
    if (env.MEMBERSHIP_PAYMENT_ENFORCEMENT_WORKER_ENABLED !== "true")
      return report(deps, result("disabled"));
    captured = [
      env.MEMBERSHIP_PAYMENT_ENFORCEMENT_WORKER_ENABLED,
      env.DATABASE_URL,
      env.GOCARDLESS_ACCESS_TOKEN,
      env.GOCARDLESS_ENVIRONMENT,
    ];
    if (!captured[1]?.trim() || !captured[2]?.trim())
      return report(deps, result("misconfigured"));
  } catch {
    return report(deps, result("misconfigured"));
  }
  let stopped: MembershipPaymentWorkerErrorCode | null = null;
  const stop = () => {
    stopped ??= "WORKER_STOPPED";
  };
  const monotonic = deps.monotonic ?? (() => performance.now());
  const now = deps.now ?? (() => new Date());
  let started: number, last: number;
  try {
    started = last = monotonic();
    if (!Number.isFinite(started)) throw new Error();
  } catch {
    return report(deps, result("stopped", "WORKER_TIMEOUT"));
  }
  const canRun = () => {
    if (stopped) return false;
    try {
      const current = monotonic();
      if (
        !Number.isFinite(current) ||
        current < last ||
        current - started >= MEMBERSHIP_PAYMENT_WORKER_LAUNCH_BUDGET_MS
      )
        stopped = "WORKER_TIMEOUT";
      else if (
        [
          env.MEMBERSHIP_PAYMENT_ENFORCEMENT_WORKER_ENABLED,
          env.DATABASE_URL,
          env.GOCARDLESS_ACCESS_TOKEN,
          env.GOCARDLESS_ENVIRONMENT,
        ].some((v, i) => v !== captured[i])
      )
        stopped = "WORKER_CONFIGURATION_CHANGED";
      last = current;
    } catch {
      stopped = "WORKER_CONFIGURATION_CHANGED";
    }
    return stopped === null;
  };
  let runtime: MembershipPaymentEnforcementWorkerRuntime | undefined;
  let runId = "",
    claimed = false;
  let value = result("stopped", "WORKER_STOPPED");
  const signals = deps.signals ?? process;
  const registered: ("SIGINT" | "SIGTERM")[] = [];
  try {
    for (const signal of ["SIGTERM", "SIGINT"] as const) {
      registered.push(signal);
      signals.on(signal, stop);
    }
    if (canRun()) {
      runId = (deps.runId ?? randomUUID)();
      runtime = await deps.loadRuntime(canRun);
      if (canRun()) {
        claimed = await runtime.store.start(runId, now().toISOString());
        if (!claimed) value = result("concurrent_skip");
        else if (canRun()) {
          try {
            const run = (await runtime.run(canRun)) as any;
            if (!canRun()) value = result("stopped", stopped, run?.recovered);
            else if (run?.skipped)
              value =
                run.skipped === "another reconciliation is running"
                  ? result("stopped", "WORKER_LEASE_LOST")
                  : result("stopped", "WORKER_STOPPED");
            else if (
              run?.status === "complete" &&
              run?.recovered &&
              integer(run.recovered.completed) &&
              run.recovered.pending === 0 &&
              run.recovered.failed === 0 &&
              run.recovered.errors === 0
            )
              value = result("completed", null, run.recovered);
            else if (run?.status === "in_progress" && run?.recovered)
              value = result(
                "review_required",
                "RECOVERY_REVIEW_REQUIRED",
                run.recovered
              );
            else
              value = result("failed", "RECONCILIATION_FAILED", run?.recovered);
          } catch (error) {
            const e = error as { name?: string; progress?: unknown };
            value = !canRun()
              ? result("stopped", stopped, e?.progress)
              : e?.name === "MembershipRecoveryReviewError"
                ? result(
                    "review_required",
                    "RECOVERY_REVIEW_REQUIRED",
                    e.progress
                  )
                : result("failed", "RECONCILIATION_FAILED", e?.progress);
          }
        } else value = result("stopped", stopped);
      } else value = result("stopped", stopped);
    }
  } catch (error) {
    const code = (error as Error)?.message;
    value = !canRun()
      ? result("stopped", stopped)
      : result(
          "failed",
          code === "WORKER_RECORD_INVALID" || code === "WORKER_LEASE_LOST"
            ? code
            : "WORKER_STORAGE_FAILED"
        );
  } finally {
    if (!claimed && value.status === "stopped" && stopped)
      value = { ...value, errorCode: stopped };
    // A signal/configuration change after run completion cannot refresh success.
    if (claimed && !canRun() && value.status === "completed")
      value = { ...value, status: "stopped", exitCode: 1, errorCode: stopped };
    if (claimed && runtime) {
      try {
        if (
          !(await runtime.store.finish(
            runId,
            {
              status:
                value.status === "completed"
                  ? "completed"
                  : value.status === "review_required"
                    ? "review_required"
                    : value.status === "stopped"
                      ? "stopped"
                      : "failed",
              processedEvents: value.processedEvents,
              failedEvents: value.failedEvents,
              pendingEvents: value.pendingEvents,
              errorCode: value.errorCode,
            },
            now().toISOString()
          ))
        )
          value = {
            ...value,
            status: "failed",
            exitCode: 1,
            errorCode: "WORKER_LEASE_LOST",
          };
      } catch {
        value = {
          ...value,
          status: "failed",
          exitCode: 1,
          errorCode: "WORKER_STORAGE_FAILED",
        };
      }
    }
    stop();
    if (runtime) {
      try {
        await runtime.store.close();
      } catch {
        value = {
          ...value,
          status: "failed",
          exitCode: 1,
          errorCode: "WORKER_STORAGE_FAILED",
        };
      }
      try {
        await runtime.close();
      } catch {
        value = {
          ...value,
          status: "failed",
          exitCode: 1,
          errorCode: "WORKER_STORAGE_FAILED",
        };
      }
    }
    for (const signal of registered) {
      try {
        signals.removeListener(signal, stop);
      } catch {
        value = {
          ...value,
          status: "failed",
          exitCode: 1,
          errorCode: "WORKER_STORAGE_FAILED",
        };
      }
    }
  }
  return report(deps, value);
}
