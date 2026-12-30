import { TRPCError } from "@trpc/server";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { MySql2Database } from "drizzle-orm/mysql2";
import { z } from "zod";
import {
  agentRecordMerges,
  managementHqDatasets,
  mfaFactors,
  mfaLoginChallenges,
  passwordResetTokens,
  portalSessions,
  users,
} from "../drizzle/schema";
import {
  agentLoginEmailChangeInput,
  agentLoginEmailChangeResultSchema,
  agentLoginEmailStatusInput,
  agentLoginEmailStatusSchema,
  type AgentLoginEmailChangeInput,
  type AgentLoginEmailChangeResult,
  type AgentLoginEmailStatus,
} from "../shared/agent-login-email";
import type { PortalSession } from "./mfa-session";
import {
  assertPortalSessionRecord,
  portalSessionIdHash,
  validPortalSessionId,
} from "./portal-session-service";
import { isReadOnlyPortalAccount } from "./read-only-identity";

const PREFIX = "portal:agent-login-email:v1:request:";
const auditSchema = agentLoginEmailChangeResultSchema.extend({
  reason: z.string().trim().min(10).max(500).refine(value => !/[\u0000-\u001f\u007f]/.test(value)),
  identityConfirmed: z.literal(true),
}).strict();
const forbidden = () => new TRPCError({
  code: "FORBIDDEN",
  message: "Sign in to your own active administrator account and select an active password-login agent.",
});
const conflict = () => new TRPCError({
  code: "CONFLICT",
  message: "The account, email address or request has changed or is unavailable. Refresh the current login email before making a new request.",
});
const unavailable = () => new TRPCError({
  code: "INTERNAL_SERVER_ERROR",
  message: "Login email status could not be confirmed. Refresh the account before any further action; do not automatically retry.",
});
const normalized = (email: string) => email.trim().toLowerCase();
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const accountProjection = {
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
};
type Account = Pick<typeof users.$inferSelect,
  "id" | "openId" | "name" | "email" | "role" | "isActive" | "portalStatus" | "mustChangePassword" | "loginMethod"
> & { passwordHash: string | null; isCron?: boolean };

/** No providers, automatic retries, schema bootstrap, factor writes or target-session changes. */
export function createAgentLoginEmailService(options: {
  getDb: () => Promise<MySql2Database<Record<string, unknown>> | null>;
  now?: () => Date;
}) {
  const clock = options.now ?? (() => new Date());
  const now = () => new Date(clock().getTime());
  const transaction = async <T>(
    actorId: number,
    targetId: number,
    session: PortalSession,
    work: (scope: {
      tx: Parameters<Parameters<MySql2Database<Record<string, unknown>>["transaction"]>[0]>[0];
      target: Account;
      assertSession: () => Promise<void>;
    }) => Promise<T>
  ): Promise<T> => {
    try {
      if (!validId(actorId) || !validId(targetId) || actorId === targetId || !session ||
          session.impersonatedBy !== undefined || session.supportImpersonation !== undefined)
        throw forbidden();
      const db = await options.getDb();
      if (!db) throw unavailable();
      return await db.transaction(async tx => {
        const ids = [actorId, targetId].sort((a, b) => a - b);
        const factors = new Map<number, typeof mfaFactors.$inferSelect>();
        // Lock existing factors (including absent-key gaps) before user/merge rows, as
        // other security writers do. Do not create even an empty factor for this operation.
        for (const id of ids) {
          const [factor] = await tx.select().from(mfaFactors)
            .where(eq(mfaFactors.userId, id)).for("update");
          if (factor) factors.set(id, factor);
        }
        const accounts = new Map<number, Account>();
        for (const id of ids) {
          const [account] = await tx.select(accountProjection).from(users)
            .where(eq(users.id, id)).for("update");
          const [merged] = await tx.select({ id: agentRecordMerges.id }).from(agentRecordMerges)
            .where(eq(agentRecordMerges.sourceUserId, id)).for("update");
          if (!account || merged || account.isActive !== true || account.portalStatus !== "active" ||
              !account.openId || account.openId.startsWith("cron_") ||
              (account as Account).isCron || isReadOnlyPortalAccount(account)) throw forbidden();
          accounts.set(id, account);
        }
        const actor = accounts.get(actorId)!;
        const target = accounts.get(targetId)!;
        if (!["admin", "super_admin"].includes(actor.role) || actor.mustChangePassword !== false ||
            target.role !== "agent" || target.loginMethod !== "password" ||
            typeof target.passwordHash !== "string" || !target.passwordHash.length ||
            !agentLoginEmailStatusSchema.safeParse({ actorId, targetId, name: target.name, email: target.email }).success)
          throw forbidden();
        const factor = factors.get(actorId);
        const version = factor?.version ?? 0;
        // The persisted enabled-without-seed marker is recovery-required even
        // when the legacy MFA feature flag is disabled. It grants no staff authority.
        const recoveryRequired = factor?.enabled === true && !factor.encryptedSeed;
        const assertSession = async () => {
          const at = now();
          if (session.openId !== actor.openId || !validPortalSessionId(session.sessionId) ||
              !Number.isSafeInteger(version) || version < 0 || session.mfaVersion !== version ||
              recoveryRequired || (factor?.enabled && session.mfaVerified !== true) ||
              (session.mfaVerified === true && (!Number.isSafeInteger(session.mfaVerifiedAt) ||
                session.mfaVerifiedAt! <= 0 || session.mfaVerifiedAt! > Math.floor(at.getTime() / 1000) + 30)) ||
              (session.exp !== undefined && (!Number.isSafeInteger(session.exp) || session.exp * 1000 <= at.getTime())))
            throw forbidden();
          // Persisted owning session is required even when legacy session/MFA feature flags are off.
          const [row] = await tx.select().from(portalSessions).where(and(
            eq(portalSessions.sessionIdHash, portalSessionIdHash(session.sessionId)),
            eq(portalSessions.userId, actorId),
            eq(portalSessions.mfaVersion, version),
            isNull(portalSessions.revokedAt),
            gt(portalSessions.absoluteExpiresAt, at),
            gt(portalSessions.lastActivityAt, new Date(at.getTime() - 60 * 60_000)),
            sql`${portalSessions.absoluteExpiresAt} > CURRENT_TIMESTAMP(3)`,
            sql`TIMESTAMPADD(MINUTE, 60, ${portalSessions.lastActivityAt}) > CURRENT_TIMESTAMP(3)`
          )).for("update");
          try {
            assertPortalSessionRecord(actor, session, row ?? null, new Date(Math.max(at.getTime(), now().getTime())));
          } catch {
            throw forbidden();
          }
        };
        await assertSession();
        const result = await work({ tx, target, assertSession });
        await assertSession();
        return result;
      }, { isolationLevel: "serializable", accessMode: "read write" });
    } catch (cause) {
      if (cause instanceof TRPCError && cause.code === "FORBIDDEN") throw forbidden();
      if (cause instanceof TRPCError && cause.code === "CONFLICT") throw conflict();
      // In particular, a failed COMMIT may already have committed. Never claim success
      // or rerun the transaction, and never expose SQL/addresses/private causes.
      throw unavailable();
    }
  };
  return {
    async status(actorId: number, targetId: number, session: PortalSession): Promise<AgentLoginEmailStatus> {
      if (!agentLoginEmailStatusInput.safeParse({ targetId }).success) throw forbidden();
      return transaction(actorId, targetId, session, async ({ target }) =>
        agentLoginEmailStatusSchema.parse({ actorId, targetId, name: target.name, email: target.email }));
    },
    async change(actorId: number, raw: AgentLoginEmailChangeInput, session: PortalSession): Promise<AgentLoginEmailChangeResult> {
      const parsed = agentLoginEmailChangeInput.safeParse(raw);
      if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: "Check the agent, exact current email, new email, reason and confirmation." });
      const input = parsed.data;
      if (isReadOnlyPortalAccount({ email: input.newEmail })) throw forbidden();
      return transaction(actorId, input.targetId, session, async ({ tx, target }) => {
        const key = `${PREFIX}${input.requestId}`;
        const [saved] = await tx.select().from(managementHqDatasets)
          .where(eq(managementHqDatasets.datasetId, key)).for("update");
        if (saved) {
          const record = auditSchema.parse(saved.state);
          if (saved.mode !== "live" || saved.stateVersion !== 1 || saved.ownerUserId !== record.targetId ||
              record.actorId !== actorId || record.targetId !== input.targetId || record.requestId !== input.requestId ||
              record.previousEmail !== input.expectedEmail || record.email !== input.newEmail ||
              record.reason !== input.reason || record.identityConfirmed !== input.identityConfirmed || target.email !== record.email)
            throw conflict();
          const { reason: _reason, identityConfirmed: _confirmed, ...result } = record;
          return agentLoginEmailChangeResultSchema.parse(result);
        }
        if (target.email !== input.expectedEmail) throw conflict();
        // No role/activity/merge predicate and no LIMIT: normalized old/new ranges
        // include every account, including suspended/archived/merged staff records.
        // This expression is deliberately a locking scan under SERIALIZABLE; an
        // absent normalized address is not an unlocked preflight uniqueness check.
        const collisions = await tx.select({ id: users.id, email: users.email }).from(users)
          .where(inArray(sql`LOWER(TRIM(${users.email}))`, [normalized(input.expectedEmail), input.newEmail]))
          .orderBy(asc(users.id)).for("update");
        if (collisions.some(row => row.id !== target.id)) throw conflict();
        const at = now();
        const result = agentLoginEmailChangeResultSchema.parse({
          actorId, targetId: target.id, name: target.name, email: input.newEmail,
          requestId: input.requestId, previousEmail: input.expectedEmail, changedAt: at.toISOString(),
        });
        // BINARY defeats case-insensitive/padded SQL collation for the exact old-email CAS.
        const [updated] = await tx.update(users).set({ email: result.email })
          .where(and(eq(users.id, target.id), sql`BINARY ${users.email} = BINARY ${input.expectedEmail}`));
        if (updated.affectedRows !== 1) throw conflict();
        await tx.update(passwordResetTokens).set({ usedAt: at })
          .where(and(eq(passwordResetTokens.userId, target.id), isNull(passwordResetTokens.usedAt)));
        await tx.update(mfaLoginChallenges).set({ consumedAt: at })
          .where(and(eq(mfaLoginChallenges.userId, target.id), isNull(mfaLoginChallenges.consumedAt)));
        const record = auditSchema.parse({ ...result, reason: input.reason, identityConfirmed: input.identityConfirmed });
        const [inserted] = await tx.insert(managementHqDatasets).values({
          datasetId: key, mode: "live", ownerUserId: target.id, stateVersion: 1,
          state: record, updatedAt: at,
        });
        if (inserted.affectedRows !== 1) throw unavailable();
        return result;
      });
    },
  };
}

export const agentLoginEmailService = createAgentLoginEmailService({
  getDb: async () => (await import("./db")).getDb(),
});
