import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import type { Express } from "express";
import { academyMockDb } from "./academy-staff-test-db";
import { ACTIVE_ASSESSMENT_MESSAGE } from "./academy-assessment-policy";
import { FIRST_CLASS_UPGRADE_MESSAGE, FIRST_CLASS_WEEK_MS } from "../shared/academy-first-class";

const external = vi.hoisted(() => ({ db: null as any, user: null as any, authenticate: vi.fn(), storage: vi.fn(), raw: vi.fn() }));
// Only external boundaries are doubled. Course predicates, fresh eligibility,
// staff/business authority, assessment policy and HTTP handlers all remain real.
vi.mock("./db", () => ({ getDb: async () => external.db, getRawDbPool: async () => ({ execute: external.raw }) }));
vi.mock("./_core/sdk", () => ({ sdk: { authenticateRequest: external.authenticate } }));
vi.mock("./storage", () => ({ storageGetDecrypted: external.storage }));
import { hasSocialMediaAcademyAccess } from "./academy-social-media";
import { requireAcademyLearnerResourceAccess } from "./academy-first-class-access";
import { createAcademyDocumentDownloadUrl, registerAcademyDocumentDownloadRoutes } from "./academy-document-download-routes";

const now = new Date("2026-12-17T09:00:00.000Z");
const anchor = new Date("2026-12-16T09:00:00.000Z");
const key = "academy/90/12345678-abcd-abcd-abcd-123456789012-guide.pdf";
const privateUrl = `https://portal.thejltgroup.co.uk/api/academy/course-attachment/${encodeURIComponent(key)}`;
const pdf = Buffer.from("%PDF-1.7\nSynthetic offline private bytes\n%%EOF");
const learner = { id: 10, role: "agent", isActive: true, portalStatus: "active", mustChangePassword: false, name: "Synthetic learner" };
const kinds = ["inline", "attachment", "template", "submission"] as const;
type Kind = typeof kinds[number];
let mock: ReturnType<typeof academyMockDb>;
let routes: Record<string, (req: any, res: any) => any>;

/** Extend the external academyMockDb read adapter with genuine left joins and
 * interpolated IN SQL used by real staff/business authority. Evaluate actual
 * Drizzle predicates, not canned result sequences or authorization mocks. */
function relationalDb() {
  const column = (item: any) => !!item?.table && typeof item.name === "string";
  const value = (item: any, binding: Record<string, any>): any => {
    if (column(item)) return binding[getTableName(item.table)]?.[item.name];
    if (Array.isArray(item)) return item.map(v => value(v, binding));
    if (item && typeof item === "object" && "encoder" in item) return item.value;
    return item;
  };
  const matches = (predicate: any, binding: Record<string, any>): boolean => {
    if (!predicate) return true;
    const chunks: any[] = predicate.queryChunks ?? [];
    const columns = chunks.filter(column);
    if (columns.length) {
      const at = chunks.indexOf(columns[0]);
      const op = chunks[at + 1]?.value?.join("").trim();
      const left = value(columns[0], binding), right = value(chunks[at + 2], binding);
      if (op === "is null") return left == null;
      if (op === "=") return left === right;
      if (op === "<>") return left !== right;
      if (op === "in") return right.includes(left);
      if (op === "IN (") return chunks.slice(at + 2).filter(item => typeof item === "number").includes(left);
      if (op === "<=") return left <= right;
      throw new Error(`Unsupported external relational SQL operator: ${op}`);
    }
    const nested = chunks.filter(item => !!item?.queryChunks);
    if (nested.length) return nested.every(item => matches(item, binding));
    throw new Error("Unsupported external relational SQL expression");
  };
  const project = (projection: any, binding: Record<string, any>, base: string): any => {
    if (!projection) return { ...binding[base] };
    if (column(projection)) return value(projection, binding);
    if (projection?.[Symbol.for("drizzle:IsDrizzleTable")]) return { ...binding[getTableName(projection)] };
    return Object.fromEntries(Object.entries(projection).map(([name, item]) => [name, project(item, binding, base)]));
  };
  return { ...mock.db, select(projection?: any) {
    let base = "", bindings: Record<string, any>[] = [], predicate: any, max = Infinity;
    const join = (table: any, condition: any, left: boolean) => {
      const name = getTableName(table);
      bindings = bindings.flatMap(binding => {
        const rows = (mock.tables[name] ?? []).map(row => ({ ...binding, [name]: row })).filter(next => matches(condition, next));
        if (rows.length || !left) return rows;
        const nullRow = Object.fromEntries(Object.values(table).filter(column).map((item: any) => [item.name, null]));
        return [{ ...binding, [name]: nullRow }];
      });
      return query;
    };
    const query: any = {
      from(table: any) { base = getTableName(table); mock.reads.push({ table: base, projection }); bindings = (mock.tables[base] ?? []).map(row => ({ [base]: row })); return query; },
      innerJoin(table: any, condition: any) { return join(table, condition, false); },
      leftJoin(table: any, condition: any) { return join(table, condition, true); },
      where(condition: any) { predicate = condition; return query; },
      orderBy() { return query; },
      limit(n: number) { max = n; return query; },
      then(resolve: any, reject: any) { return Promise.resolve().then(() => bindings.filter(binding => matches(predicate, binding)).slice(0, max).map(binding => project(projection, binding, base))).then(resolve, reject); },
    };
    return query;
  } };
}
function lesson(id: number, moduleId: number, sortOrder: number) {
  return { id, moduleId, sortOrder, title: `Synthetic lesson ${id}`, isRequired: true, archivedAt: null,
    assessmentMode: "document_upload", assessmentTemplateKey: `synthetic/template-${id}.pdf`, assessmentTemplateName: "Template.pdf", assessmentTemplateMimeType: "application/pdf",
    attachmentKey: key, attachmentUrl: privateUrl, attachmentName: "Guide.pdf", embedPdf: true };
}
function response() {
  return { statusCode: 0, headersSent: false, headers: {} as Record<string, string>, status(code: number) { this.statusCode = code; return this; },
    set(headers: Record<string, string>) { Object.assign(this.headers, headers); return this; }, end: vi.fn(), send: vi.fn() };
}
async function http(kind: Kind, options: { lessonId?: number; enrollmentId?: number; userId?: number; scope?: "agent" | "staff"; objectKey?: string; attemptId?: number } = {}) {
  const res = response(), lessonId = options.lessonId ?? 11;
  if (kind === "inline" || kind === "attachment") {
    await routes["/api/academy/course-attachment/:objectKey"]({ params: { objectKey: options.objectKey ?? key }, query: kind === "inline" ? { view: "inline", lessonId: String(lessonId) } : {} }, res);
  } else {
    const url = createAcademyDocumentDownloadUrl({ kind, scope: options.scope ?? "agent", userId: options.userId ?? external.user.id, enrollmentId: options.enrollmentId ?? 44, lessonId,
      ...(kind === "submission" ? { attemptId: options.attemptId ?? 66 } : {}) }, "https://offline.example.test");
    await routes["/api/academy/assessment-document/:token"]({ params: { token: url.split("/").at(-1)! }, query: {} }, res);
  }
  return res;
}
function history() {
  return structuredClone(Object.fromEntries(["academy_enrollments", "academy_lesson_progress", "academy_assessment_attempts", "academy_assessment_responses", "academy_assessment_drafts", "academy_access", "agent_crm_profiles"].map(name => [name, mock.tables[name]])));
}
function course(extra: Record<string, any> = {}) { Object.assign(mock.tables.academy_courses[0], extra); }
function general(status: string | null) { mock.tables.academy_access = status == null ? [] : [{ id: 55, agentId: 10, status }]; }
function current(extra: Record<string, any>) { Object.assign(mock.tables.users[0], extra); }
function otherCourse(id = 33, flags: Record<string, any> = {}) {
  course({ id, ...flags }); mock.tables.academy_enrollments[0].courseId = id;
  mock.tables.academy_modules.forEach(module => { module.courseId = id; }); mock.tables.staff_academy_uploads[0].courseId = id;
}
function laterOnly() {
  Object.assign(mock.tables.academy_lessons[0], { attachmentKey: null, attachmentUrl: null });
  mock.tables.academy_assessment_attempts[0].lessonId = 12;
}
function activeDraft() {
  mock.tables.academy_assessment_drafts = [{ draftId: "11111111-1111-4111-8111-111111111111", enrollmentId: 44, lessonId: 11, revision: 0, status: "active", answers: "[]", startedAt: anchor, updatedAt: anchor, submittedAttemptId: null }];
}
function instructor() {
  mock.tables.staff_role_assignments = [{ id: 88, userId: 10, staffRole: "instructor", isActive: true }];
  mock.tables.staff_instructor_courses = [{ id: 89, assignmentId: 88, courseId: mock.tables.academy_courses[0].id }];
}
function employee(permission = true) {
  mock.tables.users.push({ ...learner, id: 30, name: "Synthetic business owner" });
  mock.tables.agent_crm_profiles.push({ id: 2, userId: 30, agentStatus: "active", membershipTier: "First Class" });
  mock.tables.business_staff_memberships = [{ id: 1, ownerUserId: 30, staffUserId: 10, status: "active", revision: 1, orbitRequested: false,
    permissions: { viewBookings: true, viewCustomerAmounts: false, addBookingNotes: false, academyAccess: permission, resourceAccess: true, manageBookings: true } }];
}
async function denied(kind: Kind, options: Parameters<typeof http>[1] = {}) {
  const res = await http(kind, options);
  expect(res.statusCode).toBe(404); expect(res.send).not.toHaveBeenCalled(); expect(mock.writes).toEqual([]);
  return res;
}
beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(now); vi.stubEnv("JWT_SECRET", "synthetic-resource-download-test-secret");
  external.user = { ...learner };
  external.authenticate.mockReset().mockImplementation(async () => external.user);
  external.storage.mockReset().mockResolvedValue(pdf);
  mock = academyMockDb({
    academy_courses: [{ id: 3, title: "Social Media Academy", status: "published", isCoreAcademy: false, isAcceleratorJourney: false, isFirstClassTraining: false }],
    academy_modules: [{ id: 22, courseId: 3, sortOrder: 0, releaseWeek: 0 }, { id: 23, courseId: 3, sortOrder: 1, releaseWeek: 8 }],
    academy_lessons: [lesson(11, 22, 0), lesson(12, 23, 1)],
    academy_enrollments: [{ id: 44, agentId: 10, courseId: 3, status: "assigned", enrolledAt: anchor, journeyStartedAt: anchor, completedAt: null }],
    academy_access: [], academy_lesson_progress: [{ id: 5, enrollmentId: 44, lessonId: 11, completedAt: anchor, acknowledgedAt: anchor, startedAt: anchor }],
    academy_assessment_attempts: [{ id: 66, enrollmentId: 44, lessonId: 11, status: "feedback_acknowledged", score: 95, passed: true, takenAt: anchor,
      submissionFileKey: "synthetic/submission.pdf", submissionFileName: "Work.pdf", submissionMimeType: "application/pdf", assessmentTemplateKey: "historic/template.pdf" }],
    academy_assessment_responses: [{ id: 7, attemptId: 66, questionId: 8, responseText: "Historic answer", score: 95 }], academy_assessment_drafts: [],
    staff_academy_uploads: [{ id: 77, userId: 90, courseId: 3, objectKey: key, kind: "attachment" }],
    users: [{ ...learner }], agent_crm_profiles: [{ id: 1, userId: 10, agentStatus: "active", membershipTier: "Business Class" }],
    agent_teams: [], agent_record_merges: [], staff_role_assignments: [], staff_instructor_courses: [], business_staff_memberships: [],
  });
  external.db = relationalDb();
  external.raw.mockReset().mockImplementation(async (sql: string, params: unknown[]) => {
    if (!/^SELECT draftId, enrollmentId, lessonId, revision, status, answers, startedAt, updatedAt, submittedAttemptId FROM academy_assessment_drafts WHERE enrollmentId = \? LIMIT 1$/.test(sql))
      throw new Error("Unexpected raw SQL; live database access and writes forbidden");
    expect(params).toHaveLength(1);
    return [structuredClone(mock.tables.academy_assessment_drafts.filter(row => row.enrollmentId === params[0]).slice(0, 1))];
  });
  routes = {}; registerAcademyDocumentDownloadRoutes({ get(path: string, handler: any) { routes[path] = handler; } } as unknown as Express);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const eligibleCases = ["active", "onboarding"].flatMap(portalStatus => [null, "revoked", "active"].flatMap(grant => kinds.map(kind => [portalStatus, grant, kind] as const)));
describe("exact Social Media private access with no general approval", () => {
  it.each(eligibleCases)("current %s with general %s receives real %s without writes", async (portalStatus, grant, kind) => {
    current({ portalStatus }); general(grant); const before = history();
    await expect(hasSocialMediaAcademyAccess(10, mock.tables.academy_courses[0])).resolves.toBe(true);
    await expect(requireAcademyLearnerResourceAccess(10, 44, 11)).resolves.toMatchObject({ enrollment: { id: 44, agentId: 10 }, course: { id: 3 } });
    const res = await http(kind); expect(res.statusCode).toBe(200); expect(res.send).toHaveBeenCalledWith(pdf);
    expect(res.headers["Cache-Control"]).toBe("private, no-store, max-age=0"); expect(external.authenticate).toHaveBeenCalledTimes(2);
    expect(mock.reads.filter(read => read.table === "users")).toHaveLength(4);
    expect(history()).toEqual(before); expect(mock.writes).toEqual([]);
  });
  it.each(kinds)("new eligible individual gets %s only via their own pre-existing enrollment", async kind => {
    external.user = { ...learner, id: 20, portalStatus: "onboarding" }; current({ id: 20, portalStatus: "onboarding" }); mock.tables.academy_enrollments[0].agentId = 20;
    const before = history(), res = await http(kind); expect(res.statusCode).toBe(200); expect(history()).toEqual(before); expect(mock.writes).toEqual([]);
  });
  it("does not authorize un-enrolled private resources or grant any global access", async () => {
    mock.tables.academy_enrollments = [];
    await expect(hasSocialMediaAcademyAccess(10, mock.tables.academy_courses[0])).resolves.toBe(true);
    await expect(requireAcademyLearnerResourceAccess(10, 44, 11)).rejects.toMatchObject({ code: "NOT_FOUND", message: "Academy resource not available" });
    for (const kind of kinds) await denied(kind);
    expect(mock.tables.academy_access).toEqual([]); expect(mock.writes).toEqual([]); expect(external.storage).not.toHaveBeenCalled();
  });
  it.each(kinds)("completed enrollment/progress and historical evidence remain unchanged during %s", async kind => {
    Object.assign(mock.tables.academy_enrollments[0], { status: "completed", completedAt: anchor });
    mock.tables.academy_lesson_progress.push({ id: 6, enrollmentId: 44, lessonId: 12, completedAt: anchor });
    mock.tables.academy_assessment_attempts[0].lessonId = 12;
    const before = history(); expect((await http(kind, { lessonId: 12 })).statusCode).toBe(200);
    expect(history()).toEqual(before); expect(mock.writes).toEqual([]);
  });
});

const invalidAccounts = [{ portalStatus: "cancelled" }, { portalStatus: "paused" }, { portalStatus: "suspended" }, { portalStatus: "unknown" }, { isActive: false }, { isActive: 1 }, { role: "user" }, { role: "admin" }, { role: "super_admin" }];
describe("fresh individual eligibility and strict course scope", () => {
  it.each(invalidAccounts)("actual helper and shared guard deny stale-session account %j even with active general grant", async change => {
    general("active"); current(change);
    await expect(hasSocialMediaAcademyAccess(10, mock.tables.academy_courses[0])).resolves.toBe(false);
    await expect(requireAcademyLearnerResourceAccess(10, 44, 11)).rejects.toMatchObject({ code: "NOT_FOUND", message: "Academy resource not available" });
    for (const kind of kinds) await denied(kind);
    expect(external.storage).not.toHaveBeenCalled();
  });
  it("missing current individual cannot inherit a business owner or stale session", async () => {
    mock.tables.users = [{ ...learner, id: 30 }];
    await expect(hasSocialMediaAcademyAccess(10, mock.tables.academy_courses[0])).resolves.toBe(false);
    for (const kind of kinds) await denied(kind);
  });
  it.each(["draft", "archived", "unpublished"])("%s Social Media course stays inaccessible without general access", async status => {
    course({ status });
    for (const kind of kinds) await denied(kind);
    expect(external.storage).not.toHaveBeenCalled(); expect(mock.reads.filter(read => read.table === "users")).toEqual([]);
  });
  it.each(["isCoreAcademy", "isAcceleratorJourney", "isFirstClassTraining"])("reflagged %s never borrows Social Media access", async flag => {
    course({ [flag]: true }); for (const kind of kinds) await denied(kind);
    expect(external.storage).not.toHaveBeenCalled(); expect(mock.reads.filter(read => read.table === "users")).toEqual([]);
  });
  it.each(["isCoreAcademy", "isAcceleratorJourney", "isFirstClassTraining"])("missing explicit false for %s fails closed", async flag => {
    delete mock.tables.academy_courses[0][flag]; for (const kind of kinds) await denied(kind); expect(external.storage).not.toHaveBeenCalled();
  });
  it.each([{}, { isCoreAcademy: true }, { isAcceleratorJourney: true }, { isFirstClassTraining: true }])("other-course %j still requires general access, with no added user reads", async flags => {
    otherCourse(33, flags); for (const kind of kinds) await denied(kind);
    expect(mock.reads.filter(read => read.table === "users")).toEqual([]); expect(external.storage).not.toHaveBeenCalled();
  });
  it("unrelated ordinary active-general-access course retains its baseline without current-user reads", async () => {
    otherCourse(); general("active"); mock.tables.users = [];
    await expect(requireAcademyLearnerResourceAccess(10, 44, 11)).resolves.toMatchObject({ course: { id: 33 } });
    for (const kind of kinds) expect((await http(kind)).statusCode).toBe(200);
    expect(mock.reads.filter(read => read.table === "users")).toEqual([]); expect(mock.writes).toEqual([]);
  });
  it.each(["draft", "archived"])("general-active unrelated %s course preserves its existing error", async status => {
    otherCourse(); general("active"); course({ status });
    await expect(requireAcademyLearnerResourceAccess(10, 44, 11)).rejects.toMatchObject({ code: "NOT_FOUND", message: "Course not available" });
    for (const kind of kinds) await denied(kind);
    expect(mock.reads.filter(read => read.table === "users")).toEqual([]); expect(external.storage).not.toHaveBeenCalled();
  });
  it("First Class still requires own current CRM membership even with active general access", async () => {
    otherCourse(33, { isFirstClassTraining: true }); general("active");
    await expect(requireAcademyLearnerResourceAccess(10, 44, 11)).rejects.toMatchObject({ code: "FORBIDDEN", message: FIRST_CLASS_UPGRADE_MESSAGE });
    for (const kind of kinds) await denied(kind); expect(external.storage).not.toHaveBeenCalled();
  });
  it.each(kinds)("borrowed owner enrollment cannot authorize %s", async kind => {
    mock.tables.academy_enrollments[0].agentId = 30;
    await expect(requireAcademyLearnerResourceAccess(10, 44, 11)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await denied(kind); expect(external.storage).not.toHaveBeenCalled();
  });
  it.each(["cancelled", "paused", "suspended"])("SDK %s remains denied independently of current eligible DB row", async portalStatus => {
    external.user.portalStatus = portalStatus; for (const kind of kinds) await denied(kind); expect(external.storage).not.toHaveBeenCalled();
  });
});

describe("unchanged enrollment, active assessment, archive, sequence and release guards", () => {
  it.each(["cancelled", "paused", "unknown", "waived"])("Social Media %s enrollment retains resource-not-available behavior", async status => {
    mock.tables.academy_enrollments[0].status = status;
    await expect(requireAcademyLearnerResourceAccess(10, 44, 11)).rejects.toMatchObject({ code: "NOT_FOUND", message: "Academy resource not available" });
    for (const kind of kinds) await denied(kind); expect(external.storage).not.toHaveBeenCalled();
  });
  it.each(kinds)("active real assessment draft blocks %s", async kind => {
    activeDraft(); const before = history();
    await expect(requireAcademyLearnerResourceAccess(10, 44, 11)).rejects.toMatchObject({ code: "FORBIDDEN", message: ACTIVE_ASSESSMENT_MESSAGE });
    await denied(kind); expect(external.storage).not.toHaveBeenCalled(); expect(history()).toEqual(before);
  });
  it.each(kinds)("archived owning lesson blocks %s", async kind => {
    mock.tables.academy_lessons.forEach(lesson => { lesson.archivedAt = anchor; });
    await expect(requireAcademyLearnerResourceAccess(10, 44, 11)).rejects.toMatchObject({ code: "NOT_FOUND", message: "Lesson not available" });
    await denied(kind); expect(external.storage).not.toHaveBeenCalled();
  });
  it.each(kinds)("incomplete earlier required lesson keeps %s sequentially locked", async kind => {
    laterOnly(); mock.tables.academy_lesson_progress = [];
    await expect(requireAcademyLearnerResourceAccess(10, 44, 12)).rejects.toMatchObject({ code: "FORBIDDEN", message: "Complete the current lesson before continuing" });
    await denied(kind, { lessonId: 12 }); expect(external.storage).not.toHaveBeenCalled();
  });
  it.each(kinds)("general-active Accelerator release still blocks %s", async kind => {
    otherCourse(33, { isAcceleratorJourney: true }); general("active"); laterOnly();
    mock.tables.academy_enrollments[0].journeyStartedAt = now;
    await expect(requireAcademyLearnerResourceAccess(10, 44, 12)).rejects.toMatchObject({ code: "FORBIDDEN", message: "This section has not been released" });
    await denied(kind, { lessonId: 12 }); expect(external.storage).not.toHaveBeenCalled();
  });
  it.each(kinds)("general-active First Class optional-only module release still blocks %s despite valid own tier", async kind => {
    otherCourse(33, { isFirstClassTraining: true }); general("active"); laterOnly(); mock.tables.agent_crm_profiles[0].membershipTier = "First Class";
    mock.tables.academy_lessons[1].isRequired = false;
    await expect(requireAcademyLearnerResourceAccess(10, 44, 12)).rejects.toMatchObject({ code: "FORBIDDEN", message: "This section has not been released" });
    await denied(kind, { lessonId: 12 }); expect(external.storage).not.toHaveBeenCalled();
    vi.setSystemTime(new Date(anchor.getTime() + FIRST_CLASS_WEEK_MS)); expect((await http(kind, { lessonId: 12 })).statusCode).toBe(200);
  });
  it.each(kinds)("general-active First Class next required module opens %s automatically before its weekly release", async kind => {
    otherCourse(33, { isFirstClassTraining: true }); general("active"); laterOnly(); mock.tables.agent_crm_profiles[0].membershipTier = "First Class";
    const before = history();
    await expect(requireAcademyLearnerResourceAccess(10, 44, 12)).resolves.toMatchObject({ target: { id: 12, moduleId: 23 } });
    const res = await http(kind, { lessonId: 12 });
    expect(res.statusCode).toBe(200); expect(res.send).toHaveBeenCalledWith(pdf);
    expect(external.storage).toHaveBeenCalledOnce(); expect(history()).toEqual(before); expect(mock.writes).toEqual([]);
  });
});

const afterStorageChanges: Array<[string, () => void]> = [
  ["fresh cancelled account", () => current({ portalStatus: "cancelled" })], ["fresh paused account", () => current({ portalStatus: "paused" })],
  ["fresh suspended account", () => current({ portalStatus: "suspended" })], ["fresh inactive account", () => current({ isActive: false })],
  ["fresh non-agent account", () => current({ role: "user" })], ["missing current account", () => { mock.tables.users = []; }],
  ["draft course", () => course({ status: "draft" })], ["archived course", () => course({ status: "archived" })],
  ["Core type change", () => course({ isCoreAcademy: true })], ["Accelerator type change", () => course({ isAcceleratorJourney: true })],
  ["First Class type change", () => course({ isFirstClassTraining: true })],
  ["archived owning lessons", () => { mock.tables.academy_lessons.forEach(lesson => { lesson.archivedAt = anchor; }); }],
  ["borrowed owner enrollment", () => { mock.tables.academy_enrollments[0].agentId = 30; }],
  ["removed enrollment", () => { mock.tables.academy_enrollments = []; }],
  ["ineligible enrollment", () => { mock.tables.academy_enrollments[0].status = "cancelled"; }],
  ["active assessment", activeDraft], ["stale SDK session", () => { external.user = null; }],
];
describe("fresh authorization after private storage", () => {
  it.each(afterStorageChanges.flatMap(([name, change]) => kinds.map(kind => [name, change, kind] as const)))("%s during %s storage never returns bytes", async (_name, change, kind) => {
    external.storage.mockImplementation(async () => { change(); return pdf; });
    await denied(kind); expect(external.storage).toHaveBeenCalledOnce(); expect(external.authenticate).toHaveBeenCalledTimes(2);
  });
  it.each(kinds)("fresh eligibility downgrade with active general grant also denies %s", async kind => {
    general("active"); external.storage.mockImplementation(async () => { current({ portalStatus: "paused" }); return pdf; });
    await denied(kind); expect(external.storage).toHaveBeenCalledOnce();
  });
  it.each(kinds)("general-active unrelated %s rechecks grant revocation after storage", async kind => {
    otherCourse(); general("active"); external.storage.mockImplementation(async () => { general("revoked"); return pdf; });
    await denied(kind); expect(external.storage).toHaveBeenCalledOnce(); expect(mock.reads.filter(read => read.table === "users")).toEqual([]);
  });
  it.each(kinds)("revoking only general grant cannot revoke eligible Social Media %s", async kind => {
    general("active"); external.storage.mockImplementation(async () => { general("revoked"); return pdf; });
    expect((await http(kind)).statusCode).toBe(200); expect(external.storage).toHaveBeenCalledOnce(); expect(mock.writes).toEqual([]);
  });
  it.each(kinds)("progress revocation during later %s storage preserves sequential lock", async kind => {
    laterOnly(); external.storage.mockImplementation(async () => { mock.tables.academy_lesson_progress = []; return pdf; });
    await denied(kind, { lessonId: 12 }); expect(external.storage).toHaveBeenCalledOnce();
  });
  it.each(kinds)("unrelated First Class release downgrade during %s storage still denies", async kind => {
    otherCourse(33, { isFirstClassTraining: true }); general("active"); mock.tables.agent_crm_profiles[0].membershipTier = "First Class";
    external.storage.mockImplementation(async () => { mock.tables.academy_enrollments[0].enrolledAt = new Date("2099-01-01T00:00:00Z"); return pdf; });
    await denied(kind); expect(external.storage).toHaveBeenCalledOnce();
  });
});

describe("file binding and purposeful staff/instructor/business fallback", () => {
  it.each(["inline", "attachment"] as const)("%s cannot borrow a file from a different course upload", async kind => {
    mock.tables.staff_academy_uploads[0].courseId = 99; await denied(kind); expect(external.storage).not.toHaveBeenCalled();
  });
  it.each(["inline", "attachment"] as const)("%s requires upload-bound attachment kind", async kind => {
    mock.tables.staff_academy_uploads[0].kind = "video"; await denied(kind); expect(external.storage).not.toHaveBeenCalled();
  });
  it("inline PDF requires exact lesson, canonical private URL and explicit embed flag", async () => {
    await denied("inline", { lessonId: 999 }); mock.tables.academy_lessons[0].embedPdf = false; await denied("inline");
    mock.tables.academy_lessons[0].embedPdf = true; mock.tables.academy_lessons[0].attachmentUrl = "https://untrusted.example.test/file.pdf"; await denied("inline");
    expect(external.storage).not.toHaveBeenCalled();
  });
  it("regular learner attachment requires an active owning lesson bound to its key", async () => {
    mock.tables.academy_lessons.forEach(lesson => { lesson.attachmentKey = "different/key.pdf"; }); await denied("attachment"); expect(external.storage).not.toHaveBeenCalled();
  });
  it.each(["template", "submission"] as const)("%s token cannot borrow another learner identity", async kind => {
    await denied(kind, { userId: 30 }); expect(external.storage).not.toHaveBeenCalled();
  });
  it("submission requires its attempt to belong to the requested enrollment and lesson", async () => {
    mock.tables.academy_assessment_attempts[0].enrollmentId = 45; await denied("submission");
    mock.tables.academy_assessment_attempts[0].enrollmentId = 44; mock.tables.academy_assessment_attempts[0].lessonId = 12; await denied("submission");
    expect(external.storage).not.toHaveBeenCalled();
  });
  it.each(kinds)("%s file replacement during storage denies", async kind => {
    external.storage.mockImplementation(async () => {
      if (kind === "submission") mock.tables.academy_assessment_attempts[0].submissionFileKey = "replaced/work.pdf";
      else if (kind === "template") mock.tables.academy_lessons[0].assessmentTemplateKey = "replaced/template.pdf";
      else mock.tables.academy_lessons.forEach(lesson => { lesson.attachmentKey = "replaced/file.pdf"; });
      return pdf;
    });
    await denied(kind); expect(external.storage).toHaveBeenCalledOnce();
  });
  it("regular attachment may use a second released active owning lesson, but no locked reference grants access", async () => {
    mock.tables.academy_lessons[0].archivedAt = anchor; expect((await http("attachment")).statusCode).toBe(200);
    mock.tables.academy_lessons[0].archivedAt = null; laterOnly();
    mock.tables.academy_lesson_progress = []; external.storage.mockClear(); await denied("attachment"); expect(external.storage).not.toHaveBeenCalled();
  });
  it("real assigned instructor regular attachment preview survives personal learner denial", async () => {
    otherCourse(); instructor(); course({ status: "draft" });
    const before = history(); expect((await http("attachment")).statusCode).toBe(200); expect(history()).toEqual(before); expect(mock.writes).toEqual([]);
    mock.tables.staff_instructor_courses = []; external.storage.mockClear(); await denied("attachment"); expect(external.storage).not.toHaveBeenCalled();
  });
  it("real instructor fallback rechecks staff assignment after storage", async () => {
    otherCourse(); instructor(); course({ status: "draft" });
    external.storage.mockImplementation(async () => { mock.tables.staff_role_assignments[0].isActive = false; return pdf; });
    await denied("attachment"); expect(external.storage).toHaveBeenCalledOnce();
  });
  it("global admin regular attachment staff baseline is not turned into a learner entitlement", async () => {
    external.user = { ...learner, id: 99, role: "admin" }; course({ status: "draft" }); mock.tables.academy_enrollments = [];
    expect((await http("attachment")).statusCode).toBe(200); expect(mock.writes).toEqual([]);
    await denied("template");
  });
  it.each(kinds)("business employee %s still needs their owner-approved capability and own enrollment", async kind => {
    employee(); expect((await http(kind)).statusCode).toBe(200); expect(mock.writes).toEqual([]);
    mock.tables.business_staff_memberships[0].permissions.academyAccess = false; external.storage.mockClear(); await denied(kind); expect(external.storage).not.toHaveBeenCalled();
  });
  it.each(kinds)("business employee %s cannot inherit the owner's enrollment or First Class membership", async kind => {
    employee(); mock.tables.academy_enrollments[0].agentId = 30; await denied(kind); expect(external.storage).not.toHaveBeenCalled();
  });
  it.each(kinds)("business employee own %s cannot inherit the owner's First Class tier", async kind => {
    employee(); otherCourse(33, { isFirstClassTraining: true }); general("active");
    await expect(requireAcademyLearnerResourceAccess(10, 44, 11)).rejects.toMatchObject({ code: "FORBIDDEN", message: FIRST_CLASS_UPGRADE_MESSAGE });
    await denied(kind); expect(external.storage).not.toHaveBeenCalled();
  });
  it("business employee never uses instructor fallback when personal learner access fails", async () => {
    employee(); course({ status: "draft" }); await denied("attachment"); expect(external.storage).not.toHaveBeenCalled();
  });
  it("inline private PDF still rejects non-PDF storage bytes", async () => {
    external.storage.mockResolvedValue(Buffer.from("not a PDF")); await denied("inline"); expect(external.storage).toHaveBeenCalledOnce();
  });
});
