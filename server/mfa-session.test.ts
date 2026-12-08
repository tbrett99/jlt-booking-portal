import { beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT, decodeJwt } from "jose";
import { COOKIE_NAME } from "../shared/const";

const mocks = vi.hoisted(() => ({
  byOpenId: vi.fn(),
  byId: vi.fn(),
  upsert: vi.fn(),
  merged: vi.fn(),
  state: vi.fn(),
  enabled: vi.fn(),
  readOnlySignIn: vi.fn(),
}));
const APP_ID = "offline-mfa-session-app";
const SECRET = "offline-tests-only-not-a-deployed-secret-123456789";
vi.mock("./_core/env", () => ({
  ENV: {
    appId: "offline-mfa-session-app",
    cookieSecret: "offline-tests-only-not-a-deployed-secret-123456789",
    oAuthServerUrl: "https://auth.invalid",
    isProduction: true,
  },
}));
vi.mock("./db", () => ({
  getUserByOpenId: mocks.byOpenId,
  getUserById: mocks.byId,
  upsertUser: mocks.upsert,
}));
vi.mock("./agent-merge-identity", () => ({
  assertAgentNotMerged: mocks.merged,
}));
vi.mock("./read-only-sign-in", () => ({
  updateReadOnlyLastSignIn: mocks.readOnlySignIn,
}));
vi.mock("./mfa-service", () => ({
  readMfaState: mocks.state,
  mfaFeatureEnabled: mocks.enabled,
}));
import { sdk } from "./_core/sdk";
import { PORTAL_SESSION_ISSUER, PORTAL_SESSION_PURPOSE } from "./mfa-session";

const user = {
  id: 47,
  openId: "agent_session_pilot",
  name: "Offline pilot",
  email: "pilot@example.test",
  role: "admin",
  isActive: true,
  portalStatus: "active",
} as any;
const state = (enabled = false, version = 0) => ({
  enabled,
  version,
  enabledAt: enabled ? new Date() : null,
  recoveryCodesRemaining: enabled ? 8 : 0,
});
const request = (token: string) =>
  ({ headers: { cookie: `${COOKIE_NAME}=${token}` } }) as any;
const payload = () => ({
  openId: user.openId,
  appId: APP_ID,
  name: user.name,
  purpose: PORTAL_SESSION_PURPOSE,
  iss: PORTAL_SESSION_ISSUER,
  aud: APP_ID,
  mfaVersion: 2,
  mfaVerified: true,
  mfaVerifiedAt: Math.floor(Date.now() / 1000),
});
async function signed(claims: Record<string, unknown>, secret = SECRET) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(secret));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.byOpenId.mockResolvedValue(user);
  mocks.byId.mockResolvedValue(user);
  mocks.state.mockResolvedValue(state());
  mocks.enabled.mockReturnValue(true);
  mocks.merged.mockResolvedValue(undefined);
  mocks.upsert.mockResolvedValue(undefined);
});

describe("actual Portal SDK JWT roundtrip", () => {
  it("issues the dedicated issuer, audience, purpose and current factor proof", async () => {
    mocks.state.mockResolvedValue(state(true, 2));
    const token = await sdk.createSessionToken(user.openId, {
      name: user.name,
      mfaVersion: 2,
      mfaVerified: true,
      expiresInMs: 60_000,
    });
    expect(decodeJwt(token)).toMatchObject({
      ...payload(),
      mfaVerifiedAt: expect.any(Number),
    });
    expect(await sdk.verifySession(token)).toMatchObject({
      openId: user.openId,
      appId: APP_ID,
      purpose: PORTAL_SESSION_PURPOSE,
      mfaVersion: 2,
      mfaVerified: true,
    });
    await expect(sdk.authenticateRequest(request(token))).resolves.toBe(user);
    expect(mocks.upsert).toHaveBeenCalledWith({
      openId: user.openId,
      lastSignedIn: expect.any(Date),
    });
  });

  it.each([
    ["pending challenge", "a".repeat(64)],
    ["random bearer", "not-a-jwt"],
    ["empty cookie", ""],
  ])(
    "rejects %s rather than treating it as a Portal session",
    async (_label, token) => {
      await expect(sdk.verifySession(token)).resolves.toBeNull();
      await expect(sdk.authenticateRequest(request(token))).rejects.toThrow();
      expect(mocks.byOpenId).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["wrong app", { appId: "another-app" }],
    ["wrong issuer", { iss: "orbit" }],
    ["wrong audience", { aud: "another-app" }],
    ["pending purpose", { purpose: "mfa_pending" }],
    ["Orbit access purpose", { purpose: "orbit_access" }],
    ["missing version", { mfaVersion: undefined }],
    ["negative version", { mfaVersion: -1 }],
    ["fractional version", { mfaVersion: 1.5 }],
    ["string version", { mfaVersion: "2" }],
    ["nonboolean proof", { mfaVerified: "true" }],
    ["missing verified-at", { mfaVerifiedAt: undefined }],
    ["future proof", { mfaVerifiedAt: Math.floor(Date.now() / 1000) + 3600 }],
  ])("rejects a correctly signed JWT with %s", async (_label, changes) => {
    const token = await signed({ ...payload(), ...changes });
    await expect(sdk.verifySession(token)).resolves.toBeNull();
    await expect(sdk.authenticateRequest(request(token))).rejects.toThrow();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("rejects legacy-shaped Orbit access claims even with matching app and signing key", async () => {
    const token = await signed({
      openId: user.openId,
      appId: APP_ID,
      name: user.name,
      sub: String(user.id),
      aud: "orbit",
      token_type: "access",
    });
    await expect(sdk.verifySession(token)).resolves.toBeNull();
  });
  it("rejects a tampered signature", async () => {
    const token = await signed(payload(), "different-offline-test-secret");
    await expect(sdk.verifySession(token)).resolves.toBeNull();
  });
  it("rejects an expired, otherwise valid Portal JWT", async () => {
    const token = await new SignJWT(payload())
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(new TextEncoder().encode(SECRET));
    await expect(sdk.verifySession(token)).resolves.toBeNull();
  });
});

describe("current account/factor state is authoritative, not signed-cookie age", () => {
  it("does not call OAuth or upsert a missing user when MFA is enabled", async () => {
    mocks.byOpenId.mockResolvedValue(null);
    mocks.enabled.mockReturnValue(true);

    await expect(sdk.createSessionToken(user.openId)).rejects.toThrow(
      "User not found"
    );
    const token = await signed({
      openId: user.openId,
      appId: APP_ID,
      name: user.name,
    });
    await expect(sdk.authenticateRequest(request(token))).rejects.toThrow(
      "User not found"
    );
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.byOpenId).toHaveBeenCalledTimes(2);
  });
  it("preserves the feature-off missing-user session-token behavior", async () => {
    mocks.byOpenId.mockResolvedValue(null);
    mocks.enabled.mockReturnValue(false);

    const token = await sdk.createSessionToken(user.openId, {
      name: user.name,
    });
    expect(decodeJwt(token)).toMatchObject({
      openId: user.openId,
      appId: APP_ID,
      mfaVersion: 0,
      mfaVerified: false,
    });
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
  it("permits a genuine legacy Portal cookie only for a never-enrolled identity", async () => {
    const token = await signed({
      openId: user.openId,
      appId: APP_ID,
      name: user.name,
    });
    await expect(sdk.authenticateRequest(request(token))).resolves.toBe(user);
    mocks.upsert.mockClear();
    mocks.state.mockResolvedValue(state(true, 1));
    await expect(sdk.authenticateRequest(request(token))).rejects.toThrow();
    expect(mocks.upsert).not.toHaveBeenCalled();
    mocks.state.mockResolvedValue(state(false, 2));
    await expect(sdk.authenticateRequest(request(token))).rejects.toThrow();
  });
  it("rejects an existing password-only session immediately after enrolment", async () => {
    const token = await sdk.createSessionToken(user.openId);
    await expect(sdk.authenticateRequest(request(token))).resolves.toBe(user);
    mocks.upsert.mockClear();
    mocks.state.mockResolvedValue(state(true, 1));
    await expect(sdk.authenticateRequest(request(token))).rejects.toThrow();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
  it.each([
    [true, 3, "recovery-code rotation"],
    [false, 3, "factor disable"],
  ] as const)(
    "rejects a version-2 verified session after %s/version-%s %s",
    async (enabled, version) => {
      mocks.state.mockResolvedValue(state(true, 2));
      const token = await sdk.createSessionToken(user.openId, {
        mfaVersion: 2,
        mfaVerified: true,
      });
      mocks.state.mockResolvedValue(state(enabled, version));
      await expect(sdk.authenticateRequest(request(token))).rejects.toThrow();
      expect(mocks.upsert).not.toHaveBeenCalled();
    }
  );
  it("rejects false MFA proof even when its signed version is current", async () => {
    mocks.state.mockResolvedValue(state(true, 2));
    const token = await signed({
      ...payload(),
      mfaVerified: false,
      mfaVerifiedAt: undefined,
    });
    expect(await sdk.verifySession(token)).not.toBeNull();
    await expect(sdk.authenticateRequest(request(token))).rejects.toThrow();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
  it("cannot mint an enrolled session without proof or with an obsolete version", async () => {
    mocks.state.mockResolvedValue(state(true, 2));
    await expect(sdk.createSessionToken(user.openId)).rejects.toThrow();
    await expect(
      sdk.createSessionToken(user.openId, { mfaVersion: 1, mfaVerified: true })
    ).rejects.toThrow();
    await expect(
      sdk.createSessionToken(user.openId, { mfaVersion: 2, mfaVerified: false })
    ).rejects.toThrow();
  });
  it("rejects an already-issued verified cookie after account deactivation", async () => {
    mocks.state.mockResolvedValue(state(true, 2));
    const token = await sdk.createSessionToken(user.openId, {
      mfaVersion: 2,
      mfaVerified: true,
    });
    mocks.byOpenId.mockResolvedValue({ ...user, isActive: false });
    await expect(sdk.authenticateRequest(request(token))).rejects.toThrow(
      "inactive"
    );
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
  it("fails closed on current MFA storage failure", async () => {
    const token = await signed(payload());
    mocks.state.mockRejectedValue(new Error("offline storage unavailable"));
    await expect(sdk.authenticateRequest(request(token))).rejects.toThrow();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
  it("does not allow an impersonated session to satisfy enrolled-target proof", async () => {
    mocks.state.mockResolvedValue(state(true, 2));
    const token = await signed({
      ...payload(),
      impersonatedBy: 99,
      impersonatorMfaVersion: 0,
    });
    await expect(sdk.authenticateRequest(request(token))).rejects.toThrow();
    await expect(
      sdk.createSessionToken(user.openId, {
        mfaVersion: 2,
        mfaVerified: true,
        impersonatedBy: 99,
        impersonatorMfaVersion: 0,
      })
    ).rejects.toThrow();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
  it("a non-enrolled impersonation target remains bound to the administrator's current MFA version", async () => {
    const administrator = {
      ...user,
      id: 99,
      openId: "agent_offline_administrator",
      role: "super_admin",
    };
    mocks.byId.mockResolvedValue(administrator);
    mocks.state.mockImplementation(async id =>
      id === 99 ? state(true, 3) : state(false, 0)
    );
    const token = await sdk.signSession({
      openId: user.openId,
      appId: APP_ID,
      name: user.name,
      mfaVersion: 0,
      mfaVerified: false,
      impersonatedBy: 99,
      impersonatorMfaVersion: 3,
    });
    await expect(sdk.authenticateRequest(request(token))).resolves.toBe(user);
    expect(mocks.byId).toHaveBeenCalledWith(99);
    expect(mocks.merged).toHaveBeenCalledWith(99);
    mocks.upsert.mockClear();
    mocks.state.mockImplementation(async id =>
      id === 99 ? state(true, 4) : state(false, 0)
    );
    await expect(sdk.authenticateRequest(request(token))).rejects.toThrow(
      "administrator"
    );
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
  it.each([
    ["deactivated", { isActive: false }],
    ["suspended", { portalStatus: "suspended" }],
    ["no longer super-admin", { role: "admin" }],
  ])(
    "an impersonation cookie fails after its administrator is %s",
    async (_label, changes) => {
      mocks.byId.mockResolvedValue({
        ...user,
        id: 99,
        role: "super_admin",
        ...changes,
      });
      const token = await sdk.signSession({
        openId: user.openId,
        appId: APP_ID,
        name: user.name,
        mfaVersion: 0,
        mfaVerified: false,
        impersonatedBy: 99,
        impersonatorMfaVersion: 0,
      });
      await expect(sdk.authenticateRequest(request(token))).rejects.toThrow(
        "administrator"
      );
      expect(mocks.upsert).not.toHaveBeenCalled();
    }
  );
});
