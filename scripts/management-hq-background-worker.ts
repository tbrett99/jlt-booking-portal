import "dotenv/config";
import { createPool, type RowDataPacket } from "mysql2/promise";
import {
  createHqBackgroundCoordinator,
  hqBackgroundEnabled,
} from "../server/management-hq-background";
import {
  createHqRegularUpdatesController,
  hqRegularUpdatesEnabled,
} from "../server/management-hq-regular-updates";
import {
  HqLiveError,
  safeHqLiveErrorCode,
} from "../server/management-hq-live-store";
import { hqReadDeadline } from "../server/management-hq-read-deadline";
import { formatHqTimeoutDiagnostic } from "../server/management-hq-timeout-log";

/** Dedicated Railway Cron start command. No web-server import, schema migration,
 * operational scheduler, setInterval, detached promise, or provider write. */
async function main() {
  const initialEnabled = hqBackgroundEnabled();
  const regularEnabled = hqRegularUpdatesEnabled();
  if (!initialEnabled && !regularEnabled) {
    console.log("[HQ initial background] disabled; no import started.");
    return;
  }
  if (!process.env.DATABASE_URL) throw new HqLiveError("STORE_UNAVAILABLE");
  const pool = createPool({
    uri: process.env.DATABASE_URL,
    connectionLimit: 3,
    waitForConnections: true,
    queueLimit: 10,
    connectTimeout: 10000,
    timezone: "Z",
  });
  let stopped = false;
  let regular: ReturnType<typeof createHqRegularUpdatesController> | undefined;
  const stop = () => {
    stopped = true;
    regular?.stop();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  const authorize = async (actorId: number) => {
    if (stopped) throw new HqLiveError("AUTH_DENIED");
    const [rows] = await hqReadDeadline(() =>
      pool.execute<RowDataPacket[]>(
        "SELECT id,role,isActive,portalStatus FROM users WHERE id = ? LIMIT 2",
        [actorId]
      )
    );
    if (
      stopped ||
      rows.length !== 1 ||
      Number(rows[0].id) !== actorId ||
      rows[0].role !== "super_admin" ||
      Number(rows[0].isActive) !== 1 ||
      rows[0].portalStatus !== "active"
    )
      throw new HqLiveError("AUTH_DENIED");
  };
  try {
    let initialResult: { status: string; batches: number } | undefined;
    if (initialEnabled) {
      const coordinator = createHqBackgroundCoordinator({ pool, authorize });
      initialResult = await coordinator.run();
    }
    if (regularEnabled && !stopped) {
      regular = createHqRegularUpdatesController({
        pool,
        authorize,
        onTimeoutDiagnostic: diagnostic => {
          const line = formatHqTimeoutDiagnostic(diagnostic);
          if (line) console.log(line);
        },
      });
      const result = await regular.run();
      if (
        result.status === "needs_attention" ||
        result.status === "full_backfill_required"
      )
        process.exitCode = 1;
      const diagnostic =
        result.errorCode === undefined
          ? ""
          : `; code: ${safeHqLiveErrorCode(result.errorCode)}`;
      console.log(`[HQ regular updates] ${result.status}${diagnostic}.`);
    }
    if (initialResult) {
      console.log(
        `[HQ initial background] ${initialResult.status}; bounded batches: ${initialResult.batches}.`
      );
      if (initialResult.status === "failed") process.exitCode = 1;
    }
  } finally {
    regular?.stop();
    process.removeListener("SIGTERM", stop);
    process.removeListener("SIGINT", stop);
    await pool.end();
  }
}
main().catch(error => {
  // Never log arbitrary database/provider errors, credential-bearing URIs, or data.
  // Inspect only an own data property: never invoke an arbitrary code getter.
  let code = "STORE_UNAVAILABLE";
  try {
    code = safeHqLiveErrorCode(
      error !== null && typeof error === "object"
        ? Object.getOwnPropertyDescriptor(error, "code")?.value
        : undefined
    );
  } catch {
    // Even a hostile Proxy must not prevent the fixed safe shutdown message.
  }
  console.error(
    `[HQ background worker] stopped; code: ${code}; check protected Management HQ status.`
  );
  process.exitCode = 1;
});
