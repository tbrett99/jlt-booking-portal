import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { SQL } from "drizzle-orm";
import {
  getTableConfig,
  MySqlDialect,
  type AnyMySqlTable,
} from "drizzle-orm/mysql-core";
import {
  users,
  mfaFactors,
  passkeyCredentials,
  portalSessions,
  agentRecordMerges,
} from "../drizzle/schema";
import { createAgentSecurityRolloutProgress } from "./agent-security-rollout-progress";
import { portalSessionIdHash } from "./portal-session-service";
const enabled = process.env.AGENT_SECURITY_ROLLOUT_ISOLATED_SQL_TEST === "1";
const quote = (value: string) => "`" + value.replaceAll("`", "``") + "`";
function createTable(table: AnyMySqlTable) {
  const config = getTableConfig(table);
  const dialect = new MySqlDialect();
  const columns = config.columns.map(column => {
    let definition = `${quote(column.name)} ${column.getSQLType()}`;
    if (column.notNull) definition += " NOT NULL";
    if ((column as any).autoIncrement) definition += " AUTO_INCREMENT";
    if (column.primary) definition += " PRIMARY KEY";
    if (column.isUnique) definition += " UNIQUE";
    if (column.default !== undefined && !(column as any).autoIncrement) {
      const value = column.default;
      if (value instanceof SQL) {
        const precision = column
          .getSQLType()
          .match(/^timestamp\((\d+)\)$/i)?.[1];
        let expression = dialect.sqlToQuery(value).sql;
        if (precision)
          expression = expression.replace(
            /^(?:current_timestamp(?:\(\))?|\(now\(\)\))$/i,
            `CURRENT_TIMESTAMP(${precision})`
          );
        definition += " DEFAULT " + expression;
      } else if (typeof value === "boolean")
        definition += " DEFAULT " + Number(value);
      else if (typeof value === "number") definition += " DEFAULT " + value;
      else if (typeof value === "string")
        definition += " DEFAULT '" + value.replaceAll("'", "''") + "'";
      else throw new Error("Unsupported synthetic schema default");
    }
    return definition;
  });
  for (const index of config.indexes)
    columns.push(
      `${index.config.unique ? "UNIQUE " : ""}KEY ${quote(index.config.name)} (${index.config.columns.map(c => quote((c as any).name)).join(",")})`
    );
  return `CREATE TABLE ${quote(config.name)} (${columns.join(",")})`;
}

describe.runIf(enabled)("empty-loopback native security rollout SQL", () => {
  let pool: mysql.Pool;
  let db: ReturnType<typeof drizzle>;
  let service: ReturnType<typeof createAgentSecurityRolloutProgress>;
  let at: Date;
  const session = () => ({
    openId: "fictional-staff",
    appId: "native-test",
    name: "Staff",
    mfaVersion: 7,
    mfaVerified: true,
    sessionId: "s".repeat(43),
    exp: Math.floor(at.getTime() / 1000) + 3600,
  });
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const tables = [
    users,
    mfaFactors,
    passkeyCredentials,
    portalSessions,
    agentRecordMerges,
  ];
  const execute = async (sql: string, params: any[] = []) =>
    (await pool.execute(sql, params))[0];
  beforeAll(async () => {
    expect(process.env.MANUS_WEBDEV_TEST_ACTIVE).toBe("1");
    const url = new URL(process.env.DATABASE_URL!);
    expect(["localhost", "127.0.0.1", "[::1]"]).toContain(url.hostname);
    expect(url.pathname).toBe("/agent_security_rollout_fixture");
    for (const key of [
      "RESEND_API_KEY",
      "SMTP_PASS",
      "DATABASE_READ_URL",
      "GOCARDLESS_ACCESS_TOKEN",
      "JWT_SECRET",
      "BUILT_IN_FORGE_API_KEY",
    ])
      expect(process.env[key]).toBeUndefined();
    pool = mysql.createPool({
      uri: url.toString(),
      connectionLimit: 3,
      timezone: "Z",
      multipleStatements: false,
    });
    expect(await execute("SHOW TABLES")).toEqual([]);
    for (const table of tables) await pool.query(createTable(table));
    db = drizzle(pool, {
      logger: { logQuery: (sql, params) => statements.push({ sql, params }) },
    });
    service = createAgentSecurityRolloutProgress({
      getDatabase: async () => db,
      now: () => at,
      env: () => ({
        PORTAL_MFA_ENABLED: "true",
        PORTAL_MFA_ENCRYPTION_KEY: "6".repeat(64),
      }),
    });
  }, 30_000);
  afterAll(async () => {
    if (pool) await pool.end();
  });
  beforeEach(async () => {
    for (const table of tables)
      await pool.query(`DELETE FROM ${quote(getTableConfig(table).name)}`);
    at = new Date();
    await db.insert(users).values(
      Array.from({ length: 62 }, (_, i) => ({
        id: i + 1,
        openId: i ? `fictional-agent-${i + 1}` : "fictional-staff",
        role: i ? ("agent" as const) : ("admin" as const),
        name: `Synthetic ${i + 1}`,
        email: `fictional${i + 1}@example.test`,
        isActive: true,
        portalStatus: "active" as const,
        mustChangePassword: false,
        loginMethod: "password",
        tempPassword: "fictional-hash",
      }))
    );
    await db.insert(mfaFactors).values([
      {
        userId: 1,
        enabled: true,
        version: 7,
        encryptedSeed: "fictional-encrypted-seed",
      },
      {
        userId: 2,
        enabled: true,
        version: 8,
        encryptedSeed: "fictional-agent-seed",
      },
      { userId: 3, enabled: true, version: 12, encryptedSeed: null },
    ]);
    await db.insert(portalSessions).values({
      sessionIdHash: portalSessionIdHash(session().sessionId),
      userId: 1,
      mfaVersion: 7,
      issuedAt: new Date(at.getTime() - 60_000),
      absoluteExpiresAt: new Date(at.getTime() + 3600_000),
      lastActivityAt: new Date(at.getTime() - 1000),
      revokedAt: null,
    });
    // Only fictional credentials, no WebAuthn keys/registration, email or runtime services.
    for (const [index, userId, revoked] of [
      [1, 2, false],
      [2, 2, false],
      [3, 2, true],
      [4, 3, false],
      [5, 60, false],
    ] as const)
      await db.insert(passkeyCredentials).values({
        idHash: String(index).repeat(64),
        id: `fictional-${index}`,
        userId,
        userHandle: "fictional",
        publicKey: "not-a-real-key",
        counter: 0,
        revision: 0,
        transports: "[]",
        deviceType: "singleDevice",
        backedUp: false,
        label: "Synthetic",
        createdAt: at,
        revokedAt: revoked ? at : null,
      });
    statements.length = 0;
  });
  it("maps actual boolean/recovery fields, defaults25, bounds factor joins and GROUP BY counts to page IDs", async () => {
    const result = await service.status(1, {}, session());
    expect(result.agents).toHaveLength(25);
    expect(result.nextCursor).toBe(26);
    expect(result.agents.slice(0, 3)).toEqual([
      {
        id: 2,
        name: "Synthetic 2",
        email: "fictional2@example.test",
        authenticatorEnabled: true,
        recoveryPending: false,
        passkeyCount: 2,
      },
      {
        id: 3,
        name: "Synthetic 3",
        email: "fictional3@example.test",
        authenticatorEnabled: true,
        recoveryPending: true,
        passkeyCount: 1,
      },
      {
        id: 4,
        name: "Synthetic 4",
        email: "fictional4@example.test",
        authenticatorEnabled: false,
        recoveryPending: false,
        passkeyCount: 0,
      },
    ]);
    const keyset = statements.find(s =>
      /^select `users`.`id` from/.test(s.sql)
    )!;
    expect(keyset.params.at(-1)).toBe(26);
    expect(keyset.sql).not.toContain("portal_mfa_factors");
    const grouped = statements.filter(s =>
      s.sql.includes("from `portal_passkey_credentials`")
    );
    expect(grouped).toHaveLength(1);
    expect(grouped[0].sql).toContain("group by");
    expect(grouped[0].params).toEqual([
      ...Array.from({ length: 25 }, (_, i) => i + 2),
      25,
    ]);
    expect(
      statements.every(s =>
        /^(select|set transaction|begin|commit)/.test(s.sql)
      )
    ).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(
      /seed|version|hash|session|challenge|code/i
    );
  });
  it("uses max50 then a keyset tail without duplicate agents or an unbounded count", async () => {
    const first = await service.status(1, { limit: 50 }, session());
    expect(first.agents).toHaveLength(50);
    expect(first.nextCursor).toBe(51);
    const tail = await service.status(
      1,
      { limit: 50, afterId: first.nextCursor! },
      session()
    );
    expect(tail.agents.map(a => a.id)).toEqual(
      Array.from({ length: 11 }, (_, i) => i + 52)
    );
    expect(tail.nextCursor).toBeNull();
    expect(
      statements
        .filter(s => s.sql.includes("count(*)"))
        .every(
          s =>
            s.sql.includes("from `portal_passkey_credentials`") &&
            s.sql.includes(" in (") &&
            s.sql.includes("group by")
        )
    ).toBe(true);
  });
  it("denies missing/revoked owning persisted session, stale factor epoch, seed-less recovery and impersonation", async () => {
    const deny = () =>
      expect(service.status(1, {}, session())).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    await execute("UPDATE portal_sessions SET revokedAt=?", [at]);
    await deny();
    await execute("UPDATE portal_sessions SET revokedAt=NULL");
    await execute("UPDATE portal_mfa_factors SET version=8 WHERE userId=1");
    await deny();
    await execute(
      "UPDATE portal_mfa_factors SET version=7, encryptedSeed=NULL WHERE userId=1"
    );
    await deny();
    await execute(
      "UPDATE portal_mfa_factors SET encryptedSeed='fictional' WHERE userId=1"
    );
    await expect(
      service.status(1, {}, { ...session(), impersonatedBy: 99 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await execute("DELETE FROM portal_sessions");
    await deny();
  });
  it("filters current onboarding/inactive/password-change/merge/read-only accounts using real SQL predicates", async () => {
    await execute("UPDATE users SET isActive=false WHERE id=2");
    await execute("UPDATE users SET portalStatus='onboarding' WHERE id=3");
    await execute("UPDATE users SET mustChangePassword=true WHERE id=4");
    await db
      .insert(agentRecordMerges)
      .values({
        sourceUserId: 5,
        primaryUserId: 6,
        actorId: 1,
        reason: "Fictional isolated merge fixture",
        previewDigest: "5".repeat(64),
        manifestJson: "{}",
      });
    await execute(
      "UPDATE users SET email='1t0pbsh3@mail.grokbot.com' WHERE id=6"
    );
    await execute("UPDATE users SET loginMethod='email' WHERE id=7");
    const result = await service.status(1, { limit: 1 }, session());
    expect(result.agents.map(a => a.id)).toEqual([8]);
    expect(result.nextCursor).toBe(8);
  });
});
