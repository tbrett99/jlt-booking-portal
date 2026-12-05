import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { users } from "../drizzle/schema";
import { requireFreshHqSuperAdmin, type HqActor } from "./management-hq-store";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import { hqReadDeadline } from "./management-hq-read-deadline";

// Request-local provenance: neither JSON input nor a client readOnly flag can mint it.
// Writes, imports and native workers continue using the original strict authority.
const readRequest = Symbol("hq-read-only-query");
export type HqReadActor = HqActor & {
  email?: unknown;
  [readRequest]?: true;
};

export function hqReadRequestActor<T extends HqReadActor>(
  actor: T,
  type: "query" | "mutation" | "subscription"
): T {
  if (type !== "query" || !isReadOnlyPortalAccount(actor)) {
    if (!actor[readRequest]) return actor;
    const clone = { ...actor };
    delete clone[readRequest];
    return clone;
  }
  return Object.defineProperty({ ...actor }, readRequest, { value: true });
}

function restrictedRead(actor: HqReadActor): boolean {
  return actor?.[readRequest] === true && isReadOnlyPortalAccount(actor);
}

function deny(): never {
  throw new TRPCError({
    code: "FORBIDDEN",
    message: "Active Super Admin access required.",
  });
}

function assertReadRow(row: any, actor: HqReadActor, raw: boolean): void {
  if (
    !Number.isSafeInteger(actor.id) ||
    actor.id < 1 ||
    actor.role !== "super_admin" ||
    !row ||
    (raw ? Number(row.id) : row.id) !== actor.id ||
    row.role !== "super_admin" ||
    (raw ? Number(row.isActive) !== 1 : row.isActive !== true) ||
    !isReadOnlyPortalAccount(row) ||
    (row.portalStatus !== "active" && row.portalStatus !== "onboarding")
  )
    deny();
}

export async function requireFreshHqReadActor(db: any, actor: HqReadActor) {
  if (!restrictedRead(actor)) return requireFreshHqSuperAdmin(db, actor);
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Management HQ access could not be verified.",
    });
  const rows = await db
    .select({
      id: users.id,
      role: users.role,
      isActive: users.isActive,
      portalStatus: users.portalStatus,
      email: users.email,
    })
    .from(users)
    .where(eq(users.id, actor.id))
    .limit(2);
  if (!Array.isArray(rows) || rows.length !== 1) deny();
  assertReadRow(rows[0], actor, false);
}

/** Same startup-bound reporting database and fresh eligibility as normal HQ reads.
 * Native worker and write callers never receive the request-local read provenance.
 */
export async function requireHqReadBackgroundActor(
  pool: import("mysql2/promise").Pool,
  actorId: number,
  actor: HqReadActor
) {
  const runtime = await import("./management-hq-background-pool");
  if (!restrictedRead(actor))
    return runtime.requireHqBackgroundActor(pool, actorId);
  if (actorId !== actor.id) deny();
  runtime.assertHqBackgroundDatabaseBinding();
  let rows: any;
  try {
    [rows] = await hqReadDeadline(() =>
      pool.execute(
        "SELECT id,role,isActive,portalStatus,email FROM users WHERE id = ? LIMIT 2",
        [actorId]
      )
    );
  } finally {
    runtime.assertHqBackgroundDatabaseBinding();
  }
  if (!Array.isArray(rows) || rows.length !== 1) deny();
  assertReadRow(rows[0], actor, true);
}
