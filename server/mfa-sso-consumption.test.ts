import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import { COOKIE_NAME } from "../shared/const";

const mocks = vi.hoisted(() => ({
  database: vi.fn(),
  state: vi.fn(),
  feature: vi.fn(),
  byId: vi.fn(),
  byOpenId: vi.fn(),
  rawPool: vi.fn(),
}));
vi.mock("./_core/env", () => ({
  ENV: {
    appId: "offline-sso-consumption",
    cookieSecret: "offline-sso-consumption-secret-123456789012345",
    oAuthServerUrl: "https://auth.invalid",
  },
}));
vi.mock("./db", () => ({
  getDb: mocks.database,
  getUserById: mocks.byId,
  getUserByOpenId: mocks.byOpenId,
  getRawDbPool: mocks.rawPool,
}));
vi.mock("./mfa-service", () => ({
  readMfaState: mocks.state,
  mfaFeatureEnabled: mocks.feature,
}));
// Authentication, merge classification, handoff MACs and Drizzle remain real.
import { sdk } from "./_core/sdk";
import {
  consumeMfaSsoToken,
  createPortalHandoffToken,
  verifyPortalHandoffToken,
} from "./mfa-handoff";

const USER = 47;
const RECORD = 81;
const NOW = new Date("2026-12-08T12:00:00.000Z");
const LEGACY = "a".repeat(96);
type Row = Record<string, any>;
type State = Record<
  "factors" | "accounts" | "merges" | "staff" | "tokens" | "profiles",
  Row[]
>;
type Statement = { connection: number; sql: string; params: unknown[] };
const sqlDate = (date: Date) =>
  date.toISOString().slice(0, -1).replace("T", " ");
const fromSqlDate = (value: unknown) =>
  new Date(String(value).replace(" ", "T") + "Z");

/** Synthetic MySQL boundary only: real Drizzle SQL, mapping and BEGIN/COMMIT/ROLLBACK.
 * One connection at a time models the shared factor-row lock. Each connection
 * stages a snapshot; rollback discards it rather than leaking another winner's state.
 */
function fixture(enabled = true, version = 2) {
  let stored: State = {
    factors: [{ userId: USER, enabled, version }],
    accounts: [
      {
        id: USER,
        openId: "agent_offline_sso",
        name: "Offline pilot",
        email: "pilot@example.test",
        role: "agent",
        isActive: true,
        portalStatus: "active",
        mustChangePassword: false,
      },
    ],
    merges: [{ id: 9, sourceUserId: 999, primaryUserId: 998 }],
    staff: [{ id: 10, staffUserId: 999, status: "active" }],
    tokens: [
      {
        id: RECORD,
        userId: USER,
        token: LEGACY,
        usedAt: null,
        expiresAt: new Date(NOW.getTime() + 60_000),
      },
    ],
    profiles: [
      { userId: 999, uniqueAgentId: "NOT-THIS-USER" },
      { userId: USER, uniqueAgentId: "JLT-0047" },
    ],
  };
  const statements: Statement[] = [];
  let tail = Promise.resolve();
  let connection = 0;
  let beforeSnapshot: (() => void) | undefined;
  let fault: "token-write" | "profile-read" | undefined;
  let atFactor: (() => Promise<void>) | undefined;
  let onQueued: (() => void) | undefined;
  const tables: Record<string, keyof State> = {
    portal_mfa_factors: "factors",
    users: "accounts",
    agent_record_merges: "merges",
    business_staff_memberships: "staff",
    sso_tokens: "tokens",
    agent_crm_profiles: "profiles",
  };
  const columns: Record<string, string> = {
    portal_mfa_factors: "userId",
    users: "id",
    agent_record_merges: "sourceUserId",
    business_staff_memberships: "staffUserId",
    agent_crm_profiles: "userId",
  };
  const pool = {
    async getConnection() {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>(resolve => {
        release = resolve;
      });
      if (connection === 1) onQueued?.();
      await previous;
      const id = ++connection;
      let staged: State | undefined;
      return {
        release,
        async query(query: { sql: string } | string, params: unknown[] = []) {
          const sql = typeof query === "string" ? query : query.sql;
          statements.push({
            connection: id,
            sql,
            params: structuredClone(params),
          });
          if (sql === "begin") {
            // Represents a different transaction committing after a preliminary
            // read, before this transaction acquires the factor lock/snapshot.
            beforeSnapshot?.();
            beforeSnapshot = undefined;
            staged = structuredClone(stored);
          } else if (sql === "commit") {
            expect(staged).toBeDefined();
            stored = staged!;
            staged = undefined;
          } else if (sql === "rollback") {
            expect(staged).toBeDefined();
            staged = undefined;
          } else {
            expect(
              staged,
              "all helper reads/writes must be in its transaction"
            ).toBeDefined();
            if (sql.startsWith("select ")) {
              const table = / from `([^`]+)`/.exec(sql)![1];
              if (
                [
                  "portal_mfa_recovery_codes",
                  "portal_mfa_audit_events",
                  "portal_mfa_login_challenges",
                ].includes(table)
              ) {
                expect(sql).toMatch(/ limit \?$/);
                expect(params).toEqual([0]);
                return [[], []];
              }
              const key = tables[table];
              const column = columns[table];
              if (!key || !column) throw new Error(`Unexpected select: ${sql}`);
              const limited = [
                "agent_record_merges",
                "business_staff_memberships",
                "agent_crm_profiles",
              ].includes(table);
              const locked = table !== "agent_crm_profiles";
              expect(sql.slice(sql.indexOf(" where "))).toBe(
                ` where \`${table}\`.\`${column}\` = ?${limited ? " limit ?" : ""}${locked ? " for update" : ""}`
              );
              expect(params).toHaveLength(limited ? 2 : 1);
              if (limited) expect(params[1]).toBe(1);
              if (table === "portal_mfa_factors" && id === 1)
                await atFactor?.();
              if (table === "agent_crm_profiles" && fault === "profile-read")
                throw new Error("Offline CRM profile read failure");
              let rows = staged![key].filter(row => row[column] === params[0]);
              if (limited) rows = rows.slice(0, Number(params[1]));
              const selected = sql
                .slice(7, sql.indexOf(" from "))
                .split(", ")
                .map(value => /`([^`]+)`/.exec(value)![1]);
              // mysql2 rowsAsArray and timestamp driver representations, not
              // direct references that would bypass Drizzle's row decoding.
              return [
                rows.map(row =>
                  selected.map(column => {
                    const value = row[column] ?? null;
                    return value instanceof Date ? sqlDate(value) : value;
                  })
                ),
                [],
              ];
            }
            if (sql.startsWith("insert into `portal_mfa_factors`")) {
              expect(sql).toContain("on duplicate key update `userId` = ?");
              expect(params).toHaveLength(2);
              expect(params[1]).toBe(params[0]);
              if (!staged!.factors.some(row => row.userId === params[0]))
                staged!.factors.push({
                  userId: params[0],
                  enabled: false,
                  version: 0,
                });
            } else if (sql.startsWith("update `sso_tokens`")) {
              expect(sql).toBe(
                "update `sso_tokens` set `usedAt` = ? where (`sso_tokens`.`id` = ? and `sso_tokens`.`token` = ? and `sso_tokens`.`userId` = ? and `sso_tokens`.`usedAt` is null and `sso_tokens`.`expiresAt` > ?)"
              );
              expect(params).toHaveLength(5);
              const [usedAt, recordId, token, userId, at] = params;
              expect(usedAt).toBe(at);
              const matched = staged!.tokens.filter(
                row =>
                  row.id === recordId &&
                  row.token === token &&
                  row.userId === userId &&
                  row.usedAt === null &&
                  row.expiresAt.getTime() > fromSqlDate(at).getTime()
              );
              matched.forEach(row => {
                row.usedAt = fromSqlDate(usedAt);
              });
              if (fault === "token-write")
                throw new Error("Offline token write failure");
              return [{ affectedRows: matched.length }, []];
            } else throw new Error(`Unexpected statement: ${sql}`);
          }
          return [{ affectedRows: 1 }, []];
        },
      };
    },
  };
  const database = drizzle(pool as any, { logger: false });
  mocks.database.mockResolvedValue(database);
  mocks.byId.mockImplementation(async id =>
    structuredClone(stored.accounts.find(row => row.id === id))
  );
  // The direct SDK signer now checks the current account for pending recovery.
  mocks.byOpenId.mockImplementation(async openId =>
    structuredClone(stored.accounts.find(row => row.openId === openId))
  );
  mocks.rawPool.mockResolvedValue({
    execute: async (sql: string) => {
      expect(sql).toBe(
        "SELECT sourceUserId, primaryUserId FROM agent_record_merges"
      );
      return [structuredClone(stored.merges), []];
    },
  });
  mocks.state.mockImplementation(async id => {
    const factor = stored.factors.find(row => row.userId === id);
    return {
      enabled: factor?.enabled ?? false,
      version: factor?.version ?? 0,
      enabledAt: null,
      recoveryCodesRemaining: 0,
    };
  });
  return {
    get stored() {
      return stored;
    },
    statements,
    beforeSnapshot: (change: () => void) => {
      beforeSnapshot = change;
    },
    fail: (value: typeof fault) => {
      fault = value;
    },
    pauseAtFactor() {
      let locked!: () => void;
      let release!: () => void;
      const reached = new Promise<void>(resolve => {
        locked = resolve;
      });
      const held = new Promise<void>(resolve => {
        release = resolve;
      });
      const queued = new Promise<void>(resolve => {
        onQueued = resolve;
      });
      atFactor = async () => {
        locked();
        await held;
      };
      return { reached, queued, release };
    },
    async issue() {
      const state = await mocks.state(USER);
      const cookie = await sdk.signSession({
        openId: stored.accounts[0].openId,
        name: "Offline pilot",
        appId: "offline-sso-consumption",
        mfaVersion: state.version,
        mfaVerified: state.enabled,
      });
      const token = await createPortalHandoffToken("orbit-sso", USER, {
        headers: { cookie: `${COOKIE_NAME}=${cookie}` },
      } as any);
      expect(token).toMatch(/^[a-f0-9]{96}$/);
      stored.tokens[0].token = token;
      return token;
    },
  };
}
const writes = (f: ReturnType<typeof fixture>) =>
  f.statements.filter(s => s.sql.startsWith("update `sso_tokens`"));
const profileReads = (f: ReturnType<typeof fixture>) =>
  f.statements.filter(s => s.sql.includes("from `agent_crm_profiles`"));

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("PORTAL_MFA_ENCRYPTION_KEY", "34".repeat(32));
  mocks.feature.mockReturnValue(true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("actual MFA SSO consumption at the offline MySQL boundary", () => {
  it("locks factor -> fresh user -> merge -> staff, CAS-consumes and reads fresh CRM in one commit", async () => {
    const f = fixture();
    const token = await f.issue();
    f.beforeSnapshot(() => {
      f.stored.profiles[1].uniqueAgentId = "JLT-FRESH";
    });
    const result = await consumeMfaSsoToken(token, RECORD, USER);
    expect(result).toMatchObject({
      agent: { id: USER, isActive: true },
      uniqueAgentId: "JLT-FRESH",
    });
    expect(f.stored.tokens[0].usedAt).toEqual(NOW);
    const locks = f.statements.filter(s => s.sql.endsWith("for update"));
    expect(locks.map(s => /from `([^`]+)`/.exec(s.sql)![1])).toEqual([
      "portal_mfa_factors",
      "users",
      "agent_record_merges",
      "business_staff_memberships",
    ]);
    expect(locks.map(s => s.params)).toEqual([
      [USER],
      [USER],
      [USER, 1],
      [USER, 1],
    ]);
    expect(writes(f)[0].params).toEqual([
      sqlDate(NOW),
      RECORD,
      token,
      USER,
      sqlDate(NOW),
    ]);
    expect(f.statements.indexOf(profileReads(f)[0])).toBeGreaterThan(
      f.statements.indexOf(writes(f)[0])
    );
    expect(new Set(f.statements.map(s => s.connection)).size).toBe(1);
    expect(f.statements[0].sql).toBe("begin");
    expect(f.statements.at(-1)!.sql).toBe("commit");
    expect(f.statements.some(s => /\b(CREATE|ALTER)\b/i.test(s.sql))).toBe(
      false
    );
  });

  it("a successfully consumed real-MAC bearer cannot be replayed", async () => {
    const f = fixture();
    const token = await f.issue();
    await consumeMfaSsoToken(token, RECORD, USER);
    const committed = structuredClone(f.stored);
    await expect(consumeMfaSsoToken(token, RECORD, USER)).rejects.toMatchObject(
      { code: "UNAUTHORIZED", message: "Token expired or already used." }
    );
    expect(f.stored).toEqual(committed);
    expect(profileReads(f)).toHaveLength(1);
    expect(f.statements.at(-1)!.sql).toBe("rollback");
  });

  it("concurrent real-MAC redemptions serialize snapshots and have exactly one consuming winner", async () => {
    const f = fixture();
    const token = await f.issue();
    const gate = f.pauseAtFactor();
    const first = consumeMfaSsoToken(token, RECORD, USER);
    await gate.reached;
    // Overlap at the DB lock, after the first dynamic import has resolved.
    const second = consumeMfaSsoToken(token, RECORD, USER);
    const completed = Promise.allSettled([first, second]);
    try {
      await gate.queued;
      expect(f.stored.tokens[0].usedAt).toBeNull();
      expect(f.statements.some(s => s.sql === "commit")).toBe(false);
    } finally {
      gate.release();
    }
    const outcomes = await completed;
    expect(
      outcomes.filter(result => result.status === "fulfilled")
    ).toHaveLength(1);
    const loser = outcomes.find(
      result => result.status === "rejected"
    ) as PromiseRejectedResult;
    expect(loser.reason).toMatchObject({
      code: "UNAUTHORIZED",
      message: "Token expired or already used.",
    });
    expect(f.stored.tokens[0].usedAt).toEqual(NOW);
    expect(f.statements.filter(s => s.sql === "commit")).toHaveLength(1);
    expect(f.statements.filter(s => s.sql === "rollback")).toHaveLength(1);
    expect(profileReads(f)).toHaveLength(1);
    const firstEnd = f.statements.findIndex(
      s => s.connection === 1 && s.sql === "commit"
    );
    const nextBegin = f.statements.findIndex(
      s => s.connection === 2 && s.sql === "begin"
    );
    expect(nextBegin).toBeGreaterThan(firstEnd);
  });

  it.each([
    ["first enrollment", false, 0, true, 1],
    ["revocation", true, 2, false, 3],
    ["version rotation", true, 2, true, 3],
    ["enabled-state change", true, 2, false, 2],
  ] as const)(
    "denies an old real MAC after %s commits between preliminary read and factor lock",
    async (_label, enabled, version, nextEnabled, nextVersion) => {
      const f = fixture(enabled, version);
      const token = await f.issue();
      const preliminary = await verifyPortalHandoffToken(
        token,
        "orbit-sso",
        USER
      );
      expect(preliminary).toMatchObject({ enabled, version });
      mocks.state.mockResolvedValue(preliminary); // Deliberately stale optimistic read.
      const reads = mocks.state.mock.calls.length;
      f.beforeSnapshot(() => {
        Object.assign(f.stored.factors[0], {
          enabled: nextEnabled,
          version: nextVersion,
        });
      });
      await expect(
        consumeMfaSsoToken(token, RECORD, USER)
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(mocks.state).toHaveBeenCalledTimes(reads); // Redemption cannot trust readMfaState.
      expect(f.stored.factors[0]).toMatchObject({
        enabled: nextEnabled,
        version: nextVersion,
      });
      expect(f.stored.tokens[0].usedAt).toBeNull();
      expect(writes(f)).toHaveLength(0);
      expect(profileReads(f)).toHaveLength(0);
      expect(f.statements.at(-1)!.sql).toBe("rollback");
    }
  );

  it.each(["token-write", "profile-read"] as const)(
    "%s failure rolls back the bearer and a newly inserted factor; retry succeeds",
    async fault => {
      const f = fixture(false, 0);
      const token = await f.issue();
      f.stored.factors = [];
      const original = structuredClone(f.stored);
      f.fail(fault);
      await expect(
        consumeMfaSsoToken(token, RECORD, USER)
      ).rejects.toMatchObject({
        cause: {
          message:
            fault === "token-write"
              ? "Offline token write failure"
              : "Offline CRM profile read failure",
        },
      });
      expect(f.stored).toEqual(original);
      expect(writes(f)).toHaveLength(1);
      expect(f.statements.at(-1)!.sql).toBe("rollback");
      expect(f.statements.some(s => s.sql === "commit")).toBe(false);
      f.fail(undefined);
      await expect(
        consumeMfaSsoToken(token, RECORD, USER)
      ).resolves.toMatchObject({ uniqueAgentId: "JLT-0047" });
      expect(f.stored.tokens[0].usedAt).toEqual(NOW);
      expect(f.stored.factors).toEqual([
        { userId: USER, enabled: false, version: 0 },
      ]);
    }
  );

  it.each([
    [
      "inactive",
      (s: State) => {
        s.accounts[0].isActive = false;
      },
      "UNAUTHORIZED",
    ],
    [
      "deleted",
      (s: State) => {
        s.accounts = [];
      },
      "UNAUTHORIZED",
    ],
    [
      "cancelled",
      (s: State) => {
        s.accounts[0].portalStatus = "cancelled";
      },
      "UNAUTHORIZED",
    ],
    [
      "paused",
      (s: State) => {
        s.accounts[0].portalStatus = "paused";
      },
      "UNAUTHORIZED",
    ],
    [
      "suspended",
      (s: State) => {
        s.accounts[0].portalStatus = "suspended";
      },
      "UNAUTHORIZED",
    ],
    [
      "password-reset required",
      (s: State) => {
        s.accounts[0].mustChangePassword = true;
      },
      "UNAUTHORIZED",
    ],
    [
      "read-only bot",
      (s: State) => {
        s.accounts[0].email = " 1T0PBSH3@MAIL.GROKBOT.COM ";
      },
      "UNAUTHORIZED",
    ],
    [
      "merged archive",
      (s: State) => {
        s.merges.push({ id: 20, sourceUserId: USER, primaryUserId: 48 });
      },
      "UNAUTHORIZED",
    ],
    [
      "active staff",
      (s: State) => {
        s.staff.push({ id: 21, staffUserId: USER, status: "active" });
      },
      "FORBIDDEN",
    ],
    [
      "revoked staff",
      (s: State) => {
        s.staff.push({ id: 21, staffUserId: USER, status: "revoked" });
      },
      "FORBIDDEN",
    ],
  ] as const)(
    "fresh locked identity denies %s even after valid issuance",
    async (_label, change, code) => {
      const f = fixture();
      const token = await f.issue();
      change(f.stored); // Issuance's getUserById has already returned an allowed snapshot.
      const changed = structuredClone(f.stored);
      await expect(
        consumeMfaSsoToken(token, RECORD, USER)
      ).rejects.toMatchObject({ code });
      expect(f.stored).toEqual(changed);
      expect(writes(f)).toHaveLength(0);
      expect(profileReads(f)).toHaveLength(0);
      expect(f.statements.at(-1)!.sql).toBe("rollback");
    }
  );

  it("never-enrolled legacy bearer remains compatible and absent CRM is null, not an outside read", async () => {
    const f = fixture(false, 0);
    f.stored.factors = [];
    f.stored.profiles = [];
    await expect(
      consumeMfaSsoToken(LEGACY, RECORD, USER)
    ).resolves.toMatchObject({ uniqueAgentId: null });
    expect(f.stored.factors).toEqual([
      { userId: USER, enabled: false, version: 0 },
    ]);
    expect(f.stored.tokens[0].usedAt).toEqual(NOW);
    expect(profileReads(f)).toHaveLength(1);
  });

  it("previously revoked identity rejects legacy bearer but accepts its current disabled-version MAC", async () => {
    const f = fixture(false, 3);
    await expect(
      consumeMfaSsoToken(LEGACY, RECORD, USER)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(writes(f)).toHaveLength(0);
    const token = await f.issue();
    await expect(
      consumeMfaSsoToken(token, RECORD, USER)
    ).resolves.toMatchObject({ agent: { id: USER } });
  });

  it.each([
    "expired",
    "expires now",
    "wrong record ID",
    "wrong bearer",
    "wrong user ID",
    "already used",
  ] as const)(
    "CAS rejects %s without consuming or reading CRM (genuine never-enrolled compatibility)",
    async label => {
      const f = fixture(false, 0);
      let recordId = RECORD;
      let token = LEGACY;
      let userId = USER;
      if (label === "expired")
        f.stored.tokens[0].expiresAt = new Date(NOW.getTime() - 1_000);
      if (label === "expires now") f.stored.tokens[0].expiresAt = NOW;
      if (label === "wrong record ID") recordId++;
      if (label === "wrong bearer") token = "b".repeat(96);
      if (label === "wrong user ID") {
        userId++;
        f.stored.accounts.push({
          ...f.stored.accounts[0],
          id: userId,
          openId: "agent_other",
        });
        f.stored.factors.push({ userId, enabled: false, version: 0 });
      }
      if (label === "already used")
        f.stored.tokens[0].usedAt = new Date(NOW.getTime() - 1_000);
      const original = structuredClone(f.stored);
      await expect(
        consumeMfaSsoToken(token, recordId, userId)
      ).rejects.toMatchObject({
        code: "UNAUTHORIZED",
        message: "Token expired or already used.",
      });
      expect(writes(f)[0].params).toEqual([
        sqlDate(NOW),
        recordId,
        token,
        userId,
        sqlDate(NOW),
      ]);
      expect(f.stored).toEqual(original);
      expect(profileReads(f)).toHaveLength(0);
      expect(f.statements.at(-1)!.sql).toBe("rollback");
    }
  );

  it("rejects MAC tampering before CAS even if the stored bearer exactly matches", async () => {
    const f = fixture();
    const real = await f.issue();
    const tampered = real.slice(0, -1) + (real.endsWith("0") ? "1" : "0");
    f.stored.tokens[0].token = tampered;
    await expect(
      consumeMfaSsoToken(tampered, RECORD, USER)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(writes(f)).toHaveLength(0);
    expect(f.stored.tokens[0].usedAt).toBeNull();
  });

  it.each(["feature off", "missing database", "missing key"] as const)(
    "fails closed before transaction when %s",
    async label => {
      const f = fixture(false, 0);
      if (label === "feature off") mocks.feature.mockReturnValue(false);
      if (label === "missing database") mocks.database.mockResolvedValue(null);
      if (label === "missing key") vi.stubEnv("PORTAL_MFA_ENCRYPTION_KEY", "");
      await expect(
        consumeMfaSsoToken(LEGACY, RECORD, USER)
      ).rejects.toMatchObject({
        code:
          label === "missing key" ? "INTERNAL_SERVER_ERROR" : "UNAUTHORIZED",
      });
      expect(f.statements).toHaveLength(0);
      expect(f.stored.tokens[0].usedAt).toBeNull();
    }
  );
});
