// @vitest-environment happy-dom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  StaffWorkDay,
  StaffWorkStaffRow,
  StaffWorkSummary,
} from "@shared/staff-workload";
import type { HqPortalStates } from "./HqBusinessOverview";
import { HqOperationalTrends } from "./HqOperationalTrends";
import { HqDom, testPortal } from "./hq-test-support";

let dom: HqDom;
let state: HqPortalStates["workload"];
function work(): {
  summaries: StaffWorkSummary[];
  daily?: StaffWorkDay[];
  staff?: StaffWorkStaffRow[];
  staffTotal?: number;
  historyTrackingReady: boolean;
} {
  if (state?.data?.status !== "available")
    throw new Error("fixture unavailable");
  return state.data.data;
}
function period(start: string, end: string, month: number | null = 3) {
  state!.data!.period = {
    year: Number(start.slice(0, 4)),
    month,
    rangeStart: start,
    rangeEnd: end,
    timezone: "Europe/London",
  };
}
function days(start: string, end: string): StaffWorkDay[] {
  const rows: StaffWorkDay[] = [];
  for (
    let at = Date.parse(`${start}T00:00:00Z`);
    at < Date.parse(`${end}T00:00:00Z`);
    at += 86400000
  )
    rows.push({
      date: new Date(at).toISOString().slice(0, 10),
      received: 0,
      completed: 0,
      reprocessed: 0,
    });
  return rows;
}
function actor(
  actorId: number | null,
  actorName: string,
  count = 0
): StaffWorkStaffRow {
  return {
    actorId,
    actorName,
    amendmentsCompleted: count,
    flightsCompleted: count + 1,
    reimbursementsProcessed: count + 2,
    reprocessed: 0,
    touched: 8,
    recordedPaid: 90,
  };
}
async function render(extra: { year?: number; month?: number } = {}) {
  await dom.render(
    React.createElement(HqOperationalTrends, { state, ...extra })
  );
}
function table(caption: string) {
  return [...document.querySelectorAll("table")].find(node =>
    node.querySelector("caption")?.textContent?.includes(caption)
  )!;
}
function domain(name = "Amendments") {
  return [...table("Activity and queue age").querySelectorAll("tbody tr")].find(
    row => row.querySelector("th")?.textContent === name
  )!;
}
beforeEach(() => {
  dom = new HqDom();
  state = { data: testPortal("workload") };
  period("2026-03-01", "2026-03-04");
  work().daily = [
    { date: "2026-03-01", received: 4, completed: 2, reprocessed: 1 },
    { date: "2026-03-02", received: 0, completed: 3, reprocessed: 0 },
    { date: "2026-03-03", received: 2, completed: 0, reprocessed: 0 },
  ];
  work().staff = [actor(2, "Zoe", 4), actor(1, "Alice", 0)];
  work().staffTotal = 2;
});
afterEach(async () => {
  await dom.destroy();
});

describe("Operational trends render", () => {
  it("renders a named region and one chart without responsive-library sizing", async () => {
    await render();
    expect(
      document.querySelector('section[aria-label="Operational trends"]')
    ).not.toBeNull();
    expect(document.querySelectorAll('[role="img"]')).toHaveLength(1);
    expect(document.querySelector("svg,canvas")).toBeNull();
    expect(document.querySelector("button,form,input")).toBeNull();
  });
  it("uses the verified full report tab and warns dates are independent", async () => {
    await render();
    expect(
      [...document.querySelectorAll("a")].every(
        a => a.getAttribute("href") === "/super-admin?view=workload"
      )
    ).toBe(true);
    expect(dom.text()).toContain("own date selection, initially this week");
  });
  it("renders exact daily received/completed/reprocessed counts", async () => {
    await render();
    const rows = table("Daily activity counts").querySelectorAll("tbody tr");
    expect(rows).toHaveLength(3);
    expect(
      [...rows[0].querySelectorAll("td")].map(cell => cell.textContent)
    ).toEqual(["4", "2", "1"]);
    expect(
      [...rows[1].querySelectorAll("td")].map(cell => cell.textContent)
    ).toEqual(["0", "3", "0"]);
  });
  it("uses one common zero-baseline scale and leaves true zero bars at zero height", async () => {
    await render();
    const bars = document.querySelector('[data-bucket="2026-03-01"]')!;
    expect(
      (bars.querySelector('[data-series="received"]') as HTMLElement).style
        .height
    ).toBe("100%");
    expect(
      (bars.querySelector('[data-series="completed"]') as HTMLElement).style
        .height
    ).toBe("50%");
    expect(
      (
        document.querySelector(
          '[data-bucket="2026-03-02"] [data-series="received"]'
        ) as HTMLElement
      ).style.height
    ).toBe("0%");
    expect(dom.text()).toContain("scale: 0 to 4 requests");
  });
  it("keeps an all-zero chart truly zero rather than inventing activity", async () => {
    work().daily = days("2026-03-01", "2026-03-04");
    await render();
    expect(dom.text()).toContain("scale: 0 to 0 requests");
    expect(
      [...document.querySelectorAll<HTMLElement>("[data-series]")].every(
        bar => bar.style.height === "0%"
      )
    ).toBe(true);
    expect(dom.text()).not.toContain("Trend unavailable");
  });
  it("renders exact dates from exclusive end boundaries", async () => {
    await render();
    expect(dom.text()).toContain(
      "Activity: 1 Mar 2026 to 3 Mar 2026 (London dates, inclusive)"
    );
    expect(dom.text()).not.toContain("4 Mar 2026");
  });
  it("sorts daily dates without changing input arrays", async () => {
    work().daily!.reverse();
    const original = work().daily!.map(day => day.date);
    await render();
    expect(
      [...document.querySelectorAll("[data-bucket]")].map(node =>
        node.getAttribute("data-bucket")
      )
    ).toEqual(["2026-03-01", "2026-03-02", "2026-03-03"]);
    expect(work().daily!.map(day => day.date)).toEqual(original);
  });
  it("groups annual dates by calendar month and labels current partial month", async () => {
    period("2026-01-01", "2026-03-04", null);
    work().daily = days("2026-01-01", "2026-03-04").map(day => ({
      ...day,
      received: 1,
      completed: 2,
    }));
    await render();
    const rows = table("Calendar-month activity").querySelectorAll("tbody tr");
    expect(rows).toHaveLength(3);
    expect(rows[0].querySelector("th")?.textContent).toBe("Jan 2026");
    expect(rows[2].querySelector("th")?.textContent).toBe(
      "Mar 2026 (partial month)"
    );
    expect(
      [...rows[0].querySelectorAll("td")].map(cell => cell.textContent)
    ).toEqual(["31", "62", "0"]);
    expect(
      [...rows[2].querySelectorAll("td")].map(cell => cell.textContent)
    ).toEqual(["3", "6", "0"]);
    expect(dom.text()).not.toContain("Apr 2026");
  });
  it("keeps annual January-to-date monthly even if fewer than 31 dates", async () => {
    period("2026-01-01", "2026-01-03", null);
    work().daily = days("2026-01-01", "2026-01-03");
    await render();
    expect(
      table("Calendar-month activity").querySelectorAll("tbody tr")
    ).toHaveLength(1);
    expect(dom.text()).toContain("Jan 2026 (partial month)");
  });
  it("does not mark a complete calendar month partial", async () => {
    period("2026-01-01", "2026-03-01", null);
    work().daily = days("2026-01-01", "2026-03-01");
    await render();
    expect(dom.text()).not.toContain("partial month");
    expect(
      table("Calendar-month activity").querySelectorAll("tbody tr")
    ).toHaveLength(2);
  });
  it("renders a 31-day monthly period as daily", async () => {
    period("2026-03-01", "2026-04-01", 3);
    work().daily = days("2026-03-01", "2026-04-01");
    await render();
    expect(document.querySelectorAll("[data-bucket]")).toHaveLength(31);
    expect(
      table("Daily activity counts").querySelectorAll("tbody tr")
    ).toHaveLength(31);
  });
  it("handles leap day and both DST boundaries as London calendar dates", async () => {
    period("2024-01-01", "2025-01-01", null);
    work().daily = days("2024-01-01", "2025-01-01").map(day => ({
      ...day,
      received: 1,
    }));
    await render();
    expect(
      table("Calendar-month activity").querySelectorAll("tbody tr")
    ).toHaveLength(12);
    const rows = [
      ...table("Calendar-month activity").querySelectorAll("tbody tr"),
    ];
    expect(rows[1].querySelector("td")?.textContent).toBe("29");
    expect(rows[2].querySelector("td")?.textContent).toBe("31");
    expect(rows[9].querySelector("td")?.textContent).toBe("31");
  });
  it.each([undefined, []])(
    "uses Trend unavailable for missing/empty older daily data %s",
    async daily => {
      work().daily = daily;
      await render();
      expect(dom.text()).toContain("Trend unavailable");
      expect(document.querySelector('[role="img"]')).toBeNull();
      expect(domain().textContent).toContain("8 days");
    }
  );
  it("does not invent zero on a sparse daily payload", async () => {
    work().daily!.pop();
    await render();
    expect(dom.text()).toContain("Trend unavailable");
    expect(document.querySelector("[data-bucket]")).toBeNull();
  });
  it("rejects duplicated daily dates despite matching length", async () => {
    work().daily![1].date = work().daily![0].date;
    await render();
    expect(dom.text()).toContain("Trend unavailable");
  });
  it.each(["2026-02-30", "secret"])(
    "rejects invalid daily date %s without echoing it",
    async date => {
      work().daily![0].date = date;
      await render();
      expect(dom.text()).toContain("Trend unavailable");
      expect(dom.text()).not.toContain(date);
    }
  );
  it.each([NaN, -1, Infinity])(
    "rejects invalid chart count %s without treating it as zero",
    async value => {
      work().daily![0].received = value;
      await render();
      expect(dom.text()).toContain("Trend unavailable");
    }
  );
  it("rejects reversed or invalid period dates but keeps queue metrics", async () => {
    period("2026-03-04", "2026-03-01");
    await render();
    expect(dom.text()).toContain("Trend unavailable");
    expect(domain().textContent).toContain("8 days");
  });
  it("hides cached counts and staff during loading", async () => {
    state!.isLoading = true;
    await render();
    expect(dom.text()).toContain("Loading operational trends");
    expect(document.querySelector("table")).toBeNull();
    expect(dom.text()).not.toContain("Alice");
    expect(document.querySelector('[role="status"]')).not.toBeNull();
  });
  it("hides cached counts and raw error strings after an error", async () => {
    state!.error = new Error("SELECT PRIVATE TOKEN");
    await render();
    expect(dom.text()).toContain(
      "Operational trends unavailable. Refresh overview to retry"
    );
    expect(dom.text()).not.toContain("PRIVATE");
    expect(document.querySelector("table")).toBeNull();
  });
  it("distinguishes future periods without claiming queues are zero", async () => {
    state!.data = {
      ...testPortal("workload"),
      status: "unavailable",
      data: null,
      reason: "PERIOD_NOT_STARTED",
    };
    await render();
    expect(dom.text()).toContain("period has not started yet");
    expect(dom.text()).toContain("Current queue data is unavailable");
    expect(dom.text()).not.toContain("Refresh overview to retry");
    expect(document.querySelector("table")).toBeNull();
  });
  it("prioritises load failure over cached future-period reason", async () => {
    state!.data = {
      ...testPortal("workload"),
      status: "unavailable",
      data: null,
      reason: "PERIOD_NOT_STARTED",
    };
    state!.error = new Error("private");
    await render();
    expect(dom.text()).toContain("Refresh overview to retry");
    expect(dom.text()).not.toContain("period has not started yet");
  });
  it("handles missing state, unavailable state and wrong-section payload", async () => {
    state = undefined;
    await render();
    expect(dom.text()).toContain("Operational trends unavailable");
    state = { data: testPortal("academy") as any };
    await render();
    expect(dom.text()).toContain("Operational trends unavailable");
    expect(document.querySelector("table")).toBeNull();
    state = {
      data: {
        ...testPortal("workload"),
        status: "unavailable",
        data: null,
        reason: "SECTION_UNAVAILABLE",
      },
    };
    await render();
    expect(dom.text()).toContain("Refresh overview to retry");
  });
  it("optionally rejects a different year or selected month", async () => {
    await render({ year: 2027 });
    expect(document.querySelector("table")).toBeNull();
    await render({ year: 2026, month: 4 });
    expect(document.querySelector("table")).toBeNull();
    await render({ year: 2026, month: 3 });
    expect(document.querySelector("table")).not.toBeNull();
  });
  it("shows current oldest whole days and elapsed median with dated samples", async () => {
    work().summaries[0].medianTurnaroundHours = 12.5;
    work().summaries[0].turnaroundSampleCount = 4;
    await render();
    expect(domain().textContent).toContain("8 days");
    expect(domain().textContent).toContain("12.5 hours");
    expect(domain().textContent).toContain("4 dated completion samples");
    expect(dom.text()).toContain("not staff hours or an SLA");
  });
  it("preserves legitimate zero oldest age, median and sample count", async () => {
    Object.assign(work().summaries[0], {
      oldestDays: 0,
      medianTurnaroundHours: 0,
      turnaroundSampleCount: 0,
      unassigned: 0,
    });
    await render();
    const cells = domain().querySelectorAll("td");
    expect(cells[2].textContent).toBe("0 days");
    expect(cells[3].textContent).toBe("0 hours0 dated completion samples");
    expect(cells[4].textContent).toBe("0");
  });
  it("does not convert null oldest or turnaround into zero", async () => {
    Object.assign(work().summaries[0], {
      oldestDays: null,
      medianTurnaroundHours: null,
      turnaroundSampleCount: 0,
    });
    await render();
    expect(domain().querySelectorAll("td")[2].textContent).toBe("Unavailable");
    expect(domain().querySelectorAll("td")[3].textContent).toBe(
      "Unavailable0 dated completion samples"
    );
  });
  it("keeps flight current assignment unknown even with a numeric payload", async () => {
    work().summaries.push({
      ...work().summaries[0],
      domain: "flight",
      unassigned: 0,
    });
    await render();
    expect(domain("Flights").querySelectorAll("td")[4].textContent).toBe(
      "Unknown — not tracked"
    );
  });
  it("reports missing per-domain summary as unavailable rather than zero", async () => {
    await render();
    expect(domain("Flights").textContent).toBe("FlightsSummary unavailable");
    expect(domain("Reimbursements").textContent).toBe(
      "ReimbursementsSummary unavailable"
    );
  });
  it.each([
    [7, 5, "More received than completed: 2"],
    [3, 8, "More completed than received: 5"],
    [0, 0, "Received and completed are equal"],
  ] as const)(
    "labels activity gap for %i intake and %i completions correctly",
    async (received, completed, expected) => {
      Object.assign(work().summaries[0], { received, completed });
      await render();
      expect(domain().textContent).toContain(expected);
      expect(dom.text()).not.toContain("Backlog growing");
      expect(dom.text()).toContain("not backlog change");
    }
  );
  it("explains reimbursement operational completion and non-additive reprocessing", async () => {
    await render();
    expect(dom.text()).toContain(
      "Reprocessed is a subset of completed, not additional work"
    );
    expect(dom.text()).toContain("scheduled), not payment or bank settlement");
    expect(dom.text()).toContain("distinct requests per work type");
    expect(dom.text()).toContain("including older intake");
    expect(dom.text()).toContain("Flights count requests, not tickets");
  });
  it("shows incomplete history without leaking raw coverage warnings", async () => {
    await render();
    expect(dom.text()).toContain("Action history coverage is incomplete");
    expect(dom.text()).not.toContain("SECRET PROVIDER ERROR");
    work().historyTrackingReady = true;
    await render();
    expect(dom.text()).not.toContain("Action history coverage is incomplete");
  });
  it("sorts staff alphabetically not by completed count without mutating input", async () => {
    await render();
    const rows = table("Named recorded completions").querySelectorAll(
      "tbody tr"
    );
    expect(rows[0].querySelector("th")?.textContent).toBe("Alice");
    expect(rows[1].querySelector("th")?.textContent).toBe("Zoe");
    expect(work().staff![0].actorName).toBe("Zoe");
    expect(
      [...rows[0].querySelectorAll("td")].map(cell => cell.textContent)
    ).toEqual(["0", "1", "2", "0"]);
  });
  it("labels unknown actor explicitly and preserves zero completion cells", async () => {
    work().staff = [actor(null, "Server label"), actor(1, "Alice")];
    await render();
    expect(dom.text()).toContain("Unknown actor (attribution unknown)");
    expect(dom.text()).not.toContain("Server label");
    expect(dom.text()).toContain("not a productivity ranking or score");
    expect(dom.text()).toContain("do not show current assigned workload");
  });
  it("caps staff to 20 and displays accurate total plus full-report disclosure", async () => {
    work().staff = Array.from({ length: 22 }, (_, i) =>
      actor(i + 1, `Actor ${String(i + 1).padStart(2, "0")}`)
    );
    work().staffTotal = 55;
    await render();
    expect(
      table("Named recorded completions").querySelectorAll("tbody tr")
    ).toHaveLength(20);
    expect(dom.text()).toContain("20 shown of 55");
    expect(dom.text()).toContain("Partial staff list: 20 of 55 actors shown");
    expect(dom.text()).not.toContain("Actor 21");
    expect(document.querySelectorAll("details")[1].open).toBe(false);
  });
  it("retains an explicit unknown actor's staff rows without inferring total", async () => {
    work().staff = [actor(null, "unknown")];
    delete work().staffTotal;
    await render();
    expect(dom.text()).toContain("1 shown · total unavailable");
    expect(dom.text()).not.toContain("of 1 actors");
  });
  it("does not fabricate a total from an inconsistent total field", async () => {
    work().staffTotal = 1;
    await render();
    expect(dom.text()).toContain("2 shown · total unavailable");
  });
  it("labels missing older staff data unavailable without discarding summaries", async () => {
    delete work().staff;
    delete work().staffTotal;
    await render();
    expect(dom.text()).toContain("Staff activity unavailable in this payload");
    expect(dom.text()).not.toContain("No recorded staff activity");
    expect(domain().textContent).toContain("8 days");
  });
  it("distinguishes supplied empty staff data from missing data", async () => {
    work().staff = [];
    work().staffTotal = 0;
    await render();
    expect(dom.text()).toContain("0 shown of 0");
    expect(dom.text()).toContain(
      "No recorded staff activity in the returned rows"
    );
    expect(dom.text()).not.toContain(
      "Staff activity unavailable in this payload"
    );
  });
  it("uses semantic table captions, row headers and responsive overflow", async () => {
    await render();
    for (const node of document.querySelectorAll("table")) {
      expect(node.querySelector("caption")).not.toBeNull();
      expect(node.querySelector('th[scope="row"]')).not.toBeNull();
      expect(node.parentElement?.className).toContain("overflow");
    }
    expect(
      document.querySelector(
        'figure[aria-label="Received versus completed activity"]'
      )
    ).not.toBeNull();
  });
});
