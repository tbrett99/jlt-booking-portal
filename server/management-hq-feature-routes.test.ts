import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

// Runner has all DB variables unset. This marker is installed only after all
// native/application connection factories have been mocked; it is never a DSN.
const DATABASE_MARKER = "offline-feature-route-reporting-db";
const SOURCE_BASE = "https://orbit.thejltgroup.co.uk/api/management-hq";
const PRIVATE_ERROR =
  "SELECT private_payload customer@example.test secret-provider-key https://provider.test/?token=private";
const SAFE_MESSAGE =
  "Management HQ data or access could not be verified. Values are unavailable, not zero. No partial totals have been returned.";
const m = vi.hoisted(() => ({
  rows: [] as any[],
  actors: [] as any[],
  db: null as any,
  authorityDb: null as any,
  pool: null as any,
  state: null as any,
  root: null as any,
  snapshot: null as any,
  strongAvailable: true,
  dashboardAvailable: true,
  getDb: vi.fn(),
  freshRead: vi.fn(),
  select: vi.fn(),
  lookup: vi.fn(),
  rawPool: vi.fn(),
  nativePool: vi.fn(),
  nativeConnection: vi.fn(),
  network: vi.fn(),
  assertStartup: vi.fn(),
  poolFactory: vi.fn(),
  poolActor: vi.fn(),
  drizzle: vi.fn(),
  liveFactory: vi.fn(),
  liveStore: vi.fn(),
  strong: vi.fn(),
  dashboard: vi.fn(),
  weak: vi.fn(),
  invoke: vi.fn(),
  sql: vi.fn(),
  acquire: vi.fn(),
  mutation: vi.fn(),
  sample: vi.fn(),
  sampleDirectory: vi.fn(),
  worker: vi.fn(),
  regular: vi.fn(),
  directory: vi.fn(),
  memoize: vi.fn(),
  mergeResolver: vi.fn(),
  merge: vi.fn(),
  anchor: vi.fn(),
  comparisons: vi.fn(),
  historyFactory: vi.fn(),
  targets: vi.fn(),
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
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: m.drizzle }));
vi.mock("./management-hq-store", async () => ({
  ...(await vi.importActual<any>("./management-hq-store")),
  createHqSampleStore: m.sample,
}));
vi.mock("./management-hq-implemented-fixtures", async () => ({
  ...(await vi.importActual<any>("./management-hq-implemented-fixtures")),
  createHqImplementedSampleDirectory: m.sampleDirectory,
}));
vi.mock("./management-hq-background-pool", () => ({
  assertHqBackgroundDatabaseBinding: m.assertStartup,
  getHqBackgroundPool: m.poolFactory,
  requireHqBackgroundActor: m.poolActor,
}));
vi.mock("./management-hq-background", () => ({
  createHqBackgroundCoordinator: m.worker,
}));
vi.mock("./management-hq-regular-updates", () => ({
  createHqRegularUpdatesController: m.regular,
}));
vi.mock("./management-hq-live-service", async () => ({
  ...(await vi.importActual<any>("./management-hq-live-service")),
  createHqLiveService: m.liveFactory,
}));
vi.mock("./management-hq-live-store", async () => ({
  ...(await vi.importActual<any>("./management-hq-live-store")),
  createHqLiveStore: m.liveStore,
}));
vi.mock("./management-hq-comparisons", async () => {
  const actual = await vi.importActual<any>("./management-hq-comparisons");
  return {
    ...actual,
    readHqComparisons: m.comparisons.mockImplementation(
      actual.readHqComparisons
    ),
  };
});
vi.mock("./management-hq-history-store", async () => {
  const actual = await vi.importActual<any>("./management-hq-history-store");
  return {
    ...actual,
    createHqHistoryStore: m.historyFactory.mockImplementation(
      actual.createHqHistoryStore
    ),
  };
});
vi.mock("./management-hq-targets-store", () => ({
  createHqTargetsStore: m.targets,
}));
vi.mock("./management-hq-identity", async () => {
  const actual = await vi.importActual<any>("./management-hq-identity");
  return {
    ...actual,
    createPortalHqImplementedDirectory: m.directory.mockImplementation(
      actual.createPortalHqImplementedDirectory
    ),
  };
});
vi.mock("./management-hq-live-report", async () => {
  const actual = await vi.importActual<any>("./management-hq-live-report");
  return {
    ...actual,
    memoizeHqReportDirectory: m.memoize.mockImplementation(
      actual.memoizeHqReportDirectory
    ),
  };
});
vi.mock("./management-hq-agent-growth-identity", async () => {
  const actual = await vi.importActual<any>(
    "./management-hq-agent-growth-identity"
  );
  return {
    ...actual,
    createHqGrowthMergeResolver: m.mergeResolver.mockImplementation(
      actual.createHqGrowthMergeResolver
    ),
  };
});
vi.mock("./management-hq-business-overview-store", async () => {
  const actual = await vi.importActual<any>(
    "./management-hq-business-overview-store"
  );
  return {
    ...actual,
    readHqOverviewPublicationAnchor: m.anchor.mockImplementation(
      actual.readHqOverviewPublicationAnchor
    ),
  };
});
vi.mock("./agent-merge-identity", () => ({ getAgentMergeTarget: m.merge }));

// Real: protected procedure, fresh authority, all schemas, publication fence and
// bounded final anchor reader, comparison reducer/directory, history CAS/store.
import { managementHqRouter } from "./management-hq-router";
import { createHqLiveConfig } from "./management-hq-live-config";
import {
  HqLiveError,
  HQ_LIVE_SYNC_DATASET_ID,
} from "./management-hq-live-store";
import { encodeHqLiveV2Sync } from "./management-hq-storage-v2";
import { hqOverviewHash } from "./management-hq-business-overview-store";
import { canonicalHqJson } from "./management-hq-engine";
import { validateHqWireEntity } from "./management-hq-wire-contract";
import {
  HqHistoryError,
  HQ_HISTORY_DEFINITIONS,
  emptyHqHistoricalBaseline,
  editableHqHistoryMonths,
} from "../shared/management-hq-history";
import examples from "./fixtures/management-hq-implemented-http-examples.json";

const fresh = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
const endpoints = [
  "comparisons",
  "historicalBaseline",
  "saveHistoricalBaseline",
  "historicalBaselineHistory",
] as const;
type Endpoint = (typeof endpoints)[number];
function draft(expectedRevision: number | null = null) {
  const months = editableHqHistoryMonths(emptyHqHistoricalBaseline().months);
  months[0].grossSales = {
    ...months[0].grossSales,
    value: "100.00",
    status: "user_confirmed",
    coverage: "full_month",
    sourceReference: "Offline legacy source January",
    definitionVersion: HQ_HISTORY_DEFINITIONS.grossSales,
  };
  months[0].bookingCount = {
    ...months[0].bookingCount,
    value: 0,
    status: "user_confirmed",
    coverage: "full_month",
    sourceReference: "Offline legacy source January",
    definitionVersion: HQ_HISTORY_DEFINITIONS.bookingCount,
  };
  months[0].grossProfit = {
    ...months[0].grossProfit,
    value: "-1.25",
    status: "user_confirmed",
    coverage: "full_month",
    sourceReference: "Offline legacy source January",
    definitionVersion: HQ_HISTORY_DEFINITIONS.grossProfit,
  };
  return {
    year: 2026 as const,
    expectedRevision,
    months,
    reason: "Reviewed offline source",
  };
}
const inputFor = (name: Endpoint): any =>
  name === "saveHistoricalBaseline"
    ? draft()
    : name === "comparisons"
      ? { year: 2026, month: 1 }
      : { year: 2026 };
const call = (
  name: Endpoint,
  input: any = inputFor(name),
  user: any = { ...fresh }
): Promise<any> =>
  (
    managementHqRouter.createCaller({ user, req: {}, res: {} } as any)[
      name
    ] as any
  )(input);
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function safeDenial(error: any, code = "PRECONDITION_FAILED") {
  expect(error).toMatchObject({ code });
  expect(error.message).not.toMatch(
    /SELECT|private_payload|customer@|secret-provider|provider\.test|token=private|offline-feature-route/
  );
}
function noWork() {
  for (const mock of [
    m.poolFactory,
    m.liveFactory,
    m.strong,
    m.comparisons,
    m.historyFactory,
    m.sql,
    m.acquire,
  ])
    expect(mock).not.toHaveBeenCalled();
}
const encode = (state = m.state, version = 1) =>
  encodeHqLiveV2Sync(
    { version, published: state, stage: null },
    createHqLiveConfig().sourceFingerprint()!
  ).manifest;
function savedRow() {
  const state = JSON.stringify(m.root);
  return {
    datasetId: HQ_LIVE_SYNC_DATASET_ID,
    mode: "live",
    ownerUserId: 0,
    stateVersion: m.root.syncVersion,
    state,
    bytes: Buffer.byteLength(state),
  };
}
function installPublication() {
  const body = structuredClone(examples.beforeAmendment.body);
  const item = body.items[0];
  const booking = validateHqWireEntity({
    entityType: "booking",
    entityId: item.entityId,
    revision: item.revision,
    payload: item.payload,
  } as any);
  const business = validateHqWireEntity({
    entityType: "business",
    entityId: 90052,
    revision: 1,
    payload: {
      orbitTenantId: 90052,
      isActive: true,
      account: {
        businessName: "Offline synthetic source business",
        accountType: "real",
      },
      identity: item.payload.identity,
      configuredCardFeeRates: {},
      membershipHistoryAvailable: false,
      portalMembershipJoinDate: null,
    },
  } as any);
  m.state = {
    wireVersion: "1.0.0",
    version: 1,
    scope: body.scope,
    resumeCursor: body.resumeCursor,
    entities: Object.fromEntries(
      [booking, business].map(entity => [
        `${entity.entityType}:${entity.entityId}`,
        {
          entity,
          canonicalPayload: canonicalHqJson(entity),
          absent: false,
        },
      ])
    ),
    seqProofs: {},
    metadata: {
      generationId: body.generationId,
      projectionVersion: body.projectionVersion,
      scope: body.scope,
      sourceObservationWindow: body.sourceObservationWindow,
      publishedAt: body.publishedAt,
      expiresAt: body.expiresAt,
      changeUpper: body.changeUpper,
      sourceAgeSeconds: body.sourceAgeSeconds,
      freshnessTargetSeconds: body.freshnessTargetSeconds,
      stale: body.stale,
      consistency: body.consistency,
      counts: { bookingCount: 1, businessCount: 1 },
    },
  };
  m.root = encode();
  m.snapshot = {
    state: m.state,
    syncVersion: m.root.syncVersion,
    manifestHash: hqOverviewHash(m.root),
    publishedSkeletonHash: hqOverviewHash(m.root.sync.published),
    publishedGroupsHash: hqOverviewHash(
      m.root.groups.filter((g: any) => g.part === "published")
    ),
  };
}

/** Transactional in-memory SQL double: no native driver, app DB or provider IO. */
function historySql() {
  let rows = new Map<string, any>(),
    tail = Promise.resolve();
  const log: { sql: string; params: any[] }[] = [];
  let hook: ((sql: string, params: any[]) => void | Promise<void>) | undefined;
  let failure: ((sql: string, params: any[]) => unknown) | undefined;
  let nowUtc = "2026-12-01T12:00:00.123Z";
  m.acquire.mockImplementation(async () => {
    log.push({ sql: "CONNECT", params: [] });
    await hook?.("CONNECT", []);
    let tx: Map<string, any> | undefined, unlock: (() => void) | undefined;
    return {
      async beginTransaction() {
        const previous = tail;
        tail = new Promise<void>(yes => {
          unlock = yes;
        });
        await previous;
        tx = structuredClone(rows);
        log.push({ sql: "BEGIN", params: [] });
        await hook?.("BEGIN", []);
      },
      async execute(sql: string, params: any[] = []) {
        log.push({ sql, params });
        const err = failure?.(sql, params);
        if (err) throw err;
        const data = tx ?? rows;
        const packet = (row: any) => ({
          ...row,
          stateBytes: Buffer.byteLength(row.state),
        });
        let result: any;
        if (sql.startsWith("SELECT CONCAT")) result = [{ nowUtc }];
        else if (sql.startsWith("SELECT") && sql.includes("datasetId >=")) {
          const [lo, hi, limit, offset] = params;
          result = [...data.values()]
            .filter(r => r.datasetId >= lo && r.datasetId < hi)
            .sort((a, b) => b.datasetId.localeCompare(a.datasetId))
            .slice(Number(offset), Number(offset) + Number(limit))
            .map(packet);
        } else if (
          sql.startsWith("SELECT") &&
          sql.includes("WHERE datasetId = ?")
        ) {
          const row = data.get(params[0]);
          result = row ? [packet(row)] : [];
        } else if (sql.startsWith("INSERT")) {
          const [datasetId, mode, ownerUserId, stateVersion, state, time] =
            params;
          if (data.has(datasetId)) throw { code: "ER_DUP_ENTRY", errno: 1062 };
          data.set(datasetId, {
            datasetId,
            mode,
            ownerUserId,
            stateVersion,
            state,
            updatedAtMs: Number(time) * 1000,
          });
          result = { affectedRows: 1 };
        } else if (sql.startsWith("UPDATE")) {
          const [stateVersion, state, time, id, mode, owner, old] = params,
            row = data.get(id);
          if (
            !row ||
            row.stateVersion !== old ||
            row.mode !== mode ||
            row.ownerUserId !== owner
          )
            result = { affectedRows: 0 };
          else {
            data.set(id, {
              ...row,
              stateVersion,
              state,
              updatedAtMs: Number(time) * 1000,
            });
            result = { affectedRows: 1 };
          }
        } else throw new Error("Unexpected offline SQL");
        await hook?.(sql, params);
        return [result, []];
      },
      async commit() {
        if (!tx) throw new Error("No transaction");
        rows = tx;
        tx = undefined;
        unlock?.();
        unlock = undefined;
        log.push({ sql: "COMMIT", params: [] });
        await hook?.("COMMIT", []);
      },
      async rollback() {
        tx = undefined;
        unlock?.();
        unlock = undefined;
        log.push({ sql: "ROLLBACK", params: [] });
        await hook?.("ROLLBACK", []);
      },
      release() {
        log.push({ sql: "RELEASE", params: [] });
      },
    };
  });
  return {
    log,
    get rows() {
      return rows;
    },
    setHook(value: typeof hook) {
      hook = value;
    },
    setFailure(value: typeof failure) {
      failure = value;
    },
    setNow(value: string) {
      nowUtc = value;
    },
  };
}
let history: ReturnType<typeof historySql>;
beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "test");
  for (const [key, value] of Object.entries({
    DATABASE_URL: DATABASE_MARKER,
    DRIZZLE_DATABASE_URL: undefined,
    MYSQL_URL: undefined,
    DB_HOST: undefined,
    HQ_SAMPLE_PILOT_DISABLED: "1",
    HQ_LIVE_SYNC_ENABLED: "true",
    HQ_LIVE_READ_ENABLED: "true",
    HQ_ORBIT_REPORTING_BASE_URL: SOURCE_BASE,
    HQ_ORBIT_REPORTING_API_KEY: "offline-only-orbit-key-" + "a".repeat(40),
    HQ_PORTAL_SYNC_TOKEN: "offline-only-portal-token-" + "b".repeat(40),
    HQ_LIVE_INTERVAL_SECONDS: undefined,
    HQ_LIVE_FRESHNESS_SECONDS: undefined,
    HQ_INITIAL_BACKGROUND_ENABLED: "false",
    HQ_REGULAR_BACKGROUND_SYNC_ENABLED: "false",
  }))
    vi.stubEnv(key, value);
  m.rows = [{ ...fresh }];
  m.actors = [{ ...fresh }];
  m.strongAvailable = true;
  m.dashboardAvailable = true;
  m.freshRead
    .mockReset()
    .mockImplementation(async () => m.rows.map(r => ({ ...r })));
  m.authorityDb = {
    select: vi.fn(() => {
      const q: any = {
        from: () => q,
        where: () => q,
        limit: (n: number) => {
          expect(n).toBe(2);
          return m.freshRead();
        },
      };
      return q;
    }),
  };
  m.lookup.mockReset().mockResolvedValue([]);
  m.select.mockReset().mockImplementation(() => {
    const q: any = {
      from: () => q,
      where: () => q,
      leftJoin: () => q,
      limit: m.lookup,
    };
    return q;
  });
  m.db = {
    select: m.select,
    insert: m.mutation,
    update: m.mutation,
    delete: m.mutation,
  };
  m.getDb.mockReset().mockResolvedValue(m.authorityDb);
  for (const mock of [
    m.rawPool,
    m.nativePool,
    m.nativeConnection,
    m.network,
    m.mutation,
    m.sample,
    m.sampleDirectory,
    m.weak,
    m.invoke,
    m.worker,
    m.regular,
    m.targets,
  ])
    mock.mockReset().mockImplementation(() => {
      throw new Error("Forbidden native/provider/write/bootstrap path");
    });
  vi.stubGlobal("fetch", m.network);
  m.pool = { execute: m.sql, getConnection: m.acquire };
  m.assertStartup.mockReset().mockImplementation(() => {
    if (process.env.DATABASE_URL !== DATABASE_MARKER)
      throw new HqLiveError("STORE_UNAVAILABLE");
  });
  m.poolFactory.mockReset().mockImplementation(() => {
    m.assertStartup();
    return m.pool;
  });
  m.poolActor.mockReset().mockImplementation(async (pool, id) => {
    expect(pool).toBe(m.pool);
    if (
      m.actors.length !== 1 ||
      m.actors[0].id !== id ||
      m.actors[0].role !== "super_admin" ||
      m.actors[0].isActive !== true ||
      m.actors[0].portalStatus !== "active"
    )
      throw new HqLiveError("AUTH_DENIED");
  });
  m.drizzle.mockReset().mockImplementation(pool => {
    expect(pool).toBe(m.pool);
    return m.db;
  });
  m.liveStore.mockReset().mockReturnValue({ savedOnly: true });
  m.liveFactory.mockReset().mockImplementation(() => ({
    readPublished: m.weak,
    getStatus: m.weak,
    invoke: m.invoke,
    ...(m.strongAvailable ? { readOverviewPublication: m.strong } : {}),
    ...(m.dashboardAvailable ? { getDashboardStatus: m.dashboard } : {}),
  }));
  installPublication();
  m.strong.mockReset().mockImplementation(async () => m.snapshot);
  m.sql.mockReset().mockImplementation(async () => [[savedRow()], []]);
  m.dashboard.mockReset().mockResolvedValue({
    hasPublished: true,
    health: "ready",
    stageStatus: "idle",
    progress: null,
    // Deliberately disagree with saved publication: warning header certifies none of these.
    stateVersion: 999,
    generationId: 999,
    isStale: false,
    sourceAgeSeconds: 0,
    lastPublishedAt: "2099-01-01T00:00:00.000Z",
    freshnessTargetSeconds: 999999,
  });
  m.comparisons
    .mockReset()
    .mockImplementation(
      (await vi.importActual<any>("./management-hq-comparisons"))
        .readHqComparisons
    );
  m.historyFactory
    .mockReset()
    .mockImplementation(
      (await vi.importActual<any>("./management-hq-history-store"))
        .createHqHistoryStore
    );
  m.merge.mockReset().mockResolvedValue(null);
  m.acquire.mockReset();
  history = historySql();
});
afterEach(() => {
  for (const mock of [
    m.rawPool,
    m.nativePool,
    m.nativeConnection,
    m.network,
    m.mutation,
    m.sample,
    m.sampleDirectory,
    m.weak,
    m.invoke,
    m.worker,
    m.regular,
    m.targets,
  ])
    expect(mock).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("new actual HQ routes: fresh authority and isolation", () => {
  it.each(endpoints)("%s denies anonymous before DB/pool/work", async name => {
    await expect(call(name, inputFor(name), null)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(m.getDb).not.toHaveBeenCalled();
    noWork();
  });
  it.each(["admin", "staff", "business_staff", "agent"])(
    "%s cannot borrow fresh admin authority",
    async role => {
      for (const name of endpoints)
        await expect(
          call(name, inputFor(name), { ...fresh, role })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(m.freshRead).not.toHaveBeenCalled();
      noWork();
    }
  );
  it.each([
    ["inactive", [{ ...fresh, isActive: false }]],
    ["revoked", [{ ...fresh, portalStatus: "suspended" }]],
    ["downgraded", [{ ...fresh, role: "admin" }]],
    ["deleted", []],
    ["different actor", [{ ...fresh, id: 48 }]],
    ["ambiguous", [fresh, fresh]],
  ])("%s fresh authority denies all new routes", async (_label, rows) => {
    m.rows = rows as any[];
    for (const name of endpoints)
      await expect(call(name)).rejects.toMatchObject({ code: "FORBIDDEN" });
    noWork();
  });
  it.each([0, -1, 47.5, Number.MAX_SAFE_INTEGER + 1])(
    "invalid actor %s never selects or opens pool",
    async id => {
      for (const name of endpoints)
        await expect(
          call(name, inputFor(name), { ...fresh, id })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(m.freshRead).not.toHaveBeenCalled();
      noWork();
    }
  );
  it("absent authority DB fails closed before reporting", async () => {
    m.getDb.mockResolvedValue(null);
    for (const name of endpoints)
      await expect(call(name)).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
        message: "Management HQ access could not be verified.",
      });
    noWork();
  });
  it("authority SQL failure is sanitized", async () => {
    m.freshRead.mockRejectedValue(new Error(PRIVATE_ERROR));
    for (const name of endpoints) safeDenial(await call(name).catch(e => e));
    noWork();
  });
  it("unset DATABASE_URL denies before reporting-pool creation", async () => {
    vi.stubEnv("DATABASE_URL", undefined);
    for (const name of endpoints) safeDenial(await call(name).catch(e => e));
    noWork();
  });
  it("startup DB binding denial creates neither pool nor helper", async () => {
    m.assertStartup.mockImplementation(() => {
      throw new Error(PRIVATE_ERROR);
    });
    for (const name of endpoints) safeDenial(await call(name).catch(e => e));
    noWork();
  });
  it("reporting-pool actor must be the same current actor", async () => {
    m.actors = [{ ...fresh, id: 48 }];
    for (const name of endpoints) safeDenial(await call(name).catch(e => e));
    expect(m.poolActor).toHaveBeenCalledWith(m.pool, 47);
    expect(m.liveFactory).not.toHaveBeenCalled();
    expect(m.historyFactory).not.toHaveBeenCalled();
  });
  it.each(endpoints)(
    "%s does not switch ctx actor during a held read",
    async name => {
      const actor = { ...fresh },
        started = deferred<void>(),
        held = deferred<void>();
      if (name === "comparisons")
        m.strong.mockImplementation(async () => {
          started.resolve();
          await held.promise;
          return m.snapshot;
        });
      else
        history.setHook(async sql => {
          if (sql === "CONNECT") {
            started.resolve();
            await held.promise;
          }
        });
      const result = call(name, inputFor(name), actor).catch(e => e);
      await started.promise;
      actor.id = 48;
      held.resolve();
      safeDenial(await result, "FORBIDDEN");
      expect(history.rows.size).toBe(0);
    }
  );
  it.each(endpoints)(
    "%s withholds success after final reporting-actor loss",
    async name => {
      if (name === "comparisons")
        m.sql.mockImplementation(async () => {
          m.actors = [];
          return [[savedRow()], []];
        });
      else
        history.setHook(sql => {
          if (sql === "COMMIT") m.actors = [];
        });
      safeDenial(await call(name).catch(e => e));
      expect(m.poolActor.mock.calls.map(([, id]) => id)).toEqual([47, 47]);
    }
  );
});

describe("new actual HQ routes: strict schemas and settings latches", () => {
  it.each(endpoints)(
    "%s rejects all source/actor/namespace controls",
    async name => {
      for (const extra of [
        { actorId: 99 },
        { sourceUrl: "https://evil.test" },
        { apiKey: "private" },
        { cursor: "private" },
        { datasetId: "foreign" },
        { scope: "individual" },
        { state: {} },
      ])
        await expect(
          call(name, { ...inputFor(name), ...extra })
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      noWork();
    }
  );
  it("only comparisons accepts 2000..2100; manual routes accept fixed 2026", async () => {
    for (const year of [1999, 2101, 2026.5, "2026", null])
      await expect(call("comparisons", { year })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    for (const name of endpoints.filter(n => n !== "comparisons"))
      for (const year of [2000, 2025, 2027, 2100, "2026"])
        await expect(
          call(name, { ...inputFor(name), year })
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noWork();
  });
  it("rejects malformed comparison month and history pagination", async () => {
    for (const month of [0, 13, 1.5, "1", null])
      await expect(
        call("comparisons", { year: 2026, month })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const page of [0, -1, 100001, 1.5, "1", null])
      await expect(
        call("historicalBaselineHistory", { year: 2026, page })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noWork();
  });
  it("rejects client per-cell provenance and malformed history values before SQL", async () => {
    const invalid = [
      (x: any) => {
        x.months[0].grossSales.updatedBy = 99;
      },
      (x: any) => {
        x.months[0].grossSales.updatedAt = "2026-01-01T00:00:00.000Z";
      },
      (x: any) => {
        x.months[0].grossSales.changedRevision = 99;
      },
      (x: any) => {
        x.months[0].grossSales.value = 100;
      },
      (x: any) => {
        x.months[0].grossSales.value = "-1.00";
      },
      (x: any) => {
        x.months[0].bookingCount.value = 1.5;
      },
      (x: any) => {
        x.months[0].grossSales.sourceReference = "";
      },
      (x: any) => {
        x.reason = "";
      },
      (x: any) => {
        x.reason = "<private>";
      },
      (x: any) => {
        x.expectedRevision = 0;
      },
      (x: any) => {
        x.months.pop();
      },
    ];
    for (const change of invalid) {
      const x = draft();
      change(x);
      await expect(call("saveHistoricalBaseline", x)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    }
    noWork();
  });
  const drifts = [
    ["HQ_ORBIT_REPORTING_BASE_URL", SOURCE_BASE + "/rotated"],
    ["HQ_ORBIT_REPORTING_API_KEY", "offline-rotated-" + "x".repeat(40)],
    ["HQ_PORTAL_SYNC_TOKEN", "offline-rotated-" + "y".repeat(40)],
    ["HQ_LIVE_READ_ENABLED", "false"],
    ["HQ_LIVE_SYNC_ENABLED", "false"],
    ["HQ_LIVE_INTERVAL_SECONDS", "600"],
    ["HQ_LIVE_FRESHNESS_SECONDS", "1800"],
    ["HQ_INITIAL_BACKGROUND_ENABLED", "true"],
    ["HQ_REGULAR_BACKGROUND_SYNC_ENABLED", "true"],
    ["DATABASE_URL", DATABASE_MARKER + "-changed"],
  ] as const;
  it.each(drifts)(
    "comparisons latches observed %s drift after restoration",
    async (key, changed) => {
      const original = process.env[key];
      let first: unknown, second: unknown;
      m.comparisons.mockImplementation(async (_input, { guard }) => {
        vi.stubEnv(key, changed);
        try {
          await guard();
        } catch (e) {
          first = e;
        }
        vi.stubEnv(key, original);
        try {
          await guard();
        } catch (e) {
          second = e;
        }
        return { status: "available" };
      });
      safeDenial(await call("comparisons").catch(e => e));
      expect(first).toBeDefined();
      expect(second).toBe(first);
      expect(m.anchor).not.toHaveBeenCalled();
    }
  );
  it.each(endpoints.filter(n => n !== "comparisons"))(
    "%s holds fresh settings through real store awaits",
    async name => {
      history.setHook(sql => {
        if (sql === "BEGIN")
          vi.stubEnv("HQ_REGULAR_BACKGROUND_SYNC_ENABLED", "true");
      });
      safeDenial(await call(name).catch(e => e));
      expect(history.rows.size).toBe(0);
      expect(history.log.some(x => x.sql === "COMMIT")).toBe(false);
    }
  );
  it("latched revocation outranks an apparent history CAS conflict even after authority recovery", async () => {
    let first: unknown;
    m.historyFactory.mockImplementation((_pool, { guard }) => ({
      save: async () => {
        m.rows = [{ ...fresh, isActive: false }];
        try {
          await guard();
        } catch (e) {
          first = e;
        }
        m.rows = [{ ...fresh }];
        throw new HqHistoryError("REVISION_CONFLICT");
      },
    }));
    const error = await call("saveHistoricalBaseline").catch(e => e);
    safeDenial(error, "FORBIDDEN");
    expect(error).toBe(first);
  });
});

describe("actual comparisons: one verified publication and warning-only status", () => {
  it("uses real strict guarded directory, exact engine figures and a single final anchor, with no provider or writes", async () => {
    const before = structuredClone(m.state),
      root = structuredClone(m.root);
    const result = await call("comparisons");
    expect(result.status).toBe("available");
    expect(
      result.periods.find((p: any) => p.from === "2026-01-01").totals
    ).toMatchObject({
      bookingCount: 1,
      grossSales: { knownSum: "10000.00" },
    });
    expect(result.source).toMatchObject({
      publishedVersion: 1,
      generationId: 1,
      observedFrom: m.state.metadata.sourceObservationWindow.from,
      publishedAt: m.state.metadata.publishedAt,
      freshnessTargetSeconds: 900,
      stale: true,
      updateState: "idle",
    });
    expect(result.source.sourceAgeSeconds).toBeGreaterThan(900);
    expect(m.strong).toHaveBeenCalledOnce();
    expect(m.dashboard).toHaveBeenCalledOnce();
    expect(m.anchor).toHaveBeenCalledOnce();
    expect(m.sql).toHaveBeenCalledOnce();
    expect(m.acquire).not.toHaveBeenCalled();
    expect(m.historyFactory).not.toHaveBeenCalled();
    const deps = m.comparisons.mock.calls[0][1];
    expect(deps.state).toBe(m.state);
    expect(Object.keys(deps).sort()).toEqual([
      "directory",
      "guard",
      "source",
      "state",
    ]);
    expect(deps.source).toEqual({
      updateState: "idle",
      freshnessTargetSeconds: 900,
    });
    expect(m.drizzle).toHaveBeenCalledWith(m.pool);
    expect(m.directory).toHaveBeenCalledWith(
      m.db,
      m.mergeResolver.mock.results[0].value,
      deps.guard
    );
    expect(m.mergeResolver).toHaveBeenCalledWith(m.pool, deps.guard);
    expect(m.memoize).toHaveBeenCalledWith(
      m.directory.mock.results[0].value,
      deps.guard
    );
    expect(m.select).toHaveBeenCalled();
    await expect(deps.guard()).rejects.toThrow(
      "HQ_COMPARISONS_REQUEST_SETTLED"
    );
    const liveOptions = m.liveFactory.mock.calls[0][0];
    liveOptions.createStore(liveOptions.config);
    expect(m.liveStore).toHaveBeenCalledWith(m.pool, liveOptions.config, {
      cooperativeGuard: liveOptions.controlledCatchupGuard,
    });
    expect(m.state).toEqual(before);
    expect(m.root).toEqual(root);
    const [sql, params] = m.sql.mock.calls[0];
    expect(sql).toMatch(/^SELECT /);
    expect(sql).toContain("WHERE datasetId = ?");
    expect(sql).toContain("LIMIT 1");
    expect(sql).not.toMatch(
      /FOR UPDATE|INSERT|UPDATE |DELETE|CREATE|ALTER|DROP/
    );
    expect(params).toEqual([HQ_LIVE_SYNC_DATASET_ID]);
    expect(JSON.stringify(result)).not.toMatch(
      /canonicalPayload|resumeCursor|seqProofs|SYN-HQ|SYN-MEMBER|publishedSkeletonHash|sourceFingerprint|manifestHash/
    );
  });
  it.each([
    ["attention health", { health: "needs_attention" }, "attention"],
    ["backoff stage", { stageStatus: "backoff" }, "attention"],
    ["active stage", { stageStatus: "running" }, "updating"],
    ["progress header", { progress: { opaque: true } }, "updating"],
  ])(
    "%s is a warning, not a substitute financial source",
    async (_label, patch, updateState) => {
      const operational = await m.dashboard();
      m.dashboard.mockResolvedValue({ ...operational, ...patch });
      const result = await call("comparisons");
      expect(result.source).toMatchObject({
        updateState,
        publishedVersion: 1,
        generationId: 1,
        stale: true,
      });
      expect(
        result.periods.find((p: any) => p.from === "2026-01-01").totals
          .bookingCount
      ).toBe(1);
    }
  );
  it("request directory and guards are not reused on later requests", async () => {
    await call("comparisons");
    await call("comparisons");
    expect(m.comparisons.mock.calls[0][1].guard).not.toBe(
      m.comparisons.mock.calls[1][1].guard
    );
    expect(m.comparisons.mock.calls[0][1].directory).not.toBe(
      m.comparisons.mock.calls[1][1].directory
    );
  });
  it.each([
    { HQ_LIVE_READ_ENABLED: "false" },
    {
      HQ_LIVE_READ_ENABLED: "false",
      HQ_LIVE_SYNC_ENABLED: "false",
      HQ_SAMPLE_PILOT_DISABLED: "0",
    },
    { HQ_ORBIT_REPORTING_API_KEY: undefined },
  ])(
    "denies unavailable/unapproved live settings without sample or zeros: %s",
    async patch => {
      for (const [key, value] of Object.entries(patch)) vi.stubEnv(key, value);
      safeDenial(await call("comparisons").catch(e => e));
      expect(m.liveFactory).not.toHaveBeenCalled();
    }
  );
  it.each([
    "missing strong",
    "no publication",
    "missing dashboard",
    "no published header",
  ])("%s fails closed", async phase => {
    if (phase === "missing strong") m.strongAvailable = false;
    if (phase === "no publication") m.strong.mockResolvedValue(null);
    if (phase === "missing dashboard") m.dashboardAvailable = false;
    if (phase === "no published header")
      m.dashboard.mockResolvedValue({ hasPublished: false });
    safeDenial(await call("comparisons").catch(e => e));
    expect(m.comparisons).not.toHaveBeenCalled();
  });
  it("real final anchor accepts staging/sync drift without publication replacement", async () => {
    m.dashboard.mockImplementation(async () => {
      const changed = encodeHqLiveV2Sync(
        {
          version: 2,
          published: m.state,
          stage: {
            kind: "catchup",
            phase: "changes",
            basePublishedVersion: m.state.version,
            metadata: structuredClone(m.state.metadata),
            cursor: "offline-working-cursor",
            pendingResumeCursor: "offline-next-cursor",
            entities: structuredClone(m.state.entities),
            seqProofs: {},
            feedKeys: { booking: [], business: [] },
            catalogueKeys: { booking: [], business: [] },
            cursors: ["changes:offline-working-cursor"],
            pages: 1,
            recordsRead: 0,
            lastSeq: null,
          },
        },
        createHqLiveConfig().sourceFingerprint()!
      ).manifest;
      expect(changed.syncVersion).not.toBe(m.root.syncVersion);
      expect(hqOverviewHash(changed)).not.toBe(hqOverviewHash(m.root));
      m.root = changed;
      return {
        hasPublished: true,
        health: "ready",
        stageStatus: "running",
        progress: { page: 2 },
      };
    });
    expect((await call("comparisons")).source.updateState).toBe("updating");
    expect(m.strong).toHaveBeenCalledOnce();
    expect(m.anchor).toHaveBeenCalledOnce();
  });
  it("real final anchor rejects actual publication replacement after successful figures", async () => {
    m.dashboard.mockImplementation(async () => {
      const state = structuredClone(m.state);
      state.version++;
      m.root = encode(state, 2);
      return {
        hasPublished: true,
        health: "ready",
        stageStatus: "idle",
        progress: null,
      };
    });
    const error = await call("comparisons").catch(e => e);
    safeDenial(error);
    expect(error.message).toBe(SAFE_MESSAGE);
    expect(m.comparisons).toHaveBeenCalledOnce();
    expect(m.anchor).toHaveBeenCalledOnce();
  });
  it("does not impose a 10-second whole-read race on strong publication/build", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T12:00:00.000Z"));
    const started = deferred<void>(),
      held = deferred<void>();
    m.strong.mockImplementation(async () => {
      started.resolve();
      await held.promise;
      return m.snapshot;
    });
    let settled = false;
    const response = call("comparisons").finally(() => {
      settled = true;
    });
    await started.promise;
    await vi.advanceTimersByTimeAsync(10001);
    expect(settled).toBe(false);
    held.resolve();
    expect((await response).status).toBe("available");
  });
  it("operational status has its own deadline and a settled guard forbids late reads", async () => {
    vi.useFakeTimers();
    const started = deferred<void>(),
      held = deferred<any>();
    m.dashboard.mockImplementation(() => {
      started.resolve();
      return held.promise;
    });
    const response = call("comparisons").catch(e => e);
    await started.promise;
    await vi.advanceTimersByTimeAsync(10001);
    safeDenial(await response);
    await expect(
      m.liveFactory.mock.calls[0][0].controlledCatchupGuard()
    ).rejects.toThrow("HQ_COMPARISONS_REQUEST_SETTLED");
    held.resolve({ hasPublished: true, progress: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(m.comparisons).not.toHaveBeenCalled();
    expect(m.anchor).not.toHaveBeenCalled();
  });
  it("directory await timeout blocks late namespace/staff follow-on reads", async () => {
    vi.useFakeTimers();
    const started = deferred<void>(),
      held = deferred<any[]>();
    m.lookup.mockImplementation(() => {
      started.resolve();
      return held.promise;
    });
    const response = call("comparisons").catch(e => e);
    await started.promise;
    await vi.advanceTimersByTimeAsync(10001);
    safeDenial(await response);
    const before = m.select.mock.calls.length;
    held.resolve([{ userId: 101, uniqueAgentId: "SYN-MEMBER-1" }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(m.select).toHaveBeenCalledTimes(before);
    expect(m.merge).not.toHaveBeenCalled();
    expect(m.anchor).not.toHaveBeenCalled();
  });
  it.each(["strong", "dashboard", "directory", "anchor"])(
    "sanitizes arbitrary %s failures",
    async phase => {
      const target =
        phase === "strong"
          ? m.strong
          : phase === "dashboard"
            ? m.dashboard
            : phase === "directory"
              ? m.lookup
              : m.sql;
      target.mockRejectedValue(
        new TRPCError({ code: "BAD_REQUEST", message: PRIVATE_ERROR })
      );
      const error = await call("comparisons").catch(e => e);
      safeDenial(error);
      expect(error.message).toBe(SAFE_MESSAGE);
    }
  );
});

describe("actual manual baseline routes: CAS, provenance, namespace and safe errors", () => {
  it("all three routes work without Orbit prerequisites; empty reads do not seed", async () => {
    for (const [key, value] of Object.entries({
      HQ_LIVE_SYNC_ENABLED: "false",
      HQ_LIVE_READ_ENABLED: "false",
      HQ_ORBIT_REPORTING_BASE_URL: undefined,
      HQ_ORBIT_REPORTING_API_KEY: undefined,
      HQ_PORTAL_SYNC_TOKEN: undefined,
    }))
      vi.stubEnv(key, value);
    expect(await call("historicalBaseline")).toEqual(
      emptyHqHistoricalBaseline()
    );
    expect(await call("historicalBaselineHistory")).toEqual({
      year: 2026,
      page: 1,
      pageSize: 25,
      entries: [],
      hasMore: false,
    });
    expect(history.rows.size).toBe(0);
    expect(
      history.log.some(l => /INSERT|UPDATE|DELETE|CREATE|ALTER/.test(l.sql))
    ).toBe(false);
    expect((await call("saveHistoricalBaseline")).revision).toBe(1);
    expect(m.liveFactory).not.toHaveBeenCalled();
    expect(m.strong).not.toHaveBeenCalled();
    expect(m.drizzle).not.toHaveBeenCalled();
  });
  it("server actor/DB time and per-cell provenance persist across new requests with immutable audit", async () => {
    const first = await call("saveHistoricalBaseline");
    expect(first).toMatchObject({
      year: 2026,
      scope: "company",
      currency: "GBP",
      revision: 1,
      updatedBy: 47,
      updatedAt: "2026-12-01T12:00:00.123Z",
      reason: "Reviewed offline source",
    });
    expect(first.months[0].grossSales).toMatchObject({
      value: "100.00",
      source: "manual_legacy",
      changedRevision: 1,
      updatedBy: 47,
    });
    expect(first.months[0].bookingCount.value).toBe(0);
    expect(first.months[0].grossProfit.value).toBe("-1.25");
    expect(first.months[1].grossSales.updatedBy).toBeNull();
    const auditId = "hq-history-v1:2026:audit:0000000001",
      oldAudit = history.rows.get(auditId).state;
    history.setNow("2026-12-01T13:00:00.000Z");
    m.rows = [{ ...fresh, id: 48 }];
    m.actors = [{ ...fresh, id: 48 }];
    const next = draft(1);
    next.months[0].grossSales.value = "101.00";
    const second = await call("saveHistoricalBaseline", next, {
      ...fresh,
      id: 48,
    });
    expect(second).toMatchObject({ revision: 2, updatedBy: 48 });
    expect(second.months[0].grossSales).toMatchObject({
      changedRevision: 2,
      updatedBy: 48,
    });
    expect(second.months[0].grossProfit).toEqual(first.months[0].grossProfit);
    expect(history.rows.get(auditId).state).toBe(oldAudit);
    expect(
      await call("historicalBaseline", { year: 2026 }, { ...fresh, id: 48 })
    ).toEqual(second);
    const page = await call(
      "historicalBaselineHistory",
      { year: 2026, page: 1 },
      { ...fresh, id: 48 }
    );
    expect(page.entries.map((e: any) => [e.revision, e.updatedBy])).toEqual([
      [2, 48],
      [1, 47],
    ]);
    expect(m.historyFactory.mock.calls[0][0]).toBe(m.pool);
    expect(m.historyFactory.mock.calls[0][1].guard).not.toBe(
      m.historyFactory.mock.calls[1][1].guard
    );
  });
  it("stale CAS returns fixed CONFLICT and does not overwrite current/audit", async () => {
    await call("saveHistoricalBaseline");
    const before = structuredClone(history.rows);
    const error = await call("saveHistoricalBaseline").catch(e => e);
    safeDenial(error, "CONFLICT");
    expect(error.message).toBe(
      "The saved historical baseline changed. Reload before saving again; your draft has not overwritten it."
    );
    expect(history.rows).toEqual(before);
  });
  it.each([false, true])(
    "actual concurrent CAS has one winner (existing %s)",
    async existing => {
      if (existing) await call("saveHistoricalBaseline");
      // Both RPCs remain outstanding at the same time. Hold the first connection
      // acquisition so Vitest need not resolve its lazy module mock simultaneously;
      // release it only once the competing real store has committed the same CAS.
      const started = deferred<void>(),
        held = deferred<void>();
      let connections = 0;
      history.setHook(async sql => {
        if (sql === "CONNECT" && ++connections === 1) {
          started.resolve();
          await held.promise;
        }
      });
      const first = call("saveHistoricalBaseline", draft(existing ? 1 : null));
      const resultsPromise = Promise.allSettled([first]);
      await started.promise;
      const second = await call(
        "saveHistoricalBaseline",
        draft(existing ? 1 : null)
      );
      held.resolve();
      const results = [
        ...(await resultsPromise),
        { status: "fulfilled", value: second },
      ];
      expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter(r => r.status === "rejected")).toMatchObject([
        { reason: { code: "CONFLICT" } },
      ]);
      expect((await call("historicalBaselineHistory")).entries).toHaveLength(
        existing ? 2 : 1
      );
    }
  );
  it("only manual namespace is written; actual publication, targets and control rows stay identical", async () => {
    for (const id of [
      HQ_LIVE_SYNC_DATASET_ID,
      "hq-targets-v1:2026",
      "sample:owner:47",
      "hq-overview-v1:2026",
      "hq-regular-updates-v1",
    ])
      history.rows.set(id, { datasetId: id, state: "foreign untouched" });
    const foreign = structuredClone(history.rows),
      rootBefore = structuredClone(m.root);
    await call("saveHistoricalBaseline");
    await call("historicalBaseline");
    await call("historicalBaselineHistory");
    for (const [id, row] of foreign) expect(history.rows.get(id)).toEqual(row);
    expect(m.root).toEqual(rootBefore);
    expect(m.sql).not.toHaveBeenCalled();
    for (const { sql, params } of history.log.filter(l =>
      /^(INSERT|UPDATE)/.test(l.sql)
    )) {
      expect(sql).toContain("management_hq_datasets");
      expect(String(params[sql.startsWith("UPDATE") ? 3 : 0])).toMatch(
        /^hq-history-v1:2026(?::audit:\d{10})?$/
      );
      if (sql.startsWith("INSERT"))
        expect(params.slice(1, 3)).toEqual(["live", 0]);
    }
  });
  it("real store byte-limit invalid input maps only the fixed BAD_REQUEST", async () => {
    const x = draft();
    for (const month of x.months)
      for (const metric of [
        "grossSales",
        "grossProfit",
        "bookingCount",
      ] as const) {
        month[metric].note = "界".repeat(500);
        month[metric].sourceReference = "界".repeat(200);
      }
    const error = await call("saveHistoricalBaseline", x).catch(e => e);
    safeDenial(error, "BAD_REQUEST");
    expect(error.message).toBe(
      "Check monthly values, source references, coverage, definitions and save reason."
    );
    expect(m.acquire).not.toHaveBeenCalled();
  });
  it.each(["CONNECT", "BEGIN", "INSERT audit"])(
    "authority loss at %s rolls back and outranks store error",
    async phase => {
      history.setHook((sql, params) => {
        if (
          sql === phase ||
          (phase === "INSERT audit" &&
            sql.startsWith("INSERT") &&
            String(params[0]).includes(":audit:"))
        )
          m.rows = [{ ...fresh, isActive: false }];
      });
      safeDenial(
        await call("saveHistoricalBaseline").catch(e => e),
        "FORBIDDEN"
      );
      expect(history.rows.size).toBe(0);
      expect(history.log.some(l => l.sql === "COMMIT")).toBe(false);
    }
  );
  it("fresh denial after conflict SQL takes precedence over CONFLICT", async () => {
    await call("saveHistoricalBaseline");
    history.setHook(sql => {
      if (sql.endsWith("FOR UPDATE")) m.rows = [];
    });
    const error = await call("saveHistoricalBaseline").catch(e => e);
    safeDenial(error, "FORBIDDEN");
    expect(history.rows.size).toBe(2);
  });
  it("audit SQL failure rolls back safely without SQL/provider error text", async () => {
    history.setFailure((sql, params) =>
      sql.startsWith("INSERT") && String(params[0]).includes(":audit:")
        ? new TRPCError({ code: "BAD_REQUEST", message: PRIVATE_ERROR })
        : null
    );
    const error = await call("saveHistoricalBaseline").catch(e => e);
    safeDenial(error);
    expect(error.message).toBe(SAFE_MESSAGE);
    expect(history.rows.size).toBe(0);
    expect(history.log.some(l => l.sql === "ROLLBACK")).toBe(true);
  });
  it("corrupt audit/current is unavailable, not empty and not exposed", async () => {
    await call("saveHistoricalBaseline");
    history.rows.get("hq-history-v1:2026:audit:0000000001").state =
      PRIVATE_ERROR;
    for (const name of [
      "historicalBaseline",
      "historicalBaselineHistory",
    ] as const) {
      const error = await call(name).catch(e => e);
      safeDenial(error);
      expect(error.message).toBe(SAFE_MESSAGE);
    }
  });
  it("store AUTH_DENIED maps to unavailable, never conflict or raw errors", async () => {
    m.historyFactory.mockImplementation(() => ({
      save: async () => {
        throw new HqHistoryError("AUTH_DENIED");
      },
    }));
    const error = await call("saveHistoricalBaseline").catch(e => e);
    safeDenial(error);
    expect(error.message).toBe(SAFE_MESSAGE);
  });
});
