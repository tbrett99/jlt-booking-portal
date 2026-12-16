// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  user: {
    id: 3,
    role: "agent",
    isActive: true,
    mustChangePassword: false,
    portalStatus: "active",
  } as any,
  hosts: [{ id: 9, name: "Host Nine" }] as { id: number; name: string }[],
  reads: [] as { path: string; input: any }[],
  mutations: [] as { path: string; input: any }[],
  load: {} as Record<string, (input: any) => Promise<any>>,
  mutate: undefined as undefined | ((path: string, input: any) => Promise<any>),
  mine: { actorId: 3, items: [], nextCursor: null } as any,
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: mock.user, loading: false }),
}));
vi.mock("@/lib/trpc", () => {
  const proxy = (parts: string[] = []): any =>
    new Proxy(() => undefined, {
      get: (_target, property: string) => {
        if (property === "useUtils") return () => ({ client: proxy() });
        if (property === "query")
          return async (input: any) => {
            const path = parts.join(".");
            mock.reads.push({ path, input });
            if (mock.load[path]) return mock.load[path](input);
            if (path === "staffCalls.selfBookingHosts") return mock.hosts;
            if (path === "staffCalls.mine") return mock.mine;
            if (path === "staffCalls.selfAvailability")
              return {
                connected: true,
                slots: [
                  {
                    startAt: new Date("2026-12-10T10:00:00Z"),
                    endAt: new Date(
                      `2026-12-10T10:${input.appointmentType === "orbit_support" ? "30" : "15"}:00Z`
                    ),
                    capacity: 1,
                  },
                ],
              };
            throw new Error(`Unexpected RPC read: ${path}`);
          };
        if (property === "useMutation")
          return () => ({
            mutateAsync: async (input: any) => {
              const path = parts.join(".");
              mock.mutations.push({ path, input });
              if (mock.mutate) return mock.mutate(path, input);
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

import AgentCalls from "@/pages/agent/AgentCalls";
import SelfBookCall from "./SelfBookCall";
import { callTime, localZone } from "./CallUI";

let container: HTMLDivElement;
let root: Root;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
async function render(element = React.createElement(AgentCalls)) {
  await act(async () => {
    root.render(element);
    await flush();
  });
}
function button(text: string) {
  const item = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find(candidate => candidate.textContent?.trim() === text);
  expect(item, text).toBeTruthy();
  return item!;
}
async function click(text: string) {
  await act(async () => {
    button(text).click();
    await flush();
  });
}
function field(label: string) {
  const item = [...container.querySelectorAll("label")]
    .find(candidate => candidate.querySelector("span")?.textContent === label)
    ?.querySelector<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >("input,select,textarea");
  expect(item, label).toBeTruthy();
  return item!;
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
    await flush();
  });
}
async function chooseType(type: string) {
  const radio = container.querySelector<HTMLInputElement>(
    `input[type="radio"][value="${type}"]`
  );
  expect(radio).toBeTruthy();
  await act(async () => {
    radio!.click();
    await flush();
  });
}
async function chooseTime() {
  const section = container.querySelector(
    '[aria-label="Choose an available time"]'
  );
  const time = [
    ...(section?.querySelectorAll<HTMLButtonElement>("button[aria-pressed]") ??
      []),
  ].find(candidate => !candidate.closest('[aria-label="Choose a day"]'));
  expect(time, "a provider-returned time").toBeTruthy();
  await act(async () => {
    time!.click();
    await flush();
  });
}
async function ready() {
  await chooseTime();
  await change(field("Call reason"), "onboarding");
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => {
    resolve = yes;
  });
  return { promise, resolve };
}
beforeEach(() => {
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mock.user = {
    id: 3,
    role: "agent",
    isActive: true,
    mustChangePassword: false,
    portalStatus: "active",
  };
  mock.hosts = [{ id: 9, name: "Host Nine" }];
  mock.reads = [];
  mock.mutations = [];
  mock.load = {};
  mock.mutate = undefined;
  mock.mine = { actorId: 3, items: [], nextCursor: null };
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected real network request");
    })
  );
  window.history.replaceState(null, "", "/my-calls?book=1");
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

describe("agent booking workspace", () => {
  it.each(["custom_wellness", "support"])(
    "shows the original saved %s label and duration in own-call details",
    async appointmentType => {
      window.history.replaceState(null, "", "/my-calls");
      const call = {
        id: 77,
        hostUserId: 9,
        hostName: "Kirsty",
        format: "one_to_one",
        appointmentType,
        appointmentLabel: "Original saved support name",
        appointmentDurationMinutes: 15,
        reasonKey: "onboarding",
        status: "booked",
        version: 1,
        startAt: new Date("2026-12-12T10:00:00Z"),
        endAt: new Date("2026-12-12T10:15:00Z"),
        meetingUrl: null,
        participantCount: 1,
      };
      mock.mine = { actorId: 3, items: [call], nextCursor: null };
      mock.load["staffCalls.get"] = async () => ({
        call,
        participants: [
          {
            agentId: 3,
            status: "active",
            attendance: "not_recorded",
            sharedAt: null,
            sharedSummary: null,
          },
        ],
      });
      await render();
      await click("Open call #77");
      const header = container.querySelector("header");
      expect(header?.textContent).toContain("Host: Kirsty");
      expect(header?.textContent).toContain(
        "Original saved support name · 15 minutes"
      );
      expect(header?.textContent).not.toContain("Call type unavailable");
      expect(
        mock.reads.some(
          read => read.path === "staffCalls.get" && read.input.callId === 77
        )
      ).toBe(true);
      expect(mock.mutations).toEqual([]);
    }
  );
  it.each(["admin", "super_admin"])(
    "explains the %s Agent View preview without mounting own-call RPCs",
    async role => {
      mock.user.role = role;
      await render();
      expect(container.textContent).toContain("Agent booking preview");
      expect(container.textContent).toContain(
        "active agent account is required to book for yourself"
      );
      expect(container.textContent).toContain(
        "Agent View does not sign you in as an agent"
      );
      expect(container.textContent).toContain("Staff Call Diaries");
      expect(mock.reads).toEqual([]);
      expect(mock.mutations).toEqual([]);
      expect(container.querySelector("form")).toBeNull();
    }
  );

  it("offers exactly three accessible type cards and defaults only a returned single host", async () => {
    await render();
    expect(field("Call host").value).toBe("9");
    const radios = [
      ...container.querySelectorAll<HTMLInputElement>(
        '[aria-label="Call type"] input[type="radio"]'
      ),
    ];
    expect(radios.map(radio => radio.value)).toEqual([
      "support",
      "accountability",
      "orbit_support",
    ]);
    expect(radios.map(radio => radio.closest("label")!.textContent)).toEqual([
      expect.stringContaining("Support quick questions 1:1 · 15 minutes"),
      expect.stringContaining(
        "Accountability & motivational support · 15 minutes"
      ),
      expect.stringContaining(
        "Orbit support & enquiry/booking help · 30 minutes"
      ),
    ]);
    expect(container.querySelector('input[value="development"]')).toBeNull();
    for (const label of [
      "1. Choose your call",
      "2. Help your host prepare",
      "3. Find a time",
      "4. Review & confirm",
    ])
      expect(container.querySelector(`[aria-label="${label}"]`)).toBeTruthy();
    const preparation = container.querySelector('section[aria-label="2. Help your host prepare"]')!;
    expect(field("Call reason").closest("section")).toBe(preparation);
    expect(field("What would you like help with?").closest("section")).toBe(preparation);
    const timePicker = container.querySelector('section[aria-label="Choose an available time"]');
    expect(timePicker).toBeTruthy();
    expect(timePicker!.parentElement?.closest("section")?.getAttribute("aria-label")).toBe("3. Find a time");
    expect(container.textContent).toContain("signed-in Portal account");
    expect(
      container.querySelector(
        'input[type="email"],input[type="number"],input[type="datetime-local"]'
      )
    ).toBeNull();
    expect(
      mock.reads.some(({ path }) =>
        /staffCalls\.(agents|hosts|context|diary)$/.test(path)
      )
    ).toBe(false);
    expect(mock.mutations).toEqual([]);
  });

  it("does not select an unknown linked host when several returned hosts are eligible", async () => {
    mock.hosts.push({ id: 10, name: "Other Host" });
    window.history.replaceState(null, "", "/my-calls?hostId=649&book=1");
    await render();
    expect(field("Call host").value).toBe("");
    expect(container.textContent).toContain("Linked host unavailable");
    expect(
      mock.reads.some(({ path }) => path === "staffCalls.selfAvailability")
    ).toBe(false);
    expect(mock.mutations).toEqual([]);
  });

  it.each([
    ["support", 15],
    ["accountability", 15],
    ["orbit_support", 30],
  ] as const)(
    "reviews before confirming %s and retains fixed %s-minute server-identity payloads",
    async (type, minutes) => {
      const onBooked = vi.fn();
      await render(
        React.createElement(SelfBookCall, {
          actorId: 3,
          hosts: mock.hosts,
          hostRevision: 1,
          close: vi.fn(),
          onBooked,
        })
      );
      await chooseType(type);
      await ready();
      const summary = container.querySelector(
        '[aria-label="Booking summary"]'
      )!;
      expect(summary.textContent).toContain("Host Nine");
      expect(summary.textContent).toContain(localZone());
      expect(summary.textContent).toContain(callTime("2026-12-10T10:00:00Z"));
      // Even a direct submit must first enter review, never send a booking.
      await act(async () => {
        container
          .querySelector("form")!
          .dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true })
          );
      });
      expect(mock.mutations).toEqual([]);
      expect(
        container.querySelector('[aria-label="Review my booking"]')
      ).toBeTruthy();
      await click("Confirm my booking");
      expect(onBooked).toHaveBeenCalledTimes(1);
      expect(mock.mutations).toHaveLength(1);
      const { path, input } = mock.mutations[0];
      expect(path).toBe("staffCalls.selfBook");
      expect(input).toMatchObject({
        hostUserId: 9,
        appointmentType: type,
        reasonKey: "onboarding",
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      });
      expect(Object.keys(input).sort()).toEqual([
        "appointmentType",
        "endAt",
        "hostUserId",
        "reasonKey",
        "requestId",
        "startAt",
      ]);
      expect(+input.endAt - +input.startAt).toBe(minutes * 60_000);
    }
  );

  it("resets review after agenda, reason, type, host and day changes and withholds stale summary times", async () => {
    mock.hosts.push({ id: 10, name: "Other Host" });
    window.history.replaceState(null, "", "/my-calls?hostId=9&book=1");
    await render();
    await ready();
    await click("Review my booking");
    await change(field("What would you like help with?"), "Next steps please");
    expect(
      container.querySelector('[aria-label="Review my booking"]')
    ).toBeNull();
    await click("Review my booking");
    await change(field("Call reason"), "other");
    expect(
      container.querySelector('[aria-label="Review my booking"]')
    ).toBeNull();
    await click("Review my booking");
    await chooseType("accountability");
    expect(button("Review my booking").disabled).toBe(true);
    expect(
      container.querySelector('[aria-label="Booking summary"]')?.textContent
    ).toContain("Choose an available time");
    await chooseTime();
    await click("Review my booking");
    await change(field("Call host"), "10");
    expect(button("Review my booking").disabled).toBe(true);
    await chooseTime();
    await click("Review my booking");
    await change(field(`Slot date (${localZone()})`), "2026-12-11");
    expect(button("Review my booking").disabled).toBe(true);
    expect(
      container.querySelector('[aria-label="Review my booking"]')
    ).toBeNull();
    expect(mock.mutations).toEqual([]);
  });

  it("hides list controls while booking and restores the actual own list after confirmed success", async () => {
    window.history.replaceState(null, "", "/my-calls");
    await render();
    expect(
      container.querySelector('[aria-label="Your existing appointments"]')
    ).toBeTruthy();
    await click("Book a call");
    expect(
      container.querySelector('[aria-label="Your existing appointments"]')
    ).toBeNull();
    expect(
      mock.reads.filter(({ path }) => path === "staffCalls.mine")
    ).toHaveLength(1);
    await ready();
    await click("Review my booking");
    await click("Confirm my booking");
    expect(container.querySelector('[aria-label="Book my call"]')).toBeNull();
    expect(
      container.querySelector('[aria-label="Your existing appointments"]')
    ).toBeTruthy();
    expect(container.textContent).toContain(
      "No appointments in this date range"
    );
    expect(
      mock.reads.filter(({ path }) => path === "staffCalls.mine")
    ).toHaveLength(2);
  });

  it("keeps pending and uncertain requests locked and visible, then reconciles the same reference without replay", async () => {
    const pending = deferred<any>();
    mock.mutate = (path, input) =>
      path === "staffCalls.selfBook"
        ? pending.promise
        : Promise.resolve({
            requestId: input.requestId,
            callId: 41,
            state: "pending",
            message: "Still checking",
          });
    await render();
    await ready();
    await change(field("What would you like help with?"), "PRIVATE AGENDA");
    await click("Review my booking");
    await click("Confirm my booking");
    expect(button("Close booking").disabled).toBe(true);
    expect(field("Call host").closest("fieldset")?.disabled).toBe(true);
    expect(
      container.querySelector('[aria-label="Your existing appointments"]')
    ).toBeNull();
    const requestId = mock.mutations[0].input.requestId;
    await act(async () => {
      pending.resolve({
        requestId,
        state: "pending",
        message: "Calendar status uncertain",
      });
      await flush();
    });
    expect(container.textContent).toContain("Do not create another booking");
    expect(container.textContent).not.toContain("Booking update confirmed");
    expect(sessionStorage.getItem("jlt-self-call-book:3")).toContain(requestId);
    expect(sessionStorage.getItem("jlt-self-call-book:3")).not.toContain(
      "PRIVATE AGENDA"
    );
    expect(localStorage.length).toBe(0);
    await click("Close booking");
    await click("Book a call");
    expect(container.textContent).toContain(
      "Check this booking before continuing"
    );
    expect(mock.mutations).toHaveLength(1);
    await click("Check booking status");
    expect(mock.mutations[1]).toEqual({
      path: "staffCalls.selfReconcile",
      input: { requestId },
    });
    expect(
      mock.mutations.filter(({ path }) => path === "staffCalls.selfBook")
    ).toHaveLength(1);
  });

  it("never exposes another account's list or recovery reference", async () => {
    sessionStorage.setItem(
      "jlt-self-call-book:3",
      JSON.stringify({ payload: { requestId: "PRIVATE OLD REFERENCE" } })
    );
    mock.user.id = 4;
    mock.mine = {
      actorId: 3,
      items: [{ id: 41, hostName: "PRIVATE OLD HOST" }],
      nextCursor: null,
    };
    await render();
    expect(container.textContent).not.toMatch(
      /PRIVATE OLD REFERENCE|PRIVATE OLD HOST/
    );
    await click("Close booking");
    expect(container.textContent).not.toContain("PRIVATE OLD HOST");
    expect(mock.mutations).toEqual([]);
  });
});
