import { TRPCError } from "@trpc/server";
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  sql,
} from "drizzle-orm";
import type { MySql2Database } from "drizzle-orm/mysql2";
import { z } from "zod";
import {
  agentRecordMerges,
  mfaFactors,
  passkeyCredentials,
  portalSessions,
  users,
} from "../drizzle/schema";
import type { PortalSession } from "./mfa-session";
import { validMfaKey } from "./mfa-crypto";
import {
  assertPortalSessionRecord,
  portalSessionIdHash,
  validPortalSessionId,
} from "./portal-session-service";
import {
  isReadOnlyPortalAccount,
  READ_ONLY_PORTAL_EMAIL,
} from "./read-only-identity";

export const agentSecurityRolloutInput = z
  .object({
    afterId: z.number().int().positive().safe().optional(),
    limit: z.number().int().min(1).max(50).default(25),
  })
  .strict();
export type AgentSecurityRolloutStatus = {
  agents: Array<{
    id: number;
    name: string | null;
    email: string | null;
    authenticatorEnabled: boolean;
    recoveryPending: boolean;
    passkeyCount: number;
  }>;
  nextCursor: number | null;
};
type Database = MySql2Database<Record<string, unknown>>;
type Reader = Pick<Database, "select">;
const denied = () =>
  new TRPCError({
    code: "FORBIDDEN",
    message:
      "Sign in to your own active administrator account to view agent security progress.",
  });
const unavailable = () =>
  new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message:
      "Agent security progress could not be verified. No changes were made.",
  });
const safeId = (id: number) => Number.isSafeInteger(id) && id > 0;
// Match the real active-human-password account fields, not a CRM/signup approximation.
const eligibleAgents = () =>
  and(
    eq(users.role, "agent"),
    eq(users.isActive, true),
    eq(users.portalStatus, "active"),
    eq(users.mustChangePassword, false),
    eq(users.loginMethod, "password"),
    isNotNull(users.tempPassword),
    ne(users.tempPassword, ""),
    sql`lower(trim(coalesce(${users.email}, ''))) <> ${READ_ONLY_PORTAL_EMAIL}`,
    isNull(agentRecordMerges.sourceUserId)
  );

/** Existing support status has no write-free store entry point. This read reuses its
 * owning-session validator and identical active actor/factor/version proof, without
 * creating factors, touching activity, reading secrets or joining all agents' factors.
 */
export function createAgentSecurityRolloutProgress(options: {
  getDatabase: () => Promise<Database | null>;
  now?: () => Date;
  env?: () => Pick<
    NodeJS.ProcessEnv,
    "PORTAL_MFA_ENABLED" | "PORTAL_MFA_ENCRYPTION_KEY"
  >;
}) {
  const now = options.now ?? (() => new Date());
  async function authorize(
    db: Reader,
    actorId: number,
    session: PortalSession
  ) {
    if (
      !safeId(actorId) ||
      !session ||
      session.impersonatedBy !== undefined ||
      session.supportImpersonation !== undefined ||
      !validPortalSessionId(session.sessionId) ||
      session.mfaVerified !== true
    )
      throw denied();
    const [actor] = await db
      .select({
        id: users.id,
        openId: users.openId,
        email: users.email,
        role: users.role,
        isActive: users.isActive,
        portalStatus: users.portalStatus,
        mustChangePassword: users.mustChangePassword,
        merged: sql<number>`case when ${agentRecordMerges.sourceUserId} is null then 0 else 1 end`,
        enabled: mfaFactors.enabled,
        version: mfaFactors.version,
        seedPresent: sql<number>`case when ${mfaFactors.encryptedSeed} is not null and ${mfaFactors.encryptedSeed} <> '' then 1 else 0 end`,
      })
      .from(users)
      .leftJoin(mfaFactors, eq(mfaFactors.userId, users.id))
      .leftJoin(agentRecordMerges, eq(agentRecordMerges.sourceUserId, users.id))
      .where(eq(users.id, actorId))
      .limit(1);
    if (
      !actor ||
      actor.id !== actorId ||
      actor.openId !== session.openId ||
      actor.isActive !== true ||
      actor.portalStatus !== "active" ||
      actor.mustChangePassword !== false ||
      !["admin", "super_admin"].includes(actor.role) ||
      isReadOnlyPortalAccount(actor) ||
      Number(actor.merged) !== 0 ||
      actor.enabled !== true ||
      Number(actor.seedPresent) !== 1 ||
      !Number.isSafeInteger(actor.version) ||
      actor.version! < 0 ||
      session.mfaVersion !== actor.version
    )
      throw denied();
    const at = now();
    if (session.exp !== undefined && at.getTime() >= session.exp * 1000)
      throw denied();
    // Support requires a persisted own session even when legacy controls are off.
    const [record] = await db
      .select()
      .from(portalSessions)
      .where(
        and(
          eq(
            portalSessions.sessionIdHash,
            portalSessionIdHash(session.sessionId)
          ),
          eq(portalSessions.userId, actorId),
          eq(portalSessions.mfaVersion, actor.version!),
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
      .limit(1);
    assertPortalSessionRecord(
      actor,
      session,
      record ?? null,
      new Date(Math.max(at.getTime(), now().getTime()))
    );
  }
  return {
    async status(
      actorId: number,
      raw: unknown,
      session: PortalSession
    ): Promise<AgentSecurityRolloutStatus> {
      const parsed = agentSecurityRolloutInput.safeParse(raw);
      if (!parsed.success)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Choose a valid security progress page (1–50 agents).",
        });
      try {
        const env = (options.env ?? (() => process.env))();
        if (
          env.PORTAL_MFA_ENABLED !== "true" ||
          !validMfaKey(env.PORTAL_MFA_ENCRYPTION_KEY)
        )
          throw unavailable();
        const db = await options.getDatabase();
        if (!db) throw unavailable();
        const { afterId, limit } = parsed.data;
        await authorize(db, actorId, session);
        const result = await db.transaction(
          async tx => {
            await authorize(tx, actorId, session);
            // Keyset page first: no factors or credentials are joined until at most 50 IDs are known.
            const page = await tx
              .select({ id: users.id })
              .from(users)
              .leftJoin(
                agentRecordMerges,
                eq(agentRecordMerges.sourceUserId, users.id)
              )
              .where(and(eligibleAgents(), gt(users.id, afterId ?? 0)))
              .orderBy(asc(users.id))
              .limit(limit + 1);
            if (
              page.length > limit + 1 ||
              page.some(
                (row, i) =>
                  !safeId(row.id) ||
                  row.id <= (i ? page[i - 1].id : (afterId ?? 0))
              )
            )
              throw unavailable();
            const ids = page.slice(0, limit).map(row => row.id);
            const rows = ids.length
              ? await tx
                  .select({
                    id: users.id,
                    name: users.name,
                    email: users.email,
                    enabled: mfaFactors.enabled,
                    version: mfaFactors.version,
                    recoveryPending: sql<number>`case when ${mfaFactors.enabled} = true and (${mfaFactors.encryptedSeed} is null or ${mfaFactors.encryptedSeed} = '') then 1 else 0 end`,
                  })
                  .from(users)
                  .leftJoin(
                    agentRecordMerges,
                    eq(agentRecordMerges.sourceUserId, users.id)
                  )
                  .leftJoin(mfaFactors, eq(mfaFactors.userId, users.id))
                  .where(and(inArray(users.id, ids), eligibleAgents()))
                  .orderBy(asc(users.id))
                  .limit(limit)
              : [];
            // One indexed grouped credential read restricted to page IDs, not one read per agent.
            const counts = ids.length
              ? await tx
                  .select({
                    userId: passkeyCredentials.userId,
                    count: sql<number>`count(*)`,
                  })
                  .from(passkeyCredentials)
                  .where(
                    and(
                      inArray(passkeyCredentials.userId, ids),
                      isNull(passkeyCredentials.revokedAt)
                    )
                  )
                  .groupBy(passkeyCredentials.userId)
                  .limit(limit)
              : [];
            const passkeys = new Map<number, number>();
            for (const row of counts) {
              const count = Number(row.count);
              if (
                !ids.includes(row.userId) ||
                passkeys.has(row.userId) ||
                !Number.isSafeInteger(count) ||
                count < 1
              )
                throw unavailable();
              passkeys.set(row.userId, count);
            }
            if (
              rows.length > limit ||
              new Set(rows.map(row => row.id)).size !== rows.length
            )
              throw unavailable();
            const agents = rows.map(row => {
              if (
                !ids.includes(row.id) ||
                (row.version !== null &&
                  (!Number.isSafeInteger(row.version) || row.version < 0)) ||
                (row.enabled !== null && typeof row.enabled !== "boolean") ||
                ![0, 1].includes(Number(row.recoveryPending))
              )
                throw unavailable();
              return {
                id: row.id,
                name: row.name,
                email: row.email,
                authenticatorEnabled: row.enabled === true,
                recoveryPending: Number(row.recoveryPending) === 1,
                passkeyCount: passkeys.get(row.id) ?? 0,
              };
            });
            await authorize(tx, actorId, session);
            return {
              agents,
              nextCursor: page.length > limit ? ids.at(-1)! : null,
            };
          },
          { isolationLevel: "read committed" }
        );
        // Independent current read withholds rows if authority/security epoch was revoked during the page read.
        await authorize(db, actorId, session);
        return result;
      } catch (cause) {
        if (
          cause instanceof TRPCError &&
          ["FORBIDDEN", "UNAUTHORIZED"].includes(cause.code)
        )
          throw denied();
        throw unavailable(); // Never expose database/session/provider details as an error cause.
      }
    },
  };
}
export const agentSecurityRolloutProgress = createAgentSecurityRolloutProgress({
  getDatabase: async () => (await import("./db")).getDb(),
});
