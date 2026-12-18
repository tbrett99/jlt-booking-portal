import { createHash } from "node:crypto";
import { parse } from "cookie";
import { TRPCError } from "@trpc/server";
import { COOKIE_NAME } from "../shared/const";
import {
  PASSKEY_ORIGIN,
  beginRegistrationInput,
  finishRegistrationInput,
  removePasskeyInput,
  finishAuthenticationInput,
} from "../shared/passkeys";
import { router, publicProcedure } from "./_core/trpc";
import type { TrpcContext } from "./_core/context";
import { sdk } from "./_core/sdk";
import { getSessionCookieOptions } from "./_core/cookies";
import { freshMfaUser, issuePortalSession } from "./mfa-login";
import { assertPortalMfaSession } from "./mfa-session";
import { verifyMfaPassword } from "./mfa-service";
import { portalSessionService } from "./portal-session-service";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import { publicAuthIdentity } from "./public-auth-identity";
import { passkeyService } from "./passkey-service";
import { isAgentSecurityRolloutAccount } from "./agent-security-rollout-policy";

export const PASSKEY_REGISTRATION_COOKIE = "jlt_passkey_register";
export const PASSKEY_LOGIN_COOKIE = "jlt_passkey_login";
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const unavailable = () =>
  new TRPCError({
    code: "UNAUTHORIZED",
    message:
      "Passkey sign-in could not be completed. Use your password and authenticator, or try again.",
  });
const denied = () =>
  new TRPCError({
    code: "FORBIDDEN",
    message: "Passkeys are available only in your own eligible active account.",
  });
const procedure = publicProcedure.use(({ ctx, next }) => {
  ctx.res.setHeader("Cache-Control", "no-store");
  ctx.res.setHeader("Pragma", "no-cache");
  return next();
});
function mutationOrigin(ctx: TrpcContext) {
  // Never trust a forwarded Host, browser-supplied RP ID or Preview hostname.
  if (ctx.req.headers.origin !== PASSKEY_ORIGIN)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Open Portal directly to use passkeys.",
    });
}
function eligible(user: Awaited<ReturnType<typeof freshMfaUser>>) {
  return (
    // No rollout switch here: previously enrolled agents must keep sign-in
    // and owned credential management when new enrolment is disabled.
    (["admin", "super_admin"].includes(user.role) ||
      isAgentSecurityRolloutAccount(user)) &&
    user.isActive === true &&
    user.portalStatus === "active" &&
    user.mustChangePassword === false &&
    user.loginMethod === "password" &&
    !isReadOnlyPortalAccount(user)
  );
}
async function ownAccount(ctx: TrpcContext) {
  if (!ctx.user || isReadOnlyPortalAccount(ctx.user)) throw denied();
  const raw = parse(ctx.req.headers.cookie ?? "")[COOKIE_NAME];
  const session = await sdk.verifySession(raw);
  if (
    !raw ||
    !session ||
    session.openId !== ctx.user.openId ||
    session.impersonatedBy !== undefined ||
    session.supportImpersonation !== undefined
  )
    throw denied();
  const user = await freshMfaUser(ctx.user.id);
  if (!eligible(user) || user.openId !== session.openId) throw denied();
  await assertPortalMfaSession(user.id, session);
  await portalSessionService.assertAuthenticated(user, session);
  return {
    user,
    session,
    binding: createHash("sha256")
      .update("jlt-passkey-session-v1:" + raw)
      .digest("hex"),
  };
}
function browserToken(ctx: TrpcContext, name: string) {
  const value = parse(ctx.req.headers.cookie ?? "")[name];
  if (!value || !tokenPattern.test(value)) throw unavailable();
  return value;
}
function cookieOptions(ctx: TrpcContext) {
  return {
    ...getSessionCookieOptions(ctx.req),
    secure: true,
    httpOnly: true,
    sameSite: "strict" as const,
    path: "/api/trpc",
  };
}
function setChallenge(
  ctx: TrpcContext,
  name: string,
  token: string,
  expiresAt: Date
) {
  if (!tokenPattern.test(token)) throw unavailable();
  const duration = new Date(expiresAt).getTime() - Date.now();
  if (!Number.isFinite(duration) || duration <= 0) throw unavailable();
  ctx.res.cookie(name, token, {
    ...cookieOptions(ctx),
    maxAge: Math.min(duration, 5 * 60_000),
  });
}
function clearChallenge(ctx: TrpcContext, name: string) {
  ctx.res.clearCookie(name, cookieOptions(ctx));
}
function limitKey(ctx: TrpcContext) {
  // Express's configured proxy policy determines req.ip; ignore arbitrary forwarded headers here.
  return createHash("sha256")
    .update(
      "jlt-passkey-ip-v1:" +
        (ctx.req.ip || ctx.req.socket?.remoteAddress || "unknown")
    )
    .digest("hex");
}
export const passkeyRouter = router({
  status: procedure.query(async ({ ctx }) => {
    const { user } = await ownAccount(ctx);
    return passkeyService.status(user.id);
  }),
  beginRegistration: procedure
    .input(beginRegistrationInput)
    .mutation(async ({ ctx, input }) => {
      mutationOrigin(ctx);
      const { user, binding, session } = await ownAccount(ctx);
      const proof = await verifyMfaPassword(user.id, input.password);
      const result = await passkeyService.beginRegistration(
        user.id,
        proof,
        binding,
        input.label,
        session
      );
      setChallenge(
        ctx,
        PASSKEY_REGISTRATION_COOKIE,
        result.token,
        result.expiresAt
      );
      return { options: result.options, expiresAt: result.expiresAt };
    }),
  finishRegistration: procedure
    .input(finishRegistrationInput)
    .mutation(async ({ ctx, input }) => {
      mutationOrigin(ctx);
      const token = browserToken(ctx, PASSKEY_REGISTRATION_COOKIE);
      clearChallenge(ctx, PASSKEY_REGISTRATION_COOKIE);
      const { user, binding, session } = await ownAccount(ctx);
      const result = await passkeyService.finishRegistration(
        user.id,
        token,
        binding,
        input.response,
        session
      );
      const fresh = await freshMfaUser(user.id);
      if (!eligible(fresh) || fresh.openId !== user.openId) throw denied();
      // A first passkey activates a nonzero security epoch even when TOTP is off.
      await issuePortalSession(fresh, ctx.req, ctx.res, result.version, true);
      return { success: true as const };
    }),
  removeCredential: procedure
    .input(removePasskeyInput)
    .mutation(async ({ ctx, input }) => {
      mutationOrigin(ctx);
      const { user, session } = await ownAccount(ctx);
      const proof = await verifyMfaPassword(user.id, input.password);
      const result = await passkeyService.removeCredential(
        user.id,
        input.credentialId,
        proof,
        session
      );
      const fresh = await freshMfaUser(user.id);
      if (!eligible(fresh) || fresh.openId !== user.openId) throw denied();
      await issuePortalSession(fresh, ctx.req, ctx.res, result.version, true);
      return { success: true as const };
    }),
  beginAuthentication: procedure.mutation(async ({ ctx }) => {
    mutationOrigin(ctx);
    const result = await passkeyService.beginAuthentication(limitKey(ctx));
    setChallenge(ctx, PASSKEY_LOGIN_COOKIE, result.token, result.expiresAt);
    return { options: result.options, expiresAt: result.expiresAt };
  }),
  finishAuthentication: procedure
    .input(finishAuthenticationInput)
    .mutation(async ({ ctx, input }) => {
      mutationOrigin(ctx);
      const token = browserToken(ctx, PASSKEY_LOGIN_COOKIE);
      clearChallenge(ctx, PASSKEY_LOGIN_COOKIE);
      const verified = await passkeyService.finishAuthentication(
        token,
        input.response,
        limitKey(ctx)
      );
      const user = await freshMfaUser(verified.userId);
      if (!eligible(user) || user.openId !== verified.openId)
        throw unavailable();
      // A verified WebAuthn assertion satisfies MFA; do not disable the saved authenticator.
      // Session issuance rechecks factor version and uses the unchanged persisted idle/absolute limits.
      await issuePortalSession(user, ctx.req, ctx.res, verified.version, true);
      return {
        success: true as const,
        mustChangePassword: false as const,
        user: publicAuthIdentity(user),
      };
    }),
});
