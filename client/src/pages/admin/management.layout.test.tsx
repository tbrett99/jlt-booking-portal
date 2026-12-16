// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The page, auth hook, UI components and nested reports are real. Only tRPC transport is isolated.
const transport = vi.hoisted(() => ({
  data: {} as Record<string, any>,
  errors: new Set<string>(),
  loading: new Set<string>(),
  reads: [] as Array<{ path: string; input: any; options: any }>,
  mutations: [] as Array<{ path: string; input: any }>,
  refetches: [] as string[],
}));
vi.mock("@/lib/trpc", () => {
  const nodes = new Map<string, any>();
  function node(path = ""): any {
    if (nodes.has(path)) return nodes.get(path);
    const proxy = new Proxy({}, { get: (_target, key: string) => {
      if (key === "useUtils") return () => node("utils");
      if (["invalidate", "setData"].includes(key)) return () => Promise.resolve();
      if (key === "useQuery") return (input: any, options: any = {}) => {
        transport.reads.push({ path, input, options });
        return { data: transport.data[path], isLoading: transport.loading.has(path), isPending: false,
          isFetching: false, isError: transport.errors.has(path), error: transport.errors.has(path) ? new Error("Isolated test unavailable") : null,
          refetch: async () => { transport.refetches.push(path); return { data: transport.data[path] }; } };
      };
      if (key === "useMutation") return () => ({ isPending: false,
        mutate: (input: any) => transport.mutations.push({ path, input }),
        mutateAsync: async (input: any) => { transport.mutations.push({ path, input }); return {}; },
      });
      return node(path ? `${path}.${key}` : key);
    }});
    nodes.set(path, proxy); return proxy;
  }
  return { trpc: node() };
});
import AgentDashboard from "../agent/AgentDashboard";
import AdminDashboard from "./AdminDashboard";
import SuperAdminDashboard from "./SuperAdminDashboard";
import AdminReports from "./AdminReports";
import AdminAgentPerformance from "./AdminAgentPerformance";
import CommissionMarginReport from "./CommissionMarginReport";
import MyMarginReport from "../agent/MyMarginReport";
import GoCardlessIncomeReport from "./GoCardlessIncomeReport";

let root: Root;
let host: HTMLDivElement;
function button(text: string, scope: ParentNode = host) {
  const element = Array.from(scope.querySelectorAll("button")).find(item => item.textContent?.trim() === text);
  expect(element, text).toBeTruthy(); return element!;
}
async function render(Page: React.ComponentType) { await act(async () => root.render(<Page />)); }
async function click(element: Element) { await act(async () => (element as HTMLElement).click()); }
function booking(patch: Record<string, any> = {}) {
  return { id: 81, clientName: "Synthetic file", agentId: 1, agentName: "Synthetic agent", createdAt: "2026-12-01", departureDate: "2027-01-15", currentStage: "Query", ...patch };
}
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).React = React;
  transport.data = { "auth.me": { id: 1, name: "Synthetic Agent", role: "agent" } };
  transport.errors.clear(); transport.loading.clear(); transport.reads.length = 0;
  transport.mutations.length = 0; transport.refetches.length = 0;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("Management layout correction — real page composition and retained controls", () => {
  it("puts agent file work before context, retaining all request routes and individual update confirmation", async () => {
    transport.data["bookings.myBookings"] = [booking()];
    transport.data["community.unconfirmedUpdates"] = [{ id: 92, title: "Synthetic business update", createdAt: "2026-12-01" }];
    transport.data["reimbursements.agentOutstandingSummary"] = { flightRequests: [], amendments: [], reimbursements: [], refunds: [], cancellations: [] };
    transport.data["notifications.myNotifications"] = [{ isRead: false }];
    await render(AgentDashboard);
    const main = host.querySelector('[aria-label="Booking work and actions"]')!;
    const rail = host.querySelector('aside[aria-label="Community, learning and support"]')!;
    expect(main.textContent).toContain("Files requiring your attention");
    expect(main.textContent).toContain("Requests in progress");
    expect(rail.textContent).toContain("Commission at a glance");
    expect(rail.textContent).toContain("Keep learning");
    expect(rail.textContent).toContain("Synthetic business update");
    expect(host.textContent).toContain("What's happening at JLT");
    expect(main.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.querySelectorAll("h1")).toHaveLength(1);
    expect(host.querySelector('a[href="/bookings/81"]')).toBeTruthy();
    for (const type of ["flights", "amendments", "reimbursements", "refunds", "cancellations"])
      expect(main.querySelector(`a[href="/my-requests?type=${type}"]`)).toBeTruthy();
    expect(host.querySelector('.portal-v2-hero a[href="/my-calls?book=1"]')).toBeTruthy();
    expect(host.textContent).toContain("1 unread notification");
    await click(button("Confirm", rail));
    expect(transport.mutations).toEqual([{ path: "community.confirm", input: { postId: 92 } }]);
    expect(transport.reads.filter(item => item.path === "bookings.myBookings")).toHaveLength(1);
  });

  it("matches the approved homepage hierarchy with compact request rows and existing hero actions", async () => {
    transport.data["bookings.myBookings"] = [booking()];
    transport.data["crm.agentCrm.getMyProfile"] = { orbitEnabled: true };
    transport.data["agentDevelopment.actions.mine"] = [{ assignment: { id: 8, status: "assigned" }, plan: { title: "Synthetic learning action", dueAt: null } }];
    transport.data["reimbursements.agentOutstandingSummary"] = { flightRequests: [], amendments: [], reimbursements: [], refunds: [], cancellations: [] };
    await render(AgentDashboard);
    const metrics = Array.from(host.querySelectorAll('.portal-home-attention > a')).map(item => item.getAttribute("href"));
    expect(metrics).toEqual(["/my-bookings", "/commissions", "/academy/actions", "/messages", "/community"]);
    const main = host.querySelector('[aria-label="Booking work and actions"]')!;
    const rail = host.querySelector('aside[aria-label="Community, learning and support"]')!;
    expect(main.textContent).toContain("Your next steps");
    expect(main.textContent).toContain("Synthetic learning action");
    expect(main.querySelectorAll(".portal-home-request-row")).toHaveLength(5);
    expect(rail.textContent).toContain("Commission at a glance");
    expect(rail.textContent).toContain("Keep learning");
    expect(host.querySelectorAll('.portal-v2-hero a[href="/my-calls?book=1"]')).toHaveLength(1);
    expect(host.querySelectorAll('a[href="/my-calls?book=1"]')).toHaveLength(1);
    expect(host.querySelector('.portal-v2-hero button')?.textContent).toContain("Open Orbit");
    expect(host.querySelector(".portal-home-quick-access")).toBeTruthy();
    expect(host.querySelector(".portal-home-secondary .portal-v2-section-head")?.textContent).toContain("news, events and competitions");
    expect(host.querySelector("details.portal-home-secondary")).toBeNull();
    expect(transport.mutations).toEqual([]);
    expect(transport.reads.filter(item => item.path === "bookings.myBookings")).toHaveLength(1);
  });

  it("retains failed request recovery rather than presenting a clean queue", async () => {
    transport.errors.add("reimbursements.agentOutstandingSummary");
    await render(AgentDashboard);
    expect(host.textContent).toContain("No request records have been removed.");
    await click(button("Retry"));
    expect(transport.refetches).toEqual(["reimbursements.agentOutstandingSummary"]);
  });

  it("keeps admin tasks and inbox in the response column, and acknowledges/completes with original payloads", async () => {
    transport.data["auth.me"] = { id: 1, name: "Synthetic Admin", role: "admin" };
    transport.data["dashboard.workboard"] = {
      myTasks: [{ id: 7, title: "Synthetic task", status: "open", priority: "high", acknowledgedAt: null }],
      teamTasks: [], recentAcknowledgements: [], unreadMessages: [], unreadMessageCount: 0,
      controls: {}, queues: [], pipelineHealth: [], membership: { watch: [], active: 0, paused: 0, inNotice: 0, suspended: 0 },
      changeRequests: { records: [], count: 0 }, agentWins: { latest: [] }, today: { events: [], away: [] },
      cancellations: { records: [], count: 0 }, adminUsers: [],
    };
    await render(AdminDashboard);
    const main = host.querySelector('[aria-label="Daily response work"]')!;
    const rail = host.querySelector('aside[aria-label="Team and today context"]')!;
    expect(main.querySelector('#tasks')).toBeTruthy(); expect(main.querySelector('#messages')).toBeTruthy();
    expect(main.querySelector('#cancellations')).toBeTruthy(); expect(rail.querySelector('#calendar')).toBeTruthy();
    expect(rail.textContent).toContain("Team task board");
    expect(host.querySelectorAll('[aria-label="Jump to dashboard section"] a')).toHaveLength(8);
    await click(button("Acknowledge", main));
    await click(main.querySelector('[aria-label="Mark Synthetic task complete"]')!);
    expect(transport.mutations).toEqual([
      { path: "tasks.update", input: { id: 7, status: "in_progress" } },
      { path: "tasks.update", input: { id: 7, status: "done" } },
    ]);
    expect(transport.reads.find(item => item.path === "dashboard.workboard")?.options.refetchInterval).toBe(30_000);
    expect(host.querySelector('a[href="/admin/tasks?task=7"]')).toBeTruthy();
    expect(button("New task")).toBeTruthy();
  });

  it("keeps superadmin view selection and period guards without an empty context rail on payouts", async () => {
    transport.data["auth.me"] = { id: 1, name: "Synthetic Manager", role: "super_admin" };
    await render(SuperAdminDashboard);
    expect(host.querySelector('[aria-label="Business intelligence views"]')).toBeTruthy();
    const period = host.querySelector('[aria-label="Selected reporting period"]')!;
    expect(period).toBeTruthy(); expect(period.querySelectorAll("button")[1].disabled).toBe(true);
    await click(button("GoCardless payouts"));
    expect(host.querySelector('[aria-label="Reporting period and income context"]')).toBeNull();
    expect(host.querySelectorAll('[aria-label="Income report date range"]')).toHaveLength(1);
    expect(transport.reads.filter(item => item.path === "superAdmin.paidOutIncome").every(item => item.options.enabled === false)).toBe(true);
  });

  it("preserves the superadmin restriction", async () => {
    await render(SuperAdminDashboard);
    expect(host.textContent).toContain("Access Restricted");
    expect(host.querySelector('[aria-label="Business intelligence views"]')).toBeNull();
  });

  it("makes exported booking results primary with one filter set and retained payment-gap report", async () => {
    transport.data["reports.bookings"] = [booking()];
    await render(AdminReports);
    const main = host.querySelector('[aria-label="Booking report and analysis"]')!;
    const rail = host.querySelector('aside[aria-label="Report filters"]')!;
    expect(main.textContent?.indexOf("Results")).toBeLessThan(main.textContent!.indexOf("Bookings per Month"));
    expect(button("CSV", main)).toBeTruthy(); expect(button("Excel", main)).toBeTruthy();
    expect(rail.querySelectorAll('input[type="date"]')).toHaveLength(2);
    expect(host.textContent).toContain("Payment Gap Report");
  });

  it("preserves margin incomplete toggle, missing-data action and unknown financial values", async () => {
    transport.data["reports.myCommissionMargin"] = { bookings: [booking({ hasData: false, grossCost: null, expectedCommission: null, marginPct: null })], missingDataCount: 1, avgMarginPct: null };
    await render(MyMarginReport);
    expect(host.querySelector('aside[aria-label="Your margin and data coverage summary"]')?.textContent).toContain("not included in average");
    expect(host.querySelector('a[href="/bookings/81"]')).toBeNull();
    await click(button("Show incomplete bookings below"));
    expect(host.querySelector('a[href="/bookings/81"]')?.textContent).toContain("Add data");
    expect(host.textContent).toContain("Personal bookings are excluded.");
    expect(button("Hiding incomplete")).toBeTruthy();
  });

  it("retains margin sorting, filtering and export beside coverage context", async () => {
    transport.data["reports.commissionMargin"] = { bookings: [booking({ hasData: true, grossCost: 100, expectedCommission: 7, marginPct: 7, meetsThreshold: true })], agentSummaries: [], allAgents: [] };
    await render(CommissionMarginReport);
    expect(host.querySelector('aside[aria-label="Margin and data coverage summary"]')).toBeTruthy();
    expect(button("Export CSV")).toBeTruthy(); expect(button("Margin")).toBeTruthy();
    expect(button("Show incomplete")).toBeTruthy();
    expect(host.querySelectorAll('input[type="date"]')).toHaveLength(2);
  });

  it("retains performance search and sort inside the directory, with summary separate", async () => {
    await render(AdminAgentPerformance);
    const main = host.querySelector('[aria-label="Agent performance directory"]')!;
    expect(main.querySelector('#management-agent-search')).toBeTruthy();
    expect(main.querySelector('#management-agent-sort')).toBeTruthy();
    expect(host.querySelector('aside[aria-label="Agent performance summary"]')).toBeTruthy();
  });

  it("keeps payout source warnings visible beside the sole unapplied range form", async () => {
    await render(GoCardlessIncomeReport);
    expect(host.querySelectorAll('form[aria-label="Income report date range"]')).toHaveLength(1);
    const source = host.querySelector('aside[aria-label="Paid-out source and gross income basis"]')!;
    expect(source.textContent).toContain("This is not bank statement confirmation.");
    expect(source.textContent).toContain("this is not net income.");
    expect(button("Export CSV").disabled).toBe(true);
    expect(host.textContent).toContain("No GoCardless report has been requested.");
  });
});
