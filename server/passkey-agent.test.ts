import { describe, expect, it } from "vitest";
import * as library from "@simplewebauthn/server";
import { createPasskeyService } from "./passkey-service";
import { createMfaService } from "./mfa-service";
import { createMfaCrypto } from "./mfa-crypto";
import { assertPortalSessionRecord } from "./portal-session-service";
import { PASSKEY_ORIGIN, PASSKEY_RP_ID } from "../shared/passkeys";
import {
  authenticatorFixture,
  memoryPasskeyStore,
  TEST_BINDING,
  TEST_ENV,
  TEST_IP,
} from "./passkey-test-fixtures";

/** The legacy fixture deliberately accepts administrators only. Use the same
 * real persisted-session validator with an agent-capable store double here;
 * no production session/store logic or cryptographic verifier is mocked. */
function setup(
  webauthn?: Parameters<typeof createPasskeyService>[0]["webauthn"]
) {
  let time = new Date("2026-12-01T12:00:00Z");
  const f = memoryPasskeyStore({ now: () => new Date(time) });
  const env: Record<string, string | undefined> = { ...TEST_ENV };
  Object.assign(f.state.account, {
    openId: "synthetic-agent",
    email: "agent@example.test",
    role: "agent",
  });
  f.state.session.openId = f.state.account.openId;
  const crypto = createMfaCrypto(TEST_ENV.PORTAL_MFA_ENCRYPTION_KEY);
  const seed = crypto.newSecret();
  Object.assign(f.state.factor, {
    enabled: true,
    encryptedSeed: crypto.encrypt(seed, 47, "active"),
    version: 7,
    enabledAt: new Date(time),
  });
  f.refreshSession(7);
  const transaction = f.store.transaction.bind(f.store);
  f.store.transaction = (userId, work) =>
    transaction(userId, tx => {
      const version = tx.factor.version;
      const enabled = tx.factor.enabled;
      tx.assertManagementSession = async (session, at) => {
        if (
          !session ||
          !tx.account ||
          userId !== tx.account.id ||
          session.openId !== tx.account.openId ||
          session.impersonatedBy !== undefined ||
          session.supportImpersonation !== undefined ||
          !Number.isSafeInteger(session.mfaVersion ?? 0) ||
          (session.mfaVersion ?? 0) !== version ||
          (enabled && session.mfaVerified !== true)
        )
          throw new Error("Invalid management session");
        assertPortalSessionRecord(
          { ...tx.account, role: tx.account.role as "agent" },
          session,
          f.state.sessionRecord,
          new Date(Math.max(at.getTime(), time.getTime()))
        );
      };
      return work(tx);
    });
  const service = createPasskeyService({
    store: f.store,
    env: () => env,
    now: () => new Date(time),
    webauthn,
  });
  return {
    ...f,
    service,
    env,
    seed,
    advance: (ms: number) => {
      time = new Date(time.getTime() + ms);
    },
  };
}
type Fixture = ReturnType<typeof setup>;
async function start(f: Fixture) {
  return f.service.beginRegistration(
    47,
    f.proof(),
    TEST_BINDING,
    "Agent device",
    f.session()
  );
}
async function enrol(f: Fixture, a = authenticatorFixture()) {
  const s = await start(f);
  const result = await f.service.finishRegistration(
    47,
    s.token,
    TEST_BINDING,
    a.registration(s.options.challenge),
    f.session()
  );
  f.refreshSession(result.version);
  return a;
}
async function login(
  f: Fixture,
  a: ReturnType<typeof authenticatorFixture>,
  opts: Parameters<typeof a.assertion>[2] = {}
) {
  const s = await f.service.beginAuthentication(TEST_IP);
  const credential = f.state.credentials.find(c => c.id === a.id)!;
  const response = a.assertion(
    s.options.challenge,
    credential.userHandle,
    opts
  );
  return {
    s,
    response,
    finish: () => f.service.finishAuthentication(s.token, response, TEST_IP),
  };
}

describe("active agent optional passkeys with real WebAuthn verification", () => {
  it.each([undefined, "true", "anything-but-false"])(
    "enrols every eligible healthy-factor agent by default, without pilot IDs: %s",
    async flag => {
      const f = setup();
      f.env.PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED = flag;
      expect(f.env.PORTAL_MFA_ENROLMENT_USER_IDS).toBe("");
      expect((await f.service.status(47)).canEnrol).toBe(true);
      const s = await start(f);
      expect(s.options.rp.id).toBe(PASSKEY_RP_ID);
      expect(s.options.user.name).toBe("Portal agent");
      expect(s.options.user.name).not.toContain("@");
      expect(s.options.authenticatorSelection).toMatchObject({
        residentKey: "required",
        userVerification: "required",
      });
      const a = authenticatorFixture();
      await f.service.finishRegistration(
        47,
        s.token,
        TEST_BINDING,
        a.registration(s.options.challenge),
        f.session()
      );
      expect(f.state.factor).toMatchObject({ enabled: true, version: 7 });
      expect(f.state.factor.encryptedSeed).not.toBeNull();
      expect(f.state.credentials).toHaveLength(1);
    }
  );
  it("gives existing pilot TOTP agents passkeys even when admin enrolment is disabled", async () => {
    const f = setup();
    f.env.PORTAL_MFA_ENROLMENT_USER_IDS = "47";
    f.env.PORTAL_MFA_ADMIN_ENROLMENT_ENABLED = "false";
    await enrol(f);
    expect((await f.service.status(47)).credentials).toHaveLength(1);
  });
  it.each([
    "disabled",
    "recovery",
    "corrupt",
    "wrong-owner",
    "pending-purpose",
  ] as const)(
    "requires an existing healthy enabled Authenticator, rejecting %s",
    async scenario => {
      const f = setup();
      if (scenario === "disabled") f.state.factor.enabled = false;
      if (scenario === "recovery") f.state.factor.encryptedSeed = null;
      if (scenario === "corrupt")
        f.state.factor.encryptedSeed = "not-an-authenticated-seed";
      if (scenario === "wrong-owner" || scenario === "pending-purpose") {
        const crypto = createMfaCrypto(TEST_ENV.PORTAL_MFA_ENCRYPTION_KEY);
        f.state.factor.encryptedSeed = crypto.encrypt(
          f.seed,
          scenario === "wrong-owner" ? 48 : 47,
          scenario === "pending-purpose" ? "pending" : "active"
        );
      }
      expect((await f.service.status(47)).canEnrol).toBe(false);
      await expect(start(f)).rejects.toThrow();
      expect(f.state.credentials).toHaveLength(0);
      expect(f.state.challenges).toHaveLength(0);
    }
  );
  it.each([
    { role: "user" },
    { role: "staff" },
    { isActive: false },
    { portalStatus: "onboarding" },
    { portalStatus: "paused" },
    { portalStatus: "suspended" },
    { portalStatus: "cancelled" },
    { merged: true },
    { mustChangePassword: true },
    { loginMethod: "oauth" },
    { email: " 1T0PBSH3@MAIL.GROKBOT.COM " },
    { passwordHash: null },
    { id: 0 },
  ])(
    "rejects restricted fresh agent registration and sign-in: %j",
    async fields => {
      const f = setup();
      const a = await enrol(f);
      Object.assign(f.state.account, fields);
      expect((await f.service.status(47)).canEnrol).toBe(false);
      await expect(start(f)).rejects.toThrow();
      await expect((await login(f, a)).finish()).rejects.toThrow();
      expect(f.state.credentials[0].revision).toBe(0);
    }
  );
  it("explicit false disables new agent registration but preserves saved passkey sign-in, listing and removal", async () => {
    const f = setup();
    const a = await enrol(f);
    const pending = await start(f);
    f.env.PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED = "false";
    const status = await f.service.status(47);
    expect(status).toMatchObject({ available: true, canEnrol: false });
    expect(status.credentials).toHaveLength(1);
    await expect(start(f)).rejects.toThrow();
    await expect(
      f.service.finishRegistration(
        47,
        pending.token,
        TEST_BINDING,
        authenticatorFixture().registration(pending.options.challenge),
        f.session()
      )
    ).rejects.toThrow();
    await expect((await login(f, a)).finish()).resolves.toEqual({
      userId: 47,
      openId: "synthetic-agent",
      version: 7,
    });
    await expect(
      f.service.removeCredential(47, a.id, f.proof(), f.session())
    ).resolves.toEqual({ version: 8 });
    expect(f.state.factor.enabled).toBe(true);
    expect(f.state.credentials[0].revokedAt).not.toBeNull();
  });
  it("does not remove established passkey eligibility if the agent later disables TOTP", async () => {
    const f = setup();
    const a = await enrol(f);
    f.state.factor.enabled = false;
    f.state.factor.encryptedSeed = null;
    f.state.factor.version++;
    f.refreshSession(8);
    f.env.PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED = "false";
    expect((await f.service.status(47)).canEnrol).toBe(false);
    await expect((await login(f, a)).finish()).resolves.toMatchObject({
      version: 8,
    });
    await expect(
      f.service.removeCredential(47, a.id, f.proof(), f.session())
    ).resolves.toMatchObject({ version: 9 });
  });
  it("never lets rollout false or saved passkeys bypass pending Authenticator recovery", async () => {
    const f = setup();
    const a = await enrol(f);
    f.env.PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED = "false";
    f.state.factor.encryptedSeed = null;
    f.state.factor.version++;
    f.refreshSession(8);
    expect((await f.service.status(47)).canEnrol).toBe(false);
    await expect((await login(f, a)).finish()).rejects.toThrow();
    await expect(
      f.service.removeCredential(47, a.id, f.proof(), f.session())
    ).rejects.toThrow();
    expect(f.state.credentials[0]).toMatchObject({
      revokedAt: null,
      revision: 0,
    });
    const crypto = createMfaCrypto(TEST_ENV.PORTAL_MFA_ENCRYPTION_KEY);
    f.state.factor.encryptedSeed = crypto.encrypt(f.seed, 47, "active");
    f.state.factor.version++;
    f.refreshSession(9);
    await expect((await login(f, a)).finish()).resolves.toMatchObject({
      version: 9,
    });
  });
  it("allows independent passkeys from different devices without an email or device allowlist", async () => {
    const f = setup();
    const first = await enrol(f);
    const second = await enrol(f);
    expect(first.id).not.toBe(second.id);
    expect(f.state.credentials[0].publicKey).not.toBe(
      f.state.credentials[1].publicKey
    );
    expect(f.state.credentials[0].userHandle).toBe(
      f.state.credentials[1].userHandle
    );
    for (const a of [first, second]) {
      const l = await login(f, a);
      expect(l.s.options.allowCredentials).toBeUndefined();
      expect(l.s.options.userVerification).toBe("required");
      await l.finish();
    }
    expect(f.state.credentials.map(c => c.revision)).toEqual([1, 1]);
    expect(f.state.factor.enabled).toBe(true);
  });
  it.each([
    { flags: 0x41 },
    { origin: "https://evil.example" },
    { origin: "https://portal.thejltgroup.co.uk.evil.example" },
    { origin: "https://preview.example" },
    { rp: "evil.example" },
  ])(
    "rejects real registration without required UV or exact RP/origin: %j",
    async options => {
      const f = setup();
      const s = await start(f);
      const a = authenticatorFixture();
      await expect(
        f.service.finishRegistration(
          47,
          s.token,
          TEST_BINDING,
          a.registration(s.options.challenge, options),
          f.session()
        )
      ).rejects.toThrow();
      expect(f.state.credentials).toHaveLength(0);
      expect(f.state.challenges[0].consumedAt).not.toBeNull();
    }
  );
  it.each([
    { flags: 0x01 },
    { origin: "https://evil.example" },
    { origin: "https://preview.example" },
    { rp: "evil.example" },
    { badSignature: true },
  ])(
    "rejects real assertion without required UV or exact RP/origin/signature: %j",
    async options => {
      const f = setup();
      const a = await enrol(f);
      await expect((await login(f, a, options)).finish()).rejects.toThrow();
      expect(f.state.credentials[0].revision).toBe(0);
    }
  );
  it("retains browser/session binding and one-use challenges for agent registration and login", async () => {
    const f = setup();
    const s = await start(f);
    const a = authenticatorFixture();
    await expect(
      f.service.finishRegistration(
        47,
        s.token,
        "d".repeat(64),
        a.registration(s.options.challenge),
        f.session()
      )
    ).rejects.toThrow();
    await expect(
      f.service.finishRegistration(
        47,
        s.token,
        TEST_BINDING,
        a.registration(s.options.challenge),
        f.session()
      )
    ).rejects.toThrow();
    await enrol(f, a);
    const l = await login(f, a);
    await expect(
      f.service.finishAuthentication(l.s.token, l.response, "d".repeat(64))
    ).rejects.toThrow();
    await expect(l.finish()).rejects.toThrow();
    expect(f.state.credentials[0].revision).toBe(0);
  });
  it.each([
    "missing",
    "revoked",
    "idle",
    "absolute",
    "row-version",
    "mfa-unsatisfied",
    "impersonation",
    "open-id",
  ] as const)(
    "requires an active persisted own session before agent registration: %s",
    async scenario => {
      const f = setup();
      const session = f.session();
      if (scenario === "missing") f.state.sessionRecord = null;
      if (scenario === "revoked")
        f.state.sessionRecord!.revokedAt = new Date("2026-12-01T12:00:00Z");
      if (scenario === "idle") f.advance(30 * 60_000);
      if (scenario === "absolute") f.advance(12 * 60 * 60_000);
      if (scenario === "row-version") f.state.sessionRecord!.mfaVersion++;
      if (scenario === "mfa-unsatisfied") session.mfaVerified = false;
      if (scenario === "impersonation") session.impersonatedBy = 99;
      if (scenario === "open-id") session.openId = "another-account";
      await expect(
        f.service.beginRegistration(
          47,
          f.proof(),
          TEST_BINDING,
          "Agent device",
          session
        )
      ).rejects.toThrow();
      expect(f.state.challenges).toHaveLength(0);
    }
  );
  it.each([
    "disabled",
    "recovery",
    "corrupt",
    "rollout-off",
    "merge",
    "inactive",
    "onboarding",
    "password",
    "epoch",
    "session-revoked",
    "session-idle",
    "impersonation",
  ] as const)(
    "rechecks agent registration after real awaited crypto: %s",
    async mutation => {
      let mutate = () => {};
      const f = setup({
        verifyRegistrationResponse: async args => {
          const result = await library.verifyRegistrationResponse(args);
          mutate();
          return result;
        },
      });
      const s = await start(f);
      const session = f.session();
      mutate = () => {
        if (mutation === "disabled") f.state.factor.enabled = false;
        if (mutation === "recovery") f.state.factor.encryptedSeed = null;
        if (mutation === "corrupt") f.state.factor.encryptedSeed = "invalid";
        if (mutation === "rollout-off")
          f.env.PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED = "false";
        if (mutation === "merge") f.state.account.merged = true;
        if (mutation === "inactive") f.state.account.isActive = false;
        if (mutation === "onboarding")
          f.state.account.portalStatus = "onboarding";
        if (mutation === "password")
          f.state.account.passwordHash = "$2b$12$" + "B".repeat(53);
        if (mutation === "epoch") f.state.factor.version++;
        if (mutation === "session-revoked")
          f.state.sessionRecord!.revokedAt = new Date("2026-12-01T12:00:00Z");
        if (mutation === "session-idle") f.advance(30 * 60_000);
        if (mutation === "impersonation") session.impersonatedBy = 99;
      };
      await expect(
        f.service.finishRegistration(
          47,
          s.token,
          TEST_BINDING,
          authenticatorFixture().registration(s.options.challenge),
          session
        )
      ).rejects.toThrow();
      expect(f.state.credentials).toHaveLength(0);
      expect(f.state.audits).not.toContain("passkey_registered");
    }
  );
  it("rechecks rollout after options generation and rolls back a late final audit disable", async () => {
    const f = setup({
      generateRegistrationOptions: async args => {
        const result = await library.generateRegistrationOptions(args);
        f.env.PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED = "false";
        return result;
      },
    });
    await expect(start(f)).rejects.toThrow();
    expect(f.state.challenges).toHaveLength(0);
    const g = setup();
    const s = await start(g);
    const transaction = g.store.transaction.bind(g.store);
    g.store.transaction = (id, work) =>
      transaction(id, tx => {
        const audit = tx.audit.bind(tx);
        tx.audit = async (event, at) => {
          await audit(event, at);
          if (event === "passkey_registered")
            g.env.PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED = "false";
        };
        return work(tx);
      });
    await expect(
      g.service.finishRegistration(
        47,
        s.token,
        TEST_BINDING,
        authenticatorFixture().registration(s.options.challenge),
        g.session()
      )
    ).rejects.toThrow();
    expect(g.state.credentials).toHaveLength(0);
  });
  it("actual password reset invalidates an in-flight agent assertion, retaining the saved credential", async () => {
    let reset = async () => {};
    const f = setup({
      verifyAuthenticationResponse: async args => {
        const result = await library.verifyAuthenticationResponse(args);
        await reset();
        return result;
      },
    });
    const a = await enrol(f);
    const l = await login(f, a);
    const mfa = createMfaService({ store: f.mfaStore, env: () => f.env });
    reset = () => mfa.updateMfaPassword(47, "$2b$12$" + "B".repeat(53));
    await expect(l.finish()).rejects.toThrow();
    expect(f.state.factor.version).toBe(8);
    expect(f.state.credentials[0]).toMatchObject({
      revokedAt: null,
      revision: 0,
    });
  });
  it("preserves durable account lockout and anonymous rates for agents", async () => {
    const f = setup();
    const a = await enrol(f);
    for (let i = 0; i < 5; i++)
      await expect(
        (await login(f, a, { badSignature: true })).finish()
      ).rejects.toThrow();
    expect(f.state.factor.failureCount).toBe(5);
    expect(f.state.factor.blockedUntil).not.toBeNull();
    expect((await f.service.status(47)).canEnrol).toBe(false);
    for (let i = 5; i < 20; i++) await f.service.beginAuthentication(TEST_IP);
    await expect(f.service.beginAuthentication(TEST_IP)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
  });
  it("retains admin passkey-only enrolment and sign-in with agent rollout explicitly off", async () => {
    const f = memoryPasskeyStore();
    const service = createPasskeyService({
      store: f.store,
      env: () => ({
        ...TEST_ENV,
        PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED: "false",
      }),
      now: () => new Date("2026-12-01T12:00:00Z"),
    });
    expect((await service.status(47)).canEnrol).toBe(true);
    const s = await service.beginRegistration(
      47,
      f.proof(),
      TEST_BINDING,
      "Admin device",
      f.session()
    );
    const a = authenticatorFixture();
    await service.finishRegistration(
      47,
      s.token,
      TEST_BINDING,
      a.registration(s.options.challenge),
      f.session()
    );
    expect(f.state.factor).toMatchObject({ enabled: false, version: 1 });
    const l = await service.beginAuthentication(TEST_IP);
    await expect(
      service.finishAuthentication(
        l.token,
        a.assertion(l.options.challenge, f.state.credentials[0].userHandle),
        TEST_IP
      )
    ).resolves.toMatchObject({ version: 1 });
    expect(PASSKEY_ORIGIN).toBe("https://portal.thejltgroup.co.uk");
  });
});
