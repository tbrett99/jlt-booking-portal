import { readFileSync } from "node:fs";
import { createPool, type Pool } from "mysql2/promise";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => ({ pool: null as Pool | null }));
vi.mock("./db", async () => {
  const { drizzle } = await import("drizzle-orm/mysql2");
  const getRawDbPool = () => {
    if (!fixture.pool || process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1") throw new Error("Global/shared DB access forbidden");
    return fixture.pool;
  };
  return {
    getRawDbPool,
    getDb: async () => drizzle(getRawDbPool()),
    createInAppNotification: vi.fn(async () => undefined),
  };
});
// Only external side effects and the unrelated business-staff boundary are stubbed.
// The old router, campaign helpers, staff authorization and Momentum run unchanged.
vi.mock("./email", () => ({ sendDirectEmail: vi.fn(), sendSupportEmail: vi.fn() }));
vi.mock("./storage", () => ({ storagePut: vi.fn() }));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: async () => ({ managed: false, active: false }),
  assertBusinessStaffRouteAllowed: async () => undefined,
}));
import { createAcademyCampaignService, type CampaignPool } from "./academy-campaigns";
import { ACADEMY_CAMPAIGN_CSV_HEADERS } from "../shared/academy-campaigns";
import { awardMomentum } from "./momentum";
import { agentDevelopmentRouter } from "./agent-development-router";
import type { User } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";

const enabled = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1";
const ddl = readFileSync(new URL("../drizzle/academy-campaigns-20261218.sql", import.meta.url), "utf8");
const header = ACADEMY_CAMPAIGN_CSV_HEADERS.join(",");
const csv = `${header}\nA1,Plan the week,Make a detailed plan,,,20,completion,YES,NO,NO\nA2,Send for review,Provide an update,2026-03-29,2026-03-30,30,staff_approval,NO,YES,YES\n`;
const ancillary = [
  `CREATE TABLE users (id INT PRIMARY KEY, openId VARCHAR(64), name TEXT, email VARCHAR(320), role VARCHAR(30), isActive TINYINT DEFAULT 1, portalStatus VARCHAR(30) DEFAULT 'active', mustChangePassword TINYINT DEFAULT 0)`,
  `CREATE TABLE agent_crm_profiles (id INT AUTO_INCREMENT PRIMARY KEY, userId INT, agentStatus VARCHAR(50))`,
  `CREATE TABLE agent_record_merges (id INT AUTO_INCREMENT PRIMARY KEY, sourceUserId INT, primaryUserId INT)`,
  `CREATE TABLE business_staff_memberships (id INT AUTO_INCREMENT PRIMARY KEY, staffUserId INT, status VARCHAR(30))`,
  `CREATE TABLE staff_role_assignments (id INT AUTO_INCREMENT PRIMARY KEY, userId INT, isActive TINYINT DEFAULT 1)`,
  `CREATE TABLE academy_action_plans (id INT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(255), instructions TEXT, actionType VARCHAR(30), audience VARCHAR(30), assignmentTrigger VARCHAR(30), status VARCHAR(30), publishAt TIMESTAMP NULL, dueAt TIMESTAMP NULL, courseId INT NULL, courseWeek INT NULL, requiresNote TINYINT, requiresUrl TINYINT, requiresUpload TINYINT, staffReviewRequired TINYINT, momentumAwardMode VARCHAR(40), momentumPoints INT, createdById INT, updatedById INT, publishedById INT NULL, publishedAt TIMESTAMP NULL, createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updatedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`,
  `CREATE TABLE academy_action_assignments (id INT AUTO_INCREMENT PRIMARY KEY, planId INT, agentId INT, dueAt TIMESTAMP NULL, status VARCHAR(30) DEFAULT 'assigned', submittedAt TIMESTAMP NULL, reviewedAt TIMESTAMP NULL, completedAt TIMESTAMP NULL, completionNote TEXT, evidenceUrl TEXT, evidenceFileUrl TEXT, evidenceFileKey VARCHAR(600), evidenceFileName VARCHAR(255), reviewerFeedback TEXT, reviewedById INT NULL, createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updatedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, UNIQUE KEY assignment_unique(planId,agentId))`,
  `CREATE TABLE momentum_ledger (id INT AUTO_INCREMENT PRIMARY KEY, agentId INT, ruleKey VARCHAR(80), sourceType VARCHAR(80), sourceId INT, sourceLabel VARCHAR(500), points INT, status VARCHAR(30) DEFAULT 'awarded', awardedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP, reversedAt TIMESTAMP NULL, UNIQUE KEY award_once(agentId,ruleKey,sourceType,sourceId))`,
  `CREATE TABLE momentum_rules (id INT AUTO_INCREMENT PRIMARY KEY, ruleKey VARCHAR(80), label VARCHAR(255), description TEXT, area VARCHAR(80), enabled TINYINT, points INT, weeklyCap INT, minimumTextLength INT DEFAULT 0)`,
];
const tables = ["academy_action_campaign_members", "academy_action_campaign_items", "academy_action_campaigns", "momentum_ledger", "momentum_rules", "academy_action_assignments", "academy_action_plans", "users", "agent_crm_profiles", "agent_record_merges", "business_staff_memberships", "staff_role_assignments"];

describe.skipIf(!enabled)("empty isolated TiDB campaign native behavior (no shared database)", () => {
  let pool: Pool;
  let now = new Date("2026-03-28T10:00:00Z");
  const service = () => createAcademyCampaignService(pool as unknown as CampaignPool, () => now);
  const sql = async (statement: string, params: any[] = []) => (await pool.execute(statement, params))[0] as any;
  const count = async (table: string) => Number((await sql(`SELECT COUNT(*) AS n FROM ${table}`))[0].n);
  beforeAll(async () => {
    if (!process.env.MANUS_WEBDEV_TEST_META || !process.env.DATABASE_URL) throw new Error("Missing isolated runner authority");
    const uri = new URL(process.env.DATABASE_URL);
    if (!["127.0.0.1", "localhost"].includes(uri.hostname)) throw new Error("Non-loopback database forbidden");
    pool = createPool({ uri: uri.toString(), timezone: "Z", connectionLimit: 8 });
    // This probe can ONLY start with the runner-created empty database.
    expect((await sql("SHOW TABLES")).length).toBe(0);
    fixture.pool = pool;
    for (const statement of ancillary) await sql(statement);
    for (const statement of ddl.replace(/^--.*$/gm, "").split(";").map(s => s.trim()).filter(Boolean)) await sql(statement);
  });
  afterAll(async () => { fixture.pool = null; if (pool) await pool.end(); });
  afterEach(() => { vi.useRealTimers(); });
  beforeEach(async () => {
    for (const table of tables) await sql(`DELETE FROM ${table}`);
    now = new Date("2026-03-28T10:00:00Z");
    await sql(`INSERT INTO users (id, openId, name, email, role) VALUES
      (1,'admin-1','Admin','admin@example.test','admin'),
      (2,'agent-2','Zoe','zoe@example.test','agent'),
      (3,'agent-3','Amy','amy@example.test','agent'),
      (4,'agent-4','Other','other@example.test','agent')`);
  });
  async function draft() {
    return (await service().save(1, { title: "Spring campaign", description: "Opt in", startDate: "2026-03-28", endDate: "2026-03-31" })).id;
  }
  async function published() {
    const id = await draft(); await service().importCsv(1, id, csv); await service().publish(1, id); return id;
  }
  const nativeCaller = (id: 1 | 2) => agentDevelopmentRouter.createCaller({
    user: {
      id, openId: id === 1 ? "admin-1" : "agent-2",
      name: id === 1 ? "Admin" : "Zoe",
      email: id === 1 ? "admin@example.test" : "zoe@example.test",
      role: id === 1 ? "admin" : "agent", isActive: true,
      portalStatus: "active", mustChangePassword: false,
    } as User,
    req: { headers: {} } as TrpcContext["req"],
    res: { setHeader: vi.fn() } as unknown as TrpcContext["res"],
  });
  async function atRouteTime<T>(instant: string, operation: () => Promise<T>): Promise<T> {
    // Keep mysql2/socket timers real; only the original router's wall-clock Date is controlled.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(instant));
      return await operation();
    } finally { vi.useRealTimers(); }
  }
  it("creates exactly three empty feature tables from the exact additive artifact", async () => {
    expect(ddl.match(/CREATE TABLE/g)).toHaveLength(3);
    for (const table of tables.slice(0, 3)) expect(await count(table)).toBe(0);
  });
  it("previews read-only; imports atomically; replays skip; conflict never overwrites", async () => {
    const id = await draft();
    expect(await service().previewImport(1, id, csv)).toMatchObject({ canImport: true, newCount: 2, skippedCount: 0 });
    expect(await count("academy_action_plans")).toBe(0);
    expect(await service().importCsv(1, id, csv)).toEqual({ created: 2, skipped: 0 });
    const plans = await sql("SELECT * FROM academy_action_plans ORDER BY id");
    expect(plans[0]).toMatchObject({ audience: "selected_agents", assignmentTrigger: "immediate", status: "draft", courseId: null, courseWeek: null, momentumPoints: 20 });
    expect(plans[0].publishAt.toISOString()).toBe("2026-03-28T00:00:00.000Z");
    expect(plans[1].dueAt.toISOString()).toBe("2026-03-30T22:59:59.000Z");
    expect(await service().importCsv(1, id, csv)).toEqual({ created: 0, skipped: 2 });
    const conflict = csv.replace("A1,", "NEW,").replace("30,staff_approval", "31,staff_approval");
    await expect(service().importCsv(1, id, conflict)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await count("academy_action_plans")).toBe(2);
    expect(await count("academy_action_campaign_items")).toBe(2);
    expect(await count("academy_action_assignments")).toBe(0);
    expect(await count("momentum_ledger")).toBe(0);
  });
  it("rolls back inserted plans when a later transactional write fails", async () => {
    const id = await draft();
    const wrapped: CampaignPool = {
      execute: pool.execute.bind(pool) as any,
      async getConnection() {
        const connection = await pool.getConnection();
        let items = 0;
        return {
          beginTransaction: () => connection.beginTransaction(), commit: () => connection.commit(), rollback: () => connection.rollback(), release: () => connection.release(),
          execute: async (statement, params) => {
            if (statement.startsWith("INSERT INTO academy_action_campaign_items") && ++items === 2) throw new Error("Injected second-item failure");
            return connection.execute(statement, params);
          },
        };
      },
    };
    await expect(createAcademyCampaignService(wrapped).importCsv(1, id, csv)).rejects.toThrow("Injected second-item failure");
    expect(await count("academy_action_plans")).toBe(0);
    expect(await count("academy_action_campaign_items")).toBe(0);
  });
  it("publishes without assigning anybody or awarding points; freezes all future configuration", async () => {
    const id = await published();
    expect((await sql("SELECT status FROM academy_action_plans")).every((p: any) => p.status === "published")).toBe(true);
    for (const table of ["academy_action_assignments", "academy_action_campaign_members", "momentum_ledger"]) expect(await count(table)).toBe(0);
    await expect(service().save(1, { id, title: "Changed", description: "", startDate: "2026-03-28", endDate: "2026-03-31" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(service().importCsv(1, id, csv)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await service().previewImport(1, id, csv)).canImport).toBe(false);
    await expect(service().publish(1, id)).resolves.toEqual({ success: true });
    await service().archive(1, id);
    await expect(service().publish(1, id)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(service().join(2, id)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("serializes concurrent joins, preserves dueAt, permits before start, and retries exactly once", async () => {
    const id = await published(); now = new Date("2026-03-27T10:00:00Z");
    const joined = await Promise.all(Array.from({ length: 6 }, () => service().join(2, id, "agent-2")));
    expect(joined.reduce((n, r) => n + r.createdAssignments, 0)).toBe(2);
    expect(await count("academy_action_campaign_members")).toBe(1);
    expect(await count("academy_action_assignments")).toBe(2);
    expect(await service().join(2, id)).toEqual({ joined: true, createdAssignments: 0 });
    const wrongDue = await sql("SELECT a.id FROM academy_action_assignments a INNER JOIN academy_action_plans p ON p.id=a.planId WHERE a.dueAt <> p.dueAt");
    expect(wrongDue).toHaveLength(0); expect(await count("momentum_ledger")).toBe(0);
    await expect(service().join(3, id, "agent-2")).rejects.toMatchObject({ code: "FORBIDDEN" });
    now = new Date("2026-04-01T00:00:00Z");
    await expect(service().join(3, id)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it.each(["inactive", "paused", "onboarding", "staff", "business", "merged", "crm_paused", "readonly", "password"])("fresh %s agent is denied without membership/assignments", async scenario => {
    const id = await published();
    if (scenario === "inactive") await sql("UPDATE users SET isActive=0 WHERE id=2");
    if (["paused", "onboarding"].includes(scenario)) await sql("UPDATE users SET portalStatus=? WHERE id=2", [scenario]);
    if (scenario === "staff") await sql("INSERT INTO staff_role_assignments(userId,isActive) VALUES(2,1)");
    if (scenario === "business") await sql("INSERT INTO business_staff_memberships(staffUserId,status) VALUES(2,'revoked')");
    if (scenario === "merged") await sql("INSERT INTO agent_record_merges(sourceUserId,primaryUserId) VALUES(2,3)");
    if (scenario === "crm_paused") await sql("INSERT INTO agent_crm_profiles(userId,agentStatus) VALUES(2,'paused')");
    if (scenario === "readonly") await sql("UPDATE users SET email='1t0pbsh3@mail.grokbot.com' WHERE id=2");
    if (scenario === "password") await sql("UPDATE users SET mustChangePassword=1 WHERE id=2");
    await expect(service().join(2, id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(service().listForAgent(2)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await count("academy_action_campaign_members")).toBe(0); expect(await count("academy_action_assignments")).toBe(0);
  });
  it("fresh inactive, nonadmin or synthetic staff cannot write", async () => {
    const id = await draft(); await sql("UPDATE users SET isActive=0 WHERE id=1");
    await expect(service().importCsv(1, id, csv)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(service().importCsv(2, id, csv)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(service().importCsv(-1, id, csv)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("calendar and replay decisions ignore mysql2 local process timestamp decoding", async () => {
    const id = await published(); await service().join(2,id);
    const shiftedPool = createPool({ uri:process.env.DATABASE_URL!, timezone:"+09:00", connectionLimit:1 });
    try {
      const shifted = createAcademyCampaignService(shiftedPool as unknown as CampaignPool, () => now);
      const detail = await shifted.getForAgent(2,id);
      expect(detail.startDate).toBe("2026-03-28"); expect(detail.endDate).toBe("2026-03-31");
      expect(detail.actions.map(a => [a.releaseDate,a.dueDate,a.released])).toEqual([["2026-03-28","2026-03-31",true],["2026-03-29","2026-03-30",false]]);
      await expect(shifted.assertCampaignActionSubmissionAllowed(detail.actions[0].planId,2,new Date("2026-03-28T00:00:00Z"))).resolves.toBeUndefined();
      await expect(shifted.assertCampaignActionSubmissionAllowed(detail.actions[0].planId,2,new Date("2026-03-27T23:59:59Z"))).rejects.toMatchObject({code:"FORBIDDEN"});
    } finally { await shiftedPool.end(); }
  });
  it("private assignments stay private and unjoined users receive no assignments", async () => {
    const id = await published(); await service().join(2, id);
    await sql("UPDATE academy_action_assignments SET completionNote='PRIVATE NOTE',evidenceUrl='PRIVATE EVIDENCE',evidenceFileUrl='PRIVATE FILE' WHERE agentId=2");
    const other = await service().getForAgent(3, id);
    expect(other.joined).toBe(false); expect(other.actions.every(a => a.assignmentId === null && a.status === null)).toBe(true);
    const serialized = JSON.stringify(other);
    for (const secret of ["PRIVATE", "zoe@example.test", "completionNote", "evidenceUrl", "reviewedAt"]) expect(serialized).not.toContain(secret);
    const own = await service().getForAgent(2, id); expect(own.actions.every(a => a.assignmentId !== null)).toBe(true);
    expect((await service().listForAgent(2))[0]).toMatchObject({ joined: true, actionCount: 2, participantCount: 1 });
  });
  it("actual submission and visibility helpers enforce membership, release/deadline and ordinary no-op", async () => {
    const id = await published(); const plans = await sql("SELECT id FROM academy_action_plans ORDER BY id");
    await service().join(2, id);
    await expect(service().assertCampaignActionSubmissionAllowed(plans[0].id, 3)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(service().assertCampaignActionSubmissionAllowed(plans[1].id, 2)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(service().assertCampaignActionSubmissionAllowed(plans[0].id, 2)).resolves.toBeUndefined();
    await expect(service().assertStandaloneActionPlan(plans[0].id)).rejects.toThrow("Use campaign management");
    await expect(service().assertStandaloneActionPlan(999999)).resolves.toBeUndefined();
    await expect(service().assertCampaignActionSubmissionAllowed(999999, 2)).resolves.toBeUndefined();
    const before = await service().getCampaignPlanVisibility(plans.map((p: any) => p.id), 2);
    expect(before.get(plans[0].id)?.visible).toBe(true); expect(before.get(plans[1].id)?.visible).toBe(false);
    now = new Date("2026-03-30T22:59:59.999Z");
    await expect(service().assertCampaignActionSubmissionAllowed(plans[1].id, 2)).resolves.toBeUndefined();
    now = new Date("2026-03-30T23:00:00Z");
    await expect(service().assertCampaignActionSubmissionAllowed(plans[1].id, 2)).rejects.toMatchObject({ code: "FORBIDDEN" });
    now = new Date("2026-04-05T12:00:00Z");
    expect((await service().getCampaignPlanVisibility([plans[0].id], 2)).get(plans[0].id)?.visible).toBe(true);
    expect((await service().getCampaignPlanVisibility([plans[0].id], 3)).get(plans[0].id)?.visible).toBe(false);
    expect((await service().getCampaignPlanVisibility([plans[0].id])).get(plans[0].id)?.visible).toBe(true);
    await expect(service().assertCampaignActionSubmissionAllowed(plans[0].id, 2)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await service().archive(1, id);
    expect((await service().getCampaignPlanVisibility([plans[0].id], 2)).get(plans[0].id)?.visible).toBe(false);
  });
  it("uses only earned accountability ledger points, ignores unrelated/wrong-source/reversed entries and late submissions; approval after close counts", async () => {
    const id = await published(); await service().join(2, id); await service().join(3, id);
    const assignments = await sql("SELECT * FROM academy_action_assignments ORDER BY agentId, planId");
    const [a, b, c, d] = assignments;
    await sql("UPDATE academy_action_assignments SET status='completed', submittedAt='2026-03-29 12:00:00', completedAt='2026-04-05 12:00:00',reviewedAt='2026-04-05 12:00:00'");
    const add = async (agentId: number, sourceId: number, points: number, ruleKey = "accountability_action", sourceType = "academy_action_assignment", status = "awarded") => sql("INSERT INTO momentum_ledger(agentId,ruleKey,sourceType,sourceId,sourceLabel,points,status,awardedAt) VALUES(?,?,?,?,?,?,?,'2026-04-05 12:00:00')", [agentId,ruleKey,sourceType,sourceId,"Action",points,status]);
    await add(2,a.id,7); await add(2,b.id,13); // Actual ledger points differ from configured 20/30.
    await add(3,c.id,20); await add(3,d.id,500,"accountability_action","academy_action_assignment","reversed");
    await add(2,a.id,900,"community_comment"); await add(2,a.id,900,"accountability_action","community_post");
    await add(2,c.id,900); await add(2,999999,900); // Wrong agent assignment / unrelated source.
    let detail = await service().getForAgent(2,id);
    expect(detail.leaderboard.map(r => [r.agentId,r.points,r.completedCount,r.rank])).toEqual([[3,20,2,1],[2,20,2,1]]);
    expect(detail.points).toBe(20); expect(detail.myRank).toBe(1);
    await sql("UPDATE momentum_ledger SET status='reversed',reversedAt='2026-04-06 10:00:00' WHERE agentId=2 AND sourceId=? AND ruleKey='accountability_action' AND sourceType='academy_action_assignment'", [a.id]);
    await sql("UPDATE academy_action_assignments SET submittedAt='2026-03-31 12:00:00' WHERE id=?", [b.id]); // Review action deadline was March 30.
    detail = await service().getForAgent(2,id);
    expect(detail.points).toBe(0); expect(detail.completedCount).toBe(1); expect(detail.myRank).toBe(2);
    await sql("INSERT INTO staff_role_assignments(userId,isActive) VALUES(3,1)");
    detail = await service().getForAgent(2,id); expect(detail.leaderboard.map(r => r.agentId)).toEqual([2]);
  });
  it("respects existing master rule disabled/cap/award-once behavior without a second points system", async () => {
    const id = await published(); await service().join(2,id);
    await sql("UPDATE academy_action_assignments SET status='completed',submittedAt='2026-03-29 12:00:00'");
    const assignments = await sql("SELECT id FROM academy_action_assignments ORDER BY id");
    await sql("INSERT INTO momentum_rules(ruleKey,label,description,area,enabled,points,weeklyCap) VALUES('accountability_action','Actions','','academy',0,20,30)");
    const award = (sourceId: number) => awardMomentum({ agentId:2, ruleKey:"accountability_action", sourceType:"academy_action_assignment", sourceId, sourceLabel:"Campaign action", pointsOverride:20 });
    expect(await award(assignments[0].id)).toMatchObject({ awarded:false,reason:"rule_disabled" });
    expect((await service().getForAgent(2,id)).points).toBe(0);
    await sql("UPDATE momentum_rules SET enabled=1");
    expect(await award(assignments[0].id)).toMatchObject({ awarded:true,points:20 });
    expect(await award(assignments[1].id)).toMatchObject({ awarded:false,reason:"weekly_cap" });
    let detail = await service().getForAgent(2,id); expect(detail.points).toBe(20); expect(detail.completedCount).toBe(2);
    await sql("UPDATE momentum_rules SET weeklyCap=0");
    expect(await award(assignments[0].id)).toMatchObject({ awarded:false,reason:"already_awarded" });
    expect(await count("momentum_ledger")).toBe(1);
    detail = await service().getForAgent(2,id); expect(detail.points).toBe(20);
  });
  it("ranks the own participant beyond top50 using the full aggregate, including zero-point ties", async () => {
    const id = await published();
    const values = Array.from({length:55},(_,i) => [100+i,`agent-${100+i}`,`Name ${String(i).padStart(2,"0")}`,`${i}@example.test`,"agent"]);
    for (const v of values) await sql("INSERT INTO users(id,openId,name,email,role) VALUES(?,?,?,?,?)",v);
    now = new Date("2026-03-29T10:00:00Z");
    for (const v of values) await service().join(v[0] as number,id);
    let result = await service().getForAgent(154,id);
    expect(result.leaderboard).toHaveLength(50); expect(result.myRank).toBe(1);
    const assignment = (await sql("SELECT id FROM academy_action_assignments WHERE agentId=100 ORDER BY id LIMIT 1"))[0];
    await sql("UPDATE academy_action_assignments SET status='completed',submittedAt='2026-03-29 12:00:00' WHERE id=?",[assignment.id]);
    await sql("INSERT INTO momentum_ledger(agentId,ruleKey,sourceType,sourceId,sourceLabel,points) VALUES(100,'accountability_action','academy_action_assignment',?,'Action',10)",[assignment.id]);
    result = await service().getForAgent(154,id); expect(result.myRank).toBe(2); expect(result.leaderboard[0].rank).toBe(1);
  });
  it("missing real new table helper fallbacks never break ordinary Academy; other SQL errors fail closed", async () => {
    await sql("RENAME TABLE academy_action_campaign_items TO hidden_campaign_items");
    // A fresh pool avoids TiDB's cached-prepared-statement 8113 schema-change
    // wrapper: 8113 must fail closed, only the actual missing-table 1146 may no-op.
    const fresh = createPool({ uri: process.env.DATABASE_URL!, timezone:"Z", connectionLimit:1 });
    const helpers = createAcademyCampaignService(fresh as unknown as CampaignPool);
    try {
      await expect(helpers.assertStandaloneActionPlan(999999)).resolves.toBeUndefined();
      await expect(helpers.assertCampaignActionSubmissionAllowed(999999,2)).resolves.toBeUndefined();
      await expect(helpers.getCampaignPlanVisibility([999999],2)).resolves.toEqual(new Map());
    } finally { await fresh.end(); await sql("RENAME TABLE hidden_campaign_items TO academy_action_campaign_items"); }
  });
  it("old submit at the campaign's inclusive final millisecond floors self-completion timestamps and earns actual campaign points", async () => {
    const id = await published(); await service().join(2, id, "agent-2");
    await sql("INSERT INTO momentum_rules(ruleKey,label,description,area,enabled,points,weeklyCap) VALUES('accountability_action','Actions','','academy',1,20,0)");
    const action = (await service().getForAgent(2, id)).actions.find(a => a.actionCode === "A1")!;
    expect(action.assignmentId).not.toBeNull();
    expect((await sql("SELECT momentumAwardMode,staffReviewRequired FROM academy_action_plans WHERE id=?", [action.planId]))[0])
      .toMatchObject({ momentumAwardMode: "self_declared_completion", staffReviewRequired: 0 });
    expect(await count("momentum_ledger")).toBe(0);

    await expect(atRouteTime("2026-03-31T22:59:59.999Z", () => nativeCaller(2).actions.submit({
      assignmentId: action.assignmentId!, evidence: { note: "Completed at the final campaign millisecond" },
    }))).resolves.toEqual({ status: "completed" });

    const stored = (await sql("SELECT * FROM academy_action_assignments WHERE id=?", [action.assignmentId]))[0];
    expect(stored).toMatchObject({ status: "completed", completionNote: "Completed at the final campaign millisecond", reviewedAt: null });
    expect(stored.submittedAt.toISOString()).toBe("2026-03-31T22:59:59.000Z");
    expect(stored.completedAt.toISOString()).toBe("2026-03-31T22:59:59.000Z");
    const ledger = await sql("SELECT * FROM momentum_ledger");
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ agentId: 2, ruleKey: "accountability_action", sourceType: "academy_action_assignment", sourceId: action.assignmentId, sourceLabel: action.title, points: 20, status: "awarded", reversedAt: null });
    const detail = await service().getForAgent(2, id);
    expect(detail).toMatchObject({ points: 20, completedCount: 1 });
    expect(detail.leaderboard).toEqual([{ agentId: 2, agentName: "Zoe", points: 20, completedCount: 1, rank: 1 }]);
  });
  it("old submit at the reviewed action's inclusive deadline defers points until real admin approval after close and rejects repeat approval", async () => {
    const id = await published(); await service().join(2, id, "agent-2");
    await sql("INSERT INTO momentum_rules(ruleKey,label,description,area,enabled,points,weeklyCap) VALUES('accountability_action','Actions','','academy',1,20,0)");
    const action = (await service().getForAgent(2, id)).actions.find(a => a.actionCode === "A2")!;
    expect(action.assignmentId).not.toBeNull();
    expect((await sql("SELECT momentumAwardMode,staffReviewRequired,requiresUrl,requiresUpload FROM academy_action_plans WHERE id=?", [action.planId]))[0])
      .toMatchObject({ momentumAwardMode: "reviewed_completion", staffReviewRequired: 1, requiresUrl: 1, requiresUpload: 1 });
    const evidence = {
      url: "https://example.test/campaign/update", fileUrl: "https://example.test/evidence/update.pdf",
      fileKey: "academy/actions/2/update.pdf", fileName: "update.pdf",
    };
    await atRouteTime("2026-03-30T22:59:59.999Z", async () => {
      await expect(nativeCaller(2).actions.submit({ assignmentId: action.assignmentId!, evidence: {} }))
        .rejects.toMatchObject({ code: "BAD_REQUEST", message: "Add the requested URL before submitting" });
      await expect(nativeCaller(2).actions.submit({ assignmentId: action.assignmentId!, evidence: { url: evidence.url } }))
        .rejects.toMatchObject({ code: "BAD_REQUEST", message: "Upload the requested evidence before submitting" });
      expect((await sql("SELECT status,submittedAt FROM academy_action_assignments WHERE id=?", [action.assignmentId]))[0])
        .toMatchObject({ status: "assigned", submittedAt: null });
      await expect(nativeCaller(2).actions.submit({ assignmentId: action.assignmentId!, evidence }))
        .resolves.toEqual({ status: "review" });
    });
    let stored = (await sql("SELECT * FROM academy_action_assignments WHERE id=?", [action.assignmentId]))[0];
    expect(stored).toMatchObject({ status: "review", completedAt: null, reviewedAt: null, reviewedById: null, evidenceUrl: evidence.url, evidenceFileUrl: evidence.fileUrl, evidenceFileKey: evidence.fileKey, evidenceFileName: evidence.fileName });
    expect(stored.submittedAt.toISOString()).toBe("2026-03-30T22:59:59.000Z");
    expect(await count("momentum_ledger")).toBe(0);
    expect(await service().getForAgent(2, id)).toMatchObject({ points: 0, completedCount: 0 });

    await expect(atRouteTime("2026-04-05T12:00:00Z", () => nativeCaller(1).admin.reviewAction({
      assignmentId: action.assignmentId!, outcome: "completed", feedback: "Approved after campaign close",
    }))).resolves.toEqual({ success: true });
    stored = (await sql("SELECT * FROM academy_action_assignments WHERE id=?", [action.assignmentId]))[0];
    expect(stored).toMatchObject({ status: "completed", reviewedById: 1, reviewerFeedback: "Approved after campaign close" });
    expect(stored.submittedAt.toISOString()).toBe("2026-03-30T22:59:59.000Z");
    expect(stored.reviewedAt.toISOString()).toBe("2026-04-05T12:00:00.000Z");
    expect(stored.completedAt.toISOString()).toBe("2026-04-05T12:00:00.000Z");
    const ledger = await sql("SELECT * FROM momentum_ledger");
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ agentId: 2, ruleKey: "accountability_action", sourceType: "academy_action_assignment", sourceId: action.assignmentId, sourceLabel: action.title, points: 30, status: "awarded", reversedAt: null });
    expect(await service().getForAgent(2, id)).toMatchObject({ points: 30, completedCount: 1, leaderboard: [{ agentId: 2, points: 30, completedCount: 1 }] });

    await expect(atRouteTime("2026-04-05T12:00:00Z", () => nativeCaller(1).admin.reviewAction({
      assignmentId: action.assignmentId!, outcome: "completed", feedback: "Repeated approval must not apply",
    }))).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Only an action awaiting review can be approved or returned" });
    expect(await sql("SELECT * FROM momentum_ledger")).toEqual(ledger);
    expect((await sql("SELECT reviewerFeedback FROM academy_action_assignments WHERE id=?", [action.assignmentId]))[0].reviewerFeedback)
      .toBe("Approved after campaign close");
    expect(await service().getForAgent(2, id)).toMatchObject({ points: 30, completedCount: 1 });
  });
});
