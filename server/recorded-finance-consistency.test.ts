import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { readHqPortalFinance } from "./management-hq-portal-finance";
import { readSuperAdminMonthlyFinance } from "./super-admin-recorded-finance";
import { financialsIncomeFromRecordedSummary } from "./financials-income";
import type {
  RecordedFinanceRange,
  RecordedPaymentRow,
  RecordedCommissionRow,
} from "./recorded-finance-summary";
import { financeView } from "../client/src/components/management-hq/portal-first/adapters";

const asOf = new Date("2026-12-04T18:25:00.000Z");
const payments: RecordedPaymentRow[] = [
  {
    paymentId: "nov-gbp-a",
    amount: 12005,
    currency: "GBP",
    occurredAt: "2026-11-12T10:00:00Z",
  },
  {
    paymentId: "nov-gbp-a",
    amount: 12005,
    currency: "GBP",
    occurredAt: "2026-11-12T10:00:00Z",
  },
  {
    paymentId: "nov-gbp-b",
    amount: 12005,
    currency: "GBP",
    occurredAt: "2026-11-14T10:00:00Z",
  },
  {
    paymentId: "nov-eur",
    amount: 99999,
    currency: "EUR",
    occurredAt: "2026-11-18T10:00:00Z",
  },
  {
    paymentId: "oct-gbp",
    amount: 6001,
    currency: "GBP",
    occurredAt: "2026-10-12T10:00:00Z",
  },
  {
    paymentId: "july-bst",
    amount: 101,
    currency: "GBP",
    occurredAt: "2026-07-31T23:00:00Z",
  },
];
// Synthetic reconciliation fixture only: these are not observed production totals.
// The raw CSV EUR label does NOT denominate the already-recorded GBP JLT share.
const commissions: RecordedCommissionRow[] = [
  { jlt20: "21560.02", currency: "GBP", createdAt: "2026-11-12T10:00:00Z" },
  { jlt20: "47.32", currency: "EUR", createdAt: "2026-11-12T10:00:00Z" },
  { jlt20: "100.01", currency: "USD", createdAt: "2026-10-12T10:00:00Z" },
];
function inRanges(at: Date | string, ranges: readonly RecordedFinanceRange[]) {
  const time = new Date(at).getTime();
  return ranges.some(
    range => time >= range.from.getTime() && time < range.to.getTime()
  );
}
function readers(paymentRows = payments, commissionRows = commissions) {
  return {
    payments: vi.fn(async (ranges: readonly RecordedFinanceRange[]) =>
      paymentRows
        .filter(row => inRanges(row.occurredAt, ranges))
        .map(row => ({ ...row }))
    ),
    commissions: vi.fn(async (ranges: readonly RecordedFinanceRange[]) =>
      commissionRows
        .filter(row => inRanges(row.createdAt, ranges))
        .map(row => ({ ...row }))
    ),
  };
}
async function reports(monthStart: string, inputReaders = readers()) {
  const hq = await readHqPortalFinance(
    { year: 2026 },
    { db: null, guard: async () => {}, now: () => asOf, readers: inputReaders }
  );
  const adminReaders = {
    payments: vi.fn(inputReaders.payments),
    commissions: vi.fn(inputReaders.commissions),
  };
  const admin = await readSuperAdminMonthlyFinance(
    { db: null, readers: adminReaders },
    monthStart,
    asOf
  );
  return { hq, admin };
}
beforeEach(() =>
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network is prohibited in recorded-finance tests");
    })
  )
);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("shared recorded-finance cross-surface reconciliation", () => {
  it.each(["2026-11-01", "2026-10-01"])(
    "reconciles exact card, chart, table and combined-income values for %s",
    async monthStart => {
      const { hq, admin } = await reports(monthStart);
      const month = Number(monthStart.slice(5, 7)),
        hqMonth = hq.months[month - 1];
      expect(admin.current.metadata.from).toBe(hqMonth.from);
      expect(admin.current.metadata.to).toBe(hqMonth.to);
      expect(admin.current.summary.gc.grossMinor).toBe(hqMonth.gcGrossMinor);
      expect(admin.current.summary.gc.vatMinor).toBe(hqMonth.gcVatMinor);
      expect(admin.current.summary.gc.exVatMinor).toBe(hqMonth.gcExVatMinor);
      expect(admin.current.summary.commission.minor).toBe(
        hqMonth.commissionMinor
      );
      expect(admin.current.incomeAfterVat).toEqual(
        financialsIncomeFromRecordedSummary(admin.current.summary)
      );
      const trend = admin.months[admin.months.length - 1].finance;
      expect(trend.paidOutGbp).toBe(admin.current.paidOutGbp);
      expect(trend.commissionGbp).toBe(admin.current.commissionGbp);
      const view = financeView(hq, 2026, month)!;
      expect(Number(view.months[month - 1].goCardless)).toBe(
        admin.current.paidOutGbp
      );
      expect(Number(view.months[month - 1].remittance)).toBe(
        admin.current.commissionGbp
      );
      if (month === 11) {
        expect(hqMonth.commissionMinor).toBe(2160734);
        expect(hqMonth.gcGrossMinor).toBe(24010);
        expect(hqMonth.gcVatMinor).toBe(4002);
        expect(hqMonth.paymentCount).toBe(2);
        expect(hqMonth.excludedNonGbpPaymentCount).toBe(1);
        expect(view.months[10].remittance).toBe("21607.34");
        expect(view.months[10].remittanceByCurrency).toBeUndefined();
      }
      expect(fetch).not.toHaveBeenCalled();
    }
  );
  it("uses the same explicit BST boundary: 23:00 UTC on 31 July belongs to August", async () => {
    const { hq, admin } = await reports("2026-08-01");
    expect(hq.months[7].from).toBe("2026-07-31T23:00:00.000Z");
    expect(hq.months[7].gcGrossMinor).toBe(101);
    expect(hq.months[6].gcGrossMinor).toBeNull();
    expect(admin.current.summary.gc.grossMinor).toBe(101);
    expect(admin.current.metadata.from).toBe(hq.months[7].from);
  });
  it("retains commission independently when no saved GC payment exists rather than inventing zero income", async () => {
    const { hq, admin } = await reports("2026-11-01", readers([]));
    expect(hq.months[10].gcReason).toBe("no_recorded_payments");
    expect(admin.current.metadata.gcReason).toBe("no_recorded_payments");
    expect(admin.current.paidOutGbp).toBeNull();
    expect(hq.months[10].commissionMinor).toBe(2160734);
    expect(admin.current.summary.commission.minor).toBe(2160734);
    expect(admin.current.incomeAfterVat.available).toBe(false);
  });
  it("isolates a conflicting November payment without erasing October or remittance", async () => {
    const rows = [...payments, { ...payments[0], amount: 12006 }];
    const { hq, admin } = await reports("2026-11-01", readers(rows));
    expect(hq.months[10].gcReason).toBe("conflicting_payment_evidence");
    expect(admin.current.metadata.gcReason).toBe(
      "conflicting_payment_evidence"
    );
    expect(admin.current.paidOutGbp).toBeNull();
    expect(hq.months[9].gcGrossMinor).toBe(6001);
    expect(hq.months[10].commissionMinor).toBe(
      admin.current.summary.commission.minor
    );
  });
  it("preserves identical partial-month cutoffs and reports no invented current-month payments", async () => {
    const { hq, admin } = await reports("2026-12-01");
    expect(admin.current.metadata.from).toBe(hq.months[11].from);
    expect(admin.current.metadata.to).toBe(hq.months[11].to);
    expect(admin.current.metadata.to).toBe(asOf.toISOString());
    expect(admin.partial).toBe(true);
    expect(admin.current.metadata.gcReason).toBe(hq.months[11].gcReason);
  });
  it("reads each source once per request across the whole reporting period union", async () => {
    const local = readers();
    await readHqPortalFinance(
      { year: 2026 },
      { db: null, guard: async () => {}, now: () => asOf, readers: local }
    );
    expect(local.payments).toHaveBeenCalledTimes(1);
    expect(local.commissions).toHaveBeenCalledTimes(1);
    local.payments.mockClear();
    local.commissions.mockClear();
    await readSuperAdminMonthlyFinance(
      { db: null, readers: local },
      "2026-11-01",
      asOf
    );
    expect(local.payments).toHaveBeenCalledTimes(1);
    expect(local.commissions).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(["payments", "commissions"] as const)(
    "keeps the unaffected source consistent after a %s outage",
    async source => {
      const local = readers();
      local[source].mockRejectedValue(
        new Error("Private source diagnostic must not appear")
      );
      const { hq, admin } = await reports("2026-11-01", local);
      const month = hq.months[10];
      expect(admin.current.metadata.gcStatus).toBe(month.gcStatus);
      expect(admin.current.metadata.commissionStatus).toBe(
        month.commissionStatus
      );
      expect(admin.current.summary.gc.grossMinor).toBe(month.gcGrossMinor);
      expect(admin.current.summary.commission.minor).toBe(
        month.commissionMinor
      );
      expect(
        source === "payments" ? month.commissionMinor : month.gcGrossMinor
      ).not.toBeNull();
      expect(admin.current.incomeAfterVat.available).toBe(false);
      expect(JSON.stringify({ hq, admin })).not.toContain(
        "Private source diagnostic"
      );
    }
  );
  it("enforces supplied authority on both actual consumer paths before source work", async () => {
    const local = readers(),
      denial = new Error("denied"),
      guard = vi.fn(async () => {
        throw denial;
      });
    await expect(
      readHqPortalFinance(
        { year: 2026 },
        { db: null, guard, now: () => asOf, readers: local }
      )
    ).rejects.toBe(denial);
    await expect(
      readSuperAdminMonthlyFinance(
        { db: null, guard, readers: local },
        "2026-11-01",
        asOf
      )
    ).rejects.toBe(denial);
    expect(local.payments).not.toHaveBeenCalled();
    expect(local.commissions).not.toHaveBeenCalled();
  });
  it("has no overview provider fetch and wires Super Admin to the common recorded source", () => {
    const hq = readFileSync(
      `${process.cwd()}/server/management-hq-portal-finance.ts`,
      "utf8"
    );
    const admin = readFileSync(
      `${process.cwd()}/server/super-admin-router.ts`,
      "utf8"
    );
    expect(hq).toContain('from "./recorded-finance-summary"');
    expect(hq).not.toContain("readHqGoCardless");
    expect(hq).not.toContain("options.gocardless");
    expect(admin).toContain("readSuperAdminMonthlyFinance");
    expect(admin).toContain("readSuperAdminWeeklyFinance");
  });
});
