import { z } from "zod";
import { STAFF_WORK_DOMAINS } from "../shared/staff-workload";
import {
  hqWeeklyPeriods,
  hqWeeklyScorecardSchema,
  type HqWeeklyScorecard,
} from "../shared/management-hq-weekly";
import {
  buildStaffWorkAnalysis,
  readStaffWorkData,
  STAFF_WORK_HISTORY_LIMIT,
  STAFF_WORK_SOURCE_LIMIT,
  type StaffWorkData,
} from "./staff-workload-report";
import { hqReadDeadline } from "./management-hq-read-deadline";

export interface HqWeeklyScorecardOptions {
  db: any;
  guard: () => Promise<void>;
  now?: () => Date;
}
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const text = z
  .string()
  .max(255)
  .regex(/^[^\u0000-\u001f\u007f]*$/);
// Null/absent dates are legitimate missing evidence, never inferred from status.
// Nonempty invalid dates are malformed source rows and must not yield partial totals.
const date = z
  .union([
    z.date(),
    z
      .string()
      .min(1)
      .max(64)
      .refine(value => {
        // Refuse normalized dates (e.g. 30 February), ambiguous locale text,
        // and timezone-less timestamps instead of silently dropping evidence.
        if (
          !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)?$/.test(value)
        )
          return false;
        const at = new Date(value);
        if (!Number.isFinite(at.getTime())) return false;
        const canonical =
          value.length === 10
            ? `${value}T00:00:00.000Z`
            : value.length === 20
              ? value.replace("Z", ".000Z")
              : value;
        return at.toISOString() === canonical;
      }),
  ])
  .nullish();
const currentRow = z
  .object({
    id,
    bookingId: id.nullable(),
    createdAt: date,
    status: text.min(1),
    pipelineStage: text.nullish(),
    isReimbursementDoc: z.boolean().optional(),
    assignedToId: id.nullish(),
    actionedAt: date,
    actionedById: id.nullish(),
    rejectedAt: date,
    rejectedById: id.nullish(),
    requestType: text.nullish(),
    ticketingDeadline: date,
    cancellationTicketingDeadline: date,
    scheduledAt: date,
    paidAt: date,
    paidById: id.nullish(),
    nextFollowUpAt: date,
    departureDate: date,
  })
  .passthrough();
const historyRow = z
  .object({
    id,
    requestId: id,
    bookingId: id.nullable(),
    eventType: text.min(1),
    beforeStatus: text.nullish(),
    afterStatus: text.nullish(),
    actorId: id.nullish(),
    actorRole: text.nullish(),
    actorName: text.nullish(),
    occurredAt: date,
    recordedAt: date,
    receivedAt: date,
    eventKey: z.string().min(1).max(512).optional(),
    requestType: text.nullish(),
    sourceEventId: id.nullish(),
    component: text.nullish(),
    beforeAssigneeId: id.nullish(),
    afterAssigneeId: id.nullish(),
    beforeInvoiceAdded: z
      .union([z.boolean(), z.literal(0), z.literal(1)])
      .nullish(),
    afterInvoiceAdded: z
      .union([z.boolean(), z.literal(0), z.literal(1)])
      .nullish(),
  })
  .passthrough();
const domainData = z
  .object({
    current: z.array(currentRow).max(STAFF_WORK_SOURCE_LIMIT),
    ledger: z.array(historyRow).max(STAFF_WORK_HISTORY_LIMIT),
    legacy: z.array(historyRow).max(STAFF_WORK_HISTORY_LIMIT),
  })
  .strict();
const sourceData = z
  .object({
    domains: z
      .object({
        amendment: domainData,
        flight: domainData,
        reimbursement: domainData,
      })
      .strict(),
    people: z
      .array(z.object({ id, name: text.nullable() }).strict())
      .max(STAFF_WORK_HISTORY_LIMIT),
    historyTrackingReady: z.boolean(),
  })
  .strict();

/** A deliberately narrow DB facade: only SELECT builders and one transaction.
 * Builder calls are deferred until `then`, so even eager injected SQL promises
 * cannot start before the fresh guard. Awaiting the same builder never retries.
 * Original keyset batching, source limits and missing-table policy stay owned by
 * readStaffWorkData. No execute/raw/mutation/global DB accessor is exposed. */
function guardedReadonlyDb(
  db: any,
  around: <T>(work: () => Promise<T>) => Promise<T>
): any {
  return {
    select: (...selectArgs: unknown[]) => {
      const chain = (steps: Array<{ key: string; args: unknown[] }>): any => {
        let execution: Promise<unknown> | undefined;
        return new Proxy(
          {},
          {
            get(_target, key) {
              if (key === "then")
                return (resolve: any, reject: any) => {
                  execution ??= around(async () => {
                    let query = db.select(...selectArgs);
                    for (const step of steps)
                      query = query[step.key](...step.args);
                    return await query;
                  });
                  return execution.then(resolve, reject);
                };
              if (
                typeof key === "string" &&
                ["from", "where", "orderBy", "limit"].includes(key)
              ) {
                return (...args: unknown[]) => chain([...steps, { key, args }]);
              }
              throw new Error(
                "Weekly scorecard permits SELECT-only workload reads."
              );
            },
          }
        );
      };
      return chain([]);
    },
    transaction: (work: (tx: any) => Promise<StaffWorkData>, config: unknown) =>
      around(() =>
        db.transaction((tx: any) => work(guardedReadonlyDb(tx, around)), config)
      ),
  };
}

/** Independent of the selected monthly filter; this service has no finance read.
 * One bounded SELECT-only repeatable-read snapshot, two pure same-source reports.
 * Guard denial is permanent for this read, including a denial after rejected SQL.
 * The one read deadline may abandon a result, never a write (none are permitted).
 */
export async function readHqWeeklyScorecard(
  options: HqWeeklyScorecardOptions
): Promise<HqWeeklyScorecard> {
  const asOf = options.now?.() ?? new Date();
  if (
    !Number.isFinite(asOf.getTime()) ||
    asOf.toISOString() < "2000-01-01" ||
    asOf.toISOString() >= "2101-01-01"
  )
    throw new Error("WEEKLY_SCORECARD_UNAVAILABLE");
  const { period, previous } = hqWeeklyPeriods(asOf);
  let failure: { error: unknown } | undefined;
  let closed = false;
  const guard = async () => {
    try {
      await options.guard();
    } catch (error) {
      failure ??= { error };
    }
    if (failure) throw failure.error;
    if (closed) throw new Error("HQ_READ_DEADLINE");
  };
  const around = async <T>(work: () => Promise<T>): Promise<T> => {
    await guard();
    try {
      return await work();
    } finally {
      await guard();
    }
  };
  try {
    return await hqReadDeadline(async () => {
      await guard();
      const db = guardedReadonlyDb(options.db, around);
      const data: StaffWorkData = await db.transaction(
        (tx: any) => readStaffWorkData(tx, asOf),
        { isolationLevel: "repeatable read" }
      );
      // Validation never substitutes/clips rows, or weakens the source caps.
      sourceData.parse(data);
      await guard();
      const currentReport = buildStaffWorkAnalysis(data, period, asOf).report;
      const previousReport = buildStaffWorkAnalysis(
        data,
        previous,
        asOf
      ).report;
      const domains = STAFF_WORK_DOMAINS.map(domain => {
        const current = currentReport.summaries.find(
          row => row.domain === domain
        )!;
        const prior = previousReport.summaries.find(
          row => row.domain === domain
        )!;
        return {
          domain,
          current: { received: current.received, completed: current.completed },
          previous: { received: prior.received, completed: prior.completed },
          change: {
            received: current.received - prior.received,
            completed: current.completed - prior.completed,
          },
          currentQueue: {
            outstanding: current.outstanding,
            urgent: current.urgent,
            oldestDays: current.oldestDays,
          },
        };
      });
      const warnings = Array.from(
        new Set([
          "Recorded coverage only: absence of recorded work is not proof that no work happened. Unknown intake/completion dates are excluded from period totals.",
          "Current queue is NOW at asOf, not historical weekly stock. Received minus completed is not a backlog change.",
          "Reimbursements processed means scheduled operational completion, not paid, cash movement or income. Monthly financial views are separate.",
          ...currentReport.warnings,
          ...previousReport.warnings,
          ...currentReport.coverage.flatMap(row =>
            row.warnings.map(
              warning => `${row.domain} · Last completed week: ${warning}`
            )
          ),
          ...previousReport.coverage.flatMap(row =>
            row.warnings.map(
              warning => `${row.domain} · Previous completed week: ${warning}`
            )
          ),
        ])
      );
      const result = hqWeeklyScorecardSchema.parse({
        asOf: asOf.toISOString(),
        timeZone: "Europe/London",
        period,
        previous,
        domains,
        warnings,
      });
      await guard();
      return result;
    });
  } finally {
    // A timed-out SELECT may settle later; it cannot launch another batch.
    closed = true;
  }
}
