// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  user: {
    id: 9,
    role: "admin",
    isActive: true,
    mustChangePassword: false,
    portalStatus: "active",
  } as any,
  data: {} as Record<string, any>,
  errors: {} as Record<string, any>,
  fetching: {} as Record<string, boolean>,
  hooks: [] as { path: string; input: any; enabled: boolean }[],
  mutations: [] as { path: string; input: any }[],
  reject: {} as Record<string, string>,
  reads: {} as Record<string, ((input: any) => Promise<any>) | undefined>,
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: mock.user, loading: false }),
}));
vi.mock("@/lib/trpc", async () => {
  const react = await import("react");
  const proxy = (parts: string[] = []): any =>
    new Proxy(() => undefined, {
      get: (_target, property: string) => {
        if (property === "useUtils") return () => ({ client: proxy() });
        if (property === "query")
          return async (input: unknown) => {
            const path = parts.join(".");
            mock.hooks.push({ path, input, enabled: true });
            if (mock.reads[path]) return mock.reads[path]!(input);
            if (mock.errors[path]) throw new Error(mock.errors[path].message);
            if (path === "staffCalls.outcomes") return { ...mock.data[path], selection: input };
            return mock.data[path];
          };
        if (property === "useQuery")
          return (input: unknown, options: any = {}) => {
            const path = parts.join(".");
            mock.hooks.push({
              path,
              input,
              enabled: options.enabled !== false,
            });
            return {
              data: mock.data[path],
              error: mock.errors[path] ?? null,
              isLoading: false,
              isFetching: !!mock.fetching[path],
              isFetchedAfterMount: true,
              refetch: vi.fn(async () => ({ data: mock.data[path] })),
            };
          };
        if (property === "useMutation")
          return () => {
            const path = parts.join(".");
            const [error, setError] = react.useState<any>(null);
            const [isPending, setPending] = react.useState(false);
            return {
              error,
              isPending,
              reset: () => setError(null),
              mutateAsync: async (input: any) => {
                mock.mutations.push({ path, input });
                setPending(true);
                try {
                  if (mock.reject[path]) throw new Error(mock.reject[path]);
                  if (
                    path.endsWith("saveNotes") ||
                    path.endsWith("shareRecap")
                  ) {
                    const result = {
                      participantId: input.participantId,
                      version: input.expectedVersion + 1,
                      sharedAt: new Date("2026-11-01T12:00:00Z"),
                    };
                    const record = mock.data[
                      "staffCalls.get"
                    ]?.participants.find(
                      (p: any) => p.id === input.participantId
                    );
                    if (record)
                      Object.assign(record, input, {
                        version: result.version,
                        ...(path.endsWith("shareRecap")
                          ? { sharedAt: result.sharedAt }
                          : {}),
                      });
                    return result;
                  }
                  if (path.endsWith("draftFollowUp"))
                    return { planId: 87, status: "draft" };
                  return {
                    requestId: input.requestId,
                    callId: 41,
                    state: "succeeded",
                    status: path.includes("cancel") ? "cancelled" : "booked",
                    message: "Provider confirmed",
                  };
                } catch (failure) {
                  setError(failure);
                  throw failure;
                } finally {
                  setPending(false);
                }
              },
            };
          };
        return proxy([...parts, property]);
      },
    });
  return { trpc: proxy() };
});
import StaffCalls from "@/pages/staff/StaffCalls";
import AgentCalls from "@/pages/agent/AgentCalls";
import StaffCallReports from "@/pages/admin/StaffCallReports";
import BookCall from "./BookCall";
import CallDetail from "./CallDetail";
import CallScheduling from "./CallScheduling";
import { safeMeetingUrl } from "./CallUI";
import { STAFF_CALL_REASONS } from "@shared/staff-calls";
import { staffCallOutcomesInput } from "@shared/staff-call-outcomes";
import { createStaffWorkPeriod } from "@shared/staff-workload-periods";

const newBookingProfiles = [
  ["support", 15, "Support quick questions 1:1 · 15 minutes"],
  ["accountability", 15, "Accountability & motivational support · 15 minutes"],
  ["orbit_support", 30, "Orbit support & enquiry/booking help · 30 minutes"],
] as const;
const existingProfiles = [
  ...newBookingProfiles,
  ["development", 30, "Development / coaching · 30 minutes"],
] as const;
const profileMinutes = {
  support: 15,
  accountability: 15,
  orbit_support: 30,
  development: 30,
} as const;

const hosts = [
  { id: 9, name: "Host Nine" },
  { id: 10, name: "Other Host" },
];
const agents = [
  { id: 3, name: "Exact Agent" },
  { id: 4, name: "Second Agent" },
];
const context = {
  actorId: 9,
  canManage: true,
  canViewTeam: true,
  reasons: [...STAFF_CALL_REASONS],
  provider: { connected: true, message: "Host verification required per slot" },
};
const slot = {
  startAt: new Date("2026-12-01T10:00:00Z"),
  endAt: new Date("2026-12-01T10:15:00Z"),
  capacity: 5,
};
const call = {
  id: 41,
  hostUserId: 9,
  hostName: "Host Nine",
  reasonKey: "business_review",
  reasonExplanation: null,
  format: "group",
  startAt: new Date("2026-01-01T10:00:00Z"),
  endAt: new Date("2026-01-01T10:30:00Z"),
  status: "booked",
  version: 7,
  participantCount: 2,
  meetingUrl: "https://meet.example.test/session",
} as any;
const participant = {
  id: 101,
  agentId: 3,
  name: "Exact Agent",
  attendance: "awaiting",
  outcome: null,
  privateNotes: null,
  sharedSummary: null,
  sharedAt: null,
  version: 2,
  status: "active",
};
let container: HTMLDivElement;
let root: Root;
async function render(element: React.ReactNode) {
  await act(async () => {
    root.render(element);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}
async function click(text: string) {
  const button = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find(item => item.textContent?.trim() === text);
  expect(button, text).toBeTruthy();
  await act(async () => {
    button!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}
function button(text: string) {
  const result = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find(item => item.textContent?.trim() === text);
  expect(result, text).toBeTruthy();
  return result!;
}
function field(label: string) {
  const result = [...container.querySelectorAll("label")]
    .find(item => item.querySelector("span")?.textContent === label)
    ?.querySelector<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >("input,select,textarea");
  expect(result, label).toBeTruthy();
  return result!;
}
async function change(
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string
) {
  const prototype =
    element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      element,
      value
    );
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
    if (!(element instanceof HTMLSelectElement))
      element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function checkAgent(id: number) {
  const label = [...container.querySelectorAll("label")].find(item =>
    item.textContent?.trim().endsWith(`· #${id}`)
  );
  expect(label).toBeTruthy();
  await act(async () => {
    label!.querySelector<HTMLInputElement>("input")!.click();
  });
}
async function pickSlot() {
  const item = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find(item => item.closest('[aria-label="Available appointment times"]'));
  expect(item).toBeTruthy();
  await act(async () => item!.click());
}
function expectCallTypeCards() {
  const choices = [
    ...container.querySelectorAll<HTMLInputElement>(
      'fieldset[aria-label="Call type"] input[type="radio"]'
    ),
  ];
  expect(choices).toHaveLength(3);
  expect(choices.find(choice => choice.checked)?.value).toBe("support");
  expect(
    choices.map(choice => [choice.value, choice.getAttribute("aria-label")])
  ).toEqual(newBookingProfiles.map(([key, , label]) => [key, label]));
}
async function chooseType(value: string) {
  const choice = container.querySelector<HTMLInputElement>(
    `fieldset[aria-label="Call type"] input[value="${value}"]`
  );
  expect(choice, value).toBeTruthy();
  await act(async () => {
    choice!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}
async function finishStaffBooking() {
  const before = mock.mutations.length;
  await click("Review booking");
  expect(mock.mutations).toHaveLength(before);
  await click("Confirm booking");
}
function bookElement(value = context, initialAgentId?: number) {
  return React.createElement(BookCall, {
    context: value as any,
    hosts,
    initialAgentId,
    close: vi.fn(),
    onBooked: vi.fn(),
  });
}
function enabledPaths() {
  return mock.hooks.filter(item => item.enabled).map(item => item.path);
}
beforeEach(() => {
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mock.user = {
    id: 9,
    role: "admin",
    isActive: true,
    mustChangePassword: false,
    portalStatus: "active",
  };
  mock.data = {
    "staffCalls.context": context,
    "staffCalls.hosts": hosts,
    "staffCalls.agents": { items: agents, nextCursor: null },
    "staffCalls.availability": {
      connected: true,
      message: "Verified",
      slots: [slot],
    },
    "staffCalls.diary": { items: [call], nextCursor: null },
    "staffCalls.mine": { items: [call], nextCursor: null },
    "staffCalls.get": {
      call: { ...call },
      participants: [
        { ...participant },
        { ...participant, id: 102, agentId: 4, name: "Second Agent" },
      ],
      history: [],
      followUps: [],
    },
  };
  mock.errors = {};
  mock.fetching = {};
  mock.hooks = [];
  mock.mutations = [];
  mock.reject = {};
  mock.reads = {};
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected real network request");
    })
  );
  window.history.replaceState(null, "", "/admin/staff-calls");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("real DOM provider booking guards", () => {
  it("disables disconnected booking and never fabricates slots", async () => {
    mock.data["staffCalls.availability"] = {
      connected: false,
      message: "No connected calendar",
      slots: [],
    };
    await render(
      bookElement({
        ...context,
        canViewTeam: false,
        provider: { connected: false, message: "Provider unconnected" },
      })
    );
    await change(field("Call host"), "9");
    await change(field("Required call reason"), "business_review");
    await checkAgent(3);
    expect(button("Review booking").disabled).toBe(true);
    expect(container.textContent).toContain(
      "empty diary does not verify availability"
    );
    expect(container.querySelector('input[type="datetime-local"]')).toBeNull();
    expect(enabledPaths()).not.toContain("staffCalls.availability");
    expect(mock.mutations).toEqual([]);
  });
  it("requires dropdown reason and an explicit Other explanation", async () => {
    await render(bookElement());
    await change(field("Call host"), "9");
    await checkAgent(3);
    await pickSlot();
    expect(button("Review booking").disabled).toBe(true);
    await change(field("Required call reason"), "other");
    expect(button("Review booking").disabled).toBe(true);
    await change(
      field("What would you like help with?"),
      "Discuss support needs"
    );
    expect(button("Review booking").disabled).toBe(false);
    await finishStaffBooking();
    expect(mock.mutations[0]).toMatchObject({
      path: "staffCalls.book",
      input: {
        hostUserId: 9,
        agentIds: [3],
        format: "one_to_one",
        reasonKey: "other",
        reasonExplanation: "Discuss support needs",
        startAt: slot.startAt,
        endAt: slot.endAt,
      },
    });
    expect(mock.mutations[0].input.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });
  it("does not turn typed search into an attendee and hydrates CRM IDs only from real records", async () => {
    await render(bookElement(context, 3));
    expect(container.textContent).toContain("Remove Exact Agent · #3");
    await change(field("Search exact Portal agents"), "made-up@example.test");
    expect(mock.mutations).toEqual([]);
    expect(mock.hooks.at(-1)?.path).toBeTruthy();
  });
  it("does not attach an unavailable CRM-linked agent", async () => {
    await render(bookElement(context, 999));
    expect(container.textContent).toContain("linked agent is not available");
    expect(container.textContent).not.toContain("Remove Agent · #999");
  });
  it("requires deliberate group choice for multiple exact agent records", async () => {
    await render(bookElement());
    await change(field("Call host"), "9");
    await change(field("Required call reason"), "training_follow_up");
    await checkAgent(3);
    await checkAgent(4);
    expect(button("Review booking").disabled).toBe(true);
    expect(container.textContent).toContain("A 1:1 needs exactly one agent");
    await change(field("Call format"), "group");
    await pickSlot();
    await finishStaffBooking();
    expect(mock.mutations[0].input).toMatchObject({
      agentIds: [3, 4],
      format: "group",
    });
  });
  it("hides stale availability after a connection/query failure", async () => {
    await render(bookElement());
    await change(field("Call host"), "9");
    await change(field("Required call reason"), "business_review");
    await checkAgent(3);
    await pickSlot();
    mock.errors["staffCalls.availability"] = { message: "Provider down" };
    await click("Re-check availability");
    expect(button("Review booking").disabled).toBe(true);
    expect(container.textContent).toContain("No stored slots are offered");
  });
  it("preserves frozen payload and request ID across an uncertain response and remount", async () => {
    await render(bookElement());
    await change(field("Call host"), "9");
    await change(field("Required call reason"), "business_review");
    await checkAgent(3);
    await pickSlot();
    mock.reject["staffCalls.book"] = "Response lost after provider request";
    await finishStaffBooking();
    const first = mock.mutations[0].input;
    expect(container.textContent).toContain("Do not create another booking");
    expect(field("Call host").closest("fieldset")?.disabled).toBe(true);
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(bookElement());
    await click("Retry this booking request");
    expect(mock.mutations[1].input).toEqual(first);
    expect(localStorage.getItem("jlt-call-book:9")).toContain(first.requestId);
    await click("Check booking status");
    expect(mock.mutations.at(-1)).toEqual({
      path: "staffCalls.reconcile",
      input: { requestId: first.requestId },
    });
  });
});
describe("private records and separate sharing", () => {
  it("requires manual per-person attendance, outcome and private notes; ordinary save never shares", async () => {
    await render(
      React.createElement(CallDetail, {
        callId: 41,
        context: context as any,
        close: vi.fn(),
        refresh: vi.fn(),
      })
    );
    expect(button("Save private call record").disabled).toBe(true);
    await change(field("Attendance for agent #3"), "attended");
    await change(field("Outcome for agent #3"), "follow_up_required");
    await change(
      field("Required private internal notes for agent #3"),
      "Private assessment of needs"
    );
    await click("Save private call record");
    expect(mock.mutations).toEqual([
      {
        path: "staffCalls.saveNotes",
        input: {
          callId: 41,
          participantId: 101,
          expectedVersion: 2,
          attendance: "attended",
          outcome: "follow_up_required",
          privateNotes: "Private assessment of needs",
        },
      },
    ]);
    expect(field("Shared recap for agent #3").value).toBe("");
  });
  it("shares only separate recap after explicit per-agent confirmation", async () => {
    Object.assign(mock.data["staffCalls.get"].participants[0], {
      attendance: "attended",
      privateNotes: "Already saved private notes",
    });
    await render(
      React.createElement(CallDetail, {
        callId: 41,
        context: context as any,
        close: vi.fn(),
        refresh: vi.fn(),
      })
    );
    await change(field("Shared recap for agent #3"), "Agreed next steps");
    await click("Share recap explicitly");
    expect(mock.mutations).toEqual([]);
    await click("Confirm share with this agent");
    expect(mock.mutations).toEqual([
      {
        path: "staffCalls.shareRecap",
        input: {
          callId: 41,
          participantId: 101,
          expectedVersion: 2,
          sharedSummary: "Agreed next steps",
        },
      },
    ]);
    expect(mock.mutations[0].input).not.toHaveProperty("privateNotes");
  });
  it("retains failed notes and original version despite a query refresh", async () => {
    await render(
      React.createElement(CallDetail, {
        callId: 41,
        context: context as any,
        close: vi.fn(),
        refresh: vi.fn(),
      })
    );
    await change(field("Attendance for agent #3"), "no_show");
    await change(field("Outcome for agent #3"), "no_contact");
    await change(
      field("Required private internal notes for agent #3"),
      "No contact; retain my draft"
    );
    mock.reject["staffCalls.saveNotes"] = "Version conflict";
    await click("Save private call record");
    mock.data["staffCalls.get"].participants[0].version = 5;
    await render(
      React.createElement(CallDetail, {
        callId: 41,
        context: context as any,
        close: vi.fn(),
        refresh: vi.fn(),
      })
    );
    expect(field("Required private internal notes for agent #3").value).toBe(
      "No contact; retain my draft"
    );
    expect(container.textContent).toContain("server now has version 5");
    expect(mock.mutations[0].input.expectedVersion).toBe(2);
    expect(field("Attendance for agent #3").closest("fieldset")?.disabled).toBe(
      true
    );
  });
  it("creates an explicit linked Academy draft without publishing or course completion", async () => {
    Object.assign(mock.data["staffCalls.get"].participants[0], {
      attendance: "attended",
      privateNotes: "Already saved private notes",
    });
    await render(
      React.createElement(CallDetail, {
        callId: 41,
        context: context as any,
        close: vi.fn(),
        refresh: vi.fn(),
      })
    );
    await change(field("Action title for agent #3"), "Practice follow-up");
    await change(
      field("Action instructions for agent #3"),
      "Write a reflection"
    );
    await click("Create separate Academy Action draft");
    expect(mock.mutations[0]).toMatchObject({
      path: "staffCalls.draftFollowUp",
      input: {
        participantId: 101,
        callId: 41,
        expectedVersion: 2,
        title: "Practice follow-up",
        instructions: "Write a reflection",
        dueAt: null,
      },
    });
    expect(mock.mutations).toHaveLength(1);
    expect(container.textContent).toContain("Draft #87 created");
    expect(mock.mutations[0].input).not.toHaveProperty("courseId");
  });
});
describe("group scheduling and role/privacy boundaries", () => {
  it("participant cancellation uses call version and never cancels the shared session", async () => {
    await render(
      React.createElement(CallScheduling, {
        detail: mock.data["staffCalls.get"],
        actorId: 9,
        connected: true,
        refresh: vi.fn(),
      })
    );
    await click("Cancel invitation for Exact Agent");
    await change(field("Cancellation reason"), "Participant cannot attend");
    expect(mock.mutations).toEqual([]);
    await click("Confirm participant-only cancellation");
    expect(mock.mutations[0]).toMatchObject({
      path: "staffCalls.cancelParticipant",
      input: {
        callId: 41,
        participantId: 101,
        expectedVersion: 7,
        reason: "Participant cannot attend",
      },
    });
    expect(mock.mutations).toHaveLength(1);
  });
  it("whole-session cancellation has separate all-participant confirmation", async () => {
    await render(
      React.createElement(CallScheduling, {
        detail: mock.data["staffCalls.get"],
        actorId: 9,
        connected: true,
        refresh: vi.fn(),
      })
    );
    await click("Cancel whole session");
    expect(container.textContent).toContain(
      "All 2 active participant invitations"
    );
    await change(field("Cancellation reason"), "Host unavailable");
    await click("Confirm whole-session cancellation");
    expect(mock.mutations[0].path).toBe("staffCalls.cancel");
    expect(mock.mutations[0].input).not.toHaveProperty("participantId");
  });
  it("reschedules only using verified slots and expected scheduling version", async () => {
    await render(
      React.createElement(CallScheduling, {
        detail: mock.data["staffCalls.get"],
        actorId: 9,
        connected: true,
        refresh: vi.fn(),
      })
    );
    await click("Choose a reschedule slot");
    expect(container.querySelector('input[type="datetime-local"]')).toBeNull();
    await pickSlot();
    await click("Review new time");
    expect(mock.mutations).toEqual([]);
    await click("Confirm provider reschedule");
    expect(mock.mutations[0]).toMatchObject({
      path: "staffCalls.reschedule",
      input: {
        callId: 41,
        expectedVersion: 7,
        startAt: slot.startAt,
        endAt: slot.endAt,
      },
    });
  });
  it("instructor-only management refusal mounts no diary, hosts or booking hooks", async () => {
    mock.user.role = "agent";
    mock.data["staffCalls.context"] = {
      ...context,
      canManage: false,
      canViewTeam: false,
    };
    await render(React.createElement(StaffCalls));
    expect(container.textContent).toContain(
      "Instructor-only access does not grant"
    );
    expect(enabledPaths()).toEqual(["staffCalls.context"]);
  });
  it("restricted engagement staff query only their own host and never broad CRM", async () => {
    mock.user.role = "agent";
    mock.data["staffCalls.context"] = { ...context, canViewTeam: false };
    await render(React.createElement(StaffCalls));
    expect(
      mock.hooks.find(item => item.path === "staffCalls.diary")?.input
        .hostUserId
    ).toBe(9);
    expect(container.textContent).not.toContain("Other Host");
    expect(enabledPaths().some(path => /crm\.|report/.test(path))).toBe(false);
  });
  it("agent detail excludes other roster/private notes, unpublished recap and reason explanation even if returned", async () => {
    mock.user.role = "agent";
    mock.user.id = 3;
    mock.data["staffCalls.get"].call.reasonExplanation = "PRIVATE REASON";
    mock.data["staffCalls.get"].participants[0].privateNotes = "PRIVATE NOTES";
    mock.data["staffCalls.get"].participants[0].sharedSummary =
      "UNPUBLISHED RECAP";
    mock.data["staffCalls.get"].participants[1].privateNotes =
      "OTHER PERSON PRIVATE";
    mock.data["staffCalls.mine"].actorId = 3;
    await render(React.createElement(AgentCalls));
    await click("Open call #41");
    expect(container.textContent).not.toMatch(
      /PRIVATE REASON|PRIVATE NOTES|UNPUBLISHED RECAP|Second Agent|OTHER PERSON PRIVATE/
    );
    expect(container.textContent).toContain("not explicitly shared");
    expect(enabledPaths()).not.toContain("staffCalls.diary");
    expect(container.querySelector("textarea")).toBeNull();
    mock.data["staffCalls.get"].participants[0].sharedAt = new Date();
    mock.data["staffCalls.get"].participants[0].sharedSummary =
      "OWN SHARED RECAP";
    await render(React.createElement(AgentCalls));
    expect(container.textContent).toContain("OWN SHARED RECAP");
  });
  it("withholds another account's cached own-appointment list after switching users", async () => {
    mock.user.role = "agent";
    mock.user.id = 3;
    mock.data["staffCalls.mine"].actorId = 3;
    await render(React.createElement(AgentCalls));
    expect(container.textContent).toContain("Open call #41");
    mock.user.id = 4;
    await render(React.createElement(AgentCalls));
    expect(container.textContent).not.toContain("Open call #41");
    expect(container.querySelector('[role="status"]')).toBeTruthy();
    mock.data["staffCalls.mine"] = { actorId: 4, items: [], nextCursor: null };
    const fromField = field(
      `Appointments from (${Intl.DateTimeFormat().resolvedOptions().timeZone})`
    ) as HTMLInputElement;
    // Always change the date, even when the test runs on 3 December 2026.
    const nextDay = new Date(`${fromField.value}T12:00:00Z`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    await change(fromField, nextDay.toISOString().slice(0, 10));
    await render(React.createElement(AgentCalls));
    expect(container.textContent).toContain("No matching call records");
  });
  it("withholds cached management authority belonging to another account", async () => {
    mock.user.id = 20;
    await render(React.createElement(StaffCalls));
    expect(container.textContent).toContain("Checking this account");
    expect(enabledPaths()).toEqual(["staffCalls.context"]);
    expect(container.textContent).not.toContain("Host Nine");
  });
  it("does not display any meeting link for a cancelled own group seat", async () => {
    mock.user.role = "agent";
    mock.user.id = 3;
    mock.data["staffCalls.mine"].actorId = 3;
    mock.data["staffCalls.get"].participants[0].status = "cancelled";
    await render(React.createElement(AgentCalls));
    await click("Open call #41");
    expect(
      container.querySelector('a[href="https://meet.example.test/session"]')
    ).toBeNull();
    expect(container.textContent).toContain("Appointment status: cancelled");
  });
  it("withholds cached call headers and meeting URLs with no exact own participant", async () => {
    mock.user.role = "agent";
    mock.user.id = 3;
    mock.data["staffCalls.mine"].actorId = 3;
    mock.data["staffCalls.get"].participants = [
      { ...participant, agentId: 99 },
    ];
    await render(React.createElement(AgentCalls));
    await click("Open call #41");
    expect(container.textContent).toContain(
      "not been verified for your account"
    );
    expect(container.textContent).not.toContain("Host Nine");
    expect(
      container.querySelector('a[href="https://meet.example.test/session"]')
    ).toBeNull();
  });
  it("only permits HTTPS links without embedded credentials", () => {
    expect(safeMeetingUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeMeetingUrl("http://meet.test")).toBeUndefined();
    expect(safeMeetingUrl("https://user:pass@meet.test")).toBeUndefined();
    expect(safeMeetingUrl("https://meet.test/session")).toBe(
      "https://meet.test/session"
    );
  });
});
describe("verified host booking links", () => {
  it("copies a shareable own-call URL only for one selected server host, not URL input", async () => {
    window.history.replaceState(
      null,
      "",
      "/admin/staff-calls?hostId=999&providerKey=never-copy"
    );
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    mock.reads["staffCalendarSettings.shareLink"] = async input => ({
      actorId: mock.user.id,
      hostUserId: input.hostUserId,
      bookingPath: `/my-calls?hostId=${input.hostUserId}&book=1`,
      revision: 1,
      mode: "public",
    });
    await render(React.createElement(StaffCalls));
    expect(container.querySelector('a[href^="/my-calls?hostId="]')).toBeNull();
    const hostChoice = [...container.querySelectorAll("label")]
      .find(label => label.textContent?.trim() === "Other Host")!
      .querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => hostChoice.click());
    const link = container.querySelector<HTMLAnchorElement>(
      'a[href="/my-calls?hostId=10&book=1"]'
    );
    expect(link).toBeTruthy();
    const expected = `${window.location.origin}/my-calls?hostId=10&book=1`;
    expect(link!.textContent).toBe(expected);
    await click("Copy booking link");
    expect(copy).toHaveBeenCalledTimes(1);
    expect(copy).toHaveBeenCalledWith(expected);
    expect(container.textContent).toContain("Booking link copied.");
    expect(mock.hooks.filter(item => item.path === "staffCalendarSettings.shareLink")
      .map(item => item.input)).toEqual([{ hostUserId: 10 }]);
    expect(mock.mutations).toEqual([]);
    const secondChoice = [...container.querySelectorAll("label")]
      .find(label => label.textContent?.trim() === "Host Nine")!
      .querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => secondChoice.click());
    expect(container.querySelector('a[href^="/my-calls?hostId="]')).toBeNull();
  });
  it.each(["missing", "error", "fetching"])(
    "withholds a selected host booking link while host verification is %s",
    async state => {
      mock.data["staffCalls.context"] = { ...context, canViewTeam: false };
      if (state === "missing") mock.data["staffCalls.hosts"] = [hosts[1]];
      if (state === "error")
        mock.errors["staffCalls.hosts"] = {
          message: "Host access unavailable",
        };
      if (state === "fetching") mock.fetching["staffCalls.hosts"] = true;
      await render(React.createElement(StaffCalls));
      expect(
        container.querySelector('a[href^="/my-calls?hostId="]')
      ).toBeNull();
      expect(container.textContent).not.toContain("Copy booking link");
    }
  );
});
describe("admin reports", () => {
  it("does not mount reporting data for restricted staff", async () => {
    mock.user.role = "agent";
    await render(React.createElement(StaffCallReports));
    expect(enabledPaths()).toEqual([]);
    expect(container.textContent).toContain(
      "Administrator reporting access required"
    );
  });
  it("labels whole-selection participant outcomes; errors hide stale report", async () => {
    const selection = staffCallOutcomesInput.parse({ ...createStaffWorkPeriod("week"), basis: "scheduled" });
    mock.data["staffCalls.outcomes"] = {
      actorId: mock.user.id, selection, asOf: new Date(), timezone: "Europe/London",
      staffChoices: [{ id: 77, name: "Historical Host" }],
      counts: { participants: 0, attended: 0, completed: 0, followUpRequired: 0, missingReports: 0, noShows: 0 },
      total: 0, items: [], nextPage: null,
    };
    await render(React.createElement(StaffCallReports));
    expect(container.textContent).toContain("Call outcomes");
    expect(container.textContent).toContain("Selection totals");
    expect(container.textContent).toContain("Participants are not sessions or unique agents");
    expect(
      mock.hooks.find(item => item.path === "staffCalls.outcomes")?.input.rangeEnd
    ).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(mock.hooks.some(item => item.path === "staffCalls.report")).toBe(false);
    expect(enabledPaths()).toEqual(["staffCalls.outcomes"]);
    expect(container.textContent).toContain("Historical Host");
    expect(mock.hooks.some(item => item.path === "staffCalls.get")).toBe(false);
    mock.errors["staffCalls.outcomes"] = { message: "Report permission revoked" };
    await click("Refresh report");
    expect(container.textContent).toContain(
      "Previously loaded data is not shown"
    );
    expect(container.textContent).not.toContain("Selection totals");
    expect(container.textContent).not.toContain("Historical Host");
  });
});

function prepareSelf() {
  mock.user = { ...mock.user, id: 3, role: "agent" };
  mock.data["staffCalls.mine"] = { actorId: 3, items: [], nextCursor: null };
  mock.data["staffCalls.selfBookingHosts"] = hosts;
  mock.reads["staffCalls.selfAvailability"] = async input => ({
    connected: true,
    message: "Available",
    slots: [
      {
        ...slot,
        endAt: new Date(
          +slot.startAt +
            profileMinutes[
              input.appointmentType as keyof typeof profileMinutes
            ] *
              60_000
        ),
      },
    ],
  });
  window.history.replaceState(null, "", "/my-calls?hostId=9&book=1");
}
async function pickOwnSlot() {
  const section = container.querySelector(
    '[aria-label="Choose an available time"]'
  );
  const item = section?.querySelector<HTMLButtonElement>(
    '[aria-label="Available appointment times"] button[aria-pressed]'
  );
  expect(item).toBeTruthy();
  await act(async () => {
    item!.click();
  });
}
async function finishSelfBooking() {
  await pickOwnSlot();
  await change(field("Call reason"), "business_review");
  await click("Review my booking");
  expect(mock.mutations).toEqual([]);
  await click("Confirm my booking");
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (failure: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
describe("own calendar booking in the actual DOM", () => {
  it("offers only the three fixed types, uses server identity, and requires review before booking", async () => {
    prepareSelf();
    await render(React.createElement(AgentCalls));
    expect((field("Call host") as HTMLSelectElement).value).toBe("9");
    expectCallTypeCards();
    expect(
      container.querySelector(
        'input[type="email"], input[type="time"], input[type="datetime-local"], input[type="number"]'
      )
    ).toBeNull();
    expect(container.textContent).not.toMatch(
      /Search exact Portal agents|Selected agents|Agent ID|Your email/
    );
    expect(enabledPaths()).not.toContain("staffCalls.hosts");
    expect(enabledPaths()).not.toContain("staffCalls.agents");
    expect(mock.mutations).toEqual([]);
    await change(
      field("What would you like help with?"),
      "Please review my next steps"
    );
    await finishSelfBooking();
    expect(mock.mutations).toHaveLength(1);
    const input = mock.mutations[0].input;
    expect(mock.mutations[0].path).toBe("staffCalls.selfBook");
    expect(input).toMatchObject({
      hostUserId: 9,
      appointmentType: "support",
      reasonKey: "business_review",
      reasonExplanation: "Please review my next steps",
    });
    expect(+input.endAt - +input.startAt).toBe(15 * 60_000);
    expect(Object.keys(input).sort()).toEqual([
      "appointmentType",
      "endAt",
      "hostUserId",
      "reasonExplanation",
      "reasonKey",
      "requestId",
      "startAt",
    ]);
  });
  it.each(newBookingProfiles)(
    "books %s for exactly %s minutes independently of the reason",
    async (appointmentType, minutes, label) => {
      prepareSelf();
      await render(React.createElement(AgentCalls));
      await chooseType(appointmentType);
      await pickOwnSlot();
      await change(field("Call reason"), "business_review");
      await click("Review my booking");
      expect(
        container.querySelector('[aria-label="Review my booking"]')?.textContent
      ).toContain(label);
      expect(mock.mutations).toEqual([]);
      await click("Confirm my booking");
      expect(mock.mutations[0].input.appointmentType).toBe(appointmentType);
      expect(mock.mutations[0].input.reasonKey).toBe("business_review");
      expect(
        +mock.mutations[0].input.endAt - +mock.mutations[0].input.startAt
      ).toBe(minutes * 60_000);
      const availability = mock.hooks
        .filter(hook => hook.path === "staffCalls.selfAvailability")
        .at(-1)!;
      expect(availability.input.appointmentType).toBe(appointmentType);
      expect(Object.keys(availability.input).sort()).toEqual([
        "appointmentType",
        "from",
        "hostUserId",
        "to",
      ]);
    }
  );
  it.each(["999", "9x", "0", "-9", "9007199254740992"])(
    "does not trust linked host %s or automatically dispatch a booking",
    async host => {
      prepareSelf();
      window.history.replaceState(null, "", `/my-calls?hostId=${host}&book=1`);
      await render(React.createElement(AgentCalls));
      expect(container.textContent).toContain("Linked host unavailable");
      expect(field("Call host").value).toBe("");
      expect(enabledPaths()).not.toContain("staffCalls.selfAvailability");
      expect(mock.mutations).toEqual([]);
    }
  );
  it("rejects wrong-duration availability and clears a selection on host, type or date changes", async () => {
    prepareSelf();
    await render(React.createElement(AgentCalls));
    await pickOwnSlot();
    await change(field("Call reason"), "onboarding");
    expect(button("Review my booking").disabled).toBe(false);
    await change(field("Call host"), "10");
    expect(button("Review my booking").disabled).toBe(true);
    await pickOwnSlot();
    await chooseType("accountability");
    expect(button("Review my booking").disabled).toBe(true);
    await pickOwnSlot();
    await chooseType("orbit_support");
    expect(button("Review my booking").disabled).toBe(true);
    await pickOwnSlot();
    await change(
      field(`Slot date (${Intl.DateTimeFormat().resolvedOptions().timeZone})`),
      "2026-12-04"
    );
    expect(button("Review my booking").disabled).toBe(true);
    mock.reads["staffCalls.selfAvailability"] = async () => ({
      connected: true,
      slots: [slot],
    });
    await click("Re-check availability");
    expect(
      container.querySelector(
        '[aria-label="Available appointment times"] button[aria-pressed]'
      )
    ).toBeNull();
    expect(button("Review my booking").disabled).toBe(true);
  });
  it("discards late availability from an earlier host selection", async () => {
    prepareSelf();
    const old = deferred<any>();
    mock.reads["staffCalls.selfAvailability"] = input =>
      input.hostUserId === 9
        ? old.promise
        : Promise.resolve({ connected: true, slots: [] });
    await render(React.createElement(AgentCalls));
    await change(field("Call host"), "10");
    await act(async () => {
      old.resolve({ connected: true, slots: [slot] });
    });
    expect(
      container.querySelector(
        '[aria-label="Available appointment times"] button[aria-pressed]'
      )
    ).toBeNull();
    expect(mock.mutations).toEqual([]);
  });
  it("discards late support slots after switching to the equally long accountability profile", async () => {
    prepareSelf();
    const old = deferred<any>();
    mock.reads["staffCalls.selfAvailability"] = input =>
      input.appointmentType === "support"
        ? old.promise
        : Promise.resolve({ connected: true, slots: [] });
    await render(React.createElement(AgentCalls));
    await chooseType("accountability");
    await change(field("Call reason"), "onboarding");
    await act(async () => {
      old.resolve({ connected: true, slots: [slot] });
    });
    expect(
      container.querySelector(
        '[aria-label="Available appointment times"] button[aria-pressed]'
      )
    ).toBeNull();
    expect(button("Review my booking").disabled).toBe(true);
    expect(mock.mutations).toEqual([]);
  });
  it("hides late private data and hosts after the actor changes", async () => {
    prepareSelf();
    const oldHosts = deferred<any>();
    const oldMine = deferred<any>();
    mock.reads["staffCalls.selfBookingHosts"] = () =>
      mock.user.id === 3
        ? oldHosts.promise
        : Promise.resolve([{ id: 10, name: "Current host" }]);
    mock.reads["staffCalls.mine"] = () =>
      mock.user.id === 3
        ? oldMine.promise
        : Promise.resolve({ actorId: 4, items: [], nextCursor: null });
    await render(React.createElement(AgentCalls));
    mock.user = { ...mock.user, id: 4 };
    await render(React.createElement(AgentCalls));
    await act(async () => {
      oldHosts.resolve([{ id: 9, name: "OLD PRIVATE HOST" }]);
      oldMine.resolve({
        actorId: 3,
        items: [{ ...call, hostName: "OLD PRIVATE APPOINTMENT" }],
        nextCursor: null,
      });
    });
    expect(container.textContent).not.toMatch(
      /OLD PRIVATE HOST|OLD PRIVATE APPOINTMENT/
    );
    expect(field("Call host").value).toBe("10");
    expect(container.querySelector('option[value="9"]')).toBeNull();
    expect(mock.mutations).toEqual([]);
  });
  it("clears old times on an availability error and requires a fresh explicit selection", async () => {
    prepareSelf();
    await render(React.createElement(AgentCalls));
    await pickOwnSlot();
    await change(field("Call reason"), "onboarding");
    mock.reads["staffCalls.selfAvailability"] = async () => {
      throw new Error("Calendar temporarily unavailable");
    };
    await click("Re-check availability");
    expect(button("Review my booking").disabled).toBe(true);
    expect(container.textContent).toContain("No stored times are offered");
    mock.reads["staffCalls.selfAvailability"] = async () => ({
      connected: true,
      slots: [slot],
    });
    await click("Re-check availability");
    expect(button("Review my booking").disabled).toBe(true);
    await pickOwnSlot();
    expect(button("Review my booking").disabled).toBe(false);
  });
  it("retains only an owned request reference on uncertainty, and recovers only by explicit selfReconcile", async () => {
    prepareSelf();
    mock.reject["staffCalls.selfBook"] = "Response lost";
    await render(React.createElement(AgentCalls));
    await change(
      field("What would you like help with?"),
      "PRIVATE AGENDA NEVER CACHE"
    );
    await finishSelfBooking();
    const first = mock.mutations[0].input;
    expect(container.textContent).toContain("Do not create another booking");
    expect(container.textContent).not.toContain("Booking update confirmed");
    expect(sessionStorage.getItem("jlt-self-call-book:3")).toContain(
      first.requestId
    );
    expect(JSON.stringify(sessionStorage)).not.toContain(
      "PRIVATE AGENDA NEVER CACHE"
    );
    expect(localStorage.getItem("jlt-self-call-book:3")).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(React.createElement(AgentCalls));
    expect(mock.mutations).toHaveLength(1);
    expect(container.textContent).not.toContain("Retry this booking request");
    await click("Check booking status");
    expect(mock.mutations[1]).toEqual({
      path: "staffCalls.selfReconcile",
      input: { requestId: first.requestId },
    });
    expect(
      mock.mutations.filter(item => item.path === "staffCalls.selfBook")
    ).toHaveLength(1);
  });
  it("self cancellation uses the own endpoint, original version, and explicit confirmation", async () => {
    prepareSelf();
    window.history.replaceState(null, "", "/my-calls");
    mock.data["staffCalls.mine"].items = [{ ...call, format: "one_to_one" }];
    mock.data["staffCalls.get"].call = { ...call, format: "one_to_one" };
    await render(React.createElement(AgentCalls));
    await click("Open call #41");
    await click("Cancel my call");
    await change(field("Cancellation reason"), "I cannot attend");
    expect(mock.mutations).toEqual([]);
    await click("Confirm my cancellation");
    expect(mock.mutations[0]).toMatchObject({
      path: "staffCalls.selfCancel",
      input: { callId: 41, expectedVersion: 7, reason: "I cannot attend" },
    });
    expect(mock.mutations[0].input).not.toHaveProperty("agentId");
    expect(enabledPaths()).not.toContain("staffCalls.availability");
  });
  it("does not mount own-booking RPCs for administrators", async () => {
    await render(React.createElement(AgentCalls));
    expect(enabledPaths()).toEqual([]);
    expect(container.textContent).toContain("active agent account");
  });
});
describe("managed fixed appointment durations", () => {
  it.each(newBookingProfiles)(
    "passes %s profile in staff and CRM booking with exactly %s minutes",
    async (type, minutes) => {
      mock.reads["staffCalls.availability"] = async input => ({
        connected: true,
        slots: [
          {
            ...slot,
            endAt: new Date(
              +slot.startAt +
                profileMinutes[
                  input.appointmentType as keyof typeof profileMinutes
                ] *
                  60_000
            ),
          },
        ],
      });
      await render(bookElement(context, 3));
      expectCallTypeCards();
      expect(
        container.querySelector(
          'input[type="time"], input[type="datetime-local"], input[type="number"]'
        )
      ).toBeNull();
      await change(field("Call host"), "9");
      await chooseType(type);
      await change(field("Required call reason"), "onboarding");
      await pickSlot();
      await finishStaffBooking();
      expect(mock.mutations[0]).toMatchObject({
        path: "staffCalls.book",
        input: {
          appointmentType: type,
          format: "one_to_one",
          agentIds: [3],
          reasonKey: "onboarding",
        },
      });
      expect(
        +mock.mutations[0].input.endAt - +mock.mutations[0].input.startAt
      ).toBe(minutes * 60_000);
      expect(
        mock.hooks
          .filter(item => item.path === "staffCalls.availability")
          .at(-1)?.input.appointmentType
      ).toBe(type);
    }
  );
  it("clears a verified support selection when changing to equally long accountability", async () => {
    await render(bookElement(context, 3));
    await change(field("Call host"), "9");
    await change(field("Required call reason"), "onboarding");
    await pickSlot();
    expect(button("Review booking").disabled).toBe(false);
    await chooseType("accountability");
    expect(button("Review booking").disabled).toBe(true);
    expect(
      container.querySelector(
        '[aria-label="Available appointment times"] button[aria-pressed="true"]'
      )
    ).toBeNull();
    expect(mock.mutations).toEqual([]);
    await pickSlot();
    await finishStaffBooking();
    expect(mock.mutations[0].input.appointmentType).toBe("accountability");
  });
  it("keeps the legacy group payload free of appointmentType", async () => {
    await render(bookElement());
    await change(field("Call host"), "9");
    await change(field("Required call reason"), "onboarding");
    await change(field("Call format"), "group");
    await checkAgent(3);
    await checkAgent(4);
    await pickSlot();
    await finishStaffBooking();
    expect(mock.mutations[0].input).not.toHaveProperty("appointmentType");
    expect(
      mock.hooks.filter(item => item.path === "staffCalls.availability").at(-1)
        ?.input
    ).not.toHaveProperty("appointmentType");
  });
});

describe("own lifecycle and query ownership regressions", () => {
  it.each(existingProfiles)(
    "reschedules an own %s call using its explicit profile and %s-minute confirmation",
    async (appointmentType, duration, label) => {
      prepareSelf();
      window.history.replaceState(null, "", "/my-calls");
      const ownCall = {
        ...call,
        format: "one_to_one",
        appointmentType,
        endAt: new Date(+call.startAt + duration * 60_000),
      };
      mock.data["staffCalls.mine"].items = [ownCall];
      mock.data["staffCalls.get"].call = ownCall;
      await render(React.createElement(AgentCalls));
      await click("Open call #41");
      expect(container.querySelector("header")?.textContent).toContain(label);
      await click("Reschedule my call");
      await pickOwnSlot();
      await click("Review my new time");
      expect(mock.mutations).toEqual([]);
      expect(
        mock.hooks
          .filter(item => item.path === "staffCalls.selfAvailability")
          .map(item => item.input.appointmentType)
      ).toEqual([appointmentType]);
      await click("Confirm my new time");
      expect(mock.mutations[0]).toMatchObject({
        path: "staffCalls.selfReschedule",
        input: { callId: 41, expectedVersion: 7 },
      });
      expect(
        +mock.mutations[0].input.endAt - +mock.mutations[0].input.startAt
      ).toBe(duration * 60_000);
      expect(mock.mutations[0].input).not.toHaveProperty("hostUserId");
      expect(mock.mutations[0].input).not.toHaveProperty("appointmentType");
    }
  );
  it.each([15, 30])(
    "never guesses a self-rescheduling profile from a legacy %s-minute call, but keeps cancellation",
    async duration => {
      prepareSelf();
      window.history.replaceState(null, "", "/my-calls");
      const ownCall = {
        ...call,
        format: "one_to_one",
        endAt: new Date(+call.startAt + duration * 60_000),
      };
      expect(ownCall).not.toHaveProperty("appointmentType");
      mock.data["staffCalls.mine"].items = [ownCall];
      mock.data["staffCalls.get"].call = ownCall;
      await render(React.createElement(AgentCalls));
      await click("Open call #41");
      expect(container.querySelector("header")?.textContent).toContain(
        "1:1 call"
      );
      expect(container.querySelector("header")?.textContent).not.toMatch(
        /Support quick questions|Accountability|Orbit support|Development|1:1 support call/
      );
      expect(button("Reschedule my call").disabled).toBe(true);
      expect(button("Cancel my call").closest("fieldset")?.disabled).toBe(
        false
      );
      expect(container.textContent).toContain(
        "Contact your host to change the time"
      );
      await click("Reschedule my call");
      expect(enabledPaths()).not.toContain("staffCalls.selfAvailability");
      expect(
        container.querySelector('[aria-label="Choose an available time"]')
      ).toBeNull();
      await click("Cancel my call");
      await change(field("Cancellation reason"), "I cannot attend");
      await click("Confirm my cancellation");
      expect(mock.mutations).toHaveLength(1);
      expect(mock.mutations[0]).toMatchObject({
        path: "staffCalls.selfCancel",
        input: { callId: 41, expectedVersion: 7, reason: "I cannot attend" },
      });
    }
  );
  it("does not expose another actor's recovery reference or auto-reconcile it", async () => {
    prepareSelf();
    sessionStorage.setItem(
      "jlt-self-call-book:3",
      JSON.stringify({ payload: { requestId: "private-old-actor-reference" } })
    );
    mock.user = { ...mock.user, id: 4 };
    mock.data["staffCalls.mine"].actorId = 4;
    await render(React.createElement(AgentCalls));
    expect(container.textContent).not.toContain("private-old-actor-reference");
    expect(container.textContent).not.toContain("Check booking status");
    expect(mock.mutations).toEqual([]);
  });
  it("never applies a late shared URL to a draft that is already open", async () => {
    prepareSelf();
    window.history.replaceState(null, "", "/my-calls");
    await render(React.createElement(AgentCalls));
    await click("Book a call");
    await change(field("Call host"), "10");
    await act(async () => {
      window.history.replaceState(null, "", "/my-calls?hostId=9&book=1");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(field("Call host").value).toBe("10");
    expect(mock.mutations).toEqual([]);
  });
  it("keeps instructor/engagement agents in own scope without mounting staff roster or notes endpoints", async () => {
    prepareSelf();
    mock.data["staffCalls.context"] = {
      ...context,
      actorId: 3,
      canManage: true,
    };
    await render(React.createElement(AgentCalls));
    expect(
      enabledPaths().some(path =>
        /staffCalls\.(diary|agents|hosts|context|report|agentHistory)$/.test(
          path
        )
      )
    ).toBe(false);
    expect(container.textContent).not.toContain("private internal notes");
  });
});

describe("managed rescheduling appointment profile compatibility", () => {
  it.each(existingProfiles)(
    "uses the explicitly returned %s profile for availability and %s-minute rescheduling",
    async (appointmentType, minutes) => {
      mock.data["staffCalls.get"].call = {
        ...call,
        format: "one_to_one",
        appointmentType,
      };
      mock.data["staffCalls.get"].participants = [{ ...participant }];
      mock.reads["staffCalls.availability"] = async () => ({
        connected: true,
        slots: [{ ...slot, endAt: new Date(+slot.startAt + minutes * 60_000) }],
      });
      await render(
        React.createElement(CallScheduling, {
          detail: mock.data["staffCalls.get"],
          actorId: 9,
          connected: true,
          refresh: vi.fn(),
        })
      );
      await click("Choose a reschedule slot");
      await pickSlot();
      await click("Review new time");
      await click("Confirm provider reschedule");
      expect(
        mock.hooks
          .filter(item => item.path === "staffCalls.availability")
          .every(item => item.input.appointmentType === appointmentType)
      ).toBe(true);
      expect(mock.mutations[0].path).toBe("staffCalls.reschedule");
      expect(
        +mock.mutations[0].input.endAt - +mock.mutations[0].input.startAt
      ).toBe(minutes * 60_000);
      expect(mock.mutations[0].input).not.toHaveProperty("appointmentType");
    }
  );
  it("never guesses a profile from the duration of an existing legacy call", async () => {
    await render(
      React.createElement(CallScheduling, {
        detail: mock.data["staffCalls.get"],
        actorId: 9,
        connected: true,
        refresh: vi.fn(),
      })
    );
    expect(
      mock.hooks
        .filter(item => item.path === "staffCalls.availability")
        .every(item => !("appointmentType" in item.input))
    ).toBe(true);
  });
});
