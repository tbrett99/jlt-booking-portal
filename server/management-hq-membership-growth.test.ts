import { beforeAll, describe, expect, it } from "vitest";
import {
  buildHqMembershipGrowth,
  hqMembershipGrowthSchema,
} from "../shared/management-hq-membership-growth";
import {
  buildHqPeopleDirectory,
  buildHqPeopleMembership,
  buildHqPeopleMovements,
  hqPeoplePeriod,
  type HqPeopleDirectoryRow,
} from "./management-hq-portal-people";

beforeAll(() => {
  for (const key of [
    "DATABASE_URL",
    "DRIZZLE_DATABASE_URL",
    "MYSQL_URL",
    "DB_HOST",
    "TEST_DATABASE_URL",
  ])
    expect(
      process.env[key],
      `${key} must be absent in offline tests`
    ).toBeUndefined();
});
const now = new Date("2026-12-04T16:00:00.000Z");
const row = (
  id: number,
  patch: Partial<HqPeopleDirectoryRow> = {}
): HqPeopleDirectoryRow => ({
  userId: id,
  name: `Synthetic person ${id}`,
  uniqueAgentId: `SYN-${id}`,
  membershipTier: "Business Class",
  agentStatus: "active",
  portalStatus: "active",
  dateJoined: null,
  teamId: null,
  linkedTeamId: null,
  teamTier: null,
  ...patch,
});
function growth(
  dates: Array<string | null>,
  input = { year: 2026, month: 12 } as {
    year: number;
    month?: number;
    mode?: "month" | "week";
  },
  asOf = now
) {
  const persons = buildHqPeopleDirectory(
    dates.map((dateJoined, i) => row(i + 1, { dateJoined }))
  );
  const period = hqPeoplePeriod(input, asOf);
  const { partial: _, ...growthPeriod } = period;
  const value = buildHqMembershipGrowth(persons, growthPeriod);
  expect(hqMembershipGrowthSchema.safeParse(value).success).toBe(true);
  expect(value.joined.current).toBe(
    buildHqPeopleMovements(persons, [], period).joinedPersons
  );
  return value;
}

describe("bounded membership growth date-only comparison", () => {
  it("compares current London fourth with the prior first four inclusive dates, never its full month", () => {
    const value = growth([
      "2026-12-01",
      "2026-12-04",
      "2026-12-05",
      "2026-11-01",
      "2026-11-04",
      "2026-11-05",
      "2026-11-30",
    ]);
    expect(value.joined).toEqual({
      current: 2,
      previous: 2,
      change: 0,
      basis: "matched_london_dates",
      previousFrom: "2026-11-01",
      previousToExclusive: "2026-11-05",
    });
  });
  it("preserves complete-month comparisons of unequal lengths and does not discard late prior joins", () => {
    const value = growth(
      ["2026-10-31", "2026-11-01", "2026-11-30", "2026-12-01"],
      { year: 2026, month: 11 }
    );
    expect(value.joined).toEqual({
      current: 2,
      previous: 1,
      change: 1,
      basis: "complete_calendar_months",
      previousFrom: "2026-10-01",
      previousToExclusive: "2026-11-01",
    });
  });
  it("crosses January to prior December without needing another year query", () => {
    expect(
      growth(["2025-12-31", "2026-01-01"], { year: 2026, month: 1 }).joined
    ).toMatchObject({
      current: 1,
      previous: 1,
      previousFrom: "2025-12-01",
      previousToExclusive: "2026-01-01",
    });
  });
  it("handles leap February and rejects impossible explicit join dates", () => {
    const value = growth(
      ["2024-02-29", "2024-02-30", "2024-03-01", "2024-03-29"],
      { year: 2024, month: 3 },
      new Date("2024-03-29T12:00:00.000Z")
    );
    expect(value.joined).toMatchObject({
      current: 2,
      previous: 1,
      basis: "matched_london_dates",
      previousToExclusive: "2024-03-01",
    });
    expect(value.missingJoinDates).toBe(1);
  });
  it.each([
    ["2026-03-29T12:00:00.000Z", 2026, 3],
    ["2026-03-31T12:00:00.000Z", 2026, 3],
    ["2024-03-30T12:00:00.000Z", 2024, 3],
    ["2026-05-31T12:00:00.000Z", 2026, 5],
  ])(
    "withholds comparison rather than clamp a shorter prior month at %s",
    (asOf, year, month) => {
      const value = growth(
        [`${year}-${String(month).padStart(2, "0")}-01`],
        { year, month },
        new Date(asOf)
      );
      expect(value.joined).toEqual({
        current: 1,
        previous: null,
        change: null,
        basis: "unavailable",
        previousFrom: null,
        previousToExclusive: null,
      });
      expect(value.mix[0].count).toBe(1);
    }
  );
  it("uses London date around UTC midnight and does not claim equal elapsed instants across DST", () => {
    const value = growth(
      ["2026-06-04", "2026-06-05", "2026-05-04", "2026-05-05"],
      { year: 2026, month: 6 },
      new Date("2026-06-03T23:30:00.000Z")
    );
    expect(value.period.rangeEnd).toBe("2026-06-05");
    expect(value.joined).toMatchObject({
      current: 1,
      previous: 1,
      basis: "matched_london_dates",
      previousToExclusive: "2026-05-05",
    });
    const march = growth(["2026-03-31", "2026-02-28"], {
      year: 2026,
      month: 3,
    });
    expect(march.period.cutoffAt).toBe("2026-03-31T23:00:00.000Z");
    expect(march.joined.basis).toBe("complete_calendar_months");
    const october = growth(["2026-10-31", "2026-09-30"], {
      year: 2026,
      month: 10,
    });
    expect(october.period.cutoffAt).toBe("2026-11-01T00:00:00.000Z");
    expect(october.joined.basis).toBe("complete_calendar_months");
  });
  it("distinguishes the last day's partial month from a fully closed month", () => {
    expect(
      growth(
        [],
        { year: 2026, month: 11 },
        new Date("2026-11-30T12:00:00.000Z")
      ).joined
    ).toMatchObject({
      basis: "matched_london_dates",
      previousToExclusive: "2026-10-31",
    });
    expect(
      growth(
        [],
        { year: 2026, month: 11 },
        new Date("2026-12-01T00:00:00.000Z")
      ).joined
    ).toMatchObject({
      basis: "complete_calendar_months",
      previousToExclusive: "2026-11-01",
    });
  });
  it.each([
    { year: 2026 },
    { year: 2026, month: 12, mode: "week" as const },
    { year: 2027, month: 1 },
  ])(
    "withholds week/annual/future comparison and retains honest current mix for %j",
    input => {
      const value = growth(["2026-12-01", null], input);
      expect(value.joined).toMatchObject({
        previous: null,
        change: null,
        basis: "unavailable",
        previousFrom: null,
        previousToExclusive: null,
      });
      expect(value.mix).toEqual([{ tier: "Business Class", count: 2 }]);
      expect(value.missingJoinDates).toBe(1);
      if (input.year === 2027) expect(value.joined.current).toBe(0);
    }
  );
  it("unknown/invalid dates never become account-created joins; deduped current status does not filter join evidence", () => {
    const persons = buildHqPeopleDirectory([
      row(1, { dateJoined: "2026-12-04", agentStatus: "cancelled" }),
      row(1, { dateJoined: "2026-12-04", agentStatus: "cancelled" }),
      ...[
        null,
        "",
        "04/12/2026",
        "2026-02-29",
        "2026-12-04T12:00:00Z",
        "9999-13-01",
      ].map((dateJoined, i) => row(i + 2, { dateJoined })),
      row(20, { dateJoined: "1899-01-01" }), // same explicit-date validity as the original reader
    ]);
    const period = hqPeoplePeriod({ year: 2026, month: 12 }, now);
    const { partial: _, ...selected } = period;
    const value = buildHqMembershipGrowth(persons, selected);
    expect(value.joined.current).toBe(1);
    expect(value.joined.current).toBe(
      buildHqPeopleMovements(persons, [], period).joinedPersons
    );
    expect(value.missingJoinDates).toBe(6);
    expect(value.mix.reduce((n, row) => n + row.count, 0)).toBe(7);
  });
  it("matches current membership tiers including paused/in-notice, team fallback and exempt secondary persons", () => {
    const persons = buildHqPeopleDirectory([
      row(1, {
        membershipTier: "Business Duo",
        teamId: 4,
        linkedTeamId: 4,
        teamTier: "Business Duo",
      }),
      row(2, {
        membershipTier: null,
        teamId: 4,
        linkedTeamId: 4,
        teamTier: "Business Duo",
        agentStatus: "paused",
      }),
      row(3, { agentStatus: "in_notice", membershipTier: null }),
      row(4, { agentStatus: "cancelled" }),
      row(5, { agentStatus: "suspended" }),
    ]);
    const { partial: _, ...period } = hqPeoplePeriod(
      { year: 2026, month: 12 },
      now
    );
    expect(buildHqMembershipGrowth(persons, period).mix).toEqual(
      buildHqPeopleMembership(persons).tiers
    );
    expect(buildHqMembershipGrowth(persons, period).mix).toContainEqual({
      tier: "Business Duo",
      count: 2,
    });
  });
  it("accepts known zeroes without turning unknown prior periods into zero", () => {
    expect(growth([]).joined).toMatchObject({
      current: 0,
      previous: 0,
      change: 0,
    });
    expect(growth([], { year: 2027, month: 1 }).joined.previous).toBeNull();
  });
});

describe("strict growth DTO bounds and arithmetic", () => {
  it("rejects unknown fields at all layers, unsafe numbers, malformed dates/windows and invented trend claims", () => {
    const base = growth(["2026-12-01", "2026-11-01"]);
    const invalid: unknown[] = [
      { ...base, netGrowth: 1 },
      { ...base, retention: 100 },
      { ...base, period: { ...base.period, partial: true } },
      { ...base, joined: { ...base.joined, percent: 100 } },
      { ...base, mix: [{ tier: "Business", count: 1, revenue: 20 }] },
      ...[-1, 0.5, NaN, Infinity, 5001, Number.MAX_SAFE_INTEGER].map(
        current => ({ ...base, joined: { ...base.joined, current } })
      ),
      { ...base, joined: { ...base.joined, change: 12 } },
      { ...base, joined: { ...base.joined, previousFrom: "2026-10-01" } },
      {
        ...base,
        joined: { ...base.joined, previousToExclusive: "2026-12-01" },
      },
      { ...base, period: { ...base.period, rangeEnd: "2026-12-06" } },
      { ...base, period: { ...base.period, cutoffAt: "2026-12-04T16:00:00Z" } },
      {
        ...base,
        period: { ...base.period, cutoffAt: "2026-02-30T16:00:00.000Z" },
      },
      { ...base, period: { ...base.period, rangeStart: "2026-02-30" } },
      { ...base, period: { ...base.period, rangeStart: "0000-01-01" } },
      { ...base, period: { ...base.period, timezone: "UTC" } },
      {
        ...base,
        mix: [
          { tier: "Same", count: 1 },
          { tier: "Same", count: 1 },
        ],
      },
      {
        ...base,
        mix: [
          { tier: "A", count: 5000 },
          { tier: "B", count: 1 },
        ],
      },
      { ...base, mix: [{ tier: "\nsecret", count: 1 }] },
      { ...base, mix: [{ tier: "A".repeat(101), count: 1 }] },
      { ...base, warnings: Array.from({ length: 9 }, () => "note") },
      { ...base, warnings: ["x".repeat(601)] },
      { ...base, missingJoinDates: 5000 },
    ];
    for (const value of invalid)
      expect(
        hqMembershipGrowthSchema.safeParse(value).success,
        JSON.stringify(value)
      ).toBe(false);
  });
  it("rejects fabricated unavailable/populated comparisons, weekly comparisons, and future zero mistaken for joins", () => {
    const value = growth([]);
    expect(
      hqMembershipGrowthSchema.safeParse({
        ...value,
        joined: { ...value.joined, basis: "unavailable" },
      }).success
    ).toBe(false);
    const future = growth([], { year: 2027, month: 1 });
    expect(
      hqMembershipGrowthSchema.safeParse({
        ...future,
        joined: { ...future.joined, current: 1 },
      }).success
    ).toBe(false);
    const week = growth([], { year: 2026, month: 12, mode: "week" });
    expect(
      hqMembershipGrowthSchema.safeParse({ ...week, joined: value.joined })
        .success
    ).toBe(false);
  });
  it("enforces the exact directory and tier caps without returning sampled summaries", () => {
    const { partial: _, ...period } = hqPeoplePeriod(
      { year: 2026, month: 12 },
      now
    );
    const person = { dateJoined: null, status: "active", tier: "Business" };
    const exact = buildHqMembershipGrowth(
      Array.from({ length: 5000 }, () => person),
      period
    );
    expect(exact.missingJoinDates).toBe(5000);
    expect(exact.mix[0].count).toBe(5000);
    expect(() =>
      buildHqMembershipGrowth(
        Array.from({ length: 5001 }, () => person),
        period
      )
    ).toThrow("ROW_LIMIT");
    expect(
      buildHqMembershipGrowth(
        Array.from({ length: 100 }, (_, i) => ({
          ...person,
          tier: `Tier ${i}`,
        })),
        period
      ).mix
    ).toHaveLength(100);
    expect(() =>
      buildHqMembershipGrowth(
        Array.from({ length: 101 }, (_, i) => ({
          ...person,
          tier: `Tier ${i}`,
        })),
        period
      )
    ).toThrow("ROW_LIMIT");
    expect(
      hqMembershipGrowthSchema.safeParse({
        ...exact,
        mix: Array.from({ length: 101 }, (_, i) => ({
          tier: `Tier ${i}`,
          count: 1,
        })),
      }).success
    ).toBe(false);
  });
});
