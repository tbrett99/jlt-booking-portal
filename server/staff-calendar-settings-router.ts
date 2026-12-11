import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "./_core/trpc";
import {
  staffCalendarSaveInput,
  staffCalendarRotateLinkInput,
  staffCalendarShareLinkInput,
  staffCalendarSaveDiscoveryInput,
} from "../shared/staff-calendar-settings";
import { staffCalendarSettingsService } from "./staff-calendar-settings";

// Settings storage/provider errors must not serialize SQL, API keys or payloads.
// Every service method independently checks the current human actor in the DB.
const procedure = protectedProcedure.use(async ({ ctx, next }) => {
  try {
    const result = await next({ ctx });
    if (!result.ok && result.error.code === "INTERNAL_SERVER_ERROR")
      throw new Error("Private calendar settings failure");
    return result;
  } catch (error) {
    if (error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR")
      throw error;
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Calendar settings could not be verified. Reload or contact Max Kelly.",
    });
  }
});

export const staffCalendarSettingsRouter = router({
  list: procedure.query(({ ctx }) =>
    staffCalendarSettingsService.list(ctx.user.id)
  ),
  save: procedure
    .input(staffCalendarSaveInput)
    .mutation(({ ctx, input }) =>
      staffCalendarSettingsService.save(ctx.user.id, input)
    ),
  rotateLink: procedure
    .input(staffCalendarRotateLinkInput)
    .mutation(({ ctx, input }) =>
      staffCalendarSettingsService.rotateLink(ctx.user.id, input)
    ),
  shareLink: procedure
    .input(staffCalendarShareLinkInput)
    .query(({ ctx, input }) =>
      staffCalendarSettingsService.shareLink(ctx.user.id, input)
    ),
  saveDiscovery: procedure
    .input(staffCalendarSaveDiscoveryInput)
    .mutation(({ ctx, input }) =>
      staffCalendarSettingsService.saveDiscovery(ctx.user.id, input)
    ),
});
