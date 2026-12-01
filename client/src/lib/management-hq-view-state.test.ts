import { afterEach, describe, expect, it } from "vitest";
import {
  clearManagementHqViewState,
  getManagementHqCurrentPeriod,
  getManagementHqGrowthFilters,
  getManagementHqViewState,
  resetManagementHqViewState,
  setManagementHqGrowthFilters,
  setManagementHqViewState,
} from "./management-hq-view-state";
afterEach(() => clearManagementHqViewState());
describe("actor-scoped HQ route memory", () => {
  it("defaults to business overview and current London month", () => {
    expect(getManagementHqViewState(47)).toEqual({
      ...getManagementHqCurrentPeriod(),
      tab: "business-overview",
    });
  });
  it.each([
    ["2026-06-30T23:30:00Z", { year: 2026, month: 7 }],
    ["2026-07-31T23:30:00Z", { year: 2026, month: 8 }],
    ["2026-12-31T23:30:00Z", { year: 2026, month: 12 }],
    ["2027-01-01T00:00:00Z", { year: 2027, month: 1 }],
    ["2026-03-29T00:30:00Z", { year: 2026, month: 3 }],
    ["2026-10-25T01:30:00Z", { year: 2026, month: 10 }],
  ])("uses the London calendar at %s", (instant, expected) => {
    expect(getManagementHqCurrentPeriod(new Date(instant))).toEqual(expected);
  });
  it("retains manual year, month and tab for same actor", () => {
    setManagementHqViewState(47, {
      year: 2027,
      month: 8,
      tab: "detailed-booking-reports",
    });
    expect(getManagementHqViewState(47)).toEqual({
      year: 2027,
      month: 8,
      tab: "detailed-booking-reports",
    });
  });
  it("never shares filters across actors", () => {
    setManagementHqViewState(47, { year: 2027, month: 8 });
    expect(getManagementHqViewState(48)).toEqual({
      ...getManagementHqCurrentPeriod(),
      tab: "business-overview",
    });
  });
  it("returns a defensive copy", () => {
    const expected = getManagementHqCurrentPeriod().month;
    const state = getManagementHqViewState(47);
    state.month = 0;
    expect(getManagementHqViewState(47).month).toBe(expected);
  });
  it("returns a defensive copy after updates", () => {
    const state = setManagementHqViewState(47, { month: 3 });
    state.month = 12;
    expect(getManagementHqViewState(47).month).toBe(3);
  });
  it("clears one actor without changing another", () => {
    setManagementHqViewState(47, { month: 3 });
    setManagementHqViewState(48, { month: 4 });
    clearManagementHqViewState(47);
    expect(getManagementHqViewState(47).month).toBe(
      getManagementHqCurrentPeriod().month
    );
    expect(getManagementHqViewState(48).month).toBe(4);
  });
  it("logout clear removes every actor route state", () => {
    setManagementHqViewState(47, { month: 3 });
    setManagementHqViewState(48, { month: 4 });
    clearManagementHqViewState();
    expect(getManagementHqViewState(47).month).toBe(
      getManagementHqCurrentPeriod().month
    );
    expect(getManagementHqViewState(48).month).toBe(
      getManagementHqCurrentPeriod().month
    );
  });
  it("only contains navigation keys, not reports or identities", () => {
    expect(Object.keys(getManagementHqViewState(47)).sort()).toEqual([
      "month",
      "tab",
      "year",
    ]);
  });
  it("reset creates fresh defaults without changing another actor", () => {
    setManagementHqViewState(47, { month: 3 });
    expect(resetManagementHqViewState()).toEqual({
      ...getManagementHqCurrentPeriod(),
      tab: "business-overview",
    });
    expect(getManagementHqViewState(47).month).toBe(3);
  });
  it("supports returning to annual without inferring a month", () => {
    setManagementHqViewState(47, { month: 3 });
    setManagementHqViewState(47, { month: undefined });
    expect(getManagementHqViewState(47).month).toBeUndefined();
  });
  it("remembers the growth tab for one actor without retaining any agent results", () => {
    setManagementHqViewState(47, {
      year: 2026,
      month: 11,
      tab: "agent-growth",
    });
    expect(getManagementHqViewState(47)).toEqual({
      year: 2026,
      month: 11,
      tab: "agent-growth",
    });
    expect(getManagementHqViewState(48).tab).toBe("business-overview");
    expect(Object.keys(getManagementHqViewState(47)).sort()).toEqual([
      "month",
      "tab",
      "year",
    ]);
  });
});

describe("bounded transient applied shortlist filters", () => {
  it("restores only valid input and returns defensive array copies", () => {
    const input = {
      page: 2,
      search: "  reviewed query  ",
      membershipTiers: ["first_class"],
      membershipStatuses: ["active"],
      joinedFrom: "2026-01-01",
      joinedTo: "2026-12-01",
      segment: "growing",
    };
    const result = setManagementHqGrowthFilters(47, input);
    input.membershipTiers.push("business_class");
    result.membershipStatuses!.push("cancelled");
    expect(getManagementHqGrowthFilters(47)).toEqual({
      ...input,
      search: "reviewed query",
      membershipTiers: ["first_class"],
      membershipStatuses: ["active"],
    });
    expect(getManagementHqGrowthFilters(48)).toEqual({ page: 0 });
  });
  it.each([
    { page: 200 },
    { page: -1 },
    { page: 0, search: "x".repeat(101) },
    { page: 0, search: "bad\u0000text" },
    { page: 0, membershipTiers: Array(21).fill("tier") },
    { page: 0, joinedFrom: "2026-02-30" },
    { page: 0, joinedFrom: "2026-12-01", joinedTo: "2026-01-01" },
    { page: 0, rows: [{ name: "must not retain" }] },
    { page: 0, report: { grossSales: "1000" } },
  ])(
    "rejects invalid or result-bearing context %# without replacing valid context",
    invalid => {
      setManagementHqGrowthFilters(47, { page: 1, search: "valid" });
      expect(setManagementHqGrowthFilters(47, invalid)).toEqual({
        page: 1,
        search: "valid",
      });
    }
  );
  it("clears filters on actor clear and all filters on logout", () => {
    setManagementHqGrowthFilters(47, { page: 3, segment: "slowing" });
    setManagementHqGrowthFilters(48, { page: 4 });
    clearManagementHqViewState(47);
    expect(getManagementHqGrowthFilters(47)).toEqual({ page: 0 });
    expect(getManagementHqGrowthFilters(48)).toEqual({ page: 4 });
    clearManagementHqViewState();
    expect(getManagementHqGrowthFilters(48)).toEqual({ page: 0 });
  });
  it("evicts oldest actor navigation and filters together beyond eight actors", () => {
    setManagementHqViewState(1, { year: 2020, month: 5 });
    setManagementHqGrowthFilters(1, { page: 6, search: "oldest" });
    for (let actor = 2; actor <= 9; actor++)
      setManagementHqGrowthFilters(actor, { page: actor });
    expect(getManagementHqGrowthFilters(1)).toEqual({ page: 0 });
    expect(getManagementHqViewState(1)).toEqual({
      ...getManagementHqCurrentPeriod(),
      tab: "business-overview",
    });
    expect(getManagementHqGrowthFilters(9)).toEqual({ page: 9 });
  });
});
