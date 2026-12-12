import { TRPCError } from "@trpc/server";
import {
  mfaSupportResetInput,
  mfaSupportStatusInput,
  type MfaSupportResetInput,
  type MfaSupportResetResult,
  type MfaSupportStatus,
} from "../shared/mfa-support";
import { createMfaCrypto, validMfaKey } from "./mfa-crypto";
import { isMfaRecoveryRequired, verifyMfaActorProof } from "./mfa-service";
import {
  defaultMfaSupportStore,
  type MfaSupportStore,
  type MfaSupportTransaction,
  type MfaSupportRecord,
} from "./mfa-support-store";
import type { MfaAccount } from "./mfa-store";
import type { PortalSession } from "./mfa-session";
import { isReadOnlyPortalAccount } from "./read-only-identity";

const error = (
  code:
    | "FORBIDDEN"
    | "CONFLICT"
    | "BAD_REQUEST"
    | "TOO_MANY_REQUESTS"
    | "INTERNAL_SERVER_ERROR"
) =>
  new TRPCError({
    code,
    message:
      code === "CONFLICT"
        ? "MFA state or recovery request changed. Refresh the account status."
        : code === "TOO_MANY_REQUESTS"
          ? "Too many verification attempts. Try again later."
          : code === "INTERNAL_SERVER_ERROR"
            ? "MFA support is temporarily unavailable. Refresh the account status."
            : "MFA recovery could not be authorized. Check the account and verification details.",
  });
const active = (account: MfaAccount | null): account is MfaAccount =>
  !!account &&
  account.isActive === true &&
  account.portalStatus === "active" &&
  account.mustChangePassword === false &&
  account.merged === false &&
  !isReadOnlyPortalAccount(account);
function authorize(tx: MfaSupportTransaction) {
  const a = tx.actor.account,
    t = tx.target.account;
  if (
    !active(a) ||
    !active(t) ||
    a.id === t.id ||
    !["admin", "super_admin"].includes(String(a.role)) ||
    !["agent", "admin", "super_admin"].includes(String(t.role)) ||
    (a.role === "admin" && t.role !== "agent") ||
    !tx.actor.factor.enabled ||
    !tx.actor.factor.encryptedSeed
  )
    throw error("FORBIDDEN");
  return { actor: a, target: t };
}
/** Send only after a durable one-shot claim. Never send credentials or recovery links. */
async function defaultSend(record: MfaSupportRecord): Promise<boolean> {
  if (
    !record.recipientEmail ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(record.recipientEmail)
  )
    return false;
  const { sendDirectEmail } = await import("./email");
  const result = await sendDirectEmail({
    toEmail: record.recipientEmail,
    toName: record.recipientName ?? "Portal user",
    auditUserId: record.targetId,
    subject: "Portal authenticator recovery requested",
    html: "<p>An authorised member of Portal support has reset your authenticator after an identity check.</p><p>Your existing Portal sessions are no longer valid. Sign in with your normal account password to set up a new authenticator. Your saved passkeys have not been removed.</p><p>If you did not request this change, contact Portal support immediately.</p>",
    triggerKey: "mfa_support_recovery",
    idempotencyKey: `portal-mfa-support:${record.requestId}`,
  });
  return result.success === true;
}
export function createMfaSupportService(options: {
  store: MfaSupportStore;
  env?: () => Pick<
    NodeJS.ProcessEnv,
    "PORTAL_MFA_ENABLED" | "PORTAL_MFA_ENCRYPTION_KEY"
  >;
  now?: () => Date;
  send?: (record: MfaSupportRecord) => Promise<boolean>;
}) {
  const now = options.now ?? (() => new Date());
  const guarded = async <T>(
    work: (crypto: ReturnType<typeof createMfaCrypto>) => Promise<T>
  ) => {
    try {
      const env = (options.env ?? (() => process.env))();
      if (
        env.PORTAL_MFA_ENABLED !== "true" ||
        !validMfaKey(env.PORTAL_MFA_ENCRYPTION_KEY)
      )
        throw error("INTERNAL_SERVER_ERROR");
      return await work(createMfaCrypto(env.PORTAL_MFA_ENCRYPTION_KEY));
    } catch (cause) {
      throw cause instanceof TRPCError ? cause : error("INTERNAL_SERVER_ERROR");
    }
  };
  return {
    status(
      actorId: number,
      targetId: number,
      session: PortalSession
    ): Promise<MfaSupportStatus> {
      return guarded(async () => {
        if (
          !mfaSupportStatusInput.safeParse({ targetId }).success ||
          !Number.isSafeInteger(actorId) ||
          actorId < 1 ||
          actorId === targetId
        )
          throw error("FORBIDDEN");
        return options.store.transaction(actorId, targetId, async tx => {
          const { target } = authorize(tx);
          await tx.assertActorSession(session, now());
          const history = await tx.history();
          await tx.assertActorSession(session, now());
          return {
            target: {
              id: target.id,
              name: target.name ?? null,
              email: typeof target.email === "string" ? target.email : null,
              role: target.role as "agent" | "admin" | "super_admin",
            },
            enabled: tx.target.factor.enabled,
            version: tx.target.factor.version,
            recoveryRequired: isMfaRecoveryRequired(tx.target.factor),
            canReset:
              tx.target.factor.enabled &&
              !isMfaRecoveryRequired(tx.target.factor) &&
              tx.target.factor.version < 2147483647,
            history: history.map(record => ({
              requestId: record.requestId,
              actorId: record.actorId,
              createdAt: new Date(record.createdAt),
              reason: record.reason,
              notificationStatus: record.notificationStatus,
            })),
          };
        });
      });
    },
    reset(
      actorId: number,
      input: MfaSupportResetInput,
      session: PortalSession
    ): Promise<MfaSupportResetResult> {
      return guarded(async crypto => {
        const parsed = mfaSupportResetInput.safeParse(input);
        if (
          !parsed.success ||
          !Number.isSafeInteger(actorId) ||
          actorId < 1 ||
          actorId === parsed.data.targetId
        )
          throw error("BAD_REQUEST");
        const value = parsed.data;
        const result = await options.store.transaction(
          actorId,
          value.targetId,
          async tx => {
            const { target } = authorize(tx);
            await tx.assertActorSession(session, now());
            const existing = await tx.request(value.requestId);
            if (existing) {
              if (
                existing.actorId !== actorId ||
                existing.targetId !== value.targetId ||
                existing.expectedVersion !== value.expectedVersion ||
                existing.reason !== value.reason ||
                tx.target.factor.version !== existing.version ||
                !isMfaRecoveryRequired(tx.target.factor)
              )
                throw error("CONFLICT");
              const notificationStatus = await tx.notificationStatus(
                value.requestId
              );
              await tx.assertActorSession(session, now());
              return {
                ok: true as const,
                version: existing.version,
                notificationStatus,
                created: false,
              };
            }
            if (
              !tx.target.factor.enabled ||
              isMfaRecoveryRequired(tx.target.factor) ||
              tx.target.factor.version !== value.expectedVersion ||
              tx.target.factor.version >= 2147483647
            )
              throw error("CONFLICT");
            const at = now();
            const proof = await verifyMfaActorProof(
              tx.actor,
              crypto,
              value.password,
              value.code,
              at
            );
            if (!proof.ok) {
              await tx.assertActorSession(session, now());
              return { ok: false as const, kind: proof.kind };
            }
            const factor = tx.target.factor;
            factor.version += 1;
            factor.enabled = true;
            factor.encryptedSeed = null;
            factor.enabledAt = null;
            factor.lastAcceptedStep = null;
            factor.pendingIdHash = null;
            factor.pendingEncryptedSeed = null;
            factor.pendingExpiresAt = null;
            factor.pendingVersion = null;
            // Do not reset attempts/lockouts when changing credentials.
            await tx.target.replaceRecoveryHashes([]);
            await tx.target.invalidateChallenges(at);
            await tx.target.saveFactor();
            await tx.insertRequest({
              requestId: value.requestId,
              actorId,
              targetId: value.targetId,
              expectedVersion: value.expectedVersion,
              version: factor.version,
              reason: value.reason,
              createdAt: at.toISOString(),
              recipientEmail:
                typeof target.email === "string" ? target.email : null,
              recipientName: target.name ?? null,
            });
            await tx.target.audit("support_recovery_required", at);
            await tx.actor.audit("support_recovery_authorized", at);
            await tx.assertActorSession(session, now());
            return {
              ok: true as const,
              version: factor.version,
              notificationStatus: "pending" as const,
              created: true,
            };
          }
        );
        // Return committed verification failures only after the rate-limit/audit transaction commits.
        if (!result.ok)
          throw error(
            result.kind === "limited"
              ? "TOO_MANY_REQUESTS"
              : result.kind === "ineligible"
                ? "FORBIDDEN"
                : "BAD_REQUEST"
          );
        let notificationStatus = result.notificationStatus;
        if (result.created) {
          try {
            const record = await options.store.claimNotification(
              value.requestId,
              now()
            );
            if (record) {
              let accepted = false;
              try {
                accepted =
                  (await (options.send ?? defaultSend)(record)) === true;
              } catch {
                /* no provider detail escapes */
              }
              const status = accepted
                ? ("accepted" as const)
                : ("failed" as const);
              await options.store.finishNotification(
                value.requestId,
                status,
                now()
              );
              notificationStatus = status;
            }
          } catch {
            /* Reset is committed. An uncertain notice stays pending; never automatically resend. */
          }
        }
        return {
          success: true,
          version: result.version,
          recoveryRequired: true,
          notificationStatus,
        };
      });
    },
  };
}
export const mfaSupportService = createMfaSupportService({
  store: defaultMfaSupportStore,
});
