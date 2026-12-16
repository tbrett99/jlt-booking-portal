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
// Only chart sizing is substituted. The page, useAuth and query hooks are real.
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

const checkedAt = "2026-12-05T12:00:00Z";
const bot = {
  id: 47,
  email: "1t0pbsh3@mail.grokbot.com",
  role: "super_admin",
  isActive: true,
  portalStatus: "onboarding",
  readOnly: true,
};
type Actor = Omit<typeof bot, "readOnly"> & { readOnly?: unknown };
type Access = { actorId: number; checkedAt: string };
type TransportCall = { path: string; type: string; input: any };
type PendingRead = { path: string; resolve: () => void; deny: () => void };
interface Transport {
  client: ReturnType<typeof trpc.createClient>;
  calls: TransportCall[];
  held: Set<string>;
  denied: Set<string>;
  pending: PendingRead[];
  setActor: (actor: Actor | null) => void;
  setAccess: (access: Access) => void;
  count: (path: string) => number;
}
const authKey = getQueryKey(trpc.auth.me, undefined, "query");
const accessKey = getQueryKey(
  trpc.managementHq.portalAccess,
  undefined,
  "query"
);
function financeResult(year: number) {
  const result = createHqPortalFinanceResult({ year }, new Date(checkedAt));
  for (const row of result.months)
    Object.assign(row, {
      status: "available",
      gcStatus: "available",
      commissionStatus: "available",
      gcGrossMinor: 120000 + row.month,
      commissionMinor: 24000 + row.month,
    });
  return result;
}
function forbidden() {
  return TRPCClientError.from({
    error: {
      code: -32003,
      message: "Active Super Admin access required.",
      data: { code: "FORBIDDEN", httpStatus: 403 },
    },
  });
}
function transport(initial: Actor = { ...bot }): Transport {
  let actor: Actor | null = initial;
  let access: Access = { actorId: initial.id, checkedAt };
  const calls: Array<{ path: string; type: string; input: any }> = [];
  const held = new Set<string>();
  const denied = new Set<string>();
  const pending: Array<{
    path: string;
    resolve: () => void;
    deny: () => void;
  }> = [];
  function value(path: string, input: any): unknown {
    if (path === "auth.me") return actor;
    if (path === "managementHq.portalAccess") return access;
    if (path === "managementHq.portalFinance") return financeResult(input.year);
    if (path === "managementHq.ptsFileIncome") return {
      actorId: actor?.id,
      report: buildPtsFileIncomeReport({ year: input.year, counts: Array(12).fill(null) }, new Date(checkedAt)),
    };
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
    if (path === "managementHq.portalSummary") {
      const period = {
        year: input.year,
        month: input.month,
        timezone: "Europe/London",
        rangeStart: "2026-12-01",
        rangeEnd: "2027-01-01",
      };
      if (input.section === "recruitment")
        return {
          section: input.section,
          period,
          asOf: checkedAt,
          status: "available",
          reason: null,
          data: {
            enquiries: 13,
            applicationSubmissions: 5,
            recordedWonProspects: 2,
            currentPipeline: [],
            enquirySources: [],
          },
        };
      return {
        section: input.section,
        period,
        asOf: checkedAt,
        status: "unavailable",
        data: null,
        reason: "SECTION_UNAVAILABLE",
      };
    }
    if (path === "managementHq.portalPeople")
      return {
        period: { ...input, mode: "month", timezone: "Europe/London" },
        asOf: checkedAt,
        newMembers: { status: "available", data: { rows: [] } },
        movements: {
          status: "available",
          data: { joinedPersons: 7, noticePersons: 1, cancellationPersons: 2 },
        },
      };
    if (path === "managementHq.historicalBaseline")
      return emptyHqHistoricalBaseline();
    if (path === "managementHq.targets") return emptyHqTargetPlan(input.year);
    if (path === "managementHq.actions") return emptyHqActionBoard();
    if (path === "managementHq.actionOwners")
      return [{ id: initial.id, name: "Manager" }];
    if (path === "managementHq.costs") return emptyHqCostPlan(input.year);
    throw new Error(`Unexpected procedure: ${path}`);
  }
  const link: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable(observer => {
        calls.push({ path: op.path, type: op.type, input: op.input });
        if (op.type !== "query") {
          observer.error(
            TRPCClientError.from(
              new Error("Only read queries are permitted in this test")
            )
          );
          return;
        }
        const deny = () => observer.error(forbidden());
        const resolve = () => {
          if (denied.has(op.path)) return deny();
          observer.next({ result: { data: value(op.path, op.input) } });
          observer.complete();
        };
        if (held.has(op.path)) pending.push({ path: op.path, resolve, deny });
        else queueMicrotask(resolve);
      });
  const t = {
    client: trpc.createClient({ links: [link] }),
    calls,
    held,
    denied,
    pending,
    setActor: (next: Actor | null) => {
      actor = next;
    },
    setAccess: (next: Access) => {
      access = next;
    },
    count: (path: string) => calls.filter(call => call.path === path).length,
  };
  transports.push(t);
  return t;
}
const transports: Transport[] = [];
const views: Array<{
  root: ReturnType<typeof createRoot>;
  host: HTMLElement;
  query: QueryClient;
}> = [];
function queryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
}
function render(t: ReturnType<typeof transport>, query = queryClient()) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      React.createElement(trpc.Provider, {
        client: t.client,
        queryClient: query,
        children: React.createElement(
          QueryClientProvider,
          { client: query },
          React.createElement(ManagementHqPortalFirst)
        ),
      })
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
function headline(v: ReturnType<typeof render>, label: string) {
  return (
    Array.from(v.host.querySelectorAll("article")).find(
      node => node.querySelector("h2")?.textContent === label
    )?.textContent ?? ""
  );
}
function expectHidden(v: ReturnType<typeof render>) {
  expect(
    v.host.querySelector('[aria-label="Management HQ Portal-first"]')
  ).toBeNull();
  expect(v.host.textContent).not.toContain("£1,200.12");
  expect(v.host.textContent).not.toContain("£240.12");
  expect(
    v.host.querySelector('[aria-label="Recorded member movement"]')
  ).toBeNull();
}
async function expectFinance(v: ReturnType<typeof render>) {
  await until(() =>
    headline(v, "Remittance retained amount").includes("£240.12")
  );
  expect(headline(v, "GoCardless recorded payouts")).toContain("£1,200.12");
}
async function refetch(
  v: ReturnType<typeof render>,
  queryKey: readonly unknown[]
) {
  await act(async () => {
    await v.query.refetchQueries({ queryKey, exact: true });
  });
  await flush();
}
const network = vi.fn(() => {
  throw new Error("Real network forbidden");
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(checkedAt));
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
  for (const t of transports.splice(0)) {
    expect(t.calls.length).toBeGreaterThan(0);
    expect(t.calls.every(call => call.type === "query")).toBe(true);
  }
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Portal-first read-only onboarding bot real query access", () => {
  it.each([
    ["exact email", bot.email],
    ["normalized email", "  1T0PBSH3@MAIL.GROKBOT.COM  "],
  ])(
    "opens the actual page and reads finance, people and reports for the bot with %s",
    async (_label, email) => {
      const t = transport({ ...bot, email });
      const v = render(t);
      await expectFinance(v);
      expect(
        v.host.querySelector('[aria-label="Management HQ Portal-first"]')
      ).not.toBeNull();
      expect(headline(v, "Recruitment activity")).toContain("New enquiries13");
      const peopleTab = v.host.querySelector(
        "#hq-tab-people"
      ) as HTMLButtonElement;
      expect(peopleTab).not.toBeNull();
      await act(async () => peopleTab.click());
      await flush();
      const movement = v.host.querySelector(
        '[aria-label="Recorded member movement"]'
      );
      expect(movement?.textContent).toContain("Joined persons7");
      expect(headline(v, "Recruitment activity")).toContain(
        "Applications submitted5"
      );
      expect(t.count("auth.me")).toBeGreaterThan(0);
      expect(t.count("managementHq.portalAccess")).toBe(1);
      expect(t.count("managementHq.portalFinance")).toBe(1);
      expect(t.count("managementHq.portalPeople")).toBe(1);
      expect(
        t.calls
          .filter(call => call.path === "managementHq.portalSummary")
          .map(call => call.input.section)
          .sort()
      ).toEqual(["academy", "calls", "membership", "recruitment", "workload"]);
      const authIndex = t.calls.findIndex(call => call.path === "auth.me");
      const accessIndex = t.calls.findIndex(
        call => call.path === "managementHq.portalAccess"
      );
      const financeIndex = t.calls.findIndex(
        call => call.path === "managementHq.portalFinance"
      );
      expect(authIndex).toBeLessThan(accessIndex);
      expect(accessIndex).toBeLessThan(financeIndex);
      // This proves read-path compatibility, not permission to perform server writes.
      expect(t.calls.every(call => call.type === "query")).toBe(true);
    }
  );

  it("keeps ordinary active Super Admin access working without a bot flag", async () => {
    const t = transport({
      ...bot,
      email: "manager@example.com",
      portalStatus: "active",
      readOnly: undefined,
    });
    const v = render(t);
    await expectFinance(v);
    expect(t.count("managementHq.portalPeople")).toBe(1);
  });

  it.each([
    [
      "ordinary onboarding Super Admin without the flag",
      { email: "manager@example.com", readOnly: undefined },
    ],
    ["bot without the flag", { readOnly: undefined }],
    ["bot with a false flag", { readOnly: false }],
    ["bot with a truthy non-boolean flag", { readOnly: "true" }],
    ["wrong email with the flag", { email: "other@mail.grokbot.com" }],
    ["malformed email with the flag", { email: 123 as unknown as string }],
    ["inactive bot", { isActive: false }],
    ["wrong role", { role: "admin" }],
    ["zero actor ID", { id: 0 }],
    ["paused bot", { portalStatus: "paused" }],
    ["suspended bot", { portalStatus: "suspended" }],
    ["cancelled bot", { portalStatus: "cancelled" }],
    ["bot in notice", { portalStatus: "in_notice" }],
  ] satisfies Array<[string, Partial<Actor>]>)(
    "denies %s without issuing any report query",
    async (_label, change) => {
      const t = transport({ ...bot, ...change });
      const v = render(t);
      await until(() => v.host.textContent?.includes("Access denied") === true);
      expectHidden(v);
      expect(t.calls.map(call => call.path)).toEqual(["auth.me"]);
    }
  );

  it("requires a fresh auth.me response even when a matching bot and access are cached", async () => {
    const t = transport();
    t.setActor({ ...bot, isActive: false });
    t.held.add("auth.me");
    const query = queryClient();
    query.setQueryData(authKey, bot);
    query.setQueryData(accessKey, { actorId: bot.id, checkedAt });
    const v = render(t, query);
    await until(() => t.pending.length === 1);
    expect(v.host.textContent).toContain(
      "Checking current Management HQ access"
    );
    expectHidden(v);
    expect(t.count("managementHq.portalAccess")).toBe(0);
    expect(t.count("managementHq.portalFinance")).toBe(0);
    await act(async () => t.pending[0].resolve());
    await until(() => v.host.textContent?.includes("Access denied") === true);
    expectHidden(v);
    expect(t.calls.map(call => call.path)).toEqual(["auth.me"]);
  });

  it("keeps reports hidden on fresh portalAccess denial despite cached matching access", async () => {
    const t = transport();
    t.held.add("managementHq.portalAccess");
    const query = queryClient();
    query.setQueryData(accessKey, { actorId: bot.id, checkedAt });
    const v = render(t, query);
    await until(() => t.pending.length === 1);
    expectHidden(v);
    expect(t.count("managementHq.portalFinance")).toBe(0);
    await act(async () => t.pending[0].deny());
    await until(() => v.host.textContent?.includes("Access denied") === true);
    expectHidden(v);
    expect(t.calls.map(call => call.path)).toEqual([
      "auth.me",
      "managementHq.portalAccess",
    ]);
  });

  it.each([
    ["wrong actorId", { actorId: bot.id + 1, checkedAt }],
    ["invalid checkedAt", { actorId: bot.id, checkedAt: "not-a-date" }],
  ])(
    "rejects portalAccess with %s before loading finance",
    async (_label, access) => {
      const t = transport();
      t.setAccess(access);
      const v = render(t);
      await until(() => v.host.textContent?.includes("Access denied") === true);
      expectHidden(v);
      expect(t.count("managementHq.portalFinance")).toBe(0);
      expect(t.count("managementHq.portalPeople")).toBe(0);
    }
  );

  it("hides completed figures when a fresh auth.me response revokes bot access", async () => {
    const t = transport();
    const v = render(t);
    await expectFinance(v);
    t.setActor({ ...bot, readOnly: false });
    await refetch(v, authKey);
    await until(() => v.host.textContent?.includes("Access denied") === true);
    expectHidden(v);
  });

  it("hides completed figures when fresh portalAccess is revoked", async () => {
    const t = transport();
    const v = render(t);
    await expectFinance(v);
    t.denied.add("managementHq.portalAccess");
    await refetch(v, accessKey);
    await until(() => v.host.textContent?.includes("Access denied") === true);
    expectHidden(v);
    expect(t.count("managementHq.portalAccess")).toBe(2);
  });

  it("hides every report when a fresh finance query returns an authority denial", async () => {
    const t = transport();
    const v = render(t);
    await expectFinance(v);
    t.denied.add("managementHq.portalFinance");
    await refetch(
      v,
      getQueryKey(trpc.managementHq.portalFinance, { year: 2026 }, "query")
    );
    await until(
      () =>
        v.host.textContent?.includes(
          "Management HQ access could not be verified"
        ) === true
    );
    expectHidden(v);
    expect(t.count("managementHq.portalFinance")).toBe(2);
  });
});
