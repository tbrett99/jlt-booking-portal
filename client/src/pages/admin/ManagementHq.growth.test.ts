// @vitest-environment happy-dom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HqAgentGrowth as Growth } from "@shared/management-hq-agent-growth";
const mock = vi.hoisted(() => ({
  user: null as any,
  data: {} as Record<string, any>,
  errors: {} as Record<string, any>,
  fetching: {} as Record<string, boolean>,
  fresh: {} as Record<string, boolean>,
  hooks: [] as Array<{ path: string; input: any; options: any }>,
  refetch: vi.fn(),
  mutate: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: mock.user, loading: false, error: null }),
}));
vi.mock("wouter", async original => ({
  ...(await original<any>()),
  useLocation: () => ["/admin/management-hq", vi.fn()],
}));
vi.mock("@/lib/trpc", () => {
  const nodes = new Map<string, any>();
  const keyFor = (path: string, input: any) =>
    path === "managementHq.portalOverview" ? `${path}.${input.section}` : path;
  function read(path: string, input: any) {
    if (path === "auth.me") return mock.user;
    if (path === "managementHq.report")
      return {
        ...mock.data["managementHq.businessOverview"].report,
        filters: { year: input.year, month: input.month ?? null },
        stateVersion: 1,
      };
    return mock.data[keyFor(path, input)];
  }
  function node(path = ""): any {
    if (nodes.has(path)) return nodes.get(path);
    const result = new Proxy(
      {},
      {
        get: (_, key: string) => {
          if (key === "useUtils") return () => node("utils");
          if (key === "cancel") return async () => undefined;
          if (key === "invalidate")
            return (input: any) => mock.invalidate(path, input);
          if (key === "useQuery")
            return (input: any, options: any = {}) => {
              mock.hooks.push({ path, input, options });
              const qkey = keyFor(path, input);
              return {
                data: read(path, input),
                error: mock.errors[qkey],
                isLoading: false,
                isFetching: !!mock.fetching[qkey],
                isFetchedAfterMount: mock.fresh[qkey] !== false,
                refetch: async () => {
                  mock.refetch(qkey, input);
                  return { data: read(path, input), error: mock.errors[qkey] };
                },
              };
            };
          if (key === "useMutation")
            return () => ({
              isPending: false,
              reset: vi.fn(),
              mutateAsync: (input: any) => mock.mutate(path, input),
            });
          return node(path ? `${path}.${key}` : key);
        },
      }
    );
    nodes.set(path, result);
    return result;
  }
  return { trpc: node() };
});
import ManagementHq from "./ManagementHq";
import {
  HqDom,
  testActor,
  testOverview,
  testPlan,
  testPortal,
} from "@/components/management-hq/hq-test-support";
import { HQ_PORTAL_SECTIONS } from "@shared/management-hq-portal-overview";
import {
  clearManagementHqViewState,
  getManagementHqGrowthFilters,
  getManagementHqViewState,
  setManagementHqViewState,
} from "@/lib/management-hq-view-state";
let dom: HqDom;
const PATH = "managementHq.agentGrowth";
function growthData(): Growth {
  const money = {
    knownSum: "1234.50",
    coveredCount: 2,
    eligibleCount: 3,
    missingCount: 1,
  };
  return {
    source: {
      generationId: 3,
      stateVersion: 4,
      publishedAt: "2026-12-01T10:00:00Z",
      sourceObservationWindow: {
        from: "2026-12-01T09:00:00Z",
        to: "2026-12-01T09:55:00Z",
      },
      sourceAgeSeconds: 300,
      freshnessTargetSeconds: 900,
      stale: false,
      freshnessBasis: "saved_publication_metadata_not_a_live_source_check",
    },
    currentContextAsOf: "2026-12-01T10:10:00Z",
    windows: {
      timezone: "Europe/London",
      asOf: "2026-12-01T09:55:00Z",
      endDate: "2026-12-01",
      current30From: "2026-11-02",
      previous30From: "2026-10-03",
      previous30To: "2026-11-01",
      trailing60From: "2026-10-03",
      trailing90From: "2026-09-03",
    },
    mapping: {
      eligibleBookingCount: 18,
      linkedBookingCount: 13,
      unresolvedBookingCount: 5,
      resolvedOwnerCount: 4,
      ownerLookupCount: 7,
      ownershipLinkCoverage: "incomplete",
      reviewKind: "mapping_review",
    },
    limitations: [],
    filters: { page: 0 },
    filteredTotal: 1,
    page: 0,
    pageSize: 25,
    segmentCounts: {
      booking_regularly: 0,
      growing: 1,
      slowing: 0,
      first_booking: 0,
      repeat_booking: 0,
      no_observed_bookings: 0,
      review_link: 0,
    },
    rows: [
      {
        userId: 101,
        name: "Growth-only agent",
        uniqueAgentId: "JLT0101",
        currentMembership: {
          tier: "business_class",
          status: "active",
          portalStatus: "active",
          isActive: true,
          trainingStage: "Training",
        },
        joinedDate: "2026-01-08",
        joinedDateBasis: "crm_date_joined",
        academy: {
          enrollmentCount: 3,
          assignedCount: 1,
          inProgressCount: 1,
          completedCount: 1,
          waivedCount: 0,
          trackedLessonCount: 10,
          completedLessonCount: 4,
          lastActivityAt: null,
        },
        counts: {
          current30: 3,
          previous30: 1,
          trailing60: 4,
          trailing90: 7,
          availableHistory: 9,
          repeatInAvailableHistory: 8,
          repeatCurrent30: 2,
        },
        grossSales: {
          current30: { ...money },
          previous30: { ...money },
          trailing60: { ...money },
          trailing90: { ...money },
        },
        firstBookingDate: "2026-04-09",
        lastBookingDate: "2026-11-28",
        segment: "growing",
        trend: "growing",
        flags: [
          "provisional_current_owner",
          "ownership_link_coverage_incomplete",
        ],
        priorityKind: "sales",
        reason: "More linked active bookings in the current 30-day window.",
        crmHref: "/crm/agents?agent=101",
      },
    ],
  };
}
const enabled = (path: string) =>
  mock.hooks.filter(
    hook => hook.path === path && hook.options.enabled !== false
  );
async function render() {
  await dom.render(React.createElement(ManagementHq));
}
async function openGrowth() {
  await render();
  mock.hooks = [];
  await dom.click("Agent growth");
}
beforeEach(() => {
  clearManagementHqViewState();
  setManagementHqViewState(47, { year: 2026, month: undefined });
  mock.user = { ...testActor };
  mock.errors = {};
  mock.fetching = {};
  mock.fresh = {};
  mock.hooks = [];
  mock.data = {
    [PATH]: growthData(),
    "managementHq.status": {
      reportMode: "live",
      liveConfigured: true,
      sampleEnabled: false,
      hasSample: false,
      stateVersion: 4,
      live: {
        configured: true,
        readEnabled: true,
        hasPublished: true,
        lastErrorCode: null,
      },
    },
    "managementHq.businessOverview": testOverview(),
    "managementHq.targets": testPlan(),
    "managementHq.regularUpdatesStatus": {
      enabledByConfiguration: true,
      configured: true,
      revision: null,
      enabled: false,
      actorId: null,
      lastRunAt: null,
      lastOutcome: null,
      requiredSettings: [],
    },
    "managementHq.targetHistory": {
      year: 2026,
      page: 1,
      pageSize: 25,
      entries: [],
      hasMore: false,
    },
    ...Object.fromEntries(
      HQ_PORTAL_SECTIONS.map(section => [
        `managementHq.portalOverview.${section}`,
        testPortal(section),
      ])
    ),
  };
  mock.refetch.mockReset();
  mock.mutate.mockReset();
  mock.invalidate.mockReset();
  dom = new HqDom();
});
afterEach(async () => {
  await dom.destroy();
  clearManagementHqViewState();
  document.body.innerHTML = "";
  window.history.replaceState({}, "", "/");
  expect(mock.mutate).not.toHaveBeenCalled();
  expect(mock.invalidate).not.toHaveBeenCalled();
});

describe("actual Management HQ growth-tab integration", () => {
  it("keeps growth disabled on default overview and opt-in detailed reports with no background polling", async () => {
    await render();
    expect(enabled(PATH)).toHaveLength(0);
    expect(dom.text()).not.toContain("Growth-only agent");
    await dom.click("Detailed booking reports");
    expect(enabled(PATH)).toHaveLength(0);
    expect(enabled("managementHq.report").length).toBeGreaterThan(0);
    for (const hook of mock.hooks.filter(hook => hook.path === PATH)) {
      expect(hook.options.refetchInterval).toBeUndefined();
      expect(hook.options.refetchOnWindowFocus).toBe(false);
      expect(hook.options.refetchOnReconnect).toBe(false);
      expect(hook.options.retry).toBe(false);
      expect(hook.options.trpc.abortOnUnmount).toBe(true);
    }
  });
  it("enables growth only after tab click and fresh settings, without querying overview/all sections or regular updates", async () => {
    await render();
    expect(enabled(PATH)).toHaveLength(0);
    mock.fresh["managementHq.status"] = false;
    mock.hooks = [];
    await dom.click("Agent growth");
    expect(enabled(PATH)).toHaveLength(0);
    expect(dom.text()).toContain("Checking current Management HQ settings");
    mock.fresh["managementHq.status"] = true;
    mock.hooks = [];
    await render();
    expect(enabled(PATH).at(-1)!.input).toEqual({ page: 0 });
    expect(dom.text()).toContain("Growth-only agent");
    for (const path of [
      "managementHq.businessOverview",
      "managementHq.portalOverview",
      "managementHq.targets",
      "managementHq.targetHistory",
      "managementHq.regularUpdatesStatus",
      "managementHq.report",
    ])
      expect(enabled(path)).toHaveLength(0);
    expect(mock.hooks.some(hook => hook.input?.section === "all")).toBe(false);
    expect(mock.refetch).not.toHaveBeenCalled();
  });
  it("withholds cached growth when read is off, no publication exists, configuration is absent, or source binding fails", async () => {
    await openGrowth();
    expect(dom.text()).toContain("Growth-only agent");
    const live = mock.data["managementHq.status"].live;
    for (const change of [
      { readEnabled: false },
      { hasPublished: false },
      { configured: false },
      { lastErrorCode: "SOURCE_BINDING_CHANGED" },
    ]) {
      const saved = { ...live };
      Object.assign(live, change);
      mock.hooks = [];
      await render();
      expect(enabled(PATH)).toHaveLength(0);
      expect(dom.text()).not.toContain("Growth-only agent");
      expect(dom.text()).toContain(
        "readable, verified saved Orbit publication"
      );
      Object.assign(live, saved);
    }
  });
  it("does not query draft typing and ignores late growth for different applied filters", async () => {
    await openGrowth();
    expect(dom.text()).toContain("Growth-only agent");
    mock.hooks = [];
    await dom.field("Search agents", "Different filter");
    expect(enabled(PATH).every(hook => hook.input.search === undefined)).toBe(
      true
    );
    await dom.click("Apply filters");
    expect(enabled(PATH).at(-1)!.input).toEqual({
      page: 0,
      search: "Different filter",
    });
    expect(dom.text()).not.toContain("Growth-only agent");
    mock.data[PATH] = {
      ...growthData(),
      filters: { page: 0, search: "Different filter" },
    };
    await render();
    expect(dom.text()).toContain("Growth-only agent");
  });
  it("an authority error on growth immediately hides cached rows and never exposes raw provider copy", async () => {
    await openGrowth();
    expect(dom.text()).toContain("Growth-only agent");
    mock.errors[PATH] = {
      data: { code: "FORBIDDEN" },
      message: "PRIVATE SQL customer@example.test",
    };
    await render();
    expect(dom.text()).toContain("Management HQ access could not be verified");
    expect(dom.text()).not.toContain("Growth-only agent");
    expect(dom.text()).not.toContain("PRIVATE SQL");
  });
  it("logout clears actor tab/filter memory and cached growth before re-entry", async () => {
    await openGrowth();
    await dom.field("Search agents", "Previous actor query");
    await dom.click("Apply filters");
    expect(getManagementHqViewState(47).tab).toBe("agent-growth");
    mock.user = null;
    await render();
    expect(dom.text()).toContain("Access denied");
    expect(dom.text()).not.toContain("Growth-only agent");
    expect(getManagementHqViewState(47).tab).toBe("business-overview");
    expect(getManagementHqGrowthFilters(47)).toEqual({ page: 0 });
    mock.user = { ...testActor, id: 48 };
    mock.hooks = [];
    await render();
    expect(enabled(PATH)).toHaveLength(0);
    expect(dom.text()).not.toContain("Growth-only agent");
    await dom.click("Agent growth");
    expect(enabled(PATH).at(-1)!.input).toEqual({ page: 0 });
  });
  it("withholds cached growth throughout query refresh and until fetched after mount", async () => {
    await openGrowth();
    expect(dom.text()).toContain("Growth-only agent");
    mock.fetching[PATH] = true;
    await render();
    expect(dom.text()).not.toContain("Growth-only agent");
    mock.fetching[PATH] = false;
    mock.fresh[PATH] = false;
    await render();
    expect(dom.text()).not.toContain("Growth-only agent");
    mock.fresh[PATH] = true;
    await render();
    expect(dom.text()).toContain("Growth-only agent");
    mock.fetching["managementHq.status"] = true;
    mock.hooks = [];
    await render();
    expect(enabled(PATH)).toHaveLength(0);
    expect(dom.text()).not.toContain("Growth-only agent");
  });
  it("explicit growth refresh touches only growth, falling back only to settings when publication is unreadable", async () => {
    await openGrowth();
    expect(mock.refetch).not.toHaveBeenCalled();
    await dom.click("Refresh agent growth");
    expect(mock.refetch.mock.calls).toEqual([[PATH, { page: 0 }]]);
    mock.data["managementHq.status"].live.readEnabled = false;
    await render();
    mock.refetch.mockClear();
    await dom.click("Refresh agent growth");
    expect(mock.refetch.mock.calls).toEqual([
      ["managementHq.status", undefined],
    ]);
  });
  it("restores applied shortlist context after a profile return without reusing results or skipping fresh reads", async () => {
    const storage = vi.spyOn(Storage.prototype, "setItem");
    await openGrowth();
    await dom.field("Search agents", "Reviewed shortlist");
    await dom.click("Apply filters");
    expect(getManagementHqGrowthFilters(47)).toEqual({
      page: 0,
      search: "Reviewed shortlist",
    });
    mock.data[PATH] = {
      ...growthData(),
      filters: { page: 0, search: "Reviewed shortlist" },
    };
    await render();
    expect(dom.text()).toContain("Growth-only agent");
    await dom.destroy();
    dom = new HqDom();
    mock.hooks = [];
    mock.fresh[PATH] = false;
    await render();
    expect(enabled(PATH).at(-1)!.input).toEqual({
      page: 0,
      search: "Reviewed shortlist",
    });
    expect(
      (
        document.querySelector(
          '[aria-label="Search agents"]'
        ) as HTMLInputElement
      ).value
    ).toBe("Reviewed shortlist");
    expect(dom.text()).not.toContain("Growth-only agent");
    mock.fresh[PATH] = true;
    await render();
    expect(dom.text()).toContain("Growth-only agent");
    expect(storage).not.toHaveBeenCalled();
    expect(mock.refetch).not.toHaveBeenCalled();
    storage.mockRestore();
  });
  it("discards unapplied drafts when leaving the growth view", async () => {
    await openGrowth();
    await dom.field("Search agents", "Unapplied draft");
    await dom.click("Business overview");
    await dom.click("Agent growth");
    expect(getManagementHqGrowthFilters(47)).toEqual({ page: 0 });
    expect(
      (
        document.querySelector(
          '[aria-label="Search agents"]'
        ) as HTMLInputElement
      ).value
    ).toBe("");
    expect(enabled(PATH).at(-1)!.input).toEqual({ page: 0 });
  });
});
