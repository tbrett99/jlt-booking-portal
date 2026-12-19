import { readFileSync } from "node:fs";
import { createPool, type Pool } from "mysql2/promise";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { CampaignPool } from "./academy-campaigns";
import type { sendDirectEmail } from "./email";

const fixture = vi.hoisted(() => ({ pool: null as Pool | null }));
// No shared/global database or real provider can be reached, including during imports.
// Both pause boundaries use the same actual isolated SQL settings table.
vi.mock("./db", async () => {
  const { drizzle } = await import("drizzle-orm/mysql2");
  const getRawDbPool = () => {
    if (!fixture.pool || process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1") {
      throw new Error(
        "Global/shared DB access forbidden in native campaign-email tests"
      );
    }
    return fixture.pool;
  };
  const getSystemSetting = async (key: string) => {
    const [rows] = await getRawDbPool().execute<any[]>(
      "SELECT value FROM system_settings WHERE `key`=? LIMIT 1",
      [key]
    );
    return rows[0]?.value ?? null;
  };
  return {
    getRawDbPool,
    getDb: async () => drizzle(getRawDbPool()),
    getSystemSetting,
    areNotificationsPaused: async () =>
      (await getSystemSetting("notifications_paused")) === "true",
  };
});
vi.mock("./email", () => ({
  sendDirectEmail: vi.fn(async () => {
    throw new Error("External email must be explicitly injected");
  }),
}));

const enabled = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1";
const namespace = "academy-campaign-action-email-v1:";
const campaignDdl = readFileSync(
  new URL("../drizzle/academy-campaigns-20261218.sql", import.meta.url),
  "utf8"
);
const ancillary = [
  `CREATE TABLE users (id INT PRIMARY KEY, openId VARCHAR(64), name TEXT, email VARCHAR(320), role VARCHAR(30), isActive TINYINT DEFAULT 1, portalStatus VARCHAR(30) DEFAULT 'active', mustChangePassword TINYINT DEFAULT 0)`,
  `CREATE TABLE agent_record_merges (id INT AUTO_INCREMENT PRIMARY KEY, sourceUserId INT, primaryUserId INT)`,
  `CREATE TABLE business_staff_memberships (id INT AUTO_INCREMENT PRIMARY KEY, staffUserId INT, status VARCHAR(30))`,
  `CREATE TABLE staff_role_assignments (id INT AUTO_INCREMENT PRIMARY KEY, userId INT, isActive TINYINT DEFAULT 1)`,
  `CREATE TABLE agent_crm_profiles (id INT AUTO_INCREMENT PRIMARY KEY, userId INT, agentStatus VARCHAR(50), correspondenceEmailKind VARCHAR(30), jltEmail VARCHAR(320), personalEmail VARCHAR(320), businessEmail VARCHAR(320))`,
  "CREATE TABLE system_settings (`key` VARCHAR(100) PRIMARY KEY, value TEXT NOT NULL, updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)",
  `CREATE TABLE email_unsubscribes (id INT AUTO_INCREMENT PRIMARY KEY, email VARCHAR(255) NOT NULL, token VARCHAR(64) NOT NULL UNIQUE, prospectId INT NULL, unsubscribedAt TIMESTAMP NULL)`,
  `CREATE TABLE academy_action_plans (id INT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(255) NOT NULL, instructions TEXT NOT NULL, actionType VARCHAR(30) NOT NULL, audience VARCHAR(30) NOT NULL, assignmentTrigger VARCHAR(30) DEFAULT 'immediate', status VARCHAR(30) DEFAULT 'draft', publishAt TIMESTAMP NULL, dueAt TIMESTAMP NULL, courseId INT NULL, courseWeek INT NULL, requiresNote TINYINT DEFAULT 1, requiresUrl TINYINT DEFAULT 0, requiresUpload TINYINT DEFAULT 0, staffReviewRequired TINYINT DEFAULT 0, momentumAwardMode VARCHAR(40) DEFAULT 'off', momentumPoints INT DEFAULT 0, createdById INT NOT NULL, updatedById INT NOT NULL, publishedById INT NULL, publishedAt TIMESTAMP NULL, createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updatedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`,
  `CREATE TABLE academy_action_assignments (id INT AUTO_INCREMENT PRIMARY KEY, planId INT NOT NULL, agentId INT NOT NULL, dueAt TIMESTAMP NULL, status VARCHAR(30) DEFAULT 'assigned', completionNote TEXT, evidenceUrl TEXT, evidenceFileUrl TEXT, evidenceFileKey VARCHAR(600), evidenceFileName VARCHAR(255), submittedAt TIMESTAMP NULL, reviewedAt TIMESTAMP NULL, reviewedById INT NULL, reviewerFeedback TEXT, completedAt TIMESTAMP NULL, createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updatedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, UNIQUE KEY academy_action_assignment_plan_agent_unique(planId,agentId))`,
  `CREATE TABLE management_hq_datasets (datasetId VARCHAR(120) PRIMARY KEY, mode ENUM('sample','live') NOT NULL, ownerUserId INT NOT NULL, stateVersion INT NOT NULL, state JSON NOT NULL, updatedAt TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), KEY management_hq_owner_idx(ownerUserId,mode))`,
];
const tables = [
  "academy_action_campaign_members",
  "academy_action_campaign_items",
  "academy_action_campaigns",
  "academy_action_assignments",
  "academy_action_plans",
  "management_hq_datasets",
  "system_settings",
  "email_unsubscribes",
  "agent_crm_profiles",
  "agent_record_merges",
  "business_staff_memberships",
  "staff_role_assignments",
  "users",
];
const originalTables = tables.filter(t => t !== "management_hq_datasets");
const dateSql = (instant: string) =>
  new Date(instant).toISOString().slice(0, 19).replace("T", " ");
type Dispatch =
  typeof import("./academy-campaign-action-emails").processAcademyCampaignActionEmails;
type Statement = { sql: string; params: any[] };

describe.skipIf(!enabled)(
  "campaign action email real SQL in an empty isolated loopback schema",
  () => {
    let pool: Pool;
    let dispatch: Dispatch;
    let now: Date;
    let send: ReturnType<typeof vi.fn<typeof sendDirectEmail>>;
    const sql = async (statement: string, params: any[] = []) =>
      (await pool.execute(statement, params))[0] as any;
    const ledger = async () =>
      sql(
        "SELECT * FROM management_hq_datasets WHERE datasetId LIKE ? ORDER BY datasetId",
        [`${namespace}%`]
      );
    const snapshot = async () =>
      Object.fromEntries(
        await Promise.all(
          originalTables.map(async table => [
            table,
            await sql(`SELECT * FROM ${table} ORDER BY 1`),
          ])
        )
      );
    const run = (p: CampaignPool = pool as unknown as CampaignPool) =>
      dispatch({ pool: p, now: () => new Date(now), sendEmail: send });
    const safeCounts = (result: Awaited<ReturnType<Dispatch>>) => {
      for (const key of [
        "accepted",
        "skipped",
        "review",
        "processed",
      ] as const) {
        expect(Number.isSafeInteger(result[key]), key).toBe(true);
        expect(result[key], key).toBeGreaterThanOrEqual(0);
      }
      expect(JSON.stringify(result)).not.toMatch(
        /example\.test|PRIVATE|provider-secret/
      );
    };
    const observed = (
      statements: Statement[],
      after?: (statement: string, result: any) => Promise<void>
    ): CampaignPool => ({
      async getConnection() {
        const connection = await pool.getConnection();
        let durableInsert: { statement: string; result: any } | undefined;
        return {
          beginTransaction: () => connection.beginTransaction(),
          rollback: () => connection.rollback(),
          release: () => connection.release(),
          async commit() {
            await connection.commit();
            // Observe a claim only after the actual SQL transaction is committed;
            // mutating locked source rows before commit would deadlock the fixture.
            if (after && durableInsert) {
              const inserted = durableInsert;
              durableInsert = undefined;
              await after(inserted.statement, inserted.result);
            }
          },
          async execute(statement, params = []) {
            statements.push({ sql: statement, params });
            const result = await connection.execute(statement, params);
            if (/^\s*INSERT IGNORE/i.test(statement))
              durableInsert = { statement, result: result[0] };
            return result;
          },
        };
      },
      async execute(statement, params = []) {
        statements.push({ sql: statement, params });
        const result = await pool.execute(statement, params);
        if (after) await after(statement, result[0]);
        return result;
      },
    });

    beforeAll(async () => {
      if (!process.env.MANUS_WEBDEV_TEST_META || !process.env.DATABASE_URL)
        throw new Error("Missing isolated runner authority");
      const uri = new URL(process.env.DATABASE_URL);
      if (!["127.0.0.1", "localhost"].includes(uri.hostname))
        throw new Error("Non-loopback database forbidden");
      // Runner metadata must exist; never infer authorization from DATABASE_URL alone.
      JSON.parse(readFileSync(process.env.MANUS_WEBDEV_TEST_META, "utf8"));
      pool = createPool({
        uri: uri.toString(),
        timezone: "Z",
        connectionLimit: 12,
      });
      expect(await sql("SHOW TABLES")).toHaveLength(0);
      fixture.pool = pool;
      for (const statement of ancillary) await sql(statement);
      for (const statement of campaignDdl
        .replace(/^--.*$/gm, "")
        .split(";")
        .map(s => s.trim())
        .filter(Boolean))
        await sql(statement);
      ({ processAcademyCampaignActionEmails: dispatch } = await import(
        "./academy-campaign-action-emails"
      ));
    }, 30_000);
    afterAll(async () => {
      fixture.pool = null;
      if (pool) await pool.end();
    });
    beforeEach(async () => {
      for (const table of tables) await sql(`DELETE FROM ${table}`);
      now = new Date("2026-12-20T12:00:00Z");
      send = vi
        .fn<typeof sendDirectEmail>()
        .mockResolvedValue({
          success: true,
          providerMessageId: "synthetic-accepted",
        });
      await sql(`INSERT INTO users(id,openId,name,email,role) VALUES
      (1,'admin-1','Fictional Admin','admin@example.test','admin'),
      (2,'human-2','Fictional Learner','learner@example.test','agent'),
      (3,'human-3','Fictional Other','other@example.test','agent')`);
      await sql(
        "INSERT INTO system_settings (`key`,value) VALUES('notifications_paused','false')"
      );
    });

    async function seed(
      options: {
        id?: number;
        agentId?: number;
        publishAt?: string;
        startsAt?: string;
        updatedAt?: string;
        joinedAt?: string;
        dueAt?: string;
        endsAt?: string;
        assignmentDueAt?: string | null;
        member?: boolean;
      } = {}
    ) {
      const id = options.id ?? 10;
      const agentId = options.agentId ?? 2;
      const release = options.publishAt ?? "2026-12-20T10:00:00Z";
      const starts = options.startsAt ?? "2026-12-20T00:00:00Z";
      const updated = options.updatedAt ?? "2026-12-19T10:00:00Z";
      const joined = options.joinedAt ?? "2026-12-19T11:00:00Z";
      const due = options.dueAt ?? "2026-12-23T12:00:00Z";
      await sql(
        `INSERT INTO academy_action_campaigns(id,title,description,startsAt,endsAt,status,createdById,updatedById,createdAt,updatedAt)
      VALUES(?,'Fictional December campaign','PRIVATE campaign description',?,?,'published',1,1,?,?)`,
        [
          id,
          dateSql(starts),
          dateSql(options.endsAt ?? "2026-12-25T23:59:59Z"),
          dateSql(updated),
          dateSql(updated),
        ]
      );
      await sql(
        `INSERT INTO academy_action_plans(id,title,instructions,actionType,audience,status,publishAt,dueAt,momentumPoints,momentumAwardMode,createdById,updatedById,createdAt,updatedAt)
      VALUES(?,'Fictional action <safe>','PRIVATE instructions','ad_hoc','selected_agents','published',?,?,37,'self_declared_completion',1,1,?,?)`,
        [id, dateSql(release), dateSql(due), dateSql(updated), dateSql(updated)]
      );
      await sql(
        "INSERT INTO academy_action_campaign_items(id,campaignId,actionCode,planId) VALUES(?,?,'A1',?)",
        [id, id, id]
      );
      if (options.member !== false)
        await sql(
          "INSERT INTO academy_action_campaign_members(id,campaignId,agentId,joinedAt) VALUES(?,?,?,?)",
          [id, id, agentId, dateSql(joined)]
        );
      const assignmentDue =
        options.assignmentDueAt === undefined
          ? dateSql(due)
          : options.assignmentDueAt === null
            ? null
            : dateSql(options.assignmentDueAt);
      await sql(
        `INSERT INTO academy_action_assignments(id,planId,agentId,dueAt,status,completionNote,evidenceUrl,createdAt,updatedAt)
      VALUES(?,?,?,?,'assigned','PRIVATE completion note','https://example.test/private-evidence',?,?)`,
        [id, id, agentId, assignmentDue, dateSql(updated), dateSql(updated)]
      );
      return id;
    }
    async function expectNoSend() {
      const result = await run();
      safeCounts(result);
      expect(result.accepted).toBe(0);
      expect(send).not.toHaveBeenCalled();
      expect(await ledger()).toHaveLength(0);
    }

    it("creates only the thirteen exact needed fixture tables, without booking or points tables", async () => {
      expect(
        (await sql("SHOW TABLES")).map((r: any) => Object.values(r)[0]).sort()
      ).toEqual([...tables].sort());
      expect(await ledger()).toHaveLength(0);
      expect(
        await sql("SELECT * FROM academy_action_assignments")
      ).toHaveLength(0);
    });
    it("sends one release to the opted-in eligible assignment and mutates only its isolated ledger", async () => {
      await seed();
      await sql(`INSERT INTO management_hq_datasets(datasetId,mode,ownerUserId,stateVersion,state) VALUES
      ('unrelated-live','live',1,7,'{"points":123,"bookingId":456}'),
      ('unrelated-sample','sample',1,3,'{"original":true}')`);
      const before = await snapshot();
      const unrelated = await sql(
        "SELECT * FROM management_hq_datasets ORDER BY datasetId"
      );
      const statements: Statement[] = [];
      const result = await run(observed(statements));
      safeCounts(result);
      expect(result.accepted).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0]).toMatchObject({
        toEmail: "learner@example.test",
      });
      expect(send.mock.calls[0][0].bookingId).toBeUndefined();
      expect(send.mock.calls[0][0].html).not.toMatch(
        /PRIVATE completion note|private-evidence/
      );
      expect(await snapshot()).toEqual(before);
      expect(
        await sql(
          "SELECT * FROM management_hq_datasets WHERE datasetId NOT LIKE ? ORDER BY datasetId",
          [`${namespace}%`]
        )
      ).toEqual(unrelated);
      const rows = await ledger();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ mode: "live", ownerUserId: 2 });
      expect(
        statements
          .filter(s => /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)/i.test(s.sql))
          .every(s => /management_hq_datasets/i.test(s.sql))
      ).toBe(true);
      expect(
        statements.some(s =>
          /\b(?:bookings|momentum_ledger|momentum_rules)\b/i.test(s.sql)
        )
      ).toBe(false);
    });
    it("never selects an ordinary published action without a campaign item", async () => {
      await seed();
      await sql("DELETE FROM academy_action_campaign_items");
      await expectNoSend();
    });
    it("requires an actual joined membership, not an assignment alone", async () => {
      await seed({ member: false });
      await expectNoSend();
    });
    it("does not send an assignment to a different member's owner", async () => {
      await seed();
      await sql("UPDATE academy_action_assignments SET agentId=3");
      await expectNoSend();
    });
    it("permits needs_revision while excluding all other terminal or review statuses", async () => {
      await seed();
      await sql(
        "UPDATE academy_action_assignments SET status='needs_revision'"
      );
      expect((await run()).accepted).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
    });
    it.each([
      "completed",
      "submitted",
      "review",
      "archived",
      "cancelled",
      "unknown",
    ])("excludes current assignment status %s", async status => {
      await seed();
      await sql("UPDATE academy_action_assignments SET status=?", [status]);
      await expectNoSend();
    });
    it.each(["draft", "scheduled", "archived"])(
      "excludes current plan status %s",
      async status => {
        await seed();
        await sql("UPDATE academy_action_plans SET status=?", [status]);
        await expectNoSend();
      }
    );
    it.each(["draft", "archived"])(
      "excludes current campaign status %s",
      async status => {
        await seed();
        await sql(
          "UPDATE academy_action_campaigns SET status=?,updatedAt='2026-12-19 10:00:00'",
          [status]
        );
        await expectNoSend();
      }
    );
    it.each([
      "inactive",
      "portal_paused",
      "onboarding",
      "password",
      "admin",
      "merged",
      "business_revoked",
      "staff_active",
      "crm_paused",
      "crm_conflicting",
      "readonly",
      "missing_email",
    ])("real SQL denies %s humans/profiles", async scenario => {
      await seed();
      if (scenario === "inactive")
        await sql("UPDATE users SET isActive=0 WHERE id=2");
      if (scenario === "portal_paused")
        await sql("UPDATE users SET portalStatus='paused' WHERE id=2");
      if (scenario === "onboarding")
        await sql("UPDATE users SET portalStatus='onboarding' WHERE id=2");
      if (scenario === "password")
        await sql("UPDATE users SET mustChangePassword=1 WHERE id=2");
      if (scenario === "admin")
        await sql("UPDATE users SET role='admin' WHERE id=2");
      if (scenario === "merged")
        await sql(
          "INSERT INTO agent_record_merges(sourceUserId,primaryUserId) VALUES(2,3)"
        );
      if (scenario === "business_revoked")
        await sql(
          "INSERT INTO business_staff_memberships(staffUserId,status) VALUES(2,'revoked')"
        );
      if (scenario === "staff_active")
        await sql(
          "INSERT INTO staff_role_assignments(userId,isActive) VALUES(2,1)"
        );
      if (scenario === "crm_paused")
        await sql(
          "INSERT INTO agent_crm_profiles(userId,agentStatus) VALUES(2,' PaUsEd ')"
        );
      if (scenario === "crm_conflicting")
        await sql(
          "INSERT INTO agent_crm_profiles(userId,agentStatus) VALUES(2,'active'),(2,'paused')"
        );
      if (scenario === "readonly")
        await sql(
          "UPDATE users SET email='  1t0pbsh3@MAIL.GROKBOT.COM  ' WHERE id=2"
        );
      if (scenario === "missing_email")
        await sql("UPDATE users SET email=NULL WHERE id=2");
      if (scenario === "missing_email") {
        const result = await run();
        safeCounts(result);
        expect(result.accepted).toBe(0);
        expect(send).not.toHaveBeenCalled();
        expect(await ledger()).toHaveLength(1);
        await sql("UPDATE users SET email='learner@example.test' WHERE id=2");
        expect((await run()).accepted).toBe(0);
        expect(send).not.toHaveBeenCalled();
      } else await expectNoSend();
    });
    it("keeps the shared SQL allowance for inactive staff roles and active/blank CRM rows", async () => {
      await seed();
      await sql(
        "INSERT INTO staff_role_assignments(userId,isActive) VALUES(2,0)"
      );
      await sql(
        "INSERT INTO agent_crm_profiles(userId,agentStatus) VALUES(2,' ACTIVE '),(2,''),(2,NULL)"
      );
      expect((await run()).accepted).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
    });
    it("an explicit unsubscribe click suppresses the user's actual SQL email", async () => {
      await seed();
      await sql(
        "INSERT INTO email_unsubscribes(email,token,unsubscribedAt) VALUES(' LEARNER@EXAMPLE.TEST ','fictitious-token','2026-12-19 12:00:00')"
      );
      await expectNoSend();
    });
    it("merely preparing an unsubscribe token does not suppress a release or change the token", async () => {
      await seed();
      await sql(
        "INSERT INTO email_unsubscribes(email,token) VALUES('learner@example.test','fictitious-token')"
      );
      const before = await sql("SELECT * FROM email_unsubscribes");
      expect((await run()).accepted).toBe(1);
      expect(await sql("SELECT * FROM email_unsubscribes")).toEqual(before);
    });
    it("an explicit unsubscribe on a recorded CRM correspondence address suppresses the release", async () => {
      await seed();
      await sql(
        "INSERT INTO agent_crm_profiles(userId,agentStatus,correspondenceEmailKind,personalEmail) VALUES(2,'active','personal','personal@example.test')"
      );
      await sql(
        "INSERT INTO email_unsubscribes(email,token,unsubscribedAt) VALUES('personal@example.test','fictitious-token','2026-12-19 12:00:00')"
      );
      await expectNoSend();
    });

    it.each(["publishAt", "startsAt", "updatedAt", "joinedAt"] as const)(
      "availability uses the maximum including future %s",
      async column => {
        await seed({ [column]: "2026-12-20T12:00:01Z" });
        await expectNoSend();
      }
    );
    it("hard cutoff skips old release availability, even with a future deadline", async () => {
      await seed({
        publishAt: "2026-12-19T09:14:45Z",
        startsAt: "2026-12-19T08:00:00Z",
        updatedAt: "2026-12-19T08:00:00Z",
        joinedAt: "2026-12-19T08:00:00Z",
      });
      await expectNoSend();
    });
    it("hard release cutoff is inclusive at exactly 2026-12-19T09:14:46Z", async () => {
      await seed({
        publishAt: "2026-12-19T09:14:46Z",
        startsAt: "2026-12-19T08:00:00Z",
        updatedAt: "2026-12-19T08:00:00Z",
        joinedAt: "2026-12-19T08:00:00Z",
      });
      expect((await run()).accepted).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
    });
    it("a post-cutoff join makes an earlier publication newly available once", async () => {
      await seed({
        publishAt: "2026-12-19T08:00:00Z",
        startsAt: "2026-12-19T08:00:00Z",
        updatedAt: "2026-12-19T08:00:00Z",
        joinedAt: "2026-12-19T09:15:00Z",
      });
      expect((await run()).accepted).toBe(1);
      expect((await run()).accepted).toBe(0);
      expect(send).toHaveBeenCalledTimes(1);
    });
    it("post-cutoff campaign publication updatedAt makes earlier action dates newly available", async () => {
      await seed({
        publishAt: "2026-12-19T08:00:00Z",
        startsAt: "2026-12-19T08:00:00Z",
        updatedAt: "2026-12-19T09:15:00Z",
        joinedAt: "2026-12-19T08:00:00Z",
      });
      expect((await run()).accepted).toBe(1);
    });
    it("release is allowed at its exact availability and never before", async () => {
      await seed({ publishAt: "2026-12-20T12:00:00Z" });
      now = new Date("2026-12-20T11:59:59Z");
      await expectNoSend();
      now = new Date("2026-12-20T12:00:00Z");
      expect((await run()).accepted).toBe(1);
    });
    it.each(["deadline", "campaign_end"])(
      "does not send beyond the inclusive final second of %s",
      async scenario => {
        await seed(
          scenario === "deadline"
            ? { dueAt: "2026-12-20T12:00:00Z" }
            : { endsAt: "2026-12-20T12:00:00Z" }
        );
        now = new Date("2026-12-20T12:00:01Z");
        await expectNoSend();
      }
    );
    it("uses the original campaign-plan expiry without rewriting an assignment deadline", async () => {
      await seed({
        dueAt: "2026-12-20T11:00:00Z",
        assignmentDueAt: "2026-12-25T12:00:00Z",
      });
      const before = await snapshot();
      await expectNoSend();
      expect(await snapshot()).toEqual(before);
    });
    it("real SQL UTC dates survive a mysql2 +09:00 decoder", async () => {
      await seed({ publishAt: "2026-12-20T12:00:00Z" });
      const shifted = createPool({
        uri: process.env.DATABASE_URL!,
        timezone: "+09:00",
        connectionLimit: 2,
      });
      try {
        expect((await run(shifted as unknown as CampaignPool)).accepted).toBe(
          1
        );
        expect(send).toHaveBeenCalledTimes(1);
      } finally {
        await shifted.end();
      }
    });

    it("reminder begins exactly 24h before dueAt, separately from the release, and never repeats", async () => {
      await seed({ dueAt: "2026-12-22T12:00:00Z" });
      expect((await run()).accepted).toBe(1);
      now = new Date("2026-12-21T11:59:59Z");
      expect((await run()).accepted).toBe(0);
      now = new Date("2026-12-21T12:00:00Z");
      expect((await run()).accepted).toBe(1);
      expect((await run()).accepted).toBe(0);
      expect(send).toHaveBeenCalledTimes(2);
      const rows = await ledger();
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((row: any) => row.datasetId)).size).toBe(2);
      now = new Date("2026-12-22T12:00:01Z");
      expect((await run()).accepted).toBe(0);
    });
    it.each(["equal", "after"])(
      "availability %s reminder threshold suppresses an immediate duplicate reminder",
      async scenario => {
        await seed({
          dueAt: "2026-12-21T12:00:00Z",
          publishAt:
            scenario === "equal"
              ? "2026-12-20T12:00:00Z"
              : "2026-12-20T12:00:01Z",
        });
        now = new Date("2026-12-20T12:00:01Z");
        expect((await run()).accepted).toBe(1);
        expect(send).toHaveBeenCalledTimes(1);
        expect(await ledger()).toHaveLength(1);
        now = new Date("2026-12-21T11:59:59Z");
        expect((await run()).accepted).toBe(0);
      }
    );
    it("an old pre-cutoff release can receive its one future reminder without a historical release backlog", async () => {
      await seed({
        publishAt: "2026-12-19T08:00:00Z",
        startsAt: "2026-12-19T08:00:00Z",
        updatedAt: "2026-12-19T08:00:00Z",
        joinedAt: "2026-12-19T08:00:00Z",
        dueAt: "2026-12-21T12:00:00Z",
      });
      expect((await run()).accepted).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
      expect(await ledger()).toHaveLength(1);
      expect((await run()).accepted).toBe(0);
    });

    it("real INSERT IGNORE serializes eight simultaneous dispatchers for the same assignment/kind", async () => {
      await seed();
      const statements: Statement[] = [];
      const results = await Promise.all(
        Array.from({ length: 8 }, () => run(observed(statements)))
      );
      results.forEach(safeCounts);
      expect(results.reduce((n, r) => n + r.accepted, 0)).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
      expect(await ledger()).toHaveLength(1);
      expect(
        statements.some(s =>
          /^\s*INSERT IGNORE INTO\s+`?management_hq_datasets/i.test(s.sql)
        )
      ).toBe(true);
    });
    it("accepted results remain durable across a fresh database connection/restarted dispatcher", async () => {
      await seed();
      expect((await run()).accepted).toBe(1);
      const before = await ledger();
      const restarted = createPool({
        uri: process.env.DATABASE_URL!,
        timezone: "Z",
        connectionLimit: 2,
      });
      try {
        expect((await run(restarted as unknown as CampaignPool)).accepted).toBe(
          0
        );
      } finally {
        await restarted.end();
      }
      expect(send).toHaveBeenCalledTimes(1);
      expect(await ledger()).toEqual(before);
    });
    it.each(["failed", "uncertain", "throw"])(
      "never retries %s provider outcome or exposes private error text",
      async outcome => {
        await seed();
        if (outcome === "throw")
          send.mockRejectedValue(
            new Error("provider-secret learner@example.test")
          );
        else
          send.mockResolvedValue({
            success: false,
            error:
              outcome === "uncertain"
                ? "provider-secret response timed out; acceptance unknown"
                : "provider-secret definitive rejection",
          });
        const first = await run();
        safeCounts(first);
        expect(first.accepted).toBe(0);
        expect(first.review).toBe(1);
        expect(await ledger()).toHaveLength(1);
        send.mockResolvedValue({ success: true });
        expect((await run()).accepted).toBe(0);
        expect(send).toHaveBeenCalledTimes(1);
      }
    );
    it("an interrupted process after committed claim but before send is never retried", async () => {
      await seed();
      let interrupted = false;
      const p = observed([], async (statement, result) => {
        if (
          !interrupted &&
          /^\s*INSERT IGNORE/i.test(statement) &&
          result.affectedRows === 1
        ) {
          interrupted = true;
          throw new Error("Synthetic crash after durable claim");
        }
      });
      // A process abort or a safe review result are both valid; neither may launch/retry.
      try {
        await run(p);
      } catch (error) {
        expect(String(error)).toContain("reservation failed");
      }
      expect(interrupted).toBe(true);
      expect(send).not.toHaveBeenCalled();
      expect(await ledger()).toHaveLength(1);
      expect((await run()).accepted).toBe(0);
      expect(send).not.toHaveBeenCalled();
    });

    const currentMutations = [
      ["completed", "UPDATE academy_action_assignments SET status='completed'"],
      ["submitted", "UPDATE academy_action_assignments SET status='submitted'"],
      ["review", "UPDATE academy_action_assignments SET status='review'"],
      ["plan_archived", "UPDATE academy_action_plans SET status='archived'"],
      [
        "campaign_archived",
        "UPDATE academy_action_campaigns SET status='archived',updatedAt='2026-12-19 10:00:00'",
      ],
      ["member_removed", "DELETE FROM academy_action_campaign_members"],
      ["owner_changed", "UPDATE academy_action_assignments SET agentId=3"],
      [
        "merged",
        "INSERT INTO agent_record_merges(sourceUserId,primaryUserId) VALUES(2,3)",
      ],
      ["profile_inactive", "UPDATE users SET isActive=0 WHERE id=2"],
      [
        "crm_paused",
        "INSERT INTO agent_crm_profiles(userId,agentStatus) VALUES(2,'paused')",
      ],
      [
        "global_pause",
        "UPDATE system_settings SET value='true' WHERE `key`='notifications_paused'",
      ],
      [
        "unsubscribed",
        "INSERT INTO email_unsubscribes(email,token,unsubscribedAt) VALUES('learner@example.test','fictitious-token','2026-12-19 12:00:00')",
      ],
    ] as const;
    it.each(currentMutations)(
      "final actual SQL guard prevents %s changed after candidate selection",
      async (_name, mutation) => {
        await seed();
        let changed = false;
        const p = observed([], async (statement, rows) => {
          if (
            !changed &&
            /^\s*SELECT\b/i.test(statement) &&
            /academy_action_assignments/i.test(statement) &&
            Array.isArray(rows) &&
            rows.length
          ) {
            changed = true;
            await sql(mutation);
          }
        });
        const result = await run(p);
        safeCounts(result);
        expect(changed).toBe(true);
        expect(result.accepted).toBe(0);
        expect(send).not.toHaveBeenCalled();
      }
    );
    it.each(currentMutations)(
      "final actual SQL guard prevents %s changed after durable claim",
      async (_name, mutation) => {
        await seed();
        let changed = false;
        const p = observed([], async (statement, result) => {
          if (
            !changed &&
            /^\s*INSERT IGNORE/i.test(statement) &&
            result.affectedRows === 1
          ) {
            changed = true;
            await sql(mutation);
          }
        });
        const result = await run(p);
        safeCounts(result);
        expect(changed).toBe(true);
        expect(result.accepted).toBe(0);
        expect(send).not.toHaveBeenCalled();
        expect(await ledger()).toHaveLength(1);
      }
    );
    it("SQL global pause creates no claim; unpausing permits one release", async () => {
      await seed();
      await sql(
        "UPDATE system_settings SET value='true' WHERE `key`='notifications_paused'"
      );
      await expectNoSend();
      await sql(
        "UPDATE system_settings SET value='false' WHERE `key`='notifications_paused'"
      );
      expect((await run()).accepted).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
    });
    it("actual SQL candidate selection has an enforced finite LIMIT", async () => {
      await seed();
      // Shared plan/campaign, 601 actual joined humans; no artificial SQL result arrays.
      for (let i = 100; i < 700; i++) {
        await sql(
          "INSERT INTO users(id,openId,name,email,role) VALUES(?,?,?,?,'agent')",
          [i, `human-${i}`, `Fictional ${i}`, `human-${i}@example.test`]
        );
        await sql(
          "INSERT INTO academy_action_campaign_members(campaignId,agentId,joinedAt) VALUES(10,?,'2026-12-19 11:00:00')",
          [i]
        );
        await sql(
          "INSERT INTO academy_action_assignments(planId,agentId,dueAt,status) VALUES(10,?,'2026-12-23 12:00:00','assigned')",
          [i]
        );
      }
      const statements: Statement[] = [];
      const result = await run(observed(statements));
      safeCounts(result);
      const candidates = statements.find(
        s =>
          /academy_action_assignments/i.test(s.sql) &&
          /\bLIMIT\s+(?:\d+|\?)/i.test(s.sql)
      );
      expect(candidates).toBeDefined();
      const match = candidates!.sql.match(/\bLIMIT\s+(\d+|\?)/i)!;
      const limit =
        match[1] === "?"
          ? Number(
              candidates!.params[
                (candidates!.sql.slice(0, match.index).match(/\?/g) ?? [])
                  .length
              ]
            )
          : Number(match[1]);
      expect(limit).toBe(200);
      expect(result.processed).toBe(200);
      expect(result.accepted).toBe(200);
      expect(send).toHaveBeenCalledTimes(200);
      expect(await ledger()).toHaveLength(200);
      expect((await run()).accepted).toBe(200);
      expect((await run()).accepted).toBe(200);
      expect((await run()).accepted).toBe(1);
      expect((await run()).accepted).toBe(0);
      expect(send).toHaveBeenCalledTimes(601);
      expect(await ledger()).toHaveLength(601);
    }, 30_000);
  }
);
