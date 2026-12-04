import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { financialsIncomeFromRecordedSummary } from "./financials-income";
import {
  readSuperAdminMonthlyFinance,
  readSuperAdminRecordedFinance,
  readSuperAdminWeeklyFinance,
  recordedFinanceAsOf,
  superAdminComparisonFinanceRanges,
  superAdminMonthlyFinancePeriods,
  superAdminWeeklyFinancePeriods,
} from "./super-admin-recorded-finance";
import type {
  RecordedCommissionRow,
  RecordedPaymentRow,
} from "./recorded-finance-summary";

const asOf = new Date("2026-12-04T19:12:27.123Z");
const payment = (
  paymentId: string,
  amount: number,
  occurredAt = "2026-11-16T10:00:00Z",
  currency = "GBP"
): RecordedPaymentRow => ({ paymentId, amount, currency, occurredAt });
const line = (
  jlt20: string | null,
  createdAt = "2026-11-16T10:00:00Z",
  currency = "GBP"
): RecordedCommissionRow => ({ jlt20, createdAt, currency });
function readers(
  payments: RecordedPaymentRow[] = [],
  commissions: RecordedCommissionRow[] = []
) {
  return {
    payments: vi.fn(async () => payments),
    commissions: vi.fn(async () => commissions),
  };
}
afterEach(() => vi.useRealTimers());

describe("Super Admin recorded finance adapter — offline evidence only", () => {
  it("shares one union read across selected cards and 12 populated/empty months without currency veto or pound rounding", async () => {
    const copies = payment("PM-NOV", 12001);
    const read = readers(
      [
        copies,
        { ...copies },
        payment("PM-EUR", 9900, undefined, "EUR"),
        payment("PM-OCT", 101, "2026-10-15T10:00:00Z"),
      ],
      [
        line("47.32", undefined, "EUR"),
        line("21560.02"),
        line("12.34", "2026-10-15T10:00:00Z"),
        line("-0.01", "2026-10-15T10:00:00Z"),
      ]
    );
    const report = await readSuperAdminMonthlyFinance(
      { db: null, readers: read },
      "2026-11-01",
      asOf
    );
    expect(report.current.commissionGbp).toBe(21607.34);
    expect(report.current.summary.commission.minor).toBe(2160734);
    expect(report.current.paidOutGbp).toBe(120.01);
    expect(report.current.incomeAfterVat).toEqual(
      financialsIncomeFromRecordedSummary(report.current.summary)
    );
    expect(report.current.incomeAfterVat).toMatchObject({
      available: true,
      gcGrossMinor: 12001,
      gcVatMinor: 2000,
      gcExVatMinor: 10001,
      commissionMinor: 2160734,
      incomeAfterVatMinor: 2170735,
      coverage: "portal_recorded_history_unverified",
      excludedNonGbpPaymentCount: 1,
    });
    expect(report.previous.commissionGbp).toBe(12.33);
    expect(report.previous.paidOutGbp).toBe(1.01);
    expect(report.months[11].finance).toEqual(report.current);
    expect(report.months[10].finance).toEqual(report.previous);
    for (const fn of [read.payments, read.commissions]) {
      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn.mock.calls[0][0]).toEqual([
        {
          from: new Date("2025-12-01T00:00:00Z"),
          to: new Date("2026-12-01T00:00:00Z"),
        },
      ]);
    }
  });
  it("empty recorded GC history is unknown, not £0, without hiding an independently valid retained share", async () => {
    const report = await readSuperAdminMonthlyFinance(
      { db: null, readers: readers([], [line("47.32")]) },
      "2026-11-01",
      asOf
    );
    expect(report.current.paidOutGbp).toBeNull();
    expect(report.current.paymentCount).toBeNull();
    expect(report.current.commissionGbp).toBe(47.32);
    expect(report.current.totalGrossGbp).toBeNull();
    expect(report.current.metadata.gcReason).toBe("no_recorded_payments");
    expect(report.current.incomeAfterVat).toMatchObject({
      available: false,
      incomeAfterVatMinor: null,
    });
  });
  it("commission failure does not erase valid exact GBP paid-out values", async () => {
    const read = readers([payment("PM-1", 12001)]);
    read.commissions.mockRejectedValue(new Error("synthetic private detail"));
    const report = await readSuperAdminMonthlyFinance(
      { db: null, readers: read },
      "2026-11-01",
      asOf
    );
    expect(report.current.paidOutGbp).toBe(120.01);
    expect(report.current.commissionGbp).toBeNull();
    expect(report.current.incomeAfterVat.available).toBe(false);
    expect(report.current.metadata.commissionReason).toBe("unavailable");
    expect(JSON.stringify(report)).not.toContain("synthetic private detail");
  });
  it("GC failure does not erase a valid signed retained share", async () => {
    const read = readers([], [line("-47.32", undefined, "EUR")]);
    read.payments.mockRejectedValue(new Error("offline"));
    const report = await readSuperAdminMonthlyFinance(
      { db: null, readers: read },
      "2026-11-01",
      asOf
    );
    expect(report.current.commissionGbp).toBe(-47.32);
    expect(report.current.paidOutGbp).toBeNull();
  });
  it.each([
    [payment("PM-CONFLICT", 12000), payment("PM-CONFLICT", 12001)],
    [
      payment("PM-CONFLICT", 12000),
      payment("PM-CONFLICT", 12000, "2026-10-16T10:00:00Z"),
    ],
  ])(
    "contradictory payment copies withhold affected periods only",
    async (first, second) => {
      const report = await readSuperAdminMonthlyFinance(
        { db: null, readers: readers([first, second], [line("50.25")]) },
        "2026-11-01",
        asOf
      );
      expect(report.current.paidOutGbp).toBeNull();
      expect(report.current.commissionGbp).toBe(50.25);
      expect(report.current.incomeAfterVat.available).toBe(false);
    }
  );
  it("monthly UK BST boundaries include local midnight and exclude the next month", async () => {
    const p = superAdminMonthlyFinancePeriods("2026-06-01", asOf);
    expect(p.current).toEqual({
      from: new Date("2026-05-31T23:00:00Z"),
      to: new Date("2026-06-30T23:00:00Z"),
    });
    const read = readers(
      [
        payment("PM-BOUNDARY", 101, "2026-05-31T23:00:00Z"),
        payment("PM-MAY", 202, "2026-05-31T22:59:59Z"),
      ],
      [line("47.32", "2026-05-31T23:00:00Z", "EUR")]
    );
    const report = await readSuperAdminMonthlyFinance(
      { db: null, readers: read },
      "2026-06-01",
      asOf
    );
    expect(report.current.paidOutGbp).toBe(1.01);
    expect(report.previous.paidOutGbp).toBe(2.02);
    expect(report.current.commissionGbp).toBe(47.32);
  });
  it("current month uses exact asOf and previous matched elapsed duration, including DST", () => {
    const clock = new Date("2026-04-04T12:34:56.123Z");
    const p = superAdminMonthlyFinancePeriods("2026-04-01", clock);
    expect(p.partial).toBe(true);
    expect(p.current!.to).toEqual(clock);
    expect(p.current!.from.toISOString()).toBe("2026-03-31T23:00:00.000Z");
    expect(p.previous!.to.getTime() - p.previous!.from.getTime()).toBe(
      p.current!.to.getTime() - p.current!.from.getTime()
    );
  });
  it("does not substitute a full previous month when matched elapsed time cannot fit", () => {
    const p = superAdminMonthlyFinancePeriods(
      "2026-03-01",
      new Date("2026-03-31T12:00:00Z")
    );
    expect(p.partial).toBe(true);
    expect(p.previous).toBeNull();
  });
  it("weekly periods and comparisons explicitly use London DST midnight", async () => {
    const p = superAdminWeeklyFinancePeriods(
      "2026-03-23",
      new Date("2026-04-01T12:00:00Z")
    );
    expect(p.current!.from.toISOString()).toBe("2026-03-23T00:00:00.000Z");
    expect(p.current!.to.toISOString()).toBe("2026-03-29T23:00:00.000Z");
    const report = await readSuperAdminWeeklyFinance(
      {
        db: null,
        readers: readers(
          [payment("PM-WEEK", 101, "2026-03-29T22:59:59Z")],
          [line("0.01", "2026-03-29T22:59:59Z")]
        ),
      },
      "2026-03-23",
      new Date("2026-04-01T12:00:00Z")
    );
    expect(report.current.paidOutGbp).toBe(1.01);
    expect(report.current.commissionGbp).toBe(0.01);
    const [range] = superAdminComparisonFinanceRanges(
      [
        {
          start: new Date("2026-06-01T00:00:00Z"),
          end: new Date("2026-07-01T00:00:00Z"),
        },
      ],
      asOf
    );
    expect(range!.from.toISOString()).toBe("2026-05-31T23:00:00.000Z");
  });
  it("uses the same five-minute production asOf as HQ without altering explicit fixture clocks", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(asOf);
    expect(recordedFinanceAsOf().toISOString()).toBe(
      "2026-12-04T19:10:00.000Z"
    );
    const report = await readSuperAdminMonthlyFinance(
      { db: null, readers: readers() },
      "2026-12-01"
    );
    expect(report.asOf).toBe("2026-12-04T19:10:00.000Z");
  });
  it("actual selector DB mock reads just two narrow SELECTs over a merged range without writes", async () => {
    const reads: any[] = [];
    const db: any = {
      insert: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      execute: vi.fn(),
      transaction: vi.fn(),
    };
    db.select = vi.fn((projection: any) => {
      const record = {
        projection: Object.keys(projection),
        table: "",
        where: null as any,
        limit: 0,
      };
      reads.push(record);
      const query: any = {
        from: (table: any) => {
          record.table = getTableName(table);
          return query;
        },
        where: (where: any) => {
          record.where = where;
          return query;
        },
        innerJoin: () => query,
        limit: (limit: number) => {
          record.limit = limit;
          return query;
        },
        then: (resolve: any, reject: any) =>
          Promise.resolve(
            record.table === "gc_payment_events"
              ? [payment("PM-READ", 101)]
              : [line("47.32", undefined, "EUR")]
          ).then(resolve, reject),
      };
      return query;
    });
    const ranges = ["2026-11-01", "2026-11-08"].map((date, i) => ({
      from: new Date(`${date}T00:00:00Z`),
      to: new Date(i ? "2026-12-01T00:00:00Z" : "2026-11-08T00:00:00Z"),
    }));
    const values = await readSuperAdminRecordedFinance({ db }, ranges);
    expect(values[1].commissionGbp).toBe(47.32);
    expect(reads).toHaveLength(2);
    expect(reads.map(r => r.projection)).toEqual([
      ["paymentId", "amount", "currency", "occurredAt"],
      ["jlt20", "createdAt"],
    ]);
    expect(new MySqlDialect().sqlToQuery(reads[0].where).params).toEqual([
      "payments_paid_out",
      "2026-11-01 00:00:00.000",
      "2026-12-01 00:00:00.000",
    ]);
    for (const read of reads) expect(read.limit).toBe(20001);
    for (const method of [
      "insert",
      "update",
      "delete",
      "execute",
      "transaction",
    ])
      expect(db[method]).not.toHaveBeenCalled();
  });
});

describe("actual dashboard recorded-money formatting", () => {
  const source = readFileSync(
    `${process.cwd()}/client/src/pages/admin/SuperAdminDashboard.tsx`,
    "utf8"
  );
  const ast = ts.createSourceFile(
    "SuperAdminDashboard.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  function actualFunction(name: string) {
    const declaration = ast.statements.find(
      node => ts.isFunctionDeclaration(node) && node.name?.text === name
    );
    if (!declaration) throw new Error(`Missing actual formatter ${name}`);
    const javascript = ts.transpileModule(
      `${declaration.getText(ast)}\nmodule.exports = ${name};`,
      {
        compilerOptions: {
          target: ts.ScriptTarget.ES5,
          module: ts.ModuleKind.CommonJS,
        },
      }
    ).outputText;
    const module = { exports: undefined as any };
    new Function("module", javascript)(module);
    return module.exports;
  }
  it("formats exact pennies, signed retained adjustments, legitimate zero and unknown without false amounts", () => {
    const format = actualFunction("fmtRecordedGbp");
    expect(format(21607.34)).toBe("£21,607.34");
    expect(format(120.05)).toBe("£120.05");
    expect(format(-47.32)).toBe("£-47.32");
    expect(format(0)).toBe("£0.00");
    for (const unknown of [null, undefined, NaN, Infinity])
      expect(format(unknown)).toBe("Unavailable");
    expect(actualFunction("recordedComparison")(null, 1)).toBeUndefined();
    expect(actualFunction("recordedComparison")(1, null)).toBeUndefined();
    expect(actualFunction("recordedComparison")(1.01, 0)).toEqual({
      current: 1.01,
      prev: 0,
    });
  });
  it("uses the precise recorded formatter on cards, monthly tables and JLT comparison without changing unrelated MRR", () => {
    for (const field of [
      "ddRevenue.paidOutThisMonthGbp",
      "data.ddRevenue.paidOutThisWeekGbp",
      "financials.jltRevenueThisMonth",
      "data.financials.jltRevenueThisWeek",
      "m.ddPaidOut",
      "m.jltRevenue",
      "totals.jltRevenue",
      "row.jltRevenue",
    ]) {
      expect(source).toContain(`fmtRecordedGbp(${field})`);
      expect(source).not.toContain(`fmtGbp(${field})`);
    }
    expect(source).toContain("fmtGbp(ddRevenue.mrrGbp)");
    expect(source).not.toContain("20% JLT share");
    expect(source).not.toContain("funds have actually landed");
    expect(source).toContain("non-GBP payment");
    expect(source).toContain("Actual retained GBP share");
  });
});
