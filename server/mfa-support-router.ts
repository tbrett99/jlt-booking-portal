import { parse } from "cookie";
import { TRPCError } from "@trpc/server";
import { COOKIE_NAME } from "../shared/const";
import {
  mfaSupportStatusInput,
  mfaSupportResetInput,
} from "../shared/mfa-support";
import { router, publicProcedure } from "./_core/trpc";
import type { TrpcContext } from "./_core/context";
import { sdk } from "./_core/sdk";
import { assertMfaMutationOrigin, freshMfaUser } from "./mfa-login";
import { assertPortalMfaSession } from "./mfa-session";
import { portalSessionService } from "./portal-session-service";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import { mfaSupportService } from "./mfa-support-service";
import { z } from "zod";
import { agentSecurityPasswordResetService } from "./agent-security-password-reset";
import {
  agentSecurityRolloutInput,
  agentSecurityRolloutProgress,
} from "./agent-security-rollout-progress";
import {
  agentLoginEmailStatusInput,
  agentLoginEmailChangeInput,
  agentLoginEmailStatusSchema,
  agentLoginEmailChangeResultSchema,
} from "../shared/agent-login-email";
import { agentLoginEmailService } from "./agent-login-email-service";

const denied = () =>
  new TRPCError({
    code: "FORBIDDEN",
    message:
      "Sign in to your own active administrator account to manage authenticator recovery.",
  });
const procedure = publicProcedure.use(({ ctx, next }) => {
  // Set before input validation; no private security state may be cached.
  ctx.res.setHeader("Cache-Control", "no-store");
  ctx.res.setHeader("Pragma", "no-cache");
  return next();
});
async function ownAdministrator(ctx: TrpcContext) {
  if (!ctx.user || isReadOnlyPortalAccount(ctx.user)) throw denied();
  const session = await sdk.verifySession(
    parse(ctx.req.headers.cookie ?? "")[COOKIE_NAME]
  );
  if (
    !session ||
    session.openId !== ctx.user.openId ||
    session.impersonatedBy !== undefined
  )
    throw denied();
  const user = await freshMfaUser(ctx.user.id);
  if (
    !["admin", "super_admin"].includes(user.role) ||
    user.portalStatus !== "active" ||
    user.mustChangePassword !== false ||
    user.openId !== session.openId ||
    isReadOnlyPortalAccount(user)
  )
    throw denied();
  await assertPortalMfaSession(user.id, session);
  await portalSessionService.assertAuthenticated(user, session);
  return { user, session };
}
async function loginEmailAdministrator(ctx: TrpcContext) {
  try {
    if ((ctx.user as (typeof ctx.user & { isCron?: boolean }))?.isCron) throw denied();
    return await ownAdministrator(ctx);
  } catch (cause) {
    const unauthorized = cause instanceof TRPCError &&
      ["FORBIDDEN", "UNAUTHORIZED"].includes(cause.code);
    throw new TRPCError({
      code: unauthorized ? "FORBIDDEN" : "INTERNAL_SERVER_ERROR",
      message: unauthorized
        ? "Sign in to your own active administrator account to manage login email."
        : "Login email authentication is temporarily unavailable. Refresh before any further action; do not automatically retry.",
    });
  }
}
export const mfaSupportRouter = router({
  loginEmailStatus: procedure
    .input(agentLoginEmailStatusInput)
    .output(agentLoginEmailStatusSchema)
    .query(async ({ ctx, input }) => {
      const { user, session } = await loginEmailAdministrator(ctx);
      return agentLoginEmailService.status(user.id, input.targetId, session);
    }),
  changeLoginEmail: procedure
    .input(agentLoginEmailChangeInput)
    .output(agentLoginEmailChangeResultSchema)
    .mutation(async ({ ctx, input }) => {
      assertMfaMutationOrigin(ctx.req);
      const { user, session } = await loginEmailAdministrator(ctx);
      return agentLoginEmailService.change(user.id, input, session);
    }),
  rolloutStatus: procedure
    .input(agentSecurityRolloutInput)
    .query(async ({ ctx, input }) => {
      const { user, session } = await ownAdministrator(ctx);
      return agentSecurityRolloutProgress.status(user.id, input, session);
    }),
  status: procedure
    .input(mfaSupportStatusInput)
    .query(async ({ ctx, input }) => {
      const { user, session } = await ownAdministrator(ctx);
      return mfaSupportService.status(user.id, input.targetId, session);
    }),
  reset: procedure
    .input(mfaSupportResetInput)
    .mutation(async ({ ctx, input }) => {
      assertMfaMutationOrigin(ctx.req);
      const { user, session } = await ownAdministrator(ctx);
      return mfaSupportService.reset(user.id, input, session);
    }),
  sendPasswordReset: procedure
    .input(z.object({ targetId: z.number().int().positive() }).strict())
    .mutation(async ({ ctx, input }) => {
      assertMfaMutationOrigin(ctx.req);
      let administrator: Awaited<ReturnType<typeof ownAdministrator>>;
      try {
        administrator = await ownAdministrator(ctx);
      } catch (cause) {
        const denied = cause instanceof TRPCError &&
          ["FORBIDDEN", "UNAUTHORIZED"].includes(cause.code);
        throw new TRPCError({
          code: denied ? "FORBIDDEN" : "INTERNAL_SERVER_ERROR",
          message: denied
            ? "Sign in to your own active administrator account to send a password reset link."
            : "Password reset link authentication is temporarily unavailable. No link was sent.",
        });
      }
      const { user, session } = administrator;
      return agentSecurityPasswordResetService.sendPasswordReset(
        user,
        input.targetId,
        session
      );
    }),
});
