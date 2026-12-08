import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import { createDrizzleMfaStore, emptyMfaFactor } from "./mfa-store";
import { createMfaService } from "./mfa-service";

/** Only an in-memory MySQL client: real Drizzle SQL generation/transaction implementation, no socket. */
function fakeMysql() {
  let factors: Record<string, unknown>[] = [];
  let recoveries: Record<string, unknown>[] = [];
  let challenges: Record<string, unknown>[] = [];
  let audits: Record<string, unknown>[] = [];
  const account = {
    id: 47,
    openId: "pilot47",
    email: "pilot@example.test",
    isActive: 1,
    portalStatus: "active",
    mustChangePassword: 0,
    loginMethod: "password",
    tempPassword: null,
  };
  let snapshot: unknown;
  const statements: { sql: string; params: unknown[] }[] = [];
  let failAudit = false;
  let missingSchema = false;
  let failPassword = false;
  const client = {
    async query(query: { sql: string } | string, params: unknown[] = []) {
      const sql = typeof query === "string" ? query : query.sql;
      statements.push({ sql, params });
      if (sql === "begin")
        snapshot = structuredClone({
          factors,
          recoveries,
          challenges,
          audits,
          account,
        });
      else if (sql === "rollback") {
        ({ factors, recoveries, challenges, audits } = snapshot as any);
        Object.assign(account, (snapshot as any).account);
      } else if (sql.startsWith("select ")) {
        const table = /from `([^`]+)`/.exec(sql)![1];
        if (missingSchema && table === "portal_mfa_audit_events")
          throw new Error("ER_NO_SUCH_TABLE secret=internal");
        let rows =
          table === "portal_mfa_factors"
            ? factors
            : table === "users"
              ? [account]
              : table === "agent_record_merges"
                ? []
                : table === "portal_mfa_recovery_codes"
                  ? recoveries
                  : table === "portal_mfa_login_challenges"
                    ? challenges
                    : audits;
        if (sql.includes("limit ?") && params.at(-1) === 0) rows = [];
        if (table === "portal_mfa_factors")
          rows = rows.filter(r => r.userId === params[0]);
        if (
          table === "portal_mfa_recovery_codes" &&
          sql.includes("`codeHash` = ?")
        )
          rows = rows.filter(
            r => r.userId === params[0] && r.codeHash === params[1]
          );
        if (sql.includes("count(*)"))
          return [[[rows.filter(r => !r.usedAt).length]], []];
        const columns = sql
          .slice(7, sql.indexOf(" from "))
          .split(", ")
          .map(value => /`([^`]+)`/.exec(value)![1]);
        return [rows.map(row => columns.map(column => row[column])), []];
      } else if (sql.startsWith("insert into `portal_mfa_factors`")) {
        if (!factors.some(f => f.userId === params[0]))
          factors.push({ ...emptyMfaFactor(params[0] as number), enabled: 0 });
      } else if (sql.startsWith("update `portal_mfa_factors`")) {
        const columns = [
          ...sql
            .slice(sql.indexOf(" set ") + 5, sql.indexOf(" where "))
            .matchAll(/`([^`]+)` = \?/g),
        ].map(m => m[1]);
        columns.forEach((column, index) => {
          factors[0][column] = params[index];
        });
      } else if (sql.startsWith("update `users`")) {
        if (failPassword)
          throw new Error("password storage failure internal=never-return");
        const columns = [
          ...sql
            .slice(sql.indexOf(" set ") + 5, sql.indexOf(" where "))
            .matchAll(/`([^`]+)` = \?/g),
        ].map(m => m[1]);
        columns.forEach((column, index) => {
          (account as any)[column] = params[index];
        });
      } else if (sql.startsWith("insert into `portal_mfa_audit_events`")) {
        if (failAudit)
          throw new Error("SQL injected failure private=never-return");
        audits.push({
          userId: params[0],
          event: params[1],
          version: params[2],
        });
      } else if (sql.startsWith("delete from `portal_mfa_recovery_codes`"))
        recoveries = [];
      else if (sql.startsWith("insert into `portal_mfa_recovery_codes`"))
        recoveries.push({
          userId: params[0],
          codeHash: params[1],
          usedAt: null,
        });
      return [{ affectedRows: 1, insertId: 1 }, []];
    },
  };
  const db = drizzle(client as any, { logger: false });
  const store = createDrizzleMfaStore(async () => db);
  return {
    store,
    statements,
    account,
    get factors() {
      return factors;
    },
    get recoveries() {
      return recoveries;
    },
    get audits() {
      return audits;
    },
    failAudits() {
      failAudit = true;
    },
    missingSchema() {
      missingSchema = true;
    },
    failPasswords() {
      failPassword = true;
    },
  };
}

describe("real Drizzle MFA store with fake database client", () => {
  it("uses BEGIN/COMMIT and factor -> account -> merge -> challenge FOR UPDATE ordering", async () => {
    const f = fakeMysql();
    const result = await f.store.transaction(47, async tx => {
      expect(tx.account).toMatchObject({
        id: 47,
        isActive: true,
        merged: false,
        mustChangePassword: false,
      });
      tx.factor.failureCount = 3;
      await tx.saveFactor();
      await tx.audit("test_attempt", new Date("2026-12-08T12:00:00Z"));
      return "committed";
    });
    expect(result).toBe("committed");
    expect(f.factors[0].failureCount).toBe(3);
    const locked = f.statements
      .filter(s => s.sql.includes("for update"))
      .map(s => /from `([^`]+)`/.exec(s.sql)![1]);
    expect(locked).toEqual([
      "portal_mfa_factors",
      "users",
      "agent_record_merges",
      "portal_mfa_login_challenges",
    ]);
    expect(f.statements.some(s => s.sql === "begin")).toBe(true);
    expect(f.statements.at(-1)!.sql).toBe("commit");
    expect(f.statements.some(s => /CREATE|ALTER/i.test(s.sql))).toBe(false);
  });
  it("rolls back factor writes when later audit storage fails", async () => {
    const f = fakeMysql();
    f.failAudits();
    await expect(
      f.store.transaction(47, async tx => {
        tx.factor.failureCount = 4;
        await tx.saveFactor();
        await tx.audit("test", new Date());
      })
    ).rejects.toThrow();
    expect(f.factors).toHaveLength(0);
    expect(f.audits).toHaveLength(0);
    expect(f.statements.at(-1)!.sql).toBe("rollback");
  });
  it("service password failure persists through a real Drizzle COMMIT before safe error", async () => {
    const f = fakeMysql();
    const service = createMfaService({
      store: f.store,
      env: () => ({
        PORTAL_MFA_ENABLED: "true",
        PORTAL_MFA_ENCRYPTION_KEY: "ab".repeat(32),
        PORTAL_MFA_ENROLMENT_USER_IDS: "47",
      }),
    });
    await expect(service.verifyMfaPassword(47, "wrong")).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(f.factors[0].failureCount).toBe(1);
    expect(f.statements.at(-1)!.sql).toBe("commit");
    expect(f.audits[0].event).toBe("password_reauthentication_failed");
  });
  it("invalid enrollment code commits factor attempts before the service throws", async () => {
    const f = fakeMysql();
    const service = createMfaService({
      store: f.store,
      env: () => ({
        PORTAL_MFA_ENABLED: "true",
        PORTAL_MFA_ENCRYPTION_KEY: "ab".repeat(32),
        PORTAL_MFA_ENROLMENT_USER_IDS: "47",
      }),
    });
    await expect(
      service.confirmMfaEnrolment(47, "x".repeat(43), "bad-code")
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.factors[0].failureCount).toBe(1);
    expect(f.statements.at(-1)!.sql).toBe("commit");
    expect(f.audits[0].event).toBe("enrolment_failed");
  });
  it("atomic password update uses the same real Drizzle transaction and locked user write", async () => {
    const f = fakeMysql();
    const service = createMfaService({
      store: f.store,
      env: () => ({
        PORTAL_MFA_ENABLED: "true",
        PORTAL_MFA_ENCRYPTION_KEY: "ab".repeat(32),
      }),
    });
    const passwordHash = "$2b$04$" + "a".repeat(53);
    await service.updateMfaPassword(47, passwordHash, false);
    expect(f.account.tempPassword).toBe(passwordHash);
    expect(f.account.mustChangePassword).toBe(false);
    const sql = f.statements.map(s => s.sql);
    expect(sql.filter(s => s === "begin")).toHaveLength(1);
    expect(sql.filter(s => s === "commit")).toHaveLength(1);
    const userLock = sql.findIndex(
      s => s.includes("from `users`") && s.includes("for update")
    );
    const passwordWrite = sql.findIndex(s => s.startsWith("update `users`"));
    expect(passwordWrite).toBeGreaterThan(userLock);
    expect(passwordWrite).toBeLessThan(sql.indexOf("commit"));
    expect(sql[passwordWrite]).toContain("`tempPassword` = ?");
    expect(sql[passwordWrite]).toContain("`mustChangePassword` = ?");
    expect(f.audits[0].event).toBe("password_changed");
    expect(JSON.stringify(f.audits)).not.toContain(passwordHash);
  });
  it.each(["password", "audit"])(
    "atomic password update rolls back user and factor when %s storage fails",
    async fault => {
      const f = fakeMysql();
      if (fault === "password") f.failPasswords();
      else f.failAudits();
      const service = createMfaService({
        store: f.store,
        env: () => ({
          PORTAL_MFA_ENABLED: "true",
          PORTAL_MFA_ENCRYPTION_KEY: "ab".repeat(32),
        }),
      });
      await expect(
        service.updateMfaPassword(47, "$2b$04$" + "a".repeat(53), true)
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
      expect(f.account.tempPassword).toBeNull();
      expect(f.account.mustChangePassword).toBe(0);
      expect(f.factors).toHaveLength(0);
      expect(f.statements.at(-1)!.sql).toBe("rollback");
    }
  );
  it("readState fails closed if any pilot schema table is unavailable", async () => {
    const f = fakeMysql();
    f.missingSchema();
    const service = createMfaService({
      store: f.store,
      env: () => ({
        PORTAL_MFA_ENABLED: "true",
        PORTAL_MFA_ENCRYPTION_KEY: "ab".repeat(32),
      }),
    });
    await expect(service.readMfaState(47)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "MFA is temporarily unavailable. Try again later.",
    });
    expect(f.statements.some(s => s.sql === "begin")).toBe(false);
  });
  it("stores only supplied hashed recovery codes and locks recovery after factor/challenges", async () => {
    const f = fakeMysql();
    await f.store.transaction(47, async tx => {
      await tx.replaceRecoveryHashes(["a".repeat(64)]);
      expect(await tx.consumeRecovery("b".repeat(64), new Date())).toBe(false);
    });
    expect(f.recoveries).toEqual([
      { userId: 47, codeHash: "a".repeat(64), usedAt: null },
    ]);
    const locks = f.statements
      .filter(s => s.sql.includes("for update"))
      .map(s => /from `([^`]+)`/.exec(s.sql)![1]);
    expect(locks.at(-1)).toBe("portal_mfa_recovery_codes");
    expect(locks.indexOf("portal_mfa_recovery_codes")).toBeGreaterThan(
      locks.indexOf("portal_mfa_login_challenges")
    );
  });
});
