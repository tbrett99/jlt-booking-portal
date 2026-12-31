// Reviewed against mysql2 3.15.1: PromisePool.pool is the underlying BasePool;
// its Denque lengths are gauges. Queued handoff emits neither acquire nor release,
// and enqueue is emitted before the callback is pushed. Never infer usage from
// event counts, inspect queue entries, or wrap any connection/pool method.
const SAMPLE_INTERVAL_MS = 30_000;
const PRESSURE_INTERVAL_MS = 60_000;
const CONNECTION_LIMIT = 10;
// A diagnostic acceptance bound only: this does NOT limit the operational queue.
const MAX_QUEUED_GAUGE = 1_000_000;
const EVENTS = ["connection", "acquire", "release", "enqueue"] as const;
const observers = new WeakMap<object, () => void>();
const noop = () => {};

type ObjectLike = Record<string, unknown>;

function isObject(value: unknown): value is ObjectLike {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

function lengthGauge(collection: unknown, maximum: number): number | undefined {
  if (!isObject(collection)) return undefined;
  const value = collection.length;
  // No coercion, iteration, JSON hooks, or arbitrary values reach the logger.
  return typeof value === "number" && Number.isSafeInteger(value) &&
    value >= 0 && value <= maximum ? value : undefined;
}

/**
 * Observe the existing ten-slot operational PromisePool, once per wrapper/core.
 * Server-private only; no queries, checkout, ownership/policy changes or retries.
 * Every diagnostic failure is contained, including hostile getters and logging.
 * The idempotent disposer stops only our listeners/timer; pool.end is untouched.
 */
export function observeDatabasePool(pool: unknown): () => void {
  try {
    if (!isObject(pool)) return noop;
    const existing = observers.get(pool);
    if (existing) return existing;
    const core = pool.pool;
    if (!isObject(core)) return noop;
    const coreObserver = observers.get(core);
    if (coreObserver) {
      observers.set(pool, coreObserver);
      return coreObserver;
    }

    const on = core.on;
    const removeListener = core.removeListener;
    if (typeof on !== "function" || typeof removeListener !== "function") return noop;

    let disposed = false;
    let active = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let lastPressureAttempt: number | undefined;
    let sampling = false;

    const dispose = () => {
      if (disposed) return;
      disposed = true;
      active = false;
      try {
        if (timer !== undefined) clearInterval(timer);
      } catch {
        // Best effort only; a runtime timer failure must not escape diagnostics.
      }
      // Try every event, including one whose add may have registered then thrown.
      for (const event of EVENTS) {
        try {
          Reflect.apply(removeListener, core, [event, sample]);
        } catch {
          // A listener left by a failing emitter is inert because active is false.
        }
      }
      // Retain the weak registration even after disposal/failure: repeated calls
      // cannot accumulate observers if a broken emitter cannot remove listeners.
    };

    const sample = () => {
      if (!active || sampling) return;
      sampling = true;
      try {
        // Stop after an ordinary end, without replacing or invoking pool.end.
        if (core._closed === true) {
          dispose();
          return;
        }
        const now = Date.now();
        if (!Number.isFinite(now) || (lastPressureAttempt !== undefined &&
          now - lastPressureAttempt < PRESSURE_INTERVAL_MS)) return;

        const total = lengthGauge(core._allConnections, CONNECTION_LIMIT);
        const free = lengthGauge(core._freeConnections, CONNECTION_LIMIT);
        const queued = lengthGauge(core._connectionQueue, MAX_QUEUED_GAUGE);
        if (total === undefined || free === undefined || queued === undefined ||
          free > total || queued === 0) return;

        // Reserve the minute BEFORE formatting/logger access: logger failures or
        // reentrant events must not turn diagnostics into unbounded log attempts.
        lastPressureAttempt = now;
        console.warn("[Database pool] Queued work", JSON.stringify({ total, free, queued }));
      } catch {
        // Never log the caught value, event arguments, pool, connection or config.
      } finally {
        sampling = false;
      }
    };

    observers.set(pool, dispose);
    observers.set(core, dispose);
    try {
      for (const event of EVENTS) Reflect.apply(on, core, [event, sample]);
      timer = setInterval(sample, SAMPLE_INTERVAL_MS);
      timer.unref();
      active = true;
      sample();
    } catch {
      dispose();
    }
    return dispose;
  } catch {
    // Includes missing/incompatible core pools and proxy/getter failures.
    return noop;
  }
}
