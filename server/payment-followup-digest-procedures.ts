import { parse } from "cookie";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { COOKIE_NAME } from "../shared/const";
import { adminProcedure } from "./_core/trpc";
import {
  DIGEST_ERRORS,
  paymentFollowupDigestService,
} from "./payment-followup-digest";

const procedure = adminProcedure.use(async ({ ctx, next }) => {
  try {
    const result = await next({ ctx });
    if (!result.ok && result.error.code === "INTERNAL_SERVER_ERROR")
      throw new Error("Private digest operation failed");
    return result;
  } catch (error) {
    if (error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR")
      throw error;
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: DIGEST_ERRORS.run,
    });
  }
});
export const paymentFollowupDigestProcedures = {
  followupDigestStatus: procedure.query(({ ctx }) =>
    paymentFollowupDigestService.status(ctx.user.id)
  ),
  setFollowupDigest: procedure
    .input(z.object({ enabled: z.boolean() }))
    .mutation(({ ctx, input }) => {
      // cookie.parse decodes only the named cookie value, never forwarding a raw Cookie header.
      const session = parse(ctx.req.headers.cookie ?? "")[COOKIE_NAME] ?? "";
      return paymentFollowupDigestService.configure(
        ctx.user.id,
        input.enabled,
        session
      );
    }),
};
