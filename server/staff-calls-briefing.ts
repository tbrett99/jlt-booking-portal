import { TRPCError } from "@trpc/server";
import { and, count, desc, eq, inArray, isNotNull, lt, ne } from "drizzle-orm";
import { z } from "zod";
import {
  academyActionAssignments,
  academyActionPlans,
  academyCourses,
  academyEnrollments,
  academyLessonProgress,
  academyLessons,
  academyModules,
  agentCrmProfiles,
  agentEmails,
  agentEngagementInteractions,
  agentTeams,
  bookings,
  staffCallParticipants,
  staffCalls,
  users,
  type StaffCall,
  type StaffCallParticipant,
} from "../drizzle/schema";
import {
  currentCrmMembership,
  currentCrmStatus,
} from "../shared/crm-list-filters";
import { getDb } from "./db";
import {
  requireStaffCallActor,
  staffCallCurrentAgentFilter,
  type StaffCallDb,
} from "./staff-calls-service";

export const staffCallParticipantBriefingInput = z
  .object({
    callId: z.number().int().positive().safe(),
    participantId: z.number().int().positive().safe(),
  })
  .strict();

type BriefingInput = z.infer<typeof staffCallParticipantBriefingInput>;
export interface StaffCallParticipantBriefing {
  actorId: number;
  callId: number;
  participantId: number;
  agentId: number;
  access: "admin" | "engagement";
  agent: {
    name: string | null;
    lastSignedIn: Date | null;
    uniqueAgentId: string | null;
    businessName: string | null;
  };
  membership: null | {
    value: string;
    label: string;
    source: "crm" | "team";
    status: string;
    trainingStage: string | null;
    dateJoined: Date | null;
  };
  previousCalls: Array<{
    id: number;
    startAt: Date;
    reasonKey: string;
    status: StaffCall["status"];
    attendance: StaffCallParticipant["attendance"];
    outcome: StaffCallParticipant["outcome"];
    privateNotes: string | null;
    hostName: string | null;
  }>;
  bookings: null | {
    total: number;
    recent: Array<{
      id: number;
      createdAt: Date;
      departureDate: Date | null;
      destination: string | null;
      currentStage: string;
      reference: string | null;
    }>;
  };
  communications: {
    engagement: Array<{
      id: number;
      channel: string;
      summary: string;
      outcome: string | null;
      occurredAt: Date;
    }>;
    emails: null | Array<{
      id: number;
      subject: string;
      status: "sent" | "failed";
      sentAt: Date;
    }>;
  };
  academy: {
    enrollments: Array<{ id: number; courseTitle: string; status: string }>;
    lastCompletedLesson: null | {
      lessonId: number;
      lessonTitle: string;
      moduleTitle: string;
      courseTitle: string;
      completedAt: Date;
    };
    actions: Array<{
      id: number;
      title: string;
      status: string;
      dueAt: Date | null;
    }>;
  };
}

type ReadDb = Pick<StaffCallDb, "select">;
interface BriefingDependencies {
  database?: () => ReadDb | null | Promise<ReadDb | null>;
  now?: () => Date;
}
const forbidden = () =>
  new TRPCError({
    code: "FORBIDDEN",
    message: "Participant briefing access changed or is unavailable",
  });

// CRM dateJoined is a varchar, not a timestamp. Invalid legacy strings are not dates.
function joinedDate(value: string | null | undefined): Date | null {
  if (!value?.trim()) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/** Only SELECT is available to this reader; there are no provider or appointment operations. */
export function createStaffCallBriefing(deps: BriefingDependencies = {}) {
  return async function participantBriefing(
    actorId: number,
    raw: BriefingInput
  ): Promise<StaffCallParticipantBriefing> {
    const input = staffCallParticipantBriefingInput.parse(raw);
    const db = await (deps.database ?? getDb)();
    if (!db)
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Participant briefing storage is unavailable",
      });
    let bound:
      | { agentId: number; hostUserId: number; access: "admin" | "engagement" }
      | undefined;
    let denial: unknown;
    let denied = false;
    const guard = async () => {
      if (denied) throw denial;
      try {
        // The authority helper itself only selects; never trust the browser/session role.
        const actor = await requireStaffCallActor(db as StaffCallDb, actorId, {
          manage: true,
        });
        const [scope] = await db
          .select({
            callId: staffCalls.id,
            hostUserId: staffCalls.hostUserId,
            participantId: staffCallParticipants.id,
            agentId: staffCallParticipants.agentId,
          })
          .from(staffCalls)
          .innerJoin(
            staffCallParticipants,
            eq(staffCallParticipants.callId, staffCalls.id)
          )
          .where(
            and(
              eq(staffCalls.id, input.callId),
              eq(staffCallParticipants.id, input.participantId)
            )
          )
          .limit(1);
        if (!scope)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Call participant not found",
          });
        if (!actor.isAdmin && scope.hostUserId !== actor.id) throw forbidden();
        const access = actor.isAdmin
          ? ("admin" as const)
          : ("engagement" as const);
        if (
          bound &&
          (scope.agentId !== bound.agentId ||
            scope.hostUserId !== bound.hostUserId ||
            access !== bound.access)
        )
          throw forbidden();
        if (!actor.isAdmin) {
          const [eligible] = await db
            .select({ id: users.id })
            .from(users)
            .where(
              and(eq(users.id, scope.agentId), staffCallCurrentAgentFilter())
            )
            .limit(1);
          if (!eligible) throw forbidden();
        }
        return { agentId: scope.agentId, hostUserId: scope.hostUserId, access };
      } catch (error) {
        denied = true;
        denial = error;
        throw error;
      }
    };
    bound = await guard();
    const { agentId, access } = bound;
    const admin = access === "admin";
    const [agent] = await db
      .select({ name: users.name, lastSignedIn: users.lastSignedIn })
      .from(users)
      .where(eq(users.id, agentId))
      .limit(1);
    if (!agent)
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Call participant not found",
      });

    // Raw mixed call statuses and this person's notes only; never a group roster or meeting URL.
    const previousCalls = await db
      .select({
        id: staffCalls.id,
        startAt: staffCalls.startAt,
        reasonKey: staffCalls.reasonKey,
        status: staffCalls.status,
        attendance: staffCallParticipants.attendance,
        outcome: staffCallParticipants.outcome,
        privateNotes: staffCallParticipants.privateNotes,
        hostName: users.name,
      })
      .from(staffCalls)
      .innerJoin(
        staffCallParticipants,
        and(
          eq(staffCallParticipants.callId, staffCalls.id),
          eq(staffCallParticipants.agentId, agentId)
        )
      )
      .leftJoin(users, eq(users.id, staffCalls.hostUserId))
      .where(
        and(
          ne(staffCalls.id, input.callId),
          lt(staffCalls.startAt, (deps.now ?? (() => new Date()))()),
          admin ? undefined : eq(staffCalls.hostUserId, actorId)
        )
      )
      .orderBy(desc(staffCalls.startAt), desc(staffCalls.id))
      .limit(5);
    const engagement = await db
      .select({
        id: agentEngagementInteractions.id,
        channel: agentEngagementInteractions.channel,
        summary: agentEngagementInteractions.summary,
        outcome: agentEngagementInteractions.outcome,
        occurredAt: agentEngagementInteractions.occurredAt,
      })
      .from(agentEngagementInteractions)
      .where(eq(agentEngagementInteractions.agentId, agentId))
      .orderBy(
        desc(agentEngagementInteractions.occurredAt),
        desc(agentEngagementInteractions.id)
      )
      .limit(5);
    const enrollments = await db
      .select({
        id: academyEnrollments.id,
        courseTitle: academyCourses.title,
        status: academyEnrollments.status,
      })
      .from(academyEnrollments)
      .innerJoin(
        academyCourses,
        eq(academyCourses.id, academyEnrollments.courseId)
      )
      .where(
        and(
          eq(academyEnrollments.agentId, agentId),
          ne(academyCourses.status, "archived")
        )
      )
      .orderBy(desc(academyEnrollments.enrolledAt), desc(academyEnrollments.id))
      .limit(5);
    // Staff history includes retained archived titles, across every enrollment.
    // Only completedAt records completion; views, acknowledgements and course status do not.
    const [lastCompletedLesson] = await db
      .select({
        lessonId: academyLessons.id,
        lessonTitle: academyLessons.title,
        moduleTitle: academyModules.title,
        courseTitle: academyCourses.title,
        completedAt: academyLessonProgress.completedAt,
      })
      .from(academyLessonProgress)
      .innerJoin(
        academyEnrollments,
        eq(academyLessonProgress.enrollmentId, academyEnrollments.id)
      )
      .innerJoin(
        academyLessons,
        eq(academyLessonProgress.lessonId, academyLessons.id)
      )
      .innerJoin(
        academyModules,
        and(
          eq(academyLessons.moduleId, academyModules.id),
          eq(academyModules.courseId, academyEnrollments.courseId)
        )
      )
      .innerJoin(
        academyCourses,
        eq(academyCourses.id, academyEnrollments.courseId)
      )
      .where(
        and(
          eq(academyEnrollments.agentId, agentId),
          isNotNull(academyLessonProgress.completedAt)
        )
      )
      .orderBy(
        desc(academyLessonProgress.completedAt),
        desc(academyLessonProgress.id)
      )
      .limit(1);
    const actions = await db
      .select({
        id: academyActionAssignments.id,
        title: academyActionPlans.title,
        status: academyActionAssignments.status,
        dueAt: academyActionAssignments.dueAt,
      })
      .from(academyActionAssignments)
      .innerJoin(
        academyActionPlans,
        eq(academyActionPlans.id, academyActionAssignments.planId)
      )
      .where(
        and(
          eq(academyActionAssignments.agentId, agentId),
          ne(academyActionPlans.status, "archived")
        )
      )
      .orderBy(
        desc(academyActionAssignments.createdAt),
        desc(academyActionAssignments.id)
      )
      .limit(5);

    let membership: StaffCallParticipantBriefing["membership"] = null;
    let bookingBriefing: StaffCallParticipantBriefing["bookings"] = null;
    let emails: StaffCallParticipantBriefing["communications"]["emails"] = null;
    let uniqueAgentId: string | null = null;
    let businessName: string | null = null;
    if (admin) {
      const [profile] = await db
        .select({
          membershipTier: agentCrmProfiles.membershipTier,
          agentStatus: agentCrmProfiles.agentStatus,
          teamId: agentCrmProfiles.teamId,
          trainingStage: agentCrmProfiles.trainingStage,
          dateJoined: agentCrmProfiles.dateJoined,
          uniqueAgentId: agentCrmProfiles.uniqueAgentId,
          businessName: agentCrmProfiles.businessName,
          portalStatus: users.portalStatus,
        })
        .from(users)
        .leftJoin(agentCrmProfiles, eq(agentCrmProfiles.userId, users.id))
        .where(eq(users.id, agentId))
        .limit(1);
      const teams =
        profile?.teamId != null && !profile.membershipTier?.trim()
          ? await db
              .select({
                id: agentTeams.id,
                membershipTier: agentTeams.membershipTier,
              })
              .from(agentTeams)
              .where(eq(agentTeams.id, profile.teamId))
              .limit(1)
          : [];
      const crmAgent = {
        portalStatus: profile?.portalStatus,
        crmProfile: profile ?? null,
      };
      membership = {
        ...currentCrmMembership(crmAgent, teams),
        status: currentCrmStatus(crmAgent),
        trainingStage: profile?.trainingStage ?? null,
        dateJoined: joinedDate(profile?.dateJoined),
      };
      uniqueAgentId = profile?.uniqueAgentId ?? null;
      businessName = profile?.businessName ?? null;
      const [totals] = await db
        .select({ total: count() })
        .from(bookings)
        .where(eq(bookings.agentId, agentId));
      const recent = await db
        .select({
          id: bookings.id,
          createdAt: bookings.createdAt,
          departureDate: bookings.departureDate,
          destination: bookings.destination,
          currentStage: bookings.currentStage,
          topdogRef: bookings.topdogRef,
          ptsRef: bookings.ptsRef,
        })
        .from(bookings)
        .where(eq(bookings.agentId, agentId))
        .orderBy(desc(bookings.createdAt), desc(bookings.id))
        .limit(5);
      bookingBriefing = {
        total: Number(totals?.total ?? 0),
        recent: recent.map(row => ({
          id: row.id,
          createdAt: row.createdAt,
          departureDate: row.departureDate,
          destination: row.destination,
          currentStage: row.currentStage,
          reference: row.topdogRef || row.ptsRef || null,
        })),
      };
      const emailRows = await db
        .select({
          id: agentEmails.id,
          subject: agentEmails.subject,
          status: agentEmails.status,
          sentAt: agentEmails.sentAt,
        })
        .from(agentEmails)
        .where(
          and(
            eq(agentEmails.userId, agentId),
            inArray(agentEmails.status, ["sent", "failed"])
          )
        )
        .orderBy(desc(agentEmails.sentAt), desc(agentEmails.id))
        .limit(5);
      // This is the saved send log, not a claim about delivery or an invitation to resend.
      emails = emailRows.map(row => ({
        id: row.id,
        subject: row.subject,
        status: row.status === "failed" ? "failed" : "sent",
        sentAt: row.sentAt,
      }));
    }
    const dto: StaffCallParticipantBriefing = {
      actorId,
      callId: input.callId,
      participantId: input.participantId,
      agentId,
      access,
      agent: {
        name: agent.name,
        lastSignedIn: agent.lastSignedIn,
        uniqueAgentId,
        businessName,
      },
      membership,
      previousCalls: previousCalls.map(row => ({
        id: row.id,
        startAt: row.startAt,
        reasonKey: row.reasonKey,
        status: row.status,
        attendance: row.attendance,
        outcome: row.outcome,
        privateNotes: row.privateNotes,
        hostName: row.hostName,
      })),
      bookings: bookingBriefing,
      communications: {
        engagement: engagement.map(row => ({
          id: row.id,
          channel: row.channel,
          summary: row.summary,
          outcome: row.outcome,
          occurredAt: row.occurredAt,
        })),
        emails,
      },
      academy: {
        enrollments: enrollments.map(row => ({
          id: row.id,
          courseTitle: row.courseTitle,
          status: row.status,
        })),
        lastCompletedLesson:
          lastCompletedLesson?.completedAt != null
            ? {
                lessonId: lastCompletedLesson.lessonId,
                lessonTitle: lastCompletedLesson.lessonTitle,
                moduleTitle: lastCompletedLesson.moduleTitle,
                courseTitle: lastCompletedLesson.courseTitle,
                completedAt: lastCompletedLesson.completedAt,
              }
            : null,
        actions: actions.map(row => ({
          id: row.id,
          title: row.title,
          status: row.status,
          dueAt: row.dueAt,
        })),
      },
    };
    // All awaited content reads and DTO construction precede this independent live guard.
    // An admin downgrade cannot return the already-read admin projection, even if still a host.
    await guard();
    return dto;
  };
}

export const getStaffCallParticipantBriefing = createStaffCallBriefing();
