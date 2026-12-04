import { z } from "zod";
import { STAFF_WORK_DOMAINS } from "./staff-workload";
import {
  addStaffWorkDays,
  createPreviousStaffWorkPeriod,
} from "./staff-workload-periods";

// Existing workload reader caps: 25k current + 100k ledger + 100k legacy.
// These bound distinct requests, not the number of actions counted as work.
export const HQ_WEEKLY_MAX_REQUESTS = 225_000;
export const HQ_WEEKLY_MAX_QUEUE = 25_000;
const count = z.number().int().min(0).max(HQ_WEEKLY_MAX_REQUESTS);
const activity = z.object({ received: count, completed: count }).strict();
const change = z
  .object({
    received: z
      .number()
      .int()
      .min(-HQ_WEEKLY_MAX_REQUESTS)
      .max(HQ_WEEKLY_MAX_REQUESTS),
    completed: z
      .number()
      .int()
      .min(-HQ_WEEKLY_MAX_REQUESTS)
      .max(HQ_WEEKLY_MAX_REQUESTS),
  })
  .strict();
const calendarDate = z
  .string()
  .length(10)
  .refine(value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const at = new Date(`${value}T00:00:00.000Z`);
    return (
      Number.isFinite(at.getTime()) &&
      at.toISOString().slice(0, 10) === value &&
      value >= "1999-01-01" &&
      value < "2101-01-01"
    );
  });
const range = z
  .object({ rangeStart: calendarDate, rangeEnd: calendarDate })
  .strict();
const instant = z
  .string()
  .length(24)
  .refine(value => {
    const at = new Date(value);
    return (
      Number.isFinite(at.getTime()) &&
      at.toISOString() === value &&
      value >= "2000-01-01" &&
      value < "2101-01-01"
    );
  });
const warning = z
  .string()
  .min(1)
  .max(2_048)
  .regex(/^[^\u0000-\u001f\u007f]*$/);
const row = z
  .object({
    domain: z.enum(STAFF_WORK_DOMAINS),
    current: activity,
    previous: activity,
    change,
    currentQueue: z
      .object({
        outstanding: z.number().int().min(0).max(HQ_WEEKLY_MAX_QUEUE),
        urgent: z.number().int().min(0).max(HQ_WEEKLY_MAX_QUEUE),
        oldestDays: z.number().int().min(0).max(100_000).nullable(),
      })
      .strict(),
  })
  .strict();

/** Monday 00:00 London → next Monday 00:00 London, exclusive.
 * Calendar-day arithmetic deliberately preserves 167/169-hour DST weeks.
 * No selected month, partial current week, or financial period participates. */
export function hqWeeklyPeriods(asOf: Date) {
  const period = createPreviousStaffWorkPeriod("week", asOf);
  return {
    period,
    previous: {
      rangeStart: addStaffWorkDays(period.rangeStart, -7),
      rangeEnd: period.rangeStart,
    },
  };
}

export const hqWeeklyScorecardSchema = z
  .object({
    asOf: instant,
    timeZone: z.literal("Europe/London"),
    period: range,
    previous: range,
    domains: z.array(row).length(3),
    warnings: z.array(warning).min(1).max(80),
  })
  .strict()
  .superRefine((value, context) => {
    // Refinements must remain safe even when child date validation has failed.
    const at = new Date(value.asOf);
    if (
      !Number.isFinite(at.getTime()) ||
      !instant.safeParse(value.asOf).success
    )
      return;
    const expected = hqWeeklyPeriods(at);
    if (
      value.period.rangeStart !== expected.period.rangeStart ||
      value.period.rangeEnd !== expected.period.rangeEnd ||
      value.previous.rangeStart !== expected.previous.rangeStart ||
      value.previous.rangeEnd !== expected.previous.rangeEnd
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Weekly periods must be the two consecutive completed London weeks at asOf.",
      });
    }
    value.domains.forEach((item, index) => {
      const cap =
        item.domain === "amendment" ? 125_000 : HQ_WEEKLY_MAX_REQUESTS;
      if (
        item.domain !== STAFF_WORK_DOMAINS[index] ||
        item.current.received > cap ||
        item.current.completed > cap ||
        item.previous.received > cap ||
        item.previous.completed > cap ||
        item.change.received !==
          item.current.received - item.previous.received ||
        item.change.completed !==
          item.current.completed - item.previous.completed ||
        item.currentQueue.urgent > item.currentQueue.outstanding ||
        (item.currentQueue.outstanding === 0 &&
          item.currentQueue.oldestDays !== null)
      ) {
        context.addIssue({
          code: "custom",
          message:
            "Invalid weekly domain ordering, count, signed comparison or current queue.",
        });
      }
    });
  });
export type HqWeeklyScorecard = z.infer<typeof hqWeeklyScorecardSchema>;

/** Reject stale-week, future-clock and incoherent payloads at the display boundary.
 * A short clock-skew tolerance is not permission to display a different week. */
export function hqWeeklyScorecardMatchesNow(
  value: HqWeeklyScorecard,
  now: Date
): boolean {
  if (!Number.isFinite(now.getTime())) return false;
  const expected = hqWeeklyPeriods(now);
  return (
    Date.parse(value.asOf) <= now.getTime() + 60_000 &&
    value.period.rangeStart === expected.period.rangeStart &&
    value.period.rangeEnd === expected.period.rangeEnd &&
    value.previous.rangeStart === expected.previous.rangeStart &&
    value.previous.rangeEnd === expected.previous.rangeEnd
  );
}
