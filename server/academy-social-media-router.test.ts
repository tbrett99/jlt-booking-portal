import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { academyMockDb } from "./academy-staff-test-db";
import { TRPCError } from "@trpc/server";

const state = vi.hoisted(() => ({ db: null as any, raw: vi.fn(), notify: vi.fn(), emails: vi.fn() }));
vi.mock("./db", () => ({ getDb: async () => state.db, getRawDbPool: async () => ({ execute: state.raw }), createInAppNotification: state.notify, getUpcomingAgentEvents: async () => [] }));
vi.mock("./storage", () => ({ storagePut: vi.fn(), storagePutEncrypted: vi.fn(), storageGetDecrypted: vi.fn() }));
vi.mock("./email", () => ({ sendDirectEmail: state.emails, sendSupportEmail: state.emails }));
vi.mock("./agent-development-router", () => ({ assignAcceleratorEntryActions: vi.fn(), releaseAvailableJourneyActions: vi.fn() }));
vi.mock("./academy-email-alerts", () => ({ ACADEMY_ALERT_EVENTS: ["course_assigned"], academyAlertAllowsModuleScope: vi.fn(), academyAlertTemplateHint: vi.fn(), dispatchAcademyEmailAlerts: vi.fn(), hasActiveAcademySupportAlert: vi.fn() }));
vi.mock("./business-staff-access", () => ({ getBusinessStaffAuthority: async () => ({ managed: false }), assertBusinessStaffRouteAllowed: vi.fn() }));
vi.mock("./staff-access", () => ({ isFullAdmin: (user: any) => ["admin", "super_admin"].includes(user.role), requireInstructorCourse: async (user: any) => { if (!["admin", "super_admin"].includes(user.role)) throw new TRPCError({ code: "FORBIDDEN" }); }, getInstructorCourseIds: async () => [], assertNotSelfReview: vi.fn(), recordStaffOperation: vi.fn() }));
vi.mock("./academy-assessment-drafts", async original => ({ ...await original<typeof import("./academy-assessment-drafts")>(), getAcademyAssessmentDraftState: async () => ({ ready: true, row: null }) }));
import { academyRouter } from "./academy-router";

const learner = { id: 10, role: "agent", name: "Fictional agent", email: "agent@example.test", isActive: true, portalStatus: "active" };
const admin = { ...learner, id: 47, role: "super_admin" };
const social = { id: 3, title: "Social Media Academy", status: "published", isCoreAcademy: false, isAcceleratorJourney: false, isFirstClassTraining: false };
let mock: ReturnType<typeof academyMockDb>;
const caller = (user: any = learner) => academyRouter.createCaller({ user, req: {}, res: {} } as any);
const ownEnrollment = (courseId = 3, status = "assigned", id = 44) => ({ id, agentId: 10, courseId, status, enrolledById: 47, enrolledAt: new Date("2026-11-01T12:00:00Z"), dueDate: null, completedAt: null });
function enroll(courseId = 3, status = "assigned") { mock.tables.academy_enrollments.push(ownEnrollment(courseId, status)); }
function snapshot() { return structuredClone(mock.tables); }
beforeEach(() => {
  vi.clearAllMocks();
  mock = academyMockDb({ users: [learner, admin], academy_courses: [social], academy_enrollments: [], academy_access: [], academy_modules: [], academy_lessons: [], academy_lesson_progress: [], academy_assessment_attempts: [], academy_assessment_responses: [], academy_assessment_question_resets: [], academy_audit_log: [], admin_onboarding_checklist: [], agent_crm_profiles: [], business_staff_memberships: [] });
  state.db = mock.db;
  state.raw.mockReset().mockImplementation(async (query: string, params: any[]) => {
    expect(query).toContain("INSERT INTO academy_enrollments");
    if (query.includes("SELECT u.id")) {
      expect(params).toEqual([3, 10]);
      const user = mock.tables.users.find(item => item.id === params[1]);
      const course = mock.tables.academy_courses.find(item => item.id === params[0]);
      if (user?.role === "agent" && user.isActive && ["onboarding", "active"].includes(user.portalStatus) && course?.status === "published" && !course.isCoreAcademy && !course.isAcceleratorJourney && !course.isFirstClassTraining && !mock.tables.academy_enrollments.some(item => item.agentId === user.id && item.courseId === course.id)) mock.tables.academy_enrollments.push({ ...ownEnrollment(), enrolledById: 10 });
    } else {
      expect(params).toHaveLength(5);
      mock.tables.academy_enrollments.push({ ...ownEnrollment(params[1]), agentId: params[0], enrolledById: params[2], journeyStartedAt: params[3], dueDate: params[4] });
    }
    return [{ insertId: 44, affectedRows: 1 }];
  });
});
afterEach(() => vi.restoreAllMocks());

describe("Social Media actual learner routes", () => {
  it.each(["active", "onboarding"])("read-only home prepares an eligible %s account without granting onboarding", async portalStatus => {
    mock.tables.users[0].portalStatus = portalStatus;
    const before = snapshot();
    expect(await caller({ ...learner, portalStatus }).agent.home()).toMatchObject({ learnerId: 10, hasAccess: false, hasSocialMediaAccess: false, needsSocialMediaEnrollment: true, enrolments: [], firstClassCourses: [] });
    expect(snapshot()).toEqual(before); expect(mock.writes).toEqual([]); expect(state.raw).not.toHaveBeenCalled(); expect(state.notify).not.toHaveBeenCalled();
  });
  it("explicit preparation assigns only the owning learner and repeated preparation preserves all records", async () => {
    expect(await caller().agent.prepareSocialMediaAccess()).toEqual({ available: true });
    const before = snapshot();
    expect(await caller().agent.prepareSocialMediaAccess()).toEqual({ available: true });
    expect(snapshot()).toEqual(before);
    expect(await caller().agent.home()).toMatchObject({ hasAccess: false, hasSocialMediaAccess: true, needsSocialMediaEnrollment: false, enrolments: [{ id: 44, course: { id: 3 } }], firstClassCourses: [] });
    expect(mock.tables.academy_access).toEqual([]); expect(mock.tables.admin_onboarding_checklist).toEqual([]); expect(mock.tables.agent_crm_profiles).toEqual([]); expect(mock.writes).toEqual([]); expect(state.notify).not.toHaveBeenCalled(); expect(state.emails).not.toHaveBeenCalled();
  });
  it.each(["completed", "waived", "in_progress"])("preparation retains %s progress and assessment history", async status => {
    enroll(3, status); mock.tables.academy_enrollments[0].completedAt = new Date("2026-11-02T12:00:00Z"); mock.tables.academy_lesson_progress.push({ id: 8, enrollmentId: 44, lessonId: 21, completedAt: new Date() }); mock.tables.academy_assessment_attempts.push({ id: 9, enrollmentId: 44, score: 100 });
    const before = snapshot(); expect(await caller().agent.prepareSocialMediaAccess()).toEqual({ available: true }); expect(snapshot()).toEqual(before);
  });
  it.each(["cancelled", "paused", "suspended", "in_notice"])("fresh %s account cannot prepare or receive Social Media-only access", async portalStatus => {
    mock.tables.users[0].portalStatus = portalStatus;
    expect(await caller().agent.home()).toMatchObject({ hasAccess: false, hasSocialMediaAccess: false, needsSocialMediaEnrollment: false, enrolments: [] });
    await expect(caller().agent.prepareSocialMediaAccess()).rejects.toMatchObject({ code: "FORBIDDEN" }); expect(state.raw).not.toHaveBeenCalled();
  });
  it("fresh inactive account cannot prepare", async () => {
    mock.tables.users[0].isActive = false; await expect(caller().agent.prepareSocialMediaAccess()).rejects.toMatchObject({ code: "FORBIDDEN" }); expect(state.raw).not.toHaveBeenCalled();
  });
  it.each(["admin", "super_admin"])("staff %s cannot invoke own-agent preparation", async role => {
    await expect(caller({ ...admin, role }).agent.prepareSocialMediaAccess()).rejects.toMatchObject({ code: "FORBIDDEN" }); expect(state.raw).not.toHaveBeenCalled();
  });
  it.each(["draft", "archived"])("%s Social Media does not grant availability or create records", async status => {
    mock.tables.academy_courses[0].status = status;
    expect(await caller().agent.prepareSocialMediaAccess()).toEqual({ available: false }); expect(await caller().agent.home()).toMatchObject({ hasAccess: false, hasSocialMediaAccess: false, needsSocialMediaEnrollment: false }); expect(state.raw).not.toHaveBeenCalled();
  });
  it.each(["isCoreAcademy", "isAcceleratorJourney", "isFirstClassTraining"])("reflagged Social Media %s cannot use universal access", async flag => {
    mock.tables.academy_courses[0][flag] = true; expect(await caller().agent.prepareSocialMediaAccess()).toEqual({ available: false }); expect(await caller().agent.home()).toMatchObject({ hasSocialMediaAccess: false, needsSocialMediaEnrollment: false }); expect(state.raw).not.toHaveBeenCalled();
  });
  it("Social Media-only home never displays other ordinary or First Class enrolments", async () => {
    mock.tables.academy_courses.push({ ...social, id: 5, title: "Other course" }, { ...social, id: 4, title: "First Class", isFirstClassTraining: true }); enroll(); enroll(5); enroll(4);
    const result = await caller().agent.home(); expect(result.hasAccess).toBe(false); expect(result.enrolments.map(item => item.course.id)).toEqual([3]); expect(result.firstClassCourses).toEqual([]); expect(mock.writes).toEqual([]);
  });
  it("general access keeps its original courses while Social Media remains distinct", async () => {
    mock.tables.academy_access.push({ id: 1, agentId: 10, status: "active" }); mock.tables.academy_courses.push({ ...social, id: 5, title: "Other course" }); enroll(); enroll(5);
    const result = await caller().agent.home(); expect(result.hasAccess).toBe(true); expect(result.hasSocialMediaAccess).toBe(true); expect(result.enrolments.map(item => item.course.id)).toEqual([3, 5]);
  });
  it("revoked general access does not hide Social Media or restore any other course", async () => {
    mock.tables.academy_access.push({ id: 1, agentId: 10, status: "revoked" }); enroll(); expect(await caller().agent.home()).toMatchObject({ hasAccess: false, hasSocialMediaAccess: true, enrolments: [{ course: { id: 3 } }] }); expect(mock.tables.academy_access[0].status).toBe("revoked");
  });
  it("learner course resolver permits own Social Media without general access, not another course", async () => {
    enroll(); expect((await caller().agent.course({ enrollmentId: 44 })).course.id).toBe(3);
    mock.tables.academy_courses.push({ ...social, id: 5 }); mock.tables.academy_enrollments[0].courseId = 5;
    await expect(caller().agent.course({ enrollmentId: 44 })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("borrowed enrolment cannot be resolved", async () => {
    enroll(); mock.tables.academy_enrollments[0].agentId = 11; await expect(caller().agent.course({ enrollmentId: 44 })).rejects.toMatchObject({ code: "NOT_FOUND" }); expect(mock.writes).toEqual([]);
  });
  it("staff preview stays read-only and never invokes automatic preparation", async () => {
    const before = snapshot(); expect((await caller(admin).agent.previewHome()).isPreview).toBe(true); expect(snapshot()).toEqual(before); expect(state.raw).not.toHaveBeenCalled(); expect(mock.writes).toEqual([]);
  });
});

describe("Social Media actual staff enrolment", () => {
  it("manual assignment of Social Media avoids broad onboarding/Core side effects", async () => {
    const result = await caller(admin).admin.enroll({ agentId: 10, courseId: 3, dueDate: null }); expect(result.created).toBe(true); expect(result.enrollment.courseId).toBe(3);
    expect(mock.tables.academy_access).toEqual([]); expect(mock.tables.admin_onboarding_checklist).toEqual([]); expect(mock.tables.agent_crm_profiles).toEqual([]); expect(mock.writes.map(item => item.table)).toEqual(["academy_audit_log"]);
  });
  it("an existing Social Media enrolment returns idempotently without reset or access grant", async () => {
    enroll(3, "completed"); const before = snapshot(); expect((await caller(admin).admin.enroll({ agentId: 10, courseId: 3, dueDate: new Date() })).created).toBe(false); expect(snapshot()).toEqual(before); expect(state.raw).not.toHaveBeenCalled();
  });
  it("a deliberate due date updates only an incomplete enrolment", async () => {
    enroll(); const date = new Date("2027-01-12T12:00:00Z"); await caller(admin).admin.enroll({ agentId: 10, courseId: 3, dueDate: date }); expect(mock.tables.academy_enrollments[0].dueDate).toEqual(date); expect(mock.writes.map(item => item.table)).toEqual(["academy_enrollments"]);
  });
  it.each(["draft", "archived"])("%s selection is rejected before any broad side effects", async status => {
    mock.tables.academy_courses[0].status = status; await expect(caller(admin).admin.enroll({ agentId: 10, courseId: 3 })).rejects.toMatchObject({ code: "BAD_REQUEST" }); expect(mock.writes).toEqual([]); expect(state.raw).not.toHaveBeenCalled();
  });
  it("missing course fails before any access/core changes", async () => {
    await expect(caller(admin).admin.enroll({ agentId: 10, courseId: 77 })).rejects.toMatchObject({ code: "NOT_FOUND" }); expect(mock.writes).toEqual([]); expect(state.raw).not.toHaveBeenCalled();
  });
  it("eligible list excludes inactive, non-agent and non-current accounts", async () => {
    mock.tables.users.push({ ...learner, id: 11, portalStatus: "onboarding" }, { ...learner, id: 12, isActive: false }, { ...learner, id: 13, portalStatus: "cancelled" }, { ...learner, id: 14, portalStatus: "paused" });
    expect((await caller(admin).admin.enrolmentAgents()).map(item => item.id)).toEqual([10, 11]); expect(mock.writes).toEqual([]);
  });
  it("agents cannot use the staff directory or enrolment mutation", async () => {
    await expect(caller().admin.enrolmentAgents()).rejects.toMatchObject({ code: "FORBIDDEN" }); await expect(caller().admin.enroll({ agentId: 10, courseId: 3 })).rejects.toMatchObject({ code: "FORBIDDEN" }); expect(state.raw).not.toHaveBeenCalled();
  });
});
