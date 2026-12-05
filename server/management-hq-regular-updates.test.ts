import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "mysql2/promise";
import type { HqWireReader } from "../shared/management-hq-wire";
import {
  HQ_REGULAR_REQUIRED_SETTINGS,
  HQ_REGULAR_UPDATES_DATASET_ID as REGULAR,
  HQ_REGULAR_UPDATES_FORMAT,
} from "../shared/management-hq-regular-updates";
import {
  createHqRegularUpdatesController,
  hqRegularUpdatesBinding,
  hqRegularUpdatesEnabled,
  type HqRegularUpdatesOptions,
} from "./management-hq-regular-updates";
import { createHqLiveConfig } from "./management-hq-live-config";
import {
  createHqLiveService,
  type HqLiveServiceOptions,
} from "./management-hq-live-service";
import {
  createHqLiveStore,
  HqLiveError,
  HQ_LIVE_CONTROL_DATASET_ID as CONTROL,
  HQ_LIVE_SYNC_DATASET_ID as SYNC,
  type HqLiveStore,
} from "./management-hq-live-store";
import { HQ_BACKGROUND_DATASET_ID as INITIAL } from "./management-hq-background-store";
import { offlineHqV2Pool } from "./management-hq-storage-v2-pool";
import { createHqImplementedSampleReader } from "./management-hq-implemented-fixtures";
import {
  createHqImplementedEngine,
  createHqImplementedMemoryStore,
  type HqImplementedSyncState,
} from "./management-hq-ingestion";
import { HqContractError } from "./management-hq-contract";
import * as ingestion from "./management-hq-ingestion";
import { encodeHqLiveV2Sync } from "./management-hq-storage-v2";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import * as cooperation from "./management-hq-cooperative";
import { createHqLargeSyntheticReader } from "./management-hq-large-fixtures";
import * as storageV2 from "./management-hq-storage-v2";
import { canonicalHqJson, getHqReport } from "./management-hq-engine";
import { createHqImplementedSampleDirectory } from "./management-hq-implemented-fixtures";

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const forbiddenNetwork = vi.fn(() => {
  throw new Error("network forbidden");
});
beforeEach(() => {
  forbiddenNetwork.mockClear();
  vi.stubGlobal("fetch", forbiddenNetwork);
});
afterEach(() => {
  expect(forbiddenNetwork).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function environment(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    DATABASE_URL: "mysql://offline-unused@invalid.invalid/offline",
    HQ_REGULAR_BACKGROUND_SYNC_ENABLED: "true",
    HQ_INITIAL_BACKGROUND_ENABLED: "false",
    HQ_LIVE_SYNC_ENABLED: "true",
    HQ_LIVE_READ_ENABLED: "true",
    HQ_ORBIT_REPORTING_BASE_URL:
      "https://reporting.probe.tld/api/management-hq",
    HQ_ORBIT_REPORTING_API_KEY: "offline-not-real-orbit-key-" + "a".repeat(40),
    HQ_PORTAL_SYNC_TOKEN: "offline-not-real-token-" + "b".repeat(40),
    ...overrides,
  };
}
/** Extend the EXISTING independent SQL fixture only for exact bounded control
 * reads. All native store writes, CAS, chunks and transaction behavior remain
 * the original offline pool's implementation, not a mocked live service. */
function regularPool(f: ReturnType<typeof offlineHqV2Pool>) {
  const releases = vi.fn();
  let poolAfter: ((sql: string) => void) | undefined;
  let commitAfter: (() => void) | undefined;
  let commitFailure = false;
  const project = (sql: string, args: any[], rows = f.rows) => {
    const selected = rows.has(args[0]) ? [clone(rows.get(args[0])!)] : [];
    return selected.map(row =>
      sql.includes("CASE WHEN")
        ? {
            ...row,
            stateBytes: Buffer.byteLength(row.state),
            state: Buffer.byteLength(row.state) <= 4096 ? row.state : null,
          }
        : row
    );
  };
  const execute = vi.fn(async (sql: string, args: any[] = []) => {
    if (args[0] === REGULAR || args[0] === INITIAL) {
      const result = [project(sql, args)];
      poolAfter?.(sql);
      return result;
    }
    return f.pool.execute(sql, args);
  });
  const getConnection = vi.fn(async () => {
    const connection: any = await f.pool.getConnection();
    return new Proxy(connection, {
      get(target, key) {
        if (key === "execute")
          return async (sql: string, args: any[] = []) => {
            if (sql.startsWith("SELECT datasetId") && args[0] === REGULAR) {
              const [rows] = await target.execute(
                "SELECT datasetId,mode,ownerUserId,stateVersion,state,updatedAt FROM management_hq_datasets WHERE datasetId = ?" +
                  (sql.includes("FOR UPDATE") ? " FOR UPDATE" : ""),
                args
              );
              return [
                rows.map((row: any) => ({
                  ...row,
                  stateBytes: Buffer.byteLength(row.state),
                })),
              ];
            }
            return target.execute(sql, args);
          };
        if (key === "commit")
          return async () => {
            await target.commit();
            commitAfter?.();
            if (commitFailure) throw new Error("uncertain COMMIT secret");
          };
        if (key === "release")
          return () => {
            releases();
            target.release();
          };
        const value = target[key];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });
  return {
    pool: { execute, getConnection } as unknown as Pool,
    execute,
    getConnection,
    releases,
    afterPool(fn?: typeof poolAfter) {
      poolAfter = fn;
    },
    afterCommit(fn?: typeof commitAfter) {
      commitAfter = fn;
    },
    uncertainCommit() {
      commitFailure = true;
    },
  };
}
async function setup(seed = true) {
  const f = offlineHqV2Pool(),
    env = environment(),
    config = createHqLiveConfig(env);
  const sql = regularPool(f);
  vi.spyOn(Date, "now").mockImplementation(f.now);
  const initialStore = createHqLiveStore(sql.pool, config);
  if (seed) {
    expect(
      await createHqLiveService({
        config,
        createStore: () => initialStore,
        createReader: () => createHqImplementedSampleReader("initial"),
        now: f.now,
      }).invoke()
    ).toEqual({ status: "applied" });
    f.advance(300000);
  }
  const authorize = vi.fn(async (_actorId: number) => {});
  const reader = createHqImplementedSampleReader("initial");
  const createReader = vi.fn(() => reader);
  const createService = vi.fn((options: HqLiveServiceOptions) =>
    createHqLiveService({ ...options, now: f.now })
  );
  const options: HqRegularUpdatesOptions = {
    pool: sql.pool,
    config,
    env,
    authorize,
    createReader,
    createService,
  };
  const make = (overrides: Partial<HqRegularUpdatesOptions> = {}) =>
    createHqRegularUpdatesController({ ...options, ...overrides });
  const controller = make();
  const intent = () => JSON.parse(f.rows.get(REGULAR)!.state);
  const changeIntent = (modify: (value: any) => void) => {
    const row = f.rows.get(REGULAR)!;
    const value = intent();
    modify(value);
    row.stateVersion = value.version;
    row.state = JSON.stringify(value);
  };
  const control = () => JSON.parse(f.rows.get(CONTROL)!.state);
  const syncRows = () =>
    clone(
      Array.from(f.rows).filter(([id]) => id !== CONTROL && id !== REGULAR)
    );
  const writeSync = (sync: HqImplementedSyncState) => {
    const row = f.rows.get(SYNC)!;
    row.stateVersion = sync.version;
    row.state = JSON.stringify({
      format: "hq-live-sync-v1",
      sourceFingerprint: config.sourceFingerprint(),
      sync,
    });
  };
  const writeInitial = (status: string) =>
    f.rows.set(INITIAL, {
      datasetId: INITIAL,
      mode: "live",
      ownerUserId: 0,
      stateVersion: 1,
      state: JSON.stringify({ status }),
      updatedAt: new Date(f.now()).toISOString(),
    });
  return {
    f,
    env,
    config,
    sql,
    initialStore,
    authorize,
    reader,
    createReader,
    createService,
    options,
    make,
    controller,
    intent,
    changeIntent,
    control,
    syncRows,
    writeSync,
    writeInitial,
  };
}
const safe = (result: unknown) =>
  expect(JSON.stringify(result)).not.toMatch(
    /resumeCursor|sourceBinding|sourceFingerprint|leaseToken|canonicalPayload|https:|mysql:|secret|SYN-HQ|SYN-MEMBER/
  );

describe("one-use published catchup capacity recovery selection", () => {
  async function stopped() {
    const s = await setup();
    await s.controller.start(47);
    const amended = createHqImplementedSampleReader("amended");
    const before = (await s.initialStore.readSnapshot()).sync!;
    const page = await amended.changes(before.published!.resumeCursor);
    const source: HqWireReader = {
      ...amended,
      changes: async () => ({
        ...page,
        complete: false,
        nextCursor: "repair-next",
        resumeCursor: "repair-pending",
      }),
    };
    expect(
      await s
        .make({
          createReader: () => source,
          createService: options =>
            createHqLiveService({
              ...options,
              now: s.f.now,
              maxSourceMethods: 3,
            }),
        })
        .run()
    ).toEqual({ status: "progress" });
    s.f.advance(3600000);
    const row = s.f.rows.get(CONTROL)!;
    const control = s.control();
    Object.assign(control, {
      version: control.version + 1,
      stageStatus: "needs_attention",
      lastErrorCode: "STATE_BYTE_CAP_EXCEEDED",
      consecutiveFailures: 1,
    });
    row.stateVersion = control.version;
    row.state = JSON.stringify(control);
    return s;
  }
  it.each(["busy", "notdue"] as const)(
    "a guarded repair %s neither acquires nor advances history",
    async status => {
      const s = await stopped();
      const snapshot = await s.initialStore.readSnapshot();
      const repair = vi.fn(
        async (
          _control: number,
          _sync: number,
          authority: () => Promise<void>
        ) => {
          await authority();
          return status;
        }
      );
      const acquire = vi.fn();
      const store = {
        readSnapshot: async () => snapshot,
        repairCatchupCapacity: repair,
        acquire,
      } as unknown as HqLiveStore;
      const history = s.intent();
      expect(await s.make({ createStore: () => store }).run()).toEqual({
        status,
      });
      expect(repair).toHaveBeenCalledTimes(1);
      expect(repair).toHaveBeenCalledWith(
        snapshot.control!.version,
        snapshot.sync!.version,
        expect.any(Function)
      );
      expect(acquire).not.toHaveBeenCalled();
      expect(s.createReader).not.toHaveBeenCalled();
      expect(s.intent()).toEqual(history);
    }
  );
  it("a non-repairable capacity stop preserves the actual error and never starts a source read", async () => {
    const s = await stopped();
    const snapshot = await s.initialStore.readSnapshot();
    const repair = vi.fn(async () => "not_repairable");
    const acquire = vi.fn();
    const store = {
      readSnapshot: async () => snapshot,
      repairCatchupCapacity: repair,
      acquire,
    } as unknown as HqLiveStore;
    expect(await s.make({ createStore: () => store }).run()).toEqual({
      status: "needs_attention",
      errorCode: "STATE_BYTE_CAP_EXCEEDED",
    });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(acquire).not.toHaveBeenCalled();
    expect(s.createReader).not.toHaveBeenCalled();
  });
  it.each(["non-capacity", "unmarked", "already-repaired"])(
    "does not offer recovery for %s",
    async kind => {
      const s = await stopped();
      const snapshot = await s.initialStore.readSnapshot();
      if (kind === "non-capacity")
        snapshot.control!.lastErrorCode = "INVALID_PERSISTED_STATE";
      if (kind === "unmarked") delete snapshot.sync!.stage!.storageMode;
      if (kind === "already-repaired")
        (snapshot.control as any).catchupCapacityRepair = {};
      const repair = vi.fn();
      const store = {
        readSnapshot: async () => snapshot,
        repairCatchupCapacity: repair,
        acquire: async () => ({
          status: "needs_attention",
          errorCode: snapshot.control!.lastErrorCode,
        }),
      } as unknown as HqLiveStore;
      expect((await s.make({ createStore: () => store }).run()).status).toBe(
        "needs_attention"
      );
      expect(repair).not.toHaveBeenCalled();
      expect(s.createReader).not.toHaveBeenCalled();
    }
  );
});

describe("regular updates configuration and durable safe control intent", () => {
  it.each([undefined, "false"])(
    "defaults off for %s without even a pool",
    async flag => {
      const env = environment({ HQ_REGULAR_BACKGROUND_SYNC_ENABLED: flag });
      const authorize = vi.fn();
      const c = createHqRegularUpdatesController({ env, authorize });
      expect(await c.run()).toEqual({ status: "disabled" });
      expect(await c.status()).toMatchObject({
        enabledByConfiguration: false,
        configured: false,
        enabled: false,
        revision: null,
      });
      expect(authorize).not.toHaveBeenCalled();
    }
  );
  it.each(["TRUE", "1", "yes", "", "False"])(
    "rejects malformed regular flag %j",
    flag => {
      expect(() =>
        hqRegularUpdatesEnabled(
          environment({ HQ_REGULAR_BACKGROUND_SYNC_ENABLED: flag })
        )
      ).toThrow("CONFIG_INVALID");
    }
  );
  it.each([undefined, "false"])(
    "sync-off %s returns without DB/source",
    async flag => {
      const env = environment({ HQ_LIVE_SYNC_ENABLED: flag });
      const pool: any = { execute: vi.fn(), getConnection: vi.fn() };
      const createReader = vi.fn();
      const c = createHqRegularUpdatesController({
        env,
        pool,
        authorize: vi.fn(),
        createReader,
      });
      expect(await c.run()).toEqual({ status: "disabled" });
      expect(pool.execute).not.toHaveBeenCalled();
      expect(createReader).not.toHaveBeenCalled();
    }
  );
  it.each([
    { HQ_LIVE_READ_ENABLED: "false" },
    { HQ_LIVE_READ_ENABLED: undefined },
    { HQ_LIVE_SYNC_ENABLED: "TRUE" },
    { HQ_ORBIT_REPORTING_API_KEY: undefined },
    { HQ_ORBIT_REPORTING_BASE_URL: undefined },
    { HQ_PORTAL_SYNC_TOKEN: undefined },
    { HQ_LIVE_INTERVAL_SECONDS: "59" },
    { HQ_LIVE_FRESHNESS_SECONDS: "0" },
  ])("invalid readiness contacts no source/store: %j", async overrides => {
    const env = environment(overrides);
    const createReader = vi.fn(),
      pool: any = { execute: vi.fn() };
    const c = createHqRegularUpdatesController({
      env,
      pool,
      authorize: vi.fn(),
      createReader,
    });
    expect(await c.run()).toEqual({ status: "config_invalid" });
    expect(pool.execute).not.toHaveBeenCalled();
    expect(createReader).not.toHaveBeenCalled();
    await expect(c.start(47)).rejects.toThrow("CONFIG_INVALID");
  });
  it("reports sync-on/read-on readiness and never leaks configuration values", async () => {
    const s = await setup();
    const dto = await s.controller.status();
    expect(dto).toMatchObject({ configured: true, enabled: false });
    safe(dto);
    expect(dto.requiredSettings).toEqual([...HQ_REGULAR_REQUIRED_SETTINGS]);
  });
  it("start persists only compact intent, without source or native writes", async () => {
    const s = await setup();
    const before = clone(Array.from(s.f.rows));
    const dto = await s.controller.start(47);
    expect(dto).toMatchObject({ enabled: true, revision: 1, actorId: 47 });
    safe(dto);
    expect(s.intent()).toMatchObject({
      format: HQ_REGULAR_UPDATES_FORMAT,
      version: 1,
      actorId: 47,
      status: "enabled",
      lastOutcome: null,
    });
    expect(Array.from(s.f.rows).filter(([id]) => id !== REGULAR)).toEqual(
      before
    );
    expect(s.createReader).not.toHaveBeenCalled();
  });
  it("repeated start is idempotent and cannot change initiating actor", async () => {
    const s = await setup();
    await s.controller.start(47);
    const writes = s.f.trace.filter(x => x.sql.startsWith("UPDATE")).length;
    expect(await s.controller.start(48, 1)).toMatchObject({
      revision: 1,
      actorId: 47,
    });
    expect(s.f.trace.filter(x => x.sql.startsWith("UPDATE")).length).toBe(
      writes
    );
  });
  it("concurrent starts converge on one durable enabled revision", async () => {
    const s = await setup();
    const results = await Promise.all([
      s.controller.start(47),
      s.make().start(48),
    ]);
    expect(results.map(r => r.revision)).toEqual([1, 1]);
    expect(s.intent().actorId).toBe(47);
  });
  it("new controller reads and executes the previously saved intent", async () => {
    const s = await setup();
    await s.controller.start(47);
    const restarted = s.make();
    expect(await restarted.status()).toMatchObject({
      enabled: true,
      revision: 1,
    });
    expect(await restarted.run()).toEqual({ status: "applied" });
    expect(s.intent().lastOutcome).toBe("applied");
  });
  it("pause alters only intent and is idempotent", async () => {
    const s = await setup();
    await s.controller.start(47);
    const before = s.syncRows(),
      control = s.control();
    expect(await s.controller.pause(48, 1)).toMatchObject({
      enabled: false,
      revision: 2,
      actorId: 47,
    });
    expect(await s.controller.pause(48, 2)).toMatchObject({ revision: 2 });
    expect(s.syncRows()).toEqual(before);
    expect(s.control()).toEqual(control);
    expect(await s.controller.run()).toEqual({ status: "noop" });
  });
  it("authorized pause remains possible after flags are switched off", async () => {
    const s = await setup();
    await s.controller.start(47);
    s.env.HQ_REGULAR_BACKGROUND_SYNC_ENABLED = "false";
    s.env.HQ_LIVE_SYNC_ENABLED = "false";
    expect(await s.make().pause(48, 1)).toMatchObject({
      enabled: false,
      configured: false,
      revision: 2,
    });
  });
  it("resume binds a new initiating actor but preserves creation time and outcome", async () => {
    const s = await setup();
    await s.controller.start(47);
    await s.controller.run();
    const old = s.intent();
    await s.controller.pause(47, 2);
    s.f.advance(1000);
    expect(await s.controller.start(48, 3)).toMatchObject({
      actorId: 48,
      revision: 4,
      lastOutcome: "applied",
    });
    expect(s.intent().createdAtMs).toBe(old.createdAtMs);
  });
  it.each(["HQ_PORTAL_SYNC_TOKEN", "HQ_LIVE_INTERVAL_SECONDS"] as const)(
    "rotation of %s requires Pause then explicit Start with a new actor and retained historical outcome",
    async key => {
      const s = await setup();
      await s.controller.start(47);
      await s.controller.run();
      const historical = s.intent(),
        nativeBefore = s.syncRows();
      s.env[key] =
        key === "HQ_LIVE_INTERVAL_SECONDS"
          ? "600"
          : "rotated-valid-offline-token-" + "z".repeat(40);
      const restarted = s.make({ config: createHqLiveConfig(s.env) });
      await expect(restarted.start(48, 2)).rejects.toThrow("CONFIG_INVALID");
      expect(s.intent()).toEqual(historical);
      expect(await restarted.pause(48, 2)).toMatchObject({
        enabled: false,
        revision: 3,
      });
      expect(await restarted.start(48, 3)).toMatchObject({
        enabled: true,
        configured: true,
        actorId: 48,
        revision: 4,
        lastOutcome: historical.lastOutcome,
        lastRunAt: new Date(historical.lastRunAtMs).toISOString(),
      });
      expect(s.intent().sourceBinding).toBe(hqRegularUpdatesBinding(s.env));
      expect(s.intent().sourceBinding).not.toBe(historical.sourceBinding);
      expect(s.intent().createdAtMs).toBe(historical.createdAtMs);
      expect(s.syncRows()).toEqual(nativeBefore);
      s.f.advance(300000);
      expect(await restarted.run()).toEqual({ status: "applied" });
      expect(s.intent()).toMatchObject({
        version: 5,
        actorId: 48,
        status: "enabled",
        lastRunAtMs: s.f.now(),
      });
    }
  );
  it("paused source binding rotation can be explicitly rebound without native reset or source contact", async () => {
    const s = await setup();
    await s.controller.start(47);
    await s.controller.pause(47, 1);
    const before = s.syncRows(),
      nativeControl = s.control();
    s.env.HQ_ORBIT_REPORTING_API_KEY =
      "new-valid-offline-key-" + "z".repeat(40);
    const restarted = s.make({ config: createHqLiveConfig(s.env) });
    expect(await restarted.start(48, 2)).toMatchObject({
      revision: 3,
      actorId: 48,
      enabled: true,
    });
    expect(s.intent().sourceBinding).toBe(hqRegularUpdatesBinding(s.env));
    expect(s.syncRows()).toEqual(before);
    expect(s.control()).toEqual(nativeControl);
    expect(s.createReader).not.toHaveBeenCalled();
    // The separate native source-fingerprint safety fence is NOT reset by Start.
    expect(await restarted.run()).toMatchObject({
      status: "needs_attention",
      errorCode: "SOURCE_BINDING_CHANGED",
    });
    expect(s.createReader).not.toHaveBeenCalled();
    expect(s.syncRows()).toEqual(before);
  });
  it.each([
    "HQ_LIVE_READ_ENABLED",
    "HQ_REGULAR_BACKGROUND_SYNC_ENABLED",
  ] as const)("paused intent cannot reactivate while %s is off", async key => {
    const s = await setup();
    await s.controller.start(47);
    await s.controller.pause(47, 1);
    s.env[key] = "false";
    await expect(
      s.make({ config: createHqLiveConfig(s.env) }).start(48, 2)
    ).rejects.toThrow("CONFIG_INVALID");
    expect(s.intent().status).toBe("paused");
    expect(s.createService).not.toHaveBeenCalled();
    expect(s.createReader).not.toHaveBeenCalled();
  });
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "invalid actor %s cannot mutate",
    async actor => {
      const s = await setup();
      await expect(s.controller.start(actor)).rejects.toThrow("AUTH_DENIED");
      expect(s.f.rows.has(REGULAR)).toBe(false);
    }
  );
  it.each([0, -1, 1.5, 2147483647])(
    "invalid expected revision %s is rejected",
    async revision => {
      const s = await setup();
      await expect(s.controller.start(47, revision)).rejects.toThrow(
        "REVISION_CONFLICT"
      );
      await expect(s.controller.pause(47, revision)).rejects.toThrow(
        "REVISION_CONFLICT"
      );
    }
  );
  it("stale expected revision leaves saved intent untouched", async () => {
    const s = await setup();
    await s.controller.start(47);
    const before = s.intent();
    await expect(s.controller.pause(47, 9)).rejects.toThrow(
      "REVISION_CONFLICT"
    );
    expect(s.intent()).toEqual(before);
  });
  it("version exhaustion rolls back without overflow", async () => {
    const s = await setup();
    await s.controller.start(47);
    s.changeIntent(v => {
      v.version = 2147483646;
    });
    await expect(s.controller.pause(47)).rejects.toThrow("VERSION_EXHAUSTED");
    expect(s.intent().version).toBe(2147483646);
  });
  it.each(["queued", "running"])(
    "active initial job %s blocks start and bounded cron",
    async status => {
      const s = await setup();
      await s.controller.start(47);
      s.writeInitial(status);
      const before = s.intent();
      expect(await s.controller.run()).toEqual({
        status: "initial_import_active",
      });
      await expect(s.make().start(47)).rejects.toThrow("STAGED_MODE_MISMATCH");
      expect(s.createReader).not.toHaveBeenCalled();
      expect(s.intent()).toEqual(before);
    }
  );
  it.each(["completed", "failed", "paused"])(
    "inactive initial job %s allows one incremental invocation",
    async status => {
      const s = await setup();
      s.writeInitial(status);
      await s.controller.start(47);
      expect(await s.controller.run()).toEqual({ status: "applied" });
      expect(s.createService).toHaveBeenCalledTimes(1);
    }
  );
});

describe("regular updates strict persisted intent reads", () => {
  it.each([
    ["format", "wrong"],
    ["version", 0],
    ["sourceBinding", "raw-secret"],
    ["actorId", 0],
    ["actorId", "47"],
    ["status", "running"],
    ["createdAtMs", 0],
    ["updatedAtMs", 1],
    ["lastRunAtMs", -1],
    ["lastOutcome", "secret"],
    ["extra", true],
  ])("rejects malformed compact intent %s=%j", async (key, value) => {
    const s = await setup();
    await s.controller.start(47);
    const row = s.f.rows.get(REGULAR)!;
    const state = s.intent();
    state[key] = value;
    row.state = JSON.stringify(state);
    await expect(s.controller.status()).rejects.toThrow(
      "INVALID_PERSISTED_STATE"
    );
    expect(s.createReader).not.toHaveBeenCalled();
  });
  it.each(["not-json", "null", "[]", "42", '"' + "x".repeat(4097) + '"'])(
    "rejects malformed JSON/root/byte cap %s",
    async text => {
      const s = await setup();
      await s.controller.start(47);
      s.f.rows.get(REGULAR)!.state = text;
      await expect(s.controller.status()).rejects.toThrow(
        "INVALID_PERSISTED_STATE"
      );
    }
  );
  it.each([
    ["mode", "demo"],
    ["ownerUserId", 47],
    ["datasetId", "unrelated"],
    ["stateVersion", 99],
  ])("rejects row namespace/version corruption %s", async (key, value) => {
    const s = await setup();
    await s.controller.start(47);
    (s.f.rows.get(REGULAR)! as any)[key] = value;
    await expect(s.controller.status()).rejects.toThrow(
      "INVALID_PERSISTED_STATE"
    );
  });
  it("missing durable intent is a no-op without constructing native store or source", async () => {
    const s = await setup();
    expect(await s.controller.run()).toEqual({ status: "noop" });
    expect(s.createService).not.toHaveBeenCalled();
    expect(s.createReader).not.toHaveBeenCalled();
  });
});

describe("regular updates use the actual incremental native service and strict store", () => {
  it("empty change feed renews successful check while keeping last-good publication unchanged", async () => {
    const s = await setup();
    await s.controller.start(47);
    const before = await s.initialStore.readPublished();
    const oldCheck = s.control().lastSuccessAtMs;
    const status = vi.spyOn(s.reader, "status"),
      capabilities = vi.spyOn(s.reader, "capabilities"),
      changes = vi.spyOn(s.reader, "changes");
    const full = [
      vi.spyOn(s.reader, "bookings"),
      vi.spyOn(s.reader, "businessMappings"),
      vi.spyOn(s.reader, "catalogue"),
    ];
    const result = await s.controller.run();
    expect(result).toEqual({ status: "applied" });
    safe(result);
    expect(await s.initialStore.readPublished()).toEqual(before);
    expect(s.control().lastSuccessAtMs).toBeGreaterThan(oldCheck);
    [status, capabilities, changes].forEach(spy =>
      expect(spy).toHaveBeenCalledTimes(1)
    );
    full.forEach(spy => expect(spy).not.toHaveBeenCalled());
    expect(s.createService.mock.calls[0][0]).toMatchObject({
      config: s.config,
      controlledCatchupGuard: expect.any(Function),
    });
    expect(
      s.createService.mock.calls[0][0].onlyInitialPublication
    ).toBeUndefined();
    expect(s.intent()).toMatchObject({
      status: "enabled",
      lastOutcome: "applied",
      version: 2,
      lastRunAtMs: s.f.now(),
    });
  });
  it.each(["amended", "cancelled", "registered"] as const)(
    "native delta %s exactly matches original engine publication",
    async stage => {
      const s = await setup();
      const before = (await s.initialStore.readSnapshot()).sync!;
      const memory = createHqImplementedMemoryStore(before);
      expect(
        (
          await createHqImplementedEngine(
            createHqImplementedSampleReader(stage),
            memory
          ).sync()
        ).status
      ).toBe("applied");
      await s.controller.start(47);
      expect(
        await s
          .make({ createReader: () => createHqImplementedSampleReader(stage) })
          .run()
      ).toEqual({ status: "applied" });
      expect(await s.initialStore.readPublished()).toEqual(
        (await memory.readSync())!.published
      );
    }
  );
  it("native tombstone removes the saved booking, with source counts and no full feed", async () => {
    const s = await setup();
    const amended = createHqImplementedSampleReader("amended");
    const page = await amended.changes(
      (await s.initialStore.readPublished())!.resumeCursor
    );
    const id = page.items[0].entityId;
    const counts: any = clone(page.counts);
    counts.bookingEntities = 0;
    const changed: any = {
      ...page,
      counts,
      items: [
        {
          entityType: "booking",
          entityId: id,
          revision: 2,
          seq: 2,
          operation: "delete",
          payload: {
            deleted: true,
            reason: "source_absent_or_now_explicit_demo",
            entityType: "booking",
            entityId: id,
          },
        },
      ],
    };
    const source: HqWireReader = {
      ...amended,
      status: async () => ({ ...(await amended.status()), counts }),
      changes: async () => changed,
    };
    const memory = createHqImplementedMemoryStore(
      (await s.initialStore.readSnapshot()).sync!
    );
    const expected = await createHqImplementedEngine(source, memory).sync();
    expect(expected.status).toBe("applied");
    await s.controller.start(47);
    expect(await s.make({ createReader: () => source }).run()).toEqual({
      status: "applied",
    });
    expect(await s.initialStore.readPublished()).toEqual(
      (await memory.readSync())!.published
    );
    expect(
      (await s.initialStore.readPublished())!.entities[`booking:${id}`]
    ).toMatchObject({ entity: { payload: { deleted: true } } });
  });
  it.each(["busy", "notdue"] as const)(
    "native %s returns without intent writes or constructing reader",
    async kind => {
      const s = await setup();
      await s.controller.start(47);
      const row = s.f.rows.get(CONTROL)!,
        c = s.control();
      if (kind === "notdue") c.nextDueAtMs = s.f.now() + 60000;
      else {
        c.leaseToken = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
        c.lastAttemptAtMs = s.f.now();
        c.leaseExpiresAtMs = s.f.now() + 30000;
        c.leaseHardExpiresAtMs = s.f.now() + 95000;
        c.stageStatus = "running";
      }
      row.state = JSON.stringify(c);
      const before = s.intent();
      expect(await s.controller.run()).toEqual({ status: kind });
      expect(s.intent()).toEqual(before);
      expect(s.createReader).not.toHaveBeenCalled();
    }
  );
  it("a busy visit never writes a check heartbeat or revokes the active worker's pinned intent", async () => {
    const s = await setup();
    await s.controller.start(47);
    const originalStatus = s.reader.status.bind(s.reader);
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const active = new Promise<void>(resolve => {
      entered = resolve;
    });
    s.reader.status = async () => {
      entered();
      await held;
      return originalStatus();
    };
    const running = s.controller.run();
    await active;
    const before = s.intent();
    const contender = await s.make().run();
    const after = s.intent();
    release();
    expect(await running).toEqual({ status: "applied" });
    expect(contender).toEqual({ status: "busy" });
    expect(after).toEqual(before);
    expect(s.intent()).toMatchObject({ version: 2, lastOutcome: "applied" });
    expect(s.createReader).toHaveBeenCalledTimes(1);
  });
  it("partial catchup progresses, pins last-good version and resumes in a different controller", async () => {
    const s = await setup();
    await s.controller.start(47);
    const before = await s.initialStore.readPublished();
    const amended = createHqImplementedSampleReader("amended");
    const page = await amended.changes(before!.resumeCursor);
    const source: HqWireReader = {
      ...amended,
      changes: async cursor =>
        cursor === before!.resumeCursor
          ? {
              ...page,
              complete: false,
              nextCursor: "offline-next",
              resumeCursor: "not-published",
            }
          : { ...page, items: [], complete: true, nextCursor: null },
    };
    const make = () =>
      s.make({
        createReader: () => source,
        createService: options =>
          createHqLiveService({
            ...options,
            now: s.f.now,
            maxSourceMethods: 3,
          }),
      });
    expect(await make().run()).toEqual({ status: "progress" });
    expect(await s.initialStore.readPublished()).toEqual(before);
    const staged = (await s.initialStore.readSnapshot()).sync!;
    expect(staged.stage).toMatchObject({
      kind: "catchup",
      basePublishedVersion: before!.version,
    });
    s.f.advance(60000);
    expect(await make().run()).toEqual({ status: "applied" });
    expect((await s.initialStore.readSnapshot()).sync!.stage).toBeNull();
  });
  it.each(["UNAVAILABLE", "RATE_LIMITED", "TIMEOUT", "TRANSPORT_FAILURE"])(
    "transient source %s retains enabled intent and native backoff",
    async code => {
      const s = await setup();
      await s.controller.start(47);
      const before = s.syncRows();
      s.reader.status = async () => {
        throw Object.assign(new Error("secret"), { code, safeRetryAfter: 180 });
      };
      expect(await s.controller.run()).toEqual({
        status: "progress",
        errorCode: code,
      });
      expect(s.control()).toMatchObject({
        stageStatus: "backoff",
        lastErrorCode: code,
        nextDueAtMs: s.f.now() + 180000,
      });
      expect(s.intent()).toMatchObject({
        status: "enabled",
        lastOutcome: "progress",
      });
      expect(s.syncRows()).toEqual(before);
      expect(await s.make().run()).toEqual({ status: "notdue" });
    }
  );
  it("store validates bytes independently; wrapper never invokes manual sync validator", async () => {
    const s = await setup();
    await s.controller.start(47);
    const validator = vi.spyOn(
      ingestion,
      "validateHqImplementedSyncStateAsync"
    );
    expect(await s.controller.run()).toEqual({ status: "applied" });
    // Calls originate in native engine/store only, no regular adapter validator.
    expect(validator.mock.calls.length).toBeGreaterThan(0);
    const adapter = readFileSync(
      new URL("./management-hq-regular-updates.ts", import.meta.url),
      "utf8"
    );
    expect(adapter).not.toMatch(
      /validateHqImplemented|createHqCpuCheckpoint|runHqControlledCatchup|setTimeout|setInterval/
    );
  });
  it("strong pre-acquisition read rejects malformed saved publication before source construction", async () => {
    const s = await setup();
    await s.controller.start(47);
    const before = (await s.initialStore.readSnapshot()).sync!;
    (before.published!.metadata as any).generationId = -1;
    s.writeSync(before);
    expect(await s.controller.run()).toMatchObject({
      status: "needs_attention",
      errorCode: "INVALID_PERSISTED_STATE",
    });
    expect(s.createReader).not.toHaveBeenCalled();
  });
});

describe("native service with isolated fake store and exact persisted v2 bytes", () => {
  it.each(["busy", "notdue"] as const)(
    "actual native service respects fake-store %s without reader or renewal",
    async status => {
      const s = await setup();
      await s.controller.start(47);
      const snapshot = await s.initialStore.readSnapshot();
      const renew = vi.fn(),
        complete = vi.fn(),
        fencedSyncStore = vi.fn();
      const fake: HqLiveStore = {
        readSnapshot: vi.fn(async () => snapshot),
        readPublished: async () => snapshot.sync!.published,
        acquire: vi.fn(async () => ({ status })),
        renew,
        complete,
        fencedSyncStore,
      };
      expect(await s.make({ createStore: () => fake }).run()).toEqual({
        status,
      });
      expect(s.createReader).not.toHaveBeenCalled();
      expect(renew).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
      expect(fencedSyncStore).not.toHaveBeenCalled();
    }
  );
  it("acquire-race missing publication fails the strong fenced reread before source creation", async () => {
    const s = await setup();
    await s.controller.start(47);
    const snapshot = await s.initialStore.readSnapshot();
    const complete = vi.fn(),
      renew = vi.fn(),
      readSync = vi.fn(async () => null);
    const fake: HqLiveStore = {
      readSnapshot: async () => snapshot,
      readPublished: async () => snapshot.sync!.published,
      acquire: async () => ({
        status: "acquired",
        lease: {
          token: "fake",
          fencingNumber: 1,
          sourceFingerprint: s.config.sourceFingerprint()!,
          hardExpiresAtMs: s.f.now() + 95000,
        },
      }),
      renew,
      complete,
      fencedSyncStore: () => ({ readSync, compareAndSwapSync: vi.fn() }),
    };
    expect((await s.make({ createStore: () => fake }).run()).status).toBe(
      "full_backfill_required"
    );
    expect(readSync).toHaveBeenCalledTimes(1);
    expect(s.createReader).not.toHaveBeenCalled();
    expect(renew).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });
  it("original 25-method ceiling remains bounded with resumable incremental pages", async () => {
    const s = await setup();
    await s.controller.start(47);
    const before = await s.initialStore.readPublished();
    const amended = createHqImplementedSampleReader("amended"),
      page = await amended.changes(before!.resumeCursor);
    let calls = 0;
    const source: HqWireReader = {
      ...amended,
      status: async () => {
        calls++;
        return amended.status();
      },
      capabilities: async () => {
        calls++;
        return amended.capabilities();
      },
      changes: async cursor => {
        calls++;
        const index =
          cursor === before!.resumeCursor ? 0 : Number(cursor.slice(5));
        return {
          ...page,
          items: index === 0 ? page.items : [],
          complete: index === 28,
          nextCursor: index === 28 ? null : `page-${index + 1}`,
        };
      },
    };
    expect(await s.make({ createReader: () => source }).run()).toEqual({
      status: "progress",
    });
    expect(calls).toBe(25);
    expect(await s.initialStore.readPublished()).toEqual(before);
    expect(s.intent().status).toBe("enabled");
  });
  it.each([false, true])(
    "strict native v2 read handles corrupted chunk=%s before source",
    async corrupt => {
      const s = await setup();
      const snapshot = (await s.initialStore.readSnapshot()).sync!,
        encoded = encodeHqLiveV2Sync(snapshot, s.config.sourceFingerprint()!);
      const root = s.f.rows.get(SYNC)!;
      root.state = JSON.stringify(encoded.manifest);
      for (const chunk of encoded.chunks)
        s.f.rows.set(chunk.id, {
          datasetId: chunk.id,
          mode: "live",
          ownerUserId: 0,
          stateVersion: 1,
          state: chunk.serialized,
          updatedAt: new Date(s.f.now()).toISOString(),
        });
      if (corrupt) s.f.rows.get(encoded.chunks[0].id)!.state = "null";
      await s.controller.start(47);
      const result = await s.controller.run();
      expect(result.status).toBe(corrupt ? "needs_attention" : "applied");
      if (corrupt) expect(s.createReader).not.toHaveBeenCalled();
      else
        expect(await s.initialStore.readPublished()).toEqual(
          snapshot.published
        );
    }
  );
});

describe("regular updates never backfill, reset, or release acquired leases on refusal", () => {
  it("missing publication pauses only intent without creating source", async () => {
    const s = await setup(false);
    await s.controller.start(47);
    expect(await s.controller.run()).toEqual({
      status: "full_backfill_required",
      errorCode: "SOURCE_EXPIRED",
    });
    expect(s.intent().status).toBe("paused");
    expect(s.f.rows.has(CONTROL)).toBe(false);
    expect(s.createReader).not.toHaveBeenCalled();
  });
  it.each(["changes", "status", "capabilities"] as const)(
    "typed 410 at %s intercepted before backfill intent write",
    async method => {
      const s = await setup();
      await s.controller.start(47);
      const before = s.syncRows();
      s.reader[method] = async () => {
        throw new HqContractError("RESTART_REQUIRED");
      };
      const result = await s.controller.run();
      expect(result).toEqual({
        status: "full_backfill_required",
        errorCode: "SOURCE_EXPIRED",
      });
      expect(s.syncRows()).toEqual(before);
      expect(s.intent()).toMatchObject({
        status: "paused",
        lastOutcome: "full_backfill_required",
      });
      expect(s.control().leaseToken).not.toBeNull();
      expect(s.control().stageStatus).toBe("running");
    }
  );
  it("HTTP-shaped 410 remains blocked even without the adapter's typed code", async () => {
    const s = await setup();
    await s.controller.start(47);
    s.reader.changes = async () => {
      throw Object.assign(new Error("secret"), { status: 410 });
    };
    expect((await s.controller.run()).status).toBe("full_backfill_required");
    expect((await s.initialStore.readSnapshot()).sync!.stage).toBeNull();
  });
  it("preexisting native backfill intent blocks every source call", async () => {
    const s = await setup();
    const memory = createHqImplementedMemoryStore(
      (await s.initialStore.readSnapshot()).sync!
    );
    const source = createHqImplementedSampleReader("initial");
    source.changes = async () => {
      throw new HqContractError("RESTART_REQUIRED");
    };
    let methods = 0;
    await createHqImplementedEngine(source, memory, {
      shouldContinue: () => ++methods <= 3,
    }).sync();
    s.writeSync((await memory.readSync())!);
    await s.controller.start(47);
    const before = s.syncRows();
    expect((await s.controller.run()).status).toBe("full_backfill_required");
    expect(s.syncRows()).toEqual(before);
    expect(s.createReader).not.toHaveBeenCalled();
  });
  it.each(["bookings", "businessMappings", "catalogue"] as const)(
    "reader wrapper forbids %s before reaching original reader",
    async method => {
      const s = await setup();
      await s.controller.start(47);
      const spy = vi.spyOn(s.reader, method);
      const fakeService = (options: HqLiveServiceOptions) => ({
        ...createHqLiveService(options),
        invoke: async () => {
          const source = options.createReader!(s.config);
          if (method === "catalogue") await source.catalogue("booking");
          else await source[method]();
          return { status: "applied" as const };
        },
      });
      expect((await s.make({ createService: fakeService }).run()).status).toBe(
        "full_backfill_required"
      );
      expect(spy).not.toHaveBeenCalled();
    }
  );
  it.each(["null-publication", "backfill", "wrong-pin"])(
    "fenced store refuses forbidden CAS %s before original CAS",
    async kind => {
      const s = await setup();
      await s.controller.start(47);
      const before = s.syncRows();
      const fakeService = (options: HqLiveServiceOptions) => ({
        ...createHqLiveService(options),
        invoke: async () => {
          const store = await options.createStore!(s.config);
          const acquired = await store.acquire();
          if (acquired.status !== "acquired") throw new Error("expected lease");
          const fenced = store.fencedSyncStore(acquired.lease),
            sync = (await fenced.readSync())!;
          const next: any = clone(sync);
          next.version++;
          if (kind === "null-publication") next.published = null;
          else {
            next.stage = {
              kind: kind === "backfill" ? "backfill" : "catchup",
              basePublishedVersion: -1,
            };
          }
          await fenced.compareAndSwapSync(sync.version, next);
          return { status: "applied" as const };
        },
      });
      expect((await s.make({ createService: fakeService }).run()).status).toBe(
        "full_backfill_required"
      );
      expect(s.syncRows()).toEqual(before);
      expect(s.control().leaseToken).not.toBeNull();
    }
  );
});

describe("regular updates fresh revocation, rollback and uncertain commits", () => {
  it.each(HQ_REGULAR_REQUIRED_SETTINGS)(
    "raw setting rotation %s irrevocably denies in-flight work",
    async key => {
      const s = await setup();
      await s.controller.start(47);
      const before = s.syncRows();
      const status = s.reader.status.bind(s.reader);
      s.reader.status = async () => {
        s.env[key] = "rotated-secret";
        return status();
      };
      await expect(s.controller.run()).rejects.toThrow("CONFIG_INVALID");
      expect(s.syncRows()).toEqual(before);
      expect(s.intent().version).toBe(1);
    }
  );
  it("actor revocation and restoration cannot unlatch the invocation", async () => {
    const s = await setup();
    await s.controller.start(47);
    const before = s.syncRows();
    let revoked = false;
    s.authorize.mockImplementation(async () => {
      if (revoked) {
        revoked = false;
        throw new HqLiveError("AUTH_DENIED");
      }
    });
    s.reader.status = async () => {
      revoked = true;
      return createHqImplementedSampleReader("initial").status();
    };
    await expect(s.controller.run()).rejects.toThrow("AUTH_DENIED");
    expect(s.syncRows()).toEqual(before);
    expect(s.intent().version).toBe(1);
  });
  it("temporary config restoration after observed denial cannot release a safe outcome", async () => {
    const s = await setup();
    await s.controller.start(47);
    const old = s.env.HQ_PORTAL_SYNC_TOKEN;
    let denied = false;
    const authorize = async () => {
      if (s.env.HQ_PORTAL_SYNC_TOKEN !== old) {
        denied = true;
        s.env.HQ_PORTAL_SYNC_TOKEN = old;
      }
    };
    s.reader.status = async () => {
      s.env.HQ_PORTAL_SYNC_TOKEN = "rotated";
      return createHqImplementedSampleReader("initial").status();
    };
    await expect(s.make({ authorize }).run()).rejects.toThrow("CONFIG_INVALID");
    expect(s.intent().version).toBe(1);
    expect(denied).toBe(false);
  });
  it.each(["version", "status", "actorId"])(
    "durable intent %s change revokes suspended source result",
    async field => {
      const s = await setup();
      await s.controller.start(47);
      const before = s.syncRows();
      const original = s.reader.status.bind(s.reader);
      s.reader.status = async () => {
        s.changeIntent(v => {
          if (field === "version") v.version++;
          else if (field === "status") v.status = "paused";
          else v.actorId = 48;
        });
        return original();
      };
      await expect(s.controller.run()).rejects.toThrow("REVISION_CONFLICT");
      expect(s.syncRows()).toEqual(before);
    }
  );
  it("different controller Pause revokes in-flight native source work durably", async () => {
    const s = await setup();
    await s.controller.start(47);
    const before = s.syncRows();
    const original = s.reader.changes.bind(s.reader);
    s.reader.changes = async (cursor, limit) => {
      await s.make().pause(48, 1);
      return original(cursor, limit);
    };
    await expect(s.controller.run()).rejects.toThrow("REVISION_CONFLICT");
    expect(s.syncRows()).toEqual(before);
    expect(s.intent()).toMatchObject({ status: "paused", version: 2 });
    expect(s.control().leaseToken).not.toBeNull();
  });
  it.each(["AUTH_DENIED", "CONFIG_INVALID", "REVISION_CONFLICT"])(
    "denial after actual native root UPDATE %s rolls transaction back",
    async code => {
      const s = await setup();
      await s.controller.start(47);
      const before = s.syncRows();
      let revoked = false;
      s.authorize.mockImplementation(async () => {
        if (revoked) throw new HqLiveError(code);
      });
      s.f.setAfterHook((sql, args) => {
        if (sql.startsWith("UPDATE") && args[2] === SYNC) revoked = true;
      });
      await expect(
        s
          .make({
            createReader: () => createHqImplementedSampleReader("amended"),
          })
          .run()
      ).rejects.toThrow(code);
      expect(s.syncRows()).toEqual(before);
      expect(s.f.rollbacks.mock.calls.length).toBeGreaterThan(0);
      expect(s.sql.releases.mock.calls.length).toBeGreaterThan(0);
      expect(s.intent().version).toBe(1);
    }
  );
  it("post-await pool denial releases a just-acquired connection", async () => {
    const s = await setup();
    let revoked = false;
    s.authorize.mockImplementation(async () => {
      if (revoked) throw new HqLiveError("AUTH_DENIED");
    });
    const base = s.sql.pool.getConnection.bind(s.sql.pool);
    const pool: any = {
      ...s.sql.pool,
      getConnection: async () => {
        const c = await base();
        revoked = true;
        return c;
      },
    };
    await expect(s.make({ pool }).start(47)).rejects.toThrow("AUTH_DENIED");
    expect(s.sql.releases).toHaveBeenCalled();
    expect(s.f.rows.has(REGULAR)).toBe(false);
  });
  it("source COMMIT uncertainty is never retried or reported as applied", async () => {
    const s = await setup();
    await s.controller.start(47);
    const source = createHqImplementedSampleReader("amended"),
      changes = vi.spyOn(source, "changes");
    s.f.setAfterHook((sql, args) => {
      if (sql.startsWith("UPDATE") && args[2] === SYNC) s.sql.uncertainCommit();
    });
    await expect(s.make({ createReader: () => source }).run()).rejects.toThrow(
      "STORE_UNAVAILABLE"
    );
    expect(s.createService).toHaveBeenCalledTimes(1);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(s.sql.releases).toHaveBeenCalled();
  });
  it("uncertain intent COMMIT after native work never repeats source invocation", async () => {
    const s = await setup();
    await s.controller.start(47);
    const changes = vi.spyOn(s.reader, "changes");
    s.f.setAfterHook((sql, args) => {
      if (sql.startsWith("UPDATE") && args[2] === REGULAR)
        s.sql.uncertainCommit();
    });
    await expect(s.controller.run()).rejects.toThrow("STORE_UNAVAILABLE");
    expect(changes).toHaveBeenCalledTimes(1);
    expect(s.createService).toHaveBeenCalledTimes(1);
    expect(s.intent().lastOutcome).toBe("applied");
  });
  it("authority denied after COMMIT cannot return success or trigger retry", async () => {
    const s = await setup();
    await s.controller.start(47);
    let revoked = false;
    s.authorize.mockImplementation(async () => {
      if (revoked) throw new HqLiveError("AUTH_DENIED");
    });
    s.f.setAfterHook((sql, args) => {
      if (sql.startsWith("UPDATE") && args[2] === SYNC)
        s.sql.afterCommit(() => {
          revoked = true;
        });
    });
    await expect(
      s
        .make({
          createReader: () => createHqImplementedSampleReader("amended"),
        })
        .run()
    ).rejects.toThrow("AUTH_DENIED");
    expect(s.createService).toHaveBeenCalledTimes(1);
    expect(s.intent().version).toBe(1);
  });
  it("stop latches all later controller actions and revokes source continuation", async () => {
    const s = await setup();
    await s.controller.start(47);
    const before = s.syncRows();
    s.reader.status = async () => {
      s.controller.stop();
      return createHqImplementedSampleReader("initial").status();
    };
    await expect(s.controller.run()).rejects.toThrow("AUTH_DENIED");
    expect(s.syncRows()).toEqual(before);
    await expect(s.controller.status()).rejects.toThrow("AUTH_DENIED");
    await expect(s.controller.run()).rejects.toThrow("AUTH_DENIED");
  });
  it("enabled persisted intent with changed binding does not contact source", async () => {
    const s = await setup();
    await s.controller.start(47);
    s.env.HQ_PORTAL_SYNC_TOKEN =
      "different-valid-offline-token-" + "z".repeat(40);
    expect(await s.make().run()).toEqual({ status: "config_invalid" });
    expect(s.createReader).not.toHaveBeenCalled();
    await expect(s.make().start(47)).rejects.toThrow("CONFIG_INVALID");
  });
});

describe("regular CPU-only authority handoffs", () => {
  it.each(["Pause", "revision", "actor"])(
    "independently refreshes %s authority after native root UPDATE and before COMMIT inside one CPU second",
    async change => {
      const s = await setup();
      await s.controller.start(47);
      vi.spyOn(performance, "now").mockReturnValue(0);
      const saved = s.syncRows();
      const code = change === "actor" ? "AUTH_DENIED" : "REVISION_CONFLICT";
      let fired = false,
        commitsAtRevocation = -1;
      s.f.setAfterHook((sql, args) => {
        if (fired || !sql.startsWith("UPDATE") || args[2] !== SYNC) return;
        fired = true;
        commitsAtRevocation = s.f.commits.mock.calls.length;
        if (change === "actor")
          s.authorize.mockRejectedValue(new HqLiveError(code));
        else
          s.changeIntent(v => {
            if (change === "Pause") v.status = "paused";
            else v.version++;
          });
      });
      await expect(
        s
          .make({
            createReader: () => createHqImplementedSampleReader("amended"),
          })
          .run()
      ).rejects.toThrow(code);
      expect(fired).toBe(true);
      expect(s.f.commits.mock.calls.length).toBe(commitsAtRevocation);
      expect(s.f.rollbacks.mock.calls.length).toBeGreaterThan(0);
      expect(s.syncRows()).toEqual(saved);
      expect(s.intent().lastOutcome).toBeNull();
    }
  );

  it.each(["Pause", "revision", "config", "lease"])(
    "actual native CPU handoff retains %s denial without publication or fake success",
    async kind => {
      const s = await setup(false);
      vi.spyOn(performance, "now").mockReturnValue(0);
      const source = createHqLargeSyntheticReader({
        bookingCount: 12,
        paddingBytes: 64,
      });
      expect(
        await createHqLiveService({
          config: s.config,
          createStore: () => s.initialStore,
          createReader: () => source,
          now: s.f.now,
        }).invoke()
      ).toEqual({ status: "applied" });
      s.f.advance(300000);
      await s.controller.start(47);
      const before = (await s.initialStore.readSnapshot()).sync!;
      const encoded = encodeHqLiveV2Sync(before, s.config.sourceFingerprint()!);
      s.f.rows.get(SYNC)!.state = JSON.stringify(encoded.manifest);
      for (const chunk of encoded.chunks)
        s.f.rows.set(chunk.id, {
          datasetId: chunk.id,
          mode: "live",
          ownerUserId: 0,
          stateVersion: 1,
          state: chunk.serialized,
          updatedAt: new Date(s.f.now()).toISOString(),
        });
      const saved = s.syncRows();
      vi.spyOn(cooperation, "createHqCpuCheckpoint").mockImplementation(
        guard => {
          let fragments = 0;
          return async () => {
            if (++fragments % 16 !== 0) return;
            await guard?.();
            await new Promise<void>(resolve => setImmediate(resolve));
            await guard?.();
          };
        }
      );
      let armed = false,
        fired = false;
      const changes = vi.spyOn(source, "changes");
      const controller = s.make({
        createReader: () => source,
        createService: options =>
          createHqLiveService({
            ...options,
            now: s.f.now,
            controlledCatchupCpuGuard: async () => {
              await options.controlledCatchupCpuGuard!();
              if (armed) return;
              armed = true;
              setImmediate(() => {
                fired = true;
                if (kind === "Pause")
                  s.changeIntent(v => {
                    v.status = "paused";
                  });
                else if (kind === "revision")
                  s.changeIntent(v => {
                    v.version++;
                  });
                else if (kind === "config")
                  s.env.HQ_PORTAL_SYNC_TOKEN = "rotated-offline";
                else s.f.advance(30001);
              });
            },
          }),
      });
      if (kind === "lease")
        expect(await controller.run()).toEqual({
          status: "needs_attention",
          errorCode: "LEASE_LOST",
        });
      else
        await expect(controller.run()).rejects.toThrow(
          kind === "config" ? "CONFIG_INVALID" : "REVISION_CONFLICT"
        );
      expect(fired).toBe(true);
      expect(changes).not.toHaveBeenCalled();
      expect(s.syncRows()).toEqual(saved);
      expect(s.intent().lastOutcome).not.toBe("applied");
      expect(s.control().leaseToken).not.toBeNull();
    }
  );

  it("actual controller/service/store chain avoids per-handoff intent SQL and publishes exact tiny-page results", async () => {
    const s = await setup(false);
    vi.spyOn(performance, "now").mockReturnValue(0);
    const base = createHqLargeSyntheticReader({
      bookingCount: 40,
      paddingBytes: 128,
    });
    expect(
      await createHqLiveService({
        config: s.config,
        createStore: () => s.initialStore,
        createReader: () => base,
        now: s.f.now,
      }).invoke()
    ).toEqual({ status: "applied" });
    s.f.advance(300000);
    await s.controller.start(47);
    const before = (await s.initialStore.readSnapshot()).sync!;
    const encoded = encodeHqLiveV2Sync(before, s.config.sourceFingerprint()!);
    s.f.rows.get(SYNC)!.state = JSON.stringify(encoded.manifest);
    for (const chunk of encoded.chunks)
      s.f.rows.set(chunk.id, {
        datasetId: chunk.id,
        mode: "live",
        ownerUserId: 0,
        stateVersion: 1,
        state: chunk.serialized,
        updatedAt: new Date(s.f.now()).toISOString(),
      });
    expect(JSON.parse(s.f.rows.get(SYNC)!.state).format).toBe(
      "hq-live-sync-manifest-v2"
    );
    const originalCursor = before.published!.resumeCursor;
    const empty = await base.changes(originalCursor);
    const source: HqWireReader = {
      ...base,
      changes: async cursor => {
        const page =
          cursor === originalCursor
            ? 0
            : Number(cursor.slice("tiny-page-".length));
        return {
          ...empty,
          items: [],
          complete: page === 3,
          nextCursor: page === 3 ? null : `tiny-page-${page + 1}`,
          resumeCursor: "offline-regular-final-checkpoint",
        };
      },
    };
    const memory = createHqImplementedMemoryStore(before);
    expect(
      (await createHqImplementedEngine(source, memory).sync()).status
    ).toBe("applied");
    // Force real event-loop handoffs deterministically, without consuming any
    // wall/lease budget or replacing engine/store algorithms and SQL fixtures.
    vi.spyOn(cooperation, "createHqCpuCheckpoint").mockImplementation(guard => {
      let fragments = 0;
      return async () => {
        if (++fragments % 64 !== 0) return;
        await guard?.();
        await new Promise<void>(resolve => setImmediate(resolve));
        await guard?.();
      };
    });
    let cpuCallbacks = 0,
      cpuIntentReads = 0,
      cpuAuthorityCalls = 0;
    const pinnedReads = () =>
      s.sql.execute.mock.calls.filter(([, args]) => args?.[0] === REGULAR)
        .length;
    const sampleCpu = async (guard: () => Promise<void>) => {
      cpuCallbacks++;
      const reads = pinnedReads(),
        calls = s.authorize.mock.calls.length;
      await guard();
      cpuIntentReads += pinnedReads() - reads;
      cpuAuthorityCalls += s.authorize.mock.calls.length - calls;
    };
    const seenMethods: string[] = [];
    let lastReads = pinnedReads();
    const record = <T>(name: string, work: () => Promise<T>) => {
      expect(pinnedReads()).toBeGreaterThan(lastReads);
      lastReads = pinnedReads();
      seenMethods.push(name);
      return work();
    };
    const fullBefore = s.authorize.mock.calls.length;
    const result = await s
      .make({
        createStore: (pool, config, options) =>
          createHqLiveStore(pool, config, {
            ...options,
            cooperativeYieldGuard: () =>
              sampleCpu(options.cooperativeYieldGuard),
          }),
        createService: options =>
          createHqLiveService({
            ...options,
            now: s.f.now,
            controlledCatchupCpuGuard: () =>
              sampleCpu(options.controlledCatchupCpuGuard!),
          }),
        createReader: () => ({
          ...source,
          status: () => record("status", () => source.status()),
          capabilities: () =>
            record("capabilities", () => source.capabilities()),
          changes: (cursor, limit) =>
            record("changes", () => source.changes(cursor, limit)),
        }),
      })
      .run();
    expect(result).toEqual({ status: "applied" });
    expect(seenMethods).toEqual([
      "status",
      "capabilities",
      "changes",
      "changes",
      "changes",
      "changes",
    ]);
    expect(cpuCallbacks).toBeGreaterThan(100);
    expect(cpuIntentReads).toBe(1);
    expect(cpuAuthorityCalls).toBe(2);
    expect(s.authorize.mock.calls.length - fullBefore).toBeGreaterThan(
      cpuAuthorityCalls + 100
    );
    const actual = (await s.initialStore.readSnapshot()).sync!;
    expect(actual).toEqual(await memory.readSync());
    expect(actual.stage).toBeNull();
    expect(actual.published!.resumeCursor).toBe(
      "offline-regular-final-checkpoint"
    );
    expect(actual.published!.entities).toEqual(before.published!.entities);
    console.info(
      "regular CPU actual-chain evidence",
      JSON.stringify({
        cpuCallbacks,
        cpuIntentReads,
        cpuAuthorityCalls,
        fullAuthorityCalls: s.authorize.mock.calls.length - fullBefore,
        sourceMethods: seenMethods.length,
        publishedEntities: Object.keys(actual.published!.entities).length,
      })
    );
  });

  it("wires distinct CPU/full guards without shared initial reuse and bounds full CPU authority by monotonic seconds", async () => {
    const s = await setup();
    await s.controller.start(47);
    let elapsed = 0;
    vi.spyOn(performance, "now").mockImplementation(() => elapsed);
    const storeOptions: any[] = [];
    const authorityDeltas: number[] = [],
      readDeltas: number[] = [];
    const controller = s.make({
      createStore: (pool, config, options) => {
        storeOptions.push(options);
        return createHqLiveStore(pool, config, options);
      },
      createService: options => ({
        ...createHqLiveService(options),
        async invoke() {
          const cpu = options.controlledCatchupCpuGuard!;
          expect(cpu).toBeTypeOf("function");
          expect(cpu).not.toBe(options.controlledCatchupGuard);
          expect(storeOptions[0]).toMatchObject({
            cooperativeGuard: options.controlledCatchupGuard,
            cooperativeYieldGuard: cpu,
            reuseCommittedPublicationWrites: true,
          });
          expect(storeOptions[0].validatedInitialReuseScope).toBeUndefined();
          for (const time of [0, 0, 999, 1000, 1999, 2000]) {
            elapsed = time;
            const authorityBefore = s.authorize.mock.calls.length;
            const readsBefore = s.sql.execute.mock.calls.length;
            for (let n = 0; n < 1000; n++) await cpu();
            authorityDeltas.push(
              s.authorize.mock.calls.length - authorityBefore
            );
            readDeltas.push(s.sql.execute.mock.calls.length - readsBefore);
          }
          return { status: "notdue" };
        },
      }),
    });
    expect(await controller.run()).toEqual({ status: "notdue" });
    expect(authorityDeltas).toEqual([2, 0, 0, 2, 0, 2]);
    expect(readDeltas).toEqual([1, 0, 0, 1, 0, 1]);
  });

  it.each([...HQ_REGULAR_REQUIRED_SETTINGS, "stop"])(
    "checks %s at every CPU callback and permanently latches synchronous failure without SQL",
    async key => {
      const s = await setup();
      await s.controller.start(47);
      vi.spyOn(performance, "now").mockReturnValue(0);
      let controller!: ReturnType<typeof s.make>;
      const code = key === "stop" ? "AUTH_DENIED" : "CONFIG_INVALID";
      controller = s.make({
        createService: options => ({
          ...createHqLiveService(options),
          async invoke() {
            const cpu = options.controlledCatchupCpuGuard!;
            expect(cpu).toBeTypeOf("function");
            await cpu();
            const readsBefore = s.sql.execute.mock.calls.length;
            const authorityBefore = s.authorize.mock.calls.length;
            const old = s.env[key];
            if (key === "stop") controller.stop();
            else s.env[key] = "rotated-offline";
            await expect(cpu()).rejects.toThrow(code);
            if (key !== "stop") s.env[key] = old;
            await expect(cpu()).rejects.toThrow(code);
            await expect(options.controlledCatchupGuard!()).rejects.toThrow(
              code
            );
            expect(s.sql.execute).toHaveBeenCalledTimes(readsBefore);
            expect(s.authorize).toHaveBeenCalledTimes(authorityBefore);
            return { status: "notdue" };
          },
        }),
      });
      await expect(controller.run()).rejects.toThrow(code);
      expect(s.intent().version).toBe(1);
    }
  );

  it.each(["actor", "version", "status", "actorId", "sourceBinding"])(
    "CPU immediately observes a prior full-gate %s denial even after restoration",
    async field => {
      const s = await setup();
      await s.controller.start(47);
      vi.spyOn(performance, "now").mockReturnValue(0);
      const code = field === "actor" ? "AUTH_DENIED" : "REVISION_CONFLICT";
      const controller = s.make({
        createService: options => ({
          ...createHqLiveService(options),
          async invoke() {
            const cpu = options.controlledCatchupCpuGuard!;
            expect(cpu).toBeTypeOf("function");
            await cpu();
            const old = s.intent();
            if (field === "actor")
              s.authorize.mockRejectedValueOnce(new HqLiveError(code));
            else
              s.changeIntent(v => {
                if (field === "version") v.version++;
                else if (field === "status") v.status = "paused";
                else if (field === "actorId") v.actorId++;
                else v.sourceBinding = "f".repeat(64);
              });
            await expect(options.controlledCatchupGuard!()).rejects.toThrow(
              code
            );
            s.changeIntent(v => Object.assign(v, old));
            const readsBefore = s.sql.execute.mock.calls.length;
            const authorityBefore = s.authorize.mock.calls.length;
            await expect(cpu()).rejects.toThrow(code);
            expect(s.sql.execute).toHaveBeenCalledTimes(readsBefore);
            expect(s.authorize).toHaveBeenCalledTimes(authorityBefore);
            return { status: "notdue" };
          },
        }),
      });
      await expect(controller.run()).rejects.toThrow(code);
      expect(s.intent().version).toBe(1);
    }
  );

  it.each(
    ["source", "sql", "cas"].flatMap(boundary =>
      ["Pause", "revision", "actor"].map(change => [boundary, change])
    )
  )(
    "does not let a same-millisecond CPU approval authorize a subsequent %s after %s revocation",
    async (boundary, change) => {
      const s = await setup();
      await s.controller.start(47);
      vi.spyOn(performance, "now").mockReturnValue(0);
      const sourceStatus = vi.spyOn(s.reader, "status");
      const readsBefore = s.f.trace.length;
      const code = change === "actor" ? "AUTH_DENIED" : "REVISION_CONFLICT";
      const revoke = () => {
        if (change === "actor")
          s.authorize.mockRejectedValue(new HqLiveError(code));
        else
          s.changeIntent(v => {
            if (change === "Pause") v.status = "paused";
            else v.version++;
          });
      };
      const controller = s.make({
        createStore: async (pool, config, options) => {
          const raw = createHqLiveStore(pool, config, options);
          if (boundary === "sql") {
            const original = raw.readSnapshot.bind(raw);
            let first = true;
            raw.readSnapshot = async () => {
              if (first) {
                first = false;
                return original();
              }
              await options.cooperativeYieldGuard();
              revoke();
              return original();
            };
          }
          return raw;
        },
        createService: options => ({
          ...createHqLiveService(options),
          async invoke() {
            const cpu = options.controlledCatchupCpuGuard!;
            expect(cpu).toBeTypeOf("function");
            const store = await options.createStore!(s.config);
            if (boundary === "sql") await store.readSnapshot();
            else {
              let cas: ReturnType<HqLiveStore["fencedSyncStore"]> | undefined;
              let sync: HqImplementedSyncState | null = null;
              if (boundary === "cas") {
                const lease = await store.acquire();
                if (lease.status !== "acquired")
                  throw new Error("offline lease required");
                cas = store.fencedSyncStore(lease.lease);
                sync = await cas.readSync();
              }
              await cpu();
              revoke();
              if (boundary === "source")
                await options.createReader!(s.config).status();
              else
                await cas!.compareAndSwapSync(sync!.version, {
                  ...sync!,
                  version: sync!.version + 1,
                });
            }
            return { status: "notdue" };
          },
        }),
      });
      await expect(controller.run()).rejects.toThrow(code);
      expect(sourceStatus).not.toHaveBeenCalled();
      expect(
        s.f.trace
          .slice(readsBefore)
          .filter(t => t.sql.startsWith("UPDATE") && t.args[2] === SYNC)
      ).toHaveLength(0);
      expect(s.intent().version).toBe(change === "revision" ? 2 : 1);
    }
  );
});

describe("regular worker acquired-read and result-copy budget", () => {
  it("reads the acquired snapshot once and selects explicit status-only engine results", async () => {
    const s = await setup();
    await s.controller.start(47);
    const readSync = vi.fn();
    const engine = vi.spyOn(ingestion, "createHqImplementedEngine");
    const controller = s.make({
      createStore: (pool, config, options) => {
        const raw = createHqLiveStore(pool, config, options);
        const fenced = raw.fencedSyncStore.bind(raw);
        raw.fencedSyncStore = lease => {
          const store = fenced(lease);
          return {
            ...store,
            readSync: async () => {
              readSync();
              return store.readSync();
            },
          };
        };
        return raw;
      },
    });
    expect(await controller.run()).toEqual({ status: "applied" });
    expect(readSync).toHaveBeenCalledTimes(1);
    expect(engine.mock.calls[0][2]).toMatchObject({ statusOnlyResult: true });
  });

  it.each(["missing", "backfill"] as const)(
    "native acquired %s state is refused before real reader construction without stage reset",
    async kind => {
      const s = await setup();
      await s.controller.start(47);
      const before = (await s.initialStore.readSnapshot()).sync!;
      let afterAcquire: ReturnType<typeof s.syncRows>;
      const readSync = vi.fn();
      const controller = s.make({
        createStore: (pool, config, options) => {
          const raw = createHqLiveStore(pool, config, options);
          const acquire = raw.acquire.bind(raw);
          raw.acquire = async () => {
            const acquired = await acquire();
            if (acquired.status === "acquired") {
              if (kind === "missing") s.f.rows.delete(SYNC);
              else {
                const next = clone(before);
                next.version++;
                next.stage = {
                  kind: "backfill",
                  phase: "bookings",
                  basePublishedVersion: next.published!.version,
                  metadata: null,
                  cursor: null,
                  pendingResumeCursor: null,
                  entities: clone(next.published!.entities),
                  seqProofs: {},
                  feedKeys: { booking: [], business: [] },
                  catalogueKeys: { booking: [], business: [] },
                  cursors: [],
                  pages: 0,
                  recordsRead: 0,
                  lastSeq: null,
                };
                s.writeSync(next);
              }
              afterAcquire = s.syncRows();
            }
            return acquired;
          };
          const fenced = raw.fencedSyncStore.bind(raw);
          raw.fencedSyncStore = lease => {
            const store = fenced(lease);
            return {
              ...store,
              readSync: async () => {
                readSync();
                return store.readSync();
              },
            };
          };
          return raw;
        },
      });
      expect(await controller.run()).toEqual({
        status: "full_backfill_required",
        errorCode: "SOURCE_EXPIRED",
      });
      expect(readSync).toHaveBeenCalledTimes(1);
      expect(s.createReader).not.toHaveBeenCalled();
      expect(s.syncRows()).toEqual(afterAcquire!);
      expect(s.control().stageStatus).toBe("running");
      expect(s.control().leaseToken).not.toBeNull();
    }
  );

  it("acquisition elapsed time only shortens controlled starts, never the original 95-second hard lease", async () => {
    const s = await setup();
    await s.controller.start(47);
    const starts: number[] = [];
    let acquisitionStart = 0;
    const controller = s.make({
      createStore: (pool, config, options) => {
        const raw = createHqLiveStore(pool, config, options);
        const acquire = raw.acquire.bind(raw);
        raw.acquire = async () => {
          acquisitionStart = s.f.now();
          const acquired = await acquire();
          if (acquired.status === "acquired") {
            expect(acquired.lease.hardExpiresAtMs - acquisitionStart).toBe(
              95000
            );
            // Simulates acquisition/COMMIT guard time after the DB grants its lease.
            s.f.advance(20000);
          }
          return acquired;
        };
        return raw;
      },
      createReader: () => ({
        ...s.reader,
        status: async () => {
          starts.push(s.f.now() - acquisitionStart);
          s.f.advance(28000);
          return s.reader.status();
        },
        capabilities: async () => {
          starts.push(s.f.now() - acquisitionStart);
          s.f.advance(28000);
          return s.reader.capabilities();
        },
        changes: async (cursor, limit) => {
          starts.push(s.f.now() - acquisitionStart);
          return s.reader.changes(cursor, limit);
        },
      }),
    });
    expect(await controller.run()).toEqual({ status: "progress" });
    expect(starts).toEqual([20000, 48000]);
    expect(starts.every(start => start < 75000 && start < 95000)).toBe(true);
    expect(s.control().lastSuccessAtMs).not.toBe(s.f.now());
  });
});

describe("regular worker exact native V2 work evidence", () => {
  it("removes one acquired strong read and one discarded publication copy with identical multi-page stored bytes/report", async () => {
    // Baseline profile reintroduces only the two removed work items through the
    // existing server-only injections. Algorithms, SQL and saved bytes stay native.
    const runs: Array<Record<string, number | string>> = [];
    const savedPayloads: string[] = [];
    const finals: Array<{
      sync: HqImplementedSyncState;
      encoded: ReturnType<typeof encodeHqLiveV2Sync>;
      report: string;
    }> = [];
    for (const legacyWork of [true, false]) {
      const s = await setup(false);
      vi.spyOn(performance, "now").mockReturnValue(0);
      const base = createHqLargeSyntheticReader({
        bookingCount: 40,
        paddingBytes: 128,
      });
      expect(
        await createHqLiveService({
          config: s.config,
          createStore: () => s.initialStore,
          createReader: () => base,
          now: s.f.now,
        }).invoke()
      ).toEqual({ status: "applied" });
      s.f.advance(300000);
      await s.controller.start(47);
      const initial = (await s.initialStore.readSnapshot()).sync!;
      const encoded = encodeHqLiveV2Sync(
        initial,
        s.config.sourceFingerprint()!
      );
      s.f.rows.get(SYNC)!.state = JSON.stringify(encoded.manifest);
      for (const chunk of encoded.chunks)
        s.f.rows.set(chunk.id, {
          datasetId: chunk.id,
          mode: "live",
          ownerUserId: 0,
          stateVersion: 1,
          state: chunk.serialized,
          updatedAt: new Date(s.f.now()).toISOString(),
        });
      const empty = await base.changes(initial.published!.resumeCursor);
      const starts: number[] = [];
      const started = s.f.now();
      let fencedReads = 0,
        constructions = 0,
        resultRecordCopies = 0;
      let ownedCopies = 0,
        rootReads = 0,
        chunkBatches = 0;
      const decode = vi.spyOn(storageV2, "decodeHqLiveV2SyncAsync");
      const nativeOwned = ingestion.cloneHqJsonAsync;
      // Spy delegates to the existing implementation while charging deterministic
      // 1ms per native full owned state copy (not a production timing claim).
      const copySpy = vi.spyOn(ingestion, "cloneHqJsonAsync");
      copySpy.mockImplementation(async (value, checkpoint) => {
        ownedCopies++;
        s.f.advance(1);
        return nativeOwned(value, checkpoint);
      });
      const stringify = JSON.stringify;
      const previousStackLimit = Error.stackTraceLimit;
      Error.stackTraceLimit = 50;
      const jsonSpy = vi.spyOn(JSON, "stringify").mockImplementation(((
        value: any,
        ...args: any[]
      ) => {
        if (
          value &&
          typeof value === "object" &&
          Object.keys(value).length === 1
        ) {
          const name = Object.keys(value)[0];
          if (/^(booking|business):/.test(name)) {
            const stack = new Error().stack ?? "";
            if (
              stack.includes("cooperativeJsonCopy") &&
              stack.includes("at yielded")
            ) {
              resultRecordCopies++;
              s.f.advance(1);
            }
          }
        }
        return (stringify as any)(value, ...args);
      }) as typeof JSON.stringify);
      s.f.setHook((sql, args) => {
        s.f.advance(1); // deterministic 1ms per native transactional SQL call
        if (sql.startsWith("SELECT datasetId") && args[0] === SYNC) rootReads++;
        if (sql.includes("datasetId IN (")) chunkBatches++;
      });
      const source: HqWireReader = {
        ...base,
        status: async () => {
          starts.push(s.f.now() - started);
          return base.status();
        },
        capabilities: async () => {
          starts.push(s.f.now() - started);
          return base.capabilities();
        },
        changes: async cursor => {
          starts.push(s.f.now() - started);
          const page =
            cursor === initial.published!.resumeCursor
              ? 0
              : Number(cursor.slice(10));
          const complete = page === 27;
          const entity = Object.values(initial.published!.entities).filter(
            record => record.entity.entityType === "booking"
          )[page].entity;
          return {
            ...empty,
            generationId: empty.generationId + 1,
            changeUpper: empty.changeUpper + 28,
            items: [
              {
                ...clone(entity),
                revision: entity.revision + 1,
                seq: empty.changeUpper + page + 1,
                operation: "upsert" as const,
              },
            ],
            complete,
            nextCursor: complete ? null : `work-page-${page + 1}`,
            resumeCursor: "offline-exact-work-checkpoint",
          };
        },
      };
      const controller = s.make({
        createReader: () => {
          constructions++;
          return source;
        },
        createStore: (pool, config, options) => {
          const raw = createHqLiveStore(pool, config, options);
          const fenced = raw.fencedSyncStore.bind(raw);
          raw.fencedSyncStore = lease => {
            const store = fenced(lease);
            return {
              ...store,
              readSync: async () => {
                fencedReads++;
                return store.readSync();
              },
            };
          };
          if (legacyWork) {
            const acquire = raw.acquire.bind(raw);
            raw.acquire = async () => {
              const acquired = await acquire();
              if (acquired.status === "acquired")
                await raw.fencedSyncStore(acquired.lease).readSync();
              return acquired;
            };
          }
          return raw;
        },
        createService: options =>
          createHqLiveService({
            ...options,
            now: s.f.now,
            controlledCatchupStatusOnlyResult: !legacyWork,
          }),
      });
      expect(await controller.run()).toEqual({ status: "progress" });
      const first = (await s.initialStore.readSnapshot()).sync!;
      expect(first.stage!.pages).toBe(23);
      expect(first.stage!.recordsRead).toBe(23);
      expect(first.published).toEqual(initial.published);
      expect(starts).toHaveLength(25);
      expect(starts.every(start => start < 75000 && start < 95000)).toBe(true);
      const evidence = {
        profile: legacyWork ? "redundant-work-profile" : "patched-regular",
        fencedReads,
        ownedCopies,
        resultRecordCopies,
        coldDecodes: decode.mock.calls.length,
        rootReads,
        chunkBatches,
        sourceMethods: starts.length,
        readerConstructions: constructions,
        deterministicElapsedMs: s.f.now() - started,
        savedPages: first.stage!.pages,
        acquiredChunkBatches: Math.ceil(encoded.chunks.length / 4),
      };
      jsonSpy.mockRestore();
      copySpy.mockRestore();
      decode.mockRestore();
      Error.stackTraceLimit = previousStackLimit;
      s.f.setHook(null);
      runs.push(evidence);
      s.f.advance(60000);
      expect(await s.make({ createReader: () => source }).run()).toEqual({
        status: "applied",
      });
      const sync = (await s.initialStore.readSnapshot()).sync!;
      const report = await getHqReport(
        sync.published!,
        createHqImplementedSampleDirectory(),
        { year: 2026 }
      );
      finals.push({
        sync,
        encoded: encodeHqLiveV2Sync(sync, s.config.sourceFingerprint()!),
        report: JSON.stringify(report),
      });
      savedPayloads.push(
        JSON.stringify(
          Array.from(s.f.rows)
            .filter(([id]) => id !== CONTROL && id !== REGULAR)
            .map(([id, row]) => [id, row.stateVersion, row.state])
            .sort(([a], [b]) => String(a).localeCompare(String(b)))
        )
      );
    }
    expect(runs[0].fencedReads).toBe(2);
    expect(runs[1].fencedReads).toBe(1);
    expect(runs[0].resultRecordCopies).toBe(43);
    expect(runs[1].resultRecordCopies).toBe(0);
    expect(Number(runs[0].ownedCopies) - Number(runs[1].ownedCopies)).toBe(1);
    expect(Number(runs[0].rootReads) - Number(runs[1].rootReads)).toBe(1);
    expect(Number(runs[0].chunkBatches) - Number(runs[1].chunkBatches)).toBe(
      runs[0].acquiredChunkBatches
    );
    expect(canonicalHqJson(finals[1].sync)).toBe(
      canonicalHqJson(finals[0].sync)
    );
    expect(JSON.stringify(finals[1].encoded.manifest)).toBe(
      JSON.stringify(finals[0].encoded.manifest)
    );
    expect(finals[1].encoded.chunks).toEqual(finals[0].encoded.chunks);
    expect(finals[1].report).toBe(finals[0].report);
    expect(savedPayloads[1]).toBe(savedPayloads[0]);
    console.info("regular exact V2 work evidence", JSON.stringify(runs));
  });
});

describe("regular worker applied-result ownership", () => {
  it.each([false, true])(
    "native applied tail status-only=%s skips only the discarded result publication copy",
    async statusOnly => {
      const s = await setup();
      await s.controller.start(47);
      let publicationCommitted = false;
      let resultRecordCopies = 0;
      let statusResult: unknown;
      const engine = ingestion.createHqImplementedEngine;
      vi.spyOn(ingestion, "createHqImplementedEngine").mockImplementation(((
        ...args: Parameters<typeof engine>
      ) => {
        const native = engine(...args);
        return {
          ...native,
          sync: async () => {
            statusResult = await native.sync();
            return statusResult;
          },
        };
      }) as typeof engine);
      const stringify = JSON.stringify;
      const priorStackLimit = Error.stackTraceLimit;
      Error.stackTraceLimit = 50;
      const json = vi.spyOn(JSON, "stringify").mockImplementation(((
        value: any,
        ...args: any[]
      ) => {
        if (
          publicationCommitted &&
          value &&
          typeof value === "object" &&
          Object.keys(value).length === 1
        ) {
          const name = Object.keys(value)[0];
          if (
            /^(booking|business):/.test(name) &&
            (new Error().stack ?? "").includes("cooperativeJsonCopy")
          )
            resultRecordCopies++;
        }
        return (stringify as any)(value, ...args);
      }) as typeof JSON.stringify);
      try {
        expect(
          await s
            .make({
              createStore: (pool, config, options) => {
                const raw = createHqLiveStore(pool, config, options);
                const fenced = raw.fencedSyncStore.bind(raw);
                raw.fencedSyncStore = lease => {
                  const store = fenced(lease);
                  return {
                    ...store,
                    compareAndSwapSync: async (expected, next) => {
                      const committed = await store.compareAndSwapSync(
                        expected,
                        next
                      );
                      if (committed && next.stage === null)
                        publicationCommitted = true;
                      return committed;
                    },
                  };
                };
                return raw;
              },
              createService: options =>
                createHqLiveService({
                  ...options,
                  now: s.f.now,
                  controlledCatchupStatusOnlyResult: statusOnly,
                }),
            })
            .run()
        ).toEqual({ status: "applied" });
        expect(publicationCommitted).toBe(true);
        expect(resultRecordCopies).toBe(statusOnly ? 0 : 2);
        expect(Object.hasOwn(statusResult as object, "state")).toBe(
          !statusOnly
        );
      } finally {
        json.mockRestore();
        Error.stackTraceLimit = priorStackLimit;
      }
    }
  );
});

describe("regular-update timeout provenance is diagnostic only", () => {
  it("forwards a private sink through the real native service without adding public or persisted fields", async () => {
    const s = await setup();
    await s.controller.start(47);
    const before = s.syncRows();
    const sink = vi.fn();
    s.reader.status = async () => {
      throw Object.assign(new Error("private-provider-message"), {
        code: "TIMEOUT",
      });
    };
    const result = await s.make({ onTimeoutDiagnostic: sink }).run();
    expect(result).toEqual({ status: "progress", errorCode: "TIMEOUT" });
    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink.mock.calls[0][0]).toMatchObject({
      version: 1,
      origin: "unclassified",
      endpoint: "status",
      requestPhase: null,
      requestElapsedMs: null,
      sourceMethodsStarted: 1,
    });
    expect(s.control()).toMatchObject({
      stageStatus: "backoff",
      lastErrorCode: "TIMEOUT",
      nextDueAtMs: s.f.now() + 60000,
    });
    expect(s.intent()).toMatchObject({
      status: "enabled",
      lastOutcome: "progress",
    });
    expect(s.syncRows()).toEqual(before);
    const saved = JSON.stringify(Array.from(s.f.rows));
    expect(saved).not.toMatch(
      /private-provider-message|onTimeoutDiagnostic|provider_request|pre_get_budget|sourceMethodsStarted/
    );
    expect(JSON.stringify(result)).not.toMatch(
      /origin|endpoint|elapsedMs|pagesBefore/
    );
    expect(await s.make({ onTimeoutDiagnostic: sink }).run()).toEqual({
      status: "notdue",
    });
    expect(sink).toHaveBeenCalledTimes(1);
  });
  it("a failing logger preserves the same outcome, authority count, SQL calls and exact saved bytes as no logger", async () => {
    async function run(sink?: () => void) {
      const s = await setup();
      await s.controller.start(47);
      s.reader.status = async () => {
        throw Object.assign(new Error("private-source-error"), {
          code: "TIMEOUT",
        });
      };
      s.authorize.mockClear();
      s.sql.execute.mockClear();
      const result = await s.make({ onTimeoutDiagnostic: sink }).run();
      return {
        result,
        rows: Array.from(s.f.rows),
        authorities: s.authorize.mock.calls.length,
        queries: s.sql.execute.mock.calls,
      };
    }
    const without = await run();
    const sink = vi.fn(() => {
      throw new Error("private-logger-error");
    });
    const withLogger = await run(sink);
    expect(sink).toHaveBeenCalledTimes(1);
    expect(withLogger).toEqual(without);
  });
});
