// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
} from "@tanstack/react-query";
import { httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { trpc } from "@/lib/trpc";
import { LegacyManagementHq as ManagementHq } from "./ManagementHq";
(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const actor = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
const live = {
  syncEnabled: false,
  readEnabled: true,
  configured: true,
  configurationCode: null,
  intervalSeconds: 300,
  freshnessSeconds: 900,
  health: "progress",
  hasPublished: true,
  stateVersion: 177,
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
  stateVersion: 177,
  live,
};
const coverage = () => ({
  knownSum: null,
  coveredCount: 0,
  eligibleCount: 0,
  missingCount: 0,
  actualRecordedCount: 0,
  estimatedCount: 0,
});
const money = [
  "grossSales",
  "supplierNetCost",
  "knownSupplierNetSubtotal",
  "grossProfit",
  "applicableVat",
  "ptsFees",
  "actualCardFees",
  "estimatedCardFees",
  "baselineAgentCommission",
  "baselineJltRetainedCommission",
  "completeAgentCommission",
  "completeJltRetainedCommission",
  "settledJltIncome",
];
const report = {
  status: "available",
  unavailableReason: null,
  sourceMode: "live",
  stateVersion: 177,
  liveReady: false,
  scopeId: "company_all_real_and_unattributed",
  watermark: "",
  snapshotId: "192",
  generationId: 192,
  filters: { year: 2026, month: null },
  currency: "GBP",
  stale: true,
  sourceAgeSeconds: 335202,
  freshnessTargetSeconds: 900,
  publishedAt: "2026-11-24T19:46:54.436Z",
  sourceObservationWindow: {
    from: "2026-11-24T19:46:54.368Z",
    to: "2026-11-24T19:46:54.368Z",
  },
  totals: {
    bookingCount: 0,
    passengerCount: 0,
    unknownPassengerCount: 0,
    ...Object.fromEntries(money.map(k => [k, coverage()])),
    weightedMargin: {
      fraction: null,
      coveredCount: 0,
      coveredGross: null,
      coveredProfit: null,
    },
  },
  cohorts: {
    pendingCount: 0,
    cancelledCount: 0,
    exceptionCount: 0,
    undatedCount: 0,
    unmatchedBusinessCount: 0,
    unattributedCount: 0,
    excludedDemoCount: 0,
    tombstoneCount: 0,
    unsupportedCurrencyCount: 0,
  },
  monthly: [],
  agents: [],
  bookings: [],
  undatedExceptions: [],
  limitations: [],
  exportComplete: false,
  detailMode: "page",
  detailPage: { page: 0, pageSize: 25, totalRows: 0, totalsComplete: true },
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => {
    resolve = yes;
  });
  return { promise, resolve };
}
function setupTransport() {
  const calls: string[] = [];
  const heldStatus: ReturnType<typeof deferred<unknown>>[] = [];
  const aborted: string[] = [];
  let who = actor;
  let holdStatus = false;
  const fetcher = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof Request
            ? input.url
            : String(input),
        "http://hq.test"
      );
      const paths = url.pathname.split("/api/trpc/")[1].split(",");
      const values = await Promise.all(
        paths.map(async path => {
          calls.push(path);
          if (path === "auth.me") return who;
          if (path === "managementHq.status") {
            if (!holdStatus) return status;
            const wait = deferred<unknown>();
            heldStatus.push(wait);
            init?.signal?.addEventListener("abort", () => aborted.push(path), {
              once: true,
            });
            return wait.promise;
          }
          if (path === "managementHq.report") return report;
          if (path === "managementHq.backgroundInitialImportStatus")
            return { enabled: false, job: null };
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
    }
  );
  return {
    calls,
    heldStatus,
    aborted,
    setActor: (value: typeof actor) => {
      who = value;
    },
    hold: () => {
      holdStatus = true;
    },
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
const views: {
  root: ReturnType<typeof createRoot>;
  query: QueryClient;
  host: HTMLElement;
}[] = [];
function renderPage(
  client: ReturnType<typeof trpc.createClient>,
  query = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      React.createElement(
        trpc.Provider,
        { client, queryClient: query },
        React.createElement(
          QueryClientProvider,
          { client: query },
          React.createElement(ManagementHq)
        )
      )
    )
  );
  const view = { host, root, query };
  views.push(view);
  return view;
}
async function until(condition: () => boolean) {
  for (let i = 0; i < 80 && !condition(); i++)
    await act(async () => {
      await new Promise(r => setTimeout(r, 10));
    });
  expect(condition()).toBe(true);
}
function refresh(view: { host: HTMLElement }) {
  return [...view.host.querySelectorAll("button")].find(
    b => b.textContent?.trim() === "Refresh"
  ) as HTMLButtonElement;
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
  vi.useRealTimers();
  for (const view of views.splice(0)) {
    act(() => view.root.unmount());
    view.query.clear();
    view.host.remove();
  }
  focusManager.setFocused(undefined);
  expect(network).not.toHaveBeenCalled();
});

describe("Management HQ real saved-dashboard read lifecycle", () => {
  it("loads one actual saved report and returning to browser visibility does not reread or reset it", async () => {
    const t = setupTransport();
    const v = renderPage(t.client);
    await until(() => v.host.textContent?.includes("Active bookings") === true);
    expect(t.calls).toEqual([
      "auth.me",
      "managementHq.status",
      "managementHq.report",
    ]);
    const title = v.host.querySelector(
      '[aria-label="Saved Orbit dashboard status"]'
    );
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await new Promise(r => setTimeout(r, 50));
    });
    expect(t.calls).toEqual([
      "auth.me",
      "managementHq.status",
      "managementHq.report",
    ]);
    expect(
      v.host.querySelector('[aria-label="Saved Orbit dashboard status"]')
    ).toBe(title);
    expect(v.host.textContent).toContain("Active bookings");
  });

  it("same query-client route return cancels an old held status and requires the new actor's own fresh response", async () => {
    const t = setupTransport();
    t.hold();
    const first = renderPage(t.client);
    await until(() => t.heldStatus.length === 1);
    act(() => first.root.unmount());
    t.setActor({ ...actor, id: 48 });
    first.query.setQueryData([["auth", "me"], { type: "query" }], {
      ...actor,
      id: 48,
    });
    const second = renderPage(t.client, first.query);
    await until(() => t.heldStatus.length === 2);
    expect(t.aborted).toContain("managementHq.status");
    await act(async () => t.heldStatus[0].resolve(status));
    expect(second.host.textContent).not.toContain("Active bookings");
    expect(t.calls.filter(p => p === "managementHq.report")).toHaveLength(0);
    await act(async () =>
      t.heldStatus[1].resolve({
        ...status,
        live: { ...live, readEnabled: false },
      })
    );
    await until(
      () => second.host.textContent?.includes("read approval") === true
    );
    expect(t.calls.filter(p => p === "managementHq.report")).toHaveLength(0);
  });

  it("makes an ordinary slow status explicitly retryable once and excludes same-tick double clicks", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const t = setupTransport();
    t.hold();
    const v = renderPage(t.client);
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(t.heldStatus).toHaveLength(1);
    expect(refresh(v).disabled).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(15001));
    expect(refresh(v).disabled).toBe(false);
    await act(async () => {
      refresh(v).click();
      refresh(v).click();
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(t.heldStatus).toHaveLength(2);
    expect(refresh(v).disabled).toBe(true);
    expect(t.calls.filter(p => p === "managementHq.report")).toHaveLength(0);
    expect(v.host.textContent).not.toContain("report access remains disabled");
  });

  it("keeps a held explicit Refresh disabled with no duplicate or late-value adoption", async () => {
    const t = setupTransport();
    const v = renderPage(t.client);
    await until(() => v.host.textContent?.includes("Active bookings") === true);
    t.hold();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      refresh(v).click();
      await vi.advanceTimersByTimeAsync(30);
    });
    expect(t.heldStatus).toHaveLength(1);
    expect(refresh(v).disabled).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(15001));
    expect(refresh(v).disabled).toBe(true);
    await act(async () => {
      refresh(v).click();
      refresh(v).click();
      await vi.advanceTimersByTimeAsync(30);
    });
    expect(t.heldStatus).toHaveLength(1);
    expect(v.host.textContent).not.toContain("Active bookings");
    await act(async () => {
      t.heldStatus[0].resolve({
        ...status,
        live: { ...live, readEnabled: false },
      });
      await vi.advanceTimersByTimeAsync(30);
    });
    expect(v.host.textContent).not.toContain("Active bookings");
  });
});
