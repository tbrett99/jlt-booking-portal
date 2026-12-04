// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHqPortalFinanceResult } from "@shared/management-hq-portal-finance";
import { financeView } from "./adapters";
import { FinanceOverview } from "./FinanceOverview";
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
  for (const view of views.splice(0)) {
    act(() => view.root.unmount());
    view.host.remove();
  }
  vi.restoreAllMocks();
});
function source() {
  const result = createHqPortalFinanceResult(
    { year: 2026 },
    new Date("2026-12-04T18:25:00Z")
  );
  result.gcSource = "gocardless_paid_out_events";
  Object.assign(result.months[10], {
    gcStatus: "available",
    gcReason: null,
    gcGrossMinor: 12000,
    commissionStatus: "unavailable",
    commissionReason: "non_gbp_income",
    commissionMinor: null,
    commissionByCurrency: [
      { currency: "GBP", minor: 123456 },
      { currency: "EUR", minor: 9876 },
    ],
  });
  return result;
}
function render(raw = source(), loading = false) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  views.push({ root, host });
  act(() =>
    root.render(
      React.createElement(FinanceOverview, {
        period: { year: 2026, month: 11, mode: "previous-month" },
        finance: {
          data: loading ? undefined : financeView(raw, 2026, 11),
          loading,
        },
        manual: {},
        targets: {},
      })
    )
  );
  return host;
}
function card(host: HTMLElement, title: string) {
  const heading = [...host.querySelectorAll("h2")].find(
    node => node.textContent === title
  );
  expect(heading).toBeDefined();
  return heading!.closest("article")!;
}
describe("HQ native-currency remittances", () => {
  it.each([
    [],
    undefined,
    Array.from({ length: 9 }, (_, i) => ({
      currency: `AA${String.fromCharCode(65 + i)}`,
      minor: 100,
    })),
  ])("withholds absent or oversized currency sets %j", values => {
    const raw = source();
    raw.months[10].commissionByCurrency = values;
    expect(
      financeView(raw, 2026, 11)?.months[10].remittanceByCurrency
    ).toBeUndefined();
  });
  it("retains a GBP chart line for a different valid month without plotting the foreign period as pounds", () => {
    const raw = source();
    Object.assign(raw.months[9], {
      commissionStatus: "available",
      commissionReason: null,
      commissionMinor: 20000,
    });
    const view = financeView(raw, 2026, 11)!;
    expect(view.months[9].remittance).toBe("200.00");
    expect(view.months[10].remittance).toBeNull();
    const host = render(raw);
    expect(
      host.querySelector(".recharts-line-curve")?.getAttribute("d")
    ).toBeTruthy();
    expect(card(host, "Remittance retained amount").textContent).toContain(
      "EUR 98.76"
    );
  });
  it("shows complete GBP and EUR subtotals without inventing one pound total", () => {
    const host = render();
    const text = card(host, "Remittance retained amount").textContent;
    expect(text).toContain("GBP 1,234.56");
    expect(text).toContain("EUR 98.76");
    expect(text).toContain("not converted or combined");
    expect(text).not.toContain("£1,333.32");
    expect(card(host, "GoCardless recorded payouts").textContent).toContain(
      "£120.00"
    );
  });
  it("keeps foreign subtotals out of the GBP chart and includes them in the exact table", () => {
    const host = render();
    expect(
      host.querySelector(".recharts-line-curve")?.getAttribute("d") ?? ""
    ).toBe("");
    act(() =>
      [...host.querySelectorAll("button")]
        .find(node => node.textContent?.includes("View data table"))!
        .click()
    );
    const november = [...host.querySelectorAll("tbody tr")].find(
      row => row.querySelector("th")?.textContent === "November"
    )!;
    expect(november.textContent).toContain("GBP 1,234.56 · EUR 98.76");
  });
  it("retains negative native adjustments and explicit zero amounts exactly", () => {
    const raw = source();
    raw.months[10].commissionByCurrency = [
      { currency: "GBP", minor: -101 },
      { currency: "USD", minor: 0 },
    ];
    const text = card(render(raw), "Remittance retained amount").textContent;
    expect(text).toContain("GBP -1.01");
    expect(text).toContain("USD 0.00");
  });
  it.each([
    [{ currency: "EUR", minor: null }],
    [{ currency: "eur", minor: 1200 }],
    [{ currency: "EUR", minor: 1.25 }],
    [{ currency: "EUR", minor: Number.MAX_SAFE_INTEGER + 1 }],
    [
      { currency: "EUR", minor: 1 },
      { currency: "EUR", minor: 2 },
    ],
    [null],
  ])(
    "withholds a malformed breakdown rather than guessing amounts %j",
    values => {
      const raw = source();
      raw.months[10].commissionByCurrency = values as any;
      expect(
        financeView(raw, 2026, 11)?.months[10].remittanceByCurrency
      ).toBeUndefined();
      expect(
        card(render(raw), "Remittance retained amount").textContent
      ).toContain("Unavailable");
    }
  );
  it("never exposes a breakdown after an invalid-commission result", () => {
    const raw = source();
    raw.months[10].commissionReason = "invalid_commission";
    expect(
      financeView(raw, 2026, 11)?.months[10].remittanceByCurrency
    ).toBeUndefined();
    expect(
      card(render(raw), "Remittance retained amount").textContent
    ).toContain("records need review");
  });
  it("explains a provider timeout while preserving the recorded remittance amounts", () => {
    const raw = source();
    Object.assign(raw.months[10], {
      gcStatus: "unavailable",
      gcReason: "provider_timeout",
      gcGrossMinor: null,
    });
    const host = render(raw);
    expect(card(host, "GoCardless recorded payouts").textContent).toContain(
      "GoCardless read timed out"
    );
    expect(card(host, "Remittance retained amount").textContent).toContain(
      "EUR 98.76"
    );
  });
  it("says Loading instead of declaring in-flight figures unavailable", () => {
    const host = render(source(), true);
    expect(card(host, "GoCardless recorded payouts").textContent).toContain(
      "Loading…"
    );
    expect(card(host, "Remittance retained amount").textContent).toContain(
      "Loading…"
    );
  });
  it("does not invent a matched-period mixed-currency comparison", () => {
    const raw = source();
    const view = financeView(raw, 2026, 11)!;
    expect(view.months[10].remittance).toBeNull();
    expect(view.comparison).toBeUndefined();
    expect(
      card(render(raw), "Remittance retained amount").textContent
    ).toContain("comparison unavailable");
  });
});
