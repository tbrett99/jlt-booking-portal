// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import type { AppRouter } from "../../../../server/routers";
import type { StaffCallAppointmentOption } from "@shared/staff-call-appointment-types";
import { STAFF_CALL_REASONS } from "@shared/staff-calls";
import { trpc } from "@/lib/trpc";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import BookCall from "./BookCall";
import SelfBookCall from "./SelfBookCall";
import SelfCallScheduling from "./SelfCallScheduling";
import { localZone } from "./CallUI";
import { appointmentLabel, fixedDuration } from "./appointmentTypes";

const KIRSTY: StaffCallAppointmentOption[] = [
  { key: "custom_sen", label: "SEN support Chat 1:1", durationMinutes: 15 },
  {
    key: "custom_wellness",
    label: "Confidential Wellness Support Call 1:1",
    durationMinutes: 30,
  },
  {
    key: "custom_quick",
    label: "Support quick questions 1:1",
    durationMinutes: 15,
  },
  {
    key: "custom_training",
    label: "Training Academy - Mandatory Sign Off Face to Face Meeting 1:1",
    durationMinutes: 30,
  },
];
const FORTY_FIVE: StaffCallAppointmentOption[] = [
  {
    key: "custom_extended",
    label: "Extended support",
    durationMinutes: 45,
    description: "Time to talk through next steps.",
  },
];
const context = {
  actorId: 9,
  canManage: true,
  canViewTeam: true,
  reasons: [...STAFF_CALL_REASONS],
  provider: { connected: true, message: "Connected" },
};
let root: Root, container: HTMLDivElement, query: QueryClient;
let client: ReturnType<typeof trpc.createClient>;
let current: React.ReactNode;
let hosts: {
  id: number;
  name: string;
  appointmentTypes?: StaffCallAppointmentOption[];
}[];
let calls: { path: string; input: any; type: string }[];
let checkStatus: string;
let wrongSlots: boolean;
const network = vi.fn(() => {
  throw new Error("External network forbidden");
});
const actor = {
  id: 9,
  role: "super_admin",
  isActive: true,
  mustChangePassword: false,
  portalStatus: "active",
  readOnly: false,
};
async function flush(action = () => {}) {
  await act(async () => {
    action();
    await new Promise(resolve => setTimeout(resolve, 10));
  });
}
function tree() {
  return React.createElement(
    trpc.Provider,
    { client, queryClient: query },
    React.createElement(
      QueryClientProvider,
      { client: query },
      React.createElement(
        PortalSessionContext.Provider,
        { value: { locked: false, retainedUser: null } },
        current
      )
    )
  );
}
async function render(node: React.ReactNode) {
  current = node;
  await flush(() => root.render(tree()));
  await flush();
}
async function staff() {
  await render(
    React.createElement(BookCall, {
      context: context as any,
      hosts,
      initialHostId: 660,
      close: vi.fn(),
      onBooked: vi.fn(),
    })
  );
}
async function self(token?: string) {
  await render(
    React.createElement(SelfBookCall, {
      actorId: 9,
      hosts,
      initialHostId: 660,
      hostRevision: 1,
      bookingLinkToken: token,
      close: vi.fn(),
      onBooked: vi.fn(),
    })
  );
}
async function until(test: () => boolean) {
  for (let i = 0; i < 40 && !test(); i++) await flush();
  expect(test()).toBe(true);
}
function button(text: string) {
  const node = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find(node => node.textContent?.trim() === text);
  expect(node, text).toBeTruthy();
  return node!;
}
async function click(text: string) {
  await flush(() => button(text).click());
}
function field(label: string) {
  const node = [...container.querySelectorAll("label")]
    .find(node => node.querySelector("span")?.textContent === label)
    ?.querySelector<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >("input,select,textarea");
  expect(node, label).toBeTruthy();
  return node!;
}
async function change(label: string, value: string) {
  const node = field(label),
    proto =
      node instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : node instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
  await flush(() => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value);
    node.dispatchEvent(
      new Event(node instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
    if (!(node instanceof HTMLSelectElement))
      node.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function radios() {
  return [
    ...container.querySelectorAll<HTMLInputElement>(
      '[aria-label="Call type"] input[type="radio"]'
    ),
  ];
}
async function type(key: string) {
  await flush(() =>
    container
      .querySelector<HTMLInputElement>(`input[type="radio"][value="${key}"]`)!
      .click()
  );
}
async function chooseAgent() {
  await until(
    () => !!container.querySelector('[aria-label="Selected agents"]')
  );
  const label = [...container.querySelectorAll("label")].find(node =>
    node.textContent?.trim().endsWith("· #3")
  );
  expect(label).toBeTruthy();
  await flush(() => label!.querySelector<HTMLInputElement>("input")!.click());
}
async function time() {
  await until(
    () =>
      !!container.querySelector(
        '[aria-label="Available appointment times"] button'
      )
  );
  await flush(() =>
    container
      .querySelector<HTMLButtonElement>(
        '[aria-label="Available appointment times"] button'
      )!
      .click()
  );
}
async function directSubmit() {
  await flush(() =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  );
}
const writes = () => calls.filter(call => call.type === "mutation");

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", network);
  network.mockClear();
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-11T12:00:00Z"));
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/admin/staff-calls");
  hosts = [
    { id: 660, name: "Kirsty", appointmentTypes: structuredClone(KIRSTY) },
    { id: 9, name: "Matt" },
  ];
  calls = [];
  checkStatus = "available";
  wrongSlots = false;
  const link: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable(observer => {
        calls.push({ path: op.path, input: op.input, type: op.type });
        Promise.resolve()
          .then(() => {
            const input = op.input as any;
            if (op.path === "auth.me") return actor;
            if (op.path === "staffCalls.agents")
              return {
                items: [{ id: 3, name: "Exact Agent" }],
                nextCursor: null,
              };
            if (op.path === "staffCalls.selfBookingHosts") return hosts;
            if (
              op.path === "staffCalls.availability" ||
              op.path === "staffCalls.selfAvailability"
            ) {
              const option = hosts
                .find(host => host.id === input.hostUserId)
                ?.appointmentTypes?.find(
                  type => type.key === input.appointmentType
                );
              const minutes = wrongSlots
                ? 30
                : (option?.durationMinutes ??
                  (input.appointmentType === "orbit_support" ||
                  input.appointmentType === "development"
                    ? 30
                    : 15));
              const startAt = new Date("2026-12-15T10:00:00Z");
              return {
                connected: true,
                message: "Verified",
                slots: [
                  {
                    startAt,
                    endAt: new Date(+startAt + minutes * 60_000),
                    capacity: 1,
                  },
                ],
              };
            }
            if (op.path === "staffCalls.checkAdHoc")
              return {
                ...input,
                actorId: actor.id,
                checkedAt: new Date(Date.now()),
                status: checkStatus,
                message: "Synthetic interval check",
              };
            if (op.type === "mutation")
              return {
                requestId: input.requestId,
                callId: 41,
                state: "succeeded",
                status: "booked",
                message: "Confirmed",
              };
            throw new Error(`Unexpected RPC ${op.path}`);
          })
          .then(
            data => {
              observer.next({ result: { data } });
              observer.complete();
            },
            error => observer.error(TRPCClientError.from(error))
          );
        return () => {};
      });
  client = trpc.createClient({ links: [link] });
  query = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await flush(() => root.unmount());
  query.clear();
  container.remove();
  expect(network).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("host-specific appointment catalogues in the real DOM", () => {
  it.each(["staff", "self"])(
    "shows Kirsty's four types and switches to Matt's unchanged three in %s booking",
    async flow => {
      await (flow === "staff" ? staff() : self());
      expect(radios().map(node => node.value)).toEqual(
        KIRSTY.map(type => type.key)
      );
      expect(radios().map(node => node.getAttribute("aria-label"))).toEqual(
        KIRSTY.map(type => `${type.label} · ${type.durationMinutes} minutes`)
      );
      expect(radios().find(node => node.checked)?.value).toBe("custom_sen");
      expect(container.textContent).not.toMatch(
        /Accountability|Orbit support|Development/
      );
      await type("custom_training");
      await change("Call host", "9");
      expect(radios().map(node => node.value)).toEqual([
        "support",
        "accountability",
        "orbit_support",
      ]);
      expect(radios().find(node => node.checked)?.value).toBe("support");
      expect(container.textContent).not.toMatch(
        /SEN support|Confidential Wellness|Mandatory Sign Off/
      );
      await change("Call host", "660");
      expect(radios().find(node => node.checked)?.value).toBe("custom_sen");
      expect(writes()).toEqual([]);
    }
  );

  it.each(["staff", "self"])(
    "does not fall back to Matt for an explicit empty catalogue in %s booking",
    async flow => {
      hosts[0].appointmentTypes = [];
      await (flow === "staff" ? staff() : self());
      expect(radios()).toHaveLength(0);
      expect(container.textContent).toContain("No call types are available");
      expect(container.textContent).not.toMatch(/Accountability|Orbit support/);
      expect(
        calls.filter(call => /Availability|availability/.test(call.path))
      ).toEqual([]);
      expect(writes()).toEqual([]);
    }
  );

  it("uses a custom 45-minute option for staff manual timing and invalidates overlap consent after a server catalogue change", async () => {
    hosts[0].appointmentTypes = structuredClone(FORTY_FIVE);
    checkStatus = "confirmation_required";
    await staff();
    await chooseAgent();
    await change("Required call reason", "onboarding");
    await flush(() =>
      (field("Book an ad-hoc call") as HTMLInputElement).click()
    );
    await change(`Ad-hoc date (${localZone()})`, "2026-12-15");
    await change(`Ad-hoc time (${localZone()})`, "10:00");
    expect(container.textContent).toContain("Manual 1:1 time · 45 minutes");
    await click("Check time");
    await until(() =>
      container.textContent!.includes("I understand this may overlap")
    );
    await flush(() =>
      (
        field(
          "I understand this may overlap an existing appointment"
        ) as HTMLInputElement
      ).click()
    );
    await click("Review booking");
    expect(
      container.querySelector('[aria-label="Review booking"]')
    ).toBeTruthy();
    const input = calls.find(
      call => call.path === "staffCalls.checkAdHoc"
    )!.input;
    expect(+input.endAt - +input.startAt).toBe(45 * 60_000);
    expect(input).not.toHaveProperty("appointmentLabel");
    expect(input).not.toHaveProperty("eventTypeId");
    hosts = [
      {
        ...hosts[0],
        appointmentTypes: [
          { ...FORTY_FIVE[0], label: "Server-renamed support" },
        ],
      },
      hosts[1],
    ];
    await staff();
    expect(container.querySelector('[aria-label="Review booking"]')).toBeNull();
    expect(container.textContent).not.toContain(
      "I understand this may overlap"
    );
    expect(button("Review booking").disabled).toBe(true);
    await directSubmit();
    expect(writes()).toEqual([]);
  });

  it.each(["staff", "self"])(
    "clears a reviewed slot on a server-only label change in %s booking",
    async flow => {
      hosts[0].appointmentTypes = structuredClone(FORTY_FIVE);
      await (flow === "staff" ? staff() : self());
      if (flow === "staff") await chooseAgent();
      await change(
        flow === "staff" ? "Required call reason" : "Call reason",
        "onboarding"
      );
      await time();
      await click(flow === "staff" ? "Review booking" : "Review my booking");
      hosts = [
        {
          ...hosts[0],
          appointmentTypes: [
            { ...FORTY_FIVE[0], description: "Updated by server" },
          ],
        },
        hosts[1],
      ];
      await (flow === "staff" ? staff() : self());
      expect(
        container.querySelector(
          flow === "staff"
            ? '[aria-label="Review booking"]'
            : '[aria-label="Review my booking"]'
        )
      ).toBeNull();
      expect(
        button(flow === "staff" ? "Review booking" : "Review my booking")
          .disabled
      ).toBe(true);
      expect(
        container.querySelector('[aria-label="Booking summary"]')?.textContent
      ).toContain("Choose an available time");
      await directSubmit();
      expect(writes()).toEqual([]);
    }
  );

  it("filters wrong-duration slots and submits a custom 45-minute self booking using only its stable key and existing token", async () => {
    hosts[0].appointmentTypes = structuredClone(FORTY_FIVE);
    wrongSlots = true;
    const token = "a".repeat(43);
    await self(token);
    await flush();
    expect(
      container.querySelector(
        '[aria-label="Available appointment times"] button'
      )
    ).toBeNull();
    wrongSlots = false;
    await click("Re-check availability");
    await time();
    await change("Call reason", "onboarding");
    await click("Review my booking");
    await click("Confirm my booking");
    expect(writes()).toHaveLength(1);
    const input = writes()[0].input;
    expect(input).toMatchObject({
      hostUserId: 660,
      appointmentType: "custom_extended",
      bookingLinkToken: token,
    });
    expect(+input.endAt - +input.startAt).toBe(45 * 60_000);
    expect(Object.keys(input).sort()).toEqual([
      "appointmentType",
      "bookingLinkToken",
      "endAt",
      "hostUserId",
      "reasonKey",
      "requestId",
      "startAt",
    ]);
    expect(JSON.stringify(localStorage)).not.toContain(token);
    expect(JSON.stringify(sessionStorage)).not.toContain(token);
  });

  it("retains the immutable server label and duration when the host has renamed its current catalogue", async () => {
    hosts[0].appointmentTypes = [
      {
        key: "custom_extended",
        label: "Current renamed label",
        durationMinutes: 45,
      },
    ];
    const call = {
      id: 41,
      hostUserId: 660,
      format: "one_to_one",
      status: "booked",
      version: 1,
      startAt: new Date("2026-12-15T10:00:00Z"),
      endAt: new Date("2026-12-15T10:45:00Z"),
      appointmentType: "custom_extended",
      appointmentLabel: "Original retained label",
      appointmentDurationMinutes: 45,
    };
    await render(
      React.createElement(SelfCallScheduling, {
        actorId: 9,
        call: call as any,
        refresh: vi.fn(),
      })
    );
    await click("Reschedule my call");
    expect(container.textContent).toContain(
      "Original retained label · 45 minutes"
    );
    expect(container.textContent).not.toContain("Current renamed label");
    await time();
    await click("Review my new time");
    await click("Confirm my new time");
    expect(writes()[0].path).toBe("staffCalls.selfReschedule");
    expect(+writes()[0].input.endAt - +writes()[0].input.startAt).toBe(
      45 * 60_000
    );
  });

  it("fails closed for custom helpers without authoritative options", () => {
    const slot = {
      startAt: new Date("2026-12-15T10:00:00Z"),
      endAt: new Date("2026-12-15T10:45:00Z"),
    };
    expect(fixedDuration(slot, "custom_extended")).toBe(false);
    expect(appointmentLabel("custom_extended")).toBe("Call type unavailable");
    expect(fixedDuration(slot, "custom_extended", FORTY_FIVE)).toBe(true);
  });
});
