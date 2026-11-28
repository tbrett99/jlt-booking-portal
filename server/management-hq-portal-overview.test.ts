import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  hqPortalPeriod,
  hqPortalOverviewInput,
  readHqPortalOverview,
} from "./management-hq-portal-overview";
import { staffWorkLondonMidnight } from "../shared/staff-workload-periods";
import { HQ_PORTAL_SECTIONS } from "../shared/management-hq-portal-overview";

vi.mock("./db", () => ({ getDb: vi.fn(), getRawDbPool: vi.fn() }));
vi.mock("./staff-workload-report", () => ({
  getStaffWorkloadSummary: vi.fn(async () => ({
    summaries: [],
    coverage: [],
    historyTrackingReady: true,
    warnings: [],
  })),
}));
vi.mock("./staff-calls-reporting", () => ({
  getStaffCallReport: vi.fn(async () => ({
    counts: {},
    byReason: [],
    warnings: [],
    privateNotes: "not returned",
  })),
}));
vi.mock("./financials-income", () => ({
  readFinancialsIncome: vi.fn(async () => ({
    available: false,
    reason: "unavailable",
    gcGrossMinor: null,
    gcVatMinor: null,
    gcExVatMinor: null,
    commissionMinor: null,
    grossIncomeMinor: null,
    incomeAfterVatMinor: null,
    paymentCount: 0,
  })),
}));
const now = () => new Date("2026-11-28T12:00:00.000Z");
const base = () => ({
  db: {},
  actorId: 47,
  guard: vi.fn(async () => undefined),
  academyInsights: vi.fn(async () => undefined),
  now,
});
const metrics = {
  enrolments: {
    total: 10,
    uniqueLearners: 8,
    assigned: 2,
    inProgress: 4,
    completed: 3,
    waived: 1,
  },
  due: { overdue: 2, dueSoon: 3, dueSoonDays: 7 },
  inactivity: {
    inactive7Plus: 3,
    inactive14Plus: 2,
    inactive30Plus: 1,
    noRecordedActivity: 1,
  },
  assessments: {
    awaitingMarking: 4,
    feedbackPending: 2,
    feedbackAcknowledged: 5,
    supportLocks: 1,
  },
};
function dbWith(results: unknown[][]) {
  let n = 0;
  const db: any = {
    transaction: vi.fn(async (work: any, options: unknown) => work(db)),
    select: vi.fn(() => {
      const result = results[n++];
      const query: any = {
        from: () => query,
        where: () => query,
        innerJoin: () => query,
        groupBy: () => query,
        then: (resolve: any, reject: any) =>
          Promise.resolve(result).then(resolve, reject),
      };
      return query;
    }),
  };
  return db;
}
beforeEach(() => vi.clearAllMocks());
describe("HQ Portal section boundaries", () => {
  it.each(HQ_PORTAL_SECTIONS)(
    "reads only the requested %s section",
    async section => {
      const read = vi.fn(async () => ({ sentinel: section }));
      const other = vi.fn(async () => {
        throw new Error("should not be read");
      });
      const readers = Object.fromEntries(
        HQ_PORTAL_SECTIONS.map(key => [key, key === section ? read : other])
      );
      const options = { ...base(), readers: readers as any };
      const result = await readHqPortalOverview(
        { year: 2026, month: 11, section },
        options
      );
      expect(result.status).toBe("available");
      expect(result.data).toEqual({ sentinel: section });
      expect(read).toHaveBeenCalledOnce();
      expect(other).not.toHaveBeenCalled();
      expect(options.guard).toHaveBeenCalledTimes(3);
    }
  );
  it.each(HQ_PORTAL_SECTIONS)(
    "withholds a failed %s section, never substituting zero",
    async section => {
      const result = await readHqPortalOverview(
        { year: 2026, section },
        {
          ...base(),
          readers: {
            [section]: async () => {
              throw new Error("SQL credential/private-note");
            },
          } as any,
        }
      );
      expect(result).toMatchObject({
        status: "unavailable",
        data: null,
        reason: "SECTION_UNAVAILABLE",
      });
      expect(JSON.stringify(result)).not.toMatch(/credential|private-note/);
    }
  );
  it.each([null, undefined, new Error("revoked")])(
    "latches even a nonstandard authority rejection %s",
    async denial => {
      let calls = 0;
      const guard = async () => {
        if (++calls === 2) throw denial;
      };
      const read = vi.fn(async () => ({ summaries: [] }));
      let rejected = false;
      try {
        await readHqPortalOverview(
          { year: 2026, section: "workload" },
          { ...base(), guard, readers: { workload: read as any } }
        );
      } catch (error) {
        rejected = true;
        expect(error).toBe(denial);
      }
      expect(rejected).toBe(true);
      expect(calls).toBe(3);
    }
  );
  it("does not read a section after opening authority denial", async () => {
    const read = vi.fn();
    await expect(
      readHqPortalOverview(
        { year: 2026, section: "income" },
        {
          ...base(),
          guard: async () => {
            throw new Error("denied");
          },
          readers: { income: read },
        }
      )
    ).rejects.toThrow("denied");
    expect(read).not.toHaveBeenCalled();
  });
  it("withholds oversized section responses", async () => {
    const r = await readHqPortalOverview(
      { year: 2026, section: "workload" },
      {
        ...base(),
        readers: {
          workload: async () => ({ warnings: ["x".repeat(65537)] }) as any,
        },
      }
    );
    expect(r.status).toBe("unavailable");
    expect(r.data).toBeNull();
  });
  it("preserves unknown income rather than making it zero", async () => {
    const r = await readHqPortalOverview(
      { year: 2026, section: "income" },
      base()
    );
    expect(r.status).toBe("available");
    expect(r.data?.incomeAfterVatMinor).toBeNull();
  });
  it("reuses current Academy metrics and strips people, responses and active-time data", async () => {
    const options = {
      ...base(),
      academyInsights: async () => ({
        metrics: { ...metrics, activeTime: { totalSeconds: 99 } },
        learners: [{ email: "private@example.com", answer: "private" }],
      }),
    };
    const r = await readHqPortalOverview(
      { year: 2026, month: 1, section: "academy" },
      options
    );
    expect(r.data).toEqual(metrics);
    expect(JSON.stringify(r)).not.toMatch(/private|activeTime|email/);
  });
  it.each([
    null,
    {},
    { metrics: {} },
    { metrics: { ...metrics, due: { overdue: -1 } } },
  ])("rejects incomplete or malformed Academy metrics", async value => {
    const r = await readHqPortalOverview(
      { year: 2026, section: "academy" },
      { ...base(), academyInsights: async () => value }
    );
    expect(r.status).toBe("unavailable");
  });
  it("uses repeatable-read membership stock and separates mixed currency subscriptions", async () => {
    const db = dbWith([
      [
        { status: "active", count: "5" },
        { status: "paused", count: "2" },
        { status: "cancelled", count: "1" },
      ],
      [{ tier: "first_class", count: "3" }],
      [
        { currency: "GBP", count: "6", total: "29994", invalid: "0" },
        { currency: "EUR", count: "1", total: "5000", invalid: "0" },
      ],
      [{ count: "2" }],
    ]);
    const r = await readHqPortalOverview(
      { year: 2026, section: "membership" },
      { ...base(), db }
    );
    expect(r.data).toMatchObject({
      active: 5,
      paused: 2,
      inNotice: 0,
      cancelled: 1,
      activeSubscriptions: 7,
      activeGbpSubscriptions: 6,
      activeGbpSubscriptionMinor: 29994,
      otherActiveSubscriptions: 1,
      accountsWithPaymentFailures: 2,
    });
    expect(db.transaction.mock.calls[0][1]).toEqual({
      isolationLevel: "repeatable read",
    });
  });
  it.each([null, undefined, "-1", "1.5", "9007199254740992"])(
    "unknown/malformed subscription amount %s stays unavailable",
    async total => {
      const db = dbWith([
        [],
        [],
        [{ currency: "GBP", count: "1", total, invalid: "0" }],
        [{ count: "0" }],
      ]);
      const r = await readHqPortalOverview(
        { year: 2026, section: "membership" },
        { ...base(), db }
      );
      expect(r.data?.activeGbpSubscriptionMinor).toBeNull();
    }
  );
  it("successfully empty membership queries are genuine zero", async () => {
    const r = await readHqPortalOverview(
      { year: 2026, section: "membership" },
      { ...base(), db: dbWith([[], [], [], [{ count: "0" }]]) }
    );
    expect(r.data).toMatchObject({
      active: 0,
      activeSubscriptions: 0,
      activeGbpSubscriptionMinor: 0,
    });
  });
  it("recruitment counts event-dated submissions and recorded Won prospects without a conversion ratio", async () => {
    const r = await readHqPortalOverview(
      { year: 2026, month: 11, section: "recruitment" },
      {
        ...base(),
        db: dbWith([
          [{ count: "9" }],
          [{ count: "4" }],
          [{ count: "2" }],
          [{ stage: "new_enquiry", count: "20" }],
          [{ source: "TikTok", count: "6" }],
        ]),
      }
    );
    expect(r.data).toEqual({
      enquiries: 9,
      applicationSubmissions: 4,
      recordedWonProspects: 2,
      currentPipeline: [{ stage: "new_enquiry", count: 20 }],
      enquirySources: [{ source: "TikTok", count: 6 }],
    });
    expect(JSON.stringify(r.data)).not.toMatch(/conversion|rate/);
  });
});
describe("HQ calendar period contract", () => {
  it.each(Array.from({ length: 12 }, (_, i) => i + 1))(
    "returns exclusive London boundaries for month %s",
    month => {
      const p = hqPortalPeriod({ year: 2026, month });
      expect(p.rangeStart).toBe(`2026-${String(month).padStart(2, "0")}-01`);
      expect(staffWorkLondonMidnight(p.rangeEnd).getTime()).toBeGreaterThan(
        staffWorkLondonMidnight(p.rangeStart).getTime()
      );
    }
  );
  it("includes leap day in the annual range", () => {
    const p = hqPortalPeriod({ year: 2028 });
    expect(p.rangeStart).toBe("2028-01-01");
    expect(p.rangeEnd).toBe("2029-01-01");
  });
  it("uses London DST boundaries, not server timezone midnight", () => {
    const p = hqPortalPeriod({ year: 2026, month: 7 });
    expect(staffWorkLondonMidnight(p.rangeStart).toISOString()).toBe(
      "2026-06-30T23:00:00.000Z"
    );
  });
  it.each([
    { year: 1999 },
    { year: 2101 },
    { year: 2026, month: 0 },
    { year: 2026, month: 13 },
    { year: 2026, yearEnd: 2090 },
    { year: 2026, section: "private" },
  ])("rejects invalid input %j", input => {
    expect(
      hqPortalOverviewInput.safeParse({ section: "workload", ...input }).success
    ).toBe(false);
  });
});
