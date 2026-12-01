import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

// The runner starts with DATABASE_URL unset. This marker is request-local test
// state only; both native mysql constructors and the application's raw pool are
// tripwires, so no real database/provider can ever be contacted by this suite.
const DATABASE_MARKER = "offline-regular-updates-reporting-database-v1";
const SOURCE_BASE = "https://orbit.thejltgroup.co.uk/api/management-hq";
const PRIVATE_ERROR =
  "SELECT private_payload customer@example.test secret-provider-key https://provider.test/?token=private";
const m = vi.hoisted(() => ({
  rows: [] as any[],
  reportingRows: [] as any[],
  db: null as any,
  pool: null as any,
  realController: false,
  getDb: vi.fn(),
  rawPool: vi.fn(),
  nativePool: vi.fn(),
  nativeConnection: vi.fn(),
  freshRead: vi.fn(),
  select: vi.fn(),
  update: vi.fn(),
  insert: vi.fn(),
  delete: vi.fn(),
  assertStartup: vi.fn(),
  poolFactory: vi.fn(),
  poolActor: vi.fn(),
  controllerFactory: vi.fn(),
  status: vi.fn(),
  start: vi.fn(),
  pause: vi.fn(),
  run: vi.fn(),
  stop: vi.fn(),
  sourceReader: vi.fn(),
  network: vi.fn(),
  liveFactory: vi.fn(),
  invoke: vi.fn(),
  coordinator: vi.fn(),
  sampleStore: vi.fn(),
  sampleDirectory: vi.fn(),
  sql: vi.fn(),
  acquire: vi.fn(),
  begin: vi.fn(),
  commit: vi.fn(),
  rollback: vi.fn(),
  release: vi.fn(),
}));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: async () => null,
  assertBusinessStaffRouteAllowed: async () => undefined,
}));
vi.mock("./db", () => ({ getDb: m.getDb, getRawDbPool: m.rawPool }));
vi.mock("mysql2/promise", async () => ({
  ...(await vi.importActual<any>("mysql2/promise")),
  createPool: m.nativePool,
  createConnection: m.nativeConnection,
}));
vi.mock("./management-hq-store", async () => ({
  ...(await vi.importActual<any>("./management-hq-store")),
  // Keep the real users.id predicate, current-ID and unique active-row checks.
  createHqSampleStore: m.sampleStore,
}));
vi.mock("./management-hq-implemented-fixtures", async () => ({
  ...(await vi.importActual<any>("./management-hq-implemented-fixtures")),
  createHqImplementedSampleDirectory: m.sampleDirectory,
}));
vi.mock("./management-hq-live-config", async () => {
  const actual = await vi.importActual<any>("./management-hq-live-config");
  return {
    ...actual,
    createHqLiveConfig: (env?: NodeJS.ProcessEnv) => {
      const config = actual.createHqLiveConfig(env);
      return Object.freeze({ ...config, createReader: m.sourceReader });
    },
  };
});
vi.mock("./management-hq-background-pool", () => ({
  assertHqBackgroundDatabaseBinding: m.assertStartup,
  getHqBackgroundPool: m.poolFactory,
  requireHqBackgroundActor: m.poolActor,
}));
vi.mock("./management-hq-background", () => ({
  createHqBackgroundCoordinator: m.coordinator,
}));
vi.mock("./management-hq-live-service", async () => ({
  ...(await vi.importActual<any>("./management-hq-live-service")),
  createHqLiveService: m.liveFactory,
}));
vi.mock("./management-hq-regular-updates", async () => {
  const actual = await vi.importActual<any>("./management-hq-regular-updates");
  return {
    ...actual,
    createHqRegularUpdatesController: m.controllerFactory.mockImplementation(
      options =>
        m.realController
          ? actual.createHqRegularUpdatesController(options)
          : {
              status: () => m.status(options),
              start: (actor: number, revision?: number) =>
                m.start(actor, revision, options),
              pause: (actor: number, revision?: number) =>
                m.pause(actor, revision, options),
              run: m.run,
              stop: m.stop,
            }
    ),
  };
});

import { managementHqRouter } from "./management-hq-router";
import { createHqLiveConfig } from "./management-hq-live-config";
import { HqLiveError } from "./management-hq-live-store";
import {
  hqRegularUpdatesBinding,
  hqRegularUpdatesEnabled,
} from "./management-hq-regular-updates";
import {
  HQ_REGULAR_REQUIRED_SETTINGS,
  HQ_REGULAR_UPDATES_DATASET_ID as REGULAR,
  HQ_REGULAR_UPDATES_FORMAT,
} from "../shared/management-hq-regular-updates";
import { HQ_BACKGROUND_DATASET_ID as INITIAL } from "./management-hq-background-store";

const fresh = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
const endpoints = [
  "regularUpdatesStatus",
  "startRegularUpdates",
  "pauseRegularUpdates",
] as const;
type Endpoint = (typeof endpoints)[number];
const inputFor = (name: Endpoint): any =>
  name === "regularUpdatesStatus" ? undefined : {};
const caller = (user: any = { ...fresh }) =>
  managementHqRouter.createCaller({ user, req: {}, res: {} } as any);
const call = (
  name: Endpoint,
  input: any = inputFor(name),
  user: any = { ...fresh }
): Promise<any> => (caller(user)[name] as any)(input);
const workMock = (name: Endpoint) =>
  name === "regularUpdatesStatus"
    ? m.status
    : name === "startRegularUpdates"
      ? m.start
      : m.pause;
function dto(change: Record<string, unknown> = {}) {
  const config = createHqLiveConfig().status();
  return {
    enabledByConfiguration: hqRegularUpdatesEnabled(),
    configured:
      hqRegularUpdatesEnabled() &&
      config.configured &&
      config.readEnabled &&
      config.syncEnabled,
    revision: null,
    enabled: false,
    actorId: null,
    lastRunAt: null,
    lastOutcome: null,
    requiredSettings: [...HQ_REGULAR_REQUIRED_SETTINGS],
    ...change,
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function installWork(name: Endpoint, work: (options: any) => Promise<any>) {
  if (name === "regularUpdatesStatus") m.status.mockImplementation(work);
  else
    workMock(name).mockImplementation((_actor, _revision, options) =>
      work(options)
    );
}
function safeDenial(error: any, code = "PRECONDITION_FAILED") {
  expect(error).toMatchObject({ code });
  expect(error.message).not.toMatch(
    /SELECT|private_payload|customer@|secret-provider|provider\.test|token=private|offline-regular-updates/
  );
}
function safeDto(result: unknown) {
  expect(JSON.stringify(result)).not.toMatch(
    /resumeCursor|sourceBinding|sourceFingerprint|leaseToken|canonicalPayload|private_payload|customer@|https:|mysql:|offline-regular-updates|secret-provider/
  );
  const { currentBindingMatches, lastCheck, ...legacy } = result as any;
  if (lastCheck !== undefined) {
    expect(
      currentBindingMatches === null ||
        typeof currentBindingMatches === "boolean"
    ).toBe(true);
    expect(Object.keys(lastCheck).sort()).toEqual([
      "bindingEvidence",
      "intervalSeconds",
      "recency",
    ]);
    expect(lastCheck.bindingEvidence).toBe("historical_unverified");
    expect(["none", "recent", "overdue", "unverified"]).toContain(
      lastCheck.recency
    );
    expect(
      lastCheck.intervalSeconds === null ||
        (Number.isInteger(lastCheck.intervalSeconds) &&
          lastCheck.intervalSeconds >= 60 &&
          lastCheck.intervalSeconds <= 3600)
    ).toBe(true);
  }
  expect(Object.keys(legacy).sort()).toEqual([
    "actorId",
    "configured",
    "enabled",
    "enabledByConfiguration",
    "lastOutcome",
    "lastRunAt",
    "requiredSettings",
    "revision",
  ]);
}
function assertNoWork() {
  for (const mock of [
    m.poolFactory,
    m.controllerFactory,
    m.status,
    m.start,
    m.pause,
    m.sql,
    m.acquire,
  ])
    expect(mock).not.toHaveBeenCalled();
}
const operationalTripwires = [
  m.rawPool,
  m.nativePool,
  m.nativeConnection,
  m.update,
  m.insert,
  m.delete,
  m.network,
  m.sourceReader,
  m.liveFactory,
  m.invoke,
  m.coordinator,
  m.sampleStore,
  m.sampleDirectory,
  m.run,
];
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "test");
  const env: Record<string, string | undefined> = {
    DATABASE_URL: DATABASE_MARKER,
    HQ_SAMPLE_PILOT_DISABLED: "1",
    HQ_REGULAR_BACKGROUND_SYNC_ENABLED: "true",
    HQ_INITIAL_BACKGROUND_ENABLED: "false",
    HQ_LIVE_SYNC_ENABLED: "true",
    HQ_LIVE_READ_ENABLED: "true",
    HQ_ORBIT_REPORTING_BASE_URL: SOURCE_BASE,
    HQ_ORBIT_REPORTING_API_KEY: "offline-only-orbit-key-" + "a".repeat(40),
    HQ_PORTAL_SYNC_TOKEN: "offline-only-portal-token-" + "b".repeat(40),
    HQ_LIVE_INTERVAL_SECONDS: undefined,
    HQ_LIVE_FRESHNESS_SECONDS: undefined,
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  m.rows = [{ ...fresh }];
  m.reportingRows = [{ ...fresh }];
  m.realController = false;
  m.freshRead
    .mockReset()
    .mockImplementation(async () => m.rows.map(row => ({ ...row })));
  m.select.mockReset().mockImplementation((selection: any) => {
    expect(Object.keys(selection).sort()).toEqual([
      "id",
      "isActive",
      "portalStatus",
      "role",
    ]);
    const q: any = {
      from: () => q,
      where: () => q,
      limit: async (limit: number) => {
        expect(limit).toBe(2);
        return m.freshRead();
      },
    };
    return q;
  });
  m.db = {
    select: m.select,
    update: m.update,
    insert: m.insert,
    delete: m.delete,
  };
  m.getDb.mockReset().mockResolvedValue(m.db);
  for (const mock of operationalTripwires)
    mock.mockReset().mockImplementation(() => {
      throw new Error("Forbidden operational/provider path");
    });
  vi.stubGlobal("fetch", m.network);
  m.sql
    .mockReset()
    .mockRejectedValue(new Error("Unexpected SQL in isolated router test"));
  m.acquire
    .mockReset()
    .mockRejectedValue(new Error("Unexpected native connection"));
  m.pool = { execute: m.sql, getConnection: m.acquire };
  m.assertStartup.mockReset().mockImplementation(() => {
    if (process.env.DATABASE_URL !== DATABASE_MARKER)
      throw new HqLiveError("STORE_UNAVAILABLE");
  });
  m.poolFactory.mockReset().mockImplementation(() => {
    m.assertStartup();
    return m.pool;
  });
  m.poolActor.mockReset().mockImplementation(async (pool, actorId) => {
    expect(pool).toBe(m.pool);
    const rows = m.reportingRows;
    if (
      !Number.isSafeInteger(actorId) ||
      actorId < 1 ||
      rows.length !== 1 ||
      rows[0].id !== actorId ||
      rows[0].role !== "super_admin" ||
      rows[0].isActive !== true ||
      rows[0].portalStatus !== "active"
    )
      throw new HqLiveError("AUTH_DENIED");
  });
  m.status.mockReset().mockImplementation(async () => dto());
  m.start.mockReset().mockImplementation(async (actor, _revision, options) => {
    if (!dto().configured) throw new HqLiveError("CONFIG_INVALID");
    await options.authorize(actor);
    await options.authorize(actor);
    return dto({ enabled: true, revision: 1, actorId: actor });
  });
  m.pause.mockReset().mockImplementation(async (actor, _revision, options) => {
    await options.authorize(actor);
    await options.authorize(actor);
    return dto({ enabled: false, revision: 2, actorId: actor });
  });
  for (const mock of [m.begin, m.commit, m.rollback])
    mock.mockReset().mockResolvedValue(undefined);
  m.release.mockReset();
  m.stop.mockReset();
});
afterEach(() => {
  for (const mock of operationalTripwires) expect(mock).not.toHaveBeenCalled();
  if (!m.realController)
    expect(m.stop).toHaveBeenCalledTimes(m.controllerFactory.mock.calls.length);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Tiny SQL-only intent fixture: not the regular controller or a provider/store
 * implementation. Unknown SQL fails; only compact regular intent is writable. */
function intentPool() {
  const saved = new Map<string, any>();
  let transaction: Map<string, any> | undefined;
  const now = 1_795_862_400_000;
  const clone = (rows: Map<string, any>) =>
    new Map(Array.from(rows, ([id, row]) => [id, structuredClone(row)]));
  const project = (rows: Map<string, any>, id: string) => {
    if (!rows.has(id)) return [];
    const row = structuredClone(rows.get(id));
    row.stateBytes = Buffer.byteLength(row.state);
    row.state = row.stateBytes <= 4096 ? row.state : null;
    return [row];
  };
  m.sql.mockImplementation(async (sql: string, values: any[] = []) => {
    if (sql.startsWith("SELECT CAST(UNIX_TIMESTAMP"))
      return [[{ nowMs: now }], []];
    if (sql.startsWith("SELECT")) {
      expect([REGULAR, INITIAL]).toContain(values[0]);
      expect(sql).toMatch(/CASE WHEN OCTET_LENGTH/);
      expect(sql).toMatch(/LIMIT 1|FOR UPDATE/);
      return [
        project(sql.includes("FOR UPDATE") ? transaction! : saved, values[0]),
        [],
      ];
    }
    if (sql.startsWith("INSERT IGNORE INTO management_hq_datasets")) {
      expect(values[0]).toBe(REGULAR);
      expect(sql).toContain("'live',0,1");
      if (transaction!.has(REGULAR)) return [{ affectedRows: 0 }, []];
      transaction!.set(REGULAR, {
        datasetId: REGULAR,
        mode: "live",
        ownerUserId: 0,
        stateVersion: 1,
        state: values[1],
      });
      return [{ affectedRows: 1 }, []];
    }
    if (sql.startsWith("UPDATE management_hq_datasets")) {
      expect(values[2]).toBe(REGULAR);
      expect(sql).toContain(
        "mode = 'live' AND ownerUserId = 0 AND stateVersion = ?"
      );
      const row = transaction!.get(REGULAR);
      if (!row || row.stateVersion !== values[3])
        return [{ affectedRows: 0 }, []];
      row.stateVersion = values[0];
      row.state = values[1];
      return [{ affectedRows: 1 }, []];
    }
    throw new Error("Unexpected SQL: " + PRIVATE_ERROR);
  });
  m.begin.mockImplementation(async () => {
    transaction = clone(saved);
  });
  m.commit.mockImplementation(async () => {
    saved.clear();
    for (const [id, row] of transaction!) saved.set(id, row);
    transaction = undefined;
  });
  m.rollback.mockImplementation(async () => {
    transaction = undefined;
  });
  m.acquire.mockResolvedValue({
    execute: m.sql,
    beginTransaction: m.begin,
    commit: m.commit,
    rollback: m.rollback,
    release: m.release,
  });
  return {
    rows: saved,
    intent: () => JSON.parse(saved.get(REGULAR).state),
    seed: () =>
      saved.set(REGULAR, {
        datasetId: REGULAR,
        mode: "live",
        ownerUserId: 0,
        stateVersion: 1,
        state: JSON.stringify({
          format: HQ_REGULAR_UPDATES_FORMAT,
          version: 1,
          sourceBinding: hqRegularUpdatesBinding(),
          actorId: 47,
          status: "enabled",
          createdAtMs: now,
          updatedAtMs: now,
          lastRunAtMs: now,
          lastOutcome: "progress",
        }),
      }),
  };
}

describe("regular-updates actual router: fresh independent authority", () => {
  it.each(endpoints)(
    "anonymous %s never reaches DB, pool or controller",
    async name => {
      await expect(call(name, inputFor(name), null)).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect(m.getDb).not.toHaveBeenCalled();
      assertNoWork();
    }
  );
  it("all non-Super-Admin roles fail before pool or controller creation", async () => {
    for (const role of [
      "admin",
      "agent",
      "staff",
      "business_staff",
      "instructor",
      "engagement",
    ])
      for (const name of endpoints)
        await expect(
          call(name, inputFor(name), { ...fresh, role })
        ).rejects.toMatchObject({
          code: "FORBIDDEN",
          message: "Active Super Admin access required.",
        });
    expect(m.freshRead).not.toHaveBeenCalled();
    assertNoWork();
  });
  it("fresh revoked, inactive, deleted, downgraded, ambiguous or different-ID rows deny every endpoint", async () => {
    for (const rows of [
      [{ ...fresh, isActive: false }],
      [{ ...fresh, portalStatus: "suspended" }],
      [{ ...fresh, role: "admin" }],
      [],
      [fresh, fresh],
      [{ ...fresh, id: 48 }],
    ]) {
      m.rows = rows;
      for (const name of endpoints)
        safeDenial(await call(name).catch(error => error), "FORBIDDEN");
    }
    assertNoWork();
  });
  it("invalid server actor IDs cannot select authority or create a pool", async () => {
    for (const id of [0, -1, 47.5, Number.MAX_SAFE_INTEGER + 1])
      for (const name of endpoints)
        await expect(
          call(name, inputFor(name), { ...fresh, id })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.freshRead).not.toHaveBeenCalled();
    assertNoWork();
  });
  it("failed fresh database reads sanitize private SQL before any work", async () => {
    m.freshRead.mockRejectedValue(new Error(PRIVATE_ERROR));
    for (const name of endpoints)
      safeDenial(await call(name).catch(error => error));
    assertNoWork();
  });
  it("missing authority DB fails closed instead of returning an empty/off status", async () => {
    m.getDb.mockResolvedValue(null);
    for (const name of endpoints)
      await expect(call(name)).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
        message: "Management HQ access could not be verified.",
      });
    assertNoWork();
  });
  it("unset DATABASE_URL fails before lazy isolated reporting-pool creation", async () => {
    vi.stubEnv("DATABASE_URL", undefined);
    for (const name of endpoints)
      safeDenial(await call(name).catch(error => error));
    assertNoWork();
  });
  it("startup pool binding failures are sanitized without controller creation", async () => {
    m.assertStartup.mockImplementation(() => {
      throw new Error(PRIVATE_ERROR);
    });
    for (const name of endpoints)
      safeDenial(await call(name).catch(error => error));
    expect(m.poolFactory).not.toHaveBeenCalled();
    expect(m.controllerFactory).not.toHaveBeenCalled();
  });
  it("the reporting DB must independently authorize the exact request actor", async () => {
    for (const rows of [
      [{ ...fresh, id: 48 }],
      [{ ...fresh, role: "admin" }],
      [],
    ]) {
      m.reportingRows = rows;
      for (const name of endpoints)
        safeDenial(await call(name).catch(error => error));
    }
    expect(m.poolActor).toHaveBeenCalledWith(m.pool, 47);
    expect(m.controllerFactory).not.toHaveBeenCalled();
  });
  it("fresh authority revoked while acquiring the pool blocks lazy controller construction", async () => {
    m.poolFactory.mockImplementation(() => {
      m.rows = [{ ...fresh, isActive: false }];
      return m.pool;
    });
    safeDenial(
      await call("startRegularUpdates").catch(error => error),
      "FORBIDDEN"
    );
    expect(m.controllerFactory).not.toHaveBeenCalled();
  });
  it.each(endpoints)(
    "final fresh authority suppresses held successful %s metadata",
    async name => {
      const started = deferred<void>(),
        held = deferred<any>();
      installWork(name, async () => {
        started.resolve();
        return held.promise;
      });
      const result = call(name).catch(error => error);
      await started.promise;
      m.rows = [{ ...fresh, portalStatus: "suspended" }];
      held.resolve(dto({ enabled: true, revision: 1, actorId: 47 }));
      safeDenial(await result, "FORBIDDEN");
    }
  );
  it("reporting-pool revocation during a held status suppresses otherwise safe metadata", async () => {
    const started = deferred<void>(),
      held = deferred<any>();
    m.status.mockImplementation(async () => {
      started.resolve();
      return held.promise;
    });
    const result = call("regularUpdatesStatus").catch(error => error);
    await started.promise;
    m.reportingRows = [];
    held.resolve(dto());
    safeDenial(await result);
  });
  it("final authority overrides a held private controller failure", async () => {
    const started = deferred<void>(),
      held = deferred<any>();
    m.pause.mockImplementation(async () => {
      started.resolve();
      return held.promise;
    });
    const result = call("pauseRegularUpdates").catch(error => error);
    await started.promise;
    m.rows = [{ ...fresh, role: "admin" }];
    held.reject(new Error(PRIVATE_ERROR));
    safeDenial(await result, "FORBIDDEN");
  });
});

describe("request-owned regular-update authority and raw-settings latches", () => {
  const drifts = [
    ["DATABASE_URL", DATABASE_MARKER + "-changed"],
    ["HQ_ORBIT_REPORTING_BASE_URL", SOURCE_BASE + "/"],
    ["HQ_ORBIT_REPORTING_API_KEY", "offline-rotated-key-" + "x".repeat(40)],
    ["HQ_PORTAL_SYNC_TOKEN", "offline-rotated-token-" + "y".repeat(40)],
    ["HQ_LIVE_SYNC_ENABLED", "false"],
    ["HQ_LIVE_READ_ENABLED", "false"],
    ["HQ_LIVE_INTERVAL_SECONDS", "300"],
    ["HQ_LIVE_FRESHNESS_SECONDS", "900"],
    ["HQ_INITIAL_BACKGROUND_ENABLED", "true"],
    ["HQ_REGULAR_BACKGROUND_SYNC_ENABLED", "false"],
  ] as const;
  it.each(drifts)(
    "raw %s drift remains denied after restoration, including normalized-equivalent values",
    async (key, changed) => {
      const original = process.env[key];
      let first: unknown;
      m.start.mockImplementation(async (actor, _revision, options) => {
        await options.authorize(actor);
        vi.stubEnv(key, changed);
        try {
          await options.authorize(actor);
        } catch (error) {
          first = error;
        }
        vi.stubEnv(key, original);
        await expect(options.authorize(actor)).rejects.toBe(first);
        return dto({ enabled: true, revision: 1, actorId: actor });
      });
      safeDenial(await call("startRegularUpdates").catch(error => error));
      expect(first).toBeDefined();
      expect(process.env[key]).toBe(original);
    }
  );
  it("configuration drift inside the awaited fresh authority read is checked before controller returns", async () => {
    m.pause.mockImplementation(async (actor, _revision, options) => {
      m.freshRead.mockImplementationOnce(async () => {
        vi.stubEnv(
          "HQ_PORTAL_SYNC_TOKEN",
          "offline-changed-token-" + "z".repeat(40)
        );
        return [{ ...fresh }];
      });
      await options.authorize(actor);
      return dto();
    });
    safeDenial(await call("pauseRegularUpdates").catch(error => error));
  });
  it("a swallowed fresh revocation cannot recover the request after authority restoration", async () => {
    let first: unknown;
    m.pause.mockImplementation(async (actor, _revision, options) => {
      m.rows = [{ ...fresh, portalStatus: "suspended" }];
      try {
        await options.authorize(actor);
      } catch (error) {
        first = error;
      }
      m.rows = [{ ...fresh }];
      await expect(options.authorize(actor)).rejects.toBe(first);
      return dto();
    });
    safeDenial(
      await call("pauseRegularUpdates").catch(error => error),
      "FORBIDDEN"
    );
  });
  it.each([undefined, null])(
    "a swallowed reporting-authority rejection with %s stays latched",
    async thrown => {
      let firstThrew = false,
        secondThrew = false;
      m.pause.mockImplementation(async (actor, _revision, options) => {
        m.poolActor.mockRejectedValueOnce(thrown);
        try {
          await options.authorize(actor);
        } catch (error) {
          firstThrew = true;
          expect(error).toBe(thrown);
        }
        try {
          await options.authorize(actor);
        } catch (error) {
          secondThrew = true;
          expect(error).toBe(thrown);
        }
        return dto();
      });
      safeDenial(await call("pauseRegularUpdates").catch(error => error));
      expect(firstThrew).toBe(true);
      expect(secondThrew).toBe(true);
    }
  );
  it("the controller's server-only authorizer cannot borrow another active Super Admin", async () => {
    m.start.mockImplementation(async (_actor, _revision, options) => {
      await options.authorize(48);
      return dto();
    });
    safeDenial(await call("startRegularUpdates").catch(error => error));
    expect(m.poolActor.mock.calls.every(([, actor]) => actor === 47)).toBe(
      true
    );
  });
});

describe("strict regular-update RPC schemas and server-owned wiring", () => {
  it("status is a void query; mutations accept only optional positive integer expectedRevision", async () => {
    const procedures = managementHqRouter._def.procedures;
    expect(procedures.regularUpdatesStatus._def.type).toBe("query");
    expect(procedures.startRegularUpdates._def.type).toBe("mutation");
    expect(procedures.pauseRegularUpdates._def.type).toBe("mutation");
    for (const input of [{}, null, { actorId: 48 }, { expectedRevision: 1 }])
      await expect(call("regularUpdatesStatus", input)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    for (const name of [
      "startRegularUpdates",
      "pauseRegularUpdates",
    ] as const) {
      for (const extra of [
        { actorId: 48 },
        { userId: 48 },
        { enabled: true },
        { cursor: "private-source-cursor" },
        { rawJson: "{}" },
        { sourceUrl: "https://evil.test", apiKey: "secret" },
        { pool: {} },
        { config: {} },
        { authorize: "injected" },
        { run: true },
      ])
        await expect(call(name, extra)).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
      for (const expectedRevision of [
        0,
        -1,
        1.5,
        "1",
        null,
        NaN,
        Infinity,
        2147483647,
        Number.MAX_SAFE_INTEGER + 1,
      ])
        await expect(call(name, { expectedRevision })).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
      for (const input of [null, [], "1"])
        await expect(call(name, input)).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
    }
    assertNoWork();
  });
  it("status/start/pause delegate safely with isolated pool, captured config, actor 47 and revision", async () => {
    for (const name of endpoints) {
      const result = await call(
        name,
        name === "regularUpdatesStatus" ? undefined : { expectedRevision: 7 }
      );
      safeDto(result);
    }
    expect(m.status).toHaveBeenCalledOnce();
    expect(m.start).toHaveBeenCalledWith(47, 7, expect.any(Object));
    expect(m.pause).toHaveBeenCalledWith(47, 7, expect.any(Object));
    expect(m.controllerFactory).toHaveBeenCalledTimes(3);
    expect(m.stop).toHaveBeenCalledTimes(3);
    for (const [options] of m.controllerFactory.mock.calls) {
      expect(Object.keys(options).sort()).toEqual([
        "authorize",
        "config",
        "pool",
      ]);
      expect(options.pool).toBe(m.pool);
      expect(options.config.status()).toEqual(createHqLiveConfig().status());
      expect(options.authorize).toBeTypeOf("function");
    }
    expect(m.controllerFactory.mock.calls[0][0].authorize).not.toBe(
      m.controllerFactory.mock.calls[1][0].authorize
    );
    expect(m.freshRead.mock.invocationCallOrder[0]).toBeLessThan(
      m.poolFactory.mock.invocationCallOrder[0]
    );
    expect(m.poolActor.mock.calls.every(([, actor]) => actor === 47)).toBe(
      true
    );
  });
  it("omitted revisions and inclusive integer revision boundaries reach only server-owned actors", async () => {
    for (const name of [
      "startRegularUpdates",
      "pauseRegularUpdates",
    ] as const) {
      for (const expectedRevision of [undefined, 1, 2147483646]) {
        await call(
          name,
          expectedRevision === undefined ? {} : { expectedRevision }
        );
        expect(workMock(name)).toHaveBeenLastCalledWith(
          47,
          expectedRevision,
          expect.any(Object)
        );
      }
    }
  });
  it("fixed controller failure codes map without exposing SQL/provider messages or caller TRPCErrors", async () => {
    for (const name of endpoints) {
      for (const error of [
        new Error(PRIVATE_ERROR),
        new TRPCError({ code: "CONFLICT", message: PRIVATE_ERROR }),
        Object.assign(new Error(PRIVATE_ERROR), { code: "REVISION_CONFLICT" }),
        Object.assign(new Error(PRIVATE_ERROR), { code: "CONFIG_INVALID" }),
      ]) {
        workMock(name).mockRejectedValueOnce(error);
        safeDenial(await call(name).catch(value => value));
      }
    }
    const fixed = [
      [
        "REVISION_CONFLICT",
        "CONFLICT",
        "Regular-update settings changed. Refresh their status before trying again.",
      ],
      [
        "CONFIG_INVALID",
        "PRECONDITION_FAILED",
        "Regular updates are not configured. Check the reporting worker settings before starting them.",
      ],
      [
        "CONFIG_INCOMPLETE",
        "PRECONDITION_FAILED",
        "Regular updates are not configured. Check the reporting worker settings before starting them.",
      ],
      [
        "STAGED_MODE_MISMATCH",
        "PRECONDITION_FAILED",
        "The first import is still active. Finish or pause it before starting regular updates.",
      ],
    ] as const;
    for (const name of endpoints) {
      for (const [code, rpcCode, message] of fixed) {
        const privateError = new HqLiveError(code);
        privateError.message = PRIVATE_ERROR;
        workMock(name).mockRejectedValueOnce(privateError);
        const result = await call(name).catch(error => error);
        safeDenial(result, rpcCode);
        expect(result.message).toBe(message);
      }
      for (const code of [
        "INVALID_PERSISTED_STATE",
        "STORE_UNAVAILABLE",
      ] as const) {
        workMock(name).mockRejectedValueOnce(new HqLiveError(code));
        safeDenial(await call(name).catch(error => error));
      }
    }
  });
});

describe("actual regular controller behind actual router, compact SQL only", () => {
  it("happy status/start/pause persist compact intent only, never source/invoke/config writes", async () => {
    m.realController = true;
    const f = intentPool();
    const envBefore = Object.fromEntries(
      HQ_REGULAR_REQUIRED_SETTINGS.map(key => [key, process.env[key]])
    );
    safeDto(await call("regularUpdatesStatus"));
    expect(f.rows.size).toBe(0);
    const started = await call("startRegularUpdates", {});
    expect(started).toMatchObject({ enabled: true, revision: 1, actorId: 47 });
    safeDto(started);
    expect(f.intent()).toMatchObject({
      actorId: 47,
      status: "enabled",
      version: 1,
      lastOutcome: null,
    });
    expect(await call("regularUpdatesStatus")).toEqual(started);
    expect(await call("startRegularUpdates", { expectedRevision: 1 })).toEqual(
      started
    );
    const paused = await call("pauseRegularUpdates", { expectedRevision: 1 });
    expect(paused).toMatchObject({ enabled: false, revision: 2, actorId: 47 });
    safeDto(paused);
    expect(await call("pauseRegularUpdates", { expectedRevision: 2 })).toEqual(
      paused
    );
    expect(Array.from(f.rows.keys())).toEqual([REGULAR]);
    expect(m.commit).toHaveBeenCalledTimes(4);
    expect(m.release).toHaveBeenCalledTimes(4);
    expect(m.rollback).not.toHaveBeenCalled();
    expect(
      Object.fromEntries(
        HQ_REGULAR_REQUIRED_SETTINGS.map(key => [key, process.env[key]])
      )
    ).toEqual(envBefore);
  });
  it("flag/sync OFF still reports saved bounded metadata and permits Pause, but refuses Start", async () => {
    m.realController = true;
    const f = intentPool();
    f.seed();
    vi.stubEnv("HQ_REGULAR_BACKGROUND_SYNC_ENABLED", "false");
    vi.stubEnv("HQ_LIVE_SYNC_ENABLED", "false");
    vi.stubEnv("HQ_LIVE_READ_ENABLED", "false");
    vi.stubEnv("HQ_ORBIT_REPORTING_BASE_URL", undefined);
    vi.stubEnv("HQ_ORBIT_REPORTING_API_KEY", undefined);
    vi.stubEnv("HQ_PORTAL_SYNC_TOKEN", undefined);
    const before = structuredClone(Array.from(f.rows));
    const status = await call("regularUpdatesStatus");
    expect(status).toMatchObject({
      enabledByConfiguration: false,
      configured: false,
      enabled: true,
      revision: 1,
      actorId: 47,
      lastOutcome: "progress",
    });
    safeDto(status);
    expect(m.sql).toHaveBeenCalledOnce();
    expect(m.acquire).not.toHaveBeenCalled();
    safeDenial(await call("startRegularUpdates").catch(error => error));
    expect(Array.from(f.rows)).toEqual(before);
    expect(m.acquire).not.toHaveBeenCalled();
    const paused = await call("pauseRegularUpdates", { expectedRevision: 1 });
    expect(paused).toMatchObject({
      configured: false,
      enabled: false,
      revision: 2,
      actorId: 47,
    });
    safeDto(paused);
    expect(process.env.HQ_REGULAR_BACKGROUND_SYNC_ENABLED).toBe("false");
    expect(process.env.HQ_LIVE_SYNC_ENABLED).toBe("false");
  });
  it("regular OFF or sync OFF independently refuses Start without transaction or source", async () => {
    m.realController = true;
    const f = intentPool();
    for (const key of [
      "HQ_REGULAR_BACKGROUND_SYNC_ENABLED",
      "HQ_LIVE_SYNC_ENABLED",
    ] as const) {
      vi.stubEnv(key, "false");
      safeDenial(await call("startRegularUpdates").catch(error => error));
      vi.stubEnv(key, "true");
    }
    expect(m.acquire).not.toHaveBeenCalled();
    expect(m.sql).not.toHaveBeenCalled();
    expect(f.rows.size).toBe(0);
  });
  it("actual revision conflicts and queued/running initial modes are fixed safe failures without writes", async () => {
    m.realController = true;
    const f = intentPool();
    f.seed();
    const before = structuredClone(f.rows.get(REGULAR));
    for (const name of ["startRegularUpdates", "pauseRegularUpdates"] as const)
      safeDenial(
        await call(name, { expectedRevision: 99 }).catch(error => error),
        "CONFLICT"
      );
    for (const status of ["queued", "running"]) {
      f.rows.set(INITIAL, {
        datasetId: INITIAL,
        mode: "live",
        ownerUserId: 0,
        stateVersion: 1,
        state: JSON.stringify({ status }),
      });
      safeDenial(await call("startRegularUpdates").catch(error => error));
      expect(f.rows.get(REGULAR)).toEqual(before);
    }
    expect(m.commit).not.toHaveBeenCalled();
    expect(m.rollback).toHaveBeenCalledTimes(2);
  });
  it("malformed persisted state and SQL failures cannot leak raw compact intent or private error text", async () => {
    m.realController = true;
    const f = intentPool();
    f.seed();
    f.rows.get(REGULAR).state = JSON.stringify({
      raw: PRIVATE_ERROR,
      sourceBinding: "private",
    });
    safeDenial(await call("regularUpdatesStatus").catch(error => error));
    m.sql.mockRejectedValue(new Error(PRIVATE_ERROR));
    safeDenial(await call("regularUpdatesStatus").catch(error => error));
    safeDenial(await call("startRegularUpdates").catch(error => error));
    safeDenial(await call("pauseRegularUpdates").catch(error => error));
    expect(m.commit).not.toHaveBeenCalled();
  });
});
