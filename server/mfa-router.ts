import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { parse } from "cookie";
import { COOKIE_NAME } from "../shared/const";
import {
  mfaRecoveryBeginInput,
  mfaRecoveryConfirmInput,
} from "../shared/mfa-support";
import { router, protectedProcedure, publicProcedure } from "./_core/trpc";
import { sdk } from "./_core/sdk";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import { publicAuthIdentity } from "./public-auth-identity";
import { getBusinessStaffAuthority } from "./business-staff-access";
import {
  mfaConfigured,
  canEnrolMfa,
  adminMfaEnrolmentAvailable,
  agentMfaEnrolmentAvailable,
  readMfaState,
  verifyMfaPassword,
  beginMfaEnrolment,
  confirmMfaEnrolment,
  regenerateMfaRecoveryCodes,
  disableMfa,
  readMfaLoginChallenge,
  verifyMfaLoginChallenge,
  cancelMfaLoginChallenge,
  beginMfaRecovery,
  confirmMfaRecovery,
} from "./mfa-service";
import {
  assertMfaMutationOrigin,
  clearMfaLoginCookie,
  freshMfaUser,
  issuePortalSession,
  mfaCookieToken,
} from "./mfa-login";
import type { TrpcContext } from "./_core/context";
import { assertPortalMfaSession } from "./mfa-session";
import { portalSessionService } from "./portal-session-service";

const password = z.string().min(1).max(256);
const code = z.string().min(1).max(100);

function noStore(ctx: TrpcContext): void {
  ctx.res.setHeader("Cache-Control", "no-store");
  ctx.res.setHeader("Pragma", "no-cache");
}

async function ownSecurityUser(ctx: TrpcContext, mutation = false) {
  noStore(ctx);
  if (mutation) assertMfaMutationOrigin(ctx.req);
  if (!ctx.user || isReadOnlyPortalAccount(ctx.user))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Security changes are not available for this account.",
    });
  const cookie = parse(ctx.req.headers.cookie ?? "")[COOKIE_NAME];
  const session = await sdk.verifySession(cookie);
  if (
    !session ||
    session.openId !== ctx.user.openId ||
    session.impersonatedBy !== undefined
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Sign in to your own account to manage two-factor authentication.",
    });
  }
  await assertPortalMfaSession(ctx.user.id, session);
  const user = await freshMfaUser(ctx.user.id);
  await portalSessionService.assertAuthenticated(user, session);
  return user;
}

export const mfaRouter = router({
  status: protectedProcedure.query(async ({ ctx }) => {
    noStore(ctx);
    const user = await freshMfaUser(ctx.user.id);
    const state = await readMfaState(user.id);
    const session = await sdk.verifySession(
      parse(ctx.req.headers.cookie ?? "")[COOKIE_NAME]
    );
    const ownSession =
      !!session &&
      session.openId === user.openId &&
      session.impersonatedBy === undefined &&
      session.supportImpersonation === undefined &&
      state.recoveryRequired !== true &&
      (session.mfaVersion ?? 0) === state.version &&
      (!state.enabled || session.mfaVerified === true) &&
      (await portalSessionService.status(user, session)).authenticated;
    const adminEnrolmentAvailable =
      ownSession && adminMfaEnrolmentAvailable(user);
    const agentEnrolmentAvailable =
      ownSession && agentMfaEnrolmentAvailable(user);
    const agentRolloutReminderEnabled =
      agentEnrolmentAvailable &&
      process.env.PORTAL_AGENT_SECURITY_ROLLOUT_REMINDER_ENABLED !== "false";
    return {
      configured: mfaConfigured(),
      enabled: state.enabled,
      canEnrol: ownSession && canEnrolMfa(user),
      adminEnrolmentAvailable,
      adminEnrolmentReminder: adminEnrolmentAvailable && !state.enabled,
      agentEnrolmentAvailable,
      agentRolloutReminderEnabled,
      agentEnrolmentReminder:
        agentEnrolmentAvailable &&
        !state.enabled &&
        agentRolloutReminderEnabled,
      mandatory: false as const,
      recoveryCodesRemaining: state.recoveryCodesRemaining,
      enabledAt: state.enabledAt,
    };
  }),
  beginEnrolment: protectedProcedure
    .input(z.object({ password }))
    .mutation(async ({ ctx, input }) => {
      const user = await ownSecurityUser(ctx, true);
      if (!canEnrolMfa(user))
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Authenticator setup is not available for this account in the current optional rollout.",
        });
      const proof = await verifyMfaPassword(user.id, input.password);
      return beginMfaEnrolment(user.id, user.email ?? user.openId, proof);
    }),
  confirmEnrolment: protectedProcedure
    .input(z.object({ enrolmentId: z.string().min(1).max(100), code }))
    .mutation(async ({ ctx, input }) => {
      const user = await ownSecurityUser(ctx, true);
      if (!canEnrolMfa(user))
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Authenticator setup is not available for this account in the current optional rollout.",
        });
      const result = await confirmMfaEnrolment(
        user.id,
        input.enrolmentId,
        input.code
      );
      await issuePortalSession(user, ctx.req, ctx.res, result.version, true);
      return { success: true as const, recoveryCodes: result.recoveryCodes };
    }),
  regenerateRecoveryCodes: protectedProcedure
    .input(z.object({ password, code }))
    .mutation(async ({ ctx, input }) => {
      const user = await ownSecurityUser(ctx, true);
      const proof = await verifyMfaPassword(user.id, input.password);
      const result = await regenerateMfaRecoveryCodes(
        user.id,
        input.code,
        proof
      );
      await issuePortalSession(user, ctx.req, ctx.res, result.version, true);
      return { success: true as const, recoveryCodes: result.recoveryCodes };
    }),
  disable: protectedProcedure
    .input(z.object({ password, code }))
    .mutation(async ({ ctx, input }) => {
      const user = await ownSecurityUser(ctx, true);
      const proof = await verifyMfaPassword(user.id, input.password);
      const result = await disableMfa(user.id, input.code, proof);
      await issuePortalSession(user, ctx.req, ctx.res, result.version);
      return { success: true as const };
    }),
  loginChallenge: publicProcedure.query(async ({ ctx }) => {
    noStore(ctx);
    const token = mfaCookieToken(ctx.req);
    return token
      ? readMfaLoginChallenge(token)
      : { pending: false, expiresAt: null };
  }),
  verifyLogin: publicProcedure
    .input(z.object({ code }))
    .mutation(async ({ ctx, input }) => {
      noStore(ctx);
      assertMfaMutationOrigin(ctx.req);
      const token = mfaCookieToken(ctx.req);
      if (!token)
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Sign in again to request a new authenticator check.",
        });
      const verified = await verifyMfaLoginChallenge(token, input.code);
      const user = await freshMfaUser(verified.userId);
      if (user.openId !== verified.openId || isReadOnlyPortalAccount(user))
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Account authentication unavailable.",
        });
      const authority = await getBusinessStaffAuthority(user);
      await issuePortalSession(user, ctx.req, ctx.res, verified.version, true);
      return {
        success: true as const,
        mustChangePassword: user.mustChangePassword,
        user: publicAuthIdentity(user, authority.managed),
      };
    }),
  cancelLogin: publicProcedure.mutation(async ({ ctx }) => {
    noStore(ctx);
    assertMfaMutationOrigin(ctx.req);
    const token = mfaCookieToken(ctx.req);
    if (token) await cancelMfaLoginChallenge(token);
    clearMfaLoginCookie(ctx.req, ctx.res);
    return { success: true as const };
  }),
  beginRecovery: publicProcedure
    .use(({ ctx, next }) => {
      noStore(ctx);
      return next();
    })
    .input(mfaRecoveryBeginInput.optional())
    .mutation(async ({ ctx }) => {
      assertMfaMutationOrigin(ctx.req);
      const token = mfaCookieToken(ctx.req);
      if (!token)
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message:
            "Sign in again before setting up your replacement authenticator.",
        });
      return beginMfaRecovery(token);
    }),
  confirmRecovery: publicProcedure
    .use(({ ctx, next }) => {
      noStore(ctx);
      return next();
    })
    .input(mfaRecoveryConfirmInput)
    .mutation(async ({ ctx, input }) => {
      assertMfaMutationOrigin(ctx.req);
      const token = mfaCookieToken(ctx.req);
      if (!token)
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message:
            "Sign in again before confirming your replacement authenticator.",
        });
      const result = await confirmMfaRecovery(
        token,
        input.enrolmentId,
        input.code
      );
      const user = await freshMfaUser(result.userId);
      if (user.openId !== result.openId || isReadOnlyPortalAccount(user)) {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Account authentication unavailable.",
        });
      }
      await issuePortalSession(user, ctx.req, ctx.res, result.version, true);
      return { success: true as const, recoveryCodes: result.recoveryCodes };
    }),
});
