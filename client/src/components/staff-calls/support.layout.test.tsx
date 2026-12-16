// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STAFF_CALL_REASONS } from "@shared/staff-calls";

const state = vi.hoisted(() => ({
  user: {} as any,
  data: {} as Record<string, any>,
  reads: [] as { path: string; input: any }[],
  writes: [] as { path: string; input: any }[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: state.user, loading: false }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/trpc", () => {
  const node = (parts: string[] = []): any => new Proxy(() => undefined, {
    get: (_, property: string) => {
      const path = parts.join(".");
      if (property === "useUtils") return () => ({ client: node() });
      if (property === "query") return async (input: any) => {
        state.reads.push({ path, input });
        if (path === "staffCalls.outcomes") return { ...state.data[path], selection: input };
        if (path === "staffHolidays.teamAvailability") return { actorId: state.user.id, ...input, checkedAt: new Date(), truncated: false, items: [], legacyItems: [] };
        return state.data[path];
      };
      if (property === "useQuery") return (input: any, options: any = {}) => {
        if (options.enabled !== false) state.reads.push({ path, input });
        return { data: state.data[path], isLoading: false, isFetching: false, isError: false, error: null, refetch: vi.fn(async () => ({ data: state.data[path] })) };
      };
      if (property === "useMutation") return (options: any = {}) => ({
        isPending: false, error: null, reset: vi.fn(),
        mutate: (input: any) => { state.writes.push({ path, input }); options.onSuccess?.({}, input); },
        mutateAsync: async (input: any) => { state.writes.push({ path, input }); return { version: (input.expectedVersion ?? 0) + 1, notificationStatus: "sent" }; },
      });
      return node([...parts, property]);
    },
  });
  return { trpc: node() };
});

import StaffCalls from "@/pages/staff/StaffCalls";
import AgentCalls from "@/pages/agent/AgentCalls";
import AdminTasks from "@/pages/admin/AdminTasks";
import AdminCalendar from "@/pages/admin/AdminCalendar";
import StaffHolidays from "@/pages/staff/StaffHolidays";
import StaffCallReports from "@/pages/admin/StaffCallReports";
import CallDetail from "./CallDetail";
import BookCall from "./BookCall";
import SelfBookCall from "./SelfBookCall";

let root: Root;
let container: HTMLDivElement;
const context = { actorId: 9, canManage: true, canViewTeam: true, reasons: [...STAFF_CALL_REASONS], provider: { connected: true, message: "Synthetic context only" } };
const call = { id: 41, hostUserId: 9, hostName: "Synthetic Host", reasonKey: "onboarding", reasonExplanation: "Plan the next steps", format: "one_to_one", appointmentType: "support", startAt: new Date("2026-01-01T10:00:00Z"), endAt: new Date("2026-01-01T10:15:00Z"), status: "booked", version: 1, participantCount: 1, meetingUrl: "https://example.test/meeting" };
const participant = { id: 101, agentId: 3, name: "Synthetic Agent", status: "active", attendance: "awaiting", outcome: null, privateNotes: null, sharedSummary: null, sharedAt: null, version: 1 };
const request = { id: 61, requesterId: 3, requesterName: "Synthetic Staff", startDate: "2026-12-20", endDate: "2026-12-22", note: "Private request", status: "pending", version: 4, createdAt: new Date("2026-12-01"), notificationStatus: "sent" };
async function settle(action: () => void = () => {}) { await act(async () => { action(); await new Promise(resolve => setTimeout(resolve, 0)); }); }
async function render(element: React.ReactNode) { await settle(() => root.render(element)); await settle(); }
function button(text: string) { const item = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(item => item.textContent?.trim() === text); expect(item, text).toBeTruthy(); return item!; }
async function click(text: string) { await settle(() => button(text).click()); await settle(); }
function labelled(name: string) { const item = container.querySelector<HTMLElement>(`[aria-label="${name}"]`); expect(item, name).toBeTruthy(); return item!; }
function before(a: Element, b: Element) { expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); }

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected real network"); }));
  window.history.replaceState(null, "", "/admin/staff-calls");
  localStorage.clear(); sessionStorage.clear();
  state.user = { id: 9, role: "admin", isActive: true, mustChangePassword: false, portalStatus: "active", readOnly: false };
  state.reads = []; state.writes = [];
  state.data = {
    "staffCalls.context": context,
    "staffCalls.hosts": [{ id: 9, name: "Synthetic Host" }],
    "staffCalls.diary": { items: [call], nextCursor: null },
    "staffCalls.get": { call, participants: [participant], history: [], followUps: [] },
    "staffCalls.availability": { connected: true, slots: [] },
    "staffCalls.agents": { items: [], nextCursor: null },
    "staffCalls.selfBookingHosts": [{ id: 9, name: "Synthetic Host" }],
    "staffCalls.mine": { actorId: 9, items: [call], nextCursor: null },
    "staffCalls.participantBriefing": { actorId: 9, callId: 41, participantId: 101, agentId: 3, access: "admin", agent: { name: "Synthetic Agent", lastSignedIn: null }, membership: null, previousCalls: [{ id: 21, reasonKey: "onboarding", startAt: call.startAt, status: "booked", attendance: "attended", outcome: "completed", hostName: "Earlier Host" }], bookings: { total: 0, recent: [] }, communications: { engagement: [], emails: [] }, academy: { lastCompletedLesson: null, enrollments: [], actions: [] } },
    "staffHolidays.context": { actorId: 9, canRequest: true, canApprove: true, approverName: "Max Kelly" },
    "staffHolidays.calendar": { actorId: 9, items: [], truncated: false },
    "staffHolidays.list": { actorId: 9, items: [request], nextCursor: null },
    "tasks.list": [{ id: 1, title: "First task", description: "Existing work", status: "open", priority: "high", assigneeId: 9, assigneeName: "Admin Nine", createdAt: new Date("2026-12-01"), linkedType: "none" }],
    "tasks.getComments": [], "users.listAdmins": [{ id: 9, name: "Admin Nine" }], "calendar.list": [],
    "staffCalls.outcomes": { actorId: 9, asOf: new Date(), timezone: "Europe/London", staffChoices: [{ id: 9, name: "Synthetic Host" }], counts: { participants: 0, completed: 0, followUpRequired: 0, missingReports: 0, noShows: 0 }, total: 0, items: [], nextPage: null },
  };
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); expect(fetch).not.toHaveBeenCalled(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("support layout correction: real business workspace composition", () => {
  it("keeps the diary working queue beside host/leave context without duplicating booking controls", async () => {
    await render(<StaffCalls />);
    const rail = labelled("Diary context");
    expect(rail.querySelector('[aria-label="Approved leave for selected diary"]')).toBeTruthy();
    expect(rail.querySelector('input[type="checkbox"]')).toBeTruthy();
    before(labelled("Diary controls"), rail);
    expect(button("Book a call").closest("header")).toBeTruthy();
    expect(container.querySelectorAll('input[type="date"]')).toHaveLength(1);
    expect(state.writes).toEqual([]);
  });
  it("puts the personal appointment queue beside its booking/date planning panel", async () => {
    state.user.role = "agent";
    await render(<AgentCalls />);
    const queue = labelled("Your existing appointments"), rail = labelled("Appointment planning");
    before(queue, rail);
    expect(button("Book a call").closest("aside")).toBe(rail);
    expect(rail.querySelector('input[type="date"]')).toBeTruthy();
    expect(queue.textContent).toContain("Open call #41");
    expect(state.writes).toEqual([]);
  });
  it("makes tasks the working queue and retains live priority controls in the overview rail", async () => {
    await render(<AdminTasks />);
    const queue = labelled("Task queue"), rail = labelled("Queue overview");
    before(queue, rail);
    expect(queue.textContent).toContain("First task");
    expect(rail.textContent).toContain("Needs your acknowledgement");
    await click("Acknowledge & start");
    expect(state.writes).toEqual([{ path: "tasks.update", input: { id: 1, status: "in_progress" } }]);
    expect(button("New task").closest("header")).toBeTruthy();
  });
  it("keeps calendar modes in the planner and protection/legend context alongside", async () => {
    await render(<AdminCalendar />);
    const planner = labelled("Calendar planner"), rail = labelled("Team calendar context");
    before(planner, rail);
    expect(planner.querySelector('[aria-label="Scrollable team calendar"]')).toBeTruthy();
    expect(rail.textContent).toContain("Calendar key");
    await click("week");
    expect(planner.querySelector('[aria-label="Scrollable team calendar"]')).toBeTruthy();
    expect(button("New event")).toBeTruthy();
    expect(container.querySelector('a[href="/admin/staff-holidays?request=1#request-leave"]')).toBeTruthy();
    expect(state.writes).toEqual([]);
  });
  it("keeps approval and who-is-off within one request and protects approved cancellation", async () => {
    await render(<StaffHolidays />);
    const row = labelled("Holiday request #61");
    expect(row.querySelector('[aria-label="Who’s off"]')).toBeTruthy();
    expect(button("Approve").closest("article")).toBe(row);
    before(labelled("Leave and calendar protection"), row);
    expect(container.querySelectorAll("form")).toHaveLength(1);
    await click("Approve");
    expect(state.writes).toEqual([{ path: "staffHolidays.decide", input: { id: 61, expectedVersion: 4, decision: "approved" } }]);
  });
  it("keeps the call identity/purpose above outcomes and selected-agent recent context", async () => {
    await render(<CallDetail callId={41} context={context as any} close={vi.fn()} refresh={vi.fn()} />);
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(container.querySelector("h1")?.textContent).toBe("Synthetic Agent");
    const rail = labelled("Selected agent context");
    expect(rail.querySelector('[aria-label="Previous calls"]')).toBeTruthy();
    before(rail.querySelector('[aria-label="Previous calls"]')!, rail.querySelector('[aria-label="Academy learning"]')!);
    const notes = Array.from(container.querySelectorAll("textarea")).find(item => item.required)!;
    expect(notes.closest("aside")).toBeNull();
    expect(button("Save private call record").disabled).toBe(true);
    expect(container.querySelector('a[href="https://example.test/meeting"]')).toBeTruthy();
    expect(state.reads.filter(item => item.path === "staffCalls.participantBriefing")).toHaveLength(1);
    expect(state.writes).toEqual([]);
  });
  it.each(["staff", "self"])("orders people and purpose before verified time in %s booking", async kind => {
    const hosts = state.data["staffCalls.hosts"];
    await render(kind === "staff" ? <BookCall context={context as any} hosts={hosts} onBooked={vi.fn()} close={vi.fn()} /> : <SelfBookCall actorId={9} hosts={hosts} hostRevision={1} close={vi.fn()} onBooked={vi.fn()} />);
    const people = labelled(kind === "staff" ? "1. People & call type" : "1. Choose your call");
    const purpose = labelled(kind === "staff" ? "2. What’s the call about?" : "2. Help your host prepare");
    const time = labelled(kind === "staff" ? "3. Find an available time" : "3. Find a time");
    before(people, purpose); before(purpose, time);
    expect(container.querySelectorAll("form")).toHaveLength(1);
    expect(button(kind === "staff" ? "Review booking" : "Review my booking").disabled).toBe(true);
    expect(container.textContent).toContain("15 minutes");
    expect(container.textContent).toContain("30 minutes");
    expect(state.writes).toEqual([]);
  });
  it("leads outcome review with verified totals and queue, keeping selection/guidance in a rail", async () => {
    await render(<StaffCallReports />);
    const totals = labelled("Whole-selection totals"), queue = labelled("Outcome review queue"), rail = labelled("Report selection and guidance");
    expect(queue.contains(totals)).toBe(true); before(queue, rail);
    expect(rail.querySelector('[aria-label="Report filters"]')).toBeTruthy();
    expect(rail.textContent).toContain("How to read this report");
    await click("Missing reports");
    expect(state.reads.filter(item => item.path === "staffCalls.outcomes").at(-1)?.input.focus).toBe("missing");
    expect(state.writes).toEqual([]);
  });
});
