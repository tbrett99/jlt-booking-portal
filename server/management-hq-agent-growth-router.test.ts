import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

// The runner unsets real database variables. This offline marker is installed
// only after every mysql factory and application DB entrypoint has been mocked.
const DATABASE_MARKER = "offline-growth-reporting-database-v1";
const SOURCE_BASE = "https://orbit.thejltgroup.co.uk/api/management-hq";
const PRIVATE_ERROR =
  "SELECT private_payload customer@example.test secret-provider-key https://provider.test/?token=private";
const SAFE_MESSAGE =
  "Management HQ data or access could not be verified. Values are unavailable, not zero. No partial totals have been returned.";
const m = vi.hoisted(() => ({
  authorityRows: [] as any[],
  reportingActors: [] as any[],
  agents: [] as any[],
  authorityDb: null as any,
  db: null as any,
  pool: null as any,
  state: null as any,
  root: null as any,
  snapshot: null as any,
  realGrowth: false,
  strongAvailable: true,
  getDb: vi.fn(),
  rawPool: vi.fn(),
  freshRead: vi.fn(),
  select: vi.fn(),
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
  published: vi.fn(),
  status: vi.fn(),
  dashboard: vi.fn(),
  invoke: vi.fn(),
  growth: vi.fn(),
  directory: vi.fn(),
  memoize: vi.fn(),
  mergeResolver: vi.fn(),
  anchor: vi.fn(),
  sql: vi.fn(),
  acquire: vi.fn(),
  mutation: vi.fn(),
  sample: vi.fn(),
  sampleDirectory: vi.fn(),
  worker: vi.fn(),
  regular: vi.fn(),
  merge: vi.fn(),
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
vi.mock("./management-hq-agent-growth", async () => {
  const actual = await vi.importActual<any>("./management-hq-agent-growth");
  return {
    ...actual,
    readHqAgentGrowth: m.growth.mockImplementation((input, options) =>
      m.realGrowth
        ? actual.readHqAgentGrowth(input, options)
        : Promise.resolve(resultFor(input))
    ),
  };
});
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

// Intentionally real: shared endpoint schema, fresh authority validator,
// withHqGrowthPublication, manifest encoder/validator, and final anchor reader.
import { managementHqRouter } from "./management-hq-router";
import { createHqLiveConfig } from "./management-hq-live-config";
import {
  HqLiveError,
  HQ_LIVE_SYNC_DATASET_ID,
} from "./management-hq-live-store";
import { encodeHqLiveV2Sync } from "./management-hq-storage-v2";
import { hqOverviewHash } from "./management-hq-business-overview-store";
import { hqAgentGrowthInput } from "../shared/management-hq-agent-growth";
import examples from "./fixtures/management-hq-implemented-http-examples.json";

const fresh = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
const call = (input?: any, user: any = { ...fresh }): Promise<any> =>
  managementHqRouter
    .createCaller({ user, req: {}, res: {} } as any)
    .agentGrowth(input);
function resultFor(filters: any = { page: 0 }) {
  return {
    filters,
    page: filters.page,
    pageSize: 25,
    filteredTotal: 1,
    rows: [{ userId: 101, name: "Safe backend row" }],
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
function safeDenial(error: any, code = "PRECONDITION_FAILED") {
  expect(error).toMatchObject({ code });
  expect(error.message).not.toMatch(
    /SELECT|private_payload|customer@|secret-provider|provider\.test|token=private|offline-growth-reporting/
  );
}
function noReportingWork() {
  for (const mock of [
    m.poolFactory,
    m.liveFactory,
    m.drizzle,
    m.strong,
    m.growth,
    m.anchor,
    m.sql,
  ])
    expect(mock).not.toHaveBeenCalled();
}
function savedRow(root = m.root) {
  const state = JSON.stringify(root);
  return {
    datasetId: HQ_LIVE_SYNC_DATASET_ID,
    mode: "live",
    ownerUserId: 0,
    stateVersion: root.syncVersion,
    state,
    bytes: Buffer.byteLength(state),
  };
}

beforeEach(() => {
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
  m.authorityRows = [{ ...fresh }];
  m.reportingActors = [{ ...fresh }];
  m.agents = [];
  m.realGrowth = false;
  m.strongAvailable = true;
  m.freshRead
    .mockReset()
    .mockImplementation(async () => m.authorityRows.map(row => ({ ...row })));
  m.authorityDb = {
    select: vi.fn(() => {
      const q: any = {
        from: () => q,
        where: () => q,
        limit: (limit: number) => {
          expect(limit).toBe(2);
          return m.freshRead();
        },
      };
      return q;
    }),
  };
  m.select.mockReset().mockImplementation((selection: any) => {
    const q: any = {
      from: () => q,
      leftJoin: () => q,
      innerJoin: () => q,
      where: () => q,
      orderBy: () => q,
      groupBy: () => q,
      limit: async () =>
        Object.hasOwn(selection, "membershipTier") ? m.agents : [],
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
    m.acquire,
    m.mutation,
    m.sample,
    m.sampleDirectory,
    m.invoke,
    m.published,
    m.status,
    m.dashboard,
    m.worker,
    m.regular,
  ])
    mock.mockReset().mockImplementation(() => {
      throw new Error("Forbidden operational/network/bootstrap path");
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
      m.reportingActors.length !== 1 ||
      m.reportingActors[0].id !== id ||
      m.reportingActors[0].role !== "super_admin" ||
      m.reportingActors[0].isActive !== true ||
      m.reportingActors[0].portalStatus !== "active"
    )
      throw new HqLiveError("AUTH_DENIED");
  });
  m.drizzle.mockReset().mockImplementation(pool => {
    expect(pool).toBe(m.pool);
    return m.db;
  });
  m.liveStore.mockReset().mockReturnValue({ savedOnly: true });
  m.liveFactory.mockReset().mockImplementation(() => ({
    readPublished: m.published,
    getStatus: m.status,
    getDashboardStatus: m.dashboard,
    invoke: m.invoke,
    ...(m.strongAvailable ? { readOverviewPublication: m.strong } : {}),
  }));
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
  m.state = {
    wireVersion: "1.0.0",
    version: 1,
    scope,
    resumeCursor: body.resumeCursor,
    entities: {},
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
      counts: { bookingCount: 0, businessCount: 0 },
    },
  };
  m.root = encodeHqLiveV2Sync(
    { version: 1, published: m.state, stage: null },
    createHqLiveConfig().sourceFingerprint()!
  ).manifest;
  m.snapshot = {
    state: m.state,
    syncVersion: m.root.syncVersion,
    manifestHash: hqOverviewHash(m.root),
    publishedSkeletonHash: hqOverviewHash(m.root.sync.published),
    publishedGroupsHash: hqOverviewHash(
      m.root.groups.filter((g: any) => g.part === "published")
    ),
  };
  m.strong.mockReset().mockImplementation(async () => m.snapshot);
  m.sql.mockReset().mockImplementation(async () => [[savedRow()], []]);
  m.growth.mockReset().mockImplementation(async input => resultFor(input));
  m.merge.mockReset().mockResolvedValue(null);
});
afterEach(() => {
  for (const mock of [
    m.rawPool,
    m.nativePool,
    m.nativeConnection,
    m.network,
    m.acquire,
    m.mutation,
    m.sample,
    m.sampleDirectory,
    m.invoke,
    m.published,
    m.status,
    m.dashboard,
    m.worker,
    m.regular,
  ])
    expect(mock).not.toHaveBeenCalled();
  for (const [sql, values] of m.sql.mock.calls) {
    expect(sql).toMatch(/^SELECT /);
    expect(sql).toContain("WHERE datasetId = ?");
    expect(sql).toContain("LIMIT 1");
    expect(sql).not.toMatch(
      /FOR UPDATE|INSERT|UPDATE |DELETE|CREATE|ALTER|DROP/
    );
    expect(values).toEqual([HQ_LIVE_SYNC_DATASET_ID]);
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("actual agentGrowth router authority and strict input", () => {
  it("rejects anonymous access before application DB, pool or report work", async () => {
    await expect(call(undefined, null)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(m.getDb).not.toHaveBeenCalled();
    noReportingWork();
  });
  it.each(["admin", "staff", "business_staff"])(
    "rejects %s sessions without borrowing fresh super-admin authority",
    async role => {
      await expect(call({}, { ...fresh, role })).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "Active Super Admin access required.",
      });
      expect(m.freshRead).not.toHaveBeenCalled();
      noReportingWork();
    }
  );
  it("rejects revoked, deleted, inactive, ambiguous and mismatched fresh actors", async () => {
    for (const rows of [
      [],
      [{ ...fresh, isActive: false }],
      [{ ...fresh, role: "admin" }],
      [{ ...fresh, portalStatus: "suspended" }],
      [{ ...fresh, id: 48 }],
      [fresh, fresh],
    ]) {
      m.authorityRows = rows;
      await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    noReportingWork();
  });
  it("rejects nonpositive, fractional and unsafe ctx IDs before selecting authority", async () => {
    for (const id of [0, -1, 47.5, Number.MAX_SAFE_INTEGER + 1])
      await expect(call({}, { ...fresh, id })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    expect(m.freshRead).not.toHaveBeenCalled();
    noReportingWork();
  });
  it("fails closed when current authority DB is absent", async () => {
    m.getDb.mockResolvedValue(null);
    await expect(call()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Management HQ access could not be verified.",
    });
    noReportingWork();
  });
  it.each([
    ["read off", { HQ_LIVE_READ_ENABLED: "false" }],
    [
      "both off",
      { HQ_LIVE_READ_ENABLED: "false", HQ_LIVE_SYNC_ENABLED: "false" },
    ],
    [
      "sample mode",
      {
        HQ_LIVE_READ_ENABLED: "false",
        HQ_LIVE_SYNC_ENABLED: "false",
        HQ_SAMPLE_PILOT_DISABLED: "0",
      },
    ],
    ["missing live configuration", { HQ_ORBIT_REPORTING_API_KEY: undefined }],
  ])(
    "never reads growth or substitutes samples with %s",
    async (_label, changed) => {
      for (const [key, value] of Object.entries(changed))
        vi.stubEnv(key, value);
      safeDenial(await call().catch(error => error));
      expect(m.liveFactory).not.toHaveBeenCalled();
      expect(m.growth).not.toHaveBeenCalled();
      expect(m.strong).not.toHaveBeenCalled();
    }
  );
  it("rejects extra URL/source/key/actor/cursor controls using the real strict schema", async () => {
    for (const extra of [
      { url: "https://evil.test" },
      { sourceUrl: "https://evil.test" },
      { apiKey: "private" },
      { actorId: 48 },
      { cursor: "raw-private-cursor" },
      { state: {} },
      { year: 2026 },
    ])
      await expect(call({ ...extra })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    noReportingWork();
  });
  it("rejects out-of-range or noninteger pages without coercion", async () => {
    for (const page of [-1, 200, 1.5, "1", null, Number.MAX_SAFE_INTEGER])
      await expect(call({ page })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    noReportingWork();
  });
  it("rejects impossible or reversed joined dates", async () => {
    for (const input of [
      { joinedFrom: "2026-02-30" },
      { joinedTo: "2026-13-01" },
      { joinedFrom: "2026-2-01" },
      { joinedFrom: "2026-11-02", joinedTo: "2026-11-01" },
    ])
      await expect(call(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noReportingWork();
  });
  it("bounds search, membership choices and segment names", async () => {
    for (const input of [
      { search: "x".repeat(101) },
      { search: "private\u0000value" },
      { membershipTiers: Array.from({ length: 21 }, () => "tier") },
      { membershipStatuses: [""] },
      { segment: "inactive" },
    ])
      await expect(call(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noReportingWork();
  });
});

describe("actual growth publication and read-only pool wiring", () => {
  it("defaults omitted and empty inputs to page zero with no invented filters", async () => {
    expect(createHqLiveConfig().status()).toMatchObject({
      configured: true,
      readEnabled: true,
      syncEnabled: true,
      intervalSeconds: 300,
      freshnessSeconds: 900,
    });
    await call();
    await call({});
    expect(m.growth.mock.calls.map(([input]) => input)).toEqual([
      { page: 0 },
      { page: 0 },
    ]);
    expect(m.growth.mock.calls[0][1].guard).not.toBe(
      m.growth.mock.calls[1][1].guard
    );
  });
  it("passes normalized explicit filters and inclusive page boundary unchanged", async () => {
    const input = {
      page: 199,
      search: "  Alex  ",
      membershipTiers: [" business_class "],
      membershipStatuses: ["active"],
      joinedFrom: "2024-02-29",
      joinedTo: "2026-12-01",
      segment: "growing",
    };
    const filters = hqAgentGrowthInput.parse(input);
    expect(await call(input)).toEqual(resultFor(filters));
    expect(m.growth.mock.calls[0][0]).toEqual(filters);
  });
  it("shares one isolated pool across Drizzle, source store and final root; shares DB and guarded directory with backend", async () => {
    vi.stubEnv("HQ_LIVE_FRESHNESS_SECONDS", "600");
    const result = await call();
    expect(result).toEqual(resultFor());
    expect(m.poolFactory).toHaveBeenCalledOnce();
    expect(m.drizzle).toHaveBeenCalledOnce();
    expect(m.drizzle).toHaveBeenCalledWith(m.pool);
    const liveOptions = m.liveFactory.mock.calls[0][0];
    const store = liveOptions.createStore(liveOptions.config);
    expect(store).toEqual({ savedOnly: true });
    expect(m.liveStore).toHaveBeenCalledWith(m.pool, liveOptions.config, {
      cooperativeGuard: liveOptions.controlledCatchupGuard,
    });
    const deps = m.growth.mock.calls[0][1];
    expect(Object.keys(deps).sort()).toEqual([
      "db",
      "directory",
      "freshnessTargetSeconds",
      "guard",
      "state",
    ]);
    expect(deps.state).toBe(m.state);
    expect(deps.db).toBe(m.db);
    expect(deps.db).not.toBe(m.authorityDb);
    expect(deps.freshnessTargetSeconds).toBe(600);
    expect(m.directory).toHaveBeenCalledOnce();
    expect(m.directory).toHaveBeenCalledWith(
      m.db,
      expect.any(Function),
      deps.guard
    );
    expect(m.mergeResolver).toHaveBeenCalledOnce();
    expect(m.mergeResolver).toHaveBeenCalledWith(m.pool, deps.guard);
    expect(m.directory.mock.calls[0][1]).toBe(
      m.mergeResolver.mock.results[0].value
    );
    expect(m.merge).not.toHaveBeenCalled();
    expect(m.memoize).toHaveBeenCalledWith(
      m.directory.mock.results[0].value,
      deps.guard
    );
    expect(deps.directory).toBe(m.memoize.mock.results[0].value);
    expect(deps.guard).toBeTypeOf("function");
    await expect(deps.guard()).rejects.toThrow("HQ_GROWTH_REQUEST_SETTLED");
    expect(m.anchor).toHaveBeenCalledWith(
      m.pool,
      createHqLiveConfig().sourceFingerprint()
    );
    expect(m.strong).toHaveBeenCalledOnce();
    expect(m.sql).toHaveBeenCalledOnce();
    expect(m.strong.mock.invocationCallOrder[0]).toBeLessThan(
      m.growth.mock.invocationCallOrder[0]
    );
    expect(m.growth.mock.invocationCallOrder[0]).toBeLessThan(
      m.anchor.mock.invocationCallOrder[0]
    );
    expect(m.poolActor.mock.calls.map(([, id]) => id)).toEqual([47, 47]);
  });
  it("real backend returns only whitelisted growth facts, not source or CRM private fields", async () => {
    const actual = await vi.importActual<any>("./management-hq-agent-growth");
    m.growth.mockImplementation(actual.readHqAgentGrowth);
    m.agents = [
      {
        userId: 101,
        name: "Public agent name",
        uniqueAgentId: "JLT0101",
        membershipTier: "business_class",
        membershipStatus: "active",
        portalStatus: "active",
        isActive: true,
        dateJoined: "2026-01-02",
        trainingStage: "Training",
        email: "customer@example.test",
        privateNotes: PRIVATE_ERROR,
        passwordHash: "private-hash",
      },
    ];
    m.state.privatePayload = PRIVATE_ERROR;
    const result = await call();
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      userId: 101,
      name: "Public agent name",
      crmHref: "/crm/agents?agent=101",
      counts: { availableHistory: 0 },
    });
    expect(Object.keys(result).sort()).toEqual([
      "currentContextAsOf",
      "filteredTotal",
      "filters",
      "limitations",
      "mapping",
      "page",
      "pageSize",
      "rows",
      "segmentCounts",
      "source",
      "windows",
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /private_payload|customer@|private-hash|passwordHash|privateNotes|resumeCursor|seqProofs|canonicalPayload/
    );
    expect(result).not.toHaveProperty("state");
    expect(result).not.toHaveProperty("db");
    expect(m.strong).toHaveBeenCalledOnce();
    expect(m.sql).toHaveBeenCalledOnce();
  });
  it("no publication is unavailable rather than zero observations or cached growth", async () => {
    m.strong.mockResolvedValue(null);
    safeDenial(await call().catch(error => error));
    expect(m.growth).not.toHaveBeenCalled();
    expect(m.sql).not.toHaveBeenCalled();
  });
  it("missing strong publication capability never falls back to weak status or readPublished", async () => {
    m.strongAvailable = false;
    safeDenial(await call().catch(error => error));
    expect(m.growth).not.toHaveBeenCalled();
  });
  it("real final manifest pin rejects a publication replaced while the builder awaited", async () => {
    m.growth.mockImplementation(async input => {
      const state = structuredClone(m.state);
      state.version++;
      m.root = encodeHqLiveV2Sync(
        { version: 2, published: state, stage: null },
        createHqLiveConfig().sourceFingerprint()!
      ).manifest;
      return resultFor(input);
    });
    const error = await call().catch(error => error);
    safeDenial(error);
    expect(error.message).toBe(SAFE_MESSAGE);
    expect(m.strong).toHaveBeenCalledOnce();
    expect(m.anchor).toHaveBeenCalledOnce();
  });
  it("malformed final root is denied despite a successful backend result", async () => {
    m.sql.mockResolvedValue([
      [{ ...savedRow(), state: "{private_payload" }],
      [],
    ]);
    const error = await call().catch(error => error);
    safeDenial(error);
    expect(error.message).toBe(SAFE_MESSAGE);
  });
  it.each(["strong source read", "CRM reader", "final root read"])(
    "sanitizes %s failures including arbitrary provider TRPCErrors",
    async phase => {
      const target =
        phase === "strong source read"
          ? m.strong
          : phase === "CRM reader"
            ? m.growth
            : m.sql;
      target.mockRejectedValue(
        new TRPCError({ code: "BAD_REQUEST", message: PRIVATE_ERROR })
      );
      const error = await call().catch(error => error);
      safeDenial(error);
      expect(error.message).toBe(SAFE_MESSAGE);
    }
  );
});

describe("growth guarded awaits and permanent request denials", () => {
  it("latches every observed raw settings and DB drift even after restoration", async () => {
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
    ];
    for (const [key, changed] of drifts) {
      const original = process.env[key],
        started = deferred<void>(),
        held = deferred<void>();
      let first: unknown, second: unknown;
      m.growth.mockImplementation(async (input, { guard }) => {
        await guard();
        started.resolve();
        await held.promise;
        vi.stubEnv(key, changed);
        try {
          await guard();
        } catch (error) {
          first = error;
        }
        vi.stubEnv(key, original);
        try {
          await guard();
        } catch (error) {
          second = error;
        }
        return resultFor(input);
      });
      const result = call().catch(error => error);
      await started.promise;
      held.resolve();
      safeDenial(await result);
      expect(first).toBeDefined();
      expect(second).toBe(first);
      expect(process.env[key]).toBe(original);
    }
    expect(m.anchor).not.toHaveBeenCalled();
  });
  it.each([null, undefined])(
    "latches a caught %s guard rejection even when fresh authority immediately recovers",
    async denial => {
      let first = false,
        second = false;
      m.growth.mockImplementation(async (input, { guard }) => {
        await guard();
        m.freshRead.mockRejectedValueOnce(denial);
        try {
          await guard();
        } catch (error) {
          first = true;
          expect(error).toBe(denial);
        }
        try {
          await guard();
        } catch (error) {
          second = true;
          expect(error).toBe(denial);
        }
        return resultFor(input);
      });
      const error = await call().catch(error => error);
      safeDenial(error);
      expect(error.message).toBe(SAFE_MESSAGE);
      expect(first).toBe(true);
      expect(second).toBe(true);
      expect(m.anchor).not.toHaveBeenCalled();
    }
  );
  it("fresh final authority suppresses held rows, including when failed backend work contains private details", async () => {
    for (const reject of [false, true]) {
      const started = deferred<void>(),
        held = deferred<any>();
      m.authorityRows = [{ ...fresh }];
      m.growth.mockImplementation(async () => {
        started.resolve();
        return held.promise;
      });
      const result = call().catch(error => error);
      await started.promise;
      m.authorityRows = [{ ...fresh, role: "admin" }];
      if (reject) held.reject(new Error(PRIVATE_ERROR));
      else held.resolve(resultFor());
      safeDenial(await result, "FORBIDDEN");
    }
  });
  it("checks exact current reporting-pool actor again at final settlement", async () => {
    m.sql.mockImplementation(async () => {
      m.reportingActors = [{ ...fresh, id: 48 }];
      return [[savedRow()], []];
    });
    const error = await call().catch(error => error);
    safeDenial(error);
    expect(error.message).toBe(SAFE_MESSAGE);
    expect(m.poolActor.mock.calls.map(([, id]) => id)).toEqual([47, 47]);
  });
  it("cannot borrow a different ctx actor after successful held work", async () => {
    const actor = { ...fresh },
      started = deferred<void>(),
      held = deferred<any>();
    m.growth.mockImplementation(async () => {
      started.resolve();
      return held.promise;
    });
    const result = call({}, actor).catch(error => error);
    await started.promise;
    actor.id = 48;
    held.resolve(resultFor());
    safeDenial(await result, "FORBIDDEN");
  });
});
