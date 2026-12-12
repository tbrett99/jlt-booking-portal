import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import { createDrizzlePasskeyStore } from "./passkey-store";
import { emptyMfaFactor } from "./mfa-store";
import { createPasskeyService } from "./passkey-service";
import { TEST_ENV } from "./passkey-test-fixtures";
import { portalSessionIdHash } from "./portal-session-service";
import type { PortalSession } from "./mfa-session";

/** Real Drizzle SQL/transactions over a deliberately socket-free MySQL client. */
function fakeMysql() {
  const state = {
    factor: { ...emptyMfaFactor(47), enabled: 0 },
    session: {
      sessionIdHash: portalSessionIdHash("S".repeat(43)),
      userId: 47,
      mfaVersion: 0,
      issuedAt: "2026-12-01 12:00:00.000",
      absoluteExpiresAt: "2026-12-02 00:00:00.000",
      lastActivityAt: "2026-12-01 12:00:00.000",
      revokedAt: null,
    } as Record<string, any> | null,
    credential: {
      idHash: "a".repeat(64),
      id: "Zg",
      userId: 47,
      userHandle: "b".repeat(43),
      publicKey: "Zg",
      counter: 0,
      revision: 0,
      transports: "internal",
      deviceType: "singleDevice",
      backedUp: 0,
      label: "device",
      createdAt: "2026-12-01 12:00:00.000",
      lastUsedAt: null,
      revokedAt: null,
    } as Record<string, any>,
    challenge: {
      tokenHash: "c".repeat(64),
      kind: "authentication",
      userId: null,
      challenge: "d".repeat(43),
      bindingHash: "e".repeat(64),
      userHandle: null,
      passwordHashDigest: null,
      factorVersion: null,
      label: null,
      createdAt: "2026-12-01 12:00:00.000",
      expiresAt: "2026-12-01 12:05:00.000",
      consumedAt: null,
      completedAt: null,
    } as Record<string, any>,
    rate: null as Record<string, any> | null,
    audits: [] as unknown[],
  };
  const statements: { sql: string; params: unknown[] }[] = [];
  let snapshot: typeof state;
  let missing = false;
  let auditFail = false;
  let casFail = false;
  let current = new Date("2026-12-01T12:00:00Z");
  let sqlCurrent = current;
  const account = {
    id: 47,
    openId: "offline",
    email: "admin@example.test",
    role: "admin",
    isActive: 1,
    portalStatus: "active",
    mustChangePassword: 0,
    loginMethod: "password",
    tempPassword: "$2b$12$" + "A".repeat(53),
  };
  const client = {
    async query(query: { sql: string } | string, params: unknown[] = []) {
      const sql = typeof query === "string" ? query : query.sql;
      statements.push({ sql, params });
      if (sql === "begin") snapshot = structuredClone(state);
      if (sql === "rollback") Object.assign(state, snapshot);
      if (sql.startsWith("select ")) {
        const table = /from `([^`]+)`/.exec(sql)![1];
        if (missing && table === "portal_passkey_challenges")
          throw new Error("ER_NO_SUCH_TABLE secret=never-expose");
        let rows: Record<string, any>[] =
          table === "portal_mfa_factors"
            ? [state.factor]
            : table === "users"
              ? [account]
              : table === "agent_record_merges"
                ? []
                : table === "portal_passkey_credentials"
                  ? [state.credential]
                  : table === "portal_passkey_challenges"
                    ? [state.challenge]
                    : table === "portal_passkey_rate_limits"
                      ? state.rate
                        ? [state.rate]
                        : []
                      : table === "portal_sessions"
                        ? state.session
                          ? [state.session]
                          : []
                        : [];
        if (sql.includes("limit ?") && params.at(-1) === 0) rows = [];
        if (
          table === "portal_passkey_challenges" &&
          sql.includes("`userId` = ?")
        )
          rows = rows.filter(r => r.userId === params[0]);
        if (table === "portal_sessions") {
          const ms = (v: any) => new Date(v).getTime();
          rows = rows.filter(
            row =>
              row.sessionIdHash === params[0] &&
              row.userId === params[1] &&
              row.mfaVersion === params[2] &&
              row.revokedAt === null &&
              ms(row.absoluteExpiresAt) > ms(params[3]) &&
              ms(row.lastActivityAt) > ms(params[4]) &&
              ms(row.absoluteExpiresAt) > sqlCurrent.getTime() &&
              ms(row.lastActivityAt) + 60 * 60_000 > sqlCurrent.getTime()
          );
        }
        const columns = sql
          .slice(7, sql.indexOf(" from "))
          .split(", ")
          .map(v => /`([^`]+)`/.exec(v)![1]);
        return [rows.map(row => columns.map(c => row[c])), []];
      }
      if (sql.startsWith("insert into `portal_passkey_rate_limits`")) {
        if (!state.rate)
          state.rate = {
            keyHash: params[0],
            count: params[1],
            windowStartedAt: params[2],
            expiresAt: params[3],
          };
      }
      if (sql.startsWith("update ")) {
        const table = /update `([^`]+)`/.exec(sql)![1];
        if (table === "portal_passkey_credentials" && casFail)
          return [{ affectedRows: 0 }, []];
        const row =
          table === "portal_mfa_factors"
            ? state.factor
            : table === "portal_passkey_credentials"
              ? state.credential
              : table === "portal_passkey_challenges"
                ? state.challenge
                : state.rate;
        const columns = [
          ...sql
            .slice(sql.indexOf(" set ") + 5, sql.indexOf(" where "))
            .matchAll(/`([^`]+)` = \?/g),
        ].map(m => m[1]);
        columns.forEach((c, i) => {
          if (row) (row as any)[c] = params[i];
        });
      }
      if (sql.startsWith("insert into `portal_mfa_audit_events`")) {
        if (auditFail) throw new Error("private audit failure");
        state.audits.push(params);
      }
      return [{ affectedRows: 1, insertId: 1 }, []];
    },
  };
  const db = drizzle(client as any, { logger: false });
  return {
    state,
    statements,
    store: createDrizzlePasskeyStore(async () => db, {
      sessionControlsEnabled: () => true,
      now: () => new Date(current),
    }),
    setClock(at: Date) {
      current = at;
      sqlCurrent = at;
    },
    setSqlClock(at: Date) {
      sqlCurrent = at;
    },
    missing: () => {
      missing = true;
    },
    failAudit: () => {
      auditFail = true;
    },
    failCas: () => {
      casFail = true;
    },
  };
}

describe("Drizzle passkey store over offline fake MySQL", () => {
  it("locks factor -> user -> merge -> credentials -> challenges in one transaction", async () => {
    const f = fakeMysql();
    await f.store.transaction(47, async tx => {
      expect(tx.account).toMatchObject({
        id: 47,
        role: "admin",
        merged: false,
        isActive: true,
        mustChangePassword: false,
      });
      expect(tx.credentials[0].counter).toBe(0);
      expect(tx.credentials[0].backedUp).toBe(false);
      await tx.audit("passkey_test", new Date());
    });
    const locks = f.statements
      .filter(s => s.sql.includes("for update"))
      .map(s => /from `([^`]+)`/.exec(s.sql)![1]);
    expect(locks).toEqual([
      "portal_mfa_factors",
      "users",
      "agent_record_merges",
      "portal_passkey_credentials",
      "portal_passkey_challenges",
    ]);
    expect(f.statements.some(s => s.sql === "commit")).toBe(true);
    expect(f.statements.some(s => /^(create|alter)\s/i.test(s.sql))).toBe(
      false
    );
  });
  it("enforces revision, ownership and non-revocation in conditional credential update SQL", async () => {
    const f = fakeMysql();
    await f.store.transaction(47, async tx => {
      const c = tx.credentials[0];
      c.revision = 1;
      c.lastUsedAt = new Date();
      expect(await tx.updateCredential(c, 0)).toBe(true);
    });
    const update = f.statements.find(s =>
      s.sql.startsWith("update `portal_passkey_credentials`")
    )!;
    expect(update.sql).toMatch(/`idHash` = \?/);
    expect(update.sql).toMatch(/`userId` = \?/);
    expect(update.sql).toMatch(/`revision` = \?/);
    expect(update.sql).toMatch(/`revokedAt` is null/);
    expect(update.params.at(-1)).toBe(0);
    expect(f.state.credential.revision).toBe(1);
    f.failCas();
    await f.store.transaction(47, async tx => {
      const c = tx.credentials[0];
      const revision = c.revision;
      c.revision++;
      expect(await tx.updateCredential(c, revision)).toBe(false);
    });
  });
  it("rolls back credential and factor writes if the required same-transaction audit fails", async () => {
    const f = fakeMysql();
    f.failAudit();
    await expect(
      f.store.transaction(47, async tx => {
        const c = tx.credentials[0];
        c.revision++;
        c.revokedAt = new Date();
        await tx.updateCredential(c, 0);
        tx.factor.version++;
        await tx.saveFactor();
        await tx.audit("passkey_removed", new Date());
      })
    ).rejects.toThrow();
    expect(f.state.factor.version).toBe(0);
    expect(f.state.credential.revokedAt).toBeNull();
    expect(f.statements.at(-1)?.sql).toBe("rollback");
  });
  it("consumes anonymous challenge before rejection and commits its claim independently of account locks", async () => {
    const f = fakeMysql();
    const at = new Date("2026-12-01T12:01:00Z");
    expect(
      await f.store.claimAuthentication("c".repeat(64), "wrong", at)
    ).toBeNull();
    expect(f.state.challenge.consumedAt).not.toBeNull();
    expect(
      await f.store.claimAuthentication("c".repeat(64), "e".repeat(64), at)
    ).toBeNull();
    expect(
      f.statements
        .filter(s => s.sql.includes("for update"))
        .every(s => s.sql.includes("portal_passkey_challenges"))
    ).toBe(true);
  });
  it("persists per-hash fixed-window limits and uses bounded indexed pruning", async () => {
    const f = fakeMysql();
    const at = new Date("2026-12-01T12:00:00Z");
    expect(await f.store.takeRate("f".repeat(64), 2, at)).toBe(true);
    expect(await f.store.takeRate("f".repeat(64), 2, at)).toBe(true);
    expect(await f.store.takeRate("f".repeat(64), 2, at)).toBe(false);
    expect(
      await f.store.takeRate("f".repeat(64), 2, new Date(at.getTime() + 900001))
    ).toBe(true);
    await f.store.prune(at);
    const deletes = f.statements.filter(s => s.sql.startsWith("delete"));
    expect(deletes).toHaveLength(2);
    for (const d of deletes) {
      expect(d.sql).toMatch(/`expiresAt` < \? limit \?/);
      expect(d.params.at(-1)).toBe(64);
    }
  });
  it("has no missing-schema or missing-database fallback, while status remains safely unavailable", async () => {
    const f = fakeMysql();
    f.missing();
    await expect(f.store.transaction(47, async () => true)).rejects.toThrow();
    expect(f.statements.some(s => s.sql === "begin")).toBe(false);
    const service = createPasskeyService({
      store: f.store,
      env: () => TEST_ENV,
    });
    expect(await service.status(47)).toEqual({
      available: false,
      canEnrol: false,
      credentials: [],
    });
    await expect(
      service.beginAuthentication("a".repeat(64))
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    await expect(
      createDrizzlePasskeyStore(async () => null).findCredential("a")
    ).rejects.toThrow("Passkey storage unavailable");
  });
});

const SESSION: PortalSession = {
  openId: "offline",
  appId: "offline-passkeys",
  name: "Admin",
  purpose: "portal_session",
  mfaVersion: 0,
  mfaVerified: true,
  mfaVerifiedAt: 1796126400,
  sessionId: "S".repeat(43),
};
const AT = new Date("2026-12-01T12:00:00Z");

describe("same-transaction management session lock", () => {
  it("locks the session by hash after all security rows and before credential mutation/commit, without touching/resurrecting it", async () => {
    const f = fakeMysql();
    const prior = structuredClone(f.state.session);
    await f.store.transaction(47, async tx => {
      await tx.assertManagementSession(SESSION, AT);
      tx.credentials[0].revision++;
      await tx.updateCredential(tx.credentials[0], 0);
      tx.factor.version++;
      await tx.saveFactor();
      // The caller's old epoch is valid only for this transaction's own rotation.
      await tx.assertManagementSession(SESSION, AT);
    });
    const locks = f.statements.filter(s => s.sql.includes("for update"));
    expect(locks.map(s => /from `([^`]+)`/.exec(s.sql)![1])).toEqual([
      "portal_mfa_factors",
      "users",
      "agent_record_merges",
      "portal_passkey_credentials",
      "portal_passkey_challenges",
      "portal_sessions",
      "portal_sessions",
    ]);
    const sessionLock = locks[5];
    expect(sessionLock.params[0]).toBe(portalSessionIdHash(SESSION.sessionId!));
    expect(sessionLock.sql).toMatch(/`sessionIdHash` = \?/);
    expect(sessionLock.sql).toMatch(/`revokedAt` is null/);
    expect(sessionLock.sql).toContain("CURRENT_TIMESTAMP(3)");
    expect(sessionLock.sql).toContain("TIMESTAMPADD(MINUTE, 60,");
    const begin = f.statements.findIndex(s => s.sql === "begin");
    const lock = f.statements.indexOf(sessionLock);
    const write = f.statements.findIndex(s =>
      s.sql.startsWith("update `portal_passkey_credentials`")
    );
    const commit = f.statements.findIndex(s => s.sql === "commit");
    expect(begin).toBeLessThan(lock);
    expect(lock).toBeLessThan(write);
    expect(write).toBeLessThan(commit);
    expect(f.state.session).toEqual(prior);
    expect(
      f.statements.some(s =>
        /^(update|insert into) `portal_sessions`/.test(s.sql)
      )
    ).toBe(false);
    // A separate transaction is not permitted to reuse that old epoch.
    await expect(
      f.store.transaction(47, tx => tx.assertManagementSession(SESSION, AT))
    ).rejects.toThrow();
  });

  it.each([
    "revoked",
    "missing",
    "wrong-owner",
    "wrong-row-epoch",
    "wrong-session-epoch",
    "impersonated",
    "not-mfa",
    "idle",
    "absolute",
    "future-issued",
    "future-activity",
    "over-12h",
  ] as const)(
    "does not mutate a credential or resurrect a session when locked validation rejects: %s",
    async reason => {
      const f = fakeMysql();
      const session = { ...SESSION };
      if (reason === "revoked")
        f.state.session!.revokedAt = "2026-12-01 12:00:00.000";
      if (reason === "missing") f.state.session = null;
      if (reason === "wrong-owner") f.state.session!.userId = 48;
      if (reason === "wrong-row-epoch") f.state.session!.mfaVersion = 1;
      if (reason === "wrong-session-epoch") session.mfaVersion = 1;
      if (reason === "impersonated") session.impersonatedBy = 48;
      if (reason === "not-mfa") {
        f.state.factor.enabled = 1;
        session.mfaVerified = false;
      }
      if (reason === "idle") {
        f.state.session!.issuedAt = "2026-12-01 10:00:00.000";
        f.state.session!.lastActivityAt = "2026-12-01 11:00:00.000";
        f.state.session!.absoluteExpiresAt = "2026-12-01 22:00:00.000";
      }
      if (reason === "absolute")
        f.state.session!.absoluteExpiresAt = "2026-12-01 12:00:00.000";
      if (reason === "future-issued")
        f.state.session!.issuedAt = "2026-12-01 12:00:01.000";
      if (reason === "future-activity")
        f.state.session!.lastActivityAt = "2026-12-01 12:00:01.000";
      if (reason === "over-12h")
        f.state.session!.absoluteExpiresAt = "2026-12-02 00:00:00.001";
      const prior = structuredClone(f.state.session);
      await expect(
        f.store.transaction(47, async tx => {
          await tx.assertManagementSession(session, AT);
          tx.credentials[0].revision++;
          await tx.updateCredential(tx.credentials[0], 0);
        })
      ).rejects.toThrow();
      expect(f.state.session).toEqual(prior);
      expect(f.state.credential.revision).toBe(0);
      expect(f.statements.at(-1)?.sql).toBe("rollback");
      expect(
        f.statements.some(s =>
          /^(update|insert into) `portal_sessions`/.test(s.sql)
        )
      ).toBe(false);
    }
  );

  it.each(["idle", "absolute"] as const)(
    "fails closed on queued SQL execution past %s expiry even with a stale JS clock",
    async reason => {
      const f = fakeMysql();
      if (reason === "absolute")
        f.state.session!.absoluteExpiresAt = "2026-12-01 12:01:00.000";
      f.setSqlClock(
        new Date(
          reason === "idle" ? "2026-12-01T13:00:00Z" : "2026-12-01T12:01:00Z"
        )
      );
      await expect(
        f.store.transaction(47, tx => tx.assertManagementSession(SESSION, AT))
      ).rejects.toThrow();
      expect(f.state.session!.lastActivityAt).toBe("2026-12-01 12:00:00.000");
      expect(f.state.credential.revision).toBe(0);
    }
  );

  it("rolls back an attempted mutation if the session expires during its awaited write", async () => {
    const f = fakeMysql();
    f.state.session!.absoluteExpiresAt = "2026-12-01 12:00:01.000";
    await expect(
      f.store.transaction(47, async tx => {
        await tx.assertManagementSession(SESSION, AT);
        tx.credentials[0].revision++;
        tx.credentials[0].revokedAt = AT;
        await tx.updateCredential(tx.credentials[0], 0);
        f.setClock(new Date("2026-12-01T12:00:01Z"));
        await tx.assertManagementSession(SESSION, AT);
      })
    ).rejects.toThrow();
    expect(f.state.credential).toMatchObject({ revision: 0, revokedAt: null });
    expect(f.state.session!.revokedAt).toBeNull();
    expect(f.state.session!.lastActivityAt).toBe("2026-12-01 12:00:00.000");
  });
});
