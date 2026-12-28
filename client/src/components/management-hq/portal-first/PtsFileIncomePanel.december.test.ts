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
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import {
  PtsFileIncomePanel,
  type PtsFileIncomePanelProps,
} from "./PtsFileIncomePanel";
import type { PtsFileIncomeReport } from "@shared/pts-file-income";

(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const views: Array<{ root: ReturnType<typeof createRoot>; host: HTMLElement }> =
  [];
const network = vi.fn(() => {
  throw new Error("Network forbidden in synthetic December PTS tests");
});
beforeAll(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "STRIPE_SECRET_KEY",
    "JWT_SECRET",
  ])
    expect(process.env[key], `${key} must be absent`).toBeUndefined();
});
beforeEach(() => {
  network.mockClear();
  vi.stubGlobal("fetch", network);
  vi.stubGlobal("XMLHttpRequest", network);
  vi.stubGlobal("WebSocket", network);
});
afterEach(() => {
  for (const { root, host } of views.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const amounts = (count: number | null) => ({
  eligibleFileCount: count,
  grossMinor: count === null ? null : count * 500,
  netMinor: count === null ? null : count * 417,
});
// Deliberately manual DTO: independent of the shared report builder and core-agent timing.
function syntheticReport(
  year = 2026,
  asOf = "2027-01-15T12:00:00.000Z",
  counts: Array<number | null> = Array.from({ length: 12 }, (_, index) =>
    index === 11 ? 3 : 0
  )
) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "numeric",
  }).formatToParts(new Date(asOf));
  const currentYear = Number(parts.find(part => part.type === "year")!.value);
  const currentMonth = Number(parts.find(part => part.type === "month")!.value);
  let total: number | null = 0;
  return {
    year,
    asOf,
    effectiveFrom: "2026-12-01" as const,
    source: "portal_confirmed_pts_claims" as const,
    grossRateMinor: 500 as const,
    netRateMinor: 417 as const,
    months: Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      const firstInvoice = year === 2026 && month === 12;
      const base = {
        month,
        invoiceYear: firstInvoice ? 2026 : year + (month === 12 ? 1 : 0),
        invoiceMonth: firstInvoice ? 12 : month === 12 ? 1 : month + 1,
      };
      if (year < 2026 || (year === 2026 && month < 12))
        return {
          ...base,
          status: "before_start" as const,
          ...amounts(0),
          yearToDate: amounts(0),
        };
      if (year > currentYear || (year === currentYear && month > currentMonth))
        return {
          ...base,
          status: "not_started" as const,
          ...amounts(null),
          yearToDate: amounts(null),
        };
      const count = counts[index] === undefined ? 0 : counts[index];
      total = total === null || count === null ? null : total + count;
      return {
        ...base,
        status:
          count === null ? ("unavailable" as const) : ("available" as const),
        ...amounts(count),
        yearToDate: amounts(total),
      };
    }),
  };
}
function mount(
  patch: Partial<PtsFileIncomePanelProps> = {},
  report = syntheticReport()
) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  views.push({ root, host });
  let props: PtsFileIncomePanelProps = {
    year: 2026,
    month: 12,
    data: { actorId: 17, report: report as unknown as PtsFileIncomeReport },
    ...patch,
  };
  function render(next: Partial<PtsFileIncomePanelProps> = {}) {
    props = { ...props, ...next };
    act(() => root.render(React.createElement(PtsFileIncomePanel, props)));
  }
  render();
  return {
    panel: () =>
      host.querySelector<HTMLElement>('section[aria-label="PTS file income"]')!,
    render,
  };
}
function stat(scope: HTMLElement, label: string) {
  const term = Array.from(scope.querySelectorAll("dt")).find(
    node => node.textContent === label
  );
  expect(term, `Missing stat ${label}`).toBeDefined();
  return term!.nextElementSibling!.textContent;
}
function noFinancialTotals(scope: HTMLElement) {
  expect(scope.querySelector("dl")).toBeNull();
  expect(scope.textContent).not.toMatch(
    /£0\.00|£12\.51|£15\.00|JLT income including PTS/
  );
}
function invalidReport(
  report: unknown,
  patch: Partial<PtsFileIncomePanelProps> = {}
) {
  const view = mount({ data: { actorId: 17, report } as any, ...patch });
  expect(view.panel().textContent).toContain(
    "PTS file income is unavailable. No file counts or amounts have been assumed."
  );
  noFinancialTotals(view.panel());
}
function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const nested of Object.values(value)) freeze(nested);
  }
  return value;
}

describe("December 2026 PTS income correction — actual read-only DOM", () => {
  it("earns three December files with £15 gross, £12.51 net/YTD and the first invoice at end December", () => {
    const report = freeze(syntheticReport());
    const before = JSON.stringify(report);
    const { panel, render } = mount({}, report);
    expect(stat(panel(), "Files marked claimed in PTS")).toBe("3");
    expect(stat(panel(), "December net income")).toBe("£12.51");
    expect(stat(panel(), "Year-to-date net income · through December")).toBe(
      "£12.51"
    );
    expect(stat(panel(), "To invoice · December 2026 (gross)")).toBe("£15.00");
    expect(panel().textContent).toContain(
      "First invoice: end of December 2026"
    );
    expect(panel().textContent).toContain(
      "£5 gross / £4.17 net per eligible file · Scheme starts 1 December 2026"
    );
    expect(panel().textContent).not.toContain("To invoice · January 2027");
    expect(panel().textContent).not.toContain("month-to-date, as of");
    expect(panel().textContent).toContain("not received cash");
    expect(panel().textContent).toContain("later earning months");
    expect(panel().textContent).toContain("following-calendar-month");
    expect(panel().textContent).toContain(
      "not evidence of an invoice issued or payment received"
    );
    expect(
      panel().querySelector("input, textarea, select, form, button, a")
    ).toBeNull();
    render({ compact: true });
    expect(panel().className).toContain("p-4");
    expect(stat(panel(), "December net income")).toBe("£12.51");
    expect(JSON.stringify(report)).toBe(before);
  });
  it.each(Array.from({ length: 11 }, (_, index) => index + 1))(
    "keeps 2026 month %i before start without fictional monetary amounts",
    month => {
      const { panel } = mount({
        month,
        recordedIncomeMinor: 1000,
        recordedYearToDateMinor: 2000,
      });
      expect(panel().textContent).toContain(
        `The scheme starts 1 December 2026. PTS file income does not apply to ${MONTHS[month - 1]} 2026.`
      );
      noFinancialTotals(panel());
    }
  );
  it("keeps years earlier than 2026 before start, including December 2025", () => {
    const { panel } = mount({ year: 2025 }, syntheticReport(2025));
    expect(panel().textContent).toContain("does not apply to December 2025");
    noFinancialTotals(panel());
  });
  it("keeps December 2026 future before its start instead of claiming income or zero", () => {
    const { panel } = mount(
      {},
      syntheticReport(2026, "2026-11-30T23:59:59.999Z")
    );
    expect(panel().textContent).toContain("December 2026 has not started");
    noFinancialTotals(panel());
  });
  it("labels December as current month-to-date using the actual report asOf cutoff", () => {
    const { panel } = mount(
      {},
      syntheticReport(2026, "2026-12-28T11:00:00.000Z")
    );
    expect(stat(panel(), "December net income")).toBe("£12.51");
    expect(panel().textContent).toContain(
      "Current-month file count and income are month-to-date, as of 28 December 2026; not a completed-month total."
    );
    expect(panel().textContent).toContain("December 2026 · month-to-date");
    expect(panel().textContent).toContain(
      "First invoice: end of December 2026"
    );
  });
  it("keeps unavailable December counts and income unknown, never zero or combined", () => {
    const counts = Array.from({ length: 12 }, (_, index) =>
      index === 11 ? null : 0
    );
    const { panel } = mount(
      { recordedIncomeMinor: 1000, recordedYearToDateMinor: 2000 },
      syntheticReport(2026, "2026-12-28T11:00:00.000Z", counts)
    );
    expect(stat(panel(), "Files marked claimed in PTS")).toBe("Unavailable");
    expect(stat(panel(), "December net income")).toBe("Unavailable");
    expect(stat(panel(), "To invoice · December 2026 (gross)")).toBe(
      "Unavailable"
    );
    expect(stat(panel(), "Year-to-date net income · through December")).toBe(
      "Unavailable"
    );
    expect(panel().textContent).toContain(
      "Unavailable counts are unknown, not zero"
    );
    expect(panel().textContent).toContain("Incomplete PTS claim evidence");
    expect(panel().textContent).not.toMatch(
      /£0\.00|JLT income including PTS|Year-to-date including PTS/
    );
  });
  it("rejects the previously valid superseded January-2027 effective DTO", () => {
    const old = syntheticReport();
    invalidReport({
      ...old,
      effectiveFrom: "2027-01-01",
      months: old.months.map(row => ({
        ...row,
        status: "before_start",
        ...amounts(0),
        yearToDate: amounts(0),
        invoiceYear: 2026 + (row.month === 12 ? 1 : 0),
        invoiceMonth: row.month === 12 ? 1 : row.month + 1,
      })),
    });
  });
  it("strictly rejects a fake January 2027 invoice for December 2026 income", () => {
    const report = syntheticReport();
    report.months[11] = {
      ...report.months[11],
      invoiceYear: 2027,
      invoiceMonth: 1,
    };
    invalidReport(report);
  });
  it("rejects falsely classifying eligible December as before_start", () => {
    const report = syntheticReport();
    report.months[11] = {
      ...report.months[11],
      status: "before_start",
      ...amounts(0),
      yearToDate: amounts(0),
    };
    invalidReport(report);
  });
  it("retains strict exact rate, count, status, YTD and DTO ownership validation", () => {
    const valid = syntheticReport();
    for (const patch of [
      { grossRateMinor: 499 },
      { netRateMinor: 416 },
      { effectiveFrom: "2026-12-02" },
      { source: "synthetic_untrusted_source" },
      { privateNotes: "SYNTHETIC_PRIVATE_MARKER" },
      { asOf: "2026-12-32T11:00:00.000Z" },
    ])
      invalidReport({ ...valid, ...patch });
    for (const patch of [
      { eligibleFileCount: "3" },
      { eligibleFileCount: -1 },
      { eligibleFileCount: 3.5 },
      { eligibleFileCount: 1_000_001 },
      { grossMinor: 1501 },
      { netMinor: 1250 },
      { status: "not_started" },
      { yearToDate: { ...amounts(3), netMinor: 1250 } },
      { yearToDate: amounts(4) },
      { month: 11 },
      { privateNotes: "SYNTHETIC_PRIVATE_MARKER" },
    ])
      invalidReport({
        ...valid,
        months: valid.months.map(row =>
          row.month === 12 ? { ...row, ...patch } : row
        ),
      });
    for (const actorId of [0, -1, 1.5, null, "17", Number.MAX_SAFE_INTEGER + 1])
      invalidReport(valid, { data: { actorId, report: valid } as any });
    invalidReport(valid, { year: 2027 });
    invalidReport(valid, {
      data: {
        actorId: 17,
        report: valid,
        privateNotes: "SYNTHETIC_PRIVATE_MARKER",
      } as any,
    });
    const { panel } = mount();
    expect(stat(panel(), "Files marked claimed in PTS")).toBe("3");
  });
  it("keeps exact signed combined income and monthly/YTD completeness independent", () => {
    const view = mount({
      recordedIncomeMinor: -2000,
      recordedYearToDateMinor: 0,
    });
    expect(stat(view.panel(), "JLT income including PTS")).toBe("-£7.49");
    expect(stat(view.panel(), "Year-to-date including PTS")).toBe("£12.51");
    view.render({ recordedIncomeMinor: null, recordedYearToDateMinor: 20000 });
    expect(view.panel().textContent).not.toContain("JLT income including PTS");
    expect(stat(view.panel(), "Year-to-date including PTS")).toBe("£212.51");
    view.render({
      recordedIncomeMinor: 10000,
      recordedYearToDateMinor: undefined,
    });
    expect(stat(view.panel(), "JLT income including PTS")).toBe("£112.51");
    expect(view.panel().textContent).not.toContain(
      "Year-to-date including PTS"
    );
    view.render({
      recordedIncomeMinor: Number.MAX_SAFE_INTEGER,
      recordedYearToDateMinor: 1.5,
    });
    expect(
      view.panel().querySelector('[aria-label="Recorded JLT income plus PTS"]')
    ).toBeNull();
    expect(stat(view.panel(), "December net income")).toBe("£12.51");
  });
  it.each([
    { month: 1, invoice: "February 2027", asOf: "2027-02-15T12:00:00.000Z" },
    { month: 12, invoice: "January 2028", asOf: "2028-01-15T12:00:00.000Z" },
  ])(
    "retains regular 2027 month $month following-calendar-month invoice $invoice",
    ({ month, invoice, asOf }) => {
      const counts = Array.from({ length: 12 }, (_, index) =>
        index === month - 1 ? 3 : 0
      );
      const { panel } = mount(
        { year: 2027, month },
        syntheticReport(2027, asOf, counts)
      );
      expect(stat(panel(), `${MONTHS[month - 1]} net income`)).toBe("£12.51");
      expect(stat(panel(), `To invoice · ${invoice} (gross)`)).toBe("£15.00");
      expect(panel().textContent).not.toContain(
        "First invoice: end of December 2026"
      );
    }
  );
  it("hides December totals on missing ownership data, loading or error without a mutation or automatic retry", () => {
    const onRetry = vi.fn();
    const view = mount({ onRetry });
    expect(stat(view.panel(), "December net income")).toBe("£12.51");
    view.render({ loading: true });
    noFinancialTotals(view.panel());
    expect(view.panel().textContent).toContain("Loading PTS file income");
    view.render({ loading: false, data: undefined });
    noFinancialTotals(view.panel());
    view.render({ error: new Error("SYNTHETIC_PRIVATE_MARKER") });
    noFinancialTotals(view.panel());
    expect(view.panel().textContent).not.toContain("SYNTHETIC_PRIVATE_MARKER");
    expect(onRetry).not.toHaveBeenCalled();
    expect(
      view.panel().querySelector("input, textarea, select, form")
    ).toBeNull();
    expect(view.panel().querySelectorAll("button")).toHaveLength(1);
    expect(view.panel().querySelector("button")!.textContent).toBe(
      "Reload PTS file income"
    );
    const source = readFileSync(
      new NodeURL("./PtsFileIncomePanel.tsx", import.meta.url),
      "utf8"
    );
    expect(source).not.toMatch(
      /\.mutate|\.useMutation|fetch\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|onSave|server\//
    );
  });
});
