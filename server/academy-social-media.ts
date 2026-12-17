import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { academyCourses, academyEnrollments, users } from "../drizzle/schema";
import {
  SOCIAL_MEDIA_ACADEMY_COURSE_ID,
  isCurrentAcademyAgent,
  isPublishedSocialMediaAcademy,
} from "../shared/academy-social-media";
import { getDb, getRawDbPool } from "./db";

type SocialMediaCourse = Parameters<typeof isPublishedSocialMediaAcademy>[0];
type AcademyDb = NonNullable<Awaited<ReturnType<typeof getDb>>>;

async function requireDb(): Promise<AcademyDb> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  return db;
}

async function readAgent(db: AcademyDb, agentId: number) {
  const [user] = await db.select({
    role: users.role, isActive: users.isActive, portalStatus: users.portalStatus,
  }).from(users).where(eq(users.id, agentId)).limit(1);
  return user;
}

async function requireCurrentAgent(db: AcademyDb, agentId: number) {
  if (!Number.isSafeInteger(agentId) || agentId <= 0 || !isCurrentAcademyAgent(await readAgent(db, agentId))) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Social Media Academy is available to current agents only" });
  }
}

async function readCourse(db: AcademyDb) {
  const [course] = await db.select({
    id: academyCourses.id,
    status: academyCourses.status,
    isCoreAcademy: academyCourses.isCoreAcademy,
    isAcceleratorJourney: academyCourses.isAcceleratorJourney,
    isFirstClassTraining: academyCourses.isFirstClassTraining,
  }).from(academyCourses).where(eq(academyCourses.id, SOCIAL_MEDIA_ACADEMY_COURSE_ID)).limit(1);
  return course;
}

/** Narrow learner entitlement only; callers must supply the current course row.
 * No enrollment or global Academy grant is required to view this one course.
 */
export async function hasSocialMediaAcademyAccess(agentId: number, course: SocialMediaCourse): Promise<boolean> {
  if (!isPublishedSocialMediaAcademy(course)) return false;
  const db = await requireDb();
  if (!Number.isSafeInteger(agentId) || agentId <= 0) return false;
  return isCurrentAcademyAgent(await readAgent(db, agentId));
}

/** Call only with the authenticated learner's own ID. No staff attribution,
 * notifications, CRM writes or global Academy grants are made here.
 */
export async function ensureSocialMediaAcademyEnrollment(agentId: number): Promise<{ available: boolean }> {
  const db = await requireDb();
  await requireCurrentAgent(db, agentId);
  if (!isPublishedSocialMediaAcademy(await readCourse(db))) return { available: false };

  const pool = await getRawDbPool();
  // Guard the write itself against stale preflight reads. The existing unique
  // (agentId, courseId) index makes concurrent/repeated calls safe. An existing
  // enrollment is an exact no-op, including completed/waived history and dates.
  await pool.execute(`
    INSERT INTO academy_enrollments (agentId, courseId, status, enrolledById, enrolledAt)
    SELECT u.id, c.id, 'assigned', u.id, CURRENT_TIMESTAMP
    FROM users AS u
    INNER JOIN academy_courses AS c ON c.id = ?
    WHERE u.id = ?
      AND u.role = 'agent'
      AND u.isActive = 1
      AND u.portalStatus IN ('active', 'onboarding')
      AND c.status = 'published'
      AND c.isCoreAcademy = 0
      AND c.isAcceleratorJourney = 0
      AND c.isFirstClassTraining = 0
    ON DUPLICATE KEY UPDATE id = academy_enrollments.id
  `, [SOCIAL_MEDIA_ACADEMY_COURSE_ID, agentId]);

  // Never infer success/creation from MySQL affectedRows (a replay may be zero).
  // Re-read authority and course after the guarded statement, then verify that
  // an enrollment exists even if a concurrent lifecycle change prevented insert.
  await requireCurrentAgent(db, agentId);
  if (!isPublishedSocialMediaAcademy(await readCourse(db))) return { available: false };
  const [enrollment] = await db.select({ id: academyEnrollments.id }).from(academyEnrollments)
    .where(and(eq(academyEnrollments.agentId, agentId), eq(academyEnrollments.courseId, SOCIAL_MEDIA_ACADEMY_COURSE_ID))).limit(1);
  return { available: !!enrollment };
}
