import { pathToFileURL } from "node:url";
import {
  createMembershipPaymentWorkerStore,
  runMembershipPaymentEnforcementWorker,
  type MembershipPaymentEnforcementWorkerRuntime,
} from "../server/membership-payment-enforcement-worker";

/** Only the core runner calls this, after exact enabled=true and DB/token checks.
 * No website bootstrap, second pool, interval, catch-up or configuration writer. */
export async function loadMembershipPaymentEnforcementWorkerRuntime(
  canRun: () => boolean
): Promise<MembershipPaymentEnforcementWorkerRuntime> {
  if (!canRun()) throw new Error("WORKER_STOPPED");
  // Reject malformed connection syntax before the existing DB helper can log
  // connection errors. Never include configuration or caught errors in output.
  const uri = new URL(process.env.DATABASE_URL!);
  if (
    !["mysql:", "mysql2:"].includes(uri.protocol) ||
    !uri.hostname ||
    !uri.pathname ||
    uri.pathname === "/"
  )
    throw new Error("WORKER_STORAGE_FAILED");
  const { getRawDbPool } = await import("../server/db");
  if (!canRun()) throw new Error("WORKER_STOPPED");
  const pool = await getRawDbPool();
  let closing: Promise<void> | undefined;
  return {
    store: createMembershipPaymentWorkerStore(pool),
    async run(allowed) {
      if (!allowed()) return { skipped: "worker_stopped" };
      // Import lives inside the runner's cleanup boundary, so failed imports
      // still close the pool acquired above. This is the existing engine only.
      const { reconcileMembershipPayments } = await import(
        "../server/membership-payment-sync"
      );
      if (!allowed()) return { skipped: "worker_stopped" };
      return reconcileMembershipPayments({ canRun: allowed });
    },
    close() {
      return (closing ??= Promise.resolve().then(() => pool.end()));
    },
  };
}

export async function main(): Promise<void> {
  // The canonical DB/mail helpers retain legacy logs that can include addresses
  // or caught provider errors. In this dedicated one-shot process, suppress
  // those logs for the entire lazy runtime boundary and emit only our fixed DTO.
  // Restore on every path; imported/test use does not alter the host's console.
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  const saved = methods.map(method => console[method]);
  const safeLog = console.log.bind(console);
  try {
    for (const method of methods) console[method] = () => undefined;
    const result = await runMembershipPaymentEnforcementWorker({
      loadRuntime: loadMembershipPaymentEnforcementWorkerRuntime,
      log(value) {
        safeLog(
          `[membership payment enforcement worker] status=${value.status} processed=${value.processedEvents} failed=${value.failedEvents} pending=${value.pendingEvents} error=${value.errorCode ?? "none"}`
        );
      },
    });
    process.exitCode = result.exitCode;
  } finally {
    methods.forEach((method, index) => {
      console[method] = saved[index];
    });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void main().catch(() => {
    console.error(
      "[membership payment enforcement worker] status=failed processed=0 failed=0 pending=0 error=WORKER_STORAGE_FAILED"
    );
    process.exitCode = 1;
  });
}
