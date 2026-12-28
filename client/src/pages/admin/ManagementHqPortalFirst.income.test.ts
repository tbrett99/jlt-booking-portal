// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import type { AppRouter } from "../../../../server/routers";
import { readHqPortalFinance } from "../../../../server/management-hq-portal-finance";
import { trpc } from "@/lib/trpc";
import { emptyHqHistoricalBaseline } from "@shared/management-hq-history";
import {
  emptyHqTargetPlan,
  hqTargetMonthlyStatus,
  type HqTargetPlan,
} from "@shared/management-hq-targets";
import { emptyHqActionBoard } from "@shared/management-hq-actions";
import { emptyHqCostPlan } from "@shared/management-hq-costs";
import { buildPtsFileIncomeReport } from "@shared/pts-file-income";
import ManagementHqPortalFirst from "./ManagementHqPortalFirst";

(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
// Only chart layout and tRPC transport are substituted. Page/auth/hooks/editor are real.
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
const INCOME_FIELD = "JLT income after GoCardless VAT (£)";
const clock = "2026-12-04T12:00:00.000Z";
const network = vi.fn(() => {
  throw new Error("Real network forbidden in offline income page tests");
});
beforeAll(() => {
  for (const name of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    expect(
      process.env[name],
      `${name} must be absent from offline tests`
    ).toBeUndefined();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(clock));
  network.mockClear();
  vi.stubGlobal("fetch", network);
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      constructor() {
        throw new Error("Real XHR forbidden");
      }
    }
  );
});
function syntheticPlan(year: number) {
  const value = emptyHqTargetPlan(year);
  value.revision = 4;
  value.annual.jltIncome = "10000.00";
  value.annual.grossSales = "100000.00";
  value.months[10].jltIncome = year === 2026 ? "200.00" : "800.00";
  value.months[11].jltIncome = year === 2026 ? "300.00" : "900.00";
  value.months[11].grossProfit = "1234.56";
  value.monthlyStatus = hqTargetMonthlyStatus(value.annual, value.months);
  return value;
}
// Synthetic evidence is aggregated by the actual offline annual reader, not precomputed UI props.
async function syntheticFinance(year: number) {
  const payments = Array.from({ length: 12 }, (_, i) => ({
    paymentId: `SYNTHETIC-PAGE-${year}-${i + 1}`,
    currency: "GBP",
    amount: year === 2026 ? (i === 11 ? 24000 : 12000) : 48000,
    occurredAt: `${year}-${String(i + 1).padStart(2, "0")}-02T12:00:00.000Z`,
  }));
  const commissions = payments.map((row, i) => ({
    jlt20: year === 2026 ? (i === 11 ? "40.00" : "20.00") : "80.00",
    createdAt: row.occurredAt,
    currency: "EUR",
  }));
  return readHqPortalFinance(
    { year },
    {
      db: new Proxy(
        {},
        {
          get() {
            throw new Error("Default database forbidden");
          },
        }
      ),
      guard: async () => {},
      now: () => new Date(clock),
      readers: {
        payments: async () => payments,
        commissions: async () => commissions,
      },
    }
  );
}
function rpcError(code: "CONFLICT" | "FORBIDDEN") {
  return TRPCClientError.from({
    error: {
      code: code === "CONFLICT" ? -32009 : -32003,
      message: "Synthetic transport rejection",
      data: { code, httpStatus: code === "CONFLICT" ? 409 : 403 },
    },
  });
}
function transport() {
  let who: typeof actor | null = { ...actor };
  const plans = new Map<number, HqTargetPlan>();
  const calls: Array<{ path: string; input: any; type: string }> = [];
  const held = new Set<string>();
  const pending: Array<{
    path: string;
    input: any;
    resolve: (override?: unknown) => Promise<void>;
    reject: (code: "CONFLICT" | "FORBIDDEN") => void;
  }> = [];
  let rejectSave: "CONFLICT" | "FORBIDDEN" | undefined;
  let invalidSave = false;
  function getPlan(year: number) {
    if (!plans.has(year)) plans.set(year, syntheticPlan(year));
    return structuredClone(plans.get(year)!);
  }
  async function value(path: string, input: any): Promise<unknown> {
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
    if (path === "managementHq.portalFinance")
      return syntheticFinance(input.year);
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
    if (path === "managementHq.targets") return getPlan(input.year);
    if (path === "managementHq.saveTargets") {
      if (rejectSave) throw rpcError(rejectSave);
      const next: HqTargetPlan = {
        ...getPlan(input.year),
        annual: structuredClone(input.annual),
        months: structuredClone(input.months),
        revision: (input.expectedRevision ?? 0) + (invalidSave ? 2 : 1),
        updatedAt: clock,
        updatedBy: actor.id,
        monthlyStatus: hqTargetMonthlyStatus(input.annual, input.months),
      };
      if (!invalidSave) plans.set(input.year, next);
      return structuredClone(next);
    }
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
    if (path === "managementHq.historicalBaseline")
      return emptyHqHistoricalBaseline();
    if (path === "managementHq.actions") return emptyHqActionBoard();
    if (path === "managementHq.costs") return emptyHqCostPlan(input.year);
    if (path === "managementHq.actionOwners")
      return [{ id: actor.id, name: "Synthetic manager" }];
    if (path === "managementHq.targetHistory")
      return {
        year: input.year,
        page: input.page,
        pageSize: 25,
        entries: [],
        hasMore: false,
      };
    throw new Error(`Unexpected procedure: ${path}`);
  }
  const link: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable(observer => {
        if (op.type !== "query" && op.path !== "managementHq.saveTargets")
          throw new Error(`Forbidden mutation ${op.path}`);
        calls.push({
          path: op.path,
          input: structuredClone(op.input),
          type: op.type,
        });
        const resolve = async (override?: unknown) => {
          try {
            const data = override ?? (await value(op.path, op.input));
            observer.next({ result: { data } });
            observer.complete();
          } catch (error) {
            observer.error(error as TRPCClientError<AppRouter>);
          }
        };
        const reject = (code: "CONFLICT" | "FORBIDDEN") =>
          observer.error(rpcError(code));
        const key = `${op.path}:${(op.input as any)?.year ?? ""}`;
        if (held.has(op.path) || held.has(key))
          pending.push({ path: op.path, input: op.input, resolve, reject });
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
    getPlan,
    setPlan: (plan: HqTargetPlan) =>
      plans.set(plan.year, structuredClone(plan)),
    setActor: (next: typeof who) => {
      who = next;
    },
    rejectSaves: (code?: "CONFLICT" | "FORBIDDEN") => {
      rejectSave = code;
    },
    invalidateSaveResponse: () => {
      invalidSave = true;
    },
    financeCalls: () =>
      calls.filter(call => call.path === "managementHq.portalFinance"),
    targetCalls: () =>
      calls.filter(call => call.path === "managementHq.targets"),
    mutations: () => calls.filter(call => call.type === "mutation"),
  };
}
const views: Array<{
  root: ReturnType<typeof createRoot>;
  host: HTMLElement;
  query: QueryClient;
  mounted: boolean;
}> = [];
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
  const view = { root, host, query, mounted: true };
  views.push(view);
  return view;
}
function unmount(v: ReturnType<typeof render>) {
  if (v.mounted) {
    act(() => v.root.unmount());
    v.mounted = false;
  }
  v.query.clear();
  v.host.remove();
}
afterEach(() => {
  for (const v of views.splice(0)) unmount(v);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function flush() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
  });
}
async function until(condition: () => boolean) {
  for (let i = 0; i < 60 && !condition(); i++) await flush();
  expect(condition()).toBe(true);
}
function button(label: string, scope: ParentNode = document) {
  const node = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    node =>
      node.textContent?.trim() === label ||
      node.getAttribute("aria-label") === label
  );
  expect(node, `Missing button ${label}`).toBeDefined();
  return node!;
}
async function click(label: string, scope: ParentNode = document) {
  await act(async () => button(label, scope).click());
  await flush();
}
async function field(
  label: string,
  value: string,
  scope: ParentNode = document
) {
  const node = scope.querySelector<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
  >(`[aria-label="${label}"]`);
  expect(node, `Missing field ${label}`).not.toBeNull();
  await act(async () => {
    const prototype =
      node instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : node instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(node, value);
    node!.dispatchEvent(
      new Event(node instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
  });
  await flush();
}
function inputValue(label: string) {
  return document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)
    ?.value;
}
function target(v: ReturnType<typeof render>) {
  return v.host.querySelector<HTMLElement>(
    '[aria-label="Monthly income target"]'
  );
}
function stat(v: ReturnType<typeof render>, label: string) {
  const node = [...(target(v)?.querySelectorAll("dt") ?? [])].find(
    node => node.textContent === label
  );
  return node?.nextElementSibling?.textContent;
}
async function ready(
  t: ReturnType<typeof transport>,
  v: ReturnType<typeof render>
) {
  await until(() => stat(v, "Target achieved") === "80.00%");
  expect(t.financeCalls()).toHaveLength(1);
}
async function edit(value = "480.0") {
  await click("Edit income target");
  await until(
    () =>
      !!document.querySelector('[role="dialog"] [aria-label="Target editor"]')
  );
  await field(INCOME_FIELD, value);
  await field("Reason for change", "Synthetic owner-reviewed income plan");
  expect(button("Save targets").disabled).toBe(false);
}

describe("actual Portal-first page income target query/editor lifecycle", () => {
  it("mounts the independent PTS panel without restarting current access or changing original income", async () => {
    const t = transport(),
      v = render(t);
    await ready(t, v);
    await until(
      () =>
        !!v.host
          .querySelector('[aria-label="PTS file income"]')
          ?.textContent?.includes("First invoice: end of December 2026")
    );
    expect(stat(v, "Target achieved")).toBe("80.00%");
    expect(
      t.calls.filter(row => row.path === "auth.me").length
    ).toBeLessThanOrEqual(2);
    expect(
      t.calls.filter(row => row.path === "managementHq.ptsFileIncome")
    ).toHaveLength(1);
    expect(t.mutations()).toHaveLength(0);
  });
  it("opens the existing target dialog at the selected month without creating a parallel form, autosave or source mutation", async () => {
    const t = transport(),
      v = render(t);
    await ready(t, v);
    await click("Previous month", v.host);
    await until(() => stat(v, "Full-month target") === "£200.00");
    await click("Edit income target", v.host);
    await until(() => !!document.querySelector('[role="dialog"]'));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(
      dialog.querySelectorAll('[aria-label="Target editor"]')
    ).toHaveLength(1);
    expect(dialog.querySelectorAll("input")).toHaveLength(8);
    expect(inputValue("Edit target period")).toBe("10");
    expect(inputValue(INCOME_FIELD)).toBe("200.00");
    expect(dialog.textContent).toContain("Income, not profit");
    expect(button("Save targets", dialog).disabled).toBe(true);
    await field(INCOME_FIELD, "999.99", dialog);
    await click("Close", dialog);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await click("Edit income target", v.host);
    expect(inputValue(INCOME_FIELD)).toBe("200.00");
    expect(t.mutations()).toEqual([]);
    expect(t.financeCalls()).toHaveLength(1);
  });

  it("saves normalized jltIncome through existing saveTargets, refetches the returned plan and updates visible progress", async () => {
    const t = transport(),
      v = render(t);
    await ready(t, v);
    const before = t.getPlan(2026);
    await edit();
    await click("Save targets");
    await until(() => stat(v, "Target achieved") === "50.00%");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(stat(v, "Full-month target")).toBe("£480.00");
    expect(target(v)?.textContent).toContain("£240.00 remaining to target");
    expect(t.targetCalls().length).toBeGreaterThanOrEqual(2);
    expect(t.mutations()).toHaveLength(1);
    const saved = t.mutations()[0];
    expect(saved.path).toBe("managementHq.saveTargets");
    expect(saved.input).toMatchObject({
      year: 2026,
      expectedRevision: 4,
      reason: "Synthetic owner-reviewed income plan",
    });
    expect(saved.input).not.toHaveProperty("actorId");
    expect(saved.input.months[11].jltIncome).toBe("480.00");
    expect(saved.input.annual).toEqual(before.annual);
    // The existing editor materializes legacy omitted cells as explicit unset.
    expect(saved.input.months.slice(0, 11)).toEqual(
      before.months.slice(0, 11).map(row => ({
        ...row,
        jltIncome: row.jltIncome ?? null,
      }))
    );
    const { jltIncome: _newIncome, ...legacy } = saved.input.months[11];
    const { jltIncome: _oldIncome, ...beforeLegacy } = before.months[11];
    expect(legacy).toEqual(beforeLegacy);
    expect(t.getPlan(2026).revision).toBe(5);
    expect(t.financeCalls()).toHaveLength(1);
    await click("Edit income target", v.host);
    expect(inputValue(INCOME_FIELD)).toBe("480.00");
    expect(
      document.querySelector('[aria-label="Target editor"]')?.textContent
    ).toContain("Saved revision 5");
  });

  it("blocks stale revision overwrite and reloads the latest saved income target after a conflict", async () => {
    const t = transport(),
      v = render(t);
    await ready(t, v);
    t.rejectSaves("CONFLICT");
    await edit("999.99");
    const latest = t.getPlan(2026);
    latest.revision = 5;
    latest.months[11].jltIncome = "600.00";
    t.setPlan(latest);
    await click("Save targets");
    await until(
      () =>
        document.body.textContent?.includes(
          "Your draft has not overwritten it"
        ) === true
    );
    expect(inputValue(INCOME_FIELD)).toBe("999.99");
    expect(button("Save targets").disabled).toBe(true);
    expect(stat(v, "Full-month target")).toBe("£300.00");
    await click("Save targets"); // Native disabled button cannot resubmit stale revision.
    expect(t.mutations()).toHaveLength(1);
    await click("Reload saved targets (discard draft)");
    await until(() => stat(v, "Full-month target") === "£600.00");
    expect(stat(v, "Target achieved")).toBe("40.00%");
    expect(inputValue(INCOME_FIELD)).toBe("600.00");
    expect(inputValue("Reason for change")).toBe("");
    expect(t.getPlan(2026).months[11].jltIncome).toBe("600.00");
    expect(t.mutations()).toHaveLength(1);
  });

  it("rejects a malformed save response instead of accepting a revision jump or displaying the draft as saved", async () => {
    const t = transport(),
      v = render(t);
    await ready(t, v);
    t.invalidateSaveResponse();
    const reads = t.targetCalls().length;
    await edit("480.00");
    await click("Save targets");
    await until(
      () =>
        document.body.textContent?.includes("Targets could not be saved") ===
        true
    );
    expect(inputValue(INCOME_FIELD)).toBe("480.00");
    expect(stat(v, "Target achieved")).toBe("80.00%");
    expect(stat(v, "Full-month target")).toBe("£300.00");
    expect(t.targetCalls()).toHaveLength(reads);
    expect(t.getPlan(2026).revision).toBe(4);
  });

  it("keeps one pending annual finance query across a same-year month switch, then applies that selected month's income target", async () => {
    const t = transport();
    t.held.add("managementHq.portalFinance:2026");
    const v = render(t);
    await until(
      () =>
        t.pending.some(row => row.path === "managementHq.portalFinance") &&
        !!target(v)
    );
    const key = getQueryKey(
      trpc.managementHq.portalFinance,
      { year: 2026 },
      "query"
    );
    const observer = v.query
      .getQueryCache()
      .find({ queryKey: key, exact: true });
    await click("Previous month", v.host);
    await until(() => stat(v, "Full-month target") === "£200.00");
    expect(t.financeCalls()).toHaveLength(1);
    expect(v.query.getQueryCache().find({ queryKey: key, exact: true })).toBe(
      observer
    );
    expect(observer?.getObserversCount()).toBe(1);
    expect(stat(v, "Target achieved")).toBe("Unavailable");
    await act(async () =>
      t.pending
        .find(row => row.path === "managementHq.portalFinance")!
        .resolve()
    );
    await until(() => stat(v, "Target achieved") === "60.00%");
    expect(
      v.host.querySelector('[aria-label="Recorded JLT income"]')?.textContent
    ).toContain("£120.00");
    expect(t.mutations()).toEqual([]);
  });

  it("disables duplicate submits while saving and ignores a late old-month completion after the editor boundary changes", async () => {
    const t = transport(),
      v = render(t);
    await ready(t, v);
    t.held.add("managementHq.saveTargets");
    await edit("480.00");
    await click("Save targets");
    expect(t.mutations()).toHaveLength(1);
    expect(button("Saving / loading…").disabled).toBe(true);
    expect(document.querySelector("fieldset")?.disabled).toBe(true);
    await click("Saving / loading…");
    expect(t.mutations()).toHaveLength(1);
    // Change report scope through its real control while the old request remains pending.
    await field("Reporting month", "11", v.host);
    await until(() => stat(v, "Full-month target") === "£200.00");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const reads = t.targetCalls().length;
    await act(async () =>
      t.pending.find(row => row.path === "managementHq.saveTargets")!.resolve()
    );
    await flush();
    expect(stat(v, "Full-month target")).toBe("£200.00");
    expect(stat(v, "Target achieved")).toBe("60.00%");
    expect(t.targetCalls()).toHaveLength(reads); // No post-boundary old save refetch.
    await click("Edit income target", v.host);
    expect(inputValue("Edit target period")).toBe("10");
    expect(inputValue(INCOME_FIELD)).toBe("200.00");
    expect(inputValue("Reason for change")).toBe("");
    expect(t.financeCalls()).toHaveLength(1);
  });

  it("never leaks old-year target values or pending drafts while a new year's target query is loading", async () => {
    const t = transport(),
      v = render(t);
    await ready(t, v);
    t.held.add("managementHq.saveTargets");
    await edit("777.77");
    await click("Save targets");
    t.held.add("managementHq.targets:2025");
    await field("Reporting year", "2025", v.host);
    await until(() =>
      t.pending.some(row => row.path === "managementHq.targets")
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(target(v)?.textContent).not.toContain("£300.00");
    expect(v.host.textContent).not.toContain("777.77");
    expect(button("Edit income target", v.host).disabled).toBe(true);
    await act(async () =>
      t.pending.find(row => row.path === "managementHq.saveTargets")!.resolve()
    );
    expect(target(v)?.textContent).not.toContain("777.77");
    await act(async () =>
      t.pending.find(row => row.path === "managementHq.targets")!.resolve()
    );
    await until(() => stat(v, "Full-month target") === "£900.00");
    expect(stat(v, "Target achieved")).toBe("53.33%");
    await click("Edit income target", v.host);
    expect(inputValue(INCOME_FIELD)).toBe("900.00");
    expect(inputValue("Reason for change")).toBe("");
    expect(t.financeCalls().map(row => row.input.year)).toEqual([2026, 2025]);
  });

  it("removes the income dialog, values and pending draft immediately on authority revocation and ignores its late result", async () => {
    const t = transport(),
      v = render(t);
    await ready(t, v);
    t.held.add("managementHq.saveTargets");
    await edit("777.77");
    await click("Save targets");
    const reads = t.targetCalls().length;
    t.setActor({ ...actor, role: "admin" });
    act(() =>
      v.query.setQueryData(getQueryKey(trpc.auth.me, undefined, "query"), {
        ...actor,
        role: "admin",
      })
    );
    await until(() => v.host.textContent?.includes("Access denied") === true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(v.host.textContent).not.toContain("£300.00");
    expect(v.host.textContent).not.toContain("777.77");
    await act(async () =>
      t.pending.find(row => row.path === "managementHq.saveTargets")!.resolve()
    );
    await flush();
    expect(v.host.textContent).toContain("Access denied");
    expect(t.targetCalls()).toHaveLength(reads);
    expect(t.mutations().map(row => row.path)).toEqual([
      "managementHq.saveTargets",
    ]);
  });

  it("does not refetch targets or reopen a dialog when a pending save resolves after page unmount", async () => {
    const t = transport(),
      v = render(t);
    await ready(t, v);
    t.held.add("managementHq.saveTargets");
    await edit("480.00");
    await click("Save targets");
    const reads = t.targetCalls().length;
    unmount(v);
    await act(async () =>
      t.pending.find(row => row.path === "managementHq.saveTargets")!.resolve()
    );
    await flush();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(t.targetCalls()).toHaveLength(reads);
    expect(t.mutations()).toHaveLength(1);
  });

  it("treats a target-save authority denial as a report-wide denial, not an ordinary retryable draft error", async () => {
    const t = transport(),
      v = render(t);
    await ready(t, v);
    t.rejectSaves("FORBIDDEN");
    await edit("480.00");
    await click("Save targets");
    await until(
      () =>
        v.host.textContent?.includes(
          "Management HQ access could not be verified"
        ) === true
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(
      v.host.querySelector('[aria-label="Recorded JLT income"]')
    ).toBeNull();
    expect(v.host.textContent).not.toContain("480.00");
    expect(t.mutations().map(row => row.path)).toEqual([
      "managementHq.saveTargets",
    ]);
  });
});
