// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHqPortalFinanceResult } from "@shared/management-hq-portal-finance";
import { financeView } from "./adapters";
import { FinanceOverview } from "./FinanceOverview";
import FinancialsIncomeCard from "@/pages/admin/FinancialsIncomeCard";
import type { FinancialsIncome } from "@shared/financials-income";

(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("recharts", async original => ({
  ...(await original<any>()),
  ResponsiveContainer: ({ children }: any) =>
    React.createElement(
      "div",
      null,
      React.cloneElement(children, { width: 700, height: 300 })
    ),
}));
const views: Array<{ root: ReturnType<typeof createRoot>; host: HTMLElement }> =
  [];
afterEach(() => {
  for (const { root, host } of views.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
  vi.restoreAllMocks();
});
function source() {
  const raw = createHqPortalFinanceResult(
    { year: 2026 },
    new Date("2026-12-04T18:25:00Z")
  );
  raw.gcSource = "portal_recorded_payments";
  raw.gcCoverage = "recorded_history_unverified";
  Object.assign(raw.months[10], {
    status: "available",
    reason: null,
    gcStatus: "available",
    gcReason: null,
    gcGrossMinor: 12005,
    gcVatMinor: 2001,
    gcExVatMinor: 10004,
    paymentCount: 1,
    excludedNonGbpPaymentCount: 1,
    commissionStatus: "available",
    commissionReason: null,
    commissionMinor: 2160734,
  });
  Object.assign(raw.months[9], {
    status: "available",
    reason: null,
    gcStatus: "available",
    gcReason: null,
    gcGrossMinor: 6001,
    gcVatMinor: 1000,
    gcExVatMinor: 5001,
    paymentCount: 1,
    excludedNonGbpPaymentCount: 0,
    commissionStatus: "available",
    commissionReason: null,
    commissionMinor: 10001,
  });
  return raw;
}
function mount(element: React.ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  views.push({ root, host });
  act(() => root.render(element));
  return host;
}
function render(raw = source(), month = 11) {
  return mount(
    React.createElement(FinanceOverview, {
      period: { year: 2026, month, mode: "previous-month" },
      finance: { data: financeView(raw, 2026, month) },
      manual: {},
      targets: {},
    })
  );
}
function card(host: HTMLElement, title: string) {
  const heading = [...host.querySelectorAll("h2")].find(
    node => node.textContent === title
  );
  expect(heading).toBeDefined();
  return heading!.closest("article")!;
}
function table(host: HTMLElement) {
  act(() =>
    [...host.querySelectorAll("button")]
      .find(node => node.textContent?.includes("View data table"))!
      .click()
  );
}
function row(host: HTMLElement, month: string) {
  return [...host.querySelectorAll("tbody tr")].find(
    node => node.querySelector("th")?.textContent === month
  )!;
}

describe("HQ shared recorded GBP finance", () => {
  it("shows exact November retained GBP and payment pennies in both cards and the data table", () => {
    const host = render();
    expect(card(host, "Remittance retained amount").textContent).toContain(
      "£21,607.34"
    );
    expect(card(host, "GoCardless recorded payouts").textContent).toContain(
      "£120.05"
    );
    table(host);
    expect(row(host, "November").textContent).toContain("£120.05£21,607.34");
    expect(row(host, "October").textContent).toContain("£60.01£100.01");
  });
  it("labels the local shared source and warns that calendar windows are not complete provider-history certification", () => {
    const host = render();
    expect(host.textContent).toContain("Portal · saved payment records");
    expect(host.textContent).toContain(
      "Saved GBP history may be incomplete · shared with Super Admin."
    );
    expect(host.textContent).toContain(
      "Portal · shared recorded GBP financials"
    );
    expect(host.textContent).not.toContain("GoCardless · paid-out events");
  });
  it.each([1, 2])(
    "explains %i excluded foreign payments while keeping valid GBP visible",
    excluded => {
      const raw = source();
      raw.months[10].excludedNonGbpPaymentCount = excluded;
      const text = card(render(raw), "GoCardless recorded payouts").textContent;
      expect(text).toContain("£120.05");
      expect(text).toContain(
        `${excluded} non-GBP payment${excluded === 1 ? "" : "s"} excluded`
      );
    }
  );
  it.each([-1, 0, 0.5, NaN])(
    "does not invent an exclusion note from an invalid or zero count %s",
    excluded => {
      const raw = source();
      raw.months[10].excludedNonGbpPaymentCount = excluded;
      expect(
        card(render(raw), "GoCardless recorded payouts").textContent
      ).not.toContain("payment excluded");
    }
  );
  it("ignores a stale raw-CSV currency breakdown on the new recorded path instead of displaying euros", () => {
    const raw = source();
    raw.months[10].commissionByCurrency = [{ currency: "EUR", minor: 4732 }];
    const view = financeView(raw, 2026, 11)!;
    expect(view.months[10].remittanceByCurrency).toBeUndefined();
    const host = render(raw);
    table(host);
    expect(host.textContent).not.toContain("EUR");
    expect(row(host, "November").textContent).toContain("£21,607.34");
  });
  it("does not resurrect a withheld commission amount from stale currency evidence", () => {
    const raw = source();
    Object.assign(raw.months[10], {
      status: "unavailable",
      commissionStatus: "unavailable",
      commissionReason: "invalid_commission",
      commissionByCurrency: [{ currency: "EUR", minor: 4732 }],
    });
    const host = render(raw);
    expect(card(host, "Remittance retained amount").textContent).toContain(
      "Unavailable"
    );
    expect(card(host, "GoCardless recorded payouts").textContent).toContain(
      "£120.05"
    );
    expect(host.textContent).not.toContain("EUR");
  });
  it("explains missing recorded payments rather than showing a zero or withholding independent remittance", () => {
    const raw = source();
    Object.assign(raw.months[10], {
      status: "unavailable",
      gcStatus: "unavailable",
      gcReason: "no_recorded_payments",
      gcGrossMinor: null,
    });
    const host = render(raw),
      gc = card(host, "GoCardless recorded payouts").textContent;
    expect(gc).toContain("Unavailable");
    expect(gc).toContain("No saved paid-out payments for this period");
    expect(gc).not.toContain("£0.00");
    expect(card(host, "Remittance retained amount").textContent).toContain(
      "£21,607.34"
    );
  });
  it("selects another month from the same annual values without carrying November’s amount or exclusion note", () => {
    const host = render(source(), 10);
    expect(card(host, "GoCardless recorded payouts").textContent).toContain(
      "£60.01"
    );
    expect(card(host, "GoCardless recorded payouts").textContent).not.toContain(
      "excluded"
    );
    expect(card(host, "Remittance retained amount").textContent).toContain(
      "£100.01"
    );
    expect(card(host, "Remittance retained amount").textContent).not.toContain(
      "£21,607.34"
    );
  });
});

describe("Super Admin income coverage note", () => {
  const income: FinancialsIncome = {
    available: true,
    reason: null,
    gcGrossMinor: 12005,
    gcVatMinor: 2001,
    gcExVatMinor: 10004,
    commissionMinor: 2160734,
    grossIncomeMinor: 2172739,
    incomeAfterVatMinor: 2170738,
    paymentCount: 1,
    coverage: "portal_recorded_history_unverified",
    excludedNonGbpPaymentCount: 2,
  };
  it("retains exact shared amounts and explicitly labels excluded payments and unverified coverage", () => {
    const host = mount(
      React.createElement(FinancialsIncomeCard, {
        income,
        periodLabel: "This Month",
      })
    );
    expect(host.textContent).toContain("£21,707.38");
    expect(host.textContent).toContain("£21,607.34");
    expect(host.textContent).toContain(
      "Saved Portal GBP history may be incomplete."
    );
    expect(host.textContent).toContain(
      "2 non-GBP payments excluded; no conversion applied."
    );
  });
  it("never shows stale partial amounts when the combined income is unavailable", () => {
    const host = mount(
      React.createElement(FinancialsIncomeCard, {
        income: { ...income, available: false, reason: "unavailable" },
        periodLabel: "This Month",
      })
    );
    expect(host.textContent).toContain("Income after VAT unavailable");
    expect(host.textContent).not.toContain("£");
    expect(host.querySelector("dl")).toBeNull();
  });
});
