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
import { MembershipGrowth } from "./MembershipGrowth";
import {
  buildHqMembershipGrowth,
  hqMembershipGrowthSchema,
} from "@shared/management-hq-membership-growth";
import {
  hqPeoplePeriod,
  readHqPortalPeople,
} from "../../../../../server/management-hq-portal-people";
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";

(globalThis as any).React = React;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const now = new Date("2026-12-04T16:00:00.000Z");
const network = vi.fn(() => {
  throw new Error("Network forbidden");
});
const views: Array<{ root: ReturnType<typeof createRoot>; host: HTMLElement }> =
  [];
beforeAll(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    expect(process.env[key]).toBeUndefined();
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function data(
  dates: Array<string | null> = [
    "2026-12-04",
    "2026-12-01",
    "2026-11-04",
    "2026-11-30",
    null,
  ],
  input = { year: 2026, month: 12 } as {
    year: number;
    month?: number;
    mode?: "month" | "week";
  },
  asOf = now
) {
  const { partial: _, ...period } = hqPeoplePeriod(input, asOf);
  return buildHqMembershipGrowth(
    dates.map(dateJoined => ({
      dateJoined,
      status: "active",
      tier: "Business Class",
    })),
    period
  );
}
type Props = React.ComponentProps<typeof MembershipGrowth>;
function mount(patch: Partial<Props> = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  views.push({ root, host });
  let props: Props = {
    period: { year: 2026, month: 12, mode: "month-to-date" },
    growth: { data: data() },
    ...patch,
  };
  const render = (next: Partial<Props> = {}) => {
    props = { ...props, ...next };
    act(() => root.render(React.createElement(MembershipGrowth, props)));
  };
  render();
  const panel = () =>
    host.querySelector<HTMLElement>(
      '[aria-label="Membership growth context"]'
    )!;
  return { host, panel, render };
}
function stat(scope: HTMLElement, label: string) {
  const node = [...scope.querySelectorAll("dt")].find(
    node => node.textContent === label
  );
  expect(node, `Missing stat ${label}`).toBeTruthy();
  return node!.nextElementSibling!.textContent;
}

describe("MembershipGrowth recorded join and current mix panel", () => {
  it("renders recorded join absolute counts and neutral direction without claiming retention success", () => {
    const v = mount();
    expect(stat(v.panel(), "Joined persons")).toBe("2");
    expect(stat(v.panel(), "Prior comparison")).toBe("1");
    expect(
      v.panel().querySelector('[aria-label="Recorded join change"]')
        ?.textContent
    ).toBe("+1 · More recorded joins");
    expect(v.panel().textContent).toContain(
      "same inclusive London calendar dates, not elapsed event time"
    );
    expect(v.panel().textContent).toContain(
      "1 Nov 2026 – 5 Nov 2026 (end exclusive)"
    );
    expect(v.panel().textContent).toContain(
      "Missing/invalid join dates: 1 excluded"
    );
    expect(v.panel().textContent).toContain(
      "Net growth & retention: not yet measurable"
    );
    expect(v.panel().textContent).toContain(
      "Effective departure history and opening member stock are unverified"
    );
    expect(v.panel().textContent).not.toMatch(
      /retention success|leavers:|churn rate|net growth: [0-9]/i
    );
    expect(
      v.panel().querySelector('[aria-label="Recorded join change"]')?.className
    ).toContain("text-slate-700");
    expect(v.panel().textContent).toContain("Current membership mix");
    expect(v.panel().textContent).toContain(
      "Not selected-month historical stock or paying accounts"
    );
    expect(
      v.panel().querySelector('[aria-label="Current membership tier counts"]')
        ?.textContent
    ).toBe("Business Class5");
  });
  it("renders known empty data as genuine zeroes rather than unavailable", () => {
    const v = mount({ growth: { data: data([]) }, paymentIssues: { data: 0 } });
    expect(stat(v.panel(), "Joined persons")).toBe("0");
    expect(stat(v.panel(), "Prior comparison")).toBe("0");
    expect(
      v.panel().querySelector('[aria-label="Recorded join change"]')
        ?.textContent
    ).toBe("0 · Unchanged");
    expect(v.panel().textContent).toContain(
      "0 current active, paused or in-notice CRM persons"
    );
    expect(v.panel().textContent).toContain("Current payment issues: 0");
  });
  it("shows fewer recorded joins as a neutral count, not a negative retention verdict", () => {
    const v = mount({ growth: { data: data(["2026-11-01", "2026-11-02"]) } });
    expect(
      v.panel().querySelector('[aria-label="Recorded join change"]')
        ?.textContent
    ).toBe("−2 · Fewer recorded joins");
    expect(
      v.panel().querySelector('[aria-label="Recorded join change"]')?.className
    ).not.toMatch(/red|green|emerald/);
  });
  it("labels completed months explicitly and keeps today's mix separate from selected history", () => {
    const v = mount({
      period: { year: 2026, month: 11, mode: "previous-month" },
      growth: {
        data: data(["2026-11-30", "2026-10-31"], { year: 2026, month: 11 }),
      },
    });
    expect(v.panel().textContent).toContain("Vs prior full calendar month");
    expect(v.panel().textContent).toContain("Recorded joins · November 2026");
    expect(v.panel().textContent).toContain("Current membership mix");
    expect(v.panel().textContent).not.toContain("November membership mix");
  });
  it("withholds unknown comparison rather than showing a shorter prior month as zero", () => {
    const v = mount({
      period: { year: 2026, month: 3, mode: "custom" },
      growth: {
        data: data(
          ["2026-03-01"],
          { year: 2026, month: 3 },
          new Date("2026-03-31T12:00:00.000Z")
        ),
      },
    });
    expect(stat(v.panel(), "Joined persons")).toBe("1");
    expect(stat(v.panel(), "Prior comparison")).toBe("Unavailable");
    expect(
      v.panel().querySelector('[aria-label="Recorded join change"]')
        ?.textContent
    ).toBe("Unavailable");
    expect(v.panel().textContent).toContain("Join comparison unavailable");
    expect(
      v.panel().querySelector('[aria-label="Current membership tier counts"]')
    ).toBeTruthy();
  });
  it("future month shows current mix without presenting future observed zero as known join performance", () => {
    const v = mount({
      period: { year: 2027, month: 1, mode: "custom" },
      growth: { data: data(["2027-01-01"], { year: 2027, month: 1 }) },
    });
    expect(stat(v.panel(), "Joined persons")).toBe("Unavailable");
    expect(stat(v.panel(), "Prior comparison")).toBe("Unavailable");
    expect(
      v.panel().querySelector('[aria-label="Current membership tier counts"]')
        ?.textContent
    ).toContain("Business Class1");
  });
  it("week has recorded weekly joins, current mix and no monthly comparison", () => {
    const v = mount({
      period: { year: 2026, month: 12, mode: "week" },
      growth: {
        data: data(["2026-12-01"], { year: 2026, month: 12, mode: "week" }),
      },
    });
    expect(v.panel().textContent).toContain(
      "Recorded joins · this London week"
    );
    expect(stat(v.panel(), "Joined persons")).toBe("1");
    expect(stat(v.panel(), "Prior comparison")).toBe("Unavailable");
  });
  it("does not render stale counts/mix while loading, refreshing or errored; retry is functional", () => {
    const value = data(),
      retry = vi.fn();
    const v = mount();
    for (const state of [
      { data: value, loading: true },
      { data: value, refreshing: true },
      { data: value, error: true, onRetry: retry },
      {},
    ]) {
      v.render({ growth: state });
      expect(v.panel().querySelector("dt")).toBeNull();
      expect(
        v.panel().querySelector('[aria-label="Current membership tier counts"]')
      ).toBeNull();
      expect(v.panel().textContent).toContain(
        "Net growth & retention: not yet measurable"
      );
    }
    v.render({
      growth: { error: new Error("synthetic private error"), onRetry: retry },
    });
    expect(v.panel().textContent).toContain("Missing values are not zero");
    expect(v.panel().textContent).not.toContain("private error");
    const button = v.panel().querySelector("button")!;
    act(() => button.click());
    expect(retry).toHaveBeenCalledOnce();
  });
  it("turns an endless load into bounded retryable unavailable state", () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    const v = mount({
      growth: { data: data(), loading: true, onRetry: retry },
    });
    expect(v.panel().textContent).toContain("Loading membership growth");
    act(() => vi.advanceTimersByTime(15001));
    expect(v.panel().textContent).toContain(
      "Membership growth is taking too long"
    );
    act(() => v.panel().querySelector("button")!.click());
    expect(retry).toHaveBeenCalledOnce();
  });
  it("refuses wrong-year/month/mode and annual context, malformed DTOs and invented comparisons", () => {
    const value = data();
    const v = mount();
    const invalid = [
      data([], { year: 2025, month: 12 }),
      data([], { year: 2026, month: 11 }),
      data([], { year: 2026, month: 12, mode: "week" }),
      data([], { year: 2026 }),
      { ...value, joined: { ...value.joined, current: NaN } },
      {
        ...value,
        joined: { ...value.joined, previousToExclusive: "2026-12-01" },
      },
      { ...value, mix: [{ tier: "A", count: -1 }] },
      { ...value, retention: 100 },
    ];
    for (const raw of invalid) {
      v.render({ growth: { data: raw as any } });
      expect(v.panel().querySelector("dt")).toBeNull();
      expect(v.panel().textContent).toContain(
        "Membership growth is unavailable"
      );
    }
    v.render({
      growth: { data: value },
      period: { year: 2026, month: 12, mode: "week" },
    });
    expect(v.panel().querySelector("dt")).toBeNull();
  });
  it("accepts independent current payment counts only when valid and uses existing verified record/payment drill routes", () => {
    const v = mount({ paymentIssues: { data: 3 } });
    expect(v.panel().textContent).toContain("Current payment issues: 3");
    const hrefs = [...v.panel().querySelectorAll("a")].map(a =>
      a.getAttribute("href")
    );
    expect(hrefs).toContain("/crm/agents");
    expect(hrefs).toContain("/crm/memberships?attention=payment-failures");
    // Prove route and attention tab actually exist rather than invent a URL.
    const app = readFileSync(
      new NodeURL("../../../App.tsx", import.meta.url),
      "utf8"
    );
    expect(app).toContain('path="/crm/memberships"');
    const memberships = readFileSync(
      new NodeURL("../../../pages/crm/Memberships.tsx", import.meta.url),
      "utf8"
    );
    expect(memberships).toContain('"payment_issues"');
    for (const state of [
      undefined,
      {},
      { data: -1 },
      { data: 1.5 },
      { data: NaN },
      { data: 3, loading: true },
      { data: 3, refreshing: true },
      { data: 3, error: true },
    ]) {
      v.render({ paymentIssues: state });
      expect(v.panel().textContent).not.toContain("Current payment issues:");
      expect(stat(v.panel(), "Joined persons")).toBe("2");
    }
    // Independent current payment summary remains useful if growth is unavailable.
    v.render({ growth: { error: true }, paymentIssues: { data: 4 } });
    expect(v.panel().textContent).toContain("Current payment issues: 4");
    expect(v.panel().querySelector("dt")).toBeNull();
  });
  it("renders real injected reader → strict schema → UI with no DB/provider bootstrap or new query", async () => {
    const results = [
      [
        {
          userId: 1,
          name: "Synthetic first",
          uniqueAgentId: "SYN-1",
          membershipTier: "Business Duo",
          agentStatus: "paused",
          portalStatus: "active",
          dateJoined: "2026-12-04",
          teamId: null,
          linkedTeamId: null,
          teamTier: null,
        },
        {
          userId: 2,
          name: "Synthetic second",
          uniqueAgentId: "SYN-2",
          membershipTier: "First Class",
          agentStatus: "in_notice",
          portalStatus: "active",
          dateJoined: "2026-11-04",
          teamId: null,
          linkedTeamId: null,
          teamTier: null,
        },
      ],
      [],
      [],
    ];
    let n = 0;
    const db = {
      select: vi.fn(() => {
        const rows = results[n++];
        const q: any = {
          from: () => q,
          innerJoin: () => q,
          leftJoin: () => q,
          where: () => q,
          orderBy: () => q,
          limit: () => q,
          then: (resolve: any, reject: any) =>
            rows === undefined
              ? Promise.reject(new Error("Unexpected query")).then(
                  resolve,
                  reject
                )
              : Promise.resolve(rows).then(resolve, reject),
        };
        return q;
      }),
    };
    const result = await readHqPortalPeople(
      { year: 2026, month: 12 },
      { db, guard: async () => {}, now: () => now }
    );
    expect(result.growth?.status).toBe("available");
    const parsed = hqMembershipGrowthSchema.parse(result.growth!.data);
    expect(parsed.joined.current).toBe(result.movements.data?.joinedPersons);
    const v = mount({ growth: { data: parsed } });
    expect(stat(v.panel(), "Joined persons")).toBe("1");
    expect(stat(v.panel(), "Prior comparison")).toBe("1");
    expect(
      v.panel().querySelector('[aria-label="Current membership tier counts"]')
        ?.textContent
    ).toBe("Business Duo1First Class1");
    expect(db.select).toHaveBeenCalledTimes(3);
  });
});
