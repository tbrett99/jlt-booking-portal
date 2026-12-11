// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import type { AppRouter } from "../../../../server/routers";
import { readHqPortalFinance } from "../../../../server/management-hq-portal-finance";
import { trpc } from "@/lib/trpc";
import { emptyHqHistoricalBaseline } from "@shared/management-hq-history";
import { emptyHqTargetPlan } from "@shared/management-hq-targets";
import { emptyHqActionBoard } from "@shared/management-hq-actions";
import {
  emptyHqCostPlan,
  HQ_COST_CATEGORIES,
  type HqCostPlan,
} from "@shared/management-hq-costs";
import { hqWeeklyPeriods } from "@shared/management-hq-weekly";
import { buildPtsFileIncomeReport } from "@shared/pts-file-income";
import ManagementHqPortalFirst from "./ManagementHqPortalFirst";
(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("recharts", async original => ({
  ...(await original<any>()),
  ResponsiveContainer: ({ children }: any) =>
    React.createElement(
      "div",
      null,
      React.cloneElement(children, { width: 700, height: 180 })
    ),
}));
const actor = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
const clock = "2026-12-04T12:00:00.000Z";
const network = vi.fn(() => {
  throw Error("Real network forbidden");
});
beforeEach(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    expect(process.env[key]).toBeUndefined();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(clock));
  network.mockClear();
  vi.stubGlobal("fetch", network);
});
function plan(year: number): HqCostPlan {
  const value = emptyHqCostPlan(year);
  value.revision = 2;
  value.updatedAt = clock;
  value.updatedBy = 47;
  for (const { key } of HQ_COST_CATEGORIES) {
    value.months[11].actual[key] = key === "staff" ? "100.00" : "0.00";
    value.months[11].budget[key] = key === "staff" ? "180.00" : "0.00";
  }
  value.months[11].actualComplete = true;
  value.months[11].budgetComplete = true;
  value.months[10].actual.staff = "25.00";
  return value;
}
async function finance(year: number) {
  return readHqPortalFinance(
    { year },
    {
      db: new Proxy(
        {},
        {
          get() {
            throw Error("Default DB forbidden");
          },
        }
      ),
      guard: async () => {},
      now: () => new Date(clock),
      readers: {
        payments: async () => [
          {
            paymentId: `synthetic-${year}`,
            currency: "GBP",
            amount: 24000,
            occurredAt: `${year}-12-02T12:00:00.000Z`,
          },
        ],
        commissions: async () => [
          {
            jlt20: "40.00",
            currency: "EUR",
            createdAt: `${year}-12-02T12:00:00.000Z`,
          },
        ],
      },
    }
  );
}
function rejection(code: "CONFLICT" | "FORBIDDEN") {
  return TRPCClientError.from({
    error: {
      code: code === "CONFLICT" ? -32009 : -32003,
      message: "private transport message",
      data: { code, httpStatus: code === "CONFLICT" ? 409 : 403 },
    },
  });
}
function transport() {
  let who: typeof actor | null = { ...actor };
  const plans = new Map<number, HqCostPlan>();
  const calls: Array<{ path: string; input: any; type: string }> = [];
  const held = new Set<string>();
  const pending: Array<{
    path: string;
    input: any;
    resolve: (value?: any) => Promise<void>;
  }> = [];
  let saveError: "CONFLICT" | "FORBIDDEN" | undefined;
  let invalid = false;
  let financeError = false;
  const get = (year: number) => structuredClone(plans.get(year) ?? plan(year));
  async function value(path: string, input: any): Promise<any> {
    if (path === "auth.me") return who;
    if (path === "managementHq.ptsFileIncome")
      return {
        actorId: who?.id,
        report: buildPtsFileIncomeReport(
          { year: input.year, counts: Array(12).fill(0) },
          new Date(clock)
        ),
      };
    if (path === "managementHq.portalAccess")
      return { actorId: who?.id, checkedAt: clock };
    if (path === "managementHq.portalFinance") {
      if (financeError) throw Error("Synthetic source failed");
      return finance(input.year);
    }
    if (path === "managementHq.businessOverview")
      return {
        status: "unavailable",
        report: null,
        summaryBuiltAt: null,
        sourceVersion: null,
        cache: "saved",
        reason: "COMMERCIAL_CONNECTION_PENDING",
        provisionalCurrentOwnerParticipationCount: null,
        provisionalActiveBookingOwnerCount: null,
      };
    if (path === "managementHq.costs") return get(input.year);
    if (path === "managementHq.saveCosts") {
      if (saveError) throw rejection(saveError);
      const next = get(input.year);
      next.revision = (input.expectedRevision ?? 0) + (invalid ? 2 : 1);
      next.months[input.month - 1] = structuredClone(input.values);
      next.updatedAt = clock;
      next.updatedBy = 47;
      if (!invalid) plans.set(input.year, next);
      return structuredClone(next);
    }
    if (path === "managementHq.weeklyScorecard")
      return {
        asOf: clock,
        timeZone: "Europe/London",
        ...hqWeeklyPeriods(new Date(clock)),
        domains: ["amendment", "flight", "reimbursement"].map(domain => ({
          domain,
          current: { received: 4, completed: 3 },
          previous: { received: 2, completed: 1 },
          change: { received: 2, completed: 2 },
          currentQueue: { outstanding: 2, urgent: 0, oldestDays: 1 },
        })),
        warnings: [
          "Synthetic recorded throughput; current queues are not historical stocks.",
        ],
      };
    if (path === "managementHq.portalSummary")
      return {
        section: input.section,
        period: {
          year: input.year,
          month: input.month,
          timezone: "Europe/London",
        },
        status: "unavailable",
      };
    if (path === "managementHq.portalPeople")
      return {
        period: { ...input, mode: "month", timezone: "Europe/London" },
        asOf: clock,
        newMembers: { status: "available", data: { rows: [] } },
        movements: {
          status: "available",
          data: { joinedPersons: 1, noticePersons: 0, cancellationPersons: 0 },
        },
      };
    if (path === "managementHq.targets") return emptyHqTargetPlan(input.year);
    if (path === "managementHq.historicalBaseline")
      return emptyHqHistoricalBaseline();
    if (path === "managementHq.actions") return emptyHqActionBoard();
    if (path === "managementHq.actionOwners")
      return [{ id: 47, name: "Synthetic manager" }];
    throw Error(`Unexpected procedure ${path}`);
  }
  const link: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable(observer => {
        if (op.type !== "query" && op.path !== "managementHq.saveCosts")
          throw Error(`Forbidden mutation ${op.path}`);
        calls.push({
          path: op.path,
          input: structuredClone(op.input),
          type: op.type,
        });
        const resolve = async (override?: any) => {
          try {
            observer.next({
              result: { data: override ?? (await value(op.path, op.input)) },
            });
            observer.complete();
          } catch (error) {
            observer.error(error as any);
          }
        };
        if (held.has(op.path))
          pending.push({ path: op.path, input: op.input, resolve });
        else
          queueMicrotask(() => {
            void resolve();
          });
      });
  return {
    client: trpc.createClient({ links: [link] }),
    calls,
    held,
    pending,
    get,
    setPlan: (v: HqCostPlan) => plans.set(v.year, structuredClone(v)),
    setActor: (v: typeof who) => {
      who = v;
    },
    rejectSave: (v?: typeof saveError) => {
      saveError = v;
    },
    invalidSave: () => {
      invalid = true;
    },
    failFinance: () => {
      financeError = true;
    },
    mutations: () => calls.filter(c => c.type === "mutation"),
  };
}
type View = {
  root: ReturnType<typeof createRoot>;
  host: HTMLElement;
  query: QueryClient;
  mounted: boolean;
};
const views: View[] = [];
function render(t: ReturnType<typeof transport>) {
  const query = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      React.createElement(
        trpc.Provider,
        { client: t.client, queryClient: query },
        React.createElement(
          QueryClientProvider,
          { client: query },
          React.createElement(ManagementHqPortalFirst)
        )
      )
    )
  );
  const v = { root, host, query, mounted: true };
  views.push(v);
  return v;
}
function unmount(v: View) {
  if (v.mounted) {
    act(() => v.root.unmount());
    v.mounted = false;
  }
  v.query.clear();
  v.host.remove();
}
afterEach(() => {
  for (const v of views.splice(0)) unmount(v);
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function flush() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
  });
}
async function until(test: () => boolean) {
  for (let i = 0; i < 60 && !test(); i++) await flush();
  expect(test()).toBe(true);
}
function btn(label: string, scope: ParentNode = document) {
  const b = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    b =>
      b.textContent?.trim() === label || b.getAttribute("aria-label") === label
  );
  expect(b, `Missing ${label}`).toBeDefined();
  return b!;
}
async function click(label: string, scope: ParentNode = document) {
  await act(async () => btn(label, scope).click());
  await flush();
}
async function field(
  label: string,
  value: string,
  scope: ParentNode = document
) {
  const n = scope.querySelector<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
  >(`[aria-label="${label}"]`)!;
  expect(n, `Missing ${label}`).not.toBeNull();
  await act(async () => {
    const prototype =
      n instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : n instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(n, value);
    n.dispatchEvent(
      new Event(n instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
  });
  await flush();
}
function stat(v: View, label: string) {
  const dt = [
    ...v.host.querySelectorAll(
      '[aria-label="Selected-month costs summary"] dt'
    ),
  ].find(n => n.textContent === label);
  return dt?.nextElementSibling?.textContent;
}
async function ready(v: View) {
  await until(() => stat(v, "Income less entered costs") === "£140.00");
}
async function edit(v: View, value = "125.5") {
  await click("Edit costs", v.host);
  await until(() => !!document.querySelector('[aria-label="Cost editor"]'));
  await field("Staff & contractors actual (£)", value);
  await field("Reason for change", "Synthetic monthly review");
}

describe("actual business controls page query/editor lifecycle", () => {
  it("loads an independent cost plan but defers all weekly source work until expanded", async () => {
    const t = transport(),
      v = render(t);
    await ready(v);
    expect(t.calls.filter(c => c.path === "managementHq.costs")).toHaveLength(
      1
    );
    expect(t.calls.some(c => c.path === "managementHq.weeklyScorecard")).toBe(
      false
    );
    expect(t.mutations()).toEqual([]);
    expect(v.host.textContent).toContain("Not accounting profit or bank cash");
  });
  it("saves only the selected canonical month and preserves other costs, targets and manual figures", async () => {
    const t = transport(),
      v = render(t);
    await ready(v);
    const before = t.get(2026);
    await edit(v);
    await click("Save costs");
    await until(() => stat(v, "Income less entered costs") === "£114.50");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const [call] = t.mutations();
    expect(call.path).toBe("managementHq.saveCosts");
    expect(call.input).toMatchObject({
      year: 2026,
      month: 12,
      expectedRevision: 2,
      values: { actual: { staff: "125.50" } },
    });
    expect(t.get(2026).months.slice(0, 11)).toEqual(before.months.slice(0, 11));
    expect(t.mutations()).toHaveLength(1);
    expect(
      t.calls.filter(c => c.path === "managementHq.portalFinance")
    ).toHaveLength(1);
  });
  it("blank explicitly clears a category and its completeness without converting it to zero", async () => {
    const t = transport(),
      v = render(t);
    await ready(v);
    await edit(v, "");
    await click("Save costs");
    await until(
      () =>
        t.mutations().length === 1 && !document.querySelector('[role="dialog"]')
    );
    expect(t.mutations()[0].input.values.actual.staff).toBeNull();
    expect(t.mutations()[0].input.values.actualComplete).toBe(false);
    expect(stat(v, "Income less entered costs")).toBe("Unavailable");
  });
  it("closing an edited draft makes no write", async () => {
    const t = transport(),
      v = render(t);
    await ready(v);
    await edit(v);
    await click("Close", document.querySelector('[role="dialog"]')!);
    expect(t.mutations()).toEqual([]);
    await click("Edit costs", v.host);
    expect(
      document.querySelector<HTMLInputElement>(
        '[aria-label="Staff & contractors actual (£)"]'
      )!.value
    ).toBe("100.00");
  });
  it("a revision conflict retains the draft, blocks repeated save, then explicitly reloads", async () => {
    const t = transport(),
      v = render(t);
    await ready(v);
    await edit(v);
    t.rejectSave("CONFLICT");
    await click("Save costs");
    await until(
      () =>
        !!document
          .querySelector('[aria-label="Cost editor"]')
          ?.textContent?.includes("has not overwritten")
    );
    expect(btn("Save costs").disabled).toBe(true);
    expect(
      document.querySelector<HTMLInputElement>(
        '[aria-label="Staff & contractors actual (£)"]'
      )!.value
    ).toBe("125.5");
    const changed = t.get(2026);
    changed.revision = 3;
    changed.months[11].actual.staff = "111.00";
    t.setPlan(changed);
    t.rejectSave();
    await click("Reload saved costs (discard draft)");
    await until(
      () =>
        document.querySelector<HTMLInputElement>(
          '[aria-label="Staff & contractors actual (£)"]'
        )?.value === "111.00"
    );
    expect(t.mutations()).toHaveLength(1);
    await field("Staff & contractors actual (£)", "130");
    await field("Reason for change", "After explicit conflict review");
    await click("Save costs");
    await until(() => stat(v, "Entered costs") === "£130.00");
    expect(t.mutations()[1].input.expectedRevision).toBe(3);
  });
  it("holds one mutation while pending and does not automatically retry", async () => {
    const t = transport(),
      v = render(t);
    await ready(v);
    await edit(v);
    t.held.add("managementHq.saveCosts");
    await click("Save costs");
    await until(() => t.pending.some(p => p.path === "managementHq.saveCosts"));
    expect(t.mutations()).toHaveLength(1);
    expect(
      document.querySelector<HTMLButtonElement>(
        '[aria-label="Cost editor"] button[type="submit"]'
      )?.disabled
    ).toBe(true);
    await flush();
    expect(t.mutations()).toHaveLength(1);
    t.held.clear();
    await act(async () =>
      t.pending.find(p => p.path === "managementHq.saveCosts")!.resolve()
    );
    await until(() => stat(v, "Entered costs") === "£125.50");
  });
  it("an invalid save revision is not accepted as verified success", async () => {
    const t = transport(),
      v = render(t);
    await ready(v);
    await edit(v);
    t.invalidSave();
    await click("Save costs");
    await until(
      () =>
        !!document
          .querySelector('[aria-label="Cost editor"]')
          ?.textContent?.includes("could not be saved")
    );
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(stat(v, "Entered costs")).toBe("£100.00");
    expect(document.body.textContent).not.toContain(
      "private transport message"
    );
  });
  it("finance failure removes only the indicative result, not saved costs or budgets", async () => {
    const t = transport(),
      v = render(t);
    await ready(v);
    t.failFinance();
    await click("Refresh HQ sections", v.host);
    await until(() => stat(v, "Income less entered costs") === "Unavailable");
    expect(stat(v, "Entered costs")).toBe("£100.00");
    expect(stat(v, "Full-month cost budget")).toBe("£180.00");
  });
  it("a delayed cost read withholds cached amounts during refresh and restores only fresh results", async () => {
    const t = transport(),
      v = render(t);
    await ready(v);
    t.held.add("managementHq.costs");
    await click("Refresh HQ sections", v.host);
    await until(() => stat(v, "Entered costs") === "Loading…");
    expect(stat(v, "Income less entered costs")).toBe("Unavailable");
    const p = t.pending.find(p => p.path === "managementHq.costs")!;
    t.held.clear();
    await act(async () => p.resolve());
    await ready(v);
  });
  it("month switching binds the cost editor to the newly selected month while annual income stays mounted", async () => {
    const t = transport(),
      v = render(t);
    await ready(v);
    await click("Previous month", v.host);
    await until(() => stat(v, "Entered costs") === "£25.00");
    await click("Edit costs", v.host);
    expect(
      document.querySelector('[aria-label="Cost editor"]')?.textContent
    ).toContain("Edit November costs");
    await field("Staff & contractors actual (£)", "30");
    await field("Reason for change", "Synthetic November correction");
    await click("Save costs");
    await until(() => stat(v, "Entered costs") === "£30.00");
    expect(t.mutations()[0].input.month).toBe(11);
    expect(t.get(2026).months[11].actual.staff).toBe("100.00");
    expect(
      t.calls.filter(c => c.path === "managementHq.portalFinance")
    ).toHaveLength(1);
  });
  it("unmount discards late mutation presentation and starts no further source requests", async () => {
    const t = transport(),
      v = render(t);
    await ready(v);
    await edit(v);
    t.held.add("managementHq.saveCosts");
    await click("Save costs");
    await until(() => t.pending.some(p => p.path === "managementHq.saveCosts"));
    const count = t.calls.length;
    unmount(v);
    t.held.clear();
    await act(async () =>
      t.pending.find(p => p.path === "managementHq.saveCosts")!.resolve()
    );
    await flush();
    expect(t.calls).toHaveLength(count);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it("fresh actor loss removes the cost draft and ignores its late save response", async () => {
    const t = transport(),
      v = render(t);
    await ready(v);
    await edit(v);
    t.held.add("managementHq.saveCosts");
    await click("Save costs");
    await until(() => t.pending.some(p => p.path === "managementHq.saveCosts"));
    t.setActor(null);
    await act(async () => {
      v.query.setQueryData(getQueryKey(trpc.auth.me, undefined, "query"), null);
    });
    await until(() => !document.querySelector('[role="dialog"]'));
    const count = t.calls.length;
    t.held.clear();
    await act(async () =>
      t.pending.find(p => p.path === "managementHq.saveCosts")!.resolve()
    );
    await flush();
    expect(t.calls).toHaveLength(count);
    expect(v.host.textContent).not.toContain("£125.50");
  });
  it("expansion reads one weekly snapshot and leaves monthly income and selected period intact", async () => {
    const t = transport(),
      v = render(t);
    await ready(v);
    const details = [...v.host.querySelectorAll("details")].find(d =>
      d
        .querySelector("summary")
        ?.textContent?.includes("Weekly management scorecard")
    )!;
    expect(details).toBeDefined();
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    await until(() =>
      t.calls.some(c => c.path === "managementHq.weeklyScorecard")
    );
    await until(() => !!details.textContent?.includes("Last completed week"));
    expect(
      t.calls.filter(c => c.path === "managementHq.weeklyScorecard")
    ).toHaveLength(1);
    expect(stat(v, "Income less entered costs")).toBe("£140.00");
    expect(
      v.host.querySelector<HTMLSelectElement>('[aria-label="Reporting month"]')!
        .value
    ).toBe("12");
    expect(t.mutations()).toEqual([]);
  });
});
