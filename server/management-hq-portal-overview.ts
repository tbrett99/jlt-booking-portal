import { and, eq, gte, gt, lt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  agentCrmProfiles,
  gcSubscriptions,
  gcPaymentFailures,
  recruitmentProspects,
  recruitmentStageHistory,
} from "../drizzle/schema";
import {
  HQ_PORTAL_SECTIONS,
  type HqPortalPeriod,
  type HqPortalSection,
  type HqPortalSectionData,
  type HqPortalOverviewResult,
} from "../shared/management-hq-portal-overview";
import {
  addStaffWorkDays,
  staffWorkLondonDate,
  staffWorkLondonMidnight,
  validateStaffWorkRange,
} from "../shared/staff-workload-periods";
import {
  STAFF_WORK_DOMAINS,
  type StaffWorkloadReport,
} from "../shared/staff-workload";
import { hqReadDeadline } from "./management-hq-read-deadline";
import {
  getStaffWorkloadSummary,
  STAFF_WORK_HISTORY_LIMIT,
} from "./staff-workload-report";
import { readFinancialsIncome } from "./financials-income";
import { getStaffCallReport } from "./staff-calls-reporting";
import { notSupersededRecruitmentProspect } from "./recruitment-signup-link-integration";

export const hqPortalOverviewInput = z
  .object({
    year: z.number().int().min(2000).max(2100),
    month: z.number().int().min(1).max(12).optional(),
    section: z.enum(HQ_PORTAL_SECTIONS),
  })
  .strict();
type Input = z.infer<typeof hqPortalOverviewInput>;
export function hqPortalPeriod(
  input: Pick<Input, "year" | "month">
): HqPortalPeriod {
  const parsed = hqPortalOverviewInput.parse({ ...input, section: "workload" });
  const start = `${parsed.year}-${String(parsed.month ?? 1).padStart(2, "0")}-01`;
  const next =
    parsed.month && parsed.month < 12
      ? `${parsed.year}-${String(parsed.month + 1).padStart(2, "0")}-01`
      : `${parsed.year + 1}-01-01`;
  return {
    year: parsed.year,
    month: parsed.month ?? null,
    rangeStart: start,
    rangeEnd: next,
    timezone: "Europe/London",
  };
}
function count(value: unknown): number {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || !/^(0|[1-9]\d*)$/.test(text))
    throw new Error("SECTION_UNAVAILABLE");
  const result = Number(text);
  if (!Number.isSafeInteger(result) || result > 100_000_000)
    throw new Error("SECTION_UNAVAILABLE");
  return result;
}
function label(value: unknown, fallback: string): string {
  if (value === null) return fallback;
  if (
    typeof value !== "string" ||
    value.length > 255 ||
    /[\u0000-\u001f]/.test(value)
  )
    throw new Error("SECTION_UNAVAILABLE");
  return value.trim() || fallback;
}
function validateBody<T>(body: T): T {
  // This is a bounded overview, never a private request-detail report.
  if (Buffer.byteLength(JSON.stringify(body), "utf8") > 65_536)
    throw new Error("SECTION_UNAVAILABLE");
  return body;
}
const workloadCount = z.number().int().min(0).max(100_000_000);
const workloadText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[^\u0000-\u001f\u007f]*$/);
const workloadWarnings = z.array(workloadText(2_048)).max(20);
const workloadSummary = z.object({
  domain: z.enum(STAFF_WORK_DOMAINS),
  received: workloadCount,
  completed: workloadCount,
  reprocessed: workloadCount,
  paid: workloadCount,
  rejected: workloadCount,
  touched: workloadCount,
  outstanding: workloadCount,
  waiting: workloadCount,
  unassigned: workloadCount.nullable(),
  urgent: workloadCount,
  overdueFollowUps: workloadCount,
  oldestDays: workloadCount.nullable(),
  medianTurnaroundHours: z.number().min(0).max(100_000_000).nullable(),
  turnaroundSampleCount: workloadCount,
});
const workloadDay = z.object({
  date: z.string().length(10),
  received: workloadCount,
  completed: workloadCount,
  reprocessed: workloadCount,
});
const workloadStaff = z.object({
  actorId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
  actorName: workloadText(255),
  amendmentsCompleted: workloadCount,
  flightsCompleted: workloadCount,
  reimbursementsProcessed: workloadCount,
  reprocessed: workloadCount,
  touched: workloadCount,
  recordedPaid: workloadCount,
});
/** Reuse one report snapshot, retaining its definitions, ordering and coverage.
 * Explicit schemas strip incidental detail fields; no second source read is needed.
 */
function workloadMetrics(
  report: StaffWorkloadReport,
  period: HqPortalPeriod,
  asOf: Date
): HqPortalSectionData["workload"] {
  if (
    report.rangeStart !== period.rangeStart ||
    report.rangeEnd !== period.rangeEnd ||
    report.timezone !== period.timezone ||
    report.asOf !== asOf.toISOString()
  )
    throw new Error("SECTION_UNAVAILABLE");
  const summaries = z.array(workloadSummary).length(3).parse(report.summaries);
  const coverage = z
    .array(
      z.object({
        domain: z.enum(STAFF_WORK_DOMAINS),
        earliestRecordedAction: z
          .string()
          .max(24)
          .refine(value => {
            const at = new Date(value);
            return (
              Number.isFinite(at.getTime()) &&
              at.toISOString() === value &&
              at <= asOf
            );
          })
          .nullable(),
        unknownCompletionDate: workloadCount,
        unknownCompletionActor: workloadCount,
        warnings: workloadWarnings,
      })
    )
    .length(3)
    .parse(report.coverage);
  if (
    new Set(summaries.map(row => row.domain)).size !== 3 ||
    new Set(coverage.map(row => row.domain)).size !== 3
  )
    throw new Error("SECTION_UNAVAILABLE");
  const dates = validateStaffWorkRange(period, asOf).dates;
  const daily = z.array(workloadDay).min(1).max(366).parse(report.daily);
  if (
    daily.length !== dates.length ||
    daily.some((row, index) => row.date !== dates[index])
  )
    throw new Error("SECTION_UNAVAILABLE");
  for (const metric of ["received", "completed", "reprocessed"] as const) {
    if (
      daily.reduce((total, row) => total + row[metric], 0) !==
      summaries.reduce((total, row) => total + row[metric], 0)
    )
      throw new Error("SECTION_UNAVAILABLE");
  }
  // The report's involved-actor lookup is already capped at the history limit;
  // null attribution can add one more row. Validate before clipping the preview.
  if (
    !Array.isArray(report.staff) ||
    report.staff.length > STAFF_WORK_HISTORY_LIMIT + 1
  )
    throw new Error("SECTION_UNAVAILABLE");
  const staff: HqPortalSectionData["workload"]["staff"] = [];
  const actorIds = new Set<number | null>();
  for (const row of report.staff) {
    const projected = workloadStaff.parse(row);
    if (actorIds.has(projected.actorId)) throw new Error("SECTION_UNAVAILABLE");
    actorIds.add(projected.actorId);
    // Preserve the service's alphabetical ordering, including unknown last.
    // Unknown attribution may be outside this explicitly partial preview.
    if (staff.length < 20) staff.push(projected);
  }
  return {
    summaries,
    coverage,
    daily,
    staff,
    staffTotal: report.staff.length,
    historyTrackingReady: z.boolean().parse(report.historyTrackingReady),
    warnings: workloadWarnings.parse(report.warnings),
  };
}
export interface HqPortalOverviewOptions {
  db: any;
  actorId: number;
  guard: () => Promise<void>;
  academyInsights: () => Promise<unknown>;
  now?: () => Date;
  /** Offline fixtures only. Production defaults reuse the existing reporting services. */
  readers?: Partial<{
    [S in HqPortalSection]: (
      period: HqPortalPeriod,
      asOf: Date
    ) => Promise<HqPortalSectionData[S]>;
  }>;
}
async function readMembership(
  db: any
): Promise<HqPortalSectionData["membership"]> {
  return db.transaction(
    async (tx: any) => {
      const [stocks, tiers, subscriptions, failures] = await Promise.all([
        tx
          .select({
            status: agentCrmProfiles.agentStatus,
            count: sql`COUNT(*)`,
          })
          .from(agentCrmProfiles)
          .groupBy(agentCrmProfiles.agentStatus),
        tx
          .select({
            tier: agentCrmProfiles.membershipTier,
            count: sql`COUNT(*)`,
          })
          .from(agentCrmProfiles)
          .where(sql`${agentCrmProfiles.agentStatus} IN ('active','paused')`)
          .groupBy(agentCrmProfiles.membershipTier),
        tx
          .select({
            currency: gcSubscriptions.currency,
            count: sql`COUNT(*)`,
            total: sql`SUM(${gcSubscriptions.amount})`,
            invalid: sql`SUM(CASE WHEN ${gcSubscriptions.amount} < 0 THEN 1 ELSE 0 END)`,
          })
          .from(gcSubscriptions)
          .where(eq(gcSubscriptions.status, "active"))
          .groupBy(gcSubscriptions.currency),
        tx
          .select({ count: sql`COUNT(DISTINCT ${gcPaymentFailures.userId})` })
          .from(gcPaymentFailures)
          .where(gt(gcPaymentFailures.consecutiveFailures, 0)),
      ]);
      if (
        stocks.length > 100 ||
        tiers.length > 100 ||
        subscriptions.length > 100 ||
        failures.length !== 1
      )
        throw new Error("SECTION_UNAVAILABLE");
      const state = new Map<string, number>();
      for (const row of stocks) {
        const key = label(row.status, "unknown");
        if (state.has(key)) throw new Error("SECTION_UNAVAILABLE");
        state.set(key, count(row.count));
      }
      let totalSubscriptions = 0,
        gbpSubscriptions = 0,
        gbpMinor = 0,
        invalidGbp = false;
      const currencies = new Set<string>();
      for (const row of subscriptions) {
        const currency = label(row.currency, "unknown");
        if (currencies.has(currency)) throw new Error("SECTION_UNAVAILABLE");
        currencies.add(currency);
        const n = count(row.count);
        totalSubscriptions += n;
        if (currency === "GBP") {
          gbpSubscriptions = n;
          const raw =
            typeof row.total === "number" ? String(row.total) : row.total;
          const amount =
            typeof raw === "string" && /^(0|[1-9]\d*)$/.test(raw)
              ? Number(raw)
              : NaN;
          invalidGbp =
            count(row.invalid) !== 0 ||
            !Number.isSafeInteger(amount) ||
            amount < 0;
          if (!invalidGbp) gbpMinor = amount;
        }
      }
      return {
        active: state.get("active") ?? 0,
        paused: state.get("paused") ?? 0,
        inNotice: state.get("in_notice") ?? 0,
        cancelled: state.get("cancelled") ?? 0,
        tiers: tiers.map((row: any) => ({
          tier: label(row.tier, "Unspecified"),
          count: count(row.count),
        })),
        activeSubscriptions: count(totalSubscriptions),
        activeGbpSubscriptions: gbpSubscriptions,
        activeGbpSubscriptionMinor: invalidGbp ? null : gbpMinor,
        otherActiveSubscriptions: totalSubscriptions - gbpSubscriptions,
        accountsWithPaymentFailures: count(failures[0].count),
      };
    },
    { isolationLevel: "repeatable read" }
  );
}
async function readRecruitment(
  db: any,
  period: HqPortalPeriod
): Promise<HqPortalSectionData["recruitment"]> {
  const from = staffWorkLondonMidnight(period.rangeStart),
    to = staffWorkLondonMidnight(period.rangeEnd);
  return db.transaction(
    async (tx: any) => {
      const valid = notSupersededRecruitmentProspect();
      const [enquiries, applications, won, pipeline, sources] =
        await Promise.all([
          tx
            .select({ count: sql`COUNT(*)` })
            .from(recruitmentProspects)
            .where(
              and(
                valid,
                gte(recruitmentProspects.createdAt, from),
                lt(recruitmentProspects.createdAt, to)
              )
            ),
          tx
            .select({ count: sql`COUNT(*)` })
            .from(recruitmentProspects)
            .where(
              and(
                valid,
                gte(recruitmentProspects.applicationSubmittedAt, from),
                lt(recruitmentProspects.applicationSubmittedAt, to)
              )
            ),
          tx
            .select({
              count: sql`COUNT(DISTINCT ${recruitmentStageHistory.prospectId})`,
            })
            .from(recruitmentStageHistory)
            .innerJoin(
              recruitmentProspects,
              eq(recruitmentProspects.id, recruitmentStageHistory.prospectId)
            )
            .where(
              and(
                valid,
                eq(recruitmentStageHistory.toStage, "won"),
                gte(recruitmentStageHistory.changedAt, from),
                lt(recruitmentStageHistory.changedAt, to)
              )
            ),
          tx
            .select({
              stage: recruitmentProspects.pipelineStage,
              count: sql`COUNT(*)`,
            })
            .from(recruitmentProspects)
            .where(valid)
            .groupBy(recruitmentProspects.pipelineStage),
          tx
            .select({
              source: recruitmentProspects.source,
              count: sql`COUNT(*)`,
            })
            .from(recruitmentProspects)
            .where(
              and(
                valid,
                gte(recruitmentProspects.createdAt, from),
                lt(recruitmentProspects.createdAt, to)
              )
            )
            .groupBy(recruitmentProspects.source),
        ]);
      if (
        enquiries.length !== 1 ||
        applications.length !== 1 ||
        won.length !== 1 ||
        pipeline.length > 100 ||
        sources.length > 100
      )
        throw new Error("SECTION_UNAVAILABLE");
      return {
        enquiries: count(enquiries[0].count),
        applicationSubmissions: count(applications[0].count),
        recordedWonProspects: count(won[0].count),
        currentPipeline: pipeline.map((r: any) => ({
          stage: label(r.stage, "unknown"),
          count: count(r.count),
        })),
        enquirySources: sources.map((r: any) => ({
          source: label(r.source, "Unspecified"),
          count: count(r.count),
        })),
      };
    },
    { isolationLevel: "repeatable read" }
  );
}
function academyMetrics(value: unknown): HqPortalSectionData["academy"] {
  const root = value as {
    metrics?: Record<string, Record<string, unknown>>;
  } | null;
  if (!root?.metrics) throw new Error("SECTION_UNAVAILABLE");
  const group = (name: string, keys: string[]) => {
    const source = root.metrics![name];
    if (!source || typeof source !== "object")
      throw new Error("SECTION_UNAVAILABLE");
    return Object.fromEntries(keys.map(key => [key, count(source[key])]));
  };
  return {
    enrolments: group("enrolments", [
      "total",
      "uniqueLearners",
      "assigned",
      "inProgress",
      "completed",
      "waived",
    ]) as HqPortalSectionData["academy"]["enrolments"],
    due: group("due", [
      "overdue",
      "dueSoon",
      "dueSoonDays",
    ]) as HqPortalSectionData["academy"]["due"],
    inactivity: group("inactivity", [
      "inactive7Plus",
      "inactive14Plus",
      "inactive30Plus",
      "noRecordedActivity",
    ]) as HqPortalSectionData["academy"]["inactivity"],
    assessments: group("assessments", [
      "awaitingMarking",
      "feedbackPending",
      "feedbackAcknowledged",
      "supportLocks",
    ]) as HqPortalSectionData["academy"]["assessments"],
  };
}
/** One independent section per RPC: a slow Academy read never holds up money or operations.
 * Current queues are explicitly separate from event-dated selected-period counts.
 * No source providers, booking/payment actions, scheduled tasks or private request
 * details are exposed. Workload includes only existing report staff attribution,
 * behind the same fresh SuperAdmin HQ guard supplied by the router.
 */
export async function readHqPortalOverview<S extends HqPortalSection>(
  raw: Input & { section: S },
  options: HqPortalOverviewOptions
): Promise<HqPortalOverviewResult<S>> {
  const input = hqPortalOverviewInput.parse(raw);
  let period = hqPortalPeriod(input);
  const asOf = options.now?.() ?? new Date();
  if (!Number.isFinite(asOf.getTime())) throw new Error("SECTION_UNAVAILABLE");
  let failure: { error: unknown } | null = null;
  const guard = async () => {
    try {
      await options.guard();
    } catch (error) {
      failure ??= { error };
    }
    if (failure) throw failure.error;
  };
  await guard();
  try {
    // Operational activity cannot include future dates. Other sections retain
    // their existing calendar periods, including future scheduled calls.
    // Validation, counts and current queues remain owned by the workload service.
    if (input.section === "workload") {
      const tomorrow = addStaffWorkDays(staffWorkLondonDate(asOf), 1);
      if (period.rangeStart >= tomorrow) {
        await guard();
        return {
          section: raw.section,
          period,
          asOf: asOf.toISOString(),
          status: "unavailable",
          data: null,
          reason: "PERIOD_NOT_STARTED",
        };
      }
      period = {
        ...period,
        rangeEnd: period.rangeEnd < tomorrow ? period.rangeEnd : tomorrow,
      };
    }
    let result: HqPortalSectionData[HqPortalSection];
    const injected = options.readers?.[input.section];
    if (injected) result = await injected(period, asOf);
    else if (input.section === "workload") {
      const report = await getStaffWorkloadSummary(options.db, period, asOf);
      result = workloadMetrics(report, period, asOf);
    } else if (input.section === "membership")
      result = await readMembership(options.db);
    else if (input.section === "income")
      result = await readFinancialsIncome(
        options.db,
        staffWorkLondonMidnight(period.rangeStart),
        staffWorkLondonMidnight(period.rangeEnd)
      );
    else if (input.section === "recruitment")
      result = await readRecruitment(options.db, period);
    else if (input.section === "academy")
      result = academyMetrics(await options.academyInsights());
    else {
      const report = await getStaffCallReport(options.actorId, {
        ...period,
        basis: "scheduled",
      });
      result = {
        counts: report.counts,
        byReason: report.byReason,
        warnings: report.warnings,
        basis: "scheduled",
      };
    }
    await guard();
    const data = validateBody(result) as HqPortalSectionData[S];
    await guard();
    return {
      section: raw.section,
      period,
      asOf: asOf.toISOString(),
      status: "available",
      data,
      reason: null,
    };
  } catch (error) {
    await guard();
    return {
      section: raw.section,
      period,
      asOf: asOf.toISOString(),
      status: "unavailable",
      data: null,
      reason: "SECTION_UNAVAILABLE",
    };
  }
}
