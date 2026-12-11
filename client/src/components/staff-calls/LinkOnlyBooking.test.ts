// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppRouter } from "../../../../server/routers";
import { trpc } from "@/lib/trpc";
import AgentCalls from "@/pages/agent/AgentCalls";
import SelfBookCall from "./SelfBookCall";
import SelfCallScheduling from "./SelfCallScheduling";

const A = "a".repeat(43),
  B = "B_-".repeat(14) + "b";
const baseActor = {
  id: 3,
  role: "agent",
  isActive: true,
  mustChangePassword: false,
  portalStatus: "active",
  readOnly: false,
};
let actor: any,
  calls: { path: string; type: string; input: any }[],
  handlers: Record<string, (input: any) => any>;
let query: QueryClient,
  client: ReturnType<typeof trpc.createClient>,
  root: Root,
  container: HTMLDivElement,
  current: React.ReactNode;
const network = vi.fn(() => {
  throw new Error("External network forbidden");
});
function deferred<T = any>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => {
    resolve = yes;
  });
  return { promise, resolve };
}
function tree() {
  return React.createElement(
    trpc.Provider,
    { client, queryClient: query },
    React.createElement(QueryClientProvider, { client: query }, current)
  );
}
async function flush(action = () => {}) {
  await act(async () => {
    action();
    await new Promise(resolve => setTimeout(resolve, 10));
  });
}
async function render(node: React.ReactNode = React.createElement(AgentCalls)) {
  current = node;
  await flush(() => root.render(tree()));
  await flush();
}
async function until(test: () => boolean) {
  for (let i = 0; i < 40 && !test(); i++) await flush();
  expect(test()).toBe(true);
}
function button(text: string) {
  const result = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find(item => item.textContent?.trim() === text);
  expect(result, text).toBeTruthy();
  return result!;
}
async function click(text: string) {
  await flush(() => button(text).click());
  await flush();
}
function field(label: string) {
  const result = [...container.querySelectorAll("label")]
    .find(item => item.querySelector("span")?.textContent === label)
    ?.querySelector<HTMLInputElement | HTMLSelectElement>("input,select");
  expect(result, label).toBeTruthy();
  return result!;
}
async function change(label: string, value: string) {
  const element = field(label);
  await flush(() => {
    const proto =
      element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
    if (!(element instanceof HTMLSelectElement))
      element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function chooseTime() {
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
async function ready() {
  await chooseTime();
  await change("Call reason", "onboarding");
  await click("Review my booking");
}
function pathReads(path: string) {
  return calls.filter(call => call.path === `staffCalls.${path}`);
}
function mutations() {
  return calls.filter(call => call.type === "mutation");
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", network);
  network.mockClear();
  actor = { ...baseActor };
  calls = [];
  handlers = {};
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(
    null,
    "",
    `/my-calls?hostId=10&book=1&token=${A}`
  );
  const link: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable(observer => {
        calls.push({ path: op.path, input: op.input, type: op.type });
        Promise.resolve()
          .then(() => {
            if (handlers[op.path]) return handlers[op.path](op.input);
            if (op.path === "auth.me") return actor;
            if (op.path === "staffCalls.selfBookingHosts")
              return [{ id: 10, name: "Unlisted Host" }];
            if (op.path === "staffCalls.mine")
              return { actorId: actor.id, items: [], nextCursor: null };
            if (op.path === "staffCalls.selfAvailability") {
              const input = op.input as any;
              const startAt = new Date(input.from);
              return {
                connected: true,
                slots: [
                  {
                    startAt,
                    endAt: new Date(
                      +startAt +
                        (input.appointmentType === "orbit_support" ? 30 : 15) *
                          60_000
                    ),
                    capacity: 1,
                  },
                ],
              };
            }
            if (
              op.path === "staffCalls.selfBook" ||
              op.path === "staffCalls.selfReschedule" ||
              op.path === "staffCalls.selfReconcile"
            )
              return {
                requestId: (op.input as any).requestId,
                callId: 41,
                state: "succeeded",
                status: "booked",
                message: "Confirmed",
              };
            throw new Error(`Unexpected transport call ${op.path}`);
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

describe("link-only booking transport and scope", () => {
  it("passes a strict host/token only to new-booking host, availability and dispatch RPCs, never persisted operation input", async () => {
    handlers["staffCalls.selfBook"] = input => ({
      requestId: input.requestId,
      state: "pending",
      message: "Checking provider",
    });
    await render();
    await ready();
    expect(mutations()).toEqual([]);
    await click("Confirm my booking");
    expect(pathReads("selfBookingHosts")[0].input).toEqual({
      hostUserId: 10,
      bookingLinkToken: A,
    });
    expect(pathReads("selfAvailability")[0].input).toMatchObject({
      hostUserId: 10,
      bookingLinkToken: A,
    });
    expect(mutations()[0]).toMatchObject({
      path: "staffCalls.selfBook",
      input: {
        hostUserId: 10,
        bookingLinkToken: A,
        reasonKey: "onboarding",
        requestId: expect.any(String),
      },
    });
    expect(mutations()[0].input).not.toHaveProperty("agentId");
    expect(mutations()[0].input).not.toHaveProperty("email");
    expect(sessionStorage.getItem("jlt-self-call-book:3")).not.toContain(A);
    expect(JSON.stringify(localStorage)).not.toContain(A);
    await click("Check booking status");
    expect(mutations()[1].input).toEqual({
      requestId: mutations()[0].input.requestId,
    });
    expect(mutations()[1].input).not.toHaveProperty("bookingLinkToken");
  });
  it.each([
    "",
    "short",
    "a".repeat(42),
    "a".repeat(44),
    "!".repeat(43),
    `${A}&token=${B}`,
  ])("never forwards malformed or repeated token %s", async token => {
    window.history.replaceState(
      null,
      "",
      `/my-calls?hostId=10&book=1&token=${token}`
    );
    await render();
    expect(pathReads("selfBookingHosts")[0].input).toBeUndefined();
    expect(pathReads("selfAvailability")[0].input).not.toHaveProperty(
      "bookingLinkToken"
    );
  });
  it("preserves the ordinary public-page no-input hosts call and token-free booking payload", async () => {
    window.history.replaceState(null, "", "/my-calls?book=1");
    await render();
    await ready();
    await click("Confirm my booking");
    expect(pathReads("selfBookingHosts")[0].input).toBeUndefined();
    expect(mutations()[0].input).not.toHaveProperty("bookingLinkToken");
  });
  it("withholds a late host response and resets review when host and token change in the URL", async () => {
    const old = deferred();
    handlers["staffCalls.selfBookingHosts"] = input =>
      input?.bookingLinkToken === A
        ? old.promise
        : [{ id: 11, name: "Current Host" }];
    await render();
    expect(container.textContent).toContain("Checking booking hosts");
    await flush(() =>
      window.history.pushState(
        null,
        "",
        `/my-calls?hostId=11&book=1&token=${B}`
      )
    );
    await render();
    await until(() => !!container.querySelector('[aria-label="Book my call"]'));
    expect(field("Call host").value).toBe("11");
    await ready();
    await flush(() => old.resolve([{ id: 10, name: "STALE PRIVATE HOST" }]));
    expect(container.textContent).not.toContain("STALE PRIVATE HOST");
    await flush(() =>
      window.history.pushState(
        null,
        "",
        `/my-calls?hostId=10&book=1&token=${"c".repeat(43)}`
      )
    );
    await render();
    expect(
      container.querySelector('[aria-label="Review my booking"]')
    ).toBeNull();
    expect(button("Review my booking").disabled).toBe(true);
    expect(mutations()).toEqual([]);
  });
  it("invalidates a reviewed selection when a mounted booking component receives a different token", async () => {
    const props = {
      actorId: 3,
      hosts: [{ id: 10, name: "Unlisted Host" }],
      hostRevision: 1,
      close: vi.fn(),
      onBooked: vi.fn(),
    };
    await render(
      React.createElement(SelfBookCall, { ...props, bookingLinkToken: A })
    );
    await ready();
    await render(
      React.createElement(SelfBookCall, { ...props, bookingLinkToken: B })
    );
    expect(
      container.querySelector('[aria-label="Review my booking"]')
    ).toBeNull();
    expect(button("Review my booking").disabled).toBe(true);
    expect(pathReads("selfAvailability").at(-1)!.input.bookingLinkToken).toBe(
      B
    );
  });
  it("discards late availability on token changes, and date-owned reads cannot reuse the old slot", async () => {
    const old = deferred();
    handlers["staffCalls.selfAvailability"] = input =>
      input.bookingLinkToken === A
        ? old.promise
        : { connected: true, slots: [] };
    await render();
    expect(container.textContent).toContain("Checking available times");
    await flush(() =>
      window.history.pushState(
        null,
        "",
        `/my-calls?hostId=10&book=1&token=${B}`
      )
    );
    await render();
    await flush(() =>
      old.resolve({
        connected: true,
        slots: [
          {
            startAt: new Date(),
            endAt: new Date(Date.now() + 900000),
            capacity: 1,
          },
        ],
      })
    );
    expect(
      container.querySelector(
        '[aria-label="Available appointment times"] button'
      )
    ).toBeNull();
    expect(button("Review my booking").disabled).toBe(true);
  });
  it("does not mount booking RPCs for admin previews or transfer hosts across account changes", async () => {
    actor.role = "admin";
    await render();
    expect(pathReads("selfBookingHosts")).toEqual([]);
    expect(container.textContent).toContain("Agent booking preview");
    actor = { ...baseActor };
    await flush(() =>
      query.setQueryData(getQueryKey(trpc.auth.me, undefined, "query"), actor)
    );
    await render();
    await ready();
    actor = { ...actor, id: 4 };
    await flush(() =>
      query.setQueryData(getQueryKey(trpc.auth.me, undefined, "query"), actor)
    );
    await render();
    expect(
      container.querySelector('[aria-label="Review my booking"]')
    ).toBeNull();
    expect(mutations()).toEqual([]);
  });
  it("authorises existing-call host and slot reads with callId, without carrying a rotated booking token", async () => {
    window.history.replaceState(null, "", "/my-calls");
    await render(
      React.createElement(SelfCallScheduling, {
        actorId: 3,
        refresh: vi.fn(),
        call: {
          id: 41,
          hostUserId: 10,
          appointmentType: "support",
          format: "one_to_one",
          status: "booked",
          version: 7,
          startAt: new Date(),
          endAt: new Date(Date.now() + 900000),
        } as any,
      })
    );
    expect(pathReads("selfBookingHosts")[0].input).toEqual({ callId: 41 });
    await click("Reschedule my call");
    await chooseTime();
    await click("Review my new time");
    await click("Confirm my new time");
    expect(pathReads("selfAvailability")[0].input).toMatchObject({
      callId: 41,
      hostUserId: 10,
      appointmentType: "support",
    });
    expect(pathReads("selfAvailability")[0].input).not.toHaveProperty(
      "bookingLinkToken"
    );
    expect(mutations()[0]).toMatchObject({
      path: "staffCalls.selfReschedule",
      input: { callId: 41, expectedVersion: 7 },
    });
    expect(mutations()[0].input).not.toHaveProperty("bookingLinkToken");
  });
});
