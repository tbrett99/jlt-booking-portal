// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { observable } from "@trpc/server/observable";
import { TRPCClientError } from "@trpc/client";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

const boundary = vi.hoisted(() => ({
  user: { id: 91001, name: "Rowan Fictional", role: "agent" } as any,
  network: vi.fn(() => { throw new Error("Network is forbidden in Agent homepage tests"); }),
  toastError: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: boundary.user }) }));
vi.mock("sonner", () => ({ toast: { error: boundary.toastError } }));

import { trpc } from "@/lib/trpc";
import AgentDashboard from "./AgentDashboard";

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let client: ReturnType<typeof trpc.createClient>;
let records: Record<string, any>;
let calls: { path: string; input: any; type: string }[];
let failures: Set<string>;
let pending: Set<string>;
let openWindow: MockInstance<typeof window.open>;
const NOW = "2026-12-16T09:00:00.000Z";

function event(id: number, title: string, overrides: Record<string, any> = {}) {
  return {
    id, title, description: "Fictional calendar session for component testing only.", type: "event",
    startDate: new Date("2026-12-18T14:30:00.000Z"), endDate: new Date("2026-12-18T15:30:00.000Z"),
    allDay: false, createdById: 92001, createdAt: new Date("2026-12-01T10:00:00.000Z"),
    recurrenceRule: "none", recurrenceEndDate: null, agentFacing: true, eventUrl: null,
    eventCategory: "training", duration: 60, registrationEnabled: true,
    registrationCount: 2, isRegistered: false, ...overrides,
  };
}
function post(id: number, title: string, category = "News & Announcements") {
  return { id, title, category, createdAt: new Date("2026-12-10T10:00:00.000Z") };
}
function defaults(): Record<string, any> {
  return {
    "bookings.myBookings": [], "notifications.myNotifications": [],
    "reimbursements.myBookingsWithMissingDocs": [], "flightRequests.myRequests": [],
    "commissionClaims.myTopUpRequests": [], "community.unconfirmedUpdates": [],
    "community.dashboardPosts": [post(81001, "Fictional supplier partnership news with a longer headline for wrapping"), post(81002, "Community-only webinar announcement", "Training & Webinars"), post(81003, "Fictional agent achievement", "Agent Win")],
    "notes.myUnansweredThreads": [], "agentDevelopment.actions.mine": [],
    "crm.agentCrm.getMyProfile": { orbitEnabled: false },
    "reimbursements.agentOutstandingSummary": { flightRequests: [], amendments: [], reimbursements: [], refunds: [], cancellations: [] },
    "calendar.listAgentEvents": [event(82001, "Fictional itinerary workshop with a long descriptive calendar title")],
    "competitions.myTicketSummary": [{ competition: { id: 83001, title: "Fictional winter prize draw", prizeDescription: "Fictional training voucher", endDate: new Date("2026-12-31T23:59:59.999Z") }, tickets: 3 }],
    "sso.generateToken": { ssoUrl: "https://orbit.example.test/fictional" }, "community.confirm": { success: true },
  };
}
async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); });
}
async function mount() {
  await act(async () => root.render(
    <trpc.Provider client={client} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}><AgentDashboard /></QueryClientProvider>
    </trpc.Provider>
  ));
  await flush();
}
async function refreshEvents() {
  await act(async () => {
    await queryClient.invalidateQueries({ predicate: query => JSON.stringify(query.queryKey).includes("listAgentEvents") });
  });
  await flush();
}
function secondary() {
  const section = container.querySelector<HTMLElement>('section[aria-labelledby="agent-more-jlt-title"]');
  expect(section).not.toBeNull();
  return section!;
}
function upcoming() {
  const card = Array.from(secondary().querySelectorAll<HTMLElement>('[data-slot="card"]'))
    .find(node => node.querySelector('[data-slot="card-title"]')?.textContent?.trim() === "Coming up");
  expect(card).toBeDefined();
  return card!;
}
function button(text: string) {
  const node = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(node => node.textContent?.trim() === text);
  expect(node, text).toBeDefined();
  return node!;
}
async function click(node: HTMLElement) { await act(async () => node.click()); await flush(); }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", boundary.network);
  vi.stubGlobal("XMLHttpRequest", class { constructor() { boundary.network(); } });
  vi.stubGlobal("WebSocket", class { constructor() { boundary.network(); } });
  boundary.user = { id: 91001, name: "Rowan Fictional", role: "agent" };
  boundary.network.mockClear();
  boundary.toastError.mockClear();
  window.history.replaceState(null, "", "/dashboard");
  records = defaults(); calls = []; failures = new Set(); pending = new Set();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } });
  client = trpc.createClient({ links: [() => ({ op }) => observable(observer => {
    calls.push({ path: op.path, input: op.input, type: op.type });
    if (!(op.path in records)) throw new Error(`Unexpected transport path: ${op.path}`);
    if (pending.has(op.path)) return () => {};
    queueMicrotask(() => {
      if (failures.has(op.path)) observer.error(new TRPCClientError("Synthetic transport failure"));
      else { observer.next({ result: { data: records[op.path] } }); observer.complete(); }
    });
    return () => {};
  })] });
  openWindow = vi.spyOn(window, "open").mockImplementation(() => null);
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); queryClient.clear(); container.remove();
  expect(boundary.network).not.toHaveBeenCalled();
  openWindow.mockRestore(); vi.unstubAllGlobals(); vi.useRealTimers();
});

// AgentDashboard, CompetitionsWidget, UI primitives, Wouter, query hooks and
// providers are real. Only the authenticated actor and transport/effects are isolated.
describe("Agent homepage annotation regressions", () => {
  it("shows news, actual calendar titles/dates and competitions without native disclosure controls", async () => {
    await mount();
    expect(container.querySelector("details, summary")).toBeNull();
    expect(secondary().querySelector("h2")?.textContent).toBe("More from JLT — news, events and competitions");
    expect(secondary().textContent).toContain(records["community.dashboardPosts"][0].title);
    expect(secondary().querySelector('a[href="/community?postId=81002"]')).not.toBeNull();
    expect(secondary().textContent).toContain("Fictional winter prize draw");
    expect(secondary().textContent).toContain("3 tickets");
    expect(secondary().querySelector('a[href="/competitions"]')).not.toBeNull();
    expect(upcoming().textContent).toContain(records["calendar.listAgentEvents"][0].title);
    expect(upcoming().textContent).toContain("18 December 2026 at 14:30 GMT");
    expect(upcoming().querySelector("time")?.getAttribute("datetime")).toBe("2026-12-18T14:30:00.000Z");
    expect(upcoming().textContent).not.toContain("Community-only webinar announcement");
    expect(upcoming().querySelector('a[href^="/community"]')).toBeNull();
    const calendarCall = calls.find(call => call.path === "calendar.listAgentEvents")!;
    expect(calendarCall.type).toBe("query");
    expect(calendarCall.input).toEqual({ from: new Date("2026-12-16T00:00:00.000Z"), to: new Date("2027-02-14T23:59:59.999Z") });
    expect(calls.filter(call => call.type === "mutation")).toEqual([]);
  });

  it("exposes scoped padding hooks without zero-padding headings or duplicate inset news rows", async () => {
    await mount();
    expect(container.firstElementChild?.classList.contains("portal-agent-home")).toBe(true);
    expect(secondary().classList.contains("portal-agent-home-secondary")).toBe(true);
    expect(secondary().querySelector(".portal-agent-home-secondary-header.portal-v2-section-head")).not.toBeNull();
    expect(secondary().querySelectorAll(".portal-agent-home-secondary-card")).toHaveLength(3);
    for (const header of Array.from(secondary().querySelectorAll('[data-slot="card-header"]'))) {
      expect(header.className).not.toMatch(/\bp-0\b|\bpx-0\b|\bpy-0\b/);
    }
    expect(secondary().querySelectorAll(".portal-agent-home-card-header")).toHaveLength(2);
    expect(secondary().querySelectorAll(".portal-agent-home-card-body")).toHaveLength(2);
    expect(secondary().querySelector(".portal-agent-home-news-body")?.className).not.toMatch(/\bp-0\b/);
    expect(secondary().querySelector('a[href="/community?postId=81001"] > div')?.className).not.toMatch(/\bp-5\b|\bpx-5\b/);
  });

  it("honours visibility, valid dates, elapsed events, recurrence, ordering and the three-occurrence bound", async () => {
    records["calendar.listAgentEvents"] = [
      event(1, "Private staff-only event", { agentFacing: false }),
      event(2, "Staff rota", { type: "rota" }),
      event(3, "Elapsed event", { startDate: new Date("2026-12-15T10:00:00Z"), endDate: new Date("2026-12-15T11:00:00Z") }),
      event(4, "Malformed event", { startDate: "not-a-date" }),
      event(5, "Outside preview window", { startDate: new Date("2027-03-01T10:00:00Z"), endDate: new Date("2027-03-01T11:00:00Z") }),
      event(6, "Weekly calendar session", { startDate: new Date("2026-12-09T12:00:00Z"), endDate: new Date("2026-12-09T13:00:00Z"), recurrenceRule: "weekly", recurrenceEndDate: new Date("2026-12-31T23:59:59Z") }),
      event(7, "Tomorrow all-day event", { allDay: true, startDate: new Date("2026-12-17T00:00:00Z"), endDate: new Date("2026-12-17T23:59:59Z") }),
      event(8, "Later workshop"),
      event(9, "Expired recurring event", { recurrenceRule: "weekly", recurrenceEndDate: new Date("2026-12-10T00:00:00Z") }),
    ];
    await mount();
    expect(Array.from(upcoming().querySelectorAll("time")).map(node => node.getAttribute("datetime"))).toEqual([
      "2026-12-16T12:00:00.000Z", "2026-12-17T00:00:00.000Z", "2026-12-18T14:30:00.000Z",
    ]);
    expect(upcoming().textContent).toContain("17 December 2026 · All day");
    for (const hidden of ["Private staff-only event", "Staff rota", "Elapsed event", "Malformed event", "Outside preview window", "Expired recurring event"]) expect(upcoming().textContent).not.toContain(hidden);
  });

  it("shows ongoing all-day events and labels timed events in London rather than the browser timezone", async () => {
    vi.setSystemTime(new Date("2026-07-01T09:00:00Z"));
    records["calendar.listAgentEvents"] = [
      event(10, "Fictional all-day summer event", { allDay: true, startDate: new Date("2026-06-30T23:00:00Z"), endDate: new Date("2026-07-01T22:59:59Z") }),
      event(11, "Fictional summer session", { startDate: new Date("2026-07-02T12:00:00Z"), endDate: new Date("2026-07-02T13:00:00Z") }),
    ];
    await mount();
    expect(upcoming().textContent).toContain("1 July 2026 · All day");
    expect(upcoming().textContent).toContain("2 July 2026 at 13:00 BST");
    expect(calls.find(call => call.path === "calendar.listAgentEvents")?.input.from.toISOString()).toBe("2026-06-30T23:00:00.000Z");
  });

  it("provides an honest loading state and never substitutes community posts for missing events", async () => {
    pending.add("calendar.listAgentEvents"); await mount();
    expect(upcoming().querySelector('[role="status"]')?.textContent).toContain("Loading upcoming events");
    expect(upcoming().querySelector("time")).toBeNull();
    expect(secondary().textContent).toContain("Community-only webinar announcement");
    expect(upcoming().textContent).not.toContain("Community-only webinar announcement");
  });

  it("shows a clear empty state with the unchanged Events calendar destination", async () => {
    records["calendar.listAgentEvents"] = []; await mount();
    expect(upcoming().textContent).toContain("No upcoming events in the next 60 days.");
    expect(upcoming().querySelector('a[href="/events"]')?.textContent).toContain("View Events calendar");
    expect(upcoming().querySelector("time")).toBeNull();
  });

  it("suppresses stale event data after an error and retries only the existing read query", async () => {
    await mount(); expect(upcoming().querySelector("time")).not.toBeNull();
    failures.add("calendar.listAgentEvents"); await refreshEvents();
    expect(upcoming().querySelector('[role="alert"]')?.textContent).toContain("We couldn't load upcoming events.");
    expect(upcoming().textContent).not.toContain("Fictional itinerary workshop");
    expect(upcoming().querySelector("time")).toBeNull();
    failures.delete("calendar.listAgentEvents");
    records["calendar.listAgentEvents"] = [event(12, "Refreshed fictional event")];
    await click(button("Retry events"));
    expect(upcoming().textContent).toContain("Refreshed fictional event");
    expect(calls.filter(call => call.type === "mutation")).toEqual([]);
  });

  it("does not reuse another actor's event cache and disables the query without an actor", async () => {
    await mount(); expect(upcoming().textContent).toContain("Fictional itinerary workshop");
    const initialHash = queryClient.getQueryCache().getAll().find(query => JSON.stringify(query.queryKey).includes("listAgentEvents"))!.queryHash;
    boundary.user = { id: 91002, name: "Morgan Fictional", role: "agent" };
    pending.add("calendar.listAgentEvents"); await mount();
    expect(upcoming().querySelector('[role="status"]')).not.toBeNull();
    expect(upcoming().textContent).not.toContain("Fictional itinerary workshop");
    const hashes = queryClient.getQueryCache().getAll().filter(query => JSON.stringify(query.queryKey).includes("listAgentEvents")).map(query => query.queryHash);
    expect(hashes).toContain(initialHash); expect(hashes).toHaveLength(2); expect(hashes[0]).not.toBe(hashes[1]);
    const readsBeforeLogout = calls.filter(call => call.path === "calendar.listAgentEvents").length;
    boundary.user = null; await mount();
    expect(upcoming().querySelector("time")).toBeNull();
    expect(calls.filter(call => call.path === "calendar.listAgentEvents")).toHaveLength(readsBeforeLogout);
  });

  it("rejects pre-mount cached event data until a fresh query succeeds", async () => {
    await mount();
    await act(async () => root.render(null));
    failures.add("calendar.listAgentEvents"); await mount();
    expect(upcoming().querySelector("time")).toBeNull();
    expect(upcoming().textContent).not.toContain("Fictional itinerary workshop");
    expect(upcoming().querySelector('[role="alert"]')).not.toBeNull();
  });

  it("preserves financial and operational counts, bounded action previews, support and Orbit eligibility", async () => {
    records["bookings.myBookings"] = [
      { id: 101, clientName: "Fictional Query Traveller", currentStage: "Query" },
      { id: 102, clientName: "Fictional PTS Traveller", currentStage: "Creating own PTS file", ptsRef: null, finalSupplierPaymentDate: null },
      { id: 103, clientName: "Fictional Claim Traveller", currentStage: "Commission Claimable" },
    ];
    records["reimbursements.myBookingsWithMissingDocs"] = [{ bookingId: 104, clientName: "Fictional Document Traveller", supplierName: "Fictional Supplier" }];
    records["flightRequests.myRequests"] = [{ bookingId: 105, clientName: "Fictional Flight Traveller", status: "query" }];
    records["commissionClaims.myTopUpRequests"] = [{ id: 106, bookingId: 106, topUpAmountPence: 2500, booking: { clientName: "Fictional Top-up Traveller" } }];
    records["agentDevelopment.actions.mine"] = [{ assignment: { id: 107, status: "assigned" }, plan: { title: "Fictional evidence action", dueAt: null } }];
    records["notes.myUnansweredThreads"] = [{ id: 108 }];
    records["notifications.myNotifications"] = [{ id: 109, isRead: false }];
    records["community.unconfirmedUpdates"] = [post(110, "Fictional important business update")];
    records["reimbursements.agentOutstandingSummary"] = { flightRequests: [{ id: 1 }, { id: 2 }], amendments: [{ id: 3 }], reimbursements: [{ id: 4 }], refunds: [{ id: 5 }], cancellations: [{ id: 6 }] };
    await mount();
    const actionCard = Array.from(container.querySelectorAll('a[href="/my-bookings"]')).find(node => node.textContent?.includes("Booking actions to review"));
    expect(actionCard?.textContent).toContain("5Booking actions to review");
    expect(container.querySelector('a[href="/my-requests"]')?.textContent).toBe("6 open");
    for (const type of ["flights", "amendments", "reimbursements", "refunds", "cancellations"]) expect(container.querySelector(`a[href="/my-requests?type=${type}"]`)).not.toBeNull();
    expect(container.querySelector('a[href="/commissions?tab=top-up"]')?.textContent?.trim()).toBe("Confirm a top-up (1)");
    expect(container.textContent).not.toContain("£25.00");
    for (const id of [101, 102, 104, 105]) expect(container.querySelector(`a[href="/bookings/${id}"]`)).not.toBeNull();
    expect(container.querySelectorAll('a[href^="/bookings/"]')).toHaveLength(4);
    expect(container.querySelector('a[href="/commissions?tab=top-up&booking=106"]')).toBeNull();
    expect(container.textContent).toContain("1Commission ready to claim");
    expect(container.textContent).toContain("1Academy action to complete");
    expect(container.textContent).toContain("1Message to reply to");
    expect(container.textContent).toContain("1Business update to read");
    expect(container.textContent).toContain("1 unread notification");
    expect(container.querySelector('a[href="/my-calls?book=1"]')?.textContent).toContain("Book a support call");
    expect(container.querySelector('a[href="/messages"]')).not.toBeNull();
    expect(Array.from(container.querySelectorAll("button")).some(node => node.textContent === "Open Orbit")).toBe(false);
    expect(calls.filter(call => call.type === "mutation")).toEqual([]);
  });

  it("retains authorized Orbit opening and business-update confirmation side effects only on explicit clicks", async () => {
    records["crm.agentCrm.getMyProfile"] = { orbitEnabled: true };
    records["community.unconfirmedUpdates"] = [post(111, "Fictional policy update")];
    await mount();
    expect(calls.filter(call => call.type === "mutation")).toEqual([]);
    await click(button("Open Orbit"));
    expect(openWindow).toHaveBeenCalledWith("https://orbit.example.test/fictional", "_blank", "noopener,noreferrer");
    await click(button("Confirm"));
    expect(calls.filter(call => call.type === "mutation")).toEqual([
      { path: "sso.generateToken", input: undefined, type: "mutation" },
      { path: "community.confirm", input: { postId: 111 }, type: "mutation" },
    ]);
    expect(boundary.toastError).not.toHaveBeenCalled();
  });
});
