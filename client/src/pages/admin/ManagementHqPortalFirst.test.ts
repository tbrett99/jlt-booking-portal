// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  emptyHqHistoricalBaseline,
  HQ_HISTORY_DEFINITIONS,
} from "@shared/management-hq-history";
import { createHqPortalFinanceResult } from "@shared/management-hq-portal-finance";
import { emptyHqActionBoard } from "@shared/management-hq-actions";
import { buildPtsFileIncomeReport } from "@shared/pts-file-income";
import {
  testActor,
  testPlan,
  testPortal,
} from "@/components/management-hq/hq-test-support";
import {
  financeView,
  minorDecimal,
} from "@/components/management-hq/portal-first/adapters";
import { money } from "@/components/management-hq/portal-first/contracts";
import ManagementHqPortalFirst from "./ManagementHqPortalFirst";
(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const mock = vi.hoisted(() => ({
  actor: null as any,
  financeError: false,
  financeInvalid: false,
  peopleError: false,
  pending: false,
  calls: [] as Array<{ path: string; input: any }>,
  values: {} as Record<string, any>,
  refresh: vi.fn(),
  mutate: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: mock.actor, loading: false, error: null }),
}));
vi.mock("@/lib/trpc", () => {
  const queries = new Proxy(
    {},
    {
      get: (_target, path: string) => ({
        useQuery: (input: any, options: any) => {
          if (options?.enabled === false)
            return {
              data: undefined,
              error: null,
              isLoading: false,
              isFetching: false,
              isFetchedAfterMount: false,
              refetch: mock.refresh,
            };
          mock.calls.push({ path, input });
          let data = mock.values[path];
          if (path === "portalSummary") data = mock.values.portalSummary(input);
          if (path === "portalFinance" && mock.financeInvalid)
            data = { year: 2026, months: [] };
          const error =
            (path === "portalFinance" && mock.financeError) ||
            (path === "portalPeople" && mock.peopleError)
              ? new Error("Unavailable")
              : null;
          const pending =
            mock.pending &&
            ["portalFinance", "businessOverview"].includes(path);
          return {
            data,
            error,
            isLoading: pending,
            isFetching: pending,
            isFetchedAfterMount: !pending,
            refetch: async () => {
              mock.refresh(path);
              return { data, error };
            },
          };
        },
        useMutation: () => ({ isPending: false, mutateAsync: mock.mutate }),
      }),
    }
  );
  return {
    trpc: {
      managementHq: queries,
      useUtils: () => ({
        client: {
          managementHq: {
            ptsFileIncome: {
              query: async (input: { year: number }) => ({
                actorId: mock.actor?.id,
                report: buildPtsFileIncomeReport(
                  { year: input.year, counts: Array(12).fill(0) },
                  new Date("2026-12-04T12:00:00.000Z")
                ),
              }),
            },
          },
        },
      }),
      auth: {
        me: {
          useQuery: () => ({
            data: mock.actor,
            error: null,
            isLoading: false,
            isFetching: false,
            isFetchedAfterMount: true,
            refetch: mock.refresh,
          }),
        },
      },
    },
  };
});
// The chart remains a real DOM control surface; only the size observer container is fixed in the layout-free test environment.
vi.mock("recharts", async importOriginal => {
  const original = await importOriginal<any>();
  return {
    ...original,
    ResponsiveContainer: ({ children }: any) =>
      React.createElement(
        "div",
        { style: { width: 700, height: 300 } },
        React.cloneElement(children, { width: 700, height: 300 })
      ),
  };
});
const views: Array<{ root: ReturnType<typeof createRoot>; host: HTMLElement }> =
  [];
function render() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(ManagementHqPortalFirst)));
  const view = { root, host };
  views.push(view);
  return view;
}
function rerender(view: ReturnType<typeof render>) {
  act(() => view.root.render(React.createElement(ManagementHqPortalFirst)));
}
async function click(view: ReturnType<typeof render>, label: string) {
  const button = Array.from(view.host.querySelectorAll("button")).find(
    node =>
      node.textContent?.trim() === label ||
      node.getAttribute("aria-label") === label
  );
  expect(button, `Missing ${label}`).toBeDefined();
  await act(async () => {
    button!.click();
  });
}
function baseline() {
  const data = emptyHqHistoricalBaseline();
  const timestamp = "2026-12-04T10:00:00.000Z";
  data.revision = 1;
  data.updatedBy = 47;
  data.updatedAt = timestamp;
  data.reason = "Saved commercial results";
  for (const month of [11, 12])
    for (const metric of ["grossSales", "bookingCount", "grossProfit"] as const)
      Object.assign(data.months[month - 1][metric], {
        value:
          metric === "bookingCount"
            ? month === 12
              ? 125
              : 100
            : metric === "grossSales"
              ? month === 12
                ? "2408634.58"
                : "2000000.00"
              : month === 12
                ? "240863.45"
                : "200000.00",
        status: "user_confirmed",
        coverage: "full_month",
        sourceReference: "Saved user monthly commercial figures",
        definitionVersion: HQ_HISTORY_DEFINITIONS[metric],
        changedRevision: 1,
        updatedAt: timestamp,
        updatedBy: 47,
      });
  return data;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-04T12:00:00Z"));
  mock.actor = { ...testActor };
  mock.financeError = false;
  mock.peopleError = false;
  mock.financeInvalid = false;
  mock.pending = false;
  mock.calls = [];
  mock.refresh.mockReset();
  mock.mutate.mockReset();
  const finance = createHqPortalFinanceResult({ year: 2026 }, new Date());
  for (const row of finance.months)
    if (row.month !== 5)
      Object.assign(row, {
        status: "available",
        reason: null,
        gcStatus: "available",
        gcReason: null,
        commissionStatus: "available",
        commissionReason: null,
        gcGrossMinor: 123456 + row.month,
        commissionMinor: 23456 + row.month,
      });
  const plan = testPlan(2026);
  plan.months[11].grossSales = "2500000.00";
  plan.months[11].bookingCount = 120;
  plan.months[11].grossProfit = "200000.00";
  mock.values = {
    portalAccess: { actorId: 47, checkedAt: "2026-12-04T12:00:00.000Z" },
    portalFinance: finance,
    businessOverview: {
      status: "unavailable",
      report: null,
      summaryBuiltAt: null,
      sourceVersion: null,
      cache: "saved",
      reason: "COMMERCIAL_CONNECTION_PENDING",
      provisionalCurrentOwnerParticipationCount: null,
      provisionalActiveBookingOwnerCount: null,
    },
    portalPeople: {
      asOf: "2026-12-04T12:00:00.000Z",
      period: {
        year: 2026,
        month: 12,
        mode: "month",
        timezone: "Europe/London",
      },
      learning: {
        status: "available",
        data: {
          warnings: [],
          stalledLearners: {
            rows: [
              {
                userId: 18,
                name: "Aisha Khan",
                href: "/crm/agents?userId=18",
                inactiveDays: 18,
                openEnrolments: 2,
              },
            ],
          },
        },
      },
      newMembers: { status: "available", data: { rows: [] } },
    },
    portalSummary: (input: any) =>
      testPortal(input.section, input.year, input.month),
    historicalBaseline: baseline(),
    targets: plan,
    actions: emptyHqActionBoard(),
    actionOwners: [{ id: 47, name: "Morgan Manager" }],
  };
});
afterEach(() => {
  for (const view of views.splice(0)) {
    act(() => view.root.unmount());
    view.host.remove();
  }
  vi.useRealTimers();
});
describe("Portal-first Management HQ real DOM", () => {
  it("renders actual payout area, remittance line, and manual line SVG paths", async () => {
    const v = render();
    expect(
      v.host.querySelector("path.recharts-area-area")?.getAttribute("d")
    ).toMatch(/^M/);
    expect(
      v.host.querySelector("path.recharts-line-curve")?.getAttribute("d")
    ).toMatch(/^M/);
    expect(v.host.querySelector(".recharts-yAxis")).not.toBeNull();
    await click(v, "Manual 2026");
    expect(
      v.host.querySelector("path.recharts-line-curve")?.getAttribute("d")
    ).toMatch(/^M/);
    expect(v.host.querySelector("path.recharts-area-area")).toBeNull();
  });
  it("opens on current London month with four accessible tabs and preserved commercial headlines", () => {
    const v = render();
    expect(v.host.querySelector("h1")?.textContent).toBe("Management HQ.");
    expect(v.host.querySelectorAll('[role="tab"]')).toHaveLength(4);
    expect(
      v.host
        .querySelector('[aria-label="Reporting month"]')
        ?.getAttribute("value") ??
        (
          v.host.querySelector(
            '[aria-label="Reporting month"]'
          ) as HTMLSelectElement
        ).value
    ).toBe("12");
    expect(v.host.textContent).toContain("£2,408,634.58");
    expect(v.host.textContent).toContain("125");
    expect(v.host.textContent).toContain("£91,365.42 below target");
    expect(v.host.textContent).toContain("£408,634.58 higher vs November");
    expect(v.host.textContent).toContain(
      "Manual costs are separate — this is not a P&L."
    );
    expect(v.host.querySelector("aside")).toBeNull();
  });
  it("keeps named people and manual commercial values when finance independently fails", async () => {
    mock.financeError = true;
    const v = render();
    expect(v.host.textContent).toContain("Finance is unavailable");
    expect(v.host.textContent).toContain("£2,408,634.58");
    expect(v.host.textContent).toContain("Aisha Khan");
    await click(v, "People & growth");
    expect(v.host.textContent).toContain("Aisha Khan");
    expect(
      v.host.querySelector('a[href="/crm/agents?userId=18"]')
    ).not.toBeNull();
    expect(v.host.textContent).toContain("Current position · not historical");
  });
  it("exposes exact 12-month data, null gaps, and independently toggled interactive legend", async () => {
    const v = render();
    await click(v, "View data table");
    const table = v.host.querySelector("table")!;
    expect(table.querySelectorAll("tbody tr")).toHaveLength(12);
    expect(table.querySelectorAll("tbody tr")[4].textContent).toContain(
      "Unavailable"
    );
    expect(table.querySelectorAll("tbody tr")[4].textContent).not.toContain(
      "£0"
    );
    await click(v, "GoCardless payouts");
    const legend = Array.from(v.host.querySelectorAll("button")).find(
      button => button.textContent === "GoCardless payouts"
    )!;
    expect(legend.getAttribute("aria-pressed")).toBe("false");
    await click(v, "Manual 2026");
    expect(v.host.querySelector("table")?.textContent).toContain(
      "£2,408,634.58"
    );
    expect(
      v.host.querySelector('select[aria-label="Commercial chart measure"]')
    ).not.toBeNull();
  });
  it("never interprets pending Orbit as zero or calls a legacy HQ endpoint", () => {
    mock.pending = true;
    const v = render();
    const orbit = v.host.querySelector(
      '[aria-label="Orbit booking performance"]'
    )!;
    expect(orbit.textContent).toContain("Loading orbit booking performance");
    expect(orbit.textContent).not.toContain("£0");
    expect(mock.calls.filter(call => call.path === "businessOverview")).toEqual(
      [{ path: "businessOverview", input: { year: 2026 } }]
    );
    expect(mock.calls.some(call => call.path === "commercialBreakdown")).toBe(
      false
    );
    expect(
      mock.calls.some(call =>
        [
          "status",
          "report",
          "agentGrowth",
          "portalOverview",
          "regularUpdatesStatus",
        ].includes(call.path)
      )
    ).toBe(false);
    expect(
      mock.calls
        .filter(call => call.path === "portalSummary")
        .map(call => call.input.section)
    ).toEqual(["membership", "recruitment", "academy", "calls", "workload"]);
    const source = readFileSync(
      "client/src/pages/admin/ManagementHqPortalFirst.tsx",
      "utf8"
    );
    expect(source).not.toMatch(
      /rpc\.(status|report|portalOverview|agentGrowth|source|store)\b/
    );
    const chart = readFileSync(
      "client/src/components/management-hq/portal-first/FinanceOverview.tsx",
      "utf8"
    );
    expect(chart.match(/connectNulls=\{false\}/g)?.length).toBe(3);
  });
  it("rejects invalid finance DTOs without erasing valid people", () => {
    mock.financeInvalid = true;
    const v = render();
    expect(v.host.textContent).toContain("Finance is unavailable");
    expect(v.host.textContent).toContain("Aisha Khan");
    expect(v.host.textContent).not.toContain("NaN");
  });
  it("hides all old results immediately on logout, role change or actor change", () => {
    const v = render();
    expect(v.host.textContent).toContain("£2,408,634.58");
    mock.actor = null;
    rerender(v);
    expect(v.host.textContent).toContain("Access denied");
    expect(v.host.textContent).not.toContain("Aisha Khan");
    mock.actor = { ...testActor, role: "admin" };
    rerender(v);
    expect(v.host.textContent).not.toContain("£2,408,634.58");
    mock.actor = { ...testActor, id: 99 };
    rerender(v);
    expect(v.host.textContent).toContain("Access denied");
  });
  it("supports keyboard tabs, real queue links, bounded year controls and section refresh", async () => {
    const v = render();
    const overview = v.host.querySelector('[role="tab"]')!;
    await act(async () => {
      overview.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
      );
    });
    expect(
      v.host.querySelector('[role="tab"][aria-selected="true"]')?.textContent
    ).toContain("People & growth");
    await click(v, "Operations");
    expect(v.host.querySelector('a[href="/flights"]')).not.toBeNull();
    expect(
      v.host.querySelector('a[href="/amendments/pipeline"]')
    ).not.toBeNull();
    expect(
      v.host.querySelector('a[href="/admin/reimbursements"]')
    ).not.toBeNull();
    expect(v.host.textContent).toContain("Outstanding now");
    const year = v.host.querySelector(
      '[aria-label="Reporting year"]'
    ) as HTMLSelectElement;
    expect(year.options).toHaveLength(101);
    expect(year.options[0].value).toBe("2000");
    expect(year.options[100].value).toBe("2100");
    await click(v, "Refresh HQ sections");
    expect(mock.refresh).toHaveBeenCalledWith("portalFinance");
    expect(mock.refresh).toHaveBeenCalledWith("portalPeople");
  });
  it("offers staff-owner action input only behind Actions, never a cost-entry form", async () => {
    const v = render();
    await click(v, "Actions");
    await click(v, "New action");
    expect(
      v.host.querySelector('[aria-label="Action owner"]')?.textContent
    ).toContain("Morgan Manager");
    expect(
      v.host.querySelector('[aria-label="Action due date"]')
    ).not.toBeNull();
    expect(
      v.host.querySelector('[aria-label="Action status"]')?.textContent
    ).toContain("Waiting");
    expect(v.host.textContent).not.toContain("Overhead entry");
  });
  it("does not compare provisional or partial manual figures with full-month targets", () => {
    const cell = mock.values.historicalBaseline.months[11].grossSales;
    cell.status = "provisional";
    cell.coverage = "partial_month";
    const v = render();
    expect(v.host.textContent).toContain("£2,408,634.58");
    expect(v.host.textContent).toContain(
      "Target gap unavailable · partial or unconfirmed basis"
    );
    expect(v.host.textContent).not.toContain("£91,365.42 below target");
  });
  it("settles a hung section into a bounded retryable state", async () => {
    const v = render();
    mock.pending = true;
    rerender(v);
    expect(v.host.textContent).toContain("Loading finance");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15001);
    });
    expect(v.host.textContent).toContain("Finance is taking too long");
    expect(v.host.textContent).not.toContain("Loading finance");
  });
});
describe("defensive amount and coverage adapters", () => {
  it("keeps exact minor and saved decimal strings, rejects unsafe numeric input", () => {
    expect(minorDecimal(240863458)).toBe("2408634.58");
    expect(minorDecimal(Number.MAX_SAFE_INTEGER + 1)).toBeNull();
    expect(money("999999999999999.99")).toBe("£999,999,999,999,999.99");
    expect(money("NaN")).toBe("Unavailable");
  });
  it("rejects false partial comparisons and leaves missing months null", () => {
    const raw = mock.values.portalFinance;
    raw.months[11].comparisons.previousMonth.status = "available";
    raw.months[11].comparisons.previousMonth.elapsedMilliseconds = 1;
    const result = financeView(raw, 2026, 12)!;
    expect(result.comparison).toBeUndefined();
    expect(result.months[4].goCardless).toBeNull();
  });
});

describe("independent GoCardless reporting source", () => {
  function failCommission() {
    const raw = mock.values.portalFinance;
    raw.gcSource = "gocardless_paid_out_events";
    for (const row of raw.months) {
      row.status = "unavailable";
      row.reason = "invalid_commission";
      row.commissionStatus = "unavailable";
      row.commissionReason = "invalid_commission";
      row.commissionMinor = null;
    }
    return raw;
  }
  it("keeps exact GoCardless amounts when a separate remittance is unavailable", () => {
    const raw = failCommission();
    const result = financeView(raw, 2026, 12)!;
    expect(result.months[11].goCardless).toBe(
      minorDecimal(raw.months[11].gcGrossMinor)
    );
    expect(result.months[11].remittance).toBeNull();
    expect(result.months[11].goCardlessCoverage).toBe("partial_month");
    expect(result.months[11].remittanceCoverage).toBe("unavailable");
    expect(result.goCardlessSource).toBe("GoCardless · paid-out events");
  });
  it("keeps the real payout chart SVG when every remittance read fails", () => {
    failCommission();
    const v = render();
    expect(
      v.host.querySelector("path.recharts-area-area")?.getAttribute("d")
    ).toMatch(/^M/);
    expect(
      v.host.querySelector("path.recharts-line-curve")?.getAttribute("d")
    ).toBeNull();
    expect(v.host.textContent).toContain("GoCardless · paid-out events");
    expect(v.host.textContent).toContain("£1,234.68");
    expect(v.host.textContent).toContain("£2,408,634.58");
  });
  it("shows independent availability in the existing twelve-month data table", async () => {
    failCommission();
    const v = render();
    await click(v, "View data table");
    const row = v.host.querySelectorAll("table tbody tr")[11];
    expect(row.textContent).toContain("£1,234.68");
    expect(row.textContent).toContain("Unavailable");
    expect(row.textContent).toContain(
      "Payouts: partial month · Remittance: unavailable"
    );
    expect(row.textContent).not.toContain("£0.00");
  });
  it("keeps remittance figures and line when GoCardless cannot be read", () => {
    const raw = mock.values.portalFinance;
    for (const row of raw.months)
      Object.assign(row, {
        status: "unavailable",
        gcStatus: "unavailable",
        gcReason: "provider_timeout",
        gcGrossMinor: null,
      });
    const result = financeView(raw, 2026, 12)!;
    expect(result.months[11].goCardless).toBeNull();
    expect(result.months[11].remittance).toBe(
      minorDecimal(raw.months[11].commissionMinor)
    );
    const v = render();
    expect(
      v.host.querySelector("path.recharts-line-curve")?.getAttribute("d")
    ).toMatch(/^M/);
    expect(
      v.host.querySelector("path.recharts-area-area")?.getAttribute("d")
    ).toBeNull();
  });
  it("does not expose a populated but explicitly withheld source amount", () => {
    const raw = mock.values.portalFinance;
    Object.assign(raw.months[11], {
      status: "available",
      gcStatus: "unavailable",
      gcGrossMinor: 999999,
    });
    expect(financeView(raw, 2026, 12)!.months[11].goCardless).toBeNull();
  });
  it.each([null, "ready", false, 1])(
    "rejects malformed explicit source status %s",
    status => {
      const raw = mock.values.portalFinance;
      raw.months[11].gcStatus = status;
      expect(financeView(raw, 2026, 12)!.months[11].goCardless).toBeNull();
      expect(financeView(raw, 2026, 12)!.months[11].remittance).not.toBeNull();
    }
  );
  it("retains the legacy combined contract only when independent fields are absent", () => {
    const raw = mock.values.portalFinance;
    delete raw.months[11].gcStatus;
    delete raw.months[11].commissionStatus;
    const result = financeView(raw, 2026, 12)!;
    expect(result.months[11].goCardless).not.toBeNull();
    expect(result.months[11].remittance).not.toBeNull();
  });
  it("compares available GoCardless windows without requiring commission", () => {
    const raw = failCommission();
    const row = raw.months[11],
      prior = row.comparisons.previousMonth;
    Object.assign(prior, {
      status: "unavailable",
      gcStatus: "available",
      commissionStatus: "unavailable",
      gcGrossMinor: 100000,
    });
    const result = financeView(raw, 2026, 12)!;
    expect(result.comparison!.goCardlessChange).toBe(
      minorDecimal(row.gcGrossMinor - prior.gcGrossMinor)
    );
    expect(result.comparison!.remittanceChange).toBeNull();
  });
  it("withholds an unavailable comparison source even when an amount is populated", () => {
    const raw = failCommission();
    Object.assign(raw.months[11].comparisons.previousMonth, {
      status: "available",
      gcStatus: "unavailable",
      gcGrossMinor: 100000,
    });
    expect(financeView(raw, 2026, 12)!.comparison!.goCardlessChange).toBeNull();
  });
  it("preserves manual figures, people and actions when only the payout source fails", async () => {
    const raw = mock.values.portalFinance;
    Object.assign(raw.months[11], {
      status: "unavailable",
      gcStatus: "unavailable",
      gcGrossMinor: null,
    });
    const v = render();
    expect(v.host.textContent).toContain("£2,408,634.58");
    expect(v.host.textContent).toContain("Aisha Khan");
    await click(v, "Actions");
    expect(v.host.querySelectorAll('[role="tab"]')).toHaveLength(4);
  });
});
