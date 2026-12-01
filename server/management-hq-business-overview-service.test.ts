import { afterEach, describe, expect, it, vi } from "vitest";
import examples from "./fixtures/management-hq-implemented-http-examples.json";
import type {
  HqWireBookingPayload,
  HqWireEntity,
} from "../shared/management-hq-wire";
import type { HqImplementedState } from "./management-hq-ingestion";
import type { HqLiveStatusDto } from "./management-hq-live-service";
import { canonicalHqJson, getHqReport } from "./management-hq-engine";
import { validateHqWireEntity } from "./management-hq-wire-contract";
import { validateHqImplementedSyncState } from "./management-hq-ingestion";
import { createPortalHqImplementedDirectory } from "./management-hq-identity";
import { encodeHqLiveV2Sync } from "./management-hq-storage-v2";
import { HQ_LIVE_SYNC_DATASET_ID } from "./management-hq-live-store";
import {
  createHqBusinessOverviewService,
  hqOverviewPrivateBindingHash,
} from "./management-hq-business-overview-service";
import {
  createHqBusinessOverviewStore,
  decodeHqOverviewDocument,
  encodeHqOverviewDocument,
  HQ_OVERVIEW_CACHE_IDS,
  HQ_OVERVIEW_MAX_BYTES,
  hqOverviewCacheId,
  hqOverviewHash,
  validateHqOverviewDocument,
  type HqOverviewDocument,
  type HqOverviewSqlPool,
} from "./management-hq-business-overview-store";
vi.mock("./agent-merge-identity", () => ({
  getAgentMergeTarget: vi.fn(async () => null),
}));
const fingerprint = "a".repeat(64),
  bindingHash = "b".repeat(64);
const period = { year: 2026 };
const now = Date.parse("2026-11-22T12:00:00.000Z");
// Construct derived supplied synthetic saved states directly. No ingestion
// engine, source reader, provider, DB, environment activation or app is run.
function stateFor(
  kind:
    | "confirmed"
    | "pending"
    | "pending-zero"
    | "pending-missing"
    | "cancelled"
    | "empty" = "confirmed"
): HqImplementedState {
  const body = structuredClone(
    kind === "cancelled"
      ? examples.afterCancellation.body
      : examples.beforeAmendment.body
  );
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
    counts,
  } = body;
  const metadata: any = {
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
    counts,
  };
  const item = body.items[0];
  const p = item.payload as HqWireBookingPayload;
  if (kind.startsWith("pending")) {
    p.status = "pending";
    p.financials.bookingStatus = "pending";
    p.eligibility.pending = true;
    p.eligibility.activeSalesHeadline = false;
    p.financials.headlineEligible = true;
    p.portalRegisteredAt = "2026-01-12T09:00:00.000Z";
    Object.assign(p.dates, {
      portalRegisteredAt: p.portalRegisteredAt,
      managementDate: "2026-01-12",
      month: "2026-01",
      dateSource: "portal_registered_at",
    });
    if (kind === "pending-zero")
      p.financials.grossBookingValue =
        p.financials.headlineGrossBookingValue = 0;
    if (kind === "pending-missing")
      p.financials.grossBookingValue = p.financials.headlineGrossBookingValue =
        null;
  }
  const booking = validateHqWireEntity({
    entityType: "booking",
    entityId: item.entityId,
    revision: item.revision,
    payload: p,
  });
  const business = validateHqWireEntity({
    entityType: "business",
    entityId: 90052,
    revision: 1,
    payload: {
      orbitTenantId: 90052,
      isActive: true,
      account: { businessName: "Synthetic HQ business", accountType: "real" },
      identity: p.identity,
      configuredCardFeeRates: {},
      membershipHistoryAvailable: false,
      portalMembershipJoinDate: null,
    },
  });
  const entities: HqImplementedState["entities"] = {};
  for (const e of kind === "empty" ? [] : [booking, business])
    entities[`${e.entityType}:${e.entityId}`] = {
      entity: e,
      canonicalPayload: canonicalHqJson(e),
      absent: false,
    };
  if (kind === "empty") metadata.counts = { bookingCount: 0, businessCount: 0 };
  const state: HqImplementedState = {
    wireVersion: "1.0.0",
    version: 1,
    scope: "company_all_real_and_unattributed",
    resumeCursor: body.resumeCursor,
    metadata,
    entities,
    seqProofs: {},
  };
  validateHqImplementedSyncState({ version: 1, published: state, stage: null });
  return state;
}
function parameters(condition: any): any[] {
  if (!condition || typeof condition !== "object") return [];
  if ("value" in condition && "encoder" in condition) return [condition.value];
  return (condition.queryChunks ?? []).flatMap(parameters);
}
function portalDb(role = "agent", broken = false) {
  const select = vi.fn((selection: any) => {
    let value: any;
    const q: any = {
      from: () => q,
      leftJoin: () => q,
      where: (condition: any) => {
        value = parameters(condition).at(-1);
        return q;
      },
      limit: async () => {
        if (broken) throw new Error("private SQL error");
        if ("name" in selection)
          return [
            {
              id: value,
              name: "PRIVATE-PERSON-NAME",
              role: value === 101 ? role : "staff",
              uniqueAgentId: value === 101 ? "SYN-MEMBER-1" : "SYN-STAFF-1",
            },
          ];
        const owner =
          value === "SYN-MEMBER-1" || value === "synthetic-owner-open-id";
        return [
          { userId: owner ? 101 : 47, uniqueAgentId: value, openId: value },
        ];
      },
    };
    return q;
  });
  return { select };
}
function row(id: string, state: unknown, stateVersion = 1) {
  const text = typeof state === "string" ? state : JSON.stringify(state);
  return {
    datasetId: id,
    mode: "live",
    ownerUserId: 0,
    stateVersion,
    state: text,
    bytes: Buffer.byteLength(text),
  };
}
function fakePool(state: HqImplementedState) {
  let root = encodeHqLiveV2Sync(
    { version: 1, published: state, stage: null },
    fingerprint
  ).manifest;
  const saved = new Map<string, any>();
  let pending = new Map<string, any>();
  const events: string[] = [];
  let onExecute: ((sql: string) => void | Promise<void>) | undefined;
  let commitError = false,
    commitHang = false;
  const execute = vi.fn(async (sql: string, values: any[] = []) => {
    events.push(sql);
    await onExecute?.(sql);
    if (sql.startsWith("SELECT datasetId FROM"))
      return [[{ datasetId: "live:company:orbit:v1:control" }], []];
    if (sql.startsWith("SELECT")) {
      const id = values[0];
      if (id === HQ_LIVE_SYNC_DATASET_ID)
        return [[row(id, root, root.syncVersion)], []];
      return [[...(saved.has(id) ? [structuredClone(saved.get(id))] : [])], []];
    }
    if (sql.startsWith("INSERT"))
      pending.set(values[0], row(values[0], values[1]));
    if (sql.startsWith("UPDATE"))
      pending.set(values[1], row(values[1], values[0]));
    return [{ affectedRows: 1 }, []];
  });
  const c = {
    execute,
    beginTransaction: vi.fn(async () => {
      pending = new Map();
    }),
    commit: vi.fn(async () => {
      if (commitHang)
        await new Promise<void>(resolve => setTimeout(resolve, 35));
      if (commitError) throw new Error("uncertain private COMMIT");
      for (const [id, data] of pending) saved.set(id, data);
      pending.clear();
    }),
    rollback: vi.fn(async () => {
      pending.clear();
    }),
    release: vi.fn(),
  };
  const pool = {
    execute,
    getConnection: vi.fn(async () => c),
  } as HqOverviewSqlPool;
  return {
    pool,
    c,
    execute,
    events,
    saved,
    get root() {
      return root;
    },
    set root(v) {
      root = v;
    },
    set onExecute(v) {
      onExecute = v;
    },
    set commitError(v: boolean) {
      commitError = v;
    },
    set commitHang(v: boolean) {
      commitHang = v;
    },
  };
}
function harness(
  kind: Parameters<typeof stateFor>[0] = "confirmed",
  role = "agent"
) {
  let state = stateFor(kind);
  const pool = fakePool(state),
    db = portalDb(role);
  const store = createHqBusinessOverviewStore(pool.pool);
  const guard = vi.fn(async () => {});
  let binding = {
    sourceFingerprint: fingerprint,
    privateBindingHash: bindingHash,
  };
  let status: HqLiveStatusDto = {
    configured: true,
    readEnabled: true,
    syncEnabled: true,
    configurationCode: null,
    intervalSeconds: 300,
    freshnessSeconds: 900,
    health: "progress",
    hasPublished: true,
    stateVersion: 1,
    generationId: null,
    lastAttemptAt: null,
    lastSuccessfulCheckAt: null,
    lastPublishedAt: null,
    nextDueAt: null,
    lastErrorCode: null,
    recoveryGuidance: null,
    stageStatus: "idle",
    progress: null,
    sourceObservationAt: null,
    sourcePublishedAt: null,
    sourceAgeSeconds: null,
    freshnessTargetSeconds: 900,
    isStale: null,
    payloadIntegrity: "unchecked",
  };
  const live = {
    readPublished: vi.fn(async () => structuredClone(state)),
    getDashboardStatus: vi.fn(async () => structuredClone(status)),
  };
  const create = (extra: any = {}) =>
    createHqBusinessOverviewService({
      live,
      store,
      db,
      guard,
      binding: () => ({ ...binding }),
      now: () => now,
      ...extra,
    });
  return {
    pool,
    db,
    store,
    live,
    guard,
    create,
    get state() {
      return state;
    },
    set state(v) {
      state = v;
    },
    get binding() {
      return binding;
    },
    set binding(v) {
      binding = v;
    },
    get status() {
      return status;
    },
    set status(v) {
      status = v;
    },
  };
}
afterEach(() => vi.useRealTimers());
describe("HQ durable company overview", () => {
  it.each([
    "confirmed",
    "pending",
    "pending-zero",
    "pending-missing",
    "cancelled",
    "empty",
  ] as const)(
    "preserves exact existing engine totals/cohorts/monthly for %s and strips all identities/details",
    async kind => {
      const h = harness(kind);
      const expected = await getHqReport(
        h.state,
        createPortalHqImplementedDirectory(portalDb()),
        period,
        { details: { kind: "summary" } }
      );
      const result = await h.create().read(period);
      expect(result.status).toBe("available");
      expect(result.report?.totals).toEqual(expected.totals);
      expect(result.report?.cohorts).toEqual(expected.cohorts);
      expect(result.report?.monthly).toEqual(expected.monthly);
      expect(result.report?.filters).toEqual(expected.filters);
      expect(result.report).toMatchObject({
        detailMode: "summary",
        bookings: [],
        undatedExceptions: [],
        agents: [],
      });
      expect(result.provisionalCurrentOwnerParticipationCount).toBe(
        expected.agents.length
      );
      expect(h.live.readPublished).toHaveBeenCalledOnce();
      const serialized = h.pool.saved.get(hqOverviewCacheId(period)).state;
      for (const secret of [
        "PRIVATE-PERSON-NAME",
        "SYN-HQ-1",
        "SYN-MEMBER-1",
        "synthetic-owner-open-id",
        "canonicalPayload",
        "resumeCursor",
        "externalRef",
      ])
        expect(serialized).not.toContain(secret);
      expect(Buffer.byteLength(serialized)).toBeLessThan(HQ_OVERVIEW_MAX_BYTES);
    }
  );
  it("registered pending known gross never adds confirmed profit/commission; zero/missing coverage stays distinct", async () => {
    for (const [kind, gross, covered, missing] of [
      ["pending", "10000.00", 1, 0],
      ["pending-zero", "0.00", 1, 0],
      ["pending-missing", null, 0, 1],
    ] as const) {
      const r = await harness(kind).create().read(period);
      expect(r.report?.totals.bookingCount).toBe(1);
      expect(r.report?.totals.grossSales).toMatchObject({
        knownSum: gross,
        coveredCount: covered,
        missingCount: missing,
      });
      expect(r.report?.totals.grossProfit).toMatchObject({
        knownSum: null,
        eligibleCount: 0,
      });
      expect(r.report?.totals.baselineAgentCommission.eligibleCount).toBe(0);
      expect(r.report?.totals.weightedMargin.coveredCount).toBe(0);
    }
    const r = await harness().create().read(period);
    expect(r.report?.totals.grossProfit.knownSum).toBe("1500.00");
  });
  it.each([
    "confirmed",
    "pending",
    "pending-zero",
    "pending-missing",
    "cancelled",
    "empty",
  ] as const)(
    "every saved monthly result exactly matches an ordinary %s month report",
    async kind => {
      const h = harness(kind);
      const first = await h.create().read({ year: 2026, month: 5 });
      expect(first.cache).toBe("built");
      h.live.readPublished.mockClear();
      h.db.select.mockClear();
      for (let month = 1; month <= 12; month++) {
        const expected = await getHqReport(
          h.state,
          createPortalHqImplementedDirectory(portalDb()),
          { year: 2026, month },
          { details: { kind: "summary" } }
        );
        const r = await h.create().read({ year: 2026, month });
        expect(r.cache).toBe("saved");
        for (const key of [
          "filters",
          "totals",
          "cohorts",
          "monthly",
          "exportComplete",
        ] as const)
          expect(r.report?.[key]).toEqual(expected[key]);
        expect(r.provisionalCurrentOwnerParticipationCount).toBe(
          expected.agents.length
        );
        const activeOwners = expected.agents.filter(
          a => a.totals.bookingCount > 0
        ).length;
        expect(r.provisionalActiveBookingOwnerCount).toBe(activeOwners);
      }
      expect(h.live.readPublished).not.toHaveBeenCalled();
      expect(h.db.select).not.toHaveBeenCalled();
    }
  );
  it("distinguishes active booking owners from cancelled-only participation", async () => {
    const h = harness("cancelled");
    const r = await h.create().read(period);
    expect(r.provisionalCurrentOwnerParticipationCount).toBe(1);
    expect(r.provisionalActiveBookingOwnerCount).toBe(0);
    expect(
      (await harness("pending").create().read(period))
        .provisionalActiveBookingOwnerCount
    ).toBe(1);
  });
  it("preserves all month cohorts including whole-source undated/demo/tombstone diagnostics", async () => {
    const h = harness();
    const state = structuredClone(h.state);
    const undated = structuredClone(state.entities["booking:1"].entity);
    undated.entityId = 2;
    const p = undated.payload as HqWireBookingPayload;
    p.orbitBookingId = 2;
    p.bookingRef = "UNDATED-SYNTHETIC";
    p.bookedOn = null;
    Object.assign(p.dates, {
      bookedOn: null,
      managementDate: null,
      dateSource: "unavailable",
      month: null,
    });
    p.eligibility.undated = true;
    p.eligibility.activeSalesHeadline = false;
    const valid = validateHqWireEntity(undated);
    state.entities["booking:2"] = {
      entity: valid,
      canonicalPayload: canonicalHqJson(valid),
      absent: false,
    };
    const tombstone = structuredClone(state.entities["booking:1"].entity);
    tombstone.entityId = 3;
    (tombstone.payload as HqWireBookingPayload).orbitBookingId = 3;
    const validTombstone = validateHqWireEntity(tombstone);
    state.entities["booking:3"] = {
      entity: validTombstone,
      canonicalPayload: canonicalHqJson(validTombstone),
      absent: true,
    };
    state.metadata.counts.bookingCount = 2;
    const extended = await getHqReport(
      state,
      createPortalHqImplementedDirectory(portalDb()),
      period,
      { details: { kind: "summary" }, includeYearPeriods: true }
    );
    expect(extended.yearSummaryPeriods?.annual.cohorts.undatedCount).toBe(1);
    expect(extended.yearSummaryPeriods?.annual.cohorts.tombstoneCount).toBe(1);
    for (let month = 1; month <= 12; month++) {
      const ordinary = await getHqReport(
        state,
        createPortalHqImplementedDirectory(portalDb()),
        { year: 2026, month },
        { details: { kind: "summary" } }
      );
      expect(extended.yearSummaryPeriods?.months[month - 1].cohorts).toEqual(
        ordinary.cohorts
      );
      expect(
        extended.yearSummaryPeriods?.months[month - 1].exportComplete
      ).toEqual(ordinary.exportComplete);
    }
    const business = state.entities["business:90052"].entity;
    (business.payload as any).account.accountType = "demo";
    state.entities["business:90052"].canonicalPayload =
      canonicalHqJson(business);
    const demo = await getHqReport(
      state,
      createPortalHqImplementedDirectory(portalDb()),
      period,
      { details: { kind: "summary" }, includeYearPeriods: true }
    );
    // Implemented wire projection currently treats the company scope as real;
    // the overview must preserve that exact policy, not introduce demo filtering.
    for (let month = 1; month <= 12; month++) {
      const ordinary = await getHqReport(
        state,
        createPortalHqImplementedDirectory(portalDb()),
        { year: 2026, month },
        { details: { kind: "summary" } }
      );
      expect(demo.yearSummaryPeriods?.months[month - 1].cohorts).toEqual(
        ordinary.cohorts
      );
    }
  });
  it("rejects source fingerprint drift before accepting any saved summary", async () => {
    const h = harness();
    await h.create().read(period);
    h.live.readPublished.mockClear();
    h.binding = { ...h.binding, sourceFingerprint: "c".repeat(64) };
    expect((await h.create().read(period)).status).toBe("unavailable");
    expect(h.live.readPublished).not.toHaveBeenCalled();
  });
  it("uses one atomic strongly validated publication proof and no fallback source read", async () => {
    const h = harness();
    const readOverviewPublication = vi.fn(async () => ({
      state: structuredClone(h.state),
      syncVersion: 1,
      manifestHash: hqOverviewHash(h.pool.root),
    }));
    const live = { ...h.live, readOverviewPublication };
    const r = await h.create({ live }).read(period);
    expect(r.status).toBe("available");
    expect(readOverviewPublication).toHaveBeenCalledOnce();
    expect(h.live.readPublished).not.toHaveBeenCalled();
    r.report!.totals.bookingCount = 999;
    expect(
      (await h.create({ live }).read({ year: 2026, month: 1 })).report?.totals
        .bookingCount
    ).toBe(1);
    expect(readOverviewPublication).toHaveBeenCalledOnce();
  });
  it.each(["root", "version", "publication", "null"])(
    "rejects atomic publication %s mismatch even with matching metadata",
    async kind => {
      const h = harness();
      const readOverviewPublication = vi.fn(async () =>
        kind === "null"
          ? null
          : {
              state: {
                ...structuredClone(h.state),
                version: kind === "publication" ? 2 : 1,
              },
              syncVersion: kind === "version" ? 2 : 1,
              manifestHash:
                kind === "root" ? "c".repeat(64) : hqOverviewHash(h.pool.root),
            }
      );
      expect(
        (
          await h
            .create({ live: { ...h.live, readOverviewPublication } })
            .read(period)
        ).status
      ).toBe("unavailable");
      expect(readOverviewPublication).toHaveBeenCalledOnce();
      expect(h.live.readPublished).not.toHaveBeenCalled();
      expect(h.pool.saved.size).toBe(0);
    }
  );
  it("the opt-in engine output leaves the original annual report DTO unchanged", async () => {
    const h = harness();
    const old = await getHqReport(
      h.state,
      createPortalHqImplementedDirectory(portalDb()),
      period,
      { details: { kind: "summary" } }
    );
    const extended = await getHqReport(
      h.state,
      createPortalHqImplementedDirectory(portalDb()),
      period,
      { details: { kind: "summary" }, includeYearPeriods: true }
    );
    const { yearSummaryPeriods, ...unchanged } = extended;
    expect(unchanged).toEqual(old);
    expect(old).not.toHaveProperty("yearSummaryPeriods");
    expect(yearSummaryPeriods?.months).toHaveLength(12);
    expect(yearSummaryPeriods?.annual.totals).toEqual(old.totals);
    expect(JSON.stringify(yearSummaryPeriods)).not.toContain(
      "PRIVATE-PERSON-NAME"
    );
  });
  it("is durable across new service/store instances and warm reuse does zero strong reads/identity SQL", async () => {
    const h = harness();
    expect((await h.create().read(period)).cache).toBe("built");
    h.live.readPublished.mockClear();
    h.db.select.mockClear();
    h.pool.execute.mockClear();
    h.live.getDashboardStatus.mockClear();
    const result = await h
      .create({ store: createHqBusinessOverviewStore(h.pool.pool) })
      .read(period);
    expect(result).toMatchObject({
      status: "available",
      cache: "saved",
      sourceVersion: 1,
      provisionalCurrentOwnerParticipationCount: 1,
    });
    expect(h.live.readPublished).not.toHaveBeenCalled();
    expect(h.db.select).not.toHaveBeenCalled();
    expect(h.pool.execute).toHaveBeenCalledTimes(4);
    expect(h.live.getDashboardStatus).toHaveBeenCalledTimes(2);
    expect(h.pool.c.commit).toHaveBeenCalledOnce();
    result.report!.totals.grossSales.knownSum = "999.00";
    expect(
      (await h.create().read(period)).report?.totals.grossSales.knownSum
    ).toBe("10000.00");
  });
  it("reuses the exact complete publication through real staging and no-op sync versions without heavy reads", async () => {
    const h = harness();
    const first = await h.create().read(period);
    expect(first.status).toBe("available");
    const saved = h.pool.saved.get(hqOverviewCacheId(period)).state;
    h.live.readPublished.mockClear();
    h.db.select.mockClear();
    const stage = {
      kind: "catchup" as const,
      phase: "changes" as const,
      basePublishedVersion: h.state.version,
      metadata: structuredClone(h.state.metadata),
      cursor: "resume-working",
      pendingResumeCursor: "resume-next",
      entities: structuredClone(h.state.entities),
      seqProofs: {},
      feedKeys: { booking: [], business: [] },
      catalogueKeys: { booking: [], business: [] },
      cursors: ["changes:cursor-one"],
      pages: 1,
      recordsRead: 0,
      lastSeq: null,
    };
    for (const sync of [
      { version: 2, published: h.state, stage },
      { version: 3, published: h.state, stage: { ...stage, pages: 2 } },
      { version: 4, published: h.state, stage: null },
    ]) {
      h.pool.root = encodeHqLiveV2Sync(sync, fingerprint).manifest;
      h.status = {
        ...h.status,
        stateVersion: sync.version,
        stageStatus: sync.stage ? "progress" : "idle",
      };
      const r = await h.create().read(period);
      expect(r).toMatchObject({
        status: "available",
        cache: "saved",
        sourceVersion: 1,
      });
      expect(r.report?.totals).toEqual(first.report?.totals);
      expect(r.summaryBuiltAt).toBe(first.summaryBuiltAt);
      expect(r.updateState).toBe(sync.stage ? "updating" : "idle");
      expect(r.report?.generationId).toBe(first.report?.generationId);
      expect(r.report?.sourceObservationWindow).toEqual(
        first.report?.sourceObservationWindow
      );
      expect(h.pool.saved.get(hqOverviewCacheId(period)).state).toBe(saved);
    }
    expect(h.live.readPublished).not.toHaveBeenCalled();
    expect(h.db.select).not.toHaveBeenCalled();
    expect(h.pool.c.commit).toHaveBeenCalledOnce();
  });
  it("requires the real Portal directory and non-agent owners do not become sellers", async () => {
    const h = harness("confirmed", "staff");
    const r = await h.create().read(period);
    expect(r.status).toBe("available");
    expect(r.provisionalCurrentOwnerParticipationCount).toBe(0);
    expect(r.report?.cohorts.unattributedCount).toBe(1);
    expect(() => h.create({ db: null })).toThrow("DEPENDENCIES_REQUIRED");
    const broken = harness();
    expect(
      (await broken.create({ db: portalDb("agent", true) }).read(period)).status
    ).toBe("unavailable");
    expect(broken.pool.saved.size).toBe(0);
  });
  it("builds all months once per year and retains independent bounded year caches", async () => {
    const h = harness();
    await h.create().read(period);
    const january = await h.create().read({ year: 2026, month: 1 });
    const february = await h.create().read({ year: 2026, month: 2 });
    expect(january.cache).toBe("saved");
    expect(january.report?.totals.bookingCount).toBe(1);
    expect(february.report?.totals.bookingCount).toBe(0);
    expect(february.provisionalCurrentOwnerParticipationCount).toBe(0);
    expect(h.live.readPublished).toHaveBeenCalledTimes(1);
    expect((await h.create().read({ year: 2026, month: 1 })).cache).toBe(
      "saved"
    );
    expect(HQ_OVERVIEW_CACHE_IDS).toHaveLength(101);
    await h.create().read({ year: 2027 });
    expect(h.pool.saved.size).toBe(2);
    expect((await h.create().read(period)).cache).toBe("saved");
    expect(h.live.readPublished).toHaveBeenCalledTimes(2);
  });
  it.each(["skeleton", "publication-version", "settings", "database", "mode"])(
    "invalidates saved reuse for %s drift",
    async kind => {
      const h = harness();
      await h.create().read(period);
      h.live.readPublished.mockClear();
      if (kind === "skeleton" || kind === "publication-version") {
        h.state = {
          ...h.state,
          version: kind === "publication-version" ? 2 : 1,
          resumeCursor: "a-new-published-cursor",
        };
        h.pool.root = encodeHqLiveV2Sync(
          { version: 2, published: h.state, stage: null },
          fingerprint
        ).manifest;
        h.status = { ...h.status, stateVersion: 2 };
      }
      if (["settings", "database", "mode"].includes(kind))
        h.binding = { ...h.binding, privateBindingHash: "c".repeat(64) };
      const r = await h.create().read(period);
      expect(r.status).toBe("available");
      expect(r.cache).toBe("built");
      expect(h.live.readPublished).toHaveBeenCalledOnce();
    }
  );
  it("rejects changed full source content with matching metadata before writing", async () => {
    const h = harness();
    const state = structuredClone(h.state);
    const entity = state.entities["booking:1"].entity;
    (entity.payload as HqWireBookingPayload).bookingRef = "A-DIFFERENT-SOURCE";
    state.entities["booking:1"].canonicalPayload = canonicalHqJson(entity);
    h.state = state;
    expect((await h.create().read(period)).status).toBe("unavailable");
    expect(h.pool.saved.size).toBe(0);
  });
  it("rebuilds changed published entities and auxiliary commitments even with identical skeleton metadata", async () => {
    const h = harness();
    const first = await h.create().read(period);
    const originalSkeleton = hqOverviewHash(h.pool.root.sync.published);
    for (const kind of ["entities", "aux"] as const) {
      const state = structuredClone(h.state);
      if (kind === "entities") {
        const record = state.entities["booking:1"];
        (record.entity.payload as HqWireBookingPayload).bookingRef =
          "DIFFERENT-PUBLICATION";
        record.canonicalPayload = canonicalHqJson(record.entity);
      } else state.seqProofs["1"] = "c".repeat(64);
      h.state = state;
      h.pool.root = encodeHqLiveV2Sync(
        { version: 1, published: state, stage: null },
        fingerprint
      ).manifest;
      expect(hqOverviewHash(h.pool.root.sync.published)).toBe(originalSkeleton);
      h.live.readPublished.mockClear();
      const result = await h.create().read(period);
      expect(result).toMatchObject({ status: "available", cache: "built" });
      expect(result.report?.totals).toEqual(first.report?.totals);
      expect(h.live.readPublished).toHaveBeenCalledOnce();
    }
  });
  it("rebuilds a genuinely replaced publication's financial values and never falls back across publications", async () => {
    const h = harness();
    const original = await h.create().read(period);
    expect(original.report?.totals.grossProfit.knownSum).toBe("1500.00");
    const originalSaved = h.pool.saved.get(hqOverviewCacheId(period)).state;
    h.state = { ...stateFor("pending-zero"), version: 2 };
    h.pool.root = encodeHqLiveV2Sync(
      { version: 2, published: h.state, stage: null },
      fingerprint
    ).manifest;
    h.status = { ...h.status, stateVersion: 2 };
    h.live.readPublished.mockRejectedValueOnce(
      new Error("new publication unavailable")
    );
    expect((await h.create().read(period)).status).toBe("unavailable");
    expect(h.pool.saved.get(hqOverviewCacheId(period)).state).toBe(
      originalSaved
    );
    h.live.readPublished.mockClear();
    const replacement = await h.create().read(period);
    expect(replacement).toMatchObject({
      status: "available",
      cache: "built",
      sourceVersion: 2,
    });
    expect(replacement.report?.stateVersion).toBe(2);
    expect(replacement.report?.totals.grossSales.knownSum).toBe("0.00");
    expect(replacement.report?.totals.grossProfit.knownSum).toBeNull();
    expect(h.live.readPublished).toHaveBeenCalledOnce();
    expect((await h.create().read(period)).cache).toBe("saved");
  });
  it.each([
    "root-grammar",
    "compact-bytes",
    "group-order",
    "missing-aux",
    "fingerprint",
    "missing-published",
  ])(
    "rejects %s in the current manifest instead of reusing or rebuilding saved totals",
    async kind => {
      const h = harness();
      await h.create().read(period);
      const original = h.pool.saved.get(hqOverviewCacheId(period)).state;
      const root = structuredClone(h.pool.root);
      if (kind === "root-grammar") root.sha256 = "not-a-hash";
      if (kind === "compact-bytes") root.compactBytes++;
      if (kind === "group-order") root.groups.reverse();
      if (kind === "missing-aux")
        root.groups = root.groups.filter(g => g.kind !== "aux");
      if (kind === "fingerprint") root.sourceFingerprint = "c".repeat(64);
      h.pool.root =
        kind === "missing-published"
          ? encodeHqLiveV2Sync(
              { version: 2, published: null, stage: null },
              fingerprint
            ).manifest
          : root;
      h.live.readPublished.mockClear();
      expect((await h.create().read(period)).status).toBe("unavailable");
      expect(h.live.readPublished).not.toHaveBeenCalled();
      expect(h.pool.saved.get(hqOverviewCacheId(period)).state).toBe(original);
    }
  );
  it("does not invalidate stable publication totals for irrelevant valid root digest changes", async () => {
    const h = harness();
    await h.create().read(period);
    h.pool.root = { ...h.pool.root, sha256: "c".repeat(64) };
    h.live.readPublished.mockClear();
    h.db.select.mockClear();
    expect(await h.create().read(period)).toMatchObject({
      status: "available",
      cache: "saved",
      sourceVersion: 1,
    });
    expect(h.live.readPublished).not.toHaveBeenCalled();
    expect(h.db.select).not.toHaveBeenCalled();
  });
  it("uses stable atomic commitments during a concurrent no-op without falling back to exact root or re-reading", async () => {
    const h = harness();
    const readOverviewPublication = vi.fn(async () => {
      h.pool.root = encodeHqLiveV2Sync(
        { version: 2, published: h.state, stage: null },
        fingerprint
      ).manifest;
      h.status = { ...h.status, stateVersion: 2 };
      return {
        state: structuredClone(h.state),
        syncVersion: 2,
        manifestHash: hqOverviewHash(h.pool.root),
        publishedSkeletonHash: hqOverviewHash(h.pool.root.sync.published),
        publishedGroupsHash: hqOverviewHash(
          h.pool.root.groups.filter(g => g.part === "published")
        ),
      };
    });
    const result = await h
      .create({ live: { ...h.live, readOverviewPublication } })
      .read(period);
    expect(result).toMatchObject({
      status: "available",
      cache: "built",
      sourceVersion: 1,
    });
    expect(result.report?.stateVersion).toBe(1);
    expect(readOverviewPublication).toHaveBeenCalledOnce();
    expect(h.live.readPublished).not.toHaveBeenCalled();
  });
  it.each(["skeleton", "groups", "missing-skeleton", "missing-groups"])(
    "rejects an atomic stable proof with %s mismatch even when old exact-root proof matches",
    async kind => {
      const h = harness();
      const readOverviewPublication = vi.fn(async () => ({
        state: structuredClone(h.state),
        syncVersion: 1,
        manifestHash: hqOverviewHash(h.pool.root),
        publishedSkeletonHash:
          kind === "missing-skeleton"
            ? undefined
            : kind === "skeleton"
              ? "c".repeat(64)
              : hqOverviewHash(h.pool.root.sync.published),
        publishedGroupsHash:
          kind === "missing-groups"
            ? undefined
            : kind === "groups"
              ? "c".repeat(64)
              : hqOverviewHash(h.pool.root.groups),
      }));
      expect(
        (
          await h
            .create({ live: { ...h.live, readOverviewPublication } })
            .read(period)
        ).status
      ).toBe("unavailable");
      expect(h.live.readPublished).not.toHaveBeenCalled();
      expect(h.pool.saved.size).toBe(0);
    }
  );
  it("migrates a fully valid released v1 document once under the same bounded ID then reuses across no-op updates", async () => {
    const h = harness();
    h.pool.root = encodeHqLiveV2Sync(
      { version: 5, published: h.state, stage: null },
      fingerprint
    ).manifest;
    h.status = { ...h.status, stateVersion: 5 };
    await h.create().read(period);
    const id = hqOverviewCacheId(period);
    const saved = h.pool.saved.get(id);
    const legacy = JSON.parse(saved.state);
    legacy.format = "hq-business-overview-envelope-v1";
    legacy.body.format = "hq-business-overview-v1";
    legacy.body.anchor.sourceVersion = 5;
    legacy.body.anchor.rootHash = hqOverviewHash(h.pool.root);
    legacy.body.report.stateVersion = 5;
    for (const month of legacy.body.months) month.report.stateVersion = 5;
    legacy.bodyHash = hqOverviewHash(legacy.body);
    saved.state = JSON.stringify(legacy);
    saved.bytes = Buffer.byteLength(saved.state);
    expect((await h.store.read(period, fingerprint)).document).toBeNull();
    h.live.readPublished.mockClear();
    expect(await h.create().read(period)).toMatchObject({
      status: "available",
      cache: "built",
      sourceVersion: 1,
    });
    expect(h.live.readPublished).toHaveBeenCalledOnce();
    expect(JSON.parse(h.pool.saved.get(id).state).format).toBe(
      "hq-business-overview-envelope-v2"
    );
    expect(h.pool.saved.size).toBe(1);
    h.pool.root = encodeHqLiveV2Sync(
      { version: 6, published: h.state, stage: null },
      fingerprint
    ).manifest;
    h.status = { ...h.status, stateVersion: 6 };
    h.live.readPublished.mockClear();
    h.db.select.mockClear();
    expect(await h.create().read(period)).toMatchObject({
      status: "available",
      cache: "saved",
      sourceVersion: 1,
    });
    expect(h.live.readPublished).not.toHaveBeenCalled();
    expect(h.db.select).not.toHaveBeenCalled();
  });
  it.each(["hash", "unknown", "consistency", "anchor"])(
    "rejects malformed v1 %s rather than silently treating corruption as migration",
    async kind => {
      const h = harness();
      await h.create().read(period);
      const saved = h.pool.saved.get(hqOverviewCacheId(period));
      const legacy = JSON.parse(saved.state);
      legacy.format = "hq-business-overview-envelope-v1";
      legacy.body.format = "hq-business-overview-v1";
      legacy.body.anchor.sourceVersion = 1;
      legacy.body.anchor.rootHash = hqOverviewHash(h.pool.root);
      if (kind === "unknown") legacy.body.hidden = true;
      if (kind === "consistency") legacy.body.months[0].report.stateVersion = 2;
      if (kind === "anchor") legacy.body.anchor.sourceVersion = 0;
      legacy.bodyHash =
        kind === "hash" ? "0".repeat(64) : hqOverviewHash(legacy.body);
      saved.state = JSON.stringify(legacy);
      saved.bytes = Buffer.byteLength(saved.state);
      h.live.readPublished.mockClear();
      expect((await h.create().read(period)).status).toBe("unavailable");
      expect(h.live.readPublished).not.toHaveBeenCalled();
      expect(h.pool.saved.get(hqOverviewCacheId(period)).state).toBe(
        saved.state
      );
    }
  );
  it.each([
    "TIMEOUT",
    "RATE_LIMITED",
    "LEASE_LOST",
    "TRANSPORT_FAILURE",
    "STATE_BYTE_CAP_EXCEEDED",
  ] as const)(
    "keeps the unchanged complete publication readable with a labelled %s update failure",
    async code => {
      const h = harness();
      const first = await h.create().read(period);
      h.live.readPublished.mockClear();
      h.db.select.mockClear();
      h.status = {
        ...h.status,
        health: "needs_attention",
        stageStatus: "needs_attention",
        lastErrorCode: code,
      };
      const result = await h.create().read(period);
      expect(result).toMatchObject({
        status: "available",
        cache: "saved",
        updateState: "attention",
      });
      expect(result.report?.totals).toEqual(first.report?.totals);
      expect(result.report?.stale).toBe(first.report?.stale);
      expect(result.report?.limitations.join(" ")).toContain(
        "Freshness is not certified"
      );
      expect(h.live.readPublished).not.toHaveBeenCalled();
      expect(h.db.select).not.toHaveBeenCalled();
    }
  );
  it.each(["cold", "saved"] as const)(
    "serves only the exact validated %s publication after a capacity failure, without refreshing its age or financials",
    async cache => {
      const h = harness();
      const clock = () => now + 901000;
      const expectedAnnual = await h.create({ now: clock }).read(period);
      const expectedMonth = await h
        .create({ now: clock })
        .read({ year: 2026, month: 1 });
      if (cache === "cold") h.pool.saved.clear();
      h.live.readPublished.mockClear();
      h.db.select.mockClear();
      h.pool.execute.mockClear();
      h.pool.c.commit.mockClear();
      // The background container can advance without replacing the publication.
      h.pool.root = encodeHqLiveV2Sync(
        { version: 217, published: h.state, stage: null },
        fingerprint
      ).manifest;
      h.status = {
        ...h.status,
        stateVersion: 217,
        health: "needs_attention",
        stageStatus: "needs_attention",
        lastErrorCode: "STATE_BYTE_CAP_EXCEEDED",
        progress: {
          kind: "catchup",
          phase: "changes",
          pages: 40,
          recordsRead: 4000,
        },
        // Unchecked update headers cannot recertify the dated publication.
        sourceAgeSeconds: 0,
        isStale: false,
        sourceObservationAt: "2099-01-01T00:00:00.000Z",
      };
      const readOverviewPublication = vi.fn(async () => ({
        state: structuredClone(h.state),
        syncVersion: h.pool.root.syncVersion,
        manifestHash: hqOverviewHash(h.pool.root),
        publishedSkeletonHash: hqOverviewHash(h.pool.root.sync.published),
        publishedGroupsHash: hqOverviewHash(
          h.pool.root.groups.filter(g => g.part === "published")
        ),
      }));
      const invoke = vi.fn(async () => {
        throw new Error("Import/provider/control actions are forbidden");
      });
      const live = { ...h.live, readOverviewPublication, invoke };
      for (const [input, expected] of [
        [period, expectedAnnual],
        [{ year: 2026, month: 1 }, expectedMonth],
      ] as const) {
        const result = await h.create({ live, now: clock }).read(input);
        expect(result).toMatchObject({
          status: "available",
          updateState: "attention",
          sourceVersion: expected.sourceVersion,
          reason: null,
        });
        const { limitations, ...report } = result.report!;
        const { limitations: expectedLimitations, ...expectedReport } =
          expected.report!;
        expect(report).toEqual(expectedReport);
        expect(result.report!.stale).toBe(true);
        expect(limitations).toEqual([
          ...expectedLimitations,
          "Source update is in progress or did not complete; showing the last complete, unchanged publication. Freshness is not certified.",
        ]);
      }
      expect(readOverviewPublication).toHaveBeenCalledTimes(
        cache === "cold" ? 1 : 0
      );
      expect(h.live.readPublished).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
      expect(h.pool.c.commit).toHaveBeenCalledTimes(cache === "cold" ? 1 : 0);
      if (cache === "saved") expect(h.db.select).not.toHaveBeenCalled();
      for (const [sql, values] of h.pool.execute.mock.calls) {
        if (sql.startsWith("INSERT") || sql.startsWith("UPDATE"))
          expect(values[sql.startsWith("INSERT") ? 0 : 1]).toBe(
            hqOverviewCacheId(period)
          );
      }
    }
  );
  it("does not return the old publication during a failed update after genuine replacement", async () => {
    const h = harness();
    const first = await h.create().read(period);
    h.state = { ...stateFor("pending-zero"), version: 2 };
    h.pool.root = encodeHqLiveV2Sync(
      { version: 2, published: h.state, stage: null },
      fingerprint
    ).manifest;
    h.status = {
      ...h.status,
      stateVersion: 2,
      health: "backoff",
      stageStatus: "backoff",
      lastErrorCode: "TIMEOUT",
    };
    h.live.readPublished.mockRejectedValueOnce(new Error("new read failed"));
    expect((await h.create().read(period)).report).toBeNull();
    const replacement = await h.create().read(period);
    expect(replacement).toMatchObject({
      status: "available",
      cache: "built",
      sourceVersion: 2,
      updateState: "attention",
    });
    expect(replacement.report?.totals).not.toEqual(first.report?.totals);
    expect(replacement.report?.totals.grossSales.knownSum).toBe("0.00");
  });
  it.each([
    ["cold", "anchor"],
    ["saved", "anchor"],
    ["cold", "replacement"],
    ["saved", "replacement"],
    ["cold", "state"],
    ["saved", "state"],
    ["cold", "settings"],
    ["saved", "settings"],
    ["cold", "authority"],
    ["saved", "authority"],
  ] as const)(
    "capacity attention never bypasses %s %s validation",
    async (cache, failure) => {
      const h = harness();
      await h.create().read(period);
      const id = hqOverviewCacheId(period);
      if (cache === "cold") h.pool.saved.clear();
      h.live.readPublished.mockClear();
      h.pool.c.commit.mockClear();
      h.status = {
        ...h.status,
        health: "needs_attention",
        stageStatus: "needs_attention",
        lastErrorCode: "STATE_BYTE_CAP_EXCEEDED",
      };
      if (failure === "anchor")
        h.pool.root = { ...h.pool.root, format: "invalid" } as any;
      if (failure === "state" && cache === "saved") {
        const saved = h.pool.saved.get(id);
        const envelope = JSON.parse(saved.state);
        envelope.body.report.stateVersion++;
        envelope.bodyHash = hqOverviewHash(envelope.body);
        saved.state = JSON.stringify(envelope);
        saved.bytes = Buffer.byteLength(saved.state);
      }
      const original = h.pool.saved.get(id)?.state;
      let statusCalls = 0;
      h.live.getDashboardStatus.mockImplementation(async () => {
        if (++statusCalls === 2 && failure === "replacement")
          h.pool.root = encodeHqLiveV2Sync(
            {
              version: 1,
              published: { ...h.state, resumeCursor: "replaced-after-read" },
              stage: null,
            },
            fingerprint
          ).manifest;
        return structuredClone(h.status);
      });
      const readOverviewPublication = vi.fn(async () => {
        if (failure === "state") throw new Error("INVALID_PERSISTED_STATE");
        return {
          state: structuredClone(h.state),
          syncVersion: h.pool.root.syncVersion,
          manifestHash: hqOverviewHash(h.pool.root),
          publishedSkeletonHash: hqOverviewHash(h.pool.root.sync.published),
          publishedGroupsHash: hqOverviewHash(
            h.pool.root.groups.filter(g => g.part === "published")
          ),
        };
      });
      let guards = 0;
      const result = await h
        .create({
          live: { ...h.live, readOverviewPublication },
          guard: async () => {
            if (++guards !== 2) return;
            if (failure === "authority") throw new Error("revoked once");
            if (failure === "settings")
              h.binding = { ...h.binding, privateBindingHash: "c".repeat(64) };
          },
        })
        .read(period);
      expect(result).toMatchObject({ status: "unavailable", report: null });
      if (failure === "authority" || failure === "settings")
        expect(result.reason).toBe("AUTHORITY_OR_SETTINGS_CHANGED");
      expect(h.pool.saved.get(id)?.state).toBe(original);
      expect(h.pool.c.commit).not.toHaveBeenCalled();
      expect(h.live.readPublished).not.toHaveBeenCalled();
    }
  );
  it.each([
    "STORE_UNAVAILABLE",
    "INVALID_PERSISTED_STATE",
    "SOURCE_BINDING_CHANGED",
    "CONFIG_INVALID",
    "CONFIG_INCOMPLETE",
    "SOURCE_OR_STORE_UNAVAILABLE",
    "INVALID_SEMANTICS",
  ] as const)(
    "does not bypass fatal %s using a previous saved publication",
    async code => {
      const h = harness();
      await h.create().read(period);
      h.live.readPublished.mockClear();
      h.status = {
        ...h.status,
        health: "needs_attention",
        lastErrorCode: code,
      };
      expect((await h.create().read(period)).status).toBe("unavailable");
      expect(h.live.readPublished).not.toHaveBeenCalled();
    }
  );
  it.each(["authority", "settings"])(
    "latches %s drift during a warm staged reuse without leaking saved values",
    async kind => {
      const h = harness();
      await h.create().read(period);
      h.pool.root = encodeHqLiveV2Sync(
        { version: 2, published: h.state, stage: null },
        fingerprint
      ).manifest;
      h.status = { ...h.status, stateVersion: 2, stageStatus: "progress" };
      h.live.readPublished.mockClear();
      let n = 0;
      let revoked = false;
      h.live.getDashboardStatus.mockImplementation(async () => {
        if (++n === 2) {
          if (kind === "settings")
            h.binding = { ...h.binding, privateBindingHash: "c".repeat(64) };
          else revoked = true;
        }
        return structuredClone(h.status);
      });
      const result = await h
        .create({
          guard: async () => {
            if (revoked) {
              revoked = false;
              throw new Error("denied once");
            }
          },
        })
        .read(period);
      expect(result).toMatchObject({
        status: "unavailable",
        report: null,
        reason: "AUTHORITY_OR_SETTINGS_CHANGED",
      });
      expect(h.live.readPublished).not.toHaveBeenCalled();
    }
  );
  it.each(["configured", "readEnabled", "hasPublished", "error", "version"])(
    "checks %s before warm read and does not call strong read",
    async kind => {
      const h = harness();
      await h.create().read(period);
      h.live.readPublished.mockClear();
      if (kind === "error")
        h.status = { ...h.status, lastErrorCode: "SOURCE_BINDING_CHANGED" };
      else if (kind === "version") h.status = { ...h.status, stateVersion: 0 };
      else h.status = { ...h.status, [kind]: false };
      const r = await h.create().read(period);
      expect(r.status).toBe("unavailable");
      expect(r.report).toBeNull();
      expect(h.live.readPublished).not.toHaveBeenCalled();
    }
  );
  it("does not trust unchecked source dates/generation/stale metadata as report values", async () => {
    const h = harness();
    h.status = {
      ...h.status,
      generationId: 987654,
      sourceObservationAt: "2099-01-01T00:00:00.000Z",
      sourceAgeSeconds: 0,
      isStale: false,
    };
    const r = await h.create({ now: () => now + 901000 }).read(period);
    expect(r.status).toBe("available");
    expect(r.report?.generationId).toBe(1);
    expect(r.report?.sourceObservationWindow?.to).toBe(
      "2026-11-22T12:00:00.000Z"
    );
    expect(r.report?.stale).toBe(true);
  });
  it("checks authority per caller even on shared durable results", async () => {
    const h = harness();
    await h.create().read(period);
    h.live.readPublished.mockClear();
    const r = await h
      .create({
        guard: async () => {
          throw new Error("actor revoked");
        },
      })
      .read(period);
    expect(r).toMatchObject({
      status: "unavailable",
      report: null,
      reason: "AUTHORITY_OR_SETTINGS_CHANGED",
    });
    expect(h.live.readPublished).not.toHaveBeenCalled();
  });
  it("latches an in-flight authority denial; restoration cannot publish", async () => {
    const h = harness();
    let revoked = false;
    h.live.readPublished.mockImplementation(async () => {
      revoked = true;
      return structuredClone(h.state);
    });
    const r = await h
      .create({
        guard: async () => {
          if (revoked) {
            revoked = false;
            throw new Error("revoked once");
          }
        },
      })
      .read(period);
    expect(r.status).toBe("unavailable");
    expect(h.pool.saved.size).toBe(0);
  });
  it("blocks configuration drift after full read without publishing", async () => {
    const h = harness();
    h.live.readPublished.mockImplementation(async () => {
      h.binding = { ...h.binding, privateBindingHash: "c".repeat(64) };
      return structuredClone(h.state);
    });
    expect((await h.create().read(period)).reason).toBe(
      "AUTHORITY_OR_SETTINGS_CHANGED"
    );
    expect(h.pool.saved.size).toBe(0);
  });
  it("rejects a regressed status version after warm cache reads", async () => {
    const h = harness();
    await h.create().read(period);
    h.live.readPublished.mockClear();
    let n = 0;
    h.live.getDashboardStatus.mockImplementation(async () => ({
      ...h.status,
      stateVersion: ++n === 1 ? 1 : 0,
    }));
    expect((await h.create().read(period)).status).toBe("unavailable");
    expect(h.live.readPublished).not.toHaveBeenCalled();
  });
  it("blocks changed publication during build and preserves the last good cache", async () => {
    const h = harness();
    await h.create().read(period);
    const original = h.pool.saved.get(hqOverviewCacheId(period)).state;
    h.binding = { ...h.binding, privateBindingHash: "c".repeat(64) };
    h.live.readPublished.mockImplementation(async () => {
      h.pool.root = encodeHqLiveV2Sync(
        {
          version: 1,
          published: { ...h.state, resumeCursor: "different-publication" },
          stage: null,
        },
        fingerprint
      ).manifest;
      return structuredClone(h.state);
    });
    expect((await h.create().read(period)).status).toBe("unavailable");
    expect(h.pool.saved.get(hqOverviewCacheId(period)).state).toBe(original);
  });
  it("rolls back authority revocation at the cache UPDATE boundary", async () => {
    const h = harness();
    await h.create().read(period);
    const original = h.pool.saved.get(hqOverviewCacheId(period)).state;
    let revoked = false;
    h.binding = { ...h.binding, privateBindingHash: "c".repeat(64) };
    h.pool.onExecute = sql => {
      if (sql.startsWith("UPDATE")) revoked = true;
    };
    const r = await h
      .create({
        guard: async () => {
          if (revoked) throw new Error("revoked");
        },
      })
      .read(period);
    expect(r.status).toBe("unavailable");
    expect(h.pool.saved.get(hqOverviewCacheId(period)).state).toBe(original);
    expect(h.pool.c.rollback).toHaveBeenCalled();
  });
  it("treats uncertain COMMIT as unavailable with no success result", async () => {
    const h = harness();
    h.pool.commitError = true;
    expect((await h.create().read(period)).status).toBe("unavailable");
    expect(h.pool.saved.size).toBe(0);
  });
  it("never applies the read deadline to writes or COMMIT", async () => {
    const h = harness();
    h.pool.commitHang = true;
    const result = await h.create({ readDeadlineMs: 20 }).read(period);
    expect(result.status).toBe("available");
    expect(h.pool.c.commit).toHaveBeenCalledOnce();
  });
  it("bounds metadata deadlines without claiming SQL cancellation", async () => {
    const h = harness();
    h.live.getDashboardStatus.mockImplementation(() => new Promise(() => {}));
    const r = await h.create({ readDeadlineMs: 5 }).read(period);
    expect(r.status).toBe("unavailable");
    expect(h.live.readPublished).not.toHaveBeenCalled();
    expect(h.pool.saved.size).toBe(0);
  });
  it("bounds an injected cache read independently without timing out writes", async () => {
    const h = harness();
    const store = { ...h.store, read: () => new Promise(() => {}) };
    const r = await h.create({ store, readDeadlineMs: 5 }).read(period);
    expect(r.status).toBe("unavailable");
    expect(h.live.readPublished).not.toHaveBeenCalled();
  });
  it("latches binding drift during the very first authority await", async () => {
    const h = harness();
    let n = 0;
    const r = await h
      .create({
        guard: async () => {
          if (++n === 1)
            h.binding = { ...h.binding, privateBindingHash: "c".repeat(64) };
        },
      })
      .read(period);
    expect(r.reason).toBe("AUTHORITY_OR_SETTINGS_CHANGED");
    expect(h.pool.execute).not.toHaveBeenCalled();
  });
  it("latches null authority errors instead of clearing their denial", async () => {
    const h = harness();
    const r = await h
      .create({
        guard: async () => {
          throw null;
        },
      })
      .read(period);
    expect(r.reason).toBe("AUTHORITY_OR_SETTINGS_CHANGED");
    expect(h.pool.saved.size).toBe(0);
  });
  it("rechecks the exact publication after the final dashboard status await", async () => {
    const h = harness();
    await h.create().read(period);
    let n = 0;
    h.live.getDashboardStatus.mockImplementation(async () => {
      if (++n === 2)
        h.pool.root = encodeHqLiveV2Sync(
          {
            version: 1,
            published: { ...h.state, resumeCursor: "different-publication" },
            stage: null,
          },
          fingerprint
        ).manifest;
      return structuredClone(h.status);
    });
    expect((await h.create().read(period)).status).toBe("unavailable");
  });
  it.each([
    { year: 1999 },
    { year: 2101 },
    { year: 2026.5 },
    { year: 2026, month: 0 },
    { year: 2026, month: 13 },
    { year: 2026, month: NaN },
    { year: 2026, extra: "x" },
  ])("rejects invalid input %j without work", async input => {
    const h = harness();
    expect((await h.create().read(input as any)).reason).toBe("INVALID_QUERY");
    expect(h.live.readPublished).not.toHaveBeenCalled();
    expect(h.pool.execute).not.toHaveBeenCalled();
  });
});
describe("HQ strict derived cache storage", () => {
  it.each([
    "hash",
    "unknown",
    "decimal",
    "unsafe",
    "metadata",
    "filters",
    "details",
    "mode",
    "owner",
    "stateVersion",
    "cap",
  ])(
    "rejects %s corruption without serving/overwriting last good data",
    async kind => {
      const h = harness();
      await h.create().read(period);
      const id = hqOverviewCacheId(period),
        saved = h.pool.saved.get(id),
        envelope = JSON.parse(saved.state);
      if (kind === "hash") envelope.bodyHash = "0".repeat(64);
      if (kind === "unknown") envelope.body.report.rawRecords = [];
      if (kind === "decimal")
        envelope.body.report.totals.grossSales.knownSum = "1e6";
      if (kind === "unsafe")
        envelope.body.report.totals.bookingCount = Number.MAX_SAFE_INTEGER + 1;
      if (kind === "metadata") envelope.body.metadata.generationId++;
      if (kind === "filters") envelope.body.report.filters.year = "2026";
      if (kind === "details")
        envelope.body.report.bookings = [{ name: "private" }];
      if (kind === "mode") saved.mode = "sample";
      if (kind === "owner") saved.ownerUserId = 9;
      if (kind === "stateVersion") saved.stateVersion = 2;
      if (kind === "cap") {
        saved.bytes = HQ_OVERVIEW_MAX_BYTES + 1;
        saved.state = null;
      } else if (!["mode", "owner", "stateVersion"].includes(kind)) {
        if (kind !== "hash") envelope.bodyHash = hqOverviewHash(envelope.body);
        saved.state = JSON.stringify(envelope);
        saved.bytes = Buffer.byteLength(saved.state);
      }
      const original = saved.state;
      h.live.readPublished.mockClear();
      expect((await h.create().read(period)).status).toBe("unavailable");
      expect(h.live.readPublished).not.toHaveBeenCalled();
      expect(saved.state).toBe(original);
    }
  );
  it("rejects accessors/prototypes/symbols and owns validated objects", async () => {
    const h = harness();
    await h.create().read(period);
    const doc = decodeHqOverviewDocument(
      h.pool.saved.get(hqOverviewCacheId(period)).state
    );
    const captured = validateHqOverviewDocument(doc);
    doc.report.totals.bookingCount = 123;
    expect(captured.report.totals.bookingCount).toBe(1);
    expect(() =>
      validateHqOverviewDocument(
        Object.assign(Object.create({ hidden: 1 }), captured)
      )
    ).toThrow();
    expect(() =>
      validateHqOverviewDocument({ ...captured, [Symbol("hidden")]: true })
    ).toThrow();
    expect(() =>
      validateHqOverviewDocument(
        Object.defineProperty({ ...captured }, "summaryBuiltAt", {
          get: () => "bad",
          enumerable: true,
        })
      )
    ).toThrow();
  });
  it("uses only fixed exact IDs with status filters/caps, and no chunks or DDL", async () => {
    const h = harness();
    await h.create().read(period);
    for (const sql of h.pool.events) {
      expect(sql).not.toMatch(
        /CREATE|ALTER|DROP|TRUNCATE|DELETE|LIKE|\bIN\s*\(/i
      );
      expect(sql).not.toContain("chunk:");
      if (sql.startsWith("SELECT")) expect(sql).toContain("LIMIT 1");
    }
    expect(h.pool.events.find(s => s.includes("CASE WHEN"))).toContain(
      `<= ${HQ_OVERVIEW_MAX_BYTES}`
    );
    expect(h.pool.events.filter(s => s.startsWith("INSERT"))).toHaveLength(1);
  });
  it("checks the freshly locked publication before writing and refuses races", async () => {
    const h = harness();
    await h.create().read(period);
    const id = hqOverviewCacheId(period),
      doc = decodeHqOverviewDocument(h.pool.saved.get(id).state);
    h.pool.root = encodeHqLiveV2Sync(
      {
        version: 1,
        published: { ...h.state, resumeCursor: "different-publication" },
        stage: null,
      },
      fingerprint
    ).manifest;
    expect(await h.store.publish(period, doc, h.guard)).toBe(false);
    expect(h.pool.c.rollback).toHaveBeenCalled();
    expect(h.pool.c.commit).toHaveBeenCalledOnce();
  });
  it("allows a stable publication write under a freshly advanced no-op root lock", async () => {
    const h = harness();
    await h.create().read(period);
    const id = hqOverviewCacheId(period);
    const document = decodeHqOverviewDocument(h.pool.saved.get(id).state);
    h.pool.root = encodeHqLiveV2Sync(
      { version: 2, published: h.state, stage: null },
      fingerprint
    ).manifest;
    expect(await h.store.publish(period, document, h.guard)).toBe(true);
    expect(decodeHqOverviewDocument(h.pool.saved.get(id).state)).toEqual(
      document
    );
  });
  it("captures the publication candidate before awaits", async () => {
    const h = harness();
    await h.create().read(period);
    const id = hqOverviewCacheId(period),
      doc = decodeHqOverviewDocument(h.pool.saved.get(id).state);
    let n = 0;
    await h.store.publish(period, doc, async () => {
      if (++n === 1) doc.report.totals.grossSales.knownSum = "999.00";
    });
    expect(
      decodeHqOverviewDocument(h.pool.saved.get(id).state).report.totals
        .grossSales.knownSum
    ).toBe("10000.00");
  });
  it("binds every raw setting/database identity and distinguishes absent values", () => {
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: "private-db",
      HQ_LIVE_READ_ENABLED: "true",
    };
    const a = hqOverviewPrivateBindingHash(env, "pool-A");
    for (const key of [
      "DATABASE_URL",
      "HQ_ORBIT_REPORTING_BASE_URL",
      "HQ_ORBIT_REPORTING_API_KEY",
      "HQ_PORTAL_SYNC_TOKEN",
      "HQ_LIVE_SYNC_ENABLED",
      "HQ_LIVE_READ_ENABLED",
      "HQ_LIVE_INTERVAL_SECONDS",
      "HQ_LIVE_FRESHNESS_SECONDS",
    ])
      expect(
        hqOverviewPrivateBindingHash({ ...env, [key]: "changed" }, "pool-A")
      ).not.toBe(a);
    expect(hqOverviewPrivateBindingHash(env, "pool-B")).not.toBe(a);
    expect(a).not.toContain("private-db");
  });
});

// The growth report pins its request-owned facts to this same publication
// commitment without touching the unrelated annual overview cache.
import {
  readHqOverviewPublicationAnchor,
  sameHqOverviewAnchor,
} from "./management-hq-business-overview-store";
describe("read-only growth publication pin", () => {
  it("reads exactly one bounded root and never touches cache, chunks or transactions", async () => {
    const h = fakePool(stateFor());
    const pin = await readHqOverviewPublicationAnchor(h.pool, fingerprint);
    expect(pin?.publishedVersion).toBe(1);
    expect(pin?.sourceFingerprint).toBe(fingerprint);
    expect(h.execute).toHaveBeenCalledOnce();
    expect(h.execute.mock.calls[0][1]).toEqual([HQ_LIVE_SYNC_DATASET_ID]);
    expect(h.events[0]).toContain("LIMIT 1");
    expect(h.events[0]).toContain("CASE WHEN");
    expect(h.events[0]).not.toMatch(
      /FOR UPDATE|INSERT|DELETE|UPDATE management|chunk:/
    );
    expect(h.pool.getConnection).not.toHaveBeenCalled();
    expect(h.c.commit).not.toHaveBeenCalled();
  });
  it("stays stable when only the staging/root version advances", async () => {
    const state = stateFor(),
      h = fakePool(state);
    const first = await readHqOverviewPublicationAnchor(h.pool, fingerprint);
    h.root = encodeHqLiveV2Sync(
      { version: 2, published: state, stage: null },
      fingerprint
    ).manifest;
    expect(
      sameHqOverviewAnchor(
        first,
        await readHqOverviewPublicationAnchor(h.pool, fingerprint)
      )
    ).toBe(true);
  });
  it("detects replacement with unchanged publication version", async () => {
    const state = stateFor(),
      h = fakePool(state);
    const first = await readHqOverviewPublicationAnchor(h.pool, fingerprint);
    h.root = encodeHqLiveV2Sync(
      {
        version: 2,
        published: { ...state, resumeCursor: "new-publication-cursor" },
        stage: null,
      },
      fingerprint
    ).manifest;
    expect(
      sameHqOverviewAnchor(
        first,
        await readHqOverviewPublicationAnchor(h.pool, fingerprint)
      )
    ).toBe(false);
  });
  it("does not accept a foreign source fingerprint", async () => {
    const h = fakePool(stateFor());
    await expect(
      readHqOverviewPublicationAnchor(h.pool, "c".repeat(64))
    ).rejects.toThrow();
  });
  it.each(["", "x", "A".repeat(64), "a".repeat(63)])(
    "rejects invalid fingerprint before SQL: %s",
    async value => {
      const h = fakePool(stateFor());
      await expect(
        readHqOverviewPublicationAnchor(h.pool, value)
      ).rejects.toThrow();
      expect(h.execute).not.toHaveBeenCalled();
    }
  );
  it("returns null for absent source, never a fabricated empty publication", async () => {
    const pool: any = { execute: vi.fn(async () => [[], []]) };
    expect(await readHqOverviewPublicationAnchor(pool, fingerprint)).toBeNull();
  });
  it("rejects duplicate root rows", async () => {
    const h = fakePool(stateFor());
    const r = row(HQ_LIVE_SYNC_DATASET_ID, h.root);
    const pool: any = { execute: vi.fn(async () => [[r, r], []]) };
    await expect(
      readHqOverviewPublicationAnchor(pool, fingerprint)
    ).rejects.toThrow();
  });
  it.each(["mode", "owner", "version", "size", "json", "manifest"])(
    "rejects invalid source root %s",
    async kind => {
      const h = fakePool(stateFor());
      const r = row(HQ_LIVE_SYNC_DATASET_ID, h.root);
      if (kind === "mode") r.mode = "sample";
      if (kind === "owner") r.ownerUserId = 47;
      if (kind === "version") r.stateVersion = 99;
      if (kind === "size") {
        r.bytes = HQ_OVERVIEW_MAX_BYTES + 1;
        r.state = "null";
      }
      if (kind === "json") r.state = "{";
      if (kind === "manifest")
        r.state = JSON.stringify({ ...h.root, privateExtra: "not-allowed" });
      const pool: any = { execute: vi.fn(async () => [[r], []]) };
      await expect(
        readHqOverviewPublicationAnchor(pool, fingerprint)
      ).rejects.toThrow();
    }
  );
  it("does not turn SQL failures into an empty pin", async () => {
    const pool: any = {
      execute: vi.fn(async () => {
        throw new Error("private SQL failure");
      }),
    };
    await expect(
      readHqOverviewPublicationAnchor(pool, fingerprint)
    ).rejects.toThrow();
  });
});
