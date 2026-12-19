import { readFileSync } from "node:fs";
import { createPool, type Pool } from "mysql2/promise";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { User } from "../drizzle/schema";
import type { CampaignSql } from "./academy-campaigns";

const boundaries = vi.hoisted(() => ({
  poolCreations: 0,
  globalDbCalls: 0,
  providerCalls: 0,
  readerImports: 0,
}));

// Importing a reader must never initialize the application database or providers.
// Even an enabled native test may use ONLY its explicitly injected fixture pool.
vi.mock("./db", () => {
  const forbidden = () => {
    boundaries.globalDbCalls++;
    throw new Error(
      "Global/shared DB access forbidden in submission-reader tests"
    );
  };
  return { getDb: forbidden, getRawDbPool: forbidden };
});
vi.mock("./email", () => {
  const forbidden = () => {
    boundaries.providerCalls++;
    throw new Error("External email forbidden in submission-reader tests");
  };
  return { sendDirectEmail: forbidden, sendSupportEmail: forbidden };
});
vi.mock("./storage", () => ({
  storagePut: () => {
    boundaries.providerCalls++;
    throw new Error("External storage forbidden in submission-reader tests");
  },
}));
vi.mock("mysql2/promise", async importOriginal => {
  const original = await importOriginal<typeof import("mysql2/promise")>();
  return {
    ...original,
    createPool: (...args: Parameters<typeof original.createPool>) => {
      boundaries.poolCreations++;
      if (process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1") {
        throw new Error("Native SQL requires the isolated runner");
      }
      return original.createPool(...args);
    },
  };
});

const enabled = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1";
// Do not resolve/import the not-yet-integrated module when this suite is skipped.
const readerModule = "./academy-action-submissions";
type Reader =
  typeof import("./academy-action-submissions").getAcademyActionSubmissions;
type Input = {
  query: string;
  campaignId?: number;
  status: "all" | "submitted" | "review" | "completed" | "needs_revision";
  cursor: { submittedAt: string; id: number } | null;
  limit: number;
};
type Snapshot = Record<string, unknown>;
type Statement = { sql: string; params: any[] };
const defaults: Input = {
  query: "",
  status: "all",
  cursor: null,
  limit: 25,
};
const admin = {
  id: 1,
  openId: "admin-1",
  name: "Fictional Admin",
  email: "admin@example.test",
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
} as User;
const instant = "2026-12-19T10:00:00.000Z";
const completedInstant = "2026-12-19T11:00:00.000Z";
const dateSql = (value: string) =>
  new Date(value).toISOString().slice(0, 19).replace("T", " ");
const tables = [
  "academy_action_campaign_items",
  "academy_action_campaigns",
  "academy_action_assignments",
  "academy_action_plans",
  "users",
] as const;
type Table = (typeof tables)[number];

// Exact relevant action schema, not permissive fake statuses or a new migration.
// Only the identity fields required by full-admin authentication are needed on users.
const ancillary = [
  `CREATE TABLE users (
    id INT PRIMARY KEY, openId VARCHAR(64), name TEXT, email VARCHAR(320),
    role VARCHAR(30), isActive TINYINT DEFAULT 1,
    portalStatus VARCHAR(30) DEFAULT 'active', mustChangePassword TINYINT DEFAULT 0
  )`,
  `CREATE TABLE academy_action_plans (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    title VARCHAR(255) NOT NULL, instructions TEXT NOT NULL,
    actionType ENUM('onboarding','weekly','ad_hoc') NOT NULL,
    audience ENUM('agent_accelerator','selected_agents','all_agents') NOT NULL,
    assignmentTrigger ENUM('immediate','on_accelerator_entry') NOT NULL DEFAULT 'immediate',
    status ENUM('draft','scheduled','published','archived') NOT NULL DEFAULT 'draft',
    publishAt TIMESTAMP NULL, dueAt TIMESTAMP NULL, courseId INT NULL, courseWeek INT NULL,
    requiresNote TINYINT NOT NULL DEFAULT 1, requiresUrl TINYINT NOT NULL DEFAULT 0,
    requiresUpload TINYINT NOT NULL DEFAULT 0, staffReviewRequired TINYINT NOT NULL DEFAULT 0,
    momentumAwardMode ENUM('off','self_declared_completion','reviewed_completion') NOT NULL DEFAULT 'off',
    momentumPoints INT NOT NULL DEFAULT 0, createdById INT NOT NULL, updatedById INT NOT NULL,
    publishedById INT NULL, publishedAt TIMESTAMP NULL,
    createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    KEY academy_action_plans_status_publish_idx(status,publishAt),
    KEY academy_action_plans_audience_trigger_idx(audience,assignmentTrigger),
    KEY academy_action_plans_course_week_idx(courseId,courseWeek,status)
  )`,
  `CREATE TABLE academy_action_assignments (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, planId INT NOT NULL, agentId INT NOT NULL,
    dueAt TIMESTAMP NULL,
    status ENUM('assigned','submitted','review','completed','needs_revision') NOT NULL DEFAULT 'assigned',
    completionNote TEXT, evidenceUrl TEXT, evidenceFileUrl TEXT,
    evidenceFileKey VARCHAR(600), evidenceFileName VARCHAR(255), submittedAt TIMESTAMP NULL,
    reviewedAt TIMESTAMP NULL, reviewedById INT NULL, reviewerFeedback TEXT, completedAt TIMESTAMP NULL,
    createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY academy_action_assignment_plan_agent_unique(planId,agentId),
    KEY academy_action_assignments_agent_status_idx(agentId,status),
    KEY academy_action_assignments_plan_status_idx(planId,status),
    KEY academy_action_assignments_due_status_idx(dueAt,status),
    KEY academy_action_assignments_review_submitted_idx(status,submittedAt,id)
  )`,
];
const campaignDdl = readFileSync(
  new URL("../drizzle/academy-campaigns-20261218.sql", import.meta.url),
  "utf8"
)
  .replace(/^--.*$/gm, "")
  .split(";")
  .map(statement => statement.trim())
  .filter(statement =>
    /^CREATE TABLE `academy_action_campaign(?:s|_items)`\s*\(/.test(statement)
  );

// This test must run without the module, SQL metadata, URL, or a backend process.
describe.skipIf(enabled)("submission-reader offline safety", () => {
  it("skips native imports, connections, global DB and providers without runner activation", () => {
    expect(enabled).toBe(false);
    expect(boundaries).toEqual({
      poolCreations: 0,
      globalDbCalls: 0,
      providerCalls: 0,
      readerImports: 0,
    });
  });
});

describe.skipIf(!enabled)(
  "action submissions: real SQL in an empty isolated loopback schema",
  () => {
    let pool: Pool;
    let read: Reader;
    let ownsFixture = false;
    const createdTables = new Set<Table>();
    const physicalTables = new Map<Table, string>();
    const fixtureDb: CampaignSql = {
      async execute(statement, params = []) {
        const connection = await pool.getConnection();
        try {
          // mysql2's decoding timezone does not set the SQL session timezone.
          // Every fixture connection must store/read TIMESTAMP values in UTC.
          await connection.query("SET time_zone = '+00:00'");
          // RENAME TABLE invalidates TiDB's cached prepared statements. Prepare
          // afresh so missing-table cases receive the original real 1146, not
          // a stale statement's schema-change error. Keep native execute/binds.
          connection.unprepare(statement);
          return await connection.execute(statement, params);
        } finally {
          connection.release();
        }
      },
    };
    const sql = async (statement: string, params: any[] = []) =>
      (await fixtureDb.execute(statement, params))[0] as any;
    const assertFixture = () => {
      if (!ownsFixture || process.env.MANUS_WEBDEV_TEST_ACTIVE !== "1") {
        throw new Error(
          "Cleanup/DDL outside the authorized test schema forbidden"
        );
      }
    };
    const snapshot = async (): Promise<Snapshot> => {
      assertFixture();
      return Object.fromEntries(
        await Promise.all(
          [...createdTables].map(async table => [
            table,
            await sql(
              `SELECT * FROM \`${physicalTables.get(table) ?? table}\` ORDER BY id`
            ),
          ])
        )
      );
    };
    const noPeripheralAccess = () => {
      expect(boundaries.poolCreations).toBe(1);
      expect(boundaries.globalDbCalls).toBe(0);
      expect(boundaries.providerCalls).toBe(0);
    };
    // This applies to every successful and failing read, including fallback reads.
    const run = async (
      input: Partial<Input> = {},
      actor: User = admin,
      db: CampaignSql = fixtureDb,
      expectedAfter?: () => Snapshot | undefined
    ) => {
      const before = await snapshot();
      try {
        return await read(db, actor, { ...defaults, ...input });
      } finally {
        expect(await snapshot()).toEqual(expectedAfter?.() ?? before);
        noPeripheralAccess();
      }
    };
    const observed = (
      statements: Statement[],
      after?: (statement: string) => Promise<void>
    ): CampaignSql => ({
      async execute(statement, params = []) {
        statements.push({ sql: statement, params });
        const result = await fixtureDb.execute(statement, params);
        if (after) await after(statement);
        return result;
      },
    });
    const ids = (result: Awaited<ReturnType<Reader>>) =>
      result.items.map(item => item.assignment.id);
    const clear = async () => {
      assertFixture();
      for (const table of tables) {
        if (createdTables.has(table)) {
          await sql(`DELETE FROM \`${physicalTables.get(table) ?? table}\``);
        }
      }
    };

    beforeAll(async () => {
      if (!process.env.MANUS_WEBDEV_TEST_META || !process.env.DATABASE_URL) {
        throw new Error("Missing isolated runner authority");
      }
      // DATABASE_URL alone is never permission to run destructive fixture SQL.
      const metadata: unknown = JSON.parse(
        readFileSync(process.env.MANUS_WEBDEV_TEST_META, "utf8")
      );
      if (
        !metadata ||
        typeof metadata !== "object" ||
        Array.isArray(metadata)
      ) {
        throw new Error("Invalid isolated runner metadata");
      }
      const uri = new URL(process.env.DATABASE_URL);
      if (
        uri.protocol !== "mysql:" ||
        !["127.0.0.1", "localhost"].includes(uri.hostname) ||
        !/^\/[^/]+$/.test(uri.pathname) ||
        uri.searchParams.has("socketPath")
      ) {
        throw new Error("Only a named isolated loopback database is permitted");
      }
      pool = createPool({
        uri: uri.toString(),
        timezone: "Z",
        connectionLimit: 4,
      });
      expect(await sql("SHOW TABLES")).toHaveLength(0);
      ownsFixture = true;
      expect(campaignDdl).toHaveLength(2);
      for (const statement of [...ancillary, ...campaignDdl]) {
        await sql(statement);
        const name = statement.match(/^CREATE TABLE\s+`?([a-z_]+)`?/i)?.[1];
        if (!name || !tables.includes(name as Table)) {
          throw new Error("Unexpected fixture table");
        }
        createdTables.add(name as Table);
      }
      boundaries.readerImports++;
      ({ getAcademyActionSubmissions: read } = await import(
        /* @vite-ignore */ readerModule
      ));
      expect(read).toBeTypeOf("function");
    }, 30_000);

    beforeEach(async () => {
      await clear();
      await sql(`INSERT INTO users(id,openId,name,email,role,isActive,portalStatus,mustChangePassword) VALUES
        (1,'admin-1','Fictional Admin','admin@example.test','super_admin',1,'active',0),
        (2,'agent-2','Fictional Learner','learner@example.test','agent',1,'active',0),
        (3,'agent-3','Fictional Other','other@example.test','agent',1,'active',0)`);
    });
    afterEach(async () => {
      if (ownsFixture) {
        noPeripheralAccess();
        await clear();
      }
    });
    afterAll(async () => {
      try {
        if (ownsFixture) {
          assertFixture();
          for (const [logical, physical] of physicalTables) {
            await sql(`RENAME TABLE \`${physical}\` TO \`${logical}\``);
          }
          physicalTables.clear();
          await clear();
          for (const table of tables) {
            if (createdTables.has(table)) await sql(`DROP TABLE \`${table}\``);
          }
          expect(await sql("SHOW TABLES")).toHaveLength(0);
        }
      } finally {
        ownsFixture = false;
        if (pool) await pool.end();
      }
    }, 30_000);

    async function campaign(
      id = 20,
      title = "Fictional December Campaign",
      status: "draft" | "published" | "archived" = "published"
    ) {
      await sql(
        `INSERT INTO academy_action_campaigns(id,title,description,startsAt,endsAt,status,createdById,updatedById)
         VALUES(?,?,'PRIVATE campaign description','2026-12-01 00:00:00','2026-12-31 23:59:59',?,1,1)`,
        [id, title, status]
      );
      return id;
    }
    async function seed(
      options: {
        id?: number;
        agentId?: number;
        title?: string;
        planStatus?: "draft" | "scheduled" | "published" | "archived";
        status?:
          | "assigned"
          | "submitted"
          | "review"
          | "completed"
          | "needs_revision";
        submittedAt?: string | null;
        completedAt?: string | null;
        campaignId?: number;
        reviewRequired?: boolean;
        nullEvidence?: boolean;
      } = {}
    ) {
      const id = options.id ?? 10;
      const status = options.status ?? "submitted";
      const submittedAt =
        options.submittedAt === undefined ? instant : options.submittedAt;
      const completedAt =
        options.completedAt === undefined
          ? status === "completed"
            ? completedInstant
            : null
          : options.completedAt;
      await sql(
        `INSERT INTO academy_action_plans(id,title,instructions,actionType,audience,status,
          staffReviewRequired,momentumAwardMode,momentumPoints,createdById,updatedById)
         VALUES(?,?,'PRIVATE action instructions','ad_hoc','selected_agents',?,?,
          'self_declared_completion',37,1,1)`,
        [
          id,
          options.title ?? `Fictional Action ${id}`,
          options.planStatus ?? "published",
          options.reviewRequired ? 1 : 0,
        ]
      );
      await sql(
        `INSERT INTO academy_action_assignments(id,planId,agentId,status,submittedAt,completedAt,
          completionNote,evidenceUrl,evidenceFileUrl,evidenceFileKey,evidenceFileName,reviewerFeedback)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          id,
          id,
          options.agentId ?? 2,
          status,
          submittedAt === null ? null : dateSql(submittedAt),
          completedAt === null ? null : dateSql(completedAt),
          options.nullEvidence ? null : `PRIVATE completion note ${id}`,
          options.nullEvidence ? null : `https://example.test/evidence/${id}`,
          options.nullEvidence ? null : `https://example.test/files/${id}`,
          options.nullEvidence ? null : `PRIVATE storage key ${id}`,
          options.nullEvidence ? null : `evidence-${id}.pdf`,
          options.nullEvidence ? null : `PRIVATE reviewer feedback ${id}`,
        ]
      );
      if (options.campaignId !== undefined) {
        await sql(
          "INSERT INTO academy_action_campaign_items(id,campaignId,actionCode,planId) VALUES(?,?,?,?)",
          [id, options.campaignId, `A${id}`, id]
        );
      }
      return id;
    }
    async function withMissingTable<T>(
      table: Table,
      operation: () => Promise<T>
    ): Promise<T> {
      assertFixture();
      const backup = `submission_fixture_hidden_${table}`;
      await sql(`RENAME TABLE \`${table}\` TO \`${backup}\``);
      physicalTables.set(table, backup);
      try {
        return await operation();
      } finally {
        await sql(`RENAME TABLE \`${backup}\` TO \`${table}\``);
        physicalTables.delete(table);
      }
    }

    it("creates only the five exact reader fixture tables, without membership, points, auth or notification tables", async () => {
      expect(
        (await sql("SHOW TABLES"))
          .map((row: any) => Object.values(row)[0])
          .sort()
      ).toEqual([...tables].sort());
      expect(
        await sql(
          "SELECT role,isActive,portalStatus,mustChangePassword,email FROM users WHERE id=1"
        )
      ).toEqual([
        {
          role: "super_admin",
          isActive: 1,
          portalStatus: "active",
          mustChangePassword: 0,
          email: "admin@example.test",
        },
      ]);
    });
    it("returns an empty page and no cursor when no assignment has been submitted", async () => {
      await seed({ status: "assigned", submittedAt: null });
      expect(await run()).toEqual({ items: [], nextCursor: null });
    });
    it("returns the exact evidence projection, standalone null campaign, and no internal storage key or identity fields", async () => {
      await seed({ status: "review", reviewRequired: true });
      expect(await run()).toEqual({
        items: [
          {
            assignment: {
              id: 10,
              status: "review",
              submittedAt: instant,
              completedAt: null,
              completionNote: "PRIVATE completion note 10",
              evidenceUrl: "https://example.test/evidence/10",
              evidenceFileUrl: "https://example.test/files/10",
              evidenceFileName: "evidence-10.pdf",
              reviewerFeedback: "PRIVATE reviewer feedback 10",
            },
            plan: {
              id: 10,
              title: "Fictional Action 10",
              instructions: "PRIVATE action instructions",
              status: "published",
            },
            agent: { id: 2, name: "Fictional Learner" },
            campaign: null,
          },
        ],
        nextCursor: null,
      });
    });
    it("preserves null optional evidence and feedback instead of inventing values", async () => {
      await seed({ nullEvidence: true });
      expect((await run()).items[0].assignment).toEqual({
        id: 10,
        status: "submitted",
        submittedAt: instant,
        completedAt: null,
        completionNote: null,
        evidenceUrl: null,
        evidenceFileUrl: null,
        evidenceFileName: null,
        reviewerFeedback: null,
      });
    });
    it("includes every timestamped submitted state, automatic completion and archived campaign/plan history, but never timestamp-less work", async () => {
      await campaign(20, "Archived Campaign", "archived");
      const eligible = [
        "submitted",
        "review",
        "completed",
        "needs_revision",
      ] as const;
      for (const [index, status] of eligible.entries()) {
        await seed({
          id: 10 + index,
          status,
          campaignId: 20,
          planStatus: index === 2 ? "archived" : "published",
          reviewRequired: status === "review",
        });
        await seed({ id: 30 + index, status, submittedAt: null });
      }
      await seed({ id: 50, status: "assigned", submittedAt: null });
      await seed({ id: 51, status: "assigned", submittedAt: instant });
      const result = await run();
      expect(ids(result)).toEqual([51, 13, 12, 11, 10]);
      expect(result.items.map(item => item.assignment.status).sort()).toEqual(
        ["assigned", ...eligible].sort()
      );
      expect(
        result.items.find(item => item.assignment.id === 12)
      ).toMatchObject({
        assignment: { status: "completed", completedAt: completedInstant },
        plan: { status: "archived" },
        campaign: { id: 20, status: "archived" },
      });
      expect(result.nextCursor).toBeNull();
    });
    it.each(["submitted", "review", "completed", "needs_revision"] as const)(
      "filters exactly %s while retaining historical submissions",
      async status => {
        await campaign(20, "Archived Campaign", "archived");
        for (const [index, state] of (
          ["submitted", "review", "completed", "needs_revision"] as const
        ).entries()) {
          await seed({
            id: 10 + index,
            status: state,
            planStatus: "archived",
            campaignId: 20,
          });
        }
        await seed({ id: 30, status: "assigned", submittedAt: instant });
        const result = await run({ status });
        expect(result.items).toHaveLength(1);
        expect(result.items[0].assignment.status).toBe(status);
        expect(result.items[0].plan.status).toBe("archived");
      }
    );
    it("joins published and archived campaigns without hiding standalone evidence", async () => {
      await campaign();
      await campaign(21, "Historical Campaign", "archived");
      await seed({ id: 10, campaignId: 20 });
      await seed({ id: 11, campaignId: 21, planStatus: "archived" });
      await seed({ id: 12 });
      const result = await run();
      expect(result.items.map(item => item.campaign)).toEqual([
        null,
        { id: 21, title: "Historical Campaign", status: "archived" },
        { id: 20, title: "Fictional December Campaign", status: "published" },
      ]);
    });
    it("filters campaign IDs without including another campaign or standalone action", async () => {
      await campaign();
      await campaign(21, "Other Campaign");
      await seed({ id: 10, campaignId: 20 });
      await seed({ id: 11, campaignId: 21 });
      await seed({ id: 12 });
      expect(ids(await run({ campaignId: 20 }))).toEqual([10]);
      expect(ids(await run({ campaignId: 21 }))).toEqual([11]);
    });
    it("searches the agent name and combines name, campaign, and assignment status filters", async () => {
      await campaign();
      await campaign(21, "Other Campaign");
      await sql("UPDATE users SET name='Distinctive Learner' WHERE id=2");
      await seed({ id: 10, campaignId: 20, status: "review" });
      await seed({ id: 11, campaignId: 20, status: "submitted" });
      await seed({ id: 12, campaignId: 21, status: "review" });
      await seed({ id: 13, campaignId: 20, status: "review", agentId: 3 });
      await seed({ id: 14, status: "review" });
      expect(ids(await run({ query: "Distinctive" }))).toEqual([
        14, 12, 11, 10,
      ]);
      expect(
        ids(
          await run({ query: "Distinctive", campaignId: 20, status: "review" })
        )
      ).toEqual([10]);
      expect(await run({ query: "No such fictional learner" })).toEqual({
        items: [],
        nextCursor: null,
      });
    });
    it("searches action titles without including an unrelated agent's action", async () => {
      await seed({ id: 10, title: "Distinctive Action Title" });
      await seed({ id: 11, agentId: 3, title: "Different Action" });
      expect(ids(await run({ query: "Distinctive Action" }))).toEqual([10]);
    });
    it.each([
      ["%", "Percent% Learner", "PercentX Learner"],
      ["_", "Under_score Learner", "UnderXscore Learner"],
      ["50%_done", "Literal 50%_done Learner", "Literal 50XXdone Learner"],
    ])(
      "treats query %s as escaped literal text, not LIKE wildcard syntax",
      async (query, literal, decoy) => {
        await sql("UPDATE users SET name=? WHERE id=2", [literal]);
        await sql("UPDATE users SET name=? WHERE id=3", [decoy]);
        await seed({ id: 10 });
        await seed({ id: 11, agentId: 3 });
        expect(ids(await run({ query }))).toEqual([10]);
      }
    );
    it("binds SQL-like query text as data and cannot widen the result", async () => {
      await seed();
      expect(await run({ query: "' OR 1=1 --" })).toEqual({
        items: [],
        nextCursor: null,
      });
    });
    it("reads current admin SQL identity both before and after fetching evidence and performs no reader writes", async () => {
      await seed();
      const statements: Statement[] = [];
      expect(ids(await run({}, admin, observed(statements)))).toEqual([10]);
      const contentIndex = statements.findIndex(statement =>
        /\bacademy_action_assignments\b/i.test(statement.sql)
      );
      expect(contentIndex).toBeGreaterThan(0);
      const currentActorReads = statements
        .map((statement, index) => ({ ...statement, index }))
        .filter(
          statement =>
            /\bFROM\s+`?users`?\b/i.test(statement.sql) &&
            !/\bacademy_action_assignments\b/i.test(statement.sql) &&
            statement.params.includes(1)
        );
      expect(
        currentActorReads.some(statement => statement.index < contentIndex)
      ).toBe(true);
      expect(
        currentActorReads.some(statement => statement.index > contentIndex)
      ).toBe(true);
      expect(
        statements.every(statement =>
          /^\s*(SELECT|WITH)\b/i.test(statement.sql)
        )
      ).toBe(true);
    });
    it.each([
      ["synthetic negative ID", { id: -1 }],
      ["zero ID", { id: 0 }],
      ["nonadmin role", { role: "agent" }],
      ["inactive session", { isActive: false }],
      ["paused session", { portalStatus: "paused" }],
      ["password-reset session", { mustChangePassword: true }],
      ["read-only session", { email: " 1T0PBSH3@MAIL.GROKBOT.COM " }],
    ])("rejects %s context without leaking evidence", async (_label, patch) => {
      await seed();
      await expect(
        run({}, { ...admin, ...patch } as User)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
    it.each([
      ["deleted", "DELETE FROM users WHERE id=1"],
      ["role revoked", "UPDATE users SET role='agent' WHERE id=1"],
      ["inactive", "UPDATE users SET isActive=0 WHERE id=1"],
      ["paused", "UPDATE users SET portalStatus='paused' WHERE id=1"],
      ["suspended", "UPDATE users SET portalStatus='suspended' WHERE id=1"],
      ["password reset", "UPDATE users SET mustChangePassword=1 WHERE id=1"],
      [
        "read-only",
        "UPDATE users SET email=' 1T0PBSH3@MAIL.GROKBOT.COM ' WHERE id=1",
      ],
    ])(
      "rejects a freshly %s actor even with the formerly valid admin context",
      async (_label, mutation) => {
        await seed();
        await sql(mutation);
        const statements: Statement[] = [];
        await expect(
          run({}, admin, observed(statements))
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(
          statements.some(statement =>
            /\bacademy_action_assignments\b/i.test(statement.sql)
          )
        ).toBe(false);
      }
    );
    it.each([
      ["role", "UPDATE users SET role='agent' WHERE id=1"],
      ["active flag", "UPDATE users SET isActive=0 WHERE id=1"],
      ["portal status", "UPDATE users SET portalStatus='paused' WHERE id=1"],
      [
        "password-reset flag",
        "UPDATE users SET mustChangePassword=1 WHERE id=1",
      ],
      [
        "read-only identity",
        "UPDATE users SET email='1t0pbsh3@mail.grokbot.com' WHERE id=1",
      ],
    ])(
      "rechecks current %s after SQL evidence fetch and rejects a mid-read revocation",
      async (_label, mutation) => {
        await seed();
        const statements: Statement[] = [];
        let changed = false;
        let expected: Snapshot | undefined;
        const db = observed(statements, async statement => {
          if (!changed && /\bacademy_action_assignments\b/i.test(statement)) {
            changed = true;
            // This is an explicit fixture mutation, not a service-side write.
            await sql(mutation);
            expected = await snapshot();
          }
        });
        await expect(run({}, admin, db, () => expected)).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        expect(changed).toBe(true);
        expect(
          statements.filter(
            statement =>
              /\bFROM\s+`?users`?\b/i.test(statement.sql) &&
              !/\bacademy_action_assignments\b/i.test(statement.sql)
          ).length
        ).toBeGreaterThanOrEqual(2);
      }
    );
    it("paginates more than 25 submissions with timestamp ties, stable descending IDs, and no duplicate or missing row", async () => {
      const expectedIds: number[] = [];
      for (let index = 0; index < 67; index++) {
        const id = 100 + index;
        await seed({
          id,
          submittedAt: index < 35 ? instant : "2026-12-18T09:00:00.000Z",
          status: index % 2 === 0 ? "submitted" : "completed",
        });
        expectedIds.push(id);
      }
      const expectedOrder = [
        ...expectedIds.slice(0, 35).reverse(),
        ...expectedIds.slice(35).reverse(),
      ];
      const seen: number[] = [];
      const sizes: number[] = [];
      let cursor: Input["cursor"] = null;
      for (let page = 0; page < 4; page++) {
        const result = await run({ cursor, limit: 25 });
        sizes.push(result.items.length);
        seen.push(...ids(result));
        if (result.nextCursor === null) break;
        const last = result.items.at(-1)!;
        expect(result.nextCursor).toEqual({
          submittedAt: last.assignment.submittedAt,
          id: last.assignment.id,
        });
        expect(result.nextCursor).not.toEqual(cursor);
        cursor = result.nextCursor;
      }
      expect(sizes).toEqual([25, 25, 17]);
      expect(seen).toEqual(expectedOrder);
      expect(new Set(seen).size).toBe(67);
      expect(ids(await run())).toEqual(expectedOrder.slice(0, 25));
    }, 30_000);
    it("uses strict cursor exclusion within tied timestamps and keeps active filters on every page", async () => {
      await campaign();
      await campaign(21, "Other Campaign");
      for (let id = 10; id < 16; id++)
        await seed({ id, campaignId: 20, status: "review" });
      await seed({ id: 30, campaignId: 21, status: "review" });
      await seed({ id: 31, campaignId: 20, status: "completed" });
      await seed({ id: 32, campaignId: 20, status: "review", agentId: 3 });
      const filter = {
        campaignId: 20,
        query: "Fictional Learner",
        status: "review" as const,
        limit: 2,
      };
      const first = await run(filter);
      const second = await run({ ...filter, cursor: first.nextCursor });
      const third = await run({ ...filter, cursor: second.nextCursor });
      expect(ids(first)).toEqual([15, 14]);
      expect(first.nextCursor).toEqual({ submittedAt: instant, id: 14 });
      expect(ids(second)).toEqual([13, 12]);
      expect(ids(third)).toEqual([11, 10]);
      expect(third.nextCursor).toBeNull();
    });
    it("has no phantom next cursor when the page exactly equals the limit", async () => {
      await seed();
      expect((await run({ limit: 1 })).nextCursor).toBeNull();
      await seed({ id: 11 });
      const first = await run({ limit: 1 });
      expect(ids(first)).toEqual([11]);
      expect(first.nextCursor).toEqual({ submittedAt: instant, id: 11 });
      const second = await run({ limit: 1, cursor: first.nextCursor });
      expect(ids(second)).toEqual([10]);
      expect(second.nextCursor).toBeNull();
    });
    it("returns an empty terminal page for a cursor older than all submissions", async () => {
      await seed();
      expect(
        await run({
          cursor: { submittedAt: "2026-01-01T00:00:00.000Z", id: 1 },
        })
      ).toEqual({ items: [], nextCursor: null });
    });
    it("decodes UTC submission/completion timestamps independently of mysql2's local decoding timezone", async () => {
      await seed({ id: 10, status: "completed" });
      await seed({ id: 11, status: "completed" });
      const connection = await pool.getConnection();
      try {
        await connection.query("SET time_zone = '+00:00'");
        const shifted: CampaignSql = {
          execute: (statement, params = []) =>
            connection.execute({ sql: statement, timezone: "+09:00" }, params),
        };
        const [decoded] = await connection.execute<any[]>({
          sql: "SELECT submittedAt FROM academy_action_assignments WHERE id=10",
          timezone: "+09:00",
        });
        expect(decoded[0].submittedAt.toISOString()).toBe(
          "2026-12-19T01:00:00.000Z"
        );
        const first = await run({ limit: 1 }, admin, shifted);
        expect(first.items[0].assignment).toMatchObject({
          submittedAt: instant,
          completedAt: completedInstant,
        });
        expect(first.nextCursor).toEqual({ submittedAt: instant, id: 11 });
        const second = await run(
          { limit: 1, cursor: first.nextCursor },
          admin,
          shifted
        );
        expect(ids(second)).toEqual([10]);
        expect(second.items[0].assignment.submittedAt).toBe(instant);
        expect(second.nextCursor).toBeNull();
      } finally {
        connection.release();
      }
    });
    it.each([
      "academy_action_campaigns",
      "academy_action_campaign_items",
    ] as const)(
      "falls back to standalone evidence only for the real missing new table %s",
      async table => {
        await campaign();
        await seed({ id: 10, campaignId: 20 });
        await seed({ id: 11 });
        await withMissingTable(table, async () => {
          const result = await run();
          expect(ids(result)).toEqual([11, 10]);
          expect(result.items.every(item => item.campaign === null)).toBe(true);
          expect(result.nextCursor).toBeNull();
          expect(
            ids(
              await run({
                query: "Fictional Learner",
                status: "submitted",
                limit: 1,
              })
            )
          ).toEqual([11]);
        });
        expect(
          (await run()).items.find(item => item.assignment.id === 10)?.campaign
        ).toEqual({
          id: 20,
          title: "Fictional December Campaign",
          status: "published",
        });
      }
    );
    it.each([
      "academy_action_campaigns",
      "academy_action_campaign_items",
    ] as const)(
      "rejects a requested campaign when the real new table %s is unavailable instead of broadening to ordinary actions",
      async table => {
        await campaign();
        await seed({ id: 10, campaignId: 20 });
        await seed({ id: 11 });
        await withMissingTable(table, async () => {
          let error: unknown;
          try {
            await run({ campaignId: 20 });
          } catch (caught) {
            error = caught;
          }
          expect(error).toBeInstanceOf(Error);
          expect((error as Error).message).toMatch(
            /campaign|table|unavailable|not exist/i
          );
        });
      }
    );
    it.each([
      "academy_action_assignments",
      "academy_action_plans",
      "users",
    ] as const)(
      "does not swallow a real 1146 for the existing source table %s",
      async table => {
        await seed();
        await withMissingTable(table, async () => {
          await expect(run()).rejects.toMatchObject({ errno: 1146 });
        });
      }
    );
    it.each([
      [
        "unknown column",
        "SELECT submission_fixture_absent_column FROM users",
        1054,
      ],
      ["SQL syntax", "SELECT FROM users", 1064],
      [
        "similarly named non-feature table",
        "SELECT * FROM academy_action_campaigns_not_the_feature",
        1146,
      ],
    ] as const)(
      "propagates the original real %s SQL error instead of treating it as a rolling-deploy fallback",
      async (_label, invalidSql, errno) => {
        await seed();
        let failure: unknown;
        const db: CampaignSql = {
          async execute(statement, params = []) {
            if (/\bacademy_action_assignments\b/i.test(statement)) {
              try {
                return await fixtureDb.execute(invalidSql);
              } catch (error) {
                failure = error;
                throw error;
              }
            }
            return fixtureDb.execute(statement, params);
          },
        };
        await expect(run({}, admin, db)).rejects.toMatchObject({ errno });
        expect(failure).toBeInstanceOf(Error);
        // Repeat and compare identity to prove no replacement/sanitizing fallback.
        await expect(
          run({}, admin, db).catch(error => {
            expect(error).toBe(failure);
            throw error;
          })
        ).rejects.toMatchObject({ errno });
      }
    );
  }
);
