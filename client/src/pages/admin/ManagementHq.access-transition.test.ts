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
import ManagementHq from "./ManagementHq";
import {
  testActor,
  testOverview,
  testPlan,
  testPortal,
} from "@/components/management-hq/hq-test-support";
import {
  clearManagementHqViewState,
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
function transport() {
  const calls: Array<{ path: string; input: any }> = [];
  let auth: unknown = testActor;
  let settings: unknown = status;
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://hq.test");
    const paths = url.pathname.split("/api/trpc/")[1].split(",");
    const inputs = JSON.parse(url.searchParams.get("input") ?? "{}");
    const values = await Promise.all(
      paths.map(async (path, index) => {
        const args = inputs[index]
          ? superjson.deserialize<any>(inputs[index])
          : undefined;
        calls.push({ path, input: args });
        if (path === "auth.me") return auth;
        if (path === "managementHq.status") return settings;
        if (path === "managementHq.businessOverview")
          return testOverview(args.year, args.month ?? null);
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
          return {
            ...testOverview(args.year, args.month ?? null).report,
            sourceMode: "live",
            stateVersion: 1,
            exportComplete: false,
            detailMode: "page",
            detailPage: {
              page: args.detailPage ?? 0,
              pageSize: 25,
              totalRows: 0,
              totalsComplete: true,
            },
          };
        throw new Error("Unexpected RPC or mutation: " + path);
      })
    );
    return new Response(
      JSON.stringify(
        values.map(value => ({
          result: { data: superjson.serialize(value) },
        }))
      ),
      { headers: { "content-type": "application/json" } }
    );
  });
  return {
    calls,
    setAuth: (value: unknown) => {
      auth = value;
    },
    setStatus: (value: unknown) => {
      settings = value;
    },
    count: (path: string) => calls.filter(call => call.path === path).length,
    client: trpc.createClient({
      links: [
        httpBatchLink({
          url: "http://hq.test/api/trpc",
          transformer: superjson,
          fetch: fetcher,
        }),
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
