import { describe, expect, it } from "vitest";
import { hashSync } from "bcryptjs";
import { drizzle } from "drizzle-orm/mysql2";
import { Secret, TOTP } from "otpauth";
import { createDrizzleMfaStore, emptyMfaFactor } from "./mfa-store";
import { createMfaService } from "./mfa-service";

const USER_ID = 81;
const PASSWORD = "offline-admin-password";
const PASSWORD_HASH = hashSync(PASSWORD, 4);
const AT = new Date("2026-12-09T12:00:00Z");

/** Same fake-MySQL strategy as mfa-store.test.ts: real Drizzle, no socket or select mocks. */
function fakeMysql(role: unknown) {
  const account: Record<string, unknown> = {
    id: USER_ID,
    openId: "offline-admin-81",
    email: "admin@example.test",
    isActive: 1,
    portalStatus: "active",
    mustChangePassword: 0,
    loginMethod: "password",
    tempPassword: PASSWORD_HASH,
    role,
  };
  let accountExists = true;
  let factors: Record<string, unknown>[] = [];
  let recoveries: Record<string, unknown>[] = [];
  let audits: Record<string, unknown>[] = [];
  let snapshot: {
    factors: typeof factors;
    recoveries: typeof recoveries;
    audits: typeof audits;
  };
  const statements: { sql: string; params: unknown[] }[] = [];
  const client = {
    async query(query: { sql: string } | string, params: unknown[] = []) {
      const sql = typeof query === "string" ? query : query.sql;
      statements.push({ sql, params });
      if (sql === "begin") {
        snapshot = structuredClone({ factors, recoveries, audits });
      } else if (sql === "rollback") {
        ({ factors, recoveries, audits } = snapshot);
      } else if (sql === "commit") {
        // Drizzle owns the transaction boundaries.
      } else if (sql.startsWith("select ")) {
        const table = /from `([^`]+)`/.exec(sql)![1];
        const tables: Record<string, Record<string, unknown>[]> = {
          users: accountExists && params[0] === USER_ID ? [account] : [],
          portal_mfa_factors: factors.filter(row => row.userId === params[0]),
          agent_record_merges: [],
          portal_mfa_login_challenges: [],
          portal_mfa_recovery_codes: recoveries,
          portal_mfa_audit_events: audits,
        };
        let rows = tables[table];
        if (!rows) throw new Error(`Unexpected SELECT: ${sql}`);
        if (sql.includes("limit ?") && params.at(-1) === 0) rows = [];
        if (sql.includes("count(*)"))
          return [[[rows.filter(row => !row.usedAt).length]], []];
        const columns = sql
          .slice(7, sql.indexOf(" from "))
          .split(", ")
          .map(value => /`([^`]+)`/.exec(value)![1]);
        return [rows.map(row => columns.map(column => row[column])), []];
      } else if (sql.startsWith("insert into `portal_mfa_factors`")) {
        if (!factors.some(row => row.userId === params[0]))
          factors.push({ ...emptyMfaFactor(params[0] as number), enabled: 0 });
      } else if (sql.startsWith("update `portal_mfa_factors`")) {
        const columns = [
          ...sql
            .slice(sql.indexOf(" set ") + 5, sql.indexOf(" where "))
            .matchAll(/`([^`]+)` = \?/g),
        ].map(match => match[1]);
        const factor = factors.find(row => row.userId === params.at(-1))!;
        // Preserve Drizzle's driver-encoded timestamp strings for subsequent SELECTs.
        columns.forEach((column, index) => {
          factor[column] = params[index];
        });
      } else if (sql.startsWith("insert into `portal_mfa_audit_events`")) {
        audits.push({ userId: params[0], event: params[1] });
      } else if (sql.startsWith("delete from `portal_mfa_recovery_codes`")) {
        recoveries = [];
      } else if (sql.startsWith("insert into `portal_mfa_recovery_codes`")) {
        // Drizzle emits all recovery rows in one INSERT, with two bound values per row.
        for (let index = 0; index < params.length; index += 2)
          recoveries.push({
            userId: params[index],
            codeHash: params[index + 1],
            usedAt: null,
          });
      } else if (!sql.startsWith("update `portal_mfa_login_challenges`")) {
        throw new Error(`Unexpected SQL: ${sql}`);
      }
      return [{ affectedRows: 1, insertId: 1 }, []];
    },
  };
  const db = drizzle(client as any, { logger: false });
  const store = createDrizzleMfaStore(async () => db);
  const service = createMfaService({
    store,
    now: () => AT,
    env: () => ({
      PORTAL_MFA_ENABLED: "true",
      PORTAL_MFA_ENCRYPTION_KEY: "12".repeat(32),
      PORTAL_MFA_ADMIN_ENROLMENT_ENABLED: "true",
      PORTAL_MFA_ENROLMENT_USER_IDS: "47", // USER_ID is deliberately not a pilot.
    }),
  });
  return {
    account,
    store,
    service,
    statements,
    get factor() {
      return factors[0];
    },
    get recoveries() {
      return recoveries;
    },
    get audits() {
      return audits;
    },
    removeUser() {
      accountExists = false;
    },
  };
}

function expectLockedUserSelect(f: ReturnType<typeof fakeMysql>) {
  const selects = f.statements.filter(statement =>
    statement.sql.includes("from `users`")
  );
  expect(selects.length).toBeGreaterThan(0);
  for (const statement of selects) {
    // Exact projection proves role is selected last without displacing passwordHash.
    expect(statement).toEqual({
      sql: "select `id`, `openId`, `email`, `isActive`, `portalStatus`, `mustChangePassword`, `loginMethod`, `tempPassword`, `role` from `users` where `users`.`id` = ? for update",
      params: [USER_ID],
    });
  }
  expect(f.statements.some(statement => statement.sql === "begin")).toBe(true);
  expect(f.statements.at(-1)!.sql).toBe("commit");
}

function totp(secret: string) {
  return new TOTP({
    secret: Secret.fromBase32(secret),
    digits: 6,
    algorithm: "SHA1",
    period: 30,
  }).generate({ timestamp: AT.getTime() });
}

describe("admin enrolment through the real Drizzle MFA store", () => {
  it.each(["admin", "super_admin"])(
    "returns freshly promoted %s from the locked SELECT and enrols outside the pilot",
    async role => {
      const f = fakeMysql("agent");
      const earlier = await f.store.transaction(
        USER_ID,
        async tx => tx.account
      );
      expect(earlier!.role).toBe("agent");
      expect(f.service.canEnrolMfa(earlier)).toBe(true);
      f.account.role = role;
      const current = await f.store.transaction(
        USER_ID,
        async tx => tx.account
      );
      expect(current).toMatchObject({
        id: USER_ID,
        role,
        isActive: true,
        mustChangePassword: false,
        merged: false,
        passwordHash: PASSWORD_HASH,
      });
      expect(earlier!.role).toBe("agent");
      expect(f.service.adminMfaEnrolmentAvailable(current)).toBe(true);
      expect(f.service.canEnrolMfa(current)).toBe(true);
      const proof = await f.service.verifyMfaPassword(USER_ID, PASSWORD);
      const pending = await f.service.beginMfaEnrolment(
        USER_ID,
        "Admin",
        proof
      );
      await expect(
        f.service.confirmMfaEnrolment(
          USER_ID,
          pending.enrolmentId,
          totp(pending.secret)
        )
      ).resolves.toMatchObject({
        version: 1,
        recoveryCodes: expect.any(Array),
      });
      expect(f.factor.enabled).toBe(true);
      expect(f.recoveries).toHaveLength(10);
      expect(f.audits.map(row => row.event)).toEqual([
        "password_reauthenticated",
        "enrolment_started",
        "enabled",
      ]);
      expectLockedUserSelect(f);
    }
  );

  it.each(["agent", undefined])(
    "returns current role %s and denies begin despite an earlier locked admin snapshot",
    async role => {
      const f = fakeMysql("admin");
      const earlier = await f.store.transaction(
        USER_ID,
        async tx => tx.account
      );
      expect(f.service.canEnrolMfa(earlier)).toBe(true);
      const proof = await f.service.verifyMfaPassword(USER_ID, PASSWORD);
      if (role === undefined) delete f.account.role;
      else f.account.role = role;
      const current = await f.store.transaction(
        USER_ID,
        async tx => tx.account
      );
      expect(current).not.toBeNull();
      expect(current!.role).toBe(role);
      expect(earlier!.role).toBe("admin");
      expect(f.service.adminMfaEnrolmentAvailable(current)).toBe(false);
      expect(f.service.canEnrolMfa(current)).toBe(role === "agent");
      if (role === "agent") {
        // The real locked agent snapshot now has independent approved rollout eligibility.
        await expect(
          f.service.beginMfaEnrolment(USER_ID, "Agent", proof)
        ).resolves.toHaveProperty("enrolmentId");
        expect(f.factor.pendingIdHash).not.toBeNull();
        expect(f.factor.enabled).toBe(false);
        expect(f.recoveries).toHaveLength(0);
        expect(f.audits.map(row => row.event)).toEqual([
          "password_reauthenticated",
          "enrolment_started",
        ]);
        expectLockedUserSelect(f);
        return;
      }
      await expect(
        f.service.beginMfaEnrolment(USER_ID, "Admin", proof)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(f.factor.pendingIdHash).toBeNull();
      expect(f.factor.enabled).toBe(0);
      expect(f.recoveries).toHaveLength(0);
      expect(f.audits.map(row => row.event)).toEqual([
        "password_reauthenticated",
      ]);
      expectLockedUserSelect(f);
    }
  );

  it("returns null for a missing locked user and the real service denies enrolment", async () => {
    const f = fakeMysql("admin");
    const proof = await f.service.verifyMfaPassword(USER_ID, PASSWORD);
    f.removeUser();
    const current = await f.store.transaction(USER_ID, async tx => tx.account);
    expect(current).toBeNull();
    expect(f.service.canEnrolMfa(current)).toBe(false);
    await expect(
      f.service.beginMfaEnrolment(USER_ID, "Admin", proof)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.factor.pendingIdHash).toBeNull();
    expectLockedUserSelect(f);
  });

  it("reselects a downgraded role at confirm and allows independently eligible agent activation with a valid TOTP", async () => {
    const f = fakeMysql("super_admin");
    const proof = await f.service.verifyMfaPassword(USER_ID, PASSWORD);
    const pending = await f.service.beginMfaEnrolment(USER_ID, "Admin", proof);
    f.account.role = "agent";
    // Approved role expansion: the freshly reselected agent qualifies independently.
    await expect(
      f.service.confirmMfaEnrolment(
        USER_ID,
        pending.enrolmentId,
        totp(pending.secret)
      )
    ).resolves.toMatchObject({ version: 1 });
    expect(f.factor.enabled).toBe(true);
    expect(f.factor.version).toBe(1);
    expect(f.factor.pendingIdHash).toBeNull();
    expect(f.recoveries).toHaveLength(10);
    expect(f.audits.map(row => row.event)).toEqual([
      "password_reauthenticated",
      "enrolment_started",
      "enabled",
    ]);
    expectLockedUserSelect(f);
  });
});
