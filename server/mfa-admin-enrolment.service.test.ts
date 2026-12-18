import { describe, expect, it, vi } from "vitest";
import { hashSync } from "bcryptjs";
import { Secret, TOTP } from "otpauth";
import { createMfaService, type MfaPasswordProof } from "./mfa-service";
import {
  emptyMfaFactor,
  type MfaAccount,
  type MfaStore,
  type MfaTransaction,
} from "./mfa-store";

const KEY = "12".repeat(32);
const AT = new Date("2026-12-09T12:00:00Z");
function fixture(role = "admin") {
  const account: MfaAccount & { role: string } = {
    id: 81,
    openId: "offline-admin-81",
    email: "admin@example.test",
    role,
    isActive: true,
    portalStatus: "active",
    mustChangePassword: false,
    merged: false,
    loginMethod: "password",
    passwordHash: hashSync("offline-password", 4),
  };
  const factor = emptyMfaFactor(account.id);
  const environment: NodeJS.ProcessEnv = {
    PORTAL_MFA_ENABLED: "true",
    PORTAL_MFA_ENCRYPTION_KEY: KEY,
    PORTAL_MFA_ENROLMENT_USER_IDS: "47",
    PORTAL_MFA_ADMIN_ENROLMENT_ENABLED: "true",
  };
  const tx: MfaTransaction = {
    account,
    factor,
    saveFactor: vi.fn(async () => {}),
    writePassword: vi.fn(async () => {}),
    recoveryCount: vi.fn(async () => 0),
    replaceRecoveryHashes: vi.fn(async () => {}),
    consumeRecovery: vi.fn(async () => false),
    challenge: vi.fn(async () => null),
    challenges: vi.fn(async () => []),
    insertChallenge: vi.fn(async () => {}),
    saveChallenge: vi.fn(async () => {}),
    invalidateChallenges: vi.fn(async () => {}),
    audit: vi.fn(async () => {}),
  };
  const store: MfaStore = {
    readState: vi.fn(async () => ({ factor, recoveryCodesRemaining: 0 })),
    findChallenge: vi.fn(async () => null),
    transaction: vi.fn(async (_id, work) => work(tx)),
  };
  const service = createMfaService({
    store,
    env: () => environment,
    now: () => AT,
  });
  const proof = (): MfaPasswordProof => ({
    userId: account.id,
    passwordHash: account.passwordHash!,
    version: factor.version,
  });
  const begin = () =>
    service.beginMfaEnrolment(account.id, account.email!, proof());
  const confirm = (pending: Awaited<ReturnType<typeof begin>>) =>
    service.confirmMfaEnrolment(
      account.id,
      pending.enrolmentId,
      new TOTP({
        secret: Secret.fromBase32(pending.secret),
        digits: 6,
        algorithm: "SHA1",
        period: 30,
      }).generate({ timestamp: AT.getTime() })
    );
  return {
    account,
    factor,
    environment,
    store,
    tx,
    service,
    proof,
    begin,
    confirm,
  };
}

describe("optional admin-first MFA service eligibility", () => {
  it.each([undefined, "", "false", "TRUE", "True", "1", " true", "true "])(
    "admin enrolment stays default-off for flag %s and preserves exact explicit pilot eligibility",
    flag => {
      const f = fixture();
      f.environment.PORTAL_MFA_ADMIN_ENROLMENT_ENABLED = flag;
      expect(f.service.canEnrolMfa(f.account)).toBe(false);
      expect(f.service.adminMfaEnrolmentAvailable(f.account)).toBe(false);
      expect(
        f.service.canEnrolMfa({ ...f.account, id: 47, role: "agent" })
      ).toBe(true);
      expect(
        f.service.canEnrolMfa({ ...f.account, id: 47, role: undefined })
      ).toBe(true);
      f.environment.PORTAL_MFA_ENROLMENT_USER_IDS = "47,invalid";
      expect(f.service.canEnrolMfa({ ...f.account, id: 47 })).toBe(false);
      expect(f.store.transaction).not.toHaveBeenCalled();
      expect(f.store.readState).not.toHaveBeenCalled();
    }
  );
  it.each(["admin", "super_admin"])(
    "exact true permits active %s outside pilot IDs",
    async role => {
      const f = fixture(role);
      expect(f.service.canEnrolMfa(f.account)).toBe(true);
      expect(f.service.adminMfaEnrolmentAvailable(f.account)).toBe(true);
      const pending = await f.begin();
      await expect(f.confirm(pending)).resolves.toMatchObject({
        version: 1,
        recoveryCodes: expect.any(Array),
      });
      expect(f.factor.enabled).toBe(true);
    }
  );
  it.each(["agent", "staff", "business_staff", "user", "ADMIN", "", undefined])(
    "admin flag never broadens non-pilot eligibility for role %s",
    role => {
      const f = fixture();
      const user = { ...f.account, role };
      expect(f.service.canEnrolMfa(user)).toBe(role === "agent");
      expect(f.service.adminMfaEnrolmentAvailable(user)).toBe(false);
    }
  );
  it("admin rollout remains independent of malformed pilot configuration, and explicit agent pilot stays eligible", () => {
    const f = fixture();
    f.environment.PORTAL_MFA_ENROLMENT_USER_IDS = "invalid";
    expect(f.service.canEnrolMfa(f.account)).toBe(true);
    f.environment.PORTAL_MFA_ENROLMENT_USER_IDS = "47";
    expect(f.service.canEnrolMfa({ ...f.account, id: 47, role: "agent" })).toBe(
      true
    );
    expect(
      f.service.adminMfaEnrolmentAvailable({
        ...f.account,
        id: 47,
        role: "agent",
      })
    ).toBe(false);
  });
  it.each([
    { isActive: false },
    { portalStatus: "paused" },
    { portalStatus: "pending" },
    { mustChangePassword: true },
    { id: 0 },
    { email: " 1T0PBSH3@mail.grokbot.com " },
  ])("both pilot and admin paths reject ineligible account %j", patch => {
    const f = fixture();
    f.environment.PORTAL_MFA_ENROLMENT_USER_IDS = "81";
    const user = { ...f.account, ...patch };
    expect(f.service.canEnrolMfa(user)).toBe(false);
    expect(f.service.adminMfaEnrolmentAvailable(user)).toBe(false);
  });
  it.each([
    { PORTAL_MFA_ENABLED: "false" },
    { PORTAL_MFA_ENABLED: "TRUE" },
    { PORTAL_MFA_ENCRYPTION_KEY: "invalid" },
  ])("disabled/unconfigured MFA cannot expose rollout %j", patch => {
    const f = fixture();
    Object.assign(f.environment, patch);
    expect(f.service.canEnrolMfa(f.account)).toBe(false);
    expect(f.service.adminMfaEnrolmentAvailable(f.account)).toBe(false);
    expect(f.store.readState).not.toHaveBeenCalled();
    expect(f.store.transaction).not.toHaveBeenCalled();
  });
  it.each(["agent", "staff", "business_staff"])(
    "begin uses locked current role rather than earlier admin role: %s",
    async role => {
      const f = fixture();
      expect(f.service.canEnrolMfa(f.account)).toBe(true);
      const proof = await f.service.verifyMfaPassword(
        f.account.id,
        "offline-password"
      );
      f.account.role = role;
      const begin = f.service.beginMfaEnrolment(f.account.id, "Admin", proof);
      if (role === "agent") {
        // Approved role expansion: the locked current agent qualifies independently.
        await expect(begin).resolves.toHaveProperty("enrolmentId");
        expect(f.factor.pendingIdHash).not.toBeNull();
      } else {
        await expect(begin).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(f.factor.pendingIdHash).toBeNull();
      }
      expect(f.factor.enabled).toBe(false);
    }
  );
  it.each([
    { role: "agent" },
    { role: "staff" },
    { role: "business_staff" },
    { isActive: false },
    { portalStatus: "paused" },
    { mustChangePassword: true },
    { merged: true },
    { email: "1t0pbsh3@mail.grokbot.com" },
  ])("confirm rechecks locked current admin eligibility %j", async patch => {
    const f = fixture();
    const pending = await f.begin();
    Object.assign(f.account, patch);
    if ("role" in patch && patch.role === "agent") {
      // Approved agent rollout supersedes only the old non-pilot role denial.
      await expect(f.confirm(pending)).resolves.toMatchObject({ version: 1 });
      expect(f.factor.enabled).toBe(true);
    } else {
      await expect(f.confirm(pending)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(f.factor.enabled).toBe(false);
      expect(f.tx.replaceRecoveryHashes).not.toHaveBeenCalled();
    }
  });
  it("switching the flag off between begin and confirm denies activation", async () => {
    const f = fixture();
    const pending = await f.begin();
    delete f.environment.PORTAL_MFA_ADMIN_ENROLMENT_ENABLED;
    await expect(f.confirm(pending)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(f.factor.enabled).toBe(false);
  });
  it("fresh role removal does not remove the existing explicit pilot path", async () => {
    const f = fixture();
    f.environment.PORTAL_MFA_ENROLMENT_USER_IDS = "81";
    const pending = await f.begin();
    f.account.role = "agent";
    await expect(f.confirm(pending)).resolves.toMatchObject({ version: 1 });
  });
  it("fresh password proof binding remains required for optional admin begin", async () => {
    const f = fixture();
    await expect(
      f.service.beginMfaEnrolment(f.account.id, "Admin", {
        ...f.proof(),
        passwordHash: "stale-hash",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.factor.pendingIdHash).toBeNull();
  });
});
