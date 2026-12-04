import { z } from "zod";

export const HQ_COST_CATEGORIES = [
  { key: "staff", label: "Staff & contractors" },
  { key: "premises", label: "Premises" },
  { key: "software", label: "Software & systems" },
  { key: "marketing", label: "Marketing" },
  { key: "other", label: "Other costs" },
] as const;
export type HqCostCategory = (typeof HQ_COST_CATEGORIES)[number]["key"];
export type HqCostAmounts = Record<HqCostCategory, string | null>;
export interface HqCostMonth {
  /** Manually entered GBP, net of recoverable VAT; null is unknown, not zero. */
  actual: HqCostAmounts;
  /** Full-month budget, independent of actual costs entered to date. */
  budget: HqCostAmounts;
  actualComplete: boolean;
  budgetComplete: boolean;
}
export interface HqCostPlan {
  year: number;
  revision: number | null;
  /** Exactly 12 independent slots, index 0 = January. */
  months: HqCostMonth[];
  updatedAt: string | null;
  updatedBy: number | null;
}
export interface HqCostAuditEntry {
  year: number;
  revision: number;
  months: HqCostMonth[];
  /** The one-based month replaced by this revision. */
  month: number;
  reason: string;
  updatedAt: string;
  updatedBy: number;
}
export interface HqCostHistoryPage {
  year: number;
  page: number;
  pageSize: 25;
  entries: HqCostAuditEntry[];
  hasMore: boolean;
}
export const HQ_COSTS_NAMESPACE = "hq-costs-v1" as const;
export const HQ_COSTS_MAX_RECORD_BYTES = 64 * 1024;
export const HQ_COST_MAX_REVISION = 2_147_483_646;
export const HQ_COST_HISTORY_PAGE_SIZE = 25;
export const HQ_COST_YEAR_MIN = 2000;
export const HQ_COST_YEAR_MAX = 2100;
export const hqCostYearSchema = z
  .number()
  .int()
  .min(HQ_COST_YEAR_MIN)
  .max(HQ_COST_YEAR_MAX);
export const hqCostRevisionSchema = z
  .number()
  .int()
  .min(1)
  .max(HQ_COST_MAX_REVISION);
export const hqCostActorIdSchema = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER);
export const hqCostUtcTimestampSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine(value => {
    const at = Date.parse(value);
    return Number.isFinite(at) && new Date(at).toISOString() === value;
  });
/** No coercion, whitespace, leading zeroes, signs, exponent, separators or rounding. */
export const hqCostMoneySchema = z
  .string()
  .max(15)
  .regex(/^(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$(?![\s\S])/)
  .transform(value => {
    const [whole, fraction = ""] = value.split(".");
    return `${whole}.${fraction.padEnd(2, "0")}`;
  });
const persistedMoney = z
  .string()
  .max(15)
  .regex(/^(0|[1-9][0-9]{0,11})\.[0-9]{2}$(?![\s\S])/);
function amountsSchema(money: z.ZodType<string>) {
  return z
    .object({
      staff: money.nullable(),
      premises: money.nullable(),
      software: money.nullable(),
      marketing: money.nullable(),
      other: money.nullable(),
    })
    .strict();
}
function monthSchema(money: z.ZodType<string>) {
  return z
    .object({
      actual: amountsSchema(money),
      budget: amountsSchema(money),
      actualComplete: z.boolean(),
      budgetComplete: z.boolean(),
    })
    .strict()
    .superRefine((value, ctx) => {
      for (const side of ["actual", "budget"] as const) {
        if (
          value[`${side}Complete`] &&
          HQ_COST_CATEGORIES.some(({ key }) => value[side][key] === null)
        ) {
          ctx.addIssue({
            code: "custom",
            path: [`${side}Complete`],
            message: "Complete requires all five categories to be known",
          });
        }
      }
    });
}
/** All fields are required. Explicit null clears; a blank string never means zero or unknown. */
export const hqCostMonthSchema = monthSchema(hqCostMoneySchema);
/** Storage/DTO validation never repairs or normalizes malformed persisted state. */
export const hqCostPersistedMonthSchema = monthSchema(persistedMoney);
export const hqCostPlanSchema = z
  .object({
    year: hqCostYearSchema,
    revision: hqCostRevisionSchema.nullable(),
    months: z.array(hqCostPersistedMonthSchema).length(12),
    updatedAt: hqCostUtcTimestampSchema.nullable(),
    updatedBy: hqCostActorIdSchema.nullable(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.revision === null
        ? value.updatedAt !== null ||
          value.updatedBy !== null ||
          value.months.some(
            month =>
              month.actualComplete ||
              month.budgetComplete ||
              HQ_COST_CATEGORIES.some(
                ({ key }) =>
                  month.actual[key] !== null || month.budget[key] !== null
              )
          )
        : value.updatedAt === null || value.updatedBy === null
    ) {
      ctx.addIssue({ code: "custom", message: "Invalid cost plan provenance" });
    }
  });
const reason = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(value => !/[\u0000-\u001f\u007f]/.test(value));
/** Namespace, actor and database provenance cannot be supplied by a client. */
export const hqCostClientSaveSchema = z
  .object({
    year: hqCostYearSchema,
    month: z.number().int().min(1).max(12),
    expectedRevision: hqCostRevisionSchema.nullable(),
    values: hqCostMonthSchema,
    reason,
  })
  .strict();
export const hqCostStoreSaveSchema = hqCostClientSaveSchema
  .extend({ actorId: hqCostActorIdSchema })
  .strict();
export type HqCostClientSave = z.infer<typeof hqCostClientSaveSchema>;
export type HqCostStoreSave = HqCostClientSave & { actorId: number };
export const HQ_COST_ERROR_CODES = [
  "AUTH_DENIED",
  "REVISION_CONFLICT",
  "INPUT_INVALID",
  "INVALID_PERSISTED_STATE",
  "STORE_UNAVAILABLE",
  "CONFIG_INVALID",
] as const;
export type HqCostsErrorCode = (typeof HQ_COST_ERROR_CODES)[number];
export class HqCostsError extends Error {
  readonly code: HqCostsErrorCode;
  constructor(code: HqCostsErrorCode) {
    const safe = (HQ_COST_ERROR_CODES as readonly string[]).includes(code)
      ? code
      : "STORE_UNAVAILABLE";
    super(safe);
    this.name = "HqCostsError";
    this.code = safe;
  }
}
/** Parse an owned deep copy synchronously, before any asynchronous authority check. */
export function validateHqCostSave(value: unknown): HqCostStoreSave {
  const parsed = hqCostStoreSaveSchema.safeParse(value);
  if (!parsed.success) throw new HqCostsError("INPUT_INVALID");
  return parsed.data;
}
export function emptyHqCostMonth(): HqCostMonth {
  const amounts = (): HqCostAmounts => ({
    staff: null,
    premises: null,
    software: null,
    marketing: null,
    other: null,
  });
  return {
    actual: amounts(),
    budget: amounts(),
    actualComplete: false,
    budgetComplete: false,
  };
}
export function emptyHqCostPlan(year: number): HqCostPlan {
  if (!hqCostYearSchema.safeParse(year).success)
    throw new HqCostsError("INPUT_INVALID");
  return {
    year,
    revision: null,
    months: Array.from({ length: 12 }, emptyHqCostMonth),
    updatedAt: null,
    updatedBy: null,
  };
}
function pennies(value: string): bigint {
  return BigInt(value.replace(".", ""));
}
function fixed2(value: bigint): string {
  const negative = value < BigInt(0);
  const magnitude = negative ? -value : value;
  return `${negative ? "-" : ""}${magnitude / BigInt(100)}.${String(magnitude % BigInt(100)).padStart(2, "0")}`;
}
/** Entered subtotals are not a claim that all costs are known, even if all five fields are present. */
export function costMonthTotals(values: HqCostMonth): {
  actual: string | null;
  budget: string | null;
  enteredActual: string | null;
  enteredBudget: string | null;
} {
  const parsed = hqCostMonthSchema.safeParse(values);
  if (!parsed.success) throw new HqCostsError("INPUT_INVALID");
  const value = parsed.data;
  const subtotal = (side: "actual" | "budget") => {
    const known = HQ_COST_CATEGORIES.map(({ key }) => value[side][key]).filter(
      (amount): amount is string => amount !== null
    );
    return known.length === 0
      ? null
      : fixed2(
          known.reduce((total, amount) => total + pennies(amount), BigInt(0))
        );
  };
  const enteredActual = subtotal("actual"),
    enteredBudget = subtotal("budget");
  return {
    actual: value.actualComplete ? enteredActual : null,
    budget: value.budgetComplete ? enteredBudget : null,
    enteredActual,
    enteredBudget,
  };
}
/** Display only as 'Income less entered costs', never accounting profit or bank cash.
 * Consume the provided income without deriving income, VAT or commissions. Signed income
 * is supported. Aggregate strings have a bounded 40-digit whole part, not the per-cell cap. */
export function incomeLessEnteredCosts(
  income: string | null,
  costs: string | null
): string | null {
  const signed = /^-?(0|[1-9][0-9]{0,39})\.[0-9]{2}$(?![\s\S])/;
  const unsigned = /^(0|[1-9][0-9]{0,39})\.[0-9]{2}$(?![\s\S])/;
  if (
    (income !== null &&
      (typeof income !== "string" ||
        income.length > 44 ||
        !signed.test(income) ||
        income === "-0.00")) ||
    (costs !== null &&
      (typeof costs !== "string" || costs.length > 43 || !unsigned.test(costs)))
  ) {
    throw new HqCostsError("INPUT_INVALID");
  }
  return income === null || costs === null
    ? null
    : fixed2(pennies(income) - pennies(costs));
}
