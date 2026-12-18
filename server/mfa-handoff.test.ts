import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import { COOKIE_NAME } from "../shared/const";
const mocks = vi.hoisted(() => ({
  state: vi.fn(),
  enabled: vi.fn(),
  byId: vi.fn(),
  byOpenId: vi.fn(),
  merged: vi.fn(),
}));
vi.mock("./_core/env", () => ({
  ENV: {
    appId: "offline-handoff-app",
    cookieSecret: "offline-handoff-test-secret-123456789012345",
    oAuthServerUrl: "https://auth.invalid",
  },
}));
vi.mock("./mfa-service", () => ({
  readMfaState: mocks.state,
  mfaFeatureEnabled: mocks.enabled,
}));
vi.mock("./db", () => ({
  getUserById: mocks.byId,
  getUserByOpenId: mocks.byOpenId,
}));
vi.mock("./agent-merge-identity", () => ({
  assertAgentNotMerged: mocks.merged,
}));
import { sdk } from "./_core/sdk";
import {
  assertOrbitAccessMfa,
  createPortalHandoffToken,
  verifyPortalHandoffToken,
} from "./mfa-handoff";

const user = {
  id: 47,
  openId: "agent_offline_handoff",
  name: "Offline pilot",
  isActive: true,
  portalStatus: "active",
} as any;
const state = (enabled = true, version = 2) => ({
  enabled,
  version,
  enabledAt: enabled ? new Date() : null,
  recoveryCodesRemaining: 8,
});
async function request(
  options: {
    openId?: string;
    mfaVersion?: number;
    mfaVerified?: boolean;
    impersonatedBy?: number;
  } = {}
) {
  const token = await sdk.signSession({
    openId: user.openId,
    appId: "offline-handoff-app",
    name: user.name,
    mfaVersion: 2,
    mfaVerified: true,
    ...options,
    ...(options.impersonatedBy === undefined
      ? {}
      : { impersonatorMfaVersion: 0 }),
  });
  return {
    headers: { cookie: `${COOKIE_NAME}=${token}` },
    protocol: "https",
  } as any;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("PORTAL_MFA_ENCRYPTION_KEY", "34".repeat(32));
  mocks.state.mockResolvedValue(state());
  mocks.enabled.mockReturnValue(true);
  mocks.byId.mockResolvedValue(user);
  mocks.byOpenId.mockResolvedValue(user);
  mocks.merged.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe("actual opaque handoff MAC preserves the existing integration formats", () => {
  it.each([
    ["oauth-code", 64],
    ["orbit-sso", 96],
  ] as const)(
    "roundtrips %s as %s hex characters for a verified current user",
    async (purpose, length) => {
      const req = await request();
      const token = await createPortalHandoffToken(purpose, user.id, req);
      expect(token).toMatch(new RegExp(`^[a-f0-9]{${length}}$`));
      expect(
        await verifyPortalHandoffToken(token, purpose, user.id)
      ).toMatchObject({ enabled: true, version: 2 });
      expect(mocks.byId).toHaveBeenCalledWith(user.id);
      expect(mocks.merged).toHaveBeenCalledWith(user.id);
      expect(await createPortalHandoffToken(purpose, user.id, req)).not.toBe(
        token
      );
    }
  );
  it.each([
    ["oauth-code", 64],
    ["orbit-sso", 96],
  ] as const)(
    "feature-off %s keeps legacy random %s hex without storage or a cookie",
    async (purpose, length) => {
      mocks.enabled.mockReturnValue(false);
      expect(
        await createPortalHandoffToken(purpose, user.id, { headers: {} } as any)
      ).toMatch(new RegExp(`^[a-f0-9]{${length}}$`));
      expect(mocks.state).not.toHaveBeenCalled();
      expect(mocks.byId).not.toHaveBeenCalled();
    }
  );
  it.each([
    ["oauth-code", 64],
    ["orbit-sso", 96],
  ] as const)(
    "legacy %s is compatible only before first enrolment",
    async (purpose, length) => {
      const legacy = "a".repeat(length);
      mocks.state.mockResolvedValue(state(false, 0));
      await expect(
        verifyPortalHandoffToken(legacy, purpose, user.id)
      ).resolves.toMatchObject({ version: 0, enabled: false });
      mocks.state.mockResolvedValue(state(true, 1));
      await expect(
        verifyPortalHandoffToken(legacy, purpose, user.id)
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      mocks.state.mockResolvedValue(state(false, 2));
      await expect(
        verifyPortalHandoffToken(legacy, purpose, user.id)
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }
  );
  it("a handoff MAC created before enrolment cannot be exchanged after activation", async () => {
    mocks.state.mockResolvedValue(state(false, 0));
    const token = await createPortalHandoffToken(
      "oauth-code",
      user.id,
      await request({ mfaVersion: 0, mfaVerified: false })
    );
    mocks.state.mockResolvedValue(state(true, 1));
    await expect(
      verifyPortalHandoffToken(token, "oauth-code", user.id)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it("binds a real MAC to user, purpose and current factor version", async () => {
    const token = await createPortalHandoffToken(
      "oauth-code",
      user.id,
      await request()
    );
    await expect(
      verifyPortalHandoffToken(token, "oauth-code", 48)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      verifyPortalHandoffToken(token, "orbit-sso", user.id)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    mocks.state.mockResolvedValue(state(true, 3));
    await expect(
      verifyPortalHandoffToken(token, "oauth-code", user.id)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it("rejects MAC tampering and a token re-keyed after issuance", async () => {
    const token = await createPortalHandoffToken(
      "orbit-sso",
      user.id,
      await request()
    );
    const changed = token.slice(0, -1) + (token.endsWith("0") ? "1" : "0");
    await expect(
      verifyPortalHandoffToken(changed, "orbit-sso", user.id)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    vi.stubEnv("PORTAL_MFA_ENCRYPTION_KEY", "56".repeat(32));
    await expect(
      verifyPortalHandoffToken(token, "orbit-sso", user.id)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it.each([
    ["obsolete version", { mfaVersion: 1 }],
    ["false proof", { mfaVerified: false }],
    ["wrong user", { openId: "agent_different" }],
  ])(
    "cannot create an enrolled handoff with %s in an actual signed Portal cookie",
    async (_label, options) => {
      // Issuance itself now rejects stale/missing proof. Exercise handoff with an existing correctly signed stale cookie.
      const own = await request();
      const session = await sdk.verifySession(
        own.headers.cookie.slice(COOKIE_NAME.length + 1)
      );
      const token = await new SignJWT({
        ...session,
        ...options,
        purpose: "portal_session",
        iss: "jlt-portal-session",
        aud: "offline-handoff-app",
      })
        .setProtectedHeader({ alg: "HS256" })
        .setExpirationTime("1h")
        .sign(
          new TextEncoder().encode(
            "offline-handoff-test-secret-123456789012345"
          )
        );
      await expect(
        createPortalHandoffToken("oauth-code", user.id, {
          headers: { cookie: `${COOKIE_NAME}=${token}` },
        } as any)
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }
  );
  it("rejects any already-signed impersonation before feature-off random handoff issuance", async () => {
    // SDK issuance now correctly refuses protected targets; exercise the handoff boundary with an existing signed cookie.
    const own = await request();
    const session = await sdk.verifySession(
      own.headers.cookie.slice(COOKIE_NAME.length + 1)
    );
    const token = await new SignJWT({
      ...session,
      purpose: "portal_session",
      iss: "jlt-portal-session",
      aud: "offline-handoff-app",
      impersonatedBy: 99,
      impersonatorMfaVersion: 0,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("1h")
      .sign(
        new TextEncoder().encode("offline-handoff-test-secret-123456789012345")
      );
    for (const enabled of [true, false]) {
      mocks.enabled.mockReturnValue(enabled);
      await expect(
        createPortalHandoffToken("oauth-code", user.id, {
          headers: { cookie: `${COOKIE_NAME}=${token}` },
        } as any)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });
  it("does not accept an Orbit access JWT as the Portal cookie used to create a handoff", async () => {
    const token = await new SignJWT({
      openId: user.openId,
      appId: "offline-handoff-app",
      purpose: "orbit_access",
      iss: "orbit",
      aud: "offline-handoff-app",
      mfaVersion: 2,
      mfaVerified: true,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("1h")
      .sign(
        new TextEncoder().encode("offline-handoff-test-secret-123456789012345")
      );
    await expect(
      createPortalHandoffToken("oauth-code", user.id, {
        headers: { cookie: `${COOKIE_NAME}=${token}` },
      } as any)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it("requires a still-active account before creating the handoff", async () => {
    mocks.byId.mockResolvedValue({ ...user, isActive: false });
    await expect(
      createPortalHandoffToken("orbit-sso", user.id, await request())
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it("fails closed on missing MAC key or unavailable factor storage", async () => {
    vi.stubEnv("PORTAL_MFA_ENCRYPTION_KEY", "");
    await expect(
      createPortalHandoffToken("oauth-code", user.id, await request())
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    mocks.state.mockRejectedValue(new Error("Offline storage unavailable"));
    await expect(
      verifyPortalHandoffToken("a".repeat(64), "oauth-code", user.id)
    ).rejects.toThrow();
  });
});

describe("Orbit access factor proof gate", () => {
  it("permits current verified orbit_access proof", async () => {
    await expect(
      assertOrbitAccessMfa(user.id, {
        purpose: "orbit_access",
        mfaVersion: 2,
        mfaVerified: true,
      })
    ).resolves.toBeUndefined();
  });
  it.each([
    [
      "wrong purpose",
      { purpose: "portal_session", mfaVersion: 2, mfaVerified: true },
    ],
    [
      "stale version",
      { purpose: "orbit_access", mfaVersion: 1, mfaVerified: true },
    ],
    [
      "false proof",
      { purpose: "orbit_access", mfaVersion: 2, mfaVerified: false },
    ],
    ["missing proof", { purpose: "orbit_access", mfaVersion: 2 }],
  ])("rejects enrolled access with %s", async (_label, claims) => {
    await expect(assertOrbitAccessMfa(user.id, claims)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });
  it("allows legacy access only for a never-enrolled account", async () => {
    mocks.state.mockResolvedValue(state(false, 0));
    await expect(assertOrbitAccessMfa(user.id, {})).resolves.toBeUndefined();
    mocks.state.mockResolvedValue(state(true, 1));
    await expect(assertOrbitAccessMfa(user.id, {})).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    mocks.state.mockResolvedValue(state(false, 2));
    await expect(assertOrbitAccessMfa(user.id, {})).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });
});
