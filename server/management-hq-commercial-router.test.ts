import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const DATABASE_MARKER = "offline-commercial-reporting-binding-v1";
const SOURCE_BASE = "https://orbit.thejltgroup.co.uk/api/management-hq";
const CLOCK = "2026-12-04T12:00:00.000Z";
const PRIVATE =
  "SELECT private_payload customer@example.test secret-provider-key";
const m = vi.hoisted(() => ({
  authorityRows: [] as any[],
  reportingRows: [] as any[],
  people: [] as any[],
  authorityDb: null as any,
  db: null as any,
  pool: null as any,
  state: null as any,
  root: null as any,
  snapshot: null as any,
  strongAvailable: true,
  dashboardAvailable: true,
  getDb: vi.fn(),
  rawPool: vi.fn(),
  fresh: vi.fn(),
  select: vi.fn(),
  nativePool: vi.fn(),
  nativeConnection: vi.fn(),
  network: vi.fn(),
  mutation: vi.fn(),
  acquire: vi.fn(),
  startup: vi.fn(),
  poolFactory: vi.fn(),
  poolActor: vi.fn(),
  drizzle: vi.fn(),
  liveFactory: vi.fn(),
  liveStore: vi.fn(),
  strong: vi.fn(),
  dashboard: vi.fn(),
  published: vi.fn(),
  status: vi.fn(),
  invoke: vi.fn(),
  reader: vi.fn(),
  directory: vi.fn(),
  memoize: vi.fn(),
  mergeResolver: vi.fn(),
  anchor: vi.fn(),
  sql: vi.fn(),
  sample: vi.fn(),
  sampleDirectory: vi.fn(),
  worker: vi.fn(),
  regular: vi.fn(),
  globalMerge: vi.fn(),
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
vi.mock("./management-hq-background-pool", () => ({
  assertHqBackgroundDatabaseBinding: m.startup,
  getHqBackgroundPool: m.poolFactory,
  requireHqBackgroundActor: m.poolActor,
}));
vi.mock("./management-hq-background", () => ({
  createHqBackgroundCoordinator: m.worker,
}));
vi.mock("./management-hq-regular-updates", () => ({
  createHqRegularUpdatesController: m.regular,
}));
vi.mock("./management-hq-store", async () => ({
  ...(await vi.importActual<any>("./management-hq-store")),
  createHqSampleStore: m.sample,
}));
vi.mock("./management-hq-implemented-fixtures", async () => ({
  ...(await vi.importActual<any>("./management-hq-implemented-fixtures")),
  createHqImplementedSampleDirectory: m.sampleDirectory,
}));
vi.mock("./management-hq-live-service", async () => ({
  ...(await vi.importActual<any>("./management-hq-live-service")),
  createHqLiveService: m.liveFactory,
}));
vi.mock("./management-hq-live-store", async () => ({
  ...(await vi.importActual<any>("./management-hq-live-store")),
  createHqLiveStore: m.liveStore,
}));
vi.mock("./management-hq-commercial-breakdown", async () => {
  const actual = await vi.importActual<any>(
    "./management-hq-commercial-breakdown"
  );
  return {
    ...actual,
    readHqCommercialBreakdown: m.reader.mockImplementation(
      actual.readHqCommercialBreakdown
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
vi.mock("./agent-merge-identity", () => ({
  getAgentMergeTarget: m.globalMerge,
}));

// No web bootstrap: actual router caller, authority validator, schemas, reader,
// financial engine, strict existing-person directory and final manifest pin.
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
import { validateHqCommercialBreakdown } from "../shared/management-hq-commercial";
import examples from "./fixtures/management-hq-implemented-http-examples.json";
const actor = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
const caller = (user: any = { ...actor }) =>
  managementHqRouter.createCaller({ user, req: {}, res: {} } as any);
const call = (
  input: any = { year: 2026, month: 12 },
  user: any = { ...actor }
): Promise<any> => caller(user).commercialBreakdown(input);
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => {
    resolve = yes;
  });
  return { promise, resolve };
}
function safe(error: any, code = "PRECONDITION_FAILED") {
  expect(error).toMatchObject({ code });
  expect(error.message).not.toMatch(
    /private_payload|customer@|secret-provider|SELECT|offline-commercial/
  );
}
function noSource() {
  for (const spy of [
    m.poolFactory,
    m.liveFactory,
    m.strong,
    m.reader,
    m.directory,
    m.anchor,
    m.sql,
  ])
    expect(spy).not.toHaveBeenCalled();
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
function pin(state: any = m.state, syncVersion = state.version) {
  m.root = encodeHqLiveV2Sync(
    { version: syncVersion, published: state, stage: null },
    createHqLiveConfig().sourceFingerprint()!
  ).manifest;
  m.snapshot = {
    state,
    syncVersion: m.root.syncVersion,
    manifestHash: hqOverviewHash(m.root),
    publishedSkeletonHash: hqOverviewHash(m.root.sync.published),
    publishedGroupsHash: hqOverviewHash(
      m.root.groups.filter((g: any) => g.part === "published")
    ),
  };
}
function source(count = 1, resolved = false) {
  const body = structuredClone(examples.beforeAmendment.body);
  const entities: Record<string, any> = {};
  m.people = [];
  for (let id = 1; id <= count; id++) {
    const p: any = structuredClone(body.items[0].payload);
    const tenant = resolved ? 90052 + id : 90052;
    p.orbitBookingId = id;
    p.bookingRef = `OFFLINE-${id}`;
    p.orbitTenantId = tenant;
    p.bookedOn = "2026-12-02";
    Object.assign(p.dates, {
      bookedOn: p.bookedOn,
      managementDate: p.bookedOn,
      month: "2026-12",
    });
    if (resolved) {
      const member = {
        id: 120051 + id,
        tenantId: tenant,
        role: "owner",
        isActive: true,
        jltAgentId: `SYN-${id}`,
        jltOpenId: null,
      };
      Object.assign(p.identity, {
        orbitTenantId: tenant,
        ownerTenantUserId: member.id,
        memberJltAgentId: member.jltAgentId,
        memberJltOpenId: null,
        ownerCandidates: [member],
        members: [member],
        assignedStaff: {
          orbitTenantUserId: null,
          status: "unassigned",
          jltAgentId: null,
          jltOpenId: null,
          role: null,
          isActive: null,
          sourceOnly: true,
          portalVerified: false,
        },
      });
      p.assignedTenantUserId = null;
      m.people.push({
        id: 100 + id,
        userId: 100 + id,
        name: `Existing owner ${id}`,
        role: "agent",
        uniqueAgentId: `SYN-${id}`,
      });
    }
    for (const product of p.products) {
      product.supplierId = id;
      product.supplierName = `Supplier ${id}`;
    }
    const booking = validateHqWireEntity({
      entityType: "booking",
      entityId: id,
      revision: 1,
      payload: p,
    } as any);
    entities[`booking:${id}`] = {
      entity: booking,
      canonicalPayload: canonicalHqJson(booking),
      absent: false,
    };
    const business = validateHqWireEntity({
      entityType: "business",
      entityId: tenant,
      revision: 1,
      payload: {
        orbitTenantId: tenant,
        isActive: true,
        account: {
          businessName: `Offline business ${tenant}`,
          accountType: "real",
        },
        identity: p.identity,
        configuredCardFeeRates: {},
        membershipHistoryAvailable: false,
        portalMembershipJoinDate: null,
      },
    } as any);
    entities[`business:${tenant}`] = {
      entity: business,
      canonicalPayload: canonicalHqJson(business),
      absent: false,
    };
  }
  m.state = {
    wireVersion: "1.0.0",
    version: 1,
    scope: body.scope,
    resumeCursor: body.resumeCursor,
    entities,
    seqProofs: {},
    metadata: {
      generationId: 1,
      projectionVersion: "1.0.0",
      scope: body.scope,
      sourceObservationWindow: { from: "2026-12-04T11:59:59.000Z", to: CLOCK },
      publishedAt: CLOCK,
      expiresAt: "2026-12-05T12:00:00.000Z",
      changeUpper: 1,
      sourceAgeSeconds: 0,
      freshnessTargetSeconds: 900,
      stale: false,
      consistency: body.consistency,
      counts: { bookingCount: count, businessCount: resolved ? count : 1 },
    },
  };
  pin();
}
function params(value: any): any[] {
  if (!value || typeof value !== "object") return [];
  if (
    Object.hasOwn(value, "value") &&
    (typeof value.value === "string" || typeof value.value === "number")
  )
    return [value.value];
  return Array.isArray(value.queryChunks)
    ? value.queryChunks.flatMap(params)
    : [];
}
const forbidden = () => [
  m.rawPool,
  m.nativePool,
  m.nativeConnection,
  m.network,
  m.mutation,
  m.acquire,
  m.sample,
  m.sampleDirectory,
  m.published,
  m.status,
  m.invoke,
  m.worker,
  m.regular,
  m.globalMerge,
];
beforeEach(async () => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    expect(process.env[key]).toBeUndefined();
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(CLOCK));
  for (const [key, value] of Object.entries({
    NODE_ENV: "test",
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
  }))
    vi.stubEnv(key, value);
  m.authorityRows = [{ ...actor }];
  m.reportingRows = [{ ...actor }];
  m.strongAvailable = true;
  m.dashboardAvailable = true;
  m.fresh
    .mockReset()
    .mockImplementation(async () => m.authorityRows.map(row => ({ ...row })));
  m.authorityDb = {
    select: () => {
      const q: any = {
        from: () => q,
        where: () => q,
        limit: (limit: number) => {
          expect(limit).toBe(2);
          return m.fresh();
        },
      };
      return q;
    },
  };
  m.select.mockReset().mockImplementation((selection: any) => {
    let where: any;
    const q: any = {
      from: () => q,
      leftJoin: () => q,
      where: (predicate: any) => {
        where = predicate;
        return q;
      },
      limit: async (limit: number) => {
        expect(limit).toBe(2);
        const id = params(where)[0];
        const person = m.people.find(p =>
          Object.hasOwn(selection, "name")
            ? p.id === id
            : Object.hasOwn(selection, "openId")
              ? p.openId === id
              : p.uniqueAgentId === id
        );
        return person ? [{ ...person }] : [];
      },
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
  for (const spy of forbidden())
    spy.mockReset().mockImplementation(() => {
      throw Error("Forbidden real database/provider/mutation/bootstrap path");
    });
  vi.stubGlobal("fetch", m.network);
  m.pool = { execute: m.sql, getConnection: m.acquire };
  m.startup.mockReset().mockImplementation(() => {
    if (process.env.DATABASE_URL !== DATABASE_MARKER)
      throw new HqLiveError("STORE_UNAVAILABLE");
  });
  m.poolFactory.mockReset().mockImplementation(() => {
    m.startup();
    return m.pool;
  });
  m.poolActor.mockReset().mockImplementation(async (pool, id) => {
    expect(pool).toBe(m.pool);
    const rows = m.reportingRows;
    if (
      rows.length !== 1 ||
      rows[0].id !== id ||
      rows[0].role !== "super_admin" ||
      rows[0].isActive !== true ||
      rows[0].portalStatus !== "active"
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
    invoke: m.invoke,
    ...(m.strongAvailable ? { readOverviewPublication: m.strong } : {}),
    ...(m.dashboardAvailable ? { getDashboardStatus: m.dashboard } : {}),
  }));
  m.strong.mockReset().mockImplementation(async () => m.snapshot);
  m.dashboard.mockReset().mockResolvedValue({
    hasPublished: true,
    stateVersion: 99,
    health: "ok",
    stageStatus: null,
    progress: null,
    lastSuccessfulCheckAt: CLOCK,
    lastPublishedAt: CLOCK,
  });
  m.sql
    .mockReset()
    .mockImplementation(async (sql: string) =>
      sql.includes("agent_record_merges") ? [[], []] : [[savedRow()], []]
    );
  const actual = await vi.importActual<any>(
    "./management-hq-commercial-breakdown"
  );
  m.reader.mockReset().mockImplementation(actual.readHqCommercialBreakdown);
  source();
});
afterEach(() => {
  for (const spy of forbidden()) expect(spy).not.toHaveBeenCalled();
  for (const [sql, values] of m.sql.mock.calls) {
    expect(sql).toMatch(/^SELECT /);
    expect(sql).not.toMatch(
      /FOR UPDATE|INSERT|UPDATE |DELETE|CREATE|ALTER|DROP/
    );
    if (sql.includes("management_hq_datasets")) {
      expect(sql).toContain("WHERE datasetId = ?");
      expect(sql).toContain("LIMIT 1");
      expect(values).toEqual([HQ_LIVE_SYNC_DATASET_ID]);
    } else expect(sql).toContain("agent_record_merges LIMIT 5001");
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("commercialBreakdown actual protected strict route", () => {
  it("caller construction and unrelated access query do not start commercial source work", async () => {
    const c = caller();
    noSource();
    await c.portalAccess();
    noSource();
  });
  it("anonymous access is denied before authority DB or reporting work", async () => {
    await expect(call(undefined, null)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(m.getDb).not.toHaveBeenCalled();
    noSource();
  });
  it.each(["admin", "agent", "staff", "business_staff"])(
    "%s sessions cannot borrow fresh super-admin authority",
    async role => {
      await expect(call(undefined, { ...actor, role })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(m.fresh).not.toHaveBeenCalled();
      noSource();
    }
  );
  it.each(
    [
      [],
      [{ ...actor, isActive: false }],
      [{ ...actor, role: "admin" }],
      [{ ...actor, portalStatus: "suspended" }],
      [{ ...actor, id: 99 }],
      [actor, actor],
    ].map(rows => ({ rows }))
  )("rejects invalid fresh authority $rows", async ({ rows }) => {
    m.authorityRows = rows;
    await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
    noSource();
  });
  it.each([
    { year: 1999, month: 12 },
    { year: 2101, month: 12 },
    { year: 2026, month: 0 },
    { year: 2026, month: 13 },
    { year: 2026.5, month: 12 },
    { year: "2026", month: 12 },
    { year: 2026, month: "12" },
    { year: 2026 },
    { year: 2026, month: 12, actorId: 99 },
    { year: 2026, month: 12, sourceUrl: "https://untrusted.test" },
    { year: 2026, month: 12, cursor: "raw" },
    { year: 2026, month: 12, page: 1 },
  ])("strict input rejects %j before source work", async input => {
    await expect(call(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    noSource();
  });
  it.each(["false", "TRUE"])(
    "read approval %s prevents source reads and sample fallback",
    async flag => {
      vi.stubEnv("HQ_LIVE_READ_ENABLED", flag);
      safe(await call().catch(e => e));
      expect(m.liveFactory).not.toHaveBeenCalled();
      expect(m.reader).not.toHaveBeenCalled();
    }
  );
  it("missing credentials cannot fall back to a sample report", async () => {
    vi.stubEnv("HQ_ORBIT_REPORTING_API_KEY", undefined);
    safe(await call().catch(e => e));
    expect(m.reader).not.toHaveBeenCalled();
  });
  it("requires the same active actor in the isolated reporting pool", async () => {
    m.reportingRows = [{ ...actor, id: 99 }];
    safe(await call().catch(e => e));
    expect(m.reader).not.toHaveBeenCalled();
  });
  it("requires a strong source capability rather than weak status or readPublished", async () => {
    m.strongAvailable = false;
    safe(await call().catch(e => e));
    expect(m.reader).not.toHaveBeenCalled();
  });
  it("no durable publication is unavailable, not a fabricated empty breakdown", async () => {
    m.strong.mockResolvedValue(null);
    safe(await call().catch(e => e));
    expect(m.reader).not.toHaveBeenCalled();
  });
  it("missing advisory status cannot certify a source", async () => {
    m.dashboardAvailable = false;
    safe(await call().catch(e => e));
    expect(m.reader).not.toHaveBeenCalled();
  });
});

describe("commercialBreakdown actual publication, directory and bounded projection", () => {
  it("uses one pinned source and request-owned strict directory on the isolated pool without provider/control writes", async () => {
    const result = await call();
    expect(result.status).toBe("available");
    expect(validateHqCommercialBreakdown(result, 2026, 12)).toBeDefined();
    expect(result).toMatchObject({
      activeBookings: 1,
      unresolvedActiveBookings: 1,
      shownLimit: 10,
      owners: [],
      supplierGroups: 1,
    });
    expect(m.poolFactory).toHaveBeenCalledOnce();
    expect(m.drizzle).toHaveBeenCalledWith(m.pool);
    expect(m.strong).toHaveBeenCalledOnce();
    expect(m.dashboard).toHaveBeenCalledOnce();
    const options = m.reader.mock.calls[0][1];
    expect(options.state).toBe(m.state);
    expect(options.now().toISOString()).toBe(CLOCK);
    expect(options.source).toMatchObject({
      publishedVersion: 1,
      generationId: 1,
      observedTo: CLOCK,
      publishedAt: CLOCK,
      sourceAgeSeconds: 0,
      historyCoverage: "unknown",
    });
    expect(m.directory).toHaveBeenCalledWith(
      m.db,
      m.mergeResolver.mock.results[0].value,
      options.guard
    );
    expect(m.mergeResolver).toHaveBeenCalledWith(m.pool, options.guard);
    expect(m.memoize).toHaveBeenCalledWith(
      m.directory.mock.results[0].value,
      options.guard
    );
    expect(options.directory).toBe(m.memoize.mock.results[0].value);
    expect(m.anchor).toHaveBeenCalledWith(
      m.pool,
      createHqLiveConfig().sourceFingerprint()
    );
    expect(m.poolActor.mock.calls.map(([, id]) => id)).toEqual([47, 47]);
    const liveOptions = m.liveFactory.mock.calls[0][0];
    expect(liveOptions.createStore(liveOptions.config)).toEqual({
      savedOnly: true,
    });
    expect(m.liveStore).toHaveBeenCalledWith(m.pool, liveOptions.config, {
      cooperativeGuard: liveOptions.controlledCatchupGuard,
    });
    await expect(options.guard()).rejects.toThrow(
      "HQ_COMMERCIAL_REQUEST_SETTLED"
    );
  });
  it("real strict existing-person lookup and engine return top ten owners/suppliers, never raw source or private CRM fields", async () => {
    source(12, true);
    for (const person of m.people)
      Object.assign(person, {
        email: "customer@example.test",
        privateNotes: PRIVATE,
      });
    const result = await call();
    expect(result.status).toBe("available");
    expect(result).toMatchObject({
      activeBookings: 12,
      unresolvedActiveBookings: 0,
      ownerGroups: 12,
      supplierGroups: 12,
      shownLimit: 10,
    });
    expect(result.owners).toHaveLength(10);
    expect(result.suppliers).toHaveLength(10);
    expect(result.owners[0]).toMatchObject({
      userId: 101,
      name: "Existing owner 1",
      attribution: "provisional_current_owner",
      bookingCount: 1,
      grossSales: { knownSum: "10000.00" },
      grossProfit: { knownSum: "1500.00" },
      averageBookingValue: "10000.00",
    });
    expect(JSON.stringify(result)).not.toMatch(
      /customer@|privateNotes|private_payload|resumeCursor|canonicalPayload|seqProofs|password|email/
    );
    expect(
      m.sql.mock.calls.filter(([sql]) => sql.includes("agent_record_merges"))
    ).toHaveLength(1);
    expect(m.directory).toHaveBeenCalledOnce();
    expect(m.memoize).toHaveBeenCalledOnce();
    expect(m.strong).toHaveBeenCalledOnce();
  });
  it("normal subsecond server clocks retain valid integer source age and do not blank a verified breakdown", async () => {
    vi.setSystemTime(new Date("2026-12-04T12:00:01.375Z"));
    const result = await call();
    expect(result.status).toBe("available");
    expect(result.calculatedAt).toBe("2026-12-04T12:00:01.375Z");
    expect(result.source.sourceAgeSeconds).toBe(1);
    expect(validateHqCommercialBreakdown(result, 2026, 12)).toBeDefined();
  });
  it("status reports updates but cannot replace source version, financial values or freshness with its newer clocks", async () => {
    m.dashboard.mockResolvedValue({
      hasPublished: true,
      stateVersion: 99,
      health: "progress",
      stageStatus: "running",
      progress: {},
      lastPublishedAt: CLOCK,
    });
    m.state.metadata.sourceObservationWindow = {
      from: "2026-11-22T11:59:59.000Z",
      to: "2026-11-22T12:00:00.000Z",
    };
    m.state.metadata.publishedAt = "2026-11-22T12:00:00.000Z";
    m.state.metadata.stale = true;
    pin();
    const result = await call();
    expect(result.status).toBe("available");
    expect(result.source).toMatchObject({
      publishedVersion: 1,
      generationId: 1,
      publishedAt: "2026-11-22T12:00:00.000Z",
      stale: true,
      updateState: "updating",
    });
    expect(result.source.sourceAgeSeconds).toBeGreaterThan(900);
    expect(result.activeBookings).toBe(1);
  });
  it("accepts staging/root sync-version movement while the exact old committed publication remains coherent", async () => {
    const actual = await vi.importActual<any>(
      "./management-hq-commercial-breakdown"
    );
    m.reader.mockImplementation(async (input, options) => {
      const result = await actual.readHqCommercialBreakdown(input, options);
      pin(m.state, 2);
      return result;
    });
    const result = await call();
    expect(result.status).toBe("available");
    expect(result.source.publishedVersion).toBe(1);
    expect(m.root.syncVersion).toBe(2);
    expect(m.anchor).toHaveBeenCalledOnce();
  });
  it("rejects source-anchor replacement during held detail work instead of returning mixed old rows", async () => {
    const started = deferred<void>(),
      held = deferred<void>();
    const actual = await vi.importActual<any>(
      "./management-hq-commercial-breakdown"
    );
    m.reader.mockImplementation(async (input, options) => {
      started.resolve();
      await held.promise;
      return actual.readHqCommercialBreakdown(input, options);
    });
    const result = call().catch(e => e);
    await started.promise;
    const replacement = structuredClone(m.state);
    replacement.version = 2;
    replacement.metadata.generationId = 2;
    pin(replacement);
    held.resolve();
    safe(await result);
    expect(m.anchor).toHaveBeenCalledOnce();
  });
  it("rejects malformed final manifest after otherwise valid reader work", async () => {
    m.sql.mockResolvedValue([
      [{ ...savedRow(), state: "{private_payload" }],
      [],
    ]);
    safe(await call().catch(e => e));
    expect(m.reader).toHaveBeenCalledOnce();
  });
  it.each(["strong", "dashboard", "reader", "sql"] as const)(
    "sanitizes private %s failures without source fallback",
    async phase => {
      m[phase].mockRejectedValue(
        new TRPCError({ code: "BAD_REQUEST", message: PRIVATE })
      );
      safe(await call().catch(e => e));
    }
  );
});

describe("commercialBreakdown permanent authority/settings guards", () => {
  it.each([
    ["HQ_ORBIT_REPORTING_BASE_URL", SOURCE_BASE + "/rotated"],
    ["HQ_ORBIT_REPORTING_API_KEY", "offline-rotated-" + "x".repeat(40)],
    ["HQ_PORTAL_SYNC_TOKEN", "offline-rotated-" + "y".repeat(40)],
    ["HQ_LIVE_READ_ENABLED", "false"],
    ["HQ_LIVE_FRESHNESS_SECONDS", "1800"],
    ["DATABASE_URL", DATABASE_MARKER + "-rotated"],
  ])(
    "observed %s drift remains denied even after restoration",
    async (key, changed) => {
      const original = process.env[key];
      let first: unknown, second: unknown;
      m.reader.mockImplementation(async (_input, { guard }) => {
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
        return { private: PRIVATE };
      });
      safe(await call().catch(e => e));
      expect(first).toBeDefined();
      expect(second).toBe(first);
      expect(m.anchor).not.toHaveBeenCalled();
    }
  );
  it("authority loss caught inside reader stays latched after account recovery", async () => {
    let first: unknown;
    m.reader.mockImplementation(async (_input, { guard }) => {
      m.authorityRows = [{ ...actor, isActive: false }];
      try {
        await guard();
      } catch (e) {
        first = e;
      }
      m.authorityRows = [{ ...actor }];
      await expect(guard()).rejects.toBe(first);
      return {};
    });
    safe(await call().catch(e => e), "FORBIDDEN");
    expect(m.anchor).not.toHaveBeenCalled();
  });
  it("fresh authority revoked while detail awaits suppresses late successful rows", async () => {
    const started = deferred<void>(),
      held = deferred<any>();
    m.reader.mockImplementation(async () => {
      started.resolve();
      return held.promise;
    });
    const result = call().catch(e => e);
    await started.promise;
    m.authorityRows = [{ ...actor, role: "admin" }];
    held.resolve({ owners: [{ name: "old result" }] });
    safe(await result, "FORBIDDEN");
  });
  it("database rotation during reporting-pool acquisition cannot switch bound sources", async () => {
    m.poolFactory.mockImplementation(() => {
      vi.stubEnv("DATABASE_URL", DATABASE_MARKER + "-rotated");
      return m.pool;
    });
    safe(await call().catch(e => e));
    expect(m.reader).not.toHaveBeenCalled();
  });
  it("fresh reporting-pool actor is checked again after the final source anchor", async () => {
    m.sql.mockImplementation(async () => {
      m.reportingRows = [{ ...actor, isActive: false }];
      return [[savedRow()], []];
    });
    safe(await call().catch(e => e));
    expect(m.poolActor).toHaveBeenCalledTimes(2);
  });
  it("changed caller actor cannot borrow the original request's authorized identity", async () => {
    const user = { ...actor },
      started = deferred<void>(),
      held = deferred<any>();
    m.reader.mockImplementation(async () => {
      started.resolve();
      return held.promise;
    });
    const result = call(undefined, user).catch(e => e);
    await started.promise;
    user.id = 99;
    held.resolve({});
    safe(await result, "FORBIDDEN");
  });
  it("settled guard cannot authorize delayed work or poison another request", async () => {
    await call();
    const old = m.reader.mock.calls[0][1].guard;
    const count = m.fresh.mock.calls.length;
    await expect(old()).rejects.toThrow("HQ_COMMERCIAL_REQUEST_SETTLED");
    expect(m.fresh).toHaveBeenCalledTimes(count);
    const result = await call();
    expect(result.status).toBe("available");
    expect(m.reader.mock.calls[1][1].guard).not.toBe(old);
  });
});
