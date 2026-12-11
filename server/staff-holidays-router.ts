import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "./_core/trpc";
import {
  holidayCreateInput,
  holidayListInput,
  holidayDecideInput,
  holidayCancelInput,
  holidayCalendarInput,
  holidayRetryInput,
  holidayTeamAvailabilityInput,
} from "../shared/staff-holidays";
import { staffHolidaysService } from "./staff-holidays-service";

// SQL/driver errors can contain private notes. No raw database/provider errors cross RPC.
const procedure = protectedProcedure.use(async ({ ctx, next }) => {
  try {
    const result = await next({ ctx });
    if (!result.ok && result.error.code === "INTERNAL_SERVER_ERROR")
      throw new Error("Private holiday operation failed");
    return result;
  } catch (error) {
    if (error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR")
      throw error;
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Holiday requests could not be completed. Reload or contact Max Kelly.",
    });
  }
});
export const staffHolidaysRouter = router({
  context: procedure.query(({ ctx }) =>
    staffHolidaysService.context(ctx.user.id)
  ),
  teamAvailability: procedure
    .input(holidayTeamAvailabilityInput)
    .query(({ ctx, input }) =>
      staffHolidaysService.teamAvailability(ctx.user.id, input)
    ),
  list: procedure
    .input(holidayListInput)
    .query(({ ctx, input }) => staffHolidaysService.list(ctx.user.id, input)),
  create: procedure
    .input(holidayCreateInput)
    .mutation(({ ctx, input }) =>
      staffHolidaysService.create(ctx.user.id, input)
    ),
  decide: procedure
    .input(holidayDecideInput)
    .mutation(({ ctx, input }) =>
      staffHolidaysService.decide(ctx.user.id, input)
    ),
  cancel: procedure
    .input(holidayCancelInput)
    .mutation(({ ctx, input }) =>
      staffHolidaysService.cancel(ctx.user.id, input)
    ),
  calendar: procedure
    .input(holidayCalendarInput)
    .query(({ ctx, input }) =>
      staffHolidaysService.calendar(ctx.user.id, input)
    ),
  retryNotification: procedure
    .input(holidayRetryInput)
    .mutation(({ ctx, input }) =>
      staffHolidaysService.retryNotification(ctx.user.id, input)
    ),
});
