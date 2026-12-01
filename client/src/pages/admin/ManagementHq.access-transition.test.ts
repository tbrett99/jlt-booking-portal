// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { trpc } from "@/lib/trpc";
import { hqReadIsolationLink } from "@/lib/hq-read-transport";
import type {
  HqAgentGrowth,
  HqAgentGrowthFilters,
} from "@shared/management-hq-agent-growth";
import {
  emptyHqHistoricalBaseline,
  HQ_HISTORY_DEFINITIONS,
} from "@shared/management-hq-history";
import ManagementHq from "./ManagementHq";
import {
  testActor,
  testOverview,
  testPlan,
  testPortal,
} from "@/components/management-hq/hq-test-support";
import {
  clearManagementHqViewState,
  setManagementHqGrowthFilters,
  setManagementHqViewState,
} from "@/lib/management-hq-view-state";

(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const live = {
  syncEnabled: false,
  readEnabled: true,
  configured: true,
  configurationCode: null,
  intervalSeconds: 300,
  freshnessSeconds: 900,
  health: "progress",
  hasPublished: true,
  stateVersion: 1,
  generationId: null,
  lastAttemptAt: null,
  lastSuccessfulCheckAt: "2026-11-28T12:22:16.092Z",
  lastPublishedAt: "2026-11-28T12:22:15.269Z",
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
const status = {
  reportMode: "live",
  sampleEnabled: false,
  liveConfigured: true,
  hasSample: false,
  stateVersion: 1,
  live,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => {
    resolve = yes;
  });
  return { promise, resolve };
}
function growthData(filters: HqAgentGrowthFilters): HqAgentGrowth {
  return {
    source: {
      generationId: 1,
      stateVersion: 1,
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
      eligibleBookingCount: 0,
      linkedBookingCount: 0,
      unresolvedBookingCount: 0,
      resolvedOwnerCount: 0,
      ownerLookupCount: 0,
      ownershipLinkCoverage: "incomplete",
      reviewKind: "mapping_review",
    },
    limitations: [],
    filters,
    filteredTotal: 0,
    page: filters.page,
    pageSize: 25,
    segmentCounts: {
      booking_regularly: 0,
      growing: 0,
      slowing: 0,
      first_booking: 0,
      repeat_booking: 0,
      no_observed_bookings: 0,
      review_link: 0,
    },
    rows: [],
  };
}
function transport() {
  const calls: Array<{ path: string; input: any }> = [];
  let auth: unknown = testActor;
  let settings: unknown = status;
  let growth: (input: HqAgentGrowthFilters) => unknown = growthData;
  let history: unknown = emptyHqHistoricalBaseline();
  let historySave: unknown;
  let overview: (input: { year: number; month?: number }) => unknown = input =>
    testOverview(input.year, input.month ?? null);
  let reportVersion = 1;
  let reportCertified = false;
  let reportTransform: (data: any) => unknown = data => data;
  const fetcher = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://hq.test");
      const paths = url.pathname.split("/api/trpc/")[1].split(",");
      const batched = url.searchParams.get("batch") === "1";
      const inputs = JSON.parse(
        url.searchParams.get("input") ??
          (typeof init?.body === "string" ? init.body : "{}")
      );
      const values = await Promise.all(
        paths.map(async (path, index) => {
          const serialized = batched ? inputs[index] : inputs;
          const args = serialized
            ? superjson.deserialize<any>(serialized)
            : undefined;
          calls.push({ path, input: args });
          if (path === "auth.me") return auth;
          if (path === "managementHq.status") return settings;
          if (path === "managementHq.agentGrowth") return growth(args);
          if (path === "managementHq.historicalBaseline") return history;
          if (path === "managementHq.saveHistoricalBaseline") {
            if (!historySave) throw new Error("Unexpected history save");
            history = historySave;
            return historySave;
          }
          if (path === "managementHq.businessOverview") return overview(args);
          if (path === "managementHq.targets") return testPlan(args.year);
          if (path === "managementHq.portalOverview")
            return testPortal(args.section, args.year, args.month ?? null);
          if (path === "managementHq.regularUpdatesStatus")
            return {
              enabledByConfiguration: true,
              configured: true,
              revision: 1,
              enabled: true,
              actorId: testActor.id,
              lastRunAt: null,
              lastOutcome: null,
              requiredSettings: [],
            };
          if (path === "managementHq.report")
            return reportTransform({
              ...testOverview(args.year, args.month ?? null).report,
              sourceMode: "live",
              stateVersion: reportVersion,
              ...(reportCertified
                ? { publicationConsistency: "validated_publication_anchor_v1" }
                : {}),
              exportComplete: false,
              detailMode: "page",
              detailPage: {
                page: args.detailPage ?? 0,
                pageSize: 25,
                totalRows: 0,
                totalsComplete: true,
              },
            });
          throw new Error("Unexpected RPC or mutation: " + path);
        })
      );
      const results = values.map(value =>
        (value as any)?.__rpcError
          ? {
              error: superjson.serialize({
                message:
                  "Management HQ data or access could not be verified. Values are unavailable, not zero. No partial totals have been returned.",
                code: -32012,
                data: {
                  code: "PRECONDITION_FAILED",
                  httpStatus: 412,
                  path: "managementHq.report",
                },
              }),
            }
          : { result: { data: superjson.serialize(value) } }
      );
      return new Response(JSON.stringify(batched ? results : results[0]), {
        headers: { "content-type": "application/json" },
      });
    }
  );
  return {
    calls,
    setAuth: (value: unknown) => {
      auth = value;
    },
    setStatus: (value: unknown) => {
      settings = value;
    },
    setGrowth: (value: typeof growth) => {
      growth = value;
    },
    setOverview: (value: typeof overview) => {
      overview = value;
    },
    setHistorySave: (value: unknown) => {
      historySave = value;
    },
    setReportTransform: (value: typeof reportTransform) => {
      reportTransform = value;
    },
    setReportCertified: (value: boolean) => {
      reportCertified = value;
    },
    setReportVersion: (value: number) => {
      reportVersion = value;
    },
    count: (path: string) => calls.filter(call => call.path === path).length,
    client: trpc.createClient({
      links: [
        hqReadIsolationLink(
          httpBatchLink({
            url: "http://hq.test/api/trpc",
            transformer: superjson,
            fetch: fetcher,
          }),
          { url: "http://hq.test/api/trpc", fetch: fetcher }
        ),
      ],
    }),
  };
}
const views: Array<{
  root: ReturnType<typeof createRoot>;
  query: QueryClient;
  host: HTMLElement;
}> = [];
function renderPage(
  t: ReturnType<typeof transport>,
  query = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      React.createElement(
        trpc.Provider,
        { client: t.client, queryClient: query },
        React.createElement(
          QueryClientProvider,
          { client: query },
          React.createElement(ManagementHq)
        )
      )
    )
  );
  const view = { root, query, host };
  views.push(view);
  return view;
}
async function until(condition: () => boolean) {
  for (let i = 0; i < 100 && !condition(); i++)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });
  expect(condition()).toBe(true);
}
async function settle() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 50));
  });
}
async function click(view: { host: HTMLElement }, label: string) {
  const button = [...view.host.querySelectorAll("button")].find(
    node => node.textContent?.trim() === label
  );
  expect(button, `Missing button ${label}`).toBeDefined();
  await act(async () => {
    button!.click();
  });
}
async function field(
  view: { host: HTMLElement },
  label: string,
  value: string
) {
  const node = view.host.querySelector(
    `[aria-label="${label}"]`
  ) as HTMLInputElement;
  expect(node).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const network = vi.fn(() => {
  throw new Error("Real network forbidden");
});
vi.stubGlobal("fetch", network);
vi.stubGlobal(
  "XMLHttpRequest",
  class {
    constructor() {
      throw new Error("Real XHR forbidden");
    }
  }
);
afterEach(() => {
  for (const view of views.splice(0)) {
    act(() => view.root.unmount());
    view.query.clear();
    view.host.remove();
  }
  clearManagementHqViewState();
  window.history.replaceState({}, "", "/");
  expect(network).not.toHaveBeenCalled();
});

describe("Management HQ real shared-query access transitions", () => {
  it("renders a server-certified publication despite independent unchecked dashboard staging drift", async () => {
    setManagementHqViewState(47, {
      year: 2026,
      tab: "detailed-booking-reports",
    });
    const t = transport();
    t.setStatus({
      ...status,
      stateVersion: 217,
      live: { ...live, stateVersion: 217 },
    });
    t.setReportVersion(177);
    t.setReportCertified(true);
    const v = renderPage(t);
    await until(() => t.count("managementHq.report") === 1);
    await settle();
    expect(v.host.textContent).toContain("Active bookings");
    expect(v.host.textContent).not.toContain("Reading current report");
    expect(v.host.textContent).not.toContain("Report response did not match");
  });

  it.each(["filters", "mode", "page"])(
    "still rejects a certified response with mismatched %s",
    async mismatch => {
      setManagementHqViewState(47, {
        year: 2026,
        tab: "detailed-booking-reports",
      });
      const t = transport();
      t.setReportCertified(true);
      t.setReportVersion(177);
      t.setReportTransform(data =>
        mismatch === "filters"
          ? { ...data, filters: { year: 2025, month: null } }
          : mismatch === "mode"
            ? { ...data, sourceMode: "sample" }
            : { ...data, detailPage: { ...data.detailPage, page: 1 } }
      );
      const v = renderPage(t);
      await until(
        () =>
          v.host.textContent?.includes("Report response did not match") === true
      );
      expect(v.host.textContent).not.toContain("Active bookings");
      expect(v.host.textContent).not.toContain("£1,000");
      expect(v.host.textContent).not.toContain("Reading current report");
    }
  );
  it("settles a denied publication-replacement response without showing cached certified figures", async () => {
    setManagementHqViewState(47, {
      year: 2026,
      tab: "detailed-booking-reports",
    });
    const t = transport();
    t.setReportCertified(true);
    const v = renderPage(t);
    await until(() => v.host.textContent?.includes("Active bookings") === true);
    t.setReportTransform(() => ({ __rpcError: true }));
    await click(v, "Refresh");
    await until(
      () =>
        v.host.textContent?.includes(
          "Unable to load the current report or access"
        ) === true
    );
    expect(v.host.textContent).not.toContain("Active bookings");
    expect(v.host.textContent).not.toContain("£1,000");
    expect(v.host.textContent).not.toContain("Reading current report");
    expect(t.count("managementHq.report")).toBe(2);
  });
  it("does not admit a late certified response after its route changes", async () => {
    setManagementHqViewState(47, {
      year: 2026,
      tab: "detailed-booking-reports",
    });
    const t = transport(),
      held = deferred<unknown>();
    t.setReportCertified(true);
    let response: unknown;
    t.setReportTransform(data => {
      response = data;
      return held.promise;
    });
    const v = renderPage(t);
    await until(() => t.count("managementHq.report") === 1);
    await act(async () => {
      window.history.pushState({}, "", "/another-route");
    });
    await act(async () => held.resolve(response));
    await settle();
    expect(v.host.textContent).not.toContain("Active bookings");
    expect(v.host.textContent).not.toContain("£1,000");
  });

  it("does not describe a settled version-mismatched report as still reading during staging catch-up", async () => {
    setManagementHqViewState(47, {
      year: 2026,
      tab: "detailed-booking-reports",
    });
    const t = transport();
    t.setStatus({
      ...status,
      stateVersion: 217,
      live: {
        ...live,
        stateVersion: 217,
        progress: { kind: "changes", pages: 40, recordsRead: 4000 },
      },
    });
    t.setReportVersion(218);
    const v = renderPage(t);
    await until(() => t.count("managementHq.report") === 1);
    await settle();
    expect(v.host.textContent).not.toContain("Active bookings");
    expect(v.host.textContent).not.toContain("£1,000");
    expect(v.host.textContent).not.toContain("Reading current report");
    expect(v.host.textContent).toContain(
      "Report response did not match the current reporting boundary"
    );
    expect(v.host.querySelector('[role="alert"]')).not.toBeNull();
    expect(t.count("auth.me")).toBe(1);
    expect(t.count("managementHq.report")).toBe(1);
    t.setStatus({
      ...status,
      stateVersion: 218,
      live: { ...live, stateVersion: 218 },
    });
    await click(v, "Refresh");
    await until(() => v.host.textContent?.includes("Active bookings") === true);
    expect(t.count("managementHq.status")).toBe(3);
    expect(t.count("managementHq.report")).toBe(2);
    expect(t.count("auth.me")).toBe(1);
  });

  it("allows fresh growth from published version 177 while the status sync version is 217 with staging", async () => {
    setManagementHqViewState(47, { year: 2026, tab: "agent-growth" });
    const t = transport();
    t.setStatus({
      ...status,
      stateVersion: 217,
      live: {
        ...live,
        stateVersion: 217,
        syncEnabled: true,
        progress: { kind: "changes", pages: 40, recordsRead: 4000 },
      },
    });
    t.setGrowth(input => {
      const data = growthData(input);
      data.source.stateVersion = 177;
      return data;
    });
    const v = renderPage(t);
    await until(
      () => v.host.textContent?.includes("Agent observation review") === true
    );
    expect(t.count("managementHq.agentGrowth")).toBe(1);
    t.setReportVersion(217);
    await click(v, "Detailed booking reports");
    await until(() => v.host.textContent?.includes("Active bookings") === true);
    expect(t.count("managementHq.report")).toBe(1);
    expect(v.host.textContent).not.toContain("Reading current report");
  });

  it("cold-loads Agent growth through the production isolated transport after fresh auth and settings", async () => {
    setManagementHqViewState(47, { year: 2026, tab: "agent-growth" });
    const t = transport();
    const pending = deferred<unknown>();
    t.setGrowth(() => pending.promise);
    const v = renderPage(t);
    await until(() => t.count("managementHq.agentGrowth") === 1);
    expect(v.host.textContent).toContain("Previous values are hidden");
    expect(v.host.textContent).not.toContain("Agent observation review");
    expect(t.calls.map(call => call.path)).toEqual([
      "auth.me",
      "managementHq.status",
      "managementHq.agentGrowth",
    ]);
    await act(async () => pending.resolve(growthData({ page: 0 })));
    await until(
      () => v.host.textContent?.includes("Agent observation review") === true
    );
    expect(v.host.textContent).toContain(
      "No agents are available in this reporting view yet"
    );
    expect(v.host.textContent).not.toContain("Agent growth is unavailable");
    await settle();
    expect(t.count("managementHq.agentGrowth")).toBe(1);
  });

  it("revisits an applied growth query key only after its own new response, not cached-after-mount data", async () => {
    setManagementHqViewState(47, { year: 2026, tab: "agent-growth" });
    const filters = {
      page: 0,
      search: "Reviewed",
      membershipTiers: ["business_class"],
      membershipStatuses: ["active"],
      joinedFrom: "2026-01-01",
      joinedTo: "2026-11-30",
      segment: "growing" as const,
    };
    setManagementHqGrowthFilters(47, filters);
    const t = transport();
    const query = new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: false },
      },
    });
    // A query-client default can keep old keys alive even though HQ requests gcTime: 0.
    query.setQueryDefaults(getQueryKey(trpc.managementHq.agentGrowth), {
      gcTime: Infinity,
    });
    const v = renderPage(t, query);
    await until(
      () => v.host.textContent?.includes("Agent observation review") === true
    );
    expect(
      t.calls.find(call => call.path === "managementHq.agentGrowth")?.input
    ).toEqual(filters);
    await field(v, "Search agents", "Different");
    await click(v, "Apply filters");
    await until(
      () =>
        t.count("managementHq.agentGrowth") === 2 &&
        v.host.textContent?.includes("Agent observation review") === true
    );
    const pending = deferred<unknown>();
    t.setGrowth(input =>
      input.search === "Reviewed" ? pending.promise : growthData(input)
    );
    await field(v, "Search agents", "Reviewed");
    await click(v, "Apply filters");
    await until(() => t.count("managementHq.agentGrowth") === 3);
    expect(v.host.textContent).not.toContain("Agent observation review");
    expect(v.host.textContent).toContain("Previous values are hidden");
    await act(async () => pending.resolve(growthData(filters)));
    await until(
      () => v.host.textContent?.includes("Agent observation review") === true
    );
    expect(v.host.textContent).not.toContain("Agent growth is unavailable");
    expect(t.count("auth.me")).toBe(1);
  });

  it("returns from loaded growth to details and back without an auth or settings observer loop", async () => {
    setManagementHqViewState(47, { year: 2026, tab: "agent-growth" });
    const t = transport();
    const v = renderPage(t);
    await until(
      () => v.host.textContent?.includes("Agent observation review") === true
    );
    await click(v, "Detailed booking reports");
    await until(() => v.host.textContent?.includes("Active bookings") === true);
    expect(t.count("auth.me")).toBe(1);
    expect(t.count("managementHq.status")).toBe(2);
    expect(t.count("managementHq.report")).toBe(1);
    await click(v, "Agent growth");
    await until(
      () =>
        t.count("managementHq.agentGrowth") === 2 &&
        v.host.textContent?.includes("Agent observation review") === true
    );
    await settle();
    expect(t.count("auth.me")).toBe(1);
    expect(t.count("managementHq.status")).toBe(2);
    expect(t.count("managementHq.agentGrowth")).toBe(2);
  });

  it("rejects a successful growth response for different filters instead of silently falling back", async () => {
    setManagementHqViewState(47, { year: 2026, tab: "agent-growth" });
    setManagementHqGrowthFilters(47, { page: 0, search: "Requested" });
    const t = transport();
    t.setGrowth(() => growthData({ page: 0, search: "Different" }));
    const v = renderPage(t);
    await until(
      () => v.host.textContent?.includes("Agent growth is unavailable") === true
    );
    expect(v.host.textContent).not.toContain("Agent observation review");
    expect(v.host.textContent).not.toContain("No agents match these filters");
    expect(t.count("managementHq.agentGrowth")).toBe(1);
    t.setGrowth(growthData);
    await click(v, "Retry agent growth");
    await until(
      () => v.host.textContent?.includes("Agent observation review") === true
    );
    expect(v.host.textContent).toContain("No agents match these filters");
    expect(t.count("managementHq.agentGrowth")).toBe(2);
  });

  it("does not admit cached growth on route remount before fresh auth rejects a revoked actor", async () => {
    setManagementHqViewState(47, { year: 2026, tab: "agent-growth" });
    const t = transport();
    const query = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    query.setQueryDefaults(getQueryKey(trpc.managementHq.agentGrowth), {
      gcTime: Infinity,
    });
    const first = renderPage(t, query);
    await until(
      () =>
        first.host.textContent?.includes("Agent observation review") === true
    );
    act(() => first.root.unmount());
    const pending = deferred<unknown>();
    t.setAuth(pending.promise);
    const second = renderPage(t, query);
    await until(() => t.count("auth.me") === 2);
    expect(second.host.textContent).toContain(
      "Checking current Management HQ access"
    );
    expect(second.host.textContent).not.toContain("Agent observation review");
    expect(t.count("managementHq.status")).toBe(1);
    expect(t.count("managementHq.agentGrowth")).toBe(1);
    await act(async () =>
      pending.resolve({ ...testActor, portalStatus: "paused" })
    );
    await until(
      () => second.host.textContent?.includes("Access denied") === true
    );
    expect(t.count("managementHq.status")).toBe(1);
    expect(t.count("managementHq.agentGrowth")).toBe(1);
    expect(second.host.textContent).not.toContain("Agent observation review");
  });

  it("opens detailed reports and returns to overview without restarting the shared authority check", async () => {
    clearManagementHqViewState();
    setManagementHqViewState(47, { year: 2027, month: 11 });
    const t = transport();
    const v = renderPage(t);
    await until(
      () => v.host.textContent?.includes("Commercial performance") === true
    );
    await until(() => v.host.textContent?.includes("£1,000") === true);
    expect(t.count("auth.me")).toBe(1);
    expect(t.count("managementHq.report")).toBe(0);
    await click(v, "Open detailed reports");
    await settle();
    expect(
      t.count("auth.me"),
      "a nested observer must not restart its own parent authority gate"
    ).toBe(1);
    await until(() => v.host.textContent?.includes("Active bookings") === true);
    await settle();
    expect(v.host.textContent).not.toContain(
      "Checking current Management HQ access"
    );
    expect(v.host.textContent).toContain(
      "Business-link verification not provided: 1 booking records."
    );
    expect(v.host.textContent).toContain(
      "Not a count of separate businesses or failed agent matches"
    );
    expect(v.host.textContent).toContain(
      "eligible bookings remain in company totals"
    );
    expect(v.host.textContent).not.toContain("unmatched businesses");
    expect(t.count("auth.me")).toBe(1);
    expect(
      t.calls
        .filter(call => call.path === "managementHq.report")
        .map(call => call.input)
    ).toEqual([{ year: 2027, month: 11 }]);
    expect(
      (
        v.host.querySelector(
          '[aria-label="Reporting year"]'
        ) as HTMLSelectElement
      ).value
    ).toBe("2027");
    expect(
      (
        v.host.querySelector(
          '[aria-label="Reporting month"]'
        ) as HTMLSelectElement
      ).value
    ).toBe("11");
    await click(v, "Business overview");
    await until(() => v.host.textContent?.includes("£1,000") === true);
    await click(v, "Open detailed reports");
    await until(() => v.host.textContent?.includes("Active bookings") === true);
    await settle();
    expect(t.count("auth.me")).toBe(1);
    expect(t.count("managementHq.report")).toBe(2);
  });

  it("requires a fresh active actor on a genuine detailed-route remount, even with cached report data", async () => {
    setManagementHqViewState(47, {
      year: 2026,
      tab: "detailed-booking-reports",
    });
    const t = transport();
    const first = renderPage(t);
    await until(
      () => first.host.textContent?.includes("Active bookings") === true
    );
    expect(t.count("auth.me")).toBe(1);
    expect(t.count("managementHq.report")).toBe(1);
    act(() => first.root.unmount());
    const pending = deferred<unknown>();
    t.setAuth(pending.promise);
    const second = renderPage(t, first.query);
    await until(() => t.count("auth.me") === 2);
    expect(second.host.textContent).toContain(
      "Checking current Management HQ access"
    );
    expect(second.host.textContent).not.toContain("£1,000");
    expect(second.host.textContent).not.toContain("Active bookings");
    expect(t.count("managementHq.report")).toBe(1);
    await act(async () => pending.resolve(testActor));
    await until(
      () => second.host.textContent?.includes("Active bookings") === true
    );
    await settle();
    expect(t.count("auth.me")).toBe(2);
    expect(t.count("managementHq.report")).toBe(2);
  });

  it.each([
    { role: "admin" },
    { isActive: false },
    { portalStatus: "paused" },
    null,
  ])("denies a cached Super Admin when fresh auth returns %j", async patch => {
    setManagementHqViewState(47, {
      year: 2026,
      tab: "detailed-booking-reports",
    });
    const pending = deferred<unknown>();
    const t = transport();
    t.setAuth(pending.promise);
    const query = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    query.setQueryData(
      getQueryKey(trpc.auth.me, undefined, "query"),
      testActor
    );
    const v = renderPage(t, query);
    await until(() => t.count("auth.me") === 1);
    expect(v.host.textContent).toContain(
      "Checking current Management HQ access"
    );
    expect(t.count("managementHq.status")).toBe(0);
    expect(t.count("managementHq.report")).toBe(0);
    await act(async () =>
      pending.resolve(patch ? { ...testActor, ...patch } : null)
    );
    await until(() => v.host.textContent?.includes("Access denied") === true);
    expect(v.host.textContent).not.toContain("£1,000");
    expect(t.count("managementHq.status")).toBe(0);
    expect(t.count("managementHq.report")).toBe(0);
  });

  it("hides details immediately during a real shared auth refetch and denies revoked authority", async () => {
    setManagementHqViewState(47, {
      year: 2026,
      tab: "detailed-booking-reports",
    });
    const t = transport();
    const v = renderPage(t);
    await until(() => v.host.textContent?.includes("Active bookings") === true);
    const pending = deferred<unknown>();
    t.setAuth(pending.promise);
    await act(async () => {
      void v.query.refetchQueries({
        queryKey: getQueryKey(trpc.auth.me, undefined, "query"),
        exact: true,
      });
    });
    await until(() => t.count("auth.me") === 2);
    // The isolated fetch starts synchronously; TanStack delivers observer updates
    // on its notification scheduler. Wait for the actual DOM boundary, not the
    // transport call counter, before asserting the hidden report.
    await until(
      () =>
        v.host.textContent?.includes(
          "Checking current Management HQ access"
        ) === true
    );
    expect(v.host.textContent).toContain(
      "Checking current Management HQ access"
    );
    expect(v.host.textContent).not.toContain("Active bookings");
    expect(v.host.textContent).not.toContain("£1,000");
    await act(async () => pending.resolve({ ...testActor, isActive: false }));
    await until(() => v.host.textContent?.includes("Access denied") === true);
    expect(t.count("managementHq.report")).toBe(1);
    expect(t.count("auth.me")).toBe(2);
  });

  it("checks fresh detailed settings before report admission instead of trusting the overview's prior settings", async () => {
    setManagementHqViewState(47, { year: 2026 });
    const t = transport();
    const v = renderPage(t);
    await until(() => v.host.textContent?.includes("£1,000") === true);
    const pending = deferred<unknown>();
    t.setStatus(pending.promise);
    await click(v, "Open detailed reports");
    await until(() => t.count("managementHq.status") === 2);
    expect(t.count("auth.me")).toBe(1);
    expect(t.count("managementHq.report")).toBe(0);
    expect(v.host.textContent).not.toContain("£1,000");
    await act(async () =>
      pending.resolve({ ...status, live: { ...live, readEnabled: false } })
    );
    await until(() => v.host.textContent?.includes("read approval") === true);
    expect(t.count("managementHq.report")).toBe(0);
    expect(v.host.textContent).not.toContain("£1,000");
  });
});

describe("manual June totals with the real shared history query", () => {
  it("updates the actual overview from a verified save without an extra render and reloads the canonical saved history", async () => {
    setManagementHqViewState(47, { year: 2026, month: 6 });
    const t = transport();
    t.setOverview(input => {
      const data = testOverview(input.year, input.month ?? null);
      data.report!.totals.grossSales.knownSum = "1276906.46";
      data.report!.monthly[0].month = 6;
      return data;
    });
    const canonical = emptyHqHistoricalBaseline();
    const timestamp = "2026-12-01T22:00:00.000Z";
    Object.assign(canonical, {
      revision: 1,
      updatedAt: timestamp,
      updatedBy: 47,
      reason: "Updated manual 2026 monthly figures",
    });
    Object.assign(canonical.months[5].grossSales, {
      value: "2408634.58",
      status: "user_confirmed",
      coverage: "full_month",
      definitionVersion: HQ_HISTORY_DEFINITIONS.grossSales,
      sourceReference: "Manually entered 2026 figures",
      changedRevision: 1,
      updatedAt: timestamp,
      updatedBy: 47,
    });
    t.setHistorySave(canonical);
    const v = renderPage(t);
    const headline = () =>
      v.host.querySelector('[aria-label="Commercial headline"]')?.textContent ??
      "";
    await until(() => headline().includes("£1,276,906.46"));
    await click(v, "Enter or review 2026 figures");
    await until(
      () => !!v.host.querySelector('[aria-label="Your 2026 figures"]')
    );
    const month = v.host.querySelector(
      '[aria-label="Edit baseline month"]'
    ) as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype,
        "value"
      )!.set!.call(month, "5");
      month.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await field(v, "Gross sales (£)", "2408634.58");
    await click(v, "Save figures");
    await until(() => headline().includes("£2,408,634.58"));
    expect(headline()).not.toContain("£1,276,906.46");
    expect(headline()).toContain("Manual 2026");
    expect(t.count("managementHq.saveHistoricalBaseline")).toBe(1);
    expect(t.count("managementHq.report")).toBe(0);
    expect(
      v.query.getQueryData(
        getQueryKey(
          trpc.managementHq.historicalBaseline,
          { year: 2026 },
          "query"
        )
      )
    ).toEqual(canonical);
    const readsBefore = t.count("managementHq.historicalBaseline");
    views.splice(views.indexOf(v), 1);
    act(() => v.root.unmount());
    v.query.clear();
    v.host.remove();
    const reloaded = renderPage(t);
    await until(
      () =>
        reloaded.host
          .querySelector('[aria-label="Commercial headline"]')
          ?.textContent?.includes("£2,408,634.58") === true
    );
    expect(
      reloaded.host.querySelector('[aria-label="Commercial headline"]')
        ?.textContent
    ).not.toContain("£1,276,906.46");
    expect(t.count("managementHq.historicalBaseline")).toBeGreaterThan(
      readsBefore
    );
    expect(t.count("managementHq.saveHistoricalBaseline")).toBe(1);
  });
});
