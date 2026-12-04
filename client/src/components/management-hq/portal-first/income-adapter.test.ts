import { describe, expect, it } from "vitest";
import { createHqPortalFinanceResult } from "@shared/management-hq-portal-finance";
import { financeView } from "./adapters";

function source() {
  const raw = createHqPortalFinanceResult(
    { year: 2026 },
    new Date("2026-12-04T19:45:00.000Z")
  );
  raw.gcSource = "portal_recorded_payments";
  raw.gcCoverage = "recorded_history_unverified";
  const row = raw.months[10];
  Object.assign(row, {
    status: "available",
    reason: null,
    gcStatus: "available",
    gcReason: null,
    commissionStatus: "available",
    commissionReason: null,
    gcGrossMinor: 12005,
    gcVatMinor: 2001,
    gcExVatMinor: 10004,
    commissionMinor: 2160734,
    incomeAfterVatMinor: 2170738,
    paymentCount: 1,
    yearToDate: {
      status: "available",
      reason: null,
      gcStatus: "available",
      gcReason: null,
      commissionStatus: "available",
      commissionReason: null,
      from: "2026-01-01T00:00:00.000Z",
      to: row.to,
      gcGrossMinor: 18006,
      gcVatMinor: 3001,
      gcExVatMinor: 15005,
      commissionMinor: 2170735,
      incomeAfterVatMinor: 2185740,
      paymentCount: 2,
    },
  });
  return raw;
}

describe("HQ server-certified income adapter", () => {
  it("keeps monthly net income and running totals exact without adding gross payouts", () => {
    const view = financeView(source(), 2026, 11)!;
    expect(view.months[10]).toMatchObject({
      goCardless: "120.05",
      goCardlessVat: "20.01",
      goCardlessExVat: "100.04",
      remittance: "21607.34",
      incomeAfterVat: "21707.38",
      yearToDate: {
        from: "2026-01-01T00:00:00.000Z",
        toExclusive: "2026-12-01T00:00:00.000Z",
        goCardless: "180.06",
        goCardlessVat: "30.01",
        goCardlessExVat: "150.05",
        remittance: "21707.35",
        incomeAfterVat: "21857.40",
      },
    });
    expect(view.recordedHistoryUnverified).toBe(true);
  });

  it("does not invent a total for older gross-only responses", () => {
    const raw = source();
    delete raw.months[10].incomeAfterVatMinor;
    delete raw.months[10].yearToDate;
    expect(financeView(raw, 2026, 11)!.months[10].incomeAfterVat).toBeNull();
    expect(financeView(raw, 2026, 11)!.months[10].yearToDate).toBeUndefined();
  });

  it.each(["from", "to"] as const)(
    "rejects a mismatched cumulative %s instead of carrying another period's total",
    field => {
      const raw = source();
      raw.months[10].yearToDate![field] = "2025-01-01T00:00:00.000Z";
      expect(financeView(raw, 2026, 11)!.months[10].yearToDate).toBeUndefined();
      expect(financeView(raw, 2026, 11)!.months[10].incomeAfterVat).toBe(
        "21707.38"
      );
    }
  );

  it("rejects stale amounts on a future month's null cutoff", () => {
    const raw = source();
    const future = createHqPortalFinanceResult(
      { year: 2027 },
      new Date("2026-12-04T19:45:00.000Z")
    );
    Object.assign(future.months[10], raw.months[10], {
      from: "2027-11-01T00:00:00.000Z",
      to: null,
      period: "not_started",
    });
    expect(financeView(future, 2027, 11)!.months[10].incomeAfterVat).toBeNull();
    expect(
      financeView(future, 2027, 11)!.months[10].yearToDate
    ).toBeUndefined();
  });

  it("rejects a monthly cutoff beyond the response's as-of time", () => {
    const raw = source();
    raw.asOf = "2026-11-15T00:00:00.000Z";
    const row = financeView(raw, 2026, 11)!.months[10];
    expect(row.incomeAfterVat).toBeNull();
    expect(row.yearToDate).toBeUndefined();
  });

  it("rejects a monthly start that does not match its London calendar month", () => {
    const raw = source();
    raw.months[10].from = "2026-10-31T23:00:00.000Z";
    expect(financeView(raw, 2026, 11)!.months[10].incomeAfterVat).toBeNull();
  });

  it.each(["gc", "commission"] as const)(
    "never resurrects a populated cumulative total when the %s source is withheld",
    failed => {
      const raw = source();
      Object.assign(raw.months[10].yearToDate!, {
        status: "unavailable",
        [`${failed}Status`]: "unavailable",
      });
      const row = financeView(raw, 2026, 11)!.months[10].yearToDate!;
      expect(row.incomeAfterVat).toBeNull();
      expect(failed === "gc" ? row.goCardlessExVat : row.remittance).toBeNull();
      expect(
        failed === "gc" ? row.remittance : row.goCardlessExVat
      ).not.toBeNull();
    }
  );

  it.each([null, NaN, Number.MAX_SAFE_INTEGER + 1, "2185740"])(
    "withholds invalid cumulative minor value %s without a UI fallback",
    value => {
      const raw = source();
      (raw.months[10].yearToDate! as any).incomeAfterVatMinor = value;
      expect(
        financeView(raw, 2026, 11)!.months[10].yearToDate!.incomeAfterVat
      ).toBeNull();
    }
  );

  it("retains genuine zero and signed income adjustments exactly", () => {
    const raw = source();
    Object.assign(raw.months[10], {
      gcGrossMinor: 0,
      gcVatMinor: 0,
      gcExVatMinor: 0,
      commissionMinor: 0,
      incomeAfterVatMinor: 0,
    });
    Object.assign(raw.months[10].yearToDate!, {
      commissionMinor: -20000,
      incomeAfterVatMinor: -4995,
    });
    const row = financeView(raw, 2026, 11)!.months[10];
    expect(row.incomeAfterVat).toBe("0.00");
    expect(row.yearToDate!.remittance).toBe("-200.00");
    expect(row.yearToDate!.incomeAfterVat).toBe("-49.95");
  });

  it("rejects another reporting year and duplicate month identities", () => {
    const raw = source();
    expect(financeView(raw, 2027, 11)).toBeUndefined();
    raw.months[0].month = 11;
    expect(financeView(raw, 2026, 11)).toBeUndefined();
  });
});
