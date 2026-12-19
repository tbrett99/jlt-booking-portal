import { readFileSync } from "node:fs";
import { createPool, type Pool } from "mysql2/promise";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  currentMembershipSetupJoins,
  currentMembershipSetupExpected,
  currentMembershipSetupIncomplete,
  currentMembershipSetupProjection,
} from "../shared/membership-subscription-setup-sql";
const enabled = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1";
const dialect = new MySqlDialect();
const tables = [
  "gc_subscriptions",
  "gc_mandates",
  "agent_crm_profiles",
  "users",
];
describe.skipIf(enabled)(
  "membership subscription native fixture offline safety",
  () => {
    it("does not create a pool or import any application/provider module outside the isolated runner", () => {
      expect(enabled).toBe(false);
    });
  }
);
describe.runIf(enabled)(
  "membership subscription setup: actual empty-loopback SQL",
  () => {
    let pool: Pool;
    let ownsFixture = false;
    const created = new Set<string>();
    async function execute(query: SQL) {
      const statement = dialect.sqlToQuery(query);
      const [rows] = await pool.execute(statement.sql, statement.params);
      return rows as any[];
    }
    const list = (limit: 4 | 100 = 100) =>
      execute(sql`SELECT ${currentMembershipSetupProjection}
    ${currentMembershipSetupJoins} WHERE ${currentMembershipSetupExpected} AND ${currentMembershipSetupIncomplete}
    ORDER BY u.name ASC, u.id ASC ${limit === 4 ? sql`LIMIT 4` : sql`LIMIT 100`}`);
    const count = () =>
      execute(sql`SELECT COUNT(*) AS count ${currentMembershipSetupJoins}
    WHERE ${currentMembershipSetupExpected} AND ${currentMembershipSetupIncomplete}`);
    beforeAll(async () => {
      if (!process.env.MANUS_WEBDEV_TEST_META || !process.env.DATABASE_URL)
        throw new Error("Missing isolated runner authority");
      const metadata: unknown = JSON.parse(
        readFileSync(process.env.MANUS_WEBDEV_TEST_META, "utf8")
      );
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
        throw new Error("Invalid isolated runner metadata");
      const uri = new URL(process.env.DATABASE_URL);
      if (
        uri.protocol !== "mysql:" ||
        !["127.0.0.1", "localhost"].includes(uri.hostname) ||
        !/^\/[^/]+$/.test(uri.pathname) ||
        uri.searchParams.has("socketPath")
      )
        throw new Error("Only named isolated loopback SQL is permitted");
      pool = createPool({
        uri: uri.toString(),
        timezone: "Z",
        connectionLimit: 1,
      });
      const [before] = await pool.query("SHOW TABLES");
      expect(before).toHaveLength(0);
      ownsFixture = true;
      const ddl = [
        `CREATE TABLE users (id INT PRIMARY KEY, name VARCHAR(100), email VARCHAR(320), role VARCHAR(30), portalStatus VARCHAR(30)) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
        `CREATE TABLE agent_crm_profiles (userId INT PRIMARY KEY, agentStatus VARCHAR(30), paymentExempt TINYINT NOT NULL DEFAULT 0, membershipTier VARCHAR(50)) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci`,
        `CREATE TABLE gc_mandates (id INT PRIMARY KEY, userId INT, mandateId VARCHAR(100), status VARCHAR(30), preferredPaymentDay INT, joiningFeePaidAt DATETIME, createdAt DATETIME NOT NULL) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
        `CREATE TABLE gc_subscriptions (id INT PRIMARY KEY, userId INT, mandateId VARCHAR(100), subscriptionId VARCHAR(100), status VARCHAR(30), createdAt DATETIME NOT NULL) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci`,
      ];
      for (const statement of ddl) {
        await pool.query(statement);
        created.add(statement.match(/CREATE TABLE ([a-z_]+)/)![1]);
      }
      for (let id = 1; id <= 14; id++) {
        await pool.execute("INSERT INTO users VALUES (?,?,?,?,?)", [
          id,
          `Fixture ${String(id).padStart(2, "0")}`,
          `fixture${id}@example.test`,
          id === 11 ? "admin" : "agent",
          id === 10 ? "cancelled" : "active",
        ]);
        await pool.execute("INSERT INTO agent_crm_profiles VALUES (?,?,?,?)", [
          id,
          id === 10
            ? "cancelled"
            : id === 12
              ? "paused"
              : id === 13
                ? "in_notice"
                : "active",
          id === 9 ? 1 : 0,
          "business_class",
        ]);
        if (id !== 1)
          await pool.execute(
            "INSERT INTO gc_mandates VALUES (?,?,?,?,1,NULL,'2026-12-19')",
            [id, id, id === 2 ? null : `MD_${id}`, "active"]
          );
      }
      // 1 no local mandate; 2 null mandate ID; 3 active mandate without any subscription.
      for (const [id, status] of [
        [4, "cancelled"],
        [5, "finished"],
        [6, "paused"],
      ] as const) {
        await pool.execute(
          "INSERT INTO gc_subscriptions VALUES (?,?,?,?,?,?)",
          [id, id, `MD_${id}`, `SB_${id}`, status, "2026-12-19"]
        );
      }
      // 7 old mandate subscription cannot mask missing instruction on new mandate.
      await pool.execute(
        "INSERT INTO gc_mandates VALUES (70,7,'MD_OLD_7','active',1,NULL,'2026-11-01')"
      );
      await pool.execute(
        "INSERT INTO gc_subscriptions VALUES (70,7,'MD_OLD_7','SB_OLD_7','active','2026-12-19')"
      );
      // 8 healthy current active setup, with older cancelled history.
      await pool.execute(
        "INSERT INTO gc_subscriptions VALUES (80,8,'MD_8','SB_OLD_8','cancelled','2026-11-01'), (81,8,'MD_8','SB_8','active','2026-12-19')"
      );
      // Current active instruction with missing provider ID remains incomplete.
      await pool.execute(
        "INSERT INTO gc_subscriptions VALUES (140,14,'MD_14',NULL,'active','2026-12-19')"
      );
    });
    afterAll(async () => {
      if (!pool) return;
      if (ownsFixture && process.env.MANUS_WEBDEV_TEST_ACTIVE === "1") {
        for (const name of tables)
          if (created.has(name)) await pool.query(`DROP TABLE \`${name}\``);
      }
      await pool.end();
    });
    it("includes absent IDs, missing/current nonactive/other-mandate subscriptions while excluding exemptions and ineligible accounts", async () => {
      const rows = await list();
      expect(rows.map(row => row.userId)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 12, 13, 14,
      ]);
      expect(rows.find(row => row.userId === 7)).toMatchObject({
        mandateId: "MD_7",
        subscriptionId: null,
      });
      expect(rows.every(row => row.providerVerification === "unknown")).toBe(
        true
      );
    });
    it("keeps bounded dashboard/list rows and full counts on the identical predicate despite mixed collations", async () => {
      const all = await list();
      const dashboard = await list(4);
      expect(dashboard).toHaveLength(4);
      expect(dashboard.map(row => row.userId)).toEqual(
        all.slice(0, 4).map(row => row.userId)
      );
      expect(Number((await count())[0].count)).toBe(all.length);
    });
  }
);
