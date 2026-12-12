import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import {
  createDrizzleMfaSupportStore,
  type MfaSupportRecord,
} from "./mfa-support-store";
import { emptyMfaFactor } from "./mfa-store";
import { portalSessionIdHash } from "./portal-session-service";
import { AT, SESSION } from "./mfa-support-test-fixtures";

const REQUEST = "840a660f-d127-4f8d-8d35-c4b7a7510bee";
const RECORD: MfaSupportRecord = {
  requestId: REQUEST,
  actorId: 1,
  targetId: 2,
  expectedVersion: 4,
  version: 5,
  reason: "Identity checked over approved support call",
  createdAt: AT.toISOString(),
  recipientEmail: "user2@example.test",
  recipientName: "Agent",
};
function fakeMysql() {
  const state = {
    factors: [1, 2].map(
      userId =>
        ({
          ...emptyMfaFactor(userId),
          version: 4,
          enabled: 1,
          encryptedSeed: "synthetic-encrypted-seed",
        }) as Record<string, any>
    ),
    session: {
      sessionIdHash: portalSessionIdHash(SESSION.sessionId!),
      userId: 1,
      mfaVersion: 4,
      issuedAt: "2026-12-12 12:00:00.000",
      absoluteExpiresAt: "2026-12-13 00:00:00.000",
      lastActivityAt: "2026-12-12 12:00:00.000",
      revokedAt: null,
    } as Record<string, any> | null,
    datasets: [] as Array<Record<string, any>>,
    audits: [] as unknown[],
    challenges: [
      {
        tokenHash: "a".repeat(64),
        userId: 2,
        openId: "offline-2",
        factorVersion: 4,
        expiresAt: "2026-12-12 12:05:00.000",
        createdAt: "2026-12-12 12:00:00.000",
        consumedAt: null,
        attempts: 0,
      },
    ],
    recoveries: [{ id: 1, userId: 2, codeHash: "b".repeat(64), usedAt: null }],
  };
  const accounts = [1, 2].map(id => ({
    id,
    openId: `offline-${id}`,
    email: `user${id}@example.test`,
    name: id === 1 ? "Admin" : "Agent",
    role: id === 1 ? "admin" : "agent",
    isActive: 1,
    portalStatus: "active",
    mustChangePassword: 0,
    loginMethod: "password",
    tempPassword: "$2b$04$" + "A".repeat(53),
  }));
  const statements: { sql: string; params: any[] }[] = [];
  let snapshot: typeof state;
  let auditFails = false;
  let current = AT;
  let sqlCurrent = AT;
  const client = {
    async query(query: { sql: string } | string, params: any[] = []) {
      const sql = typeof query === "string" ? query : query.sql;
      statements.push({ sql, params });
      if (sql === "begin") snapshot = structuredClone(state);
      if (sql === "rollback") Object.assign(state, snapshot);
      if (sql.startsWith("select ")) {
        const table = /from `([^`]+)`/.exec(sql)![1];
        let rows: Array<Record<string, any>> =
          table === "portal_mfa_factors"
            ? state.factors.filter(row => row.userId === params[0])
            : table === "users"
              ? accounts.filter(row => row.id === params[0])
              : table === "agent_record_merges"
                ? []
                : table === "portal_mfa_login_challenges"
                  ? state.challenges.filter(row => row.userId === params[0])
                  : table === "portal_mfa_recovery_codes"
                    ? state.recoveries.filter(row => row.userId === params[0])
                    : table === "management_hq_datasets"
                      ? state.datasets.filter(row =>
                          sql.includes("`datasetId` = ?")
                            ? row.datasetId === params[0]
                            : row.ownerUserId === params[0] &&
                              row.mode === params[1] &&
                              row.datasetId.startsWith(
                                "portal:mfa-support:v1:reset:"
                              )
                        )
                      : table === "portal_sessions" && state.session
                        ? [state.session]
                        : [];
        if (table === "portal_sessions") {
          const ms = (value: any) => new Date(value).getTime();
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
        if (sql.includes("order by") && table === "management_hq_datasets")
          rows = rows.slice().reverse().slice(0, 10);
        const columns = sql
          .slice(7, sql.indexOf(" from "))
          .split(", ")
          .map(value => /`([^`]+)`/.exec(value)![1]);
        return [rows.map(row => columns.map(column => row[column])), []];
      }
      if (sql.startsWith("insert into `management_hq_datasets`")) {
        const columns = [
          ...sql.slice(0, sql.indexOf(" values ")).matchAll(/`([^`]+)`/g),
        ]
          .slice(1)
          .map(match => match[1]);
        const row = Object.fromEntries(
          columns.map((column, i) => [
            column,
            column === "state" ? JSON.parse(params[i]) : params[i],
          ])
        );
        if (
          state.datasets.some(existing => existing.datasetId === row.datasetId)
        )
          throw new Error("duplicate immutable key");
        state.datasets.push(row);
      }
      if (sql.startsWith("insert into `portal_mfa_audit_events`")) {
        if (auditFails) throw new Error("private SQL failure");
        state.audits.push(params);
      }
      if (sql.startsWith("delete from `portal_mfa_recovery_codes`"))
        state.recoveries = state.recoveries.filter(
          row => row.userId !== params[0]
        );
      if (sql.startsWith("update ")) {
        const table = /update `([^`]+)`/.exec(sql)![1];
        const columns = [
          ...sql
            .slice(sql.indexOf(" set ") + 5, sql.indexOf(" where "))
            .matchAll(/`([^`]+)` = \?/g),
        ].map(match => match[1]);
        const id = params[columns.length];
        const rows =
          table === "portal_mfa_factors"
            ? state.factors.filter(row => row.userId === id)
            : table === "management_hq_datasets"
              ? state.datasets.filter(row => row.datasetId === id)
              : table === "portal_mfa_login_challenges"
                ? state.challenges.filter(row => row.userId === id)
                : [];
        for (const row of rows)
          columns.forEach((column, i) => {
            (row as any)[column] =
              column === "state" ? JSON.parse(params[i]) : params[i];
          });
      }
      return [{ affectedRows: 1, insertId: 1 }, []];
    },
  };
  const db = drizzle(client as any, { logger: false });
  return {
    state,
    statements,
    store: createDrizzleMfaSupportStore(async () => db, { now: () => current }),
    failAudit() {
      auditFails = true;
    },
    setClock(at: Date) {
      current = at;
      sqlCurrent = at;
    },
    setSqlClock(at: Date) {
      sqlCurrent = at;
    },
  };
}
describe("Drizzle MFA support transaction boundaries", () => {
  it("deterministically locks all factors then user/merge then challenge/recovery then owning session, independent of actor id order", async () => {
    const f = fakeMysql();
    await f.store.transaction(2, 1, async tx => {
      expect(tx.actor.account?.id).toBe(2);
      expect(tx.target.account?.name).toBe("Admin");
    });
    const locks = f.statements.filter(row => row.sql.includes("for update"));
    expect(
      locks.map(row => [/from `([^`]+)`/.exec(row.sql)![1], row.params[0]])
    ).toEqual([
      ["portal_mfa_factors", 1],
      ["portal_mfa_factors", 2],
      ["users", 1],
      ["agent_record_merges", 1],
      ["users", 2],
      ["agent_record_merges", 2],
      ["portal_mfa_login_challenges", 1],
      ["portal_mfa_recovery_codes", 1],
      ["portal_mfa_login_challenges", 2],
      ["portal_mfa_recovery_codes", 2],
    ]);
    expect(f.statements.at(-1)?.sql).toBe("commit");
    expect(f.statements.some(row => /^(create|alter) /i.test(row.sql))).toBe(
      false
    );
  });
  it("shares MFA SQL operations and freezes an immutable reset identity with separate mutable notice state", async () => {
    const f = fakeMysql();
    await f.store.transaction(1, 2, async tx => {
      await tx.assertActorSession(SESSION, AT);
      tx.target.factor.version++;
      tx.target.factor.encryptedSeed = null;
      await tx.target.replaceRecoveryHashes([]);
      await tx.target.invalidateChallenges(AT);
      await tx.target.saveFactor();
      await tx.insertRequest(RECORD);
      await tx.target.audit("support_recovery_required", AT);
      await tx.assertActorSession(SESSION, AT);
    });
    expect(f.state.factors[1]).toMatchObject({
      version: 5,
      encryptedSeed: null,
    });
    expect(f.state.recoveries).toHaveLength(0);
    expect(f.state.challenges[0].consumedAt).not.toBeNull();
    expect(f.state.datasets).toHaveLength(2);
    expect(
      f.state.datasets.find(row => row.datasetId.includes(":reset:"))?.state
    ).toEqual(RECORD);
    expect(
      f.statements.filter(row =>
        row.sql.startsWith("update `management_hq_datasets`")
      )
    ).toHaveLength(0);
    expect(
      f.statements
        .filter(row => row.sql.includes("from `portal_sessions`"))
        .every(
          row =>
            row.sql.includes("CURRENT_TIMESTAMP(3)") &&
            row.sql.includes("TIMESTAMPADD(MINUTE, 60,")
        )
    ).toBe(true);
    const before = structuredClone(f.state.session);
    await f.store.transaction(1, 2, tx => tx.assertActorSession(SESSION, AT));
    expect(f.state.session).toEqual(before);
    expect(
      f.statements.some(row =>
        /^(update|insert into) `portal_sessions`/.test(row.sql)
      )
    ).toBe(false);
  });
  it("atomically rolls back epoch, cleared recovery codes/challenges, immutable record and notice when audit fails", async () => {
    const f = fakeMysql();
    const before = structuredClone(f.state);
    f.failAudit();
    await expect(
      f.store.transaction(1, 2, async tx => {
        await tx.assertActorSession(SESSION, AT);
        tx.target.factor.version++;
        await tx.target.saveFactor();
        await tx.target.replaceRecoveryHashes([]);
        await tx.target.invalidateChallenges(AT);
        await tx.insertRequest(RECORD);
        await tx.target.audit("support_recovery_required", AT);
      })
    ).rejects.toThrow();
    expect(f.state).toEqual(before);
    expect(f.statements.at(-1)?.sql).toBe("rollback");
  });
  it.each([
    "missing",
    "revoked",
    "owner",
    "epoch",
    "idle",
    "absolute",
    "future",
    "impersonated",
    "unverified",
  ] as const)("rejects persisted own-session violation: %s", async reason => {
    const f = fakeMysql();
    const session = { ...SESSION };
    if (reason === "missing") f.state.session = null;
    if (reason === "revoked")
      f.state.session!.revokedAt = "2026-12-12 12:00:00.000";
    if (reason === "owner") f.state.session!.userId = 2;
    if (reason === "epoch") session.mfaVersion = 3;
    if (reason === "idle") {
      f.state.session!.issuedAt = "2026-12-12 10:00:00.000";
      f.state.session!.lastActivityAt = "2026-12-12 11:00:00.000";
      f.state.session!.absoluteExpiresAt = "2026-12-12 22:00:00.000";
    }
    if (reason === "absolute")
      f.state.session!.absoluteExpiresAt = "2026-12-12 12:00:00.000";
    if (reason === "future")
      f.state.session!.lastActivityAt = "2026-12-12 12:00:01.000";
    if (reason === "impersonated") session.impersonatedBy = 2;
    if (reason === "unverified") session.mfaVerified = false;
    await expect(
      f.store.transaction(1, 2, tx => tx.assertActorSession(session, AT))
    ).rejects.toThrow();
    expect(f.statements.at(-1)?.sql).toBe("rollback");
  });
  it.each(["idle", "absolute"] as const)(
    "rejects database-clock queued %s expiry with a stale JavaScript clock",
    async reason => {
      const f = fakeMysql();
      if (reason === "absolute")
        f.state.session!.absoluteExpiresAt = "2026-12-12 12:01:00.000";
      f.setSqlClock(
        new Date(
          reason === "idle" ? "2026-12-12T13:00:00Z" : "2026-12-12T12:01:00Z"
        )
      );
      await expect(
        f.store.transaction(1, 2, tx => tx.assertActorSession(SESSION, AT))
      ).rejects.toThrow();
      expect(f.statements.at(-1)?.sql).toBe("rollback");
    }
  );
  it("post-write expiry rolls back target changes and metadata instead of committing a stale actor decision", async () => {
    const f = fakeMysql();
    const before = structuredClone(f.state);
    await expect(
      f.store.transaction(1, 2, async tx => {
        await tx.assertActorSession(SESSION, AT);
        tx.target.factor.version++;
        await tx.target.saveFactor();
        await tx.insertRequest(RECORD);
        f.setClock(new Date("2026-12-12T13:00:00Z"));
        await tx.assertActorSession(SESSION, AT);
      })
    ).rejects.toThrow();
    expect(f.state).toEqual(before);
  });
  it("claims notification before dispatch exactly once, updates only notice and preserves reset record", async () => {
    const f = fakeMysql();
    await f.store.transaction(1, 2, tx => tx.insertRequest(RECORD));
    const immutable = structuredClone(f.state.datasets[0]);
    expect(await f.store.claimNotification(REQUEST, AT)).toEqual(RECORD);
    expect(await f.store.claimNotification(REQUEST, AT)).toBeNull();
    await f.store.finishNotification(REQUEST, "failed", AT);
    expect(await f.store.claimNotification(REQUEST, AT)).toBeNull();
    expect(f.state.datasets[0]).toEqual(immutable);
    await f.store.transaction(1, 2, async tx => {
      expect(await tx.request(REQUEST)).toEqual(RECORD);
      expect(await tx.notificationStatus(REQUEST)).toBe("failed");
      expect(await tx.history()).toEqual([
        { ...RECORD, notificationStatus: "failed" },
      ]);
    });
    for (const statement of f.statements.filter(row =>
      row.sql.startsWith("update `management_hq_datasets`")
    ))
      expect(statement.params.at(-1)).toContain(":notice:");
    const history = f.statements.find(row => row.sql.includes("like ?"))!;
    expect(history.params.at(-1)).toBe(10);
  });
  it("rejects missing storage and duplicate immutable requests without a schema fallback", async () => {
    await expect(
      createDrizzleMfaSupportStore(async () => null).transaction(
        1,
        2,
        async () => true
      )
    ).rejects.toThrow();
    const f = fakeMysql();
    await f.store.transaction(1, 2, tx => tx.insertRequest(RECORD));
    await expect(
      f.store.transaction(1, 2, tx => tx.insertRequest(RECORD))
    ).rejects.toThrow();
    expect(f.state.datasets).toHaveLength(2);
  });
});
