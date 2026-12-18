import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { MySql2Database } from "drizzle-orm/mysql2";
import { z } from "zod";
import {
  agentRecordMerges,
  managementHqDatasets,
  mfaFactors,
  portalSessions,
  users,
} from "../drizzle/schema";
import type { MfaFactor } from "./mfa-store";
import type { PortalSessionRecord } from "./portal-session-store";

export const supportAuditSchema = z
  .object({
    mode: z.literal("staff_support_v1"),
    requestId: z.uuid(),
    event: z.enum(["started", "exited", "logged_out"]),
    actorId: z.number().int().positive(),
    targetId: z.number().int().positive(),
    reason: z.literal("CRM account support"),
    at: z.iso.datetime(),
    parentSessionHash: z.string().regex(/^[a-f0-9]{64}$/),
    childSessionHash: z.string().regex(/^[a-f0-9]{64}$/),
    actorEpoch: z.number().int().nonnegative(),
    targetEpoch: z.number().int().nonnegative(),
    parentMfaVerifiedAt: z.number().int().positive().safe(),
    parentExpiresAt: z.number().int().positive().safe(),
    childExpiresAt: z.number().int().positive().safe(),
  })
  .strict();
export type SupportAudit = z.infer<typeof supportAuditSchema>;
export type SupportAccount = typeof users.$inferSelect & { merged: boolean };
export interface SupportTransaction {
  actor: SupportAccount | null;
  target: SupportAccount | null;
  actorFactor: MfaFactor;
  targetFactor: MfaFactor;
  parent: PortalSessionRecord | null;
  child: PortalSessionRecord | null;
  audit(
    requestId: string,
    event: SupportAudit["event"]
  ): Promise<SupportAudit | null>;
  insertAudit(record: SupportAudit): Promise<void>;
  insertChild(row: PortalSessionRecord): Promise<void>;
  assertLive(
    row: PortalSessionRecord,
    idleMinutes: number,
    jwtExpiresAt: number
  ): Promise<void>;
  touch(
    row: PortalSessionRecord,
    at: Date,
    idleMinutes: number,
    jwtExpiresAt: number
  ): Promise<void>;
  revoke(row: PortalSessionRecord, at: Date): Promise<void>;
}
export interface SupportImpersonationStore {
  transaction<T>(
    actorId: number,
    targetId: number,
    parentHash: string,
    childHash: string,
    work: (tx: SupportTransaction) => Promise<T>
  ): Promise<T>;
}
const key = (id: string, event: SupportAudit["event"]) =>
  `portal:support-impersonation:v1:audit:${id}:${event}`;

/** All operations share one SQL transaction: factor -> user/merge -> session -> dataset. */
export function createDrizzleSupportImpersonationStore(
  getDatabase: () => Promise<MySql2Database<Record<string, unknown>> | null>
): SupportImpersonationStore {
  return {
    async transaction(actorId, targetId, parentHash, childHash, work) {
      if (
        !Number.isSafeInteger(actorId) ||
        actorId <= 0 ||
        !Number.isSafeInteger(targetId) ||
        targetId <= 0 ||
        actorId === targetId ||
        parentHash === childHash ||
        ![parentHash, childHash].every(v => /^[a-f0-9]{64}$/.test(v))
      )
        throw new Error("Invalid support binding");
      const db = await getDatabase();
      if (!db) throw new Error("Support storage unavailable");
      return db.transaction(async tx => {
        const ids = [actorId, targetId].sort((a, b) => a - b);
        const factors = new Map<number, MfaFactor>();
        const accounts = new Map<number, SupportAccount | null>();
        const sessions = new Map<string, PortalSessionRecord | null>();
        for (const id of ids) {
          await tx
            .insert(mfaFactors)
            .values({ userId: id })
            .onDuplicateKeyUpdate({ set: { userId: id } });
          const [factor] = await tx
            .select()
            .from(mfaFactors)
            .where(eq(mfaFactors.userId, id))
            .for("update");
          if (!factor) throw new Error("Support factor unavailable");
          factors.set(id, factor);
        }
        for (const id of ids) {
          const [account] = await tx
            .select()
            .from(users)
            .where(eq(users.id, id))
            .for("update");
          const merged = await tx
            .select({ id: agentRecordMerges.id })
            .from(agentRecordMerges)
            .where(eq(agentRecordMerges.sourceUserId, id))
            .limit(1)
            .for("update");
          accounts.set(
            id,
            account ? { ...account, merged: merged.length > 0 } : null
          );
        }
        for (const hash of [parentHash, childHash].sort()) {
          const [row] = await tx
            .select()
            .from(portalSessions)
            .where(eq(portalSessions.sessionIdHash, hash))
            .for("update");
          sessions.set(hash, row ?? null);
        }
        const live = (
          row: PortalSessionRecord,
          idle: number,
          exp: number,
          at = new Date()
        ) =>
          and(
            eq(portalSessions.sessionIdHash, row.sessionIdHash),
            eq(portalSessions.userId, row.userId),
            eq(portalSessions.mfaVersion, row.mfaVersion),
            eq(portalSessions.issuedAt, row.issuedAt),
            eq(portalSessions.absoluteExpiresAt, row.absoluteExpiresAt),
            eq(portalSessions.lastActivityAt, row.lastActivityAt),
            isNull(portalSessions.revokedAt),
            gt(portalSessions.absoluteExpiresAt, at),
            gt(
              portalSessions.lastActivityAt,
              new Date(at.getTime() - idle * 60_000)
            ),
            sql`${portalSessions.absoluteExpiresAt} > CURRENT_TIMESTAMP(3)`,
            sql`TIMESTAMPADD(MINUTE, ${idle}, ${portalSessions.lastActivityAt}) > CURRENT_TIMESTAMP(3)`,
            sql`FROM_UNIXTIME(${exp}) > CURRENT_TIMESTAMP(3)`
          );
        return work({
          actor: accounts.get(actorId)!,
          target: accounts.get(targetId)!,
          actorFactor: factors.get(actorId)!,
          targetFactor: factors.get(targetId)!,
          parent: sessions.get(parentHash)!,
          child: sessions.get(childHash)!,
          async audit(requestId, event) {
            const [row] = await tx
              .select()
              .from(managementHqDatasets)
              .where(eq(managementHqDatasets.datasetId, key(requestId, event)))
              .for("update");
            if (!row) return null;
            const record = supportAuditSchema.parse(row.state);
            if (
              row.mode !== "live" ||
              row.stateVersion !== 1 ||
              row.ownerUserId !== targetId ||
              record.requestId !== requestId ||
              record.event !== event ||
              record.actorId !== actorId ||
              record.targetId !== targetId ||
              record.parentSessionHash !== parentHash ||
              record.childSessionHash !== childHash
            )
              throw new Error("Invalid support audit binding");
            return record;
          },
          async insertAudit(record) {
            supportAuditSchema.parse(record);
            if (
              record.actorId !== actorId ||
              record.targetId !== targetId ||
              record.parentSessionHash !== parentHash ||
              record.childSessionHash !== childHash
            )
              throw new Error("Invalid support audit owner");
            await tx.insert(managementHqDatasets).values({
              datasetId: key(record.requestId, record.event),
              mode: "live",
              ownerUserId: targetId,
              stateVersion: 1,
              state: record,
              updatedAt: new Date(record.at),
            });
          },
          async insertChild(row) {
            if (
              row.sessionIdHash !== childHash ||
              row.userId !== targetId ||
              row.mfaVersion !== factors.get(targetId)!.version
            )
              throw new Error("Invalid child owner");
            await tx.insert(portalSessions).values(row);
          },
          async assertLive(row, idle, exp) {
            const rows = await tx
              .select({ hash: portalSessions.sessionIdHash })
              .from(portalSessions)
              .where(live(row, idle, exp))
              .limit(1);
            if (rows.length !== 1) throw new Error("Support session expired");
          },
          async touch(row, at, idle, exp) {
            const [result] = await tx
              .update(portalSessions)
              .set({ lastActivityAt: at })
              .where(live(row, idle, exp, at));
            if (result.affectedRows !== 1)
              throw new Error("Support activity expired");
            row.lastActivityAt = at;
          },
          async revoke(row, at) {
            await tx
              .update(portalSessions)
              .set({ revokedAt: at })
              .where(
                and(
                  eq(portalSessions.sessionIdHash, row.sessionIdHash),
                  eq(portalSessions.userId, row.userId),
                  eq(portalSessions.mfaVersion, row.mfaVersion),
                  isNull(portalSessions.revokedAt)
                )
              );
            row.revokedAt ??= at;
          },
        });
      });
    },
  };
}
export const defaultSupportImpersonationStore =
  createDrizzleSupportImpersonationStore(async () =>
    (await import("./db")).getDb()
  );
