import { performance } from "node:perf_hooks";
import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HqWireReader } from "../shared/management-hq-wire";
import { createHqImplementedSampleReader } from "./management-hq-implemented-fixtures";
import { createHqLiveConfig } from "./management-hq-live-config";
import {
  createHqLiveService,
  type HqLiveServiceOptions,
} from "./management-hq-live-service";
import {
  createHqLiveStore,
  HqLiveError,
  HQ_LIVE_CONTROL_DATASET_ID,
} from "./management-hq-live-store";
import {
  HqOrbitClient,
  HqContractError,
  HQ_REQUEST_TIMEOUT_MS,
} from "./management-hq-orbit-client";
import { offlineHqV2Pool } from "./management-hq-storage-v2-pool";
import {
  getHqTimeoutProof,
  hqTimeoutDiagnosticInteger,
  type HqTimeoutDiagnostic,
} from "./management-hq-timeout-diagnostic";

// Actual engine/client/store; all SQL is the independent in-memory model and all
// HTTP is explicitly injected reserved .test transport. Never bootstraps an app.
const PRIVATE = "PRIVATE_SENTINEL key https://secret.test private@example.test";
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const config = () =>
  createHqLiveConfig({
    HQ_LIVE_SYNC_ENABLED: "true",
    HQ_LIVE_READ_ENABLED: "false",
    HQ_ORBIT_REPORTING_BASE_URL:
      "https://offline-synthetic.probe.tld/api/reporting",
    HQ_ORBIT_REPORTING_API_KEY: "synthetic-key-" + "a".repeat(40),
    HQ_PORTAL_SYNC_TOKEN: "synthetic-token-" + "b".repeat(40),
  });
function client(fetcher: typeof fetch) {
  return new HqOrbitClient({
    baseUrl: "https://fixture.test/reporting",
    apiKey: "synthetic-key-" + "a".repeat(40),
    scopeId: "company_all_real_and_unattributed",
    enabled: true,
    allowFixtureTransport: true,
    fetcher,
  });
}
const response = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
function fixture(
  reader: HqWireReader = createHqImplementedSampleReader("initial"),
  options: Partial<HqLiveServiceOptions> = {}
) {
  const f = offlineHqV2Pool();
  const configuration = config();
  const store = createHqLiveStore(f.pool, configuration);
  const diagnostics: HqTimeoutDiagnostic[] = [];
  const complete = vi.spyOn(store, "complete");
  const readSnapshot = vi.spyOn(store, "readSnapshot");
  const service = createHqLiveService({
    config: configuration,
    createStore: () => store,
    createReader: () => reader,
    now: f.now,
    onTimeoutDiagnostic: diagnostic => diagnostics.push(diagnostic),
    ...options,
  });
  return {
    f,
    store,
    service,
    diagnostics,
    complete,
    readSnapshot,
    configuration,
  };
}
function plainTimeout() {
  return Object.assign(new Error(PRIVATE), {
    code: "TIMEOUT",
    origin: "provider_request",
    endpoint: "bookings",
    requestPhase: "body",
    requestElapsedMs: 10000,
  });
}
function expectSafe(diagnostic: HqTimeoutDiagnostic) {
  expect(Object.keys(diagnostic).sort()).toEqual(
    [
      "version",
      "origin",
      "endpoint",
      "requestPhase",
      "elapsedMs",
      "requestElapsedMs",
      "sourceMethodsStarted",
      "pagesBefore",
      "pagesAfter",
    ].sort()
  );
  expect(Object.isFrozen(diagnostic)).toBe(true);
  for (const key of [
    "elapsedMs",
    "requestElapsedMs",
    "sourceMethodsStarted",
    "pagesBefore",
    "pagesAfter",
  ] as const) {
    const value = diagnostic[key];
    if (value === null) continue;
    expect(Number.isSafeInteger(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThanOrEqual(2147483647);
  }
  expect(diagnostic.sourceMethodsStarted).toBeLessThanOrEqual(25);
  expect(
    `${JSON.stringify(diagnostic)} ${inspect(diagnostic, { showHidden: true })}`
  ).not.toMatch(
    /PRIVATE_SENTINEL|secret\.test|private@example|synthetic|fixture\.test|scope|cursor|generation|record|reference|error/i
  );
}
async function until(predicate: () => boolean) {
  for (let i = 0; i < 20000 && !predicate(); i++) await Promise.resolve();
  expect(predicate()).toBe(true);
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("internal HQ timeout diagnostics, offline only", () => {
  it.each(["headers", "body"] as const)(
    "brands actual 10s %s stalls, preserving sanitized error shape, abort and cancellation",
    async phase => {
      vi.useFakeTimers();
      let monotonic = 100;
      vi.spyOn(performance, "now").mockImplementation(() => monotonic);
      const cancel = vi.fn(() => undefined);
      const fetcher = vi.fn((..._args: Parameters<typeof fetch>) =>
        phase === "headers"
          ? new Promise<Response>(() => undefined)
          : Promise.resolve(
              new Response(new ReadableStream({ cancel }), {
                headers: { "content-type": "application/json" },
              })
            )
      );
      let settled = false;
      const pending = client(fetcher)
        .bookings()
        .catch(error => {
          settled = true;
          return error;
        });
      await vi.advanceTimersByTimeAsync(9999);
      monotonic += 9999;
      expect(settled).toBe(false);
      // Wall clock jumps never supply diagnostic elapsed time or timer expiry.
      vi.setSystemTime(Date.now() - 86400000);
      monotonic++;
      await vi.advanceTimersByTimeAsync(1);
      const error = await pending;
      expect(error).toBeInstanceOf(HqContractError);
      expect(error).toMatchObject({ code: "TIMEOUT", message: "TIMEOUT" });
      expect(getHqTimeoutProof(error)).toEqual({
        origin: "provider_request",
        endpoint: "bookings",
        requestPhase: phase,
        requestElapsedMs: HQ_REQUEST_TIMEOUT_MS,
      });
      const generic = new HqContractError("TIMEOUT");
      expect(Object.getOwnPropertyNames(error)).toEqual(
        Object.getOwnPropertyNames(generic)
      );
      expect(Object.getOwnPropertySymbols(error)).toEqual([]);
      expect(JSON.stringify(error)).toBe(JSON.stringify(generic));
      expect(fetcher).toHaveBeenCalledOnce();
      expect(fetcher.mock.calls[0][1]!.signal!.aborted).toBe(true);
      expect(cancel).toHaveBeenCalledTimes(phase === "body" ? 1 : 0);
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it.each(["headers", "body"] as const)(
    "retains actual provider %s proof through service authority and engine sanitization",
    async phase => {
      vi.useFakeTimers();
      let monotonic = 0;
      vi.spyOn(performance, "now").mockImplementation(() => monotonic);
      const base = createHqImplementedSampleReader("initial");
      const cancel = vi.fn(() => undefined);
      const fetcher = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
        const endpoint = new URL(String(input)).pathname.split("/").pop();
        if (endpoint === "status") return response(await base.status());
        if (endpoint === "capabilities")
          return response(await base.capabilities());
        return phase === "headers"
          ? new Promise<Response>(() => undefined)
          : new Response(new ReadableStream({ cancel }), {
              headers: { "content-type": "application/json" },
            });
      });
      const guard = vi.fn(async () => {});
      const s = fixture(client(fetcher), { controlledCatchupGuard: guard });
      const pending = s.service.invoke();
      await until(() => fetcher.mock.calls.length === 3);
      await vi.advanceTimersByTimeAsync(0);
      monotonic = 10000;
      await vi.advanceTimersByTimeAsync(10000);
      expect(await pending).toEqual({
        status: "progress",
        errorCode: "TIMEOUT",
      });
      expect(s.diagnostics).toHaveLength(1);
      expect(s.diagnostics[0]).toEqual({
        version: 1,
        origin: "provider_request",
        endpoint: "bookings",
        requestPhase: phase,
        elapsedMs: 10000,
        requestElapsedMs: 10000,
        sourceMethodsStarted: 3,
        pagesBefore: null,
        pagesAfter: null,
      });
      expectSafe(s.diagnostics[0]);
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(s.complete).toHaveBeenCalledOnce();
      expect(s.complete.mock.calls[0][1]).toEqual({
        status: "backoff",
        delaySeconds: 60,
        errorCode: "TIMEOUT",
      });
      expect(s.readSnapshot).toHaveBeenCalledOnce();
      expect(cancel).toHaveBeenCalledTimes(phase === "body" ? 1 : 0);
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it("keeps actual post-shouldContinue pre-GET authority crossing 75s as TIMEOUT/backoff, with no next GET", async () => {
    let budgetNow = 0;
    let monotonic = 0;
    vi.spyOn(performance, "now").mockImplementation(() => monotonic);
    let armed = false;
    let afterRenew = -1;
    const base = createHqImplementedSampleReader("initial");
    const status = vi.fn(async () => {
      budgetNow = 74000;
      monotonic = 74000;
      armed = true;
      return base.status();
    });
    const capabilities = vi.fn(base.capabilities);
    const guard = vi.fn(async () => {
      if (armed && afterRenew >= 0 && ++afterRenew === 2) {
        // shouldContinue's post-renew authority ran at 74s; precisely the next
        // existing source call's pre-GET authority await consumes the last 1s.
        await Promise.resolve();
        budgetNow = 75000;
        monotonic = 75000;
      }
    });
    const s = fixture(
      { ...base, status, capabilities },
      {
        controlledCatchupGuard: guard,
        now: () => budgetNow,
      }
    );
    const originalRenew = s.store.renew.bind(s.store);
    vi.spyOn(s.store, "renew").mockImplementation(async lease => {
      await originalRenew(lease);
      if (armed) afterRenew = 0;
    });
    expect(await s.service.invoke()).toEqual({
      status: "progress",
      errorCode: "TIMEOUT",
    });
    expect(status).toHaveBeenCalledOnce();
    expect(capabilities).not.toHaveBeenCalled();
    expect(s.diagnostics).toEqual([
      {
        version: 1,
        origin: "pre_get_budget",
        endpoint: "capabilities",
        requestPhase: null,
        elapsedMs: 75000,
        requestElapsedMs: null,
        sourceMethodsStarted: 1,
        pagesBefore: null,
        pagesAfter: null,
      },
    ]);
    expect(s.complete.mock.calls[0][1]).toEqual({
      status: "backoff",
      delaySeconds: 60,
      errorCode: "TIMEOUT",
    });
    const control = JSON.parse(s.f.rows.get(HQ_LIVE_CONTROL_DATASET_ID)!.state);
    expect(control).toMatchObject({
      stageStatus: "backoff",
      lastErrorCode: "TIMEOUT",
      consecutiveFailures: 1,
      leaseToken: null,
      nextDueAtMs: s.f.now() + 60000,
    });
    expectSafe(s.diagnostics[0]);
  });

  it("never guesses provider provenance for plain or forged TIMEOUT and does not access diagnostic/error getters", async () => {
    const getter = vi.fn(() => {
      throw new Error(PRIVATE);
    });
    const error = plainTimeout();
    for (const field of [
      "origin",
      "endpoint",
      "requestPhase",
      "requestElapsedMs",
      "cause",
      "diagnostic",
    ])
      Object.defineProperty(error, field, { get: getter });
    const base = createHqImplementedSampleReader("initial");
    const status = vi.fn(async () => {
      throw error;
    });
    const s = fixture({ ...base, status });
    expect(await s.service.invoke()).toEqual({
      status: "progress",
      errorCode: "TIMEOUT",
    });
    expect(s.diagnostics[0]).toMatchObject({
      origin: "unclassified",
      endpoint: "status",
      requestPhase: null,
      requestElapsedMs: null,
      sourceMethodsStarted: 1,
    });
    expect(getter).not.toHaveBeenCalled();
    expectSafe(s.diagnostics[0]);
  });

  it("weak proof lookup rejects clones, getters, revoked proxies and arbitrary codes without inspection", () => {
    const getter = vi.fn(() => {
      throw new Error(PRIVATE);
    });
    const hostile = Object.defineProperties(
      {},
      { code: { get: getter }, cause: { get: getter } }
    );
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    for (const error of [
      undefined,
      null,
      1,
      false,
      "TIMEOUT",
      Symbol(PRIVATE),
      hostile,
      proxy,
      plainTimeout(),
      new HqContractError("TIMEOUT"),
    ])
      expect(getHqTimeoutProof(error)).toBeNull();
    expect(getter).not.toHaveBeenCalled();
  });

  it("captures only durable pages from existing fenced reads and successful CAS, never additional store reads", async () => {
    const base = createHqImplementedSampleReader("initial");
    const businessMappings = vi.fn(async () => {
      throw plainTimeout();
    });
    const s = fixture({ ...base, businessMappings });
    const originalFenced = s.store.fencedSyncStore.bind(s.store);
    const reads = vi.fn();
    const swaps = vi.fn();
    vi.spyOn(s.store, "fencedSyncStore").mockImplementation(lease => {
      const fenced = originalFenced(lease);
      return {
        readSync: () => {
          reads();
          return fenced.readSync();
        },
        compareAndSwapSync: (expected, next) => {
          swaps();
          return fenced.compareAndSwapSync(expected, next);
        },
      };
    });
    expect(await s.service.invoke()).toEqual({
      status: "progress",
      errorCode: "TIMEOUT",
    });
    expect(s.diagnostics[0]).toMatchObject({
      pagesBefore: null,
      pagesAfter: 1,
      sourceMethodsStarted: 4,
      origin: "unclassified",
    });
    expect(reads).toHaveBeenCalledTimes(2); // initial validated read + existing failure reread
    expect(swaps).toHaveBeenCalledTimes(1); // committed booking page only
    expect(s.readSnapshot).toHaveBeenCalledOnce(); // existing backoff calculation only
    s.f.advance(60000);
    expect(await s.service.invoke()).toEqual({
      status: "progress",
      errorCode: "TIMEOUT",
    });
    expect(s.diagnostics[1]).toMatchObject({
      pagesBefore: 1,
      pagesAfter: 1,
      sourceMethodsStarted: 3,
    });
    expect(s.diagnostics[1]).not.toBe(s.diagnostics[0]);
    s.diagnostics.forEach(expectSafe);
  });

  it("does not count a failed CAS candidate as committed pages", async () => {
    const base = createHqImplementedSampleReader("initial");
    const s = fixture(base);
    const originalFenced = s.store.fencedSyncStore.bind(s.store);
    vi.spyOn(s.store, "fencedSyncStore").mockImplementation(lease => {
      const fenced = originalFenced(lease);
      return {
        readSync: () => fenced.readSync(),
        compareAndSwapSync: (expected, next) => {
          if (next.stage?.pages === 1)
            return Promise.reject(new HqLiveError("TIMEOUT"));
          return fenced.compareAndSwapSync(expected, next);
        },
      };
    });
    expect(await s.service.invoke()).toEqual({
      status: "progress",
      errorCode: "TIMEOUT",
    });
    expect(s.diagnostics[0]).toMatchObject({
      pagesBefore: null,
      pagesAfter: null,
      origin: "unclassified",
      sourceMethodsStarted: 3,
    });
    expect((await s.store.readSnapshot()).sync).toBeNull();
  });

  it("callback throw and absent callback preserve exact result, persisted rows, SQL and source/authority counts", async () => {
    vi.spyOn(performance, "now").mockReturnValue(0);
    const run = async (hook: "none" | "throw" | "observe") => {
      const base = createHqImplementedSampleReader("initial");
      let calls = 0;
      const source = {
        ...base,
        status: async () => {
          calls++;
          throw plainTimeout();
        },
      };
      const guard = vi.fn(async () => {});
      const listener = vi.fn(() => {
        if (hook === "throw") throw new Error(PRIVATE);
      });
      const s = fixture(source, {
        controlledCatchupGuard: guard,
        onTimeoutDiagnostic: hook === "none" ? undefined : listener,
      });
      const result = await s.service.invoke();
      const rows = copy(Array.from(s.f.rows));
      // Lease tokens are random input, not diagnostic changes; completion has
      // removed them. SQL arguments containing acquisition tokens are normalized.
      const trace = copy(s.f.trace).map(entry => ({
        ...entry,
        args: entry.args.map((arg: unknown) => {
          if (typeof arg !== "string" || !arg.startsWith("{")) return arg;
          const value = JSON.parse(arg);
          if (Object.hasOwn(value, "leaseToken"))
            value.leaseToken = value.leaseToken ? "<lease>" : null;
          return JSON.stringify(value);
        }),
      }));
      return {
        result,
        rows,
        trace,
        calls,
        authority: guard.mock.calls.length,
        listener,
        complete: s.complete.mock.calls.length,
      };
    };
    const none = await run("none"),
      throwing = await run("throw"),
      observing = await run("observe");
    for (const other of [throwing, observing]) {
      expect(other.result).toEqual(none.result);
      expect(other.rows).toEqual(none.rows);
      expect(other.trace).toEqual(none.trace);
      expect(other.calls).toBe(none.calls);
      expect(other.authority).toBe(none.authority);
      expect(other.complete).toBe(1);
      expect(other.listener).toHaveBeenCalledOnce();
    }
    expect(none.listener).not.toHaveBeenCalled();
  });

  it("suppresses diagnostics when the original post-source authority check denies or completion fails", async () => {
    for (const boundary of ["authority", "completion"] as const) {
      const base = createHqImplementedSampleReader("initial");
      let denied = false;
      const source = {
        ...base,
        status: async () => {
          denied = true;
          throw plainTimeout();
        },
      };
      const s = fixture(source, {
        controlledCatchupGuard: async () => {
          if (denied && boundary === "authority")
            throw new HqLiveError("AUTH_DENIED");
        },
      });
      if (boundary === "completion")
        s.complete.mockRejectedValue(new HqLiveError("LEASE_LOST"));
      expect(await s.service.invoke()).toEqual({
        status: "needs_attention",
        errorCode: boundary === "authority" ? "AUTH_DENIED" : "LEASE_LOST",
      });
      expect(s.diagnostics).toHaveLength(0);
    }
  });

  it("isolates overlapping invocations on the same service and distinct clients", async () => {
    vi.useFakeTimers();
    vi.spyOn(performance, "now").mockReturnValue(0);
    const fetcher = vi.fn(() => new Promise<Response>(() => undefined));
    const s = fixture(client(fetcher));
    const pending = s.service.invoke();
    await until(() => fetcher.mock.calls.length === 1);
    expect(await s.service.invoke()).toEqual({ status: "busy" });
    const base = createHqImplementedSampleReader("initial");
    const other = fixture({
      ...base,
      status: async () => {
        throw plainTimeout();
      },
    });
    expect(await other.service.invoke()).toEqual({
      status: "progress",
      errorCode: "TIMEOUT",
    });
    await vi.advanceTimersByTimeAsync(10000);
    expect(await pending).toEqual({ status: "progress", errorCode: "TIMEOUT" });
    expect(s.diagnostics).toHaveLength(1);
    expect(other.diagnostics).toHaveLength(1);
    expect(s.diagnostics[0]).toMatchObject({
      origin: "provider_request",
      endpoint: "status",
      sourceMethodsStarted: 1,
    });
    expect(other.diagnostics[0]).toMatchObject({
      origin: "unclassified",
      endpoint: "status",
      sourceMethodsStarted: 1,
    });
    expect(s.diagnostics[0]).not.toBe(other.diagnostics[0]);
  });

  it("keeps an acquired same-service successor unclassified while an older provider request is suspended", async () => {
    vi.useFakeTimers();
    vi.spyOn(performance, "now").mockReturnValue(0);
    const fetcher = vi.fn(() => new Promise<Response>(() => undefined));
    const provider = client(fetcher);
    const base = createHqImplementedSampleReader("initial");
    let constructed = 0;
    const s = fixture(provider, {
      createReader: () =>
        ++constructed === 1
          ? provider
          : {
              ...base,
              status: async () => {
                throw plainTimeout();
              },
            },
    });
    const first = s.service.invoke();
    await until(() => fetcher.mock.calls.length === 1);
    // Advance only the independent DB lease clock. The old client's actual
    // 10s request timer remains suspended until after its successor completes.
    s.f.advance(31000);
    expect(await s.service.invoke()).toEqual({
      status: "progress",
      errorCode: "TIMEOUT",
    });
    expect(s.diagnostics).toHaveLength(1);
    expect(s.diagnostics[0]).toMatchObject({
      origin: "unclassified",
      endpoint: "status",
      sourceMethodsStarted: 1,
    });
    await vi.advanceTimersByTimeAsync(10000);
    expect(await first).toEqual({
      status: "needs_attention",
      errorCode: "LEASE_LOST",
    });
    expect(s.diagnostics).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(constructed).toBe(2);
    expectSafe(s.diagnostics[0]);
  });

  it("emits nothing for success, yield, notdue, disabled or non-TIMEOUT failure", async () => {
    const success = fixture();
    expect(await success.service.invoke()).toEqual({ status: "applied" });
    expect(await success.service.invoke()).toEqual({ status: "notdue" });
    const yielded = fixture(undefined, { maxSourceMethods: 3 });
    expect(await yielded.service.invoke()).toEqual({ status: "progress" });
    const base = createHqImplementedSampleReader("initial");
    const failed = fixture({
      ...base,
      status: async () => {
        throw new HqLiveError("UNAVAILABLE");
      },
    });
    expect(await failed.service.invoke()).toEqual({
      status: "progress",
      errorCode: "UNAVAILABLE",
    });
    const disabled = fixture(undefined, { config: createHqLiveConfig({}) });
    expect(await disabled.service.invoke()).toEqual({ status: "disabled" });
    for (const s of [success, yielded, failed, disabled])
      expect(s.diagnostics).toHaveLength(0);
  });

  it("bounds monotonic integer observations without wall-clock or raw values", () => {
    for (const [input, expected] of [
      [-1, 0],
      [0.9, 0],
      [12.9, 12],
      [Infinity, 0],
      [NaN, 0],
      [Number.MAX_VALUE, 2147483647],
    ])
      expect(hqTimeoutDiagnosticInteger(input)).toBe(expected);
  });
});
