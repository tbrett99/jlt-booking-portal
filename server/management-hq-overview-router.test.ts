import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

// DATABASE_URL is unset in the test runner. This marker exists only inside
// vi.stubEnv and is never passed to mysql2 or the application's raw DB pool.
const DATABASE_MARKER = "offline-overview-reporting-database-v1";
const SOURCE_BASE = "https://orbit.thejltgroup.co.uk/api/management-hq";
const PRIVATE_ERROR =
  "SELECT private_payload customer@example.test secret-provider-key https://provider.test/?token=private";
const m = vi.hoisted(() => ({
  rows: [] as any[],
  reportingRows: [] as any[],
  db: null as any,
  pool: null as any,
  realService: false,
  realStore: false,
  dashboardAvailable: true,
  getDb: vi.fn(),
  rawPool: vi.fn(),
  freshRead: vi.fn(),
  dbSelect: vi.fn(),
  dbUpdate: vi.fn(),
  dbInsert: vi.fn(),
  dbDelete: vi.fn(),
  assertStartup: vi.fn(),
  poolFactory: vi.fn(),
  poolActor: vi.fn(),
  nativePool: vi.fn(),
  nativeConnection: vi.fn(),
  network: vi.fn(),
  liveFactory: vi.fn(),
  published: vi.fn(),
  dashboard: vi.fn(),
  legacyStatus: vi.fn(),
  invoke: vi.fn(),
  overviewFactory: vi.fn(),
  overviewRead: vi.fn(),
  storeFactory: vi.fn(),
  storeRead: vi.fn(),
  storePublish: vi.fn(),
  targetsFactory: vi.fn(),
  targetRead: vi.fn(),
  targetSave: vi.fn(),
  targetHistory: vi.fn(),
  portalRead: vi.fn(),
  sampleStore: vi.fn(),
  sampleDirectory: vi.fn(),
  directory: vi.fn(),
  liveReport: vi.fn(),
  engineReport: vi.fn(),
  merge: vi.fn(),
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
  // Keep the actual requireFreshHqSuperAdmin implementation, including its
  // users.id predicate and exact single-row/current-ID comparison.
  createHqSampleStore: m.sampleStore,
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
vi.mock("./management-hq-live-service", async () => ({
  ...(await vi.importActual<any>("./management-hq-live-service")),
  createHqLiveService: m.liveFactory,
}));
vi.mock("./management-hq-business-overview-service", async () => {
  const actual = await vi.importActual<any>(
    "./management-hq-business-overview-service"
  );
  return {
    ...actual,
    createHqBusinessOverviewService: m.overviewFactory.mockImplementation(
      options =>
        m.realService
          ? actual.createHqBusinessOverviewService(options)
          : {
              read: (input: any) => m.overviewRead(input, options),
            }
    ),
  };
});
vi.mock("./management-hq-business-overview-store", async () => {
  const actual = await vi.importActual<any>(
    "./management-hq-business-overview-store"
  );
  return {
    ...actual,
    createHqBusinessOverviewStore: m.storeFactory.mockImplementation(pool =>
      m.realStore
        ? actual.createHqBusinessOverviewStore(pool)
        : {
            read: m.storeRead,
            publish: m.storePublish,
          }
    ),
  };
});
vi.mock("./management-hq-targets-store", () => ({
  createHqTargetsStore: m.targetsFactory,
}));
// Shared targets schemas and HqTargetsError are deliberately NOT mocked.
vi.mock("./management-hq-portal-overview", async () => ({
  ...(await vi.importActual<any>("./management-hq-portal-overview")),
  readHqPortalOverview: m.portalRead,
}));
vi.mock("./agent-merge-identity", () => ({ getAgentMergeTarget: m.merge }));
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
    getHqLiveReport: m.liveReport.mockImplementation(actual.getHqLiveReport),
  };
});
vi.mock("./management-hq-engine", async () => {
  const actual = await vi.importActual<any>("./management-hq-engine");
  return {
    ...actual,
    getHqReport: m.engineReport.mockImplementation(actual.getHqReport),
  };
});

import { managementHqRouter } from "./management-hq-router";
import { createHqLiveConfig } from "./management-hq-live-config";
import {
  HqLiveError,
  HQ_LIVE_SYNC_DATASET_ID,
} from "./management-hq-live-store";
import { encodeHqLiveV2Sync } from "./management-hq-storage-v2";
import { hqOverviewCacheId } from "./management-hq-business-overview-store";
import { canonicalHqJson } from "./management-hq-engine";
import { validateHqWireEntity } from "./management-hq-wire-contract";
import {
  HqTargetsError,
  emptyHqTargetPlan,
  emptyHqTargetValues,
  validateHqTargetSave,
} from "../shared/management-hq-targets";
import { HQ_PORTAL_SECTIONS } from "../shared/management-hq-portal-overview";
import examples from "./fixtures/management-hq-implemented-http-examples.json";

const fresh = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
const endpoints = [
  "businessOverview",
  "portalOverview",
  "targets",
  "saveTargets",
  "targetHistory",
] as const;
type Endpoint = (typeof endpoints)[number];
const caller = (user: any = { ...fresh }) =>
  managementHqRouter.createCaller({ user, req: {}, res: {} } as any);
function draft() {
  return {
    year: 2026,
    expectedRevision: null,
    annual: emptyHqTargetValues(),
    months: Array.from({ length: 12 }, emptyHqTargetValues),
    reason: "Owner-approved annual plan",
  };
}
function inputFor(name: Endpoint): any {
  if (name === "saveTargets") return draft();
  if (name === "portalOverview") return { year: 2026, section: "workload" };
  return { year: 2026 };
}
const call = (
  name: Endpoint,
  input: any = inputFor(name),
  user: any = { ...fresh }
): Promise<any> => (caller(user)[name] as any)(input);
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function checked<T>(
  guard: () => Promise<void>,
  work: () => Promise<T>
): Promise<T> {
  await guard();
  try {
    return await work();
  } finally {
    await guard();
  }
}
const overviewResult = () => ({
  status: "available",
  report: { totals: { bookingCount: 31 } },
  summaryBuiltAt: "2026-11-28T12:00:00.000Z",
  sourceVersion: 8,
  cache: "saved",
  reason: null,
});
function portalResult(input: any) {
  return {
    section: input.section,
    status: "available",
    data: { sectionMarker: input.section, observedCount: 19 },
    period: { year: input.year, month: input.month ?? null },
    asOf: "2026-11-28T12:00:00.000Z",
    reason: null,
  };
}
function workMock(name: Endpoint) {
  return name === "businessOverview"
    ? m.overviewRead
    : name === "portalOverview"
      ? m.portalRead
      : name === "targets"
        ? m.targetRead
        : name === "saveTargets"
          ? m.targetSave
          : m.targetHistory;
}
function installHeldWork(
  name: Endpoint,
  work: (guard: () => Promise<void>) => Promise<any>
) {
  if (name === "targetHistory")
    m.targetHistory.mockImplementation((_year, _page, options) =>
      work(options.guard)
    );
  else
    workMock(name).mockImplementation((_input, options) => work(options.guard));
}
function assertNoWork() {
  for (const mock of [
    m.poolFactory,
    m.overviewFactory,
    m.overviewRead,
    m.portalRead,
    m.targetsFactory,
    m.targetRead,
    m.targetSave,
    m.targetHistory,
    m.liveFactory,
    m.sql,
    m.acquire,
  ])
    expect(mock).not.toHaveBeenCalled();
}
function safeDenial(error: any, code = "PRECONDITION_FAILED") {
  expect(error).toMatchObject({ code });
  expect(error.message).not.toMatch(
    /SELECT|private_payload|customer@|secret-provider|provider\.test|token=private|offline-overview-reporting/
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "test");
  const environment: Record<string, string | undefined> = {
    DATABASE_URL: DATABASE_MARKER,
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
  };
  for (const [key, value] of Object.entries(environment))
    vi.stubEnv(key, value);
  m.rows = [{ ...fresh }];
  m.reportingRows = [{ ...fresh }];
  m.realService = false;
  m.realStore = false;
  m.dashboardAvailable = true;
  m.freshRead
    .mockReset()
    .mockImplementation(async () => m.rows.map(row => ({ ...row })));
  m.dbSelect.mockReset().mockImplementation((selection: any) => {
    const authority = Object.hasOwn(selection, "portalStatus");
    const q: any = {
      from: () => q,
      where: () => q,
      leftJoin: () => q,
      limit: async (limit: number) => {
        if (authority) {
          expect(limit).toBe(2);
          return m.freshRead();
        }
        return [];
      },
    };
    return q;
  });
  m.db = {
    select: m.dbSelect,
    update: m.dbUpdate,
    insert: m.dbInsert,
    delete: m.dbDelete,
  };
  m.getDb.mockReset().mockResolvedValue(m.db);
  for (const mock of [
    m.rawPool,
    m.nativePool,
    m.nativeConnection,
    m.network,
    m.sampleStore,
    m.sampleDirectory,
    m.dbUpdate,
    m.dbInsert,
    m.dbDelete,
    m.invoke,
    m.legacyStatus,
  ])
    mock.mockReset().mockImplementation(() => {
      throw new Error("Forbidden operational/network/legacy path");
    });
  vi.stubGlobal("fetch", m.network);
  m.sql
    .mockReset()
    .mockRejectedValue(
      new Error("SQL is not available in mocked endpoint work")
    );
  m.acquire
    .mockReset()
    .mockRejectedValue(
      new Error("Connection is not available in mocked endpoint work")
    );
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
  m.published.mockReset().mockResolvedValue(null);
  m.dashboard.mockReset().mockImplementation(async () => ({
    ...createHqLiveConfig().status(),
    hasPublished: true,
    stateVersion: 8,
    health: "progress",
    lastErrorCode: null,
    freshnessTargetSeconds: 900,
    lastSuccessfulCheckAt: null,
    lastPublishedAt: null,
  }));
  m.liveFactory.mockReset().mockImplementation(() => ({
    readPublished: m.published,
    getStatus: m.legacyStatus,
    invoke: m.invoke,
    ...(m.dashboardAvailable ? { getDashboardStatus: m.dashboard } : {}),
  }));
  m.overviewRead
    .mockReset()
    .mockImplementation((_input, options) =>
      checked(options.guard, async () => overviewResult())
    );
  m.storeRead.mockReset().mockResolvedValue({ anchor: null, document: null });
  m.storePublish.mockReset().mockResolvedValue(true);
  m.targetsFactory.mockReset().mockImplementation((_pool, options) => ({
    read: (year: number) => m.targetRead(year, options),
    save: (input: any) => m.targetSave(input, options),
    history: (year: number, page?: number) =>
      m.targetHistory(year, page, options),
  }));
  m.targetRead
    .mockReset()
    .mockImplementation((year, options) =>
      checked(options.guard, async () => emptyHqTargetPlan(year))
    );
  m.targetSave.mockReset().mockImplementation((input, options) =>
    checked(options.guard, async () => {
      const captured = validateHqTargetSave(input);
      return {
        ...emptyHqTargetPlan(captured.year),
        annual: captured.annual,
        months: captured.months,
        revision: 1,
        updatedBy: captured.actorId,
      };
    })
  );
  m.targetHistory.mockReset().mockImplementation((year, page, options) =>
    checked(options.guard, async () => ({
      year,
      page: page ?? 1,
      pageSize: 25,
      entries: [],
      hasMore: false,
    }))
  );
  m.portalRead
    .mockReset()
    .mockImplementation((input, options) =>
      checked(options.guard, async () => portalResult(input))
    );
  m.merge.mockReset().mockResolvedValue(null);
  for (const mock of [m.begin, m.commit, m.rollback])
    mock.mockReset().mockResolvedValue(undefined);
  m.release.mockReset();
});
afterEach(() => {
  for (const mock of [
    m.nativePool,
    m.nativeConnection,
    m.rawPool,
    m.network,
    m.sampleStore,
    m.sampleDirectory,
    m.dbUpdate,
    m.dbInsert,
    m.dbDelete,
    m.invoke,
    m.legacyStatus,
  ])
    expect(mock).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("actual Management HQ overview router: fresh protected authority", () => {
  it.each(endpoints)(
    "anonymous %s never creates a reporting pool or invokes helpers",
    async name => {
      await expect(call(name, inputFor(name), null)).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect(m.getDb).not.toHaveBeenCalled();
      assertNoWork();
    }
  );
  it.each([
    "admin",
    "agent",
    "staff",
    "business_staff",
    "instructor",
    "engagement",
  ])("%s cannot reach any overview endpoint or create a pool", async role => {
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
  it.each([
    ["inactive", [{ ...fresh, isActive: false }]],
    ["currently revoked", [{ ...fresh, portalStatus: "suspended" }]],
    ["downgraded", [{ ...fresh, role: "admin" }]],
    ["deleted", []],
    ["ambiguous rows", [fresh, fresh]],
    ["different fresh admin", [{ ...fresh, id: 48 }]],
  ])(
    "stale session with %s fresh rows is denied for all five endpoints",
    async (_label, rows) => {
      m.rows = rows as any[];
      for (const name of endpoints)
        await expect(call(name)).rejects.toMatchObject({ code: "FORBIDDEN" });
      assertNoWork();
    }
  );
  it.each([0, 47.5, Number.MAX_SAFE_INTEGER + 1])(
    "invalid ctx actor ID %s cannot select or create a pool",
    async id => {
      for (const name of endpoints)
        await expect(
          call(name, inputFor(name), { ...fresh, id })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(m.freshRead).not.toHaveBeenCalled();
      assertNoWork();
    }
  );
  it("failed fresh DB read is sanitized before any pool or helper", async () => {
    m.freshRead.mockRejectedValue(new Error(PRIVATE_ERROR));
    for (const name of endpoints)
      safeDenial(await call(name).catch(error => error));
    assertNoWork();
  });
  it("missing authority DB is not treated as authenticated empty or zero data", async () => {
    m.getDb.mockResolvedValue(null);
    for (const name of endpoints)
      await expect(call(name)).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
        message: "Management HQ access could not be verified.",
      });
    assertNoWork();
  });
  it("unset DATABASE_URL fails closed before lazy reporting-pool creation", async () => {
    vi.stubEnv("DATABASE_URL", undefined);
    for (const name of endpoints)
      safeDenial(await call(name).catch(error => error));
    assertNoWork();
  });
  it("startup database binding failure prevents both pool and helper creation", async () => {
    m.assertStartup.mockImplementation(() => {
      throw new Error(PRIVATE_ERROR);
    });
    safeDenial(await call("businessOverview").catch(error => error));
    expect(m.assertStartup).toHaveBeenCalledOnce();
    assertNoWork();
  });
  it("fresh actor in isolated reporting pool must be ctx actor 47, never arbitrary admin 48", async () => {
    m.reportingRows = [{ ...fresh, id: 48 }];
    for (const name of endpoints)
      safeDenial(await call(name).catch(error => error));
    expect(m.poolActor).toHaveBeenCalledWith(m.pool, 47);
    expect(m.overviewFactory).not.toHaveBeenCalled();
    expect(m.portalRead).not.toHaveBeenCalled();
    expect(m.targetsFactory).not.toHaveBeenCalled();
  });
  it("authority revoked during lazy pool creation is caught before new service or helper", async () => {
    m.poolFactory.mockImplementation(() => {
      m.rows = [{ ...fresh, role: "admin" }];
      return m.pool;
    });
    await expect(call("businessOverview")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(m.overviewFactory).not.toHaveBeenCalled();
    expect(m.liveFactory).not.toHaveBeenCalled();
  });
  it.each(endpoints)(
    "final fresh authority suppresses held successful %s result",
    async name => {
      const started = deferred<void>(),
        held = deferred<any>();
      installHeldWork(name, async () => {
        started.resolve();
        return held.promise;
      });
      const result = call(name).catch(error => error);
      await started.promise;
      m.rows = [{ ...fresh, isActive: false }];
      held.resolve(
        name === "saveTargets"
          ? { revision: 1, updatedBy: 47 }
          : overviewResult()
      );
      safeDenial(await result, "FORBIDDEN");
    }
  );
  it("changing the ctx actor object from 47 to 48 during a held helper cannot borrow fresh row 47", async () => {
    const actor = { ...fresh },
      started = deferred<void>(),
      held = deferred<any>();
    installHeldWork("portalOverview", async () => {
      started.resolve();
      return held.promise;
    });
    const result = call(
      "portalOverview",
      inputFor("portalOverview"),
      actor
    ).catch(error => error);
    await started.promise;
    actor.id = 48;
    held.resolve(portalResult(inputFor("portalOverview")));
    safeDenial(await result, "FORBIDDEN");
    expect(m.poolActor).toHaveBeenCalledWith(m.pool, 47);
  });
});

describe("request-owned overview settings/authority latches across held awaits", () => {
  const drifts = [
    ["HQ_ORBIT_REPORTING_BASE_URL", SOURCE_BASE + "/rotated"],
    ["HQ_ORBIT_REPORTING_API_KEY", "offline-rotated-key-" + "x".repeat(40)],
    ["HQ_PORTAL_SYNC_TOKEN", "offline-rotated-token-" + "y".repeat(40)],
    ["HQ_LIVE_READ_ENABLED", "false"],
    ["HQ_LIVE_SYNC_ENABLED", "false"],
    ["HQ_LIVE_INTERVAL_SECONDS", "600"],
    ["HQ_LIVE_FRESHNESS_SECONDS", "1800"],
    ["HQ_INITIAL_BACKGROUND_ENABLED", "true"],
    ["HQ_REGULAR_BACKGROUND_SYNC_ENABLED", "true"],
    ["DATABASE_URL", DATABASE_MARKER + "-changed"],
  ] as const;
  it.each(drifts)(
    "%s drift observed by a helper stays denied after restoration",
    async (key, changed) => {
      const started = deferred<void>(),
        held = deferred<void>();
      let guardFailure: unknown, recoveredGuardFailure: unknown;
      const original = process.env[key];
      installHeldWork("portalOverview", async guard => {
        await guard();
        started.resolve();
        await held.promise;
        vi.stubEnv(key, changed);
        try {
          await guard();
        } catch (error) {
          guardFailure = error;
        }
        vi.stubEnv(key, original);
        try {
          await guard();
        } catch (error) {
          recoveredGuardFailure = error;
        }
        return portalResult(inputFor("portalOverview"));
      });
      const result = call("portalOverview").catch(error => error);
      await started.promise;
      held.resolve();
      safeDenial(await result);
      expect(guardFailure).toBeDefined();
      expect(recoveredGuardFailure).toBe(guardFailure);
      expect(process.env[key]).toBe(original);
    }
  );
  it.each([undefined, null])(
    "fresh guard throwing %s is latched even when caught and authority recovers",
    async thrown => {
      const started = deferred<void>(),
        held = deferred<void>();
      let firstThrew = false,
        secondThrew = false;
      installHeldWork("businessOverview", async guard => {
        await guard();
        started.resolve();
        await held.promise;
        m.freshRead.mockRejectedValueOnce(thrown);
        try {
          await guard();
        } catch (error) {
          firstThrew = true;
          expect(error).toBe(thrown);
        }
        try {
          await guard();
        } catch (error) {
          secondThrew = true;
          expect(error).toBe(thrown);
        }
        return overviewResult();
      });
      const result = call("businessOverview").catch(error => error);
      await started.promise;
      held.resolve();
      safeDenial(await result);
      expect(firstThrew).toBe(true);
      expect(secondThrew).toBe(true);
    }
  );
  it("a helper that catches fresh revocation and restores authority still cannot return values", async () => {
    let first: unknown;
    installHeldWork("targets", async guard => {
      m.rows = [{ ...fresh, portalStatus: "suspended" }];
      try {
        await guard();
      } catch (error) {
        first = error;
      }
      m.rows = [{ ...fresh }];
      await expect(guard()).rejects.toBe(first);
      return emptyHqTargetPlan(2026);
    });
    safeDenial(await call("targets").catch(error => error), "FORBIDDEN");
  });
  it("final authority overrides rejected provider work rather than exposing its private error", async () => {
    const started = deferred<void>(),
      held = deferred<any>();
    installHeldWork("businessOverview", async () => {
      started.resolve();
      return held.promise;
    });
    const result = call("businessOverview").catch(error => error);
    await started.promise;
    m.rows = [{ ...fresh, role: "admin" }];
    held.reject(new Error(PRIVATE_ERROR));
    safeDenial(await result, "FORBIDDEN");
  });
});

describe("strict overview and target RPC input contracts", () => {
  it.each(endpoints)(
    "%s rejects actor/cursor/raw JSON/source controls before helper or pool",
    async name => {
      for (const extra of [
        { actorId: 48 },
        { cursor: "private-source-cursor" },
        { rawJson: "{}" },
        {
          sourceUrl: "https://evil.test",
          apiKey: "secret",
          datasetId: "arbitrary",
        },
      ])
        await expect(
          call(name, { ...inputFor(name), ...extra })
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      assertNoWork();
    }
  );
  it.each([1999, 2101])(
    "year %s is outside the inclusive 2000..2100 contract for every endpoint",
    async year => {
      for (const name of endpoints)
        await expect(
          call(name, { ...inputFor(name), year })
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      assertNoWork();
    }
  );
  it.each([0, 13])(
    "month %s is invalid for both overview readers",
    async month => {
      for (const name of ["businessOverview", "portalOverview"] as const)
        await expect(
          call(name, { ...inputFor(name), month })
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      assertNoWork();
    }
  );
  it("fractional/string years or months and month fields on target endpoints are rejected", async () => {
    for (const year of [2026.5, "2026", NaN])
      for (const name of endpoints)
        await expect(
          call(name, { ...inputFor(name), year })
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const month of [1.5, "1", null])
      for (const name of ["businessOverview", "portalOverview"] as const)
        await expect(
          call(name, { ...inputFor(name), month })
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const name of ["targets", "saveTargets", "targetHistory"] as const)
      await expect(
        call(name, { ...inputFor(name), month: 1 })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    assertNoWork();
  });
  it("target history accepts only bounded integer one-based pages, never a cursor", async () => {
    for (const page of [0, -1, 100001, 1.5, "1", null, Number.MAX_SAFE_INTEGER])
      await expect(
        call("targetHistory", { year: 2026, page })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    assertNoWork();
  });
  it("saveTargets rejects malformed metric values, revisions, reasons and incomplete month arrays", async () => {
    const invalid = [
      { annual: { grossSales: 100 } },
      { annual: { grossSales: "1e3" } },
      { annual: { grossMarginPct: "100.01" } },
      { annual: { bookingCount: Number.MAX_SAFE_INTEGER + 1 } },
      { annual: { grossSales: "-1.00" } },
      { annual: { unknownMetric: 1 } },
      { expectedRevision: 0 },
      { expectedRevision: 1.5 },
      { expectedRevision: 2147483647 },
      { reason: "" },
      { reason: "  " },
      { reason: "a".repeat(501) },
      { reason: "private\u0000text" },
      { months: [] },
      { months: Array.from({ length: 11 }, () => ({})) },
      { months: Array.from({ length: 13 }, () => ({})) },
    ];
    for (const change of invalid)
      await expect(
        call("saveTargets", { ...draft(), ...change })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    assertNoWork();
  });
  it("inclusive year/month/history page boundaries reach the delegated readers", async () => {
    for (const year of [2000, 2100]) {
      for (const month of [1, 12]) {
        expect(await call("businessOverview", { year, month })).toMatchObject({
          status: "available",
        });
        expect(
          await call("portalOverview", { year, month, section: "income" })
        ).toMatchObject({ status: "available" });
      }
      expect(await call("targets", { year })).toMatchObject({
        year,
        revision: null,
      });
      expect(await call("saveTargets", { ...draft(), year })).toMatchObject({
        year,
        updatedBy: 47,
      });
      for (const page of [1, 100000])
        expect(await call("targetHistory", { year, page })).toMatchObject({
          year,
          page,
          pageSize: 25,
        });
    }
  });
});

describe("positive independently protected overview wiring", () => {
  it.each(HQ_PORTAL_SECTIONS)(
    "Portal %s remains independently readable with Orbit configuration disabled",
    async section => {
      vi.stubEnv("HQ_LIVE_SYNC_ENABLED", "false");
      vi.stubEnv("HQ_LIVE_READ_ENABLED", "false");
      vi.stubEnv("HQ_ORBIT_REPORTING_BASE_URL", undefined);
      vi.stubEnv("HQ_ORBIT_REPORTING_API_KEY", undefined);
      vi.stubEnv("HQ_PORTAL_SYNC_TOKEN", undefined);
      const result = await call("portalOverview", {
        year: 2026,
        month: 11,
        section,
      });
      expect(result).toEqual(portalResult({ year: 2026, month: 11, section }));
      expect(m.portalRead).toHaveBeenCalledOnce();
      const options = m.portalRead.mock.calls[0][1];
      expect(options.db).toBe(m.db);
      expect(options.actorId).toBe(47);
      expect(options.guard).toBeTypeOf("function");
      expect(options.academyInsights).toBeTypeOf("function");
      expect(options).not.toHaveProperty("readers");
      expect(m.liveFactory).not.toHaveBeenCalled();
      expect(m.overviewFactory).not.toHaveBeenCalled();
      expect(m.poolActor).toHaveBeenCalledTimes(2);
    }
  );
  it("Portal validates exactly six section names and never accepts a combined/raw section", async () => {
    expect(HQ_PORTAL_SECTIONS).toEqual([
      "workload",
      "membership",
      "income",
      "recruitment",
      "academy",
      "calls",
    ]);
    for (const section of [
      undefined,
      "all",
      "bookings",
      "financials",
      "private-notes",
      "__proto__",
    ])
      await expect(
        call("portalOverview", { year: 2026, section })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    assertNoWork();
  });
  it("a held Academy section does not hold an independent income response", async () => {
    const started = deferred<void>(),
      academy = deferred<any>();
    m.portalRead.mockImplementation((input, options) =>
      checked(options.guard, async () => {
        if (input.section === "academy") {
          started.resolve();
          return academy.promise;
        }
        return portalResult(input);
      })
    );
    const slow = call("portalOverview", { year: 2026, section: "academy" });
    await started.promise;
    expect(
      await call("portalOverview", { year: 2026, section: "income" })
    ).toMatchObject({ section: "income", data: { sectionMarker: "income" } });
    academy.resolve(portalResult({ year: 2026, section: "academy" }));
    expect(await slow).toMatchObject({ section: "academy" });
  });
  it("businessOverview passes actual DB/isolated pool/config and a request-local guard to the new factory", async () => {
    expect(createHqLiveConfig().status()).toMatchObject({
      configured: true,
      readEnabled: true,
      syncEnabled: true,
      configurationCode: null,
      intervalSeconds: 300,
      freshnessSeconds: 900,
    });
    expect(await call("businessOverview", { year: 2026, month: 11 })).toEqual(
      overviewResult()
    );
    expect(m.storeFactory).toHaveBeenCalledWith(m.pool);
    const options = m.overviewFactory.mock.calls[0][0];
    expect(options.db).toBe(m.db);
    expect(options.guard).toBeTypeOf("function");
    expect(Object.keys(options).sort()).toEqual([
      "binding",
      "db",
      "guard",
      "live",
      "store",
    ]);
    expect(options.binding()).toEqual({
      sourceFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      privateBindingHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(m.liveFactory.mock.calls[0][0].config.status()).toEqual(
      createHqLiveConfig().status()
    );
    expect(m.assertStartup).toHaveBeenCalled();
    expect(m.poolActor).toHaveBeenCalledTimes(2);
    expect(m.poolActor.mock.calls.every(([, actor]) => actor === 47)).toBe(
      true
    );
    expect(m.freshRead.mock.invocationCallOrder[0]).toBeLessThan(
      m.poolFactory.mock.invocationCallOrder[0]
    );
    expect(m.engineReport).not.toHaveBeenCalled();
    expect(m.liveReport).not.toHaveBeenCalled();
    await call("businessOverview");
    expect(m.overviewFactory.mock.calls[1][0].guard).not.toBe(options.guard);
  });
  it("businessOverview needs valid live read approval and never falls back to samples or fake zeros", async () => {
    for (const changed of [
      { HQ_LIVE_READ_ENABLED: "false" },
      { HQ_ORBIT_REPORTING_API_KEY: "" },
      { HQ_LIVE_READ_ENABLED: "TRUE" },
      { HQ_LIVE_SYNC_ENABLED: "false", HQ_LIVE_READ_ENABLED: "false" },
    ]) {
      const original = Object.fromEntries(
        Object.keys(changed).map(key => [key, process.env[key]])
      );
      for (const [key, value] of Object.entries(changed))
        vi.stubEnv(key, value);
      safeDenial(await call("businessOverview").catch(error => error));
      for (const [key, value] of Object.entries(original))
        vi.stubEnv(key, value);
    }
    expect(m.overviewFactory).not.toHaveBeenCalled();
    expect(m.liveFactory).not.toHaveBeenCalled();
  });
  it("missing dashboard capability fails closed rather than invoking legacy strong status or import", async () => {
    m.dashboardAvailable = false;
    safeDenial(await call("businessOverview").catch(error => error));
    expect(m.overviewFactory).not.toHaveBeenCalled();
    expect(m.published).not.toHaveBeenCalled();
  });
  it("cold first business report uses the real factory/store/directory and writes only a derived summary", async () => {
    m.realService = true;
    m.realStore = true;
    const body = structuredClone(examples.beforeAmendment.body);
    const {
      generationId,
      projectionVersion,
      scope,
      sourceObservationWindow,
      publishedAt,
      expiresAt,
      changeUpper,
      sourceAgeSeconds,
      freshnessTargetSeconds,
      stale,
      consistency,
    } = body;
    // Direct offline saved publication construction, not provider IO/ingestion or
    // a fixture identity directory. The actual existing-person directory sees
    // only an empty fake Portal lookup, so attribution stays honestly unknown.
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
    const entities = Object.fromEntries(
      [booking, business].map(entity => [
        `${entity.entityType}:${entity.entityId}`,
        { entity, canonicalPayload: canonicalHqJson(entity), absent: false },
      ])
    );
    const state: any = {
      wireVersion: "1.0.0",
      version: 1,
      scope: "company_all_real_and_unattributed",
      resumeCursor: body.resumeCursor,
      entities,
      seqProofs: {},
      metadata: {
        generationId,
        projectionVersion,
        scope,
        sourceObservationWindow,
        publishedAt,
        expiresAt,
        changeUpper,
        sourceAgeSeconds,
        freshnessTargetSeconds,
        stale,
        consistency,
        counts: { bookingCount: 1, businessCount: 1 },
      },
    };
    const beforeState = structuredClone(state);
    const fingerprint = createHqLiveConfig().sourceFingerprint()!;
    const root = encodeHqLiveV2Sync(
      { version: 1, published: state, stage: null },
      fingerprint
    ).manifest;
    const beforeRoot = structuredClone(root),
      saved = new Map<string, any>();
    const row = (datasetId: string, value: unknown, stateVersion = 1) => {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      return {
        datasetId,
        mode: "live",
        ownerUserId: 0,
        stateVersion,
        state: text,
        bytes: Buffer.byteLength(text),
      };
    };
    m.sql.mockImplementation(async (sql: string, values: any[] = []) => {
      if (sql.startsWith("SELECT datasetId FROM"))
        return [[{ datasetId: "live:company:orbit:v1:control" }], []];
      if (sql.startsWith("SELECT"))
        return [
          [
            ...(values[0] === HQ_LIVE_SYNC_DATASET_ID
              ? [row(values[0], root, root.syncVersion)]
              : saved.has(values[0])
                ? [saved.get(values[0])]
                : []),
          ],
          [],
        ];
      if (sql.startsWith("INSERT INTO management_hq_datasets")) {
        expect(values[0]).toBe(hqOverviewCacheId({ year: 2026 }));
        saved.set(values[0], row(values[0], values[1]));
        return [{ affectedRows: 1 }, []];
      }
      throw new Error("No source/booking/operational mutation is permitted");
    });
    m.acquire.mockResolvedValue({
      execute: m.sql,
      beginTransaction: m.begin,
      commit: m.commit,
      rollback: m.rollback,
      release: m.release,
    });
    m.published.mockImplementation(async () => structuredClone(state));
    m.dashboard.mockImplementation(async () => ({
      ...createHqLiveConfig().status(),
      hasPublished: true,
      stateVersion: 1,
      health: "progress",
      lastErrorCode: null,
      freshnessTargetSeconds: 900,
      lastSuccessfulCheckAt: null,
      lastPublishedAt: null,
    }));
    const result = await call("businessOverview");
    expect(result).toMatchObject({
      status: "available",
      cache: "built",
      sourceVersion: 1,
      report: {
        detailMode: "summary",
        bookings: [],
        agents: [],
        totals: {
          bookingCount: 1,
          grossSales: { knownSum: "10000.00" },
          grossProfit: { knownSum: "1500.00" },
        },
      },
    });
    expect(m.overviewFactory).toHaveBeenCalledOnce();
    expect(m.directory).toHaveBeenCalledWith(
      m.db,
      undefined,
      m.liveReport.mock.calls[0][3]
    );
    expect(m.liveReport).toHaveBeenCalledOnce();
    expect(m.engineReport).toHaveBeenCalledOnce();
    expect(m.liveReport.mock.calls[0][3]).toBeTypeOf("function");
    expect(m.liveReport.mock.calls[0][4]).toEqual({
      details: { kind: "summary" },
      includeYearPeriods: true,
    });
    expect(m.published).toHaveBeenCalledOnce();
    expect(m.commit).toHaveBeenCalledOnce();
    expect(saved.size).toBe(1);
    expect(root).toEqual(beforeRoot);
    expect(state).toEqual(beforeState);
    expect(
      m.sql.mock.calls.filter(([sql]) =>
        /^(UPDATE|DELETE|ALTER|CREATE|DROP)/i.test(sql)
      )
    ).toHaveLength(0);
    expect(
      m.sql.mock.calls.filter(([sql]) => sql.startsWith("INSERT"))
    ).toHaveLength(1);
    const summaryJson = saved.get(hqOverviewCacheId({ year: 2026 })).state;
    expect(summaryJson).not.toMatch(
      /SYN-HQ-1|SYN-MEMBER-1|synthetic-owner-open-id|canonicalPayload|resumeCursor/
    );
    m.published.mockClear();
    m.directory.mockClear();
    expect(
      await call("businessOverview", { year: 2026, month: 1 })
    ).toMatchObject({ status: "available", cache: "saved" });
    expect(m.published).not.toHaveBeenCalled();
    expect(m.directory).not.toHaveBeenCalled();
  });
});

describe("target-store delegation and fixed safe errors", () => {
  it("saveTargets supplies actor 47 solely from ctx and preserves the owned draft/revision", async () => {
    const input = {
      ...draft(),
      expectedRevision: 9,
      annual: { grossSales: "1200.00", bookingCount: 12 },
      reason: "  Reviewed by owner  ",
    };
    const untouched = structuredClone(input);
    expect(await call("saveTargets", input)).toMatchObject({
      updatedBy: 47,
      revision: 1,
    });
    const [captured, options] = m.targetSave.mock.calls[0];
    expect(captured).toMatchObject({
      actorId: 47,
      expectedRevision: 9,
      year: 2026,
      reason: "Reviewed by owner",
      annual: { grossSales: "1200.00", bookingCount: 12, grossProfit: null },
    });
    expect(input).toEqual(untouched);
    expect(input).not.toHaveProperty("actorId");
    expect(m.targetsFactory).toHaveBeenCalledWith(m.pool, {
      guard: expect.any(Function),
    });
    expect(options.guard).toBeTypeOf("function");
    expect(m.overviewFactory).not.toHaveBeenCalled();
  });
  it("targets and targetHistory delegate unchanged year/page and do not save or seed targets", async () => {
    expect(await call("targets", { year: 2027 })).toEqual(
      emptyHqTargetPlan(2027)
    );
    expect(await call("targetHistory", { year: 2027 })).toEqual({
      year: 2027,
      page: 1,
      pageSize: 25,
      entries: [],
      hasMore: false,
    });
    await call("targetHistory", { year: 2027, page: 2 });
    expect(m.targetRead).toHaveBeenCalledWith(2027, {
      guard: expect.any(Function),
    });
    expect(m.targetHistory).toHaveBeenNthCalledWith(1, 2027, undefined, {
      guard: expect.any(Function),
    });
    expect(m.targetHistory).toHaveBeenNthCalledWith(2, 2027, 2, {
      guard: expect.any(Function),
    });
    expect(m.targetSave).not.toHaveBeenCalled();
    expect(m.sql).not.toHaveBeenCalled();
  });
  it("safe 500-character reason is accepted without becoming SQL or being truncated", async () => {
    const reason = "Owner-approved ".repeat(33) + "plan!";
    expect(reason).toHaveLength(500);
    await call("saveTargets", { ...draft(), reason });
    expect(m.targetSave.mock.calls[0][0].reason).toBe(reason);
  });
  it("monthly reconciliation is delegated to actual target validation, never inferred by the router", async () => {
    const input = draft();
    input.annual = {
      ...input.annual,
      grossSales: "1200.00",
      bookingCount: 12,
      grossProfit: "120.00",
    };
    input.months = Array.from({ length: 12 }, () => ({
      ...emptyHqTargetValues(),
      grossSales: "100.00",
      bookingCount: 1,
      grossProfit: "10.00",
    }));
    await call("saveTargets", input);
    expect(m.targetSave.mock.calls[0][0].months).toEqual(input.months);
    expect(m.targetSave.mock.calls[0][0].annual).toEqual(input.annual);
    const bad = structuredClone(input);
    bad.months[0].grossSales = "99.00";
    const before = m.targetSave.mock.calls.length;
    await expect(call("saveTargets", bad)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "Check the target values and monthly plan. Fully entered monthly sales, booking and profit plans must match their annual targets.",
    });
    // The actor-less RPC shape validates scalar types, then the real store's
    // validateHqTargetSave performs the full actor-bearing reconciliation.
    expect(m.targetSave).toHaveBeenCalledTimes(before + 1);
    expect(m.targetSave.mock.calls.at(-1)![0].months).toEqual(bad.months);
    const partial = draft();
    partial.annual.grossSales = "1200.00";
    partial.months[0].grossSales = "100.00";
    await call("saveTargets", partial);
    expect(m.targetSave.mock.calls.at(-1)![0].months[1].grossSales).toBeNull();
  });
  it("actual HqTargetsError revision conflict has a fixed CONFLICT message preserving the draft", async () => {
    m.targetSave.mockRejectedValue(new HqTargetsError("REVISION_CONFLICT"));
    await expect(call("saveTargets")).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "Targets were changed by another user. Reload the saved targets before saving again; your draft has not overwritten them.",
    });
  });
  it("actual target INPUT_INVALID is a fixed monthly-plan BAD_REQUEST, not raw store text", async () => {
    m.targetSave.mockRejectedValue(new HqTargetsError("INPUT_INVALID"));
    await expect(call("saveTargets")).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "Check the target values and monthly plan. Fully entered monthly sales, booking and profit plans must match their annual targets.",
    });
  });
  it.each([
    ["raw SQL/provider Error", () => new Error(PRIVATE_ERROR)],
    [
      "provider TRPCError pretending to be CONFLICT",
      () => new TRPCError({ code: "CONFLICT", message: PRIVATE_ERROR }),
    ],
    [
      "plain conflict-code lookalike",
      () => ({ code: "REVISION_CONFLICT", message: PRIVATE_ERROR }),
    ],
  ])(
    "%s is sanitized for every endpoint instead of disclosing raw text or false conflict",
    async (_label, makeError) => {
      for (const name of endpoints) {
        workMock(name).mockRejectedValue(makeError());
        safeDenial(await call(name).catch(error => error));
      }
    }
  );
  it("target AUTH_DENIED and unavailable stores are never conflict or fabricated empty success", async () => {
    for (const code of [
      "AUTH_DENIED",
      "STORE_UNAVAILABLE",
      "INVALID_PERSISTED_STATE",
      "VERSION_EXHAUSTED",
    ] as const) {
      m.targetSave.mockRejectedValue(new HqTargetsError(code));
      safeDenial(await call("saveTargets").catch(error => error));
      m.targetRead.mockRejectedValue(new HqTargetsError(code));
      safeDenial(await call("targets").catch(error => error));
    }
  });
  it("fresh save control denial overrides a swallowed guard and later REVISION_CONFLICT", async () => {
    let first: unknown;
    m.targetSave.mockImplementation(async (_input, options) => {
      m.rows = [{ ...fresh, role: "admin" }];
      try {
        await options.guard();
      } catch (error) {
        first = error;
      }
      m.rows = [{ ...fresh }];
      await expect(options.guard()).rejects.toBe(first);
      throw new HqTargetsError("REVISION_CONFLICT");
    });
    safeDenial(await call("saveTargets").catch(error => error), "FORBIDDEN");
  });
  it("fresh save control checks rejected held store awaits before mapping a conflict", async () => {
    const started = deferred<void>(),
      held = deferred<any>();
    installHeldWork("saveTargets", async () => {
      started.resolve();
      return held.promise;
    });
    const result = call("saveTargets").catch(error => error);
    await started.promise;
    m.rows = [{ ...fresh, portalStatus: "suspended" }];
    held.reject(new HqTargetsError("REVISION_CONFLICT"));
    safeDenial(await result, "FORBIDDEN");
  });
});
