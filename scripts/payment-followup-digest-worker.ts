import { pathToFileURL } from "node:url";
import {
  runPaymentFollowupDigestWorker,
  type PaymentFollowupDigestWorkerRuntime,
} from "../server/payment-followup-digest-worker";

/** Called only after the worker's exact opt-in/readiness checks. Reuses the
 * existing DB module's pool; never bootstraps the app or creates a second pool. */
export async function loadPaymentFollowupDigestWorkerRuntime(
  canRun: () => boolean
): Promise<PaymentFollowupDigestWorkerRuntime> {
  if (!canRun()) throw new Error("WORKER_STOPPED");
  const { getRawDbPool } = await import("../server/db");
  if (!canRun()) throw new Error("WORKER_STOPPED");
  const pool = await getRawDbPool();
  let closing: Promise<void> | undefined;
  return {
    async run(allowed) {
      if (!allowed()) return { ok: true, skipped: "worker_stopped" };
      // Import/build is inside the core runner's try/finally so even an import
      // failure closes the pool acquired above. Never configure or auto-enable.
      const { createPaymentFollowupDigestRuntime } = await import(
        "../server/payment-followup-digest"
      );
      const { PAYMENT_FOLLOWUP_DIGEST_WORKER_UID } = await import(
        "../server/payment-followup-digest-worker-policy"
      );
      if (!allowed()) return { ok: true, skipped: "worker_stopped" };
      const service = createPaymentFollowupDigestRuntime({ canRun: allowed });
      if (!allowed()) return { ok: true, skipped: "worker_stopped" };
      return service.run(PAYMENT_FOLLOWUP_DIGEST_WORKER_UID);
    },
    close() {
      // Promise construction also remembers a synchronous pool.end failure.
      return (closing ??= Promise.resolve().then(() => pool.end()));
    },
  };
}

export async function main(): Promise<void> {
  const result = await runPaymentFollowupDigestWorker({
    loadRuntime: loadPaymentFollowupDigestWorkerRuntime,
  });
  process.exitCode = result.exitCode;
}

// Importable for provider-free tests; the standalone Railway command runs once.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void main().catch(() => {
    // Fixed output only: never print caught errors, configuration or payloads.
    console.error(
      "[payment follow-up digest worker] status=failed accepted=0 skipped=0"
    );
    process.exitCode = 1;
  });
}
