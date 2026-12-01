// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
  useQuery,
} from "@tanstack/react-query";
import {
  hqAttentionParam,
  HQ_AMENDMENT_ATTENTION,
  hqUrgentAmendment,
  hqUrgentFlight,
  hqReimbursementMatches,
} from "../shared/management-hq-attention-links";
const state = vi.hoisted(() => ({
  search: "",
  data: {} as Record<string, any>,
  writes: [] as string[],
  queryStates: {} as Record<
    string,
    { isLoading?: boolean; isError?: boolean; isFetching?: boolean }
  >,
  queryOptions: {} as Record<string, any>,
  refetches: [] as string[],
  navigations: [] as { to: string; options: any }[],
  realQuery: false,
  reads: [] as string[],
  responses: {} as Record<string, () => Promise<any>>,
}));
vi.mock("wouter", () => ({
  useSearch: () => state.search,
  useLocation: () => [
    window.location.pathname,
    (to: string, options: any) => {
      state.navigations.push({ to, options });
      const url = new URL(to, window.location.href);
      window.history.replaceState(options?.state ?? null, "", url);
      state.search = url.search;
    },
  ],
  Link: ({ children, href, ...props }: any) =>
    React.createElement("a", { href, ...props }, children),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: 1, role: "super_admin" } }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/AcademyWorkspaceNav", () => ({
  AcademyWorkspaceNav: () => null,
}));
vi.mock("../client/src/pages/admin/AdminAcademy", () => ({
  LearnerManager: () => null,
  WrittenAssessmentQueue: () =>
    React.createElement("p", null, "WRITTEN MARKING QUEUE"),
  DocumentAssessmentQueue: () =>
    React.createElement("p", null, "DOCUMENT MARKING QUEUE"),
  AssessmentSupportQueue: () => null,
}));
vi.mock("../client/src/pages/crm/MembershipPaymentIssues", () => ({
  default: () => React.createElement("p", null, "CURRENT PAYMENT ISSUES"),
}));
vi.mock("@/lib/trpc", () => {
  const proxy = (parts: string[] = []): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const path = parts.join(".");
        if (key === "useQuery")
          return (_input: any, options: any) => {
            state.queryOptions[path] = options;
            if (state.realQuery)
              return useQuery({
                ...options,
                queryKey: [path],
                queryFn: () => {
                  state.reads.push(path);
                  return (
                    state.responses[path]?.() ??
                    Promise.resolve(state.data[path] ?? [])
                  );
                },
              });
            return {
              data: state.data[path],
              isLoading: false,
              isError: false,
              isFetching: false,
              ...state.queryStates[path],
              refetch: () => {
                state.refetches.push(path);
                return Promise.resolve();
              },
            };
          };
        if (key === "useMutation")
          return () => ({
            isPending: false,
            mutate: () => state.writes.push(path),
            mutateAsync: () => {
              state.writes.push(path);
              return Promise.resolve();
            },
          });
        if (key === "useUtils") return () => proxy(["utils"]);
        if (key === "invalidate") return vi.fn();
        return proxy([...parts, key]);
      },
    });
  return { trpc: proxy() };
});
import AdminAmendments from "../client/src/pages/admin/AdminAmendments";
import AdminFlightsPipeline from "../client/src/pages/admin/AdminFlightsPipeline";
import AdminReimbursements from "../client/src/pages/admin/AdminReimbursements";
import AdminAcademyProgressInsights from "../client/src/pages/admin/AdminAcademyProgressInsights";
import Memberships from "../client/src/pages/crm/Memberships";
let root: Root, host: HTMLDivElement;
const now = new Date("2026-12-01T12:00:00Z");
const amendment = (id: number, departure: string, extra = {}) => ({
  id,
  bookingId: id,
  clientName: `Amendment-${id}`,
  departureDate: departure,
  createdAt: "2026-11-01T12:00:00Z",
  status: "pending",
  pipelineStage: "To Do",
  assignedToId: null,
  ...extra,
});
beforeEach(() => {
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  state.search = "";
  state.data = {};
  state.writes = [];
  state.queryStates = {};
  state.queryOptions = {};
  state.refetches = [];
  state.navigations = [];
  state.realQuery = false;
  state.reads = [];
  state.responses = {};
  window.history.replaceState(null, "", "/");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  expect(state.writes).toEqual([]);
  vi.useRealTimers();
});
const render = (component: React.ComponentType) =>
  act(async () => root.render(React.createElement(component)));

const click = async (label: string) => {
  const button = [...host.querySelectorAll("button")].find(
    n => n.textContent?.trim() === label
  );
  expect(button, `button: ${label}`).toBeTruthy();
  await act(async () => button!.click());
};
const input = async (
  control: HTMLInputElement | HTMLSelectElement,
  value: string
) => {
  await act(async () => {
    const prototype =
      control instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      control,
      value
    );
    control.dispatchEvent(
      new Event(control instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
  });
};
const flight = (id: number, extra = {}) => ({
  id,
  clientName: `Flight-${id}`,
  createdAt: now,
  departureDate: now,
  ticketingDeadline: "2026-12-03T12:00:00Z",
  status: "pending",
  requestType: "ticketing",
  actionHistory: [],
  ...extra,
});
const reimbursement = (id: number, extra = {}) => ({
  id,
  bookingId: id,
  clientName: `Client-${id}`,
  supplierName: `Supplier-${id}`,
  agentName: "Agent One",
  createdAt: "2026-11-01T12:00:00Z",
  amount: "10.00",
  status: "pending",
  assignedToId: null,
  ...extra,
});

describe("actual HQ attention destination routes", () => {
  it("mounts urgent amendment preset including day seven and updates the existing unassigned filter on route change", async () => {
    state.data["amendments.all"] = [
      amendment(1, "2026-12-08T12:00:00Z", { assignedToId: 4 }),
      amendment(2, "2026-12-09T12:00:00Z"),
      amendment(3, "2026-12-02T12:00:00Z", { pipelineStage: "Actioned" }),
    ];
    state.search = "attention=urgent";
    await render(AdminAmendments);
    expect(
      [...host.querySelectorAll("[data-amendment-id]")].map(n =>
        n.getAttribute("data-amendment-id")
      )
    ).toEqual(["1"]);
    state.search = "attention=unassigned";
    await render(AdminAmendments);
    expect(
      [...host.querySelectorAll("[data-amendment-id]")].map(n =>
        n.getAttribute("data-amendment-id")
      )
    ).toEqual(["2"]);
    state.search = "attention=delete";
    await render(AdminAmendments);
    expect(host.querySelectorAll("[data-amendment-id]")).toHaveLength(3);
  });
  it("filters real flight cards by either applicable urgent deadline and restores ordinary defaults for an invalid URL", async () => {
    const base = {
      createdAt: now,
      departureDate: now,
      ticketingDeadline: "2026-12-03T12:00:00Z",
      status: "pending",
      requestType: "ticketing",
      actionHistory: [],
    };
    state.data["flightRequests.adminList"] = [
      {
        ...base,
        id: 1,
        clientName: "Urgent combined flight",
        requestType: "both",
        cancellationTicketingDeadline: "2026-12-01T11:00:00Z",
      },
      { ...base, id: 2, clientName: "Later flight" },
    ];
    state.search = "attention=urgent";
    await render(AdminFlightsPipeline);
    expect(host.textContent).toContain("Urgent combined flight");
    expect(host.textContent).not.toContain("Later flight");
    state.search = "attention=javascript%3Aalert(1)";
    await render(AdminFlightsPipeline);
    expect(host.textContent).toContain("Later flight");
  });
  it("filters real reimbursement cards with HQ current pending/awaiting-agent semantics and reacts to route changes", async () => {
    const base = {
      bookingId: null,
      clientName: "Synthetic",
      createdAt: "2026-11-01T12:00:00Z",
      amount: "10.00",
      status: "pending",
      assignedToId: null,
    };
    state.data["reimbursements.list"] = [
      {
        ...base,
        id: 1,
        supplierName: "Pending followup",
        nextFollowUpAt: "2026-12-01T11:59:00Z",
        assignedToId: 3,
      },
      {
        ...base,
        id: 2,
        supplierName: "Unassigned future",
        nextFollowUpAt: "2026-12-02T12:00:00Z",
      },
      { ...base, id: 3, supplierName: "Paid old item", status: "paid" },
    ];
    state.search = "attention=followup";
    await render(AdminReimbursements);
    expect(host.textContent).toContain("Pending followup");
    expect(host.textContent).not.toContain("Unassigned future");
    expect(host.textContent).not.toContain("Paid old item");
    state.search = "attention=unassigned";
    await render(AdminReimbursements);
    expect(host.textContent).toContain("Unassigned future");
    expect(host.textContent).not.toContain("Pending followup");
    state.search = "attention=aged";
    await render(AdminReimbursements);
    expect(host.textContent).toContain("Pending followup");
    expect(host.textContent).not.toContain("Paid old item");
  });
  it("opens real Academy assessment queues and maps route changes onto existing inactive and overdue learner filters", async () => {
    state.data["academy.admin.insights"] = {
      learners: [],
      curriculum: { lessons: [], questions: [] },
      metrics: {
        enrolments: {
          total: 0,
          uniqueLearners: 0,
          inProgress: 0,
          completed: 0,
          waived: 0,
          assigned: 0,
        },
        due: { overdue: 0, dueSoon: 0, dueSoonDays: 7 },
        inactivity: {
          inactive7Plus: 0,
          inactive14Plus: 0,
          inactive30Plus: 0,
          noRecordedActivity: 0,
        },
        activeTime: {
          totalSeconds: 0,
          averageSecondsPerRecordedLearner: 0,
          recordedLearners: 0,
        },
        assessments: {
          awaitingMarking: 0,
          supportLocks: 0,
          feedbackPending: 0,
        },
      },
    };
    state.search = "attention=marking";
    await render(AdminAcademyProgressInsights);
    expect(host.textContent).toContain("WRITTEN MARKING QUEUE");
    expect(host.textContent).toContain("DOCUMENT MARKING QUEUE");
    state.search = "attention=inactive";
    await render(AdminAcademyProgressInsights);
    expect(
      [...host.querySelectorAll("select")].some(n => n.value === "inactive")
    ).toBe(true);
    state.search = "attention=overdue";
    await render(AdminAcademyProgressInsights);
    expect(
      [...host.querySelectorAll("select")].some(n => n.value === "overdue")
    ).toBe(true);
  });
  it("opens the real membership Payment Issues tab and preserves its normal default after invalid route navigation", async () => {
    state.data["crm.agentCrm.getMembershipsOverview"] = {
      stats: {
        total: 0,
        active: 0,
        paused: 0,
        in_notice: 0,
        suspended: 0,
        cancelled: 0,
      },
      tierCounts: {},
      inNotice: [],
      paused: [],
      suspended: [],
      cancelledPendingOffboarding: [],
      checklistItems: [],
    };
    state.search = "attention=payment-failures";
    await render(Memberships);
    expect(host.textContent).toContain("CURRENT PAYMENT ISSUES");
    state.search = "attention=delete";
    await render(Memberships);
    expect(host.textContent).not.toContain("CURRENT PAYMENT ISSUES");
    expect(
      host.querySelector('[role="tab"][data-state="active"]')?.textContent
    ).toContain("In Notice");
  });
});

describe("destination queue trust and full-scope clearing", () => {
  it.each([
    {
      page: AdminFlightsPipeline,
      path: "flightRequests.adminList",
      retry: "Retry flight requests",
    },
    {
      page: AdminReimbursements,
      path: "reimbursements.list",
      retry: "Retry reimbursements",
    },
  ])(
    "does not automatically retry a failed initial read on remount: $path",
    async ({ page, path, retry }) => {
      state.realQuery = true;
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
      });
      state.responses[path] = async () => {
        throw new Error("Synthetic unavailable read");
      };
      const mount = () =>
        act(async () =>
          root.render(
            React.createElement(
              QueryClientProvider,
              { client },
              React.createElement(page)
            )
          )
        );
      const settle = () =>
        act(async () => {
          await new Promise(resolve => setTimeout(resolve, 20));
        });
      try {
        await mount();
        await settle();
        expect(state.reads.filter(p => p === path)).toHaveLength(1);
        expect(host.querySelector('[role="alert"]')?.textContent).toContain(
          "unavailable"
        );
        await act(async () => root.render(null));
        await mount();
        await settle();
        expect(state.reads.filter(p => p === path)).toHaveLength(1);
        await click(retry);
        await settle();
        expect(state.reads.filter(p => p === path)).toHaveLength(2);
      } finally {
        await act(async () => root.render(null));
        client.clear();
      }
    }
  );

  it.each([
    {
      page: AdminFlightsPipeline,
      path: "flightRequests.adminList",
      record: flight(1),
      name: "Flight-1",
      retry: "Retry flight requests",
    },
    {
      page: AdminReimbursements,
      path: "reimbursements.list",
      record: reimbursement(1),
      name: "Supplier-1",
      retry: "Retry reimbursements",
    },
  ])(
    "uses real query lifecycle for fresh successful mounts and explicit retries after failure: $path",
    async ({ page, path, record, name, retry }) => {
      state.realQuery = true;
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
      });
      client.setQueryData([path], [record], {
        updatedAt: now.getTime() - 60_000,
      });
      let fail = false;
      state.responses[path] = async () => {
        if (fail) throw new Error("Synthetic read unavailable");
        return [record];
      };
      const mount = () =>
        act(async () =>
          root.render(
            React.createElement(
              QueryClientProvider,
              { client },
              React.createElement(page)
            )
          )
        );
      const settle = () =>
        act(async () => {
          await new Promise(resolve => setTimeout(resolve, 20));
        });
      try {
        await mount();
        await settle();
        expect(state.reads.filter(p => p === path)).toHaveLength(1);
        expect(host.textContent).toContain(name);
        await act(async () => root.render(null));
        await mount();
        await settle();
        expect(state.reads.filter(p => p === path)).toHaveLength(2);
        fail = true;
        await act(async () => {
          await client.invalidateQueries({ queryKey: [path] });
        });
        await settle();
        expect(state.reads.filter(p => p === path)).toHaveLength(3);
        expect(host.querySelector('[role="alert"]')?.textContent).toContain(
          "unavailable"
        );
        expect(host.textContent).not.toContain(name);
        await act(async () => {
          focusManager.setFocused(false);
          focusManager.setFocused(true);
          onlineManager.setOnline(false);
          onlineManager.setOnline(true);
        });
        await settle();
        expect(state.reads.filter(p => p === path)).toHaveLength(3);
        await click(retry);
        await settle();
        expect(state.reads.filter(p => p === path)).toHaveLength(4);
        expect(host.textContent).not.toContain(name);
        fail = false;
        await click(retry);
        await settle();
        expect(state.reads.filter(p => p === path)).toHaveLength(5);
        expect(host.textContent).toContain(name);
      } finally {
        await act(async () => root.render(null));
        client.clear();
        focusManager.setFocused(undefined);
        onlineManager.setOnline(true);
      }
    }
  );

  it.each([
    {
      page: AdminFlightsPipeline,
      path: "flightRequests.adminList",
      loading: "Loading flight requests",
      empty: "No active flight requests.",
      retry: "Retry flight requests",
      record: flight(1),
      name: "Flight-1",
    },
    {
      page: AdminReimbursements,
      path: "reimbursements.list",
      loading: "Loading reimbursements",
      empty: "No reimbursement items yet.",
      retry: "Retry reimbursements",
      record: reimbursement(1),
      name: "Supplier-1",
    },
  ])(
    "distinguishes loading, unavailable, explicit retry and successful empty reads: $path",
    async ({ page, path, loading, empty, retry }) => {
      state.queryStates[path] = { isLoading: true };
      await render(page);
      expect(host.textContent).toContain(loading);
      expect(host.textContent).not.toContain(empty);
      expect(host.querySelector('[role="alert"]')).toBeNull();

      state.queryStates[path] = { isError: true };
      await render(page);
      expect(host.querySelector('[role="alert"]')?.textContent).toContain(
        "unavailable"
      );
      expect(host.textContent).not.toContain(empty);
      expect(state.refetches).toEqual([]);
      expect(state.queryOptions[path]).toMatchObject({
        retry: false,
        retryOnMount: false,
        refetchOnMount: true,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      });
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("online"));
      });
      await render(page);
      expect(state.refetches).toEqual([]);
      await click(retry);
      expect(state.refetches).toEqual([path]);
      await render(page);
      expect(state.refetches).toEqual([path]);

      state.queryStates[path] = {};
      // A completed response without an array is unavailable, not empty.
      await render(page);
      expect(host.querySelector('[role="alert"]')?.textContent).toContain(
        "unavailable"
      );
      state.data[path] = [];
      await render(page);
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(host.textContent).toContain(empty);
    }
  );

  it.each([
    {
      page: AdminFlightsPipeline,
      path: "flightRequests.adminList",
      record: flight(1),
      name: "Flight-1",
      empty: "No active flight requests.",
      retry: "Retry flight requests",
    },
    {
      page: AdminReimbursements,
      path: "reimbursements.list",
      record: reimbursement(1),
      name: "Supplier-1",
      empty: "No reimbursement items yet.",
      retry: "Retry reimbursements",
    },
  ])(
    "withholds retained records, actions and counts after refetch failure: $path",
    async ({ page, path, record, name, empty, retry }) => {
      state.data[path] = [record];
      state.data["reimbursements.dashboardStats"] = {
        pendingCount: 987,
        pendingTotal: 9870,
      };
      await render(page);
      expect(host.textContent).toContain(name);
      state.queryStates[path] = { isError: true };
      await render(page);
      expect(host.querySelector('[role="alert"]')?.textContent).toContain(
        "unavailable"
      );
      expect(host.textContent).not.toContain(name);
      expect(host.textContent).not.toContain("987");
      expect(host.textContent).not.toContain("matching active flight requests");
      expect(host.textContent).not.toContain(
        "reimbursement items match the current scope"
      );
      expect(host.textContent).not.toContain(empty);
      expect(host.textContent).not.toContain("Mark Complete");
      expect(host.textContent).not.toContain("Mark Scheduled");
      const exportButton = [...host.querySelectorAll("button")].find(n =>
        n.textContent?.includes("Export CSV")
      );
      if (exportButton) expect(exportButton.disabled).toBe(true);
      state.queryStates[path] = { isError: true, isFetching: true };
      await render(page);
      await click(retry);
      expect(state.refetches).toEqual([]);
      state.queryStates[path] = { isError: true };
      await render(page);
      await click(retry);
      expect(state.refetches).toEqual([path]);
      state.queryStates[path] = {};
      await render(page);
      expect(host.textContent).toContain(name);
    }
  );

  it("distinguishes an unmatched flight HQ preset from an empty active queue and labels raw badges", async () => {
    state.search = "attention=urgent";
    state.data["flightRequests.adminList"] = [
      flight(1),
      flight(2, { status: "completed" }),
    ];
    await render(AdminFlightsPipeline);
    expect(host.textContent).toContain(
      "No active flight requests match the HQ attention preset and current filters."
    );
    expect(host.textContent).not.toContain("No active flight requests.");
    expect(host.textContent).toContain("0 matching active flight requests");
    expect(host.textContent).toContain("1 pending requests overall");
    expect(host.textContent).toContain(
      "Tab badges and pending counts are overall flight requests"
    );
    expect(
      host.querySelector('[role="tab"][data-state="active"]')?.textContent
    ).toContain("1");
    state.data["flightRequests.adminList"] = [];
    await render(AdminFlightsPipeline);
    expect(host.textContent).toContain("No active flight requests.");
    expect(host.textContent).not.toContain("No active flight requests match");
  });

  it("clears flight HQ, search and status scope, preserves other URL parts, and does not reapply on render or remount", async () => {
    window.history.replaceState(
      { retained: true },
      "",
      "/flights?attention=urgent&keep=yes#queue"
    );
    state.search = "attention=urgent&keep=yes";
    state.data["flightRequests.adminList"] = [
      flight(1, { ticketingDeadline: now }),
      flight(2),
    ];
    await render(AdminFlightsPipeline);
    const search = host.querySelector(
      'input[placeholder^="Search client"]'
    ) as HTMLInputElement;
    await input(search, "not present");
    expect(host.textContent).not.toContain("Flight-1");
    await act(async () => {
      (
        host.querySelector('button[role="combobox"]') as HTMLButtonElement
      ).click();
    });
    const queryOption = [...document.querySelectorAll('[role="option"]')].find(
      n => n.textContent?.trim() === "Query"
    );
    expect(queryOption).toBeTruthy();
    await act(async () => (queryOption as HTMLElement).click());
    await click("Clear filters");
    await render(AdminFlightsPipeline);
    expect(search.value).toBe("");
    expect(
      host.querySelector('button[role="combobox"]')?.textContent
    ).toContain("All Statuses");
    expect(host.textContent).toContain("Flight-1");
    expect(host.textContent).toContain("Flight-2");
    expect(host.textContent).toContain("Normal flight view");
    expect(state.navigations).toEqual([
      {
        to: "/flights?keep=yes#queue",
        options: { replace: true, state: { retained: true } },
      },
    ]);
    expect(window.location.search).toBe("?keep=yes");
    await act(async () => root.render(null));
    await render(AdminFlightsPipeline);
    expect(host.textContent).toContain("Flight-2");
    expect(host.textContent).not.toContain("HQ attention preset:");
  });

  it("labels reimbursement item totals separately from HQ matches and preserves ordinary follow-up-day semantics", async () => {
    state.search = "attention=followup";
    state.data["reimbursements.list"] = [
      reimbursement(1, { nextFollowUpAt: "2026-12-01T11:59:00Z" }),
      reimbursement(2, {
        status: "awaiting_agent",
        nextFollowUpAt: "2026-12-01T11:59:00Z",
      }),
      reimbursement(3, {
        status: "awaiting_agent",
        nextFollowUpAt: "2026-11-30T12:00:00Z",
      }),
      reimbursement(4, { status: "paid" }),
    ];
    await render(AdminReimbursements);
    expect(host.textContent).toContain(
      "Follow-ups due before now · pending or awaiting agent"
    );
    expect(host.textContent).toContain(
      "Summary cards show overall reimbursement item counts and amounts"
    );
    expect(host.textContent).toContain(
      "3 of 4 reimbursement items match the current scope"
    );
    expect(host.textContent).toContain("Supplier-1");
    expect(host.textContent).toContain("Supplier-2");
    await click("Awaiting agent · follow-up due before today");
    expect(host.textContent).toContain(
      "1 of 4 reimbursement items match the current scope"
    );
    expect(host.textContent).not.toContain("Supplier-1");
    expect(host.textContent).not.toContain("Supplier-2");
    expect(host.textContent).toContain("Supplier-3");
  });

  it("distinguishes zero HQ reimbursement matches from an empty successful list", async () => {
    state.search = "attention=followup";
    state.data["reimbursements.list"] = [reimbursement(1)];
    await render(AdminReimbursements);
    expect(host.textContent).toContain(
      "No reimbursement items match the HQ attention preset and current filters."
    );
    expect(host.textContent).toContain(
      "0 of 1 reimbursement items match the current scope"
    );
    state.data["reimbursements.list"] = [];
    await render(AdminReimbursements);
    expect(host.textContent).toContain("No reimbursement items yet.");
    expect(host.textContent).not.toContain("No reimbursement items match");
  });

  it("clears reimbursement HQ preset and all ordinary refinements without reapplying the deep link", async () => {
    window.history.replaceState(
      null,
      "",
      "/admin/reimbursements?attention=unassigned&keep=yes#items"
    );
    state.search = "attention=unassigned&keep=yes";
    state.data["reimbursements.list"] = [
      reimbursement(1),
      reimbursement(2, { status: "paid", assignedToId: 3 }),
    ];
    await render(AdminReimbursements);
    await click("Pending");
    await click("Late only");
    await input(
      host.querySelector(
        'input[aria-label="Search reimbursements by client name"]'
      ) as HTMLInputElement,
      "missing"
    );
    await input(
      host.querySelector('input[placeholder="Min £"]') as HTMLInputElement,
      "20"
    );
    await input(
      host.querySelector('input[placeholder="Max £"]') as HTMLInputElement,
      "30"
    );
    await input(host.querySelector("select") as HTMLSelectElement, "newest");
    await input(host.querySelectorAll("select")[1], "jlt");
    await act(async () =>
      (host.querySelector('[role="combobox"]') as HTMLElement).click()
    );
    const agent = [...document.querySelectorAll("[cmdk-item]")].find(
      n => n.textContent?.trim() === "Agent One"
    );
    expect(agent).toBeTruthy();
    await act(async () => (agent as HTMLElement).click());
    await click("Clear filters");
    await render(AdminReimbursements);
    expect(host.textContent).toContain("Normal reimbursement view");
    expect(host.textContent).toContain(
      "2 of 2 reimbursement items match the current scope"
    );
    expect(host.textContent).toContain("Supplier-2");
    expect(
      host
        .querySelector(
          'input[aria-label="Search reimbursements by client name"]'
        )
        ?.getAttribute("value")
    ).toBe("");
    expect(
      (host.querySelector('input[placeholder="Min £"]') as HTMLInputElement)
        .value
    ).toBe("");
    expect(
      (host.querySelector('input[placeholder="Max £"]') as HTMLInputElement)
        .value
    ).toBe("");
    expect(host.querySelector("select")?.value).toBe("oldest");
    expect(host.querySelectorAll("select")[1].value).toBe("all");
    expect(host.querySelector('[role="combobox"]')?.textContent).toContain(
      "All agents"
    );
    expect(
      host.querySelector("[aria-pressed]")?.getAttribute("aria-pressed")
    ).toBe("false");
    expect(state.navigations[0]).toMatchObject({
      to: "/admin/reimbursements?keep=yes#items",
      options: { replace: true },
    });
    await act(async () => root.render(null));
    await render(AdminReimbursements);
    expect(host.textContent).toContain("Supplier-2");
    expect(host.textContent).not.toContain("HQ attention preset:");
  });

  it.each(["urgent", "unassigned"])(
    "clears amendment %s preset, pending stage and every ordinary filter without reapplying",
    async preset => {
      window.history.replaceState(
        null,
        "",
        `/amendments?attention=${preset}&keep=yes#requests`
      );
      state.search = `attention=${preset}&keep=yes`;
      state.data["amendments.all"] = [
        amendment(1, "2026-12-02T12:00:00Z", {
          agentId: 7,
          agentName: "Agent Seven",
        }),
        amendment(2, "2026-12-10T12:00:00Z", {
          pipelineStage: "Actioned",
          assignedToId: 3,
        }),
      ];
      await render(AdminAmendments);
      expect(host.textContent).toContain(
        "Overall before filters: 1 pending, 1 actioned amendments"
      );
      expect(host.textContent).toContain("1 of 2 amendments shown");
      expect(host.textContent).toContain(
        "Section badges count matching amendments"
      );
      const control = (suffix: string) =>
        host.querySelector(`[id$="-${suffix}"]`) as HTMLSelectElement;
      expect(control("stage").value).toBe("pending");
      await input(host.querySelector("input")!, "missing");
      await input(control("agent"), "7");
      await input(control("assignee"), "unassigned");
      await input(control("departure"), "today");
      await input(control("sort"), "submitted_newest");
      await click("Clear filters");
      await render(AdminAmendments);
      expect(control("stage").value).toBe("all");
      expect(control("agent").value).toBe("all");
      expect(control("assignee").value).toBe("all");
      expect(control("departure").value).toBe("all");
      expect(control("sort").value).toBe("departure_soonest");
      expect(host.querySelector("input")?.value).toBe("");
      expect(host.querySelectorAll("[data-amendment-id]")).toHaveLength(2);
      expect(host.textContent).toContain("Normal amendment view");
      expect(state.navigations[0]).toMatchObject({
        to: "/amendments?keep=yes#requests",
        options: { replace: true },
      });
      await act(async () => root.render(null));
      await render(AdminAmendments);
      expect(host.querySelectorAll("[data-amendment-id]")).toHaveLength(2);
      expect(control("stage").value).toBe("all");
      expect(host.textContent).not.toContain("HQ attention preset:");
    }
  );

  it("keeps the urgent amendment preset when ordinary fields return to defaults, then explicitly clears the full scope", async () => {
    window.history.replaceState(
      { retained: true },
      "",
      "/amendments?attention=urgent&keep=yes#requests"
    );
    state.search = "attention=urgent&keep=yes";
    state.data["amendments.all"] = [
      amendment(1, "2026-12-02T12:00:00Z"),
      amendment(2, "2026-12-10T12:00:00Z"),
    ];
    await render(AdminAmendments);
    const stage = host.querySelector('[id$="-stage"]') as HTMLSelectElement;
    expect(stage.value).toBe("pending");
    await input(stage, "all");
    expect(stage.value).toBe("all");
    expect(host.textContent).toContain("HQ attention preset: outstanding");
    expect(host.querySelectorAll("[data-amendment-id]")).toHaveLength(1);
    expect(host.querySelector('[data-amendment-id="2"]')).toBeNull();
    expect(state.navigations).toEqual([]);
    expect(window.location.search).toBe("?attention=urgent&keep=yes");
    const clear = [...host.querySelectorAll("button")].find(
      n => n.textContent?.trim() === "Clear filters"
    );
    expect(clear?.disabled).toBe(false);
    await click("Clear filters");
    await render(AdminAmendments);
    expect(host.querySelectorAll("[data-amendment-id]")).toHaveLength(2);
    expect(host.textContent).toContain("Normal amendment view");
    expect(state.navigations).toEqual([
      {
        to: "/amendments?keep=yes#requests",
        options: { replace: true, state: { retained: true } },
      },
    ]);
    await act(async () => root.render(null));
    await render(AdminAmendments);
    expect(host.querySelectorAll("[data-amendment-id]")).toHaveLength(2);
    expect(host.textContent).not.toContain("HQ attention preset:");
  });
});

describe("strict HQ URL presets and exact queue predicates", () => {
  it.each([
    "",
    "attention=delete",
    "attention=urgent&attention=unassigned",
    "attention=%3Cscript%3E",
    "attention=URGENT",
  ])("invalid URL falls back safely: %s", search => {
    expect(hqAttentionParam(search, HQ_AMENDMENT_ATTENTION)).toBeNull();
  });
  it("accepts only exact known query enums even with unrelated parameters", () => {
    expect(
      hqAttentionParam("tab=x&attention=urgent", HQ_AMENDMENT_ATTENTION)
    ).toBe("urgent");
  });
  it("uses London calendar dates including day seven across DST", () => {
    expect(
      hqUrgentAmendment(
        amendment(1, "2026-07-08T23:30:00Z"),
        new Date("2026-07-01T23:30:00Z")
      )
    ).toBe(true);
  });
  it("rejects closed amendments, missing deadlines, closed flights and unrelated cancellation components", () => {
    expect(
      hqUrgentAmendment(amendment(1, "2026-12-01", { status: "rejected" }), now)
    ).toBe(false);
    expect(
      hqUrgentFlight(
        { status: "completed", ticketingDeadline: "2026-01-01" },
        now
      )
    ).toBe(false);
    expect(
      hqUrgentFlight(
        {
          status: "pending",
          requestType: "ticketing",
          cancellationTicketingDeadline: "2026-01-01",
        },
        now
      )
    ).toBe(false);
    expect(
      hqUrgentFlight({ status: "pending", ticketingDeadline: "invalid" }, now)
    ).toBe(false);
  });
  it("uses strict elapsed follow-up and age boundaries and excludes paid/scheduled reimbursement rows", () => {
    expect(
      hqReimbursementMatches(
        { status: "pending", nextFollowUpAt: now },
        "followup",
        now
      )
    ).toBe(false);
    expect(
      hqReimbursementMatches(
        { status: "pending", createdAt: "2026-11-24T12:00:00Z" },
        "aged",
        now
      )
    ).toBe(true);
    expect(
      hqReimbursementMatches(
        { status: "pending", createdAt: "2026-11-24T12:00:01Z" },
        "aged",
        now
      )
    ).toBe(false);
    expect(hqReimbursementMatches({ status: "paid" }, "unassigned", now)).toBe(
      false
    );
    expect(
      hqReimbursementMatches({ status: "scheduled" }, "unassigned", now)
    ).toBe(false);
  });
});
