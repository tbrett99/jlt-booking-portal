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
} from "../../../../../server/management-hq-portal-finance";
import { financeView } from "./adapters";
import { FinanceOverview } from "./FinanceOverview";
import type { PortalFirstViewProps } from "./contracts";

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
const views: Array<{ root: ReturnType<typeof createRoot>; host: HTMLElement }> =
  [];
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
beforeEach(() =>
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network forbidden in income integration");
    })
  )
);
afterEach(() => {
  for (const { root, host } of views.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
// Synthetic evidence for regression assertions, not production balances.
async function source(
  extra: HqPortalFinancePayment[] = [],
  failPayments = false
) {
  const readers = {
    payments: vi.fn(async () => {
      if (failPayments) throw new Error("Synthetic source outage");
      return [
        {
          paymentId: "TEST-OCT",
          amount: 6001,
          currency: "GBP",
          occurredAt: "2026-10-05T12:00:00.000Z",
        },
        {
          paymentId: "TEST-NOV",
          amount: 12005,
          currency: "GBP",
          occurredAt: "2026-11-05T12:00:00.000Z",
        },
        ...extra,
      ];
    }),
    commissions: vi.fn(async () => [
      {
        jlt20: "100.01",
        createdAt: "2026-10-06T12:00:00.000Z",
        currency: "EUR",
      },
      {
        jlt20: "21607.34",
        createdAt: "2026-11-06T12:00:00.000Z",
        currency: "EUR",
      },
    ]),
  };
  const db = {
    select: vi.fn(() => {
      throw new Error("Database forbidden in income integration");
    }),
  };
  const raw = await readHqPortalFinance(
    { year: 2026 },
    {
      db,
      guard: async () => {},
      readers,
      now: () => new Date("2026-12-04T19:45:00.000Z"),
    }
  );
  expect(readers.payments).toHaveBeenCalledTimes(1);
  expect(readers.commissions).toHaveBeenCalledTimes(1);
  expect(db.select).not.toHaveBeenCalled();
  return raw;
}
function mount(raw: Awaited<ReturnType<typeof source>>, month = 11) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  views.push({ root, host });
  const render = (
    period: PortalFirstViewProps["period"],
    finance = { data: financeView(raw, period.year, period.month) }
  ) => {
    act(() =>
      root.render(
        React.createElement(FinanceOverview, {
          period,
          finance,
          manual: {},
          targets: {},
        })
      )
    );
  };
  render({ year: 2026, month, mode: "previous-month" });
  const panel = () =>
    host.querySelector<HTMLElement>(
      'section[aria-label="Recorded JLT income"]'
    )!;
  return { host, panel, render };
}
function stat(panel: HTMLElement, label: string) {
  const term = [...panel.querySelectorAll("dt")].find(
    node => node.textContent === label
  );
  expect(term).toBeDefined();
  return term!.nextElementSibling!.textContent;
}
function click(panel: HTMLElement, label: string) {
  const button = [...panel.querySelectorAll("button")].find(
    node => node.textContent === label
  );
  expect(button).toBeDefined();
  act(() => button!.click());
}
function cells(panel: HTMLElement, month: string) {
  const row = [...panel.querySelectorAll("tbody tr")].find(
    node => node.querySelector("th")?.textContent === month
  );
  expect(row).toBeDefined();
  return [...row!.querySelectorAll("td")].map(node => node.textContent);
}

describe("actual annual reader to recorded-income HQ integration", () => {
  it("shows exact monthly and direct cumulative values, breakdown and both real chart modes without changing the existing gross cards", async () => {
    const raw = await source();
    expect(raw.months[10].incomeAfterVatMinor).toBe(2170738);
    expect(raw.months[10].yearToDate?.incomeAfterVatMinor).toBe(2185740);
    const { host, panel } = mount(raw);
    expect(stat(panel(), "November income")).toBe("£21,707.38");
    expect(stat(panel(), "Year to date · through November")).toBe("£21,857.40");
    expect(stat(panel(), "GoCardless income · ex VAT")).toBe("£150.05");
    expect(stat(panel(), "JLT retained commission")).toBe("£21,707.35");
    expect(panel().textContent).toContain(
      "Year-to-date GoCardless VAT removed: £30.01"
    );
    expect(panel().textContent).toContain("saved history may be incomplete");
    const monthly = panel()
      .querySelector(".recharts-line-curve")
      ?.getAttribute("d");
    expect(monthly).toBeTruthy();
    click(panel(), "Running total");
    expect(
      panel().querySelector(".recharts-line-curve")?.getAttribute("d")
    ).toBeTruthy();
    expect(
      panel().querySelector(".recharts-line-curve")?.getAttribute("d")
    ).not.toBe(monthly);
    click(panel(), "View income data");
    expect(cells(panel(), "October")).toEqual([
      "£50.01",
      "£100.01",
      "£150.02",
      "£150.02",
    ]);
    expect(cells(panel(), "November")).toEqual([
      "£100.04",
      "£21,607.34",
      "£21,707.38",
      "£21,857.40",
    ]);
    for (const [title, value] of [
      ["GoCardless recorded payouts", "£120.05"],
      ["Remittance retained amount", "£21,607.34"],
    ]) {
      const heading = [...host.querySelectorAll("h2")].find(
        node => node.textContent === title
      );
      expect(heading?.closest("article")?.textContent).toContain(value);
    }
  });
  it("switches month and year without stale headline totals and withholds unsupported weekly totals", async () => {
    const { panel, render } = mount(await source());
    render({ year: 2026, month: 10, mode: "previous-month" });
    expect(stat(panel(), "October income")).toBe("£150.02");
    expect(stat(panel(), "Year to date · through October")).toBe("£150.02");
    render({ year: 2027, month: 1, mode: "month-to-date" });
    expect(stat(panel(), "January income")).toBe("Unavailable");
    expect(stat(panel(), "Year to date · through January")).toBe("Unavailable");
    expect(panel().textContent).not.toContain("£");
    render({ year: 2026, month: 11, mode: "week" });
    expect(stat(panel(), "November income")).toBe("Monthly view only");
    expect(panel().textContent).not.toContain("£");
  });
  it("keeps empty early months unknown while showing direct saved year-to-date history, and refuses a cumulative value with malformed earlier evidence", async () => {
    const valid = mount(await source());
    click(valid.panel(), "View income data");
    expect(cells(valid.panel(), "January")).toEqual([
      "Unavailable",
      "£0.00",
      "Unavailable",
      "Unavailable",
    ]);
    expect(cells(valid.panel(), "November")[3]).toBe("£21,857.40");
    const invalid = mount(
      await source([
        {
          paymentId: "TEST-BAD-JUNE",
          amount: null,
          currency: "GBP",
          occurredAt: "2026-06-05T12:00:00.000Z",
        },
      ])
    );
    expect(stat(invalid.panel(), "November income")).toBe("£21,707.38");
    expect(stat(invalid.panel(), "Year to date · through November")).toBe(
      "Unavailable"
    );
    expect(stat(invalid.panel(), "GoCardless income · ex VAT")).toBe(
      "Unavailable"
    );
    expect(stat(invalid.panel(), "JLT retained commission")).toBe("£21,707.35");
  });
  it("preserves independent saved shares during a payment-source outage without inventing a combined zero", async () => {
    const { panel } = mount(await source([], true));
    expect(stat(panel(), "November income")).toBe("Unavailable");
    expect(stat(panel(), "Year to date · through November")).toBe(
      "Unavailable"
    );
    expect(stat(panel(), "GoCardless income · ex VAT")).toBe("Unavailable");
    expect(stat(panel(), "JLT retained commission")).toBe("£21,707.35");
    click(panel(), "View income data");
    expect(cells(panel(), "November")).toEqual([
      "Unavailable",
      "£21,607.34",
      "Unavailable",
      "Unavailable",
    ]);
  });
});
