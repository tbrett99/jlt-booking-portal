import { z } from "zod";
import type {
  HqPortalFinanceMonth,
  HqPortalFinanceResult,
  HqPortalFinanceValues,
} from "./management-hq-portal-finance";
import {
  staffWorkLondonDate,
  staffWorkLondonMidnight,
} from "./staff-workload-periods";

export interface HqIncomeComparisonValues {
  goCardlessExVat: string | null;
  retainedCommission: string | null;
  incomeAfterVat: string | null;
}
export interface HqIncomeComparison {
  basis: "matched_elapsed_time" | "full_calendar_months";
  current: {
    from: string;
    toExclusive: string;
    values: HqIncomeComparisonValues;
  };
  previous: {
    from: string;
    toExclusive: string;
    values: HqIncomeComparisonValues;
  };
  change: HqIncomeComparisonValues;
  percent: HqIncomeComparisonValues;
}

const ZERO = BigInt(0);
const HUNDRED = BigInt(100);
const MAX_MINOR = BigInt(Number.MAX_SAFE_INTEGER);
const keys = [
  "goCardlessExVat",
  "retainedCommission",
  "incomeAfterVat",
] as const;

/** Display-only major GBP strings (percent uses the same fixed-two shape).
 * Neither raw source text nor floating-point pounds cross this contract. */
const decimal = z
  .string()
  .max(32)
  .regex(/^-?(?:0|[1-9]\d*)\.\d{2}$/)
  .refine(value => value !== "-0.00");
const valuesSchema = z
  .object({
    goCardlessExVat: decimal.nullable(),
    retainedCommission: decimal.nullable(),
    incomeAfterVat: decimal.nullable(),
  })
  .strict();
const instantSchema = z.string().refine(value => instant(value) !== null);
const windowSchema = z
  .object({
    from: instantSchema,
    toExclusive: instantSchema,
    values: valuesSchema,
  })
  .strict();

/** Strict safe adaptation boundary. Calendar windows must be consecutive London
 * months; matched windows must additionally have exactly equal elapsed millis.
 * Canonical UTC timestamps reject normalized dates and ambiguous local text. */
export const hqIncomeComparisonSchema = z
  .object({
    basis: z.enum(["matched_elapsed_time", "full_calendar_months"]),
    current: windowSchema,
    previous: windowSchema,
    change: valuesSchema,
    percent: valuesSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (!validWindows(value)) {
      context.addIssue({
        code: "custom",
        message: "Invalid comparison windows",
      });
      return;
    }
    for (const key of keys) {
      const current = decimalUnits(value.current.values[key]);
      const previous = decimalUnits(value.previous.values[key]);
      const change = difference(current, previous);
      if (
        (current !== null && !safeMinor(current)) ||
        (previous !== null && !safeMinor(previous)) ||
        value.change[key] !== (change === null ? null : fixed2(change)) ||
        value.percent[key] !== comparisonPercent(current, previous, change)
      )
        context.addIssue({
          code: "custom",
          message: "Invalid comparison values",
        });
    }
    if (
      [value.current, value.previous].some(window => {
        const gc = decimalUnits(window.values.goCardlessExVat);
        return gc !== null && gc < ZERO;
      })
    )
      context.addIssue({ code: "custom", message: "Invalid GC amount" });
  });

export interface HqIncomeTargetProgress {
  target: string | null;
  actual: string | null;
  remaining: string | null;
  surplus: string | null;
  achievedPercent: string | null;
}

function instant(value: unknown): number | null {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  )
    return null;
  const year = Number(value.slice(0, 4));
  if (year < 1900 || year >= 9999) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) && new Date(at).toISOString() === value
    ? at
    : null;
}
function monthBounds(
  from: number
): { from: number; to: number; ordinal: number } | null {
  const date = staffWorkLondonDate(new Date(from));
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  // The London helper accepts modern Gregorian dates. Reject unsupported
  // calendar years before calling it so safeParse never throws on raw input.
  if (year < 1900 || year >= 9999) return null;
  const start = staffWorkLondonMidnight(`${date.slice(0, 7)}-01`).getTime();
  if (from !== start) return null;
  const next = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  return {
    from: start,
    to: staffWorkLondonMidnight(next).getTime(),
    ordinal: year * 12 + month,
  };
}
function validWindows(value: {
  basis: HqIncomeComparison["basis"];
  current: { from: string; toExclusive: string };
  previous: { from: string; toExclusive: string };
}): boolean {
  const cf = instant(value.current.from);
  const ct = instant(value.current.toExclusive);
  const pf = instant(value.previous.from);
  const pt = instant(value.previous.toExclusive);
  if (
    cf === null ||
    ct === null ||
    pf === null ||
    pt === null ||
    cf >= ct ||
    pf >= pt
  )
    return false;
  const current = monthBounds(cf);
  const previous = monthBounds(pf);
  if (
    !current ||
    !previous ||
    current.ordinal !== previous.ordinal + 1 ||
    ct > current.to ||
    pt > previous.to
  )
    return false;
  return value.basis === "matched_elapsed_time"
    ? ct - cf === pt - pf
    : ct === current.to && pt === previous.to && pt === cf;
}
function fixed2(units: bigint): string {
  const digits = (units < ZERO ? -units : units).toString().padStart(3, "0");
  return `${units < ZERO ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
function decimalUnits(value: string | null | undefined): bigint | null {
  if (typeof value !== "string" || value.length > 1024) return null;
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) return null;
  return (
    (BigInt(match[2]) * HUNDRED + BigInt((match[3] ?? "").padEnd(2, "0"))) *
    BigInt(match[1] ? -1 : 1)
  );
}
function safeMinor(value: bigint): boolean {
  return value >= -MAX_MINOR && value <= MAX_MINOR;
}
function sourceMinor(value: number | null | undefined): bigint | null {
  return typeof value === "number" && Number.isSafeInteger(value)
    ? BigInt(value)
    : null;
}
function sourceValues(window: HqPortalFinanceValues): HqIncomeComparisonValues {
  const gc =
    window.gcStatus === "available" && window.gcReason == null
      ? sourceMinor(window.gcExVatMinor)
      : null;
  const commission =
    window.commissionStatus === "available" && window.commissionReason == null
      ? sourceMinor(window.commissionMinor)
      : null;
  // The combined amount is the existing authoritative aggregate. Never fill a
  // missing combined value by adding components or by recalculating VAT.
  const combined =
    window.status === "available" &&
    window.reason === null &&
    gc !== null &&
    gc >= ZERO &&
    commission !== null
      ? sourceMinor(window.incomeAfterVatMinor)
      : null;
  return {
    goCardlessExVat: gc !== null && gc >= ZERO ? fixed2(gc) : null,
    retainedCommission: commission === null ? null : fixed2(commission),
    incomeAfterVat: combined === null ? null : fixed2(combined),
  };
}
function difference(
  current: bigint | null,
  previous: bigint | null
): bigint | null {
  if (current === null || previous === null) return null;
  const delta = current - previous;
  return safeMinor(delta) ? delta : null;
}
/** Round exact ratios to two decimal places, halves away from zero. */
function percent(numerator: bigint, denominator: bigint): string {
  const scaled = numerator * BigInt(10000);
  const magnitude = scaled < ZERO ? -scaled : scaled;
  const rounded = (magnitude + denominator / BigInt(2)) / denominator;
  return fixed2(scaled < ZERO ? -rounded : rounded);
}
function comparisonPercent(
  current: bigint | null,
  previous: bigint | null,
  change: bigint | null
): string | null {
  return current !== null &&
    previous !== null &&
    previous > ZERO &&
    change !== null
    ? percent(change, previous)
    : null;
}

/** Pure projection AFTER monthly, cumulative and existing elapsed aggregation.
 * It cannot read evidence, widen the union, or change original comparisons.
 * January closed months have no prior annual row and are deliberately absent.
 * Old fixtures without explicit per-source status or combined income fail closed.
 */
export function buildHqIncomeComparison(
  result: HqPortalFinanceResult,
  month: HqPortalFinanceMonth
): HqIncomeComparison | null {
  const asOf = instant(result.asOf);
  const from = instant(month.from);
  const to = instant(month.to);
  if (
    !result.months.includes(month) ||
    asOf === null ||
    from === null ||
    to === null ||
    from >= to ||
    to > asOf
  )
    return null;
  const bounds = monthBounds(from);
  if (
    !bounds ||
    Number(staffWorkLondonDate(new Date(from)).slice(0, 4)) !== result.year
  )
    return null;
  if (Number(staffWorkLondonDate(new Date(from)).slice(5, 7)) !== month.month)
    return null;
  let previous:
    | (HqPortalFinanceValues & { from: string; to: string | null })
    | undefined;
  let basis: HqIncomeComparison["basis"];
  if (month.period === "month_to_date") {
    if (to !== asOf || to >= bounds.to) return null;
    const matched = month.comparisons?.previousMonth;
    if (
      !matched ||
      matched.basis !== "matched_elapsed_time" ||
      matched.elapsedMilliseconds !== to - from
    )
      return null;
    previous = matched;
    basis = "matched_elapsed_time";
  } else if (month.period === "complete") {
    if (to !== bounds.to) return null;
    const candidates = result.months.filter(
      row => row.month === month.month - 1
    );
    if (candidates.length !== 1 || candidates[0].period !== "complete")
      return null;
    previous = candidates[0];
    basis = "full_calendar_months";
  } else return null;
  if (!previous.to) return null;
  const currentValues = sourceValues(month);
  const previousValues = sourceValues(previous);
  const change = {} as HqIncomeComparisonValues;
  const percentages = {} as HqIncomeComparisonValues;
  for (const key of keys) {
    const current = decimalUnits(currentValues[key]);
    const prior = decimalUnits(previousValues[key]);
    const delta = difference(current, prior);
    change[key] = delta === null ? null : fixed2(delta);
    percentages[key] = comparisonPercent(current, prior, delta);
  }
  const candidate: HqIncomeComparison = {
    basis,
    current: {
      from: month.from,
      toExclusive: month.to!,
      values: currentValues,
    },
    previous: {
      from: previous.from,
      toExclusive: previous.to,
      values: previousValues,
    },
    change,
    percent: percentages,
  };
  const parsed = hqIncomeComparisonSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/** Target analysis only: no pacing, forecast, income derivation or time basis.
 * Valid inputs normalize to two decimals; unavailable inputs stay independent.
 * Actual may be signed; target must be nonnegative. A zero target has no percent.
 * Decimal inputs are limited to 1024 characters to bound untrusted BigInt work.
 */
export function incomeTargetProgress(
  actual: string | null | undefined,
  target: string | null | undefined
): HqIncomeTargetProgress {
  const actualUnits = decimalUnits(actual);
  const parsedTarget = decimalUnits(target);
  const targetUnits =
    parsedTarget !== null && parsedTarget >= ZERO ? parsedTarget : null;
  const known = actualUnits !== null && targetUnits !== null;
  return {
    target: targetUnits === null ? null : fixed2(targetUnits),
    actual: actualUnits === null ? null : fixed2(actualUnits),
    remaining: known
      ? fixed2(targetUnits > actualUnits ? targetUnits - actualUnits : ZERO)
      : null,
    surplus: known
      ? fixed2(actualUnits > targetUnits ? actualUnits - targetUnits : ZERO)
      : null,
    achievedPercent:
      known && targetUnits > ZERO ? percent(actualUnits, targetUnits) : null,
  };
}
