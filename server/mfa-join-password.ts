import bcrypt from "bcryptjs";
import { eq, and, isNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  joinSessions,
  users,
  agentRecordMerges,
  mfaFactors,
  mfaLoginChallenges,
  mfaAuditEvents,
} from "../drizzle/schema";
import { getDb } from "./db";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import { mfaFeatureEnabled, mfaConfigured } from "./mfa-service";

/** Completing signup consumes its bearer capability; later password changes use recovery. */
export async function completeJoinPassword(
  sessionToken: string,
  password: string
) {
  const database = await getDb();
  if (!database)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Account setup is unavailable.",
    });
  const hashed = await bcrypt.hash(password, 12);
  const pilot = mfaFeatureEnabled();
  return database.transaction(async tx => {
    const sessions = await tx
      .select()
      .from(joinSessions)
      .where(eq(joinSessions.sessionToken, sessionToken))
      .limit(1)
      .for("update");
    const session = sessions[0];
    const now = new Date();
    if (!session || session.expiresAt.getTime() <= now.getTime())
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Session not found or expired",
      });
    if (session.step !== "complete")
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Payment not yet confirmed. Please wait a moment and refresh.",
      });
    if (!session.userId)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "Account not yet created — please wait a moment and try again.",
      });
    // Use the same factor -> user -> merge ordering as authenticator transactions.
    // The signup row is not used by those transactions, so it can be locked first.
    let factor: typeof mfaFactors.$inferSelect | undefined;
    if (pilot) {
      if (!mfaConfigured())
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Account setup is unavailable.",
        });
      await tx
        .select({ hash: mfaLoginChallenges.tokenHash })
        .from(mfaLoginChallenges)
        .limit(0);
      await tx.select({ id: mfaAuditEvents.id }).from(mfaAuditEvents).limit(0);
      await tx
        .insert(mfaFactors)
        .values({ userId: session.userId })
        .onDuplicateKeyUpdate({ set: { userId: session.userId } });
      [factor] = await tx
        .select()
        .from(mfaFactors)
        .where(eq(mfaFactors.userId, session.userId))
        .for("update");
      if (!factor)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Account setup is unavailable.",
        });
    }
    const people = await tx
      .select()
      .from(users)
      .where(eq(users.id, session.userId))
      .limit(1)
      .for("update");
    const user = people[0];
    const merged = await tx
      .select({ id: agentRecordMerges.id })
      .from(agentRecordMerges)
      .where(eq(agentRecordMerges.sourceUserId, session.userId))
      .limit(1)
      .for("update");
    if (
      !user ||
      !user.isActive ||
      merged.length ||
      ["cancelled", "paused", "suspended"].includes(user.portalStatus) ||
      isReadOnlyPortalAccount(user)
    )
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Account authentication unavailable.",
      });
    if (factor?.enabled)
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Sign in with your password and authenticator. Signup links cannot reset this account.",
      });
    if (factor) {
      if (factor.version >= 2147483647)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Account setup is unavailable.",
        });
      const version = factor.version > 0 ? factor.version + 1 : 0;
      await tx
        .update(mfaFactors)
        .set({
          version,
          pendingIdHash: null,
          pendingEncryptedSeed: null,
          pendingExpiresAt: null,
          pendingVersion: null,
        })
        .where(eq(mfaFactors.userId, user.id));
      await tx
        .update(mfaLoginChallenges)
        .set({ consumedAt: now })
        .where(
          and(
            eq(mfaLoginChallenges.userId, user.id),
            isNull(mfaLoginChallenges.consumedAt)
          )
        );
      await tx
        .insert(mfaAuditEvents)
        .values({
          userId: user.id,
          event: "password_changed",
          factorVersion: version,
          occurredAt: now,
        });
    }
    await tx
      .update(users)
      .set({ tempPassword: hashed, mustChangePassword: false })
      .where(eq(users.id, user.id));
    await tx
      .update(joinSessions)
      .set({ expiresAt: now })
      .where(eq(joinSessions.id, session.id));
    return { ...user, tempPassword: hashed, mustChangePassword: false };
  });
}
