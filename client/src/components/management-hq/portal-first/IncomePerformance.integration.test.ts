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
import {
  readHqPortalFinance,
  type HqPortalFinancePayment,
  type HqPortalFinanceCommission,
} from "../../../../../server/management-hq-portal-finance";
import { emptyHqTargetPlan } from "@shared/management-hq-targets";
import { emptyHqHistoricalBaseline } from "@shared/management-hq-history";
import { financeView } from "./adapters";
import { FinanceOverview } from "./FinanceOverview";

(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
// Rendering only: the actual reader, adapter, IncomeSummary and IncomePerformance run.
vi.mock("recharts", async original => ({
  ...(await original<any>()),
  ResponsiveContainer: ({ children }: any) =>
    React.createElement(
      "div",
      null,
      React.cloneElement(children, { width: 700, height: 180 })
    ),
}));
const views: Array<{ root: ReturnType<typeof createRoot>; host: HTMLElement }> =
  [];
const network = vi.fn(() => {
  throw new Error("Network forbidden in income performance integration");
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
  network.mockClear();
  vi.stubGlobal("fetch", network);
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      constructor() {
        throw new Error("XHR forbidden");
      }
    }
  );
});
afterEach(() => {
  for (const { root, host } of views.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
  expect(network).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// All balances, dates and identifiers below are synthetic regression evidence.
const payment = (
  id: string,
  occurredAt: string,
  amount: number
): HqPortalFinancePayment => ({
  paymentId: `SYNTHETIC-${id}`,
  occurredAt,
  amount,
  currency: "GBP",
});
const commission = (
  createdAt: string,
  jlt20: string
): HqPortalFinanceCommission => ({ createdAt, jlt20, currency: "EUR" }); // CSV label is not the saved GBP share's denomination.
async function source(
  options: {
    now?: string;
    payments?: HqPortalFinancePayment[];
    commissions?: HqPortalFinanceCommission[];
    failPayments?: boolean;
  } = {}
) {
  const db = new Proxy(
    {},
    {
      get() {
        throw new Error(
          "Default database forbidden; injected evidence readers required"
        );
      },
    }
  );
  const readers = {
    payments: vi.fn(async () => {
      if (options.failPayments) throw new Error("Synthetic payment outage");
      return (
        options.payments ?? [
          payment("OCT", "2026-10-02T12:00:00.000Z", 6000),
          payment("NOV-EARLY", "2026-11-02T12:00:00.000Z", 12000),
          payment("NOV-LATE", "2026-11-20T12:00:00.000Z", 120000),
          payment("DEC", "2026-12-02T12:00:00.000Z", 24000),
        ]
      );
    }),
    commissions: vi.fn(
      async () =>
        options.commissions ?? [
          commission("2026-10-02T12:00:00.000Z", "10.00"),
          commission("2026-11-02T12:00:00.000Z", "20.00"),
          commission("2026-11-20T12:00:00.000Z", "500.00"),
          commission("2026-12-02T12:00:00.000Z", "40.00"),
        ]
    ),
  };
  const raw = await readHqPortalFinance(
    { year: 2026 },
    {
      db,
      guard: async () => {},
      readers,
      now: () => new Date(options.now ?? "2026-12-04T12:00:00.000Z"),
    }
  );
  expect(readers.payments).toHaveBeenCalledTimes(1);
  expect(readers.commissions).toHaveBeenCalledTimes(1);
  return raw;
}
type Raw = Awaited<ReturnType<typeof source>>;
type Props = React.ComponentProps<typeof FinanceOverview>;
function plan(target: string | null = "300.00", month = 12, year = 2026) {
  const value = emptyHqTargetPlan(year);
  value.revision = 4;
  value.annual.jltIncome = "99999.00"; // Never divide the annual target into months.
  value.months[month - 1].jltIncome = target;
  value.months[month - 1].grossProfit = "98765.43";
  return value;
}
function mount(raw: Raw, patch: Partial<Props> = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  views.push({ host, root });
  let props: Props = {
    period: { year: 2026, month: 12, mode: "month-to-date" },
    finance: { data: financeView(raw, 2026, 12) },
    manual: {},
    targets: { data: plan() },
    ...patch,
  };
  const render = (next: Partial<Props> = {}) => {
    props = { ...props, ...next };
    act(() => root.render(React.createElement(FinanceOverview, props)));
  };
  render();
  const panel = () =>
    host.querySelector<HTMLElement>('[aria-label="Recorded JLT income"]')!;
  const target = () =>
    panel().querySelector<HTMLElement>('[aria-label="Monthly income target"]')!;
  const change = () =>
    panel().querySelector<HTMLElement>(
      '[aria-label="Income change explanation"]'
    );
  return { host, panel, target, change, render };
}
function stat(scope: HTMLElement, label: string) {
  const term = [...scope.querySelectorAll("dt")].find(
    node => node.textContent === label
  );
  expect(term, `Missing statistic ${label}`).toBeDefined();
  return term!.nextElementSibling!.textContent;
}
function button(scope: HTMLElement, label: string) {
  const found = [...scope.querySelectorAll("button")].find(
    node => node.textContent?.trim() === label
  );
  expect(found, `Missing button ${label}`).toBeDefined();
  return found!;
}
function click(scope: HTMLElement, label: string) {
  act(() => button(scope, label).click());
}
function comparisonRow(scope: HTMLElement, label: string) {
  const row = [...scope.querySelectorAll("tbody tr")].find(
    node => node.querySelector("th")?.textContent === label
  );
  expect(row, `Missing comparison row ${label}`).toBeDefined();
  return [...row!.querySelectorAll("td")].map(node => node.textContent);
}

describe("actual annual reader → financeView → FinanceOverview income performance", () => {
  it("shows MTD actual against the full-month income target, with exact remaining gap and no profit/forecast substitution", async () => {
    const edit = vi.fn();
    const v = mount(await source(), { onEditIncomeTarget: edit });
    expect(stat(v.panel(), "December income")).toBe("£240.00");
    expect(stat(v.target(), "Full-month target")).toBe("£300.00");
    expect(stat(v.target(), "Target achieved")).toBe("80.00%");
    expect(v.target().textContent).toContain("£60.00 remaining to target");
    expect(v.target().textContent).toContain(
      "Month-to-date actual vs full-month target · not a forecast"
    );
    expect(v.target().textContent).not.toContain("98,765.43");
    expect(v.panel().textContent).toContain("Income · not profit");
    expect(
      v
        .target()
        .querySelector('[role="progressbar"]')
        ?.getAttribute("aria-valuenow")
    ).toBe("80");
    click(v.target(), "Edit income target");
    expect(edit).toHaveBeenCalledTimes(1);
  });

  it("uses matched prior elapsed evidence, not the much larger complete previous month, and expands exact figures accessibly", async () => {
    const raw = await source();
    expect(raw.months[10].incomeAfterVatMinor).toBe(162000);
    expect(
      raw.months[11].incomeComparison?.previous.values.incomeAfterVat
    ).toBe("120.00");
    const v = mount(raw);
    expect(v.change()?.textContent).toContain(
      "Vs last month · same elapsed time"
    );
    expect(v.change()?.textContent).toContain("£120.00 · +100.00%");
    expect(v.panel().querySelector("table")).toBeNull();
    const toggle = button(v.panel(), "View comparison figures");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    click(v.panel(), "View comparison figures");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      document
        .getElementById(toggle.getAttribute("aria-controls")!)
        ?.querySelector("table")
    ).toBeTruthy();
    expect(comparisonRow(v.panel(), "GoCardless ex VAT")).toEqual([
      "£200.00",
      "£100.00",
      "£100.00 · Higher",
      "+100.00%",
    ]);
    expect(comparisonRow(v.panel(), "Retained commission")).toEqual([
      "£40.00",
      "£20.00",
      "£20.00 · Higher",
      "+100.00%",
    ]);
    expect(comparisonRow(v.panel(), "JLT income")).toEqual([
      "£240.00",
      "£120.00",
      "£120.00 · Higher",
      "+100.00%",
    ]);
    expect(v.panel().querySelector("caption")?.textContent).toContain(
      "All times London"
    );
    click(v.panel(), "View comparison figures");
    expect(v.panel().querySelector("table")).toBeNull();
  });

  it("rounds fractional target achievement and change percentages to exactly two decimals without floating currency arithmetic", async () => {
    const v = mount(
      await source({
        payments: [
          payment("PRIOR", "2026-11-02T12:00:00.000Z", 360),
          payment("NOW", "2026-12-02T12:00:00.000Z", 120),
        ],
        commissions: [],
      }),
      { targets: { data: plan("3.00") } }
    );
    expect(stat(v.target(), "Target achieved")).toBe("33.33%");
    expect(v.target().textContent).toContain("£2.00 remaining to target");
    expect(v.change()?.textContent).toContain("-£2.00 · -66.67%");
  });

  it("preserves a genuine zero target and uncapped surplus while avoiding a fabricated percentage", async () => {
    const raw = await source();
    const v = mount(raw, { targets: { data: plan("0.00") } });
    expect(stat(v.target(), "Full-month target")).toBe("£0.00");
    expect(stat(v.target(), "Target achieved")).toBe("Unavailable");
    expect(v.target().textContent).toContain("£240.00 above target");
    expect(v.target().querySelector('[role="progressbar"]')).toBeNull();
    v.render({ targets: { data: plan("100.00") } });
    expect(stat(v.target(), "Target achieved")).toBe("240.00%");
    expect(
      v
        .target()
        .querySelector('[role="progressbar"]')
        ?.getAttribute("aria-valuenow")
    ).toBe("100");
    expect(
      v
        .target()
        .querySelector('[role="progressbar"]')
        ?.getAttribute("aria-valuetext")
    ).toBe("240.00% achieved");
  });

  it("treats both omitted legacy and explicitly cleared monthly income as unset, never as a slice of annual/gross-profit targets", async () => {
    const old = plan();
    delete old.months[11].jltIncome;
    const v = mount(await source(), { targets: { data: old } });
    expect(stat(v.target(), "Full-month target")).toBe("Not set");
    expect(stat(v.target(), "Target achieved")).toBe("Unavailable");
    expect(v.target().textContent).not.toContain("£");
    v.render({ targets: { data: plan(null) } });
    expect(stat(v.target(), "Full-month target")).toBe("Not set");
    expect(v.change()?.textContent).toContain("+100.00%");
  });

  it("withholds stale target data during loading, refresh, errors and wrong-year responses while finance remains independently visible", async () => {
    const v = mount(await source(), { onEditIncomeTarget: vi.fn() });
    const retry = vi.fn();
    for (const state of [
      { data: plan(), loading: true },
      { data: plan(), refreshing: true },
      { data: plan(), error: true, onRetry: retry },
      { data: plan("300.00", 12, 2025) },
    ]) {
      v.render({ targets: state });
      expect(v.target().textContent).not.toContain("£300.00");
      expect(v.target().textContent).not.toContain("80.00%");
      expect(button(v.target(), "Edit income target").disabled).toBe(true);
      expect(stat(v.panel(), "December income")).toBe("£240.00");
      expect(v.change()?.textContent).toContain("+100.00%");
    }
    v.render({ targets: { error: true, onRetry: retry } });
    click(v.target(), "Retry income target");
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("hides stale finance comparisons and achievement during pending, expired and failed refresh, without hiding independent saved targets", async () => {
    const raw = await source(),
      data = financeView(raw, 2026, 12);
    const v = mount(raw);
    vi.useFakeTimers();
    v.render({ finance: { data, loading: true, refreshing: true } });
    expect(v.change()).toBeNull();
    expect(stat(v.target(), "Full-month target")).toBe("£300.00");
    expect(stat(v.target(), "Target achieved")).toBe("Unavailable");
    expect(v.target().textContent).not.toContain("£60.00");
    act(() => vi.advanceTimersByTime(15001));
    expect(v.panel().textContent).toContain("Income is taking too long");
    expect(v.change()).toBeNull();
    v.render({ finance: { data, error: true } });
    expect(v.change()).toBeNull();
    expect(stat(v.panel(), "December income")).toBe("Unavailable");
    expect(stat(v.target(), "Full-month target")).toBe("£300.00");
  });

  it("shows negative changes and zero-base percentage-unavailable explicitly, rather than inventing growth", async () => {
    const raw = await source({
      payments: [
        payment("PRIOR", "2026-11-02T12:00:00.000Z", 0),
        payment("NOW", "2026-12-02T12:00:00.000Z", 120),
      ],
      commissions: [
        commission("2026-11-02T12:00:00.000Z", "0.00"),
        commission("2026-12-02T12:00:00.000Z", "-2.00"),
      ],
    });
    const v = mount(raw);
    expect(v.change()?.textContent).toContain(
      "-£1.00 · Percentage unavailable"
    );
    click(v.panel(), "View comparison figures");
    expect(comparisonRow(v.panel(), "JLT income")).toEqual([
      "-£1.00",
      "£0.00",
      "-£1.00 · Lower",
      "Percentage unavailable",
    ]);
    expect(comparisonRow(v.panel(), "GoCardless ex VAT")[3]).toBe(
      "Percentage unavailable"
    );
  });

  it("keeps retained-only change evidence during a payments outage but leaves combined income and target progress unknown", async () => {
    const v = mount(await source({ failPayments: true }));
    expect(stat(v.panel(), "December income")).toBe("Unavailable");
    expect(v.change()?.textContent).toContain("Income change unavailable");
    expect(stat(v.change()!, "GoCardless ex VAT change")).toBe("Unavailable");
    expect(stat(v.change()!, "Retained commission change")).toBe(
      "£20.00 · +100.00%"
    );
    expect(stat(v.target(), "Target achieved")).toBe("Unavailable");
    expect(v.target().textContent).toContain(
      "Income unavailable · gap not calculated"
    );
    click(v.panel(), "View comparison figures");
    expect(comparisonRow(v.panel(), "JLT income")).toEqual([
      "Unavailable",
      "Unavailable",
      "Unavailable",
      "Percentage unavailable",
    ]);
  });

  it("shows completed calendar months across London DST with exact exclusive bounds, not matched-duration fiction", async () => {
    const raw = await source({
      now: "2026-04-04T12:00:00.000Z",
      payments: [
        payment("FEB", "2026-02-02T12:00:00.000Z", 120),
        payment("MAR", "2026-03-02T12:00:00.000Z", 240),
      ],
      commissions: [],
    });
    const v = mount(raw, {
      period: { year: 2026, month: 3, mode: "previous-month" },
      finance: { data: financeView(raw, 2026, 3) },
      targets: { data: plan("3.00", 3) },
    });
    const comparison = raw.months[2].incomeComparison!;
    expect(comparison.basis).toBe("full_calendar_months");
    expect(comparison.current.from).toBe("2026-03-01T00:00:00.000Z");
    expect(comparison.current.toExclusive).toBe("2026-03-31T23:00:00.000Z");
    expect(comparison.previous.toExclusive).toBe(comparison.current.from);
    expect(v.change()?.textContent).toContain(
      "Vs previous month · full months"
    );
    click(v.panel(), "View comparison figures");
    expect(v.panel().querySelector("caption")?.textContent).toContain(
      "1 Apr 2026, 00:00 (exclusive)"
    );
    expect(v.panel().querySelector("caption")?.textContent).toContain(
      "complete calendar months"
    );
    expect(comparisonRow(v.panel(), "JLT income")[3]).toBe("+100.00%");
  });

  it("keeps elapsed milliseconds equal even when prior/current London displayed wall-clock times differ", async () => {
    const raw = await source({ now: "2026-11-27T12:00:00.000Z" });
    const comparison = raw.months[10].incomeComparison!;
    expect(comparison.basis).toBe("matched_elapsed_time");
    expect(comparison.previous.from).toBe("2026-09-30T23:00:00.000Z");
    expect(comparison.previous.toExclusive).toBe("2026-10-27T11:00:00.000Z");
    expect(
      Date.parse(comparison.current.toExclusive) -
        Date.parse(comparison.current.from)
    ).toBe(
      Date.parse(comparison.previous.toExclusive) -
        Date.parse(comparison.previous.from)
    );
    const v = mount(raw, {
      period: { year: 2026, month: 11, mode: "month-to-date" },
      finance: { data: financeView(raw, 2026, 11) },
    });
    click(v.panel(), "View comparison figures");
    expect(v.panel().querySelector("caption")?.textContent).toContain(
      "27 Nov 2026, 12:00"
    );
    expect(v.panel().querySelector("caption")?.textContent).toContain(
      "27 Oct 2026, 11:00"
    );
  });

  it("suppresses future and weekly income comparisons and refuses mismatched or malformed comparison windows", async () => {
    const raw = await source({ now: "2026-11-04T12:00:00.000Z" });
    const v = mount(raw);
    expect(stat(v.panel(), "December income")).toBe("Unavailable");
    expect(v.change()).toBeNull();
    const data = financeView(await source(), 2026, 12)!;
    const bad = structuredClone(data);
    bad.months[11].incomeComparison!.previous.toExclusive =
      "2026-11-30T00:00:00.000Z";
    v.render({ finance: { data: bad } });
    expect(v.change()).toBeNull();
    const mismatch = structuredClone(data);
    mismatch.months[11].incomeComparison!.current.toExclusive =
      "2026-12-04T11:00:00.000Z";
    v.render({ finance: { data: mismatch } });
    expect(v.change()).toBeNull();
    v.render({
      period: { year: 2026, month: 12, mode: "week" },
      finance: { data },
    });
    expect(v.change()).toBeNull();
    expect(
      v.panel().querySelector('[aria-label="Monthly income target"]')
    ).toBeNull();
    expect(v.panel().textContent).not.toContain("£");
  });

  it("never blends legacy manual 2026 commercial figures into recorded income or its target/change calculation", async () => {
    const manual = emptyHqHistoricalBaseline();
    Object.assign(manual, {
      revision: 1,
      reason: "Synthetic manual regression fixture",
      updatedAt: "2026-12-04T12:00:00.000Z",
      updatedBy: 47,
    });
    Object.assign(manual.months[11].grossProfit, {
      value: "87654.32",
      status: "provisional",
      coverage: "unknown",
      sourceReference: "Synthetic historical commercial profit",
      changedRevision: 1,
      updatedAt: manual.updatedAt,
      updatedBy: 47,
    });
    const v = mount(await source(), { manual: { data: manual } });
    expect(
      v.host.querySelector('[aria-label="Saved manual commercial results"]')
        ?.textContent
    ).toContain("£87,654.32");
    expect(stat(v.panel(), "December income")).toBe("£240.00");
    expect(stat(v.target(), "Target achieved")).toBe("80.00%");
    expect(v.change()?.textContent).toContain("£120.00 · +100.00%");
    expect(v.panel().textContent).not.toContain("87,654.32");
  });

  it("adapts actual reader comparisons only while their exact current and original prior source evidence still agrees", async () => {
    const raw = await source();
    const normalized = financeView(raw, 2026, 12)!;
    expect(normalized.months[11].incomeComparison).toEqual(
      raw.months[11].incomeComparison
    );
    const changedCurrent = structuredClone(raw);
    changedCurrent.months[11].gcExVatMinor! += 1;
    expect(
      financeView(changedCurrent, 2026, 12)?.months[11].incomeComparison
    ).toBeUndefined();
    const changedMatchedPrior = structuredClone(raw);
    changedMatchedPrior.months[11].comparisons!.previousMonth.commissionMinor! += 1;
    expect(
      financeView(changedMatchedPrior, 2026, 12)?.months[11].incomeComparison
    ).toBeUndefined();
    const changedClosedPrior = structuredClone(raw);
    expect(changedClosedPrior.months[10].incomeComparison?.basis).toBe(
      "full_calendar_months"
    );
    changedClosedPrior.months[9].incomeAfterVatMinor! += 1;
    expect(
      financeView(changedClosedPrior, 2026, 11)?.months[10].incomeComparison
    ).toBeUndefined();
    const v = mount(changedCurrent);
    expect(v.change()).toBeNull();
    expect(stat(v.panel(), "December income")).toBe("£240.00");
    expect(stat(v.target(), "Target achieved")).toBe("80.00%");
  });
});
