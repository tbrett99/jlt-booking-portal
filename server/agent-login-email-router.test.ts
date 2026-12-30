import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import { SignJWT } from "jose";
import { COOKIE_NAME } from "../shared/const";
import { agentLoginEmailChangeResultSchema } from "../shared/agent-login-email";
import { emptyMfaFactor } from "./mfa-store";
import { portalSessionIdHash } from "./portal-session-service";
import { createAgentLoginEmailService } from "./agent-login-email-service";
import type { PortalSession } from "./mfa-session";
import type { TrpcContext } from "./_core/context";

// Only external reads/authentication persistence are doubled. The service, SQL
// builders/transaction implementation, session-record validator and router run unchanged.
const boundary = vi.hoisted(() => ({
  getDb: vi.fn(), byId: vi.fn(), byOpenId: vi.fn(), mfaState: vi.fn(), persisted: vi.fn(),
}));
vi.mock("./db", () => ({ getDb: boundary.getDb, getUserById: boundary.byId, getUserByOpenId: boundary.byOpenId }));
vi.mock("./_core/env", () => ({ ENV: {
  appId: "offline-login-email", cookieSecret: "offline-login-email-secret-not-production",
  oAuthServerUrl: "https://example.invalid",
} }));
vi.mock("./business-staff-access", () => ({
  assertBusinessStaffRouteAllowed: vi.fn(async () => {}),
  getBusinessStaffAuthority: vi.fn(async () => ({ managed: false })),
}));
vi.mock("./agent-merge-identity", () => ({ assertAgentNotMerged: vi.fn(async () => {}) }));
vi.mock("./mfa-service", async original => ({
  ...(await original<typeof import("./mfa-service")>()), readMfaState: boundary.mfaState,
}));
vi.mock("./portal-session-service", async original => ({
  ...(await original<typeof import("./portal-session-service")>()),
  portalSessionService: { assertAuthenticated: boundary.persisted },
}));
import { router } from "./_core/trpc";
import { mfaSupportRouter } from "./mfa-support-router";
const routes = router({ mfaSupport: mfaSupportRouter });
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
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AT);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("PORTAL_MFA_ENABLED", "true");
  vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "true");
  vi.stubEnv("PORTAL_MFA_ALLOWED_ORIGINS", ORIGIN);
  boundary.persisted.mockResolvedValue(undefined);
  boundary.mfaState.mockResolvedValue({ enabled: true, version: 4, recoveryRequired: false });
  boundary.byId.mockResolvedValue({ ...account(1), isActive: true, mustChangePassword: false });
  boundary.byOpenId.mockResolvedValue({ ...account(1), isActive: true, mustChangePassword: false });
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Live HTTP forbidden"); }));
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function context(claims: Record<string, unknown> = {}, user: any = { ...account(1), isActive: true, mustChangePassword: false }): Promise<TrpcContext> {
  const jwt = await new SignJWT({ ...SESSION, mfaVerifiedAt: Math.floor(Date.now() / 1000), ...claims })
    .setProtectedHeader({ alg: "HS256" }).setIssuer("jlt-portal-session").setAudience("offline-login-email")
    .setExpirationTime("5m").sign(new TextEncoder().encode("offline-login-email-secret-not-production"));
  return { user, req: { headers: { cookie: `${COOKIE_NAME}=${jwt}`, origin: ORIGIN }, protocol: "https",
    hostname: "portal.thejltgroup.co.uk", ip: "192.0.2.10", socket: {} },
    res: { setHeader: vi.fn(), cookie: vi.fn(), clearCookie: vi.fn() } } as any;
}
describe("actual login-email support routes with real service and SQL boundary", () => {
  it("uses own signed session, fresh administrator and persisted-session guard, strict selected status and mutation", async () => {
    const f = fixture(); boundary.getDb.mockResolvedValue(f.db); const ctx = await context();
    const caller = routes.createCaller(ctx).mfaSupport;
    expect(await caller.loginEmailStatus({ targetId: 2 })).toEqual({ actorId: 1, targetId: 2, name: "Agent", email: INPUT.expectedEmail });
    expect(await caller.changeLoginEmail(INPUT)).toMatchObject({ actorId: 1, targetId: 2, previousEmail: INPUT.expectedEmail, email: INPUT.newEmail });
    expect(boundary.persisted).toHaveBeenCalledTimes(2);
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Pragma", "no-cache");
    expect(ctx.res.cookie).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });
  it.each([undefined, "https://evil.example", "https://portal.thejltgroup.co.uk.evil.example"])("rejects mutation origin %s before DB I/O", async origin => {
    const ctx = await context(); ctx.req.headers.origin = origin;
    await expect(routes.createCaller(ctx).mfaSupport.changeLoginEmail(INPUT)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(boundary.getDb).not.toHaveBeenCalled();
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
  });
  it.each(["anonymous", "unsigned", "impersonation", "expired-impersonation", "wrong-actor", "stale-epoch", "unverified", "revoked", "read-only", "bot", "fresh-role", "fresh-inactive"])("denies router boundary %s before email service I/O", async reason => {
    let claims: Record<string, unknown> = {};
    if (reason === "impersonation" || reason === "expired-impersonation") claims = { impersonatedBy: 99, impersonatorMfaVersion: 4 };
    if (reason === "wrong-actor") claims.openId = "other";
    if (reason === "stale-epoch") claims.mfaVersion = 3;
    if (reason === "unverified") claims.mfaVerified = false;
    const ctx = await context(claims);
    if (reason === "anonymous") ctx.user = null;
    if (reason === "unsigned") ctx.req.headers.cookie = `${COOKIE_NAME}=unsigned`;
    if (reason === "read-only") ctx.user!.email = "1t0pbsh3@mail.grokbot.com";
    if (reason === "bot") (ctx.user as any).isCron = true;
    if (reason === "fresh-role") boundary.byId.mockResolvedValue({ ...account(1), role: "agent", isActive: true, mustChangePassword: false });
    if (reason === "fresh-inactive") boundary.byId.mockResolvedValue({ ...account(1), isActive: false, mustChangePassword: false });
    if (reason === "revoked") boundary.persisted.mockRejectedValue(new Error("PRIVATE persisted-session failure"));
    if (reason === "expired-impersonation") {
      const token = await new SignJWT({ ...SESSION, mfaVerifiedAt: AT.getTime() / 1000, impersonatedBy: 99, impersonatorMfaVersion: 4 })
        .setProtectedHeader({ alg: "HS256" }).setIssuer("jlt-portal-session").setAudience("offline-login-email")
        .setExpirationTime(AT.getTime() / 1000 - 1).sign(new TextEncoder().encode("offline-login-email-secret-not-production"));
      ctx.req.headers.cookie = `${COOKIE_NAME}=${token}`;
    }
    for (const call of [() => routes.createCaller(ctx).mfaSupport.loginEmailStatus({ targetId: 2 }),
      () => routes.createCaller(ctx).mfaSupport.changeLoginEmail(INPUT)]) {
      const error = await call().catch(error => error);
      expect(error).toHaveProperty("code"); expect(error.message).not.toContain("PRIVATE");
    }
    expect(boundary.getDb).not.toHaveBeenCalled();
  });
  it("rejects additional/malformed route fields before SQL and sets no-store before validation", async () => {
    const ctx = await context(); const caller = routes.createCaller(ctx).mfaSupport;
    await expect(caller.loginEmailStatus({ targetId: 2, actorId: 1 } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const patch of [{ requestId: "bad" }, { expectedEmail: "invalid" }, { identityConfirmed: false }, { extra: "PRIVATE" }])
      await expect(caller.changeLoginEmail({ ...INPUT, ...patch } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(boundary.getDb).not.toHaveBeenCalled();
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
  });
  it("rechecks fresh SQL actor/session after the outer authentication succeeded", async () => {
    const f = fixture(); f.state.factors[0].version = 5; boundary.getDb.mockResolvedValue(f.db);
    await expect(routes.createCaller(await context()).mfaSupport.changeLoginEmail(INPUT)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(boundary.persisted).toHaveBeenCalledOnce(); expect(writes(f)).toHaveLength(0);
  });
  it("sanitizes SQL failures and commit-unknown through the real route without retries", async () => {
    for (const failure of ["LOWER(TRIM(", "commit-unknown"]) {
      const f = fixture(); f.setFailure(failure); boundary.getDb.mockResolvedValue(f.db);
      const error = await routes.createCaller(await context()).mfaSupport.changeLoginEmail(INPUT).catch(error => error);
      expect(error).toMatchObject({ code: "INTERNAL_SERVER_ERROR", cause: undefined });
      expect(error.message).not.toContain("PRIVATE"); expect(f.pool.getConnection).toHaveBeenCalledOnce();
    }
  });
});
