import {
  paymentFollowupDigestWorkerEnabled,
  paymentFollowupDigestWorkerReady,
} from "./payment-followup-digest-worker-policy";

/** A launch budget, not a hard timeout: do not abort uncertain in-flight mail. */
export const PAYMENT_FOLLOWUP_DIGEST_WORKER_LAUNCH_BUDGET_MS = 120_000;

type WorkerEnvironment = Record<string, string | undefined>;
export interface PaymentFollowupDigestWorkerRuntime {
  run(canRun: () => boolean): Promise<{
    ok: boolean;
    accepted?: number;
    skipped?: number | string;
    error?: string | null;
  }>;
  close(): Promise<void>;
}
export type PaymentFollowupDigestWorkerStatus =
  | "disabled"
  | "misconfigured"
  | "completed"
  | "paused"
  | "outside_window"
  | "stopped"
  | "failed";
export interface PaymentFollowupDigestWorkerResult {
  status: PaymentFollowupDigestWorkerStatus;
  exitCode: 0 | 1;
  accepted: number;
  skipped: number;
}
interface WorkerSignals {
  on(signal: "SIGTERM" | "SIGINT", listener: () => void): unknown;
  removeListener(signal: "SIGTERM" | "SIGINT", listener: () => void): unknown;
}
export interface PaymentFollowupDigestWorkerDependencies {
  env?: WorkerEnvironment;
  loadRuntime: (
    canRun: () => boolean
  ) => Promise<PaymentFollowupDigestWorkerRuntime>;
  /** Receives only fixed outcomes and nonnegative integer counts, never errors. */
  log?: (result: Readonly<PaymentFollowupDigestWorkerResult>) => void;
  monotonic?: () => number;
  signals?: WorkerSignals;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0;
}
function outcome(
  status: PaymentFollowupDigestWorkerStatus,
  accepted = 0,
  skipped = 0
): PaymentFollowupDigestWorkerResult {
  return {
    status,
    exitCode: status === "misconfigured" || status === "failed" ? 1 : 0,
    accepted: count(accepted),
    skipped: count(skipped),
  };
}
function report(
  deps: PaymentFollowupDigestWorkerDependencies,
  result: PaymentFollowupDigestWorkerResult
): PaymentFollowupDigestWorkerResult {
  try {
    if (deps.log) deps.log({ ...result });
    else {
      console.log(
        `[payment follow-up digest worker] status=${result.status} accepted=${result.accepted} skipped=${result.skipped}`
      );
    }
  } catch {
    // A logging failure must not expose errors or prevent connection cleanup.
  }
  return result;
}

/** One invocation only. No app bootstrap, timer, retry, configuration or send here. */
export async function runPaymentFollowupDigestWorker(
  deps: PaymentFollowupDigestWorkerDependencies
): Promise<PaymentFollowupDigestWorkerResult> {
  const env = deps.env ?? process.env;
  // Do not inspect credentials, import runtime modules or touch signal/clock deps
  // when the exact opt-in is absent.
  try {
    if (!paymentFollowupDigestWorkerEnabled(env))
      return report(deps, outcome("disabled"));
  } catch {
    return report(deps, outcome("misconfigured"));
  }

  let captured: [string, string, string];
  try {
    captured = [
      env.PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED!,
      env.DATABASE_URL!,
      env.RESEND_API_KEY!,
    ];
    if (
      !paymentFollowupDigestWorkerReady({
        PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED: captured[0],
        DATABASE_URL: captured[1],
        RESEND_API_KEY: captured[2],
      })
    )
      return report(deps, outcome("misconfigured"));
  } catch {
    return report(deps, outcome("misconfigured"));
  }

  let stopped = false;
  let started: number;
  let last: number;
  let monotonic: () => number;
  try {
    monotonic = deps.monotonic ?? (() => performance.now());
    started = last = monotonic();
    if (!Number.isFinite(started)) return report(deps, outcome("stopped"));
  } catch {
    return report(deps, outcome("stopped"));
  }
  const stop = () => {
    stopped = true;
  };
  const canRun = (): boolean => {
    if (stopped) return false;
    try {
      const now = monotonic();
      if (
        !Number.isFinite(now) ||
        now < last ||
        now - started >= PAYMENT_FOLLOWUP_DIGEST_WORKER_LAUNCH_BUDGET_MS ||
        env.PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED !== captured[0] ||
        env.DATABASE_URL !== captured[1] ||
        env.RESEND_API_KEY !== captured[2]
      ) {
        stop();
        return false;
      }
      last = now;
      return true;
    } catch {
      stop();
      return false;
    }
  };

  let runtime: PaymentFollowupDigestWorkerRuntime | undefined;
  let result = outcome("stopped");
  const registered: Array<"SIGTERM" | "SIGINT"> = [];
  let signals: WorkerSignals | undefined;
  try {
    signals = deps.signals ?? process;
    for (const signal of ["SIGTERM", "SIGINT"] as const) {
      registered.push(signal);
      signals.on(signal, stop);
    }
    if (canRun()) {
      runtime = await deps.loadRuntime(canRun);
      if (canRun()) {
        const run = await runtime.run(canRun);
        const permitted = canRun();
        const status = !run.ok
          ? "failed"
          : !permitted
            ? "stopped"
            : run.skipped === "paused_or_unrecognised_schedule"
              ? "paused"
              : run.skipped === "outside_london_weekday_window"
                ? "outside_window"
                : "completed";
        result = outcome(status, count(run.accepted), count(run.skipped));
      }
    }
  } catch {
    result = outcome("failed");
  } finally {
    stop();
    // Keep stop handlers installed while awaiting close, including import/run failure.
    if (runtime) {
      try {
        await runtime.close();
      } catch {
        result = outcome("failed", result.accepted, result.skipped);
      }
    }
    for (const signal of registered) {
      try {
        signals!.removeListener(signal, stop);
      } catch {
        result = outcome("failed", result.accepted, result.skipped);
      }
    }
  }
  return report(deps, result);
}
