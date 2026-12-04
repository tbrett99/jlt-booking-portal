import { afterEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { FINANCIALS_EVENT_LIMIT } from "../shared/financials-income";
import { londonMidnight } from "../shared/gocardless-income-report";
import { financialsIncomeFromRecordedSummary } from "./financials-income";
import {
  aggregateRecordedFinance,
  readRecordedFinanceEvidence,
  type RecordedFinanceRange,
  type RecordedFinanceRead,
  type RecordedPaymentRow,
  type RecordedCommissionRow,
} from "./recorded-finance-summary";

const nov = {
  from: new Date("2026-11-01T00:00:00Z"),
  to: new Date("2026-12-01T00:00:00Z"),
};
const oct = {
  from: londonMidnight("2026-10-01"),
  to: londonMidnight("2026-11-01"),
};
const sep = {
  from: londonMidnight("2026-09-01"),
  to: londonMidnight("2026-10-01"),
};
const payment = (
  paymentId = "PM-A",
  amount: number | null = 12000,
  currency: string | null = "GBP",
  occurredAt: Date | string = "2026-11-17T12:00:00Z"
): RecordedPaymentRow => ({ paymentId, amount, currency, occurredAt });
const share = (
  jlt20: string | number | null = "50.25",
  createdAt: Date | string = "2026-11-17T12:00:00Z",
  currency: string | null = "GBP"
): RecordedCommissionRow => ({ jlt20, createdAt, currency });
const evidence = (
  payments: RecordedPaymentRow[] = [payment()],
  commissions: RecordedCommissionRow[] = [share()]
): RecordedFinanceRead => ({
  payments: { ok: true, rows: payments },
  commissions: { ok: true, rows: commissions },
});
const summarize = (
  payments: RecordedPaymentRow[] = [payment()],
  commissions: RecordedCommissionRow[] = [share()],
  range = nov
) => aggregateRecordedFinance(evidence(payments, commissions), range);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function database(payments = [payment()], commissions = [share()]) {
  const reads: any[] = [];
  const db: any = {
    select: vi.fn((projection: any) => {
      const record: any = { projection: Object.keys(projection) };
      reads.push(record);
      const query: any = {
        from: (table: any) => {
          record.table = getTableName(table);
          return query;
        },
        innerJoin: (table: any, condition: any) => {
          record.join = getTableName(table);
          record.joinCondition = condition;
          return query;
        },
        where: (condition: any) => {
          record.condition = condition;
          return query;
        },
        limit: async (limit: number) => {
          record.limit = limit;
          return record.table === "gc_payment_events" ? payments : commissions;
        },
      };
      return query;
    }),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    transaction: vi.fn(),
    execute: vi.fn(),
  };
  return { db, reads };
}

describe("shared recorded GBP finance aggregation", () => {
  it("sums mixed CSV currency jlt20 labels as approved GBP, never re-VATs or recalculates shares", () => {
    const result = summarize(
      [payment()],
      [share("21560.02", undefined, "GBP"), share("47.32", undefined, "EUR")]
    );
    expect(result.commission).toEqual({
      status: "available",
      reason: null,
      minor: 2160734,
    });
    expect(financialsIncomeFromRecordedSummary(result)).toMatchObject({
      available: true,
      commissionMinor: 2160734,
      gcExVatMinor: 10000,
      incomeAfterVatMinor: 2170734,
      coverage: "portal_recorded_history_unverified",
    });
  });
  it("passes custom and signed recorded shares unchanged, ignoring even malformed CSV labels", () => {
    expect(
      summarize(
        [payment()],
        [
          share("123.47", undefined, "custom CSV label"),
          share("-500.00", undefined, null),
          { jlt20: "0.01", createdAt: "2026-11-17T00:00:00Z" },
        ]
      ).commission.minor
    ).toBe(-37652);
  });
  it("publishes the GBP subset and exact unique excluded foreign count, with no relabelling/conversion", () => {
    const result = summarize([
      payment(),
      payment("PM-EUR", 999999, "EUR"),
      payment("PM-EUR", null, null),
      payment("PM-USD", 17, "USD"),
    ]);
    expect(result.gc).toEqual({
      status: "available",
      reason: null,
      grossMinor: 12000,
      vatMinor: 2000,
      exVatMinor: 10000,
      paymentCount: 1,
      excludedNonGbpPaymentCount: 2,
    });
    expect(financialsIncomeFromRecordedSummary(result)).toMatchObject({
      available: true,
      grossIncomeMinor: 17025,
      excludedNonGbpPaymentCount: 2,
    });
  });
  it("permits an explicitly recorded all-foreign period to publish a zero GBP subset with exclusions", () => {
    expect(summarize([payment("PM-EUR", 12345, "EUR")]).gc).toMatchObject({
      status: "available",
      grossMinor: 0,
      paymentCount: 0,
      excludedNonGbpPaymentCount: 1,
    });
  });
  it.each(["ZZZ", "GBR", "XXX", "XTS"])(
    "withholds an unknown/non-currency code %s rather than confirming a foreign exclusion",
    currency => {
      for (const rows of [
        [payment("PM-UNKNOWN", 12000, currency)],
        [payment(), payment("PM-UNKNOWN", 12000, currency)],
      ]) {
        const result = summarize(rows);
        expect(result.gc).toMatchObject({
          status: "unavailable",
          reason: "missing_payment_evidence",
          grossMinor: null,
          excludedNonGbpPaymentCount: null,
        });
        expect(result.commission).toEqual({
          status: "available",
          reason: null,
          minor: 5025,
        });
        expect(financialsIncomeFromRecordedSummary(result).available).toBe(
          false
        );
      }
    }
  );
  it("never fabricates an unverified empty GC zero, while successful empty commissions mean recorded zero", () => {
    const result = summarize([], []);
    expect(result.gc).toEqual({
      status: "unavailable",
      reason: "no_recorded_payments",
      grossMinor: null,
      vatMinor: null,
      exVatMinor: null,
      paymentCount: null,
      excludedNonGbpPaymentCount: 0,
    });
    expect(result.commission).toEqual({
      status: "available",
      reason: null,
      minor: 0,
    });
    expect(financialsIncomeFromRecordedSummary(result)).toMatchObject({
      available: false,
      reason: "unavailable",
      recordedReason: "no_recorded_payments",
      incomeAfterVatMinor: null,
    });
  });
  it("counts same-priced separate IDs twice, duplicate copies once, and rounds VAT once per identity", () => {
    expect(
      summarize([payment("PM-A", 3), payment("PM-A", 3), payment("PM-B", 3)]).gc
    ).toMatchObject({
      status: "available",
      grossMinor: 6,
      vatMinor: 2,
      exVatMinor: 4,
      paymentCount: 2,
    });
  });
  it("fills missing immutable fields only from nonconflicting copies and never mutates evidence", () => {
    const rows = [payment("PM-A", null, "GBP"), payment("PM-A", 12000, null)];
    const before = JSON.stringify(rows);
    expect(summarize(rows).gc).toMatchObject({
      status: "available",
      grossMinor: 12000,
      paymentCount: 1,
    });
    expect(JSON.stringify(rows)).toBe(before);
  });
  it.each([
    [payment("", 1)],
    [payment(" PM-A", 1)],
    [payment("PM-A", null)],
    [payment("PM-A", 12000, null)],
    [payment("PM-A", -1)],
    [payment("PM-A", 1.1)],
    [payment("PM-A", NaN)],
    [payment("PM-A", Infinity)],
    [payment("PM-A", 12000, "gbp")],
    [payment("PM-EUR", null, "EUR")],
  ])(
    "withholds missing/malformed evidence including foreign rows rather than silently skipping: %j",
    (...rows) => {
      expect(summarize(rows).gc).toMatchObject({
        status: "unavailable",
        reason: "missing_payment_evidence",
        grossMinor: null,
      });
      expect(summarize(rows).commission.status).toBe("available");
    }
  );
  it.each([
    [payment(), payment("PM-A", 13000)],
    [payment(), payment("PM-A", 12000, "EUR")],
  ])(
    "withholds amount/currency conflicts instead of treating a foreign copy as an exclusion: %j",
    (...rows) => {
      expect(summarize(rows).gc).toMatchObject({
        status: "unavailable",
        reason: "conflicting_payment_evidence",
        excludedNonGbpPaymentCount: null,
      });
    }
  );
  it("conflicting payment dates withhold both owning months, not an unrelated month", () => {
    const read = evidence(
      [
        payment(),
        payment("PM-A", 12000, "GBP", "2026-10-17T12:00:00Z"),
        payment("PM-SEP", 3999, "GBP", "2026-09-17T12:00:00Z"),
      ],
      []
    );
    for (const range of [oct, nov])
      expect(aggregateRecordedFinance(read, range).gc.reason).toBe(
        "conflicting_payment_dates"
      );
    expect(aggregateRecordedFinance(read, sep).gc).toMatchObject({
      status: "available",
      grossMinor: 3999,
      vatMinor: 667,
    });
  });
  it("amount/currency conflicts in one owner month do not poison another month", () => {
    const read = evidence(
      [
        payment(),
        payment("PM-A", 13000),
        payment("PM-OCT", 3, "GBP", "2026-10-17T12:00:00Z"),
      ],
      [share(null)]
    );
    expect(aggregateRecordedFinance(read, nov).gc.reason).toBe(
      "conflicting_payment_evidence"
    );
    expect(aggregateRecordedFinance(read, oct)).toMatchObject({
      gc: { status: "available", grossMinor: 3, vatMinor: 1 },
      commission: { status: "available", minor: 0 },
    });
  });
  it("returns exact November and a different fixture month independently", () => {
    const read = evidence(
      [payment(), payment("PM-OCT", 3999, "GBP", "2026-10-01T00:00:00Z")],
      [
        share("21560.02"),
        share("47.32"),
        share("-12.34", "2026-10-04T00:00:00Z"),
      ]
    );
    expect(
      financialsIncomeFromRecordedSummary(aggregateRecordedFinance(read, nov))
    ).toMatchObject({ commissionMinor: 2160734, incomeAfterVatMinor: 2170734 });
    expect(
      financialsIncomeFromRecordedSummary(aggregateRecordedFinance(read, oct))
    ).toMatchObject({
      commissionMinor: -1234,
      gcGrossMinor: 3999,
      gcVatMinor: 667,
      incomeAfterVatMinor: 2098,
    });
  });
  it("uses half-open London DST boundaries without naive calendar conversion", () => {
    const rows = [
      payment("PM-START", 3, "GBP", "2026-09-30T23:00:00Z"),
      payment("PM-BEFORE", 600, "GBP", "2026-09-30T22:59:59.999Z"),
      payment("PM-END", 600, "GBP", "2026-11-01T00:00:00Z"),
      payment("PM-LAST", 3, "GBP", "2026-10-31T23:59:59.999Z"),
    ];
    expect(summarize(rows, [], oct).gc).toMatchObject({
      status: "available",
      grossMinor: 6,
      paymentCount: 2,
      vatMinor: 2,
    });
    const march = {
      from: londonMidnight("2026-03-01"),
      to: londonMidnight("2026-04-01"),
    };
    expect(
      summarize(
        [
          payment("PM-BST", 3, "GBP", "2026-03-31T22:59:59.999Z"),
          payment("PM-APR", 600, "GBP", "2026-03-31T23:00:00Z"),
        ],
        [],
        march
      ).gc.grossMinor
    ).toBe(3);
  });
  it.each([
    null,
    "",
    " 1",
    "1.001",
    "1e3",
    "NaN",
    NaN,
    Infinity,
    "9007199254740991",
  ])("withholds null/malformed/unsafe recorded share %s", bad => {
    const result = summarize([payment()], [share(bad)]);
    expect(result.commission).toEqual({
      status: "unavailable",
      reason: "invalid_commission",
      minor: null,
    });
    expect(result.gc.status).toBe("available");
    expect(
      financialsIncomeFromRecordedSummary(result).incomeAfterVatMinor
    ).toBeNull();
  });
  it("withholds unsafe source and combined arithmetic", () => {
    expect(
      summarize([
        payment("A", Number.MAX_SAFE_INTEGER),
        payment("B", Number.MAX_SAFE_INTEGER),
      ]).gc.status
    ).toBe("unavailable");
    expect(
      summarize([payment()], [share("90071992547409.91"), share("0.01")])
        .commission.reason
    ).toBe("invalid_commission");
    const independent = summarize([payment()], [share("90071992547409.91")]);
    expect(independent.commission.status).toBe("available");
    expect(financialsIncomeFromRecordedSummary(independent)).toMatchObject({
      available: false,
      incomeAfterVatMinor: null,
    });
  });
  it.each([
    "2026-11-31T12:00:00Z",
    "2026-11-17 12:00:00",
    "2026-11-17",
    "2026-11-17T12:00:00+00:00",
    new Date(NaN),
  ])("rejects ambiguous or invalid payment and batch dates %s", bad => {
    expect(summarize([payment("PM-A", 12000, "GBP", bad)]).gc.reason).toBe(
      "invalid_date_evidence"
    );
    expect(summarize([payment()], [share("50", bad)]).commission.reason).toBe(
      "invalid_date_evidence"
    );
  });
  it.each([
    { from: nov.to, to: nov.from },
    { from: nov.from, to: nov.from },
    { from: new Date(NaN), to: nov.to },
  ])("rejects invalid aggregate ranges before any trusted output %j", range => {
    expect(aggregateRecordedFinance(evidence(), range)).toMatchObject({
      gc: { reason: "invalid_date_evidence" },
      commission: { reason: "invalid_date_evidence" },
    });
  });
  it("preserves independent source outages in either direction", () => {
    expect(
      aggregateRecordedFinance(
        {
          payments: { ok: false, reason: "unavailable" },
          commissions: { ok: true, rows: [share()] },
        },
        nov
      )
    ).toMatchObject({
      gc: { status: "unavailable" },
      commission: { status: "available", minor: 5025 },
    });
    expect(
      aggregateRecordedFinance(
        {
          payments: { ok: true, rows: [payment()] },
          commissions: { ok: false, reason: "unavailable" },
        },
        nov
      )
    ).toMatchObject({
      gc: { status: "available", grossMinor: 12000 },
      commission: { status: "unavailable" },
    });
  });
});

describe("recorded finance bounded local read-only selector", () => {
  it("does exactly two independent minimal SELECTs over the merged union, with 20k+1 per source and no provider/network", async () => {
    const fetch = vi.fn(() => {
      throw new Error("network forbidden");
    });
    vi.stubGlobal("fetch", fetch);
    const { db, reads } = database();
    const guard = vi.fn(async () => {});
    const read = await readRecordedFinanceEvidence({ db, guard }, [
      nov,
      { from: new Date("2026-11-15T00:00:00Z"), to: nov.to },
      sep,
    ]);
    expect(aggregateRecordedFinance(read, nov).gc.grossMinor).toBe(12000);
    expect(db.select).toHaveBeenCalledTimes(2);
    expect(reads.map(r => r.projection)).toEqual([
      ["paymentId", "amount", "currency", "occurredAt"],
      ["jlt20", "createdAt"],
    ]);
    expect(reads.map(r => r.limit)).toEqual([
      FINANCIALS_EVENT_LIMIT + 1,
      FINANCIALS_EVENT_LIMIT + 1,
    ]);
    const dialect = new MySqlDialect();
    const events = dialect.sqlToQuery(reads[0].condition);
    expect(events.sql).toContain("`eventType` = ?");
    expect(events.sql).toContain(" or ");
    expect(events.params).toEqual([
      "payments_paid_out",
      "2026-08-31 23:00:00.000",
      "2026-09-30 23:00:00.000",
      "2026-11-01 00:00:00.000",
      "2026-12-01 00:00:00.000",
    ]);
    expect(reads[1].join).toBe("remittance_batches");
    expect(dialect.sqlToQuery(reads[1].condition).sql).toContain(
      "`remittance_batches`.`createdAt`"
    );
    expect(dialect.sqlToQuery(reads[1].condition).sql).not.toMatch(
      /currency|jlt20.*not null/i
    );
    expect(dialect.sqlToQuery(reads[1].joinCondition).sql).toContain(
      "`remittance_lines`.`batchId` = `remittance_batches`.`id`"
    );
    expect(guard).toHaveBeenCalledTimes(6);
    for (const method of [
      "insert",
      "update",
      "delete",
      "transaction",
      "execute",
    ])
      expect(db[method]).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(["payments", "commissions"] as const)(
    "isolates a rejected %s read and sanitizes its error",
    async failed => {
      const readers = {
        payments: vi.fn(async () => [payment()]),
        commissions: vi.fn(async () => [share()]),
      };
      readers[failed].mockRejectedValue(
        new Error("SQL private@example.invalid rawPayload")
      );
      const guard = vi.fn(async () => {});
      const result = await readRecordedFinanceEvidence(
        { db: null, guard, readers },
        [nov]
      );
      expect(result[failed]).toEqual({ ok: false, reason: "unavailable" });
      expect(
        result[failed === "payments" ? "commissions" : "payments"].ok
      ).toBe(true);
      expect(guard).toHaveBeenCalledTimes(6);
      expect(JSON.stringify(result)).not.toMatch(
        /SQL|private@example|rawPayload/
      );
    }
  );
  it.each(["payments", "commissions"] as const)(
    "enforces the original limit independently on %s",
    async failed => {
      const readers: any = {
        payments: async () => [payment()],
        commissions: async () => [share()],
      };
      readers[failed] = async () =>
        Array.from({ length: FINANCIALS_EVENT_LIMIT + 1 }, () =>
          failed === "payments" ? payment() : share()
        );
      const result = await readRecordedFinanceEvidence({ db: null, readers }, [
        nov,
      ]);
      expect(result[failed]).toEqual({ ok: false, reason: "too_many_events" });
      expect(
        result[failed === "payments" ? "commissions" : "payments"].ok
      ).toBe(true);
    }
  );
  it("accepts the exact 20k bound and withholds direct aggregate overflows too", async () => {
    const rows = Array.from({ length: FINANCIALS_EVENT_LIMIT }, () =>
      payment()
    );
    const read = await readRecordedFinanceEvidence(
      {
        db: null,
        readers: { payments: async () => rows, commissions: async () => [] },
      },
      [nov]
    );
    expect(aggregateRecordedFinance(read, nov).gc).toMatchObject({
      status: "available",
      paymentCount: 1,
    });
    expect(summarize([...rows, payment()]).gc.reason).toBe("too_many_events");
    expect(
      summarize(
        [payment()],
        Array.from({ length: FINANCIALS_EVENT_LIMIT + 1 }, () => share())
      ).commission.reason
    ).toBe("too_many_events");
  });
  it.each(["payments", "commissions"] as const)(
    "runs post-guard after an 8-second %s timeout without retry or erasing the other source",
    async failed => {
      vi.useFakeTimers();
      const readers: any = {
        payments: vi.fn(async () => [payment()]),
        commissions: vi.fn(async () => [share()]),
      };
      readers[failed] = vi.fn(() => new Promise(() => {}));
      const guard = vi.fn(async () => {});
      const pending = readRecordedFinanceEvidence(
        { db: null, guard, readers },
        [nov]
      );
      await vi.advanceTimersByTimeAsync(7999);
      expect(guard).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1);
      const result = await pending;
      expect(result[failed]).toEqual({ ok: false, reason: "unavailable" });
      expect(
        result[failed === "payments" ? "commissions" : "payments"].ok
      ).toBe(true);
      expect(guard).toHaveBeenCalledTimes(6);
      expect(readers[failed]).toHaveBeenCalledTimes(1);
    }
  );
  it.each([undefined, null, new Error("AUTH_DENIED")])(
    "rethrows and latches any initial guard denial (%s), never invoking readers",
    async denial => {
      const readers = {
        payments: vi.fn(async () => [payment()]),
        commissions: vi.fn(async () => [share()]),
      };
      const guard = vi
        .fn()
        .mockRejectedValueOnce(denial)
        .mockResolvedValue(undefined);
      await expect(
        readRecordedFinanceEvidence({ db: null, guard, readers }, [nov])
      ).rejects.toBe(denial);
      expect(guard).toHaveBeenCalledTimes(1);
      expect(readers.payments).not.toHaveBeenCalled();
      expect(readers.commissions).not.toHaveBeenCalled();
    }
  );
  it.each(["success", "failure", "timeout"])(
    "fresh post-read guard denial after %s is not downgraded into source unavailability",
    async outcome => {
      vi.useFakeTimers();
      let deny = false;
      const denied = new Error("AUTH_DENIED");
      const guard = vi.fn(async () => {
        if (deny) {
          deny = false;
          throw denied;
        }
      });
      const readers = {
        payments: async () => {
          if (outcome === "timeout")
            return new Promise<RecordedPaymentRow[]>(() => {});
          deny = true;
          if (outcome === "failure") throw new Error("SQL");
          return [payment()];
        },
        commissions: async () => [share()],
      };
      const pending = readRecordedFinanceEvidence(
        { db: null, guard, readers },
        [nov]
      );
      const rejection = expect(pending).rejects.toBe(denied);
      await vi.advanceTimersByTimeAsync(0);
      if (outcome === "timeout") {
        deny = true;
        await vi.advanceTimersByTimeAsync(8000);
      }
      await rejection;
    }
  );
  it("checks the fresh final guard after both successful sources and rejects restored authority", async () => {
    const guard = vi.fn(async () => {
      if (guard.mock.calls.length === 6) throw new Error("AUTH_DENIED");
    });
    await expect(
      readRecordedFinanceEvidence(
        {
          db: null,
          guard,
          readers: {
            payments: async () => [payment()],
            commissions: async () => [share()],
          },
        },
        [nov]
      )
    ).rejects.toThrow("AUTH_DENIED");
  });
  it("rejects invalid ranges before SELECTs and out-of-union or invalid source dates before trusting output", async () => {
    const { db } = database();
    expect(
      await readRecordedFinanceEvidence({ db }, [
        { from: nov.to, to: nov.from },
      ])
    ).toEqual({
      payments: { ok: false, reason: "invalid_date_evidence" },
      commissions: { ok: false, reason: "invalid_date_evidence" },
    });
    expect(db.select).not.toHaveBeenCalled();
    const result = await readRecordedFinanceEvidence(
      {
        db: null,
        readers: {
          payments: async () => [payment("OUTSIDE", 100, "GBP", nov.to)],
          commissions: async () => [share()],
        },
      },
      [nov]
    );
    expect(result.payments).toEqual({
      ok: false,
      reason: "invalid_date_evidence",
    });
    expect(result.commissions.ok).toBe(true);
  });
  it("copies dates before readers can mutate inputs and never mutates caller ranges", async () => {
    const range: RecordedFinanceRange = {
      from: new Date(nov.from),
      to: new Date(nov.to),
    };
    const readers = {
      payments: async (ranges: readonly RecordedFinanceRange[]) => {
        ranges[0].from.setFullYear(1990);
        return [payment()];
      },
      commissions: async (ranges: readonly RecordedFinanceRange[]) => {
        expect(ranges[0].from.toISOString()).toBe(nov.from.toISOString());
        return [share()];
      },
    };
    expect(
      (await readRecordedFinanceEvidence({ db: null, readers }, [range]))
        .payments.ok
    ).toBe(true);
    expect(range.from.toISOString()).toBe(nov.from.toISOString());
  });
});
