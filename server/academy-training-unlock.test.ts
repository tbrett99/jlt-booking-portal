import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import { academyMockDb } from "./academy-staff-test-db";
import { academyAuditLog } from "../drizzle/schema";
import { COOKIE_NAME } from "../shared/const";
import { FIRST_CLASS_WEEK_MS, firstClassModuleRelease } from "../shared/academy-first-class";

const state = vi.hoisted(() => ({ db: null as any, user: null as any, session: {} as any, authenticate: vi.fn(), verifySession: vi.fn(), external: vi.fn(), notify: vi.fn(), email: vi.fn(), raw: vi.fn() }));
vi.mock("./db", () => ({ getDb: async () => state.db, getRawDbPool: async () => ({ execute: state.raw }), createInAppNotification: state.notify, getUpcomingAgentEvents: async () => [] }));
vi.mock("./_core/sdk", () => ({ sdk: { authenticateRequest: state.authenticate, verifySession: state.verifySession } }));
vi.mock("./storage", () => ({ storagePut: state.external, storagePutEncrypted: state.external, storageGetRawBounded: state.external, decryptPrivateStoragePayload: state.external }));
vi.mock("./email", () => ({ sendDirectEmail: state.email, sendSupportEmail: state.email }));
vi.mock("./agent-development-router", () => ({ assignAcceleratorEntryActions: state.external, releaseAvailableJourneyActions: state.external }));
vi.mock("./academy-email-alerts", () => ({ ACADEMY_ALERT_EVENTS: ["course_assigned"], academyAlertAllowsModuleScope: vi.fn(), academyAlertTemplateHint: vi.fn(), dispatchAcademyEmailAlerts: state.external, hasActiveAcademySupportAlert: vi.fn() }));
vi.mock("./business-staff-access", () => ({ getBusinessStaffAuthority: async () => ({ managed: false }), assertBusinessStaffRouteAllowed: vi.fn() }));
vi.mock("./academy-assessment-drafts", async importOriginal => ({ ...await importOriginal<typeof import("./academy-assessment-drafts")>(), getAcademyAssessmentDraftState: async () => ({ ready: true, row: null }) }));
import { academyRouter } from "./academy-router";
import { router } from "./_core/trpc";
import { readFirstClassTrainingUnlock, resolveFirstClassTrainingEnrollment, unlockFirstClassTraining, FIRST_CLASS_TRAINING_UNLOCK_ACTION } from "./academy-training-unlock";

const now = new Date("2026-12-29T16:00:00.123Z");
const anchor = new Date("2026-11-19T10:00:00Z");
const admin = { id: 99, role: "admin", name: "Offline human administrator", email: "human@example.test", isActive: true, portalStatus: "active" };
const learner = { ...admin, id: 10, role: "agent", email: "learner@example.test" };
const req = { headers: { cookie: `${COOKIE_NAME}=offline-session` } } as any;
const mounted = router({ academy: academyRouter });
const caller = (user: any = admin) => mounted.createCaller({ user, req, res: {} } as any).academy;
const ctx = (user: any = admin) => ({ user, req });
const input = { enrollmentId: 44, reason: "  Approved individual release of remaining training  " };
let mock: ReturnType<typeof academyMockDb>;
const enrollment = () => mock.tables.academy_enrollments[0];
const course = () => mock.tables.academy_courses[0];
const event = () => mock.tables.academy_audit_log.find(row => row.action === FIRST_CLASS_TRAINING_UNLOCK_ACTION);
const history = () => structuredClone(Object.fromEntries(Object.entries(mock.tables).filter(([name]) => name !== "academy_audit_log")));
function auditFailure() {
  state.db = { ...mock.db, select(projection: any) {
    const query = mock.db.select(projection); const from = query.from;
    query.from = (table: any) => { from(table); if (table === academyAuditLog) query.then = (resolve: any, reject: any) => Promise.reject(new Error("offline private SQL failure")).then(resolve, reject); return query; };
    return query;
  } };
}
beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(now);
  vi.stubEnv("JWT_SECRET", "offline-training-unlock-only-secret");
  state.user = { ...admin }; state.session = {};
  state.authenticate.mockImplementation(async () => state.user); state.verifySession.mockImplementation(async () => state.session);
  state.external.mockImplementation(() => { throw new Error("Network and provider operations prohibited"); }); vi.stubGlobal("fetch", state.external);
  mock = academyMockDb({
    academy_courses: [{ id: 33, title: "Offline First Class training", status: "published", isFirstClassTraining: true, isCoreAcademy: false, isAcceleratorJourney: false }],
    academy_enrollments: [{ id: 44, agentId: 10, courseId: 33, status: "in_progress", enrolledAt: anchor, completedAt: null, startedAt: anchor }],
    academy_access: [{ id: 55, agentId: 10, status: "active" }],
    agent_crm_profiles: [{ id: 1, userId: 10, membershipTier: "First Class", trainingStage: "Agent Accelerator" }],
    academy_modules: Array.from({ length: 22 }, (_, rank) => ({ id: 100 + rank, courseId: 33, sortOrder: rank, title: `Module ${rank + 1}`, releaseWeek: 0 })),
    academy_lessons: Array.from({ length: 55 }, (_, index) => ({ id: 1000 + index, moduleId: index < 52 ? 100 + Math.floor(index * 20 / 52) : index < 54 ? 120 : 121,
      title: `Lesson ${index + 1}`, sortOrder: index, archivedAt: null, isRequired: true, requiresAssessment: index >= 52, requiresAcknowledgement: false,
      assessmentMode: "quiz", contentHtml: "<p>Private training</p>", videoTranscript: "Private staff source" })),
    academy_lesson_progress: Array.from({ length: 52 }, (_, index) => ({ id: index + 1, enrollmentId: 44, lessonId: 1000 + index, completedAt: new Date("2026-12-22T10:00:00Z") })),
    academy_assessment_attempts: [], academy_assessment_responses: [], academy_assessment_question_resets: [], academy_questions: [],
    academy_audit_log: [], users: [learner, admin],
  });
  // The existing fixture supports real predicates and joins. Its optional left
  // joins are supplied solely for this projection test, never a canned response.
  const select = mock.db.select;
  mock.db.select = (projection: any) => { const query = select(projection); query.leftJoin = query.innerJoin; return query; };
  state.db = mock.db;
});
afterEach(() => { expect(state.external).not.toHaveBeenCalled(); expect(state.notify).not.toHaveBeenCalled(); expect(state.email).not.toHaveBeenCalled(); expect(state.raw).not.toHaveBeenCalled(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("immutable individual audit grant through actual admin mutation", () => {
  it("commits exactly one bound versioned event, preserves all 52/55 evidence, and repeats idempotently", async () => {
    const before = history();
    const result = await caller().admin.unlockTraining(input);
    expect(result).toEqual({ enrollmentId: 44, unlocked: true, unlockedAt: new Date("2026-12-29T16:00:00Z") });
    expect(mock.writes).toEqual([{ table: "academy_audit_log", operation: "insert", values: expect.objectContaining({ agentId: 10, courseId: 33, enrollmentId: 44, actorId: 99, action: FIRST_CLASS_TRAINING_UNLOCK_ACTION,
      metadata: { version: 1, agentId: 10, courseId: 33, enrollmentId: 44, actorId: 99, actorRole: "admin", reason: input.reason.trim(), unlockedAt: "2026-12-29T16:00:00.000Z" }, createdAt: result.unlockedAt }) }]);
    expect(mock.locks[0]).toBe("academy_courses"); expect(mock.locks).toContain("academy_enrollments");
    const saved = structuredClone(event()); vi.setSystemTime(new Date("2026-12-30T16:00:00Z"));
    expect(await caller().admin.unlockTraining({ ...input, reason: "A repeated request must not replace evidence" })).toEqual(result);
    expect(event()).toEqual(saved); expect(mock.writes).toHaveLength(1); expect(history()).toEqual(before);
  });
  it("permits genuine fresh super administrator", async () => {
    state.user = { ...admin, role: "super_admin" }; mock.tables.users.find(row => row.id === admin.id).role = "super_admin";
    await caller(state.user).admin.unlockTraining(input);
    expect(event().metadata.actorRole).toBe("super_admin");
  });
  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "44", null])("rejects unsafe enrollmentId %s without writes", async enrollmentId => {
    await expect(caller().admin.unlockTraining({ ...input, enrollmentId } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(mock.writes).toEqual([]);
  });
  it.each(["", "  ", "ab", "x".repeat(2001), null, 12])("rejects invalid reason without writes", async reason => {
    await expect(caller().admin.unlockTraining({ ...input, reason } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(mock.writes).toEqual([]);
  });
  it("rejects extra fields rather than trusting a submitted grant, actor or binding", async () => {
    await expect(caller().admin.unlockTraining({ ...input, firstClassWeeklyReleaseUnlocked: true, agentId: 10 } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(mock.writes).toEqual([]);
  });
  it.each([{ role: "agent" }, { role: "instructor" }, { role: "supplier" }, { isActive: false }, { portalStatus: "paused" }, { portalStatus: "suspended" }, { portalStatus: "cancelled" }, { portalStatus: "unknown" }, { email: "1t0pbsh3@mail.grokbot.com" }])("denies invalid captured actor %j", async extra => {
    const user = { ...admin, ...extra }; state.user = user;
    await expect(unlockFirstClassTraining(ctx(user), input)).rejects.toMatchObject({ code: "FORBIDDEN" }); expect(mock.writes).toEqual([]);
  });
  it.each([{ id: 98 }, { role: "agent" }, { isActive: false }, { portalStatus: "paused" }, { portalStatus: "suspended" }, { portalStatus: "cancelled" }, { portalStatus: "unknown" }, { email: "1t0pbsh3@mail.grokbot.com" }])("denies changed fresh actor %j", async extra => {
    state.user = { ...admin, ...extra };
    await expect(caller().admin.unlockTraining(input)).rejects.toMatchObject({ code: "FORBIDDEN" }); expect(mock.writes).toEqual([]);
  });
  it.each([{ impersonatedBy: 7 }, { supportImpersonation: { actorId: 7 } }])("denies signed impersonation %j", async session => {
    state.session = session; await expect(caller().admin.unlockTraining(input)).rejects.toMatchObject({ code: "FORBIDDEN" }); expect(mock.writes).toEqual([]);
  });
  it("rechecks fresh human authority immediately before the single grant insert", async () => {
    state.authenticate.mockResolvedValueOnce(admin).mockResolvedValue({ ...admin, isActive: false });
    await expect(caller().admin.unlockTraining(input)).rejects.toMatchObject({ code: "FORBIDDEN" }); expect(mock.writes).toEqual([]);
  });
  it("finishes the writing SDK refresh before acquiring the administrator users lock", async () => {
    const sdkLockSnapshots: string[][] = [];
    state.authenticate.mockImplementation(async () => {
      sdkLockSnapshots.push([...mock.locks]);
      if (mock.locks.includes("users")) throw new Error("Global SDK lastSignedIn write would wait on the transaction actor lock");
      return admin;
    });
    await expect(caller().admin.unlockTraining(input)).resolves.toMatchObject({ enrollmentId: 44, unlocked: true });
    expect(sdkLockSnapshots).toHaveLength(2);
    expect(sdkLockSnapshots.every(locks => !locks.includes("users"))).toBe(true);
    expect(mock.locks.filter(table => table === "users")).toHaveLength(2);
    expect(mock.writes).toHaveLength(1);
  });
  it("rejects actor revocation committed during the writing SDK refresh before taking the users lock", async () => {
    state.authenticate.mockResolvedValueOnce(admin).mockImplementation(async () => {
      mock.tables.users.find(row => row.id === admin.id).isActive = false;
      return admin;
    });
    await expect(caller().admin.unlockTraining(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.writes).toEqual([]);
  });
  it("late membership downgrade while refreshing the human actor prevents the grant", async () => {
    state.authenticate.mockResolvedValueOnce(admin).mockImplementation(async () => {
      mock.tables.agent_crm_profiles[0].membershipTier = "Business Class"; return admin;
    });
    await expect(caller().admin.unlockTraining(input)).rejects.toMatchObject({ code: "FORBIDDEN" }); expect(mock.writes).toEqual([]);
  });
  it("fresh SDK infrastructure failure returns safe unavailable state, never success", async () => {
    state.authenticate.mockRejectedValue(new Error("Private auth infrastructure failure"));
    await expect(caller().admin.unlockTraining(input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: "Training unlock could not be verified. Refresh and try again." });
    expect(mock.writes).toEqual([]);
  });
  it.each([{ status: "draft" }, { status: "archived" }, { isFirstClassTraining: false }, { isCoreAcademy: true }, { isAcceleratorJourney: true }])("denies invalid course %j", async extra => {
    Object.assign(course(), extra); await expect(caller().admin.unlockTraining(input)).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(mock.writes).toEqual([]);
  });
  it.each(["completed", "waived", "unknown"])('denies ineligible status %s', async status => {
    enrollment().status = status; await expect(caller().admin.unlockTraining(input)).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(mock.writes).toEqual([]);
  });
  it.each(["membership", "access", "missing-course", "missing-enrollment"])('denies missing current %s', async mode => {
    if (mode === "membership") mock.tables.agent_crm_profiles[0].membershipTier = "Business Class";
    if (mode === "access") mock.tables.academy_access[0].status = "revoked";
    if (mode === "missing-course") mock.tables.academy_courses = [];
    if (mode === "missing-enrollment") mock.tables.academy_enrollments = [];
    await expect(caller().admin.unlockTraining(input)).rejects.toBeInstanceOf(TRPCError); expect(mock.writes).toEqual([]);
  });
  it("rolls back an insert whose durable outcome cannot be confirmed", async () => {
    const select = mock.db.select;
    mock.db.select = (projection: any) => { const query = select(projection); const from = query.from;
      query.from = (table: any) => { from(table); if (table === academyAuditLog && mock.writes.length) query.then = (resolve: any, reject: any) => Promise.reject(new Error("uncertain save")).then(resolve, reject); return query; }; return query; };
    await expect(caller().admin.unlockTraining(input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(mock.writes).toEqual([]); expect(mock.tables.academy_audit_log).toEqual([]);
  });
});

describe("exact persisted state and actual learner projections", () => {
  it("home, course and learner review agree across April 2027 releases without completing any remaining lessons", async () => {
    state.user = learner;
    const locked = await caller(learner).agent.course({ enrollmentId: 44 });
    expect(locked.modules[20].releaseAt?.toISOString()).toMatch(/^2027-04/); expect(locked.modules[20].releaseLocked).toBe(false);
    expect(locked.modules[21].releaseLocked).toBe(true);
    expect((await caller(learner).agent.home()).enrolments[0].nextLesson).toMatchObject({ id: 1052 });
    state.user = admin; const before = history();
    expect((await caller().admin.learnerReview({ enrollmentId: 44 })).trainingUnlock).toEqual({ unlocked: false, unlockedAt: null });
    const saved = await caller().admin.unlockTraining(input);
    expect((await caller().admin.learnerReview({ enrollmentId: 44 })).trainingUnlock).toEqual({ unlocked: true, unlockedAt: saved.unlockedAt });
    state.user = learner; const unlocked = await caller(learner).agent.course({ enrollmentId: 44 });
    expect(unlocked.modules[20].releaseLocked).toBe(false); expect(unlocked.modules[21].releaseLocked).toBe(false);
    expect(unlocked.modules[20].lessons[0].locked).toBe(false); expect(unlocked.modules[20].lessons[1].locked).toBe(true);
    expect(unlocked.modules[21].lessons[0].locked).toBe(true);
    expect(unlocked.progress).toEqual({ requiredLessons: 55, completedRequiredLessons: 52, percentage: 95, isComplete: false });
    expect(unlocked.enrollment).toMatchObject({ status: "in_progress", completedAt: null, enrolledAt: anchor });
    expect((await caller(learner).agent.home()).enrolments[0]).toMatchObject({ nextLesson: { id: 1052 }, nextReleaseLabel: null, status: "in_progress", progress: unlocked.progress });
    expect(history()).toEqual(before);
    await expect(caller(learner).agent.completeLesson({ enrollmentId: 44, lessonId: 1052 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Pass the knowledge check before completing this lesson" });
    await expect(caller(learner).agent.viewLesson({ enrollmentId: 44, lessonId: 1054 })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("Complete") });
    expect(history()).toEqual(before); expect(mock.writes).toHaveLength(1);
  });
  it.each(["owner", "course", "publication"])("fresh sequential %s changes cannot reuse the initially authorized grant", async mode => {
    await caller().admin.unlockTraining(input);
    const drafts = await import("./academy-assessment-drafts");
    vi.spyOn(drafts, "getAcademyAssessmentDraftState").mockImplementation(async () => {
      if (mode === "owner") enrollment().agentId = 20;
      if (mode === "course") enrollment().courseId = 34;
      if (mode === "publication") course().status = "draft";
      return { ready: true, row: null };
    });
    await expect(caller(learner).agent.getDocumentAssessmentTemplate({ enrollmentId: 44, lessonId: 1052, origin: "https://example.test" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mock.writes).toHaveLength(1);
  });
  it("does not unlock another learner or binding", async () => {
    await caller().admin.unlockTraining(input);
    const other = { ...learner, id: 20 }; mock.tables.users.push(other); mock.tables.agent_crm_profiles.push({ id: 2, userId: 20, membershipTier: "First Class" });
    mock.tables.academy_access.push({ id: 56, agentId: 20, status: "active" }); mock.tables.academy_enrollments.push({ ...enrollment(), id: 45, agentId: 20 });
    expect(await readFirstClassTrainingUnlock(mock.tables.academy_enrollments[1])).toEqual({ unlocked: false, unlockedAt: null });
    expect((await caller(other).agent.course({ enrollmentId: 45 })).modules[20].releaseLocked).toBe(true);
    await expect(caller(other).agent.course({ enrollmentId: 44 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await readFirstClassTrainingUnlock({ ...enrollment(), agentId: 20 })).toEqual({ unlocked: false, unlockedAt: null });
    await expect(readFirstClassTrainingUnlock({ ...enrollment(), courseId: 34 })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
  it.each(["metadata-agent", "metadata-course", "metadata-enrollment", "metadata-actor", "row-course", "row-actor", "version", "role", "reason", "timestamp", "future", "missing", "duplicate", "string"])('fails closed on malformed persisted %s', async mode => {
    await caller().admin.unlockTraining(input); const row = event();
    if (mode.startsWith("metadata-")) row.metadata[`${mode.slice(9)}Id`]++;
    if (mode.startsWith("row-")) row[`${mode.slice(4)}Id`]++;
    if (mode === "version") row.metadata.version = 2;
    if (mode === "role") row.metadata.actorRole = "agent";
    if (mode === "reason") row.metadata.reason = "  no  ";
    if (mode === "timestamp") row.createdAt = new Date("2026-12-28T16:00:00Z");
    if (mode === "future") { row.metadata.unlockedAt = "2099-01-01T00:00:00.000Z"; row.createdAt = new Date(row.metadata.unlockedAt); }
    if (mode === "missing") row.metadata = null;
    if (mode === "duplicate") mock.tables.academy_audit_log.push({ ...row, id: 2 });
    if (mode === "string") row.metadata = JSON.stringify(row.metadata);
    await expect(readFirstClassTrainingUnlock(enrollment())).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    await expect(caller(learner).agent.home()).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    await expect(caller(learner).agent.course({ enrollmentId: 44 })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    await expect(caller().admin.unlockTraining(input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" }); expect(mock.writes).toHaveLength(1);
  });
  it("original training completion and unrelated events cannot grant access", async () => {
    mock.tables.academy_audit_log.push({ id: 1, enrollmentId: 44, action: "migration_completion_recorded", metadata: { firstClassWeeklyReleaseUnlocked: true } },
      { id: 2, enrollmentId: 999, action: FIRST_CLASS_TRAINING_UNLOCK_ACTION, metadata: {} });
    expect(await readFirstClassTrainingUnlock(enrollment())).toEqual({ unlocked: false, unlockedAt: null });
    const dto = await caller(learner).agent.course({ enrollmentId: 44 });
    expect(dto.modules[20].releaseLocked).toBe(false); // Saved progress, never migration audit metadata.
    expect(dto.modules[21].releaseLocked).toBe(true); // Unrelated events cannot release later unfinished modules.
  });
  it("unrelated agent evidence cannot grant or deny the valid owned grant", async () => {
    await caller().admin.unlockTraining(input);
    const owned = structuredClone(event());
    const unrelated = { ...structuredClone(owned), id: 2, agentId: 20, metadata: { ...structuredClone(owned.metadata), agentId: 20 } };
    mock.tables.academy_audit_log.push(unrelated);
    expect(await readFirstClassTrainingUnlock(enrollment())).toEqual({ unlocked: true, unlockedAt: new Date("2026-12-29T16:00:00Z") });
    mock.tables.academy_audit_log[0].metadata.agentId = 20;
    await expect(readFirstClassTrainingUnlock(enrollment())).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    mock.tables.academy_audit_log[0].metadata.agentId = 10;
    expect(await readFirstClassTrainingUnlock(enrollment())).toEqual({ unlocked: true, unlockedAt: new Date("2026-12-29T16:00:00Z") });
  });
  it("DB errors and missing DB never invent absence or grant success", async () => {
    auditFailure(); await expect(caller(learner).agent.course({ enrollmentId: 44 })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: expect.not.stringContaining("SQL") });
    await expect(readFirstClassTrainingUnlock(enrollment())).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    state.db = null; await expect(caller().admin.unlockTraining(input)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" }); expect(mock.writes).toEqual([]);
  });
  it("non-First Class helper, home, course and review skip the new state read", async () => {
    course().isFirstClassTraining = false;
    const direct = await resolveFirstClassTrainingEnrollment(enrollment(), course()); expect(direct).toBe(enrollment()); expect(mock.reads).toEqual([]);
    await caller(learner).agent.home(); await caller(learner).agent.course({ enrollmentId: 44 });
    expect(mock.reads.filter(read => read.table === "academy_audit_log")).toEqual([]);
    auditFailure(); await expect(caller(learner).agent.course({ enrollmentId: 44 })).resolves.toBeTruthy();
    state.db = mock.db; expect((await caller().admin.learnerReview({ enrollmentId: 44 })).trainingUnlock).toBeNull();
  });
});

describe("real shared release helper", () => {
  it("true releases dates but preserves original release instant and does not create recap", () => {
    const modules = [{ id: 1, sortOrder: 0 }, { id: 2, sortOrder: 1 }];
    const e = { enrolledAt: now, status: "in_progress", firstClassWeeklyReleaseUnlocked: true };
    expect(firstClassModuleRelease(e, modules, 2, now)).toMatchObject({ releaseLocked: false, releaseAt: new Date(now.getTime() + FIRST_CLASS_WEEK_MS) });
    for (const flag of [false, undefined, "true", 1]) expect(firstClassModuleRelease({ ...e, firstClassWeeklyReleaseUnlocked: flag as any }, modules, 2, now).releaseLocked).toBe(true);
  });
  it.each([null, undefined, "invalid", "2026-02-30T00:00:00Z", new Date(NaN), new Date("2099-01-01T00:00:00Z")])('trusted true cannot bypass invalid/future anchor %s', enrolledAt => {
    expect(firstClassModuleRelease({ enrolledAt, firstClassWeeklyReleaseUnlocked: true }, [{ id: 1, sortOrder: 0 }], 1, now)).toMatchObject({ releaseLocked: true, releaseAt: null });
  });
  it("trusted true cannot bypass an absent module or invalid current clock", () => {
    const e = { enrolledAt: anchor, firstClassWeeklyReleaseUnlocked: true };
    expect(firstClassModuleRelease(e, [], 1, now).releaseLocked).toBe(true);
    expect(firstClassModuleRelease(e, [{ id: 1, sortOrder: 0 }], 1, new Date(NaN)).releaseLocked).toBe(true);
  });
});
