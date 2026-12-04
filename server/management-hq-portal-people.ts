import { and, eq, gte, lt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  users,
  agentCrmProfiles,
  agentTeams,
  agentRecordMerges,
  agentStatusEvents,
  academyEnrollments,
  academyCourses,
  academyLessonProgress,
  academyLessons,
  academyModules,
  academyAssessmentAttempts,
} from "../drizzle/schema";
import {
  currentCrmMembership,
  currentCrmStatus,
  canonicalCrmMembership,
  CRM_MEMBERSHIP_OPTIONS,
} from "../shared/crm-list-filters";
import {
  addStaffWorkDays,
  staffWorkLondonDate,
  staffWorkLondonMidnight,
} from "../shared/staff-workload-periods";
import type {
  HqPortalPeopleInput,
  HqPortalPeopleResult,
  HqPeopleSection,
  HqPeopleList,
  HqPeoplePerson,
  HqPeopleMembership,
  HqPeopleMovements,
  HqPeopleNewMember,
  HqPeopleLearning,
  HqPeopleLearningPriority,
} from "../shared/management-hq-portal-people";
import { hqReadDeadline } from "./management-hq-read-deadline";
import { buildHqMembershipGrowth } from "../shared/management-hq-membership-growth";

export const hqPortalPeopleInput = z
  .object({
    year: z.number().int().min(2000).max(2100),
    month: z.number().int().min(1).max(12).optional(),
    mode: z.enum(["month", "week"]).optional(),
  })
  .strict();
export const HQ_PEOPLE_LIMITS = {
  persons: 5000,
  events: 10000,
  enrolments: 10000,
  progress: 50000,
  attempts: 50000,
  preview: 20,
} as const;
const DAY = 86_400_000;
const unavailable = (
  reason:
    | "SOURCE_UNAVAILABLE"
    | "ROW_LIMIT"
    | "PERIOD_NOT_STARTED" = "SOURCE_UNAVAILABLE"
): HqPeopleSection<never> => ({ status: "unavailable", data: null, reason });
const available = <T>(data: T): HqPeopleSection<T> => ({
  status: "available",
  data,
  reason: null,
});
function fail(): never {
  throw new Error("SOURCE_UNAVAILABLE");
}
function id(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    fail();
  return value;
}
function text(value: unknown, max = 255): string | null {
  if (value == null) return null;
  if (
    typeof value !== "string" ||
    value.length > max ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    fail();
  return value.trim() || null;
}
function time(value: unknown): number | null {
  if (value == null) return null;
  if (!(value instanceof Date) && typeof value !== "string") fail();
  const result = new Date(value as string | Date).getTime();
  if (!Number.isFinite(result)) fail();
  return result;
}
function iso(value: number | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}
/** Deliberately no account-created fallback, locale guessing or migration-date inference. */
export function hqPeopleJoinDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
    ? value
    : null;
}
function bounded<T>(rows: T[], cap: number): T[] {
  if (!Array.isArray(rows)) fail();
  if (rows.length > cap) throw new Error("ROW_LIMIT");
  return rows;
}
function preview<T>(rows: T[]): HqPeopleList<T> {
  return {
    rows: rows.slice(0, 20),
    total: rows.length,
    limit: 20,
    truncated: rows.length > 20,
  };
}
function bucket(values: string[]) {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return Array.from(counts.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, count]) => ({ key, count }));
}
function tierLabel(raw: string | null): string {
  const value = canonicalCrmMembership(raw);
  return value === "unknown"
    ? raw!
    : CRM_MEMBERSHIP_OPTIONS.find(item => item.value === value)!.label;
}
export function hqPeoplePeriod(
  raw: HqPortalPeopleInput,
  now: Date
): HqPortalPeopleResult["period"] {
  const input = hqPortalPeopleInput.parse(raw);
  if (!Number.isFinite(now.getTime())) fail();
  const today = staffWorkLondonDate(now);
  const mode = input.mode ?? "month";
  let rangeStart: string, calendarEnd: string;
  if (mode === "week") {
    // No arbitrary historical-week inference from year/month. Current London week only.
    if (
      input.year !== Number(today.slice(0, 4)) ||
      (input.month !== undefined && input.month !== Number(today.slice(5, 7)))
    )
      throw new Error("Choose the current London year/month for week mode.");
    const weekday = new Date(`${today}T00:00:00.000Z`).getUTCDay();
    rangeStart = addStaffWorkDays(today, -((weekday + 6) % 7));
    calendarEnd = addStaffWorkDays(rangeStart, 7);
  } else {
    rangeStart = `${input.year}-${String(input.month ?? 1).padStart(2, "0")}-01`;
    calendarEnd =
      input.month && input.month < 12
        ? `${input.year}-${String(input.month + 1).padStart(2, "0")}-01`
        : `${input.year + 1}-01-01`;
  }
  const calendarCutoff = staffWorkLondonMidnight(calendarEnd).getTime();
  const partial = calendarCutoff > now.getTime();
  return {
    year: input.year,
    month: input.month ?? null,
    mode,
    rangeStart,
    rangeEnd:
      partial && rangeStart <= today ? addStaffWorkDays(today, 1) : calendarEnd,
    timezone: "Europe/London",
    cutoffAt: new Date(Math.min(calendarCutoff, now.getTime())).toISOString(),
    partial,
  };
}

export interface HqPeopleDirectoryRow {
  userId: number;
  uniqueAgentId: string | null;
  name: string | null;
  membershipTier: string | null;
  agentStatus: string | null;
  portalStatus: string | null;
  dateJoined: string | null;
  teamId: number | null;
  linkedTeamId: number | null;
  teamTier: string | null;
}
interface Person extends HqPeoplePerson {
  status: string;
  dateJoined: string | null;
  teamId: number | null;
  linkedTeamId: number | null;
  teamTier: string | null;
}
/** Uses the existing editable CRM membership/status resolver, not signatures or subscription price. */
export function buildHqPeopleDirectory(raw: HqPeopleDirectoryRow[]): Person[] {
  bounded(raw, HQ_PEOPLE_LIMITS.persons);
  const persons = new Map<number, Person>();
  for (const row of raw) {
    const userId = id(row.userId),
      teamId = row.teamId == null ? null : id(row.teamId);
    const linkedTeamId = row.linkedTeamId == null ? null : id(row.linkedTeamId);
    if (linkedTeamId !== null && linkedTeamId !== teamId) fail();
    const tier = text(row.membershipTier, 100),
      teamTier = text(row.teamTier, 100);
    const agent = {
      portalStatus: text(row.portalStatus, 50),
      crmProfile: {
        membershipTier: tier,
        teamId,
        agentStatus: text(row.agentStatus, 50),
      },
    };
    const resolved = currentCrmMembership(
      agent,
      linkedTeamId === null
        ? []
        : [{ id: linkedTeamId, membershipTier: teamTier }]
    );
    const person: Person = {
      userId,
      uniqueAgentId: text(row.uniqueAgentId, 20),
      name: text(row.name) ?? `Agent ${userId}`,
      tier: resolved.value === "unset" ? null : resolved.label,
      tierSource: resolved.value === "unset" ? "unknown" : resolved.source,
      href: `/crm/agents?agent=${userId}`,
      status: currentCrmStatus(agent),
      dateJoined: hqPeopleJoinDate(row.dateJoined),
      teamId,
      linkedTeamId,
      teamTier,
    };
    const existing = persons.get(userId);
    if (existing && JSON.stringify(existing) !== JSON.stringify(person)) fail();
    persons.set(userId, person);
  }
  const agentIds = new Set<string>();
  for (const person of Array.from(persons.values())) {
    if (person.uniqueAgentId && agentIds.has(person.uniqueAgentId)) fail();
    if (person.uniqueAgentId) agentIds.add(person.uniqueAgentId);
  }
  return Array.from(persons.values());
}
function personData(p: Person): HqPeoplePerson {
  return {
    userId: p.userId,
    uniqueAgentId: p.uniqueAgentId,
    name: p.name,
    tier: p.tier,
    tierSource: p.tierSource,
    href: p.href,
  };
}
export function buildHqPeopleMembership(persons: Person[]): HqPeopleMembership {
  const members = persons.filter(p =>
    ["active", "paused", "in_notice"].includes(p.status)
  );
  const groups = new Map<number, string>();
  for (const p of members)
    if (p.linkedTeamId !== null)
      groups.set(p.linkedTeamId, tierLabel(p.teamTier));
  // Unrecognised saved tiers are preserved, but never let high-cardinality
  // free text turn a management summary into an unbounded detail payload.
  bounded(bucket(members.map(p => p.tier ?? "Not set")), 100);
  bounded(bucket(Array.from(groups.values())), 100);
  return {
    basis: "current_crm_persons",
    totalPersons: persons.length,
    statuses: bucket(persons.map(p => p.status)).map(r => ({
      status: r.key,
      count: r.count,
    })),
    tiers: bucket(members.map(p => p.tier ?? "Not set")).map(r => ({
      tier: r.key,
      count: r.count,
    })),
    linkedGroups: groups.size,
    ungroupedPersons: members.filter(p => p.teamId === null).length,
    missingLinkedGroups: members.filter(
      p => p.teamId !== null && p.linkedTeamId === null
    ).length,
    groupsByTier: bucket(Array.from(groups.values())).map(r => ({
      tier: r.key,
      count: r.count,
    })),
    warnings: [
      "Current CRM-linked agent persons, not paying accounts, subscriptions or historical member stocks. Tier/group breakdown includes active, paused and in-notice persons; exempt secondaries remain persons.",
      "Saved CRM tier wins; linked team is only a fallback when unset. Current CRM records may be stale. Linked groups are not verified paying accounts; ungrouped persons are not inferred Solo accounts.",
      "Archived merged users and staff are excluded. Reads are bounded source observations, not a cross-workflow point-in-time snapshot.",
    ],
  };
}
function joins(
  persons: Person[],
  period: HqPortalPeopleResult["period"]
): Person[] {
  return persons.filter(
    p =>
      p.dateJoined !== null &&
      p.dateJoined >= period.rangeStart &&
      p.dateJoined < period.rangeEnd &&
      p.dateJoined <= staffWorkLondonDate(new Date(period.cutoffAt))
  );
}
export function buildHqPeopleNewMembers(
  persons: Person[],
  period: HqPortalPeopleResult["period"]
): HqPeopleList<HqPeopleNewMember> {
  return preview(
    joins(persons, period)
      .sort(
        (a, b) =>
          b.dateJoined!.localeCompare(a.dateJoined!) || a.userId - b.userId
      )
      .map(p => ({
        ...personData(p),
        dateJoined: p.dateJoined!,
        currentStatus: p.status,
      }))
  );
}
export interface HqPeopleStatusRow {
  id: number;
  userId: number;
  fromStatus: string | null;
  toStatus: string;
  createdAt: Date | string | null;
}
export function buildHqPeopleMovements(
  persons: Person[],
  raw: HqPeopleStatusRow[],
  period: HqPortalPeopleResult["period"]
): HqPeopleMovements {
  bounded(raw, HQ_PEOPLE_LIMITS.events);
  const people = new Set(persons.map(p => p.userId)),
    seen = new Set<number>();
  const notices: number[] = [],
    cancellations: number[] = [];
  const start = staffWorkLondonMidnight(period.rangeStart).getTime(),
    end = new Date(period.cutoffAt).getTime();
  for (const row of raw) {
    const eventId = id(row.id),
      userId = id(row.userId);
    if (seen.has(eventId)) continue;
    seen.add(eventId);
    const at = time(row.createdAt),
      to = text(row.toStatus, 50),
      from = text(row.fromStatus, 50);
    if (
      !people.has(userId) ||
      at === null ||
      at < start ||
      at >= end ||
      from === to
    )
      continue;
    if (to === "in_notice") notices.push(userId);
    if (to === "cancelled") cancellations.push(userId);
  }
  return {
    basis: "recorded_dates_not_retention",
    joinedPersons: joins(persons, period).length,
    missingOrInvalidJoinDate: persons.filter(p => p.dateJoined === null).length,
    noticeEvents: notices.length,
    noticePersons: new Set(notices).size,
    cancellationEvents: cancellations.length,
    cancellationPersons: new Set(cancellations).size,
    comparison: null,
    warnings: [
      "Joins use explicit valid YYYY-MM-DD CRM dateJoined only, never account creation or an active-status event; first joins versus reinstatements are not certified.",
      "Notices and cancellation status transitions are separate recorded events dated by event createdAt. Notice is not departure; cancellation is not verified effective departure. Repeated transitions can concern one person.",
      "No retention, churn or prior-period trend: historical completeness is unverified and profile dates may change. Timestamp events stop at cutoffAt; date-only joins include today's London date. Missing/invalid join dates are excluded.",
    ],
  };
}

export interface HqPeopleEnrolmentRow {
  id: number;
  agentId: number;
  courseId: number;
  title: string;
  courseStatus: string;
  status: string;
  enrolledAt: Date | string | null;
  startedAt: Date | string | null;
  completedAt: Date | string | null;
}
export interface HqPeopleProgressRow {
  id: number;
  enrollmentId: number;
  lessonId: number;
  title: string;
  startedAt: Date | string | null;
  lastViewedAt: Date | string | null;
  lastActivityAt: Date | string | null;
  completedAt: Date | string | null;
}
export interface HqPeopleAttemptRow {
  id: number;
  enrollmentId: number;
  status: string;
  takenAt: Date | string | null;
}
export function buildHqPeopleLearning(
  persons: Person[],
  rawEnrolments: HqPeopleEnrolmentRow[],
  rawProgress: HqPeopleProgressRow[],
  rawAttempts: HqPeopleAttemptRow[],
  now: Date
): HqPeopleLearning {
  bounded(rawEnrolments, HQ_PEOPLE_LIMITS.enrolments);
  bounded(rawProgress, HQ_PEOPLE_LIMITS.progress);
  bounded(rawAttempts, HQ_PEOPLE_LIMITS.attempts);
  const people = new Map(persons.map(p => [p.userId, p]));
  const enrolments = new Map<number, HqPeopleEnrolmentRow>();
  const byPerson = new Map<number, HqPeopleEnrolmentRow[]>();
  for (const row of rawEnrolments) {
    const enrollmentId = id(row.id);
    id(row.agentId);
    id(row.courseId);
    text(row.title);
    text(row.courseStatus, 30);
    if (
      !["assigned", "in_progress", "completed", "waived"].includes(row.status)
    )
      fail();
    if (enrolments.has(enrollmentId)) fail();
    if (!people.has(row.agentId)) continue;
    time(row.enrolledAt);
    time(row.startedAt);
    time(row.completedAt);
    enrolments.set(enrollmentId, row);
    const entries = byPerson.get(row.agentId) ?? [];
    entries.push(row);
    byPerson.set(row.agentId, entries);
  }
  const progressByEnrollment = new Map<number, HqPeopleProgressRow[]>(),
    attemptsByEnrollment = new Map<number, HqPeopleAttemptRow[]>();
  const progressKeys = new Set<string>(),
    attemptIds = new Set<number>();
  let completedLessons = 0,
    awaitingMarkingAttempts = 0,
    feedbackPendingAttempts = 0;
  for (const row of rawProgress) {
    id(row.id);
    id(row.enrollmentId);
    id(row.lessonId);
    text(row.title);
    if (!enrolments.has(row.enrollmentId)) continue;
    const key = `${row.enrollmentId}:${row.lessonId}`;
    if (progressKeys.has(key)) fail();
    progressKeys.add(key);
    [
      row.startedAt,
      row.lastViewedAt,
      row.lastActivityAt,
      row.completedAt,
    ].forEach(time);
    const completedAt = time(row.completedAt);
    if (completedAt !== null && completedAt <= now.getTime())
      completedLessons++;
    const rows = progressByEnrollment.get(row.enrollmentId) ?? [];
    rows.push(row);
    progressByEnrollment.set(row.enrollmentId, rows);
  }
  for (const row of rawAttempts) {
    const attemptId = id(row.id);
    id(row.enrollmentId);
    text(row.status, 40);
    time(row.takenAt);
    if (!enrolments.has(row.enrollmentId)) continue;
    if (attemptIds.has(attemptId)) fail();
    attemptIds.add(attemptId);
    if (row.status === "awaiting_marking") awaitingMarkingAttempts++;
    if (row.status === "feedback_pending") feedbackPendingAttempts++;
    const rows = attemptsByEnrollment.get(row.enrollmentId) ?? [];
    rows.push(row);
    attemptsByEnrollment.set(row.enrollmentId, rows);
  }
  const stalled: HqPeopleLearningPriority[] = [];
  let missingEnrolmentDates = 0;
  for (const [agentId, entries] of Array.from(byPerson.entries())) {
    const person = people.get(agentId)!;
    const open = entries.filter(
      e =>
        ["assigned", "in_progress"].includes(e.status) &&
        e.courseStatus === "published"
    );
    if (!open.length || !["active", "in_notice"].includes(person.status))
      continue;
    const anchors = open
      .map(e => time(e.enrolledAt))
      .filter((t): t is number => t !== null && t <= now.getTime());
    // Missing dates cannot establish a 14-day stall. Never use dateJoined as an enrolment anchor.
    if (anchors.length !== open.length) {
      missingEnrolmentDates++;
      continue;
    }
    const activities: number[] = [];
    let latestLesson: HqPeopleLearningPriority["latestCompletedLesson"] = null;
    let latestCourse: HqPeopleLearningPriority["latestCompletedCourse"] = null;
    let personCompletedLessons = 0;
    for (const enrollment of entries) {
      const started = time(enrollment.startedAt);
      if (started !== null && started <= now.getTime())
        activities.push(started);
      const completed = time(enrollment.completedAt);
      if (
        enrollment.status === "completed" &&
        completed !== null &&
        completed <= now.getTime() &&
        (!latestCourse ||
          completed > Date.parse(latestCourse.completedAt) ||
          (completed === Date.parse(latestCourse.completedAt) &&
            enrollment.courseId < latestCourse.id))
      )
        latestCourse = {
          id: enrollment.courseId,
          title: text(enrollment.title) ?? `Course ${enrollment.courseId}`,
          completedAt: iso(completed)!,
        };
      for (const row of progressByEnrollment.get(enrollment.id) ?? []) {
        for (const value of [
          row.startedAt,
          row.lastViewedAt,
          row.lastActivityAt,
        ]) {
          const at = time(value);
          if (at !== null && at <= now.getTime()) activities.push(at);
        }
        const at = time(row.completedAt);
        if (at !== null && at <= now.getTime()) {
          personCompletedLessons++;
          if (
            !latestLesson ||
            at > Date.parse(latestLesson.completedAt) ||
            (at === Date.parse(latestLesson.completedAt) &&
              row.lessonId < latestLesson.id)
          )
            latestLesson = {
              id: row.lessonId,
              title: text(row.title) ?? `Lesson ${row.lessonId}`,
              completedAt: iso(at)!,
            };
        }
      }
      for (const row of attemptsByEnrollment.get(enrollment.id) ?? []) {
        const at = time(row.takenAt);
        if (at !== null && at <= now.getTime()) activities.push(at);
      }
    }
    // Progress has four activity fields per row: do not spread cap-sized
    // arrays into function arguments (the engine argument limit is smaller).
    const lastActivity = activities.length
      ? activities.reduce((latest, at) => Math.max(latest, at), -Infinity)
      : null;
    const earliestEnrolment = anchors.reduce(
      (earliest, at) => Math.min(earliest, at),
      Infinity
    );
    const anchor = Math.max(earliestEnrolment, lastActivity ?? -Infinity);
    const inactiveDays = Math.floor((now.getTime() - anchor) / DAY);
    if (inactiveDays < 14) continue;
    stalled.push({
      ...personData(person),
      href: `${person.href}&tab=academy`,
      lastActivityAt: iso(lastActivity),
      inactiveDays,
      openEnrolments: open.length,
      completedLessons: personCompletedLessons,
      latestCompletedLesson: latestLesson,
      latestCompletedCourse: latestCourse,
      completionEvidence: "recorded_may_include_migration_or_staff_credit",
    });
  }
  stalled.sort(
    (a, b) => b.inactiveDays - a.inactiveDays || a.userId - b.userId
  );
  const entries = Array.from(enrolments.values());
  return {
    basis: "current_recorded_learning",
    enrolments: {
      total: entries.length,
      uniqueLearners: byPerson.size,
      assigned: entries.filter(e => e.status === "assigned").length,
      inProgress: entries.filter(e => e.status === "in_progress").length,
      completed: entries.filter(e => e.status === "completed").length,
      waived: entries.filter(e => e.status === "waived").length,
    },
    progress: { records: progressKeys.size, completedLessons },
    assessments: {
      attempts: attemptIds.size,
      awaitingMarkingAttempts,
      feedbackPendingAttempts,
    },
    stalledLearners: preview(stalled),
    stallDays: 14,
    warnings: [
      "Current retained enrolments/progress for CRM-linked agent persons, including archived courses in totals. Not historical learning cohorts, curriculum completion percentages or commercial activation.",
      "Stalled = current active/in-notice person with an open published-course enrolment and no recorded learning activity for 14 elapsed days (or 14 days since enrolment if none). Recently enrolled persons are not inferred stalled from their join date. This is a follow-up priority, not proven inactivity.",
      "Lesson/course completion timestamps and activity can include migration or staff credit; original learning history is not certified. Completed/waived enrolments are not open. Assessment figures count retained attempts, not actionable feedback or unique learners.",
      `Persons omitted from stall decisions because open enrolment dates are missing/future: ${missingEnrolmentDates}. Latest completed items may be from archived courses/lessons.`,
    ],
  };
}

export interface HqPortalPeopleOptions {
  db: any;
  guard: () => Promise<void>;
  now?: () => Date;
}
/** No global DB accessor, providers, academy router, writes, cache, or per-person queries. */
export async function readHqPortalPeople(
  raw: HqPortalPeopleInput,
  options: HqPortalPeopleOptions
): Promise<HqPortalPeopleResult> {
  const asOf = options.now?.() ?? new Date(),
    period = hqPeoplePeriod(raw, asOf);
  let denied: { error: unknown } | null = null;
  const guard = async () => {
    try {
      await options.guard();
    } catch (error) {
      denied ??= { error };
    }
    if (denied) throw denied.error;
  };
  await guard();
  const query = async <T>(
    work: () => Promise<T[]> | any,
    limit: number
  ): Promise<T[]> => {
    await guard();
    try {
      return bounded(
        await hqReadDeadline<T[]>(async () => await work()),
        limit
      );
    } finally {
      await guard();
    }
  };
  const section = async <T>(
    work: () => Promise<T>
  ): Promise<HqPeopleSection<T>> => {
    try {
      const value = await work();
      await guard();
      return available(value);
    } catch (error) {
      await guard();
      return unavailable(
        error instanceof Error && error.message === "ROW_LIMIT"
          ? "ROW_LIMIT"
          : "SOURCE_UNAVAILABLE"
      );
    }
  };
  const currentAgents = and(
    eq(users.role, "agent"),
    sql`(${users.suspensionReason} IS NULL OR ${users.suspensionReason} NOT LIKE 'merged_into:%')`,
    sql`NOT EXISTS (SELECT 1 FROM ${agentRecordMerges} WHERE ${agentRecordMerges.sourceUserId} = ${users.id})`
  );
  // One bounded directory projection is reused by all sections. No emails, notes, answers or payment details.
  let persons: Person[] | null = null;
  const membership = await section(async () => {
    const rows = await query<HqPeopleDirectoryRow>(
      () =>
        options.db
          .select({
            userId: users.id,
            name: users.name,
            uniqueAgentId: agentCrmProfiles.uniqueAgentId,
            membershipTier: agentCrmProfiles.membershipTier,
            agentStatus: agentCrmProfiles.agentStatus,
            portalStatus: users.portalStatus,
            dateJoined: agentCrmProfiles.dateJoined,
            teamId: agentCrmProfiles.teamId,
            linkedTeamId: agentTeams.id,
            teamTier: agentTeams.membershipTier,
          })
          .from(users)
          .innerJoin(agentCrmProfiles, eq(agentCrmProfiles.userId, users.id))
          .leftJoin(agentTeams, eq(agentTeams.id, agentCrmProfiles.teamId))
          .where(currentAgents)
          .orderBy(users.id)
          .limit(HQ_PEOPLE_LIMITS.persons + 1),
      HQ_PEOPLE_LIMITS.persons
    );
    persons = buildHqPeopleDirectory(rows);
    return buildHqPeopleMembership(persons);
  });
  const periodStarted = period.rangeStart <= staffWorkLondonDate(asOf);
  const newMembers = !periodStarted
    ? unavailable("PERIOD_NOT_STARTED")
    : persons
      ? available(buildHqPeopleNewMembers(persons, period))
      : unavailable(
          membership.status === "unavailable"
            ? membership.reason
            : "SOURCE_UNAVAILABLE"
        );
  const movements = !periodStarted
    ? unavailable("PERIOD_NOT_STARTED")
    : !persons
      ? unavailable(
          membership.status === "unavailable"
            ? membership.reason
            : "SOURCE_UNAVAILABLE"
        )
      : await section(async () => {
          const rows = await query<HqPeopleStatusRow>(
            () =>
              options.db
                .select({
                  id: agentStatusEvents.id,
                  userId: agentStatusEvents.userId,
                  fromStatus: agentStatusEvents.fromStatus,
                  toStatus: agentStatusEvents.toStatus,
                  createdAt: agentStatusEvents.createdAt,
                })
                .from(agentStatusEvents)
                .innerJoin(users, eq(users.id, agentStatusEvents.userId))
                .where(
                  and(
                    currentAgents,
                    sql`${agentStatusEvents.toStatus} IN ('in_notice','cancelled')`,
                    gte(
                      agentStatusEvents.createdAt,
                      staffWorkLondonMidnight(period.rangeStart)
                    ),
                    lt(agentStatusEvents.createdAt, new Date(period.cutoffAt))
                  )
                )
                .orderBy(agentStatusEvents.id)
                .limit(HQ_PEOPLE_LIMITS.events + 1),
            HQ_PEOPLE_LIMITS.events
          );
          return buildHqPeopleMovements(persons!, rows, period);
        });
  const learning = !persons
    ? unavailable(
        membership.status === "unavailable"
          ? membership.reason
          : "SOURCE_UNAVAILABLE"
      )
    : await section(async () => {
        const enrolments = await query<HqPeopleEnrolmentRow>(
          () =>
            options.db
              .select({
                id: academyEnrollments.id,
                agentId: academyEnrollments.agentId,
                courseId: academyEnrollments.courseId,
                title: academyCourses.title,
                courseStatus: academyCourses.status,
                status: academyEnrollments.status,
                enrolledAt: academyEnrollments.enrolledAt,
                startedAt: academyEnrollments.startedAt,
                completedAt: academyEnrollments.completedAt,
              })
              .from(academyEnrollments)
              .innerJoin(
                academyCourses,
                eq(academyCourses.id, academyEnrollments.courseId)
              )
              .innerJoin(users, eq(users.id, academyEnrollments.agentId))
              .innerJoin(
                agentCrmProfiles,
                eq(agentCrmProfiles.userId, users.id)
              )
              .where(currentAgents)
              .orderBy(academyEnrollments.id)
              .limit(HQ_PEOPLE_LIMITS.enrolments + 1),
          HQ_PEOPLE_LIMITS.enrolments
        );
        if (!enrolments.length)
          return buildHqPeopleLearning(persons!, [], [], [], asOf);
        const progress = await query<HqPeopleProgressRow>(
          () =>
            options.db
              .select({
                id: academyLessonProgress.id,
                enrollmentId: academyLessonProgress.enrollmentId,
                lessonId: academyLessonProgress.lessonId,
                title: academyLessons.title,
                startedAt: academyLessonProgress.startedAt,
                lastViewedAt: academyLessonProgress.lastViewedAt,
                lastActivityAt: academyLessonProgress.lastActivityAt,
                completedAt: academyLessonProgress.completedAt,
              })
              .from(academyLessonProgress)
              .innerJoin(
                academyEnrollments,
                eq(academyEnrollments.id, academyLessonProgress.enrollmentId)
              )
              .innerJoin(
                academyLessons,
                eq(academyLessons.id, academyLessonProgress.lessonId)
              )
              .innerJoin(
                academyModules,
                and(
                  eq(academyModules.id, academyLessons.moduleId),
                  eq(academyModules.courseId, academyEnrollments.courseId)
                )
              )
              .innerJoin(users, eq(users.id, academyEnrollments.agentId))
              .innerJoin(
                agentCrmProfiles,
                eq(agentCrmProfiles.userId, users.id)
              )
              .where(currentAgents)
              .orderBy(academyLessonProgress.id)
              .limit(HQ_PEOPLE_LIMITS.progress + 1),
          HQ_PEOPLE_LIMITS.progress
        );
        const attempts = await query<HqPeopleAttemptRow>(
          () =>
            options.db
              .select({
                id: academyAssessmentAttempts.id,
                enrollmentId: academyAssessmentAttempts.enrollmentId,
                status: academyAssessmentAttempts.status,
                takenAt: academyAssessmentAttempts.takenAt,
              })
              .from(academyAssessmentAttempts)
              .innerJoin(
                academyEnrollments,
                eq(
                  academyEnrollments.id,
                  academyAssessmentAttempts.enrollmentId
                )
              )
              .innerJoin(users, eq(users.id, academyEnrollments.agentId))
              .innerJoin(
                agentCrmProfiles,
                eq(agentCrmProfiles.userId, users.id)
              )
              .where(currentAgents)
              .orderBy(academyAssessmentAttempts.id)
              .limit(HQ_PEOPLE_LIMITS.attempts + 1),
          HQ_PEOPLE_LIMITS.attempts
        );
        return buildHqPeopleLearning(
          persons!,
          enrolments,
          progress,
          attempts,
          asOf
        );
      });
  // Directory-only analysis: no additional event ranges, providers or queries.
  // A failure here must not invalidate membership, movements or learning.
  const { partial: _partial, ...growthPeriod } = period;
  const growth = persons
    ? await section(async () => buildHqMembershipGrowth(persons!, growthPeriod))
    : unavailable(
        membership.status === "unavailable"
          ? membership.reason
          : "SOURCE_UNAVAILABLE"
      );
  const result: HqPortalPeopleResult = {
    asOf: asOf.toISOString(),
    period,
    membership,
    movements,
    newMembers,
    learning,
    growth,
  };
  await guard();
  // Optional analysis may not push an otherwise valid base response over its
  // existing byte ceiling. Omission is explicit unknown to older/new adapters.
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > 65536)
    delete result.growth;
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > 65536) fail();
  await guard();
  return result;
}
