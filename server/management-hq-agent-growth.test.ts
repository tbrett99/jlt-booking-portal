import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  hqAgentGrowthInput,
  hqAgentGrowthSegments,
} from "../shared/management-hq-agent-growth";
import {
  buildHqAgentGrowth,
  readHqAgentGrowth,
  HQ_AGENT_GROWTH_LIMITS,
  type HqGrowthAgentContext,
  type HqGrowthBuildContext,
  type HqGrowthBookingFact,
} from "./management-hq-agent-growth";
import {
  createHqImplementedEngine,
  createHqImplementedMemoryStore,
  type HqImplementedState,
} from "./management-hq-ingestion";
import {
  createHqImplementedSampleReader,
  createHqImplementedSampleDirectory,
} from "./management-hq-implemented-fixtures";
import type { HqWireBookingPayload } from "../shared/management-hq-wire";

// Deliberately isolated synthetic evidence only. Never acquire a DB or source client.
const now = new Date("2026-12-01T12:00:00Z");
let base: HqImplementedState;
beforeAll(async () => {
  const result = await createHqImplementedEngine(
    createHqImplementedSampleReader("initial"),
    createHqImplementedMemoryStore()
  ).backfill();
  if (result.status !== "applied") throw new Error(result.code);
  base = result.state;
});
const agent = (
  id = 101,
  changes: Partial<HqGrowthAgentContext> = {}
): HqGrowthAgentContext => ({
  userId: id,
  name: `Agent ${id}`,
  uniqueAgentId: `JLT-${id}`,
  membershipTier: "Business Class",
  membershipStatus: "active",
  portalStatus: "active",
  isActive: true,
  dateJoined: "2026-02-01",
  trainingStage: "Training",
  ...changes,
});
const fact = (
  date: string,
  ownerUserId: number | null = 101,
  grossSales: string | null = "100.00"
): HqGrowthBookingFact => ({
  reportingDate: date,
  ownerUserId,
  grossSales,
  grossSalesEligible: true,
});
const context = (
  changes: Partial<HqGrowthBuildContext> = {}
): HqGrowthBuildContext => ({
  metadata: {
    ...structuredClone(base.metadata),
    sourceObservationWindow: {
      from: "2026-12-01T11:59:00Z",
      to: now.toISOString(),
    },
    publishedAt: now.toISOString(),
  },
  stateVersion: 1,
  now,
  agents: [agent()],
  academy: [],
  facts: [],
  ownerLookupCount: 0,
  ...changes,
});
const build = (
  facts: HqGrowthBookingFact[] = [],
  input: any = undefined,
  changes: Partial<HqGrowthBuildContext> = {}
) => buildHqAgentGrowth(input, context({ facts, ...changes }));
const booking = (state: HqImplementedState) =>
  state.entities["booking:1"].entity.payload as HqWireBookingPayload;
const source = (date = "2026-11-22"): HqImplementedState => {
  const state = structuredClone(base),
    p = booking(state);
  p.dates.managementDate = date;
  p.dates.bookedOn = date;
  p.dates.month = date.slice(0, 7);
  return state;
};
function dbMock(
  results: unknown[][] = [[agent()], [], []],
  callback?: (call: number) => Promise<void>
) {
  const queries: any[] = [];
  const db = {
    select: vi.fn((projection: any) => {
      const index = queries.length;
      const chain: any = { projection, limitValue: null };
      for (const name of [
        "from",
        "leftJoin",
        "innerJoin",
        "where",
        "orderBy",
        "groupBy",
      ])
        chain[name] = vi.fn(() => chain);
      chain.limit = vi.fn(async (n: number) => {
        chain.limitValue = n;
        await callback?.(index);
        return results[index] ?? [];
      });
      queries.push(chain);
      return chain;
    }),
  };
  return { db, queries };
}
async function read(
  state = source(),
  options: {
    results?: any[][];
    guard?: () => Promise<void>;
    directory?: any;
    callback?: (n: number) => Promise<void>;
    input?: any;
  } = {}
) {
  const mock = dbMock(options.results, options.callback);
  const directory = options.directory ?? createHqImplementedSampleDirectory();
  const result = await readHqAgentGrowth(options.input, {
    state,
    db: mock.db,
    directory,
    guard: options.guard ?? (async () => {}),
    now,
  });
  return { result, ...mock };
}

describe("Agent Growth strict input", () => {
  it("defaults absent input and fixes page size", () =>
    expect(hqAgentGrowthInput.parse(undefined)).toEqual({ page: 0 }));
  it.each([
    { page: -1 },
    { page: 200 },
    { page: 1.5 },
    { page: "1" },
    { pageSize: 100 },
    { search: "x".repeat(101) },
    { search: "private\ninput" },
    { membershipTiers: Array(21).fill("tier") },
    { joinedFrom: "2026-02-30" },
    { joinedFrom: "2026-03-01", joinedTo: "2026-02-01" },
    { segment: "inactive" },
  ])("rejects invalid or uncapped input %j", input =>
    expect(hqAgentGrowthInput.safeParse(input).success).toBe(false)
  );
});

describe("Agent Growth calendar and available history", () => {
  it("uses inclusive 30/60/90 calendar boundaries and excludes the future", () => {
    const r = build([
      fact("2026-12-01"),
      fact("2026-11-02"),
      fact("2026-11-01"),
      fact("2026-10-03"),
      fact("2026-10-02"),
      fact("2026-09-03"),
      fact("2026-09-02"),
      fact("2026-12-02"),
    ]);
    expect(r.rows[0].counts).toMatchObject({
      current30: 2,
      previous30: 2,
      trailing60: 4,
      trailing90: 6,
      availableHistory: 7,
      repeatInAvailableHistory: 6,
      repeatCurrent30: 2,
    });
    expect(r.rows[0].firstBookingDate).toBe("2026-09-02");
    expect(r.rows[0].lastBookingDate).toBe("2026-12-01");
    expect(r.windows).toMatchObject({
      current30From: "2026-11-02",
      previous30From: "2026-10-03",
      previous30To: "2026-11-01",
      trailing90From: "2026-09-03",
    });
  });
  it("first/last span all available history, not just 90 days", () => {
    const row = build([fact("2020-01-01"), fact("2026-11-30")]).rows[0];
    expect(row.firstBookingDate).toBe("2020-01-01");
    expect(row.counts.availableHistory).toBe(2);
    expect(row.counts.trailing90).toBe(1);
  });
  it("repeat bookings include second current booking regardless of unordered input", () => {
    const row = build([
      fact("2026-11-30"),
      fact("2026-11-02"),
      fact("2026-11-02"),
    ]).rows[0];
    expect(row.counts.repeatCurrent30).toBe(2);
    expect(row.counts.repeatInAvailableHistory).toBe(2);
  });
  it("anchors stale source windows to the saved observation end", () => {
    const r = build([fact("2026-11-22"), fact("2026-11-23")], undefined, {
      metadata: base.metadata,
    });
    expect(r.windows.endDate).toBe("2026-11-22");
    expect(r.rows[0].counts.availableHistory).toBe(1);
    expect(r.source.sourceAgeSeconds).toBeGreaterThan(
      base.metadata.sourceAgeSeconds
    );
    expect(r.source.freshnessBasis).toContain("saved");
    expect(r.source.stale).toBe(true);
  });
  it("old saved zero-age/stale-false metadata becomes stale without claiming a live source check", () => {
    const metadata = context().metadata;
    metadata.sourceObservationWindow = {
      from: "2026-11-28T11:59:00Z",
      to: "2026-11-28T12:00:00Z",
    };
    metadata.publishedAt = "2026-11-28T12:00:00Z";
    metadata.sourceAgeSeconds = 0;
    metadata.stale = false;
    const r = build([], undefined, { metadata });
    expect(r.source.sourceAgeSeconds).toBe(259200);
    expect(r.source.stale).toBe(true);
    expect(r.windows.endDate).toBe("2026-11-28");
  });
  it("conservative age preserves saved source age plus elapsed publication time", () => {
    const metadata = context().metadata;
    metadata.sourceObservationWindow = {
      from: "2026-12-01T11:59:00Z",
      to: "2026-12-01T11:59:00Z",
    };
    metadata.publishedAt = "2026-12-01T11:59:00Z";
    metadata.sourceAgeSeconds = 800;
    expect(build([], undefined, { metadata }).source.sourceAgeSeconds).toBe(
      860
    );
  });
  it("configuration can tighten freshness but cannot weaken saved source policy", () => {
    const metadata = context().metadata;
    metadata.sourceAgeSeconds = 100;
    expect(
      build([], undefined, { metadata, freshnessTargetSeconds: 60 }).source
    ).toMatchObject({ freshnessTargetSeconds: 60, stale: true });
    expect(
      build([], undefined, { metadata, freshnessTargetSeconds: 3600 }).source
        .freshnessTargetSeconds
    ).toBe(900);
  });
  it("caps future source observations at now without including future reporting dates", () => {
    const metadata = context().metadata;
    metadata.sourceObservationWindow.to = "2026-12-05T12:00:00Z";
    metadata.publishedAt = "2026-12-05T12:01:00Z";
    const r = build([fact("2026-12-01"), fact("2026-12-02")], undefined, {
      metadata,
    });
    expect(r.windows.asOf).toBe(now.toISOString());
    expect(r.rows[0].counts.availableHistory).toBe(1);
  });
  it("uses London date at summer midnight while UTC date differs", () => {
    const at = new Date("2026-06-01T23:30:00Z"),
      metadata = context().metadata;
    metadata.sourceObservationWindow = {
      from: at.toISOString(),
      to: at.toISOString(),
    };
    metadata.publishedAt = at.toISOString();
    const r = build(
      [fact("2026-06-02"), fact("2026-05-04"), fact("2026-05-03")],
      undefined,
      { now: at, metadata }
    );
    expect(r.windows.endDate).toBe("2026-06-02");
    expect(r.windows.current30From).toBe("2026-05-04");
    expect(r.rows[0].counts.current30).toBe(2);
  });
  it.each(["2026-03-29T12:00:00Z", "2026-10-25T12:00:00Z"])(
    "DST transition %s uses calendar date boundaries",
    value => {
      const at = new Date(value),
        metadata = context().metadata;
      metadata.sourceObservationWindow = { from: value, to: value };
      metadata.publishedAt = value;
      const r = build([], undefined, { now: at, metadata });
      expect(
        Date.parse(r.windows.endDate) - Date.parse(r.windows.current30From)
      ).toBe(29 * 86_400_000);
    }
  );
  it("does not infer missing/invalid join dates from account creation", () => {
    const rows = build([], undefined, {
      agents: [
        agent(101, { dateJoined: null }),
        agent(102, { dateJoined: "2026-02-30" }),
      ],
    }).rows;
    expect(
      rows.every(
        row => row.joinedDate === null && row.joinedDateBasis === "unknown"
      )
    ).toBe(true);
  });
});

describe("Agent Growth exclusive classification and privacy", () => {
  it.each([
    [[], "no_observed_bookings"],
    [["2026-11-30"], "first_booking"],
    [["2026-11-30", "2026-11-29"], "growing"],
    [["2026-10-31", "2026-10-30"], "slowing"],
    [["2026-11-30", "2026-10-31"], "booking_regularly"],
    [["2025-01-01", "2025-02-01"], "repeat_booking"],
  ])("classifies %j once as %s", (dates, segment) => {
    const result = build((dates as string[]).map(date => fact(date)));
    expect(result.rows[0].segment).toBe(segment);
    expect(Object.values(result.segmentCounts).reduce((a, b) => a + b, 0)).toBe(
      1
    );
  });
  it("does not turn unresolved company links into per-person mapping failures", () => {
    const r = build([fact("2026-11-30", null)]);
    expect(r.mapping.unresolvedBookingCount).toBe(1);
    expect(r.segmentCounts.review_link).toBe(0);
    expect(r.rows[0]).toMatchObject({
      segment: "no_observed_bookings",
      priorityKind: "observation_only",
    });
    expect(r.rows[0].reason).toContain(
      "No linked bookings found in available history"
    );
    expect(r.rows[0].reason).toContain("not proof of no sales");
  });
  it("one old first observation is not prioritized above recent sales activity", () => {
    const r = build(
      [fact("2020-01-01"), fact("2026-11-30", 102), fact("2026-11-29", 102)],
      undefined,
      { agents: [agent(), agent(102)] }
    );
    expect(r.rows[0].userId).toBe(102);
    expect(r.rows[1].segment).toBe("first_booking");
    expect(r.rows[1].priorityKind).toBe("observation_only");
    expect(r.rows[1].reason).toContain("2020-01-01");
  });
  it("never claims full identity ownership coverage even with all observed facts mapped", () => {
    const r = build([fact("2026-11-30")]);
    expect(r.mapping.ownershipLinkCoverage).toBe("incomplete");
    expect(r.rows[0].flags).toContain("ownership_link_coverage_incomplete");
  });
  it("keeps gross coverage exact and never invents unknown sums as zero", () => {
    const row = build([
      fact("2026-11-30", 101, "0.10"),
      fact("2026-11-30", 101, "0.20"),
      fact("2026-11-30", 101, null),
    ]).rows[0];
    expect(row.grossSales.current30).toEqual({
      knownSum: "0.30",
      eligibleCount: 3,
      coveredCount: 2,
      missingCount: 1,
    });
    expect(row.grossSales.previous30.knownSum).toBeNull();
  });
  it("retains explicit financial exclusion without excluding eligible active counts", () => {
    const f = fact("2026-11-30");
    f.grossSalesEligible = false;
    const row = build([f]).rows[0];
    expect(row.counts.current30).toBe(1);
    expect(row.grossSales.current30.eligibleCount).toBe(0);
  });
  it("returns safe current context fields and existing CRM deep link only", () => {
    const a = {
      ...agent(),
      email: "private@example.test",
      openId: "private",
      internalNotes: "secret",
    };
    const r = build([], undefined, { agents: [a] });
    const serialized = JSON.stringify(r);
    expect(serialized).not.toContain("private");
    expect(serialized).not.toContain("internalNotes");
    expect(r.rows[0].crmHref).toBe("/crm/agents?agent=101");
    expect(r.currentContextAsOf).toBe(now.toISOString());
  });
});

describe("Agent Growth filters and bounded paging", () => {
  const roster = () => [
    agent(101),
    agent(102, {
      name: "Alice Search",
      membershipTier: "First Class",
      membershipStatus: "paused",
      dateJoined: "2026-03-01",
    }),
    agent(103, { dateJoined: null }),
  ];
  it.each([
    ["Business Class", "business_class"],
    ["First Class Duo", "first_class_duo"],
    ["Business Class Duo", "business_duo"],
    ["Business-Class-Trio", "business_trio"],
    ["first_class_duo", "First Class Duo"],
    ["Novel Mystery Tier", "unknown"],
    [null, "unset"],
  ])(
    "canonical membership %s matches requested %s while preserving raw context",
    (raw, requested) => {
      const r = build(
        [],
        { membershipTiers: [requested] },
        { agents: [agent(101, { membershipTier: raw })] }
      );
      expect(r.filteredTotal).toBe(1);
      expect(r.rows[0].currentMembership.tier).toBe(raw);
    }
  );
  it("status uses existing CRM normalization and annotated portal fallback", () => {
    const r = build(
      [],
      { membershipStatuses: ["in_notice"] },
      {
        agents: [
          agent(101, { membershipStatus: "In Notice" }),
          agent(102, { membershipStatus: null, portalStatus: "in_notice" }),
        ],
      }
    );
    expect(r.filteredTotal).toBe(2);
    expect(r.rows[1].currentMembership.statusFilterBasis).toBe(
      "portal_status_fallback"
    );
    expect(
      build(
        [],
        { membershipStatuses: ["active"] },
        {
          agents: [
            agent(101, { membershipStatus: null, portalStatus: "onboarding" }),
          ],
        }
      ).filteredTotal
    ).toBe(1);
  });
  it.each([
    [{ membershipTiers: ["First Class"] }, [102]],
    [{ membershipStatuses: ["paused"] }, [102]],
    [{ joinedFrom: "2026-02-01", joinedTo: "2026-02-01" }, [101]],
    [{ joinedTo: "2026-03-01" }, [101, 102]],
    [{ search: " alice " }, [102]],
    [{ search: "jlt-103" }, [103]],
    [{ segment: "growing" }, []],
  ])("applies strict server-side filters %j", (input, ids) => {
    const r = build([], input, { agents: roster() });
    expect(r.rows.map(row => row.userId)).toEqual(ids);
    expect(r.filteredTotal).toBe(ids.length);
  });
  it("pages 25 and reports full filtered total, with stable non-overlapping rows", () => {
    const agents = Array.from({ length: 61 }, (_, i) => agent(i + 1));
    const a = build([], { page: 0 }, { agents }),
      b = build([], { page: 1 }, { agents }),
      c = build([], { page: 2 }, { agents });
    expect([a.rows.length, b.rows.length, c.rows.length]).toEqual([25, 25, 11]);
    expect(b.filteredTotal).toBe(61);
    expect(
      new Set([...a.rows, ...b.rows, ...c.rows].map(row => row.userId)).size
    ).toBe(61);
  });
  it("out-of-range page is empty, never an uncapped export", () =>
    expect(build([], { page: 199 }).rows).toEqual([]));
  it("segment counts precede segment filtering and cannot overlap", () => {
    const r = build(
      [fact("2026-11-30")],
      { segment: "first_booking" },
      { agents: [agent(), agent(102)] }
    );
    expect(r.filteredTotal).toBe(1);
    expect(r.segmentCounts.no_observed_bookings).toBe(1);
    expect(Object.keys(r.segmentCounts)).toEqual([...hqAgentGrowthSegments]);
  });
  it("rejects malformed facts and duplicate roster rows, rather than salvaging", () => {
    expect(() => build([fact("2026-02-30")])).toThrow();
    expect(() =>
      build([], undefined, { agents: [agent(), agent()] })
    ).toThrow();
    expect(() => build([fact("2026-11-30", 101, "0.001")])).toThrow();
  });
});

describe("Agent Growth production reader seam", () => {
  it("uses only three bounded bulk CRM/Academy queries, no N+1", async () => {
    const { result, queries } = await read();
    expect(queries).toHaveLength(3);
    expect(
      queries.every(q => q.limitValue === HQ_AGENT_GROWTH_LIMITS.agents + 1)
    ).toBe(true);
    expect(Object.keys(queries[0].projection)).not.toContain("email");
    expect(Object.keys(queries[0].projection)).not.toContain("openId");
    expect(result.mapping.linkedBookingCount).toBe(1);
  });
  it("includes registered pending in active counts using the exact reused policy", async () => {
    const state = source(),
      p = booking(state);
    p.status = "pending";
    p.eligibility.pending = true;
    p.eligibility.activeSalesHeadline = false;
    Object.assign(p.dates, {
      portalRegisteredAt: "2026-11-22T09:00:00Z",
      dateSource: "portal_registered_at",
    });
    expect((await read(state)).result.rows[0].counts.current30).toBe(1);
  });
  it.each([
    "cancelled",
    "unregistered_pending",
    "undated",
    "absent_demo_tombstone",
    "deleted",
    "future",
  ])("excludes %s from active facts and identity calls", async kind => {
    const state = source(),
      p = booking(state),
      lookup = vi.fn(async () => null);
    if (kind === "cancelled") {
      p.status = "cancelled";
      p.eligibility.cancelled = true;
    }
    if (kind === "unregistered_pending") {
      p.status = "pending";
      p.eligibility.pending = true;
      p.dates.portalRegisteredAt = null;
      p.dates.dateSource = "booked_on";
    }
    if (kind === "undated") {
      p.eligibility.undated = true;
      p.dates.managementDate = null;
    }
    if (kind === "absent_demo_tombstone")
      state.entities["booking:1"].absent = true;
    if (kind === "deleted") (p as any).deleted = true;
    if (kind === "future") p.dates.managementDate = "2026-11-23";
    const { result } = await read(state, {
      directory: { resolve: vi.fn(), resolveCurrentOwner: lookup },
    });
    expect(result.mapping.eligibleBookingCount).toBe(0);
    expect(lookup).not.toHaveBeenCalled();
  });
  it("does not infer seller or use booking staff if source business ownership is missing", async () => {
    const state = source();
    delete state.entities[`business:${booking(state).orbitTenantId}`];
    const directory = {
      resolve: vi.fn(),
      resolveCurrentOwner: vi.fn(),
      resolveAssignedStaff: vi.fn(),
    };
    const { result } = await read(state, { directory });
    expect(result.mapping.unresolvedBookingCount).toBe(1);
    expect(directory.resolve).not.toHaveBeenCalled();
    expect(directory.resolveAssignedStaff).not.toHaveBeenCalled();
    expect(directory.resolveCurrentOwner).not.toHaveBeenCalled();
  });
  it("memoizes only identical current-owner links within the request", async () => {
    const state = source();
    for (let id = 2; id <= 50; id++) {
      const record = structuredClone(state.entities["booking:1"]);
      record.entity.entityId = id;
      (record.entity.payload as any).orbitBookingId = id;
      state.entities[`booking:${id}`] = record;
    }
    const directory = createHqImplementedSampleDirectory();
    const lookup = vi.spyOn(directory, "resolveCurrentOwner");
    const { result } = await read(state, { directory });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(result.rows[0].counts.availableHistory).toBe(50);
  });
  it("reads stored Academy enrollment and progress evidence in bulk, not guessed percentages", async () => {
    const { result } = await read(source(), {
      results: [
        [agent()],
        [
          {
            userId: 101,
            enrollmentCount: "2",
            assignedCount: "0",
            inProgressCount: "1",
            completedCount: "1",
            waivedCount: "0",
            lastActivityAt: "2026-11-30 10:00:00",
          },
        ],
        [
          {
            userId: 101,
            trackedLessonCount: "3",
            completedLessonCount: "2",
            lastActivityAt: new Date("2026-11-30T11:00:00Z"),
          },
        ],
      ],
    });
    expect(result.rows[0].academy).toMatchObject({
      enrollmentCount: 2,
      inProgressCount: 1,
      completedCount: 1,
      completedLessonCount: 2,
      trackedLessonCount: 3,
      lastActivityAt: "2026-11-30T11:00:00.000Z",
    });
  });
  it("accepts MySQL aggregate microseconds and retains only safe millisecond precision", async () => {
    const { result } = await read(source(), {
      results: [
        [agent()],
        [
          {
            userId: 101,
            enrollmentCount: 1,
            assignedCount: 0,
            inProgressCount: 1,
            completedCount: 0,
            waivedCount: 0,
            lastActivityAt: "2026-11-30 10:00:00.123456",
          },
        ],
        [],
      ],
    });
    expect(result.rows[0].academy.lastActivityAt).toBe(
      "2026-11-30T10:00:00.123Z"
    );
  });
  it("production roster raw tiers match canonical filter values", async () => {
    const { result } = await read(source(), {
      input: { membershipTiers: ["first_class_duo"] },
      results: [[agent(101, { membershipTier: "First Class Duo" })], [], []],
    });
    expect(result.filteredTotal).toBe(1);
  });
  it("fails closed on malformed DB evidence and more than the CRM cap", async () => {
    await expect(
      read(source(), { results: [[{ ...agent(), isActive: "true" }], [], []] })
    ).rejects.toThrow();
    await expect(
      read(source(), {
        results: [Array.from({ length: 5001 }, (_, i) => agent(i + 1))],
      })
    ).rejects.toThrow();
  });
  it("fails on malformed source projection instead of reporting zero", async () => {
    const state = source();
    booking(state).childrenComplete = false;
    await expect(read(state)).rejects.toThrow();
  });
  it.each([null, undefined, new Error("denied")])(
    "propagates and permanently stops a pre-guard rejection (%s)",
    async failure => {
      const mock = dbMock(),
        lookup = vi.fn(),
        guard = vi.fn(async () => {
          throw failure;
        });
      let rejected = false;
      try {
        await readHqAgentGrowth(undefined, {
          state: source(),
          db: mock.db,
          directory: { resolve: lookup },
          guard,
          now,
        });
      } catch (error) {
        rejected = true;
        expect(error).toBe(failure);
      }
      expect(rejected).toBe(true);
      expect(mock.db.select).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalled();
      expect(guard).toHaveBeenCalledTimes(1);
    }
  );
  it("checks after directory await and never salvages denied identity work", async () => {
    let denied = false;
    const directory = createHqImplementedSampleDirectory(),
      resolve = directory.resolveCurrentOwner;
    directory.resolveCurrentOwner = async link => {
      const result = await resolve(link);
      denied = true;
      return result;
    };
    const mock = dbMock();
    const guard = vi.fn(async () => {
      if (denied) {
        denied = false;
        throw undefined;
      }
    });
    let rejected = false;
    try {
      await readHqAgentGrowth(undefined, {
        state: source(),
        db: mock.db,
        directory,
        guard,
        now,
      });
    } catch (error) {
      rejected = true;
      expect(error).toBeUndefined();
    }
    expect(rejected).toBe(true);
    expect(mock.db.select).not.toHaveBeenCalled();
  });
  it("checks after CRM DB await and stops before Academy queries", async () => {
    let deny = false,
      rejected = false;
    const mock = dbMock([[agent()]], async () => {
      deny = true;
    });
    try {
      await readHqAgentGrowth(undefined, {
        state: source(),
        db: mock.db,
        directory: createHqImplementedSampleDirectory(),
        guard: async () => {
          if (deny) throw null;
        },
        now,
      });
    } catch (error) {
      rejected = true;
      expect(error).toBeNull();
    }
    expect(rejected).toBe(true);
    expect(mock.db.select).toHaveBeenCalledTimes(1);
  });
  it("checks after Academy await and never returns denied evidence", async () => {
    let deny = false;
    const failure = new Error("academy denied");
    await expect(
      read(source(), {
        callback: async call => {
          if (call === 1) deny = true;
        },
        guard: async () => {
          if (deny) throw failure;
        },
      })
    ).rejects.toBe(failure);
  });
  it("cooperatively yields CPU work so revocation can be observed without DB awaits", async () => {
    const state = source();
    for (let id = 2; id <= 9000; id++) {
      const record = structuredClone(state.entities["booking:1"]);
      record.entity.entityId = id;
      (record.entity.payload as any).orbitBookingId = id;
      record.absent = true;
      state.entities[`booking:${id}`] = record;
    }
    let denied = false;
    setImmediate(() => {
      denied = true;
    });
    const failure = new Error("revoked during CPU");
    await expect(
      read(state, {
        guard: async () => {
          if (denied) throw failure;
        },
      })
    ).rejects.toBe(failure);
  });
  it("rejects DB failures without a fallback empty successful page", async () => {
    await expect(
      read(source(), {
        callback: async () => {
          throw new Error("offline");
        },
      })
    ).rejects.toThrow("offline");
  });
  it("times out a stalled read without retrying or salvaging a late result", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let release!: () => void;
      const stalled = new Promise<void>(resolve => {
        release = resolve;
      });
      const mock = dbMock([[agent()]], async () => stalled);
      const guard = vi.fn(async () => {});
      const request = readHqAgentGrowth(undefined, {
        state: source(),
        db: mock.db,
        directory: createHqImplementedSampleDirectory(),
        guard,
        now,
      });
      const rejected = expect(request).rejects.toThrow("HQ_READ_DEADLINE");
      await vi.advanceTimersByTimeAsync(10001);
      await rejected;
      release();
      await Promise.resolve();
      expect(mock.db.select).toHaveBeenCalledTimes(1);
      expect(guard.mock.calls.length).toBeGreaterThanOrEqual(5);
    } finally {
      vi.useRealTimers();
    }
  });
  it("guards before final response and has no writes or independent DB acquisition", async () => {
    const guard = vi.fn(async () => {}),
      { db, result } = await read(source(), { guard });
    expect(guard.mock.calls.length).toBeGreaterThanOrEqual(10);
    expect(Object.keys(db)).toEqual(["select"]);
    expect(result.rows).toHaveLength(1);
  });
});
