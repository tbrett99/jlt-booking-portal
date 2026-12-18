// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { observable } from "@trpc/server/observable";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({
  network: vi.fn(() => { throw new Error("External network forbidden"); }),
  user: { id: 91001, name: "Synthetic Agent", role: "agent" },
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: boundary.user }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
import { trpc } from "@/lib/trpc";
import AgentDashboard from "@/pages/agent/AgentDashboard";
import AcademyActions from "@/pages/academy/AcademyActions";

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let client: ReturnType<typeof trpc.createClient>;
let calls: { path: string; type: string; input: unknown }[];
let records: Record<string, any>;
async function flush() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); }); }
async function mount(page: React.ReactNode) {
  await act(async () => root.render(<trpc.Provider client={client} queryClient={queryClient}><QueryClientProvider client={queryClient}>{page}</QueryClientProvider></trpc.Provider>));
  await flush();
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T15:00:00.000Z"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", boundary.network);
  boundary.network.mockClear();
  window.history.replaceState(null, "", "/dashboard");
  calls = [];
  records = {
    "bookings.myBookings": [], "notifications.myNotifications": [],
    "reimbursements.myBookingsWithMissingDocs": [], "flightRequests.myRequests": [],
    "commissionClaims.myTopUpRequests": [], "community.unconfirmedUpdates": [],
    "community.dashboardPosts": [], "notes.myUnansweredThreads": [],
    "agentDevelopment.actions.mine": [], "crm.agentCrm.getMyProfile": { orbitEnabled: true },
    "reimbursements.agentOutstandingSummary": { flightRequests: [], amendments: [], reimbursements: [], refunds: [], cancellations: [] },
    "calendar.listAgentEvents": [], "competitions.myTicketSummary": [],
  };
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } });
  client = trpc.createClient({ links: [() => ({ op }) => observable(observer => {
    calls.push({ path: op.path, type: op.type, input: op.input });
    if (!(op.path in records)) throw new Error(`Unexpected transport path: ${op.path}`);
    queueMicrotask(() => { observer.next({ result: { data: records[op.path] } }); observer.complete(); });
    return () => {};
  })] });
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear(); container.remove();
  expect(boundary.network).not.toHaveBeenCalled();
  vi.unstubAllGlobals(); vi.useRealTimers();
});

describe("Campaign promotion on real Portal pages", () => {
  it("places the launch banner directly after the homepage hero and before existing attention cards", async () => {
    await mount(<AgentDashboard />);
    const banner = container.querySelector<HTMLElement>('[aria-label="Academy campaign launch"]')!;
    expect(banner).not.toBeNull();
    expect(banner.previousElementSibling?.textContent).toContain("Welcome back, Synthetic");
    expect(banner.nextElementSibling?.textContent).toContain("Your attention");
    expect(container.querySelectorAll('[data-testid="campaign-promotion"]')).toHaveLength(1);
    expect(container.textContent).toContain("Open Orbit");
    expect(container.querySelector('a[href="/my-calls?book=1"]')).not.toBeNull();
    expect(container.querySelector('a[href="/my-bookings"]')).not.toBeNull();
    expect(calls.filter(call => call.path === "bookings.myBookings")).toHaveLength(1);
    expect(calls.some(call => call.path.startsWith("academyCampaigns."))).toBe(false);
    expect(calls.filter(call => call.type === "mutation")).toEqual([]);
    const link = banner.querySelector<HTMLAnchorElement>('a[href="/academy/campaigns"]')!;
    expect(link.textContent).toContain("Explore campaigns");
    const count = calls.length;
    await act(async () => link.click()); await flush();
    expect(window.location.pathname).toBe("/academy/campaigns");
    expect(calls).toHaveLength(count);
  });

  it.each(["2026-12-18T14:44:59.999Z", "2026-12-25T14:45:00.000Z", "2027-01-05T09:00:00.000Z"])("keeps the original homepage without a campaign launch banner outside its window at %s", async now => {
    vi.setSystemTime(new Date(now));
    await mount(<AgentDashboard />);
    expect(container.querySelector('[data-testid="campaign-promotion"]')).toBeNull();
    expect(container.textContent).toContain("Your attention");
    expect(container.querySelector('a[href="/my-calls?book=1"]')).not.toBeNull();
    expect(calls.filter(call => call.type === "mutation")).toEqual([]);
  });

  it.each(["2026-12-18T15:00:00.000Z", "2027-01-05T09:00:00.000Z"])("keeps the prominent Academy Actions callout and original completion action at %s", async now => {
    vi.setSystemTime(new Date(now));
    records["agentDevelopment.actions.mine"] = [{
      assignment: { id: 72001, status: "assigned" },
      plan: { title: "Synthetic original action", instructions: "Fictional evidence task", dueAt: null }, isOverdue: false,
    }];
    await mount(<AcademyActions />);
    const banner = container.querySelector<HTMLElement>('[aria-label="Explore Academy campaigns"]')!;
    expect(banner.previousElementSibling?.textContent).toContain("Put your learning into practice.");
    expect(banner.nextElementSibling?.textContent).toContain("Current actions");
    expect(banner.textContent).toContain("Turn your goals into action");
    expect(container.textContent).toContain("Synthetic original action");
    expect(Array.from(container.querySelectorAll("button")).some(button => button.textContent === "Complete action")).toBe(true);
    expect(calls.map(call => call.path)).toEqual(["agentDevelopment.actions.mine"]);
    const link = banner.querySelector<HTMLAnchorElement>('a[href="/academy/campaigns"]')!;
    expect(link.textContent).toContain("View campaigns & opt in");
    await act(async () => link.click()); await flush();
    expect(window.location.pathname).toBe("/academy/campaigns");
    expect(calls.filter(call => call.type === "mutation")).toEqual([]);
  });
});
