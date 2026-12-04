import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type {
  RecordedPaymentRow,
  RecordedCommissionRow,
} from "./recorded-finance-summary";
const state = vi.hoisted(() => ({ getDb: vi.fn(), staff: false }));
vi.mock("./db", () => ({ getDb: state.getDb }));
vi.mock("./business-staff-access", async importOriginal => ({
  ...(await importOriginal<typeof import("./business-staff-access")>()),
  getBusinessStaffAuthority: vi.fn(async () => ({
    managed: false,
    active: false,
    owner: null,
    membership: null,
    orbitReady: false,
    orbitNotice: "Offline fixture",
  })),
}));
import { superAdminRouter } from "./super-admin-router";
const payments: RecordedPaymentRow[] = [
  {
    paymentId: "PM-NOV",
    amount: 12005,
    currency: "GBP",
    occurredAt: "2026-11-16T12:00:00Z",
  },
  {
    paymentId: "PM-NOV",
    amount: 12005,
    currency: "GBP",
    occurredAt: "2026-11-16T12:00:00Z",
  },
  {
    paymentId: "PM-EUR",
    amount: 99999,
    currency: "EUR",
    occurredAt: "2026-11-16T12:00:00Z",
  },
  {
    paymentId: "PM-OCT",
    amount: 6001,
    currency: "GBP",
    occurredAt: "2026-10-14T12:00:00Z",
  },
];
const commissions: RecordedCommissionRow[] = [
  { jlt20: "21560.02", currency: "GBP", createdAt: "2026-11-16T12:00:00Z" },
  { jlt20: "47.32", currency: "EUR", createdAt: "2026-11-16T12:00:00Z" },
  { jlt20: "100.01", currency: "USD", createdAt: "2026-10-14T12:00:00Z" },
];
function fixture(
  paymentRows = payments,
  commissionRows = commissions,
  failedSource?: "payments" | "commissions"
) {
  const reads: Array<{
    projection: string[];
    table: string;
    where: any;
    limit: number;
  }> = [];
  const db: any = {
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    transaction: vi.fn(),
    execute: vi.fn(async (query: any) => {
      const text = new MySqlDialect().sqlToQuery(query).sql;
      if (text.includes("payments_paid_out") || /SUM\(jlt20\)/i.test(text))
        throw new Error("Legacy financial aggregation must not execute");
      return [[], []];
    }),
  };
  db.select = vi.fn((projection: any) => {
    const read = {
      projection: Object.keys(projection),
      table: "",
      where: null as any,
      limit: 0,
    };
    reads.push(read);
    const query: any = {
      from: (table: any) => {
        read.table = getTableName(table);
        return query;
      },
      where: (where: any) => {
        read.where = where;
        return query;
      },
      innerJoin: () => query,
      leftJoin: () => query,
      orderBy: () => query,
      groupBy: () => query,
      limit: (limit: number) => {
        read.limit = limit;
        return query;
      },
      then: (resolve: any, reject: any) => {
        let rows: any[] = [];
        const paymentRead = read.projection.includes("paymentId"),
          commissionRead = read.projection.includes("jlt20");
        if (
          (paymentRead && failedSource === "payments") ||
          (commissionRead && failedSource === "commissions")
        )
          return Promise.reject(
            new Error("Private offline source diagnostic")
          ).then(resolve, reject);
        if (paymentRead || commissionRead) {
          const params = new MySqlDialect()
            .sqlToQuery(read.where)
            .params.filter(
              (value: any) =>
                typeof value === "string" && /^\d{4}-\d{2}-\d{2} /.test(value)
            ) as string[];
          rows = (paymentRead ? paymentRows : commissionRows).filter(
            (row: any) => {
              const at = new Date(
                paymentRead ? row.occurredAt : row.createdAt
              ).getTime();
              for (let i = 0; i < params.length; i += 2) {
                const from = Date.parse(params[i].replace(" ", "T") + "Z"),
                  to = Date.parse(params[i + 1].replace(" ", "T") + "Z");
                if (at >= from && at < to) return true;
              }
              return false;
            }
          );
        }
        if (
          read.table === "users" &&
          read.projection.includes("role") &&
          state.staff
        )
          rows = [
            { id: 47, name: "Offline administrator", role: "super_admin" },
          ];
        if (
          read.table === "gc_subscriptions" &&
          read.projection.includes("totalAmountPence")
        )
          rows = [{ count: 3, totalAmountPence: 12345 }];
        return Promise.resolve(rows).then(resolve, reject);
      },
    };
    return query;
  });
  state.getDb.mockResolvedValue(db);
  return { db, reads };
}
function caller(role: string | null = "super_admin") {
  return superAdminRouter.createCaller({
    user: role
      ? { id: 47, role, isActive: true, portalStatus: "active" }
      : null,
    req: {},
    res: {},
  } as any);
}
function assertReadOnlyUnion(
  db: any,
  reads: ReturnType<typeof fixture>["reads"]
) {
  expect(
    reads.filter(read => read.projection.includes("paymentId"))
  ).toHaveLength(1);
  expect(reads.filter(read => read.projection.includes("jlt20"))).toHaveLength(
    1
  );
  for (const read of reads.filter(
    read =>
      read.projection.includes("paymentId") || read.projection.includes("jlt20")
  ))
    expect(read.limit).toBe(20001);
  for (const method of ["insert", "update", "delete", "transaction"])
    expect(db[method]).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
}
beforeEach(() => {
  state.getDb.mockReset();
  state.staff = false;
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-04T19:12:27Z"));
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network prohibited in offline router regression");
    })
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("actual Super Admin recorded-finance router — offline DB fixtures", () => {
  it.each([false, true])(
    "weekly staff branch %s shares exact paid-out, retained, and combined card evidence",
    async staff => {
      state.staff = staff;
      const { db, reads } = fixture();
      const report = await caller().weeklyStats({ weekStart: "2026-11-16" });
      expect(report.ddRevenue.paidOutThisWeekGbp).toBe(120.05);
      expect(report.ddRevenue.paymentsPaidOutThisWeek).toBe(1);
      expect(report.ddRevenue.mrrGbp).toBe(123); // unrelated legacy MRR unchanged
      expect(report.financials.jltRevenueThisWeek).toBe(21607.34);
      expect(report.financials.totalIncomeThisWeek).toBe(21727.39);
      expect(report.financials.incomeAfterVat).toMatchObject({
        available: true,
        commissionMinor: 2160734,
        gcGrossMinor: 12005,
        gcVatMinor: 2001,
        incomeAfterVatMinor: 2170738,
        excludedNonGbpPaymentCount: 1,
      });
      expect(report.financials.recordedFinance).toMatchObject({
        coverage: "portal_recorded_history_unverified",
        asOf: "2026-12-04T19:10:00.000Z",
      });
      assertReadOnlyUnion(db, reads);
    }
  );
  it("monthly selected cards, previous comparison, chart and table use the same union aggregates", async () => {
    const { db, reads } = fixture();
    const report = await caller().monthlyStats({ monthStart: "2026-11-01" });
    expect(report.financials.jltRevenueThisMonth).toBe(21607.34);
    expect(report.financials.jltRevenuePrevMonth).toBe(100.01);
    expect(report.ddRevenue.paidOutThisMonthGbp).toBe(120.05);
    expect(report.ddRevenue.paidOutPrevMonthGbp).toBe(60.01);
    expect(report.monthlyTrend[11]).toMatchObject({
      month: "Nov 26",
      ddPaidOut: 120.05,
      jltRevenue: 21607.34,
    });
    expect(report.monthlyTrend[10]).toMatchObject({
      month: "Oct 26",
      ddPaidOut: 60.01,
      jltRevenue: 100.01,
    });
    expect(report.monthlyTrend[0].ddPaidOut).toBeNull();
    assertReadOnlyUnion(db, reads);
  });
  it("empty GC evidence leaves recorded commission independent, and no combined total is invented", async () => {
    const { db, reads } = fixture([]);
    const report = await caller().monthlyStats({ monthStart: "2026-11-01" });
    expect(report.financials.jltRevenueThisMonth).toBe(21607.34);
    expect(report.ddRevenue.paidOutThisMonthGbp).toBeNull();
    expect(report.ddRevenue.paidOutThisMonthCount).toBeNull();
    expect(report.financials.totalIncomeThisMonth).toBeNull();
    expect(report.financials.incomeAfterVat).toMatchObject({
      available: false,
      incomeAfterVatMinor: null,
      recordedReason: "no_recorded_payments",
    });
    assertReadOnlyUnion(db, reads);
  });
  it.each(["payments", "commissions"] as const)(
    "isolates actual-router %s source failure without a fallback or leaked diagnostic",
    async source => {
      const { db, reads } = fixture(payments, commissions, source);
      const report = await caller().monthlyStats({ monthStart: "2026-11-01" });
      expect(report.financials.incomeAfterVat.available).toBe(false);
      expect(report.financials.jltRevenueThisMonth).toBe(
        source === "commissions" ? null : 21607.34
      );
      expect(report.ddRevenue.paidOutThisMonthGbp).toBe(
        source === "payments" ? null : 120.05
      );
      expect(JSON.stringify(report)).not.toContain(
        "Private offline source diagnostic"
      );
      assertReadOnlyUnion(db, reads);
    }
  );
  it("conflicting duplicate payment does not contaminate valid prior-month chart or commission", async () => {
    fixture([...payments, { ...payments[0], amount: 12006 }]);
    const report = await caller().monthlyStats({ monthStart: "2026-11-01" });
    expect(report.ddRevenue.paidOutThisMonthGbp).toBeNull();
    expect(report.monthlyTrend[10].ddPaidOut).toBe(60.01);
    expect(report.financials.jltRevenueThisMonth).toBe(21607.34);
  });
  it("current month stops at HQ's five-minute asOf with matched previous elapsed comparison", async () => {
    const rows = [
      ...payments,
      {
        paymentId: "PM-CUTOFF",
        amount: 101,
        currency: "GBP",
        occurredAt: "2026-12-04T19:09:59Z",
      },
      {
        paymentId: "PM-FUTURE",
        amount: 99999,
        currency: "GBP",
        occurredAt: "2026-12-04T19:10:00Z",
      },
    ];
    fixture(rows);
    const report = await caller().monthlyStats({ monthStart: "2026-12-01" });
    expect(report.ddRevenue.paidOutThisMonthGbp).toBe(1.01);
    expect(report.ddRevenue.paidOutPrevMonthGbp).toBeNull(); // November 16 is outside matched elapsed window
    expect(report.financials.recordedFinance).toMatchObject({
      partial: true,
      to: "2026-12-04T19:10:00.000Z",
    });
    expect(report.monthlyTrend[11]).toMatchObject({
      ddPaidOut: 1.01,
      partial: true,
    });
  });
  it.each(["ddPaidOut", "jltRevenue"] as const)(
    "13-week %s endpoint reads evidence once instead of one SUM per week",
    async metric => {
      const { db, reads } = fixture();
      const report = await caller().weeklyTrend({ metric });
      const november = report.find(row => row.week === "16 Nov")!;
      expect(november.value).toBe(metric === "ddPaidOut" ? 120.05 : 21607.34);
      expect(report).toHaveLength(13);
      expect(db.execute).not.toHaveBeenCalled();
      assertReadOnlyUnion(db, reads);
    }
  );
  it.each(["monthly", "weekly"] as const)(
    "%s performance JLT uses the same exact retained share and UK periods",
    async cadence => {
      const { db, reads } = fixture();
      const report = await caller().performanceComparison({
        year: 2026,
        cadence,
      });
      expect(report.yearToDate.jltRevenue).toBe(21707.35);
      const november = report.rows.find(
        row =>
          row.periodStart ===
          (cadence === "monthly" ? "2026-11-01" : "2026-11-16")
      )!;
      expect(november.jltRevenue).toBe(21607.34);
      expect(report.recordedFinance.coverage).toBe(
        "portal_recorded_history_unverified"
      );
      const july = report.rows.find(
        row =>
          row.periodStart ===
          (cadence === "monthly" ? "2026-07-01" : "2026-07-06")
      )!;
      expect(july.recordedFinance.from).toBe(
        cadence === "monthly"
          ? "2026-06-30T23:00:00.000Z"
          : "2026-07-05T23:00:00.000Z"
      );
      assertReadOnlyUnion(db, reads);
    }
  );
  it("actual monthly router allocates UK BST midnight to the same month as HQ", async () => {
    fixture(
      [
        {
          paymentId: "PM-JULY",
          amount: 202,
          currency: "GBP",
          occurredAt: "2026-07-31T22:59:59Z",
        },
        {
          paymentId: "PM-AUGUST",
          amount: 101,
          currency: "GBP",
          occurredAt: "2026-07-31T23:00:00Z",
        },
      ],
      [{ jlt20: "47.32", currency: "EUR", createdAt: "2026-07-31T23:00:00Z" }]
    );
    const report = await caller().monthlyStats({ monthStart: "2026-08-01" });
    expect(report.ddRevenue.paidOutThisMonthGbp).toBe(1.01);
    expect(report.ddRevenue.paidOutPrevMonthGbp).toBe(2.02);
    expect(report.financials.jltRevenueThisMonth).toBe(47.32);
    expect(report.monthlyTrend[11]).toMatchObject({
      ddPaidOut: 1.01,
      jltRevenue: 47.32,
    });
    expect(report.financials.recordedFinance.from).toBe(
      "2026-07-31T23:00:00.000Z"
    );
  });
  it.each([null, "admin", "agent"])(
    "role %s is rejected on all reporting endpoints before DB reads",
    async role => {
      const { db } = fixture();
      for (const call of [
        () => caller(role).weeklyStats({ weekStart: "2026-11-16" }),
        () => caller(role).monthlyStats({ monthStart: "2026-11-01" }),
        () => caller(role).weeklyTrend({ metric: "jltRevenue" }),
        () =>
          caller(role).performanceComparison({
            year: 2026,
            cadence: "monthly",
          }),
      ])
        await expect(call()).rejects.toMatchObject({
          code: role ? "FORBIDDEN" : "UNAUTHORIZED",
        });
      expect(db.select).not.toHaveBeenCalled();
      expect(db.execute).not.toHaveBeenCalled();
    }
  );
});
