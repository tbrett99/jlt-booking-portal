import { describe, expect, it } from "vitest";
import {
  AGREEMENT_FEE_SCHEDULE_SCOPE_NOTICE,
  AGREEMENT_FEE_SCHEDULE_VAT_NOTICE,
  CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
  agreementFeeScheduleEqual,
  agreementFeeScheduleSchema,
  formatAgreementFee,
  getCurrentAgreementFeeSchedule,
  snapshotAgreementFeeSchedule,
} from "../shared/agreement-fee-schedule";

const mutableSchedule = () =>
  JSON.parse(JSON.stringify(getCurrentAgreementFeeSchedule()));

describe("agreement fee schedule snapshots", () => {
  it("uses exactly the approved GBP totals including VAT and the correct Trio joining fee", () => {
    const schedule = getCurrentAgreementFeeSchedule();
    expect(CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION).toBe(
      "membership-fees-2026-12-22-v2"
    );
    expect(schedule).toEqual({
      version: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
      currency: "GBP",
      vatIncluded: true,
      prices: [
        {
          membershipType: "solo",
          joiningFeePence: 69_700,
          businessClassMonthlyPence: 8_700,
          firstClassMonthlyPence: 12_700,
        },
        {
          membershipType: "duo",
          joiningFeePence: 99_700,
          businessClassMonthlyPence: 12_700,
          firstClassMonthlyPence: 16_700,
        },
        {
          membershipType: "trio",
          joiningFeePence: 149_700,
          businessClassMonthlyPence: 16_700,
          firstClassMonthlyPence: 20_700,
        },
      ],
    });
    const [solo, duo, trio] = schedule.prices;
    expect([
      duo.joiningFeePence - solo.joiningFeePence,
      trio.joiningFeePence - solo.joiningFeePence,
    ]).toEqual([30_000, 80_000]);
    for (const field of [
      "businessClassMonthlyPence",
      "firstClassMonthlyPence",
    ] as const)
      expect([duo[field] - solo[field], trio[field] - solo[field]]).toEqual([
        4_000, 8_000,
      ]);
    expect(AGREEMENT_FEE_SCHEDULE_VAT_NOTICE).toBe(
      "All fees shown include VAT."
    );
    expect(AGREEMENT_FEE_SCHEDULE_SCOPE_NOTICE).toMatch(
      /individually agreed discount or legacy rate.*not replaced/
    );
  });

  it("returns fresh canonical detached snapshots with every nested level frozen", () => {
    const supplied = mutableSchedule();
    const snapshot = snapshotAgreementFeeSchedule(supplied);
    expect(snapshot).not.toBe(supplied);
    expect(snapshot.prices).not.toBe(supplied.prices);
    expect(snapshot.prices[0]).not.toBe(supplied.prices[0]);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.prices)).toBe(true);
    expect(snapshot.prices.every(Object.isFrozen)).toBe(true);
    supplied.version = "changed-after-snapshot";
    supplied.prices[0].joiningFeePence = 1;
    supplied.prices.reverse();
    expect(snapshot).toEqual(getCurrentAgreementFeeSchedule());
    expect(() => {
      snapshot.prices[0].joiningFeePence = 1;
    }).toThrow();
    expect(() => {
      snapshot.prices.pop();
    }).toThrow();
    expect(getCurrentAgreementFeeSchedule()).not.toBe(
      getCurrentAgreementFeeSchedule()
    );
    expect(Object.keys(snapshot)).toEqual([
      "version",
      "currency",
      "vatIncluded",
      "prices",
    ]);
    expect(Object.keys(snapshot.prices[0])).toEqual([
      "membershipType",
      "joiningFeePence",
      "businessClassMonthlyPence",
      "firstClassMonthlyPence",
    ]);
  });

  it("preserves valid recorded versions and values instead of injecting current prices", () => {
    const supplied = mutableSchedule();
    supplied.version = "recorded-schedule-v0";
    supplied.prices[0].joiningFeePence = 42_000;
    expect(snapshotAgreementFeeSchedule(supplied)).toEqual(supplied);
    expect(
      agreementFeeScheduleEqual(supplied, getCurrentAgreementFeeSchedule())
    ).toBe(false);
    expect(
      agreementFeeScheduleSchema.safeParse({
        ...supplied,
        version: "x".repeat(64),
      }).success
    ).toBe(true);
  });

  it("parses and freezes the exact archived v1 schedule without migrating its Trio fee to v2", () => {
    const archived = {
      version: "membership-fees-2026-12-22-v1",
      currency: "GBP",
      vatIncluded: true,
      prices: [
        {
          membershipType: "solo",
          joiningFeePence: 69_700,
          businessClassMonthlyPence: 8_700,
          firstClassMonthlyPence: 12_700,
        },
        {
          membershipType: "duo",
          joiningFeePence: 99_700,
          businessClassMonthlyPence: 12_700,
          firstClassMonthlyPence: 16_700,
        },
        {
          membershipType: "trio",
          joiningFeePence: 134_700,
          businessClassMonthlyPence: 16_700,
          firstClassMonthlyPence: 20_700,
        },
      ],
    };
    const before = JSON.stringify(archived);
    expect(agreementFeeScheduleSchema.parse(archived)).toEqual(archived);
    const snapshot = snapshotAgreementFeeSchedule(archived);
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(JSON.stringify(archived)).toBe(before);
    expect(snapshot.version).toBe("membership-fees-2026-12-22-v1");
    expect(snapshot.prices[2].joiningFeePence).toBe(134_700);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.prices)).toBe(true);
    expect(snapshot.prices.every(Object.isFrozen)).toBe(true);
    archived.version = "changed-after-read";
    archived.prices[2].joiningFeePence = 1;
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(() => {
      snapshot.prices[2].joiningFeePence = 149_700;
    }).toThrow(TypeError);
    expect(
      agreementFeeScheduleEqual(snapshot, getCurrentAgreementFeeSchedule())
    ).toBe(false);
  });

  it.each([
    "",
    "x".repeat(65),
    "v 1",
    "v/1",
    "v\n1",
    "v\u0000",
    "v\u202e",
    "💩",
    1,
    null,
  ])("rejects malformed schedule version %j", version => {
    expect(() =>
      snapshotAgreementFeeSchedule({ ...mutableSchedule(), version })
    ).toThrow();
  });

  it.each([
    ["missing snapshot", () => undefined],
    ["null snapshot", () => null],
    ["unknown top-level field", () => ({ ...mutableSchedule(), hiddenFee: 1 })],
    ["wrong currency", () => ({ ...mutableSchedule(), currency: "EUR" })],
    ["VAT excluded", () => ({ ...mutableSchedule(), vatIncluded: false })],
    [
      "missing VAT",
      () => {
        const value = mutableSchedule();
        delete value.vatIncluded;
        return value;
      },
    ],
    [
      "missing row",
      () => {
        const value = mutableSchedule();
        value.prices.pop();
        return value;
      },
    ],
    [
      "extra row",
      () => {
        const value = mutableSchedule();
        value.prices.push(value.prices[0]);
        return value;
      },
    ],
    [
      "reordered rows",
      () => {
        const value = mutableSchedule();
        value.prices.reverse();
        return value;
      },
    ],
    [
      "unknown nested field",
      () => {
        const value = mutableSchedule();
        value.prices[0].hiddenFee = 1;
        return value;
      },
    ],
    [
      "duplicate membership type",
      () => {
        const value = mutableSchedule();
        value.prices[1].membershipType = "solo";
        return value;
      },
    ],
    [
      "negative fee",
      () => {
        const value = mutableSchedule();
        value.prices[0].joiningFeePence = -1;
        return value;
      },
    ],
    [
      "fractional pence",
      () => {
        const value = mutableSchedule();
        value.prices[0].joiningFeePence = 1.5;
        return value;
      },
    ],
    [
      "string fee",
      () => {
        const value = mutableSchedule();
        value.prices[0].joiningFeePence = "69700";
        return value;
      },
    ],
    [
      "excessive fee",
      () => {
        const value = mutableSchedule();
        value.prices[0].joiningFeePence = 100_000_000;
        return value;
      },
    ],
    [
      "NaN fee",
      () => {
        const value = mutableSchedule();
        value.prices[0].joiningFeePence = NaN;
        return value;
      },
    ],
    [
      "infinite fee",
      () => {
        const value = mutableSchedule();
        value.prices[0].joiningFeePence = Infinity;
        return value;
      },
    ],
  ] as [string, () => unknown][])(
    "rejects %s without defaults or coercion",
    (_name, value) => {
      expect(() => snapshotAgreementFeeSchedule(value())).toThrow();
    }
  );

  it("compares canonical values and treats historical absence as absence, never today's rates", () => {
    expect(agreementFeeScheduleEqual(undefined, undefined)).toBe(true);
    expect(
      agreementFeeScheduleEqual(undefined, getCurrentAgreementFeeSchedule())
    ).toBe(false);
    expect(
      agreementFeeScheduleEqual(getCurrentAgreementFeeSchedule(), undefined)
    ).toBe(false);
    expect(agreementFeeScheduleEqual(null, null)).toBe(false);
    const schedule = getCurrentAgreementFeeSchedule();
    const reordered = {
      prices: schedule.prices.map(row => ({
        firstClassMonthlyPence: row.firstClassMonthlyPence,
        businessClassMonthlyPence: row.businessClassMonthlyPence,
        joiningFeePence: row.joiningFeePence,
        membershipType: row.membershipType,
      })),
      vatIncluded: true,
      currency: "GBP",
      version: schedule.version,
    };
    expect(agreementFeeScheduleEqual(schedule, reordered)).toBe(true);
    expect(JSON.stringify(snapshotAgreementFeeSchedule(reordered))).toBe(
      JSON.stringify(schedule)
    );
  });

  it.each([
    [0, "£0.00"],
    [1, "£0.01"],
    [69_700, "£697.00"],
    [134_700, "£1,347.00"],
    [149_700, "£1,497.00"],
    [99_999_999, "£999,999.99"],
  ])("formats %i pence as %s in fixed en-GB GBP format", (pence, expected) => {
    expect(formatAgreementFee(pence)).toBe(expected);
  });
});
