import { afterEach, describe, expect, it } from "vitest";
import {
  clearManagementHqViewState,
  getManagementHqViewState,
  resetManagementHqViewState,
  setManagementHqViewState,
} from "./management-hq-view-state";
afterEach(() => clearManagementHqViewState());
describe("actor-scoped HQ route memory", () => {
  it("defaults to business overview and annual current UTC year", () => {
    expect(getManagementHqViewState(47)).toEqual({
      year: new Date().getUTCFullYear(),
      month: undefined,
      tab: "business-overview",
    });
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
    expect(getManagementHqViewState(48).month).toBeUndefined();
  });
  it("returns a defensive copy", () => {
    const state = getManagementHqViewState(47);
    state.month = 12;
    expect(getManagementHqViewState(47).month).toBeUndefined();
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
    expect(getManagementHqViewState(47).month).toBeUndefined();
    expect(getManagementHqViewState(48).month).toBe(4);
  });
  it("logout clear removes every actor route state", () => {
    setManagementHqViewState(47, { month: 3 });
    setManagementHqViewState(48, { month: 4 });
    clearManagementHqViewState();
    expect(getManagementHqViewState(47).month).toBeUndefined();
    expect(getManagementHqViewState(48).month).toBeUndefined();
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
    expect(resetManagementHqViewState().tab).toBe("business-overview");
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
