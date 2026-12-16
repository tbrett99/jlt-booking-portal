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
function legacy(extra: Record<string, any> = {}) {
  return {
    eventId: 101,
    staffId: 21,
    staffName: "Legacy Colleague",
    title: "Historical calendar holiday",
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
    legacyItems: [],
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
    expect(text()).not.toContain(
      "No approved leave or legacy calendar holidays overlap"
    );
    await flush(() => late.resolve(reply(reads()[0].input, { items: [] })));
    expect(text()).toContain(
      "No approved leave or legacy calendar holidays overlap these selected dates."
    );
    const retry = deferred();
    t.availability = () => retry.promise;
    await click("Refresh who’s off");
    expect(text()).not.toContain(
      "No approved leave or legacy calendar holidays overlap"
    );
    await flush(() => retry.reject(new Error("Read denied")));
    expect(text()).toContain("not confirmation that nobody is off");
    expect(text()).not.toContain(
      "No approved leave or legacy calendar holidays overlap"
    );
    expect(reads()).toHaveLength(2);
  });
  it.each([true, false])(
    "makes truncated %s nonempty/empty results explicit without false absence confirmation",
    async withItems => {
      t.availability = input =>
        reply(input, { truncated: true, items: withItems ? [leave()] : [] });
      await render();
      await until(() => text().includes("Partial results only"));
      expect(text()).not.toContain(
        "No approved leave or legacy calendar holidays overlap"
      );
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
        /Approved Colleague|SECRET|No approved leave or legacy calendar holidays overlap/
      );
      expect(reads()).toHaveLength(1);
    }
  );
});

describe("legacy calendar holiday public context", () => {
  it("shows the reported 15–21 February 2027 legacy holiday even with no approved requests, with full dates and clipped overlap", async () => {
    props = { ...props, from: "2027-02-17", to: "2027-02-19" };
    t.availability = input =>
      reply(input, {
        items: [],
        legacyItems: [
          legacy({ startDate: "2027-02-15", endDate: "2027-02-21" }),
        ],
      });
    await render();
    await until(() => text().includes("Legacy Colleague"));
    const list = host.querySelector(
      'ul[aria-label="Legacy calendar holidays"]'
    )!;
    expect(list).toBeTruthy();
    expect(list.querySelectorAll("li")).toHaveLength(1);
    expect(list.textContent).toContain(
      "Calendar dates: 15 Feb 2027 – 21 Feb 2027 (inclusive)"
    );
    expect(list.textContent).toContain(
      "Overlap: 17 Feb 2027 – 19 Feb 2027 (inclusive)"
    );
    expect(list.textContent).toContain(
      "Legacy calendar holiday · not an approved request"
    );
    expect(list.textContent).not.toContain("No staff account linked");
    expect(text()).toContain("1 legacy calendar entry overlaps");
    expect(text()).not.toMatch(
      /colleague has approved|No approved leave or legacy/
    );
    expect(reads()).toHaveLength(1);
    expect(reads()[0].input).toEqual({ from: props.from, to: props.to });
    expect(writes()).toEqual([]);
  });
  it("keeps approved colleague counts separate from legacy entry counts without converting either source", async () => {
    t.availability = input =>
      reply(input, {
        items: [leave(), leave({ startDate: "2026-12-12" })],
        legacyItems: [
          legacy(),
          legacy({ eventId: 102 }),
          legacy({ eventId: 103, staffId: 22, staffName: "Calendar Only" }),
        ],
      });
    await render();
    await until(() => text().includes("3 legacy calendar entries overlap"));
    const lists = host.querySelectorAll("ul");
    expect(lists).toHaveLength(2);
    expect(lists[0].querySelectorAll("li")).toHaveLength(2);
    expect(lists[1].querySelectorAll("li")).toHaveLength(3);
    expect(lists[0].textContent).toContain("Approved Colleague");
    expect(lists[0].textContent).not.toMatch(
      /Legacy Colleague|Calendar Only|Calendar dates/
    );
    expect(lists[1].textContent).not.toMatch(/Approved Colleague|Approved:/);
    expect(text()).toContain("1 colleague has approved leave");
    expect(text()).not.toContain("2 colleagues have");
    expect(
      lists[1].textContent?.match(
        /Legacy calendar holiday · not an approved request/g
      )
    ).toHaveLength(3);
    expect(writes()).toEqual([]);
  });
  it("renders unassigned titles as plain escaped text without guessing staff identity, and falls back for blank titles", async () => {
    const title = '<img src=x onerror="alert(1)"> Approved Colleague holiday';
    t.availability = input =>
      reply(input, {
        legacyItems: [
          legacy({ eventId: 102, staffId: null, staffName: null, title }),
          legacy({ eventId: 103, staffId: null, staffName: null, title: "  " }),
        ],
      });
    await render();
    await until(() => text().includes("Unassigned holiday"));
    const rows = host.querySelectorAll(
      'ul[aria-label="Legacy calendar holidays"] li'
    );
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector("p")?.textContent).toBe(title);
    expect(rows[0].innerHTML).toContain("&lt;img");
    expect(rows[0].querySelector("img,script")).toBeNull();
    expect(rows[1].querySelector("p")?.textContent).toBe("Unassigned holiday");
    for (const row of rows) {
      expect(row.textContent).toContain(
        "No staff account linked; calendar title shown."
      );
      expect(row.textContent).not.toContain("Approved:");
    }
    expect(text()).toContain("1 colleague has approved leave");
    expect(text()).toContain("2 legacy calendar entries overlap");
    expect(writes()).toEqual([]);
  });
  it("uses an escaped linked staff name ahead of the title and never leaks unknown fields from either source", async () => {
    const name = "<script>linked-name</script>";
    t.availability = input =>
      reply(input, {
        note: "DTO PRIVATE",
        pendingRequests: [{ staffName: "PENDING PRIVATE" }],
        items: [
          leave({
            email: "APPROVED PRIVATE",
            decisionNote: "DECISION PRIVATE",
          }),
        ],
        legacyItems: [
          legacy({
            staffName: name,
            title: "UNUSED CALENDAR TITLE",
            email: "LEGACY PRIVATE",
            note: "NOTE PRIVATE",
            description: "DESCRIPTION PRIVATE",
            requesterName: "GUESSED PRIVATE",
            status: "STATUS PRIVATE",
            account: { name: "ACCOUNT PRIVATE" },
          }),
        ],
      });
    await render();
    await until(() => text().includes(name));
    const row = host.querySelector(
      'ul[aria-label="Legacy calendar holidays"] li'
    )!;
    expect(row.querySelector("p")?.textContent).toBe(name);
    expect(row.querySelector("script")).toBeNull();
    expect(row.innerHTML).toContain("&lt;script&gt;");
    expect(row.textContent).not.toContain("No staff account linked");
    expect(text()).not.toMatch(/PRIVATE|UNUSED CALENDAR TITLE/);
    expect(
      query
        .getQueryCache()
        .getAll()
        .some(entry =>
          JSON.stringify(entry.queryKey).includes("teamAvailability")
        )
    ).toBe(false);
    expect(writes()).toEqual([]);
  });
  it.each([false, true])(
    "rejects an absent required legacy array even when approved items are empty and truncated is %s",
    async truncated => {
      t.availability = input => {
        const dto: any = reply(input, { items: [], truncated });
        delete dto.legacyItems;
        return dto;
      };
      await render();
      await until(() => text().includes("not confirmation that nobody is off"));
      expect(host.querySelector('[role="alert"]')).toBeTruthy();
      expect(text()).not.toMatch(
        /No approved leave or legacy|No entries are shown|Checked/
      );
      expect(writes()).toEqual([]);
    }
  );
  it.each([
    ["undefined array", () => undefined],
    ["null array", () => null],
    ["object array", () => ({})],
    [
      "201 entries",
      () =>
        Array.from({ length: 201 }, (_, index) =>
          legacy({ eventId: index + 1 })
        ),
    ],
    ["null entry", () => [legacy(), null]],
    ["missing event ID", () => [legacy(), legacy({ eventId: undefined })]],
    ["zero event ID", () => [legacy(), legacy({ eventId: 0 })]],
    ["negative event ID", () => [legacy(), legacy({ eventId: -1 })]],
    ["fractional event ID", () => [legacy(), legacy({ eventId: 1.5 })]],
    [
      "unsafe event ID",
      () => [legacy(), legacy({ eventId: Number.MAX_SAFE_INTEGER + 1 })],
    ],
    ["string event ID", () => [legacy(), legacy({ eventId: "102" })]],
    ["missing staff ID", () => [legacy(), legacy({ staffId: undefined })]],
    ["zero staff ID", () => [legacy(), legacy({ staffId: 0 })]],
    ["negative staff ID", () => [legacy(), legacy({ staffId: -1 })]],
    ["fractional staff ID", () => [legacy(), legacy({ staffId: 1.5 })]],
    [
      "unsafe staff ID",
      () => [legacy(), legacy({ staffId: Number.MAX_SAFE_INTEGER + 1 })],
    ],
    ["string staff ID", () => [legacy(), legacy({ staffId: "21" })]],
    ["missing staff name", () => [legacy(), legacy({ staffName: undefined })]],
    [
      "object staff name",
      () => [legacy(), legacy({ staffName: { note: "PRIVATE" } })],
    ],
    ["missing title", () => [legacy(), legacy({ title: undefined })]],
    ["null title", () => [legacy(), legacy({ title: null })]],
    ["object title", () => [legacy(), legacy({ title: { note: "PRIVATE" } })]],
    ["overlong title", () => [legacy(), legacy({ title: "x".repeat(256) })]],
    [
      "impossible start date",
      () => [legacy(), legacy({ startDate: "2026-02-30" })],
    ],
    [
      "impossible end date",
      () => [legacy(), legacy({ endDate: "2026-12-32" })],
    ],
    ["noncanonical date", () => [legacy(), legacy({ startDate: "2026-12-9" })]],
    ["missing date", () => [legacy(), legacy({ endDate: undefined })]],
    [
      "reversed dates",
      () => [
        legacy(),
        legacy({ startDate: "2026-12-12", endDate: "2026-12-11" }),
      ],
    ],
    [
      "before selection",
      () => [
        legacy(),
        legacy({ startDate: "2026-12-01", endDate: "2026-12-09" }),
      ],
    ],
    [
      "after selection",
      () => [
        legacy(),
        legacy({ startDate: "2026-12-13", endDate: "2026-12-15" }),
      ],
    ],
  ] as const)(
    "rejects the whole DTO for malformed legacy %s, hiding valid rows from both sources",
    async (_bad, legacyItems) => {
      t.availability = input => reply(input, { legacyItems: legacyItems() });
      await render();
      await until(() => text().includes("not confirmation that nobody is off"));
      expect(text()).not.toMatch(
        /Approved Colleague|Legacy Colleague|PRIVATE|No approved leave or legacy|Checked/
      );
      expect(host.querySelector("ul")).toBeNull();
      expect(reads()).toHaveLength(1);
      expect(writes()).toEqual([]);
    }
  );
  it("accepts 200 legacy entries, 255-character titles, and inclusive boundary-day overlaps", async () => {
    const title = "x".repeat(255);
    t.availability = input =>
      reply(input, {
        items: [],
        legacyItems: Array.from({ length: 200 }, (_, index) =>
          legacy({
            eventId: index + 1,
            staffId: null,
            staffName: null,
            title,
            startDate: index % 2 ? "2026-12-12" : "2026-12-09",
            endDate: index % 2 ? "2026-12-15" : "2026-12-10",
          })
        ),
      });
    await render();
    await until(() => text().includes("200 legacy calendar entries overlap"));
    const rows = host.querySelectorAll(
      'ul[aria-label="Legacy calendar holidays"] li'
    );
    expect(rows).toHaveLength(200);
    expect(rows[0].querySelector("p")?.textContent).toBe(title);
    expect(rows[0].textContent).toContain(
      "Overlap: 10 Dec 2026 – 10 Dec 2026 (inclusive)"
    );
    expect(rows[1].textContent).toContain(
      "Overlap: 12 Dec 2026 – 12 Dec 2026 (inclusive)"
    );
    expect(writes()).toEqual([]);
  });
  it.each([false, true])(
    "distinguishes verified empty legacy results from partial absence when truncated is %s",
    async truncated => {
      t.availability = input =>
        reply(input, { items: [], legacyItems: [], truncated });
      await render();
      await until(() => text().includes("Checked"));
      if (truncated) {
        expect(text()).toContain(
          "Partial results only: more leave or calendar holidays may overlap"
        );
        expect(text()).toContain(
          "No entries are shown in this partial result. Absences may be missing."
        );
        expect(text()).not.toContain(
          "No approved leave or legacy calendar holidays overlap"
        );
      } else {
        expect(text()).toContain(
          "No approved leave or legacy calendar holidays overlap these selected dates."
        );
        expect(text()).not.toMatch(
          /Partial results only|Absences may be missing/
        );
      }
      expect(writes()).toEqual([]);
    }
  );
  it("marks nonempty legacy-only partial results without inventing approved colleagues or confirming absence", async () => {
    t.availability = input =>
      reply(input, { items: [], legacyItems: [legacy()], truncated: true });
    await render();
    await until(() =>
      text().includes("At least 1 legacy calendar entry overlaps")
    );
    expect(text()).toContain(
      "Partial results only: more leave or calendar holidays may overlap"
    );
    expect(text()).not.toMatch(
      /colleague has approved|No entries are shown|No approved leave or legacy/
    );
    expect(writes()).toEqual([]);
  });
  it.each(["dates", "actor"])(
    "clears legacy rows immediately and prevents a late former-owner response replacing current results after %s changes",
    async changed => {
      t.availability = input =>
        reply(input, { items: [], legacyItems: [legacy()] });
      await render();
      await until(() => text().includes("Legacy Colleague"));
      const old = deferred();
      t.availability = () => old.promise;
      await click("Refresh who’s off");
      const original = reads().at(-1)!.input;
      const originalActorId = t.actor.id;
      expect(text()).not.toContain("Legacy Colleague");
      expect(text()).toContain("Checking approved leave");
      const current = deferred();
      t.availability = () => current.promise;
      if (changed === "dates") {
        props = { ...props, from: "2026-12-20", to: "2026-12-21" };
      } else {
        props = { ...props, actorId: 10 };
        await identity({ ...initialActor, id: 10 });
      }
      await render();
      await until(() => reads().length === 3);
      expect(text()).not.toMatch(
        /Legacy Colleague|No approved leave or legacy/
      );
      const currentInput = reads().at(-1)!.input;
      await flush(() =>
        current.resolve(
          reply(currentInput, {
            items: [],
            legacyItems: [
              legacy({
                staffName: "CURRENT LEGACY",
                startDate: currentInput.from,
                endDate: currentInput.to,
              }),
            ],
          })
        )
      );
      await until(() => text().includes("CURRENT LEGACY"));
      await flush(() =>
        old.resolve(
          reply(original, {
            actorId: originalActorId,
            items: [],
            legacyItems: [legacy({ staffName: "LATE FORMER LEGACY" })],
          })
        )
      );
      expect(text()).toContain("CURRENT LEGACY");
      expect(text()).not.toMatch(
        /LATE FORMER LEGACY|Legacy Colleague|No approved leave or legacy/
      );
      expect(
        host.querySelectorAll('ul[aria-label="Legacy calendar holidays"] li')
      ).toHaveLength(1);
      expect(reads()).toHaveLength(3);
      expect(writes()).toEqual([]);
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
    expect(text()).not.toContain(
      "No approved leave or legacy calendar holidays overlap"
    );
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
        /LATE SECRET|Approved Colleague|No approved leave or legacy calendar holidays overlap/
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
    await until(() =>
      text().includes("No approved leave or legacy calendar holidays overlap")
    );
    await flush(() => old.resolve(reply(original)));
    expect(text()).not.toContain("Approved Colleague");
    expect(reads()).toHaveLength(2);
  });
  it("refreshes on window focus and rejects previously empty context when that read fails", async () => {
    t.availability = input => reply(input, { items: [] });
    await render();
    await until(() =>
      text().includes("No approved leave or legacy calendar holidays overlap")
    );
    t.availability = () => Promise.reject(new Error("No access"));
    await flush(() => window.dispatchEvent(new Event("focus")));
    await until(() => text().includes("not confirmation that nobody is off"));
    expect(text()).not.toContain(
      "No approved leave or legacy calendar holidays overlap"
    );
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
    expect(text()).not.toMatch(
      /Approved Colleague|No approved leave or legacy calendar holidays overlap/
    );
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
  it("shows legacy-only holidays in the selected approval panel without converting them or changing the approval contract", async () => {
    t.actor = { ...initialActor, id: 47, role: "super_admin" };
    t.max = true;
    t.records = [
      request({ startDate: "2027-02-15", endDate: "2027-02-21" }),
      request({
        id: 62,
        requesterId: 11,
        startDate: "2027-02-22",
        endDate: "2027-02-23",
      }),
    ];
    t.availability = input =>
      reply(input, {
        items: [],
        legacyItems: [
          legacy({
            staffId: null,
            staffName: null,
            title:
              input.from === "2027-02-15"
                ? "February calendar holiday"
                : "Next calendar holiday",
            startDate: input.from,
            endDate: input.to,
          }),
        ],
      });
    page = true;
    await render();
    await until(() => text().includes("February calendar holiday"));
    const cards = host.querySelectorAll("article");
    expect(cards).toHaveLength(2);
    const panel = cards[0].querySelector('section[aria-label="Who’s off"]')!;
    expect(panel).toBeTruthy();
    expect(panel.textContent).toContain(
      "Calendar dates: 15 Feb 2027 – 21 Feb 2027 (inclusive)"
    );
    expect(panel.textContent).toContain("1 legacy calendar entry overlaps");
    expect(panel.textContent).toContain(
      "Legacy calendar holiday · not an approved request"
    );
    expect(panel.textContent).not.toMatch(
      /colleague has approved|No approved leave or legacy/
    );
    expect(
      cards[1].querySelector('section[aria-label="Who’s off"]')
    ).toBeNull();
    expect(button("Approve", cards[0]).disabled).toBe(false);
    expect(reads()).toHaveLength(1);
    expect(writes()).toEqual([]);
    await click("Approve", cards[0]);
    await until(() => text().includes("Next calendar holiday"));
    expect(text()).not.toContain("February calendar holiday");
    expect(reads()).toHaveLength(2);
    expect(reads()[1].input).toEqual({ from: "2027-02-22", to: "2027-02-23" });
    expect(
      host.querySelectorAll('article section[aria-label="Who’s off"]')
    ).toHaveLength(1);
    expect(writes()).toEqual([
      {
        path: "staffHolidays.decide",
        type: "mutation",
        input: { id: 61, expectedVersion: 4, decision: "approved" },
      },
    ]);
  });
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
    expect(panels()).toHaveLength(1);
    const panel = panels()[0];
    expect(form.querySelector('section[aria-label="Who’s off"]')).toBe(panel);
    const rails = form.querySelectorAll('aside[aria-label="Selected leave dates context"]');
    expect(rails).toHaveLength(1);
    expect(panel.closest("aside")).toBe(rails[0]);
    const start = field("Start date", form);
    const end = field("End date (inclusive)", form);
    const fieldset = start.closest("fieldset")!;
    expect(fieldset).toBeTruthy();
    expect(end.closest("fieldset")).toBe(fieldset);
    expect(rails[0].parentElement).toBe(fieldset);
    expect(form.querySelector("fieldset")).toBe(fieldset);
    expect(fieldset.classList.contains("grid")).toBe(true);
    expect(fieldset.classList.contains("@[38rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]")).toBe(true);
    const dateNoteColumn = fieldset.firstElementChild!;
    expect(dateNoteColumn.tagName).toBe("DIV");
    expect(dateNoteColumn.contains(start)).toBe(true);
    expect(dateNoteColumn.contains(end)).toBe(true);
    expect(dateNoteColumn.contains(field("Private note (optional)", form))).toBe(true);
    expect(dateNoteColumn.nextElementSibling).toBe(rails[0]);
    for (const date of [start, end])
      expect(date.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
