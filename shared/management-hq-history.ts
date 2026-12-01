import { z } from "zod";
import type { HqMoneyCoverage, HqReportTotals } from "./management-hq-report";

export const HQ_HISTORY_YEAR = 2026 as const;
export const HQ_HISTORY_MAX_REVISION = 2_147_483_646;
export const HQ_HISTORY_PAGE_SIZE = 25 as const;
export const HQ_HISTORY_MAX_RECORD_BYTES = 64 * 1024;
export const HQ_HISTORY_METRICS = [
  "grossSales",
  "bookingCount",
  "grossProfit",
] as const;
export type HqHistoryMetric = (typeof HQ_HISTORY_METRICS)[number];
/** These mean the current company reporting-date populations, not cash or retained income. */
export const HQ_HISTORY_DEFINITIONS = {
  grossSales: "active-gbp-gross-sales-v1",
  bookingCount: "active-bookings-excluding-cancellations-v1",
  grossProfit: "confirmed-source-eligible-booking-gross-profit-v1",
} as const;
export const HQ_HISTORY_DEFINITION_LABELS = {
  grossSales:
    "Active eligible GBP gross sales, excluding cancelled bookings and source financial exclusions",
  bookingCount:
    "Active bookings, excluding cancellations (including registered pending)",
  grossProfit:
    "Confirmed source-eligible booking gross profit, not retained income or business profit",
} as const;
export const hqHistoryYearSchema = z.literal(2026);
const revisionSchema = z.number().int().min(1).max(HQ_HISTORY_MAX_REVISION);
const actorSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const countSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const moneySchema = z.string().regex(/^(0|[1-9][0-9]{0,14})\.[0-9]{2}$/);
const signedMoneySchema = z
  .string()
  .regex(/^-?(0|[1-9][0-9]{0,14})\.[0-9]{2}$/)
  .refine(v => v !== "-0.00");
const plainText = (max: number) =>
  z
    .string()
    .max(max)
    .refine(
      v => !/[\u0000-\u001f\u007f<>]/.test(v),
      "Use bounded plain text without control characters or markup"
    );
export const hqHistoryReasonSchema = plainText(500).refine(
  v => v.trim().length > 0,
  "A save reason is required"
);
export const hqHistoryUtcTimestampSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine(
    v =>
      Number.isFinite(Date.parse(v)) &&
      new Date(Date.parse(v)).toISOString() === v
  );
const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    v =>
      Number.isFinite(Date.parse(v + "T00:00:00.000Z")) &&
      new Date(v + "T00:00:00.000Z").toISOString().slice(0, 10) === v
  );
const commonCell = {
  status: z.enum(["missing", "provisional", "user_confirmed", "withdrawn"]),
  coverage: z.enum(["full_month", "partial_month", "unknown", "missing"]),
  coveredFrom: dateSchema.nullable(),
  coveredToExclusive: dateSchema.nullable(),
  source: z.literal("manual_legacy"),
  sourceReference: plainText(200),
  note: plainText(500),
};
const metadata = {
  changedRevision: revisionSchema.nullable(),
  updatedAt: hqHistoryUtcTimestampSchema.nullable(),
  updatedBy: actorSchema.nullable(),
};
function cellSchema<M extends HqHistoryMetric>(metric: M, persisted: boolean) {
  return z
    .object({
      ...commonCell,
      value: (metric === "bookingCount"
        ? countSchema
        : metric === "grossProfit"
          ? signedMoneySchema
          : moneySchema
      ).nullable(),
      definitionVersion: z.union([
        z.literal(HQ_HISTORY_DEFINITIONS[metric]),
        z.literal("basis_unknown"),
      ]),
      ...(persisted ? metadata : {}),
    })
    .strict()
    .superRefine((cell, ctx) => {
      const absent = cell.status === "missing" || cell.status === "withdrawn";
      if (
        absent
          ? cell.value !== null || cell.coverage !== "missing"
          : cell.value === null || cell.coverage === "missing"
      )
        ctx.addIssue({
          code: "custom",
          message:
            "Missing/withdrawn cells must be null with missing coverage; entered cells need a value and coverage",
        });
      if (cell.value !== null && !cell.sourceReference.trim())
        ctx.addIssue({
          code: "custom",
          message: "Entered values require a source reference",
          path: ["sourceReference"],
        });
      if (
        (cell.coveredFrom === null) !== (cell.coveredToExclusive === null) ||
        ((cell.coverage === "unknown" || cell.coverage === "missing") &&
          cell.coveredFrom !== null)
      )
        ctx.addIssue({
          code: "custom",
          message:
            "Supply both coverage dates only for known full/partial coverage",
        });
    });
}
const monthSchema = (persisted: boolean) =>
  z
    .object({
      month: z.number().int().min(1).max(12),
      grossSales: cellSchema("grossSales", persisted),
      bookingCount: cellSchema("bookingCount", persisted),
      grossProfit: cellSchema("grossProfit", persisted),
    })
    .strict();
export function hqHistoryMonthBounds(month: number): {
  from: string;
  toExclusive: string;
} {
  if (!Number.isInteger(month) || month < 1 || month > 12)
    throw new HqHistoryError("INPUT_INVALID");
  return {
    from: `2026-${String(month).padStart(2, "0")}-01`,
    toExclusive:
      month === 12
        ? "2027-01-01"
        : `2026-${String(month + 1).padStart(2, "0")}-01`,
  };
}
const monthsSchema = (persisted: boolean) =>
  z
    .array(monthSchema(persisted))
    .length(12)
    .superRefine((months, ctx) => {
      months.forEach((month, index) => {
        if (month.month !== index + 1)
          ctx.addIssue({
            code: "custom",
            message: "Exactly January through December in order are required",
            path: [index, "month"],
          });
        if (
          !Number.isInteger(month.month) ||
          month.month < 1 ||
          month.month > 12
        )
          return;
        const bounds = hqHistoryMonthBounds(month.month);
        for (const metric of HQ_HISTORY_METRICS) {
          const cell = month[metric];
          if (
            cell.coveredFrom !== null &&
            cell.coveredToExclusive !== null &&
            (cell.coveredFrom < bounds.from ||
              cell.coveredToExclusive > bounds.toExclusive ||
              cell.coveredFrom >= cell.coveredToExclusive ||
              (cell.coverage === "full_month" &&
                (cell.coveredFrom !== bounds.from ||
                  cell.coveredToExclusive !== bounds.toExclusive)))
          )
            ctx.addIssue({
              code: "custom",
              message:
                "Coverage dates must describe this month and match full-month coverage",
              path: [index, metric],
            });
        }
      });
    });
export const hqHistoryEditableMonthsSchema = monthsSchema(false);
export const hqHistoryPersistedMonthsSchema = monthsSchema(true);
/** Public RPC schema: no actor, timestamp, per-cell provenance, arbitrary namespace or scope accepted. */
export const hqHistoryClientSaveSchema = z
  .object({
    year: hqHistoryYearSchema,
    expectedRevision: revisionSchema.nullable(),
    months: hqHistoryEditableMonthsSchema,
    reason: hqHistoryReasonSchema,
  })
  .strict();
export const hqHistorySaveSchema = hqHistoryClientSaveSchema.extend({
  actorId: actorSchema,
});
export type HqHistoricalBaselineSave = z.infer<
  typeof hqHistoryClientSaveSchema
>;
export type HqHistorySaveInput = z.infer<typeof hqHistorySaveSchema>;
export type HqHistoryEditableMonth = HqHistoricalBaselineSave["months"][number];
// Explicit value types make metric-specific null/count/money constraints available to callers too.
type CommonCell = z.infer<ReturnType<typeof cellSchema>>;
export type HqHistoryCell<M extends HqHistoryMetric = HqHistoryMetric> = Omit<
  CommonCell,
  "value" | "definitionVersion" | keyof typeof metadata
> & {
  value: (M extends "bookingCount" ? number : string) | null;
  definitionVersion: (typeof HQ_HISTORY_DEFINITIONS)[M] | "basis_unknown";
  changedRevision: number | null;
  updatedAt: string | null;
  updatedBy: number | null;
};
export type HqHistoryMonth = { month: number } & {
  [M in HqHistoryMetric]: HqHistoryCell<M>;
};
const rootShape = {
  year: hqHistoryYearSchema,
  scope: z.literal("company"),
  currency: z.literal("GBP"),
  revision: revisionSchema.nullable(),
  months: hqHistoryPersistedMonthsSchema,
  reason: hqHistoryReasonSchema.nullable(),
  updatedAt: hqHistoryUtcTimestampSchema.nullable(),
  updatedBy: actorSchema.nullable(),
};
export interface HqHistoricalBaseline {
  year: 2026;
  scope: "company";
  currency: "GBP";
  revision: number | null;
  months: HqHistoryMonth[];
  reason: string | null;
  updatedAt: string | null;
  updatedBy: number | null;
}
export interface HqHistoryAuditEntry extends HqHistoricalBaseline {
  revision: number;
  reason: string;
  updatedAt: string;
  updatedBy: number;
}
export interface HqHistoryPage {
  year: 2026;
  page: number;
  pageSize: 25;
  entries: HqHistoryAuditEntry[];
  hasMore: boolean;
}
function provenance(
  value: z.infer<z.ZodObject<typeof rootShape>>,
  ctx: z.RefinementCtx
) {
  if (
    (value.revision === null) !== (value.updatedAt === null) ||
    (value.revision === null) !== (value.updatedBy === null) ||
    (value.revision === null) !== (value.reason === null)
  )
    ctx.addIssue({ code: "custom", message: "Root provenance is incomplete" });
  for (const month of value.months)
    for (const metric of HQ_HISTORY_METRICS) {
      const cell = month[metric] as unknown as HqHistoryCell;
      const untouched =
        cell.status === "missing" &&
        cell.coverage === "missing" &&
        cell.value === null &&
        cell.definitionVersion === "basis_unknown" &&
        cell.sourceReference === "" &&
        cell.note === "" &&
        cell.coveredFrom === null &&
        cell.coveredToExclusive === null;
      if (
        cell.changedRevision === null
          ? !untouched || cell.updatedAt !== null || cell.updatedBy !== null
          : value.revision === null ||
            cell.changedRevision! > value.revision ||
            cell.updatedAt == null ||
            cell.updatedBy == null ||
            value.updatedAt == null ||
            cell.updatedAt > value.updatedAt ||
            (cell.changedRevision === value.revision &&
              (cell.updatedAt !== value.updatedAt ||
                cell.updatedBy !== value.updatedBy))
      )
        ctx.addIssue({
          code: "custom",
          message: "Invalid per-cell provenance",
          path: ["months", month.month - 1, metric],
        });
    }
}
export const hqHistoricalBaselineSchema = z
  .object(rootShape)
  .strict()
  .superRefine(provenance);
export const hqHistorySnapshotSchema = z
  .object({
    ...rootShape,
    format: z.literal("hq-history-v1"),
    kind: z.enum(["current", "audit"]),
    revision: revisionSchema,
    reason: hqHistoryReasonSchema,
    updatedAt: hqHistoryUtcTimestampSchema,
    updatedBy: actorSchema,
  })
  .strict()
  .superRefine(provenance);
export const HQ_HISTORY_ERROR_CODES = [
  "INPUT_INVALID",
  "CONFIG_INVALID",
  "INVALID_PERSISTED_STATE",
  "REVISION_CONFLICT",
  "AUTH_DENIED",
  "STORE_UNAVAILABLE",
  "VERSION_EXHAUSTED",
] as const;
export class HqHistoryError extends Error {
  readonly code: (typeof HQ_HISTORY_ERROR_CODES)[number];
  constructor(code: (typeof HQ_HISTORY_ERROR_CODES)[number]) {
    const safe = (HQ_HISTORY_ERROR_CODES as readonly string[]).includes(code)
      ? code
      : "STORE_UNAVAILABLE";
    super(safe);
    this.name = "HqHistoryError";
    this.code = safe;
  }
}
export function validateHqHistorySave(value: unknown): HqHistorySaveInput {
  const parsed = hqHistorySaveSchema.safeParse(value);
  if (
    !parsed.success ||
    new TextEncoder().encode(JSON.stringify(parsed.data)).length >
      HQ_HISTORY_MAX_RECORD_BYTES
  )
    throw new HqHistoryError("INPUT_INVALID");
  return parsed.data;
}
export function emptyHqHistoricalBaseline(): HqHistoricalBaseline {
  const cell = () => ({
    value: null,
    status: "missing" as const,
    coverage: "missing" as const,
    coveredFrom: null,
    coveredToExclusive: null,
    definitionVersion: "basis_unknown" as const,
    source: "manual_legacy" as const,
    sourceReference: "",
    note: "",
    changedRevision: null,
    updatedAt: null,
    updatedBy: null,
  });
  return {
    year: 2026,
    scope: "company",
    currency: "GBP",
    revision: null,
    months: Array.from({ length: 12 }, (_, index) => ({
      month: index + 1,
      grossSales: cell(),
      bookingCount: cell(),
      grossProfit: cell(),
    })),
    reason: null,
    updatedAt: null,
    updatedBy: null,
  };
}
/** Strips server-owned provenance for a new draft; never accepts those fields from the client. */
export function editableHqHistoryMonths(
  months: HqHistoryMonth[]
): HqHistoricalBaselineSave["months"] {
  return months.map(month => ({
    month: month.month,
    ...Object.fromEntries(
      HQ_HISTORY_METRICS.map(metric => {
        const {
          changedRevision: _revision,
          updatedAt: _at,
          updatedBy: _by,
          ...cell
        } = month[metric];
        return [metric, cell];
      })
    ),
  })) as HqHistoricalBaselineSave["months"];
}
function units(value: string | number): bigint {
  return typeof value === "number"
    ? BigInt(value)
    : BigInt(value.replace(".", ""));
}
function decimal(value: bigint): string {
  const negative = value < BigInt(0),
    abs = negative ? -value : value;
  return `${negative ? "-" : ""}${abs / BigInt(100)}.${String(abs % BigInt(100)).padStart(2, "0")}`;
}
export function hqHistoryCellComparable(
  metric: HqHistoryMetric,
  cell: Pick<
    HqHistoryCell,
    "status" | "value" | "coverage" | "definitionVersion"
  >
): boolean {
  return (
    cell.value !== null &&
    cell.status === "user_confirmed" &&
    cell.coverage === "full_month" &&
    cell.definitionVersion === HQ_HISTORY_DEFINITIONS[metric]
  );
}
/** All entered values sum only within the manual namespace. Partial/provisional values stay labelled subtotals. Counts are exact decimal integers to avoid aggregate overflow. */
export function hqHistorySubtotals(baseline: HqHistoricalBaseline): Record<
  HqHistoryMetric,
  {
    total: string | null;
    enteredMonths: number;
    comparableMonths: number;
    fullYearAttested: boolean;
  }
> {
  if (!hqHistoricalBaselineSchema.safeParse(baseline).success)
    throw new HqHistoryError("INPUT_INVALID");
  return Object.fromEntries(
    HQ_HISTORY_METRICS.map(metric => {
      const entered = baseline.months
        .map(m => m[metric])
        .filter(c => c.value !== null);
      const comparableMonths = baseline.months.filter(m =>
        hqHistoryCellComparable(metric, m[metric])
      ).length;
      const sum = entered.reduce((n, c) => n + units(c.value!), BigInt(0));
      return [
        metric,
        {
          total:
            entered.length === 0
              ? null
              : metric === "bookingCount"
                ? String(sum)
                : decimal(sum),
          enteredMonths: entered.length,
          comparableMonths,
          fullYearAttested: comparableMonths === 12,
        },
      ];
    })
  ) as ReturnType<typeof hqHistorySubtotals>;
}

/** Caller must supply source-derived gates from a fresh protected publication, not infer them from a manual value. */
export interface HqHistoryActualMonth {
  year: number;
  month: number;
  scope: "company";
  currency: "GBP";
  calendarState: "completed" | "open" | "not_started";
  source: {
    status: "available" | "unavailable";
    publishedVersion: number | null;
    generationId: number | null;
    observedThroughPeriodEnd: boolean;
    stale: boolean;
  };
  totals: Pick<
    HqReportTotals,
    "bookingCount" | "grossSales" | "grossProfit"
  > | null;
  definitionVersions: Record<HqHistoryMetric, string>;
  scopeCompatible: Record<HqHistoryMetric, boolean>;
}
export interface HqHistoryManualComparison {
  baselineSource: "manual_legacy";
  baselineRevision: number | null;
  baselineYear: 2026;
  currentYear: number;
  month: number;
  source: HqHistoryActualMonth["source"];
  metrics: Record<
    HqHistoryMetric,
    {
      current: string | number | null;
      baseline: string | number | null;
      sourceReference: string;
      definitionVersion: string;
      delta: string | null;
      percent: { numerator: string; denominator: string } | null;
      reasons: string[];
    }
  >;
  warnings: string[];
}
function completeMoney(coverage: HqMoneyCoverage): boolean {
  return (
    coverage.knownSum !== null &&
    coverage.coveredCount === coverage.eligibleCount &&
    coverage.missingCount === 0 &&
    coverage.estimatedCount === 0 &&
    [
      coverage.coveredCount,
      coverage.eligibleCount,
      coverage.missingCount,
      coverage.estimatedCount,
    ].every(n => Number.isSafeInteger(n) && n >= 0)
  );
}
/** Explicit selection only. Never fallback from Orbit, add overlapping sources, or create weekly/booking facts. */
export function compareHq2027ToManual2026(input: {
  baselineSelection: "manual_legacy";
  actual: HqHistoryActualMonth;
  baseline: HqHistoricalBaseline;
}): HqHistoryManualComparison {
  if (
    input.baselineSelection !== "manual_legacy" ||
    !hqHistoricalBaselineSchema.safeParse(input.baseline).success
  )
    throw new HqHistoryError("INPUT_INVALID");
  const { actual, baseline } = input;
  if (
    actual.year !== 2027 ||
    !Number.isInteger(actual.month) ||
    actual.month < 1 ||
    actual.month > 12 ||
    actual.scope !== "company" ||
    actual.currency !== "GBP"
  )
    throw new HqHistoryError("INPUT_INVALID");
  const sourceAvailable =
    actual.source.status === "available" &&
    Number.isSafeInteger(actual.source.publishedVersion) &&
    actual.source.publishedVersion! > 0 &&
    Number.isSafeInteger(actual.source.generationId) &&
    actual.source.generationId! > 0;
  const metrics = Object.fromEntries(
    HQ_HISTORY_METRICS.map(metric => {
      const cell = baseline.months[actual.month - 1][metric];
      const current =
        sourceAvailable && actual.totals
          ? metric === "bookingCount"
            ? actual.totals.bookingCount
            : actual.totals[metric].knownSum
          : null;
      const reasons: string[] = [];
      if (!sourceAvailable || !actual.totals)
        reasons.push("source_unavailable");
      if (actual.calendarState !== "completed")
        reasons.push("current_month_not_completed");
      if (!actual.source.observedThroughPeriodEnd)
        reasons.push("source_does_not_reach_period_end");
      if (baseline.revision === null) reasons.push("manual_baseline_not_saved");
      if (cell.value === null) reasons.push("manual_value_missing");
      if (cell.status !== "user_confirmed")
        reasons.push("manual_value_not_user_confirmed");
      if (cell.coverage !== "full_month") reasons.push("manual_month_not_full");
      if (
        cell.definitionVersion !== HQ_HISTORY_DEFINITIONS[metric] ||
        actual.definitionVersions[metric] !== HQ_HISTORY_DEFINITIONS[metric] ||
        actual.scopeCompatible[metric] !== true
      )
        reasons.push("basis_or_scope_not_compatible");
      if (
        metric !== "bookingCount" &&
        actual.totals &&
        !completeMoney(actual.totals[metric])
      )
        reasons.push("source_metric_coverage_incomplete");
      if (
        current === null ||
        !(
          metric === "bookingCount"
            ? countSchema
            : metric === "grossProfit"
              ? signedMoneySchema
              : moneySchema
        ).safeParse(current).success
      )
        reasons.push("source_value_unavailable");
      let delta: string | null = null,
        percent: { numerator: string; denominator: string } | null = null;
      if (reasons.length === 0 && current !== null && cell.value !== null) {
        const prior = units(cell.value),
          diff = units(current) - prior;
        delta = metric === "bookingCount" ? String(diff) : decimal(diff);
        if (prior > BigInt(0))
          percent = {
            numerator: String(diff * BigInt(100)),
            denominator: String(prior),
          };
        else
          reasons.push(
            prior === BigInt(0)
              ? "no_percentage_for_zero_baseline"
              : "no_percentage_for_negative_baseline"
          );
      }
      return [
        metric,
        {
          current,
          baseline: cell.value,
          sourceReference: cell.sourceReference,
          definitionVersion: cell.definitionVersion,
          delta,
          percent,
          reasons,
        },
      ];
    })
  ) as HqHistoryManualComparison["metrics"];
  return {
    baselineSource: "manual_legacy",
    baselineRevision: baseline.revision,
    baselineYear: 2026,
    currentYear: actual.year,
    month: actual.month,
    source: { ...actual.source },
    metrics,
    warnings: [
      "Attested baseline comparison, not proof of business growth or complete source history.",
      "User confirmed means manually attested, not Orbit verified or independently audited.",
      "Manual monthly amounts remain separate from Orbit and targets; they cannot establish weekly or individual facts.",
      ...(actual.source.stale
        ? [
            "The Orbit publication is stale; values describe its dated imported reporting-date cohort.",
          ]
        : []),
    ],
  };
}
