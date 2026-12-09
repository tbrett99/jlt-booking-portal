import {
  and,
  asc,
  eq,
  gt,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { MySql2Database } from "drizzle-orm/mysql2";
import { portalSessions } from "../drizzle/schema";

export type PortalSessionRecord = typeof portalSessions.$inferSelect;
export interface PortalSessionStore {
  insert(record: PortalSessionRecord): Promise<void>;
  find(sessionIdHash: string): Promise<PortalSessionRecord | null>;
  touch(
    record: PortalSessionRecord,
    now: Date,
    idleMinutes: number
  ): Promise<boolean>;
  revoke(sessionIdHash: string, now: Date): Promise<void>;
}

/** No cache, schema creation, or memory fallback: every enabled request consults SQL. */
export function createDrizzlePortalSessionStore(
  getDatabase: () => Promise<MySql2Database<Record<string, unknown>> | null>
): PortalSessionStore {
  const database = async () => {
    const db = await getDatabase();
    if (!db) throw new Error("Session storage unavailable.");
    return db;
  };
  return {
    async insert(record) {
      const db = await database();
      // Bounded housekeeping only on issuance; never a scheduler or request activity.
      // Missing rows always fail closed, so deleting already dead sessions is safe.
      await db
        .delete(portalSessions)
        .where(
          or(
            lte(portalSessions.absoluteExpiresAt, record.issuedAt),
            isNotNull(portalSessions.revokedAt)
          )
        )
        .orderBy(asc(portalSessions.absoluteExpiresAt))
        .limit(100);
      await db.insert(portalSessions).values(record);
    },
    async find(sessionIdHash) {
      const db = await database();
      const [record] = await db
        .select()
        .from(portalSessions)
        .where(eq(portalSessions.sessionIdHash, sessionIdHash))
        .limit(1);
      return record ?? null;
    },
    async touch(record, now, idleMinutes) {
      const db = await database();
      // Compare-and-swap the observed activity time. A simultaneous revoke, expiry,
      // or newer touch cannot be overwritten; no UPDATE ever clears revokedAt.
      const [result] = await db
        .update(portalSessions)
        .set({ lastActivityAt: now })
        .where(
          and(
            eq(portalSessions.sessionIdHash, record.sessionIdHash),
            eq(portalSessions.userId, record.userId),
            eq(portalSessions.mfaVersion, record.mfaVersion),
            eq(portalSessions.issuedAt, record.issuedAt),
            eq(portalSessions.absoluteExpiresAt, record.absoluteExpiresAt),
            eq(portalSessions.lastActivityAt, record.lastActivityAt),
            isNull(portalSessions.revokedAt),
            gt(portalSessions.absoluteExpiresAt, now),
            gt(
              portalSessions.lastActivityAt,
              new Date(now.getTime() - idleMinutes * 60_000)
            ),
            lt(portalSessions.lastActivityAt, now),
            // SQL execution may be queued after the JS clock was sampled. Both
            // clocks must still see the old row alive before any activity write.
            sql`${portalSessions.absoluteExpiresAt} > CURRENT_TIMESTAMP(3)`,
            sql`TIMESTAMPADD(MINUTE, ${idleMinutes}, ${portalSessions.lastActivityAt}) > CURRENT_TIMESTAMP(3)`
          )
        );
      return result.affectedRows === 1;
    },
    async revoke(sessionIdHash, now) {
      const db = await database();
      await db
        .update(portalSessions)
        .set({ revokedAt: now })
        .where(
          and(
            eq(portalSessions.sessionIdHash, sessionIdHash),
            isNull(portalSessions.revokedAt)
          )
        );
    },
  };
}

export const defaultPortalSessionStore = createDrizzlePortalSessionStore(
  async () => {
    const { getDb } = await import("./db");
    return getDb();
  }
);
