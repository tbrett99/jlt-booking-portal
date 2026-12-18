import { createRequire } from "node:module";
import { drizzle } from "drizzle-orm/mysql2";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentSecurityRolloutProgress } from "./agent-security-rollout-progress";
import { portalSessionIdHash } from "./portal-session-service";

const { DatabaseSync } = createRequire(import.meta.url)(
  "node:sqlite"
) as typeof import("node:sqlite");
const AT = new Date("2026-12-18T11:00:00.000Z");
const SESSION = {
  openId: "staff",
  appId: "test",
  name: "Staff",
  mfaVersion: 7,
  mfaVerified: true,
  sessionId: "s".repeat(43),
  exp: AT.getTime() / 1000 + 3600,
};
const ENV = {
  PORTAL_MFA_ENABLED: "true",
  PORTAL_MFA_ENCRYPTION_KEY: Buffer.alloc(32, 6).toString("hex"),
};
function fixture() {
  // Empty isolated SQL engine behind ONLY an external fake mysql transport. No socket, real DB or production credentials.
  const native = new DatabaseSync(":memory:");
  native.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, openId TEXT, name TEXT, email TEXT, role TEXT, isActive INTEGER, portalStatus TEXT, mustChangePassword INTEGER, loginMethod TEXT, tempPassword TEXT);
    CREATE TABLE agent_record_merges (sourceUserId INTEGER PRIMARY KEY);
    CREATE TABLE portal_mfa_factors (userId INTEGER PRIMARY KEY, enabled INTEGER, version INTEGER, encryptedSeed TEXT);
    CREATE TABLE portal_passkey_credentials (idHash TEXT PRIMARY KEY, userId INTEGER, revokedAt TEXT);
    CREATE TABLE portal_sessions (sessionIdHash TEXT PRIMARY KEY, userId INTEGER, mfaVersion INTEGER, issuedAt TEXT, absoluteExpiresAt TEXT, lastActivityAt TEXT, revokedAt TEXT);`);
  function user(id: number, patch: Record<string, unknown> = {}) {
    const row = {
      id,
      openId: id === 1 ? "staff" : `agent-${id}`,
      name: `Agent ${id}`,
      email: `agent${id}@example.test`,
      role: id === 1 ? "admin" : "agent",
      isActive: 1,
      portalStatus: "active",
      mustChangePassword: 0,
      loginMethod: "password",
      tempPassword: "synthetic-hash",
      ...patch,
    };
    native
      .prepare(
        `INSERT INTO users (${Object.keys(row).join(",")}) VALUES (${Object.keys(
          row
        )
          .map(() => "?")
          .join(",")})`
      )
      .run(...(Object.values(row) as any));
  }
  function factor(
    id: number,
    enabled = 1,
    seed: string | null = "synthetic-encrypted-seed",
    version = 7
  ) {
    native
      .prepare("INSERT INTO portal_mfa_factors VALUES (?,?,?,?)")
      .run(id, enabled, version, seed);
  }
  user(1);
  factor(1);
  native
    .prepare("INSERT INTO portal_sessions VALUES (?,?,?,?,?,?,?)")
    .run(
      portalSessionIdHash(SESSION.sessionId),
      1,
      7,
      "2026-12-18 10:00:00.000",
      "2026-12-18 22:00:00.000",
      "2026-12-18 10:59:00.000",
      null
    );
  const statements: Array<{ sql: string; params: any[] }> = [];
  let hook: ((sql: string, params: any[]) => void) | undefined;
  const client = {
    query: async (query: { sql: string } | string, params: any[] = []) => {
      const sql = typeof query === "string" ? query : query.sql;
      statements.push({ sql, params });
      hook?.(sql, params);
      if (/^set transaction/.test(sql)) return [{ affectedRows: 0 }, []];
      if (["begin", "commit", "rollback"].includes(sql)) {
        native.exec(sql);
        return [{ affectedRows: 0 }, []];
      }
      if (!sql.startsWith("select "))
        throw new Error(`Production module attempted non-read SQL: ${sql}`);
      const translated = sql
        .replaceAll("CURRENT_TIMESTAMP(3)", "'2026-12-18 11:00:00.000'")
        .replace(
          /TIMESTAMPADD\(MINUTE, 60, ([^)]+)\)/g,
          "strftime('%Y-%m-%d %H:%M:%f', $1, '+60 minutes')"
        );
      const queryNative = native.prepare(translated);
      queryNative.setReturnArrays(true);
      return [
        queryNative.all(
          ...params.map(p => (typeof p === "boolean" ? Number(p) : p))
        ),
        [],
      ];
    },
  };
  const db = drizzle(client as any, { logger: false });
  const service = createAgentSecurityRolloutProgress({
    getDatabase: async () => db,
    now: () => AT,
    env: () => ENV,
  });
  return {
    native,
    user,
    factor,
    service,
    statements,
    hook: (next: typeof hook) => {
      hook = next;
    },
  };
}
afterEach(() => {
  vi.restoreAllMocks();
});

describe("actual read-only rollout SQL module through external fake mysql transport", () => {
  it("pages before factor joins and counts only active page passkeys without secrets/writes", async () => {
    const f = fixture();
    for (let id = 2; id <= 70; id++) f.user(id);
    f.factor(2);
    f.factor(3, 1, null, 11);
    f.factor(4, 0);
    f.factor(5, 1, "", 12);
    f.native.exec(
      "INSERT INTO portal_passkey_credentials VALUES ('a',2,NULL),('b',2,NULL),('c',2,'2026-12-18'),('d',3,NULL),('outside',65,NULL)"
    );
    const result = await f.service.status(1, {}, SESSION);
    expect(result.agents).toHaveLength(25);
    expect(result.nextCursor).toBe(26);
    expect(result.agents.slice(0, 4)).toEqual([
      {
        id: 2,
        name: "Agent 2",
        email: "agent2@example.test",
        authenticatorEnabled: true,
        recoveryPending: false,
        passkeyCount: 2,
      },
      {
        id: 3,
        name: "Agent 3",
        email: "agent3@example.test",
        authenticatorEnabled: true,
        recoveryPending: true,
        passkeyCount: 1,
      },
      {
        id: 4,
        name: "Agent 4",
        email: "agent4@example.test",
        authenticatorEnabled: false,
        recoveryPending: false,
        passkeyCount: 0,
      },
      {
        id: 5,
        name: "Agent 5",
        email: "agent5@example.test",
        authenticatorEnabled: true,
        recoveryPending: true,
        passkeyCount: 0,
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /seed|version|session|challenge|code|hash/i
    );
    const pageSql = f.statements.find(s =>
      /^select `users`.`id` from/.test(s.sql)
    )!;
    expect(pageSql.params.at(-1)).toBe(26);
    expect(pageSql.sql).not.toContain("portal_mfa_factors");
    expect(pageSql.sql).not.toContain("portal_passkey_credentials");
    const credentials = f.statements.filter(s =>
      s.sql.includes("from `portal_passkey_credentials`")
    );
    expect(credentials).toHaveLength(1);
    expect(credentials[0].sql).toContain("group by");
    expect(credentials[0].params).toEqual([
      ...Array.from({ length: 25 }, (_, i) => i + 2),
      25,
    ]);
    expect(f.statements.filter(s => s.sql.startsWith("select"))).toHaveLength(
      11
    ); // 4 actor+session checks and 3 bounded reads.
    expect(
      f.statements.every(
        s =>
          /^(select |set transaction|begin|commit)$/.test(s.sql) ||
          s.sql.startsWith("select ") ||
          s.sql.startsWith("set transaction")
      )
    ).toBe(true);
    const second = await f.service.status(
      1,
      { afterId: 26, limit: 50 },
      SESSION
    );
    expect(second.agents.map(a => a.id)).toEqual(
      Array.from({ length: 44 }, (_, i) => i + 27)
    );
    expect(second.nextCursor).toBeNull();
  });
  it("excludes real merged/inactive/other-role/onboarding/password-change/read-only/non-password accounts", async () => {
    const f = fixture();
    const patches = [
      { isActive: 0 },
      { role: "admin" },
      { portalStatus: "onboarding" },
      { portalStatus: "suspended" },
      { mustChangePassword: 1 },
      { loginMethod: "email" },
      { tempPassword: null },
      { tempPassword: "" },
      { email: " 1T0PBSH3@MAIL.GROKBOT.COM " },
      {},
    ];
    patches.forEach((patch, i) => f.user(i + 2, patch));
    f.native.exec("INSERT INTO agent_record_merges VALUES (11)");
    f.user(12);
    expect(
      (await f.service.status(1, { limit: 1 }, SESSION)).agents.map(a => a.id)
    ).toEqual([12]);
  });
  it.each([
    { afterId: 0 },
    { afterId: 1.2 },
    { afterId: Number.MAX_SAFE_INTEGER + 1 },
    { limit: 0 },
    { limit: 51 },
    { limit: 1.2 },
    { all: true },
  ])("rejects invalid direct-service input %j before SQL", async input => {
    const f = fixture();
    await expect(f.service.status(1, input, SESSION)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(f.statements).toHaveLength(0);
  });
  it.each([
    "isActive=0",
    "portalStatus='onboarding'",
    "mustChangePassword=1",
    "role='agent'",
    "email='1t0pbsh3@mail.grokbot.com'",
  ])("denies fresh actor %s before page read", async change => {
    const f = fixture();
    f.native.exec(`UPDATE users SET ${change} WHERE id=1`);
    await expect(f.service.status(1, {}, SESSION)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(
      f.statements.some(s => /^select `users`.`id` from/.test(s.sql))
    ).toBe(false);
  });
  it.each([
    "INSERT INTO agent_record_merges VALUES (1)",
    "UPDATE portal_mfa_factors SET enabled=0 WHERE userId=1",
  ])("denies merged or authenticator-disabled staff: %s", async change => {
    const f = fixture();
    f.native.exec(change);
    await expect(f.service.status(1, {}, SESSION)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(
      f.statements.some(s => /^select `users`.`id` from/.test(s.sql))
    ).toBe(false);
  });
  it.each([null, ""])("denies recovery actor seed %j", async seed => {
    const f = fixture();
    f.native
      .prepare("UPDATE portal_mfa_factors SET encryptedSeed=? WHERE userId=1")
      .run(seed);
    await expect(f.service.status(1, {}, SESSION)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it.each([
    { impersonatedBy: 7 },
    { supportImpersonation: {} },
    { mfaVerified: false },
    { mfaVersion: 6 },
    { sessionId: undefined },
    { openId: "someone-else" },
    { exp: AT.getTime() / 1000 - 1 },
  ])("denies unsafe session %j", async patch => {
    const f = fixture();
    await expect(
      f.service.status(1, {}, { ...SESSION, ...patch } as any)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it.each([
    "revokedAt='2026-12-18 10:59:00.000'",
    "absoluteExpiresAt='2026-12-18 10:59:00.000'",
    "lastActivityAt='2026-12-18 10:00:00.000'",
    "mfaVersion=6",
  ])("denies locked/expired persisted session %s", async change => {
    const f = fixture();
    f.native.exec(`UPDATE portal_sessions SET ${change}`);
    await expect(f.service.status(1, {}, SESSION)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it.each([
    "UPDATE users SET isActive=0 WHERE id=1",
    "UPDATE portal_mfa_factors SET version=8 WHERE userId=1",
    "UPDATE portal_mfa_factors SET encryptedSeed=NULL WHERE userId=1",
    "UPDATE portal_sessions SET revokedAt='2026-12-18 11:00:00.000'",
  ])(
    "withholds completed rows on fresh post-read revocation: %s",
    async mutation => {
      const f = fixture();
      f.user(2);
      f.hook(sql => {
        if (sql === "commit") f.native.exec(mutation);
      });
      await expect(f.service.status(1, {}, SESSION)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
  );
  it("checks live factor/recovery/passkey changes between reads and returns empty success only after authorization", async () => {
    const f = fixture();
    f.user(2);
    f.factor(2);
    expect(
      (await f.service.status(1, {}, SESSION)).agents[0].recoveryPending
    ).toBe(false);
    f.native.exec(
      "UPDATE portal_mfa_factors SET encryptedSeed=NULL, version=8 WHERE userId=2; INSERT INTO portal_passkey_credentials VALUES ('one',2,NULL)"
    );
    expect((await f.service.status(1, {}, SESSION)).agents[0]).toMatchObject({
      recoveryPending: true,
      passkeyCount: 1,
    });
    expect(await f.service.status(1, { afterId: 2 }, SESSION)).toEqual({
      agents: [],
      nextCursor: null,
    });
  });
  it("fails closed on unavailable storage/config and sanitizes SQL errors", async () => {
    const f = fixture();
    f.hook(() => {
      throw new Error("PRIVATE SQL SESSION SECRET");
    });
    const error = await f.service.status(1, {}, SESSION).catch(e => e);
    expect(error.code).toBe("INTERNAL_SERVER_ERROR");
    expect(error.message).not.toMatch(/PRIVATE|SECRET/);
    expect(error.cause).toBeUndefined();
    await expect(
      createAgentSecurityRolloutProgress({
        getDatabase: async () => null,
        env: () => ENV,
      }).status(1, {}, SESSION)
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    await expect(
      createAgentSecurityRolloutProgress({
        getDatabase: async () => null,
        env: () => ({}),
      }).status(1, {}, SESSION)
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
});
