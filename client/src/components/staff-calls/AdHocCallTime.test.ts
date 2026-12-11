// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import type { AppRouter } from "../../../../server/routers";
import { trpc } from "@/lib/trpc";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import { STAFF_CALL_REASONS } from "@shared/staff-calls";
import BookCall from "./BookCall";
import { localZone } from "./CallUI";
import { manualCallStart } from "./AdHocCallTime";

(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = Date.parse("2026-12-11T12:00:00Z");
const actor = {
  id: 9,
  role: "admin",
  isActive: true,
  mustChangePassword: false,
  portalStatus: "active",
  readOnly: false,
};
const context = {
  actorId: 9,
  canManage: true,
  canViewTeam: true,
  reasons: [...STAFF_CALL_REASONS],
  provider: { connected: true, message: "Connected" },
};
const hosts = [
  { id: 9, name: "Host Nine" },
  { id: 10, name: "Other Host" },
];
function deferred<T = any>() {
  let resolve!: (value: T) => void;
  let reject!: (failure: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { resolve, reject, promise };
}
function transport() {
  const t = {
    actor: { ...actor } as any,
    status: "available",
    calls: [] as { path: string; type: string; input: any }[],
    read: undefined as undefined | ((input: any) => any),
    book: undefined as undefined | ((input: any) => any),
  };
  const link: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable(observer => {
        t.calls.push({ path: op.path, type: op.type, input: op.input });
        const value = () => {
          if (op.path === "auth.me") return t.actor;
          if (op.path === "staffCalls.agents")
            return {
              items: [
                { id: 3, name: "Exact Agent" },
                { id: 4, name: "Second Agent" },
              ],
              nextCursor: null,
            };
          if (op.path === "staffCalls.availability") {
            const startAt = new Date("2026-12-15T10:00:00Z");
            const minutes =
              (op.input as any).appointmentType === "orbit_support" ? 30 : 15;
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
          }
          if (op.path === "staffCalls.checkAdHoc")
            return t.read
              ? t.read(op.input)
              : {
                  ...(op.input as any),
                  actorId: t.actor.id,
                  checkedAt: new Date(Date.now()),
                  status: t.status,
                  message: "Synthetic interval check",
                };
          if (op.path === "staffCalls.book" && t.book) return t.book(op.input);
          if (
            op.path === "staffCalls.book" ||
            op.path === "staffCalls.reconcile"
          )
            return {
              requestId: (op.input as any).requestId,
              callId: 41,
              state: "succeeded",
              status: "booked",
              message: "Provider confirmed",
            };
          throw new Error(`Unexpected RPC: ${op.path}`);
        };
        Promise.resolve()
          .then(value)
          .then(
            data => {
              observer.next({ result: { data } });
              observer.complete();
            },
            error => observer.error(TRPCClientError.from(error))
          );
        return () => {};
      });
  return Object.assign(t, { client: trpc.createClient({ links: [link] }) });
}
let root: Root;
let host: HTMLElement;
let query: QueryClient;
let t: ReturnType<typeof transport>;
let locked: boolean;
let currentContext: typeof context;
const onBooked = vi.fn();
const network = vi.fn(() => {
  throw new Error("External fetch forbidden");
});
function tree() {
  return React.createElement(
    trpc.Provider,
    { client: t.client, queryClient: query },
    React.createElement(
      QueryClientProvider,
      { client: query },
      React.createElement(
        PortalSessionContext.Provider,
        { value: { locked, retainedUser: locked ? t.actor : null } },
        React.createElement(BookCall, {
          context: currentContext as any,
          hosts,
          initialHostId: 9,
          close: vi.fn(),
          onBooked,
        })
      )
    )
  );
}
async function flush(action: () => void = () => {}) {
  await act(async () => {
    action();
    await new Promise(resolve => setTimeout(resolve, 10));
  });
}
async function render() {
  await flush(() => root.render(tree()));
  await flush();
}
async function until(condition: () => boolean) {
  for (let i = 0; i < 35 && !condition(); i++) await flush();
  expect(condition()).toBe(true);
}
function text() {
  return host.textContent ?? "";
}
function findButton(label: string) {
  return Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
    node => node.textContent?.trim() === label
  );
}
function button(label: string) {
  const node = findButton(label);
  expect(node, label).toBeTruthy();
  return node!;
}
async function click(label: string) {
  await flush(() => button(label).click());
}
function field(label: string) {
  const node = Array.from(host.querySelectorAll("label"))
    .find(node => node.querySelector("span")?.textContent === label)
    ?.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      "input,select,textarea"
    );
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
async function check(label: string) {
  await flush(() => (field(label) as HTMLInputElement).click());
}
async function agent(id: number) {
  const label = Array.from(host.querySelectorAll("label")).find(node =>
    node.textContent?.trim().endsWith(`· #${id}`)
  );
  expect(label).toBeTruthy();
  await flush(() => label!.querySelector<HTMLInputElement>("input")!.click());
}
async function type(value: string) {
  await flush(() =>
    host
      .querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)!
      .click()
  );
}
async function manual() {
  await render();
  await until(() => !!host.querySelector('[aria-label="Selected agents"]'));
  await agent(3);
  await change("Required call reason", "business_review");
  await check("Book an ad-hoc call");
  await change(`Ad-hoc date (${localZone()})`, "2026-12-15");
  await change(`Ad-hoc time (${localZone()})`, "10:00");
}
async function submitDirect() {
  await flush(() =>
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  );
}
function reads() {
  return t.calls.filter(call => call.path === "staffCalls.checkAdHoc");
}
function writes() {
  return t.calls.filter(call => call.type === "mutation");
}
function reply(input: any, extra: Record<string, any> = {}) {
  return {
    ...input,
    actorId: t.actor.id,
    checkedAt: new Date(Date.now()),
    status: "available",
    message: "Checked",
    ...extra,
  };
}
async function identity(next: any) {
  t.actor = next;
  await flush(() =>
    query.setQueryData(getQueryKey(trpc.auth.me, undefined, "query"), next)
  );
  await render();
}
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  vi.stubGlobal("fetch", network);
  network.mockClear();
  onBooked.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/admin/staff-calls");
  query = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  t = transport();
  locked = false;
  currentContext = { ...context };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  query.clear();
  host.remove();
  expect(network).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("staff-only ad-hoc booking in the actual DOM", () => {
  it("keeps normal slots the default and performs no manual read while typing", async () => {
    await render();
    expect(
      host.querySelector('[aria-label="Choose an available time"]')
    ).toBeTruthy();
    expect(host.querySelector('input[type="time"]')).toBeNull();
    await agent(3);
    await check("Book an ad-hoc call");
    await change(`Ad-hoc date (${localZone()})`, "2026-12-15");
    await change(`Ad-hoc time (${localZone()})`, "10:00");
    expect(text()).toContain(localZone());
    expect(text()).toContain("UTC");
    expect(reads()).toEqual([]);
    expect(button("Review booking").disabled).toBe(true);
  });
  it("keeps ordinary free-slot booking payloads unchanged", async () => {
    await render();
    await agent(3);
    await change("Required call reason", "business_review");
    await until(
      () =>
        !!host.querySelector(
          '[aria-label="Available appointment times"] button'
        )
    );
    await flush(() =>
      host
        .querySelector<HTMLButtonElement>(
          '[aria-label="Available appointment times"] button'
        )!
        .click()
    );
    await click("Review booking");
    await click("Confirm booking");
    expect(writes()).toHaveLength(1);
    expect(writes()[0].input).not.toHaveProperty("adHoc");
    expect(reads()).toEqual([]);
    expect(onBooked).toHaveBeenCalledWith(41);
  });
  it("clears a previous success and review immediately when rechecking, including on transport failure", async () => {
    await manual();
    await click("Check time");
    await until(() => !button("Review booking").disabled);
    await click("Review booking");
    const late = deferred();
    t.read = () => late.promise;
    await click("Check time");
    expect(host.querySelector('[aria-label="Review booking"]')).toBeNull();
    expect(button("Review booking").disabled).toBe(true);
    await flush(() => late.reject(new Error("Provider unavailable")));
    expect(text()).toContain("Provider unavailable");
    expect(text()).not.toContain("This time is available");
    await submitDirect();
    expect(writes()).toEqual([]);
  });
  it("withdraws permission to book if overlap consent is unchecked after review", async () => {
    t.status = "confirmation_required";
    await manual();
    await click("Check time");
    await until(() => text().includes("This time may overlap"));
    await check("I understand this may overlap an existing appointment");
    await click("Review booking");
    await check("I understand this may overlap an existing appointment");
    expect(host.querySelector('[aria-label="Review booking"]')).toBeNull();
    expect(button("Review booking").disabled).toBe(true);
    await submitDirect();
    expect(writes()).toEqual([]);
  });
  it.each([
    ["support", 15],
    ["accountability", 15],
    ["orbit_support", 30],
  ] as const)(
    "checks and reviews %s with its existing %s-minute duration",
    async (profile, minutes) => {
      await manual();
      await type(profile);
      await click("Check time");
      await until(() => !button("Review booking").disabled);
      expect(reads()).toHaveLength(1);
      const input = reads()[0].input;
      expect(Object.keys(input).sort()).toEqual([
        "agentIds",
        "appointmentType",
        "endAt",
        "hostUserId",
        "startAt",
      ]);
      expect(input).toMatchObject({
        hostUserId: 9,
        appointmentType: profile,
        agentIds: [3],
      });
      expect(input.startAt).toBeInstanceOf(Date);
      expect(+input.endAt - +input.startAt).toBe(minutes * 60_000);
      await submitDirect();
      expect(writes()).toEqual([]);
      await click("Review booking");
      expect(text()).toContain("Ad-hoc time · UTC");
      await click("Confirm booking");
      expect(writes()).toHaveLength(1);
      expect(writes()[0].input).toMatchObject({
        ...input,
        reasonKey: "business_review",
        format: "one_to_one",
        adHoc: { overrideBusy: false },
      });
      expect(onBooked).toHaveBeenCalledWith(41);
    }
  );
  it("requires explicit overlap consent and an exact final Book anyway review", async () => {
    t.status = "confirmation_required";
    await manual();
    await click("Check time");
    await until(() => text().includes("This time may overlap"));
    expect(text()).toContain(
      "existing appointment will not be moved or cancelled"
    );
    expect(button("Review booking").disabled).toBe(true);
    await submitDirect();
    expect(writes()).toEqual([]);
    await check("I understand this may overlap an existing appointment");
    await click("Review booking");
    expect(findButton("Confirm booking")).toBeUndefined();
    expect(button("Book anyway").disabled).toBe(false);
    await click("Book anyway");
    expect(writes()[0].input.adHoc).toEqual({ overrideBusy: true });
  });
  it.each([
    "time",
    "date",
    "host",
    "agent",
    "type",
    "reason",
    "explanation",
    "mode",
    "format",
  ])(
    "clears exact consent, verification and review after a %s change",
    async changed => {
      t.status = "confirmation_required";
      await manual();
      await click("Check time");
      await until(() => text().includes("This time may overlap"));
      await check("I understand this may overlap an existing appointment");
      await click("Review booking");
      if (changed === "time")
        await change(`Ad-hoc time (${localZone()})`, "11:00");
      if (changed === "date")
        await change(`Ad-hoc date (${localZone()})`, "2026-12-16");
      if (changed === "host") await change("Call host", "10");
      if (changed === "agent") await agent(4);
      if (changed === "type") await type("orbit_support");
      if (changed === "reason")
        await change("Required call reason", "onboarding");
      if (changed === "explanation")
        await change("What would you like help with?", "Different request");
      if (changed === "mode") await check("Book an ad-hoc call");
      if (changed === "format") await change("Call format", "group");
      expect(host.querySelector('[aria-label="Review booking"]')).toBeNull();
      expect(button("Review booking").disabled).toBe(true);
      expect(text()).not.toContain("I understand this may overlap");
      await submitDirect();
      expect(writes()).toEqual([]);
      if (changed === "format")
        expect(host.querySelector('input[type="time"]')).toBeNull();
    }
  );
  it.each(["leave_blocked", "unavailable"])(
    "never permits %s checks to be overridden",
    async status => {
      t.status = status;
      await manual();
      await click("Check time");
      await until(() => text().includes("cannot be overridden"));
      expect(button("Review booking").disabled).toBe(true);
      expect(text()).not.toContain("I understand this may overlap");
      await submitDirect();
      expect(writes()).toEqual([]);
    }
  );
  it.each([
    "actor",
    "host",
    "agent",
    "type",
    "start",
    "end",
    "old",
    "invalid",
    "future",
    "dateString",
  ])("rejects a mismatched or invalid %s echo", async mismatch => {
    t.read = input =>
      reply(input, {
        ...(mismatch === "actor" ? { actorId: 99 } : {}),
        ...(mismatch === "host" ? { hostUserId: 10 } : {}),
        ...(mismatch === "agent" ? { agentIds: [4] } : {}),
        ...(mismatch === "type" ? { appointmentType: "accountability" } : {}),
        ...(mismatch === "start"
          ? { startAt: new Date(+input.startAt + 60_000) }
          : {}),
        ...(mismatch === "end"
          ? { endAt: new Date(+input.endAt + 60_000) }
          : {}),
        ...(mismatch === "old" ? { checkedAt: new Date(NOW - 60_001) } : {}),
        ...(mismatch === "invalid" ? { checkedAt: new Date(NaN) } : {}),
        ...(mismatch === "future" ? { checkedAt: new Date(NOW + 60_000) } : {}),
        ...(mismatch === "dateString"
          ? { startAt: input.startAt.toISOString() }
          : {}),
      });
    await manual();
    await click("Check time");
    await until(() =>
      text().includes("could not be verified for these exact choices")
    );
    expect(button("Review booking").disabled).toBe(true);
    await submitDirect();
    expect(writes()).toEqual([]);
  });
  it.each(["actor", "lock", "input", "route", "mode"])(
    "ignores a late result after %s ownership changes",
    async changeOwner => {
      const late = deferred();
      t.read = () => late.promise;
      await manual();
      await click("Check time");
      const original = reads()[0].input;
      if (changeOwner === "actor") await identity({ ...actor, id: 10 });
      if (changeOwner === "lock") {
        locked = true;
        await render();
        locked = false;
        await render();
      }
      if (changeOwner === "input")
        await change(`Ad-hoc time (${localZone()})`, "11:00");
      if (changeOwner === "route") {
        window.history.replaceState(null, "", "/admin/staff-calls?hostId=10");
        await render();
      }
      if (changeOwner === "mode") await check("Book an ad-hoc call");
      await flush(() => late.resolve(reply(original)));
      expect(button("Review booking").disabled).toBe(true);
      expect(text()).not.toContain("This time is available");
      await submitDirect();
      expect(writes()).toEqual([]);
    }
  );
  it.each([
    "agent",
    "readOnly",
    "inactive",
    "password",
    "restricted",
    "staleActor",
    "locked",
  ])("does not offer manual booking for %s authority", async denied => {
    if (denied === "agent") t.actor.role = "agent";
    if (denied === "readOnly") t.actor.readOnly = true;
    if (denied === "inactive") t.actor.isActive = false;
    if (denied === "password") t.actor.mustChangePassword = true;
    if (denied === "restricted") currentContext.canViewTeam = false;
    if (denied === "staleActor") t.actor.id = 10;
    if (denied === "locked") locked = true;
    await render();
    expect(text()).not.toContain("Book an ad-hoc call");
    expect(reads()).toEqual([]);
  });
  it("permits an existing human super admin, but not private groups", async () => {
    t.actor.role = "super_admin";
    await manual();
    await change("Call format", "group");
    expect(text()).not.toContain("Book an ad-hoc call");
    expect(host.querySelector('input[type="time"]')).toBeNull();
    expect(reads()).toEqual([]);
  });
  it("rejects past and daylight-saving gap/repeated local times without sending a check", async () => {
    await manual();
    await change(`Ad-hoc date (${localZone()})`, "2026-12-10");
    expect(text()).toContain("Choose a future date and time");
    expect(button("Check time").disabled).toBe(true);
    expect(reads()).toEqual([]);
    if (localZone() === "Europe/London") {
      expect(manualCallStart("2027-03-28", "01:30").error).toContain(
        "does not exist"
      );
      expect(manualCallStart("2027-10-31", "01:30").error).toContain(
        "occurs twice"
      );
      expect(
        manualCallStart("2027-03-28", "02:30").startAt?.toISOString()
      ).toBe("2027-03-28T01:30:00.000Z");
      await change(`Ad-hoc date (${localZone()})`, "2027-03-28");
      await change(`Ad-hoc time (${localZone()})`, "01:30");
      expect(button("Check time").disabled).toBe(true);
      expect(reads()).toEqual([]);
    }
  });
  it("expires a verified time and blocks direct submission even before the expiry timer renders", async () => {
    await manual();
    await click("Check time");
    await until(() => !button("Review booking").disabled);
    await click("Review booking");
    vi.mocked(Date.now).mockReturnValue(NOW + 60_001);
    await submitDirect();
    expect(writes()).toEqual([]);
    await render();
    expect(button("Review booking").disabled).toBe(true);
  });
  it("bounds a hung check to twenty seconds and discards its eventual answer", async () => {
    const late = deferred();
    t.read = () => late.promise;
    await manual();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      button("Check time").click();
    });
    const original = reads()[0].input;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_001);
    });
    expect(text()).toContain("time check timed out");
    await act(async () => {
      late.resolve(reply(original));
      await Promise.resolve();
    });
    expect(button("Review booking").disabled).toBe(true);
    expect(text()).not.toContain("This time is available");
  });
  it("retains the exact consent payload and operation identity after an uncertain response and remount without auto-retry", async () => {
    t.status = "confirmation_required";
    t.book = () => Promise.reject(new Error("Response lost"));
    await manual();
    await click("Check time");
    await until(() => text().includes("This time may overlap"));
    await check("I understand this may overlap an existing appointment");
    await click("Review booking");
    await click("Book anyway");
    await until(() => text().includes("Do not create another booking"));
    const original = writes()[0].input;
    expect(original.adHoc).toEqual({ overrideBusy: true });
    expect(field("Call host").closest("fieldset")?.disabled).toBe(true);
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    expect(writes()).toHaveLength(1);
    expect(localStorage.getItem("jlt-call-book:9")).toContain(
      original.requestId
    );
    await click("Check booking status");
    expect(writes()).toHaveLength(2);
    expect(writes()[1]).toMatchObject({
      path: "staffCalls.reconcile",
      input: { requestId: original.requestId },
    });
    expect(onBooked).toHaveBeenCalledWith(41);
  });
});
