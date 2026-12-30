import { TRPCError } from "@trpc/server";
import { readAcademyAssessmentDraftState, ACTIVE_ASSESSMENT_MESSAGE } from "./academy-assessment-policy";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { academyAccess, academyCourses, academyEnrollments, academyLessonProgress, academyLessons, academyModules, agentCrmProfiles, agentTeams } from "../drizzle/schema";
import { FIRST_CLASS_UPGRADE_MESSAGE, firstClassModuleRelease, isFirstClassMembershipTier, isFirstClassRecap } from "../shared/academy-first-class";
import { buildAcademyLearningPath } from "../shared/academy-learning-path";
import { isAcceleratorWeekAvailable } from "./academy-journey";
import { getDb } from "./db";
import { isPublishedSocialMediaAcademy } from "../shared/academy-social-media";
import { hasSocialMediaAcademyAccess } from "./academy-social-media";
import { resolveFirstClassTrainingEnrollment } from "./academy-training-unlock";

export async function hasCurrentFirstClassMembership(agentId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const [profile] = await db.select({ membershipTier: agentCrmProfiles.membershipTier, teamId: agentCrmProfiles.teamId }).from(agentCrmProfiles)
    .where(eq(agentCrmProfiles.userId, agentId)).limit(1);
  // Only the learner's own current CRM link can select a team; never inherit
  // a business owner's profile or infer entitlement from historic records.
  if (!profile) return false;
  // Match current CRM authority: a nonblank saved tier wins, including unknown
  // tiers which deny. Malformed saved values must not unlock team fallback.
  const tier = profile.membershipTier;
  if (tier != null && (typeof tier !== "string" || tier.trim())) return isFirstClassMembershipTier(tier);
  if (typeof profile.teamId === "number" && Number.isSafeInteger(profile.teamId) && profile.teamId > 0) {
    const [team] = await db.select({ membershipTier: agentTeams.membershipTier }).from(agentTeams)
      .where(eq(agentTeams.id, profile.teamId)).limit(1);
    // Only an unset saved tier reaches this fallback. Missing, blank or unknown
    // team tiers deny; read errors propagate rather than inventing entitlement.
    return isFirstClassMembershipTier(team?.membershipTier);
  }
  return false;
}

export async function requireFirstClassCourseMembership(course: { isFirstClassTraining?: boolean }, agentId: number) {
  if (course.isFirstClassTraining === true && !await hasCurrentFirstClassMembership(agentId)) {
    throw new TRPCError({ code: "FORBIDDEN", message: FIRST_CLASS_UPGRADE_MESSAGE });
  }
}

/** Shared private-download authorization. Call again after fetching storage.
 * This is a learner gate, never an Instructor/admin preview entitlement. */
export async function requireAcademyLearnerResourceAccess(agentId: number, enrollmentId: number, lessonId: number) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const [savedEnrollment] = await db.select().from(academyEnrollments)
    .where(and(eq(academyEnrollments.id, enrollmentId), eq(academyEnrollments.agentId, agentId))).limit(1);
  const [access] = await db.select({ status: academyAccess.status }).from(academyAccess).where(eq(academyAccess.agentId, agentId)).limit(1);
  if (!savedEnrollment || !["assigned", "in_progress", "completed", "waived"].includes(savedEnrollment.status)) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Academy resource not available" });
  }
  const [course] = await db.select().from(academyCourses).where(eq(academyCourses.id, savedEnrollment.courseId)).limit(1);
  // Only the exact published Social Media course uses fresh individual account
  // eligibility instead of the general grant. Recheck even with an active grant;
  // callers run this gate again after storage. Other courses need no user read.
  const hasAccess = isPublishedSocialMediaAcademy(course)
    ? await hasSocialMediaAcademyAccess(agentId, course)
    : access?.status === "active";
  if (!hasAccess) throw new TRPCError({ code: "NOT_FOUND", message: "Academy resource not available" });
  if (!course || course.status !== "published") throw new TRPCError({ code: "NOT_FOUND", message: "Course not available" });
  await requireFirstClassCourseMembership(course, agentId);
  const enrollment = await resolveFirstClassTrainingEnrollment(savedEnrollment, course, db);
  const draftState = await readAcademyAssessmentDraftState(enrollment.id);
  if (draftState.row?.status === "active") throw new TRPCError({ code: "FORBIDDEN", message: ACTIVE_ASSESSMENT_MESSAGE });
  // Preserve pre-existing non-First-Class waived download behavior.
  if (enrollment.status === "waived" && !course.isFirstClassTraining) throw new TRPCError({ code: "NOT_FOUND", message: "Academy resource not available" });
  const modules = await db.select({ id: academyModules.id, sortOrder: academyModules.sortOrder, releaseWeek: academyModules.releaseWeek }).from(academyModules)
    .where(eq(academyModules.courseId, course.id)).orderBy(asc(academyModules.sortOrder), asc(academyModules.id));
  const lessons = modules.length ? await db.select({ id: academyLessons.id, moduleId: academyLessons.moduleId, isRequired: academyLessons.isRequired, sortOrder: academyLessons.sortOrder }).from(academyLessons)
    .where(and(inArray(academyLessons.moduleId, modules.map(module => module.id)), isNull(academyLessons.archivedAt)))
    .orderBy(asc(academyLessons.sortOrder), asc(academyLessons.id)) : [];
  const target = lessons.find(lesson => lesson.id === lessonId);
  const module = modules.find(module => module.id === target?.moduleId);
  if (!target || !module) throw new TRPCError({ code: "NOT_FOUND", message: "Lesson not available" });
  if (course.isAcceleratorJourney && !isAcceleratorWeekAvailable(enrollment.journeyStartedAt, module.releaseWeek)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "This section has not been released" });
  }
  const progress = await db.select({ enrollmentId: academyLessonProgress.enrollmentId, lessonId: academyLessonProgress.lessonId, completedAt: academyLessonProgress.completedAt }).from(academyLessonProgress)
    .where(eq(academyLessonProgress.enrollmentId, enrollment.id));
  if (course.isFirstClassTraining && firstClassModuleRelease(enrollment, modules, module.id, new Date(), { enrollmentId: enrollment.id, lessons, progress }).releaseLocked) {
    throw new TRPCError({ code: "FORBIDDEN", message: "This section has not been released" });
  }
  const completed = new Set(progress.filter(item => !!item.completedAt).map(item => item.lessonId));
  const path = buildAcademyLearningPath(modules.flatMap(module => lessons.filter(item => item.moduleId === module.id)).map(item => ({ id: item.id, isRequired: item.isRequired, completed: completed.has(item.id) })));
  if (!isFirstClassRecap(course, enrollment) && path.lockedLessonIds.has(lessonId)) throw new TRPCError({ code: "FORBIDDEN", message: "Complete the current lesson before continuing" });
  return { enrollment, course, target };
}
