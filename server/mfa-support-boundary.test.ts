import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import * as webauthn from "@simplewebauthn/server";
import { COOKIE_NAME } from "../shared/const";
const mock = vi.hoisted(() => ({
  state: vi.fn(),
  byId: vi.fn(),
  byOpenId: vi.fn(),
  upsert: vi.fn(),
  persisted: vi.fn(),
  issue: vi.fn(),
}));
vi.mock("./_core/env", () => ({
  ENV: {
    appId: "offline-recovery-boundary",
    cookieSecret: "offline-recovery-boundary-secret",
    oAuthServerUrl: "https://invalid.example",
  },
}));
vi.mock("./db", () => ({
  getUserById: mock.byId,
  getUserByOpenId: mock.byOpenId,
  upsertUser: mock.upsert,
  getDb: () => {
    throw new Error("SQL forbidden");
  },
}));
vi.mock("./agent-merge-identity", () => ({
  assertAgentNotMerged: vi.fn(async () => {}),
}));
vi.mock("./mfa-service", () => ({
  readMfaState: mock.state,
  mfaFeatureEnabled: () => true,
}));
vi.mock("./portal-session-service", async original => ({
  ...(await original<typeof import("./portal-session-service")>()),
  portalSessionService: {
    assertAuthenticated: mock.persisted,
    issue: mock.issue,
  },
}));
import { sdk } from "./_core/sdk";
import { assertPortalMfaSession } from "./mfa-session";
import { createPasskeyService } from "./passkey-service";
import {
  authenticatorFixture,
  memoryPasskeyStore,
  TEST_BINDING,
  TEST_ENV,
  TEST_IP,
} from "./passkey-test-fixtures";
const USER = {
  id: 47,
  openId: "offline-user",
  name: "Trial",
  email: "trial@example.test",
  role: "agent",
  isActive: true,
  portalStatus: "active",
} as any;
const SESSION = {
  openId: USER.openId,
  appId: "offline-recovery-boundary",
  name: "Trial",
  purpose: "portal_session",
  mfaVersion: 4,
  mfaVerified: true,
  mfaVerifiedAt: Math.floor(Date.now() / 1000),
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PORTAL_MFA_ENABLED", "true");
  vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "false");
  mock.byId.mockResolvedValue(USER);
  mock.byOpenId.mockResolvedValue(USER);
  mock.state.mockResolvedValue({
    enabled: true,
    version: 4,
    recoveryRequired: true,
    recoveryCodesRemaining: 0,
    enabledAt: null,
  });
  mock.persisted.mockResolvedValue(undefined);
  mock.upsert.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("assisted recovery normal-session boundary", () => {
  it("rejects an otherwise valid verified session even at the current target epoch", async () => {
    await expect(assertPortalMfaSession(47, SESSION)).rejects.toThrow();
  });
  it.each([false, true])(
    "prevents session creation with session controls %s",
    async controlled => {
      vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", String(controlled));
      await expect(
        sdk.createSessionToken(USER.openId, {
          mfaVersion: 4,
          mfaVerified: true,
        })
      ).rejects.toThrow();
      expect(mock.issue).not.toHaveBeenCalled();
    }
  );
  it.each([false, true])(
    "prevents direct ordinary session signing with session controls %s",
    async controlled => {
      vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", String(controlled));
      await expect(sdk.signSession({ ...SESSION })).rejects.toThrow();
      expect(mock.issue).not.toHaveBeenCalled();
    }
  );
  it("rejects a pre-existing current-epoch JWT before normal account access or activity writes", async () => {
    const token = await new SignJWT({ ...SESSION })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("jlt-portal-session")
      .setAudience(SESSION.appId)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode("offline-recovery-boundary-secret"));
    await expect(
      sdk.authenticateRequest({
        headers: { cookie: `${COOKIE_NAME}=${token}` },
      } as any)
    ).rejects.toThrow();
    expect(mock.upsert).not.toHaveBeenCalled();
    expect(mock.persisted).not.toHaveBeenCalled();
  });
  it("restores existing verified-session rules after successful recovery", async () => {
    mock.state.mockResolvedValue({
      enabled: true,
      version: 4,
      recoveryRequired: false,
      recoveryCodesRemaining: 10,
      enabledAt: new Date(),
    });
    await expect(assertPortalMfaSession(47, SESSION)).resolves.toBeUndefined();
    await expect(
      assertPortalMfaSession(47, { ...SESSION, mfaVerified: false })
    ).rejects.toThrow();
  });
  it("never treats a recovered account as password-only", async () => {
    mock.state.mockResolvedValue({
      enabled: true,
      version: 5,
      recoveryRequired: false,
      recoveryCodesRemaining: 10,
      enabledAt: new Date(),
    });
    await expect(
      sdk.createSessionToken(USER.openId, { mfaVersion: 5, mfaVerified: false })
    ).rejects.toThrow();
  });
  it.each([false, true])(
    "does not sign impersonation for a recovery-pending administrator with session controls %s",
    async controlled => {
      vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", String(controlled));
      mock.byId.mockResolvedValue({
        ...USER,
        id: 99,
        role: "super_admin",
        openId: "administrator",
      });
      mock.state.mockImplementation(async id =>
        id === 99
          ? { enabled: true, version: 4, recoveryRequired: true }
          : { enabled: false, version: 0 }
      );
      await expect(
        sdk.signSession({
          ...SESSION,
          mfaVersion: 0,
          mfaVerified: false,
          impersonatedBy: 99,
          impersonatorMfaVersion: 4,
        })
      ).rejects.toThrow();
      expect(mock.issue).not.toHaveBeenCalled();
    }
  );
  it("rejects an already-issued impersonation JWT when its administrator enters recovery at the same epoch", async () => {
    mock.byId.mockResolvedValue({
      ...USER,
      id: 99,
      role: "super_admin",
      openId: "administrator",
    });
    mock.state.mockImplementation(async id =>
      id === 99
        ? { enabled: true, version: 4, recoveryRequired: true }
        : { enabled: false, version: 0 }
    );
    const token = await new SignJWT({
      ...SESSION,
      mfaVersion: 0,
      mfaVerified: false,
      impersonatedBy: 99,
      impersonatorMfaVersion: 4,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("jlt-portal-session")
      .setAudience(SESSION.appId)
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode("offline-recovery-boundary-secret"));
    await expect(
      sdk.authenticateRequest({
        headers: { cookie: `${COOKIE_NAME}=${token}` },
      } as any)
    ).rejects.toThrow();
    expect(mock.upsert).not.toHaveBeenCalled();
  });
});

describe("saved real-crypto passkeys cannot bypass pending authenticator recovery", () => {
  function fixture() {
    const f = memoryPasskeyStore();
    const service = createPasskeyService({
      store: f.store,
      env: () => TEST_ENV,
      now: () => new Date("2026-12-01T12:00:00Z"),
    });
    return { f, service };
  }
  it("denies new registration while the factor is enabled without an active seed", async () => {
    const { f, service } = fixture();
    f.state.factor.enabled = true;
    f.state.factor.encryptedSeed = null;
    await expect(
      service.beginRegistration(
        47,
        f.proof(),
        TEST_BINDING,
        "Forbidden bypass",
        f.session()
      )
    ).rejects.toThrow();
    expect(f.state.credentials).toHaveLength(0);
  });
  it("denies completing previously begun registration after reset rotates the epoch", async () => {
    const { f, service } = fixture();
    const a = authenticatorFixture();
    const begin = await service.beginRegistration(
      47,
      f.proof(),
      TEST_BINDING,
      "Pending",
      f.session()
    );
    f.state.factor.enabled = true;
    f.state.factor.encryptedSeed = null;
    f.state.factor.version += 1;
    await expect(
      service.finishRegistration(
        47,
        begin.token,
        TEST_BINDING,
        a.registration(begin.options.challenge),
        f.session()
      )
    ).rejects.toThrow();
    expect(f.state.credentials).toHaveLength(0);
  });
  it("retains the saved credential but refuses its signed assertion until recovery completes", async () => {
    const { f, service } = fixture();
    const a = authenticatorFixture();
    const registration = await service.beginRegistration(
      47,
      f.proof(),
      TEST_BINDING,
      "Retained",
      f.session()
    );
    const result = await service.finishRegistration(
      47,
      registration.token,
      TEST_BINDING,
      a.registration(registration.options.challenge),
      f.session()
    );
    f.refreshSession(result.version);
    const login = await service.beginAuthentication(TEST_IP);
    const handle = f.state.credentials[0].userHandle;
    f.state.factor.enabled = true;
    f.state.factor.encryptedSeed = null;
    f.state.factor.version += 1;
    await expect(
      service.finishAuthentication(
        login.token,
        a.assertion(login.options.challenge, handle),
        TEST_IP
      )
    ).rejects.toThrow();
    expect(f.state.credentials).toHaveLength(1);
    expect(f.state.credentials[0].revokedAt).toBeNull();
    f.state.factor.encryptedSeed = "synthetic-recovered-encrypted-seed";
    f.state.factor.version += 1;
    const restored = await service.beginAuthentication(TEST_IP);
    await expect(
      service.finishAuthentication(
        restored.token,
        a.assertion(restored.options.challenge, handle),
        TEST_IP
      )
    ).resolves.toMatchObject({ userId: 47, version: f.state.factor.version });
    expect(f.state.credentials).toHaveLength(1);
    expect(f.state.credentials[0].revokedAt).toBeNull();
  });
  it("rechecks pending recovery after awaiting the real assertion verifier", async () => {
    const f = memoryPasskeyStore();
    let resetting = false;
    const service = createPasskeyService({
      store: f.store,
      env: () => TEST_ENV,
      now: () => new Date("2026-12-01T12:00:00Z"),
      webauthn: {
        ...webauthn,
        verifyAuthenticationResponse: async input => {
          const verified = await webauthn.verifyAuthenticationResponse(input);
          if (resetting) {
            f.state.factor.enabled = true;
            f.state.factor.encryptedSeed = null;
            f.state.factor.version += 1;
          }
          return verified;
        },
      },
    });
    const a = authenticatorFixture();
    const registration = await service.beginRegistration(
      47,
      f.proof(),
      TEST_BINDING,
      "Retained",
      f.session()
    );
    const result = await service.finishRegistration(
      47,
      registration.token,
      TEST_BINDING,
      a.registration(registration.options.challenge),
      f.session()
    );
    f.refreshSession(result.version);
    const login = await service.beginAuthentication(TEST_IP);
    resetting = true;
    await expect(
      service.finishAuthentication(
        login.token,
        a.assertion(login.options.challenge, f.state.credentials[0].userHandle),
        TEST_IP
      )
    ).rejects.toThrow();
    expect(f.state.credentials[0].revision).toBe(0);
    expect(f.state.audits).not.toContain("passkey_login_verified");
  });
});
