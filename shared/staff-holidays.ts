import { z } from "zod";

export const HOLIDAY_STATUSES = [
  "pending",
  "approved",
  "declined",
  "cancelled",
] as const;
export const holidayStatus = z.enum(HOLIDAY_STATUSES);
export type HolidayStatus = z.infer<typeof holidayStatus>;
export type HolidayNotificationStatus =
  | "pending"
  | "sending"
  | "sent"
  | "failed"
  | "unavailable";

/** Date-only, inclusive calendar days. Round-trip validation forbids JS rollover. */
export const holidayDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(value => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return (
      value >= "2000-01-01" &&
      value <= "2100-12-31" &&
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    );
  }, "Use an actual date between 2000 and 2100");
const positiveId = z.number().int().positive().safe();
const note = z.string().max(1000);
const days = (from: string, to: string) =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
    86_400_000 +
  1;
export const holidayCreateInput = z
  .object({
    clientRequestId: z.string().uuid(),
    startDate: holidayDate,
    endDate: holidayDate,
    note: note.optional(),
  })
  .strict()
  .refine(
    v => v.endDate >= v.startDate && days(v.startDate, v.endDate) <= 366,
    "The inclusive date range must be 1 to 366 days"
  );
export const holidayListInput = z
  .object({
    scope: z.enum(["mine", "approvals"]),
    status: holidayStatus.optional(),
    cursor: positiveId.optional(),
    limit: positiveId.max(50).default(25),
  })
  .strict();
export const holidayDecideInput = z
  .object({
    id: positiveId,
    expectedVersion: positiveId,
    decision: z.enum(["approved", "declined"]),
    decisionNote: note.optional(),
  })
  .strict();
export const holidayCancelInput = z
  .object({ id: positiveId, expectedVersion: positiveId })
  .strict();
export const holidayCalendarInput = z
  .object({
    from: holidayDate,
    to: holidayDate,
    staffIds: z.array(positiveId).max(50).optional(),
  })
  .strict()
  .refine(
    v => v.to >= v.from && days(v.from, v.to) <= 93,
    "The inclusive calendar window must be 1 to 93 days"
  );
export const holidayTeamAvailabilityInput = z
  .object({ from: holidayDate, to: holidayDate })
  .strict()
  .refine(
    v => v.to >= v.from && days(v.from, v.to) <= 366,
    "The inclusive date range must be 1 to 366 days"
  );
export const holidayRetryInput = z.object({ id: positiveId }).strict();

export type HolidayContextDto = {
  actorId: number;
  canRequest: true;
  canApprove: boolean;
  approverName: "Max Kelly";
};
export type HolidayRequestDto = {
  id: number;
  requesterId: number;
  requesterName: string | null;
  startDate: string;
  endDate: string;
  note: string | null;
  status: HolidayStatus;
  version: number;
  decisionNote: string | null;
  decidedByName: string | null;
  decidedAt: Date | null;
  createdAt: Date;
  notificationStatus: HolidayNotificationStatus;
};
export type HolidayMutationResult = {
  id: number;
  status: HolidayStatus;
  version: number;
  notificationStatus: HolidayNotificationStatus;
};
export type HolidayListDto = {
  actorId: number;
  items: HolidayRequestDto[];
  nextCursor: number | null;
};
export type HolidayCalendarDto = {
  actorId: number;
  items: Array<{
    id: number;
    staffId: number;
    staffName: string | null;
    startDate: string;
    endDate: string;
  }>;
  truncated: boolean;
};
export type HolidayTeamAvailabilityDto = {
  actorId: number;
  from: string;
  to: string;
  checkedAt: Date;
  items: Array<{
    staffId: number;
    staffName: string | null;
    startDate: string;
    endDate: string;
  }>;
  legacyItems: Array<{
    eventId: number;
    staffId: number | null;
    staffName: string | null;
    title: string;
    startDate: string;
    endDate: string;
  }>;
  truncated: boolean;
};
