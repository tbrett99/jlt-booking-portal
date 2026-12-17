import { TRPCError } from "@trpc/server";
import { drizzle } from "drizzle-orm/mysql2";
import { getRawDbPool } from "./db";
import { goCardlessIdentityAdmission, type GoCardlessIdentityAdmission } from "./gocardless-identity-admission";

type LockDependencies = { pool: any; makeDatabase: (connection: any) => any; admission?: GoCardlessIdentityAdmission };

/** Server-scoped lock for the single-agent and bulk email-link paths. */
export async function withGoCardlessEmailLinkLock<T>(
  work: (database: any) => Promise<T>,
  dependencies?: LockDependencies,
): Promise<T> {
  return await (dependencies?.admission ?? goCardlessIdentityAdmission).run(() => executeEmailLinkLock(work, dependencies));
}

async function executeEmailLinkLock<T>(
  work: (database: any) => Promise<T>,
  dependencies?: LockDependencies,
): Promise<T> {
  const pool = dependencies?.pool ?? await getRawDbPool();
  const connection = await pool.getConnection();
  let acquired = false;
  let destroyed = false;
  let acquisitionUncertain = true;
  try {
    const [rows] = await connection.query("SELECT GET_LOCK(?, ?) AS acquired", ["jlt-gc-email-links", 10]);
    if (!Array.isArray(rows) || rows.length !== 1 || !rows[0] || typeof rows[0] !== "object" || Array.isArray(rows[0]) ||
        ![1, 0, null].includes(rows[0].acquired)) {
      throw new Error("Identity lock acquisition result was not acknowledged");
    }
    acquisitionUncertain = false;
    acquired = rows[0].acquired === 1;
    if (!acquired) throw new TRPCError({ code: "CONFLICT", message: "Another GoCardless link is being reviewed. No records have been changed; please try again shortly." });
    // work must await its transaction's commit before we release the lock.
    return await work(dependencies?.makeDatabase(connection) ?? drizzle(connection));
  } finally {
    if (acquisitionUncertain) {
      // GET_LOCK may have succeeded on the server before its response was lost.
      connection.destroy();
      destroyed = true;
    }
    if (acquired) {
      try {
        const [rows] = await connection.query("SELECT RELEASE_LOCK(?) AS released", ["jlt-gc-email-links"]);
        if (Number(rows?.[0]?.released) !== 1) throw new Error("Link lock release was not acknowledged");
      } catch {
        // A session-scoped lock must never return to the reusable pool.
        connection.destroy();
        destroyed = true;
      }
    }
    if (!destroyed) connection.release();
  }
}
