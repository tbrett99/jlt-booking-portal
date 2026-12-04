import { z } from "zod";

export const HQ_TARGET_YEAR_MIN = 2000;
export const HQ_TARGET_YEAR_MAX = 2100;
export const HQ_TARGET_MAX_REVISION = 2_147_483_646;
export const HQ_TARGET_HISTORY_PAGE_SIZE = 25;
export const HQ_TARGET_METRICS = [
  "grossSales",
  "bookingCount",
  "grossProfit",
  "grossMarginPct",
  "averageBookingValue",
  "bookingAgents",
  "activeAgents",
  "jltIncome",
] as const;
export type HqTargetMetric = (typeof HQ_TARGET_METRICS)[number];
/** Agent counts are distinct period counts, not additive; neither rates nor ABV sum. */
export const HQ_TARGET_ADDITIVE_METRICS = [
  "grossSales",
  "bookingCount",
  "grossProfit",
  "jltIncome",
] as const;
export type HqTargetAdditiveMetric =
  (typeof HQ_TARGET_ADDITIVE_METRICS)[number];
export type HqTargetMoney = string;
export type HqTargetPercent = string;
export interface HqTargetValues {
  grossSales: HqTargetMoney | null;
  bookingCount: number | null;
  grossProfit: HqTargetMoney | null;
  grossMarginPct: HqTargetPercent | null;
  averageBookingValue: HqTargetMoney | null;
  bookingAgents: number | null;
  activeAgents: number | null;
  /** GBP: GoCardless excluding VAT + JLT retained 20% share. Income, not profit.
   * Omitted on save preserves the locked current period's value; null explicitly clears it. */
  jltIncome?: HqTargetMoney | null;
}
export interface HqTargetPlan {
  year: number;
  revision: number | null;
  annual: HqTargetValues;
  /** Exactly 12 slots, index 0 = January. No annual-to-month inference. */
  months: HqTargetValues[];
  updatedAt: string | null;
  updatedBy: number | null;
  monthlyStatus: HqTargetMonthlyStatus;
}
export interface HqTargetSaveInput {
  year: number;
  expectedRevision: number | null;
  annual: HqTargetValues;
  months: HqTargetValues[];
  reason: string;
  actorId: number;
}
export interface HqTargetAuditEntry {
  year: number;
  revision: number;
  annual: HqTargetValues;
  months: HqTargetValues[];
  reason: string;
  updatedAt: string;
  updatedBy: number;
}
export interface HqTargetHistoryPage {
  year: number;
  page: number;
  pageSize: 25;
  entries: HqTargetAuditEntry[];
  hasMore: boolean;
}
export interface HqTargetMonthlyMetricStatus {
  specifiedMonths: number;
  /** Null means there were no specified monthly values, not a zero plan. */
  total: string | number | null;
  reconciliation: "unset" | "no-annual" | "partial" | "balanced";
}
export type HqTargetMonthlyStatus = Record<
  HqTargetAdditiveMetric,
  HqTargetMonthlyMetricStatus
>;

const money = z.string().regex(/^(0|[1-9][0-9]{0,14})\.[0-9]{2}$/);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const percent = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,2})\.[0-9]{2}$/)
  .refine(
    v =>
      /^(0|[1-9][0-9]{0,2})\.[0-9]{2}$/.test(v) && pennies(v) <= BigInt(10000)
  );
export const hqTargetYearSchema = z
  .number()
  .int()
  .min(HQ_TARGET_YEAR_MIN)
  .max(HQ_TARGET_YEAR_MAX);
/** All seven legacy persisted keys remain required; only the additive income key is optional. */
export const hqTargetPersistedValuesSchema = z
  .object({
    grossSales: money.nullable(),
    bookingCount: count.nullable(),
    grossProfit: money.nullable(),
    grossMarginPct: percent.nullable(),
    averageBookingValue: money.nullable(),
    bookingAgents: count.nullable(),
    activeAgents: count.nullable(),
    jltIncome: money.nullable().optional(),
  })
  .strict()
  .refine(
    v =>
      !Object.prototype.hasOwnProperty.call(v, "jltIncome") ||
      v.jltIncome !== undefined
  );
/** Missing legacy input metrics mean unset, never zero. Income omission is preserved for locked merging. */
export const hqTargetValuesSchema = z
  .object({
    grossSales: money.nullable().default(null),
    bookingCount: count.nullable().default(null),
    grossProfit: money.nullable().default(null),
    grossMarginPct: percent.nullable().default(null),
    averageBookingValue: money.nullable().default(null),
    bookingAgents: count.nullable().default(null),
    activeAgents: count.nullable().default(null),
    jltIncome: money.nullable().optional(),
  })
  .strict()
  .refine(
    v =>
      !Object.prototype.hasOwnProperty.call(v, "jltIncome") ||
      v.jltIncome !== undefined
  );
const reason = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(v => !/[\u0000-\u001f\u007f]/.test(v));
export const hqTargetUtcTimestampSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine(v => {
    const at = Date.parse(v);
    return Number.isFinite(at) && new Date(at).toISOString() === v;
  });
export const hqTargetSaveSchema = z
  .object({
    year: hqTargetYearSchema,
    expectedRevision: z
      .number()
      .int()
      .min(1)
      .max(HQ_TARGET_MAX_REVISION)
      .nullable(),
    annual: hqTargetValuesSchema,
    months: z.array(hqTargetValuesSchema).length(12),
    reason,
    actorId: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  })
  .strict()
  .superRefine((input, ctx) => {
    // Zod may run this check after a regex issue; never parse invalid strings as BigInt.
    if (
      !hqTargetPersistedValuesSchema.safeParse(input.annual).success ||
      !z.array(hqTargetPersistedValuesSchema).length(12).safeParse(input.months)
        .success
    )
      return;
    reconcile(input.annual, input.months, metric => {
      ctx.addIssue({
        code: "custom",
        message: "Monthly additive targets must reconcile with annual targets",
        path: ["months", metric],
      });
    });
  });

export const HQ_TARGET_ERROR_CODES = [
  "INPUT_INVALID",
  "CONFIG_INVALID",
  "INVALID_PERSISTED_STATE",
  "REVISION_CONFLICT",
  "AUTH_DENIED",
  "STORE_UNAVAILABLE",
  "VERSION_EXHAUSTED",
] as const;
export type HqTargetsErrorCode = (typeof HQ_TARGET_ERROR_CODES)[number];
export class HqTargetsError extends Error {
  readonly code: HqTargetsErrorCode;
  constructor(code: HqTargetsErrorCode) {
    const safe = (HQ_TARGET_ERROR_CODES as readonly string[]).includes(code)
      ? code
      : "STORE_UNAVAILABLE";
    super(safe);
    this.name = "HqTargetsError";
    this.code = safe;
  }
}
export function validateHqTargetSave(value: unknown): HqTargetSaveInput {
  const result = hqTargetSaveSchema.safeParse(value);
  if (!result.success) throw new HqTargetsError("INPUT_INVALID");
  return result.data;
}
function pennies(value: string): bigint {
  return BigInt(value.replace(".", ""));
}
function decimal(value: bigint): string {
  const negative = value < BigInt(0);
  const v = negative ? -value : value;
  return `${negative ? "-" : ""}${v / BigInt(100)}.${String(v % BigInt(100)).padStart(2, "0")}`;
}
function reconcile(
  annual: HqTargetValues,
  months: HqTargetValues[],
  invalid: (metric: HqTargetAdditiveMetric) => void
): HqTargetMonthlyStatus {
  return Object.fromEntries(
    HQ_TARGET_ADDITIVE_METRICS.map(metric => {
      const specified = months
        .map(month => month[metric])
        .filter(v => v != null);
      const sum = specified.reduce<bigint>(
        (total, v) => total + (typeof v === "number" ? BigInt(v) : pennies(v)),
        BigInt(0)
      );
      const annualValue = annual[metric];
      const annualUnits =
        annualValue == null
          ? null
          : typeof annualValue === "number"
            ? BigInt(annualValue)
            : pennies(annualValue);
      if (
        annualUnits !== null &&
        (sum > annualUnits || (specified.length === 12 && sum !== annualUnits))
      )
        invalid(metric);
      // Never coerce a sum beyond the safe integer range into a rounded count.
      if (metric === "bookingCount" && sum > BigInt(Number.MAX_SAFE_INTEGER))
        invalid(metric);
      const status: HqTargetMonthlyMetricStatus = {
        specifiedMonths: specified.length,
        total:
          specified.length === 0
            ? null
            : metric === "bookingCount"
              ? Number(sum)
              : decimal(sum),
        reconciliation:
          specified.length === 0
            ? "unset"
            : annualUnits === null
              ? "no-annual"
              : specified.length < 12
                ? "partial"
                : "balanced",
      };
      return [metric, status];
    })
  ) as HqTargetMonthlyStatus;
}
export function hqTargetMonthlyStatus(
  annual: HqTargetValues,
  months: HqTargetValues[]
): HqTargetMonthlyStatus {
  const a = hqTargetPersistedValuesSchema.safeParse(annual);
  const m = z.array(hqTargetPersistedValuesSchema).length(12).safeParse(months);
  if (!a.success || !m.success) throw new HqTargetsError("INPUT_INVALID");
  return reconcile(a.data, m.data, () => {
    throw new HqTargetsError("INPUT_INVALID");
  });
}
export function emptyHqTargetValues(): HqTargetValues {
  return hqTargetValuesSchema.parse({});
}
export function emptyHqTargetPlan(year: number): HqTargetPlan {
  if (!hqTargetYearSchema.safeParse(year).success)
    throw new HqTargetsError("INPUT_INVALID");
  const annual = emptyHqTargetValues();
  const months = Array.from({ length: 12 }, emptyHqTargetValues);
  return {
    year,
    revision: null,
    annual,
    months,
    updatedAt: null,
    updatedBy: null,
    monthlyStatus: hqTargetMonthlyStatus(annual, months),
  };
}
/** This is a suggestion only. Calling it never writes or sets an active plan. */
export function suggestedHqTargets2027(): {
  label: string;
  requiresOwnerSave: true;
  approximateMetrics: HqTargetMetric[];
  activeAgentsDefinition: "quoted-or-booked";
  plan: HqTargetPlan;
} {
  const plan = emptyHqTargetPlan(2027);
  plan.annual = {
    grossSales: "37500000.00",
    bookingCount: 9869,
    grossProfit: "3375000.00",
    grossMarginPct: "9.00",
    averageBookingValue: "3800.00",
    bookingAgents: null,
    activeAgents: 350,
  };
  return {
    label: "Suggested 2027 brief — not saved targets; owner approval required",
    requiresOwnerSave: true,
    approximateMetrics: ["bookingCount"],
    activeAgentsDefinition: "quoted-or-booked",
    plan,
  };
}

/** Rational values express percentages in percent units: 9/1 means 9%, not 900%. */
export interface HqTargetRational {
  numerator: string;
  denominator: string;
}
export interface HqTargetVariance {
  delta: string | null;
  percent: HqTargetRational | null;
  percentagePoints: HqTargetRational | null;
}
const signedInteger = /^(0|-?[1-9][0-9]{0,39})$/;
function rational(n: bigint, d: bigint): HqTargetRational {
  if (d <= BigInt(0)) throw new HqTargetsError("INPUT_INVALID");
  let a = n < BigInt(0) ? -n : n,
    b = d;
  while (b) {
    const t = a % b;
    a = b;
    b = t;
  }
  const divisor = a || BigInt(1);
  return { numerator: String(n / divisor), denominator: String(d / divisor) };
}
function parseRational(value: HqTargetRational): [bigint, bigint] {
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).length !== 2 ||
    typeof value.numerator !== "string" ||
    typeof value.denominator !== "string" ||
    !signedInteger.test(value.numerator) ||
    !/^[1-9][0-9]{0,39}$/.test(value.denominator)
  )
    throw new HqTargetsError("INPUT_INVALID");
  return [BigInt(value.numerator), BigInt(value.denominator)];
}
/** Exact percent rate, e.g. profit minor units / sales minor units * 100. Zero divisor is unavailable. */
export function hqTargetRate(
  numerator: string,
  denominator: string
): HqTargetRational | null {
  if (
    !signedInteger.test(numerator) ||
    !/^(0|[1-9][0-9]{0,39})$/.test(denominator)
  )
    throw new HqTargetsError("INPUT_INVALID");
  return denominator === "0"
    ? null
    : rational(BigInt(numerator) * BigInt(100), BigInt(denominator));
}
/** No inference from annual values, missing actuals, or missing targets; zero-target percentages are null. */
export function hqTargetVariance(
  metric: HqTargetMetric,
  actual: string | number | HqTargetRational | null | undefined,
  target: string | number | null | undefined
): HqTargetVariance {
  if (!(HQ_TARGET_METRICS as readonly string[]).includes(metric))
    throw new HqTargetsError("INPUT_INVALID");
  const absent: HqTargetVariance = {
    delta: null,
    percent: null,
    percentagePoints: null,
  };
  if (actual == null || target == null) return absent;
  const check = hqTargetPersistedValuesSchema.safeParse({
    ...emptyHqTargetValues(),
    [metric]: target,
  });
  if (!check.success) throw new HqTargetsError("INPUT_INVALID");
  const isCount =
    metric === "bookingCount" ||
    metric === "bookingAgents" ||
    metric === "activeAgents";
  const targetUnits =
    typeof target === "number" ? BigInt(target) : pennies(target);
  if (metric === "grossMarginPct") {
    let n: bigint, d: bigint;
    if (typeof actual === "object") [n, d] = parseRational(actual);
    else {
      if (
        typeof actual !== "string" ||
        !/^-?(0|[1-9][0-9]{0,14})\.[0-9]{2}$/.test(actual)
      )
        throw new HqTargetsError("INPUT_INVALID");
      n = pennies(actual);
      d = BigInt(100);
    }
    return {
      delta: null,
      percent: null,
      percentagePoints: rational(
        n * BigInt(100) - targetUnits * d,
        d * BigInt(100)
      ),
    };
  }
  let actualUnits: bigint;
  if (isCount) {
    if (typeof actual !== "number" || !Number.isSafeInteger(actual))
      throw new HqTargetsError("INPUT_INVALID");
    actualUnits = BigInt(actual);
  } else {
    if (
      typeof actual !== "string" ||
      !/^-?(0|[1-9][0-9]{0,14})\.[0-9]{2}$/.test(actual)
    )
      throw new HqTargetsError("INPUT_INVALID");
    actualUnits = pennies(actual);
  }
  const diff = actualUnits - targetUnits;
  return {
    delta: isCount ? String(diff) : decimal(diff),
    percent:
      targetUnits === BigInt(0)
        ? null
        : rational(diff * BigInt(100), targetUnits),
    percentagePoints: null,
  };
}
/** Display-only rounding, half away from zero; exact rational values remain available to callers. */
export function formatHqTargetRational(
  value: HqTargetRational,
  places = 2
): string {
  if (!Number.isInteger(places) || places < 0 || places > 6)
    throw new HqTargetsError("INPUT_INVALID");
  const [n, d] = parseRational(value),
    scale = BigInt("1" + "0".repeat(places));
  const abs = n < BigInt(0) ? -n : n;
  const rounded = (abs * scale * BigInt(2) + d) / (BigInt(2) * d);
  const sign = n < BigInt(0) && rounded !== BigInt(0) ? "-" : "";
  return places === 0
    ? `${sign}${rounded}`
    : `${sign}${rounded / scale}.${String(rounded % scale).padStart(places, "0")}`;
}
