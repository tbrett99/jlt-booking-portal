import { describe, expect, it } from "vitest";
import * as library from "@simplewebauthn/server";
import { createPasskeyService, passkeysEnabled } from "./passkey-service";
import { createMfaService } from "./mfa-service";
import {
  authenticatorFixture,
  memoryPasskeyStore,
  TEST_BINDING,
  TEST_ENV,
  TEST_IP,
} from "./passkey-test-fixtures";

function setup(
  webauthn?: Parameters<typeof createPasskeyService>[0]["webauthn"]
) {
  let time = new Date("2026-12-01T12:00:00Z");
  const f = memoryPasskeyStore({ now: () => new Date(time) });
  const service = createPasskeyService({
    store: f.store,
    env: () => TEST_ENV,
    now: () => new Date(time),
    webauthn,
  });
  return {
    ...f,
    service,
    advance: (ms: number) => {
      time = new Date(time.getTime() + ms);
    },
  };
}
async function enrol(f: ReturnType<typeof setup>, counter = 0) {
  const a = authenticatorFixture();
  const started = await f.service.beginRegistration(
    47,
    f.proof(),
    TEST_BINDING,
    "My device",
    f.session()
  );
  expect(started.options.authenticatorSelection).toMatchObject({
    residentKey: "required",
    userVerification: "required",
  });
  expect(started.options.user.id).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(started.options.user.name).not.toContain("@");
  const result = await f.service.finishRegistration(
    47,
    started.token,
    TEST_BINDING,
    a.registration(started.options.challenge, { counter }),
    f.session()
  );
  f.refreshSession(result.version);
  return a;
}
async function login(
  f: ReturnType<typeof setup>,
  a: ReturnType<typeof authenticatorFixture>,
  counter = 0
) {
  const started = await f.service.beginAuthentication(TEST_IP);
  const response = a.assertion(
    started.options.challenge,
    f.state.credentials[0].userHandle,
    { counter }
  );
  return {
    started,
    response,
    finish: () =>
      f.service.finishAuthentication(started.token, response, TEST_IP),
  };
}

describe("optional admin passkey engine with isolated durable-store double", () => {
  it("gates rollout on optional flag and MFA configuration without database fallback", async () => {
    expect(passkeysEnabled(TEST_ENV)).toBe(true);
    expect(
      passkeysEnabled({ ...TEST_ENV, PORTAL_PASSKEYS_ENABLED: "false" })
    ).toBe(false);
    expect(passkeysEnabled({ ...TEST_ENV, PORTAL_MFA_ENABLED: "false" })).toBe(
      false
    );
    expect(
      passkeysEnabled({ ...TEST_ENV, PORTAL_MFA_ENCRYPTION_KEY: "invalid" })
    ).toBe(false);
    const f = setup();
    f.state.fail = true;
    expect(await f.service.status(47)).toEqual({
      available: false,
      canEnrol: false,
      credentials: [],
    });
    await expect(f.service.beginAuthentication(TEST_IP)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    try {
      await f.service.beginAuthentication(TEST_IP);
    } catch (e) {
      expect(String(e)).not.toMatch(/secret|ER_NO_SUCH_TABLE/);
    }
  });
  it("enrols and authenticates a real credential, returns only metadata and advances even zero counter", async () => {
    const f = setup();
    const a = await enrol(f);
    const status = await f.service.status(47);
    expect(status.canEnrol).toBe(true);
    expect(Object.keys(status.credentials[0]).sort()).toEqual(
      [
        "id",
        "label",
        "createdAt",
        "lastUsedAt",
        "deviceType",
        "backedUp",
      ].sort()
    );
    const l = await login(f, a);
    expect(l.started.options.allowCredentials).toBeUndefined();
    expect(l.started.options.userVerification).toBe("required");
    expect(JSON.stringify(l.started.options)).not.toMatch(/test-admin|example/);
    await expect(l.finish()).resolves.toEqual({
      userId: 47,
      openId: "test-admin",
      version: 1,
    });
    expect(f.state.credentials[0]).toMatchObject({ revision: 1, counter: 0 });
    await expect(l.finish()).rejects.toThrow();
    const second = await login(f, a);
    await second.finish();
    expect(f.state.credentials[0].revision).toBe(2);
    expect(f.state.audits).toContain("passkey_login_verified");
  });
  it.each([
    { role: "user" },
    { isActive: false },
    { portalStatus: "onboarding" },
    { portalStatus: "paused" },
    { merged: true },
    { mustChangePassword: true },
    { loginMethod: "google" },
    { email: "1t0pbsh3@mail.grokbot.com" },
  ])("denies fresh ineligible enrollment: %j", async changes => {
    const f = setup();
    Object.assign(f.state.account, changes);
    await expect(
      f.service.beginRegistration(
        47,
        f.proof(),
        TEST_BINDING,
        "device",
        f.session()
      )
    ).rejects.toThrow();
    expect((await f.service.status(47)).canEnrol).toBe(false);
  });
  it("rejects active agent enrollment without an enabled healthy Authenticator factor", async () => {
    const f = setup();
    f.state.account.role = "agent";
    expect(f.state.factor.enabled).toBe(false);
    await expect(
      f.service.beginRegistration(
        47,
        f.proof(),
        TEST_BINDING,
        "device",
        f.session()
      )
    ).rejects.toThrow();
    expect((await f.service.status(47)).canEnrol).toBe(false);
  });
  it("enables super_admin but rejects cross-account proof and stale password/version proof", async () => {
    const f = setup();
    f.state.account.role = "super_admin";
    await expect(
      f.service.beginRegistration(
        47,
        { ...f.proof(), userId: 48 },
        TEST_BINDING,
        "device",
        f.session()
      )
    ).rejects.toThrow();
    await expect(
      f.service.beginRegistration(
        47,
        { ...f.proof(), version: 1 },
        TEST_BINDING,
        "device",
        f.session()
      )
    ).rejects.toThrow();
    await expect(
      f.service.beginRegistration(
        47,
        { ...f.proof(), passwordHash: "wrong" },
        TEST_BINDING,
        "device",
        f.session()
      )
    ).rejects.toThrow();
    await enrol(f);
  });
  it("consumes registration for failed verification, cross-session and expiry; never stores raw bcrypt proof", async () => {
    const f = setup();
    const a = authenticatorFixture();
    const s = await f.service.beginRegistration(
      47,
      f.proof(),
      TEST_BINDING,
      "device",
      f.session()
    );
    expect(JSON.stringify(f.state.challenges)).not.toContain(
      f.proof().passwordHash
    );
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
    const bad = await f.service.beginRegistration(
      47,
      f.proof(),
      TEST_BINDING,
      "device",
      f.session()
    );
    await expect(
      f.service.finishRegistration(
        47,
        bad.token,
        TEST_BINDING,
        a.registration(bad.options.challenge, { flags: 0x41 }),
        f.session()
      )
    ).rejects.toThrow();
    await expect(
      f.service.finishRegistration(
        47,
        bad.token,
        TEST_BINDING,
        a.registration(bad.options.challenge),
        f.session()
      )
    ).rejects.toThrow();
    const expired = await f.service.beginRegistration(
      47,
      f.proof(),
      TEST_BINDING,
      "device",
      f.session()
    );
    f.advance(300001);
    await expect(
      f.service.finishRegistration(
        47,
        expired.token,
        TEST_BINDING,
        a.registration(expired.options.challenge),
        f.session()
      )
    ).rejects.toThrow();
    expect(f.state.credentials).toHaveLength(0);
  });
  it("bounds active registration challenges, reuses random handle and limits active credentials to eight", async () => {
    const f = setup();
    for (let i = 0; i < 4; i++)
      await f.service.beginRegistration(
        47,
        f.proof(),
        TEST_BINDING,
        `device ${i}`,
        f.session()
      );
    expect(f.state.challenges.filter(c => !c.consumedAt)).toHaveLength(3);
    expect(new Set(f.state.challenges.map(c => c.userHandle)).size).toBe(1);
    f.advance(16 * 60_000);
    for (let i = 0; i < 8; i++) {
      await enrol(f);
    }
    expect(new Set(f.state.credentials.map(c => c.userHandle)).size).toBe(1);
    expect((await f.service.status(47)).canEnrol).toBe(false);
    await expect(
      f.service.beginRegistration(
        47,
        f.proof(),
        TEST_BINDING,
        "ninth",
        f.session()
      )
    ).rejects.toThrow();
  });
  it.each([
    "password",
    "version",
    "merge",
    "role",
    "blocked",
    "clock",
  ] as const)(
    "rechecks registration state after awaited real crypto: %s",
    async mutation => {
      let mutate = () => {};
      const f = setup({
        verifyRegistrationResponse: async args => {
          const result = await library.verifyRegistrationResponse(args);
          mutate();
          return result;
        },
      });
      const a = authenticatorFixture();
      const s = await f.service.beginRegistration(
        47,
        f.proof(),
        TEST_BINDING,
        "device",
        f.session()
      );
      mutate = () => {
        if (mutation === "password")
          f.state.account.passwordHash = "$2b$12$" + "B".repeat(53);
        if (mutation === "version") f.state.factor.version++;
        if (mutation === "merge") f.state.account.merged = true;
        if (mutation === "role") f.state.account.role = "user";
        if (mutation === "blocked")
          f.state.factor.blockedUntil = new Date("2027-01-01");
        if (mutation === "clock") f.advance(300001);
      };
      await expect(
        f.service.finishRegistration(
          47,
          s.token,
          TEST_BINDING,
          a.registration(s.options.challenge),
          f.session()
        )
      ).rejects.toThrow();
      expect(f.state.credentials).toHaveLength(0);
    }
  );
  it("rejects authenticator userHandle swaps, consumed challenge and wrong IP binding", async () => {
    const f = setup();
    const a = await enrol(f);
    const l = await login(f, a);
    l.response.response.userHandle = Buffer.alloc(32, 1).toString("base64url");
    await expect(l.finish()).rejects.toThrow();
    const ip = await login(f, a);
    await expect(
      f.service.finishAuthentication(
        ip.started.token,
        ip.response,
        "d".repeat(64)
      )
    ).rejects.toThrow();
    await expect(ip.finish()).rejects.toThrow();
  });
  it.each([
    "password",
    "version",
    "merge",
    "role",
    "inactive",
    "sso",
    "blocked",
    "clock",
    "revoked",
  ] as const)(
    "denies late login-state mutation during awaited real crypto: %s",
    async mutation => {
      let mutate = () => {};
      const f = setup({
        verifyAuthenticationResponse: async args => {
          const result = await library.verifyAuthenticationResponse(args);
          mutate();
          return result;
        },
      });
      const a = await enrol(f);
      const l = await login(f, a);
      mutate = () => {
        if (mutation === "password")
          f.state.account.passwordHash = "$2b$12$" + "B".repeat(53);
        if (mutation === "version") f.state.factor.version++;
        if (mutation === "merge") f.state.account.merged = true;
        if (mutation === "role") f.state.account.role = "user";
        if (mutation === "inactive") f.state.account.isActive = false;
        if (mutation === "sso") f.state.account.loginMethod = "oauth";
        if (mutation === "blocked")
          f.state.factor.blockedUntil = new Date("2027-01-01");
        if (mutation === "clock") f.advance(300001);
        if (mutation === "revoked")
          f.state.credentials[0].revokedAt = new Date();
      };
      await expect(l.finish()).rejects.toThrow();
      expect(f.state.credentials[0].revision).toBe(0);
    }
  );
  it.each([0, 7])(
    "only one racing assertion wins revision CAS even with counter %s",
    async counter => {
      let pending = 0;
      let release!: () => void;
      const barrier = new Promise<void>(resolve => {
        release = resolve;
      });
      const f = setup({
        verifyAuthenticationResponse: async args => {
          const result = await library.verifyAuthenticationResponse(args);
          pending++;
          if (pending === 2) release();
          await barrier;
          return result;
        },
      });
      const a = await enrol(f, counter === 0 ? 0 : 6);
      const first = await login(f, a, counter);
      const second = await login(f, a, counter);
      const results = await Promise.allSettled([
        first.finish(),
        second.finish(),
      ]);
      expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
      expect(f.state.credentials[0]).toMatchObject({ counter, revision: 1 });
    }
  );
  it("revokes only owned credentials and rotates version even TOTP off; audit failure rolls back atomically", async () => {
    const f = setup();
    const a = await enrol(f);
    expect(f.state.factor.enabled).toBe(false);
    await expect(
      f.service.removeCredential(48, a.id, f.proof(), f.session())
    ).rejects.toThrow();
    f.state.failAudit = true;
    await expect(
      f.service.removeCredential(47, a.id, f.proof(), f.session())
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(f.state.credentials[0].revokedAt).toBeNull();
    expect(f.state.factor.version).toBe(1);
    f.state.failAudit = false;
    await expect(
      f.service.removeCredential(47, a.id, f.proof(), f.session())
    ).resolves.toEqual({ version: 2 });
    expect(f.state.credentials[0].revokedAt).not.toBeNull();
    const l = await login(f, a);
    await expect(l.finish()).rejects.toThrow();
  });
  it("durably bounds anonymous begin and finish rates across independent service instances", async () => {
    const f = setup();
    for (let i = 0; i < 20; i++) await f.service.beginAuthentication(TEST_IP);
    const other = createPasskeyService({
      store: f.store,
      env: () => TEST_ENV,
      now: () => new Date("2026-12-01T12:00:00Z"),
    });
    await expect(other.beginAuthentication(TEST_IP)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
    f.advance(16 * 60_000);
    await expect(f.service.beginAuthentication(TEST_IP)).resolves.toBeTruthy();
    for (let i = 0; i < 10; i++)
      await expect(
        f.service.finishAuthentication("A".repeat(43), {} as any, TEST_IP)
      ).rejects.toThrow();
    await expect(
      f.service.finishAuthentication("A".repeat(43), {} as any, TEST_IP)
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  });
  it("persists five failed signed-verification attempts to the existing account lockout", async () => {
    const f = setup();
    const a = await enrol(f);
    for (let i = 0; i < 5; i++) {
      const l = await login(f, a);
      l.response = a.assertion(
        l.started.options.challenge,
        f.state.credentials[0].userHandle,
        { badSignature: true }
      );
      await expect(
        f.service.finishAuthentication(l.started.token, l.response, TEST_IP)
      ).rejects.toThrow();
    }
    expect(f.state.factor.failureCount).toBe(5);
    expect(f.state.factor.blockedUntil).not.toBeNull();
    expect((await f.service.status(47)).canEnrol).toBe(false);
  });
  it("rejects and rolls back expiry crossed during the final audit write", async () => {
    const f = setup();
    const a = await enrol(f);
    const l = await login(f, a);
    const original = f.store.transaction.bind(f.store);
    f.store.transaction = (id, work) =>
      original(id, tx => {
        const audit = tx.audit.bind(tx);
        tx.audit = async (event, at) => {
          await audit(event, at);
          if (event === "passkey_login_verified") f.advance(300001);
        };
        return work(tx);
      });
    await expect(l.finish()).rejects.toThrow();
    expect(f.state.credentials[0].revision).toBe(0);
    expect(f.state.audits).not.toContain("passkey_login_verified");
  });
  it("rejects an authentication result that expires during transaction commit", async () => {
    const f = setup();
    const a = await enrol(f);
    const l = await login(f, a);
    const original = f.store.transaction.bind(f.store);
    f.store.transaction = async (id, work) => {
      const result = await original(id, work);
      if (f.state.audits.includes("passkey_login_verified")) f.advance(300001);
      return result;
    };
    await expect(l.finish()).rejects.toThrow();
    expect(f.state.credentials[0].revision).toBe(1);
    expect(f.state.challenges.at(-1)?.consumedAt).not.toBeNull();
  });
});

describe("passkey management owning-session and first-enrolment epoch blockers", () => {
  it.each([
    "revoked",
    "idle",
    "absolute",
    "missing",
    "row-version",
    "session-version",
    "impersonation",
    "open-id",
  ] as const)(
    "rejects a valid real registration when its owning session changes during awaited crypto: %s",
    async mutation => {
      let mutate = () => {};
      let verified = false;
      const f = setup({
        verifyRegistrationResponse: async args => {
          const result = await library.verifyRegistrationResponse(args);
          verified = result.verified;
          mutate();
          return result;
        },
      });
      if (mutation === "idle") {
        f.state.sessionRecord!.issuedAt = new Date("2026-12-01T10:00:00Z");
        f.state.sessionRecord!.absoluteExpiresAt = new Date(
          "2026-12-01T22:00:00Z"
        );
        f.state.sessionRecord!.lastActivityAt = new Date(
          "2026-12-01T11:00:01Z"
        );
      }
      if (mutation === "absolute")
        f.state.sessionRecord!.absoluteExpiresAt = new Date(
          "2026-12-01T12:00:01Z"
        );
      const session = f.session();
      const a = authenticatorFixture();
      const started = await f.service.beginRegistration(
        47,
        f.proof(),
        TEST_BINDING,
        "device",
        session
      );
      mutate = () => {
        if (mutation === "revoked")
          f.state.sessionRecord!.revokedAt = new Date("2026-12-01T12:00:00Z");
        if (mutation === "idle" || mutation === "absolute") f.advance(1000);
        if (mutation === "missing") f.state.sessionRecord = null;
        if (mutation === "row-version") f.state.sessionRecord!.mfaVersion++;
        if (mutation === "session-version") session.mfaVersion = 7;
        if (mutation === "impersonation") session.impersonatedBy = 48;
        if (mutation === "open-id") session.openId = "another-admin";
      };
      await expect(
        f.service.finishRegistration(
          47,
          started.token,
          TEST_BINDING,
          a.registration(started.options.challenge),
          session
        )
      ).rejects.toThrow();
      expect(verified).toBe(true);
      expect(f.state.credentials).toHaveLength(0);
      expect(f.state.factor.version).toBe(0);
      expect(f.state.challenges[0].consumedAt).not.toBeNull();
      expect(f.state.audits).not.toContain("passkey_registered");
    }
  );

  it.each([
    "begin-idle",
    "begin-revoked",
    "remove-absolute",
    "remove-revoked",
  ] as const)(
    "rejects management when the owning session expires/revokes while password proof awaits: %s",
    async scenario => {
      const f = setup();
      const a = scenario.startsWith("remove") ? await enrol(f) : null;
      const session = f.session();
      if (scenario === "begin-idle") {
        f.state.sessionRecord!.issuedAt = new Date("2026-12-01T10:00:00Z");
        f.state.sessionRecord!.absoluteExpiresAt = new Date(
          "2026-12-01T22:00:00Z"
        );
        f.state.sessionRecord!.lastActivityAt = new Date(
          "2026-12-01T11:00:01Z"
        );
      }
      if (scenario === "remove-absolute")
        f.state.sessionRecord!.absoluteExpiresAt = new Date(
          "2026-12-01T12:00:01Z"
        );
      const proof = await Promise.resolve().then(() => {
        const proof = f.proof();
        if (scenario.endsWith("revoked"))
          f.state.sessionRecord!.revokedAt = new Date("2026-12-01T12:00:00Z");
        else f.advance(1000);
        return proof;
      });
      const challengeCount = f.state.challenges.length;
      await expect(
        a
          ? f.service.removeCredential(47, a.id, proof, session)
          : f.service.beginRegistration(
              47,
              proof,
              TEST_BINDING,
              "device",
              session
            )
      ).rejects.toThrow();
      expect(f.state.challenges).toHaveLength(challengeCount);
      if (a) {
        expect(f.state.credentials[0].revokedAt).toBeNull();
        expect(f.state.factor.version).toBe(1);
      }
    }
  );

  it("rechecks owning-session expiry after awaited registration-options generation", async () => {
    let mutate = () => {};
    const f = setup({
      generateRegistrationOptions: async args => {
        const result = await library.generateRegistrationOptions(args);
        mutate();
        return result;
      },
    });
    f.state.sessionRecord!.absoluteExpiresAt = new Date("2026-12-01T12:00:01Z");
    mutate = () => f.advance(1000);
    await expect(
      f.service.beginRegistration(
        47,
        f.proof(),
        TEST_BINDING,
        "device",
        f.session()
      )
    ).rejects.toThrow();
    expect(f.state.challenges).toHaveLength(0);
  });

  it.each(["begin", "finish", "remove"] as const)(
    "rolls back all %s writes if session expiry is crossed by the final awaited audit",
    async operation => {
      const f = setup();
      const a =
        operation === "remove" ? await enrol(f) : authenticatorFixture();
      const started =
        operation === "finish"
          ? await f.service.beginRegistration(
              47,
              f.proof(),
              TEST_BINDING,
              "device",
              f.session()
            )
          : null;
      f.state.sessionRecord!.absoluteExpiresAt = new Date(
        "2026-12-01T12:00:01Z"
      );
      const original = f.store.transaction.bind(f.store);
      const event =
        operation === "begin"
          ? "passkey_registration_started"
          : operation === "finish"
            ? "passkey_registered"
            : "passkey_removed";
      f.store.transaction = (id, work) =>
        original(id, tx => {
          const audit = tx.audit.bind(tx);
          tx.audit = async (name, at) => {
            await audit(name, at);
            if (name === event) f.advance(1000);
          };
          return work(tx);
        });
      await expect(
        operation === "begin"
          ? f.service.beginRegistration(
              47,
              f.proof(),
              TEST_BINDING,
              "device",
              f.session()
            )
          : operation === "finish"
            ? f.service.finishRegistration(
                47,
                started!.token,
                TEST_BINDING,
                a.registration(started!.options.challenge),
                f.session()
              )
            : f.service.removeCredential(47, a.id, f.proof(), f.session())
      ).rejects.toThrow();
      expect(f.state.factor.version).toBe(operation === "remove" ? 1 : 0);
      if (operation === "remove")
        expect(f.state.credentials[0].revokedAt).toBeNull();
      else expect(f.state.credentials).toHaveLength(0);
      expect(f.state.audits).not.toContain(event);
    }
  );

  it("fails closed for an omitted session and rejects stale/MFA-unsatisfied sessions even with controls off", async () => {
    const f = memoryPasskeyStore({ sessionControlsEnabled: () => false });
    f.state.factor.version = 4;
    f.state.factor.enabled = true;
    // An enrolled factor has an active encrypted seed; enabled/null is restricted recovery.
    f.state.factor.encryptedSeed =
      "synthetic-enrolled-seed-not-decrypted-by-passkeys";
    const service = createPasskeyService({
      store: f.store,
      env: () => TEST_ENV,
    });
    // Deliberately exercise an untyped/legacy caller's runtime omission.
    await expect(
      // @ts-expect-error session is mandatory for management
      service.beginRegistration(47, f.proof(), TEST_BINDING, "device")
    ).rejects.toThrow();
    await expect(
      service.beginRegistration(
        47,
        f.proof(),
        TEST_BINDING,
        "device",
        f.session()
      )
    ).rejects.toThrow();
    f.refreshSession(4);
    await expect(
      service.beginRegistration(47, f.proof(), TEST_BINDING, "device", {
        ...f.session(),
        mfaVerified: false,
      })
    ).rejects.toThrow();
    await expect(
      service.beginRegistration(
        47,
        f.proof(),
        TEST_BINDING,
        "device",
        f.session()
      )
    ).resolves.toBeTruthy();
  });

  it("seeds epoch atomically, clears pending factor proof, and actual password reset invalidates a completed passkey proof/session epoch", async () => {
    const f = setup();
    Object.assign(f.state.factor, {
      pendingIdHash: "p".repeat(64),
      pendingEncryptedSeed: "pending",
      pendingExpiresAt: new Date("2026-12-01T12:10:00Z"),
      pendingVersion: 0,
    });
    const oldSession = f.session();
    const a = await enrol(f);
    expect(f.state.factor).toMatchObject({
      enabled: false,
      version: 1,
      pendingIdHash: null,
      pendingEncryptedSeed: null,
      pendingExpiresAt: null,
      pendingVersion: null,
    });
    await expect(
      f.service.beginRegistration(
        47,
        f.proof(),
        TEST_BINDING,
        "stale",
        oldSession
      )
    ).rejects.toThrow();
    const signedIn = await (await login(f, a)).finish();
    expect(signedIn.version).toBe(1);
    const mfa = createMfaService({ store: f.mfaStore, env: () => TEST_ENV });
    await mfa.updateMfaPassword(47, "$2b$12$" + "B".repeat(53));
    const current = await mfa.readMfaState(47);
    expect(current).toMatchObject({ enabled: false, version: 2 });
    expect(signedIn.version).not.toBe(current.version);
    await expect(
      f.service.beginRegistration(
        47,
        f.proof(),
        TEST_BINDING,
        "old session",
        f.session()
      )
    ).rejects.toThrow();
    expect(f.state.credentials[0].revokedAt).toBeNull();
    // Recovery/password reset invalidates proof/session epochs, not the user's saved alternative credential.
    expect((await (await login(f, a)).finish()).version).toBe(2);
  });

  it("actual password reset during real assertion verification invalidates its in-flight epoch", async () => {
    let reset = async () => {};
    const f = setup({
      verifyAuthenticationResponse: async args => {
        const result = await library.verifyAuthenticationResponse(args);
        await reset();
        return result;
      },
    });
    const a = await enrol(f);
    const pending = await login(f, a);
    const mfa = createMfaService({ store: f.mfaStore, env: () => TEST_ENV });
    reset = () => mfa.updateMfaPassword(47, "$2b$12$" + "B".repeat(53));
    await expect(pending.finish()).rejects.toThrow();
    expect(f.state.factor.version).toBe(2);
    expect(f.state.credentials[0]).toMatchObject({
      revokedAt: null,
      revision: 0,
    });
  });

  it("does not rotate an existing nonzero epoch again when adding another passkey", async () => {
    const f = setup();
    await enrol(f);
    await enrol(f);
    expect(f.state.factor.version).toBe(1);
    expect(f.state.credentials).toHaveLength(2);
  });
});
