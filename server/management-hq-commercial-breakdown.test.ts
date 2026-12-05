import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import examples from "./fixtures/management-hq-implemented-http-examples.json";
import type { HqCommercialSource } from "../shared/management-hq-commercial";
import { validateHqCommercialBreakdown } from "../shared/management-hq-commercial";
import type {
  HqWireBookingPage,
  HqWireBookingPayload,
  HqWireEntity,
  HqWireReader,
} from "../shared/management-hq-wire";
import {
  createHqImplementedSampleDirectory,
  createHqImplementedSampleReader,
  runHqImplementedSampleScenario,
} from "./management-hq-implemented-fixtures";
import {
  createHqImplementedEngine,
  createHqImplementedMemoryStore,
  validateHqImplementedSyncState,
  type HqImplementedState,
} from "./management-hq-ingestion";
import { validateHqWireEntity } from "./management-hq-wire-contract";
import {
  canonicalHqJson,
  getHqReport,
  type HqIdentityDirectory,
} from "./management-hq-engine";
import * as engine from "./management-hq-engine";
import {
  HQ_COMMERCIAL_BREAKDOWN_LIMITS,
  readHqCommercialBreakdown,
} from "./management-hq-commercial-breakdown";

// Run with all five DB variables unset in a user/network namespace. Fixtures,
// actual wire validation, memory ingestion, and the existing financial engine
// only; never application bootstrap, providers, live DB or environment writes.
const DB_KEYS = [
  "DATABASE_URL",
  "DRIZZLE_DATABASE_URL",
  "MYSQL_URL",
  "DB_HOST",
  "TEST_DATABASE_URL",
] as const;
const NOW = new Date("2026-12-05T09:00:00.000Z");
const INPUT = { year: 2026, month: 1 };
let state: HqImplementedState;
const booking = (s = state) =>
  s.entities["booking:1"].entity.payload as HqWireBookingPayload;
function source(s = state): HqCommercialSource {
  return {
    publishedVersion: s.version,
    generationId: s.metadata.generationId,
    observedFrom: s.metadata.sourceObservationWindow.from,
    observedTo: s.metadata.sourceObservationWindow.to,
    publishedAt: s.metadata.publishedAt,
    sourceAgeSeconds: Math.max(
      s.metadata.sourceAgeSeconds,
      Math.floor(
        (NOW.getTime() - Date.parse(s.metadata.sourceObservationWindow.to)) /
          1000
      )
    ),
    stale: true,
    updateState: "updating",
    historyCoverage: "unknown",
  };
}
function options(
  directory: HqIdentityDirectory = createHqImplementedSampleDirectory()
) {
  return {
    state,
    directory,
    guard: vi.fn(async () => undefined),
    now: () => new Date(NOW),
    source: source(),
  };
}
function canonicalize(s = state) {
  for (const record of Object.values(s.entities)) {
    record.entity = validateHqWireEntity(record.entity);
    record.canonicalPayload = canonicalHqJson(record.entity);
  }
  s.metadata.counts.bookingCount = Object.values(s.entities).filter(
    r =>
      r.entity.entityType === "booking" &&
      !r.absent &&
      r.entity.payload.deleted !== true
  ).length;
  s.metadata.counts.businessCount = Object.values(s.entities).filter(
    r =>
      r.entity.entityType === "business" &&
      !r.absent &&
      r.entity.payload.deleted !== true
  ).length;
  validateHqImplementedSyncState({
    version: s.version,
    published: s,
    stage: null,
  });
}
function pending(p: HqWireBookingPayload, registered: boolean) {
  p.status = "pending";
  p.financials.bookingStatus = "pending";
  p.eligibility.pending = true;
  p.eligibility.activeSalesHeadline = false;
  if (registered)
    Object.assign(p.dates, {
      portalRegisteredAt: "2026-01-12T09:00:00.000Z",
      managementDate: "2026-01-12",
      dateSource: "portal_registered_at",
      month: "2026-01",
    });
}
function addBooking(bookingId: number, supplierId: number, tenantId?: number) {
  const entity = structuredClone(state.entities["booking:1"].entity);
  entity.entityId = bookingId;
  const p = entity.payload as HqWireBookingPayload;
  p.orbitBookingId = bookingId;
  p.bookingRef = `SYNTHETIC-${bookingId}`;
  p.products[0].supplierId = supplierId;
  p.products[0].supplierName = `Supplier ${supplierId}`;
  if (tenantId !== undefined) {
    const business = structuredClone(state.entities["business:90052"].entity);
    business.entityId = tenantId;
    const bp = business.payload as any;
    bp.orbitTenantId = tenantId;
    bp.identity.orbitTenantId = tenantId;
    bp.identity.ownerCandidates.forEach((v: any) => (v.tenantId = tenantId));
    bp.identity.members.forEach((v: any) => (v.tenantId = tenantId));
    state.entities[`business:${tenantId}`] = {
      entity: business,
      absent: false,
      canonicalPayload: "",
    };
    p.orbitTenantId = tenantId;
    p.identity = structuredClone(bp.identity);
  }
  state.entities[`booking:${bookingId}`] = {
    entity,
    absent: false,
    canonicalPayload: "",
  };
  return p;
}
function unavailable(
  result: Awaited<ReturnType<typeof readHqCommercialBreakdown>>
) {
  expect(result).toMatchObject({
    status: "unavailable",
    source: null,
    owners: [],
    suppliers: [],
    ownerGroups: 0,
    supplierGroups: 0,
    activeBookings: null,
    unresolvedActiveBookings: null,
    supplierIdentityWarnings: 0,
  });
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
}
beforeEach(async () => {
  for (const key of DB_KEYS) expect(process.env[key]).toBeUndefined();
  state = await runHqImplementedSampleScenario("initial");
});
afterEach(() => vi.restoreAllMocks());

describe("commercial breakdown from one implemented saved publication", () => {
  it("reuses the actual ordinary summary engine, copies financial coverage, and exposes only whitelisted owner fields", async () => {
    const deps = options(),
      before = structuredClone(state);
    const spy = vi.spyOn(engine, "getHqReport");
    const result = await readHqCommercialBreakdown(INPUT, deps);
    expect(result.status).toBe("available");
    expect(spy).toHaveBeenCalledWith(state, expect.anything(), INPUT, {
      details: { kind: "summary" },
    });
    const report = await spy.mock.results[0].value;
    expect(result.owners[0]).toEqual({
      userId: 101,
      name: "Synthetic Current Owner",
      attribution: "provisional_current_owner",
      bookingCount: 1,
      grossSales: report.agents[0].totals.grossSales,
      grossProfit: report.agents[0].totals.grossProfit,
      averageBookingValue: "10000.00",
    });
    expect(result).toMatchObject({
      activeBookings: 1,
      unresolvedActiveBookings: 0,
      ownerGroups: 1,
      supplierGroups: 1,
      calculatedAt: NOW.toISOString(),
      basis: "saved_reporting_date_cohort",
      shownLimit: 10,
    });
    expect(result.source).toEqual(deps.source);
    expect(result.suppliers[0]).toEqual({
      key: "id:1",
      name: "synthetic supplier",
      listedOnActiveBookings: 1,
      identity: "source_id",
    });
    expect(validateHqCommercialBreakdown(result, 2026, 1)).toEqual(result);
    expect(JSON.stringify(result)).not.toMatch(
      /SYN-MEMBER|open-id|bookingRef|netPrice|supplierNet|assignedStaff|settledJltIncome/
    );
    expect(state).toEqual(before);
  });

  it("passes derived registered-pending source through actual wire validation and memory ingestion before the DTO", async () => {
    const page = structuredClone(
      examples.beforeAmendment.body
    ) as HqWireBookingPage;
    pending(page.items[0].payload as HqWireBookingPayload, true);
    const reader: HqWireReader = {
      ...createHqImplementedSampleReader("initial"),
      bookings: async () => structuredClone(page),
    };
    const imported = await createHqImplementedEngine(
      reader,
      createHqImplementedMemoryStore()
    ).backfill();
    expect(imported.status).toBe("applied");
    if (imported.status !== "applied") throw new Error(imported.code);
    state = imported.state;
    const result = await readHqCommercialBreakdown(INPUT, options());
    expect(result).toMatchObject({ status: "available", activeBookings: 1 });
    expect(result.owners[0]).toMatchObject({
      averageBookingValue: "10000.00",
      grossSales: { knownSum: "10000.00", coveredCount: 1 },
      grossProfit: { knownSum: null, eligibleCount: 0 },
    });
    expect(result.suppliers[0].listedOnActiveBookings).toBe(1);
    expect(booking().eligibility.activeSalesHeadline).toBe(false);
  });

  it.each(["missing", "veto", "zero"] as const)(
    "retains %s source gross and the complete-population ABV policy",
    async mode => {
      pending(booking(), true);
      if (mode === "missing") {
        booking().financials.grossBookingValue = null;
        booking().financials.headlineGrossBookingValue = null;
      }
      if (mode === "veto") booking().financials.headlineEligible = false;
      if (mode === "zero") {
        booking().financials.grossBookingValue = 0;
        booking().financials.headlineGrossBookingValue = 0;
      }
      canonicalize();
      const result = await readHqCommercialBreakdown(INPUT, options());
      expect(result).toMatchObject({
        status: "available",
        activeBookings: 1,
        unresolvedActiveBookings: 0,
      });
      expect(result.owners[0].averageBookingValue).toBe(
        mode === "zero" ? "0.00" : null
      );
      expect(result.owners[0].grossSales.knownSum).toBe(
        mode === "zero" ? "0.00" : null
      );
      expect(result.owners[0].grossProfit.knownSum).toBeNull();
      expect(result.suppliers[0].listedOnActiveBookings).toBe(1);
    }
  );

  it("withholds an owner ABV for a partially covered full active population, not a covered-subset average", async () => {
    addBooking(2, 1).financials.grossBookingValue = null;
    (
      state.entities["booking:2"].entity.payload as HqWireBookingPayload
    ).financials.headlineGrossBookingValue = null;
    canonicalize();
    const result = await readHqCommercialBreakdown(INPUT, options());
    expect(result.owners[0]).toMatchObject({
      bookingCount: 2,
      averageBookingValue: null,
      grossSales: {
        knownSum: "10000.00",
        coveredCount: 1,
        eligibleCount: 2,
        missingCount: 1,
      },
    });
  });

  it.each(["unregistered", "cancelled", "undated", "other_month"])(
    "excludes %s parents from active supplier/owner rows with explicit zero company counts",
    async mode => {
      if (mode === "cancelled")
        state = await runHqImplementedSampleScenario("cancelled");
      else if (mode === "unregistered") pending(booking(), false);
      else if (mode === "other_month")
        Object.assign(booking().dates, {
          bookedOn: "2026-02-10",
          managementDate: "2026-02-10",
          month: "2026-02",
        });
      else {
        Object.assign(booking().dates, {
          bookedOn: null,
          managementDate: null,
          month: null,
          dateSource: "unavailable",
        });
        booking().eligibility.undated = true;
        booking().eligibility.activeSalesHeadline = false;
      }
      canonicalize();
      const result = await readHqCommercialBreakdown(INPUT, options());
      expect(result).toMatchObject({
        status: "available",
        owners: [],
        suppliers: [],
        ownerGroups: 0,
        supplierGroups: 0,
        activeBookings: 0,
        unresolvedActiveBookings: 0,
      });
    }
  );

  it("counts each supplier once per active parent, ignores raw child status/prices and never allocates money", async () => {
    const base = booking().products[0];
    booking().products = [
      {
        ...base,
        id: 1,
        bookingStatus: "private_unknown_status",
        price: "99999999.99",
        netPrice: null,
      },
      { ...base, id: 2, bookingStatus: "cancelled" },
      {
        ...base,
        id: 3,
        supplierId: 2,
        supplierName: "Other supplier",
        bookingStatus: null,
      },
      {
        ...base,
        id: 4,
        supplierId: 2,
        supplierName: "Other supplier",
        bookingStatus: "pending",
      },
    ];
    canonicalize();
    const result = await readHqCommercialBreakdown(INPUT, options());
    expect(result.status).toBe("available");
    expect(result.suppliers.map(row => row.listedOnActiveBookings)).toEqual([
      1, 1,
    ]);
    expect(
      result.suppliers.reduce((sum, row) => sum + row.listedOnActiveBookings, 0)
    ).toBe(2);
    expect(result.activeBookings).toBe(1);
    expect(result.owners[0].grossSales.knownSum).toBe("10000.00");
    expect(result.owners[0].grossProfit.knownSum).toBe("1500.00");
    for (const row of result.suppliers)
      expect(Object.keys(row).sort()).toEqual([
        "identity",
        "key",
        "listedOnActiveBookings",
        "name",
      ]);
    expect(JSON.stringify(result)).not.toMatch(
      /private_unknown_status|99999999|netPrice|price|allocation/
    );
  });

  it("uses source IDs first, normalizes null-ID names only, and keeps a single empty identity bucket", async () => {
    const base = booking().products[0];
    booking().products = [
      { ...base, id: 1, supplierId: 7, supplierName: "Same Name" },
      { ...base, id: 2, supplierId: 8, supplierName: "Same Name" },
      { ...base, id: 3, supplierId: null, supplierName: "  Same   Name  " },
      { ...base, id: 4, supplierId: null, supplierName: "same name" },
      { ...base, id: 5, supplierId: null, supplierName: "   " },
      { ...base, id: 6, supplierId: null, supplierName: null },
    ];
    canonicalize();
    const result = await readHqCommercialBreakdown(INPUT, options());
    expect(result).toMatchObject({
      status: "available",
      supplierGroups: 4,
      supplierIdentityWarnings: 2,
    });
    expect(result.suppliers.map(row => row.key)).toEqual([
      "id:7",
      "id:8",
      "name:same name",
      "unknown",
    ]);
    expect(
      result.suppliers.every(row => row.listedOnActiveBookings === 1)
    ).toBe(true);
  });

  it("makes same-ID conflicting names neutral and stable across input order", async () => {
    const base = booking().products[0];
    booking().products = [
      { ...base, id: 1, supplierName: "Alpha" },
      { ...base, id: 2, supplierName: "Beta" },
    ];
    canonicalize();
    const a = await readHqCommercialBreakdown(INPUT, options());
    booking().products.reverse();
    canonicalize();
    const b = await readHqCommercialBreakdown(INPUT, options());
    expect(a.suppliers).toEqual([
      {
        key: "id:1",
        name: "Supplier 1",
        identity: "source_id",
        listedOnActiveBookings: 1,
      },
    ]);
    expect(b).toEqual(a);
    expect(a.supplierIdentityWarnings).toBe(1);
  });

  it("retains an unknown group when the complete raw child list is empty", async () => {
    booking().products = [];
    canonicalize();
    const result = await readHqCommercialBreakdown(INPUT, options());
    expect(result.suppliers).toEqual([
      {
        key: "unknown",
        name: "Unknown supplier",
        identity: "unknown",
        listedOnActiveBookings: 1,
      },
    ]);
    expect(result.supplierIdentityWarnings).toBe(1);
  });

  it("counts unresolved active parents exactly, without manufacturing people from source owner IDs", async () => {
    const directory = {
      resolve: vi.fn(async () => null),
      resolveCurrentOwner: vi.fn(async () => null),
    };
    const result = await readHqCommercialBreakdown(INPUT, options(directory));
    expect(result).toMatchObject({
      status: "available",
      activeBookings: 1,
      unresolvedActiveBookings: 1,
      owners: [],
      ownerGroups: 0,
    });
    expect(result.suppliers[0].listedOnActiveBookings).toBe(1);
  });

  it("does not count source candidates resolved to non-agent roles as current owners", async () => {
    const directory = {
      resolve: async () => null,
      resolveCurrentOwner: async () => ({
        userId: 999,
        uniqueAgentId: null,
        name: "Staff",
        role: "staff",
      }),
    };
    const result = await readHqCommercialBreakdown(INPUT, options(directory));
    expect(result).toMatchObject({
      status: "available",
      unresolvedActiveBookings: 1,
      ownerGroups: 0,
    });
  });

  it("excludes absent and explicit-demo raw tombstones rather than reading retained supplier children", async () => {
    addBooking(2, 2);
    state.entities["booking:2"].absent = true;
    const deleted: HqWireEntity = {
      entityType: "booking",
      entityId: 3,
      revision: 1,
      payload: {
        deleted: true,
        reason: "source_absent_or_now_explicit_demo",
        entityType: "booking",
        entityId: 3,
      },
    };
    state.entities["booking:3"] = {
      entity: deleted,
      absent: false,
      canonicalPayload: "",
    };
    canonicalize();
    const report = await getHqReport(
      state,
      createHqImplementedSampleDirectory(),
      INPUT,
      { details: { kind: "summary" } }
    );
    expect(report.cohorts.tombstoneCount).toBe(2);
    const result = await readHqCommercialBreakdown(INPUT, options());
    expect(result).toMatchObject({
      status: "available",
      activeBookings: 1,
      supplierGroups: 1,
    });
    expect(result.suppliers[0].key).toBe("id:1");
  });

  it("keeps unsupported-currency amounts unknown and never adds FX or raw-product fallback", async () => {
    // Defensive corruption seam: normal strong wire validation permits GBP only.
    (booking().financials as any).currency = "EUR";
    const result = await readHqCommercialBreakdown(INPUT, options());
    expect(result).toMatchObject({ status: "available", activeBookings: 1 });
    expect(result.owners[0]).toMatchObject({
      averageBookingValue: null,
      grossSales: { knownSum: null, coveredCount: 0 },
      grossProfit: { knownSum: null },
    });
    expect(result.suppliers[0].listedOnActiveBookings).toBe(1);
  });

  it("returns deterministic top tens but reconciles group/identity counts and unresolved bookings over all rows", async () => {
    booking().products[0].supplierName = "Supplier 1";
    for (let n = 2; n <= 15; n++) addBooking(n, n, 100_000 + n);
    addBooking(16, 1);
    canonicalize();
    const directory: HqIdentityDirectory = {
      resolve: async () => null,
      resolveCurrentOwner: async link =>
        link.orbitTenantId === 100_015
          ? null
          : {
              userId: link.orbitTenantId!,
              uniqueAgentId: null,
              name: `Owner ${link.orbitTenantId}`,
              role: "agent",
            },
    };
    const result = await readHqCommercialBreakdown(INPUT, options(directory));
    expect(result).toMatchObject({
      status: "available",
      activeBookings: 16,
      unresolvedActiveBookings: 1,
      ownerGroups: 14,
      supplierGroups: 15,
    });
    expect(result.owners).toHaveLength(10);
    expect(result.suppliers).toHaveLength(10);
    expect(result.owners[0]).toMatchObject({ userId: 90052, bookingCount: 2 });
    expect(result.owners.slice(1).map(row => row.userId)).toEqual([
      100002, 100003, 100004, 100005, 100006, 100007, 100008, 100009, 100010,
    ]);
    expect(result.suppliers[0]).toMatchObject({
      key: "id:1",
      listedOnActiveBookings: 2,
    });
    expect(result.suppliers.slice(1).map(row => row.key)).toEqual([
      "id:10",
      "id:11",
      "id:12",
      "id:13",
      "id:14",
      "id:15",
      "id:2",
      "id:3",
      "id:4",
    ]);
  });

  it("counts identity warnings across groups omitted from the top ten", async () => {
    for (let n = 2; n <= 12; n++) addBooking(n, n);
    const p = state.entities["booking:12"].entity
      .payload as HqWireBookingPayload;
    p.products[0].supplierId = null;
    p.products[0].supplierName = null;
    canonicalize();
    const result = await readHqCommercialBreakdown(INPUT, options());
    expect(result).toMatchObject({
      status: "available",
      supplierGroups: 12,
      supplierIdentityWarnings: 1,
    });
    expect(result.suppliers.some(row => row.key === "unknown")).toBe(false);
  });

  it("fails closed on directory lookup rejection and never exposes the rejection payload", async () => {
    unavailable(
      await readHqCommercialBreakdown(
        INPUT,
        options({
          resolve: async () => null,
          resolveCurrentOwner: async () => {
            throw new Error("PRIVATE DIRECTORY");
          },
        })
      )
    );
  });

  it("preserves the ordinary engine's canonical current-owner identity conflict denial", async () => {
    addBooking(2, 2, 100002);
    canonicalize();
    const directory = {
      resolve: async () => null,
      resolveCurrentOwner: async (link: any) => ({
        userId: 101,
        uniqueAgentId: null,
        name: `PRIVATE ${link.orbitTenantId}`,
        role: "agent",
      }),
    };
    unavailable(await readHqCommercialBreakdown(INPUT, options(directory)));
  });

  it.each([
    "state_version",
    "generation",
    "from",
    "to",
    "publication",
    "negative_age",
    "freshness",
    "invalid_date",
    "scope",
  ])(
    "fails closed on mismatched %s metadata before directory I/O",
    async mutation => {
      const deps = options(),
        resolve = vi.spyOn(deps.directory, "resolveCurrentOwner");
      if (mutation === "state_version") deps.source.publishedVersion++;
      if (mutation === "generation") deps.source.generationId++;
      if (mutation === "from")
        deps.source.observedFrom = "2026-11-21T11:59:59.000Z";
      if (mutation === "to")
        deps.source.observedTo = "2026-11-23T12:00:00.000Z";
      if (mutation === "publication")
        deps.source.publishedAt = "2026-11-23T12:00:00.000Z";
      if (mutation === "negative_age") deps.source.sourceAgeSeconds = -1;
      if (mutation === "freshness") deps.source.sourceAgeSeconds = 0;
      if (mutation === "invalid_date") {
        deps.source.observedFrom = "2026-02-30T12:00:00.000Z";
        state.metadata.sourceObservationWindow.from = deps.source.observedFrom;
      }
      if (mutation === "scope") (state as any).scope = "other";
      unavailable(await readHqCommercialBreakdown(INPUT, deps));
      expect(resolve).not.toHaveBeenCalled();
    }
  );

  it("rejects a false stale flag and source age that drops saved age plus elapsed publication time", async () => {
    const fresh = options();
    fresh.source.stale = false;
    unavailable(await readHqCommercialBreakdown(INPUT, fresh));
    const elapsed = options();
    state.metadata.sourceAgeSeconds = 100;
    unavailable(await readHqCommercialBreakdown(INPUT, elapsed));
  });

  it.each([
    { year: 1999, month: 1 },
    { year: 2101, month: 1 },
    { year: 2026, month: 0 },
    { year: 2026, month: 13 },
    { year: 2026.5, month: 1 },
  ])("rejects invalid input %j", async input => {
    await expect(readHqCommercialBreakdown(input, options())).rejects.toThrow(
      "HQ_COMMERCIAL_BREAKDOWN_INVALID_OR_OVER_CAP"
    );
  });

  it("rejects invalid calculatedAt rather than manufacturing a valid current date", async () => {
    await expect(
      readHqCommercialBreakdown(INPUT, {
        ...options(),
        now: () => new Date(NaN),
      })
    ).rejects.toThrow("HQ_COMMERCIAL_BREAKDOWN_INVALID_OR_OVER_CAP");
  });

  it("rejects malformed report metadata and coverage without invented zero financials", async () => {
    const report = await getHqReport(
      state,
      createHqImplementedSampleDirectory(),
      INPUT,
      { details: { kind: "summary" } }
    );
    report.agents[0].totals.grossSales.coveredCount = -1;
    vi.spyOn(engine, "getHqReport").mockResolvedValueOnce(report);
    unavailable(await readHqCommercialBreakdown(INPUT, options()));
  });

  it("rejects a summary report from a different saved generation", async () => {
    const report = await getHqReport(
      state,
      createHqImplementedSampleDirectory(),
      INPUT,
      { details: { kind: "summary" } }
    );
    report.generationId = state.metadata.generationId + 1;
    vi.spyOn(engine, "getHqReport").mockResolvedValueOnce(report);
    unavailable(await readHqCommercialBreakdown(INPUT, options()));
  });

  it("retains the ordinary 20,000 entity cap and suppresses an invalid report", async () => {
    const original = state.entities["booking:1"];
    state.entities = Object.fromEntries(
      Array.from({ length: 20_001 }, (_, n) => [`booking:${n + 1}`, original])
    );
    unavailable(await readHqCommercialBreakdown(INPUT, options()));
  });

  it("rejects overlong names even outside the top ten rather than silently shortening them", async () => {
    for (let n = 2; n <= 12; n++) addBooking(n, n);
    (
      state.entities["booking:12"].entity.payload as HqWireBookingPayload
    ).products[0].supplierName = "x".repeat(513);
    canonicalize();
    unavailable(await readHqCommercialBreakdown(INPUT, options()));
  });

  it("preserves full UTF-8 names within the exact 64-KiB DTO cap", async () => {
    expect(HQ_COMMERCIAL_BREAKDOWN_LIMITS.outputBytes).toBe(64 * 1024);
    booking().products[0].supplierName = "界".repeat(512);
    for (let n = 2; n <= 10; n++) {
      const p = addBooking(n, n, 100000 + n);
      p.products[0].supplierName = "界".repeat(512);
    }
    canonicalize();
    const directory: HqIdentityDirectory = {
      resolve: async () => null,
      resolveCurrentOwner: async link => ({
        userId: link.orbitTenantId!,
        uniqueAgentId: null,
        name: "界".repeat(512),
        role: "agent",
      }),
    };
    const result = await readHqCommercialBreakdown(INPUT, options(directory));
    expect(result.status).toBe("available");
    expect(result.owners.every(row => row.name.length === 512)).toBe(true);
    expect(result.suppliers.every(row => row.name.length === 512)).toBe(true);
    expect(
      Buffer.byteLength(JSON.stringify(result), "utf8")
    ).toBeLessThanOrEqual(64 * 1024);
  });

  it.each([0, 1])(
    "applies the inclusive whole-DTO byte boundary without stripping (%s byte over limit)",
    async over => {
      // The schema's own field limits normally keep top-ten DTOs far below 64KiB.
      // Instrument ONLY the final serialized DTO byte count to exercise the exact
      // inclusive boundary, leaving source/engine byte measurement unchanged.
      const actual = Buffer.byteLength;
      vi.spyOn(Buffer, "byteLength").mockImplementation((value, encoding) =>
        typeof value === "string" &&
        value.includes('"basis":"saved_reporting_date_cohort"')
          ? HQ_COMMERCIAL_BREAKDOWN_LIMITS.outputBytes + over
          : actual(value, encoding)
      );
      const result = await readHqCommercialBreakdown(INPUT, options());
      if (over) unavailable(result);
      else expect(result.status).toBe("available");
    }
  );

  it("rejects more than 100,000 examined raw children rather than returning a partial top ten", async () => {
    expect(HQ_COMMERCIAL_BREAKDOWN_LIMITS.examinedChildren).toBe(100_000);
    const base = structuredClone(booking().products[0]);
    for (let n = 1; n <= 21; n++) {
      const p = n === 1 ? booking() : addBooking(n, 1);
      p.products = Array.from({ length: 5000 }, (_, i) => ({
        ...base,
        id: i + 1,
      }));
      state.entities[`booking:${n}`].entity = validateHqWireEntity(
        state.entities[`booking:${n}`].entity
      );
    }
    unavailable(await readHqCommercialBreakdown(INPUT, options()));
  });

  it("rejects more than 20,000 distinct supplier groups without silently ignoring the remainder", async () => {
    expect(HQ_COMMERCIAL_BREAKDOWN_LIMITS.supplierGroups).toBe(20_000);
    const base = structuredClone(booking().products[0]);
    for (let n = 1; n <= 5; n++) {
      const p = n === 1 ? booking() : addBooking(n, n);
      p.products = Array.from({ length: 5000 }, (_, i) => ({
        ...base,
        id: i + 1,
        supplierId: n * 10000 + i,
      }));
      state.entities[`booking:${n}`].entity = validateHqWireEntity(
        state.entities[`booking:${n}`].entity
      );
    }
    unavailable(await readHqCommercialBreakdown(INPUT, options()));
  });

  it("cooperatively checks and permanently latches authorization during the raw supplier child loop", async () => {
    const base = structuredClone(booking().products[0]);
    booking().products = Array.from({ length: 5000 }, (_, i) => ({
      ...base,
      id: i + 1,
      supplierId: i + 1,
    }));
    addBooking(2, 1).products = Array.from({ length: 5000 }, (_, i) => ({
      ...base,
      id: i + 1,
      supplierId: i + 1,
    }));
    const deps = options();
    const original = engine.getHqReport;
    let supplierPhase = false;
    vi.spyOn(engine, "getHqReport").mockImplementation(async (...args) => {
      const report = await original(...args);
      // The report's closing guard is allowed; the next checkpoint should deny.
      supplierPhase = true;
      return report;
    });
    let postReportChecks = 0;
    deps.guard = vi.fn(async () => {
      if (supplierPhase && ++postReportChecks >= 2)
        throw new Error("CPU_DENIED");
    });
    await expect(readHqCommercialBreakdown(INPUT, deps)).rejects.toThrow(
      "CPU_DENIED"
    );
  });

  it.each([new Error("DENIED"), null, undefined])(
    "latches guard denial (%s) swallowed by the report, prevents later I/O and never returns salvage",
    async failure => {
      const deps = options();
      let deny = false;
      const resolve = vi
        .spyOn(deps.directory, "resolveCurrentOwner")
        .mockImplementation(async () => {
          deny = true;
          return {
            userId: 101,
            uniqueAgentId: null,
            name: "Owner",
            role: "agent",
          };
        });
      const staff = vi.spyOn(deps.directory, "resolveAssignedStaff");
      deps.guard = vi.fn(async () => {
        if (deny) {
          deny = false;
          throw failure;
        }
      });
      let rejected = false,
        caught: unknown;
      try {
        await readHqCommercialBreakdown(INPUT, deps);
      } catch (error) {
        rejected = true;
        caught = error;
      }
      expect(rejected).toBe(true);
      expect(caught).toBe(failure);
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(staff).not.toHaveBeenCalled();
    }
  );

  it("guards before work and again after final CPU/output validation", async () => {
    const deps = options();
    deps.guard.mockRejectedValueOnce(new Error("BEFORE"));
    const resolve = vi.spyOn(deps.directory, "resolveCurrentOwner");
    await expect(readHqCommercialBreakdown(INPUT, deps)).rejects.toThrow(
      "BEFORE"
    );
    expect(resolve).not.toHaveBeenCalled();
    const after = options();
    const valid = await readHqCommercialBreakdown(INPUT, after);
    expect(valid.status).toBe("available");
    const lastCall = after.guard.mock.calls.length;
    const guarded = options();
    let calls = 0;
    guarded.guard = vi.fn(async () => {
      if (++calls >= lastCall) throw new Error("FINAL");
    });
    await expect(readHqCommercialBreakdown(INPUT, guarded)).rejects.toThrow(
      "FINAL"
    );
  });
});
