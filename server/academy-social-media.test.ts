import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { academyMockDb } from "./academy-staff-test-db";
import {
  SOCIAL_MEDIA_ACADEMY_COURSE_ID,
  isCurrentAcademyAgent,
  isPublishedSocialMediaAcademy,
} from "../shared/academy-social-media";

const state = vi.hoisted(() => ({ db: null as any, raw: vi.fn(), getDb: vi.fn(), pool: vi.fn(), beforeWrite: null as (() => void) | null }));
vi.mock("./db", () => ({ getDb: state.getDb, getRawDbPool: state.pool }));
// Intentionally import the real helpers; only the external database is replaced.
import { ensureSocialMediaAcademyEnrollment, hasSocialMediaAcademyAccess } from "./academy-social-media";

const course = { id: 3, title: "Synthetic renamed course", status: "published", isCoreAcademy: false, isAcceleratorJourney: false, isFirstClassTraining: false };
const learner = { id: 10, role: "agent", isActive: true, portalStatus: "active" };
let mock: ReturnType<typeof academyMockDb>;
let nativeSql = "";

function assertNativeSql(sql: string, params: any[]) {
  const normalized = sql.replace(/\s+/g, " ").trim();
  expect(normalized).toMatch(/^INSERT INTO academy_enrollments \(agentId, courseId, status, enrolledById, enrolledAt\) SELECT u.id, c.id, 'assigned', u.id, CURRENT_TIMESTAMP /);
  expect(normalized).toContain("INNER JOIN academy_courses AS c ON c.id = ?");
  expect(normalized).toContain("WHERE u.id = ?");
  for (const predicate of ["u.role = 'agent'", "u.isActive = 1", "u.portalStatus IN ('active', 'onboarding')", "c.status = 'published'", "c.isCoreAcademy = 0", "c.isAcceleratorJourney = 0", "c.isFirstClassTraining = 0"]) expect(normalized).toContain(predicate);
  expect(normalized).toMatch(/ON DUPLICATE KEY UPDATE id = academy_enrollments.id$/);
  expect((sql.match(/\?/g) ?? []).length).toBe(params.length);
  expect(params).toEqual([3, 10]);
  expect(sql).not.toMatch(/(?:DELETE|REPLACE|INSERT IGNORE|academy_access|UPDATE (?:users|academy_courses)|notifications|crm)/i);
  nativeSql = sql;
}

beforeEach(() => {
  vi.clearAllMocks(); state.beforeWrite = null;
  mock = academyMockDb({
    users: [{ ...learner, id: 9, role: "admin" }, { ...learner }, { ...learner, id: 11 }],
    academy_courses: [{ ...course, id: 2 }, { ...course }, { ...course, id: 4 }],
    academy_enrollments: [],
    academy_access: [{ id: 1, agentId: 10, status: "revoked" }],
    academy_lesson_progress: [{ id: 71, enrollmentId: 80, completedAt: "historic" }],
    academy_assessment_attempts: [{ id: 72, enrollmentId: 80, answers: [{ historic: true }] }],
    agent_crm_profiles: [{ userId: 10, membershipTier: "Economy" }],
    in_app_notifications: [],
  });
  state.db = mock.db;
  state.getDb.mockImplementation(async () => state.db);
  state.pool.mockImplementation(async () => ({ execute: state.raw }));
  state.raw.mockImplementation(async (sql: string, params: any[]) => {
    assertNativeSql(sql, params);
    state.beforeWrite?.();
    const u = mock.tables.users.find(row => row.id === params[1]);
    const c = mock.tables.academy_courses.find(row => row.id === params[0]);
    if (!isCurrentAcademyAgent(u) || !isPublishedSocialMediaAcademy(c)) return [{ affectedRows: 0 }];
    if (mock.tables.academy_enrollments.some(row => row.agentId === u.id && row.courseId === c.id)) return [{ affectedRows: 0 }];
    const values = { id: 80, agentId: u.id, courseId: c.id, status: "assigned", enrolledById: u.id, enrolledAt: new Date() };
    mock.writes.push({ table: "academy_enrollments", operation: "insert", values });
    mock.tables.academy_enrollments.push(values);
    return [{ affectedRows: 1, insertId: 80 }];
  });
});

describe("exact published Social Media identity", () => {
  it("uses ID 3, never a title, and fails closed for absent rows", () => {
    expect(SOCIAL_MEDIA_ACADEMY_COURSE_ID).toBe(3);
    expect(isPublishedSocialMediaAcademy(course)).toBe(true);
    expect(isPublishedSocialMediaAcademy({ ...course, title: "Anything renamed" } as any)).toBe(true);
    expect(isPublishedSocialMediaAcademy({ ...course, id: 4, title: "Social Media Academy" } as any)).toBe(false);
    expect(isPublishedSocialMediaAcademy(null)).toBe(false);
    expect(isPublishedSocialMediaAcademy(undefined)).toBe(false);
  });
  it.each(["draft", "archived", "Published", "", undefined])("rejects status %s", status => expect(isPublishedSocialMediaAcademy({ ...course, status } as any)).toBe(false));
  it.each(["isCoreAcademy", "isAcceleratorJourney", "isFirstClassTraining"])("requires explicit false for %s", flag => {
    for (const value of [true, undefined, null, 0, "false"]) expect(isPublishedSocialMediaAcademy({ ...course, [flag]: value } as any)).toBe(false);
  });
});

describe("fresh current agent access without global grant or membership", () => {
  it.each(["active", "onboarding"])("accepts %s agents", async portalStatus => {
    mock.tables.users[1].portalStatus = portalStatus;
    expect(isCurrentAcademyAgent(mock.tables.users[1])).toBe(true);
    await expect(hasSocialMediaAcademyAccess(10, course)).resolves.toBe(true);
    expect(mock.reads.map(read => read.table)).toEqual(["users"]);
    expect(mock.writes).toEqual([]);
    expect(state.raw).not.toHaveBeenCalled();
  });
  it.each(["paused", "suspended", "in_notice", "cancelled", "", undefined])("denies %s and does not inherit another agent", async portalStatus => {
    mock.tables.users[1].portalStatus = portalStatus;
    await expect(hasSocialMediaAcademyAccess(10, course)).resolves.toBe(false);
    expect(mock.writes).toEqual([]);
  });
  it.each(["admin", "super_admin", "instructor", undefined])("denies role %s", async role => {
    mock.tables.users[1].role = role;
    await expect(hasSocialMediaAcademyAccess(10, course)).resolves.toBe(false);
  });
  it.each([false, undefined, null, 1, "true"])("requires strict active true (%s)", async isActive => {
    mock.tables.users[1].isActive = isActive;
    await expect(hasSocialMediaAcademyAccess(10, course)).resolves.toBe(false);
  });
  it("re-reads upgrade/downgrade/deletion on every call", async () => {
    await expect(hasSocialMediaAcademyAccess(10, course)).resolves.toBe(true);
    mock.tables.users[1].isActive = false;
    await expect(hasSocialMediaAcademyAccess(10, course)).resolves.toBe(false);
    mock.tables.users[1].isActive = true; mock.tables.users[1].portalStatus = "onboarding";
    await expect(hasSocialMediaAcademyAccess(10, course)).resolves.toBe(true);
    mock.tables.users.splice(1, 1);
    await expect(hasSocialMediaAcademyAccess(10, course)).resolves.toBe(false);
  });
  it("does not even request DB or read users for ineligible course rows", async () => {
    for (const c of [null, { ...course, id: 4 }, { ...course, status: "draft" }, { ...course, isCoreAcademy: true }, { ...course, isAcceleratorJourney: true }, { ...course, isFirstClassTraining: true }, { ...course, isFirstClassTraining: undefined }]) await expect(hasSocialMediaAcademyAccess(10, c)).resolves.toBe(false);
    expect(state.getDb).not.toHaveBeenCalled(); expect(mock.reads).toEqual([]);
  });
  it("throws INTERNAL_SERVER_ERROR for missing DB and propagates read failures", async () => {
    state.db = null;
    await expect(hasSocialMediaAcademyAccess(10, course)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    state.getDb.mockRejectedValueOnce(new Error("Synthetic read failure"));
    await expect(hasSocialMediaAcademyAccess(10, course)).rejects.toThrow("Synthetic read failure");
  });
  it.each([0, -1, 1.5, NaN, Infinity, "10"])("rejects invalid ID %s without user lookup", async id => {
    await expect(hasSocialMediaAcademyAccess(id as any, course)).resolves.toBe(false);
    expect(mock.reads).toEqual([]);
  });
});

describe("guarded self-provisioning", () => {
  it("creates only the caller's exact course enrollment and preserves unrelated tables", async () => {
    const before = structuredClone(mock.tables);
    await expect(ensureSocialMediaAcademyEnrollment(10)).resolves.toEqual({ available: true });
    expect(state.raw).toHaveBeenCalledOnce(); expect(state.pool).toHaveBeenCalledOnce();
    expect(mock.tables.academy_enrollments).toEqual([expect.objectContaining({ agentId: 10, courseId: 3, status: "assigned", enrolledById: 10 })]);
    for (const name of Object.keys(before).filter(name => name !== "academy_enrollments")) expect(mock.tables[name]).toEqual(before[name]);
    expect(mock.writes.map(write => write.table)).toEqual(["academy_enrollments"]);
    expect(mock.reads.map(read => read.table)).toEqual(["users", "academy_courses", "users", "academy_courses", "academy_enrollments"]);
  });
  it("supports future joining onboarding agents with no enrollment/global access", async () => {
    mock.tables.users[1].portalStatus = "onboarding"; mock.tables.academy_access = [];
    await expect(ensureSocialMediaAcademyEnrollment(10)).resolves.toEqual({ available: true });
  });
  it.each(["assigned", "in_progress", "completed", "waived"])("preserves all existing %s enrollment/history fields on replay/concurrency", async status => {
    const anchor = new Date("2020-01-02T03:04:05Z");
    mock.tables.academy_enrollments.push({ id: 80, agentId: 10, courseId: 3, status, enrolledById: 47, enrolledAt: anchor, journeyStartedAt: anchor, dueDate: anchor, startedAt: anchor, completedAt: anchor, lastReminderAt: anchor, completionOutcomeAppliedAt: anchor, createdAt: anchor, updatedAt: anchor });
    const before = structuredClone(mock.tables);
    expect(await Promise.all([ensureSocialMediaAcademyEnrollment(10), ensureSocialMediaAcademyEnrollment(10), ensureSocialMediaAcademyEnrollment(10)])).toEqual([{ available: true }, { available: true }, { available: true }]);
    expect(mock.tables).toEqual(before); expect(mock.writes).toEqual([]);
  });
  it("concurrent first calls leave only one enrollment", async () => {
    await Promise.all(Array.from({ length: 8 }, () => ensureSocialMediaAcademyEnrollment(10)));
    expect(mock.tables.academy_enrollments).toHaveLength(1);
    expect(mock.writes).toHaveLength(1);
  });
  it.each([{ role: "admin" }, { role: "super_admin" }, { isActive: false }, { portalStatus: "paused" }, { portalStatus: "suspended" }, { portalStatus: "in_notice" }, { portalStatus: "cancelled" }])("forbids ineligible current agent %j before any write", async change => {
    Object.assign(mock.tables.users[1], change);
    await expect(ensureSocialMediaAcademyEnrollment(10)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.raw).not.toHaveBeenCalled(); expect(mock.writes).toEqual([]);
  });
  it("forbids missing agent and missing database", async () => {
    await expect(ensureSocialMediaAcademyEnrollment(12)).rejects.toMatchObject({ code: "FORBIDDEN" });
    state.db = null;
    await expect(ensureSocialMediaAcademyEnrollment(10)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
  it.each([{ status: "draft" }, { status: "archived" }, { isCoreAcademy: true }, { isAcceleratorJourney: true }, { isFirstClassTraining: true }, { isFirstClassTraining: undefined }])("returns unavailable for course %j without writes", async change => {
    Object.assign(mock.tables.academy_courses[1], change);
    await expect(ensureSocialMediaAcademyEnrollment(10)).resolves.toEqual({ available: false });
    expect(state.raw).not.toHaveBeenCalled(); expect(mock.writes).toEqual([]);
  });
  it("never substitutes another published course if ID 3 is deleted", async () => {
    mock.tables.academy_courses.splice(1, 1);
    await expect(ensureSocialMediaAcademyEnrollment(10)).resolves.toEqual({ available: false });
    expect(state.raw).not.toHaveBeenCalled();
  });
  it.each([{ isActive: false }, { role: "admin" }, { portalStatus: "suspended" }])("write guard rejects eligibility change %j during provision", async change => {
    state.beforeWrite = () => Object.assign(mock.tables.users[1], change);
    await expect(ensureSocialMediaAcademyEnrollment(10)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.tables.academy_enrollments).toEqual([]); expect(mock.writes).toEqual([]);
  });
  it.each([{ status: "archived" }, { isCoreAcademy: true }, { isAcceleratorJourney: true }, { isFirstClassTraining: true }])("write guard rejects course change %j during provision", async change => {
    state.beforeWrite = () => Object.assign(mock.tables.academy_courses[1], change);
    await expect(ensureSocialMediaAcademyEnrollment(10)).resolves.toEqual({ available: false });
    expect(mock.tables.academy_enrollments).toEqual([]); expect(mock.writes).toEqual([]);
  });
  it("checks persisted enrollment, never affectedRows or fabricated created counts", async () => {
    state.raw.mockImplementationOnce(async (sql, values) => { assertNativeSql(sql, values); return [{ affectedRows: 1, insertId: 999 }]; });
    await expect(ensureSocialMediaAcademyEnrollment(10)).resolves.toEqual({ available: false });
  });
  it("does not report availability after a post-insert agent suspension", async () => {
    const execute = state.raw.getMockImplementation()!;
    state.raw.mockImplementationOnce(async (sql, values) => {
      const result = await execute(sql, values);
      mock.tables.users[1].portalStatus = "suspended";
      return result;
    });
    await expect(ensureSocialMediaAcademyEnrollment(10)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.tables.academy_enrollments).toHaveLength(1);
    expect(mock.tables.academy_enrollments[0]).toMatchObject({ status: "assigned", enrolledById: 10 });
  });
  it("does not report availability after a post-insert course withdrawal", async () => {
    const execute = state.raw.getMockImplementation()!;
    state.raw.mockImplementationOnce(async (sql, values) => {
      const result = await execute(sql, values);
      mock.tables.academy_courses[1].status = "archived";
      return result;
    });
    await expect(ensureSocialMediaAcademyEnrollment(10)).resolves.toEqual({ available: false });
    expect(mock.tables.academy_enrollments).toHaveLength(1);
  });
  it("propagates native SQL failure without calling side effects", async () => {
    state.raw.mockRejectedValueOnce(new Error("Synthetic native SQL error"));
    await expect(ensureSocialMediaAcademyEnrollment(10)).rejects.toThrow("Synthetic native SQL error");
    expect(mock.writes).toEqual([]);
  });
});

// Run only via env -i + manus-webdev-test --empty-db. The URL and empty schema
// are verified before creating any fictional fixture; no provider/live DB access.
const isolated = process.env.SOCIAL_MEDIA_ISOLATED_SQL_TEST === "1";
describe.runIf(isolated)("real empty loopback MySQL-compatible native SQL fixture", () => {
  let pool: mysql.Pool;
  let cohortSql: string;
  let checkSql: string;
  const fixtureDir = "/home/ubuntu/social-academy-access-fix-20261217/agent-evidence";
  async function rows(sql: string, values: any[] = []) { const [result] = await pool.execute(sql, values); return result as any[]; }
  async function snapshot() {
    const result: Record<string, any[]> = {};
    for (const table of ["academy_enrollments", "academy_lesson_progress", "academy_assessment_attempts", "academy_access", "in_app_notifications", "agent_crm_profiles"]) result[table] = await rows(`SELECT * FROM ${table} ORDER BY id`);
    return result;
  }
  beforeAll(async () => {
    expect(process.env.MANUS_WEBDEV_TEST_ACTIVE).toBe("1");
    const url = new URL(process.env.DATABASE_URL!);
    expect(["127.0.0.1", "localhost", "[::1]"]).toContain(url.hostname);
    expect(url.pathname).toBe("/social_media_provision_fixture");
    expect(process.env.NODE_ENV).toBe("test");
    for (const key of ["STRIPE_SECRET_KEY", "RESEND_API_KEY", "OPENAI_API_KEY", "DATABASE_READ_URL", "REDIS_URL", "REDIS_REST_URL"]) expect(process.env[key]).toBeUndefined();
    pool = mysql.createPool({ uri: url.toString(), connectionLimit: 8, multipleStatements: false });
    expect(await rows("SHOW TABLES")).toEqual([]);
    const schema = await readFile(`${fixtureDir}/provision-fixture-schema.sql`, "utf8");
    for (const statement of schema.split(";").map(part => part.trim()).filter(Boolean)) await pool.query(statement);
    cohortSql = await readFile("/home/ubuntu/Railway-Social-Media-Academy-Enrol-All.sql", "utf8");
    checkSql = await readFile("/home/ubuntu/Railway-Social-Media-Academy-Access-Check.sql", "utf8");
    expect(cohortSql.replace(/--[^\n]*/g, "").split(";").filter(part => part.trim())).toHaveLength(1);
    expect(checkSql.replace(/--[^\n]*/g, "").split(";").filter(part => part.trim())).toHaveLength(1);
    expect(checkSql.replace(/--[^\n]*/g, "").trim()).toMatch(/^SELECT\b/);
    console.log("ISOLATION: empty loopback-only MySQL-compatible fixture verified, no live credentials or services.");
  }, 30000);
  afterAll(async () => { if (pool) await pool.end(); });

  it("executes real helper with native concurrent guard, lifecycle/type negatives and exact no-op history", async () => {
    await pool.query("INSERT INTO users (id, role, isActive, portalStatus) VALUES (10,'agent',1,'onboarding'), (11,'agent',1,'active'), (47,'admin',1,'active')");
    await pool.query("INSERT INTO academy_courses (id,title,status,isCoreAcademy,isAcceleratorJourney,isFirstClassTraining) VALUES (3,'Fictional renamed course','published',0,0,0),(4,'Social Media Academy','published',0,0,0)");
    await pool.query("INSERT INTO academy_access (id, agentId, status) VALUES (1,10,'revoked')");
    await pool.query("INSERT INTO in_app_notifications (id, payload) VALUES (1,'unchanged')");
    await pool.query("INSERT INTO agent_crm_profiles (id, userId, membershipTier) VALUES (1,10,'Economy')");
    state.db = drizzle(pool);
    state.raw.mockImplementation((sql: string, values: any[]) => { assertNativeSql(sql, values); return pool.execute(sql, values); });
    const before = await snapshot();
    expect(await Promise.all(Array.from({ length: 8 }, () => ensureSocialMediaAcademyEnrollment(10)))).toEqual(Array.from({ length: 8 }, () => ({ available: true })));
    expect(await rows("SELECT agentId, courseId, status, enrolledById FROM academy_enrollments")).toEqual([{ agentId: 10, courseId: 3, status: "assigned", enrolledById: 10 }]);
    const [e] = await rows("SELECT id FROM academy_enrollments WHERE agentId=10 AND courseId=3");
    await pool.execute("INSERT INTO academy_lesson_progress (id,enrollmentId,lessonId,completedAt) VALUES (71,?,5,'2020-01-02 03:04:05')", [e.id]);
    await pool.execute("INSERT INTO academy_assessment_attempts (id,enrollmentId,lessonId,answers) VALUES (72,?,5,?)", [e.id, JSON.stringify([{ historic: true }])]);
    for (const status of ["assigned", "in_progress", "completed", "waived"]) {
      await pool.execute("UPDATE academy_enrollments SET status=?, enrolledById=47, enrolledAt='2020-01-02 03:04:05', journeyStartedAt='2020-01-02 03:04:05', dueDate='2020-01-02 03:04:05', startedAt='2020-01-02 03:04:05', completedAt='2020-01-02 03:04:05', lastReminderAt='2020-01-02 03:04:05', completionOutcomeAppliedAt='2020-01-02 03:04:05' WHERE id=?", [status, e.id]);
      const historic = await snapshot();
      await ensureSocialMediaAcademyEnrollment(10); await ensureSocialMediaAcademyEnrollment(10);
      expect(await snapshot()).toEqual(historic);
    }
    for (const table of ["academy_access", "in_app_notifications", "agent_crm_profiles"]) expect((await snapshot())[table]).toEqual(before[table]);
    await pool.query("DELETE FROM academy_enrollments WHERE agentId=11");
    // Invoke the actual statement captured from the real helper with changed
    // fixture rows: even bypassed/stale preflight cannot insert unauthorized rows.
    for (const portalStatus of ["paused", "suspended", "in_notice", "cancelled"]) {
      await pool.execute("UPDATE users SET portalStatus=? WHERE id=11", [portalStatus]);
      await pool.execute(nativeSql, [3, 11]);
      expect(await rows("SELECT id FROM academy_enrollments WHERE agentId=11")).toEqual([]);
      await expect(hasSocialMediaAcademyAccess(11, course)).resolves.toBe(false);
      await expect(ensureSocialMediaAcademyEnrollment(11)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await pool.query("UPDATE users SET portalStatus='active', isActive=0 WHERE id=11");
    await pool.execute(nativeSql, [3, 11]); expect(await rows("SELECT id FROM academy_enrollments WHERE agentId=11")).toEqual([]);
    await pool.query("UPDATE users SET isActive=1, role='admin' WHERE id=11");
    await pool.execute(nativeSql, [3, 11]); expect(await rows("SELECT id FROM academy_enrollments WHERE agentId=11")).toEqual([]);
    await pool.query("UPDATE users SET role='agent' WHERE id=11");
    for (const flag of ["isCoreAcademy", "isAcceleratorJourney", "isFirstClassTraining"]) {
      await pool.query(`UPDATE academy_courses SET ${flag}=1 WHERE id=3`);
      await pool.execute(nativeSql, [3, 11]); expect(await rows("SELECT id FROM academy_enrollments WHERE agentId=11")).toEqual([]);
      await expect(ensureSocialMediaAcademyEnrollment(11)).resolves.toEqual({ available: false });
      await pool.query(`UPDATE academy_courses SET ${flag}=0 WHERE id=3`);
    }
    for (const status of ["draft", "archived"]) {
      await pool.execute("UPDATE academy_courses SET status=? WHERE id=3", [status]);
      await pool.execute(nativeSql, [3, 11]); expect(await rows("SELECT id FROM academy_enrollments WHERE agentId=11")).toEqual([]);
      await expect(ensureSocialMediaAcademyEnrollment(11)).resolves.toEqual({ available: false });
    }
    await pool.query("UPDATE academy_courses SET status='published' WHERE id=3");
    await expect(hasSocialMediaAcademyAccess(11, { ...course, id: 4 })).resolves.toBe(false);
    await pool.query("DELETE FROM academy_courses WHERE id=3");
    await pool.execute(nativeSql, [3, 11]); expect(await rows("SELECT id FROM academy_enrollments WHERE agentId=11")).toEqual([]);
    await expect(ensureSocialMediaAcademyEnrollment(11)).resolves.toEqual({ available: false });
    await pool.query("INSERT INTO academy_courses (id,title,status,isCoreAcademy,isAcceleratorJourney,isFirstClassTraining) VALUES (3,'Fictional renamed','published',0,0,0)");
    console.log("NATIVE HELPER: 8 concurrent calls, strict lifecycle/type guards, exact enrolledById=own ID, all historical enrollment dates/progress preserved.");
  }, 30000);

  it("runs Max's actual SQL files with fictional actor 47, cohort eligibility, wrong-actor/type/status guards and replay preservation", async () => {
    for (const table of ["users", "academy_courses", "academy_enrollments", "academy_lesson_progress", "academy_assessment_attempts", "academy_access", "in_app_notifications", "agent_crm_profiles"]) await pool.query(`TRUNCATE TABLE ${table}`);
    await pool.query("INSERT INTO users (id,role,isActive,portalStatus) VALUES (47,'admin',1,'active'),(100,'agent',1,'active'),(101,'agent',1,'onboarding'),(102,'agent',1,'active'),(103,'agent',1,'active'),(104,'agent',0,'active'),(105,'agent',1,'paused'),(106,'agent',1,'suspended'),(107,'agent',1,'in_notice'),(108,'agent',1,'cancelled'),(109,'admin',1,'active'),(110,'super_admin',1,'active')");
    await pool.query("INSERT INTO academy_courses (id,title,status,isCoreAcademy,isAcceleratorJourney,isFirstClassTraining) VALUES (3,'Fictional renamed course','published',0,0,0),(4,'Social Media Academy','published',0,0,0)");
    await pool.query("INSERT INTO academy_enrollments (id,agentId,courseId,status,enrolledById,enrolledAt,startedAt,completedAt,completionOutcomeAppliedAt) VALUES (80,102,3,'completed',109,'2020-01-02 03:04:05','2020-01-02 03:04:05','2020-01-02 03:04:05','2020-01-02 03:04:05'),(81,103,3,'waived',109,'2020-01-02 03:04:05',NULL,NULL,NULL),(82,100,4,'assigned',109,'2020-01-02 03:04:05',NULL,NULL,NULL)");
    await pool.query("INSERT INTO academy_lesson_progress (id,enrollmentId,lessonId,completedAt) VALUES (71,80,5,'2020-01-02 03:04:05')");
    await pool.execute("INSERT INTO academy_assessment_attempts (id,enrollmentId,lessonId,answers) VALUES (72,80,5,?)", [JSON.stringify([{ historic: true }])]);
    await pool.query("INSERT INTO academy_access (id,agentId,status) VALUES (1,100,'revoked')");
    await pool.query("INSERT INTO in_app_notifications (id,payload) VALUES (1,'unchanged')");
    await pool.query("INSERT INTO agent_crm_profiles (id,userId,membershipTier) VALUES (1,100,'Economy')");
    const original = await snapshot();
    expect((await rows(checkSql))[0]).toMatchObject({ eligibleAgents: 4, eligibleEnrolled: 2, missingEligible: 2, courseReady: 1, completedEnrollments: 1, waivedEnrollments: 1, lessonProgressRecords: 1, assessmentAttemptRecords: 1 });
    for (const change of ["role='agent'", "role='admin', isActive=0", "role='admin', isActive=1, portalStatus='suspended'"]) {
      await pool.query(`UPDATE users SET ${change} WHERE id=47`);
      await pool.execute(cohortSql); expect(await snapshot()).toEqual(original);
    }
    await pool.query("DELETE FROM users WHERE id=47"); await pool.execute(cohortSql); expect(await snapshot()).toEqual(original);
    await pool.query("INSERT INTO users (id,role,isActive,portalStatus) VALUES (47,'admin',1,'active')");
    for (const flag of ["isCoreAcademy", "isAcceleratorJourney", "isFirstClassTraining"]) {
      await pool.query(`UPDATE academy_courses SET ${flag}=1 WHERE id=3`);
      await pool.execute(cohortSql); expect(await snapshot()).toEqual(original);
      expect((await rows(checkSql))[0].courseReady).toBe(0);
      await pool.query(`UPDATE academy_courses SET ${flag}=0 WHERE id=3`);
    }
    for (const status of ["draft", "archived"]) {
      await pool.execute("UPDATE academy_courses SET status=? WHERE id=3", [status]);
      await pool.execute(cohortSql); expect(await snapshot()).toEqual(original);
    }
    await pool.query("UPDATE academy_courses SET status='published' WHERE id=3");
    await pool.query("DELETE FROM academy_courses WHERE id=3");
    await pool.execute(cohortSql); expect(await snapshot()).toEqual(original);
    expect((await rows(checkSql))[0].courseReady).toBe(0);
    await pool.query("INSERT INTO academy_courses (id,title,status,isCoreAcademy,isAcceleratorJourney,isFirstClassTraining) VALUES (3,'Fictional renamed','published',0,0,0)");
    await pool.execute(cohortSql);
    expect(await rows("SELECT agentId,courseId,status,enrolledById FROM academy_enrollments WHERE id NOT IN (80,81,82) ORDER BY agentId")).toEqual([{ agentId: 100, courseId: 3, status: "assigned", enrolledById: 47 }, { agentId: 101, courseId: 3, status: "assigned", enrolledById: 47 }]);
    const after = await snapshot();
    expect(after.academy_enrollments.filter(row => [80,81,82].includes(row.id))).toEqual(original.academy_enrollments);
    for (const table of Object.keys(original).filter(table => table !== "academy_enrollments")) expect(after[table]).toEqual(original[table]);
    await pool.execute(cohortSql); await pool.execute(cohortSql); expect(await snapshot()).toEqual(after);
    expect((await rows(checkSql))[0]).toMatchObject({ eligibleAgents: 4, eligibleEnrolled: 4, missingEligible: 0, courseReady: 1, completedEnrollments: 1, waivedEnrollments: 1, lessonProgressRecords: 1, assessmentAttemptRecords: 1 });
    await pool.query("INSERT INTO users (id,role,isActive,portalStatus) VALUES (111,'agent',1,'onboarding')");
    expect((await rows(checkSql))[0].missingEligible).toBe(1);
    await pool.execute(cohortSql); expect((await rows(checkSql))[0]).toMatchObject({ eligibleAgents: 5, eligibleEnrolled: 5, missingEligible: 0 });
    console.log("MANUAL SQL: actual single INSERT/SELECT and read-only SELECT passed; fictional 4-to-5 cohort, actor 47 guard, wrong course/type/status, completion/history and replay verified. NOT RUN ON RAILWAY.");
  }, 30000);
});
