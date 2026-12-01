import { describe, expect, it } from "vitest";
import {
  currentCrmMembership,
  matchesCrmListFilters,
} from "../shared/crm-list-filters";

describe("CRM saved membership consistency", () => {
  it.each([
    ["First Class", "Business Duo", "first_class", "First Class"],
    ["first_class_duo", "Business Duo", "first_class_duo", "First Class Duo"],
    [
      "First Class Trio",
      "Business Trio",
      "first_class_trio",
      "First Class Trio",
    ],
    ["Business Class", "First Class Duo", "business_class", "Business Class"],
    ["Business Class Duo", "First Class Duo", "business_duo", "Business Duo"],
    [
      "business_class_trio",
      "First Class Trio",
      "business_trio",
      "Business Trio",
    ],
    ["Economy", "First Class", "economy", "Economy"],
    ["CORE", "First Class", "core", "CORE"],
    ["Charter", "Business Duo", "charter", "Charter"],
    [" First Class VIP ", "First Class", "unknown", "First Class VIP"],
  ])(
    "uses saved %s instead of conflicting team %s",
    (saved, teamTier, value, label) => {
      const agent = {
        crmProfile: {
          membershipTier: saved,
          teamId: 20,
          agentStatus: "active",
        },
      };
      const teams = [{ id: 20, membershipTier: teamTier }];
      const before = structuredClone({ agent, teams });
      expect(currentCrmMembership(agent, teams)).toEqual({
        value,
        label,
        source: "crm",
      });
      expect(
        matchesCrmListFilters(
          agent,
          { search: "", memberships: [value as any], statuses: ["active"] },
          teams
        )
      ).toBe(true);
      expect({ agent, teams }).toEqual(before);
    }
  );

  it.each([null, undefined, "", "  "])(
    "falls back to the exact linked team only when CRM membership is %s",
    membershipTier => {
      const agent = { crmProfile: { membershipTier, teamId: 20 } };
      expect(
        currentCrmMembership(agent, [
          { id: 19, membershipTier: "Business Trio" },
          { id: 20, membershipTier: "First Class Duo" },
        ])
      ).toEqual({
        value: "first_class_duo",
        label: "First Class Duo",
        source: "team",
      });
    }
  );

  it("never allows unlinked teams or signed history to supply a membership", () => {
    const agent = {
      crmProfile: { membershipTier: null, teamId: 20 },
      joinSession: { membershipTier: "first_class", membershipType: "duo" },
    };
    expect(
      currentCrmMembership(agent, [
        { id: 19, membershipTier: "First Class Duo" },
      ])
    ).toEqual({ value: "unset", label: "Not set", source: "crm" });
    expect(
      currentCrmMembership({ crmProfile: null }, [
        { id: 20, membershipTier: "First Class Duo" },
      ])
    ).toEqual({ value: "unset", label: "Not set", source: "crm" });
  });

  it("keeps a saved membership stable before, after and without team loading", () => {
    const agent = { crmProfile: { membershipTier: "First Class", teamId: 20 } };
    const expected = {
      value: "first_class",
      label: "First Class",
      source: "crm",
    };
    expect(currentCrmMembership(agent)).toEqual(expected);
    expect(
      currentCrmMembership(agent, [{ id: 20, membershipTier: "Business Duo" }])
    ).toEqual(expected);
    expect(
      currentCrmMembership(agent, [
        { id: 20, membershipTier: "First Class Duo" },
      ])
    ).toEqual(expected);
  });
});
