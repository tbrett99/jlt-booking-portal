import { NOT_ADMIN_ERR_MSG, UNAUTHED_ERR_MSG } from "@shared/const";
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import {
  assertReadOnlyPortalOperationAllowed,
  isReadOnlyPortalAccount,
  readonlySafeResponseError,
  sanitizeReadOnlyResult,
} from "../read-only-account";
import { projectReadOnlyResponse } from "../read-only-response";
import { safeGrokContentResponseError } from "../grok-content-errors";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
});

const AUTHENTICATION_UNAVAILABLE_MESSAGE =
  "Authentication temporarily unavailable. Please retry.";
const AUTHENTICATION_AVAILABILITY_PATHS = new Set([
  "auth.me",
  "portalSession.status",
  "portalSession.activity",
]);

const throwAuthenticationUnavailable = () => {
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: AUTHENTICATION_UNAVAILABLE_MESSAGE,
  });
};

export const router = t.router;
// Business employees never inherit the independent-agent or JLT-staff APIs.
// The registry is rechecked per request; revoked links remain restrictive.
const businessStaffBoundary = t.middleware(async opts => {
  if (opts.path === "auth.logout" || opts.path === "users.stopImpersonating")
    return opts.next({ ctx: { businessStaffAuthority: null } });
  if (opts.ctx.user?.role === "agent") {
    const { assertBusinessStaffRouteAllowed, getBusinessStaffAuthority } =
      await import("../business-staff-access");
    const authority = await getBusinessStaffAuthority(opts.ctx.user);
    await assertBusinessStaffRouteAllowed(opts.ctx.user, opts.path, authority);
    return opts.next({ ctx: { businessStaffAuthority: authority } });
  }
  return opts.next({ ctx: { businessStaffAuthority: null } });
});

const readOnlyBoundary = t.middleware(async opts => {
  assertReadOnlyPortalOperationAllowed(opts.ctx.user, opts.path, opts.type);
  const result = await opts.next();
  if (isReadOnlyPortalAccount(opts.ctx.user)) {
    if (!result.ok)
      return { ...result, error: safeGrokContentResponseError(opts.path, result.error) ?? readonlySafeResponseError(result.error.code) };
    return {
      ...result,
      data: projectReadOnlyResponse(
        opts.path,
        sanitizeReadOnlyResult(result.data)
      ),
    };
  }
  return result;
});

const authenticationAvailabilityBoundary = t.middleware(async opts => {
  if (
    opts.ctx.authenticationUnavailable &&
    AUTHENTICATION_AVAILABILITY_PATHS.has(opts.path)
  ) {
    throwAuthenticationUnavailable();
  }
  return opts.next();
});

// Credential/session replacement is blocked by the signed cookie even after context expiry.
const supportSecurityBoundary = t.middleware(async opts => {
  const blocked =
    [
      "auth.changePassword",
      "auth.updateProfile",
      "auth.forgotPassword",
      "auth.resetPassword",
      "auth.loginWithPassword",
      "auth.selfRegister",
      "crm.agentCrm.saveOnboardingProfile",
      "crm.agentCrm.submitChangeRequest",
    ].includes(opts.path) ||
    /^(mfa|passkeys|mfaSupport|sso|oauth2)\./.test(opts.path);
  if (blocked) {
    const { parse } = await import("cookie");
    const { COOKIE_NAME } = await import("../../shared/const");
    const { sdk } = await import("./sdk");
    const session = await sdk.verifySession(
      parse(opts.ctx.req.headers.cookie ?? "")[COOKIE_NAME],
      { allowExpiredForLifecycle: true }
    );
    if (
      session?.impersonatedBy !== undefined ||
      session?.supportImpersonation !== undefined
    ) {
      opts.ctx.res.setHeader?.("Cache-Control", "no-store");
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Exit support impersonation before changing security or signing in.",
      });
    }
  }
  return opts.next();
});

export const publicProcedure = t.procedure
  .use(supportSecurityBoundary)
  .use(businessStaffBoundary)
  .use(authenticationAvailabilityBoundary)
  .use(readOnlyBoundary);

const requireUser = t.middleware(async opts => {
  const { ctx, next } = opts;

  if (!ctx.user) {
    if (ctx.authenticationUnavailable) throwAuthenticationUnavailable();
    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }

  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});

export const protectedProcedure = t.procedure
  .use(supportSecurityBoundary)
  .use(requireUser)
  .use(businessStaffBoundary)
  .use(readOnlyBoundary);

export const adminProcedure = t.procedure
  .use(supportSecurityBoundary)
  .use(
    t.middleware(async opts => {
      const { ctx, next } = opts;

      if (ctx.authenticationUnavailable) throwAuthenticationUnavailable();
      if (
        !ctx.user ||
        (ctx.user.role !== "admin" && ctx.user.role !== "super_admin")
      ) {
        throw new TRPCError({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
      }

      return next({
        ctx: {
          ...ctx,
          user: ctx.user,
        },
      });
    })
  )
  .use(businessStaffBoundary)
  .use(readOnlyBoundary);
