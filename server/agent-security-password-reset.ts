import { TRPCError } from "@trpc/server";
import { nanoid } from "nanoid";
import { z } from "zod";
import type { User } from "../drizzle/schema";
import { assertPortalMfaSession, type PortalSession } from "./mfa-session";
import { portalSessionService } from "./portal-session-service";
import { isReadOnlyPortalAccount } from "./read-only-identity";

type Account = User & { isCron?: boolean };
type Actor = Pick<Account, "id" | "openId" | "email" | "isCron">;
type ResetEmail = {
  toEmail: string;
  toName: string;
  resetUrl: string;
  userId: number;
};
export type AgentPasswordResetResult = {
  success: true;
  notificationStatus: "accepted" | "failed";
};
type Dependencies = {
  getUserById: (id: number) => Promise<Account | null | undefined>;
  assertAgentNotMerged: (id: number) => Promise<void>;
  assertPortalMfaSession: (id: number, session: PortalSession) => Promise<void>;
  assertAuthenticated: (user: Account, session: PortalSession) => Promise<void>;
  createPasswordResetToken: (
    id: number,
    token: string,
    expiresAt: Date
  ) => Promise<unknown>;
  sendPasswordResetEmail: (
    email: ResetEmail
  ) => Promise<{ success: boolean; error?: string }>;
  now?: () => Date;
};
const denied = () =>
  new TRPCError({
    code: "FORBIDDEN",
    message:
      "Password reset link could not be authorized. Check the account and sign in to your own active administrator account.",
  });
const unavailable = () =>
  new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message:
      "Password reset link status could not be confirmed. Check with the agent before trying again; do not automatically resend.",
  });
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const savedEmail = z.string().max(320).email();
const PORTAL_ORIGIN = "https://portal.thejltgroup.co.uk";

/** Only creates a reset link; never changes a password, factor, passkey or recovery state. */
export function createAgentSecurityPasswordResetService(deps: Dependencies) {
  const authorize = async (
    actor: Actor,
    targetId: number,
    session: PortalSession
  ) => {
    if (
      !actor ||
      !session ||
      !validId(actor.id) ||
      !validId(targetId) ||
      actor.id === targetId ||
      actor.isCron ||
      isReadOnlyPortalAccount(actor) ||
      session.impersonatedBy !== undefined ||
      session.openId !== actor.openId
    )
      throw denied();
    const current = await deps.getUserById(actor.id);
    if (
      !current ||
      current.id !== actor.id ||
      current.openId !== actor.openId ||
      current.openId !== session.openId ||
      current.isActive !== true ||
      current.portalStatus !== "active" ||
      current.mustChangePassword !== false ||
      !["admin", "super_admin"].includes(current.role) ||
      current.isCron ||
      isReadOnlyPortalAccount(current)
    )
      throw denied();
    await deps.assertAgentNotMerged(current.id);
    const target = await deps.getUserById(targetId);
    if (
      !target ||
      target.id !== targetId ||
      target.id === current.id ||
      target.isActive !== true ||
      target.portalStatus !== "active" ||
      target.role !== "agent" ||
      target.isCron ||
      isReadOnlyPortalAccount(target) ||
      target.loginMethod !== "password" ||
      !savedEmail.safeParse(target.email).success
    )
      throw denied();
    await deps.assertAgentNotMerged(target.id);
    // Do not restrict the target's mustChangePassword or MFA recovery requirements:
    // a reset link neither satisfies nor removes those requirements.
    await deps.assertPortalMfaSession(current.id, session);
    await deps.assertAuthenticated(current, session);
    return target;
  };
  return {
    async sendPasswordReset(
      actor: Actor,
      targetId: number,
      session: PortalSession
    ): Promise<AgentPasswordResetResult> {
      try {
        const target = await authorize(actor, targetId, session);
        const token = nanoid(48);
        const expiresAt = new Date(
          (deps.now ?? (() => new Date()))().getTime() + 60 * 60 * 1000
        );
        await deps.createPasswordResetToken(target.id, token, expiresAt);
        // Awaiting storage may race revocation, factor changes or account edits.
        const freshTarget = await authorize(actor, targetId, session);
        if (freshTarget.email !== target.email) throw denied();
        let result: Awaited<ReturnType<Dependencies["sendPasswordResetEmail"]>>;
        try {
          result = await deps.sendPasswordResetEmail({
            toEmail: freshTarget.email!,
            toName: freshTarget.name ?? freshTarget.email!,
            resetUrl: `${PORTAL_ORIGIN}/reset-password?token=${token}`,
            userId: freshTarget.id,
          });
        } catch {
          throw unavailable();
        }
        if (result?.success !== true && result?.success !== false)
          throw unavailable();
        // Acceptance is not delivery. Only an explicit provider failure is known failed;
        // throws/malformed responses are uncertain and must not encourage automatic retries.
        return {
          success: true,
          notificationStatus: result.success === true ? "accepted" : "failed",
        };
      } catch (cause) {
        if (
          cause instanceof TRPCError &&
          ["FORBIDDEN", "UNAUTHORIZED"].includes(cause.code)
        )
          throw denied();
        // No database, authentication or provider detail (or token) escapes as a cause.
        throw unavailable();
      }
    },
  };
}

// Resolve actual exports only when invoked: existing router tests intentionally provide
// a partial database mock, and importing this route must never initialize email providers.
export const agentSecurityPasswordResetService =
  createAgentSecurityPasswordResetService({
    getUserById: async id => (await import("./db")).getUserById(id),
    assertAgentNotMerged: async id =>
      (await import("./agent-merge-identity")).assertAgentNotMerged(id),
    assertPortalMfaSession,
    assertAuthenticated: (user, session) =>
      portalSessionService.assertAuthenticated(user, session),
    createPasswordResetToken: async (id, token, expiresAt) =>
      (await import("./db")).createPasswordResetToken(id, token, expiresAt),
    sendPasswordResetEmail: async email =>
      (await import("./email")).sendPasswordResetEmail(email),
  });
