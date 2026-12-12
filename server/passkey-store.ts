import { and, asc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import type { MySql2Database } from "drizzle-orm/mysql2";
import {
  agentRecordMerges,
  mfaAuditEvents,
  mfaFactors,
  portalSessions,
  users,
} from "../drizzle/schema";
import {
  passkeyChallenges,
  passkeyCredentials,
  passkeyRateLimits,
} from "../drizzle/passkeys";
import type { MfaAccount, MfaFactor } from "./mfa-store";
import type { PortalSession } from "./mfa-session";
import {
  assertPortalSessionRecord,
  portalSessionControlsEnabled,
  portalSessionIdHash,
  validPortalSessionId,
} from "./portal-session-service";

export type PasskeyCredential = typeof passkeyCredentials.$inferSelect;
export type PasskeyChallenge = typeof passkeyChallenges.$inferSelect;
export interface PasskeyTransaction {
  factor: MfaFactor;
  account: MfaAccount | null;
  credentials: PasskeyCredential[];
  challenges: PasskeyChallenge[];
  assertManagementSession(session: PortalSession, at: Date): Promise<void>;
  saveFactor(): Promise<void>;
  insertCredential(credential: PasskeyCredential): Promise<void>;
  updateCredential(
    credential: PasskeyCredential,
    expectedRevision: number
  ): Promise<boolean>;
  insertChallenge(challenge: PasskeyChallenge): Promise<void>;
  saveChallenge(challenge: PasskeyChallenge): Promise<void>;
  audit(event: string, at: Date): Promise<void>;
}
export interface PasskeyStore {
  transaction<T>(
    userId: number,
    work: (tx: PasskeyTransaction) => Promise<T>
  ): Promise<T>;
  findCredential(idHash: string): Promise<PasskeyCredential | null>;
  claimAuthentication(
    tokenHash: string,
    bindingHash: string,
    at: Date
  ): Promise<PasskeyChallenge | null>;
  insertAuthentication(challenge: PasskeyChallenge): Promise<void>;
  takeRate(keyHash: string, maximum: number, at: Date): Promise<boolean>;
  prune(at: Date): Promise<void>;
}
const WINDOW = 15 * 60_000;

/** No DDL, in-memory security fallback, environment load, or connection until actual use. */
export function createDrizzlePasskeyStore(
  getDatabase: () => Promise<MySql2Database<Record<string, unknown>> | null>,
  options: {
    sessionControlsEnabled?: () => boolean;
    now?: () => Date;
  } = {}
): PasskeyStore {
  const controlsEnabled =
    options.sessionControlsEnabled ?? portalSessionControlsEnabled;
  const clock = options.now ?? (() => new Date());
  const database = async () => {
    const db = await getDatabase();
    if (!db) throw new Error("Passkey storage unavailable");
    // All three tables must exist, even for a previously unenrolled account.
    await db
      .select({ id: passkeyCredentials.idHash })
      .from(passkeyCredentials)
      .limit(0);
    await db
      .select({ id: passkeyChallenges.tokenHash })
      .from(passkeyChallenges)
      .limit(0);
    await db
      .select({ id: passkeyRateLimits.keyHash })
      .from(passkeyRateLimits)
      .limit(0);
    return db;
  };
  return {
    async transaction(userId, work) {
      const db = await database();
      return db.transaction(async dbtx => {
        await dbtx
          .insert(mfaFactors)
          .values({ userId })
          .onDuplicateKeyUpdate({ set: { userId } });
        const [factor] = await dbtx
          .select()
          .from(mfaFactors)
          .where(eq(mfaFactors.userId, userId))
          .for("update");
        if (!factor) throw new Error("MFA storage unavailable");
        const [user] = await dbtx
          .select({
            id: users.id,
            openId: users.openId,
            email: users.email,
            role: users.role,
            isActive: users.isActive,
            portalStatus: users.portalStatus,
            mustChangePassword: users.mustChangePassword,
            loginMethod: users.loginMethod,
            passwordHash: users.tempPassword,
          })
          .from(users)
          .where(eq(users.id, userId))
          .for("update");
        const [merged] = await dbtx
          .select({ id: agentRecordMerges.id })
          .from(agentRecordMerges)
          .where(eq(agentRecordMerges.sourceUserId, userId))
          .for("update");
        // Match MFA's common factor -> user -> merge lock order before new security rows.
        const credentials = await dbtx
          .select()
          .from(passkeyCredentials)
          .where(eq(passkeyCredentials.userId, userId))
          .orderBy(asc(passkeyCredentials.idHash))
          .for("update");
        const challenges = await dbtx
          .select()
          .from(passkeyChallenges)
          .where(eq(passkeyChallenges.userId, userId))
          .orderBy(asc(passkeyChallenges.tokenHash))
          .for("update");
        // Security state is locked throughout work. Our own successful registration/removal
        // may rotate factor.version; the caller must own the epoch locked on entry, not
        // the new epoch this very transaction is about to publish.
        const managementVersion = factor.version;
        const managementMfaEnabled = factor.enabled;
        const tx: PasskeyTransaction = {
          factor,
          account: user ? { ...user, merged: !!merged } : null,
          credentials,
          challenges,
          async assertManagementSession(session, at) {
            if (
              !session ||
              !user ||
              factor.userId !== userId ||
              session.openId !== user.openId ||
              session.impersonatedBy !== undefined ||
              !Number.isSafeInteger(session.mfaVersion ?? 0) ||
              (session.mfaVersion ?? 0) !== managementVersion ||
              (managementMfaEnabled && session.mfaVerified !== true)
            )
              throw new Error("Invalid management session");
            if (!controlsEnabled()) return;
            if (!validPortalSessionId(session.sessionId))
              throw new Error("Invalid management session");
            // This lock follows factor -> user -> merge -> credential/challenge locks.
            // Logout/revoke must serialize with the credential mutation, never another
            // connection's unlocked read. No activity or revocation field is written.
            const [row] = await dbtx
              .select()
              .from(portalSessions)
              .where(
                and(
                  eq(
                    portalSessions.sessionIdHash,
                    portalSessionIdHash(session.sessionId)
                  ),
                  eq(portalSessions.userId, userId),
                  eq(portalSessions.mfaVersion, managementVersion),
                  isNull(portalSessions.revokedAt),
                  gt(portalSessions.absoluteExpiresAt, at),
                  gt(
                    portalSessions.lastActivityAt,
                    new Date(at.getTime() - 60 * 60_000)
                  ),
                  // A query queued behind another transaction must not accept a row
                  // that expired after the JavaScript clock was sampled.
                  sql`${portalSessions.absoluteExpiresAt} > CURRENT_TIMESTAMP(3)`,
                  sql`TIMESTAMPADD(MINUTE, 60, ${portalSessions.lastActivityAt}) > CURRENT_TIMESTAMP(3)`
                )
              )
              .for("update");
            assertPortalSessionRecord(
              user,
              session,
              row ?? null,
              new Date(Math.max(at.getTime(), clock().getTime()))
            );
          },
          async saveFactor() {
            const { userId: _, ...values } = factor;
            await dbtx
              .update(mfaFactors)
              .set(values)
              .where(eq(mfaFactors.userId, userId));
          },
          async insertCredential(credential) {
            if (credential.userId !== userId)
              throw new Error("Credential owner mismatch");
            await dbtx.insert(passkeyCredentials).values(credential);
          },
          async updateCredential(credential, expectedRevision) {
            if (
              credential.userId !== userId ||
              credential.revision !== expectedRevision + 1
            )
              throw new Error("Invalid credential revision");
            const [result] = await dbtx
              .update(passkeyCredentials)
              .set({
                counter: credential.counter,
                revision: credential.revision,
                lastUsedAt: credential.lastUsedAt,
                backedUp: credential.backedUp,
                deviceType: credential.deviceType,
                revokedAt: credential.revokedAt,
              })
              .where(
                and(
                  eq(passkeyCredentials.idHash, credential.idHash),
                  eq(passkeyCredentials.userId, userId),
                  eq(passkeyCredentials.revision, expectedRevision),
                  isNull(passkeyCredentials.revokedAt)
                )
              );
            return result.affectedRows === 1;
          },
          async insertChallenge(challenge) {
            if (challenge.userId !== userId)
              throw new Error("Challenge owner mismatch");
            await dbtx.insert(passkeyChallenges).values(challenge);
          },
          async saveChallenge(challenge) {
            await dbtx
              .update(passkeyChallenges)
              .set({
                consumedAt: challenge.consumedAt,
                completedAt: challenge.completedAt,
              })
              .where(
                and(
                  eq(passkeyChallenges.tokenHash, challenge.tokenHash),
                  eq(passkeyChallenges.userId, userId)
                )
              );
          },
          async audit(event, at) {
            await dbtx.insert(mfaAuditEvents).values({
              userId,
              event,
              factorVersion: factor.version,
              occurredAt: at,
            });
          },
        };
        return work(tx);
      });
    },
    async findCredential(idHash) {
      const db = await database();
      const [found] = await db
        .select()
        .from(passkeyCredentials)
        .where(eq(passkeyCredentials.idHash, idHash))
        .limit(1);
      return found ?? null;
    },
    async claimAuthentication(tokenHash, bindingHash, at) {
      const db = await database();
      // This short claim commits before any account transaction, never holding challenge then factor locks.
      return db.transaction(async tx => {
        const [challenge] = await tx
          .select()
          .from(passkeyChallenges)
          .where(eq(passkeyChallenges.tokenHash, tokenHash))
          .for("update");
        if (
          !challenge ||
          challenge.kind !== "authentication" ||
          challenge.consumedAt
        )
          return null;
        await tx
          .update(passkeyChallenges)
          .set({ consumedAt: at })
          .where(eq(passkeyChallenges.tokenHash, tokenHash));
        if (
          challenge.bindingHash !== bindingHash ||
          challenge.expiresAt.getTime() <= at.getTime()
        )
          return null;
        return { ...challenge, consumedAt: at };
      });
    },
    async insertAuthentication(challenge) {
      if (challenge.kind !== "authentication" || challenge.userId !== null)
        throw new Error("Invalid authentication challenge");
      const db = await database();
      await db.insert(passkeyChallenges).values(challenge);
    },
    async takeRate(keyHash, maximum, at) {
      const db = await database();
      return db.transaction(async tx => {
        const expiresAt = new Date(at.getTime() + WINDOW);
        await tx
          .insert(passkeyRateLimits)
          .values({ keyHash, count: 0, windowStartedAt: at, expiresAt })
          .onDuplicateKeyUpdate({ set: { keyHash } });
        const [row] = await tx
          .select()
          .from(passkeyRateLimits)
          .where(eq(passkeyRateLimits.keyHash, keyHash))
          .for("update");
        if (!row) throw new Error("Rate storage unavailable");
        if (at.getTime() >= row.expiresAt.getTime()) {
          row.count = 0;
          row.windowStartedAt = at;
          row.expiresAt = expiresAt;
        }
        if (row.count >= maximum) return false;
        await tx
          .update(passkeyRateLimits)
          .set({
            count: row.count + 1,
            windowStartedAt: row.windowStartedAt,
            expiresAt: row.expiresAt,
          })
          .where(eq(passkeyRateLimits.keyHash, keyHash));
        return true;
      });
    },
    async prune(at) {
      const db = await database();
      // Indexed bounded garbage collection on each begin; no scheduler or unbounded table scan.
      await db
        .delete(passkeyChallenges)
        .where(lt(passkeyChallenges.expiresAt, at))
        .limit(64);
      await db
        .delete(passkeyRateLimits)
        .where(lt(passkeyRateLimits.expiresAt, at))
        .limit(64);
    },
  };
}
export const defaultPasskeyStore = createDrizzlePasskeyStore(async () => {
  const { getDb } = await import("./db");
  return getDb();
});
