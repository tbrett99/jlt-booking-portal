// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import type { AppRouter } from "../../../../server/routers";
import { trpc } from "@/lib/trpc";
import {
  canonicalHqJson,
  getHqReport,
} from "../../../../server/management-hq-engine";
import { withHqLiveReportMetadata } from "../../../../server/management-hq-live-report";
import { validateHqWireEntity } from "../../../../server/management-hq-wire-contract";
import examples from "../../../../server/fixtures/management-hq-implemented-http-examples.json";
import {
  buildHqCommercialView,
  validateHqCommercialBreakdown,
} from "@shared/management-hq-commercial";
import { createHqPortalFinanceResult } from "@shared/management-hq-portal-finance";
import {
  emptyHqHistoricalBaseline,
  HQ_HISTORY_DEFINITIONS,
} from "@shared/management-hq-history";
import { emptyHqTargetPlan } from "@shared/management-hq-targets";
import { emptyHqActionBoard } from "@shared/management-hq-actions";
import { emptyHqCostPlan } from "@shared/management-hq-costs";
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
const clock = "2026-12-04T12:00:00.000Z";
const actor = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
const network = vi.fn(() => {
  throw Error("Real network forbidden in commercial lifecycle tests");
});

// Saved wire evidence goes through the existing projection/financial engine.
// No display-money helper manufactures totals, and no bootstrap/provider is imported.
async function overview(year: number, beforeDecember = false) {
  const body = structuredClone(examples.beforeAmendment.body);
  const entities: Record<string, any> = {};
  for (const id of [1, 2, 3]) {
    const payload = structuredClone(body.items[0].payload);
    const month = beforeDecember || (year === 2026 && id === 1) ? 11 : 12;
    const date = `${year}-${month}-02`;
    Object.assign(payload, {
      orbitBookingId: id,
      bookingRef: `OFFLINE-${year}-${id}`,
      bookedOn: date,
    });
    Object.assign(payload.dates, {
      bookedOn: date,
      managementDate: date,
      month: `${year}-${month}`,
    });
    const entity = validateHqWireEntity({
      entityType: "booking",
      entityId: id,
      revision: 1,
      payload,
    } as any);
    entities[`booking:${id}`] = {
      entity,
      canonicalPayload: canonicalHqJson(entity),
      absent: false,
    };
  }
  const business = validateHqWireEntity({
    entityType: "business",
    entityId: 90052,
    revision: 1,
    payload: {
      orbitTenantId: 90052,
      isActive: true,
      account: { businessName: "Offline source company", accountType: "real" },
      identity: body.items[0].payload.identity,
      configuredCardFeeRates: {},
      membershipHistoryAvailable: false,
      portalMembershipJoinDate: null,
    },
  } as any);
  entities["business:90052"] = {
    entity: business,
    canonicalPayload: canonicalHqJson(business),
    absent: false,
  };
  const state: any = {
    wireVersion: "1.0.0",
    version: 1,
    scope: body.scope,
    resumeCursor: body.resumeCursor,
    entities,
    seqProofs: {},
    metadata: {
      ...body,
      sourceObservationWindow: beforeDecember
        ? { from: "2026-11-24T11:59:59.000Z", to: "2026-11-24T12:00:00.000Z" }
        : { from: "2026-12-04T11:59:59.000Z", to: clock },
      publishedAt: beforeDecember ? "2026-11-24T12:00:10.000Z" : clock,
      counts: { bookingCount: 3, businessCount: 1 },
    },
  };
  const raw = await getHqReport(
    state,
    { resolve: async () => null, resolveCurrentOwner: async () => null },
    { year },
    { details: { kind: "summary" } }
  );
  const report = withHqLiveReportMetadata(
    raw,
    state,
    { configured: true, readEnabled: true, freshnessSeconds: 900 },
    Date.parse(clock)
  );
  report.agents = [];
  const result = {
    status: "available" as const,
    report,
    summaryBuiltAt: clock,
    sourceVersion: 1,
    cache: "saved" as const,
    reason: null,
    updateState: beforeDecember ? ("attention" as const) : ("idle" as const),
    provisionalCurrentOwnerParticipationCount: 0,
    provisionalActiveBookingOwnerCount: 0,
  };
  expect(
    buildHqCommercialView(result, { year, month: 12 }, new Date(clock)).status
  ).toBe("available");
  return result;
}
function manual() {
  const result = emptyHqHistoricalBaseline();
  Object.assign(result, {
    revision: 1,
    updatedBy: 47,
    updatedAt: clock,
    reason: "Saved independent commercial history",
  });
  for (const metric of ["grossSales", "bookingCount", "grossProfit"] as const)
    Object.assign(result.months[11][metric], {
      value:
        metric === "grossSales"
          ? "2408634.58"
          : metric === "bookingCount"
            ? 125
            : "240863.45",
      status: "user_confirmed",
      coverage: "full_month",
      sourceReference: "Saved user monthly figures",
      definitionVersion: HQ_HISTORY_DEFINITIONS[metric],
      changedRevision: 1,
      updatedAt: clock,
      updatedBy: 47,
    });
  return result;
}
function finance(year: number) {
  const result = createHqPortalFinanceResult({ year }, new Date(clock));
  for (const row of result.months)
    Object.assign(row, {
      status: "available",
      gcStatus: "available",
      commissionStatus: "available",
      gcGrossMinor: 24000,
      commissionMinor: 4000,
    });
  return result;
}
function rejection(forbidden = false) {
  return forbidden
    ? TRPCClientError.from({
        error: {
          code: -32003,
          message: "private authority denial",
          data: { code: "FORBIDDEN", httpStatus: 403 },
        },
      })
    : new Error("private source failure");
}
function breakdown(year: number, month: number) {
  const count = month === 12 ? 2 : 1;
  const coverage = {
    knownSum: month === 12 ? "20000.00" : "10000.00",
    coveredCount: count,
    eligibleCount: count,
    missingCount: 0,
    estimatedCount: 0,
    actualRecordedCount: count,
  };
  const result = {
    status: "available",
    reason: null,
    year,
    month,
    calculatedAt: clock,
    source: {
      publishedVersion: 1,
      generationId: 1,
      observedFrom: "2026-12-04T11:59:59.000Z",
      observedTo: clock,
      publishedAt: clock,
      sourceAgeSeconds: 0,
      stale: false,
      updateState: "idle",
      historyCoverage: "unknown",
    },
    owners: [
      {
        userId: 101,
        name: `${month === 12 ? "December" : "November"} current owner`,
        attribution: "provisional_current_owner",
        bookingCount: count,
        grossSales: coverage,
        grossProfit: coverage,
        averageBookingValue: "10000.00",
      },
    ],
    suppliers: [
      {
        key: "supplier:1",
        name: "Saved supplier",
        listedOnActiveBookings: count,
        identity: "source_id",
      },
    ],
    ownerGroups: 1,
    supplierGroups: 1,
    shownLimit: 10,
    activeBookings: count,
    unresolvedActiveBookings: 0,
    supplierIdentityWarnings: 0,
    basis: "saved_reporting_date_cohort",
  };
  expect(validateHqCommercialBreakdown(result, year, month)).toBeDefined();
  return result;
}
function transport() {
  let who: typeof actor | null = { ...actor };
  let baseline = manual();
  const calls: Array<{ path: string; input: any; type: string }> = [];
  const held = new Set<string>();
  const failures = new Map<string, boolean>();
  const aborted: Array<{ path: string; input: any }> = [];
  const pending: Array<{
    path: string;
    input: any;
    resolve: (value?: unknown) => Promise<void>;
    reject: (forbidden?: boolean) => void;
  }> = [];
  async function value(path: string, input: any): Promise<any> {
    if (failures.has(path)) throw rejection(failures.get(path));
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
    if (path === "managementHq.businessOverview") return overview(input.year);
    if (path === "managementHq.commercialBreakdown")
      return breakdown(input.year, input.month);
    if (path === "managementHq.portalFinance") return finance(input.year);
    if (path === "managementHq.historicalBaseline")
      return structuredClone(baseline);
    if (path === "managementHq.saveHistoricalBaseline") {
      const revision = baseline.revision! + 1;
      baseline = {
        ...baseline,
        months: input.months.map((row: any, index: number) => ({
          month: row.month,
          ...Object.fromEntries(
            (["grossSales", "bookingCount", "grossProfit"] as const).map(
              metric => [
                metric,
                {
                  ...baseline.months[index][metric],
                  ...row[metric],
                  changedRevision: revision,
                  updatedAt: clock,
                  updatedBy: actor.id,
                },
              ]
            )
          ),
        })),
        revision,
        reason: input.reason,
        updatedAt: clock,
        updatedBy: actor.id,
      } as any;
      return structuredClone(baseline);
    }
    if (path === "managementHq.targets") return emptyHqTargetPlan(input.year);
    if (path === "managementHq.costs") return emptyHqCostPlan(input.year);
    if (path === "managementHq.actions") return emptyHqActionBoard();
    if (path === "managementHq.actionOwners")
      return [{ id: 47, name: "Manager" }];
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
    if (path === "managementHq.portalSummary")
      return {
        section: input.section,
        period: { ...input, timezone: "Europe/London" },
        status: "unavailable",
      };
    throw Error(`Unexpected procedure ${path}`);
  }
  const link: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable(observer => {
        if (
          op.type !== "query" &&
          op.path !== "managementHq.saveHistoricalBaseline"
        )
          throw Error(`Forbidden mutation ${op.path}`);
        calls.push({
          path: op.path,
          input: structuredClone(op.input),
          type: op.type,
        });
        let settled = false;
        const abort = () => {
          if (!settled) aborted.push({ path: op.path, input: op.input });
        };
        op.signal?.addEventListener("abort", abort, { once: true });
        const resolve = async (override?: unknown) => {
          try {
            const data = override ?? (await value(op.path, op.input));
            settled = true;
            observer.next({ result: { data } });
            observer.complete();
          } catch (error) {
            settled = true;
            observer.error(error as any);
          }
        };
        const reject = (forbidden = false) => {
          settled = true;
          observer.error(rejection(forbidden) as any);
        };
        const key = `${op.path}:${(op.input as any)?.year}:${(op.input as any)?.month ?? ""}`;
        if (held.has(op.path) || held.has(key))
          pending.push({ path: op.path, input: op.input, resolve, reject });
        else
          queueMicrotask(() => {
            void resolve();
          });
        return () => op.signal?.removeEventListener("abort", abort);
      });
  return {
    client: trpc.createClient({ links: [link] }),
    calls,
    held,
    failures,
    pending,
    aborted,
    setActor: (next: typeof who) => {
      who = next;
    },
    baseline: () => structuredClone(baseline),
    setBaseline: (next: ReturnType<typeof manual>) => {
      baseline = structuredClone(next);
    },
    annual: () => calls.filter(c => c.path === "managementHq.businessOverview"),
    detail: () =>
      calls.filter(c => c.path === "managementHq.commercialBreakdown"),
  };
}
type View = {
  root: ReturnType<typeof createRoot>;
  host: HTMLElement;
  query: QueryClient;
  mounted: boolean;
};
const views: View[] = [];
function render(
  t: ReturnType<typeof transport>,
  query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
) {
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
  v.host.remove();
}
async function flush() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
  });
}
async function until(condition: () => boolean) {
  for (let i = 0; i < 60 && !condition(); i++) await flush();
  expect(condition()).toBe(true);
}
function commercial(v: View) {
  return v.host.querySelector<HTMLElement>(
    '[aria-label="Orbit booking performance"]'
  );
}
function stat(v: View, label = "Active gross sales") {
  return commercial(v)?.querySelector(`[aria-label="${label}"] dd`)
    ?.textContent;
}
async function click(v: View, label: string, scope: ParentNode = v.host) {
  const button = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    n =>
      n.textContent?.trim() === label || n.getAttribute("aria-label") === label
  );
  expect(button, `Missing ${label}`).toBeDefined();
  await act(async () => button!.click());
  await flush();
}
async function year(v: View, value: number) {
  const n = v.host.querySelector<HTMLSelectElement>(
    '[aria-label="Reporting year"]'
  )!;
  await act(async () => {
    n.value = String(value);
    n.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flush();
}
async function field(v: View, label: string, value: string) {
  const n = v.host.querySelector<HTMLInputElement | HTMLSelectElement>(
    `[aria-label="${label}"]`
  )!;
  expect(n, `Missing ${label}`).not.toBeNull();
  await act(async () => {
    const prototype =
      n instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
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
function profit(v: View) {
  return (
    [...v.host.querySelectorAll("article")].find(
      n => n.querySelector("h2")?.textContent === "Booking gross profit"
    )?.textContent ?? ""
  );
}
function annualQuery(v: View, year = 2026) {
  return v.query.getQueryCache().find({
    queryKey: getQueryKey(
      trpc.managementHq.businessOverview,
      { year },
      "query"
    ),
    exact: true,
  });
}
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
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      constructor() {
        throw Error("Real XHR forbidden");
      }
    }
  );
});
afterEach(() => {
  for (const v of views.splice(0)) {
    unmount(v);
    v.query.clear();
  }
  expect(network).not.toHaveBeenCalled();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Portal-first commercial real query lifecycle", () => {
  it("reads one annual cached overview without initial detail, legacy full report, mutation, polling, focus or reconnect reads", async () => {
    const t = transport(),
      v = render(t);
    await until(() => stat(v) === "£20,000.00");
    expect(t.annual()).toEqual([
      {
        path: "managementHq.businessOverview",
        input: { year: 2026 },
        type: "query",
      },
    ]);
    expect(t.detail()).toEqual([]);
    expect(
      t.calls.some(
        c =>
          /managementHq\.(report|status|agentGrowth|portalOverview|regularUpdatesStatus|source|store)$/.test(
            c.path
          ) || c.type === "mutation"
      )
    ).toBe(false);
    const q = annualQuery(v)!;
    expect(q.options).toMatchObject({
      retry: false,
      gcTime: 0,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    });
    expect(q.options.refetchInterval).toBeUndefined();
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await flush();
    expect(t.annual()).toHaveLength(1);
    expect(t.detail()).toHaveLength(0);
    expect(v.host.textContent).toContain("£2,408,634.58");
    await click(v, "Manual 2026");
    expect(v.host.textContent).toContain("£2,408,634.58");
    expect(t.baseline().months[11].grossSales.value).toBe("2408634.58");
  });
  it("does not display a cached annual overview until this mounted actor's fresh read completes", async () => {
    const t = transport();
    t.held.add("managementHq.businessOverview");
    const query = new QueryClient();
    query.setQueryData(
      getQueryKey(trpc.managementHq.businessOverview, { year: 2026 }, "query"),
      await overview(2026)
    );
    const v = render(t, query);
    await until(() => t.pending.length === 1 && !!commercial(v));
    expect(annualQuery(v)?.state.data).toBeDefined();
    expect(stat(v)).toBeUndefined();
    expect(commercial(v)?.textContent).not.toContain("£20,000.00");
    expect(v.host.textContent).toContain("£2,408,634.58");
    await act(async () => t.pending[0].resolve());
    await until(() => stat(v) === "£20,000.00");
    expect(t.annual()).toHaveLength(1);
    expect(t.detail()).toEqual([]);
  });
  it("withholds cached commercial amounts during explicit refresh while finance and manual results recover independently", async () => {
    const t = transport(),
      v = render(t);
    await until(() => stat(v) === "£20,000.00");
    t.held.add("managementHq.businessOverview");
    await click(v, "Refresh HQ sections");
    await until(() => t.pending.length === 1);
    expect(stat(v)).toBeUndefined();
    expect(commercial(v)?.textContent).not.toContain("£20,000.00");
    expect(v.host.textContent).toContain("£240.00");
    expect(profit(v)).toContain("£240,863.45");
    await act(async () => t.pending[0].resolve());
    await until(() => stat(v) === "£20,000.00");
    expect(t.annual()).toHaveLength(2);
    expect(t.detail()).toEqual([]);
  });
  it("keeps a delayed annual query alive across month switching and consumes the selected November row, not December", async () => {
    const t = transport();
    t.held.add("managementHq.businessOverview");
    const v = render(t);
    await until(() => t.pending.length === 1 && !!commercial(v));
    expect(v.host.textContent).toContain("£2,408,634.58");
    expect(v.host.textContent).toContain("£240.00");
    const q = annualQuery(v);
    await click(v, "Previous month");
    expect(t.annual()).toHaveLength(1);
    expect(annualQuery(v)).toBe(q);
    expect(q?.getObserversCount()).toBe(1);
    expect(
      t.aborted.filter(c => c.path === "managementHq.businessOverview")
    ).toEqual([]);
    await act(async () => t.pending[0].resolve());
    await until(() => stat(v) === "£10,000.00");
    expect(commercial(v)?.textContent).toContain("November 2026");
    expect(stat(v)).not.toBe("£20,000.00");
    expect(t.detail()).toEqual([]);
  });
  it("selects a completed annual summary without remounting or rereading it on month changes", async () => {
    const t = transport(),
      v = render(t);
    await until(() => stat(v) === "£20,000.00");
    const q = annualQuery(v);
    t.held.add("managementHq.businessOverview");
    await click(v, "Previous month");
    expect(stat(v)).toBe("£10,000.00");
    expect(annualQuery(v)).toBe(q);
    expect(t.annual()).toHaveLength(1);
    expect(t.detail()).toEqual([]);
  });
  it("keeps entered manual profit first while Orbit is delayed and never blends it after imported profit arrives", async () => {
    const t = transport();
    t.held.add("managementHq.businessOverview");
    const v = render(t);
    await until(() => profit(v).includes("£240,863.45"));
    expect(profit(v)).toContain("Manual 2026");
    await act(async () => t.pending[0].resolve());
    await until(() => stat(v) === "£20,000.00");
    expect(
      commercial(v)?.querySelector(
        '[aria-label="Source confirmed gross booking profit"]'
      )?.textContent
    ).toContain("£3,000.00");
    expect(profit(v)).toContain("£240,863.45");
    expect(profit(v)).not.toContain("£3,000.00");
    expect(t.baseline().months[11].grossProfit.value).toBe("240863.45");
  });
  it("blank manual profit falls back to saved source profit independently of Portal finance without writing manual history", async () => {
    const t = transport(),
      before = t.baseline();
    before.months[11].grossProfit =
      emptyHqHistoricalBaseline().months[11].grossProfit;
    t.setBaseline(before);
    t.failures.set("managementHq.portalFinance", false);
    const v = render(t);
    await until(() => profit(v).includes("£3,000.00"));
    expect(profit(v)).toContain("Orbit · saved");
    expect(profit(v)).toContain(
      "confirmed source-eligible bookings · not JLT income"
    );
    expect(v.host.textContent).toContain("Finance is unavailable");
    expect(v.host.textContent).toContain("£2,408,634.58");
    expect(t.baseline()).toEqual(before);
    expect(t.calls.filter(c => c.type === "mutation")).toEqual([]);
  });
  it("marks stale saved-source profit honestly when manual profit is withdrawn without filling that saved cell", async () => {
    const t = transport(),
      before = t.baseline();
    Object.assign(before.months[11].grossProfit, {
      value: null,
      status: "withdrawn",
      coverage: "missing",
    });
    t.setBaseline(before);
    t.held.add("managementHq.businessOverview");
    const v = render(t);
    await until(() => t.pending.length === 1);
    const raw = await overview(2026);
    raw.report.sourceObservationWindow = {
      from: "2026-11-22T11:59:59.000Z",
      to: "2026-11-22T12:00:00.000Z",
    };
    raw.report.publishedAt = "2026-11-22T12:00:00.000Z";
    raw.report.stale = true;
    raw.report.sourceAgeSeconds = 1036800;
    await act(async () => t.pending[0].resolve(raw));
    await until(() => profit(v).includes("£3,000.00"));
    expect(profit(v)).toContain("Orbit · saved stale values");
    expect(commercial(v)?.textContent).toContain("Saved Orbit source is stale");
    expect(t.baseline()).toEqual(before);
    expect(t.calls.filter(c => c.type === "mutation")).toEqual([]);
  });
  it("explains an old empty December source without zero business or replacing manual history", async () => {
    const t = transport(),
      before = t.baseline();
    t.held.add("managementHq.businessOverview");
    const v = render(t);
    await until(() => t.pending.length === 1);
    const old = await overview(2026, true);
    expect(old.report.monthly[11].totals.bookingCount).toBe(0);
    expect(old.report.monthly[11].totals.grossSales.knownSum).toBeNull();
    await act(async () => t.pending[0].resolve(old));
    await until(
      () =>
        commercial(v)?.textContent?.includes(
          "December figures are not available yet"
        ) === true
    );
    expect(
      commercial(v)?.querySelector('[aria-label="Active bookings"] dd')
    ).toBeNull();
    expect(commercial(v)?.textContent).not.toContain("NO_ACTIVE_BOOKINGS");
    expect(commercial(v)?.textContent).not.toContain("0 covered / 0 eligible");
    expect(commercial(v)?.textContent).toContain("24 Nov 2026, 12:00");
    expect(profit(v)).toContain("£240,863.45");
    expect(v.host.textContent).toContain("£2,408,634.58");
    expect(t.baseline()).toEqual(before);
    expect(t.annual()).toHaveLength(1);
    expect(t.detail()).toEqual([]);
    expect(t.calls.filter(c => c.type === "mutation")).toEqual([]);
    expect(
      t.calls.some(c =>
        /managementHq\.(status|report|run|finishInitialImport)/.test(c.path)
      )
    ).toBe(false);
  });
  it("opens old saved sales history locally without filling December from November or starting another source read", async () => {
    const t = transport();
    t.held.add("managementHq.businessOverview");
    const v = render(t);
    await until(() => t.pending.length === 1);
    await act(async () => t.pending[0].resolve(await overview(2026, true)));
    await until(
      () =>
        commercial(v)?.textContent?.includes(
          "December figures are not available yet"
        ) === true
    );
    const before = structuredClone(t.calls);
    await click(v, "View saved sales history", commercial(v)!);
    await click(v, "View exact sales table", commercial(v)!);
    const rows = [...commercial(v)!.querySelectorAll("tbody tr")];
    const november = rows.find(
      row => row.querySelector("th")?.textContent === "November"
    );
    const december = rows.find(
      row => row.querySelector("th")?.textContent === "December"
    );
    expect(november?.textContent).toContain("£30,000.00");
    expect(december?.textContent).toContain("Unavailable");
    expect(december?.querySelectorAll("td")[1]?.textContent).toBe(
      "Unavailable"
    );
    expect(
      commercial(v)?.querySelector('[aria-label="Active gross sales"] dd')
    ).toBeNull();
    expect(t.calls).toEqual(before);
    expect(t.detail()).toEqual([]);
    expect(t.calls.filter(c => c.type === "mutation")).toEqual([]);
  });
  it("saves a manual correction only through the original editor and never rewrites or blends the Orbit summary", async () => {
    const t = transport(),
      v = render(t);
    await until(() => stat(v) === "£20,000.00");
    const before = t.baseline();
    await click(v, "Data & targets");
    await click(v, "Enter or review 2026 figures");
    await field(v, "Edit baseline month", "11");
    await field(v, "Booking gross profit (£)", "250000.00");
    await click(v, "Save figures");
    await until(() => profit(v).includes("£250,000.00"));
    const writes = t.calls.filter(c => c.type === "mutation");
    expect(writes).toHaveLength(1);
    expect(writes[0].path).toBe("managementHq.saveHistoricalBaseline");
    expect(writes[0].input).not.toHaveProperty("actorId");
    expect(writes[0].input.months[11].grossProfit.value).toBe("250000.00");
    expect(t.baseline().months[11].grossSales.value).toBe(
      before.months[11].grossSales.value
    );
    expect(t.baseline().months[11].bookingCount.value).toBe(125);
    expect(t.annual()).toHaveLength(1);
    expect(stat(v)).toBe("£20,000.00");
    expect(t.detail()).toEqual([]);
  });
  it("cancels an old-year held annual read and never shows its late result in the new year", async () => {
    const t = transport();
    t.held.add("managementHq.businessOverview:2026:");
    const v = render(t);
    await until(() => t.pending.length === 1);
    await year(v, 2025);
    await until(() => stat(v) === "£30,000.00");
    expect(t.annual().map(c => c.input)).toEqual([
      { year: 2026 },
      { year: 2025 },
    ]);
    expect(t.aborted).toContainEqual({
      path: "managementHq.businessOverview",
      input: { year: 2026 },
    });
    await act(async () => t.pending[0].resolve());
    await flush();
    expect(stat(v)).toBe("£30,000.00");
  });
  it("withholds future-month source profit from the headline without converting it into zero", async () => {
    const t = transport(),
      v = render(t);
    await until(() => stat(v) === "£20,000.00");
    await year(v, 2027);
    await until(
      () =>
        commercial(v)?.textContent?.includes("Future calendar month") === true
    );
    expect(profit(v)).toContain("Unavailable");
    expect(profit(v)).not.toContain("£3,000.00");
    expect(profit(v)).not.toContain("£0.00");
    expect(t.calls.filter(c => c.type === "mutation")).toEqual([]);
  });
  it("withholds old-year cached commercial figures while a fresh new-year request loads", async () => {
    const t = transport(),
      v = render(t);
    await until(() => stat(v) === "£20,000.00");
    t.held.add("managementHq.businessOverview:2025:");
    await year(v, 2025);
    expect(stat(v)).toBeUndefined();
    expect(commercial(v)?.textContent).not.toContain("£20,000.00");
    await act(async () => t.pending[0].resolve());
    await until(() => stat(v) === "£30,000.00");
  });
  it("loads detail only on explicit opening for the selected month and removes hidden retry controls on collapse", async () => {
    const t = transport(),
      v = render(t);
    await until(() => stat(v) === "£20,000.00");
    await click(v, "Previous month");
    expect(t.detail()).toEqual([]);
    t.failures.set("managementHq.commercialBreakdown", false);
    await click(v, "Owner and supplier details", commercial(v)!);
    await until(
      () =>
        commercial(v)?.textContent?.includes(
          "Orbit owner and supplier details is unavailable"
        ) === true
    );
    expect(t.detail().map(c => c.input)).toEqual([{ year: 2026, month: 11 }]);
    await click(v, "Owner and supplier details", commercial(v)!);
    expect(commercial(v)?.textContent).not.toContain(
      "Retry orbit owner and supplier details"
    );
    await flush();
    expect(t.detail()).toHaveLength(1);
    await click(v, "Owner and supplier details", commercial(v)!);
    expect(t.detail()).toHaveLength(1);
    t.failures.delete("managementHq.commercialBreakdown");
    await click(v, "Retry orbit owner and supplier details", commercial(v)!);
    await until(
      () =>
        commercial(v)?.textContent?.includes("November current owner") === true
    );
    expect(t.detail().map(c => c.input)).toEqual([
      { year: 2026, month: 11 },
      { year: 2026, month: 11 },
    ]);
    await click(v, "Month to date");
    expect(commercial(v)?.textContent).not.toContain("November current owner");
    expect(t.detail()).toHaveLength(2);
  });
  it("cancels a held old-month detail and ignores late rows after changing the month", async () => {
    const t = transport(),
      v = render(t);
    await until(() => stat(v) === "£20,000.00");
    t.held.add("managementHq.commercialBreakdown");
    await click(v, "Owner and supplier details", commercial(v)!);
    await until(() => t.pending.length === 1);
    await click(v, "Previous month");
    expect(t.detail()).toHaveLength(1);
    await act(async () => t.pending[0].resolve());
    await flush();
    expect(commercial(v)?.textContent).not.toContain("December current owner");
    expect(stat(v)).toBe("£10,000.00");
    expect(t.aborted).toContainEqual({
      path: "managementHq.commercialBreakdown",
      input: { year: 2026, month: 12 },
    });
  });
  it("a source error hides only commercial figures and leaves independent finance, manual history, costs and actions usable", async () => {
    const t = transport();
    t.failures.set("managementHq.businessOverview", false);
    const v = render(t);
    await until(
      () =>
        commercial(v)?.textContent?.includes(
          "Orbit booking performance is unavailable"
        ) === true
    );
    expect(v.host.textContent).toContain("£240.00");
    expect(v.host.textContent).toContain("£2,408,634.58");
    expect(v.host.textContent).not.toContain("private source failure");
    expect(
      v.host.querySelector('[aria-label="Selected-month costs summary"]')
    ).not.toBeNull();
    await click(v, "Actions");
    await click(v, "New action");
    expect(v.host.querySelector('[aria-label="Action owner"]')).not.toBeNull();
    expect(t.calls.filter(c => c.type === "mutation")).toEqual([]);
  });
  it.each([
    "managementHq.businessOverview",
    "managementHq.commercialBreakdown",
  ])(
    "real authority denial from %s hides every section and saved figure",
    async path => {
      const t = transport(),
        v = render(t);
      await until(() => stat(v) === "£20,000.00");
      t.failures.set(path, true);
      if (path.endsWith("commercialBreakdown"))
        await click(v, "Owner and supplier details", commercial(v)!);
      else await click(v, "Refresh HQ sections");
      await until(
        () =>
          v.host.textContent?.includes(
            "Management HQ access could not be verified"
          ) === true
      );
      expect(commercial(v)).toBeNull();
      expect(v.host.textContent).not.toContain("£2,408,634.58");
      expect(v.host.textContent).not.toContain("£240.00");
    }
  );
  it.each(["invalid counts", "wrong year", "malformed amount"])(
    "refuses %s annual DTOs without replacing missing money with zero",
    async kind => {
      const t = transport();
      t.held.add("managementHq.businessOverview");
      const v = render(t);
      await until(() => t.pending.length === 1);
      const raw = await overview(kind === "wrong year" ? 2025 : 2026);
      if (kind === "invalid counts")
        raw.report.monthly[11].totals.bookingCount++;
      if (kind === "malformed amount")
        raw.report.monthly[11].totals.grossSales.knownSum = "NaN";
      await act(async () => t.pending[0].resolve(raw));
      await until(
        () => commercial(v)?.textContent?.includes("COMMERCIAL_") === true
      );
      expect(stat(v)).toBeUndefined();
      expect(commercial(v)?.textContent).not.toContain("£0.00");
      expect(v.host.textContent).toContain("£2,408,634.58");
    }
  );
  it("rejects a mismatched detail DTO rather than showing another month's owner rows", async () => {
    const t = transport(),
      v = render(t);
    await until(() => stat(v) === "£20,000.00");
    t.held.add("managementHq.commercialBreakdown");
    await click(v, "Owner and supplier details", commercial(v)!);
    await until(() => t.pending.length === 1);
    await act(async () => t.pending[0].resolve(breakdown(2026, 11)));
    await until(
      () =>
        commercial(v)?.textContent?.includes(
          "Orbit owner and supplier details is unavailable"
        ) === true
    );
    expect(commercial(v)?.textContent).not.toContain("November current owner");
    expect(stat(v)).toBe("£20,000.00");
  });
  it("actor changes require fresh authority and a fresh actor-owned annual read; old completion stays hidden", async () => {
    const t = transport();
    t.held.add("managementHq.businessOverview");
    const v = render(t);
    await until(() => t.pending.length === 1);
    const next = { ...actor, id: 99 };
    t.setActor(next);
    act(() =>
      v.query.setQueryData(getQueryKey(trpc.auth.me, undefined, "query"), next)
    );
    await flush();
    expect(v.host.textContent).toContain("Access denied");
    expect(commercial(v)).toBeNull();
    await act(async () => t.pending[0].resolve());
    await flush();
    expect(commercial(v)).toBeNull();
    await click(v, "Retry access");
    await until(() => t.pending.length === 2);
    expect(stat(v)).toBeUndefined();
    await act(async () => t.pending[1].resolve());
    await until(() => stat(v) === "£20,000.00");
    expect(t.annual()).toHaveLength(2);
  });
  it("unmount cancels a pending annual read and a remount does not inherit its late result", async () => {
    const t = transport();
    t.held.add("managementHq.businessOverview");
    const query = new QueryClient();
    const v = render(t, query);
    await until(() => t.pending.length === 1);
    unmount(v);
    await flush();
    const count = t.calls.length;
    await act(async () => t.pending[0].resolve());
    await flush();
    expect(t.calls).toHaveLength(count);
    expect(annualQuery(v)).toBeUndefined();
    const next = render(t, query);
    await until(() => t.pending.length === 2);
    expect(stat(next)).toBeUndefined();
    await act(async () => t.pending[1].resolve());
    await until(() => stat(next) === "£20,000.00");
    expect(t.annual()).toHaveLength(2);
  });
});
