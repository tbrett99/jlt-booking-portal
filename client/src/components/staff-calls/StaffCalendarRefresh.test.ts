// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppRouter } from "../../../../server/routers";
import type { StaffCalendarSettingsDto } from "@shared/staff-calendar-settings";
import { STAFF_CALL_REASONS } from "@shared/staff-calls";
import { trpc } from "@/lib/trpc";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import StaffCalls from "@/pages/staff/StaffCalls";
import { localZone } from "./CallUI";

const KIRSTY = [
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
const actor = {
  id: 9,
  role: "super_admin",
  isActive: true,
  mustChangePassword: false,
  portalStatus: "active",
  readOnly: false,
};
function fixture(): StaffCalendarSettingsDto {
  return {
    actorId: actor.id,
    revision: 4,
    hosts: [
      {
        hostUserId: 660,
        name: "Kirsty",
        mode: "public",
        source: "portal",
        configured: true,
        hasApiKey: true,
        expectedCalUserId: 6600,
        oneToOneEventTypeId: null,
        oneToOneDurationMinutes: 15,
        developmentEventTypeId: null,
        accountabilityEventTypeId: null,
        orbitSupportEventTypeId: null,
        bookingPath: "/my-calls?hostId=660&book=1",
        appointmentTypes: KIRSTY.map((type, index) => ({
          ...type,
          key: type.key as `custom_${string}`,
          eventTypeId: 66001 + index,
        })),
      },
    ],
    discovery: { eventTypeIds: [], eventSlugs: ["jlt-discovery"] },
  };
}
function publicHosts() {
  return [
    {
      id: 660,
      name: "Kirsty",
      appointmentTypes: dto.hosts[0].appointmentTypes!.map(
        ({ eventTypeId: _eventTypeId, ...type }) => type
      ),
    },
    { id: 9, name: "Matt" },
  ];
}
function deferred<T = any>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
let root: Root, container: HTMLDivElement, query: QueryClient;
let client: ReturnType<typeof trpc.createClient>;
let dto: StaffCalendarSettingsDto;
let calls: { path: string; input: any; type: string }[];
let handlers: Record<string, (input: any) => any>;
let afterSave: () => void;
const network = vi.fn(() => {
  throw new Error("External network forbidden");
});
async function flush(action = () => {}) {
  await act(async () => {
    action();
    await new Promise(resolve => setTimeout(resolve, 10));
  });
}
async function until(test: () => boolean) {
  for (let i = 0; i < 50 && !test(); i++) await flush();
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
  const node = field(label);
  const proto =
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
function booking() {
  return container.querySelector('[aria-label="Book a private call"]')!;
}
function review() {
  return container.querySelector('[aria-label="Review booking"]');
}
function radios() {
  return [
    ...booking().querySelectorAll<HTMLInputElement>(
      '[aria-label="Call type"] input[type="radio"]'
    ),
  ];
}
async function chooseTime() {
  await until(
    () =>
      !!booking().querySelector(
        '[aria-label="Available appointment times"] button'
      )
  );
  await flush(() =>
    booking()
      .querySelector<HTMLButtonElement>(
        '[aria-label="Available appointment times"] button'
      )!
      .click()
  );
}
async function submitBooking() {
  await flush(() =>
    booking()
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  );
}
const bookWrites = () => calls.filter(call => call.path === "staffCalls.book");
const reads = (path: string) => calls.filter(call => call.path === path);
async function openWorkspace() {
  await flush(() =>
    root.render(
      React.createElement(
        trpc.Provider,
        { client, queryClient: query },
        React.createElement(
          QueryClientProvider,
          { client: query },
          React.createElement(
            PortalSessionContext.Provider,
            { value: { locked: false, retainedUser: null } },
            React.createElement(StaffCalls)
          )
        )
      )
    )
  );
  await until(
    () => !!container.querySelector('[aria-label="Book a private call"]')
  );
  await change("Call host", "660");
  await change("Required call reason", "onboarding");
  await until(() => booking().textContent!.includes("Remove Exact Agent · #3"));
  await click("Calendar settings");
  await until(
    () => !!container.querySelector('[aria-label="Calendar settings"] table')
  );
  await change("Staff host · new or edit", "660");
}
async function reviewedSlot() {
  await chooseTime();
  await click("Review booking");
  expect(review()).toBeTruthy();
}
async function reviewedAdHoc() {
  await flush(() => (field("Book an ad-hoc call") as HTMLInputElement).click());
  await change(`Ad-hoc date (${localZone()})`, "2026-12-15");
  await change(`Ad-hoc time (${localZone()})`, "10:00");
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
  expect(review()).toBeTruthy();
}
async function saveEventOnly() {
  await change("Call type 1 Cal.com event ID", "66999");
  await click("Save host calendar");
  await until(() =>
    container.textContent!.includes("Host calendar settings saved.")
  );
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", network);
  network.mockClear();
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-11T12:00:00Z"));
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/admin/staff-calls?agentId=3");
  dto = fixture();
  calls = [];
  handlers = {};
  afterSave = () => {};
  const link: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable(observer => {
        calls.push({ path: op.path, input: op.input, type: op.type });
        Promise.resolve()
          .then(() => {
            const input = op.input as any;
            if (handlers[op.path]) return handlers[op.path](input);
            if (op.path === "auth.me") return actor;
            if (op.path === "staffCalls.context")
              return {
                actorId: actor.id,
                canManage: true,
                canViewTeam: true,
                reasons: [...STAFF_CALL_REASONS],
                provider: { connected: true, message: "Connected" },
              };
            if (op.path === "staffCalls.hosts")
              return structuredClone(publicHosts());
            if (op.path === "staffCalls.diary")
              return { items: [], nextCursor: null };
            if (op.path === "staffCalls.agents")
              return {
                items: [{ id: 3, name: "Exact Agent" }],
                nextCursor: null,
              };
            if (op.path === "staffCalls.availability") {
              const minutes =
                publicHosts()
                  .find(host => host.id === input.hostUserId)
                  ?.appointmentTypes?.find(
                    type => type.key === input.appointmentType
                  )?.durationMinutes ?? 15;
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
                status: "confirmation_required",
                message: "Synthetic overlap check",
              };
            if (op.path === "staffCalendarSettings.list")
              return structuredClone(dto);
            if (op.path === "staffCalendarSettings.shareLink")
              return {
                actorId: actor.id,
                hostUserId: input.hostUserId,
                revision: dto.revision,
                mode: "public",
                bookingPath: `/my-calls?hostId=${input.hostUserId}&book=1`,
              };
            if (op.path === "staffCalendarSettings.save") {
              dto = {
                ...dto,
                revision: dto.revision + 1,
                hosts: dto.hosts.map(host =>
                  host.hostUserId === input.hostUserId
                    ? { ...host, ...input }
                    : host
                ),
              };
              afterSave();
              return structuredClone(dto);
            }
            if (op.type === "mutation")
              throw new Error("Synthetic response lost after dispatch");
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

describe("mounted settings → staff workspace → real booking refresh", () => {
  it.each(["slot", "ad-hoc"])(
    "invalidates a reviewed %s on an event-ID-only save even when all public option fields are identical",
    async mode => {
      await openWorkspace();
      await (mode === "slot" ? reviewedSlot() : reviewedAdHoc());
      const mounted = booking();
      const form = mounted.querySelector("form");
      const unchanged = structuredClone(publicHosts());
      const pending = deferred();
      const before = reads("staffCalls.hosts").length;
      afterSave = () => {
        handlers["staffCalls.hosts"] = () => pending.promise;
      };
      await saveEventOnly();
      expect(publicHosts()).toEqual(unchanged);
      expect(dto.hosts[0].appointmentTypes![0].eventTypeId).toBe(66999);
      expect(reads("staffCalls.hosts")).toHaveLength(before + 1);
      expect(booking()).toBe(mounted);
      expect(booking().querySelector("form")).toBe(form);
      expect(review()).toBeNull();
      expect(booking().textContent).toContain("Review is disabled until");
      expect(button("Review booking").disabled).toBe(true);
      expect(
        booking().querySelector('[aria-label="Booking summary"]')?.textContent
      ).toContain("Choose an available time");
      expect(booking().textContent).not.toContain(
        "I understand this may overlap"
      );
      await submitBooking();
      expect(bookWrites()).toEqual([]);
      const availabilityBefore = reads("staffCalls.availability").length;
      await flush(() => pending.resolve(unchanged));
      await until(
        () => !booking().textContent!.includes("Review is disabled until")
      );
      expect(booking().querySelector("form")).toBe(form);
      expect(review()).toBeNull();
      expect(button("Review booking").disabled).toBe(true);
      if (mode === "slot") {
        await until(
          () => reads("staffCalls.availability").length > availabilityBefore
        );
        await chooseTime();
      } else {
        expect(button("Check time").disabled).toBe(false);
        expect(booking().textContent).not.toContain(
          "I understand this may overlap"
        );
        await click("Check time");
        await until(() =>
          booking().textContent!.includes("I understand this may overlap")
        );
        expect(
          (
            field(
              "I understand this may overlap an existing appointment"
            ) as HTMLInputElement
          ).checked
        ).toBe(false);
        expect(button("Review booking").disabled).toBe(true);
        await flush(() =>
          (
            field(
              "I understand this may overlap an existing appointment"
            ) as HTMLInputElement
          ).click()
        );
      }
      await click("Review booking");
      expect(review()).toBeTruthy();
      expect(bookWrites()).toEqual([]);
    }
  );

  it.each(["slot", "ad-hoc"])(
    "invalidates the reviewed %s after a successful save even when the settings editor was closed mid-save",
    async mode => {
      await openWorkspace();
      await (mode === "slot" ? reviewedSlot() : reviewedAdHoc());
      const form = booking().querySelector("form");
      const saved = deferred();
      const fresh = deferred();
      const unchanged = structuredClone(publicHosts());
      handlers["staffCalendarSettings.save"] = async input => {
        await saved.promise;
        dto = {
          ...dto,
          revision: dto.revision + 1,
          hosts: dto.hosts.map(host => ({ ...host, ...input })),
        };
        return structuredClone(dto);
      };
      handlers["staffCalls.hosts"] = () => fresh.promise;
      const before = reads("staffCalls.hosts").length;
      await change("Call type 1 Cal.com event ID", "66999");
      await click("Save host calendar");
      await until(() => reads("staffCalendarSettings.save").length === 1);
      await click("Calendar settings");
      expect(
        container.querySelector('[aria-label="Calendar settings"]')
      ).toBeNull();
      await flush(() => saved.resolve(undefined));
      await flush();
      expect(dto.hosts[0].appointmentTypes![0].eventTypeId).toBe(66999);
      expect(publicHosts()).toEqual(unchanged);
      expect(reads("staffCalls.hosts")).toHaveLength(before + 1);
      expect(booking().querySelector("form")).toBe(form);
      expect(review()).toBeNull();
      expect(button("Review booking").disabled).toBe(true);
      expect(booking().textContent).not.toContain(
        "I understand this may overlap"
      );
      await submitBooking();
      expect(bookWrites()).toEqual([]);
      await flush(() => fresh.resolve(unchanged));
      await until(
        () => !booking().textContent!.includes("Review is disabled until")
      );
      expect(review()).toBeNull();
      expect(button("Review booking").disabled).toBe(true);
      expect(bookWrites()).toEqual([]);
    }
  );

  it("does not refetch hosts after the whole workspace unmounts during a successful settings save", async () => {
    await openWorkspace();
    const saved = deferred();
    handlers["staffCalendarSettings.save"] = async () => {
      await saved.promise;
      return structuredClone(dto);
    };
    await change("Call type 1 Cal.com event ID", "66999");
    await click("Save host calendar");
    await until(() => reads("staffCalendarSettings.save").length === 1);
    const before = reads("staffCalls.hosts").length;
    await flush(() => root.render(null));
    await flush(() => saved.resolve(undefined));
    await flush();
    expect(reads("staffCalls.hosts")).toHaveLength(before);
    expect(bookWrites()).toEqual([]);
  });

  it("exposes newly configured catalogue choices only after the fresh hosts read and preserves Matt's legacy choices", async () => {
    await openWorkspace();
    await reviewedSlot();
    const form = booking().querySelector("form");
    const pending = deferred();
    afterSave = () => {
      handlers["staffCalls.hosts"] = () => pending.promise;
    };
    await change("Call type 1 name", "Updated SEN conversation");
    await click("Add call type");
    await change("Call type 5 name", "Extended mentoring");
    await change("Call type 5 duration (minutes)", "45");
    await change("Call type 5 Cal.com event ID", "66100");
    await click("Save host calendar");
    await until(() =>
      container.textContent!.includes("Host calendar settings saved.")
    );
    expect(radios()).toHaveLength(4);
    expect(radios()[0].getAttribute("aria-label")).toContain(KIRSTY[0].label);
    expect(booking().textContent).not.toContain("Extended mentoring");
    expect(review()).toBeNull();
    expect(button("Review booking").disabled).toBe(true);
    await flush(() => pending.resolve(structuredClone(publicHosts())));
    await until(() => radios().length === 5);
    expect(booking().querySelector("form")).toBe(form);
    expect(radios()[0].getAttribute("aria-label")).toBe(
      "Updated SEN conversation · 15 minutes"
    );
    expect(radios()[4].getAttribute("aria-label")).toBe(
      "Extended mentoring · 45 minutes"
    );
    expect(review()).toBeNull();
    expect(button("Review booking").disabled).toBe(true);
    await change("Call host", "9");
    expect(radios().map(node => node.value)).toEqual([
      "support",
      "accountability",
      "orbit_support",
    ]);
    await change("Call host", "660");
    expect(radios()).toHaveLength(5);
    expect(radios().find(node => node.checked)?.value).toBe("custom_sen");
    expect(bookWrites()).toEqual([]);
  });

  it("keeps the frozen operation mounted and recoverable when a settings-triggered hosts refresh fails", async () => {
    await openWorkspace();
    await reviewedSlot();
    await click("Confirm booking");
    await until(() =>
      booking().textContent!.includes("Do not create another booking")
    );
    const frozen = bookWrites()[0].input;
    const form = booking().querySelector("form");
    const status = button("Check booking status");
    const saved = localStorage.getItem("jlt-call-book:9");
    const pending = deferred();
    afterSave = () => {
      handlers["staffCalls.hosts"] = () => pending.promise;
    };
    await saveEventOnly();
    await flush(() =>
      pending.reject(new Error("Synthetic hosts refresh unavailable"))
    );
    await until(() =>
      container.textContent!.includes("Synthetic hosts refresh unavailable")
    );
    expect(booking().querySelector("form")).toBe(form);
    expect(button("Check booking status")).toBe(status);
    expect(localStorage.getItem("jlt-call-book:9")).toBe(saved);
    expect(button("Review booking").disabled).toBe(true);
    expect(review()).toBeNull();
    await submitBooking();
    expect(bookWrites()).toHaveLength(1);
    await click("Retry this booking request");
    expect(bookWrites()).toHaveLength(2);
    expect(bookWrites()[1].input).toEqual(frozen);
    delete handlers["staffCalls.hosts"];
    await click("Retry records");
    await until(
      () => !booking().textContent!.includes("Review is disabled until")
    );
    expect(booking().querySelector("form")).toBe(form);
    expect(button("Check booking status")).toBe(status);
    expect(button("Review booking").disabled).toBe(true);
  });

  it("does not let an older hosts refresh authorise review after a second settings save", async () => {
    await openWorkspace();
    await reviewedSlot();
    const first = deferred();
    const second = deferred();
    const before = reads("staffCalls.hosts").length;
    let generation = 0;
    afterSave = () => {
      const pending = ++generation === 1 ? first : second;
      handlers["staffCalls.hosts"] = () => pending.promise;
    };
    await saveEventOnly();
    await until(() => !field("Staff host · new or edit").disabled);
    await change("Call type 1 Cal.com event ID", "66998");
    await click("Save host calendar");
    await until(() => reads("staffCalls.hosts").length === before + 2);
    await flush(() => first.resolve(structuredClone(publicHosts())));
    expect(booking().textContent).toContain("Review is disabled until");
    expect(button("Review booking").disabled).toBe(true);
    expect(review()).toBeNull();
    await submitBooking();
    expect(bookWrites()).toEqual([]);
    await flush(() => second.resolve(structuredClone(publicHosts())));
    await until(
      () => !booking().textContent!.includes("Review is disabled until")
    );
    expect(button("Review booking").disabled).toBe(true);
    expect(review()).toBeNull();
    await chooseTime();
    await click("Review booking");
    expect(review()).toBeTruthy();
  });

  it("ignores an old interval check that resolves after an event-ID-only settings save", async () => {
    await openWorkspace();
    const check = deferred();
    handlers["staffCalls.checkAdHoc"] = () => check.promise;
    await flush(() =>
      (field("Book an ad-hoc call") as HTMLInputElement).click()
    );
    await change(`Ad-hoc date (${localZone()})`, "2026-12-15");
    await change(`Ad-hoc time (${localZone()})`, "10:00");
    await click("Check time");
    const input = reads("staffCalls.checkAdHoc")[0].input;
    const pending = deferred();
    afterSave = () => {
      handlers["staffCalls.hosts"] = () => pending.promise;
    };
    await saveEventOnly();
    await flush(() =>
      check.resolve({
        ...input,
        actorId: actor.id,
        checkedAt: new Date(Date.now()),
        status: "confirmation_required",
        message: "Old interval check",
      })
    );
    expect(booking().textContent).not.toContain(
      "I understand this may overlap"
    );
    expect(button("Review booking").disabled).toBe(true);
    await flush(() => pending.resolve(structuredClone(publicHosts())));
    await until(
      () => !booking().textContent!.includes("Review is disabled until")
    );
    expect(booking().textContent).not.toContain(
      "I understand this may overlap"
    );
    expect(review()).toBeNull();
    expect(button("Review booking").disabled).toBe(true);
    await submitBooking();
    expect(bookWrites()).toEqual([]);
  });
});
