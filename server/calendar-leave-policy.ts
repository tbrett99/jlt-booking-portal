import { TRPCError } from "@trpc/server";
import { z } from "zod";

// Approved leave is projected from staff_holiday_requests, never calendar_events.
export const calendarWriteId = z.number().int().positive();
export const CALENDAR_LEAVE_MESSAGE =
  "Use Request leave for holiday/leave and Max Kelly approval. Calendar events cannot create or change staff leave.";

export function assertCalendarNonHoliday(type: string | undefined) {
  if (type === "holiday")
    throw new TRPCError({ code: "FORBIDDEN", message: CALENDAR_LEAVE_MESSAGE });
}

export async function requireLegacyHolidayCleanup(actorId: number) {
  // Session roles, names and email addresses are not approval authority. The
  // existing service rechecks active internal staff and Max's current DB role.
  const { staffHolidaysService } = await import("./staff-holidays-service");
  const context = await staffHolidaysService.context(actorId);
  if (actorId !== 47 || context.actorId !== 47 || context.canApprove !== true)
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only Max Kelly can remove legacy calendar holiday entries. " +
        CALENDAR_LEAVE_MESSAGE,
    });
}
