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
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { SQL } from "drizzle-orm";
import {
  getTableConfig,
  MySqlDialect,
  type AnyMySqlTable,
} from "drizzle-orm/mysql-core";
import { SignJWT, decodeJwt } from "jose";
import * as schema from "../drizzle/schema";
import { COOKIE_NAME } from "../shared/const";
const external = vi.hoisted(() => ({
  db: vi.fn(),
  pool: vi.fn(),
  byId: vi.fn(),
  byOpenId: vi.fn(),
  upsert: vi.fn(),
}));
vi.mock("./db", async original => ({
  ...(await original<any>()),
  getDb: external.db,
  getRawDbPool: external.pool,
  getUserById: external.byId,
  getUserByOpenId: external.byOpenId,
  upsertUser: external.upsert,
}));
vi.mock("./_core/env", () => ({
  ENV: {
    appId: "support-native-fixture",
    cookieSecret: "only-synthetic-support-jwt-secret-123456789",
    oAuthServerUrl: "https://auth.invalid",
    isProduction: true,
  },
}));
import { sdk } from "./_core/sdk";
import { appRouter } from "./routers";
import { oauth2Router } from "./oauth2-server";
import { portalSessionIdHash } from "./portal-session-service";
import { createSupportImpersonationService } from "./support-impersonation-service";
import { createDrizzleSupportImpersonationStore } from "./support-impersonation-store";
import { createPortalHandoffToken } from "./mfa-handoff";
import { router, publicProcedure, protectedProcedure } from "./_core/trpc";
const enabled = process.env.SUPPORT_IMPERSONATION_ISOLATED_SQL_TEST === "1";
const tables = [
  "users",
  "mfaFactors",
  "mfaRecoveryCodes",
  "mfaAuditEvents",
  "mfaLoginChallenges",
  "portalSessions",
  "agentRecordMerges",
  "managementHqDatasets",
  "businessStaffMemberships",
  "oauthClients",
  "oauthCodes",
] as const;
const quote = (value: string) => "`" + value.replaceAll("`", "``") + "`";
function createTable(table: AnyMySqlTable): string {
  const config = getTableConfig(table);
  const dialect = new MySqlDialect();
  const columns = config.columns.map(column => {
    let text = `${quote(column.name)} ${column.getSQLType()}`;
    if (column.notNull) text += " NOT NULL";
    if ((column as any).autoIncrement) text += " AUTO_INCREMENT";
    if (column.primary) text += " PRIMARY KEY";
    if (column.isUnique) text += " UNIQUE";
    if (column.default !== undefined && !(column as any).autoIncrement) {
      const value = column.default;
      if (value instanceof SQL) {
        const precision = column
          .getSQLType()
          .match(/^timestamp\((\d+)\)$/i)?.[1];
        const expression = dialect.sqlToQuery(value).sql;
        text +=
          " DEFAULT " +
          (precision
            ? expression.replace(
                /^(?:current_timestamp(?:\(\))?|\(now\(\)\))$/i,
                `CURRENT_TIMESTAMP(${precision})`
              )
            : expression);
      } else if (typeof value === "boolean")
        text += " DEFAULT " + Number(value);
      else if (typeof value === "number") text += " DEFAULT " + value;
      else if (typeof value === "string")
        text += " DEFAULT '" + value.replaceAll("'", "''") + "'";
      else
        throw new Error(
          "Unsupported fixture default: " + config.name + "." + column.name
        );
    }
    return text;
  });
  for (const key of config.primaryKeys)
    columns.push(
      `PRIMARY KEY (${key.columns.map(c => quote(c.name)).join(",")})`
    );
  for (const unique of config.uniqueConstraints)
    columns.push(
      `UNIQUE (${unique.columns.map(c => quote(c.name)).join(",")})`
    );
  for (const index of config.indexes) {
    const names = index.config.columns.map(c => (c as any).name);
    if (!names.every(name => typeof name === "string"))
      throw new Error("Unsupported fixture index");
    columns.push(
      `${index.config.unique ? "UNIQUE " : ""}KEY ${quote(index.config.name)} (${names.map(quote).join(",")})`
    );
  }
  return `CREATE TABLE ${quote(config.name)} (${columns.join(",")})`;
}

describe.runIf(enabled)(
  "real empty-loopback support delegation SQL/SDK/routes",
  () => {
    let pool: mysql.Pool;
    let db: ReturnType<typeof drizzle>;
    const query = async (s: string, p: any[] = []) =>
      (await pool.execute(s, p))[0] as any[];
    const req = (
      token?: string,
      backup?: string,
      origin = "https://portal.thejltgroup.co.uk"
    ) =>
      ({
        protocol: "https",
        headers: {
          origin,
          cookie: [
            token ? `${COOKIE_NAME}=${token}` : "",
            backup ? `app_session_admin_backup=${backup}` : "",
          ]
            .filter(Boolean)
            .join("; "),
        },
      }) as any;
    const context = (token?: string, user: any = null, backup?: string) => {
      const res = { setHeader: vi.fn(), cookie: vi.fn(), clearCookie: vi.fn() };
      const ctx = { req: req(token, backup), res: res as any, user };
      return { ctx, res, api: appRouter.createCaller(ctx) };
    };
    const account = async (id: number) =>
      (
        await db
          .select()
          .from(schema.users)
          .where((await import("drizzle-orm")).eq(schema.users.id, id))
      )[0];
    const mint = (claims: Record<string, unknown>) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .sign(
          new TextEncoder().encode(
            "only-synthetic-support-jwt-secret-123456789"
          )
        );
    const own = () =>
      sdk.createSessionToken("fictional-support-1", {
        mfaVersion: 3,
        mfaVerified: true,
      });
    async function start() {
      const parent = await own();
      const c = context(parent, await account(1));
      await c.api.users.impersonate({ userId: 2 });
      const child = c.res.cookie.mock.calls.find(
        c => c[0] === COOKIE_NAME
      )![1] as string;
      return { parent, child, claims: decodeJwt(child), c };
    }
    beforeAll(async () => {
      expect(process.env.MANUS_WEBDEV_TEST_ACTIVE).toBe("1");
      const url = new URL(process.env.DATABASE_URL!);
      expect(["localhost", "127.0.0.1", "[::1]"]).toContain(url.hostname);
      expect(url.pathname).toBe("/support_impersonation_fixture");
      for (const key of [
        "RESEND_API_KEY",
        "SMTP_PASS",
        "DATABASE_READ_URL",
        "GOCARDLESS_ACCESS_TOKEN",
      ])
        expect(process.env[key]).toBeUndefined();
      pool = mysql.createPool({
        uri: url.toString(),
        connectionLimit: 8,
        timezone: "Z",
        multipleStatements: false,
      });
      expect(await query("SHOW TABLES")).toEqual([]);
      for (const name of tables) await pool.query(createTable(schema[name]));
      db = drizzle(pool);
      external.db.mockResolvedValue(db);
      external.pool.mockResolvedValue(pool);
      external.byId.mockImplementation(account);
      external.byOpenId.mockImplementation(
        async (openId: string) =>
          (
            await db
              .select()
              .from(schema.users)
              .where(
                (await import("drizzle-orm")).eq(schema.users.openId, openId)
              )
          )[0]
      );
    }, 30_000);
    afterAll(async () => {
      if (pool) await pool.end();
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });
    beforeEach(async () => {
      external.db.mockResolvedValue(db);
      external.pool.mockResolvedValue(pool);
      external.byId.mockImplementation(account);
      external.byOpenId.mockImplementation(
        async (openId: string) =>
          (
            await db
              .select()
              .from(schema.users)
              .where(
                (await import("drizzle-orm")).eq(schema.users.openId, openId)
              )
          )[0]
      );
      vi.stubEnv("PORTAL_MFA_ENCRYPTION_KEY", "ab".repeat(32));
      for (const name of tables)
        await pool.query(
          `TRUNCATE TABLE ${quote(getTableConfig(schema[name]).name)}`
        );
      vi.stubEnv("PORTAL_MFA_ENABLED", "true");
      vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "true");
      for (const [id, role] of [
        [1, "super_admin"],
        [2, "agent"],
        [3, "admin"],
        [4, "super_admin"],
      ]) {
        await query(
          "INSERT INTO users(id,openId,name,email,role,isActive,portalStatus,mustChangePassword,loginMethod) VALUES(?,?,?,?,?,1,'active',0,'password')",
          [
            id,
            `fictional-support-${id}`,
            `Fictional ${id}`,
            `fictional${id}@example.test`,
            role,
          ]
        );
        await query(
          "INSERT INTO portal_mfa_factors(userId,enabled,version,encryptedSeed) VALUES(?,?,?,?)",
          [
            id,
            id !== 3,
            id === 3 ? 0 : 3,
            id === 3 ? null : "synthetic-encrypted-factor-not-a-real-secret",
          ]
        );
      }
    });
    it("supports an enabled-MFA human agent with target proof false, exact parent clock, audit hashes and safe metadata", async () => {
      const { parent, child, claims } = await start();
      const p = decodeJwt(parent);
      expect(claims).toMatchObject({
        mfaVerified: false,
        mfaVersion: 3,
        impersonatedBy: 1,
        impersonatorMfaVersion: 3,
        supportImpersonation: {
          mode: "staff_support_v1",
          parentSessionId: p.sessionId,
          parentExpiresAt: p.exp,
          parentMfaVerifiedAt: p.mfaVerifiedAt,
          parentMfaVerified: true,
        },
      });
      expect(claims.mfaVerifiedAt).toBeUndefined();
      expect(Number(claims.exp) - Number(claims.iat)).toBeLessThanOrEqual(
        4 * 60 * 60
      );
      await expect(sdk.authenticateRequest(req(child))).resolves.toMatchObject({
        id: 2,
      });
      const c = context(child, await account(2));
      const me = await c.api.auth.me();
      expect(me).toHaveProperty("supportImpersonation", {
        mode: "staff_support_v1",
        actorId: 1,
        targetId: 2,
        targetName: "Fictional 2",
      });
      const records = await query("SELECT state FROM management_hq_datasets");
      const audit =
        typeof records[0].state === "string"
          ? JSON.parse(records[0].state)
          : records[0].state;
      expect(audit).toMatchObject({
        reason: "CRM account support",
        event: "started",
        actorId: 1,
        targetId: 2,
        actorEpoch: 3,
        targetEpoch: 3,
      });
      expect(JSON.stringify(audit)).not.toContain(claims.sessionId as string);
      expect(JSON.stringify(audit)).not.toContain(p.sessionId as string);
      expect(JSON.stringify(me)).not.toContain("Session");
      const before = await query(
        "SELECT lastActivityAt FROM portal_sessions ORDER BY userId"
      );
      for (let i = 0; i < 2; i++) await c.api.portalSession.status();
      expect(
        await query(
          "SELECT lastActivityAt FROM portal_sessions ORDER BY userId"
        )
      ).toEqual(before);
    });
    it("normal agent access still requires own MFA and legacy impersonation cannot acquire an exception", async () => {
      await expect(
        sdk.createSessionToken("fictional-support-2")
      ).rejects.toThrow();
      await expect(
        sdk.createSessionToken("fictional-support-2", {
          mfaVersion: 3,
          mfaVerified: true,
          impersonatedBy: 1,
          impersonatorMfaVersion: 3,
        })
      ).rejects.toThrow();
      const p = decodeJwt(await own());
      const forged = await mint({
        ...p,
        openId: "fictional-support-2",
        impersonatedBy: 1,
        impersonatorMfaVersion: 3,
      });
      await expect(sdk.authenticateRequest(req(forged))).rejects.toThrow();
    });
    it.each(["inactive", "role", "merge", "mustChange", "recovery", "epoch"])(
      "fresh target %s blocks existing support access and new issuance",
      async reason => {
        const { child, parent } = await start();
        if (reason === "inactive")
          await query("UPDATE users SET isActive=0 WHERE id=2");
        if (reason === "role")
          await query("UPDATE users SET role='super_admin' WHERE id=2");
        if (reason === "mustChange")
          await query("UPDATE users SET mustChangePassword=1 WHERE id=2");
        if (reason === "merge")
          await query(
            "INSERT INTO agent_record_merges(sourceUserId,primaryUserId,actorId,reason,previewDigest,manifestJson) VALUES(2,3,1,'fixture','fixture','{}')"
          );
        if (reason === "recovery")
          await query(
            "UPDATE portal_mfa_factors SET encryptedSeed=NULL WHERE userId=2"
          );
        if (reason === "epoch")
          await query("UPDATE portal_mfa_factors SET version=4 WHERE userId=2");
        await expect(sdk.authenticateRequest(req(child))).rejects.toThrow();
        if (reason !== "epoch")
          await expect(
            context(parent, await account(1)).api.users.impersonate({
              userId: 2,
            })
          ).rejects.toThrow();
      }
    );
    it.each([
      "inactive",
      "role",
      "merge",
      "mustChange",
      "recovery",
      "epoch",
      "revoked",
      "idle",
      "expired",
    ])(
      "fresh actor/parent %s invalidates delegation without touching or revival",
      async reason => {
        const { child, parent } = await start();
        if (reason === "inactive")
          await query("UPDATE users SET isActive=0 WHERE id=1");
        if (reason === "role")
          await query("UPDATE users SET role='admin' WHERE id=1");
        if (reason === "mustChange")
          await query("UPDATE users SET mustChangePassword=1 WHERE id=1");
        if (reason === "merge")
          await query(
            "INSERT INTO agent_record_merges(sourceUserId,primaryUserId,actorId,reason,previewDigest,manifestJson) VALUES(1,3,4,'fixture','fixture','{}')"
          );
        if (reason === "recovery")
          await query(
            "UPDATE portal_mfa_factors SET encryptedSeed=NULL WHERE userId=1"
          );
        if (reason === "epoch")
          await query("UPDATE portal_mfa_factors SET version=4 WHERE userId=1");
        if (reason === "revoked")
          await query(
            "UPDATE portal_sessions SET revokedAt=CURRENT_TIMESTAMP(3) WHERE userId=1"
          );
        if (reason === "idle")
          await query(
            "UPDATE portal_sessions SET issuedAt=DATE_SUB(CURRENT_TIMESTAMP(3),INTERVAL 2 HOUR),lastActivityAt=DATE_SUB(CURRENT_TIMESTAMP(3),INTERVAL 61 MINUTE) WHERE userId=1"
          );
        if (reason === "expired")
          await query(
            "UPDATE portal_sessions SET absoluteExpiresAt=DATE_SUB(CURRENT_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE userId=1"
          );
        await expect(sdk.authenticateRequest(req(child))).rejects.toThrow();
        const c = context(child, await account(2));
        expect(await c.api.portalSession.status()).toMatchObject({
          authenticated: false,
          supportImpersonation: true,
        });
        const before = await query(
          "SELECT lastActivityAt FROM portal_sessions ORDER BY userId"
        );
        await expect(c.api.portalSession.activity()).rejects.toThrow();
        expect(
          await query(
            "SELECT lastActivityAt FROM portal_sessions ORDER BY userId"
          )
        ).toEqual(before);
        await expect(
          context(parent, await account(1)).api.users.impersonate({ userId: 2 })
        ).rejects.toThrow();
      }
    );
    it.each(["PORTAL_MFA_ENABLED", "PORTAL_SESSION_CONTROLS_ENABLED"])(
      "cold %s fails closed but exact logout revocation still works",
      async flag => {
        const { parent, child } = await start();
        const unrelated = await sdk.createSessionToken("fictional-support-2", {
          mfaVersion: 3,
          mfaVerified: true,
        });
        vi.stubEnv(flag, "false");
        await expect(sdk.authenticateRequest(req(child))).rejects.toThrow();
        expect(await context(child).api.portalSession.status()).toMatchObject({
          authenticated: false,
          supportImpersonation: true,
        });
        await context(child, null, parent).api.auth.logout();
        const rows = await query(
          "SELECT sessionIdHash,revokedAt FROM portal_sessions"
        );
        expect(rows.filter(r => r.revokedAt)).toHaveLength(2);
        expect(
          rows.find(
            r =>
              r.sessionIdHash ===
              portalSessionIdHash(decodeJwt(unrelated).sessionId as string)
          ).revokedAt
        ).toBeNull();
      }
    );
    it("bounded duration preserves parent JWT and absolute deadlines instead of restarting its clock", async () => {
      const at = new Date(Date.now() - 10 * 60_000);
      const id = "P".repeat(43);
      const exp = Math.floor((Date.now() + 25 * 60_000) / 1000);
      await query(
        "INSERT INTO portal_sessions(sessionIdHash,userId,mfaVersion,issuedAt,absoluteExpiresAt,lastActivityAt) VALUES(?,1,3,?,?,?)",
        [portalSessionIdHash(id), at, new Date(exp * 1000), at]
      );
      const token = await mint({
        openId: "fictional-support-1",
        appId: "support-native-fixture",
        name: "Fictional 1",
        purpose: "portal_session",
        iss: "jlt-portal-session",
        aud: "support-native-fixture",
        mfaVersion: 3,
        mfaVerified: true,
        mfaVerifiedAt: Math.floor(at.getTime() / 1000),
        iat: Math.floor(at.getTime() / 1000),
        exp,
        sessionId: id,
      });
      const c = context(token, await account(1));
      await c.api.users.impersonate({ userId: 2 });
      const child = decodeJwt(c.res.cookie.mock.calls[0][1]);
      expect(child.exp).toBe(exp);
      expect(child.supportImpersonation).toHaveProperty(
        "parentMfaVerifiedAt",
        Math.floor(at.getTime() / 1000)
      );
      const status = await context(
        c.res.cookie.mock.calls[0][1],
        await account(2)
      ).api.portalSession.status();
      expect(status.expiresAt).toEqual(new Date(exp * 1000));
      expect(status.idleExpiresAt).toEqual(new Date(exp * 1000));
    });
    it("activity atomically touches live child and parent and never extends absolute expiry", async () => {
      const { child } = await start();
      const before = await query(
        "SELECT absoluteExpiresAt FROM portal_sessions ORDER BY userId"
      );
      const svc = createSupportImpersonationService({
        store: createDrizzleSupportImpersonationStore(async () => db),
        now: () => new Date(Date.now() + 40_000),
      });
      await query("UPDATE portal_sessions SET lastActivityAt=issuedAt");
      await svc.activity(2, (await sdk.verifySession(child))!);
      expect(
        await query(
          "SELECT absoluteExpiresAt FROM portal_sessions ORDER BY userId"
        )
      ).toEqual(before);
    });
    it("audit insert failure rolls back child, fails closed, and emits no cookies", async () => {
      const parent = await own();
      await query(
        "RENAME TABLE management_hq_datasets TO hidden_support_audit"
      );
      try {
        const c = context(parent, await account(1));
        await expect(c.api.users.impersonate({ userId: 2 })).rejects.toThrow();
        expect(c.res.cookie).not.toHaveBeenCalled();
        expect(await query("SELECT userId FROM portal_sessions")).toEqual([
          { userId: 1 },
        ]);
      } finally {
        await query(
          "RENAME TABLE hidden_support_audit TO management_hq_datasets"
        );
      }
    });
    it("dead-target public exit restores only original parent and remaining original expiry, auditing and revoking child", async () => {
      const { parent, child } = await start();
      await query("UPDATE users SET isActive=0 WHERE id=2");
      const c = context(child, null, parent);
      await expect(c.api.users.stopImpersonating()).resolves.toEqual({
        success: true,
      });
      expect(c.res.clearCookie.mock.calls.map(c => c[0])).toEqual([
        COOKIE_NAME,
        "app_session_admin_backup",
        "is_impersonating",
      ]);
      expect(c.res.cookie.mock.calls[0][1]).toBe(parent);
      expect(c.res.cookie.mock.calls[0][2].maxAge).toBeLessThanOrEqual(
        Number(decodeJwt(parent).exp) * 1000 - Date.now() + 100
      );
      const rows = await query(
        "SELECT userId,revokedAt FROM portal_sessions ORDER BY userId"
      );
      expect(rows[0].revokedAt).toBeNull();
      expect(rows[1].revokedAt).not.toBeNull();
      expect(
        await query(
          "SELECT datasetId FROM management_hq_datasets WHERE datasetId LIKE '%:exited'"
        )
      ).toHaveLength(1);
    });
    it("mismatched backup or revoked parent clears all cookies, denies restore, and revokes only child", async () => {
      const { parent, child } = await start();
      const other = await sdk.createSessionToken("fictional-support-4", {
        mfaVersion: 3,
        mfaVerified: true,
      });
      const c = context(child, null, other);
      await expect(c.api.users.stopImpersonating()).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect(c.res.clearCookie).toHaveBeenCalledTimes(3);
      expect(c.res.cookie).not.toHaveBeenCalled();
      const rows = await query(
        "SELECT userId,revokedAt FROM portal_sessions ORDER BY userId"
      );
      expect(rows.find(r => r.userId === 1).revokedAt).toBeNull();
      expect(rows.find(r => r.userId === 4).revokedAt).toBeNull();
      expect(rows.find(r => r.userId === 2).revokedAt).not.toBeNull();
      await query(
        "UPDATE portal_sessions SET revokedAt=CURRENT_TIMESTAMP(3) WHERE userId=1"
      );
      const dead = context(child, null, parent);
      await expect(dead.api.users.stopImpersonating()).rejects.toThrow();
      expect(dead.res.clearCookie).toHaveBeenCalledTimes(3);
    });
    it("tampered binding cannot revoke anyone else's parent/child even with correctly signed synthetic JWT", async () => {
      const { child } = await start();
      const unrelated = await sdk.createSessionToken("fictional-support-4", {
        mfaVersion: 3,
        mfaVerified: true,
      });
      const p = decodeJwt(child);
      const token = await mint({
        ...p,
        supportImpersonation: {
          ...(p.supportImpersonation as object),
          parentSessionId: decodeJwt(unrelated).sessionId,
        },
      });
      await expect(context(token).api.auth.logout()).rejects.toThrow();
      expect(
        (await query("SELECT revokedAt FROM portal_sessions")).every(
          r => r.revokedAt === null
        )
      ).toBe(true);
    });
    it("signed security boundary covers public, protected, MFA/passkey/support, profile, session replacement, and OAuth with flags off", async () => {
      const { child } = await start();
      const hit = vi.fn();
      const security = router({
        auth: router({
          forgotPassword: publicProcedure.mutation(hit),
          changePassword: protectedProcedure.mutation(hit),
          loginWithPassword: publicProcedure.mutation(hit),
          updateProfile: protectedProcedure.mutation(hit),
        }),
        mfa: router({ status: publicProcedure.query(hit) }),
        passkeys: router({ beginLogin: publicProcedure.mutation(hit) }),
        mfaSupport: router({ status: protectedProcedure.query(hit) }),
        crm: router({
          agentCrm: router({
            saveOnboardingProfile: protectedProcedure.mutation(hit),
            submitChangeRequest: protectedProcedure.mutation(hit),
          }),
        }),
        booking: publicProcedure.mutation(() => "business-work-allowed"),
      });
      for (const user of [null, await account(2)]) {
        const c = security.createCaller(context(child, user).ctx);
        for (const call of [
          () => c.auth.forgotPassword(),
          () => c.auth.changePassword(),
          () => c.auth.loginWithPassword(),
          () => c.auth.updateProfile(),
          () => c.mfa.status(),
          () => c.passkeys.beginLogin(),
          () => c.mfaSupport.status(),
          () => c.crm.agentCrm.saveOnboardingProfile(),
          () => c.crm.agentCrm.submitChangeRequest(),
        ])
          await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await c.booking()).toBe("business-work-allowed");
      }
      expect(hit).not.toHaveBeenCalled();
      vi.stubEnv("PORTAL_MFA_ENABLED", "false");
      for (const purpose of ["oauth-code", "orbit-sso"] as const)
        await expect(
          createPortalHandoffToken(purpose, 2, req(child))
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
    it("actual OAuth authorize cannot mint a code for support cookies even when MFA flag is off", async () => {
      const { child } = await start();
      await query(
        "INSERT INTO oauth_clients(clientId,clientSecretHash,clientSecretPrefix,createdById,name,redirectUri,isActive) VALUES('synthetic-client','synthetic-hash','synthetic',1,'Synthetic','https://example.test/callback',1)"
      );
      const handler = (oauth2Router as any).stack.find(
        (layer: any) => layer.route?.path === "/authorize"
      ).route.stack[0].handle;
      for (const flag of ["true", "false"]) {
        vi.stubEnv("PORTAL_MFA_ENABLED", flag);
        const response: any = {
          status: vi.fn().mockReturnThis(),
          send: vi.fn(),
          redirect: vi.fn(),
          setHeader: vi.fn(),
        };
        const request = {
          ...req(child),
          query: {
            client_id: "synthetic-client",
            redirect_uri: "https://example.test/callback",
            response_type: "code",
            state: "fixture",
          },
          originalUrl: "/api/oauth2/authorize",
        };
        await handler(request, response);
        expect(await query("SELECT code FROM oauth_codes")).toEqual([]);
        expect(response.redirect).toHaveBeenCalled();
      }
    });
    it("legacy non-MFA admin impersonation and public exit remain available, while MFA admins/super admins are denied", async () => {
      const parent = await own();
      const c = context(parent, await account(1));
      await c.api.users.impersonate({ userId: 3 });
      const child = c.res.cookie.mock.calls[0][1];
      expect(decodeJwt(child).supportImpersonation).toBeUndefined();
      await expect(sdk.authenticateRequest(req(child))).resolves.toMatchObject({
        id: 3,
      });
      await expect(
        context(child, null, parent).api.users.stopImpersonating()
      ).resolves.toEqual({ success: true });
      await query(
        "UPDATE portal_mfa_factors SET enabled=1,encryptedSeed='synthetic',version=3 WHERE userId=3"
      );
      await expect(
        context(parent, await account(1)).api.users.impersonate({ userId: 3 })
      ).rejects.toThrow();
      await expect(
        context(parent, await account(1)).api.users.impersonate({ userId: 4 })
      ).rejects.toThrow();
    });
    it.each(["false-proof", "no-factor", "readonly"])(
      "staff %s cannot issue support or fabricate MFA assurance",
      async reason => {
        const ownToken = await own();
        let token = ownToken;
        if (reason === "false-proof")
          token = await mint({
            ...decodeJwt(ownToken),
            mfaVerified: false,
            mfaVerifiedAt: undefined,
          });
        if (reason === "no-factor") {
          await query(
            "UPDATE portal_mfa_factors SET enabled=0,encryptedSeed=NULL WHERE userId=1"
          );
          token = await sdk.createSessionToken("fictional-support-1", {
            mfaVersion: 3,
          });
        }
        if (reason === "readonly")
          await query(
            "UPDATE users SET email='1t0pbsh3@mail.grokbot.com' WHERE id=1"
          );
        const c = context(token, await account(1));
        await expect(c.api.users.impersonate({ userId: 2 })).rejects.toThrow();
        expect(c.res.cookie).not.toHaveBeenCalled();
        expect(
          await query("SELECT userId FROM portal_sessions WHERE userId=2")
        ).toEqual([]);
      }
    );
    it("parent row absolute limit can be earlier than its JWT and is never reset by child issuance", async () => {
      const parent = await own();
      const exp = Math.floor(Date.now() / 1000) + 900;
      await query(
        "UPDATE portal_sessions SET absoluteExpiresAt=? WHERE userId=1",
        [new Date(exp * 1000)]
      );
      const c = context(parent, await account(1));
      await c.api.users.impersonate({ userId: 2 });
      const child = c.res.cookie.mock.calls[0][1];
      expect(decodeJwt(child).exp).toBe(exp);
      expect(decodeJwt(child).supportImpersonation).toHaveProperty(
        "parentExpiresAt",
        decodeJwt(parent).exp
      );
      expect(
        await context(child, await account(2)).api.portalSession.status()
      ).toMatchObject({ authenticated: true, expiresAt: new Date(exp * 1000) });
    });
    it.each(["idle", "absolute", "revoked"])(
      "dead child %s is not revived by status/activity and still permits bound-parent exit",
      async reason => {
        const { child, parent } = await start();
        if (reason === "idle")
          await query(
            "UPDATE portal_sessions SET issuedAt=DATE_SUB(CURRENT_TIMESTAMP(3),INTERVAL 2 HOUR),lastActivityAt=DATE_SUB(CURRENT_TIMESTAMP(3),INTERVAL 61 MINUTE) WHERE userId=2"
          );
        if (reason === "absolute")
          await query(
            "UPDATE portal_sessions SET absoluteExpiresAt=DATE_SUB(CURRENT_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE userId=2"
          );
        if (reason === "revoked")
          await query(
            "UPDATE portal_sessions SET revokedAt=CURRENT_TIMESTAMP(3) WHERE userId=2"
          );
        await expect(sdk.authenticateRequest(req(child))).rejects.toThrow();
        const c = context(child, await account(2));
        expect(await c.api.portalSession.status()).toMatchObject({
          authenticated: false,
          supportImpersonation: true,
        });
        await expect(c.api.portalSession.activity()).rejects.toThrow();
        // Use real persisted unchanged binding for exit: changing absolute/issued fields violates exact signed-child audit, correctly requiring own sign-in.
        const exit = context(child, null, parent);
        if (reason === "revoked")
          await expect(exit.api.users.stopImpersonating()).resolves.toEqual({
            success: true,
          });
        else {
          await expect(exit.api.users.stopImpersonating()).rejects.toThrow();
          expect(exit.res.clearCookie).toHaveBeenCalledTimes(3);
        }
      }
    );
    it("naturally expired signed child restores original parent only while its own idle clock remains live", async () => {
      const { child, parent } = await start();
      const service = createSupportImpersonationService({
        store: createDrizzleSupportImpersonationStore(async () => db),
        now: () => new Date(Number(decodeJwt(child).exp) * 1000 + 1),
      });
      const session = (await sdk.verifySession(child))!;
      await expect(service.status(2, session)).rejects.toThrow();
      await expect(service.activity(2, session)).rejects.toThrow();
      // A synthetic genuine parent activity event just before future expiry, not a child/polling refresh.
      await query(
        "UPDATE portal_sessions SET lastActivityAt=? WHERE userId=1",
        [new Date(Number(decodeJwt(child).exp) * 1000 - 60_000)]
      );
      expect(
        await service.finish(
          2,
          session,
          "exited",
          await sdk.verifySession(parent)
        )
      ).toBe(true);
      expect(
        (await query("SELECT revokedAt FROM portal_sessions WHERE userId=2"))[0]
          .revokedAt
      ).not.toBeNull();
    });
    it("missing storage fails closed during access; public exit clears all credentials before asking for own sign-in", async () => {
      const { parent, child } = await start();
      external.db.mockResolvedValue(null);
      await expect(sdk.authenticateRequest(req(child))).rejects.toThrow();
      const c = context(child, null, parent);
      await expect(c.api.users.stopImpersonating()).rejects.toThrow();
      expect(c.res.clearCookie).toHaveBeenCalledTimes(3);
      expect(c.res.cookie).not.toHaveBeenCalled();
    });
    it("cross-origin and nested issuance never insert child or set cookies", async () => {
      const { child } = await start();
      const c = context(child, await account(2));
      await expect(c.api.users.impersonate({ userId: 3 })).rejects.toThrow();
      expect(c.res.cookie).not.toHaveBeenCalled();
      const parent = await own();
      const bad = context(parent, await account(1));
      bad.ctx.req.headers.origin = "https://evil.invalid";
      await expect(
        bad.api.users.impersonate({ userId: 2 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(bad.res.cookie).not.toHaveBeenCalled();
    });
  }
);
