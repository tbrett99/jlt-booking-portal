import { TRPCError } from "@trpc/server";
import { and, eq, inArray, or } from "drizzle-orm";
import {
  agentRecordMerges,
  staffAccessAudit,
  users,
  type User,
} from "../drizzle/schema";
import { getDb } from "./db";

// Explicit owner approval, 10 December 2026 at 19:44:26: account 47 may use
// its own agent records under retired account 760. This is NOT inferred from
// retirement, a shared name/email, a merge chain, or a general admin privilege.
// It grants no login, impersonation, booking transfer, payee reassignment, or MFA authority.
const PRIMARY_OWNER_ID = 47;
const RETIRED_OWNER_ID = 760;
const OWNER_EMAIL = "max@thejltgroup.co.uk";
const OWNER_ROLE = "super_admin";
const RETIREMENT_ACTION = "duplicate_admin_login_retired";

// Exact original association evidence from Max-Super-Admin-login-recovery.sql,
// lines 116–124 (values guarded by that transaction's original-user checks).
// The November retirement is evidence, not the December self-link approval.
const ORIGINAL_RETIREMENT_METADATA = Object.freeze({
  primaryUserId: PRIMARY_OWNER_ID,
  retiredUserId: RETIRED_OWNER_ID,
  originalEmail: OWNER_EMAIL,
  originalName: "Max Kelly",
  originalRole: OWNER_ROLE,
  originalLoginMethod: "email",
  originalIsActive: 1,
  originalPortalStatus: "active",
  newEmail: null,
  newIsActive: 0,
  reason:
    "Owner approved 5 November 2026: keep current password-login Super Admin 47 and retire obsolete duplicate login 760. No deletion, merge, password or financial changes.",
  source: "Owner-approved Railway recovery transaction",
});

const invalidFacts = Symbol("invalid-own-agent-identity");
const SAFE_ERROR_MESSAGE = "Unable to verify your own agent identity.";

function usablePortalStatus(status: unknown): status is "active" | "in_notice" {
  return status === "active" || status === "in_notice";
}

function matchesOriginalRetirement(value: unknown): boolean {
  const metadata: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (
    !metadata ||
    typeof metadata !== "object" ||
    Array.isArray(metadata) ||
    (Object.getPrototypeOf(metadata) !== Object.prototype &&
      Object.getPrototypeOf(metadata) !== null)
  ) {
    return false;
  }
  const expectedEntries = Object.entries(ORIGINAL_RETIREMENT_METADATA);
  const record = metadata as Record<string, unknown>;
  return (
    Object.keys(record).length === expectedEntries.length &&
    expectedEntries.every(
      ([key, expected]) =>
        Object.prototype.hasOwnProperty.call(record, key) &&
        record[key] === expected
    )
  );
}

/** Resolve only the caller's approved own-agent scope; never mutate caller or DB. */
export async function getOwnAgentIdentity(user: User): Promise<{
  ownerIds: number[];
  linkedOwner: { id: number; portalStatus: string } | null;
}> {
  // All other users, including other admins and the retired login itself, keep
  // exactly their own ID, without even obtaining a database handle.
  if (
    user.id !== PRIMARY_OWNER_ID ||
    user.email !== OWNER_EMAIL ||
    user.role !== OWNER_ROLE
  ) {
    return { ownerIds: [user.id], linkedOwner: null };
  }

  try {
    // Deliberately fresh on EVERY call: no session snapshot or cached approval.
    const db = await getDb();
    if (!db) throw new Error();
    const ownerIds = [PRIMARY_OWNER_ID, RETIRED_OWNER_ID];
    const currentUsers = await db
      .select({
        id: users.id,
        email: users.email,
        role: users.role,
        isActive: users.isActive,
        portalStatus: users.portalStatus,
        mustChangePassword: users.mustChangePassword,
        loginMethod: users.loginMethod,
      })
      .from(users)
      .where(inArray(users.id, ownerIds));
    const primary = currentUsers.find(row => row.id === PRIMARY_OWNER_ID);
    const retired = currentUsers.find(row => row.id === RETIRED_OWNER_ID);
    if (
      currentUsers.length !== 2 ||
      !primary ||
      primary.email !== OWNER_EMAIL ||
      primary.role !== OWNER_ROLE ||
      primary.isActive !== true ||
      primary.mustChangePassword !== false ||
      !usablePortalStatus(primary.portalStatus) ||
      !retired ||
      retired.role !== OWNER_ROLE ||
      retired.isActive !== false ||
      retired.email !== null ||
      retired.loginMethod !== "email" ||
      !usablePortalStatus(retired.portalStatus)
    ) {
      throw invalidFacts;
    }

    // Read the original staff-access association, never task/operation audits.
    // Two rows suffice to detect duplicates; accepting the first is unsafe.
    const audits = await db
      .select({
        actorId: staffAccessAudit.actorId,
        targetUserId: staffAccessAudit.targetUserId,
        action: staffAccessAudit.action,
        metadata: staffAccessAudit.metadata,
      })
      .from(staffAccessAudit)
      .where(
        and(
          eq(staffAccessAudit.actorId, PRIMARY_OWNER_ID),
          eq(staffAccessAudit.targetUserId, RETIRED_OWNER_ID),
          eq(staffAccessAudit.action, RETIREMENT_ACTION)
        )
      )
      .limit(2);
    if (
      audits.length !== 1 ||
      audits[0].actorId !== PRIMARY_OWNER_ID ||
      audits[0].targetUserId !== RETIRED_OWNER_ID ||
      audits[0].action !== RETIREMENT_ACTION ||
      !matchesOriginalRetirement(audits[0].metadata)
    ) {
      throw invalidFacts;
    }

    // Neither endpoint may participate in ANY merge, on either side. Do not
    // follow a chain or expand this deliberately fixed two-account scope.
    const merges = await db
      .select({
        sourceUserId: agentRecordMerges.sourceUserId,
        primaryUserId: agentRecordMerges.primaryUserId,
      })
      .from(agentRecordMerges)
      .where(
        or(
          inArray(agentRecordMerges.sourceUserId, ownerIds),
          inArray(agentRecordMerges.primaryUserId, ownerIds)
        )
      )
      .limit(1);
    if (merges.length !== 0) throw invalidFacts;

    // Preserve 47's own bookings as well as 760's history; no ownership writes.
    return {
      ownerIds,
      linkedOwner: { id: RETIRED_OWNER_ID, portalStatus: retired.portalStatus },
    };
  } catch (error) {
    // Never expose read errors, SQL, metadata, or upstream TRPCError details.
    // Do not attach the original exception as a cause either.
    throw new TRPCError({
      code: error === invalidFacts ? "FORBIDDEN" : "INTERNAL_SERVER_ERROR",
      message: SAFE_ERROR_MESSAGE,
    });
  }
}

export async function getOwnAgentOwnerIds(user: User): Promise<number[]> {
  return (await getOwnAgentIdentity(user)).ownerIds;
}
