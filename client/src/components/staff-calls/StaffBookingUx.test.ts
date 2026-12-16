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
  },
  data: {} as Record<string, any>,
  errors: {} as Record<string, any>,
  hooks: [] as { path: string; input: any; enabled: boolean }[],
  mutations: [] as { path: string; input: any }[],
  availabilityError: "",
  booking: undefined as undefined | ((input: any) => Promise<any>),
  refetch: vi.fn(async () => ({})),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: mock.user, loading: false }),
}));
vi.mock("@/lib/trpc", () => {
  const proxy = (parts: string[] = []): any =>
    new Proxy(() => undefined, {
      get: (_target, property: string) => {
        if (property === "useUtils") return () => ({ client: proxy() });
        const path = parts.join(".");
        if (property === "useQuery")
          return (input: any, options: any = {}) => {
            mock.hooks.push({
              path,
              input,
              enabled: options.enabled !== false,
            });
            return {
              data: mock.data[path],
              error: mock.errors[path] ?? null,
              isLoading: false,
              isFetching: false,
              refetch: mock.refetch,
            };
          };
        if (property === "query")
          return async (input: any) => {
            mock.hooks.push({ path, input, enabled: true });
            if (mock.availabilityError) throw new Error(mock.availabilityError);
            const startAt = new Date("2026-12-04T10:00:00Z");
            const minutes =
              input.appointmentType === "orbit_support" ||
              input.format === "group"
                ? 30
                : 15;
            return {
              connected: true,
              message: "Verified",
              slots: [
                {
                  startAt,
                  endAt: new Date(+startAt + minutes * 60_000),
                  capacity: 5,
                },
              ],
            };
          };
        if (property === "useMutation")
          return () => ({
            mutateAsync: async (input: any) => {
              mock.mutations.push({ path, input });
              if (path === "staffCalls.book" && mock.booking)
                return mock.booking(input);
              return {
                requestId: input.requestId,
                callId: 41,
                state: "succeeded",
                status: "booked",
                message: "Provider confirmed",
              };
            },
          });
        return proxy([...parts, property]);
      },
    });
  return { trpc: proxy() };
});
vi.mock("./CallDetail", () => ({
  default: ({ callId }: { callId: number }) =>
    React.createElement(
      "section",
      { "aria-label": "Actual call detail" },
      `Call record #${callId}`
    ),
}));

import BookCall from "./BookCall";
import StaffCalls from "@/pages/staff/StaffCalls";
import { localZone } from "./CallUI";
import { STAFF_CALL_REASONS } from "@shared/staff-calls";

const hosts = [
  { id: 9, name: "Host Nine" },
  { id: 10, name: "Other Host" },
];
const context = {
  actorId: 9,
  canManage: true,
  canViewTeam: true,
  reasons: [...STAFF_CALL_REASONS],
  provider: { connected: true, message: "Own host connected" },
};
let container: HTMLDivElement;
let root: Root;
const onBooked = vi.fn();

async function render(element: React.ReactNode) {
  await act(async () => {
    root.render(element);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}
function book(overrides: Record<string, any> = {}) {
  return React.createElement(BookCall, {
    context: context as any,
    hosts: hosts as any,
    close: vi.fn(),
    onBooked,
    ...overrides,
  });
}
function findButton(text: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    button => button.textContent?.trim() === text
  );
}
async function click(text: string) {
  const button = findButton(text);
  expect(button, text).toBeTruthy();
  await act(async () => {
    button!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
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
async function change(label: string, value: string) {
  const element = field(label);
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
async function agent(id: number) {
  const input = [...container.querySelectorAll("label")]
    .find(item => item.textContent?.trim().endsWith(`· #${id}`))
    ?.querySelector<HTMLInputElement>("input");
  expect(input).toBeTruthy();
  await act(async () => {
    input!.click();
  });
}
async function type(value: string) {
  const input = container.querySelector<HTMLInputElement>(
    `input[type="radio"][value="${value}"]`
  );
  expect(input).toBeTruthy();
  await act(async () => {
    input!.click();
  });
}
async function pickSlot() {
  const input = container.querySelector<HTMLButtonElement>(
    '[aria-label="Available appointment times"] button[aria-pressed]'
  );
  expect(input).toBeTruthy();
  await act(async () => {
    input!.click();
  });
}
async function ready() {
  await change("Call host", "9");
  await agent(3);
  await pickSlot();
  await change("Required call reason", "business_review");
}
async function submitDirectly() {
  await act(async () => {
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}
function reviewVisible() {
  return !!container.querySelector('[aria-label="Review booking"]');
}

beforeEach(() => {
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mock.data = {
    "staffCalls.context": context,
    "staffCalls.hosts": hosts,
    "staffCalls.agents": {
      items: [
        { id: 3, name: "Exact Agent" },
        { id: 4, name: "Second Agent" },
      ],
      nextCursor: null,
    },
    "staffCalls.diary": { items: [], nextCursor: null },
  };
  mock.errors = {};
  mock.hooks = [];
  mock.mutations = [];
  mock.availabilityError = "";
  mock.booking = undefined;
  mock.refetch.mockClear();
  onBooked.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("Unexpected real network request")))
  );
  window.history.replaceState(null, "", "/admin/staff-calls");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  expect(fetch).not.toHaveBeenCalled();
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("staff booking workspace UX", () => {
  it("organises people, verified times and reporting reason; offers only three accessible radio cards", async () => {
    await render(book());
    const sections = [...container.querySelectorAll("section[aria-label]")].map(
      item => item.getAttribute("aria-label")
    );
    expect(sections).toEqual(
      expect.arrayContaining([
        "1. People & call type",
        "2. What’s the call about?",
        "3. Find an available time",
      ])
    );
    expect(
      field("Call host").closest("section")?.getAttribute("aria-label")
    ).toBe("1. People & call type");
    expect(
      field("Search exact Portal agents")
        .closest("section")
        ?.parentElement?.closest("section")
        ?.getAttribute("aria-label")
    ).toBe("1. People & call type");
    expect(
      field("Required call reason")
        .closest("section")
        ?.getAttribute("aria-label")
    ).toBe("2. What’s the call about?");
    const timePicker = container.querySelector('section[aria-label="Choose an available time"]');
    expect(timePicker).toBeTruthy();
    expect(timePicker!.parentElement?.closest("section")?.getAttribute("aria-label")).toBe("3. Find an available time");
    const group = container.querySelector('[aria-label="Call type"]');
    expect(
      [...group!.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map(
        input => input.value
      )
    ).toEqual(["support", "accountability", "orbit_support"]);
    expect(group!.textContent).toContain(
      "Support quick questions 1:1 · 15 minutes"
    );
    expect(group!.textContent).toContain(
      "Orbit support & enquiry/booking help · 30 minutes"
    );
    expect(
      group!.querySelector<HTMLInputElement>('input[value="support"]')?.checked
    ).toBe(true);
    const details = [...container.querySelectorAll("details")].find(
      item =>
        item.querySelector("summary")?.textContent === "Group call options"
    );
    expect(details?.open).toBe(false);
    expect(field("Call format").closest("details")).toBe(details);
    expect(
      container.querySelector('[aria-label="Booking summary"]')?.textContent
    ).toContain(localZone());
    expect(findButton("Review booking")?.disabled).toBe(true);
    expect(findButton("Confirm booking")).toBeUndefined();
    expect(mock.mutations).toEqual([]);
  });

  it("does not dispatch a direct submit before review and confirms only the reviewed exact payload", async () => {
    await render(book());
    await ready();
    await submitDirectly();
    expect(mock.mutations).toEqual([]);
    await click("Review booking");
    expect(reviewVisible()).toBe(true);
    expect(document.activeElement?.textContent).toBe("Ready to confirm?");
    expect(mock.mutations).toEqual([]);
    await click("Confirm booking");
    expect(mock.mutations).toHaveLength(1);
    expect(mock.mutations[0]).toMatchObject({
      path: "staffCalls.book",
      input: {
        hostUserId: 9,
        agentIds: [3],
        appointmentType: "support",
        format: "one_to_one",
        reasonKey: "business_review",
      },
    });
    expect(
      +mock.mutations[0].input.endAt - +mock.mutations[0].input.startAt
    ).toBe(15 * 60_000);
    expect(mock.mutations[0].input.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(onBooked).toHaveBeenCalledWith(41);
  });

  it.each([
    "reason",
    "explanation",
    "agent",
    "host",
    "type",
    "day",
    "slot",
    "format",
  ])(
    "invalidates review on %s changes and never allows direct-submit bypass",
    async changed => {
      await render(book());
      await ready();
      if (changed === "explanation") {
        await change("Required call reason", "other");
        await change("What would you like help with?", "Original reason");
      }
      await click("Review booking");
      expect(reviewVisible()).toBe(true);
      if (changed === "reason")
        await change("Required call reason", "onboarding");
      if (changed === "explanation")
        await change("What would you like help with?", "Updated reason");
      if (changed === "agent") await agent(4);
      if (changed === "host") await change("Call host", "10");
      if (changed === "type") await type("accountability");
      if (changed === "day")
        await change(`Slot date (${localZone()})`, "2026-12-05");
      if (changed === "slot") await click("Re-check availability");
      if (changed === "format") await change("Call format", "group");
      expect(reviewVisible()).toBe(false);
      expect(findButton("Confirm booking")).toBeUndefined();
      await submitDirectly();
      expect(mock.mutations).toEqual([]);
    }
  );

  it("requires a fresh review after Edit booking, even if all choices stay the same", async () => {
    await render(book());
    await ready();
    await click("Review booking");
    await click("Edit booking");
    expect(reviewVisible()).toBe(false);
    await submitDirectly();
    expect(mock.mutations).toEqual([]);
  });

  it("keeps a private group deliberate and never labels it as a fixed 15 minute appointment", async () => {
    await render(book());
    await ready();
    await agent(4);
    expect(findButton("Review booking")?.disabled).toBe(true);
    await change("Call format", "group");
    await pickSlot();
    const summary = container.querySelector('[aria-label="Booking summary"]')!;
    expect(summary.textContent).toContain("Private group");
    expect(summary.textContent).not.toContain("15 minutes");
    expect(summary.textContent).toContain("Second Agent");
    await click("Review booking");
    await click("Confirm booking");
    expect(mock.mutations[0].input).toMatchObject({
      format: "group",
      agentIds: [3, 4],
    });
    expect(mock.mutations[0].input).not.toHaveProperty("appointmentType");
  });

  it("keeps selected-host verification authoritative instead of showing an unrelated own-calendar warning", async () => {
    await render(
      book({
        context: {
          ...context,
          provider: { connected: false, message: "UNRELATED OWN CALENDAR" },
        },
      })
    );
    await ready();
    expect(container.textContent).not.toContain("UNRELATED OWN CALENDAR");
    expect(findButton("Review booking")?.disabled).toBe(false);
    mock.availabilityError = "Selected host unavailable";
    await click("Re-check availability");
    expect(container.textContent).toContain("Selected host unavailable");
    expect(
      container.querySelector('[aria-label="Booking summary"]')?.textContent
    ).toContain("Choose an available time");
    expect(findButton("Review booking")?.disabled).toBe(true);
  });

  it("still refuses own-host booking without a connection or authority", async () => {
    await render(
      book({
        context: {
          ...context,
          canViewTeam: false,
          provider: { connected: false, message: "Host must connect" },
        },
      })
    );
    await agent(3);
    await change("Required call reason", "business_review");
    expect(container.textContent).toContain("Host must connect");
    expect(findButton("Review booking")?.disabled).toBe(true);
    expect(
      mock.hooks.filter(item => item.path === "staffCalls.availability")
    ).toEqual([]);
    await render(book({ context: { ...context, canManage: false } }));
    expect(findButton("Review booking")?.disabled).toBe(true);
    await submitDirectly();
    expect(mock.mutations).toEqual([]);
  });

  it("defaults only a single returned eligible host without submitting", async () => {
    await render(book({ hosts: [hosts[1]], initialHostId: 649 }));
    expect(field("Call host").value).toBe("10");
    expect(mock.mutations).toEqual([]);
    expect(
      mock.hooks.filter(item => item.path === "staffCalls.availability")
    ).toEqual([]);
  });

  it("locks pending requests, retains recovery after remount and retries the same UUID and payload", async () => {
    let reject!: (error: Error) => void;
    mock.booking = () =>
      new Promise((_resolve, no) => {
        reject = no;
      });
    await render(book());
    await ready();
    await click("Review booking");
    await click("Confirm booking");
    expect(field("Call host").closest("fieldset")?.disabled).toBe(true);
    expect(findButton("Close booking")?.disabled).toBe(true);
    await submitDirectly();
    expect(mock.mutations).toHaveLength(1);
    const original = mock.mutations[0].input;
    await act(async () => {
      reject(new Error("Response lost"));
    });
    expect(container.textContent).toContain("Do not create another booking");
    expect(onBooked).not.toHaveBeenCalled();
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await render(book());
    expect(field("Call host").closest("fieldset")?.disabled).toBe(true);
    mock.booking = async () => {
      throw new Error("Still uncertain");
    };
    await click("Retry this booking request");
    expect(mock.mutations[1].input).toEqual(original);
    expect(localStorage.getItem("jlt-call-book:9")).toContain(
      original.requestId
    );
    await click("Check booking status");
    expect(mock.mutations[2]).toEqual({
      path: "staffCalls.reconcile",
      input: { requestId: original.requestId },
    });
    expect(onBooked).toHaveBeenCalledWith(41);
  });

  it("hides diary noise without losing the booking draft, then opens the actual confirmed call", async () => {
    mock.data["staffCalls.context"] = {
      ...context,
      provider: { connected: false, message: "UNRELATED OWN CALENDAR" },
    };
    await render(React.createElement(StaffCalls));
    expect(field("Diary view")).toBeTruthy();
    expect(container.textContent).not.toContain("UNRELATED OWN CALENDAR");
    await click("Book a call");
    expect(container.textContent).not.toMatch(
      /Diary view|Call focus|Select authorised hosts|Call reports|Open legacy holidays/
    );
    await ready();
    mock.errors["staffCalls.diary"] = {
      message: "Diary temporarily unavailable",
    };
    await render(React.createElement(StaffCalls));
    expect(field("Required call reason").value).toBe("business_review");
    expect(container.textContent).not.toContain(
      "Diary temporarily unavailable"
    );
    await click("Review booking");
    await click("Confirm booking");
    expect(
      container.querySelector('[aria-label="Book a private call"]')
    ).toBeNull();
    expect(
      container.querySelector('[aria-label="Actual call detail"]')?.textContent
    ).toBe("Call record #41");
  });

  it("restores diary filters when closing a booking", async () => {
    await render(React.createElement(StaffCalls));
    await change("Diary view", "week");
    await change("Call focus", "rebooking");
    await click("Book a call");
    await click("Close booking");
    expect(field("Diary view").value).toBe("week");
    expect(field("Call focus").value).toBe("rebooking");
  });
});
