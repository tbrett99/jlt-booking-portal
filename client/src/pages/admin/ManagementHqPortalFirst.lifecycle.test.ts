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
import { trpc } from "@/lib/trpc";
import { createHqPortalFinanceResult } from "@shared/management-hq-portal-finance";
import { emptyHqHistoricalBaseline } from "@shared/management-hq-history";
import { emptyHqTargetPlan } from "@shared/management-hq-targets";
import { emptyHqActionBoard } from "@shared/management-hq-actions";
import { emptyHqCostPlan } from "@shared/management-hq-costs";
import { buildPtsFileIncomeReport } from "@shared/pts-file-income";
import ManagementHqPortalFirst from "./ManagementHqPortalFirst";

(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
// Only chart sizing is substituted; auth, tRPC hooks, QueryClient and page are real.
vi.mock("recharts", async importOriginal => {
  const original = await importOriginal<any>();
  return {
    ...original,
    ResponsiveContainer: ({ children }: any) =>
      React.createElement(
        "div",
        null,
        React.cloneElement(children, { width: 700, height: 300 })
      ),
  };
});
const actor = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
function financeResult(year: number) {
  const result = createHqPortalFinanceResult(
    { year },
    new Date("2026-12-04T12:00:00Z")
  );
  for (const row of result.months)
    Object.assign(row, {
      status: "available",
      gcStatus: "available",
      commissionStatus: "available",
      gcGrossMinor: (year === 2026 ? 120000 : 340000) + row.month,
      commissionMinor: (year === 2026 ? 24000 : 56000) + row.month,
    });
  return result;
}
function transport() {
  let who: typeof actor | null = { ...actor };
  const heldYears = new Set<number>();
  const calls: Array<{ path: string; input: any }> = [];
  const aborted: number[] = [];
  const pending: Array<{
    year: number;
    resolve: (value?: unknown) => void;
    deny: () => void;
  }> = [];
  function value(path: string, input: any): unknown {
    if (path === "auth.me") return who;
    if (path === "managementHq.ptsFileIncome")
      return {
        actorId: who?.id,
        report: buildPtsFileIncomeReport(
          { year: input.year, counts: Array(12).fill(0) },
          new Date("2026-12-04T12:00:00.000Z")
        ),
      };
    if (path === "managementHq.portalAccess")
      return { actorId: who?.id, checkedAt: "2026-12-04T12:00:00Z" };
    if (path === "managementHq.portalFinance") return financeResult(input.year);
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
        asOf: "2026-12-04T12:00:00Z",
        newMembers: { status: "available", data: { rows: [] } },
        movements: {
          status: "available",
          data: {
            joinedPersons: 1,
            noticePersons: 0,
            cancellationPersons: 0,
          },
        },
      };
    if (path === "managementHq.historicalBaseline")
      return emptyHqHistoricalBaseline();
    if (path === "managementHq.targets") return emptyHqTargetPlan(input.year);
    if (path === "managementHq.actions") return emptyHqActionBoard();
    if (path === "managementHq.actionOwners")
      return [{ id: 47, name: "Manager" }];
    if (path === "managementHq.costs") return emptyHqCostPlan(input.year);
    throw new Error(`Unexpected procedure: ${path}`);
  }
  const link: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable(observer => {
        if (op.type !== "query")
          throw new Error("Mutations forbidden in lifecycle test");
        calls.push({ path: op.path, input: op.input });
        const year = (op.input as { year?: number } | undefined)?.year;
        let settled = false;
        const onAbort = () => {
          if (!settled && op.path === "managementHq.portalFinance")
            aborted.push(year!);
        };
        op.signal?.addEventListener("abort", onAbort, { once: true });
        const resolve = (result = value(op.path, op.input)) => {
          settled = true;
          observer.next({ result: { data: result } });
          observer.complete();
        };
        const deny = () => {
          settled = true;
          observer.error(
            TRPCClientError.from({
              error: {
                code: -32003,
                message: "Active Super Admin access required.",
                data: { code: "FORBIDDEN", httpStatus: 403 },
              },
            })
          );
        };
        if (op.path === "managementHq.portalFinance" && heldYears.has(year!))
          pending.push({ year: year!, resolve, deny });
        else queueMicrotask(() => resolve());
        return () => op.signal?.removeEventListener("abort", onAbort);
      });
  return {
    client: trpc.createClient({ links: [link] }),
    calls,
    aborted,
    pending,
    heldYears,
    setActor: (next: typeof who) => {
      who = next;
    },
    financeCalls: () =>
      calls.filter(call => call.path === "managementHq.portalFinance"),
  };
}
const views: Array<{
  root: ReturnType<typeof createRoot>;
  host: HTMLElement;
  query: QueryClient;
}> = [];
function render(
  t: ReturnType<typeof transport>,
  query = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      React.createElement(
        trpc.Provider,
        {
          client: t.client,
          queryClient: query,
        },
        React.createElement(
          QueryClientProvider,
          { client: query },
          React.createElement(ManagementHqPortalFirst)
        )
      )
    )
  );
  const view = { root, host, query };
  views.push(view);
  return view;
}
async function flush() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 30));
  });
}
async function until(condition: () => boolean) {
  for (let i = 0; i < 60 && !condition(); i++) await flush();
  expect(condition()).toBe(true);
}
async function click(v: ReturnType<typeof render>, label: string) {
  const button = [...v.host.querySelectorAll("button")].find(
    node =>
      node.textContent?.trim() === label ||
      node.getAttribute("aria-label") === label
  );
  expect(button, `Missing ${label}`).toBeDefined();
  await act(async () => button!.click());
  await flush();
}
async function selectYear(v: ReturnType<typeof render>, year: number) {
  const node = v.host.querySelector(
    '[aria-label="Reporting year"]'
  ) as HTMLSelectElement;
  await act(async () => {
    node.value = String(year);
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flush();
}
function headline(v: ReturnType<typeof render>, label: string) {
  return (
    [...v.host.querySelectorAll("article")].find(
      node => node.querySelector("h2")?.textContent === label
    )?.textContent ?? ""
  );
}
function annualQuery(v: ReturnType<typeof render>, year: number) {
  return v.query.getQueryCache().find({
    queryKey: getQueryKey(trpc.managementHq.portalFinance, { year }, "query"),
    exact: true,
  });
}
const network = vi.fn(() => {
  throw new Error("Real network forbidden");
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-04T12:00:00Z"));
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
afterEach(() => {
  for (const v of views.splice(0)) {
    act(() => v.root.unmount());
    v.query.clear();
    v.host.remove();
  }
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("Portal-first annual finance real query lifecycle", () => {
  it("keeps recorded native November remittances visible after switching from December during a provider outage", async () => {
    const t = transport();
    t.heldYears.add(2026);
    const v = render(t);
    await until(() => t.pending.length === 1);
    const raw = financeResult(2026);
    for (const row of raw.months)
      Object.assign(row, {
        status: "unavailable",
        reason: "provider_timeout",
        gcStatus: "unavailable",
        gcReason: "provider_timeout",
        gcGrossMinor: null,
      });
    Object.assign(raw.months[11], {
      commissionStatus: "available",
      commissionReason: null,
      commissionMinor: 476004,
    });
    Object.assign(raw.months[10], {
      commissionStatus: "unavailable",
      commissionReason: "non_gbp_income",
      commissionMinor: null,
      commissionByCurrency: [
        { currency: "EUR", minor: 9876 },
        { currency: "GBP", minor: 123456 },
      ],
    });
    await act(async () => t.pending[0].resolve(raw));
    await until(() =>
      headline(v, "Remittance retained amount").includes("£4,760.04")
    );
    await click(v, "Previous month");
    expect(t.financeCalls()).toHaveLength(1);
    expect(t.aborted).toEqual([]);
    expect(headline(v, "Remittance retained amount")).toContain("EUR 98.76");
    expect(headline(v, "Remittance retained amount")).toContain("GBP 1,234.56");
    expect(headline(v, "GoCardless recorded payouts")).toContain(
      "GoCardless read timed out"
    );
  });
  it("keeps a completed annual observer and selects November without another finance read", async () => {
    const t = transport(),
      v = render(t);
    await until(() =>
      headline(v, "GoCardless recorded payouts").includes("£1,200.12")
    );
    const query = annualQuery(v, 2026);
    t.heldYears.add(2026); // A needless remount read would now blank both headlines.
    await click(v, "Previous month");
    expect(t.financeCalls()).toHaveLength(1);
    expect(t.aborted).toEqual([]);
    expect(annualQuery(v, 2026)).toBe(query);
    expect(query?.getObserversCount()).toBe(1);
    expect(headline(v, "GoCardless recorded payouts")).toContain("£1,200.11");
    expect(headline(v, "Remittance retained amount")).toContain("£240.11");
  });
  it("keeps a pending annual read alive across a same-year switch and adopts its November row", async () => {
    const t = transport();
    t.heldYears.add(2026);
    const v = render(t);
    await until(
      () =>
        t.pending.length === 1 &&
        !!v.host.querySelector('[aria-label="Reporting month"]')
    );
    const query = annualQuery(v, 2026);
    await click(v, "Previous month");
    expect(t.financeCalls()).toHaveLength(1);
    expect(t.aborted).toEqual([]);
    expect(annualQuery(v, 2026)).toBe(query);
    await act(async () => t.pending[0].resolve());
    await until(() =>
      headline(v, "Remittance retained amount").includes("£240.11")
    );
    expect(headline(v, "GoCardless recorded payouts")).toContain("£1,200.11");
  });
  it("queries the new year and never carries the old year's amounts while it loads", async () => {
    const t = transport(),
      v = render(t);
    await until(() =>
      headline(v, "Remittance retained amount").includes("£240.12")
    );
    t.heldYears.add(2025);
    await selectYear(v, 2025);
    expect(t.financeCalls().map(call => call.input.year)).toEqual([2026, 2025]);
    expect(v.host.textContent).not.toContain("£1,200.12");
    expect(v.host.textContent).not.toContain("£240.12");
    expect(headline(v, "Remittance retained amount")).toContain("Loading…");
    await act(async () => t.pending[0].resolve());
    await until(() =>
      headline(v, "Remittance retained amount").includes("£560.12")
    );
    expect(headline(v, "GoCardless recorded payouts")).toContain("£3,400.12");
  });
  it("rejects a mismatched-year response rather than displaying old figures", async () => {
    const t = transport(),
      v = render(t);
    await until(() =>
      headline(v, "Remittance retained amount").includes("£240.12")
    );
    t.heldYears.add(2025);
    await selectYear(v, 2025);
    await act(async () => t.pending[0].resolve(financeResult(2026)));
    await until(
      () => v.host.textContent?.includes("Finance is unavailable") === true
    );
    expect(v.host.textContent).not.toContain("£240.12");
    expect(v.host.textContent).not.toContain("£1,200.12");
  });
  it("cancels an old-year pending read and ignores its late completion", async () => {
    const t = transport();
    t.heldYears.add(2026);
    const v = render(t);
    await until(() => t.pending.length === 1);
    await selectYear(v, 2025);
    await until(() =>
      headline(v, "Remittance retained amount").includes("£560.12")
    );
    expect(t.aborted).toContain(2026);
    await act(async () => t.pending[0].resolve());
    await flush();
    expect(headline(v, "Remittance retained amount")).toContain("£560.12");
    expect(v.host.textContent).not.toContain("£240.12");
  });
  it.each([
    ["logout", null],
    ["role revocation", { ...actor, role: "admin" }],
    ["inactive account", { ...actor, isActive: false }],
    ["portal revocation", { ...actor, portalStatus: "inactive" }],
  ])("hides completed figures immediately on %s", async (_label, next) => {
    const t = transport(),
      v = render(t);
    await until(() =>
      headline(v, "Remittance retained amount").includes("£240.12")
    );
    act(() =>
      v.query.setQueryData(getQueryKey(trpc.auth.me, undefined, "query"), next)
    );
    await flush();
    expect(v.host.textContent).toContain("Access denied");
    expect(v.host.textContent).not.toContain("£240.12");
    expect(
      v.host.querySelector('[aria-label="Management HQ Portal-first"]')
    ).toBeNull();
  });
  it("requires the changed actor's own access and fresh finance; old late results stay hidden", async () => {
    const t = transport();
    t.heldYears.add(2026);
    const v = render(t);
    await until(() => t.pending.length === 1);
    const next = { ...actor, id: 99 };
    t.setActor(next);
    act(() =>
      v.query.setQueryData(getQueryKey(trpc.auth.me, undefined, "query"), next)
    );
    await flush();
    expect(v.host.textContent).toContain("Access denied"); // Old portalAccess.actorId must not authorise actor 99.
    expect(t.aborted).toContain(2026);
    await act(async () => t.pending[0].resolve());
    await flush();
    expect(v.host.textContent).not.toContain("£240.12");
    await click(v, "Retry access");
    await until(() => t.pending.length === 2);
    expect(
      t.calls.filter(call => call.path === "managementHq.portalAccess")
    ).toHaveLength(2);
    expect(v.host.textContent).not.toContain("£240.12");
    await act(async () => t.pending[1].resolve());
    await until(() =>
      headline(v, "Remittance retained amount").includes("£240.12")
    );
  });
  it("still hides every report on a fresh finance authority denial", async () => {
    const t = transport(),
      v = render(t);
    await until(() =>
      headline(v, "Remittance retained amount").includes("£240.12")
    );
    t.heldYears.add(2026);
    await click(v, "Refresh HQ sections");
    await until(() => t.pending.length === 1);
    await act(async () => t.pending[0].deny());
    await until(
      () =>
        v.host.textContent?.includes(
          "Management HQ access could not be verified"
        ) === true
    );
    expect(v.host.textContent).not.toContain("£240.12");
    expect(
      v.host.querySelector('[aria-label="Management HQ Portal-first"]')
    ).toBeNull();
  });
});
