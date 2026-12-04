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
  HQ_COST_CATEGORIES,
  emptyHqCostMonth,
  hqCostClientSaveSchema,
  hqCostMonthSchema,
  hqCostPlanSchema,
  type HqCostClientSave,
  type HqCostMonth,
  type HqCostPlan,
} from "@shared/management-hq-costs";
import { staffWorkLondonMidnight } from "@shared/staff-workload-periods";
import type { PortalFinanceView } from "./contracts";
import { CostEditor, CostsSummary } from "./Costs";

(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const views: Array<{
  root: ReturnType<typeof createRoot>;
  host: HTMLElement;
  mounted: boolean;
}> = [];
const network = vi.fn(() => {
  throw new Error("Network forbidden in cost UI tests");
});
beforeAll(() => {
  for (const name of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    expect(process.env[name], `${name} must be absent`).toBeUndefined();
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
afterEach(async () => {
  for (const view of views.splice(0)) {
    if (view.mounted) await act(async () => view.root.unmount());
    view.host.remove();
  }
  expect(network).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Synthetic fixtures only. No provider, router, credentials or database imports.
function plan(
  values = emptyHqCostMonth(),
  revision: number | null = 3,
  month = 12,
  year = 2026
): HqCostPlan {
  const value: HqCostPlan = {
    year,
    revision,
    months: Array.from({ length: 12 }, emptyHqCostMonth),
    updatedAt: revision === null ? null : "2026-12-04T12:00:00.000Z",
    updatedBy: revision === null ? null : 47,
  };
  value.months[month - 1] = structuredClone(values);
  return hqCostPlanSchema.parse(value);
}
function complete(actual = "1.00", budget = "2.00"): HqCostMonth {
  const value = emptyHqCostMonth();
  for (const { key } of HQ_COST_CATEGORIES) {
    value.actual[key] = actual;
    value.budget[key] = budget;
  }
  value.actualComplete = true;
  value.budgetComplete = true;
  return value;
}
function finance(
  asOf = "2026-12-04T12:00:00.000Z",
  income = "4.99",
  year = 2026
): PortalFinanceView {
  return {
    year,
    asOf,
    sourceLabel: "Synthetic saved payments and remittances",
    warnings: [],
    months: Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      const from = staffWorkLondonMidnight(
        `${year}-${String(month).padStart(2, "0")}-01`
      ).toISOString();
      const next = new Date(Date.UTC(year, month, 1))
        .toISOString()
        .slice(0, 10);
      const end = staffWorkLondonMidnight(next).toISOString();
      return {
        month,
        from,
        toExclusive: end < asOf ? end : asOf,
        coverage: end < asOf ? "full_month" : "partial_month",
        incomeAfterVat: income,
        // Deliberately inconsistent components: only provided income may be consumed.
        goCardless: "987654.32",
        goCardlessVat: "99999.99",
        goCardlessExVat: "88888.88",
        remittance: "77777.77",
      };
    }),
  };
}
function mount<P extends object>(
  Component: React.ComponentType<P>,
  initial: P
) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const view = { root, host, mounted: true };
  views.push(view);
  let props = initial;
  const render = async (patch: Partial<P> = {}) => {
    props = { ...props, ...patch };
    await act(async () => {
      root.render(React.createElement(Component, props));
    });
  };
  const unmount = async () => {
    await act(async () => root.unmount());
    view.mounted = false;
  };
  return { host, render, unmount };
}
function button(host: HTMLElement, label: string) {
  const found = [...host.querySelectorAll("button")].find(
    node => node.textContent?.trim() === label
  );
  expect(found, `Missing button ${label}`).toBeDefined();
  return found!;
}
async function click(host: HTMLElement, label: string) {
  await act(async () => {
    button(host, label).click();
  });
}
function field(host: HTMLElement, label: string) {
  const found = [
    ...host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "input,textarea"
    ),
  ].find(node => node.getAttribute("aria-label") === label);
  expect(found, `Missing field ${label}`).toBeDefined();
  return found!;
}
async function enter(host: HTMLElement, label: string, value: string) {
  const node = field(host, label);
  await act(async () => {
    const proto =
      node.tagName === "TEXTAREA"
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function check(host: HTMLElement, label: string) {
  await act(async () => {
    (field(host, label) as HTMLInputElement).click();
  });
}
function stat(host: HTMLElement, label: string) {
  const found = [...host.querySelectorAll("dt")].find(
    node => node.textContent === label
  );
  expect(found, `Missing stat ${label}`).toBeDefined();
  return found!.nextElementSibling!.textContent;
}
const actualLabel = (label = "Staff & contractors") => `${label} actual (£)`;
const budgetLabel = (label = "Staff & contractors") =>
  `${label} full-month budget (£)`;
async function summary(
  patch: Partial<React.ComponentProps<typeof CostsSummary>> = {}
) {
  const v = mount(CostsSummary, {
    period: { year: 2026, month: 12, mode: "month-to-date" },
    finance: { data: finance() },
    costs: { data: plan() },
    ...patch,
  });
  await v.render();
  return v;
}
function saved(input: HqCostClientSave, source = plan(), actor = 47) {
  const value = structuredClone(source);
  value.months[input.month - 1] = input.values;
  return hqCostPlanSchema.parse({
    ...value,
    year: input.year,
    revision: (input.expectedRevision ?? 0) + 1,
    updatedBy: actor,
    updatedAt: "2026-12-04T13:00:00.000Z",
  });
}
async function editor(
  patch: Partial<React.ComponentProps<typeof CostEditor>> = {}
) {
  const source = patch.plan ?? plan(emptyHqCostMonth(), null);
  const props: React.ComponentProps<typeof CostEditor> = {
    actorId: 47,
    month: 12,
    plan: source,
    onSave: vi.fn(async input => saved(input, source)),
    onReload: vi.fn(async () => source),
    ...patch,
  };
  const v = mount(CostEditor, props);
  await v.render();
  return { ...v, props };
}
async function dirty(host: HTMLElement, value = "1.2") {
  await enter(host, actualLabel(), value);
  await enter(host, "Reason for change", "Synthetic owner review");
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (value: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

describe("monthly costs summary · exact saved evidence", () => {
  it("distinguishes unknown, explicit zero and partial entries across all five categories", async () => {
    const value = emptyHqCostMonth();
    value.actual.staff = "0.00";
    value.actual.software = "1.20";
    const v = await summary({ costs: { data: plan(value) } });
    expect(stat(v.host, "Entered costs")).toBe("£1.20");
    expect(v.host.textContent).toContain("Partial entry · not total costs");
    expect(stat(v.host, "Full-month cost budget")).toBe(
      "Not entered / incomplete"
    );
    expect(stat(v.host, "Income less entered costs")).toBe("Unavailable");
    const toggle = button(v.host, "View cost categories");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click(v.host, "View cost categories");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      document
        .getElementById(toggle.getAttribute("aria-controls")!)
        ?.querySelector("table")
    ).toBeTruthy();
    expect(v.host.querySelectorAll("tbody tr")).toHaveLength(5);
    expect(
      [...v.host.querySelectorAll("tbody tr")].map(row =>
        [...row.querySelectorAll("td")].map(cell => cell.textContent)
      )
    ).toEqual([
      ["£0.00", "Not entered"],
      ["Not entered", "Not entered"],
      ["£1.20", "Not entered"],
      ["Not entered", "Not entered"],
      ["Not entered", "Not entered"],
    ]);
    await click(v.host, "View cost categories");
    expect(v.host.querySelector("table")).toBeNull();
  });
  it("keeps entirely unknown entries unknown and invents no cost or budget defaults", async () => {
    const v = await summary();
    expect(stat(v.host, "Entered costs")).toBe("Not entered");
    expect(v.host.textContent).not.toContain("£");
  });
  it("shows confirmed zeros and exact negative net from provided income, not recomputed VAT or commission", async () => {
    const edit = vi.fn();
    const v = await summary({
      costs: { data: plan(complete()) },
      onEdit: edit,
    });
    expect(stat(v.host, "Entered costs")).toBe("£5.00");
    expect(stat(v.host, "Full-month cost budget")).toBe("£10.00");
    expect(stat(v.host, "Income less entered costs")).toBe("-£0.01");
    expect(v.host.textContent).toContain(
      "Income month to date · costs entered to latest save · full-month budget"
    );
    expect(v.host.textContent).toContain(
      "Not accounting profit or bank cash. Income uses saved payment and remittance dates; costs are manual entries."
    );
    expect(v.host.textContent).not.toContain("98,765");
    await click(v.host, "Edit costs");
    expect(edit).toHaveBeenCalledOnce();
    await v.render({
      costs: { data: plan(complete("0.00", "0.00")) },
      finance: { data: finance(undefined, "0.00") },
    });
    for (const label of [
      "Entered costs",
      "Full-month cost budget",
      "Income less entered costs",
    ])
      expect(stat(v.host, label)).toBe("£0.00");
  });
  it("uses exact canonical decimal strings even for large totals and penny differences", async () => {
    const value = complete("999999999999.99", "0.01");
    const v = await summary({
      costs: { data: plan(value) },
      finance: { data: finance(undefined, "4999999999999.94") },
    });
    expect(stat(v.host, "Entered costs")).toBe("£4,999,999,999,999.95");
    expect(stat(v.host, "Full-month cost budget")).toBe("£0.05");
    expect(stat(v.host, "Income less entered costs")).toBe("-£0.01");
  });
  it("requires separate completeness confirmations, not merely all five filled fields", async () => {
    const value = complete();
    value.actualComplete = false;
    value.budgetComplete = false;
    const v = await summary({ costs: { data: plan(value) } });
    expect(stat(v.host, "Entered costs")).toBe("£5.00");
    expect(stat(v.host, "Full-month cost budget")).toBe(
      "Not entered / incomplete"
    );
    expect(stat(v.host, "Income less entered costs")).toBe("Unavailable");
    value.budgetComplete = true;
    await v.render({ costs: { data: plan(value) } });
    expect(stat(v.host, "Full-month cost budget")).toBe("£10.00");
    expect(stat(v.host, "Income less entered costs")).toBe("Unavailable");
    value.actualComplete = true;
    value.budgetComplete = false;
    await v.render({ costs: { data: plan(value) } });
    expect(stat(v.host, "Income less entered costs")).toBe("-£0.01");
    expect(stat(v.host, "Full-month cost budget")).toBe(
      "Not entered / incomplete"
    );
  });
  it("withholds stale finance during errors, loading or refresh, but costs and budgets stay independently visible", async () => {
    const v = await summary({ costs: { data: plan(complete()) } });
    for (const state of [
      { data: finance(), error: new Error("SECRET finance") },
      { data: finance(), loading: true },
      { data: finance(), refreshing: true },
      {},
    ]) {
      await v.render({ finance: state });
      expect(stat(v.host, "Income less entered costs")).toBe("Unavailable");
      expect(stat(v.host, "Entered costs")).toBe("£5.00");
      expect(stat(v.host, "Full-month cost budget")).toBe("£10.00");
      expect(v.host.textContent).not.toContain("SECRET");
    }
  });
  it("withholds stale costs during loading, refreshing, error, wrong-year and malformed plans", async () => {
    const retry = vi.fn();
    const source = plan(complete());
    const v = await summary({ costs: { data: source }, onEdit: vi.fn() });
    for (const state of [
      { data: source, loading: true },
      { data: source, refreshing: true },
      { data: source, error: new Error("SECRET SQL"), onRetry: retry },
      { data: plan(complete(), 3, 12, 2025) },
      { data: { ...source, months: source.months.slice(1) } },
    ]) {
      await v.render({ costs: state });
      expect(stat(v.host, "Income less entered costs")).toBe("Unavailable");
      expect(v.host.textContent).not.toContain("£5.00");
      expect(button(v.host, "Edit costs").disabled).toBe(true);
      expect(v.host.textContent).not.toContain("SECRET");
    }
    await v.render({ costs: { error: true, onRetry: retry } });
    await click(v.host, "Retry costs");
    expect(retry).toHaveBeenCalledOnce();
  });
  it("retains a saved future budget and monthly cost entries but withholds future and weekly differences", async () => {
    const v = await summary({
      costs: { data: plan(complete()) },
      finance: { data: finance("2026-11-04T12:00:00.000Z") },
    });
    expect(stat(v.host, "Full-month cost budget")).toBe("£10.00");
    expect(stat(v.host, "Income less entered costs")).toBe("Unavailable");
    await v.render({
      finance: { data: finance() },
      period: { year: 2026, month: 12, mode: "week" },
    });
    expect(stat(v.host, "Income less entered costs")).toBe("Unavailable");
    expect(stat(v.host, "Full-month cost budget")).toBe("£10.00");
    expect(v.host.textContent).toContain("not available for a weekly view");
  });
  it("compares confirmed full-month budget to entered costs exactly without forecasting remaining spend", async () => {
    const value = complete("1.00", "2.00");
    value.actualComplete = false;
    const v = await summary({ costs: { data: plan(value) } });
    const comparison = () =>
      v.host.querySelector('[aria-label="Cost budget comparison"]')
        ?.textContent;
    expect(comparison()).toContain(
      "Full-month budget less entered costs £5.00"
    );
    expect(comparison()).toContain(
      "not remaining spend, a forecast or an under-budget conclusion"
    );
    value.actual.staff = "6.01";
    await v.render({ costs: { data: plan(value) } });
    expect(comparison()).toContain(
      "Entered costs exceed full-month budget by £0.01"
    );
    expect(stat(v.host, "Income less entered costs")).toBe("Unavailable");
    value.budgetComplete = false;
    await v.render({ costs: { data: plan(value) } });
    expect(comparison()).toBeUndefined();
  });
  it("shows the latest saved cost date in London time, independent of finance availability", async () => {
    const value = plan();
    value.updatedAt = "2026-07-01T23:30:00.000Z";
    const v = await summary({
      costs: { data: value },
      finance: { error: true },
    });
    expect(v.host.querySelector("time")?.getAttribute("datetime")).toBe(
      value.updatedAt
    );
    expect(v.host.querySelector("time")?.textContent).toBe("2 Jul 2026, 00:30");
    expect(v.host.textContent).toContain("London time");
    await v.render({ costs: { data: value, refreshing: true } });
    expect(v.host.querySelector("time")).toBeNull();
  });
  it("rejects finance context and calendar mismatches, invalid money and missing income rather than falling back to component sums", async () => {
    const v = await summary({ costs: { data: plan(complete()) } });
    const bad: PortalFinanceView[] = [];
    let value = finance();
    value.year = 2025;
    bad.push(value);
    value = finance();
    value.asOf = "not an instant";
    bad.push(value);
    value = finance();
    value.months[11].from = "2026-12-01T00:00:01.000Z";
    bad.push(value);
    value = finance();
    value.months[11].toExclusive = "2026-12-04T11:59:00.000Z";
    bad.push(value);
    value = finance();
    value.months[11].toExclusive = "2026-12-05T12:00:00.000Z";
    bad.push(value);
    value = finance();
    value.months[11].coverage = "unavailable";
    bad.push(value);
    value = finance();
    value.months[11].coverage = "full_month";
    bad.push(value);
    value = finance();
    value.months[11].incomeAfterVat = null;
    bad.push(value);
    value = finance();
    value.months[11].incomeAfterVat = "1.234";
    bad.push(value);
    value = finance();
    value.months[11].incomeAfterVat = "-0.00";
    bad.push(value);
    value = finance();
    value.months[10].month = 12;
    bad.push(value);
    value = finance();
    value.months.pop();
    bad.push(value);
    for (const data of bad) {
      await v.render({ finance: { data } });
      expect(stat(v.host, "Income less entered costs")).toBe("Unavailable");
      expect(stat(v.host, "Entered costs")).toBe("£5.00");
    }
  });
  it("validates exact completed London calendar months across DST and London month rollover", async () => {
    const v = await summary({
      period: { year: 2026, month: 3, mode: "previous-month" },
      costs: { data: plan(complete(), 3, 3) },
      finance: { data: finance("2026-04-04T12:00:00.000Z") },
    });
    expect(stat(v.host, "Income less entered costs")).toBe("-£0.01");
    const data = finance("2026-04-04T12:00:00.000Z");
    data.months[2].toExclusive = "2026-04-01T00:00:00.000Z";
    await v.render({ finance: { data } });
    expect(stat(v.host, "Income less entered costs")).toBe("Unavailable");
    await v.render({
      period: { year: 2026, month: 4, mode: "month-to-date" },
      costs: { data: plan(complete(), 3, 4) },
      finance: { data: finance("2026-03-31T23:30:00.000Z") },
    });
    expect(stat(v.host, "Income less entered costs")).toBe("-£0.01");
    expect(v.host.textContent).toContain("Income month to date");
  });
});

describe("manual costs editor · explicit save and ownership", () => {
  it("starts with ten accessible blank decimal fields, no reason/defaults and no autosave", async () => {
    const v = await editor();
    expect(v.host.querySelectorAll('input[type="text"]')).toHaveLength(10);
    for (const { label } of HQ_COST_CATEGORIES)
      for (const name of [actualLabel(label), budgetLabel(label)]) {
        expect(field(v.host, name).value).toBe("");
        expect(field(v.host, name).getAttribute("inputmode")).toBe("decimal");
      }
    expect(field(v.host, "Reason for change").value).toBe("");
    expect(button(v.host, "Save costs").disabled).toBe(true);
    expect(v.props.onSave).not.toHaveBeenCalled();
    expect(v.props.onReload).not.toHaveBeenCalled();
    expect(v.host.textContent).toContain(
      "Exclude recoverable VAT consistently"
    );
    await dirty(v.host);
    expect(v.props.onSave).not.toHaveBeenCalled();
  });
  it("requires a real canonical change and a concise reason", async () => {
    const value = emptyHqCostMonth();
    value.actual.staff = "1.20";
    const v = await editor({ plan: plan(value) });
    await dirty(v.host, "1.2");
    expect(button(v.host, "Save costs").disabled).toBe(true);
    await enter(v.host, actualLabel(), "2");
    await enter(v.host, "Reason for change", "");
    expect(button(v.host, "Save costs").disabled).toBe(true);
    for (const reason of [" ", "x".repeat(501), "bad\u0007reason"]) {
      await enter(v.host, "Reason for change", reason);
      expect(button(v.host, "Save costs").disabled).toBe(true);
    }
    await enter(v.host, "Reason for change", "x".repeat(500));
    expect(button(v.host, "Save costs").disabled).toBe(false);
  });
  it("saves canonical 1.2 as 1.20 with blanks as null, a trimmed reason and expected null CAS", async () => {
    const close = vi.fn();
    const v = await editor({ onClose: close });
    await dirty(v.host);
    await enter(v.host, budgetLabel(), "0");
    await enter(v.host, "Reason for change", "  Synthetic owner review  ");
    await click(v.host, "Save costs");
    expect(v.props.onSave).toHaveBeenCalledOnce();
    const input = vi.mocked(v.props.onSave).mock.calls[0][0];
    expect(input).toEqual({
      year: 2026,
      month: 12,
      expectedRevision: null,
      values: {
        actual: {
          staff: "1.20",
          premises: null,
          software: null,
          marketing: null,
          other: null,
        },
        budget: {
          staff: "0.00",
          premises: null,
          software: null,
          marketing: null,
          other: null,
        },
        actualComplete: false,
        budgetComplete: false,
      },
      reason: "Synthetic owner review",
    });
    expect(input).not.toHaveProperty("actorId");
    expect(input).not.toHaveProperty("months");
    expect(field(v.host, actualLabel()).value).toBe("1.20");
    expect(field(v.host, budgetLabel()).value).toBe("0.00");
    expect(field(v.host, "Reason for change").value).toBe("");
    expect(v.host.textContent).toContain("Costs saved as revision 1");
    expect(close).toHaveBeenCalledOnce();
    expect(button(v.host, "Save costs").disabled).toBe(true);
  });
  it("only enables completeness once all five actual or budget fields are filled, including zero", async () => {
    const v = await editor();
    expect(
      (field(v.host, "All known actual costs entered") as HTMLInputElement)
        .disabled
    ).toBe(true);
    for (const { label } of HQ_COST_CATEGORIES)
      await enter(v.host, actualLabel(label), "0");
    expect(
      (field(v.host, "All known actual costs entered") as HTMLInputElement)
        .disabled
    ).toBe(false);
    expect(
      (field(v.host, "Full-month budget entered") as HTMLInputElement).disabled
    ).toBe(true);
    await check(v.host, "All known actual costs entered");
    await enter(v.host, "Reason for change", "Synthetic zeros confirmed");
    await click(v.host, "Save costs");
    const input = vi.mocked(v.props.onSave).mock.calls[0][0];
    expect(input.values.actualComplete).toBe(true);
    expect(input.values.budgetComplete).toBe(false);
    expect(Object.values(input.values.actual)).toEqual(Array(5).fill("0.00"));
  });
  it("explicitly clears saved costs with nulls and unchecked completeness using the saved CAS revision", async () => {
    const source = plan(complete(), 8);
    const v = await editor({ plan: source });
    for (const { label } of HQ_COST_CATEGORIES)
      for (const name of [actualLabel(label), budgetLabel(label)])
        await enter(v.host, name, "");
    expect(
      (field(v.host, "All known actual costs entered") as HTMLInputElement)
        .checked
    ).toBe(false);
    expect(
      (field(v.host, "Full-month budget entered") as HTMLInputElement).checked
    ).toBe(false);
    await enter(
      v.host,
      "Reason for change",
      "Synthetic correction clears entries"
    );
    await click(v.host, "Save costs");
    expect(v.props.onSave).toHaveBeenCalledWith({
      year: 2026,
      month: 12,
      expectedRevision: 8,
      values: emptyHqCostMonth(),
      reason: "Synthetic correction clears entries",
    });
    expect(v.host.textContent).toContain("Costs saved as revision 9");
  });
  it.each([
    "-1",
    "1.234",
    "1e2",
    "1,000",
    "01",
    "+1",
    "9999999999999",
    ".5",
    "NaN",
  ])("rejects invalid or oversized amount %s without save", async value => {
    const v = await editor();
    await dirty(v.host, value);
    expect(button(v.host, "Save costs").disabled).toBe(true);
    await act(async () => {
      v.host
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    expect(v.props.onSave).not.toHaveBeenCalled();
  });
  it("preserves dirty draft and reason on prop refresh, blocks changed revisions, and reloads only after explicit discard", async () => {
    const reloaded = plan(complete("3.00"), 4);
    const reload = vi.fn(async () => reloaded);
    const v = await editor({ plan: plan(), onReload: reload });
    await dirty(v.host);
    await v.render({ plan: plan() });
    expect(field(v.host, actualLabel()).value).toBe("1.2");
    await v.render({ plan: reloaded });
    expect(field(v.host, actualLabel()).value).toBe("1.2");
    expect(field(v.host, "Reason for change").value).toBe(
      "Synthetic owner review"
    );
    expect(button(v.host, "Save costs").disabled).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    expect(v.host.textContent).toContain("Your draft is retained");
    await click(v.host, "Reload saved costs (discard draft)");
    expect(reload).toHaveBeenCalledOnce();
    expect(field(v.host, actualLabel()).value).toBe("3.00");
    expect(field(v.host, "Reason for change").value).toBe("");
    await dirty(v.host, "4");
    expect(button(v.host, "Save costs").disabled).toBe(false);
  });
  it("blocks repeat saves after REVISION_CONFLICT until a successful explicit reload", async () => {
    const source = plan();
    const reloadPlan = plan(complete(), 4);
    const save = vi.fn(
      async (_input: HqCostClientSave): Promise<HqCostPlan> => {
        throw { code: "REVISION_CONFLICT", message: "SECRET SQL" };
      }
    );
    const v = await editor({
      plan: source,
      onSave: save,
      onReload: vi.fn(async () => reloadPlan),
    });
    await dirty(v.host);
    await click(v.host, "Save costs");
    expect(v.host.textContent).toContain("Your draft has not overwritten");
    expect(v.host.textContent).not.toContain("SECRET");
    await enter(v.host, actualLabel(), "2");
    expect(button(v.host, "Save costs").disabled).toBe(true);
    await act(async () => {
      v.host
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    expect(save).toHaveBeenCalledOnce();
    await click(v.host, "Reload saved costs (discard draft)");
    await dirty(v.host, "6");
    expect(button(v.host, "Save costs").disabled).toBe(false);
  });
  it("shows safe generic save and reload errors without erasing drafts or leaking messages", async () => {
    const save = vi.fn(async (): Promise<HqCostPlan> => {
      throw {
        code: "SAVE_UNAVAILABLE",
        message: "SECRET credentials mysql://localhost",
      };
    });
    const reload = vi.fn(async (): Promise<HqCostPlan> => {
      throw new Error("SECRET database");
    });
    const v = await editor({ onSave: save, onReload: reload });
    await dirty(v.host);
    await click(v.host, "Save costs");
    expect(v.host.textContent).toContain("Costs could not be saved");
    expect(v.host.textContent).not.toContain("SECRET");
    expect(field(v.host, actualLabel()).value).toBe("1.2");
    expect(button(v.host, "Save costs").disabled).toBe(false);
    await click(v.host, "Reload saved costs (discard draft)");
    expect(v.host.textContent).toContain("Saved costs could not be reloaded");
    expect(v.host.textContent).not.toContain("SECRET");
    expect(field(v.host, actualLabel()).value).toBe("1.2");
  });
  it("uses a synchronous reentrant lock and disables fields while a save is pending", async () => {
    const d = deferred<HqCostPlan>();
    const save = vi.fn((_input: HqCostClientSave) => d.promise);
    const v = await editor({ onSave: save });
    await dirty(v.host);
    await act(async () => {
      const form = v.host.querySelector("form")!;
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(save).toHaveBeenCalledOnce();
    expect(v.host.querySelector("fieldset")!.disabled).toBe(true);
    expect(button(v.host, "Reload saved costs (discard draft)").disabled).toBe(
      true
    );
    await act(async () => {
      d.resolve(saved(save.mock.calls[0][0], v.props.plan));
    });
    expect(v.host.textContent).toContain("Costs saved as revision 1");
  });
  it("allows a second explicit save with the new CAS revision before the parent refreshes its plan prop", async () => {
    const v = await editor();
    await dirty(v.host);
    await click(v.host, "Save costs");
    await dirty(v.host, "2.3");
    await click(v.host, "Save costs");
    expect(v.props.onSave).toHaveBeenCalledTimes(2);
    expect(vi.mocked(v.props.onSave).mock.calls[1][0].expectedRevision).toBe(1);
    expect(field(v.host, actualLabel()).value).toBe("2.30");
    expect(v.host.textContent).toContain("Costs saved as revision 2");
  });
  it("locks duplicate reload attempts and blocks saves until reload completes", async () => {
    const d = deferred<HqCostPlan>();
    const reload = vi.fn(() => d.promise);
    const v = await editor({ onReload: reload });
    await dirty(v.host);
    await act(async () => {
      const reloadButton = button(v.host, "Reload saved costs (discard draft)");
      reloadButton.click();
      reloadButton.click();
      v.host
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    expect(reload).toHaveBeenCalledOnce();
    expect(v.props.onSave).not.toHaveBeenCalled();
    await act(async () => d.resolve(plan(complete(), 4)));
    expect(field(v.host, actualLabel()).value).toBe("1.00");
  });
  it("blocks saving while parent saving is true", async () => {
    const v = await editor();
    await dirty(v.host);
    await v.render({ saving: true });
    expect(v.host.querySelector("fieldset")!.disabled).toBe(true);
    await act(async () => {
      v.host
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    expect(v.props.onSave).not.toHaveBeenCalled();
  });
  it.each(["year", "revision", "month", "noncanonical", "malformed"])(
    "does not accept an unverifiable %s save response or close the draft",
    async kind => {
      const close = vi.fn();
      const save = vi.fn(async (input: HqCostClientSave) => {
        const response = saved(input);
        if (kind === "year") response.year = 2025;
        if (kind === "revision") response.revision = 50;
        if (kind === "month") {
          response.months[10] = response.months[11];
          response.months[11] = emptyHqCostMonth();
        }
        if (kind === "noncanonical") response.months[11].actual.staff = "1.2";
        if (kind === "malformed") response.months = [];
        return response;
      });
      const v = await editor({ onSave: save, onClose: close });
      await dirty(v.host);
      await click(v.host, "Save costs");
      expect(v.host.textContent).toContain("could not be verified");
      expect(close).not.toHaveBeenCalled();
      expect(field(v.host, actualLabel()).value).toBe("1.2");
      expect(button(v.host, "Save costs").disabled).toBe(true);
    }
  );
  it("rejects a wrong-year reload and retains the dirty draft", async () => {
    const v = await editor({
      onReload: vi.fn(async () => plan(complete(), 4, 12, 2025)),
    });
    await dirty(v.host);
    await click(v.host, "Reload saved costs (discard draft)");
    expect(v.host.textContent).toContain("could not be reloaded");
    expect(field(v.host, actualLabel()).value).toBe("1.2");
  });
  it.each(["actor", "month", "year", "unmount"])(
    "ignores late save success and error after %s changes",
    async context => {
      for (const reject of [false, true]) {
        const d = deferred<HqCostPlan>();
        const close = vi.fn();
        const save = vi.fn((_input: HqCostClientSave) => d.promise);
        const v = await editor({ onSave: save, onClose: close });
        await dirty(v.host);
        await click(v.host, "Save costs");
        if (context === "actor") await v.render({ actorId: 48 });
        if (context === "month") await v.render({ month: 11 });
        if (context === "year")
          await v.render({ plan: plan(emptyHqCostMonth(), null, 12, 2027) });
        if (context === "unmount") await v.unmount();
        await act(async () => {
          if (reject)
            d.reject({
              code: "REVISION_CONFLICT",
              message: "SECRET late response",
            });
          else d.resolve(saved(save.mock.calls[0][0], v.props.plan));
        });
        expect(v.host.textContent).not.toContain("Costs saved");
        expect(v.host.textContent).not.toContain("has not overwritten");
        expect(v.host.textContent).not.toContain("SECRET");
        expect(close).not.toHaveBeenCalled();
      }
    }
  );
  it.each(["actor", "month", "year", "unmount"])(
    "ignores late reload success and error after %s changes",
    async context => {
      for (const reject of [false, true]) {
        const d = deferred<HqCostPlan>();
        const v = await editor({ onReload: vi.fn(() => d.promise) });
        await dirty(v.host);
        await click(v.host, "Reload saved costs (discard draft)");
        if (context === "actor") await v.render({ actorId: 48 });
        if (context === "month") await v.render({ month: 11 });
        if (context === "year")
          await v.render({ plan: plan(emptyHqCostMonth(), null, 12, 2027) });
        if (context === "unmount") await v.unmount();
        await act(async () => {
          if (reject) d.reject(new Error("SECRET late reload"));
          else d.resolve(plan(complete(), 4));
        });
        expect(v.host.textContent).not.toContain("Latest saved costs loaded");
        expect(v.host.textContent).not.toContain("could not be reloaded");
        expect(v.host.textContent).not.toContain("SECRET");
        if (context !== "unmount")
          expect(field(v.host, actualLabel()).value).toBe("1.2");
      }
    }
  );
  it("refuses save in a changed ownership context before any request", async () => {
    const v = await editor();
    await dirty(v.host);
    await v.render({ actorId: 48 });
    await act(async () => {
      v.host
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
    });
    expect(v.props.onSave).not.toHaveBeenCalled();
    expect(v.host.textContent).toContain("editor context changed");
  });
});

describe("UI shared schema contract", () => {
  it("canonicalizes one/two decimal input without rounding and enforces completeness", () => {
    const values = emptyHqCostMonth();
    values.actual.staff = "1.2";
    values.budget.staff = "0";
    const canonical = hqCostMonthSchema.parse(values);
    expect(canonical.actual.staff).toBe("1.20");
    expect(canonical.budget.staff).toBe("0.00");
    expect(
      hqCostMonthSchema.safeParse({ ...values, actualComplete: true }).success
    ).toBe(false);
    expect(
      hqCostClientSaveSchema.safeParse({
        year: 2026,
        month: 12,
        expectedRevision: null,
        values,
        reason: "Synthetic review",
        actorId: 47,
      }).success
    ).toBe(false);
  });
});
