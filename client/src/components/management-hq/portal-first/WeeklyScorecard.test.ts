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
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { readHqWeeklyScorecard } from "../../../../../server/management-hq-weekly";
import type { HqWeeklyScorecard } from "@shared/management-hq-weekly";
import { WeeklyScorecard, type WeeklyScorecardProps } from "./WeeklyScorecard";
import { FinanceOverview } from "./FinanceOverview";
import type { PortalAction, PortalFinanceView } from "./contracts";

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
const views: Array<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> =
  [];
const network = vi.fn(() => {
  throw new Error("Offline weekly fixtures forbid network");
});
beforeAll(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    expect(process.env[key], `${key} must be absent`).toBeUndefined();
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
  views.splice(0).forEach(({ root, host }) => {
    act(() => root.unmount());
    host.remove();
  });
  expect(network).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const now = new Date("2026-12-04T12:00:00.000Z");
const action = (
  id: string,
  dueDate: string,
  status: PortalAction["status"] = "open",
  outcome = ""
): PortalAction => ({
  id,
  dueDate,
  status,
  outcome,
  title: `Synthetic priority ${id}`,
  description: "",
  ownerUserId: 12,
  ownerName: "Synthetic owner",
  agentUserId: null,
});
const actions = () => ({
  state: {
    data: [
      action("later", "2026-12-12"),
      action("done", "2026-11-01", "completed", "Closed outcome"),
      action("today", "2026-12-04", "waiting"),
      action(
        "overdue",
        "2026-11-30",
        "in_progress",
        "Awaiting supplier response"
      ),
      action("cancelled", "2026-11-01", "cancelled"),
      action("oldest", "2026-11-28", "open"),
    ],
  },
  staff: [{ id: 12, name: "Synthetic owner" }],
});

/** The actual readStaffWorkData and buildStaffWorkAnalysis execute: only SQL
 * results are injected. No server source reader or analysis function is mocked. */
async function source(at = now) {
  const data: Record<string, any[]> = {
    amendments: [
      {
        id: 1,
        bookingId: null,
        createdAt: new Date("2026-11-23T00:00:00Z"),
        status: "pending",
        pipelineStage: "To Do",
        isReimbursementDoc: false,
        actionedAt: new Date("2026-11-25T00:00:00Z"),
      },
      {
        id: 2,
        bookingId: null,
        createdAt: new Date("2026-11-26T00:00:00Z"),
        status: "pending",
        pipelineStage: "To Do",
        isReimbursementDoc: false,
      },
    ],
    flight_requests: [
      {
        id: 1,
        bookingId: null,
        createdAt: new Date("2026-11-17T00:00:00Z"),
        status: "completed",
        requestType: "ticketing",
      },
    ],
    flight_request_actions: [
      {
        id: 1,
        flightRequestId: 1,
        bookingId: null,
        action: "completed",
        previousStatus: "pending",
        newStatus: "completed",
        performedById: null,
        createdAt: new Date("2026-11-18T00:00:00Z"),
      },
    ],
    reimbursement_items: [
      {
        id: 1,
        bookingId: null,
        createdAt: new Date("2026-11-24T00:00:00Z"),
        status: "paid",
        scheduledAt: new Date("2026-11-25T00:00:00Z"),
        paidAt: new Date("2026-11-26T00:00:00Z"),
      },
      {
        id: 2,
        bookingId: null,
        createdAt: new Date("2026-11-24T00:00:00Z"),
        status: "paid",
        paidAt: new Date("2026-11-26T00:00:00Z"),
      },
    ],
  };
  const dialect = new MySqlDialect();
  const queries: string[] = [];
  const db: any = {
    transaction: async (work: any, config: unknown) => {
      expect(config).toEqual({ isolationLevel: "repeatable read" });
      return work(db);
    },
    select: (projection: any) => {
      let table = "";
      let condition: any;
      const chain: any = {
        from(value: any) {
          table = getTableName(value);
          return chain;
        },
        where(value: any) {
          condition = value;
          return chain;
        },
        orderBy() {
          return chain;
        },
        async limit(limit: number) {
          queries.push(table);
          const compiled = dialect.sqlToQuery(condition);
          const rows = (data[table] ?? []).filter(
            row =>
              !compiled.sql.includes(" > ?") ||
              row.id > Number(compiled.params.at(-1))
          );
          return rows
            .slice(0, limit)
            .map(row =>
              Object.fromEntries(
                Object.entries(projection).map(
                  ([key, field]: [string, any]) => [
                    key,
                    field?.name
                      ? (row[field.name] ?? null)
                      : (row[key] ?? null),
                  ]
                )
              )
            );
        },
      };
      return chain;
    },
  };
  const result = await readHqWeeklyScorecard({
    db,
    guard: async () => {},
    now: () => at,
  });
  expect(queries.filter(table => table === "amendments")).toHaveLength(1);
  return result;
}
function mount(
  data: HqWeeklyScorecard,
  patch: Partial<WeeklyScorecardProps> = {}
) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  views.push({ host, root });
  let props: WeeklyScorecardProps = {
    state: { data },
    actions: actions(),
    now,
    ...patch,
  };
  const render = (next: Partial<WeeklyScorecardProps> = {}) => {
    props = { ...props, ...next };
    act(() => root.render(React.createElement(WeeklyScorecard, props)));
  };
  render();
  return { host, render };
}
function domain(host: HTMLElement, label: string) {
  return host.querySelector<HTMLElement>(
    `[aria-label="${label} weekly operations"]`
  )!;
}
function stat(host: HTMLElement, label: string) {
  const term = [...host.querySelectorAll("dt")].find(
    item => item.textContent === label
  )!;
  return [
    term.nextElementSibling?.textContent,
    term.nextElementSibling?.nextElementSibling?.textContent,
  ];
}
function click(host: HTMLElement, label: string) {
  const button = [...host.querySelectorAll("button")].find(
    item => item.textContent === label
  )!;
  act(() => button.click());
}

describe("actual workload snapshot → strict weekly DTO → WeeklyScorecard DOM", () => {
  it("shows fixed completed dates, neutral received/completed counts, NOW queue and no weekly cash claim", async () => {
    const v = mount(await source());
    expect(v.host.textContent).toContain("Last completed week");
    expect(v.host.textContent).toContain("23 Nov 2026 – 29 Nov 2026");
    expect(v.host.textContent).toContain(
      "Compared with 16 Nov 2026 – 22 Nov 2026"
    );
    expect(v.host.textContent).toContain(
      "independent of the selected monthly filter"
    );
    expect(stat(domain(v.host, "Amendments"), "Received")).toEqual([
      "2",
      "Previous 0 · +2 · Higher",
    ]);
    expect(stat(domain(v.host, "Amendments"), "Completed")).toEqual([
      "1",
      "Previous 0 · +1 · Higher",
    ]);
    expect(stat(domain(v.host, "Flights"), "Completed")).toEqual([
      "0",
      "Previous 1 · -1 · Lower",
    ]);
    expect(
      stat(domain(v.host, "Reimbursements"), "Processed (scheduled)")
    ).toEqual(["1", "Previous 0 · +1 · Higher"]);
    expect(v.host.textContent).toContain("Current queue · NOW");
    expect(domain(v.host, "Amendments").textContent).toContain(
      "Current outstanding 2 · Urgent 0"
    );
    expect(domain(v.host, "Amendments").textContent).toContain(
      "Oldest 11 days"
    );
    expect(v.host.textContent).toContain("not a productivity or quality score");
    expect(v.host.textContent).toContain(
      "Processed reimbursements are scheduled, not paid"
    );
    expect(v.host.textContent).toContain(
      "no reliable recorded operational completion date"
    );
    expect(v.host.textContent).not.toMatch(
      /£|cash received|payments collected/i
    );
    expect(
      [...v.host.querySelectorAll("a")].map(a => a.getAttribute("href"))
    ).toEqual(["/amendments/pipeline", "/flights", "/admin/reimbursements"]);
  });
  it("previews only existing active actions, overdue then due date, preserves source order and displays owner/due/outcome", async () => {
    const open = vi.fn();
    const existing = actions();
    const original = structuredClone(existing);
    const v = mount(await source(), { actions: existing, onOpenActions: open });
    const scope = v.host.querySelector<HTMLElement>(
      '[aria-label="Current action priorities"]'
    )!;
    const rows = [...scope.querySelectorAll("li")];
    expect(rows).toHaveLength(3);
    expect(rows.map(row => row.querySelector("p")!.textContent)).toEqual([
      "Synthetic priority oldest",
      "Synthetic priority overdue",
      "Synthetic priority today",
    ]);
    expect(rows[0].textContent).toContain(
      "Owner: Synthetic owner · Due 2026-11-28 · Overdue"
    );
    expect(rows[1].textContent).toContain(
      "Outcome: Awaiting supplier response"
    );
    expect(rows[2].textContent).toContain("Outcome: Not recorded");
    expect(scope.textContent).toContain(
      "Current saved actions, not historical weekly stock"
    );
    expect(scope.querySelector("input,select,form")).toBeNull();
    click(scope, "Open Actions");
    expect(open).toHaveBeenCalledTimes(1);
    expect(existing).toEqual(original);
  });
  it("removes stale weekly values during loading, refreshing, errors, timeout and incoherent response contexts", async () => {
    const data = await source();
    const v = mount(data);
    const retry = vi.fn();
    for (const state of [
      { data, loading: true },
      { data, refreshing: true },
      { data, error: true, onRetry: retry },
    ]) {
      v.render({ state });
      expect(
        v.host.querySelector('[aria-label="Amendments weekly operations"]')
      ).toBeNull();
      expect(v.host.textContent).not.toContain("23 Nov 2026 – 29 Nov 2026");
      expect(v.host.textContent).toContain("Synthetic priority oldest");
    }
    click(v.host, "Retry weekly scorecard");
    expect(retry).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    v.render({ state: { data, loading: true } });
    act(() => vi.advanceTimersByTime(15_001));
    expect(v.host.textContent).toContain("Weekly scorecard is taking too long");
    const wrongPrevious = structuredClone(data);
    wrongPrevious.previous.rangeEnd = "2026-11-22";
    const future = structuredClone(data);
    future.asOf = "2026-12-04T12:02:00.000Z";
    const countMismatch = structuredClone(data);
    countMismatch.domains[0].change.received = 5;
    const unknownField = { ...data, finance: { income: "999.00" } };
    for (const bad of [wrongPrevious, future, countMismatch, unknownField]) {
      v.render({ state: { data: bad } });
      expect(
        v.host.querySelector('[aria-label="Amendments weekly operations"]')
      ).toBeNull();
      expect(v.host.textContent).toContain("Weekly scorecard is unavailable");
    }
    v.render({ state: { data }, now: new Date("2026-12-07T00:00:00Z") });
    expect(
      v.host.querySelector('[aria-label="Amendments weekly operations"]')
    ).toBeNull();
  });
  it("withholds stale action priorities independently while weekly counts remain visible, with no fabricated fallback", async () => {
    const v = mount(await source());
    const existing = actions();
    for (const state of [
      { data: existing.state.data, loading: true },
      { data: existing.state.data, refreshing: true },
      { data: existing.state.data, error: true },
    ]) {
      v.render({ actions: { ...existing, state } });
      expect(v.host.textContent).not.toContain("Synthetic priority oldest");
      expect(
        v.host.querySelector('[aria-label="Amendments weekly operations"]')
      ).not.toBeNull();
    }
    v.render({ actions: { ...existing, state: { data: [] } } });
    expect(v.host.textContent).toContain("No current active actions");
    expect(v.host.textContent).not.toContain("Synthetic priority oldest");
    v.render({ actions: undefined });
    expect(v.host.textContent).toContain("Current priorities is unavailable");
  });
  it("leaves selected monthly finance and monthly filter data unchanged when weekly responses refresh or fail", async () => {
    const data = await source();
    const finance: PortalFinanceView = {
      year: 2026,
      asOf: now.toISOString(),
      sourceLabel: "Synthetic recorded finance",
      warnings: [],
      months: Array.from({ length: 12 }, (_, index) => ({
        month: index + 1,
        goCardless: index === 10 ? "100.00" : null,
        remittance: index === 10 ? "20.00" : null,
        incomeAfterVat: index === 10 ? "120.00" : null,
        coverage: "full_month" as const,
      })),
    };
    const period = { year: 2026, month: 11, mode: "previous-month" as const };
    const original = JSON.stringify({ finance, period });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    views.push({ host, root });
    const render = (state: WeeklyScorecardProps["state"]) =>
      act(() =>
        root.render(
          React.createElement(
            "div",
            null,
            React.createElement(FinanceOverview, {
              period,
              finance: { data: finance },
              manual: {},
              targets: {},
            }),
            React.createElement(WeeklyScorecard, {
              state,
              actions: actions(),
              now,
            })
          )
        )
      );
    render({ data });
    const monthly = host.querySelector<HTMLElement>(
      '[aria-label="Recorded JLT income"]'
    )!;
    expect(monthly.textContent).toContain("£120.00");
    const priorText = monthly.textContent;
    render({ data, refreshing: true });
    expect(monthly.textContent).toBe(priorText);
    render({ data, error: true });
    expect(monthly.textContent).toBe(priorText);
    render({ data });
    expect(monthly.textContent).toBe(priorText);
    expect(JSON.stringify({ finance, period })).toBe(original);
    expect(
      host.querySelector('[aria-label="Weekly management scorecard"]')!
        .textContent
    ).not.toContain("£120.00");
  });
});
