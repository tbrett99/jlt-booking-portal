import { and, asc, desc, eq, gt, isNull, like, sql } from "drizzle-orm";
import type { MySql2Database } from "drizzle-orm/mysql2";
import { z } from "zod";
import {
  agentRecordMerges,
  managementHqDatasets,
  mfaFactors,
  mfaLoginChallenges,
  mfaRecoveryCodes,
  portalSessions,
  users,
} from "../drizzle/schema";
import { createMfaTransaction, type MfaTransaction } from "./mfa-store";
import type { PortalSession } from "./mfa-session";
import {
  assertPortalSessionRecord,
  portalSessionIdHash,
  validPortalSessionId,
} from "./portal-session-service";
import type { MfaSupportNotificationStatus } from "../shared/mfa-support";

const PREFIX = "portal:mfa-support:v1:";
const requestKey = (id: string) => `${PREFIX}reset:${id}`;
const noticeKey = (id: string) => `${PREFIX}notice:${id}`;
const recordSchema = z
  .object({
    requestId: z.uuid(),
    actorId: z.number().int().positive(),
    targetId: z.number().int().positive(),
    expectedVersion: z.number().int().nonnegative(),
    version: z.number().int().positive(),
    reason: z.string().min(10).max(500),
    createdAt: z.iso.datetime(),
    recipientEmail: z.string().nullable(),
    recipientName: z.string().nullable(),
  })
  .strict();
const noticeSchema = z
  .object({
    status: z.enum(["pending", "accepted", "failed"]),
    claimedAt: z.iso.datetime().nullable(),
  })
  .strict();
export type MfaSupportRecord = z.infer<typeof recordSchema>;
export interface MfaSupportTransaction {
  actor: MfaTransaction;
  target: MfaTransaction;
  assertActorSession(session: PortalSession, at: Date): Promise<void>;
  request(requestId: string): Promise<MfaSupportRecord | null>;
  insertRequest(record: MfaSupportRecord): Promise<void>;
  notificationStatus(requestId: string): Promise<MfaSupportNotificationStatus>;
  history(): Promise<
    Array<
      MfaSupportRecord & { notificationStatus: MfaSupportNotificationStatus }
    >
  >;
}
export interface MfaSupportStore {
  transaction<T>(
    actorId: number,
    targetId: number,
    work: (tx: MfaSupportTransaction) => Promise<T>
  ): Promise<T>;
  claimNotification(
    requestId: string,
    at: Date
  ): Promise<MfaSupportRecord | null>;
  finishNotification(
    requestId: string,
    status: "accepted" | "failed",
    at: Date
  ): Promise<void>;
}
/** No startup, schema writes, provider calls, unlocked account fallback or in-process security cache. */
export function createDrizzleMfaSupportStore(
  getDatabase: () => Promise<MySql2Database<Record<string, unknown>> | null>,
  options: { now?: () => Date } = {}
): MfaSupportStore {
  const clock = options.now ?? (() => new Date());
  const database = async () => {
    const db = await getDatabase();
    if (!db) throw new Error("MFA support storage unavailable");
    return db;
  };
  return {
    async transaction(actorId, targetId, work) {
      if (actorId === targetId) throw new Error("Invalid support owners");
      const db = await database();
      return db.transaction(async dbtx => {
        const ids = [actorId, targetId].sort((a, b) => a - b);
        const factors = new Map<number, typeof mfaFactors.$inferSelect>();
        const accounts = new Map<number, MfaTransaction["account"]>();
        // All factor locks precede every account/merge lock, in deterministic owner order.
        for (const userId of ids) {
          await dbtx
            .insert(mfaFactors)
            .values({ userId })
            .onDuplicateKeyUpdate({ set: { userId } });
          const [factor] = await dbtx
            .select()
            .from(mfaFactors)
            .where(eq(mfaFactors.userId, userId))
            .for("update");
          if (!factor) throw new Error("MFA support storage unavailable");
          factors.set(userId, factor);
        }
        for (const userId of ids) {
          const [account] = await dbtx
            .select({
              id: users.id,
              openId: users.openId,
              name: users.name,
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
          accounts.set(
            userId,
            account ? { ...account, merged: !!merged } : null
          );
        }
        for (const userId of ids) {
          await dbtx
            .select({ hash: mfaLoginChallenges.tokenHash })
            .from(mfaLoginChallenges)
            .where(eq(mfaLoginChallenges.userId, userId))
            .orderBy(asc(mfaLoginChallenges.tokenHash))
            .for("update");
          await dbtx
            .select({ id: mfaRecoveryCodes.id })
            .from(mfaRecoveryCodes)
            .where(eq(mfaRecoveryCodes.userId, userId))
            .orderBy(asc(mfaRecoveryCodes.id))
            .for("update");
        }
        const actor = createMfaTransaction(
          dbtx,
          actorId,
          factors.get(actorId)!,
          accounts.get(actorId)!
        );
        const target = createMfaTransaction(
          dbtx,
          targetId,
          factors.get(targetId)!,
          accounts.get(targetId)!
        );
        const managementVersion = actor.factor.version;
        const readRequest = async (requestId: string) => {
          const [row] = await dbtx
            .select()
            .from(managementHqDatasets)
            .where(eq(managementHqDatasets.datasetId, requestKey(requestId)))
            .for("update");
          if (!row) return null;
          const value = recordSchema.parse(row.state);
          if (
            row.mode !== "live" ||
            row.ownerUserId !== value.targetId ||
            row.stateVersion !== 1 ||
            value.requestId !== requestId
          )
            throw new Error("Invalid support record");
          return value;
        };
        const readNotice = async (requestId: string) => {
          const [row] = await dbtx
            .select()
            .from(managementHqDatasets)
            .where(eq(managementHqDatasets.datasetId, noticeKey(requestId)))
            .for("update");
          if (!row || row.mode !== "live" || row.stateVersion !== 1)
            throw new Error("Missing support notification");
          return noticeSchema.parse(row.state);
        };
        return work({
          actor,
          target,
          async assertActorSession(session, at) {
            const account = actor.account;
            if (
              !account ||
              !session ||
              session.openId !== account.openId ||
              session.impersonatedBy !== undefined ||
              session.mfaVersion !== managementVersion ||
              (actor.factor.enabled && session.mfaVerified !== true) ||
              !validPortalSessionId(session.sessionId)
            )
              throw new Error("Invalid support session");
            // Support always requires a persisted owning session, even if the legacy flag is off.
            const [row] = await dbtx
              .select()
              .from(portalSessions)
              .where(
                and(
                  eq(
                    portalSessions.sessionIdHash,
                    portalSessionIdHash(session.sessionId)
                  ),
                  eq(portalSessions.userId, actorId),
                  eq(portalSessions.mfaVersion, managementVersion),
                  isNull(portalSessions.revokedAt),
                  gt(portalSessions.absoluteExpiresAt, at),
                  gt(
                    portalSessions.lastActivityAt,
                    new Date(at.getTime() - 60 * 60_000)
                  ),
                  sql`${portalSessions.absoluteExpiresAt} > CURRENT_TIMESTAMP(3)`,
                  sql`TIMESTAMPADD(MINUTE, 60, ${portalSessions.lastActivityAt}) > CURRENT_TIMESTAMP(3)`
                )
              )
              .for("update");
            assertPortalSessionRecord(
              account as Parameters<typeof assertPortalSessionRecord>[0],
              session,
              row ?? null,
              new Date(Math.max(at.getTime(), clock().getTime()))
            );
          },
          request: readRequest,
          async insertRequest(record) {
            recordSchema.parse(record);
            if (record.actorId !== actorId || record.targetId !== targetId)
              throw new Error("Invalid support record owner");
            await dbtx.insert(managementHqDatasets).values({
              datasetId: requestKey(record.requestId),
              mode: "live",
              ownerUserId: targetId,
              stateVersion: 1,
              state: record,
              updatedAt: new Date(record.createdAt),
            });
            await dbtx.insert(managementHqDatasets).values({
              datasetId: noticeKey(record.requestId),
              mode: "live",
              ownerUserId: targetId,
              stateVersion: 1,
              state: { status: "pending", claimedAt: null },
              updatedAt: new Date(record.createdAt),
            });
          },
          async notificationStatus(requestId) {
            return (await readNotice(requestId)).status;
          },
          async history() {
            const rows = await dbtx
              .select()
              .from(managementHqDatasets)
              .where(
                and(
                  eq(managementHqDatasets.ownerUserId, targetId),
                  eq(managementHqDatasets.mode, "live"),
                  like(managementHqDatasets.datasetId, `${PREFIX}reset:%`)
                )
              )
              .orderBy(
                desc(managementHqDatasets.updatedAt),
                desc(managementHqDatasets.datasetId)
              )
              .limit(10);
            const records = rows.map(row => recordSchema.parse(row.state));
            const history = [];
            for (const record of records) {
              if (record.targetId !== targetId)
                throw new Error("Invalid support history owner");
              history.push({
                ...record,
                notificationStatus: (await readNotice(record.requestId)).status,
              });
            }
            return history;
          },
        });
      });
    },
    async claimNotification(requestId, at) {
      const db = await database();
      return db.transaction(async tx => {
        const [row] = await tx
          .select()
          .from(managementHqDatasets)
          .where(eq(managementHqDatasets.datasetId, noticeKey(requestId)))
          .for("update");
        if (!row) throw new Error("Missing support notification");
        const notice = noticeSchema.parse(row.state);
        if (notice.claimedAt || notice.status !== "pending") return null;
        const [reset] = await tx
          .select()
          .from(managementHqDatasets)
          .where(eq(managementHqDatasets.datasetId, requestKey(requestId)))
          .limit(1);
        if (!reset) throw new Error("Missing support request");
        const record = recordSchema.parse(reset.state);
        if (
          record.requestId !== requestId ||
          row.ownerUserId !== record.targetId ||
          reset.ownerUserId !== record.targetId
        )
          throw new Error("Invalid support notification owner");
        await tx
          .update(managementHqDatasets)
          .set({
            state: { ...notice, claimedAt: at.toISOString() },
            updatedAt: at,
          })
          .where(eq(managementHqDatasets.datasetId, noticeKey(requestId)));
        return record;
      });
    },
    async finishNotification(requestId, status, at) {
      const db = await database();
      await db.transaction(async tx => {
        const [row] = await tx
          .select()
          .from(managementHqDatasets)
          .where(eq(managementHqDatasets.datasetId, noticeKey(requestId)))
          .for("update");
        if (!row) throw new Error("Missing support notification");
        const notice = noticeSchema.parse(row.state);
        if (!notice.claimedAt || notice.status !== "pending")
          throw new Error("Invalid support notification completion");
        await tx
          .update(managementHqDatasets)
          .set({ state: { ...notice, status }, updatedAt: at })
          .where(eq(managementHqDatasets.datasetId, noticeKey(requestId)));
      });
    },
  };
}
export const defaultMfaSupportStore = createDrizzleMfaSupportStore(async () => {
  const { getDb } = await import("./db");
  return getDb();
});
