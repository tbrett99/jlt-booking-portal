// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
}));
vi.mock("wouter", () => ({
  useSearch: () => state.search,
  useLocation: () => ["/", vi.fn()],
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
          return () => ({
            data: state.data[path],
            isLoading: false,
            isError: false,
            refetch: vi.fn(),
          });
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
