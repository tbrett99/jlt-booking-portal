import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { MySql2Database } from "drizzle-orm/mysql2";
import {
  agentRecordMerges,
  mfaAuditEvents,
  mfaFactors,
  mfaLoginChallenges,
  mfaRecoveryCodes,
  users,
} from "../drizzle/schema";

export type MfaFactor = typeof mfaFactors.$inferSelect;
export type MfaChallenge = typeof mfaLoginChallenges.$inferSelect;
export type MfaAccount = Pick<
  typeof users.$inferSelect,
  | "id"
  | "openId"
  | "email"
  | "isActive"
  | "portalStatus"
  | "mustChangePassword"
  | "loginMethod"
> & { merged: boolean; passwordHash: string | null; role?: unknown };
export interface MfaTransaction {
  factor: MfaFactor;
  account: MfaAccount | null;
  saveFactor(): Promise<void>;
  writePassword(
    passwordHash: string,
    mustChangePassword: boolean
  ): Promise<void>;
  recoveryCount(): Promise<number>;
  replaceRecoveryHashes(hashes: string[]): Promise<void>;
  consumeRecovery(hash: string, now: Date): Promise<boolean>;
  challenge(hash: string): Promise<MfaChallenge | null>;
  challenges(): Promise<MfaChallenge[]>;
  insertChallenge(challenge: MfaChallenge): Promise<void>;
  saveChallenge(challenge: MfaChallenge): Promise<void>;
  invalidateChallenges(now: Date): Promise<void>;
  audit(event: string, now: Date): Promise<void>;
}
export interface MfaStore {
  readState(
    userId: number
  ): Promise<{ factor: MfaFactor | null; recoveryCodesRemaining: number }>;
  findChallenge(hash: string): Promise<MfaChallenge | null>;
  transaction<T>(
    userId: number,
    work: (tx: MfaTransaction) => Promise<T>
  ): Promise<T>;
}
export function emptyMfaFactor(userId: number): MfaFactor {
  return {
    userId,
    enabled: false,
    version: 0,
    encryptedSeed: null,
    lastAcceptedStep: null,
    enabledAt: null,
    pendingIdHash: null,
    pendingEncryptedSeed: null,
    pendingExpiresAt: null,
    pendingVersion: null,
    failureCount: 0,
    failureWindowStartedAt: null,
    blockedUntil: null,
    challengeCount: 0,
    challengeWindowStartedAt: null,
  };
}

/** No process cache, in-memory rate limit, schema migration, or nontransactional write fallback. */
export function createDrizzleMfaStore(
  getDatabase: () => Promise<MySql2Database<Record<string, unknown>> | null>
): MfaStore {
  const database = async () => {
    const db = await getDatabase();
    if (!db) throw new Error("MFA storage unavailable.");
    return db;
  };
  const assertSchema = async (db: MySql2Database<Record<string, unknown>>) => {
    // All pilot tables must exist even before an account has enrolled. No DDL is executed here.
    await db
      .select({ hash: mfaLoginChallenges.tokenHash })
      .from(mfaLoginChallenges)
      .limit(0);
    await db.select({ id: mfaAuditEvents.id }).from(mfaAuditEvents).limit(0);
    await db
      .select({ id: mfaRecoveryCodes.id })
      .from(mfaRecoveryCodes)
      .limit(0);
  };
  return {
    async readState(userId) {
      const db = await database();
      await assertSchema(db);
      const [factor] = await db
        .select()
        .from(mfaFactors)
        .where(eq(mfaFactors.userId, userId))
        .limit(1);
      const [count] = await db
        .select({ total: sql<number>`count(*)` })
        .from(mfaRecoveryCodes)
        .where(
          and(
            eq(mfaRecoveryCodes.userId, userId),
            isNull(mfaRecoveryCodes.usedAt)
          )
        );
      return {
        factor: factor ?? null,
        recoveryCodesRemaining: Number(count?.total ?? 0),
      };
    },
    async findChallenge(hash) {
      const db = await database();
      const [challenge] = await db
        .select()
        .from(mfaLoginChallenges)
        .where(eq(mfaLoginChallenges.tokenHash, hash))
        .limit(1);
      return challenge ?? null;
    },
    async transaction(userId, work) {
      const db = await database();
      await assertSchema(db);
      return db.transaction(async dbtx => {
        // The unique account factor is the common serialization point, including first enrollment.
        await dbtx
          .insert(mfaFactors)
          .values({ userId })
          .onDuplicateKeyUpdate({ set: { userId } });
        const [factor] = await dbtx
          .select()
          .from(mfaFactors)
          .where(eq(mfaFactors.userId, userId))
          .for("update");
        if (!factor) throw new Error("MFA storage unavailable.");
        // Every operation uses factor -> user -> merge -> challenge(s) -> recovery ordering.
        const [user] = await dbtx
          .select({
            id: users.id,
            openId: users.openId,
            email: users.email,
            isActive: users.isActive,
            portalStatus: users.portalStatus,
            mustChangePassword: users.mustChangePassword,
            loginMethod: users.loginMethod,
            passwordHash: users.tempPassword,
            role: users.role,
          })
          .from(users)
          .where(eq(users.id, userId))
          .for("update");
        const [merged] = await dbtx
          .select({ id: agentRecordMerges.id })
          .from(agentRecordMerges)
          .where(eq(agentRecordMerges.sourceUserId, userId))
          .for("update");
        // Lock the account's challenge set before any recovery-row operations, including management.
        await dbtx
          .select({ tokenHash: mfaLoginChallenges.tokenHash })
          .from(mfaLoginChallenges)
          .where(eq(mfaLoginChallenges.userId, userId))
          .orderBy(asc(mfaLoginChallenges.tokenHash))
          .for("update");
        const tx: MfaTransaction = {
          factor,
          account: user ? { ...user, merged: !!merged } : null,
          async saveFactor() {
            const { userId: _, ...values } = factor;
            await dbtx
              .update(mfaFactors)
              .set(values)
              .where(eq(mfaFactors.userId, userId));
          },
          async writePassword(passwordHash, mustChangePassword) {
            if (!user) throw new Error("MFA account unavailable.");
            await dbtx
              .update(users)
              .set({ tempPassword: passwordHash, mustChangePassword })
              .where(eq(users.id, userId));
          },
          async recoveryCount() {
            const [count] = await dbtx
              .select({ total: sql<number>`count(*)` })
              .from(mfaRecoveryCodes)
              .where(
                and(
                  eq(mfaRecoveryCodes.userId, userId),
                  isNull(mfaRecoveryCodes.usedAt)
                )
              );
            return Number(count?.total ?? 0);
          },
          async replaceRecoveryHashes(hashes) {
            await dbtx
              .delete(mfaRecoveryCodes)
              .where(eq(mfaRecoveryCodes.userId, userId));
            if (hashes.length)
              await dbtx
                .insert(mfaRecoveryCodes)
                .values(hashes.map(codeHash => ({ userId, codeHash })));
          },
          async consumeRecovery(hash, now) {
            const [code] = await dbtx
              .select()
              .from(mfaRecoveryCodes)
              .where(
                and(
                  eq(mfaRecoveryCodes.userId, userId),
                  eq(mfaRecoveryCodes.codeHash, hash)
                )
              )
              .for("update");
            if (!code || code.usedAt) return false;
            await dbtx
              .update(mfaRecoveryCodes)
              .set({ usedAt: now })
              .where(eq(mfaRecoveryCodes.id, code.id));
            return true;
          },
          async challenge(hash) {
            const [challenge] = await dbtx
              .select()
              .from(mfaLoginChallenges)
              .where(
                and(
                  eq(mfaLoginChallenges.userId, userId),
                  eq(mfaLoginChallenges.tokenHash, hash)
                )
              )
              .for("update");
            return challenge ?? null;
          },
          async challenges() {
            return dbtx
              .select()
              .from(mfaLoginChallenges)
              .where(eq(mfaLoginChallenges.userId, userId))
              .orderBy(
                asc(mfaLoginChallenges.createdAt),
                asc(mfaLoginChallenges.tokenHash)
              )
              .for("update");
          },
          async insertChallenge(challenge) {
            await dbtx.insert(mfaLoginChallenges).values(challenge);
          },
          async saveChallenge(challenge) {
            await dbtx
              .update(mfaLoginChallenges)
              .set({
                attempts: challenge.attempts,
                consumedAt: challenge.consumedAt,
              })
              .where(
                and(
                  eq(mfaLoginChallenges.userId, userId),
                  eq(mfaLoginChallenges.tokenHash, challenge.tokenHash)
                )
              );
          },
          async invalidateChallenges(now) {
            await dbtx
              .update(mfaLoginChallenges)
              .set({ consumedAt: now })
              .where(
                and(
                  eq(mfaLoginChallenges.userId, userId),
                  isNull(mfaLoginChallenges.consumedAt)
                )
              );
          },
          async audit(event, now) {
            await dbtx
              .insert(mfaAuditEvents)
              .values({
                userId,
                event,
                factorVersion: factor.version,
                occurredAt: now,
              });
          },
        };
        return work(tx);
      });
    },
  };
}

export const defaultMfaStore: MfaStore = createDrizzleMfaStore(async () => {
  // Import only on actual configured access; feature-off auth never opens a database connection.
  const { getDb } = await import("./db");
  return getDb();
});
