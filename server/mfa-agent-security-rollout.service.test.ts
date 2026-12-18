import { describe, expect, it } from "vitest";
import { createMfaService } from "./mfa-service";
import { emptyMfaFactor } from "./mfa-store";
import { AT, KEY, fixtureStore, token } from "./mfa-support-test-fixtures";

function fixture() {
  const db = fixtureStore();
  db.state.accounts[2].factor = emptyMfaFactor(2);
  const environment: Record<string, string | undefined> = {
    PORTAL_MFA_ENABLED: "true",
    PORTAL_MFA_ENCRYPTION_KEY: KEY,
    PORTAL_MFA_ENROLMENT_USER_IDS: "",
    PORTAL_MFA_ADMIN_ENROLMENT_ENABLED: "true",
  };
  let at = AT;
  const service = createMfaService({
    store: db.mfa,
    env: () => environment,
    now: () => at,
  });
  const account = () => db.state.accounts[2].account!;
  const factor = () => db.state.accounts[2].factor;
  const begin = async () =>
    service.beginMfaEnrolment(
      2,
      "Agent",
      await service.verifyMfaPassword(2, "correct password")
    );
  const confirm = async (pending: Awaited<ReturnType<typeof begin>>) =>
    service.confirmMfaEnrolment(
      2,
      pending.enrolmentId,
      token(pending.secret, at)
    );
  return {
    db,
    service,
    environment,
    account,
    factor,
    begin,
    confirm,
    advance() {
      at = new Date(at.getTime() + 30_000);
    },
    get at() {
      return at;
    },
  };
}

describe("real service optional all-agent Authenticator rollout", () => {
  it("default-on non-pilot active password agent verifies password, enrols, and retains the existing disable flow", async () => {
    const f = fixture();
    expect(f.service.canEnrolMfa(f.account())).toBe(true);
    expect(f.service.agentMfaEnrolmentAvailable(f.account())).toBe(true);
    expect(f.service.adminMfaEnrolmentAvailable(f.account())).toBe(false);
    const pending = await f.begin();
    const activated = await f.confirm(pending);
    expect(activated.recoveryCodes).toHaveLength(10);
    expect(f.factor()).toMatchObject({
      enabled: true,
      version: 1,
      pendingIdHash: null,
    });
    f.advance();
    const proof = await f.service.verifyMfaPassword(2, "correct password");
    await expect(
      f.service.disableMfa(2, token(pending.secret, f.at), proof)
    ).resolves.toEqual({ version: 2 });
    expect(f.factor()).toMatchObject({ enabled: false, encryptedSeed: null });
    expect(f.db.state.accounts[2].recoveries).toHaveLength(0);
  });
  it.each([undefined, "", "true", "FALSE", " false"])(
    "rollout flag %s is availability-on",
    flag => {
      const f = fixture();
      f.environment.PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED = flag;
      expect(f.service.canEnrolMfa(f.account())).toBe(true);
    }
  );
  it("exact rollout-off denies ordinary agents but preserves the valid pilot and explicitly enabled admin paths", async () => {
    const f = fixture();
    f.environment.PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED = "false";
    expect(f.service.canEnrolMfa(f.account())).toBe(false);
    expect(f.service.agentMfaEnrolmentAvailable(f.account())).toBe(false);
    await expect(f.begin()).rejects.toMatchObject({ code: "FORBIDDEN" });
    f.environment.PORTAL_MFA_ENROLMENT_USER_IDS = "2";
    expect(f.service.canEnrolMfa(f.account())).toBe(true);
    await expect(f.confirm(await f.begin())).resolves.toMatchObject({
      version: 1,
    });
    expect(f.service.canEnrolMfa(f.db.state.accounts[1].account)).toBe(true);
    f.environment.PORTAL_MFA_ADMIN_ENROLMENT_ENABLED = "false";
    expect(f.service.canEnrolMfa(f.db.state.accounts[1].account)).toBe(false);
  });
  it.each(["2,invalid", "0", "", "-2", "02"])(
    "invalid pilot allowlist stays denied with rollout-off: %s",
    ids => {
      const f = fixture();
      f.environment.PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED = "false";
      f.environment.PORTAL_MFA_ENROLMENT_USER_IDS = ids;
      expect(f.service.canEnrolMfa(f.account())).toBe(false);
    }
  );
  it.each([
    { PORTAL_MFA_ENABLED: "false" },
    { PORTAL_MFA_ENABLED: undefined },
    { PORTAL_MFA_ENCRYPTION_KEY: undefined },
    { PORTAL_MFA_ENCRYPTION_KEY: "invalid" },
  ])(
    "MFA enabled plus configured encryption remains prerequisite %j",
    patch => {
      const f = fixture();
      Object.assign(f.environment, patch);
      expect(f.service.canEnrolMfa(f.account())).toBe(false);
      expect(f.service.agentMfaEnrolmentAvailable(f.account())).toBe(false);
      expect(f.db.trace).toHaveLength(0);
    }
  );
  it.each([
    { merged: true },
    { isActive: false },
    { portalStatus: "onboarding" },
    { portalStatus: "paused" },
    { portalStatus: "suspended" },
    { mustChangePassword: true },
    { loginMethod: "google" },
    { role: "staff" },
    { role: "business_staff" },
    { role: "bot" },
    { email: " 1T0PBSH3@MAIL.GROKBOT.COM " },
  ])("fresh locked account changes deny begin and confirm %j", async patch => {
    const f = fixture();
    const pending = await f.begin();
    const proof = await f.service.verifyMfaPassword(2, "correct password");
    Object.assign(f.account(), patch);
    expect(f.service.agentMfaEnrolmentAvailable(f.account())).toBe(false);
    await expect(
      f.service.beginMfaEnrolment(2, "Agent", proof)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.confirm(pending)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(f.factor().enabled).toBe(false);
    expect(f.db.state.accounts[2].recoveries).toHaveLength(0);
  });
  it("turning rollout off after begin denies fresh non-pilot confirmation", async () => {
    const f = fixture();
    const pending = await f.begin();
    f.environment.PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED = "false";
    await expect(f.confirm(pending)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(f.factor().enabled).toBe(false);
  });
  it("pending assisted recovery cannot use ordinary begin or confirm even when agent rollout is enabled", async () => {
    const f = fixture();
    const pending = await f.begin();
    const proof = await f.service.verifyMfaPassword(2, "correct password");
    f.factor().enabled = true;
    f.factor().encryptedSeed = null;
    expect(await f.service.readMfaState(2)).toMatchObject({
      recoveryRequired: true,
    });
    await expect(
      f.service.beginMfaEnrolment(2, "Agent", proof)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.confirm(pending)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(f.factor().encryptedSeed).toBeNull();
    expect(f.db.state.accounts[2].recoveries).toHaveLength(0);
  });
  it("wrong password, stale hash, lockout, and reused confirmation remain rejected", async () => {
    const f = fixture();
    await expect(f.service.verifyMfaPassword(2, "wrong")).rejects.toMatchObject(
      { code: "BAD_REQUEST" }
    );
    const proof = await f.service.verifyMfaPassword(2, "correct password");
    await expect(
      f.service.beginMfaEnrolment(2, "Agent", {
        ...proof,
        passwordHash: "stale",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const pending = await f.begin();
    f.factor().blockedUntil = new Date(AT.getTime() + 60_000);
    await expect(f.confirm(pending)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
    f.factor().blockedUntil = null;
    await f.confirm(pending);
    await expect(f.confirm(pending)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(f.factor().version).toBe(1);
  });
});
