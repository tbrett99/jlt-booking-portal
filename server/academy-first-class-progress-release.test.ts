import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Express } from "express";
import { academyMockDb } from "./academy-staff-test-db";
import { FIRST_CLASS_WEEK_MS, firstClassModuleRelease } from "../shared/academy-first-class";

// Only external I/O is replaced. The actual middleware, ownership, membership,
// learning-path, release, draft policy, grant reader and HTTP handlers run intact.
const io = vi.hoisted(() => ({ db: null as any, user: null as any, draft: null as any,
  raw: vi.fn(), decrypted: vi.fn(), encrypted: vi.fn(), authenticate: vi.fn(),
  external: vi.fn(), notify: vi.fn(), events: vi.fn() }));
vi.mock("./db", () => ({ getDb: async () => io.db, getRawDbPool: async () => ({ execute: io.raw }), createInAppNotification: io.notify, getUpcomingAgentEvents: io.events }));
vi.mock("./storage", () => ({ storagePut: io.external, storagePutEncrypted: io.encrypted, storageGetDecrypted: io.decrypted, storageGetRawBounded: io.external, decryptPrivateStoragePayload: io.external }));
vi.mock("./_core/sdk", () => ({ sdk: { authenticateRequest: io.authenticate, verifySession: io.external } }));
vi.mock("./email", () => ({ sendDirectEmail: io.external, sendSupportEmail: io.external }));
import { academyRouter } from "./academy-router";
import { router } from "./_core/trpc";
import { academyPrivateAttachmentUrl } from "./academy-staff-access";
import { createAcademyDocumentDownloadUrl, registerAcademyDocumentDownloadRoutes } from "./academy-document-download-routes";
import { requireAcademyLearnerResourceAccess } from "./academy-first-class-access";
import { ACTIVE_ASSESSMENT_MESSAGE } from "./academy-assessment-policy";

const now = new Date("2026-11-20T12:34:56.789Z");
const anchor = new Date("2026-11-19T12:34:56.789Z");
const learner = { id: 10, role: "agent", name: "Synthetic saved-progress learner", email: "learner@example.test", isActive: true, portalStatus: "active", mustChangePassword: false };
const mounted = router({ academy: academyRouter });
const caller = (user: any = learner) => mounted.createCaller({ user, req: { headers: {} }, res: {} } as any).academy.agent;
const completedModuleIds = [...Array.from({ length: 19 }, (_, i) => 49 + i), 75];
const pdf = Buffer.from("%PDF-1.7\nSynthetic offline document\n%%EOF");
const keyFor = (id: number) => `academy/90/12345678-abcd-abcd-abcd-123456789012-${id}.pdf`;
let mock: ReturnType<typeof academyMockDb>;
let handlers: Record<string, (req: any, res: any) => Promise<any>>;
function lesson(id: number, moduleId: number, sortOrder: number) {
  return { id, moduleId, sortOrder, title: `Lesson ${id}`, isRequired: true, archivedAt: null,
    contentHtml: `<p>Saved teaching ${id}</p>`, summary: "Saved summary", videoTranscript: "Staff-only source",
    assessmentMode: "document_upload", requiresAssessment: true, requiresAcknowledgement: true,
    assessmentPassMark: 90, attachmentKey: keyFor(id), attachmentUrl: academyPrivateAttachmentUrl(keyFor(id)),
    attachmentName: `${id}.pdf`, embedPdf: true, assessmentTemplateKey: `academy/document-assessments/templates/90/${id}.pdf`,
    assessmentTemplateName: `${id}-template.pdf`, assessmentTemplateMimeType: "application/pdf", assessmentTemplateSize: 100 };
}
function response() {
  return { statusCode: 0, headersSent: false, headers: {} as Record<string, string>,
    status(code: number) { this.statusCode = code; return this; },
    set(headers: Record<string, string>) { Object.assign(this.headers, headers); return this; }, send: vi.fn(), end: vi.fn() };
}
async function http(kind: "inline" | "attachment" | "template" | "submission", lessonId: number) {
  const res = response();
  if (kind === "inline" || kind === "attachment") {
    await handlers["/api/academy/course-attachment/:objectKey"]({ params: { objectKey: keyFor(lessonId) }, query: kind === "inline" ? { view: "inline", lessonId: String(lessonId) } : {} }, res);
  } else {
    const attempt = mock.tables.academy_assessment_attempts.find(row => row.lessonId === lessonId);
    const url = createAcademyDocumentDownloadUrl({ kind, scope: "agent", userId: io.user.id, enrollmentId: 44, lessonId,
      ...(kind === "submission" ? { attemptId: attempt?.id } : {}) }, "https://offline.example.test");
    await handlers["/api/academy/assessment-document/:token"]({ params: { token: url.split("/").at(-1)! }, query: {} }, res);
  }
  return res;
}
const readProgressCount = () => mock.reads.filter(row => row.table === "academy_lesson_progress").length;
const kinds = ["inline", "attachment", "template", "submission"] as const;
beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(now);
  vi.stubEnv("JWT_SECRET", "synthetic-progress-release-test-only-secret");
  io.user = { ...learner }; io.draft = null;
  io.authenticate.mockImplementation(async () => io.user);
  io.events.mockResolvedValue([]); io.decrypted.mockResolvedValue(pdf);
  io.external.mockImplementation(() => { throw new Error("Unexpected external I/O: synthetic test only"); });
  io.encrypted.mockImplementation(io.external); vi.stubGlobal("fetch", io.external);
  io.raw.mockImplementation(async (sql: string, params: number[]) => {
    if (!/^SELECT .* FROM academy_assessment_drafts WHERE enrollmentId = \? LIMIT 1$/.test(sql)) throw new Error("Unexpected raw SQL: no writes or live reads allowed");
    return [io.draft?.enrollmentId === params[0] ? [io.draft] : []];
  });
  const modules = [...completedModuleIds, 76, 77].map((id, sortOrder) => ({ id, courseId: 33, sortOrder, releaseWeek: 0, title: `Module ${id}` }));
  const lessons = [...Array.from({ length: 52 }, (_, i) => lesson(200 + i, completedModuleIds[Math.floor(i * 20 / 52)]!, i)), lesson(500, 76, 0), lesson(502, 76, 1), lesson(503, 77, 0)];
  mock = academyMockDb({
    academy_courses: [{ id: 33, title: "Synthetic First Class course", status: "published", isFirstClassTraining: true, isCoreAcademy: false, isAcceleratorJourney: false }],
    academy_modules: modules, academy_lessons: lessons,
    academy_enrollments: [{ id: 44, agentId: 10, courseId: 33, status: "in_progress", enrolledAt: anchor, startedAt: anchor, completedAt: null }],
    academy_access: [{ id: 55, agentId: 10, status: "active" }],
    agent_crm_profiles: [{ id: 1, userId: 10, membershipTier: "First Class", trainingStage: "Agent Accelerator" }],
    academy_lesson_progress: Array.from({ length: 52 }, (_, i) => ({ id: i + 1, enrollmentId: 44, lessonId: 200 + i, startedAt: anchor, acknowledgedAt: anchor, completedAt: anchor })),
    academy_assessment_attempts: lessons.map((item, i) => ({ id: 1000 + i, enrollmentId: 44, lessonId: item.id, status: "feedback_acknowledged", passed: i < 52, score: i < 52 ? 90 : 60, takenAt: anchor,
      submissionFileKey: `academy/document-assessments/submissions/44/${item.id}.pdf`, submissionFileName: `${item.id}-submission.pdf`, submissionMimeType: "application/pdf" })),
    academy_questions: [], academy_assessment_responses: [], academy_assessment_question_resets: [], academy_audit_log: [],
    staff_academy_uploads: lessons.map((item, i) => ({ id: i + 1, userId: 90, courseId: 33, objectKey: keyFor(item.id), kind: "attachment" })),
    users: [learner], business_staff_memberships: [],
  }); io.db = mock.db; handlers = {};
  registerAcademyDocumentDownloadRoutes({ get(path: string, handler: any) { handlers[path] = handler; } } as unknown as Express);
});
afterEach(() => {
  expect(mock.writes).toEqual([]); expect(mock.tables.academy_audit_log).toEqual([]);
  expect(io.notify).not.toHaveBeenCalled(); expect(io.external).not.toHaveBeenCalled(); expect(io.encrypted).not.toHaveBeenCalled();
  vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe("saved 20-module / 52-of-55 First Class automatic availability through actual routes", () => {
  it("home and course revisit modules 49..75 and expose only current 500, without a grant, replay, backfill or extra progress read", async () => {
    const before = structuredClone(mock.tables);
    const home = await caller().home();
    expect(readProgressCount()).toBe(1);
    expect(home.enrolments[0]).toMatchObject({ nextLesson: { id: 500 }, nextReleaseLabel: null, status: "in_progress", completedAt: null,
      progress: { requiredLessons: 55, completedRequiredLessons: 52, percentage: 95, isComplete: false } });
    const dto = await caller().course({ enrollmentId: 44 });
    expect(readProgressCount()).toBe(2);
    expect(dto.modules).toHaveLength(22);
    for (const module of dto.modules.slice(0, 20)) {
      expect(module.releaseLocked).toBe(false);
      expect(module.lessons.every(item => !item.locked && item.contentHtml && item.progress?.completedAt)).toBe(true);
    }
    expect(dto.modules[19]).toMatchObject({ id: 75, releaseAt: new Date(anchor.getTime() + 19 * FIRST_CLASS_WEEK_MS) });
    expect(dto.modules[20]).toMatchObject({ id: 76, releaseLocked: false, releaseAt: new Date(anchor.getTime() + 20 * FIRST_CLASS_WEEK_MS) });
    expect(dto.modules[20].lessons[0]).toMatchObject({ id: 500, locked: false, contentHtml: "<p>Saved teaching 500</p>", progress: null });
    expect(dto.modules[20].lessons[1]).toMatchObject({ id: 502, locked: true, contentHtml: null, attachmentKey: null, progress: null });
    expect(dto.modules[21]).toMatchObject({ id: 77, releaseLocked: true });
    expect(dto.modules[21].lessons[0]).toMatchObject({ id: 503, locked: true, contentHtml: null, attachmentKey: null, progress: null });
    expect(JSON.stringify(dto)).not.toContain("Staff-only source");
    expect(mock.tables).toEqual(before);
  });
  it("fresh sequential template guard permits current 500 and completed 251, but denies unfinished 502 and 503", async () => {
    const before = structuredClone(mock.tables);
    await expect(caller().getDocumentAssessmentTemplate({ enrollmentId: 44, lessonId: 500, origin: "https://offline.example.test" })).resolves.toMatchObject({ name: "500-template.pdf" });
    await expect(caller().getDocumentAssessmentTemplate({ enrollmentId: 44, lessonId: 251, origin: "https://offline.example.test" })).resolves.toMatchObject({ name: "251-template.pdf" });
    await expect(caller().getDocumentAssessmentTemplate({ enrollmentId: 44, lessonId: 502, origin: "https://offline.example.test" })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("Complete") });
    await expect(caller().getDocumentAssessmentTemplate({ enrollmentId: 44, lessonId: 503, origin: "https://offline.example.test" })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("scheduled") });
    await expect(caller().completeLesson({ enrollmentId: 44, lessonId: 500 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Pass the knowledge check before completing this lesson" });
    await expect(caller().submitDocumentAssessment({ enrollmentId: 44, lessonId: 500, fileName: "work.pdf", fileBase64: pdf.toString("base64"), mimeType: "application/pdf" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("acknowledge") });
    expect(mock.tables).toEqual(before);
  });
  it.each(kinds)("actual private %s HTTP permits completed 251 and current 500, denies unfinished 502/503, and never writes progress", async kind => {
    const before = structuredClone(mock.tables);
    for (const id of [251, 500]) {
      const res = await http(kind, id); expect(res.statusCode).toBe(200); expect(res.send).toHaveBeenCalledWith(pdf);
      expect(res.headers["Cache-Control"]).toBe("private, no-store, max-age=0");
    }
    expect(io.decrypted).toHaveBeenCalledTimes(2);
    for (const id of [502, 503]) { const res = await http(kind, id); expect(res.statusCode).toBe(404); expect(res.send).not.toHaveBeenCalled(); }
    expect(io.decrypted).toHaveBeenCalledTimes(2); expect(mock.tables).toEqual(before);
  });
  it("one private guard snapshot reads progress once, with no additional availability query", async () => {
    await requireAcademyLearnerResourceAccess(10, 44, 500);
    expect(readProgressCount()).toBe(1);
  });
  it("resetting the last completed required module moves fresh home, course and guard availability backwards", async () => {
    await caller().course({ enrollmentId: 44 });
    mock.tables.academy_lesson_progress.find(item => item.lessonId === 251).completedAt = null;
    const before = structuredClone(mock.tables);
    expect((await caller().home()).enrolments[0].nextLesson).toMatchObject({ id: 251 });
    const dto = await caller().course({ enrollmentId: 44 });
    expect(dto.modules[19].releaseLocked).toBe(false); // Now the current required module.
    expect(dto.modules[20].releaseLocked).toBe(true);
    await expect(caller().getDocumentAssessmentTemplate({ enrollmentId: 44, lessonId: 500, origin: "https://offline.example.test" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(requireAcademyLearnerResourceAccess(10, 44, 500)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.tables).toEqual(before);
  });
  it.each(kinds)("post-storage %s HTTP rechecks a completion reset instead of retaining progress-derived availability", async kind => {
    io.decrypted.mockImplementation(async () => { mock.tables.academy_lesson_progress.find(item => item.lessonId === 251).completedAt = null; return pdf; });
    const res = await http(kind, 500); expect(res.statusCode).toBe(404); expect(res.send).not.toHaveBeenCalled(); expect(io.decrypted).toHaveBeenCalledOnce();
    expect(mock.tables.academy_lesson_progress.filter(item => item.completedAt)).toHaveLength(51);
  });
  it.each([null, "not-a-date", "2026-02-30T00:00:00Z", new Date(NaN), new Date("2099-01-01T00:00:00Z")])("invalid/future anchor %s still denies saved completed and next modules in actual routes and HTTP", async enrolledAt => {
    mock.tables.academy_enrollments[0].enrolledAt = enrolledAt;
    expect((await caller().course({ enrollmentId: 44 })).modules.every(item => item.releaseLocked)).toBe(true);
    expect((await caller().home()).enrolments[0].nextLesson).toBeNull();
    for (const id of [251, 500]) {
      await expect(caller().getDocumentAssessmentTemplate({ enrollmentId: 44, lessonId: id, origin: "https://offline.example.test" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect((await http("template", id)).statusCode).toBe(404);
    }
    expect(io.decrypted).not.toHaveBeenCalled();
  });
  it("foreign-enrolment progress and untrusted client completion cannot skip current 500", async () => {
    mock.tables.academy_lesson_progress.push(...[500, 502, 503].map((lessonId, i) => ({ id: 90 + i, enrollmentId: 999, lessonId, completedAt: anchor })));
    const dto = await caller().course({ enrollmentId: 44, progress: [{ lessonId: 500, completedAt: anchor }], firstClassWeeklyReleaseUnlocked: true } as any);
    expect(dto.progress.completedRequiredLessons).toBe(52);
    expect(dto.modules[20].lessons[0].locked).toBe(false); expect(dto.modules[20].lessons[1].locked).toBe(true); expect(dto.modules[21].releaseLocked).toBe(true);
    expect((await caller().home()).enrolments[0].nextLesson).toMatchObject({ id: 500 });
    expect((await http("template", 502)).statusCode).toBe(404); expect((await http("template", 503)).statusCode).toBe(404);
    await expect(caller({ ...learner, id: 20 }).course({ enrollmentId: 44 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("archived required lessons, archived-only modules and empty modules cannot contribute completion or release", async () => {
    mock.tables.academy_modules.push({ id: 78, courseId: 33, sortOrder: 22, releaseWeek: 0 }, { id: 79, courseId: 33, sortOrder: 23, releaseWeek: 0 });
    mock.tables.academy_lessons.push({ ...lesson(504, 78, 0), archivedAt: anchor });
    mock.tables.academy_lesson_progress.push({ id: 90, enrollmentId: 44, lessonId: 504, completedAt: anchor });
    const dto = await caller().course({ enrollmentId: 44 });
    expect(dto.progress).toMatchObject({ requiredLessons: 55, completedRequiredLessons: 52 });
    expect(dto.modules.slice(22).map(item => ({ releaseLocked: item.releaseLocked, lessons: item.lessons }))).toEqual([{ releaseLocked: true, lessons: [] }, { releaseLocked: true, lessons: [] }]);
    await expect(requireAcademyLearnerResourceAccess(10, 44, 504)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("a partly completed later module does not release until all its active required lessons complete", async () => {
    mock.tables.academy_lessons.push(lesson(505, 77, 1));
    mock.tables.academy_lesson_progress.push({ id: 90, enrollmentId: 44, lessonId: 503, completedAt: anchor });
    expect((await caller().course({ enrollmentId: 44 })).modules[21].releaseLocked).toBe(true);
    await expect(requireAcademyLearnerResourceAccess(10, 44, 503)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it.each(["membership", "access", "owner", "publication"])("fresh %s protection still denies progress-released private content", async mode => {
    if (mode === "membership") mock.tables.agent_crm_profiles[0].membershipTier = "Business Class";
    if (mode === "access") mock.tables.academy_access[0].status = "revoked";
    if (mode === "owner") mock.tables.academy_enrollments[0].agentId = 20;
    if (mode === "publication") mock.tables.academy_courses[0].status = "draft";
    await expect(caller().course({ enrollmentId: 44 })).rejects.toMatchObject({ code: ["membership", "access"].includes(mode) ? "FORBIDDEN" : "NOT_FOUND" });
    expect((await http("template", 500)).statusCode).toBe(404); expect(io.decrypted).not.toHaveBeenCalled();
  });
  it("ordinary courses retain their existing no-weekly-lock and sequential behavior, without the First Class audit read", async () => {
    mock.tables.academy_courses[0].isFirstClassTraining = false;
    mock.tables.agent_crm_profiles[0].membershipTier = "Business Class";
    const dto = await caller().course({ enrollmentId: 44 });
    expect(dto.modules.every(item => !item.releaseLocked)).toBe(true);
    expect(dto.modules[20].lessons[0].locked).toBe(false); expect(dto.modules[20].lessons[1].locked).toBe(true);
    expect(mock.reads.filter(item => item.table === "academy_audit_log")).toEqual([]);
    expect((await http("template", 500)).statusCode).toBe(200); expect((await http("template", 503)).statusCode).toBe(404);
  });
  it("actual active assessment draft continues to redact lessons and block fresh template/private guards", async () => {
    io.draft = { draftId: "12345678-abcd-abcd-abcd-123456789012", enrollmentId: 44, lessonId: 500, revision: 0, status: "active", answers: [], startedAt: anchor, updatedAt: anchor, submittedAttemptId: null };
    const dto = await caller().course({ enrollmentId: 44 });
    expect(dto.assessmentDraft).toMatchObject({ lessonId: 500, draftId: io.draft.draftId });
    expect(dto.modules[20].lessons[0].contentHtml).toBeNull();
    await expect(caller().getDocumentAssessmentTemplate({ enrollmentId: 44, lessonId: 500, origin: "https://offline.example.test" })).rejects.toMatchObject({ code: "FORBIDDEN", message: ACTIVE_ASSESSMENT_MESSAGE });
    for (const id of [251, 500]) expect((await http("template", id)).statusCode).toBe(404);
    expect(io.decrypted).not.toHaveBeenCalled();
  });
  it("actionable earlier feedback still prevents opening the automatically current lesson", async () => {
    const earlier = mock.tables.academy_lessons.find(item => item.id === 251);
    earlier.isRequired = false;
    mock.tables.academy_lesson_progress.find(item => item.lessonId === 251).completedAt = null;
    const attempt = mock.tables.academy_assessment_attempts.find(item => item.lessonId === 251);
    attempt.status = "feedback_pending"; attempt.passed = false;
    await expect(caller().getDocumentAssessmentTemplate({ enrollmentId: 44, lessonId: 500, origin: "https://offline.example.test" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("acknowledge") });
  });
});

describe("shared progress release calculation preserves exact identity and canonical ordering", () => {
  const e = { id: 44, enrolledAt: anchor, status: "in_progress" };
  const modules = [{ id: 77, sortOrder: 10 }, { id: 50, sortOrder: 0 }, { id: 49, sortOrder: 0 }, { id: 76, sortOrder: 2 }];
  const lessons = [{ id: 503, moduleId: 77, sortOrder: 0, isRequired: true }, { id: 502, moduleId: 76, sortOrder: 0, isRequired: true },
    { id: 500, moduleId: 76, sortOrder: 0, isRequired: true }, { id: 251, moduleId: 50, sortOrder: 0, isRequired: true }, { id: 250, moduleId: 49, sortOrder: 0, isRequired: true }];
  const progress = [250, 251].map(lessonId => ({ enrollmentId: 44, lessonId, completedAt: anchor }));
  it("sorts modules by sortOrder,id and lessons by sortOrder,id independently of input order", () => {
    const context = { enrollmentId: 44, lessons, progress };
    expect(firstClassModuleRelease(e, modules, 50, now, context)).toMatchObject({ releaseLocked: false, releaseAt: new Date(anchor.getTime() + FIRST_CLASS_WEEK_MS) });
    expect(firstClassModuleRelease(e, modules, 76, now, context).releaseLocked).toBe(false);
    expect(firstClassModuleRelease(e, modules, 77, now, context).releaseLocked).toBe(true);
    // Removing the canonically earlier module's completion moves current back,
    // despite module 50's completed recap being independently available.
    expect(firstClassModuleRelease(e, modules, 76, now, { ...context, progress: progress.slice(1) }).releaseLocked).toBe(true);
    expect(firstClassModuleRelease(e, modules, 50, now, { ...context, progress: progress.slice(1) }).releaseLocked).toBe(false);
  });
  it("does not accept another context/enrolment's lesson identities or progress counts", () => {
    expect(firstClassModuleRelease(e, modules, 76, now, { enrollmentId: 999, lessons, progress }).releaseLocked).toBe(true);
    expect(firstClassModuleRelease(e, modules, 76, now, { enrollmentId: 44, lessons, progress: progress.map(item => ({ ...item, enrollmentId: 999 })) }).releaseLocked).toBe(true);
    expect(firstClassModuleRelease(e, modules, 76, now, { enrollmentId: 44, lessons, progress: progress.map(item => ({ ...item, lessonId: item.lessonId + 10000 })) }).releaseLocked).toBe(true);
  });
  it("no-context calls retain the original signature and time-only weekly thresholds", () => {
    expect(firstClassModuleRelease(e, modules, 76, now).releaseLocked).toBe(true);
    const threshold = new Date(anchor.getTime() + 2 * FIRST_CLASS_WEEK_MS);
    expect(firstClassModuleRelease(e, modules, 76, threshold).releaseLocked).toBe(false);
  });
});
