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
  throw new Error("Network forbidden in PTS panel tests");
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
    expect(
      process.env[key],
      `${key} must be absent from offline tests`
    ).toBeUndefined();
});
beforeEach(() => {
  network.mockClear();
  vi.stubGlobal("fetch", network);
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

// Pure synthetic aggregate data. No production notes, booking IDs, people, DB or network.
function report(
  year = 2027,
  asOf = "2027-03-15T12:00:00.000Z",
  counts: Array<number | null> = [2, 3, 4]
): PtsFileIncomeReport {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "numeric",
  }).formatToParts(new Date(asOf));
  const currentYear = Number(parts.find(part => part.type === "year")!.value);
  const currentMonth = Number(parts.find(part => part.type === "month")!.value);
  const amounts = (count: number | null) => ({
    eligibleFileCount: count,
    grossMinor: count === null ? null : count * 500,
    netMinor: count === null ? null : count * 417,
  });
  let total: number | null = 0;
  return {
    year,
    asOf,
    effectiveFrom: "2026-12-01",
    source: "portal_confirmed_pts_claims",
    grossRateMinor: 500,
    netRateMinor: 417,
    months: Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      const firstInvoice = year === 2026 && month === 12;
      const invoiceYear = firstInvoice ? 2026 : year + (month === 12 ? 1 : 0);
      const invoiceMonth = firstInvoice ? 12 : month === 12 ? 1 : month + 1;
      const base = { month, invoiceYear, invoiceMonth };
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
function mount(patch: Partial<PtsFileIncomePanelProps> = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  views.push({ root, host });
  let props: PtsFileIncomePanelProps = {
    year: 2027,
    month: 2,
    data: { actorId: 17, report: report() },
    ...patch,
  };
  function render(next: Partial<PtsFileIncomePanelProps> = {}) {
    props = { ...props, ...next };
    act(() => root.render(React.createElement(PtsFileIncomePanel, props)));
  }
  render();
  const panel = () =>
    host.querySelector<HTMLElement>('section[aria-label="PTS file income"]')!;
  return { host, panel, render };
}
function stat(scope: HTMLElement, label: string) {
  const term = Array.from(scope.querySelectorAll("dt")).find(
    node => node.textContent === label
  );
  expect(term, `Missing stat ${label}`).toBeDefined();
  return term!.nextElementSibling!.textContent;
}
function expectNoEditor(scope: HTMLElement) {
  expect(scope.querySelector("input, form, textarea, select")).toBeNull();
  expect(
    Array.from(scope.querySelectorAll("button"))
      .map(node => node.textContent)
      .join(" ")
  ).not.toMatch(/edit|save|cancel/i);
}

describe("PTS file income automatic confirmation-date panel", () => {
  it("shows file count, exact user net rate, following-month gross invoice and cumulative net income", () => {
    const { panel } = mount();
    expect(stat(panel(), "Files marked claimed in PTS")).toBe("3");
    expect(stat(panel(), "February net income")).toBe("£12.51");
    expect(stat(panel(), "To invoice · March 2027 (gross)")).toBe("£15.00");
    expect(stat(panel(), "Year-to-date net income · through February")).toBe(
      "£20.85"
    );
    expect(panel().textContent).toContain(
      "£5 gross / £4.17 net per eligible file"
    );
    expect(panel().textContent).toContain("Scheme starts 1 December 2026");
    expect(panel().textContent).toContain(
      "earliest confirmation per booking file"
    );
    expect(panel().textContent).toContain("not batches or CSV rows");
    expect(panel().textContent).toContain("not received cash");
    expect(panel().textContent).toContain("agreed ex-VAT income rate");
    expect(panel().textContent).not.toMatch(
      /manually confirmed|original PTS claim dates are not reliably recorded|inferred from remittances|invoiced|paid/i
    );
    expectNoEditor(panel());
  });
  it("uses £4.17 per file rather than VAT division of aggregate gross", () => {
    const { panel } = mount({
      month: 1,
      data: {
        actorId: 17,
        report: report(2027, "2027-02-15T12:00:00.000Z", [100]),
      },
    });
    expect(stat(panel(), "January net income")).toBe("£417.00");
    expect(stat(panel(), "To invoice · February 2027 (gross)")).toBe("£500.00");
    expect(stat(panel(), "Year-to-date net income · through January")).toBe(
      "£417.00"
    );
  });
  it("shows December earned income to invoice in January of the next year", () => {
    const { panel } = mount({
      month: 12,
      data: {
        actorId: 17,
        report: report(
          2027,
          "2028-01-15T12:00:00.000Z",
          Array.from({ length: 12 }, (_, index) => (index === 11 ? 7 : 0))
        ),
      },
    });
    expect(stat(panel(), "December net income")).toBe("£29.19");
    expect(stat(panel(), "To invoice · January 2028 (gross)")).toBe("£35.00");
    expect(stat(panel(), "Year-to-date net income · through December")).toBe(
      "£29.19"
    );
  });
  it("labels current-month report as month-to-date using the report cutoff", () => {
    const { panel } = mount({ month: 3 });
    expect(panel().textContent).toContain(
      "Current-month file count and income are month-to-date, as of 15 March 2027"
    );
    expect(panel().textContent).toContain("not a completed-month total");
    expect(stat(panel(), "March net income")).toBe("£16.68");
    expectNoEditor(panel());
  });
  it("uses London month boundaries rather than UTC month alone", () => {
    const { panel } = mount({
      month: 4,
      data: {
        actorId: 17,
        report: report(2027, "2027-03-31T23:30:00.000Z", [0, 0, 0, 1]),
      },
    });
    expect(stat(panel(), "April net income")).toBe("£4.17");
    expect(panel().textContent).toContain("month-to-date, as of 1 April 2027");
  });
  it("never presents pre-scheme totals as income earned or fake future zero", () => {
    const v = mount({
      year: 2026,
      month: 11,
      data: { actorId: 17, report: report(2026, "2026-12-15T12:00:00.000Z") },
      recordedIncomeMinor: 1000,
      recordedYearToDateMinor: 2000,
    });
    expect(v.panel().textContent).toContain("does not apply to November 2026");
    expect(v.panel().querySelector("dl")).toBeNull();
    expect(v.panel().textContent).not.toContain("£0.00");
    expect(v.panel().textContent).not.toContain("JLT income including PTS");
    expectNoEditor(v.panel());
    v.render({
      year: 2027,
      month: 1,
      data: { actorId: 17, report: report(2027, "2026-12-15T12:00:00.000Z") },
    });
    expect(v.panel().textContent).toContain("January 2027 has not started");
    expect(v.panel().querySelector("dl")).toBeNull();
    expect(v.panel().textContent).not.toContain("£0.00");
    v.render({ month: 4, data: { actorId: 17, report: report() } });
    expect(v.panel().textContent).toContain("April 2027 has not started");
    expect(v.panel().querySelector("dl")).toBeNull();
    expectNoEditor(v.panel());
  });
  it("distinguishes a recorded zero from unavailable source evidence and keeps later YTD incomplete", () => {
    const v = mount({
      month: 1,
      data: {
        actorId: 17,
        report: report(2027, "2027-03-15T12:00:00.000Z", [0, null, 2]),
      },
    });
    expect(stat(v.panel(), "Files marked claimed in PTS")).toBe("0");
    expect(stat(v.panel(), "January net income")).toBe("£0.00");
    v.render({ month: 2 });
    expect(stat(v.panel(), "Files marked claimed in PTS")).toBe("Unavailable");
    expect(stat(v.panel(), "February net income")).toBe("Unavailable");
    expect(stat(v.panel(), "To invoice · March 2027 (gross)")).toBe(
      "Unavailable"
    );
    expect(v.panel().textContent).toContain(
      "Unavailable counts are unknown, not zero"
    );
    expect(v.panel().textContent).not.toContain("£0.00");
    v.render({
      month: 3,
      recordedIncomeMinor: 1000,
      recordedYearToDateMinor: 2000,
    });
    expect(stat(v.panel(), "March net income")).toBe("£8.34");
    expect(stat(v.panel(), "Year-to-date net income · through March")).toBe(
      "Unavailable"
    );
    expect(stat(v.panel(), "JLT income including PTS")).toBe("£18.34");
    expect(v.panel().textContent).not.toContain("Year-to-date including PTS");
    expectNoEditor(v.panel());
  });
  it("shows combined values only for independently complete safe integer inputs, preserving signed recorded income", () => {
    const v = mount({
      recordedIncomeMinor: 10000,
      recordedYearToDateMinor: 20000,
    });
    expect(stat(v.panel(), "JLT income including PTS")).toBe("£112.51");
    expect(stat(v.panel(), "Year-to-date including PTS")).toBe("£220.85");
    v.render({ recordedIncomeMinor: -2000, recordedYearToDateMinor: 0 });
    expect(stat(v.panel(), "JLT income including PTS")).toBe("-£7.49");
    expect(stat(v.panel(), "Year-to-date including PTS")).toBe("£20.85");
    for (const bad of [
      undefined,
      null,
      NaN,
      Infinity,
      1.5,
      Number.MAX_SAFE_INTEGER,
      "1000" as any,
    ]) {
      v.render({ recordedIncomeMinor: bad, recordedYearToDateMinor: bad });
      expect(v.panel().textContent).not.toContain("JLT income including PTS");
      expect(v.panel().textContent).not.toContain("Year-to-date including PTS");
      expect(stat(v.panel(), "February net income")).toBe("£12.51");
    }
  });
  it("hides all stale amounts and combined totals while loading or on a read error without rendering raw error text", () => {
    const onRetry = vi.fn();
    const v = mount({ recordedIncomeMinor: 1000, onRetry });
    v.render({ loading: true });
    expect(v.panel().textContent).toContain("Loading PTS file income");
    expect(v.panel().querySelector("dl")).toBeNull();
    expect(v.panel().textContent).not.toContain("£12.51");
    expect(v.panel().querySelector("button")).toBeNull();
    v.render({
      loading: false,
      error: new Error("PRIVATE_RAW_NOTE__secret@example.test__token"),
    });
    expect(v.panel().textContent).toContain("PTS file income is unavailable");
    expect(v.panel().querySelector("dl")).toBeNull();
    expect(v.panel().textContent).not.toMatch(
      /PRIVATE_RAW_NOTE|secret@example|token|£12\.51/
    );
    act(() => v.panel().querySelector("button")!.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
    expectNoEditor(v.panel());
  });
  it("allows an explicit source-unavailable reload without inventing an automatic retry", () => {
    const onRetry = vi.fn();
    const v = mount({
      onRetry,
      data: {
        actorId: 17,
        report: report(2027, "2027-03-15T12:00:00.000Z", [2, null, 4]),
      },
    });
    expect(onRetry).not.toHaveBeenCalled();
    expect(v.panel().querySelector("button")?.textContent).toBe(
      "Reload PTS file income"
    );
    act(() => v.panel().querySelector("button")!.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(stat(v.panel(), "February net income")).toBe("Unavailable");
  });
  it("switches actor, year and month without caching a prior actor's data", () => {
    const v = mount();
    v.render({ data: undefined });
    expect(v.panel().querySelector("dl")).toBeNull();
    v.render({
      data: {
        actorId: 18,
        report: report(2027, "2027-03-15T12:00:00.000Z", [0, 1, 0]),
      },
    });
    expect(stat(v.panel(), "February net income")).toBe("£4.17");
    expect(v.panel().textContent).not.toContain("£12.51");
    v.render({ month: 3 });
    expect(stat(v.panel(), "March net income")).toBe("£0.00");
    v.render({ year: 2028, month: 1 });
    expect(v.panel().querySelector("dl")).toBeNull();
    v.render({
      data: {
        actorId: 18,
        report: report(2028, "2028-01-15T12:00:00.000Z", [5]),
      },
    });
    expect(stat(v.panel(), "January net income")).toBe("£20.85");
    expectNoEditor(v.panel());
  });
  it("rejects invalid selection, actor, wrong-year report and malformed report envelopes", () => {
    const v = mount();
    const good = { actorId: 17, report: report() };
    for (const patch of [
      { year: 2028 },
      { year: NaN },
      { year: 2027.5 },
      { month: 0 },
      { month: 13 },
      { month: 1.5 },
      { data: { ...good, actorId: 0 } },
      { data: { ...good, actorId: null } },
      {
        data: {
          ...good,
          report: { ...good.report, source: "remittance_batches" },
        },
      },
      { data: { ...good, report: { ...good.report, netRateMinor: 416 } } },
      { data: { ...good, report: { ...good.report, grossRateMinor: 499 } } },
      {
        data: {
          ...good,
          report: { ...good.report, effectiveFrom: "2026-01-01" },
        },
      },
      {
        data: {
          ...good,
          report: { ...good.report, asOf: "2027-02-30T12:00:00.000Z" },
        },
      },
      { data: { ...good, report: { ...good.report, asOf: "2027-03-15" } } },
      {
        data: {
          ...good,
          report: { ...good.report, months: good.report.months.slice(1) },
        },
      },
      { data: { ...good, privateNotes: "PRIVATE_RAW_NOTE" } },
      { data: { ...good, report: null } },
    ]) {
      v.render({ year: 2027, month: 2, data: good, ...patch } as any);
      expect(v.panel().querySelector("dl")).toBeNull();
      expect(v.panel().textContent).toContain("PTS file income is unavailable");
      expect(v.panel().textContent).not.toMatch(/£12\.51|PRIVATE_RAW_NOTE/);
    }
  });
  it("rejects incorrect amount arithmetic, shifted invoice month, duplicated months, fake status and incorrect cumulative income", () => {
    const v = mount();
    const original = report();
    const patches = [
      { netMinor: 1250 },
      { grossMinor: 1501 },
      { eligibleFileCount: "3" },
      { eligibleFileCount: -1 },
      { eligibleFileCount: 1.5 },
      { eligibleFileCount: 1_000_001 },
      { invoiceMonth: 2 },
      { invoiceYear: 2028 },
      { month: 1 },
      { status: "not_started" },
      {
        yearToDate: { eligibleFileCount: 5, grossMinor: 2500, netMinor: 2084 },
      },
      {
        yearToDate: { eligibleFileCount: 6, grossMinor: 3000, netMinor: 2502 },
      },
      {
        yearToDate: {
          eligibleFileCount: null,
          grossMinor: null,
          netMinor: null,
        },
      },
    ];
    for (const patch of patches) {
      const invalid = {
        ...original,
        months: original.months.map((row, index) =>
          index === 1 ? { ...row, ...patch } : row
        ),
      };
      v.render({ data: { actorId: 17, report: invalid } as any });
      expect(v.panel().querySelector("dl")).toBeNull();
      expect(v.panel().textContent).toContain("PTS file income is unavailable");
    }
    const fakeFuture = {
      ...original,
      months: original.months.map((row, index) =>
        index === 3
          ? {
              ...row,
              status: "available",
              eligibleFileCount: 0,
              grossMinor: 0,
              netMinor: 0,
              yearToDate: {
                eligibleFileCount: 9,
                grossMinor: 4500,
                netMinor: 3753,
              },
            }
          : row
      ),
    };
    v.render({ month: 4, data: { actorId: 17, report: fakeFuture } as any });
    expect(v.panel().querySelector("dl")).toBeNull();
    expect(v.panel().textContent).not.toContain("£0.00");
  });
  it("supports the compact embedded design without new pages or mutation controls", () => {
    const v = mount({ compact: true });
    expect(v.panel().className).toContain("p-4");
    expect(v.panel().querySelector("h2")?.textContent).toBe("PTS file income");
    expect(v.panel().querySelector("a")).toBeNull();
    expectNoEditor(v.panel());
    const source = readFileSync(
      new NodeURL("./PtsFileIncomePanel.tsx", import.meta.url),
      "utf8"
    );
    expect(source).not.toMatch(
      /onSave|PtsFileIncomeSave|PtsFileIncomePlan|\.mutate|server\/|bookingNotes|note\.content|localStorage|sessionStorage/
    );
    expect(source).toContain("portal_confirmed_pts_claims");
  });
});
