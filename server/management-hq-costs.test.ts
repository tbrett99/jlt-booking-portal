import { describe, expect, it } from "vitest";
import {
  HQ_COST_CATEGORIES,
  HQ_COST_MAX_REVISION,
  HqCostsError,
  emptyHqCostMonth,
  emptyHqCostPlan,
  hqCostMonthSchema,
  hqCostPersistedMonthSchema,
  hqCostPlanSchema,
  hqCostClientSaveSchema,
  hqCostStoreSaveSchema,
  hqCostUtcTimestampSchema,
  validateHqCostSave,
  costMonthTotals,
  incomeLessEnteredCosts,
  type HqCostMonth,
} from "../shared/management-hq-costs";

const input = () => ({
  year: 2027,
  month: 1,
  expectedRevision: null,
  values: emptyHqCostMonth(),
  reason: "Owner approved",
});
const known = (amount = "0.00") => ({
  staff: amount,
  premises: amount,
  software: amount,
  marketing: amount,
  other: amount,
});

describe("HQ costs strict contract", () => {
  it("exports the five stable categories and unshared empty actual/budget/month records", () => {
    expect(HQ_COST_CATEGORIES).toEqual([
      { key: "staff", label: "Staff & contractors" },
      { key: "premises", label: "Premises" },
      { key: "software", label: "Software & systems" },
      { key: "marketing", label: "Marketing" },
      { key: "other", label: "Other costs" },
    ]);
    const plan = emptyHqCostPlan(2027);
    expect(hqCostPlanSchema.parse(plan)).toEqual(plan);
    expect(plan).toMatchObject({
      year: 2027,
      revision: null,
      updatedAt: null,
      updatedBy: null,
    });
    expect(plan.months).toHaveLength(12);
    plan.months[0].actual.staff = "0.00";
    expect(plan.months[0].budget.staff).toBeNull();
    expect(plan.months[1].actual.staff).toBeNull();
    expect(emptyHqCostMonth().actual.staff).toBeNull();
  });
  it.each([
    ["0", "0.00"],
    ["0.0", "0.00"],
    ["0.01", "0.01"],
    ["1", "1.00"],
    ["12.3", "12.30"],
    ["999999999999.99", "999999999999.99"],
  ])(
    "normalizes exact decimal input %s to %s without numeric coercion",
    (amount, canonical) => {
      const value = emptyHqCostMonth();
      value.actual.staff = amount;
      value.budget.other = amount;
      const parsed = hqCostMonthSchema.parse(value);
      expect(parsed.actual.staff).toBe(canonical);
      expect(parsed.budget.other).toBe(canonical);
      expect(parsed.actual.premises).toBeNull();
    }
  );
  it.each([
    "",
    " ",
    " 0.00",
    "0.00 ",
    "\n1",
    "1\n",
    ".5",
    "1.",
    "00",
    "01.00",
    "+1",
    "-0",
    "-0.00",
    "-0.01",
    "1.001",
    "1e2",
    "Infinity",
    "NaN",
    "£1.00",
    "1,000.00",
    "1000000000000",
    "1000000000000.00",
    0,
    1.1,
    NaN,
    Infinity,
    undefined,
    {},
    [],
  ])(
    "rejects malformed, blank, signed, over-precision or capped cell %s",
    amount => {
      for (const side of ["actual", "budget"] as const) {
        const value = emptyHqCostMonth();
        value[side].staff = amount as never;
        expect(hqCostMonthSchema.safeParse(value).success).toBe(false);
      }
    }
  );
  it("requires every category, both flags and strict field names; null alone is unknown", () => {
    expect(hqCostMonthSchema.safeParse({}).success).toBe(false);
    const empty = emptyHqCostMonth();
    for (const field of Object.keys(empty)) {
      const missing = { ...empty } as Record<string, unknown>;
      delete missing[field];
      expect(hqCostMonthSchema.safeParse(missing).success).toBe(false);
    }
    for (const side of ["actual", "budget"] as const) {
      for (const { key } of HQ_COST_CATEGORIES) {
        const missing = structuredClone(empty) as HqCostMonth;
        delete (missing[side] as Partial<typeof missing.actual>)[key];
        expect(hqCostMonthSchema.safeParse(missing).success).toBe(false);
      }
      expect(
        hqCostMonthSchema.safeParse({
          ...empty,
          [side]: { ...empty[side], mystery: null },
        }).success
      ).toBe(false);
    }
    for (const value of [
      { ...empty, extra: true },
      { ...empty, actualComplete: 1 },
      { ...empty, budgetComplete: "true" },
    ]) {
      expect(hqCostMonthSchema.safeParse(value).success).toBe(false);
    }
  });
  it("requires all five corresponding fields for each complete flag independently", () => {
    for (const side of ["actual", "budget"] as const) {
      const complete = {
        ...emptyHqCostMonth(),
        [side]: known(),
        [`${side}Complete`]: true,
      };
      expect(hqCostMonthSchema.safeParse(complete).success).toBe(true);
      for (const { key } of HQ_COST_CATEGORIES) {
        expect(
          hqCostMonthSchema.safeParse({
            ...complete,
            [side]: { ...known(), [key]: null },
          }).success
        ).toBe(false);
      }
    }
    expect(
      hqCostMonthSchema.safeParse({
        actual: known(),
        budget: known(),
        actualComplete: true,
        budgetComplete: true,
      }).success
    ).toBe(true);
    expect(
      hqCostMonthSchema.safeParse({
        ...emptyHqCostMonth(),
        actual: known(),
        actualComplete: false,
      }).success
    ).toBe(true);
  });
  it("rejects noncanonical persisted amounts rather than repairing state", () => {
    for (const amount of ["0", "1.0", "01.00", " 1.00"]) {
      expect(
        hqCostPersistedMonthSchema.safeParse({
          ...emptyHqCostMonth(),
          actual: { ...known(), staff: amount },
        }).success
      ).toBe(false);
      const plan = emptyHqCostPlan(2027);
      plan.revision = 1;
      plan.updatedAt = "2026-12-04T20:00:00.000Z";
      plan.updatedBy = 7;
      plan.months[0].actual.staff = amount;
      expect(hqCostPlanSchema.safeParse(plan).success).toBe(false);
    }
  });
  it("enforces null revision metadata coherence, valid dates and exactly twelve months", () => {
    const plan = emptyHqCostPlan(2027);
    for (const patch of [
      { updatedAt: "2026-12-04T20:00:00.000Z" },
      { updatedBy: 1 },
      { revision: 1 },
      { revision: 0 },
      { revision: undefined },
      { updatedAt: undefined },
      { updatedBy: undefined },
      { months: [] },
      { months: [...plan.months, emptyHqCostMonth()] },
      { extra: true },
    ])
      expect(hqCostPlanSchema.safeParse({ ...plan, ...patch }).success).toBe(
        false
      );
    const unsaved = emptyHqCostPlan(2027);
    unsaved.months[0].actual.staff = "0.00";
    expect(hqCostPlanSchema.safeParse(unsaved).success).toBe(false);
    const saved = {
      ...plan,
      revision: 1,
      updatedBy: 7,
      updatedAt: "2026-12-04T20:00:00.000Z",
    };
    expect(hqCostPlanSchema.safeParse(saved).success).toBe(true); // A saved clear is still revisioned.
    for (const patch of [
      { updatedAt: null },
      { updatedBy: null },
      { updatedBy: 0 },
      { revision: HQ_COST_MAX_REVISION + 1 },
    ]) {
      expect(hqCostPlanSchema.safeParse({ ...saved, ...patch }).success).toBe(
        false
      );
    }
  });
  it.each([
    "2027-02-29T00:00:00.000Z",
    "2027-04-31T00:00:00.000Z",
    "2027-01-01",
    "2027-01-01T00:00:00Z",
    "2027-01-01T24:00:00.000Z",
    "2027-01-01T00:00:00.000+00:00",
  ])("rejects invalid/non-UTC timestamp %s", at => {
    expect(hqCostUtcTimestampSchema.safeParse(at).success).toBe(false);
  });
  it("accepts leap dates and min/max years and revisions", () => {
    expect(
      hqCostUtcTimestampSchema.safeParse("2028-02-29T00:00:00.000Z").success
    ).toBe(true);
    for (const year of [2000, 2100])
      expect(emptyHqCostPlan(year).year).toBe(year);
    for (const expectedRevision of [null, 1, HQ_COST_MAX_REVISION])
      expect(
        hqCostClientSaveSchema.safeParse({ ...input(), expectedRevision })
          .success
      ).toBe(true);
  });
  it("keeps client authority separate, trims bounded reasons and owns a strict deep copy", () => {
    const client = input();
    const source = { ...client, actorId: 7, reason: "  Owner approved  " };
    const parsed = validateHqCostSave(source);
    source.values.actual.staff = "9.99";
    expect(parsed.values.actual.staff).toBeNull();
    expect(parsed.reason).toBe("Owner approved");
    expect(
      hqCostClientSaveSchema.safeParse({ ...client, actorId: 7 }).success
    ).toBe(false);
    expect(hqCostStoreSaveSchema.safeParse(client).success).toBe(false);
    for (const patch of [
      { year: 1999 },
      { year: 2101 },
      { year: "2027" },
      { month: 0 },
      { month: 13 },
      { month: 1.1 },
      { expectedRevision: undefined },
      { expectedRevision: 0 },
      { expectedRevision: "1" },
      { reason: "" },
      { reason: "  " },
      { reason: "x".repeat(501) },
      { reason: "a\nb" },
      { reason: "a\u0000b" },
      { actorId: 0 },
      { actorId: "7" },
      { actorId: Number.MAX_SAFE_INTEGER + 1 },
      { datasetId: "hq-targets-v1:2027" },
      { updatedAt: "2026-12-04T00:00:00.000Z" },
      { months: [] },
      { values: {} },
    ])
      expect(() =>
        validateHqCostSave({ ...input(), actorId: 7, ...patch })
      ).toThrow("INPUT_INVALID");
    expect(
      hqCostClientSaveSchema.parse({ ...input(), reason: "x".repeat(500) })
        .reason
    ).toHaveLength(500);
    expect(() => emptyHqCostPlan(1999)).toThrow("INPUT_INVALID");
    expect(new HqCostsError("secret" as never).message).toBe(
      "STORE_UNAVAILABLE"
    );
  });
});

describe("exact costs totals and income less entered costs", () => {
  it("does not invent zero or complete totals for missing or unconfirmed amounts", () => {
    expect(costMonthTotals(emptyHqCostMonth())).toEqual({
      actual: null,
      budget: null,
      enteredActual: null,
      enteredBudget: null,
    });
    const partial = emptyHqCostMonth();
    partial.actual.staff = "0.00";
    partial.budget.staff = "0.10";
    partial.budget.other = "0.20";
    expect(costMonthTotals(partial)).toEqual({
      actual: null,
      budget: null,
      enteredActual: "0.00",
      enteredBudget: "0.30",
    });
    const allKnown = {
      ...emptyHqCostMonth(),
      actual: known("1.00"),
      budget: known("0.00"),
    };
    expect(costMonthTotals(allKnown)).toEqual({
      actual: null,
      budget: null,
      enteredActual: "5.00",
      enteredBudget: "0.00",
    });
    expect(costMonthTotals({ ...allKnown, actualComplete: true })).toEqual({
      actual: "5.00",
      budget: null,
      enteredActual: "5.00",
      enteredBudget: "0.00",
    });
    expect(
      costMonthTotals({
        ...allKnown,
        actualComplete: true,
        budgetComplete: true,
      }).budget
    ).toBe("0.00");
  });
  it("uses exact pennies for five maximum cells and leaves its input untouched", () => {
    const value = {
      actual: known("999999999999.99"),
      budget: known("0.1"),
      actualComplete: true,
      budgetComplete: true,
    };
    const before = structuredClone(value);
    expect(costMonthTotals(value)).toEqual({
      actual: "4999999999999.95",
      enteredActual: "4999999999999.95",
      budget: "0.50",
      enteredBudget: "0.50",
    });
    expect(value).toEqual(before);
    expect(() =>
      costMonthTotals({ ...emptyHqCostMonth(), actualComplete: true })
    ).toThrow("INPUT_INVALID");
    expect(() =>
      costMonthTotals({
        ...emptyHqCostMonth(),
        actual: { ...known(), staff: "NaN" },
      })
    ).toThrow("INPUT_INVALID");
  });
  it.each([
    [null, null, null],
    [null, "0.00", null],
    ["0.00", null, null],
    ["0.00", "0.00", "0.00"],
    ["0.30", "0.20", "0.10"],
    ["0.10", "0.30", "-0.20"],
    ["-1.00", "0.10", "-1.10"],
    ["999999999999999.99", "4999999999999.95", "995000000000000.04"],
  ])(
    "subtracts provided income %s and entered subtotal %s exactly",
    (income, costs, result) => {
      expect(incomeLessEnteredCosts(income, costs)).toBe(result);
    }
  );
  it.each([
    "",
    " ",
    "1",
    "1.0",
    "01.00",
    "1e2",
    "NaN",
    "-0.00",
    "1.001",
    "9".repeat(41) + ".00",
    1,
    undefined,
  ])("rejects malformed helper amounts %s", amount => {
    expect(() => incomeLessEnteredCosts(amount as never, "0.00")).toThrow(
      "INPUT_INVALID"
    );
    expect(() => incomeLessEnteredCosts("0.00", amount as never)).toThrow(
      "INPUT_INVALID"
    );
  });
  it("rejects negative entered costs but allows negative provided income and exact negative output", () => {
    expect(() => incomeLessEnteredCosts("1.00", "-1.00")).toThrow(
      "INPUT_INVALID"
    );
    expect(incomeLessEnteredCosts("-0.01", "0.00")).toBe("-0.01");
  });
});
