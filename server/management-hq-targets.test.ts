import { describe, expect, it } from "vitest";
import {
  emptyHqTargetPlan,
  emptyHqTargetValues,
  formatHqTargetRational,
  hqTargetMonthlyStatus,
  hqTargetPersistedValuesSchema,
  hqTargetRate,
  hqTargetSaveSchema,
  hqTargetUtcTimestampSchema,
  hqTargetVariance,
  suggestedHqTargets2027,
  validateHqTargetSave,
} from "../shared/management-hq-targets";

const input = () => ({
  year: 2027,
  expectedRevision: null,
  annual: {},
  months: Array.from({ length: 12 }, () => ({})),
  reason: "Owner approved",
  actorId: 4,
});
describe("HQ target contract", () => {
  it("accepts explicit exact values and normalizes missing metrics to null, never zero", () => {
    const value = validateHqTargetSave({
      ...input(),
      annual: {
        grossSales: "37500000.00",
        bookingCount: 9869,
        grossMarginPct: "9.00",
      },
    });
    expect(value.annual).toEqual({
      ...emptyHqTargetValues(),
      grossSales: "37500000.00",
      bookingCount: 9869,
      grossMarginPct: "9.00",
    });
    expect(value.months).toEqual(
      Array.from({ length: 12 }, emptyHqTargetValues)
    );
  });
  it("returns no-data metadata and fresh independent monthly slots", () => {
    const plan = emptyHqTargetPlan(2027);
    expect(plan).toMatchObject({
      revision: null,
      updatedAt: null,
      updatedBy: null,
    });
    expect(plan.monthlyStatus.grossSales).toEqual({
      specifiedMonths: 0,
      total: null,
      reconciliation: "unset",
    });
    plan.months[0].bookingCount = 1;
    expect(plan.months[1].bookingCount).toBeNull();
  });
  it("keeps the 2027 brief labelled as an unsaved suggestion; no monthly autodistribution", () => {
    const suggestion = suggestedHqTargets2027();
    expect(suggestion).toMatchObject({
      requiresOwnerSave: true,
      approximateMetrics: ["bookingCount"],
      activeAgentsDefinition: "quoted-or-booked",
    });
    expect(suggestion.plan.annual).toEqual({
      grossSales: "37500000.00",
      bookingCount: 9869,
      grossProfit: "3375000.00",
      grossMarginPct: "9.00",
      averageBookingValue: "3800.00",
      bookingAgents: null,
      activeAgents: 350,
    });
    expect(suggestion.plan.revision).toBeNull();
    expect(
      suggestion.plan.months.every(m => Object.values(m).every(v => v === null))
    ).toBe(true);
  });
  it.each([1999, 2101, 2027.5, "2027", null])(
    "rejects invalid year %s",
    year => {
      expect(hqTargetSaveSchema.safeParse({ ...input(), year }).success).toBe(
        false
      );
    }
  );
  it.each([
    "1",
    "1.0",
    "1.000",
    "01.00",
    "-1.00",
    "1e2",
    "Infinity",
    1.25,
    "1000000000000000.00",
  ])("rejects noncanonical money %s", grossSales => {
    expect(
      hqTargetSaveSchema.safeParse({ ...input(), annual: { grossSales } })
        .success
    ).toBe(false);
  });
  it.each([-1, 1.5, "2", Number.MAX_SAFE_INTEGER + 1])(
    "rejects unsafe count %s",
    bookingCount => {
      expect(
        hqTargetSaveSchema.safeParse({ ...input(), annual: { bookingCount } })
          .success
      ).toBe(false);
    }
  );
  it.each(["100.01", "-1.00", "9", 9, "09.00"])(
    "rejects malformed/out-of-range margin %s",
    grossMarginPct => {
      expect(
        hqTargetSaveSchema.safeParse({ ...input(), annual: { grossMarginPct } })
          .success
      ).toBe(false);
    }
  );
  it("rejects unknown fields, missing revision, unsafe actors, empty/control/long reasons and wrong month count", () => {
    for (const patch of [
      { foo: 1 },
      { expectedRevision: undefined },
      { expectedRevision: 0 },
      { actorId: 0 },
      { actorId: Number.MAX_SAFE_INTEGER + 1 },
      { reason: "  " },
      { reason: "a\nb" },
      { reason: "a".repeat(501) },
      { months: [] },
    ]) {
      expect(
        hqTargetSaveSchema.safeParse({ ...input(), ...patch }).success
      ).toBe(false);
    }
    expect(
      hqTargetSaveSchema.safeParse({ ...input(), annual: { unknown: 1 } })
        .success
    ).toBe(false);
    expect(
      validateHqTargetSave({ ...input(), reason: "  Approved  " }).reason
    ).toBe("Approved");
    expect(() => validateHqTargetSave({ ...input(), reason: "" })).toThrow(
      "INPUT_INVALID"
    );
  });
  it("permits partial monthly planning explicitly even when subtotal reaches annual", () => {
    const plan = emptyHqTargetPlan(2027);
    plan.annual.grossSales = "0.30";
    plan.months[0].grossSales = "0.10";
    plan.months[1].grossSales = "0.20";
    expect(hqTargetMonthlyStatus(plan.annual, plan.months).grossSales).toEqual({
      specifiedMonths: 2,
      total: "0.30",
      reconciliation: "partial",
    });
    expect(
      hqTargetSaveSchema.safeParse({
        ...input(),
        annual: plan.annual,
        months: plan.months,
      }).success
    ).toBe(true);
  });
  it("rejects exceeding annual and rejects a fully specified but mismatched plan", () => {
    const p = emptyHqTargetPlan(2027);
    p.annual.grossSales = "10.00";
    p.months[0].grossSales = "10.01";
    expect(() => hqTargetMonthlyStatus(p.annual, p.months)).toThrow(
      "INPUT_INVALID"
    );
    p.months.forEach(m => {
      m.grossSales = "0.00";
    });
    expect(
      hqTargetSaveSchema.safeParse({
        ...input(),
        annual: p.annual,
        months: p.months,
      }).success
    ).toBe(false);
    p.months[0].grossSales = "10.00";
    expect(
      hqTargetMonthlyStatus(p.annual, p.months).grossSales.reconciliation
    ).toBe("balanced");
  });
  it("does not sum rates, ABV or distinct booking/active-agent counts", () => {
    const p = emptyHqTargetPlan(2027);
    p.annual.grossMarginPct = "9.00";
    p.annual.averageBookingValue = "100.00";
    p.annual.bookingAgents = 1;
    p.annual.activeAgents = 1;
    p.months.forEach(m => {
      m.grossMarginPct = "9.00";
      m.averageBookingValue = "100.00";
      m.bookingAgents = 1;
      m.activeAgents = 1;
    });
    expect(
      hqTargetSaveSchema.safeParse({
        ...input(),
        annual: p.annual,
        months: p.months,
      }).success
    ).toBe(true);
  });
  it("allows months without annual target but does not infer an annual target", () => {
    const p = emptyHqTargetPlan(2027);
    p.months[0].bookingCount = 9;
    expect(hqTargetMonthlyStatus(p.annual, p.months).bookingCount).toEqual({
      specifiedMonths: 1,
      total: 9,
      reconciliation: "no-annual",
    });
    expect(p.annual.bookingCount).toBeNull();
  });
  it("rejects unsafe additive count totals instead of rounding", () => {
    const p = emptyHqTargetPlan(2027);
    p.months[0].bookingCount = Number.MAX_SAFE_INTEGER;
    p.months[1].bookingCount = 1;
    expect(() => hqTargetMonthlyStatus(p.annual, p.months)).toThrow(
      "INPUT_INVALID"
    );
  });
  it.each([
    "2027-02-29T00:00:00.000Z",
    "2027-04-31T00:00:00.000Z",
    "2027-01-01",
    "2027-01-01T00:00:00Z",
    "2027-01-01T00:00:00.000+00:00",
    "2027-01-01T24:00:00.000Z",
  ])("rejects noncanonical/invalid date %s", date => {
    expect(hqTargetUtcTimestampSchema.safeParse(date).success).toBe(false);
  });
  it("accepts valid leap dates", () => {
    expect(
      hqTargetUtcTimestampSchema.safeParse("2028-02-29T00:00:00.000Z").success
    ).toBe(true);
  });
});

describe("exact HQ variances", () => {
  it("computes exact money and count percent variances", () => {
    expect(hqTargetVariance("grossSales", "0.30", "0.20")).toEqual({
      delta: "0.10",
      percent: { numerator: "50", denominator: "1" },
      percentagePoints: null,
    });
    expect(hqTargetVariance("bookingCount", 8, 9)).toEqual({
      delta: "-1",
      percent: { numerator: "-100", denominator: "9" },
      percentagePoints: null,
    });
    expect(hqTargetVariance("grossProfit", "-0.10", "0.20").delta).toBe(
      "-0.30"
    );
  });
  it("does not round large exact money", () => {
    expect(
      hqTargetVariance("grossSales", "999999999999999.99", "999999999999999.98")
        .delta
    ).toBe("0.01");
  });
  it("returns missing variance for missing actual or target and null percent for zero targets", () => {
    for (const [a, t] of [
      [null, "1.00"],
      ["0.00", null],
      [undefined, "0.00"],
    ]) {
      expect(hqTargetVariance("grossSales", a, t)).toEqual({
        delta: null,
        percent: null,
        percentagePoints: null,
      });
    }
    expect(hqTargetVariance("grossSales", "1.00", "0.00")).toEqual({
      delta: "1.00",
      percent: null,
      percentagePoints: null,
    });
    expect(hqTargetVariance("bookingCount", 0, 0).percent).toBeNull();
  });
  it("uses percentage points for margin instead of a percent change", () => {
    expect(hqTargetVariance("grossMarginPct", "10.50", "9.00")).toEqual({
      delta: null,
      percent: null,
      percentagePoints: { numerator: "3", denominator: "2" },
    });
    const actual = hqTargetRate("1", "3")!;
    expect(
      hqTargetVariance("grossMarginPct", actual, "9.00").percentagePoints
    ).toEqual({ numerator: "73", denominator: "3" });
    expect(hqTargetRate("0", "0")).toBeNull();
    expect(
      hqTargetVariance("grossMarginPct", "0.00", "0.00").percentagePoints
    ).toEqual({ numerator: "0", denominator: "1" });
  });
  it("rounds only for display and rejects unsafe rational input", () => {
    expect(formatHqTargetRational({ numerator: "-1", denominator: "8" })).toBe(
      "-0.13"
    );
    expect(
      formatHqTargetRational({ numerator: "1", denominator: "3" }, 6)
    ).toBe("0.333333");
    expect(() =>
      formatHqTargetRational({ numerator: "1", denominator: "0" })
    ).toThrow("INPUT_INVALID");
    expect(() => hqTargetVariance("grossSales", 1.1, "1.00")).toThrow(
      "INPUT_INVALID"
    );
    expect(() => hqTargetVariance("bookingCount", 1.5, 2)).toThrow(
      "INPUT_INVALID"
    );
  });
});

describe("optional exact JLT income targets", () => {
  it("distinguishes omitted income from explicit null and exact zero", () => {
    expect(validateHqTargetSave(input()).annual).not.toHaveProperty(
      "jltIncome"
    );
    for (const jltIncome of [null, "0.00", "0.01", "999999999999999.99"]) {
      const saved = validateHqTargetSave({ ...input(), annual: { jltIncome } });
      expect(saved.annual.jltIncome).toBe(jltIncome);
      expect(saved.months.every(month => !("jltIncome" in month))).toBe(true);
    }
  });

  it("reads legacy persisted values without making the seven legacy keys optional", () => {
    const legacy = emptyHqTargetValues();
    expect(hqTargetPersistedValuesSchema.safeParse(legacy).success).toBe(true);
    for (const key of Object.keys(legacy)) {
      const incomplete = { ...legacy } as Record<string, unknown>;
      delete incomplete[key];
      expect(hqTargetPersistedValuesSchema.safeParse(incomplete).success).toBe(
        false
      );
    }
    expect(
      hqTargetPersistedValuesSchema.safeParse({ ...legacy, unknown: null })
        .success
    ).toBe(false);
    expect(
      hqTargetPersistedValuesSchema.safeParse({ ...legacy, grossSales: "1.0" })
        .success
    ).toBe(false);
  });

  it.each([
    undefined,
    "",
    "1",
    "1.0",
    "1.000",
    "01.00",
    "-0.01",
    "1e2",
    "NaN",
    1,
    {},
    "1000000000000000.00",
  ])(
    "rejects malformed explicit income %s in inputs and persisted values",
    jltIncome => {
      expect(
        hqTargetSaveSchema.safeParse({ ...input(), annual: { jltIncome } })
          .success
      ).toBe(false);
      expect(
        hqTargetPersistedValuesSchema.safeParse({
          ...emptyHqTargetValues(),
          jltIncome,
        }).success
      ).toBe(false);
    }
  );

  it("permits monthly-only exact income without inferring annual or other months", () => {
    const p = emptyHqTargetPlan(2027);
    p.months[0].jltIncome = "0.10";
    p.months[1].jltIncome = "0.20";
    expect(hqTargetMonthlyStatus(p.annual, p.months).jltIncome).toEqual({
      specifiedMonths: 2,
      total: "0.30",
      reconciliation: "no-annual",
    });
    expect(p.annual.jltIncome).toBeUndefined();
    expect(p.months[2].jltIncome).toBeUndefined();
    expect(
      hqTargetSaveSchema.safeParse({
        ...input(),
        annual: p.annual,
        months: p.months,
      }).success
    ).toBe(true);
  });

  it("reconciles income independently with exact pennies and permits partial plans", () => {
    const p = emptyHqTargetPlan(2027);
    p.annual.jltIncome = "0.30";
    p.months[0].jltIncome = "0.10";
    p.months[1].jltIncome = "0.20";
    expect(hqTargetMonthlyStatus(p.annual, p.months).jltIncome).toEqual({
      specifiedMonths: 2,
      total: "0.30",
      reconciliation: "partial",
    });
    p.months[1].jltIncome = "0.21";
    expect(() => hqTargetMonthlyStatus(p.annual, p.months)).toThrow(
      "INPUT_INVALID"
    );
    p.months.forEach(month => {
      month.jltIncome = "0.00";
    });
    expect(() => hqTargetMonthlyStatus(p.annual, p.months)).toThrow(
      "INPUT_INVALID"
    );
    p.months[0].jltIncome = "0.30";
    expect(
      hqTargetMonthlyStatus(p.annual, p.months).jltIncome.reconciliation
    ).toBe("balanced");
  });

  it("supports exact income variances without treating zero or absent targets as percentages", () => {
    expect(hqTargetVariance("jltIncome", "0.30", "0.20")).toEqual({
      delta: "0.10",
      percent: { numerator: "50", denominator: "1" },
      percentagePoints: null,
    });
    expect(hqTargetVariance("jltIncome", "0.00", "0.00")).toEqual({
      delta: "0.00",
      percent: null,
      percentagePoints: null,
    });
    expect(hqTargetVariance("jltIncome", "1.00", undefined).delta).toBeNull();
  });
});
