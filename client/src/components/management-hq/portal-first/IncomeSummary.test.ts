// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IncomeSummary } from "./IncomeSummary";
import type {
  FinanceIncomeTotals,
  FinanceMonth,
  PortalFinanceView,
  PortalFirstViewProps,
} from "./contracts";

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

type Props = Pick<PortalFirstViewProps, "period" | "finance">;
const views: Array<{ root: ReturnType<typeof createRoot>; host: HTMLElement }> =
  [];
afterEach(() => {
  for (const { root, host } of views.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
  vi.restoreAllMocks();
});
function boundary(month: number) {
  if (month === 13) return "2027-01-01T00:00:00.000Z";
  return new Date(
    `2026-${String(month).padStart(2, "0")}-01T00:00:00${month >= 4 && month <= 10 ? "+01:00" : "Z"}`
  ).toISOString();
}
function ytd(
  month: number,
  overrides: Partial<FinanceIncomeTotals> = {}
): FinanceIncomeTotals {
  return {
    from: boundary(1),
    toExclusive: month === 6 ? "2026-06-15T11:30:00.000Z" : boundary(month + 1),
    goCardless: "720.11",
    goCardlessVat: "120.02",
    goCardlessExVat: "600.09",
    remittance: "234.56",
    incomeAfterVat: "834.65",
    ...overrides,
  };
}
function source(): PortalFinanceView {
  return {
    year: 2026,
    asOf: "2026-06-15T11:30:00.000Z",
    sourceLabel: "Portal · shared recorded GBP financials",
    warnings: [],
    months: Array.from({ length: 12 }, (_, i): FinanceMonth => {
      const month = i + 1;
      return {
        month,
        goCardless: month <= 6 ? "120.05" : null,
        goCardlessVat: month <= 6 ? "20.01" : null,
        goCardlessExVat: month <= 6 ? "100.04" : null,
        remittance: month <= 6 ? "16.03" : null,
        incomeAfterVat: month <= 6 ? "116.07" : null,
        yearToDate: month <= 6 ? ytd(month) : undefined,
        from: boundary(month),
        toExclusive: month <= 6 ? ytd(month).toExclusive! : undefined,
        coverage: month <= 6 ? "full_month" : "unavailable",
      };
    }),
  };
}
function props(data: PortalFinanceView | undefined = source()): Props {
  return {
    period: { year: 2026, month: 5, mode: "previous-month" },
    finance: { data },
  };
}
function mount(initial = props()) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  views.push({ root, host });
  const rerender = (next: Props) =>
    act(() => root.render(React.createElement(IncomeSummary, next)));
  rerender(initial);
  return { host, rerender };
}
function button(host: HTMLElement, label: string) {
  const result = [...host.querySelectorAll("button")].find(
    node => node.textContent === label
  );
  expect(result, `button ${label}`).toBeDefined();
  return result!;
}
function click(host: HTMLElement, label: string) {
  act(() => button(host, label).click());
}
function stat(host: HTMLElement, label: string) {
  const term = [...host.querySelectorAll("dt")].find(
    node => node.textContent === label
  );
  expect(term, `stat ${label}`).toBeDefined();
  return term!.nextElementSibling!.textContent;
}
function cells(host: HTMLElement, month: string) {
  const row = [...host.querySelectorAll("tbody tr")].find(
    node => node.querySelector("th")?.textContent === month
  );
  expect(row).toBeDefined();
  return [...row!.querySelectorAll("td")].map(node => node.textContent);
}
function curve(host: HTMLElement) {
  return host.querySelector(".recharts-line-curve")?.getAttribute("d") ?? "";
}
function headlineValues(host: HTMLElement) {
  return [...host.querySelectorAll("dl:first-of-type dd")].map(
    node => node.textContent
  );
}

describe("recorded JLT income summary", () => {
  it("shows exact selected-month and direct YTD pennies with the audited source and non-profit wording", () => {
    const { host } = mount();
    expect(host.querySelector("h2")?.textContent).toBe("Recorded JLT income");
    expect(stat(host, "Year to date · through May")).toBe("£834.65");
    expect(stat(host, "May income")).toBe("£116.07");
    expect(stat(host, "GoCardless income · ex VAT")).toBe("£600.09");
    expect(stat(host, "JLT retained commission")).toBe("£234.56");
    expect(host.textContent).toContain(
      "Year-to-date GoCardless VAT removed: £120.02"
    );
    expect(host.textContent).toContain(
      "Recorded GoCardless payments less VAT + recorded JLT commission share"
    );
    expect(host.textContent).toContain(
      "Retained commission uses remittance batch dates, not receipt dates."
    );
    expect(host.textContent).toContain(
      "Recorded GBP only · saved history may be incomplete"
    );
    expect(host.textContent).toContain(
      "Joining fees and memberships are collected through GoCardless. Saved payment history may be incomplete."
    );
    expect(host.textContent).toContain("Income, not profit.");
    expect(host.textContent).not.toContain("Includes joining fees");
    expect(host.textContent).not.toMatch(
      /forecast|estimate|overhead|comparison/i
    );
  });

  it("uses supplied totals, never calculating VAT, shares or YTD from the twelve monthly values", () => {
    const data = source();
    Object.assign(data.months[4], {
      goCardless: "999.99",
      goCardlessVat: "0.01",
      goCardlessExVat: "1.02",
      remittance: "2.03",
      incomeAfterVat: "77.77",
      yearToDate: ytd(5, { incomeAfterVat: "333.33" }),
    });
    const { host } = mount(props(data));
    expect(stat(host, "May income")).toBe("£77.77");
    expect(stat(host, "Year to date · through May")).toBe("£333.33");
    click(host, "View income data");
    expect(cells(host, "May")).toEqual(["£1.02", "£2.03", "£77.77", "£333.33"]);
  });

  it("formats large server decimal strings without losing pennies to chart number conversion", () => {
    const data = source();
    data.months[4].incomeAfterVat = "999999999999999.99";
    data.months[4].yearToDate!.incomeAfterVat = "999999999999998.97";
    const { host } = mount(props(data));
    expect(stat(host, "May income")).toBe("£999,999,999,999,999.99");
    expect(stat(host, "Year to date · through May")).toBe(
      "£999,999,999,999,998.97"
    );
    click(host, "View income data");
    expect(cells(host, "May").slice(2)).toEqual([
      "£999,999,999,999,999.99",
      "£999,999,999,999,998.97",
    ]);
  });

  it("selects another month's independent monthly and YTD values without carrying the previous selection", () => {
    const data = source();
    data.months[3].incomeAfterVat = "50.01";
    data.months[3].yearToDate = ytd(4, { incomeAfterVat: "401.09" });
    const initial = props(data);
    const { host, rerender } = mount(initial);
    rerender({ ...initial, period: { ...initial.period, month: 4 } });
    expect(stat(host, "April income")).toBe("£50.01");
    expect(stat(host, "Year to date · through April")).toBe("£401.09");
    expect(headlineValues(host)).not.toContain("£834.65");
  });

  it("renders real linear Recharts paths and switches monthly versus direct running data", () => {
    const data = source();
    for (const row of data.months.slice(0, 6)) {
      row.incomeAfterVat = row.month % 2 ? "10.01" : "20.02";
      row.yearToDate!.incomeAfterVat = row.month % 2 ? "999.99" : "111.11";
    }
    const { host } = mount(props(data));
    const monthlyPath = curve(host);
    expect(monthlyPath).toMatch(/^M/);
    expect(monthlyPath).toContain("L");
    expect(monthlyPath).not.toMatch(/[CQ]/);
    expect(host.querySelector("svg.recharts-surface")).not.toBeNull();
    expect(host.querySelectorAll(".recharts-line-dot")).toHaveLength(6);
    expect(
      host.querySelector('[data-testid="income-chart"]')?.className
    ).toContain("h-[180px]");
    click(host, "Running total");
    expect(button(host, "Running total").getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(button(host, "Monthly income").getAttribute("aria-pressed")).toBe(
      "false"
    );
    expect(curve(host)).not.toBe(monthlyPath);
    expect(host.querySelector("figure")?.getAttribute("aria-label")).toContain(
      "running income total"
    );
    click(host, "Monthly income");
    expect(curve(host)).toBe(monthlyPath);
  });

  it("does not bridge missing months or turn null monthly/YTD amounts into zero", () => {
    const data = source();
    data.months[2].incomeAfterVat = null;
    data.months[2].yearToDate!.incomeAfterVat = null;
    const { host } = mount(props(data));
    expect((curve(host).match(/M/g) ?? []).length).toBe(2);
    expect(host.querySelectorAll(".recharts-line-dot")).toHaveLength(5);
    click(host, "Running total");
    expect((curve(host).match(/M/g) ?? []).length).toBe(2);
    click(host, "View income data");
    expect(cells(host, "March").slice(2)).toEqual([
      "Unavailable",
      "Unavailable",
    ]);
  });

  it("toggles an accessible exact income table independently of the existing chart's selector", () => {
    const { host } = mount();
    const toggle = button(host, "View income data");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("table")).toBeNull();
    click(host, "View income data");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      host
        .querySelector(`#${CSS.escape(toggle.getAttribute("aria-controls")!)}`)
        ?.hasAttribute("hidden")
    ).toBe(false);
    expect(host.querySelector("caption")?.textContent).toContain(
      "unavailable means unknown, not zero"
    );
    expect(
      [...host.querySelectorAll("thead th")].map(node => node.textContent)
    ).toEqual([
      "Month",
      "GoCardless ex VAT",
      "JLT share",
      "Monthly income",
      "Running total",
    ]);
    expect(host.querySelectorAll("tbody tr")).toHaveLength(12);
    expect(cells(host, "May")).toEqual([
      "£100.04",
      "£16.03",
      "£116.07",
      "£834.65",
    ]);
    expect(cells(host, "July")).toEqual(Array(4).fill("Unavailable"));
    expect(host.querySelector('[data-testid="income-chart"]')).toBeNull();
    expect(
      [...host.querySelectorAll("button")].some(
        node => node.textContent === "View data table"
      )
    ).toBe(false);
    click(host, "View income data");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(curve(host)).toBeTruthy();
  });

  it("preserves explicit zero and signed retained commission adjustments", () => {
    const data = source();
    Object.assign(data.months[4], {
      goCardlessExVat: "0.00",
      goCardlessVat: "0.00",
      remittance: "-1.01",
      incomeAfterVat: "-1.01",
      yearToDate: ytd(5, {
        goCardlessExVat: "0.00",
        goCardlessVat: "0.00",
        remittance: "-0.01",
        incomeAfterVat: "-0.01",
      }),
    });
    const { host } = mount(props(data));
    expect(stat(host, "May income")).toBe("-£1.01");
    expect(stat(host, "Year to date · through May")).toBe("-£0.01");
    expect(stat(host, "GoCardless income · ex VAT")).toBe("£0.00");
    expect(stat(host, "JLT retained commission")).toBe("-£0.01");
    click(host, "View income data");
    expect(cells(host, "May")).toEqual(["£0.00", "-£1.01", "-£1.01", "-£0.01"]);
    data.months[4].incomeAfterVat = "0.00";
  });

  it("plots recorded zeros instead of treating the whole series as missing", () => {
    const data = source();
    for (const row of data.months.slice(0, 6)) {
      row.incomeAfterVat = "0.00";
      row.yearToDate!.incomeAfterVat = "0.00";
    }
    const { host } = mount(props(data));
    expect(stat(host, "May income")).toBe("£0.00");
    expect(stat(host, "Year to date · through May")).toBe("£0.00");
    expect(host.querySelectorAll(".recharts-line-dot")).toHaveLength(6);
    expect(host.textContent).not.toContain(
      "No recorded income values available to plot"
    );
  });

  it("withholds a missing combined amount without deriving it from independently known parts", () => {
    const data = source();
    data.months[4].incomeAfterVat = null;
    data.months[4].yearToDate!.incomeAfterVat = null;
    const { host } = mount(props(data));
    expect(stat(host, "May income")).toBe("Unavailable");
    expect(stat(host, "Year to date · through May")).toBe("Unavailable");
    expect(stat(host, "JLT retained commission")).toBe("£234.56");
  });

  it("shows unavailable for legacy gross-only fixtures and never falls back to gross plus commission", () => {
    const data = source();
    for (const row of data.months) {
      delete row.goCardlessVat;
      delete row.goCardlessExVat;
      delete row.incomeAfterVat;
      delete row.yearToDate;
    }
    const { host } = mount(props(data));
    expect(stat(host, "May income")).toBe("Unavailable");
    expect(stat(host, "Year to date · through May")).toBe("Unavailable");
    expect(host.querySelector("svg.recharts-surface")).toBeNull();
    expect(host.textContent).toContain(
      "No recorded income values available to plot."
    );
    click(host, "Running total");
    expect(host.querySelector("svg.recharts-surface")).toBeNull();
  });

  it.each(["oops", "1.234", "1e4", "NaN", 100, undefined])(
    "rejects malformed decimal %s without a fallback",
    value => {
      const data = source();
      data.months[4].incomeAfterVat = value as any;
      data.months[4].yearToDate!.incomeAfterVat = value as any;
      const { host } = mount(props(data));
      expect(stat(host, "May income")).toBe("Unavailable");
      expect(stat(host, "Year to date · through May")).toBe("Unavailable");
      click(host, "View income data");
      expect(cells(host, "May").slice(2)).toEqual([
        "Unavailable",
        "Unavailable",
      ]);
    }
  );

  it.each([
    "error",
    "wrong year",
    "short year",
    "duplicate month",
    "out of range",
    "null month",
    "null months",
    "invalid asOf",
  ])("withholds every financial value for %s annual data", kind => {
    const data = source();
    const initial = props(data);
    if (kind === "error") initial.finance.error = new Error("source failed");
    if (kind === "wrong year") data.year = 2025;
    if (kind === "short year") data.months.pop();
    if (kind === "duplicate month") data.months[0].month = 2;
    if (kind === "out of range") data.months[0].month = 13;
    if (kind === "null month") data.months[0] = null as any;
    if (kind === "null months") data.months = null as any;
    if (kind === "invalid asOf") data.asOf = "not a date";
    const { host } = mount(initial);
    expect(stat(host, "May income")).toBe("Unavailable");
    expect(stat(host, "Year to date · through May")).toBe("Unavailable");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Income is unavailable"
    );
    expect(host.querySelector("svg.recharts-surface")).toBeNull();
    click(host, "View income data");
    expect(cells(host, "May")).toEqual(Array(4).fill("Unavailable"));
    expect(host.textContent).not.toContain("£");
  });

  it("offers the supplied retry without performing its own fetch", () => {
    const onRetry = vi.fn();
    const initial = props();
    initial.finance = { error: new Error("failed"), onRetry };
    const { host } = mount(initial);
    click(host, "Retry income");
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it.each(["loading", "refreshing"] as const)(
    "hides cached data in %s source state, including the open table and chart",
    flag => {
      const initial = props();
      const { host, rerender } = mount(initial);
      click(host, "View income data");
      rerender({ ...initial, finance: { ...initial.finance, [flag]: true } });
      expect(stat(host, "May income")).toBe("Loading…");
      expect(stat(host, "Year to date · through May")).toBe("Loading…");
      expect(cells(host, "May")).toEqual(Array(4).fill("Loading…"));
      expect(host.textContent).not.toContain("£");
      click(host, "View income data");
      expect(host.querySelector("svg.recharts-surface")).toBeNull();
    }
  );

  it("clears stale values across refresh, source failure, source replacement and year changes", () => {
    const initial = props();
    const { host, rerender } = mount(initial);
    rerender({ ...initial, finance: { ...initial.finance, refreshing: true } });
    expect(host.textContent).not.toContain("£834.65");
    const replacement = source();
    replacement.months[4].incomeAfterVat = "2.01";
    replacement.months[4].yearToDate = ytd(5, { incomeAfterVat: "9.09" });
    rerender({ ...initial, finance: { data: replacement } });
    expect(stat(host, "May income")).toBe("£2.01");
    expect(stat(host, "Year to date · through May")).toBe("£9.09");
    rerender({
      ...initial,
      finance: { data: replacement, error: new Error("failed refresh") },
    });
    expect(host.textContent).not.toContain("£");
    rerender({
      ...initial,
      period: { ...initial.period, year: 2027 },
      finance: { data: replacement },
    });
    expect(host.textContent).not.toContain("£");
  });

  it("does not carry current YTD amounts or supplied stale fields into a future month", () => {
    const data = source();
    Object.assign(data.months[6], {
      goCardlessExVat: "100.04",
      remittance: "16.03",
      incomeAfterVat: "116.07",
      yearToDate: ytd(6),
    });
    const initial = props(data);
    initial.period.month = 7;
    const { host } = mount(initial);
    expect(stat(host, "July income")).toBe("Unavailable");
    expect(stat(host, "Year to date · through July")).toBe("Unavailable");
    click(host, "View income data");
    expect(cells(host, "July")).toEqual(Array(4).fill("Unavailable"));
  });

  it.each([null, "not a date", "2026-07-01T00:00:00.000Z"])(
    "rejects an invalid or future YTD cutoff %s without carrying the last total",
    cutoff => {
      const data = source();
      data.months[4].yearToDate!.toExclusive = cutoff;
      const { host } = mount(props(data));
      expect(stat(host, "May income")).toBe("£116.07");
      expect(stat(host, "Year to date · through May")).toBe("Unavailable");
      click(host, "View income data");
      expect(cells(host, "May")[3]).toBe("Unavailable");
    }
  );

  it.each(["2026-06-20T00:00:00.000Z", "not a date", null])(
    "rejects a supplied future/malformed monthly cutoff %s",
    cutoff => {
      const data = source();
      data.months[4].toExclusive = cutoff as any;
      const { host } = mount(props(data));
      expect(stat(host, "May income")).toBe("Unavailable");
      expect(stat(host, "Year to date · through May")).toBe("Unavailable");
      click(host, "View income data");
      expect(cells(host, "May")).toEqual(Array(4).fill("Unavailable"));
    }
  );

  it("rejects YTD from the wrong year and mismatched selected-month cutoff", () => {
    const data = source();
    data.months[4].yearToDate!.from = "2025-01-01T00:00:00.000Z";
    data.months[3].yearToDate!.toExclusive = "2026-04-15T12:00:00.000Z";
    const { host } = mount(props(data));
    expect(stat(host, "Year to date · through May")).toBe("Unavailable");
    click(host, "View income data");
    expect(cells(host, "April")[3]).toBe("Unavailable");
  });

  it("shows a monthly-view notice and no monthly amounts in week mode, even in the exact table", () => {
    const initial = props();
    initial.period.mode = "week";
    const { host } = mount(initial);
    expect(stat(host, "May income")).toBe("Monthly view only");
    expect(stat(host, "Year to date · through May")).toBe("Monthly view only");
    expect(host.textContent).toContain(
      "Weekly income is not derived from monthly totals."
    );
    expect(host.textContent).not.toContain("£");
    expect(host.querySelector("svg.recharts-surface")).toBeNull();
    click(host, "View income data");
    expect(cells(host, "May")).toEqual(Array(4).fill("Monthly view only"));
  });

  it.each([0, 13, 1.5, NaN])(
    "defensively rejects malformed selected month %s",
    month => {
      const initial = props();
      initial.period.month = month;
      const { host } = mount(initial);
      expect(host.textContent).not.toContain("£");
      expect(host.querySelector("svg.recharts-surface")).toBeNull();
    }
  );
});

describe("pale-teal recorded income presentation", () => {
  it("contains the complete exact income table in panel-local overflow", () => {
    const { host } = mount();
    click(host, "View income data");
    expect(host.querySelector("table")?.closest(".portal-table-scroll")).not.toBeNull();
    expect(host.querySelectorAll("thead th")).toHaveLength(5);
    expect([...host.querySelectorAll("th, td")].every(node => !/hidden|table-cell/.test(node.className))).toBe(true);
    expect(cells(host, "May")).toEqual(["£100.04", "£16.03", "£116.07", "£834.65"]);
  });
  it("retains the explicit summary grid and scoped white panel", () => {
    const { host } = mount();
    expect(host.querySelector("section")?.className).toContain("portal-panel");
    expect(host.querySelector("dl")?.className).toContain("sm:grid-cols-[1.3fr_1fr]");
    expect(host.querySelector(".portal-action-row")).not.toBeNull();
    expect(stat(host, "May income")).toBe("£116.07");
  });
});
