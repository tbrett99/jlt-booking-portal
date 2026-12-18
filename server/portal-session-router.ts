import { TRPCError } from "@trpc/server";
import { parse } from "cookie";
import { COOKIE_NAME, UNAUTHED_ERR_MSG } from "../shared/const";
import { router, publicProcedure } from "./_core/trpc";
import { sdk } from "./_core/sdk";
import { assertMfaMutationOrigin } from "./mfa-login";
import { portalSessionService } from "./portal-session-service";

// No-store precedes the user requirement so even rejected activity calls cannot be cached.
const sessionProcedure = publicProcedure.use(({ ctx, next }) => {
  ctx.res.setHeader("Cache-Control", "no-store");
  ctx.res.setHeader("Pragma", "no-cache");
  return next();
});
const sessionProtectedProcedure = sessionProcedure.use(({ ctx, next }) => {
  if (!ctx.user)
    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  return next({ ctx: { ...ctx, user: ctx.user } });
});
const signedSession = (cookie: string | undefined) =>
  sdk.verifySession(parse(cookie ?? "")[COOKIE_NAME]);

export const portalSessionRouter = router({
  status: sessionProcedure.query(async ({ ctx }) => {
    const session = await sdk.verifySession(
      parse(ctx.req.headers.cookie ?? "")[COOKIE_NAME],
      { allowExpiredForLifecycle: true }
    );
    return portalSessionService.status(ctx.user, session);
  }),
  activity: sessionProtectedProcedure.mutation(async ({ ctx }) => {
    assertMfaMutationOrigin(ctx.req);
    const session = await signedSession(ctx.req.headers.cookie);
    if (!session)
      throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
    // Re-read current account, MFA versions, persisted expiry and impersonator state;
    // context may predate a concurrent revoke or MFA mutation.
    const user = await sdk.authenticateRequest(ctx.req);
    if (user.id !== ctx.user.id || user.openId !== ctx.user.openId)
      throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
    return portalSessionService.activity(user, session);
  }),
});
