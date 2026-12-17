import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./db", () => ({ getRawDbPool: vi.fn(() => { throw new Error("No live database allowed"); }) }));
import { createGoCardlessIdentityAdmission } from "./gocardless-identity-admission";
import { withGoCardlessEmailLinkLock } from "./gocardless-email-link-lock";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function flush() { for (let i = 0; i < 20; i++) await Promise.resolve(); }

/** A real checkout budget, including nested enrichment and unrelated login queries. */
function boundedPool(getLock: () => Promise<number | null>, releaseLock: () => Promise<number> = async () => 1) {
  let active = 0, peak = 0;
  const checkoutWaiters: Array<() => void> = [];
  const sessions: Array<{ query: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }> = [];
  const pool = {
    get active() { return active; },
    get peak() { return peak; },
    get waiting() { return checkoutWaiters.length; },
    sessions,
    getConnection: vi.fn(async () => {
      if (active >= 10) await new Promise<void>(resolve => checkoutWaiters.push(resolve));
      active++; peak = Math.max(peak, active);
      let returned = false;
      const finish = () => { if (!returned) { returned = true; active--; checkoutWaiters.shift()?.(); } };
      const session = {
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.includes("GET_LOCK")) {
            expect(params).toEqual(["jlt-gc-email-links", 10]);
            return [[{ acquired: await getLock() }]];
          }
          if (sql.includes("RELEASE_LOCK")) {
            expect(params).toEqual(["jlt-gc-email-links"]);
            return [[{ released: await releaseLock() }]];
          }
          expect(sql).toBe("SELECT id FROM users WHERE openId = ?");
          return [[{ id: 901 }]];
        }),
        release: vi.fn(finish), destroy: vi.fn(finish),
      };
      sessions.push(session);
      return session;
    }),
    async query(sql: string, params: unknown[]) {
      const session = await pool.getConnection();
      try { return await session.query(sql, params); } finally { session.release(); }
    },
  };
  return pool;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { expect(vi.getTimerCount()).toBe(0); vi.useRealTimers(); });

describe("bounded GoCardless identity admission", () => {
  it("admits one operation, queues exactly 32 FIFO waiters, and rejects overflow with CONFLICT", async () => {
    const admission = createGoCardlessIdentityAdmission();
    const finish = deferred();
    const order: number[] = [];
    const first = admission.run(async () => { order.push(0); await finish.promise; });
    await flush();
    const waiting = Array.from({ length: 32 }, (_, i) => admission.run(async () => { order.push(i + 1); }));
    await expect(admission.run(async () => { order.push(99); })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(order).toEqual([0]); expect(vi.getTimerCount()).toBe(32);
    finish.resolve(); await Promise.all([first, ...waiting]);
    expect(order).toEqual(Array.from({ length: 33 }, (_, i) => i));
    await expect(admission.run(async () => "reused")).resolves.toBe("reused");
  });

  it("expires waiting admission at ten seconds without interrupting active work or leaving queue entries", async () => {
    const admission = createGoCardlessIdentityAdmission();
    const finish = deferred(); const work = vi.fn();
    const first = admission.run(() => finish.promise);
    const expired = admission.run(work).catch(error => error);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(work).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await expired).toMatchObject({ code: "CONFLICT" });
    expect(work).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
    const next = admission.run(async () => "next");
    finish.resolve(); await first; await expect(next).resolves.toBe("next");
  });

  it("does not admit expired work if the timer callback is delayed, and skips it for a live waiter", async () => {
    const admission = createGoCardlessIdentityAdmission({ waitingDeadlineMs: 10 });
    const finish = deferred(); const expiredWork = vi.fn();
    const first = admission.run(() => finish.promise);
    const expired = admission.run(expiredWork).catch(error => error);
    vi.setSystemTime(Date.now() + 10); // Move the clock without running timers.
    const live = admission.run(async () => "live");
    finish.resolve(); await first;
    expect(await expired).toMatchObject({ code: "CONFLICT" }); expect(expiredWork).not.toHaveBeenCalled();
    await expect(live).resolves.toBe("live");
  });

  it.each(["sync", "async"])("releases admission after %s work errors", async mode => {
    const admission = createGoCardlessIdentityAdmission();
    await expect(admission.run(() => { if (mode === "sync") throw new Error("work failed"); return Promise.reject(new Error("work failed")); })).rejects.toThrow("work failed");
    await expect(admission.run(async () => "recovered")).resolves.toBe("recovered");
  });

  it("has configurable isolated gates without changing production admission", async () => {
    const one = createGoCardlessIdentityAdmission({ queueCapacity: 1, waitingDeadlineMs: 5 });
    const two = createGoCardlessIdentityAdmission({ queueCapacity: 0 });
    const finish = deferred(); const first = one.run(() => finish.promise);
    const expired = one.run(async () => "never").catch(error => error);
    await expect(one.run(async () => "overflow")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(two.run(async () => "independent")).resolves.toBe("independent");
    await vi.advanceTimersByTimeAsync(5); expect(await expired).toMatchObject({ code: "CONFLICT" });
    finish.resolve(); await first;
  });
});

describe("real identity lock wrapper with a shared pool bounded to ten sessions", () => {
  it("queues external-lock waiters outside the pool and preserves login and nested enrichment capacity", async () => {
    const externalLock = deferred<number>(); const provider = deferred();
    const getLock = vi.fn(async () => 1).mockImplementationOnce(() => externalLock.promise);
    const pool = boundedPool(getLock);
    const admission = createGoCardlessIdentityAdmission();
    const deps = { pool, admission, makeDatabase: () => ({}) };
    const first = withGoCardlessEmailLinkLock(async () => {
      await pool.query("SELECT id FROM users WHERE openId = ?", ["nested-enrichment"]);
      await provider.promise;
      return "committed";
    }, deps);
    await flush();
    const waiting = Array.from({ length: 32 }, () => withGoCardlessEmailLinkLock(async () => "linked", deps));
    await expect(withGoCardlessEmailLinkLock(async () => "overflow", deps)).rejects.toMatchObject({ code: "CONFLICT" });
    await flush();
    expect(pool.active).toBe(1); expect(pool.waiting).toBe(0); expect(getLock).toHaveBeenCalledOnce();
    await expect(pool.query("SELECT id FROM users WHERE openId = ?", ["unrelated-login"])).resolves.toEqual([[{ id: 901 }]]);
    externalLock.resolve(1); await flush();
    expect(pool.active).toBe(1); expect(getLock).toHaveBeenCalledOnce();
    await expect(pool.query("SELECT id FROM users WHERE openId = ?", ["login-during-provider-stall"])).resolves.toEqual([[{ id: 901 }]]);
    provider.resolve(); await expect(first).resolves.toBe("committed"); await Promise.all(waiting);
    expect(pool.peak).toBe(2); expect(pool.active).toBe(0); expect(pool.waiting).toBe(0);
  });

  it("times out queued requests without pool checkout while external GET_LOCK remains pending", async () => {
    const external = deferred<number>(); const pool = boundedPool(() => external.promise);
    const admission = createGoCardlessIdentityAdmission({ waitingDeadlineMs: 20 });
    const deps = { pool, admission, makeDatabase: () => ({}) }; const work = vi.fn();
    const first = withGoCardlessEmailLinkLock(work, deps).catch(error => error);
    await flush();
    const waiting = Array.from({ length: 32 }, () => withGoCardlessEmailLinkLock(work, deps).catch(error => error));
    await vi.advanceTimersByTimeAsync(20);
    expect(await Promise.all(waiting)).toEqual(Array.from({ length: 32 }, () => expect.objectContaining({ code: "CONFLICT" })));
    expect(pool.getConnection).toHaveBeenCalledOnce(); expect(pool.active).toBe(1); expect(work).not.toHaveBeenCalled();
    external.resolve(0); expect(await first).toMatchObject({ code: "CONFLICT" });
    expect(pool.sessions[0].release).toHaveBeenCalledOnce(); expect(pool.sessions[0].destroy).not.toHaveBeenCalled();
    expect(pool.active).toBe(0);
  });

  it.each([0, null, "throw"] as const)("cleans up GET_LOCK result %s and then admits the next operation", async outcome => {
    const getLock = vi.fn(async () => 1).mockImplementationOnce(async () => {
      if (outcome === "throw") throw new Error("Lost GET_LOCK response");
      return outcome;
    });
    const pool = boundedPool(getLock); const admission = createGoCardlessIdentityAdmission();
    const deps = { pool, admission, makeDatabase: () => ({}) }; const work = vi.fn();
    const first = withGoCardlessEmailLinkLock(work, deps).catch(error => error);
    const next = withGoCardlessEmailLinkLock(async () => "committed", deps);
    const error = await first;
    if (outcome === "throw") {
      expect(error.message).toBe("Lost GET_LOCK response");
      expect(pool.sessions[0].destroy).toHaveBeenCalledOnce(); expect(pool.sessions[0].release).not.toHaveBeenCalled();
    } else {
      expect(error.code).toBe("CONFLICT");
      expect(pool.sessions[0].release).toHaveBeenCalledOnce(); expect(pool.sessions[0].destroy).not.toHaveBeenCalled();
    }
    expect(work).not.toHaveBeenCalled(); await expect(next).resolves.toBe("committed"); expect(pool.active).toBe(0);
  });

  it.each([
    ["empty", []], ["missing", undefined], ["null rows", null], ["object rows", { acquired: 1 }],
    ["multiple", [{ acquired: 1 }, { acquired: 0 }]], ["missing value", [{}]], ["null row", [null]],
    ["array row", [[]]], ["true", [{ acquired: true }]], ["false", [{ acquired: false }]],
    ["string one", [{ acquired: "1" }]], ["string zero", [{ acquired: "0" }]],
    ["other numeric", [{ acquired: 2 }]], ["undefined", [{ acquired: undefined }]],
  ])("destroys ambiguous GET_LOCK shape %s without work or pool release", async (_name, lockRows) => {
    const malformed = {
      query: vi.fn(async () => [lockRows]), release: vi.fn(), destroy: vi.fn(),
    };
    const pool = boundedPool(async () => 1);
    pool.getConnection.mockResolvedValueOnce(malformed);
    const deps = { pool, admission: createGoCardlessIdentityAdmission(), makeDatabase: vi.fn(() => ({})) };
    const work = vi.fn();
    await expect(withGoCardlessEmailLinkLock(work, deps)).rejects.toThrow("acquisition result was not acknowledged");
    expect(malformed.destroy).toHaveBeenCalledOnce(); expect(malformed.release).not.toHaveBeenCalled();
    expect(malformed.query).toHaveBeenCalledOnce(); expect(work).not.toHaveBeenCalled(); expect(deps.makeDatabase).not.toHaveBeenCalled();
    await expect(withGoCardlessEmailLinkLock(async () => "recovered", deps)).resolves.toBe("recovered");
    expect(pool.active).toBe(0);
  });

  it("keeps admission through rollback and asynchronous unlock before handing off", async () => {
    const rollback = deferred(); const unlock = deferred<number>();
    const pool = boundedPool(async () => 1, vi.fn(async () => 1).mockImplementationOnce(() => unlock.promise));
    const admission = createGoCardlessIdentityAdmission(); const deps = { pool, admission, makeDatabase: () => ({}) };
    const first = withGoCardlessEmailLinkLock(async () => { await rollback.promise; throw new Error("rolled back"); }, deps).catch(error => error);
    await flush(); const nextWork = vi.fn(async () => "next"); const next = withGoCardlessEmailLinkLock(nextWork, deps);
    await flush(); expect(pool.getConnection).toHaveBeenCalledOnce();
    rollback.resolve(); await flush(); expect(pool.getConnection).toHaveBeenCalledOnce(); expect(nextWork).not.toHaveBeenCalled();
    unlock.resolve(1); expect((await first).message).toBe("rolled back"); await expect(next).resolves.toBe("next");
    expect(pool.active).toBe(0);
  });

  it.each([0, "throw"] as const)("destroys unacknowledged unlock (%s) before releasing admission", async outcome => {
    const releaseLock = vi.fn(async () => 1).mockImplementationOnce(async () => { if (outcome === "throw") throw new Error("unlock lost"); return outcome; });
    const pool = boundedPool(async () => 1, releaseLock); const admission = createGoCardlessIdentityAdmission();
    const deps = { pool, admission, makeDatabase: () => ({}) };
    await expect(withGoCardlessEmailLinkLock(async () => "committed", deps)).resolves.toBe("committed");
    expect(pool.sessions[0].destroy).toHaveBeenCalledOnce(); expect(pool.sessions[0].release).not.toHaveBeenCalled();
    await expect(withGoCardlessEmailLinkLock(async () => "next", deps)).resolves.toBe("next"); expect(pool.active).toBe(0);
  });

  it("releases admission if checkout itself fails", async () => {
    const pool = boundedPool(async () => 1);
    pool.getConnection.mockRejectedValueOnce(new Error("checkout failed"));
    const deps = { pool, admission: createGoCardlessIdentityAdmission(), makeDatabase: () => ({}) };
    await expect(withGoCardlessEmailLinkLock(async () => "never", deps)).rejects.toThrow("checkout failed");
    await expect(withGoCardlessEmailLinkLock(async () => "next", deps)).resolves.toBe("next");
    expect(pool.active).toBe(0);
  });
});
