import { TRPCError } from "@trpc/server";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import {
  academyActionAssignments,
  academyActionPlans,
  staffCallActionSources,
  staffCallHistory,
  staffCallParticipants,
  staffCalls,
  users,
} from "../drizzle/schema";
import {
  staffCallOutcomeDetailInput,
  staffCallOutcomesInput,
  type StaffCallOutcomeAction,
  type StaffCallOutcomeDetail,
  type StaffCallOutcomesInput,
  type StaffCallOutcomesResult,
} from "../shared/staff-call-outcomes";
import { staffCallReportRange } from "../shared/staff-call-reporting";
import { getDb } from "./db";
import { requireStaffCallActor } from "./staff-calls-service";

const host = alias(users, "outcomes_host");
const agent = alias(users, "outcomes_agent");
const MAX_ACTION_LINKS = 1000;
const MAX_STAFF_CHOICES = 1000;
const MAX_DETAIL_HISTORY = 100;

// An explicit non-backslash escape character also works under NO_BACKSLASH_ESCAPES.
function literalNamePattern(search: string): string {
  return `%${search.replace(/[!%_]/g, character => `!${character}`)}%`;
}

function sumWhere(condition: SQL): SQL<number> {
  return sql<number>`coalesce(sum(case when ${condition} then 1 else 0 end), 0)`;
}

function aggregateNumber(value: unknown): number {
  const number = Number(value);
  if (value == null || !Number.isSafeInteger(number) || number < 0)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Call outcome totals could not be read completely.",
    });
  return number;
}

/** Read existing recorded outcomes only: no provider operations or record writes. */
export async function getStaffCallOutcomes(
  actorId: number,
  raw: unknown
): Promise<StaffCallOutcomesResult> {
  // Direct service callers receive the same strict validation as the RPC boundary.
  const parsed = staffCallOutcomesInput.safeParse(raw);
  if (!parsed.success)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Choose valid call outcome filters and London dates spanning 1–366 days.",
    });
  const input: StaffCallOutcomesInput = parsed.data;
  const range = staffCallReportRange(input);
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Call outcome reporting is unavailable.",
    });
  await requireStaffCallActor(db, actorId, { manage: true, admin: true });
  const result = await db.transaction(
    async tx => {
      await requireStaffCallActor(tx, actorId, { manage: true, admin: true });
      const asOf = new Date();
      const dateColumn =
        input.basis === "booked" ? staffCalls.bookedAt : staffCalls.startAt;
      const namePattern = input.search ? literalNamePattern(input.search) : null;
      const dateSelection = and(
        gte(dateColumn, range.start),
        lt(dateColumn, range.end)
      )!;
      const base = and(
        dateSelection,
        input.hostUserId !== undefined
          ? eq(staffCalls.hostUserId, input.hostUserId)
          : undefined,
        input.agentId !== undefined
          ? eq(staffCallParticipants.agentId, input.agentId)
          : undefined,
        input.reasonKey !== undefined
          ? eq(staffCalls.reasonKey, input.reasonKey)
          : undefined,
        input.format ? eq(staffCalls.format, input.format) : undefined,
        input.attendance
          ? eq(staffCallParticipants.attendance, input.attendance)
          : undefined,
        input.outcome ? eq(staffCallParticipants.outcome, input.outcome) : undefined,
        namePattern
          ? sql`${agent.name} like ${namePattern} escape '!'`
          : undefined
      )!;
      // Missing is not an inferred outcome. Both confirmations and active/ended
      // status are mandatory; retained recorded outcomes survive cancellation.
      const missing = and(
        eq(staffCalls.status, "booked"),
        eq(staffCallParticipants.status, "active"),
        isNotNull(staffCalls.bookedAt),
        isNotNull(staffCallParticipants.bookedAt),
        lte(staffCalls.endAt, asOf),
        or(
          eq(staffCallParticipants.attendance, "awaiting"),
          isNull(staffCallParticipants.outcome),
          sql`trim(coalesce(${staffCallParticipants.privateNotes}, '')) = ''`
        )
      )!;
      const followUp = eq(staffCallParticipants.outcome, "follow_up_required");
      const noShow = eq(staffCallParticipants.attendance, "no_show");
      const focus =
        input.focus === "follow_up"
          ? followUp
          : input.focus === "missing"
            ? missing
            : input.focus === "no_show"
              ? noShow
              : undefined;
      // Aggregates use BASE filters, before focus, and never the current page.
      // The focused total is calculated in the same aggregate over that selection.
      const [aggregate] = await tx
        .select({
          participants: sql<number>`count(*)`,
          attended: sumWhere(eq(staffCallParticipants.attendance, "attended")),
          completed: sumWhere(eq(staffCallParticipants.outcome, "completed")),
          followUpRequired: sumWhere(followUp),
          missingReports: sumWhere(missing),
          noShows: sumWhere(noShow),
          total: focus ? sumWhere(focus) : sql<number>`count(*)`,
        })
        .from(staffCalls)
        .innerJoin(
          staffCallParticipants,
          eq(staffCallParticipants.callId, staffCalls.id)
        )
        .leftJoin(host, eq(host.id, staffCalls.hostUserId))
        .leftJoin(agent, eq(agent.id, staffCallParticipants.agentId))
        .where(base);
      if (!aggregate)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Call outcome totals could not be read completely.",
        });
      const counts: StaffCallOutcomesResult["counts"] = {
        participants: aggregateNumber(aggregate.participants),
        attended: aggregateNumber(aggregate.attended),
        completed: aggregateNumber(aggregate.completed),
        followUpRequired: aggregateNumber(aggregate.followUpRequired),
        missingReports: aggregateNumber(aggregate.missingReports),
        noShows: aggregateNumber(aggregate.noShows),
      };
      const total = aggregateNumber(aggregate.total);
      const offset = input.page * input.limit;
      const rows = total > offset
        ? await tx
            .select({
              callId: staffCalls.id,
              participantId: staffCallParticipants.id,
              agentId: staffCallParticipants.agentId,
              agentName: agent.name,
              hostUserId: staffCalls.hostUserId,
              hostName: host.name,
              reasonKey: staffCalls.reasonKey,
              reasonExplanation: staffCalls.reasonExplanation,
              format: staffCalls.format,
              startAt: staffCalls.startAt,
              endAt: staffCalls.endAt,
              callStatus: staffCalls.status,
              participantStatus: staffCallParticipants.status,
              attendance: staffCallParticipants.attendance,
              outcome: staffCallParticipants.outcome,
              notesPreview: sql<string | null>`substring(${staffCallParticipants.privateNotes}, 1, 280)`,
              summaryPreview: sql<string | null>`substring(${staffCallParticipants.sharedSummary}, 1, 280)`,
              sharedAt: staffCallParticipants.sharedAt,
              missingReport: sql<number>`case when ${missing} then 1 else 0 end`,
            })
            .from(staffCalls)
            .innerJoin(
              staffCallParticipants,
              eq(staffCallParticipants.callId, staffCalls.id)
            )
            .leftJoin(host, eq(host.id, staffCalls.hostUserId))
            .leftJoin(agent, eq(agent.id, staffCallParticipants.agentId))
            .where(and(base, focus))
            .orderBy(
              desc(staffCalls.startAt),
              desc(staffCalls.id),
              desc(staffCallParticipants.id)
            )
            .limit(input.limit)
            .offset(offset)
        : [];
      const participantIds = rows.map(row => row.participantId);
      const links = participantIds.length
        ? await tx
            .select({
              participantId: staffCallActionSources.participantId,
              planId: academyActionPlans.id,
              title: academyActionPlans.title,
              instructions: sql<string>`substring(${academyActionPlans.instructions}, 1, 20000)`,
              planStatus: academyActionPlans.status,
              assignmentStatus: academyActionAssignments.status,
              dueAt: sql<Date | null>`coalesce(${academyActionAssignments.dueAt}, ${academyActionPlans.dueAt})`
                .mapWith(academyActionAssignments.dueAt),
            })
            .from(staffCallActionSources)
            .innerJoin(
              staffCallParticipants,
              and(
                eq(staffCallParticipants.id, staffCallActionSources.participantId),
                eq(staffCallParticipants.callId, staffCallActionSources.callId)
              )
            )
            .innerJoin(
              academyActionPlans,
              eq(academyActionPlans.id, staffCallActionSources.planId)
            )
            .leftJoin(
              academyActionAssignments,
              and(
                eq(academyActionAssignments.planId, academyActionPlans.id),
                eq(academyActionAssignments.agentId, staffCallParticipants.agentId)
              )
            )
            .where(inArray(staffCallActionSources.participantId, participantIds))
            .orderBy(asc(staffCallActionSources.participantId), asc(academyActionPlans.id))
            .limit(MAX_ACTION_LINKS + 1)
        : [];
      if (links.length > MAX_ACTION_LINKS)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This page has too many linked actions. Reduce the page size; no partial results are displayed.",
        });
      const actions = new Map<number, StaffCallOutcomeAction[]>();
      for (const link of links) {
        const action: StaffCallOutcomeAction = {
          planId: link.planId,
          title: link.title,
          instructions: link.instructions,
          planStatus: link.planStatus,
          assignmentStatus: link.assignmentStatus,
          dueAt: link.dueAt,
          overdue:
            link.planStatus === "published" &&
            (link.assignmentStatus === "assigned" ||
              link.assignmentStatus === "needs_revision") &&
            link.dueAt !== null &&
            link.dueAt < asOf,
        };
        const existing = actions.get(link.participantId) ?? [];
        existing.push(action);
        actions.set(link.participantId, existing);
      }
      // Retained attribution is independent of current calendar eligibility and
      // all non-date filters, focus, and pagination in the outcomes selection.
      const staffChoices = await tx
        .select({ id: staffCalls.hostUserId, name: host.name })
        .from(staffCalls)
        .leftJoin(host, eq(host.id, staffCalls.hostUserId))
        .where(dateSelection)
        .groupBy(staffCalls.hostUserId, host.name)
        .orderBy(asc(host.name), asc(staffCalls.hostUserId))
        .limit(MAX_STAFF_CHOICES + 1);
      if (staffChoices.length > MAX_STAFF_CHOICES)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This date range has too many staff choices. Reduce the date range; no partial results are displayed.",
        });
      return {
        actorId,
        selection: input,
        asOf,
        timezone: "Europe/London" as const,
        staffChoices: staffChoices.map(choice => ({
          id: choice.id,
          name: choice.name ?? "Former or unavailable host",
        })),
        counts,
        total,
        items: rows.map(row => ({
          ...row,
          agentName: row.agentName ?? "Former or unavailable agent",
          hostName: row.hostName ?? "Former or unavailable host",
          missingReport: Number(row.missingReport) === 1,
          actions: actions.get(row.participantId) ?? [],
        })),
        nextPage: offset + input.limit < total ? input.page + 1 : null,
      };
    },
    { isolationLevel: "repeatable read" }
  );
  // Independent live read: a role revoked during the snapshot withholds every row.
  await requireStaffCallActor(db, actorId, { manage: true, admin: true });
  return result;
}

/** Private detail for exactly one retained participant; never a booking-service read. */
export async function getStaffCallOutcomeDetail(
  actorId: number,
  raw: unknown
): Promise<StaffCallOutcomeDetail> {
  const parsed = staffCallOutcomeDetailInput.safeParse(raw);
  if (!parsed.success)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Choose a valid call outcome participant.",
    });
  const input = parsed.data;
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Call outcome detail is unavailable.",
    });
  await requireStaffCallActor(db, actorId, { manage: true, admin: true });
  const result = await db.transaction(
    async tx => {
      await requireStaffCallActor(tx, actorId, { manage: true, admin: true });
      const asOf = new Date();
      const [call] = await tx
        .select({
          id: staffCalls.id,
          hostUserId: staffCalls.hostUserId,
          hostName: host.name,
          reasonKey: staffCalls.reasonKey,
          reasonExplanation: staffCalls.reasonExplanation,
          startAt: staffCalls.startAt,
          endAt: staffCalls.endAt,
          status: staffCalls.status,
        })
        .from(staffCalls)
        .leftJoin(host, eq(host.id, staffCalls.hostUserId))
        .where(eq(staffCalls.id, input.callId))
        .limit(1);
      if (!call)
        throw new TRPCError({ code: "NOT_FOUND", message: "Call outcome participant not found." });
      const [participant] = await tx
        .select({
          id: staffCallParticipants.id,
          agentId: staffCallParticipants.agentId,
          name: agent.name,
          attendance: staffCallParticipants.attendance,
          outcome: staffCallParticipants.outcome,
          privateNotes: staffCallParticipants.privateNotes,
          sharedSummary: staffCallParticipants.sharedSummary,
          sharedAt: staffCallParticipants.sharedAt,
          status: staffCallParticipants.status,
        })
        .from(staffCallParticipants)
        .leftJoin(agent, eq(agent.id, staffCallParticipants.agentId))
        .where(and(
          eq(staffCallParticipants.callId, input.callId),
          eq(staffCallParticipants.id, input.participantId),
          eq(staffCallParticipants.agentId, input.agentId)
        ))
        .limit(1);
      if (!participant)
        throw new TRPCError({ code: "NOT_FOUND", message: "Call outcome participant not found." });
      // Scope before the bounded read: group siblings cannot consume the limit
      // or expose private audit snapshots through this participant's detail.
      const history = await tx
        .select({
          id: staffCallHistory.id,
          callId: staffCallHistory.callId,
          participantId: staffCallHistory.participantId,
          action: staffCallHistory.action,
          createdAt: staffCallHistory.createdAt,
        })
        .from(staffCallHistory)
        .where(and(
          eq(staffCallHistory.callId, input.callId),
          or(isNull(staffCallHistory.participantId), eq(staffCallHistory.participantId, input.participantId))
        ))
        .orderBy(desc(staffCallHistory.createdAt), desc(staffCallHistory.id))
        .limit(MAX_DETAIL_HISTORY + 1);
      return {
        actorId,
        asOf,
        call: { ...call, hostName: call.hostName ?? "Former or unavailable host" },
        participant: { ...participant, name: participant.name ?? "Former or unavailable agent" },
        history: history.slice(0, MAX_DETAIL_HISTORY),
        historyTruncated: history.length > MAX_DETAIL_HISTORY,
      };
    },
    { isolationLevel: "repeatable read" }
  );
  // A revoked administrator must not receive even the private detail snapshot.
  await requireStaffCallActor(db, actorId, { manage: true, admin: true });
  return result;
}
