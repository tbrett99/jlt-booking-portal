import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeDatabasePool } from "./database-pool-diagnostics";

const EVENTS = ["connection", "acquire", "release", "enqueue"] as const;
const MESSAGE = "[Database pool] Queued work";
const PRIVATE_VALUE = "synthetic-private-sql-account-url-dsn-error";

class ExternalCore extends EventEmitter {
  _allConnections: { length: unknown } = { length: 10 };
  _freeConnections: { length: unknown } = { length: 0 };
  _connectionQueue: { length: unknown } = { length: 0 };
  _closed = false;
  config = Object.freeze({ connectionLimit: 10, queueLimit: 0, waitForConnections: true });
  query = vi.fn(() => { throw new Error("must not query"); });
  execute = vi.fn(() => { throw new Error("must not execute"); });
  getConnection = vi.fn(() => { throw new Error("must not acquire"); });
  releaseConnection = vi.fn(() => { throw new Error("must not release"); });
  end = vi.fn(() => { this._closed = true; });
}

function externalPool() {
  const core = new ExternalCore();
  const wrapper = {
    pool: core,
    query: vi.fn(() => { throw new Error("must not query"); }),
    execute: vi.fn(() => { throw new Error("must not execute"); }),
    getConnection: vi.fn(() => { throw new Error("must not acquire"); }),
    releaseConnection: vi.fn(() => { throw new Error("must not release"); }),
    end: vi.fn(() => core.end()),
  };
  return { core, wrapper };
}

function expectReport(warn: ReturnType<typeof vi.spyOn>, index: number, expected: object) {
  const args = warn.mock.calls[index];
  expect(args).toEqual([MESSAGE, JSON.stringify(expected)]);
  expect(args).toHaveLength(2);
  expect(typeof args[1]).toBe("string");
  const parsed = JSON.parse(args[1] as string);
  expect(Object.keys(parsed)).toEqual(["total", "free", "queued"]);
  for (const value of Object.values(parsed)) {
    expect(typeof value).toBe("number");
    expect(Number.isSafeInteger(value)).toBe(true);
    expect(value as number).toBeGreaterThanOrEqual(0);
  }
  expect(args.join(" ")).not.toContain(PRIVATE_VALUE);
}

describe("passive operational-pool diagnostics", () => {
  const disposers: Array<() => void> = [];
  let warn: ReturnType<typeof vi.spyOn>;
  function observe(pool: unknown) {
    const dispose = observeDatabasePool(pool);
    disposers.push(dispose);
    return dispose;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dispose of disposers.splice(0)) dispose();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("never emits healthy polling output and unrefs exactly one 30-second timer", () => {
    const { core, wrapper } = externalPool();
    const interval = vi.spyOn(globalThis, "setInterval");
    const dispose = observe(wrapper);
    expect(interval).toHaveBeenCalledTimes(1);
    expect(interval.mock.calls[0][1]).toBe(30_000);
    const timer = interval.mock.results[0].value as ReturnType<typeof setInterval>;
    expect(timer.hasRef()).toBe(false);
    for (const event of EVENTS) expect(core.listenerCount(event)).toBe(1);
    vi.advanceTimersByTime(600_000);
    expect(warn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("samples actual gauges, ignores event arguments and bounds all triggers to one report/minute", () => {
    const { core, wrapper } = externalPool();
    observe(wrapper);
    // mysql2 emits enqueue before the new callback has been pushed.
    core.emit("enqueue", { sql: PRIVATE_VALUE, toJSON() { throw new Error(PRIVATE_VALUE); } });
    expect(warn).not.toHaveBeenCalled();
    core._connectionQueue.length = 2;
    vi.advanceTimersByTime(30_000);
    expectReport(warn, 0, { total: 10, free: 0, queued: 2 });
    for (let i = 0; i < 100; i++) {
      for (const event of EVENTS) core.emit(event, new Error(PRIVATE_VALUE));
    }
    vi.advanceTimersByTime(59_999);
    expect(warn).toHaveBeenCalledTimes(1);
    core.emit("enqueue");
    expect(warn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(warn).toHaveBeenCalledTimes(2);
    expectReport(warn, 1, { total: 10, free: 0, queued: 2 });
    core._connectionQueue.length = 0;
    vi.advanceTimersByTime(180_000);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("reports queued-handoff gauges rather than acquire-minus-release accounting", () => {
    const { core, wrapper } = externalPool();
    observe(wrapper);
    core._connectionQueue.length = 3;
    core.emit("enqueue");
    expectReport(warn, 0, { total: 10, free: 0, queued: 3 });
    // Queued handoffs change the queue, but emit neither acquire nor release.
    core._connectionQueue.length = 1;
    vi.advanceTimersByTime(60_000);
    expectReport(warn, 1, { total: 10, free: 0, queued: 1 });
    core._connectionQueue.length = 0;
    core._freeConnections.length = 8;
    core.emit("release", { sql: PRIVATE_VALUE });
    vi.advanceTimersByTime(120_000);
    expect(warn).toHaveBeenCalledTimes(2);
    core._allConnections.length = 8;
    core._freeConnections.length = 1;
    core._connectionQueue.length = 4;
    core.emit("connection");
    expectReport(warn, 2, { total: 8, free: 1, queued: 4 });
  });

  it("does not inspect or change methods, policy or connection ownership", () => {
    const { core, wrapper } = externalPool();
    const wrapperDescriptors = Object.getOwnPropertyDescriptors(wrapper);
    const methodNames = ["query", "execute", "getConnection", "releaseConnection", "end"] as const;
    const coreDescriptors = Object.fromEntries(methodNames.map(key => [key, Object.getOwnPropertyDescriptor(core, key)]));
    const config = core.config;
    observe(wrapper);
    core._connectionQueue.length = 1;
    core.emit("acquire", { query: PRIVATE_VALUE });
    vi.advanceTimersByTime(120_000);
    expect(Object.getOwnPropertyDescriptors(wrapper)).toEqual(wrapperDescriptors);
    for (const key of methodNames) {
      expect(Object.getOwnPropertyDescriptor(core, key)).toEqual(coreDescriptors[key]);
      expect(core[key]).not.toHaveBeenCalled();
      expect(wrapper[key]).not.toHaveBeenCalled();
    }
    expect(core.config).toBe(config);
    expect(core.config).toEqual({ connectionLimit: 10, queueLimit: 0, waitForConnections: true });
  });

  it("never even reads query/acquisition/end or configuration getters", () => {
    const { core, wrapper } = externalPool();
    const touched = vi.fn(() => { throw new Error(PRIVATE_VALUE); });
    for (const target of [wrapper, core]) {
      for (const key of ["query", "execute", "getConnection", "releaseConnection", "end", "config"]) {
        Object.defineProperty(target, key, { configurable: true, get: touched });
      }
    }
    core._connectionQueue.length = 1;
    expect(() => observe(wrapper)).not.toThrow();
    core.emit("acquire");
    vi.advanceTimersByTime(60_000);
    expect(touched).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("deduplicates wrappers and the core, and disposal is terminal/idempotent", () => {
    const { core, wrapper } = externalPool();
    const dispose = observe(wrapper);
    expect(observe(wrapper)).toBe(dispose);
    expect(observe({ pool: core })).toBe(dispose);
    expect(vi.getTimerCount()).toBe(1);
    for (const event of EVENTS) expect(core.listenerCount(event)).toBe(1);
    dispose();
    dispose();
    expect(observe(wrapper)).toBe(dispose);
    expect(observe({ pool: core })).toBe(dispose);
    for (const event of EVENTS) expect(core.listenerCount(event)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    core._connectionQueue.length = 1;
    core.emit("enqueue");
    vi.advanceTimersByTime(120_000);
    expect(warn).not.toHaveBeenCalled();
  });

  it("stops its timer after pool.end without wrapping or invoking it itself", () => {
    const { core, wrapper } = externalPool();
    const end = wrapper.end;
    observe(wrapper);
    expect(wrapper.end).toBe(end);
    expect(end).not.toHaveBeenCalled();
    wrapper.end();
    expect(end).toHaveBeenCalledTimes(1);
    expect(core.end).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000);
    expect(vi.getTimerCount()).toBe(0);
    for (const event of EVENTS) expect(core.listenerCount(event)).toBe(0);
  });

  it.each([undefined, null, 0, "pool", {}, { pool: null }, { pool: {} }])(
    "contains missing/incompatible core input %j", input => {
      expect(() => observe(input)()).not.toThrow();
      expect(vi.getTimerCount()).toBe(0);
      expect(warn).not.toHaveBeenCalled();
    }
  );

  it("contains wrapper/core proxy and getter failures without logging caught values", () => {
    const broken = () => { throw new Error(PRIVATE_VALUE); };
    for (const input of [
      new Proxy({}, { get: broken }),
      { get pool() { return broken(); } },
      { pool: new Proxy({}, { get: broken }) },
    ]) expect(() => observe(input)()).not.toThrow();
    const { core, wrapper } = externalPool();
    observe(wrapper);
    Object.defineProperty(core, "_allConnections", { configurable: true, get: broken });
    expect(() => core.emit("enqueue")).not.toThrow();
    expect(() => vi.advanceTimersByTime(120_000)).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  for (const field of ["_allConnections", "_freeConnections", "_connectionQueue"] as const) {
    it.each([undefined, null, -1, 0.1, NaN, Infinity, 1e30, Number.MAX_SAFE_INTEGER, "1", 1n,
      { toJSON() { throw new Error(PRIVATE_VALUE); }, valueOf() { throw new Error(PRIVATE_VALUE); } }])(
      `rejects invalid ${field} length %# without coercion`, value => {
        const { core, wrapper } = externalPool();
        core._connectionQueue.length = 1;
        core[field].length = value;
        observe(wrapper);
        for (const event of EVENTS) expect(() => core.emit(event, PRIVATE_VALUE)).not.toThrow();
        vi.advanceTimersByTime(120_000);
        expect(warn).not.toHaveBeenCalled();
      }
    );
  }

  it("rejects missing collections, throwing lengths, inconsistent counts and oversized gauges", () => {
    for (const field of ["_allConnections", "_freeConnections", "_connectionQueue"] as const) {
      const { core, wrapper } = externalPool();
      core._connectionQueue.length = 1;
      Object.defineProperty(core[field], "length", { get() { throw new Error(PRIVATE_VALUE); } });
      expect(() => observe(wrapper)).not.toThrow();
      expect(() => vi.advanceTimersByTime(60_000)).not.toThrow();
      const other = externalPool();
      other.core._connectionQueue.length = 1;
      Object.defineProperty(other.core, field, { value: undefined });
      expect(() => observe(other.wrapper)).not.toThrow();
    }
    for (const [total, free, queued] of [[11, 0, 1], [10, 11, 1], [2, 3, 1], [10, 0, 1_000_001]]) {
      const { core, wrapper } = externalPool();
      core._allConnections.length = total;
      core._freeConnections.length = free;
      core._connectionQueue.length = queued;
      observe(wrapper);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it("accepts only validated primitive integers in the fixed JSON shape", () => {
    const { core, wrapper } = externalPool();
    core._connectionQueue.length = 1_000_000;
    Object.assign(core, { error: PRIVATE_VALUE, sql: PRIVATE_VALUE, dsn: PRIVATE_VALUE });
    observe(wrapper);
    expectReport(warn, 0, { total: 10, free: 0, queued: 1_000_000 });
  });

  it("bounds failures of the logger itself across timer/event triggers", () => {
    const { core, wrapper } = externalPool();
    core._connectionQueue.length = 1;
    warn.mockImplementation(() => { throw new Error(PRIVATE_VALUE); });
    expect(() => observe(wrapper)).not.toThrow();
    for (let i = 0; i < 100; i++) expect(() => core.emit("enqueue")).not.toThrow();
    expect(() => vi.advanceTimersByTime(59_999)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("bounds throwing logger getters and redacted JSON serialization failures too", () => {
    const { core, wrapper } = externalPool();
    core._connectionQueue.length = 1;
    const loggerGetter = vi.fn(() => { throw new Error(PRIVATE_VALUE); });
    vi.spyOn(console, "warn", "get").mockImplementation(loggerGetter);
    expect(() => observe(wrapper)).not.toThrow();
    for (let i = 0; i < 100; i++) core.emit("release");
    vi.advanceTimersByTime(59_999);
    expect(loggerGetter).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(loggerGetter).toHaveBeenCalledTimes(2);
  });

  it("contains JSON formatting failures without attempting a fallback payload", () => {
    const { core, wrapper } = externalPool();
    observe(wrapper);
    core._connectionQueue.length = 1;
    const stringify = vi.spyOn(JSON, "stringify").mockImplementation(() => { throw new Error(PRIVATE_VALUE); });
    core.emit("enqueue");
    core.emit("release");
    vi.advanceTimersByTime(59_999);
    const attempts = stringify.mock.calls.length;
    stringify.mockRestore();
    expect(attempts).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("contains reentrant getter/logger events and clock rollback without a log storm", () => {
    const { core, wrapper } = externalPool();
    Object.defineProperty(core._connectionQueue, "length", {
      get() { core.emit("enqueue"); return 1; },
    });
    warn.mockImplementation(() => { core.emit("release"); });
    expect(() => observe(wrapper)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    vi.setSystemTime(-120_000);
    core.emit("enqueue");
    expect(warn).toHaveBeenCalledTimes(1);
    vi.setSystemTime(60_000);
    core.emit("enqueue");
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("cleans partial event binding even if an add registers then throws", () => {
    const { core, wrapper } = externalPool();
    const originalOn = core.on;
    vi.spyOn(core, "on").mockImplementation(function (event, callback) {
      originalOn.call(core, event, callback);
      if (event === "release") throw new Error(PRIVATE_VALUE);
      return core;
    });
    expect(() => observe(wrapper)).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
    for (const event of EVENTS) expect(core.listenerCount(event)).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps failed-removal listeners inert and prevents duplicate instrumentation", () => {
    const { core, wrapper } = externalPool();
    vi.spyOn(core, "removeListener").mockImplementation(() => { throw new Error(PRIVATE_VALUE); });
    const dispose = observe(wrapper);
    expect(() => dispose()).not.toThrow();
    expect(observe(wrapper)).toBe(dispose);
    expect(observe({ pool: core })).toBe(dispose);
    core._connectionQueue.length = 1;
    for (const event of EVENTS) {
      expect(core.listenerCount(event)).toBe(1);
      expect(() => core.emit(event)).not.toThrow();
    }
    expect(vi.getTimerCount()).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it("contains timer construction failures and removes its listeners", () => {
    const { core, wrapper } = externalPool();
    vi.spyOn(globalThis, "setInterval").mockImplementation(() => { throw new Error(PRIVATE_VALUE); });
    expect(() => observe(wrapper)).not.toThrow();
    for (const event of EVENTS) expect(core.listenerCount(event)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it("clears the created timer when unref throws", () => {
    const { core, wrapper } = externalPool();
    const originalInterval = globalThis.setInterval;
    vi.spyOn(globalThis, "setInterval").mockImplementation(((callback: () => void, interval: number) => {
      const timer = originalInterval(callback, interval);
      vi.spyOn(timer, "unref").mockImplementation(() => { throw new Error(PRIVATE_VALUE); });
      return timer;
    }) as typeof setInterval);
    expect(() => observe(wrapper)).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
    for (const event of EVENTS) expect(core.listenerCount(event)).toBe(0);
  });

  it("contains throwing closed-state/clock reads and invalid clock values", () => {
    const { core, wrapper } = externalPool();
    observe(wrapper);
    core._connectionQueue.length = 1;
    Object.defineProperty(core, "_closed", {
      configurable: true,
      get() { throw new Error(PRIVATE_VALUE); },
    });
    expect(() => core.emit("enqueue")).not.toThrow();
    Object.defineProperty(core, "_closed", { value: false });
    const clock = vi.spyOn(Date, "now").mockImplementation(() => { throw new Error(PRIVATE_VALUE); });
    expect(() => core.emit("enqueue")).not.toThrow();
    clock.mockReturnValue(NaN);
    expect(() => core.emit("enqueue")).not.toThrow();
    clock.mockReturnValue(Infinity);
    expect(() => core.emit("enqueue")).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
    clock.mockReturnValue(60_000);
    core.emit("enqueue");
    expectReport(warn, 0, { total: 10, free: 0, queued: 1 });
  });

  it("contains timer-cleanup failures and leaves any surviving callback inert", () => {
    const { core, wrapper } = externalPool();
    const dispose = observe(wrapper);
    const clear = vi.spyOn(globalThis, "clearInterval").mockImplementation(() => {
      throw new Error(PRIVATE_VALUE);
    });
    expect(() => dispose()).not.toThrow();
    core._connectionQueue.length = 1;
    expect(() => vi.advanceTimersByTime(120_000)).not.toThrow();
    for (const event of EVENTS) expect(core.listenerCount(event)).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    clear.mockRestore();
  });
});

describe("inert operational wiring (source assertions; no application bootstrap)", () => {
  it("calls the real helper once immediately after unchanged pool creation and before drizzle", () => {
    const source = readFileSync(new URL("./db.ts", import.meta.url), "utf8");
    expect(source).toContain('import { observeDatabasePool } from "./database-pool-diagnostics";');
    expect(source.match(/observeDatabasePool\(_pool\)/g)).toHaveLength(1);
    expect(source).toMatch(/_pool = mysql\.createPool\(\{\s*uri: process\.env\.DATABASE_URL,\s*waitForConnections: true,\s*connectionLimit: 10,\s*queueLimit: 0,\s*enableKeepAlive: true,\s*keepAliveInitialDelay: 0,\s*\}\);\s*observeDatabasePool\(_pool\);\s*_db = drizzle\(_pool\);/);
  });

  it("exposes only a literal static capability, not pool diagnostics or readiness", () => {
    const source = readFileSync(new URL("./_core/systemRouter.ts", import.meta.url), "utf8");
    expect(source.match(/databaseTransactionStartupCleanup: 1,/g)).toHaveLength(1);
    expect(source).not.toMatch(/database-pool-diagnostics|observeDatabasePool|_allConnections|_freeConnections|_connectionQueue|getDb|getRawDbPool/);
  });
});
