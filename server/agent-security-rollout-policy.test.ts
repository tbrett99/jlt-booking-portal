import { describe, expect, it } from "vitest";
import {
  agentSecurityRolloutEnabled,
  isAgentSecurityRolloutAccount,
} from "./agent-security-rollout-policy";

const AGENT = {
  id: 81,
  role: "agent",
  email: "ordinary-agent@example.test",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  loginMethod: "password",
  merged: false,
};

describe("shared optional agent security rollout policy", () => {
  it.each([undefined, "", "true", "TRUE", "False", "0", " false"])(
    "availability is default-on unless the exact false flag is supplied: %s",
    flag => {
      expect(
        agentSecurityRolloutEnabled({
          PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED: flag,
        })
      ).toBe(true);
    }
  );
  it("exact false disables availability", () => {
    expect(
      agentSecurityRolloutEnabled({
        PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED: "false",
      })
    ).toBe(false);
  });
  it("accepts a fresh active password agent, including a snapshot without merge metadata", () => {
    expect(isAgentSecurityRolloutAccount(AGENT)).toBe(true);
    expect(isAgentSecurityRolloutAccount({ ...AGENT, merged: undefined })).toBe(
      true
    );
    expect(
      isAgentSecurityRolloutAccount({ ...AGENT, id: Number.MAX_SAFE_INTEGER })
    ).toBe(true);
  });
  it.each([
    { id: 0 },
    { id: -1 },
    { id: 1.5 },
    { id: Number.MAX_SAFE_INTEGER + 1 },
    { id: Number.NaN },
    { id: "81" },
    { id: undefined },
    { role: "admin" },
    { role: "super_admin" },
    { role: "staff" },
    { role: "business_staff" },
    { role: "bot" },
    { role: "AGENT" },
    { role: undefined },
    { isActive: false },
    { isActive: 1 },
    { portalStatus: "onboarding" },
    { portalStatus: "paused" },
    { portalStatus: "suspended" },
    { portalStatus: "cancelled" },
    { mustChangePassword: true },
    { mustChangePassword: undefined },
    { loginMethod: "google" },
    { loginMethod: undefined },
    { merged: true },
    { merged: null },
    { merged: 0 },
    { email: " 1T0PBSH3@MAIL.GROKBOT.COM " },
  ])("denies an ineligible or untrusted snapshot %j", patch => {
    expect(isAgentSecurityRolloutAccount({ ...AGENT, ...patch })).toBe(false);
  });
  it("missing accounts are ineligible", () => {
    expect(isAgentSecurityRolloutAccount(null)).toBe(false);
    expect(isAgentSecurityRolloutAccount(undefined)).toBe(false);
  });
});
