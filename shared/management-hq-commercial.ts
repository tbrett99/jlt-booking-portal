import { z } from "zod";
import type { HqBusinessOverview } from "./management-hq-business-overview";
import type { HqMoneyCoverage, HqReportTotals } from "./management-hq-report";
import { formatHqTargetRational } from "./management-hq-targets";
import { staffWorkLondonMidnight } from "./staff-workload-periods";

export interface HqCommercialSource {
  publishedVersion: number;
  generationId: number;
  observedFrom: string;
  observedTo: string;
  publishedAt: string;
  sourceAgeSeconds: number;
  stale: boolean;
  updateState: "idle" | "updating" | "attention";
  historyCoverage: "unknown";
}
export type HqCommercialTotals = Pick<
  HqReportTotals,
  | "bookingCount"
  | "grossSales"
  | "grossProfit"
  | "baselineJltRetainedCommission"
  | "completeJltRetainedCommission"
  | "settledJltIncome"
>;
export interface HqCommercialPeriod {
  month: number;
  calendar: "closed" | "open" | "future";
  totals: HqCommercialTotals;
  averageBookingValue: string | null;
  averageReason: string | null;
  completeSalesPopulation: boolean;
}
export interface HqCommercialComparison {
  status: "cohort_change" | "not_comparable";
  reason: string | null;
  previousMonth: number | null;
  grossSalesDelta: string | null;
  bookingCountDelta: number | null;
  grossProfitDelta: string | null;
  averageBookingValueDelta: string | null;
}
export type HqCommercialView =
  | {
      status: "unavailable";
      reason: string;
      year: number;
      month: number;
      source: null;
      selected: null;
      monthly: [];
      comparison: null;
    }
  | {
      status: "available";
      reason: null;
      year: number;
      month: number;
      source: HqCommercialSource;
      selected: HqCommercialPeriod;
      monthly: HqCommercialPeriod[];
      comparison: HqCommercialComparison;
    };
export interface HqCommercialOwnerRow {
  userId: number;
  name: string;
  attribution: "provisional_current_owner";
  bookingCount: number;
  grossSales: HqMoneyCoverage;
  grossProfit: HqMoneyCoverage;
  averageBookingValue: string | null;
}
export interface HqCommercialSupplierRow {
  key: string;
  name: string;
  listedOnActiveBookings: number;
  identity: "source_id" | "name_only" | "unknown";
}
export interface HqCommercialBreakdown {
  status: "available" | "unavailable";
  reason: string | null;
  year: number;
  month: number;
  calculatedAt: string;
  source: HqCommercialSource | null;
  owners: HqCommercialOwnerRow[];
  suppliers: HqCommercialSupplierRow[];
  ownerGroups: number;
  supplierGroups: number;
  shownLimit: 10;
  activeBookings: number | null;
  unresolvedActiveBookings: number | null;
  supplierIdentityWarnings: number;
  basis: "saved_reporting_date_cohort";
}

export type HqCommercialOverviewInput = HqBusinessOverview;

// Deliberately tighter than the engine's 128-character source-decimal bound.
// This is a display/response boundary, not a new source or financial calculation.
const money = z
  .string()
  .regex(/^-?(?:0|[1-9][0-9]{0,14})\.[0-9]{2}$/)
  .max(19);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const version = count.min(1).max(2_147_483_646);
const yearSchema = z.number().int().min(2000).max(2100);
const monthSchema = z.number().int().min(1).max(12);
const iso = z
  .string()
  .max(32)
  .refine(s => {
    const ms = Date.parse(s);
    return Number.isFinite(ms) && new Date(ms).toISOString() === s;
  });
const coverageSchema = z
  .object({
    knownSum: money.nullable(),
    coveredCount: count,
    eligibleCount: count,
    missingCount: count,
    notApplicableCount: count.optional(),
    estimatedCount: count,
    actualRecordedCount: count,
  })
  .strict()
  .refine(
    c =>
      c.coveredCount <= c.eligibleCount &&
      c.missingCount <= c.eligibleCount - c.coveredCount &&
      (c.notApplicableCount ?? 0) <= c.eligibleCount &&
      c.estimatedCount <= c.coveredCount &&
      c.actualRecordedCount <= c.coveredCount - c.estimatedCount &&
      (c.coveredCount === 0 ? c.knownSum === null : c.knownSum !== null)
  );
const moneyKeys = [
  "grossSales",
  "supplierNetCost",
  "knownSupplierNetSubtotal",
  "grossProfit",
  "applicableVat",
  "ptsFees",
  "actualCardFees",
  "estimatedCardFees",
  "baselineAgentCommission",
  "baselineJltRetainedCommission",
  "completeAgentCommission",
  "completeJltRetainedCommission",
  "settledJltIncome",
] as const;
const totalsSchema = z
  .object({
    bookingCount: count,
    passengerCount: count,
    unknownPassengerCount: count,
    ...Object.fromEntries(moneyKeys.map(key => [key, coverageSchema])),
    weightedMargin: z
      .object({
        fraction: z
          .string()
          .max(23)
          .regex(/^-?(?:0|[1-9][0-9]{0,14})\.[0-9]{6}$/)
          .nullable(),
        coveredCount: count,
        coveredGross: money.nullable(),
        coveredProfit: money.nullable(),
      })
      .strict()
      .refine(w =>
        w.coveredCount === 0
          ? w.fraction === null &&
            w.coveredGross === null &&
            w.coveredProfit === null
          : w.coveredGross !== null && w.coveredProfit !== null
      ),
  })
  .strict()
  .refine(t => t.unknownPassengerCount <= t.bookingCount);
const monthlySchema = z
  .object({
    month: monthSchema,
    totals: totalsSchema,
    pendingCount: count,
    cancelledCount: count,
    exceptionCount: count,
  })
  .strict();
const reportSchema = z
  .object({
    status: z.literal("available"),
    unavailableReason: z.null(),
    liveReady: z.literal(false),
    filters: z.object({ year: yearSchema, month: z.null() }).strict(),
    currency: z.literal("GBP"),
    sourceMode: z.literal("live"),
    sourceContract: z.literal("implemented_1.0.0"),
    scopeId: z.literal("company_all_real_and_unattributed"),
    snapshotId: z
      .string()
      .max(20)
      .regex(/^[1-9][0-9]*$/),
    stateVersion: version,
    generationId: count.min(1),
    sourceObservationWindow: z.object({ from: iso, to: iso }).strict(),
    publishedAt: iso,
    sourceAgeSeconds: count,
    freshnessTargetSeconds: count.min(1),
    stale: z.boolean(),
    totals: totalsSchema,
    cohorts: z
      .object({
        pendingCount: count,
        cancelledCount: count,
        exceptionCount: count,
        undatedCount: count,
        unmatchedBusinessCount: count,
        unattributedCount: count,
        excludedDemoCount: count,
        tombstoneCount: count,
        unsupportedCurrencyCount: count,
      })
      .strict(),
    monthly: z.array(monthlySchema).length(12),
    detailMode: z.literal("summary"),
    agents: z.array(z.never()).length(0),
    bookings: z.array(z.never()).length(0),
    undatedExceptions: z.array(z.never()).length(0),
  })
  .passthrough();

function pennies(value: string): bigint {
  const negative = value.startsWith("-");
  const [major, minor] = (negative ? value.slice(1) : value).split(".");
  const amount = BigInt(major) * BigInt(100) + BigInt(minor);
  return negative ? -amount : amount;
}
function decimal(value: bigint): string {
  const absolute = value < BigInt(0) ? -value : value;
  return `${value < BigInt(0) ? "-" : ""}${absolute / BigInt(100)}.${String(absolute % BigInt(100)).padStart(2, "0")}`;
}
function completeCoverage(c: HqMoneyCoverage): boolean {
  return (
    c.knownSum !== null &&
    c.coveredCount === c.eligibleCount &&
    c.missingCount === 0 &&
    c.estimatedCount === 0
  );
}
/** Aligned full known GBP gross population. Evidenced not-applicable zero may
 * overlap coveredCount; it must not be added to coveredCount or called missing. */
export function completeHqCommercialSales(
  coverage: HqMoneyCoverage,
  bookingCount: number
): boolean {
  const result = coverageSchema.safeParse(coverage);
  return (
    count.safeParse(bookingCount).success &&
    result.success &&
    completeCoverage(result.data) &&
    result.data.eligibleCount === bookingCount
  );
}
/** Reporting-only average. Exact rational rounding at presentation, half away
 * from zero, never floating-point source-money division or a zero fallback. */
export function hqCommercialAverage(
  coverage: HqMoneyCoverage,
  bookingCount: number
): string | null {
  if (!completeHqCommercialSales(coverage, bookingCount) || bookingCount <= 0)
    return null;
  return formatHqTargetRational({
    numerator: String(pennies(coverage.knownSum!)),
    denominator: String(BigInt(bookingCount) * BigInt(100)),
  });
}
function freezeSnapshot<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freezeSnapshot(child);
    Object.freeze(value);
  }
  return value;
}
function monthStart(year: number, month: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
}
function periodBounds(year: number, month: number): [number, number] {
  return [
    staffWorkLondonMidnight(monthStart(year, month)).getTime(),
    staffWorkLondonMidnight(
      month === 12 ? monthStart(year + 1, 1) : monthStart(year, month + 1)
    ).getTime(),
  ];
}
function validSourceTimes(
  from: string,
  to: string,
  published: string,
  at: string,
  age: number
): boolean {
  return (
    from <= to &&
    to <= published &&
    published <= at &&
    age >=
      Math.max(0, Math.floor((Date.parse(published) - Date.parse(to)) / 1000))
  );
}
/** Consume an annual compact overview only. Existing source/engine sums are
 * passed through unchanged. No VAT, FX, entitlement, or cutoff reconstruction. */
export function buildHqCommercialView(
  overview: HqBusinessOverview,
  input: { year: number; month: number },
  now: Date
): HqCommercialView {
  const year = input?.year,
    month = input?.month;
  const unavailable = (reason: string): HqCommercialView =>
    freezeSnapshot({
      status: "unavailable",
      reason,
      year,
      month,
      source: null,
      selected: null,
      monthly: [],
      comparison: null,
    });
  if (
    !yearSchema.safeParse(year).success ||
    !monthSchema.safeParse(month).success ||
    !(now instanceof Date) ||
    !Number.isFinite(now.getTime())
  )
    return unavailable("COMMERCIAL_PERIOD_INVALID");
  if (
    !overview ||
    overview.status !== "available" ||
    overview.reason !== null ||
    !overview.report
  )
    return unavailable("COMMERCIAL_OVERVIEW_UNAVAILABLE");
  const parsed = reportSchema.safeParse(overview.report);
  if (!parsed.success) return unavailable("COMMERCIAL_REPORT_INVALID");
  const report = overview.report;
  if (report.filters.year !== year)
    return unavailable("COMMERCIAL_YEAR_MISMATCH");
  if (
    report.stateVersion !== overview.sourceVersion ||
    !version.safeParse(overview.sourceVersion).success ||
    report.snapshotId !== String(report.generationId) ||
    !iso.safeParse(overview.summaryBuiltAt).success ||
    !validSourceTimes(
      report.sourceObservationWindow!.from,
      report.sourceObservationWindow!.to,
      report.publishedAt!,
      overview.summaryBuiltAt!,
      report.sourceAgeSeconds!
    ) ||
    Date.parse(overview.summaryBuiltAt!) > now.getTime() ||
    (!report.stale &&
      report.sourceAgeSeconds! > report.freshnessTargetSeconds!) ||
    (overview.updateState !== undefined &&
      !["idle", "updating", "attention"].includes(overview.updateState))
  )
    return unavailable("COMMERCIAL_SOURCE_INVALID");
  if (new Set(report.monthly.map(row => row.month)).size !== 12)
    return unavailable("COMMERCIAL_MONTHS_INVALID");
  if (
    [report.totals, ...report.monthly.map(row => row.totals)].some(totals =>
      moneyKeys.some(key => totals[key].eligibleCount > totals.bookingCount)
    )
  )
    return unavailable("COMMERCIAL_COUNTS_INVALID");
  // Counts can be reconciled without new source money arithmetic. Use BigInt so
  // even corrupt count combinations cannot overflow while checking the boundary.
  for (const key of [
    "bookingCount",
    "passengerCount",
    "unknownPassengerCount",
  ] as const) {
    if (
      report.monthly.reduce(
        (sum, row) => sum + BigInt(row.totals[key]),
        BigInt(0)
      ) !== BigInt(report.totals[key])
    )
      return unavailable("COMMERCIAL_COUNTS_INVALID");
  }
  for (const key of [
    "pendingCount",
    "cancelledCount",
    "exceptionCount",
  ] as const) {
    if (
      report.monthly.reduce((sum, row) => sum + BigInt(row[key]), BigInt(0)) !==
      BigInt(report.cohorts[key])
    )
      return unavailable("COMMERCIAL_COUNTS_INVALID");
  }
  const age = Math.max(
    report.sourceAgeSeconds!,
    Math.max(
      0,
      Math.floor(
        (now.getTime() - Date.parse(report.sourceObservationWindow!.to)) / 1000
      )
    )
  );
  const source: HqCommercialSource = {
    publishedVersion: overview.sourceVersion!,
    generationId: report.generationId!,
    observedFrom: report.sourceObservationWindow!.from,
    observedTo: report.sourceObservationWindow!.to,
    publishedAt: report.publishedAt!,
    sourceAgeSeconds: age,
    stale: report.stale! || age > report.freshnessTargetSeconds!,
    updateState: overview.updateState ?? "idle",
    historyCoverage: "unknown",
  };
  const monthly: HqCommercialPeriod[] = [...report.monthly]
    .sort((a, b) => a.month - b.month)
    .map(row => {
      const [start, end] = periodBounds(year, row.month);
      const totals: HqCommercialTotals = {
        bookingCount: row.totals.bookingCount,
        grossSales: { ...row.totals.grossSales },
        grossProfit: { ...row.totals.grossProfit },
        baselineJltRetainedCommission: {
          ...row.totals.baselineJltRetainedCommission,
        },
        completeJltRetainedCommission: {
          ...row.totals.completeJltRetainedCommission,
        },
        settledJltIncome: { ...row.totals.settledJltIncome },
      };
      const averageBookingValue = hqCommercialAverage(
        totals.grossSales,
        totals.bookingCount
      );
      return {
        month: row.month,
        calendar:
          now.getTime() >= end
            ? "closed"
            : now.getTime() < start
              ? "future"
              : "open",
        totals,
        averageBookingValue,
        averageReason:
          averageBookingValue !== null
            ? null
            : totals.bookingCount === 0
              ? "NO_ACTIVE_BOOKINGS"
              : "GROSS_SALES_COVERAGE_INCOMPLETE",
        completeSalesPopulation: completeHqCommercialSales(
          totals.grossSales,
          totals.bookingCount
        ),
      };
    });
  // Independent selected copy: callers never receive an alias to monthly/input.
  const selected = structuredClone(monthly[month - 1]);
  const comparison: HqCommercialComparison = {
    status: "not_comparable",
    reason: null,
    previousMonth: month === 1 ? null : month - 1,
    grossSalesDelta: null,
    bookingCountDelta: null,
    grossProfitDelta: null,
    averageBookingValueDelta: null,
  };
  const previous = month === 1 ? null : monthly[month - 2];
  if (!previous) comparison.reason = "PREVIOUS_MONTH_OUTSIDE_SELECTED_YEAR";
  else if (selected.calendar === "future")
    comparison.reason = "SELECTED_MONTH_FUTURE";
  else if (selected.calendar !== "closed" || previous.calendar !== "closed")
    comparison.reason = "SELECTED_MONTH_OPEN";
  else if (source.stale) comparison.reason = "SOURCE_STALE";
  else if (
    Date.parse(source.observedFrom) < periodBounds(year, month)[1] ||
    Date.parse(source.observedFrom) < periodBounds(year, month - 1)[1]
  )
    comparison.reason = "SOURCE_OBSERVATION_BEFORE_PERIOD_END";
  // Annual overview has no reliable monthly currency diagnostic: conservatively
  // withhold if any selected-year cohort has unsupported currency.
  else if (report.cohorts.unsupportedCurrencyCount !== 0)
    comparison.reason = "UNSUPPORTED_CURRENCY_COHORT";
  else if (
    !selected.completeSalesPopulation ||
    !previous.completeSalesPopulation ||
    selected.averageBookingValue === null ||
    previous.averageBookingValue === null
  )
    comparison.reason = "GROSS_SALES_COVERAGE_INCOMPLETE";
  else {
    const grossDelta = decimal(
      pennies(selected.totals.grossSales.knownSum!) -
        pennies(previous.totals.grossSales.knownSum!)
    );
    // Difference of exact averages, not a subtraction of already rounded labels.
    const currentCount = BigInt(selected.totals.bookingCount),
      previousCount = BigInt(previous.totals.bookingCount);
    const averageDelta = formatHqTargetRational({
      numerator: String(
        pennies(selected.totals.grossSales.knownSum!) * previousCount -
          pennies(previous.totals.grossSales.knownSum!) * currentCount
      ),
      denominator: String(currentCount * previousCount * BigInt(100)),
    });
    if (
      !money.safeParse(grossDelta).success ||
      !money.safeParse(averageDelta).success
    )
      comparison.reason = "COMPARISON_DISPLAY_BOUND_EXCEEDED";
    else {
      comparison.status = "cohort_change";
      comparison.grossSalesDelta = grossDelta;
      comparison.bookingCountDelta =
        selected.totals.bookingCount - previous.totals.bookingCount;
      comparison.averageBookingValueDelta = averageDelta;
      const currentProfit = selected.totals.grossProfit,
        priorProfit = previous.totals.grossProfit;
      // Profit retains the engine's confirmed-only basis; registered pending
      // active sales need not share its population. No gross-population gate here.
      if (completeCoverage(currentProfit) && completeCoverage(priorProfit)) {
        const delta = decimal(
          pennies(currentProfit.knownSum!) - pennies(priorProfit.knownSum!)
        );
        if (money.safeParse(delta).success) comparison.grossProfitDelta = delta;
      }
    }
  }
  return freezeSnapshot({
    status: "available",
    reason: null,
    year,
    month,
    source,
    selected,
    monthly,
    comparison,
  });
}

const sourceSchema = z
  .object({
    publishedVersion: version,
    generationId: count.min(1),
    observedFrom: iso,
    observedTo: iso,
    publishedAt: iso,
    sourceAgeSeconds: count,
    stale: z.boolean(),
    updateState: z.enum(["idle", "updating", "attention"]),
    historyCoverage: z.literal("unknown"),
  })
  .strict();
const ownerSchema = z
  .object({
    userId: count.min(1),
    name: z.string().min(1).max(512),
    attribution: z.literal("provisional_current_owner"),
    bookingCount: count,
    grossSales: coverageSchema,
    grossProfit: coverageSchema,
    averageBookingValue: money.nullable(),
  })
  .strict()
  .refine(
    row =>
      row.averageBookingValue ===
        hqCommercialAverage(row.grossSales, row.bookingCount) &&
      row.grossSales.eligibleCount <= row.bookingCount &&
      row.grossProfit.eligibleCount <= row.bookingCount
  );
const breakdownSchema = z
  .object({
    status: z.enum(["available", "unavailable"]),
    reason: z.string().min(1).max(256).nullable(),
    year: yearSchema,
    month: monthSchema,
    calculatedAt: iso,
    source: sourceSchema.nullable(),
    owners: z.array(ownerSchema).max(10),
    suppliers: z
      .array(
        z
          .object({
            key: z.string().min(1).max(512),
            name: z.string().min(1).max(512),
            listedOnActiveBookings: count,
            identity: z.enum(["source_id", "name_only", "unknown"]),
          })
          .strict()
      )
      .max(10),
    ownerGroups: count,
    supplierGroups: count,
    shownLimit: z.literal(10),
    activeBookings: count.nullable(),
    unresolvedActiveBookings: count.nullable(),
    supplierIdentityWarnings: count,
    basis: z.literal("saved_reporting_date_cohort"),
  })
  .strict()
  .refine(b => {
    if (b.status === "unavailable")
      return (
        b.reason !== null &&
        b.source === null &&
        b.owners.length === 0 &&
        b.suppliers.length === 0 &&
        b.ownerGroups === 0 &&
        b.supplierGroups === 0 &&
        b.activeBookings === null &&
        b.unresolvedActiveBookings === null &&
        b.supplierIdentityWarnings === 0
      );
    if (
      b.reason !== null ||
      !b.source ||
      b.activeBookings === null ||
      b.unresolvedActiveBookings === null
    )
      return false;
    return (
      validSourceTimes(
        b.source.observedFrom,
        b.source.observedTo,
        b.source.publishedAt,
        b.calculatedAt,
        b.source.sourceAgeSeconds
      ) &&
      b.source.sourceAgeSeconds >=
        Math.max(
          0,
          Math.floor(
            (Date.parse(b.calculatedAt) - Date.parse(b.source.observedTo)) /
              1000
          )
        ) &&
      b.unresolvedActiveBookings <= b.activeBookings &&
      b.ownerGroups <= b.activeBookings - b.unresolvedActiveBookings &&
      b.supplierIdentityWarnings <= b.supplierGroups &&
      b.owners.length === Math.min(10, b.ownerGroups) &&
      b.suppliers.length === Math.min(10, b.supplierGroups) &&
      new Set(b.owners.map(row => row.userId)).size === b.owners.length &&
      new Set(b.suppliers.map(row => row.key)).size === b.suppliers.length &&
      b.owners.every(
        row =>
          row.bookingCount > 0 &&
          row.bookingCount <= b.activeBookings! - b.unresolvedActiveBookings!
      ) &&
      b.owners.reduce(
        (sum, row) => sum + BigInt(row.bookingCount),
        BigInt(0)
      ) <= BigInt(b.activeBookings - b.unresolvedActiveBookings) &&
      b.suppliers.every(
        row =>
          row.listedOnActiveBookings > 0 &&
          row.listedOnActiveBookings <= b.activeBookings!
      )
    );
  });
/** Defensive route/UI response boundary. Invalid or mismatched data stays
 * undefined, never a guessed empty/zero breakdown. Valid values are copied/frozen. */
export function validateHqCommercialBreakdown(
  value: unknown,
  year: number,
  month: number
): HqCommercialBreakdown | undefined {
  if (
    !yearSchema.safeParse(year).success ||
    !monthSchema.safeParse(month).success
  )
    return undefined;
  const parsed = breakdownSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.year !== year ||
    parsed.data.month !== month
  )
    return undefined;
  return freezeSnapshot(parsed.data);
}
