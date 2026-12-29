import { TRPCError } from "@trpc/server";
import { and, asc, eq } from "drizzle-orm";
import type { Request } from "express";
import { z } from "zod";
import { academyAccess, academyAuditLog, academyCourses, academyEnrollments, users } from "../drizzle/schema";
import { getDb } from "./db";
import { isReadOnlyPortalAccount } from "./read-only-account";

export const FIRST_CLASS_TRAINING_UNLOCK_ACTION = "first_class_training_unlocked";
export const unlockTrainingInput = z.object({
  enrollmentId: z.number().int().positive().safe(),
  reason: z.string().trim().min(3).max(2000),
}).strict();
const id = z.number().int().positive().safe();
const metadataSchema = z.object({
  version: z.literal(1),
  agentId: id, courseId: id, enrollmentId: id, actorId: id,
  actorRole: z.enum(["admin", "super_admin"]),
  reason: z.string().min(3).max(2000).refine(value => value === value.trim()),
  unlockedAt: z.string().datetime(),
}).strict();
type Binding = { id: number; agentId: number; courseId: number };
type Course = { id: number; isFirstClassTraining?: boolean };
type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Reader = Pick<Database, "select">;
export type TrainingUnlockState = { unlocked: boolean; unlockedAt: Date | null };
const unavailable = () => new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Training unlock could not be verified. Refresh and try again." });

/** This exact, bounded read is the sole grant authority, not a completion audit
 * or a caller-supplied flag. Corrupt/duplicate evidence and read errors deny. */
export async function readFirstClassTrainingUnlock(enrollment: Binding, connection?: Reader, lock = false): Promise<TrainingUnlockState> {
  if (![enrollment.id, enrollment.agentId, enrollment.courseId].every(value => id.safeParse(value).success)) throw unavailable();
  try {
    const db = connection ?? await getDb();
    if (!db) throw unavailable();
    const query = db.select().from(academyAuditLog).where(and(
      eq(academyAuditLog.agentId, enrollment.agentId),
      eq(academyAuditLog.enrollmentId, enrollment.id),
      eq(academyAuditLog.action, FIRST_CLASS_TRAINING_UNLOCK_ACTION),
    )).orderBy(asc(academyAuditLog.id)).limit(2);
    const rows = await (lock ? query.for("update") : query);
    if (!rows.length) return { unlocked: false, unlockedAt: null };
    if (rows.length !== 1) throw unavailable();
    const row = rows[0];
    const parsed = metadataSchema.safeParse(row.metadata);
    if (!parsed.success || !id.safeParse(row.id).success || !(row.createdAt instanceof Date)) throw unavailable();
    const metadata = parsed.data;
    const unlockedAt = new Date(metadata.unlockedAt);
    if (row.agentId !== enrollment.agentId || row.courseId !== enrollment.courseId || row.enrollmentId !== enrollment.id
      || metadata.agentId !== enrollment.agentId || metadata.courseId !== enrollment.courseId || metadata.enrollmentId !== enrollment.id
      || row.actorId !== metadata.actorId || row.action !== FIRST_CLASS_TRAINING_UNLOCK_ACTION
      || !Number.isFinite(unlockedAt.getTime()) || unlockedAt.getTime() > Date.now()
      || row.createdAt.getTime() !== unlockedAt.getTime()) throw unavailable();
    return { unlocked: true, unlockedAt };
  } catch {
    throw unavailable();
  }
}

/** Derived only on server-owned enrolments. Ordinary courses do not read the
 * new audit namespace; never use an input payload as the enrolment argument. */
export async function resolveFirstClassTrainingEnrollment<T extends Binding>(enrollment: T, course: Course, connection?: Reader): Promise<T & { firstClassWeeklyReleaseUnlocked?: boolean }> {
  if (course.isFirstClassTraining !== true) return enrollment;
  if (course.id !== enrollment.courseId) throw unavailable();
  const state = await readFirstClassTrainingUnlock(enrollment, connection);
  return { ...enrollment, firstClassWeeklyReleaseUnlocked: state.unlocked };
}

async function requireUnlockAdmin(ctx: { req: Request; user: { id: number; role?: string; email?: unknown; isActive?: boolean; portalStatus?: unknown } }) {
  const eligible = (user: typeof ctx.user) => id.safeParse(user.id).success
    && ["admin", "super_admin"].includes(user.role ?? "") && user.isActive === true
    && ["active", "onboarding", "in_notice"].includes(String(user.portalStatus)) && !isReadOnlyPortalAccount(user);
  if (!eligible(ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "Full human administrator access required" });
  // Lazy reuse keeps the agreement/storage machinery off ordinary learner reads.
  // This authenticates the real current SDK session and rejects signed support
  // impersonation; no actor or session facts are accepted in the mutation input.
  const { assertAgreementAdmin } = await import("./signed-agreements");
  const fresh = await assertAgreementAdmin(ctx);
  if (!eligible(fresh) || fresh.id !== ctx.user.id || fresh.role !== ctx.user.role) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Full human administrator access required" });
  }
  return fresh;
}

export async function unlockFirstClassTraining(ctx: Parameters<typeof requireUnlockAdmin>[0], rawInput: z.input<typeof unlockTrainingInput>) {
  const parsed = unlockTrainingInput.safeParse(rawInput);
  if (!parsed.success) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a valid enrolment and give a reason of 3 to 2000 characters" });
  const input = parsed.data;
  try {
    const capturedActor = await requireUnlockAdmin(ctx);
    const db = await getDb();
    if (!db) throw unavailable();
    // Course-first locking serializes grants with designation/publication writers.
    // The enrolment lock also serializes simultaneous repeats without a new index.
    return await db.transaction(async tx => {
      const [binding] = await tx.select().from(academyEnrollments).where(eq(academyEnrollments.id, input.enrollmentId)).limit(1);
      if (!binding) throw new TRPCError({ code: "NOT_FOUND", message: "Academy enrolment not found" });
      const [course] = await tx.select().from(academyCourses).where(eq(academyCourses.id, binding.courseId)).limit(1).for("update");
      const [enrollment] = await tx.select().from(academyEnrollments).where(eq(academyEnrollments.id, input.enrollmentId)).limit(1).for("update");
      if (!course || course.status !== "published" || course.isFirstClassTraining !== true
        || course.isCoreAcademy !== false || course.isAcceleratorJourney !== false) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Only published, exclusively First Class training can be unlocked" });
      }
      if (!enrollment || enrollment.courseId !== course.id || !["assigned", "in_progress"].includes(enrollment.status)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Only assigned or in-progress enrolments can be unlocked" });
      }
      const [access] = await tx.select({ status: academyAccess.status }).from(academyAccess).where(eq(academyAccess.agentId, enrollment.agentId)).limit(1).for("update");
      if (access?.status !== "active") throw new TRPCError({ code: "FORBIDDEN", message: "Academy access is not active" });
      const { requireFirstClassCourseMembership } = await import("./academy-first-class-access");
      await requireFirstClassCourseMembership(course, enrollment.agentId);
      // A current locking read avoids the transaction's earlier binding snapshot
      // hiding a grant committed by the request which held the course lock first.
      const state = await readFirstClassTrainingUnlock(enrollment, tx, true);
      const actor = await requireUnlockAdmin(ctx);
      if (actor.id !== capturedActor.id || actor.role !== capturedActor.role || actor.email !== capturedActor.email) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Full human administrator access required" });
      }
      // SDK authentication updates lastSignedIn through the global pool. Finish
      // that writing refresh before locking the same users row on this connection.
      // No further pooled SDK call is allowed while the actor lock is held.
      const [lockedActor] = await tx.select({ id: users.id, role: users.role, email: users.email, isActive: users.isActive, portalStatus: users.portalStatus })
        .from(users).where(eq(users.id, capturedActor.id)).limit(1).for("update");
      const actorIsEligible = (value: typeof lockedActor) => !!value && value.id === capturedActor.id && value.role === capturedActor.role
        && value.email === capturedActor.email && value.isActive === true
        && ["active", "onboarding", "in_notice"].includes(String(value.portalStatus)) && !isReadOnlyPortalAccount(value);
      if (!actorIsEligible(lockedActor)) throw new TRPCError({ code: "FORBIDDEN", message: "Full human administrator access required" });
      await requireFirstClassCourseMembership(course, enrollment.agentId);
      const [currentActor] = await tx.select({ id: users.id, role: users.role, email: users.email, isActive: users.isActive, portalStatus: users.portalStatus })
        .from(users).where(eq(users.id, capturedActor.id)).limit(1).for("update");
      if (!actorIsEligible(currentActor)) throw new TRPCError({ code: "FORBIDDEN", message: "Full human administrator access required" });
      if (state.unlocked && state.unlockedAt) return { enrollmentId: enrollment.id, unlocked: true as const, unlockedAt: state.unlockedAt };
      // Match the existing timestamp column's whole-second precision exactly.
      const unlockedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
      await tx.insert(academyAuditLog).values({
        agentId: enrollment.agentId, courseId: course.id, enrollmentId: enrollment.id, actorId: actor.id,
        action: FIRST_CLASS_TRAINING_UNLOCK_ACTION,
        summary: "Unlocked individual First Class weekly training releases; learning requirements unchanged",
        metadata: { version: 1, agentId: enrollment.agentId, courseId: course.id, enrollmentId: enrollment.id,
          actorId: actor.id, actorRole: actor.role, reason: input.reason, unlockedAt: unlockedAt.toISOString() },
        createdAt: unlockedAt,
      });
      const saved = await readFirstClassTrainingUnlock(enrollment, tx, true);
      if (!saved.unlocked || !saved.unlockedAt) throw unavailable();
      return { enrollmentId: enrollment.id, unlocked: true as const, unlockedAt: saved.unlockedAt };
    }, { isolationLevel: "repeatable read" });
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    throw unavailable();
  }
}
