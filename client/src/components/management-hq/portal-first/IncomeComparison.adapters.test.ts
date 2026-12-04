import { beforeEach, describe, expect, it, vi } from "vitest";
import { readHqPortalFinance } from "../../../../../server/management-hq-portal-finance";
import { buildHqIncomeComparison } from "@shared/management-hq-income-performance";
import { financeView } from "./adapters";

beforeEach(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    expect(process.env[key]).toBeUndefined();
});
async function source(asOf = "2026-12-04T20:00:00.000Z") {
  const readers = {
    payments: vi.fn(async () => [
      {
        paymentId: "TEST-OCT",
        amount: 3000,
        currency: "GBP",
        occurredAt: "2026-10-02T12:00:00.000Z",
      },
      {
        paymentId: "TEST-NOV",
        amount: 6000,
        currency: "GBP",
        occurredAt: "2026-11-02T12:00:00.000Z",
      },
      {
        paymentId: "TEST-DEC",
        amount: 12000,
        currency: "GBP",
        occurredAt: "2026-12-02T12:00:00.000Z",
      },
    ]),
    commissions: vi.fn(async () => [
      { jlt20: "10.00", createdAt: "2026-10-02T12:00:00.000Z" },
      { jlt20: "20.00", createdAt: "2026-11-02T12:00:00.000Z" },
      { jlt20: "40.00", createdAt: "2026-12-02T12:00:00.000Z" },
    ]),
  };
  const db = {
    select: vi.fn(() => {
      throw Error("Operational database forbidden");
    }),
  };
  const raw = await readHqPortalFinance(
    { year: 2026 },
    { db, readers, guard: async () => {}, now: () => new Date(asOf) }
  );
  expect(readers.payments).toHaveBeenCalledTimes(1);
  expect(readers.commissions).toHaveBeenCalledTimes(1);
  expect(db.select).not.toHaveBeenCalled();
  return raw;
}
function analysis(raw: Awaited<ReturnType<typeof source>>, month = 12) {
  return financeView(raw, 2026, month)!.months.find(
    row => row.month === month
  )!;
}

describe("income comparison adapter exact source binding", () => {
  it("retains an actual matched elapsed comparison, not the full previous month", async () => {
    const raw = await source();
    const value = analysis(raw).incomeComparison!;
    expect(value.basis).toBe("matched_elapsed_time");
    expect(value.previous.toExclusive).toBe("2026-11-04T20:00:00.000Z");
    expect(value.current.values.incomeAfterVat).toBe("140.00");
    expect(value.previous.values.incomeAfterVat).toBe("70.00");
    expect(value.change.incomeAfterVat).toBe("70.00");
    expect(value.percent.incomeAfterVat).toBe("100.00");
  });
  it("retains full calendar comparisons only for adjacent complete monthly rows", async () => {
    const raw = await source();
    const value = analysis(raw, 11).incomeComparison!;
    expect(value.basis).toBe("full_calendar_months");
    expect(value.previous.toExclusive).toBe(value.current.from);
    expect(value.previous.from).toBe("2026-09-30T23:00:00.000Z");
    expect(value.change.incomeAfterVat).toBe("35.00");
  });
  it("does not fabricate analysis for legacy responses without the optional field", async () => {
    const raw = await source();
    delete raw.months[11].incomeComparison;
    expect(analysis(raw).incomeComparison).toBeUndefined();
    expect(analysis(raw).incomeAfterVat).toBe("140.00");
  });
  it("rejects a tampered delta without withholding the original income total", async () => {
    const raw = await source();
    raw.months[11].incomeComparison!.change.incomeAfterVat = "999.99";
    expect(analysis(raw).incomeComparison).toBeUndefined();
    expect(analysis(raw).incomeAfterVat).toBe("140.00");
  });
  it("rejects a tampered percent and raw text extensions", async () => {
    const raw = await source();
    raw.months[11].incomeComparison!.percent.goCardlessExVat = "10.00";
    expect(analysis(raw).incomeComparison).toBeUndefined();
    const next = await source();
    (next.months[11].incomeComparison as any).rawProviderText =
      "Not a safe DTO";
    expect(analysis(next).incomeComparison).toBeUndefined();
  });
  it("rejects a comparison after the owning source value changes independently", async () => {
    const raw = await source();
    raw.months[11].gcExVatMinor! += 1;
    expect(analysis(raw).incomeComparison).toBeUndefined();
    expect(analysis(raw).goCardlessExVat).toBe("100.01");
  });
  it("rejects a comparison whose original matched prior source changes", async () => {
    const raw = await source();
    raw.months[11].comparisons!.previousMonth.commissionMinor! += 1;
    expect(analysis(raw).incomeComparison).toBeUndefined();
  });
  it("rejects a complete-month comparison whose previous row changes", async () => {
    const raw = await source();
    raw.months[9].commissionMinor! += 1;
    expect(analysis(raw, 11).incomeComparison).toBeUndefined();
  });
  it("rejects equal but different elapsed cutoffs that do not match the owning month", async () => {
    const raw = await source();
    const value = raw.months[11].incomeComparison!;
    for (const window of [value.current, value.previous])
      window.toExclusive = new Date(
        Date.parse(window.toExclusive) - 1
      ).toISOString();
    expect(analysis(raw).incomeComparison).toBeUndefined();
  });
  it("does not expose old component evidence after explicit source unavailability", async () => {
    const raw = await source();
    raw.months[11].gcStatus = "unavailable";
    expect(analysis(raw).incomeComparison).toBeUndefined();
    expect(analysis(raw).goCardlessExVat).toBeNull();
    expect(analysis(raw).remittance).toBe("40.00");
  });
  it("does not reconstruct an authoritative combined amount from its components", async () => {
    const raw = await source();
    raw.months[11].incomeAfterVatMinor = 12345;
    raw.months[11].incomeComparison = buildHqIncomeComparison(
      raw,
      raw.months[11]
    );
    expect(analysis(raw).incomeAfterVat).toBe("123.45");
    expect(analysis(raw).incomeComparison!.current.values.incomeAfterVat).toBe(
      "123.45"
    );
    expect(analysis(raw).incomeComparison!.change.incomeAfterVat).toBe("53.45");
  });
  it("does not use future or missing prior annual rows as previous-month evidence", async () => {
    const raw = await source("2026-11-04T20:00:00.000Z");
    expect(analysis(raw, 12).incomeComparison).toBeUndefined();
    expect(analysis(raw, 1).incomeComparison).toBeUndefined();
  });
});
