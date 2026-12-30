import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import { agentLoginEmailChangeResultSchema } from "../shared/agent-login-email";
import { emptyMfaFactor } from "./mfa-store";
import { portalSessionIdHash } from "./portal-session-service";
import { createAgentLoginEmailService } from "./agent-login-email-service";
import type { PortalSession } from "./mfa-session";

const AT = new Date("2026-12-30T12:00:00.000Z");
const ORIGIN = "https://portal.thejltgroup.co.uk";
const SESSION: PortalSession = {
  openId: "offline-admin", appId: "offline-login-email", name: "Administrator",
  purpose: "portal_session", sessionId: "s".repeat(43), mfaVersion: 4,
  mfaVerified: true, mfaVerifiedAt: AT.getTime() / 1000,
};
const INPUT = {
  targetId: 2, expectedEmail: "Agent.Old@example.test", newEmail: "agent.new@example.test",
  requestId: "b907838e-7628-47af-8236-0b71b2f1df78",
  reason: "Identity confirmed through approved support process", identityConfirmed: true as const,
};
const account = (id: number, fields: Record<string, any> = {}) => ({
  id, openId: id === 1 ? "offline-admin" : `offline-agent-${id}`, name: id === 1 ? "Admin" : "Agent",
  email: id === 1 ? "admin@example.test" : INPUT.expectedEmail, role: id === 1 ? "admin" : "agent",
  isActive: 1, portalStatus: "active", mustChangePassword: 0, loginMethod: "password",
  tempPassword: "$2b$04$" + "a".repeat(53), phone: "+440000000000", crmEmail: "correspondence@example.test",
  commissionRatePct: 80, ...fields,
});
const sqlDate = (date: Date) => date.toISOString().replace("T", " ").replace("Z", "");
const ms = (date: any) => new Date(typeof date === "string" && !date.includes("T") ? date.replace(" ", "T") + "Z" : date).getTime();
function fixture() {
  const state = {
    users: [account(1), account(2)],
    factors: [1, 2].map(userId => ({ ...emptyMfaFactor(userId), enabled: 1, version: 4, encryptedSeed: "PRIVATE-EXISTING-SEED" })),
    merges: [] as any[], datasets: [] as any[],
    sessions: [{ sessionIdHash: portalSessionIdHash(SESSION.sessionId!), userId: 1, mfaVersion: 4,
      issuedAt: "2026-12-30 11:30:00.000", absoluteExpiresAt: "2026-12-30 23:30:00.000",
      lastActivityAt: "2026-12-30 11:55:00.000", revokedAt: null }],
    resets: [
      { id: 1, userId: 2, usedAt: null, token: "PRIVATE-RESET", expiresAt: "2026-12-30 13:00:00.000" },
      { id: 2, userId: 2, usedAt: "2026-12-29 12:00:00.000", token: "PRIVATE-USED" },
      { id: 3, userId: 1, usedAt: null, token: "PRIVATE-ADMIN" },
      { id: 4, userId: 2, usedAt: null, token: "PRIVATE-EXPIRED", expiresAt: "2026-12-29 12:00:00.000" },
    ],
    challenges: [
      { tokenHash: "a".repeat(64), userId: 2, consumedAt: null },
      { tokenHash: "b".repeat(64), userId: 2, consumedAt: "2026-12-29 12:00:00.000" },
      { tokenHash: "c".repeat(64), userId: 1, consumedAt: null },
    ],
    // Deliberately outside every allowable SQL write target.
    preserved: { passkeys: ["PRIVATE-PASSKEY"], recoveryCodes: ["PRIVATE-RECOVERY"],
      contacts: [{ email: INPUT.expectedEmail }], correspondence: ["correspondence@example.test"],
      targetSessions: ["EXISTING-TARGET-SESSION"], bookings: [42], payments: [7], contracts: [9],
      memberships: [11], learning: [12], crm: [{ id: 2, email: INPUT.expectedEmail }] },
  };
  const statements: Array<{ sql: string; params: any[] }> = [];
  let snapshot: typeof state;
  let current = AT;
  let databaseClock = AT;
  let committed = false;
  let fail = "";
  let afterAudit: (() => void) | undefined;
  let released = 0;
  const tables: Record<string, keyof typeof state> = {
    users: "users", portal_mfa_factors: "factors", agent_record_merges: "merges",
    management_hq_datasets: "datasets", portal_sessions: "sessions",
    password_reset_tokens: "resets", portal_mfa_login_challenges: "challenges",
  };
  const connection = {
    release() { released++; },
    async query(query: { sql: string } | string, params: any[] = []) {
      const sql = typeof query === "string" ? query : query.sql;
      statements.push({ sql, params });
      if (fail && sql.includes(fail)) throw new Error("PRIVATE SQL user=password host=internal");
      if (sql === "begin" || sql.startsWith("start transaction")) { snapshot = structuredClone(state); committed = false; }
      if (sql === "rollback" && !committed) Object.assign(state, snapshot);
      if (sql === "commit") {
        committed = true;
        if (fail === "commit-unknown") throw new Error("PRIVATE commit acknowledgement lost");
      }
      if (sql.startsWith("select ")) {
        const table = /from `([^`]+)`/.exec(sql)![1];
        const tableKey = tables[table];
        if (!tableKey) throw new Error(`Unexpected table ${table}`);
        let rows = (state[tableKey] as any[]).filter(row => {
          if (table === "users") {
            if (sql.includes("LOWER(TRIM(")) return params.includes(String(row.email).trim().toLowerCase());
            return row.id === params[0];
          }
          if (table === "agent_record_merges") return row.sourceUserId === params[0];
          if (table === "portal_mfa_factors") return row.userId === params[0];
          if (table === "management_hq_datasets") return row.datasetId === params[0];
          if (table === "portal_sessions") return row.sessionIdHash === params[0] && row.userId === params[1] &&
            row.mfaVersion === params[2] && row.revokedAt === null && ms(row.absoluteExpiresAt) > ms(params[3]) &&
            ms(row.lastActivityAt) > ms(params[4]) && ms(row.absoluteExpiresAt) > databaseClock.getTime() &&
            ms(row.lastActivityAt) + 60 * 60_000 > databaseClock.getTime();
          return row.userId === params[0];
        });
        if (sql.includes("order by")) rows = rows.slice().sort((a, b) => a.id - b.id);
        const columns = sql.slice(7, sql.indexOf(" from ")).split(", ").map(value => /`([^`]+)`/.exec(value)![1]);
        return [rows.map(row => columns.map(column => row[column])), []];
      }
      if (sql.startsWith("update ")) {
        const table = /update `([^`]+)`/.exec(sql)![1];
        if (!["users", "password_reset_tokens", "portal_mfa_login_challenges"].includes(table)) throw new Error("Disallowed write target");
        const columns = [...sql.slice(sql.indexOf(" set ") + 5, sql.indexOf(" where ")).matchAll(/`([^`]+)` = \?/g)].map(match => match[1]);
        const owner = params[columns.length];
        const rows = (state[tables[table]] as any[]).filter(row => table === "users"
          ? row.id === owner && row.email === params[columns.length + 1]
          : row.userId === owner && (table === "password_reset_tokens" ? row.usedAt === null : row.consumedAt === null));
        rows.forEach(row => columns.forEach((column, i) => { row[column] = params[i]; }));
        return [{ affectedRows: fail === "cas-zero" && table === "users" ? 0 : rows.length, insertId: 0 }, []];
      }
      if (sql.startsWith("insert into `management_hq_datasets`")) {
        const columns = [...sql.slice(0, sql.indexOf(" values ")).matchAll(/`([^`]+)`/g)].slice(1).map(match => match[1]);
        const row = Object.fromEntries(columns.map((column, i) => [column, column === "state" ? JSON.parse(params[i]) : params[i]]));
        if (state.datasets.some(existing => existing.datasetId === row.datasetId)) throw new Error("PRIVATE duplicate key");
        state.datasets.push(row);
        afterAudit?.();
        return [{ affectedRows: 1, insertId: 0 }, []];
      }
      if (!/^(set transaction |start transaction|begin$|commit$|rollback$)/.test(sql)) throw new Error(`Unexpected SQL ${sql}`);
      return [{ affectedRows: 0, insertId: 0 }, []];
    },
  };
  // Exercise Drizzle's actual pool checkout/release and SQL transaction code.
  const pool = { getConnection: vi.fn(async () => connection), query: connection.query };
  const db = drizzle(pool as any, { logger: false });
  const service = createAgentLoginEmailService({ getDb: async () => db, now: () => current });
  return { state, statements, db, service, pool, releaseCount: () => released,
    setFailure(value: string) { fail = value; },
    setClock(date: Date) { current = date; }, setSqlClock(date: Date) { databaseClock = date; },
    afterAudit(fn: () => void) { afterAudit = fn; },
  };
}
const writes = (f: ReturnType<typeof fixture>) => f.statements.filter(row => /^(update|insert|delete) /.test(row.sql));
async function expectDenied(f: ReturnType<typeof fixture>, input = INPUT, session = SESSION, actor = 1) {
  const before = structuredClone(f.state);
  await expect(f.service.change(actor, input, session)).rejects.toBeDefined();
  expect(f.state).toEqual(before);
  expect(writes(f)).toHaveLength(0);
}
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Live HTTP forbidden"); }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("real agent login-email service through synthetic MySQL pool and actual Drizzle SQL", () => {
  it("reads a strict actor-bound fresh status with serializable locks and no writes", async () => {
    const f = fixture();
    expect(await f.service.status(1, 2, SESSION)).toEqual({ actorId: 1, targetId: 2, name: "Agent", email: INPUT.expectedEmail });
    expect(writes(f)).toHaveLength(0);
    expect(f.statements[0].sql).toBe("set transaction isolation level serializable");
    expect(f.statements[1].sql).toContain("start transaction read write");
    expect(f.statements.filter(row => row.sql.includes("for update")).slice(0, 6).map(row => [
      /from `([^`]+)`/.exec(row.sql)![1], row.params[0],
    ])).toEqual([["portal_mfa_factors", 1], ["portal_mfa_factors", 2], ["users", 1], ["agent_record_merges", 1], ["users", 2], ["agent_record_merges", 2]]);
    expect(f.statements.at(-1)?.sql).toBe("commit");
    expect(f.pool.getConnection).toHaveBeenCalledOnce();
    expect(f.releaseCount()).toBe(1);
  });
  it("commits only exact email CAS, outstanding reset/login invalidations and immutable bound audit, preserving every other record", async () => {
    const f = fixture();
    const before = structuredClone(f.state);
    const result = await f.service.change(1, { ...INPUT, newEmail: "  AGENT.NEW@EXAMPLE.TEST  " }, SESSION);
    expect(agentLoginEmailChangeResultSchema.parse(result)).toEqual({ actorId: 1, targetId: 2, name: "Agent", email: INPUT.newEmail,
      requestId: INPUT.requestId, previousEmail: INPUT.expectedEmail, changedAt: AT.toISOString() });
    expect(f.state.users[1]).toEqual({ ...before.users[1], email: INPUT.newEmail });
    expect(f.state.users[0]).toEqual(before.users[0]);
    expect(f.state.factors).toEqual(before.factors);
    expect(f.state.sessions).toEqual(before.sessions);
    expect(f.state.preserved).toEqual(before.preserved);
    expect(f.state.resets.map(row => row.usedAt)).toEqual([sqlDate(AT), before.resets[1].usedAt, null, sqlDate(AT)]);
    expect(f.state.challenges.map(row => row.consumedAt)).toEqual([sqlDate(AT), before.challenges[1].consumedAt, null]);
    expect(f.state.datasets).toEqual([{ datasetId: `portal:agent-login-email:v1:request:${INPUT.requestId}`, mode: "live", ownerUserId: 2,
      stateVersion: 1, state: { ...result, reason: INPUT.reason, identityConfirmed: true }, updatedAt: sqlDate(AT) }]);
    expect(writes(f).map(row => /^(?:update|insert into) `([^`]+)`/.exec(row.sql)![1])).toEqual([
      "users", "password_reset_tokens", "portal_mfa_login_challenges", "management_hq_datasets",
    ]);
    expect(writes(f)[0].sql).toMatch(/set `email` = \? where \(`users`.`id` = \? and BINARY `users`.`email` = BINARY \?\)/);
    const range = f.statements.find(row => row.sql.includes("LOWER(TRIM("))!;
    expect(range.params).toEqual([INPUT.expectedEmail.toLowerCase(), INPUT.newEmail]);
    expect(range.sql).toContain("order by `users`.`id` asc for update");
    expect(range.sql).not.toMatch(/limit|role|isActive|portalStatus|merge/i);
    expect(f.statements.filter(row => row.sql.includes("from `portal_sessions`")).every(row =>
      row.sql.includes("CURRENT_TIMESTAMP(3)") && row.sql.includes("TIMESTAMPADD(MINUTE, 60,") && row.sql.endsWith("for update"))).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    ["new", INPUT.newEmail, {}], ["case", INPUT.newEmail.toUpperCase(), {}],
    ["whitespace", `  ${INPUT.newEmail.toUpperCase()}  `, {}],
    ["suspended", INPUT.newEmail, { portalStatus: "suspended", isActive: 0 }],
    ["archived", INPUT.newEmail, { portalStatus: "cancelled", isActive: 0 }],
    ["staff", INPUT.newEmail, { role: "super_admin" }],
    ["old duplicate", INPUT.expectedEmail.toLowerCase(), {}],
  ])("rejects all-account normalized collision: %s", async (_label, email, patch) => {
    const f = fixture(); f.state.users.push(account(3, { ...patch, email }));
    f.state.merges.push({ id: 1, sourceUserId: 3, primaryUserId: 2 });
    await expectDenied(f);
  });
  it.each(["agent.old@example.test", "OTHER@example.test", "Agent.Old@example.test "])("rejects stale or non-exact expected old email %s", async expectedEmail => {
    const f = fixture(); await expectDenied(f, { ...INPUT, expectedEmail });
  });
  it("replays only the exact committed request, with no second write or timestamp", async () => {
    const f = fixture(); const original = await f.service.change(1, INPUT, SESSION);
    const before = structuredClone(f.state); f.statements.length = 0;
    expect(await f.service.change(1, INPUT, SESSION)).toEqual(original);
    expect(f.state).toEqual(before); expect(writes(f)).toHaveLength(0);
  });
  it.each(["reason", "new", "old", "target", "actor", "current"])("rejects committed request conflict: %s", async reason => {
    const f = fixture(); await f.service.change(1, INPUT, SESSION); f.statements.length = 0;
    const input = { ...INPUT }; let actor = 1; let session = SESSION;
    if (reason === "reason") input.reason += " changed";
    if (reason === "new") input.newEmail = "another@example.test";
    if (reason === "old") input.expectedEmail = "another.old@example.test";
    if (reason === "target") { input.targetId = 3; f.state.users.push(account(3)); }
    if (reason === "current") f.state.users[1].email = "later@example.test";
    if (reason === "actor") {
      actor = 3; f.state.users.push(account(3, { role: "admin", openId: "other-admin", email: "other.admin@example.test" }));
      session = { ...SESSION, openId: "other-admin", sessionId: "t".repeat(43), mfaVersion: 0, mfaVerified: false };
      f.state.sessions.push({ ...f.state.sessions[0], sessionIdHash: portalSessionIdHash(session.sessionId!), userId: 3, mfaVersion: 0 });
    }
    const before = structuredClone(f.state);
    await expect(f.service.change(actor, input, session)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(f.state).toEqual(before); expect(writes(f)).toHaveLength(0);
  });
  it.each(["mode", "owner", "version", "request", "timestamp", "unknown-field"])("fails closed on altered immutable request metadata: %s", async field => {
    const f = fixture(); await f.service.change(1, INPUT, SESSION); f.statements.length = 0;
    const row = f.state.datasets[0];
    if (field === "mode") row.mode = "sample";
    if (field === "owner") row.ownerUserId = 99;
    if (field === "version") row.stateVersion = 2;
    if (field === "request") row.state.requestId = "1e73b6f9-78f5-46aa-b8de-05d67e7f73f6";
    if (field === "timestamp") row.state.changedAt = "not-a-date";
    if (field === "unknown-field") row.state.password = "PRIVATE";
    const before = structuredClone(f.state);
    await expect(f.service.change(1, INPUT, SESSION)).rejects.toBeDefined();
    expect(f.state).toEqual(before); expect(writes(f)).toHaveLength(0);
  });
  it("checks the owning session again on exact committed replay", async () => {
    const f = fixture(); await f.service.change(1, INPUT, SESSION); f.statements.length = 0;
    f.state.sessions[0].revokedAt = sqlDate(AT) as any;
    await expect(f.service.change(1, INPUT, SESSION)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes(f)).toHaveLength(0);
  });
  it.each(["actor-role", "actor-inactive", "actor-onboarding", "actor-password", "actor-merged", "actor-readonly", "actor-bot",
    "target-role", "target-inactive", "target-onboarding", "target-merged", "target-readonly", "target-bot", "target-sso", "target-password"])("freshly rejects account restriction: %s", async reason => {
    const f = fixture(); const actor = reason.startsWith("actor"); const row = f.state.users[actor ? 0 : 1];
    if (reason.endsWith("role")) row.role = actor ? "agent" : "admin";
    if (reason.endsWith("inactive")) row.isActive = 0;
    if (reason.endsWith("onboarding")) row.portalStatus = "onboarding";
    if (reason === "actor-password") row.mustChangePassword = 1;
    if (reason === "target-password") row.tempPassword = "";
    if (reason.endsWith("merged")) f.state.merges.push({ id: 1, sourceUserId: row.id });
    if (reason.endsWith("readonly")) row.email = " 1T0PBSH3@MAIL.GROKBOT.COM ";
    if (reason.endsWith("bot")) row.openId = "cron_synthetic";
    if (reason.endsWith("sso")) row.loginMethod = "google";
    await expectDenied(f);
  });
  it.each(["self", "missing-actor", "missing-target", "reserved", "impersonated", "support-impersonated"])("rejects identity restriction: %s", async reason => {
    const f = fixture(); let actor = 1; const input = { ...INPUT }; const session = { ...SESSION };
    if (reason === "self") input.targetId = 1;
    if (reason === "missing-actor") actor = 99;
    if (reason === "missing-target") input.targetId = 99;
    if (reason === "reserved") input.newEmail = " 1T0PBSH3@MAIL.GROKBOT.COM ";
    if (reason === "impersonated") session.impersonatedBy = 1;
    if (reason === "support-impersonated") session.supportImpersonation = {} as any;
    await expectDenied(f, input, session, actor);
  });
  it.each(["wrong-openid", "session-id", "missing", "revoked", "owner", "session-epoch", "factor-epoch", "unverified", "proof-time",
    "recovery-pending", "idle", "absolute", "future", "jwt-expired", "db-idle", "db-absolute"])("requires current persisted session and MFA proof: %s", async reason => {
    const f = fixture(); const session = { ...SESSION };
    if (reason === "wrong-openid") session.openId = "other";
    if (reason === "session-id") session.sessionId = "bad";
    if (reason === "missing") f.state.sessions.length = 0;
    if (reason === "revoked") f.state.sessions[0].revokedAt = sqlDate(AT) as any;
    if (reason === "owner") f.state.sessions[0].userId = 2;
    if (reason === "session-epoch") f.state.sessions[0].mfaVersion = 3;
    if (reason === "factor-epoch") f.state.factors[0].version = 5;
    if (reason === "unverified") session.mfaVerified = false;
    if (reason === "proof-time") session.mfaVerifiedAt = undefined;
    if (reason === "recovery-pending") f.state.factors[0].encryptedSeed = null as any;
    if (reason === "idle") f.state.sessions[0].lastActivityAt = "2026-12-30 11:00:00.000";
    if (reason === "absolute") f.state.sessions[0].absoluteExpiresAt = sqlDate(AT);
    if (reason === "future") f.state.sessions[0].lastActivityAt = "2026-12-30 12:00:01.000";
    if (reason === "jwt-expired") session.exp = AT.getTime() / 1000;
    if (reason === "db-idle") f.setSqlClock(new Date("2026-12-30T12:55:00Z"));
    if (reason === "db-absolute") f.setSqlClock(new Date("2026-12-30T23:30:00Z"));
    await expectDenied(f, INPUT, session);
  });
  it("requires persisted epoch-zero own session even with feature flags disabled, without creating factors", async () => {
    const f = fixture(); f.state.factors.length = 0; f.state.sessions[0].mfaVersion = 0;
    vi.stubEnv("PORTAL_MFA_ENABLED", "false"); vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "false");
    await f.service.change(1, INPUT, { ...SESSION, mfaVersion: 0, mfaVerified: false, mfaVerifiedAt: undefined });
    expect(f.state.factors).toHaveLength(0);
    expect(writes(f).some(row => row.sql.includes("portal_mfa_factors"))).toBe(false);
  });
  it("rejects the actor's persisted recovery-required marker for reads and writes even when legacy MFA/session flags are disabled", async () => {
    const f = fixture(); f.state.factors[0].encryptedSeed = null as any;
    vi.stubEnv("PORTAL_MFA_ENABLED", "false"); vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "false");
    await expectDenied(f);
    await expect(f.service.status(1, 2, SESSION)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(writes(f)).toHaveLength(0);
  });
  it.each(["from `users`", "from `portal_sessions`", "commit-unknown"])("status read/commit failure is unavailable, never empty or stale success: %s", async failure => {
    const f = fixture(); f.setFailure(failure);
    await expect(f.service.status(1, 2, SESSION)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR", cause: undefined });
    expect(writes(f)).toHaveLength(0); expect(f.pool.getConnection).toHaveBeenCalledOnce();
  });
  it("preserves target forced-password and pending MFA recovery requirements", async () => {
    const f = fixture(); f.state.users[1].mustChangePassword = 1; f.state.factors[1].encryptedSeed = null as any;
    const before = structuredClone(f.state.factors); await f.service.change(1, INPUT, SESSION);
    expect(f.state.factors).toEqual(before); expect(f.state.users[1].mustChangePassword).toBe(1);
  });
  it.each(["from `users`", "from `portal_mfa_factors`", "from `management_hq_datasets`", "LOWER(TRIM(",
    "update `users`", "update `password_reset_tokens`", "update `portal_mfa_login_challenges`", "insert into `management_hq_datasets`", "cas-zero"])("fails closed and rolls back on SQL/CAS failure: %s", async failure => {
    const f = fixture(); const before = structuredClone(f.state); f.setFailure(failure);
    let error: any; try { await f.service.change(1, INPUT, SESSION); } catch (cause) { error = cause; }
    expect(error).toBeDefined(); expect(error.message).not.toMatch(/PRIVATE|user=password|internal|Agent.Old/);
    expect(error.cause).toBeUndefined(); expect(f.state).toEqual(before);
    expect(f.statements.at(-1)?.sql).toBe("rollback"); expect(f.pool.getConnection).toHaveBeenCalledOnce();
  });
  it("post-write session expiry rolls back email, invalidations and audit", async () => {
    const f = fixture(); const before = structuredClone(f.state);
    f.afterAudit(() => { f.setClock(new Date("2026-12-30T12:55:00Z")); });
    await expect(f.service.change(1, INPUT, SESSION)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.state).toEqual(before); expect(f.statements.at(-1)?.sql).toBe("rollback");
  });
  it("post-write persisted-session revocation rolls back every permitted write", async () => {
    const f = fixture(); const before = structuredClone(f.state);
    f.afterAudit(() => { f.state.sessions[0].revokedAt = sqlDate(AT) as any; });
    await expect(f.service.change(1, INPUT, SESSION)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.state).toEqual(before); expect(f.statements.at(-1)?.sql).toBe("rollback");
  });
  it("does not report success or retry an uncertain commit; explicit exact reconciliation may succeed", async () => {
    const f = fixture(); f.setFailure("commit-unknown");
    await expect(f.service.change(1, INPUT, SESSION)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(f.state.users[1].email).toBe(INPUT.newEmail); expect(f.state.datasets).toHaveLength(1);
    expect(f.statements.filter(row => row.sql === "commit")).toHaveLength(1);
    expect(f.pool.getConnection).toHaveBeenCalledOnce();
    f.setFailure(""); f.statements.length = 0;
    expect((await f.service.change(1, INPUT, SESSION)).email).toBe(INPUT.newEmail); expect(writes(f)).toHaveLength(0);
  });
  it("fails closed on malformed audit or status, absent database, and never leaks private causes", async () => {
    const f = fixture(); await f.service.change(1, INPUT, SESSION); f.state.datasets[0].state.secret = "PRIVATE";
    await expect(f.service.change(1, INPUT, SESSION)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    f.state.users[1].email = "invalid";
    await expect(f.service.status(1, 2, SESSION)).rejects.toBeDefined();
    for (const getDb of [async () => null, async () => { throw new Error("PRIVATE host=password"); }]) {
      const service = createAgentLoginEmailService({ getDb });
      await expect(service.status(1, 2, SESSION)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR", cause: undefined });
    }
  });
  it.each([{ identityConfirmed: false }, { reason: "short" }, { reason: "long enough\nline break" }, { requestId: "bad" },
    { extra: true }, { targetId: -1 }, { newEmail: "invalid" }, { newEmail: INPUT.expectedEmail.toLowerCase() }])("strictly rejects malformed direct-service input %j", async patch => {
    const f = fixture(); await expectDenied(f, { ...INPUT, ...patch } as any);
    expect(f.pool.getConnection).not.toHaveBeenCalled();
  });
});
