import { z } from "zod";
import {
  addStaffWorkDays,
  staffWorkLondonDate,
  staffWorkLondonMidnight,
} from "./staff-workload-periods";

const PERSON_CAP = 5000;
const count = z.number().int().min(0).max(PERSON_CAP);
const safeText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(
      value => value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value)
    );
function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = Date.parse(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value
  );
}
const date = z
  .string()
  .refine(
    value =>
      validDate(value) &&
      +value.slice(0, 4) >= 1900 &&
      +value.slice(0, 4) < 9999
  );
const instant = z.string().refine(value => {
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
    !date.safeParse(value.slice(0, 10)).success
  )
    return false;
  const at = Date.parse(value);
  return Number.isFinite(at) && new Date(at).toISOString() === value;
});
const periodSchema = z
  .object({
    year: z.number().int().min(2000).max(2100),
    month: z.number().int().min(1).max(12).nullable(),
    mode: z.enum(["month", "week"]),
    rangeStart: date,
    rangeEnd: date,
    cutoffAt: instant,
    timezone: z.literal("Europe/London"),
  })
  .strict();
type GrowthPeriod = z.infer<typeof periodSchema>;
function monthStart(year: number, month: number): string {
  return new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10);
}
function periodValid(period: GrowthPeriod): boolean {
  const today = staffWorkLondonDate(new Date(period.cutoffAt));
  if (period.rangeEnd <= period.rangeStart) return false;
  if (period.mode === "week") {
    const weekday = new Date(`${today}T00:00:00.000Z`).getUTCDay();
    return (
      period.year === +today.slice(0, 4) &&
      (period.month === null || period.month === +today.slice(5, 7)) &&
      period.rangeStart === addStaffWorkDays(today, -((weekday + 6) % 7)) &&
      period.rangeEnd === addStaffWorkDays(today, 1)
    );
  }
  const start = monthStart(period.year, period.month ?? 1);
  const end =
    period.month === null
      ? monthStart(period.year + 1, 1)
      : monthStart(period.year, period.month + 1);
  const at = Date.parse(period.cutoffAt);
  const endAt = staffWorkLondonMidnight(end).getTime();
  return (
    period.rangeStart === start &&
    at <= endAt &&
    period.rangeEnd ===
      (at < endAt && start <= today ? addStaffWorkDays(today, 1) : end)
  );
}
function comparisonWindow(period: GrowthPeriod): {
  basis: "complete_calendar_months" | "matched_london_dates" | "unavailable";
  previousFrom: string | null;
  previousToExclusive: string | null;
} {
  const unavailable = {
    basis: "unavailable" as const,
    previousFrom: null,
    previousToExclusive: null,
  };
  if (period.mode !== "month" || period.month === null) return unavailable;
  const today = staffWorkLondonDate(new Date(period.cutoffAt));
  if (today < period.rangeStart) return unavailable;
  const end = monthStart(period.year, period.month + 1);
  const previousFrom = monthStart(period.year, period.month - 1);
  if (Date.parse(period.cutoffAt) === staffWorkLondonMidnight(end).getTime()) {
    return {
      basis: "complete_calendar_months",
      previousFrom,
      previousToExclusive: period.rangeStart,
    };
  }
  // Calendar dates, inclusive of the current London day. Never match elapsed
  // event milliseconds, clamp to a shorter prior month, or use its full total.
  const lastPriorDay = addStaffWorkDays(period.rangeStart, -1);
  const day = +today.slice(8, 10);
  if (day > +lastPriorDay.slice(8, 10)) return unavailable;
  return {
    basis: "matched_london_dates",
    previousFrom,
    previousToExclusive: addStaffWorkDays(previousFrom, day),
  };
}

/** Strict, bounded display DTO. Windows and arithmetic are checked at every
 * adaptation/UI boundary; this is not a historical stock or retention model. */
export const hqMembershipGrowthSchema = z
  .object({
    period: periodSchema,
    joined: z
      .object({
        current: count,
        previous: count.nullable(),
        change: z.number().int().min(-PERSON_CAP).max(PERSON_CAP).nullable(),
        basis: z.enum([
          "complete_calendar_months",
          "matched_london_dates",
          "unavailable",
        ]),
        previousFrom: date.nullable(),
        previousToExclusive: date.nullable(),
      })
      .strict(),
    mix: z.array(z.object({ tier: safeText(100), count }).strict()).max(100),
    missingJoinDates: count,
    warnings: z.array(safeText(600)).max(8),
  })
  .strict()
  .superRefine((value, context) => {
    // Refinements can still run when a nested date refinement failed. Guard all
    // calendar helpers so safeParse cannot throw for hostile/invalid DTO dates.
    const parsedPeriod = periodSchema.safeParse(value.period);
    if (!parsedPeriod.success || !periodValid(parsedPeriod.data)) {
      context.addIssue({
        code: "custom",
        message: "Invalid membership growth period",
      });
      return;
    }
    const expected = comparisonWindow(value.period);
    const joined = value.joined;
    const validComparison =
      joined.basis === expected.basis &&
      joined.previousFrom === expected.previousFrom &&
      joined.previousToExclusive === expected.previousToExclusive &&
      (expected.basis === "unavailable"
        ? joined.previous === null && joined.change === null
        : joined.previous !== null &&
          joined.change === joined.current - joined.previous);
    if (
      !validComparison ||
      joined.current + (joined.previous ?? 0) + value.missingJoinDates >
        PERSON_CAP ||
      (value.period.rangeStart >
        staffWorkLondonDate(new Date(value.period.cutoffAt)) &&
        joined.current !== 0)
    ) {
      context.addIssue({
        code: "custom",
        message: "Invalid recorded join comparison",
      });
    }
    if (
      new Set(value.mix.map(row => row.tier)).size !== value.mix.length ||
      value.mix.reduce((total, row) => total + row.count, 0) > PERSON_CAP
    ) {
      context.addIssue({ code: "custom", message: "Invalid current CRM mix" });
    }
  });
export type HqMembershipGrowth = z.infer<typeof hqMembershipGrowthSchema>;

/** Resolved bounded directory projection only: caller excludes staff/merges,
 * deduplicates persons and resolves CRM/team tiers through the existing reader. */
export function buildHqMembershipGrowth(
  persons: ReadonlyArray<{
    dateJoined: string | null;
    status: string;
    tier: string | null;
  }>,
  period: GrowthPeriod
): HqMembershipGrowth {
  if (persons.length > PERSON_CAP) throw new Error("ROW_LIMIT");
  const checkedPeriod = periodSchema.parse(period);
  if (!periodValid(checkedPeriod)) throw new Error("SOURCE_UNAVAILABLE");
  const today = staffWorkLondonDate(new Date(checkedPeriod.cutoffAt));
  const dates = persons
    .map(person => person.dateJoined)
    .filter(
      (value): value is string => typeof value === "string" && validDate(value)
    );
  const current = dates.filter(
    value =>
      value >= period.rangeStart && value < period.rangeEnd && value <= today
  ).length;
  const window = comparisonWindow(checkedPeriod);
  const previous =
    window.previousFrom === null || window.previousToExclusive === null
      ? null
      : dates.filter(
          value =>
            value >= window.previousFrom! && value < window.previousToExclusive!
        ).length;
  const mix = new Map<string, number>();
  for (const person of persons) {
    if (!["active", "paused", "in_notice"].includes(person.status)) continue;
    const tier = person.tier ?? "Not set";
    mix.set(tier, (mix.get(tier) ?? 0) + 1);
    if (mix.size > 100) throw new Error("ROW_LIMIT");
  }
  return hqMembershipGrowthSchema.parse({
    period: checkedPeriod,
    joined: {
      current,
      previous,
      change: previous === null ? null : current - previous,
      ...window,
    },
    mix: Array.from(mix, ([tier, count]) => ({ tier, count })).sort((a, b) =>
      a.tier.localeCompare(b.tier)
    ),
    missingJoinDates: persons.length - dates.length,
    warnings: [
      "Recorded joins use valid explicit CRM dateJoined only; unknown dates are excluded. Profile dates may change; first joins versus reinstatements and historical completeness are unverified.",
      "Closed months compare complete calendar months. Current months compare inclusive London calendar dates, not elapsed event time; comparison is unavailable if the prior month lacks that date. Week, annual and future selections have no join comparison.",
      "Mix is current CRM active, paused and in-notice persons, including exempt secondaries; not selected-month historical stock, paying accounts or subscriptions. Staff and archived merged users are excluded by the reader.",
      "Net growth and retention are not yet measurable: effective departure history and opening member stock are unverified. Recorded cancellations are not effective leavers.",
    ],
  });
}
