// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readHqPortalFinance } from "../../../../../server/management-hq-portal-finance";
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
      React.cloneElement(children, { width: 700, height: 180 })
    ),
}));
const mounted: Array<{
  root: ReturnType<typeof createRoot>;
  host: HTMLElement;
}> = [];
beforeEach(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    expect(process.env[key]).toBeUndefined();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network forbidden");
    })
  );
});
afterEach(() => {
  for (const { root, host } of mounted.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
// Synthetic duplicates reproduce the reported response's shape, not its balances.
async function source(crossMonth = false, moneyConflict = false) {
  const payment = (paymentId: string, amount: number, occurredAt: string) => ({
    paymentId,
    amount,
    currency: "GBP",
    occurredAt,
  });
  const readers = {
    payments: vi.fn(async () => [
      payment("TEST-APR", 6001, "2026-04-05T12:00:00.000Z"),
      payment(
        "TEST-APR",
        moneyConflict ? 6002 : 6001,
        crossMonth ? "2026-05-06T12:00:00.000Z" : "2026-04-06T12:00:00.000Z"
      ),
      payment("TEST-OCT", 6001, "2026-10-05T12:00:00.000Z"),
      payment("TEST-OCT", 6001, "2026-10-06T12:00:00.000Z"),
      payment("TEST-NOV", 12005, "2026-11-05T12:00:00.000Z"),
    ]),
    commissions: vi.fn(async () => [
      { jlt20: "100.01", createdAt: "2026-11-06T12:00:00.000Z" },
    ]),
  };
  const db = {
    select: vi.fn(() => {
      throw new Error("Database forbidden");
    }),
  };
  const raw = await readHqPortalFinance(
    { year: 2026 },
    {
      db,
      guard: async () => {},
      readers,
      now: () => new Date("2026-12-04T20:00:00.000Z"),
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
  mounted.push({ root, host });
  act(() =>
    root.render(
      React.createElement(FinanceOverview, {
        period: { year: 2026, month, mode: "previous-month" },
        finance: { data: financeView(raw, 2026, month) },
        manual: {},
        targets: {},
      })
    )
  );
  return host.querySelector<HTMLElement>(
    'section[aria-label="Recorded JLT income"]'
  )!;
}
function stat(host: HTMLElement, label: string) {
  const term = [...host.querySelectorAll("dt")].find(
    node => node.textContent === label
  );
  expect(term).toBeDefined();
  return term!.nextElementSibling!.textContent;
}
function table(host: HTMLElement) {
  act(() =>
    [...host.querySelectorAll("button")]
      .find(node => node.textContent === "View income data")!
      .click()
  );
}
function cells(host: HTMLElement, label: string) {
  const row = [...host.querySelectorAll("tbody tr")].find(
    node => node.querySelector("th")?.textContent === label
  )!;
  return [...row.querySelectorAll("td")].map(node => node.textContent);
}

describe("recorded payment period-membership UI integration", () => {
  it("recovers exact direct YTD and monthly duplicates without hiding the selected-month components", async () => {
    const raw = await source();
    expect(raw.months[10].yearToDate).toMatchObject({
      gcGrossMinor: 24007,
      gcVatMinor: 4001,
      gcExVatMinor: 20006,
      paymentCount: 3,
      incomeAfterVatMinor: 30007,
    });
    const panel = mount(raw);
    expect(stat(panel, "November · GoCardless ex VAT")).toBe("£100.04");
    expect(stat(panel, "November · retained commission")).toBe("£100.01");
    expect(stat(panel, "Year to date · through November")).toBe("£300.07");
    expect(stat(panel, "GoCardless income · ex VAT")).toBe("£200.06");
    expect(panel.querySelector(".recharts-line-curve")).not.toBeNull();
    expect(panel.textContent).toContain(
      "Older payment dates may be import or delivery dates, not verified payout dates."
    );
  });
  it("keeps both ambiguous months unavailable but shows the exact wider YTD, never allocating a date or filling monthly gaps", async () => {
    const raw = await source(true);
    expect(raw.months[3].gcReason).toBe("conflicting_payment_dates");
    expect(raw.months[4].gcReason).toBe("conflicting_payment_dates");
    const panel = mount(raw);
    table(panel);
    expect(cells(panel, "April")[2]).toBe("Unavailable");
    expect(cells(panel, "May")[2]).toBe("Unavailable");
    expect(cells(panel, "November")[3]).toBe("£300.07");
    expect(financeView(raw, 2026, 4)!.months[3].goCardlessNote).toContain(
      "Duplicate saved payment dates cross this period’s boundary"
    );
    const april = mount(raw, 4);
    expect(april.textContent).toContain(
      "Year-to-date GoCardless: Duplicate saved payment dates cross this period’s boundary · total withheld"
    );
  });
  it("does not let date membership mask contradictory amounts and keeps valid retained shares independently visible", async () => {
    const panel = mount(await source(false, true));
    expect(stat(panel, "Year to date · through November")).toBe("Unavailable");
    expect(stat(panel, "JLT retained commission")).toBe("£100.01");
    expect(stat(panel, "November · GoCardless ex VAT")).toBe("£100.04");
    expect(stat(panel, "November · retained commission")).toBe("£100.01");
    act(() =>
      [...panel.querySelectorAll("button")]
        .find(node => node.textContent === "Running total")!
        .click()
    );
    expect(panel.textContent).toContain(
      "No year-to-date total available. Monthly amounts may still be shown."
    );
  });
});
