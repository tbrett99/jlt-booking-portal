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
import StaffHolidays from "@/pages/staff/StaffHolidays";
import { TeamLeaveAvailability } from "./TeamLeaveAvailability";
import { draftPrefix } from "./HolidayUI";

(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = Date.parse("2026-12-11T12:00:00Z");
const initialActor = {
  id: 9,
  role: "admin",
  isActive: true,
  mustChangePassword: false,
  portalStatus: "active",
};
function deferred<T = any>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function leave(extra: Record<string, any> = {}) {
  return {
    staffId: 21,
    staffName: "Approved Colleague",
    startDate: "2026-12-09",
    endDate: "2026-12-15",
    ...extra,
  };
}
function request(extra: Record<string, any> = {}) {
  return {
    id: 61,
    requesterId: 10,
    requesterName: "Pending Colleague",
    startDate: "2026-12-10",
    endDate: "2026-12-12",
    note: "Pending private note",
    status: "pending",
    version: 4,
    decisionNote: null,
    decidedByName: null,
    decidedAt: null,
    createdAt: new Date(NOW),
    notificationStatus: "sent",
    ...extra,
  };
}
function reply(input: any, extra: Record<string, any> = {}) {
  return {
    ...input,
    actorId: t.actor.id,
    checkedAt: new Date(Date.now()),
    items: [leave()],
    truncated: false,
    ...extra,
  };
}
function transport() {
  const state = {
    actor: { ...initialActor } as any,
    max: false,
    records: [] as any[],
    calls: [] as { path: string; type: string; input: any }[],
    availability: undefined as undefined | ((input: any) => any),
    list: undefined as undefined | ((input: any) => any),
    decision: undefined as undefined | ((input: any) => any),
    context: undefined as undefined | (() => any),
  };
  const link: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable(observer => {
        state.calls.push({ path: op.path, type: op.type, input: op.input });
        const read = () => {
          if (op.path === "auth.me") return state.actor;
          if (op.path === "staffHolidays.context")
            return state.context
              ? state.context()
              : {
                  actorId: state.actor.id,
                  canRequest: true,
                  canApprove: state.max,
                  approverName: "Max Kelly",
                };
          if (op.path === "staffHolidays.teamAvailability")
            return state.availability
              ? state.availability(op.input)
              : reply(op.input);
          if (op.path === "staffHolidays.list")
            return state.list
              ? state.list(op.input)
              : {
                  actorId: state.actor.id,
                  items: state.records,
                  nextCursor: null,
                };
          if (op.path === "staffHolidays.decide") {
            if (state.decision) return state.decision(op.input);
            const input = op.input as any;
            state.records = state.records.map(record =>
              record.id === input.id
                ? {
                    ...record,
                    status: input.decision,
                    version: record.version + 1,
                  }
                : record
            );
            return {
              id: input.id,
              status: input.decision,
              version: 5,
              notificationStatus: "sent",
            };
          }
          if (op.path === "staffHolidays.create")
            return {
              id: 85,
              status: "pending",
              version: 1,
              notificationStatus: "sent",
            };
          throw new Error(`Unexpected synthetic RPC ${op.path}`);
        };
        Promise.resolve()
          .then(read)
          .then(
            data => {
              observer.next({ result: { data } });
              observer.complete();
            },
            error => observer.error(TRPCClientError.from(error))
          );
        return () => {};
      });
  return Object.assign(state, { client: trpc.createClient({ links: [link] }) });
}
let t: ReturnType<typeof transport>;
let root: Root;
let host: HTMLDivElement;
let query: QueryClient;
let locked: boolean;
let page: boolean;
let props: React.ComponentProps<typeof TeamLeaveAvailability>;
const network = vi.fn(() => {
  throw new Error("No external network allowed");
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
        page
          ? React.createElement(StaffHolidays)
          : React.createElement(TeamLeaveAvailability, props)
      )
    )
  );
}
async function flush(action: () => void = () => {}) {
  await act(async () => {
    action();
    await new Promise(resolve => setTimeout(resolve, 5));
  });
}
async function render() {
  await flush(() => root.render(tree()));
  await flush();
}
async function until(condition: () => boolean) {
  for (let i = 0; i < 40 && !condition(); i++) await flush();
  expect(condition()).toBe(true);
}
function text() {
  return host.textContent ?? "";
}
function button(label: string, within: Element = host) {
  const result = Array.from(
    within.querySelectorAll<HTMLButtonElement>("button")
  ).find(element => element.textContent?.trim() === label);
  expect(result, label).toBeTruthy();
  return result!;
}
async function click(label: string, within: Element = host) {
  await flush(() => button(label, within).click());
}
function field(label: string, within: Element = host) {
  const result = Array.from(within.querySelectorAll("label"))
    .find(element => element.querySelector("span")?.textContent === label)
    ?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input,textarea");
  expect(result, label).toBeTruthy();
  return result!;
}
async function change(label: string, value: string, within: Element = host) {
  const element = field(label, within);
  await flush(() => {
    Object.getOwnPropertyDescriptor(
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype,
      "value"
    )!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function reads() {
  return t.calls.filter(call => call.path === "staffHolidays.teamAvailability");
}
function writes() {
  return t.calls.filter(call => call.type === "mutation");
}
function panels() {
  return host.querySelectorAll('section[aria-label="Who’s off"]');
}
async function identity(actor: any) {
  t.actor = actor;
  await flush(() =>
    query.setQueryData(getQueryKey(trpc.auth.me, undefined, "query"), actor)
  );
  await render();
}
async function maxPage() {
  t.actor = { ...initialActor, id: 47, role: "super_admin" };
  t.max = true;
  t.records = [
    request(),
    request({
      id: 62,
      requesterId: 11,
      startDate: "2026-12-20",
      endDate: "2026-12-21",
    }),
  ];
  t.availability = input =>
    reply(input, {
      items: [leave({ startDate: input.from, endDate: input.to })],
    });
  page = true;
  await render();
  await until(() => text().includes("Approved Colleague"));
}
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  vi.stubGlobal("fetch", network);
  network.mockClear();
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/admin/staff-holidays");
  t = transport();
  query = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  locked = false;
  page = false;
  props = {
    actorId: 9,
    from: "2026-12-10",
    to: "2026-12-12",
    selectionKey: "request",
  };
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

describe("approved leave inline public context", () => {
  it("shows full approved dates and clipped inclusive overlaps with unique colleague counts, never private properties", async () => {
    t.availability = input =>
      reply(input, {
        note: "TOP SECRET",
        email: "secret@example.test",
        pendingRequests: [{ staffName: "UNCONFIRMED SECRET", note: "PRIVATE" }],
        items: [
          leave({
            note: "NOTE SECRET",
            decisionNote: "DECISION SECRET",
            email: "private@example.test",
          }),
          leave({ startDate: "2026-12-12", endDate: "2026-12-16" }),
          leave({
            staffId: 22,
            staffName: null,
            startDate: "2026-12-10",
            endDate: "2026-12-10",
          }),
        ],
      });
    await render();
    await until(() => text().includes("2 colleagues have"));
    expect(reads()).toHaveLength(1);
    expect(reads()[0].input).toEqual({ from: props.from, to: props.to });
    expect(text()).toContain("Approved: 9 Dec 2026 – 15 Dec 2026 (inclusive)");
    expect(text()).toContain("Overlap: 10 Dec 2026 – 12 Dec 2026 (inclusive)");
    expect(text()).toContain("Overlap: 12 Dec 2026 – 12 Dec 2026 (inclusive)");
    expect(text()).toContain("Staff member");
    expect(text()).not.toMatch(/SECRET|example\.test/);
    expect(text()).toContain("Pending requests are not confirmed");
    expect(writes()).toEqual([]);
    expect(
      query
        .getQueryCache()
        .getAll()
        .some(entry =>
          JSON.stringify(entry.queryKey).includes("teamAvailability")
        )
    ).toBe(false);
  });
  it("distinguishes verified empty results from loading and unavailable reads", async () => {
    const late = deferred();
    t.availability = () => late.promise;
    await render();
    await until(() => reads().length === 1);
    expect(text()).toContain("Checking approved leave");
    expect(text()).not.toContain("No approved leave overlaps");
    await flush(() => late.resolve(reply(reads()[0].input, { items: [] })));
    expect(text()).toContain("No approved leave overlaps these selected dates");
    const retry = deferred();
    t.availability = () => retry.promise;
    await click("Refresh who’s off");
    expect(text()).not.toContain("No approved leave overlaps");
    await flush(() => retry.reject(new Error("Read denied")));
    expect(text()).toContain("not confirmation that nobody is off");
    expect(text()).not.toContain("No approved leave overlaps");
    expect(reads()).toHaveLength(2);
  });
  it.each([true, false])(
    "makes truncated %s nonempty/empty results explicit without false absence confirmation",
    async withItems => {
      t.availability = input =>
        reply(input, { truncated: true, items: withItems ? [leave()] : [] });
      await render();
      await until(() => text().includes("Partial results only"));
      expect(text()).not.toContain("No approved leave overlaps");
      expect(text()).toContain(
        withItems ? "At least 1 colleague has" : "Absences may be missing"
      );
    }
  );
  it.each([
    ["", "", "Choose both dates"],
    ["2026-12-10", "", "Choose both dates"],
    ["2026-02-29", "2026-03-01", "Enter valid"],
    ["2026-12-12", "2026-12-10", "End date must"],
    ["2024-01-01", "2025-01-01", "at most 366"],
  ])(
    "does not query invalid or incomplete range %s to %s",
    async (from, to, message) => {
      props = { ...props, from, to };
      await render();
      expect(text()).toContain(message);
      expect(reads()).toEqual([]);
      expect(writes()).toEqual([]);
    }
  );
  it.each([
    ["2026-12-31", "2026-12-31"],
    ["2026-12-31", "2027-01-01"],
    ["2024-01-01", "2024-12-31"],
  ])(
    "queries exact valid inclusive same-day/cross-year/366-day range %s to %s",
    async (from, to) => {
      props = { ...props, from, to };
      t.availability = input =>
        reply(input, { items: [leave({ startDate: from, endDate: to })] });
      await render();
      await until(() => text().includes("1 colleague has"));
      expect(reads()).toHaveLength(1);
      expect(reads()[0].input).toEqual({ from, to });
      expect(writes()).toEqual([]);
    }
  );
  it.each([
    "undefined",
    "actor",
    "from",
    "to",
    "dateString",
    "invalidCheckedAt",
    "old",
    "future",
    "items",
    "nullItem",
    "staffId",
    "staffName",
    "startDate",
    "reversed",
    "nonoverlap",
    "truncated",
  ])(
    "rejects the entire malformed %s response rather than treating it as empty",
    async bad => {
      t.availability = input => {
        if (bad === "undefined") return undefined;
        return reply(input, {
          ...(bad === "actor" ? { actorId: 99 } : {}),
          ...(bad === "from" ? { from: "2026-12-09" } : {}),
          ...(bad === "to" ? { to: "2026-12-13" } : {}),
          ...(bad === "dateString"
            ? { checkedAt: new Date(NOW).toISOString() }
            : {}),
          ...(bad === "invalidCheckedAt" ? { checkedAt: new Date(NaN) } : {}),
          ...(bad === "old" ? { checkedAt: new Date(NOW - 60_001) } : {}),
          ...(bad === "future" ? { checkedAt: new Date(NOW + 60_000) } : {}),
          ...(bad === "items" ? { items: {} } : {}),
          ...(bad === "nullItem" ? { items: [null] } : {}),
          ...(bad === "staffId"
            ? { items: [leave(), leave({ staffId: -1 })] }
            : {}),
          ...(bad === "staffName"
            ? { items: [leave(), leave({ staffName: { note: "SECRET" } })] }
            : {}),
          ...(bad === "startDate"
            ? { items: [leave({ startDate: "2026-02-30" })] }
            : {}),
          ...(bad === "reversed"
            ? {
                items: [
                  leave({ startDate: "2026-12-12", endDate: "2026-12-11" }),
                ],
              }
            : {}),
          ...(bad === "nonoverlap"
            ? {
                items: [
                  leave({ startDate: "2027-01-01", endDate: "2027-01-02" }),
                ],
              }
            : {}),
          ...(bad === "truncated" ? { truncated: "false" } : {}),
        });
      };
      await render();
      await until(() => text().includes("not confirmation that nobody is off"));
      expect(text()).not.toMatch(
        /Approved Colleague|SECRET|No approved leave overlaps/
      );
      expect(reads()).toHaveLength(1);
    }
  );
});

describe("owned direct reads and bounded freshness", () => {
  it("clears old names immediately during refresh and keeps errors distinct from empty", async () => {
    await render();
    await until(() => text().includes("Approved Colleague"));
    const late = deferred();
    t.availability = () => late.promise;
    await click("Refresh who’s off");
    expect(text()).not.toContain("Approved Colleague");
    expect(text()).toContain("Checking approved leave");
    await flush(() => late.reject(new Error("Offline")));
    expect(text()).toContain("not confirmation that nobody is off");
    expect(text()).not.toContain("No approved leave overlaps");
  });
  it.each(["dates", "actor", "role", "lock", "route", "selection", "revision"])(
    "removes old data and ignores a late result after %s changes",
    async changed => {
      await render();
      await until(() => text().includes("Approved Colleague"));
      const old = deferred();
      t.availability = () => old.promise;
      await click("Refresh who’s off");
      const original = reads().at(-1)!.input;
      const current = deferred();
      t.availability = () => current.promise;
      if (changed === "dates") props = { ...props, from: "2026-12-11" };
      if (changed === "actor") await identity({ ...initialActor, id: 10 });
      if (changed === "role")
        await identity({ ...initialActor, role: "business_staff" });
      if (changed === "lock") locked = true;
      if (changed === "route")
        await flush(() =>
          window.history.replaceState(
            null,
            "",
            "/admin/staff-holidays?request=1"
          )
        );
      if (changed === "selection")
        props = { ...props, selectionKey: "approval:62" };
      if (changed === "revision") props = { ...props, revision: 2 };
      await render();
      expect(text()).not.toContain("Approved Colleague");
      await flush(() =>
        old.resolve(
          reply(original, { items: [leave({ staffName: "LATE SECRET" })] })
        )
      );
      expect(text()).not.toMatch(
        /LATE SECRET|Approved Colleague|No approved leave overlaps/
      );
      expect(writes()).toEqual([]);
    }
  );
  it("does not resurrect a pre-lock answer after unlocking", async () => {
    const old = deferred();
    t.availability = () => old.promise;
    await render();
    await until(() => reads().length === 1);
    const original = reads()[0].input;
    locked = true;
    await render();
    expect(reads()).toHaveLength(1);
    t.availability = input => reply(input, { items: [] });
    locked = false;
    await render();
    await until(() => text().includes("No approved leave overlaps"));
    await flush(() => old.resolve(reply(original)));
    expect(text()).not.toContain("Approved Colleague");
    expect(reads()).toHaveLength(2);
  });
  it("refreshes on window focus and rejects previously empty context when that read fails", async () => {
    t.availability = input => reply(input, { items: [] });
    await render();
    await until(() => text().includes("No approved leave overlaps"));
    t.availability = () => Promise.reject(new Error("No access"));
    await flush(() => window.dispatchEvent(new Event("focus")));
    await until(() => text().includes("not confirmation that nobody is off"));
    expect(text()).not.toContain("No approved leave overlaps");
    expect(reads()).toHaveLength(2);
  });
  it("expires after one minute while open, refreshes once and never loops on failure", async () => {
    await render();
    await until(() => text().includes("Approved Colleague"));
    t.availability = () => Promise.reject(new Error("Failed refresh"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // Re-arm the normal expiry timer under fake timers via a new owned read.
    t.availability = input => reply(input);
    await act(async () => {
      button("Refresh who’s off").click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    t.availability = () => Promise.reject(new Error("Failed refresh"));
    vi.mocked(Date.now).mockReturnValue(NOW + 60_001);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_001);
    });
    expect(text()).not.toContain("Approved Colleague");
    expect(text()).toContain("not confirmation that nobody is off");
    const attempts = reads().length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });
    expect(reads()).toHaveLength(attempts);
  });
  it("bounds a hung read to twenty seconds and ignores its eventual answer", async () => {
    const late = deferred();
    t.availability = () => late.promise;
    await render();
    await until(() => reads().length === 1);
    // Start a new owned timeout under fake timers.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    props = { ...props, revision: 1 };
    await act(async () => root.render(tree()));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_001);
    });
    expect(text()).toContain("not confirmation that nobody is off");
    await act(async () => {
      late.resolve(reply(reads()[0].input));
      await Promise.resolve();
    });
    expect(text()).not.toMatch(/Approved Colleague|No approved leave overlaps/);
    expect(reads()).toHaveLength(2);
  });
  it.each(["inactive", "password", "business", "locked", "foreign"])(
    "does not read for %s account state",
    async denied => {
      if (denied === "inactive") t.actor.isActive = false;
      if (denied === "password") t.actor.mustChangePassword = true;
      if (denied === "business") t.actor.role = "business_staff";
      if (denied === "locked") locked = true;
      if (denied === "foreign") props = { ...props, actorId: 10 };
      await render();
      expect(reads()).toEqual([]);
      expect(text()).toContain("not confirmation that nobody is off");
    }
  );
});

describe("real holiday page request and Max selection integration", () => {
  it("does not mount team reads for an ordinary agent whose internal staff access is denied", async () => {
    t.actor.role = "agent";
    t.context = () => Promise.reject(new Error("No internal staff assignment"));
    page = true;
    await render();
    await until(() => text().includes("Holiday requests unavailable"));
    expect(reads()).toEqual([]);
    expect(panels()).toHaveLength(0);
    expect(writes()).toEqual([]);
  });
  it("puts the panel beneath request dates, makes no writes on open and does not read on private note edits", async () => {
    page = true;
    await render();
    await until(() => !!host.querySelector("form"));
    expect(text()).toContain("Choose both dates");
    expect(reads()).toEqual([]);
    await change("Start date", "2026-12-10");
    expect(reads()).toEqual([]);
    await change("End date (inclusive)", "2026-12-12");
    await until(() => text().includes("Approved Colleague"));
    expect(reads()).toHaveLength(1);
    const form = host.querySelector("form")!;
    expect(form.querySelectorAll('input[type="date"]')).toHaveLength(2);
    expect(
      panels()[0].compareDocumentPosition(field("Private note (optional)")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    await change("Private note (optional)", "Private retained draft");
    await change("Private note (optional)", "Private retained draft edited");
    expect(reads()).toHaveLength(1);
    expect(writes()).toEqual([]);
    expect(sessionStorage.getItem(`${draftPrefix}9`)).toContain(
      "Private retained draft edited"
    );
    const late = deferred();
    t.availability = () => late.promise;
    await change("End date (inclusive)", "2026-12-13");
    expect(text()).not.toContain("Approved Colleague");
    expect(field("Private note (optional)").value).toBe(
      "Private retained draft edited"
    );
    expect(writes()).toEqual([]);
  });
  it("selects the first pending request and switches one approval query without fanout or note loss", async () => {
    await maxPage();
    const cards = host.querySelectorAll("article");
    expect(cards).toHaveLength(2);
    expect(
      cards[0].querySelector('section[aria-label="Who’s off"]')
    ).toBeTruthy();
    expect(
      cards[1].querySelector('section[aria-label="Who’s off"]')
    ).toBeNull();
    expect(reads()).toHaveLength(1);
    await change(
      "Decision note (optional)",
      "Retained first decision",
      cards[0]
    );
    await change(
      "Decision note (optional)",
      "Retained second decision",
      cards[1]
    );
    expect(reads()).toHaveLength(1);
    await click("View who’s off", cards[1]);
    await until(() => reads().length === 2);
    expect(
      cards[0].querySelector('section[aria-label="Who’s off"]')
    ).toBeNull();
    expect(
      cards[1].querySelector('section[aria-label="Who’s off"]')
    ).toBeTruthy();
    expect(reads().at(-1)!.input).toEqual({
      from: "2026-12-20",
      to: "2026-12-21",
    });
    expect(field("Decision note (optional)", cards[0]).value).toBe(
      "Retained first decision"
    );
    expect(field("Decision note (optional)", cards[1]).value).toBe(
      "Retained second decision"
    );
    expect(writes()).toEqual([]);
  });
  it("loads one selected context rather than issuing a query per each of 25 pending cards", async () => {
    t.actor = { ...initialActor, id: 47, role: "super_admin" };
    t.max = true;
    t.records = Array.from({ length: 25 }, (_, index) =>
      request({ id: index + 1 })
    );
    page = true;
    await render();
    await until(() => text().includes("Approved Colleague"));
    expect(host.querySelectorAll("article")).toHaveLength(25);
    expect(reads()).toHaveLength(1);
    expect(
      host.querySelectorAll('article section[aria-label="Who’s off"]')
    ).toHaveLength(1);
    expect(writes()).toEqual([]);
  });
  it("refreshes selected context after successful approval and list refresh so newly approved leave appears", async () => {
    await maxPage();
    t.availability = input =>
      reply(input, {
        items: [
          leave({
            staffName: "Newly Approved",
            startDate: input.from,
            endDate: input.to,
          }),
        ],
      });
    await click("Approve", host.querySelectorAll("article")[0]);
    await until(() => text().includes("Newly Approved"));
    expect(reads()).toHaveLength(2);
    expect(reads()[1].input).toEqual({
      from: "2026-12-20",
      to: "2026-12-21",
    });
    expect(writes()[0]).toEqual({
      path: "staffHolidays.decide",
      type: "mutation",
      input: { id: 61, expectedVersion: 4, decision: "approved" },
    });
    await click("Refresh requests");
    await until(() => text().includes("Newly Approved"));
    expect(reads()).toHaveLength(3);
    expect(
      host.querySelectorAll('article section[aria-label="Who’s off"]')
    ).toHaveLength(1);
    expect(writes()).toHaveLength(1);
  });
  it("allows the unchanged approval contract even when advisory context is unavailable", async () => {
    await maxPage();
    t.availability = () => Promise.reject(new Error("Advisory unavailable"));
    await click("Refresh who’s off", host.querySelectorAll("article")[0]);
    await until(() => text().includes("not confirmation that nobody is off"));
    await change(
      "Decision note (optional)",
      "Checked separately",
      host.querySelectorAll("article")[0]
    );
    await click("Decline", host.querySelectorAll("article")[0]);
    await until(() => writes().length === 1);
    expect(writes()[0].input).toEqual({
      id: 61,
      expectedVersion: 4,
      decision: "declined",
      decisionNote: "Checked separately",
    });
  });
  it("clears selected names after a failed list refresh rather than leaving stale approval context", async () => {
    await maxPage();
    t.list = () => Promise.reject(new Error("List unavailable"));
    await click("Refresh requests");
    await until(() =>
      text().includes("Previously loaded records are not shown")
    );
    expect(text()).not.toContain("Approved Colleague");
    expect(
      host.querySelectorAll('article section[aria-label="Who’s off"]')
    ).toHaveLength(0);
    expect(writes()).toEqual([]);
  });
  it("unmounts public context on account revocation and rejects late previous actor answers", async () => {
    await maxPage();
    const old = deferred();
    t.availability = () => old.promise;
    await click("Refresh who’s off", host.querySelectorAll("article")[0]);
    const input = reads().at(-1)!.input;
    await identity({ ...initialActor, id: 10, role: "business_staff" });
    await flush(() =>
      old.resolve(
        reply(input, {
          actorId: 47,
          items: [leave({ staffName: "LATE FORMER TEAM" })],
        })
      )
    );
    expect(text()).not.toMatch(/LATE FORMER TEAM|Approved Colleague/);
    expect(panels()).toHaveLength(0);
    expect(writes()).toEqual([]);
  });
});
