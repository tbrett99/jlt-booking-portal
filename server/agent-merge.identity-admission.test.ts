import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./db", () => ({ getRawDbPool: vi.fn(() => { throw new Error("No live database allowed"); }) }));
import { buildMergePlan, executeAgentMerge, loadMergeScope, type MergeExecution } from "./agent-merge-service";
import { createGoCardlessIdentityAdmission } from "./gocardless-identity-admission";
import { withGoCardlessEmailLinkLock } from "./gocardless-email-link-lock";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}
async function flush() { for (let i = 0; i < 30; i++) await Promise.resolve(); }
const actor = { id: 99, name: "Offline Operator" };
const validInput = (): MergeExecution => ({
  sourceUserId: 20, primaryUserId: 10, previewToken: "unused-for-already-merged",
  reason: "Verified same agent identity", confirmation: "MERGE 20 INTO 10",
  samePersonConfirmed: true, primaryChoicesConfirmed: true, archivedLearningConfirmed: true,
});

function session(options: {
  getLock?: () => Promise<number | null>;
  unlock?: () => Promise<number>;
  commit?: () => Promise<void>;
  rollback?: () => Promise<void>;
  alreadyMerged?: boolean;
} = {}) {
  const sequence: string[] = [];
  const users = [10, 20].map(id => ({ id, role: "agent", name: `Offline Agent ${id}`, email: `${id}@example.test`, commissionRatePct: "70.00", portalStatus: "active" }));
  const profiles = [10, 20].map((userId, i) => ({ id: i + 1, userId, uniqueAgentId: `OFFLINE-${userId}` }));
  const metadata = [
    ...Object.keys(users[0]).map(columnName => ({ tableName: "users", columnName })),
    ...["id", "sourceUserId", "primaryUserId"].map(columnName => ({ tableName: "agent_record_merges", columnName })),
    ...Object.keys(profiles[0]).map(columnName => ({ tableName: "agent_crm_profiles", columnName })),
  ];
  const connection = {
    sequence,
    beginTransaction: vi.fn(async () => { sequence.push("begin"); }),
    commit: vi.fn(async () => { sequence.push("commit-start"); await options.commit?.(); sequence.push("commit-complete"); }),
    rollback: vi.fn(async () => { sequence.push("rollback-start"); await options.rollback?.(); sequence.push("rollback-complete"); }),
    release: vi.fn(() => { sequence.push("pool-release"); }),
    destroy: vi.fn(() => { sequence.push("destroy"); }),
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("GET_LOCK")) {
        expect(params[0]).toBe("jlt-gc-email-links");
        if (sql === "SELECT GET_LOCK(?,10) AS acquired") expect(params).toEqual(["jlt-gc-email-links"]);
        else expect(params).toEqual(["jlt-gc-email-links", 10]);
        sequence.push("get-lock"); return [[{ acquired: options.getLock ? await options.getLock() : 1 }]];
      }
      if (sql === "SELECT RELEASE_LOCK(?) AS released") {
        expect(params).toEqual(["jlt-gc-email-links"]);
        sequence.push("unlock-start"); const released = options.unlock ? await options.unlock() : 1;
        sequence.push("unlock-complete"); return [[{ released }]];
      }
      if (sql === "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE") return [[]];
      if (sql === "SELECT * FROM agent_record_merges WHERE sourceUserId = ? FOR UPDATE") return [options.alreadyMerged ? [{ sourceUserId: 20, primaryUserId: 10 }] : []];
      if (sql.includes("FROM information_schema.COLUMNS")) return [metadata];
      if (sql.includes("FROM information_schema.STATISTICS")) return [[]];
      if (/^SELECT \* FROM users WHERE id IN/.test(sql)) return [users];
      if (/^SELECT \* FROM agent_record_merges WHERE sourceUserId IN/.test(sql)) return [[]];
      if (/^SELECT \* FROM `agent_crm_profiles` WHERE/.test(sql)) return [profiles];
      if (sql.startsWith("INSERT INTO agent_record_merges ")) { sequence.push("manifest-insert"); return [{ affectedRows: 1 }]; }
      if (sql.startsWith("UPDATE users SET isActive=0")) { sequence.push("archive-source"); return [{ affectedRows: 1 }]; }
      if (sql === "SELECT id FROM users WHERE openId = ?") { sequence.push("login-lookup"); return [[{ id: 901 }]]; }
      throw new Error(`Unexpected offline SQL: ${sql}`);
    }),
  };
  return connection;
}

function boundedPool(makeSession: () => ReturnType<typeof session>) {
  let active = 0, peak = 0;
  const waiters: Array<() => void> = [];
  const sessions: Array<ReturnType<typeof session>> = [];
  const pool = {
    sessions,
    get active() { return active; }, get peak() { return peak; }, get waiting() { return waiters.length; },
    getConnection: vi.fn(async () => {
      if (active >= 10) await new Promise<void>(resolve => waiters.push(resolve));
      active++; peak = Math.max(peak, active);
      const connection = makeSession(); sessions.push(connection);
      let returned = false;
      const finish = () => { if (!returned) { returned = true; active--; waiters.shift()?.(); } };
      const release = connection.release.getMockImplementation()!;
      const destroy = connection.destroy.getMockImplementation()!;
      connection.release.mockImplementation(() => { release(); finish(); });
      connection.destroy.mockImplementation(() => { destroy(); finish(); });
      return connection;
    }),
    async login() {
      const connection = await pool.getConnection();
      try { return await connection.query("SELECT id FROM users WHERE openId = ?", ["unrelated-login"]); }
      finally { connection.release(); }
    },
  };
  return pool;
}

beforeEach(() => { vi.useFakeTimers(); vi.stubEnv("JWT_SECRET", "offline-identity-admission-test-only-signing-secret"); });
afterEach(() => { expect(vi.getTimerCount()).toBe(0); vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("merge identity admission", () => {
  it("shares production admission with staff/enrichment and keeps 32 mixed waiters outside a ten-session pool", async () => {
    const provider = deferred();
    const pool = boundedPool(() => session({ alreadyMerged: true }));
    // No admission override: both wrappers must use the same production singleton.
    const first = withGoCardlessEmailLinkLock(async () => {
      await pool.login(); // Enrichment can use a nested shared-pool database lookup.
      await provider.promise;
    }, { pool, makeDatabase: () => ({}) });
    await flush();
    const waiters = Array.from({ length: 32 }, (_, i) => i % 2
      ? executeAgentMerge(validInput(), actor, { pool })
      : withGoCardlessEmailLinkLock(async () => "staff-linked", { pool, makeDatabase: () => ({}) }));
    await expect(executeAgentMerge(validInput(), actor, { pool })).rejects.toMatchObject({ code: "CONFLICT" });
    await flush();
    expect(pool.active).toBe(1); expect(pool.waiting).toBe(0); expect(pool.sessions).toHaveLength(2);
    expect(pool.sessions[0].query.mock.calls.filter(([sql]) => sql.includes("GET_LOCK"))).toHaveLength(1);
    await expect(pool.login()).resolves.toEqual([[{ id: 901 }]]);
    provider.resolve(); await first; await Promise.all(waiters);
    expect(pool.active).toBe(0); expect(pool.peak).toBe(2); expect(pool.waiting).toBe(0);
    const merges = pool.sessions.filter(c => c.beginTransaction.mock.calls.length > 0);
    expect(merges).toHaveLength(16);
    for (const connection of merges) {
      expect(connection.sequence.indexOf("rollback-complete")).toBeLessThan(connection.sequence.indexOf("unlock-start"));
      expect(connection.sequence.at(-1)).toBe("pool-release");
    }
  });

  it("waits outside checkout when an external process holds the identity lock and expires queued merges", async () => {
    const external = deferred<number>();
    let firstSession = true;
    const pool = boundedPool(() => {
      const connection = session(firstSession ? { getLock: () => external.promise, alreadyMerged: true } : { alreadyMerged: true });
      firstSession = false; return connection;
    });
    const admission = createGoCardlessIdentityAdmission({ waitingDeadlineMs: 10 });
    const first = executeAgentMerge(validInput(), actor, { pool, admission });
    await flush();
    const waiters = Array.from({ length: 32 }, () => executeAgentMerge(validInput(), actor, { pool, admission }).catch(error => error));
    await expect(pool.login()).resolves.toEqual([[{ id: 901 }]]);
    await vi.advanceTimersByTimeAsync(10);
    expect(await Promise.all(waiters)).toEqual(Array.from({ length: 32 }, () => expect.objectContaining({ code: "CONFLICT" })));
    expect(pool.getConnection).toHaveBeenCalledTimes(2); expect(pool.active).toBe(1); expect(pool.waiting).toBe(0);
    external.resolve(1); await expect(first).resolves.toMatchObject({ alreadyMerged: true });
    await expect(executeAgentMerge(validInput(), actor, { pool, admission })).resolves.toMatchObject({ alreadyMerged: true });
    expect(pool.active).toBe(0);
  });

  it("retains admission until the real merge commit and asynchronous named-lock release finish", async () => {
    const commit = deferred(); const unlock = deferred<number>();
    const firstConnection = session({ commit: () => commit.promise, unlock: () => unlock.promise });
    const plan = buildMergePlan(await loadMergeScope(firstConnection, 20, 10), actor.id);
    expect(plan.preview.blockers).toEqual([]);
    firstConnection.sequence.length = 0; firstConnection.query.mockClear();
    const makeSession = vi.fn(() => session({ alreadyMerged: true })).mockReturnValueOnce(firstConnection);
    const pool = boundedPool(makeSession); const admission = createGoCardlessIdentityAdmission();
    const first = executeAgentMerge({ ...validInput(), previewToken: plan.preview.token }, actor, { pool, admission });
    await flush(); expect(firstConnection.commit).toHaveBeenCalledOnce();
    const next = executeAgentMerge(validInput(), actor, { pool, admission });
    await flush(); expect(pool.getConnection).toHaveBeenCalledOnce(); expect(firstConnection.sequence).not.toContain("unlock-start");
    commit.resolve(); await flush();
    expect(firstConnection.sequence).toContain("commit-complete"); expect(firstConnection.sequence).toContain("unlock-start");
    expect(pool.getConnection).toHaveBeenCalledOnce(); expect(firstConnection.release).not.toHaveBeenCalled();
    unlock.resolve(1);
    await expect(first).resolves.toEqual({ success: true, alreadyMerged: false, primaryUserId: 10 });
    await expect(next).resolves.toMatchObject({ alreadyMerged: true });
    expect(firstConnection.sequence).toEqual(["get-lock", "begin", "manifest-insert", "archive-source", "commit-start", "commit-complete", "unlock-start", "unlock-complete", "pool-release"]);
    expect(pool.active).toBe(0);
  });

  it("waits for rollback and unlock after merge validation fails without changing the error", async () => {
    const rollback = deferred(); const unlock = deferred<number>();
    const connection = session({ rollback: () => rollback.promise, unlock: () => unlock.promise });
    const pool = boundedPool(vi.fn(() => session({ alreadyMerged: true })).mockReturnValueOnce(connection));
    const admission = createGoCardlessIdentityAdmission();
    const first = executeAgentMerge(validInput(), actor, { pool, admission }).catch(error => error);
    await flush(); expect(connection.rollback).toHaveBeenCalledOnce();
    const next = executeAgentMerge(validInput(), actor, { pool, admission });
    await flush(); expect(pool.getConnection).toHaveBeenCalledOnce();
    rollback.resolve(); await flush(); expect(pool.getConnection).toHaveBeenCalledOnce();
    expect(connection.sequence.indexOf("rollback-complete")).toBeLessThan(connection.sequence.indexOf("unlock-start"));
    unlock.resolve(1); expect((await first).message).toMatch(/Refresh the merge preview/); await next;
    expect(connection.commit).not.toHaveBeenCalled(); expect(pool.active).toBe(0);
  });

  it("destroys the session after uncertain GET_LOCK failure rather than rolling back or returning it to the pool", async () => {
    const connection = session({ getLock: async () => { throw new Error("GET_LOCK response lost after server acquisition"); } });
    const pool = boundedPool(vi.fn(() => session({ alreadyMerged: true })).mockReturnValueOnce(connection));
    const admission = createGoCardlessIdentityAdmission();
    await expect(executeAgentMerge(validInput(), actor, { pool, admission })).rejects.toThrow("GET_LOCK response lost after server acquisition");
    expect(connection.destroy).toHaveBeenCalledOnce(); expect(connection.release).not.toHaveBeenCalled();
    expect(connection.rollback).not.toHaveBeenCalled(); expect(connection.beginTransaction).not.toHaveBeenCalled();
    expect(connection.query).toHaveBeenCalledOnce();
    await expect(executeAgentMerge(validInput(), actor, { pool, admission })).resolves.toMatchObject({ alreadyMerged: true });
    expect(pool.active).toBe(0);
  });

  it.each([
    ["empty", []], ["missing", undefined], ["null rows", null], ["object rows", { acquired: 1 }],
    ["multiple", [{ acquired: 1 }, { acquired: 0 }]], ["missing value", [{}]], ["null row", [null]],
    ["array row", [[]]], ["true", [{ acquired: true }]], ["false", [{ acquired: false }]],
    ["string one", [{ acquired: "1" }]], ["string zero", [{ acquired: "0" }]],
    ["other numeric", [{ acquired: 2 }]], ["undefined", [{ acquired: undefined }]],
  ])("destroys ambiguous merge GET_LOCK shape %s without starting transaction or returning the session", async (_name, lockRows) => {
    const connection = session();
    connection.query.mockResolvedValueOnce([lockRows] as any);
    const pool = boundedPool(vi.fn(() => session({ alreadyMerged: true })).mockReturnValueOnce(connection));
    const admission = createGoCardlessIdentityAdmission();
    await expect(executeAgentMerge(validInput(), actor, { pool, admission })).rejects.toThrow("acquisition result was not acknowledged");
    expect(connection.destroy).toHaveBeenCalledOnce(); expect(connection.release).not.toHaveBeenCalled();
    expect(connection.query).toHaveBeenCalledOnce(); expect(connection.beginTransaction).not.toHaveBeenCalled();
    expect(connection.rollback).not.toHaveBeenCalled(); expect(connection.commit).not.toHaveBeenCalled();
    await expect(executeAgentMerge(validInput(), actor, { pool, admission })).resolves.toMatchObject({ alreadyMerged: true });
    expect(pool.active).toBe(0);
  });

  it.each([0, null])("normally releases a session after acknowledged GET_LOCK timeout/error result (%s)", async acquired => {
    const connection = session({ getLock: async () => acquired });
    const pool = boundedPool(vi.fn(() => session({ alreadyMerged: true })).mockReturnValueOnce(connection));
    const admission = createGoCardlessIdentityAdmission();
    await expect(executeAgentMerge(validInput(), actor, { pool, admission })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(connection.release).toHaveBeenCalledOnce(); expect(connection.destroy).not.toHaveBeenCalled(); expect(connection.beginTransaction).not.toHaveBeenCalled();
    await expect(executeAgentMerge(validInput(), actor, { pool, admission })).resolves.toMatchObject({ alreadyMerged: true }); expect(pool.active).toBe(0);
  });

  it.each([0, "throw"] as const)("destroys a merge session on unacknowledged unlock (%s) and frees admission", async result => {
    const connection = session({ alreadyMerged: true, unlock: async () => { if (result === "throw") throw new Error("unlock failed"); return result; } });
    const pool = boundedPool(vi.fn(() => session({ alreadyMerged: true })).mockReturnValueOnce(connection));
    const admission = createGoCardlessIdentityAdmission();
    await expect(executeAgentMerge(validInput(), actor, { pool, admission })).resolves.toMatchObject({ alreadyMerged: true });
    expect(connection.destroy).toHaveBeenCalledOnce(); expect(connection.release).not.toHaveBeenCalled();
    await expect(executeAgentMerge(validInput(), actor, { pool, admission })).resolves.toMatchObject({ alreadyMerged: true }); expect(pool.active).toBe(0);
  });

  it("keeps original pre-check validation ahead of admission and releases admission on checkout failure", async () => {
    const pool = boundedPool(() => session({ alreadyMerged: true })); const admission = createGoCardlessIdentityAdmission();
    await expect(executeAgentMerge({ ...validInput(), samePersonConfirmed: false }, actor, { pool, admission })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(pool.getConnection).not.toHaveBeenCalled();
    pool.getConnection.mockRejectedValueOnce(new Error("checkout failed"));
    await expect(executeAgentMerge(validInput(), actor, { pool, admission })).rejects.toThrow("checkout failed");
    await expect(executeAgentMerge(validInput(), actor, { pool, admission })).resolves.toMatchObject({ alreadyMerged: true }); expect(pool.active).toBe(0);
  });
});
