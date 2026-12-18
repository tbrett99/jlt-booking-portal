import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import { COOKIE_NAME } from "../shared/const";
import { PASSKEY_ORIGIN } from "../shared/passkeys";
import type { TrpcContext } from "./_core/context";

const mock = vi.hoisted(() => ({
  byId: vi.fn(),
  byOpenId: vi.fn(),
  merged: vi.fn(),
  state: vi.fn(),
  password: vi.fn(),
  session: vi.fn(),
  issue: vi.fn(),
  status: vi.fn(),
  beginRegistration: vi.fn(),
  finishRegistration: vi.fn(),
  removeCredential: vi.fn(),
  beginAuthentication: vi.fn(),
  finishAuthentication: vi.fn(),
}));
vi.mock("./db", () => ({
  getUserById: mock.byId,
  getUserByOpenId: mock.byOpenId,
  getDb: () => {
    throw new Error("Real SQL forbidden in offline passkey router tests");
  },
}));
vi.mock("./agent-merge-identity", () => ({
  assertAgentNotMerged: mock.merged,
}));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: vi.fn(async () => ({ managed: false })),
  assertBusinessStaffRouteAllowed: vi.fn(async () => {}),
}));
vi.mock("./_core/env", () => ({
  ENV: {
    appId: "offline-passkey-router",
    cookieSecret: "offline-passkey-router-signing-secret",
    oAuthServerUrl: "https://example.invalid",
  },
}));
vi.mock("./_core/sdk", async original => {
  const actual = await original<typeof import("./_core/sdk")>();
  return {
    sdk: {
      verifySession: actual.sdk.verifySession.bind(actual.sdk),
      createSessionToken: mock.issue,
    },
  };
});
vi.mock("./mfa-service", async original => ({
  ...(await original<typeof import("./mfa-service")>()),
  readMfaState: mock.state,
  verifyMfaPassword: mock.password,
}));
vi.mock("./portal-session-service", async original => ({
  ...(await original<typeof import("./portal-session-service")>()),
  portalSessionService: { assertAuthenticated: mock.session },
}));
vi.mock("./passkey-service", () => ({
  passkeyService: {
    status: mock.status,
    beginRegistration: mock.beginRegistration,
    finishRegistration: mock.finishRegistration,
    removeCredential: mock.removeCredential,
    beginAuthentication: mock.beginAuthentication,
    finishAuthentication: mock.finishAuthentication,
  },
}));
import { router } from "./_core/trpc";
import {
  passkeyRouter,
  PASSKEY_LOGIN_COOKIE,
  PASSKEY_REGISTRATION_COOKIE,
} from "./passkey-router";
const testRouter = router({ passkeys: passkeyRouter });
const ADMIN = {
  id: 47,
  openId: "offline-admin",
  email: "admin@example.test",
  name: "Admin",
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  loginMethod: "password",
  tempPassword: "server-only-password-hash",
} as any;
const TOKEN = "c".repeat(43);
const ID = "Y3JlZGVudGlhbA";
const registration = {
  id: ID,
  rawId: ID,
  type: "public-key" as const,
  response: { clientDataJSON: "e30", attestationObject: "e30" },
  clientExtensionResults: {},
};
const assertion = {
  id: ID,
  rawId: ID,
  type: "public-key" as const,
  response: {
    clientDataJSON: "e30",
    authenticatorData: "e30",
    signature: "e30",
    userHandle: "aGFuZGxl",
  },
  clientExtensionResults: {},
};
function context(
  user: any = null,
  cookie = "",
  origin: unknown = PASSKEY_ORIGIN
): TrpcContext {
  return {
    user,
    req: {
      headers: { cookie, ...(origin === undefined ? {} : { origin }) },
      protocol: "https",
      hostname: "portal.thejltgroup.co.uk",
      ip: "192.0.2.10",
      socket: {},
    },
    res: { setHeader: vi.fn(), cookie: vi.fn(), clearCookie: vi.fn() },
  } as any;
}
async function own(claims: Record<string, unknown> = {}, user: any = ADMIN) {
  const token = await new SignJWT({
    openId: user.openId,
    appId: "offline-passkey-router",
    purpose: "portal_session",
    iss: "jlt-portal-session",
    aud: "offline-passkey-router",
    mfaVersion: 7,
    mfaVerified: true,
    mfaVerifiedAt: Math.floor(Date.now() / 1000),
    impersonatorMfaVersion: 7,
    ...claims,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode("offline-passkey-router-signing-secret"));
  return context(user, `${COOKIE_NAME}=${token}`);
}
const caller = (ctx: TrpcContext) => testRouter.createCaller(ctx).passkeys;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("PORTAL_MFA_ENABLED", "true");
  vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "true");
  vi.stubEnv("PORTAL_MFA_ALLOWED_ORIGINS", PASSKEY_ORIGIN);
  mock.byId.mockResolvedValue({ ...ADMIN });
  mock.byOpenId.mockResolvedValue({ ...ADMIN });
  mock.merged.mockResolvedValue(undefined);
  mock.state.mockResolvedValue({
    enabled: true,
    version: 7,
    recoveryCodesRemaining: 8,
    enabledAt: new Date(),
  });
  mock.password.mockResolvedValue({
    userId: 47,
    passwordHash: ADMIN.tempPassword,
    version: 7,
  });
  mock.session.mockResolvedValue(undefined);
  mock.issue.mockResolvedValue("new-signed-portal-session");
  mock.status.mockResolvedValue({
    available: true,
    canEnrol: true,
    credentials: [],
  });
  const options = {
    challenge: "Y2hhbGxlbmdl",
    rpId: "portal.thejltgroup.co.uk",
    userVerification: "required",
  };
  mock.beginRegistration.mockResolvedValue({
    token: TOKEN,
    options,
    expiresAt: new Date(Date.now() + 300_000),
  });
  mock.beginAuthentication.mockResolvedValue({
    token: TOKEN,
    options,
    expiresAt: new Date(Date.now() + 300_000),
  });
  mock.finishRegistration.mockResolvedValue({ success: true, version: 7 });
  mock.removeCredential.mockResolvedValue({ version: 8 });
  mock.finishAuthentication.mockResolvedValue({
    userId: 47,
    openId: ADMIN.openId,
    version: 7,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Real HTTP forbidden");
    })
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("optional admin passkey router", () => {
  it.each(["admin", "super_admin"])(
    "serves own %s metadata through fresh MFA and session checks",
    async role => {
      mock.byId.mockResolvedValue({ ...ADMIN, role });
      const ctx = await own();
      expect(await caller(ctx).status()).toEqual({
        available: true,
        canEnrol: true,
        credentials: [],
      });
      expect(mock.session).toHaveBeenCalledTimes(1);
      expect(ctx.res.setHeader).toHaveBeenCalledWith(
        "Cache-Control",
        "no-store"
      );
    }
  );
  it.each([
    {},
    { role: "user" },
    { isActive: false },
    { portalStatus: "suspended" },
    { portalStatus: "onboarding" },
    { mustChangePassword: true },
    { loginMethod: "oauth" },
  ])("rejects unavailable or ineligible own identity %j", async change => {
    if (Object.keys(change).length === 0) {
      await expect(caller(context()).status()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    } else {
      mock.byId.mockResolvedValue({ ...ADMIN, ...change });
      await expect(caller(await own()).status()).rejects.toBeDefined();
    }
    expect(mock.status).not.toHaveBeenCalled();
  });
  it.each([
    { impersonatedBy: 99 },
    { openId: "another-account" },
    { mfaVersion: 6 },
    { mfaVerified: false },
  ])(
    "rejects an impersonated, cross-account or stale session %j",
    async claims => {
      await expect(
        caller(await own(claims)).beginRegistration({
          password: "private-password",
          label: "Mac",
        })
      ).rejects.toBeDefined();
      expect(mock.beginRegistration).not.toHaveBeenCalled();
      expect(mock.password).not.toHaveBeenCalled();
    }
  );
  it("rejects a locked/expired controlled session before collecting a password proof", async () => {
    mock.session.mockRejectedValue(new Error("Persisted session expired"));
    await expect(
      caller(await own()).beginRegistration({
        password: "private-password",
        label: "Mac",
      })
    ).rejects.toBeDefined();
    expect(mock.password).not.toHaveBeenCalled();
  });
  it("does not permit a read-only bot account to register a passkey", async () => {
    const bot = { ...ADMIN, email: "1t0pbsh3@mail.grokbot.com" };
    mock.byId.mockResolvedValue(bot);
    await expect(
      caller(await own({}, bot)).beginRegistration({
        password: "private-password",
        label: "Mac",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.beginRegistration).not.toHaveBeenCalled();
  });
  it("keeps the browser-bound registration token in an HttpOnly cookie, not the response", async () => {
    const ctx = await own();
    const value = await caller(ctx).beginRegistration({
      password: "private-password",
      label: "My Mac",
    });
    expect(mock.password).toHaveBeenCalledWith(47, "private-password");
    expect(mock.beginRegistration).toHaveBeenCalledWith(
      47,
      expect.objectContaining({ version: 7 }),
      expect.stringMatching(/^[a-f0-9]{64}$/),
      "My Mac",
      expect.objectContaining({ openId: ADMIN.openId, mfaVersion: 7 })
    );
    expect(value).not.toHaveProperty("token");
    expect(JSON.stringify(value)).not.toContain("password");
    expect(ctx.res.cookie).toHaveBeenCalledWith(
      PASSKEY_REGISTRATION_COOKIE,
      TOKEN,
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: "strict",
        path: "/api/trpc",
      })
    );
  });
  it("does not start native registration when password reauthentication fails", async () => {
    mock.password.mockRejectedValue(new Error("Invalid password"));
    await expect(
      caller(await own()).beginRegistration({ password: "wrong", label: "Mac" })
    ).rejects.toBeDefined();
    expect(mock.beginRegistration).not.toHaveBeenCalled();
  });
  it("finishes registration only with its own signed session binding and separate browser cookie", async () => {
    const ctx = await own();
    ctx.req.headers.cookie += `; ${PASSKEY_REGISTRATION_COOKIE}=${TOKEN}`;
    expect(
      await caller(ctx).finishRegistration({ response: registration })
    ).toEqual({ success: true });
    expect(mock.finishRegistration).toHaveBeenCalledWith(
      47,
      TOKEN,
      expect.stringMatching(/^[a-f0-9]{64}$/),
      registration,
      expect.objectContaining({ openId: ADMIN.openId, mfaVersion: 7 })
    );
    expect(ctx.res.clearCookie).toHaveBeenCalledWith(
      PASSKEY_REGISTRATION_COOKIE,
      expect.objectContaining({ path: "/api/trpc" })
    );
    expect(mock.issue).toHaveBeenCalledWith(
      ADMIN.openId,
      expect.objectContaining({ mfaVersion: 7, mfaVerified: true })
    );
  });
  it.each([
    undefined,
    "https://evil.example",
    "https://portal.thejltgroup.co.uk.evil.example",
    "https://preview.example",
    "http://localhost:3000",
  ])(
    "rejects noncanonical mutation origin %s before any verification",
    async origin => {
      const ctx = context(null, "", origin);
      if (origin === undefined) delete ctx.req.headers.origin;
      await expect(caller(ctx).beginAuthentication()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(mock.beginAuthentication).not.toHaveBeenCalled();
    }
  );
  it("issues username-less login options without querying an account or exposing a token", async () => {
    const ctx = context();
    const result = await caller(ctx).beginAuthentication();
    expect(mock.beginAuthentication).toHaveBeenCalledWith(
      expect.stringMatching(/^[a-f0-9]{64}$/)
    );
    expect(mock.byId).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty("token");
    expect(ctx.res.cookie).toHaveBeenCalledWith(
      PASSKEY_LOGIN_COOKIE,
      TOKEN,
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: "strict",
      })
    );
  });
  it("treats verified passkeys as MFA without changing the saved authenticator", async () => {
    const ctx = context(null, `${PASSKEY_LOGIN_COOKIE}=${TOKEN}`);
    const result = await caller(ctx).finishAuthentication({
      response: assertion,
    });
    expect(result).toMatchObject({
      success: true,
      mustChangePassword: false,
      user: { id: 47, role: "admin" },
    });
    expect(result.user).not.toHaveProperty("tempPassword");
    expect(mock.issue).toHaveBeenCalledWith(
      ADMIN.openId,
      expect.objectContaining({
        mfaVersion: 7,
        mfaVerified: true,
        expiresInMs: 43_200_000,
      })
    );
    expect(ctx.res.cookie).toHaveBeenCalledWith(
      COOKIE_NAME,
      "new-signed-portal-session",
      expect.objectContaining({ maxAge: 43_200_000 })
    );
    expect(mock.password).not.toHaveBeenCalled();
  });
  it.each([
    "",
    `${PASSKEY_REGISTRATION_COOKIE}=${TOKEN}`,
    `${PASSKEY_LOGIN_COOKIE}=invalid`,
  ])(
    "rejects missing or wrong-purpose browser login cookie %s",
    async cookie => {
      await expect(
        caller(context(null, cookie)).finishAuthentication({
          response: assertion,
        })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(mock.finishAuthentication).not.toHaveBeenCalled();
      expect(mock.issue).not.toHaveBeenCalled();
    }
  );
  it("issues no session after rejected cryptographic verification", async () => {
    mock.finishAuthentication.mockRejectedValue(
      new Error("Assertion rejected")
    );
    await expect(
      caller(
        context(null, `${PASSKEY_LOGIN_COOKIE}=${TOKEN}`)
      ).finishAuthentication({ response: assertion })
    ).rejects.toBeDefined();
    expect(mock.issue).not.toHaveBeenCalled();
  });
  it.each([
    { role: "user" },
    { isActive: false },
    { mustChangePassword: true },
    { openId: "replaced-account" },
  ])(
    "rechecks account authority after WebAuthn verification %j",
    async change => {
      mock.byId.mockResolvedValue({ ...ADMIN, ...change });
      await expect(
        caller(
          context(null, `${PASSKEY_LOGIN_COOKIE}=${TOKEN}`)
        ).finishAuthentication({ response: assertion })
      ).rejects.toBeDefined();
      expect(mock.issue).not.toHaveBeenCalled();
    }
  );
  it("rotates the current session only after owned credential removal, preserving password/MFA fallback", async () => {
    const ctx = await own();
    expect(
      await caller(ctx).removeCredential({
        credentialId: ID,
        password: "private-password",
      })
    ).toEqual({ success: true });
    expect(mock.removeCredential).toHaveBeenCalledWith(
      47,
      ID,
      expect.objectContaining({ version: 7 }),
      expect.objectContaining({ openId: ADMIN.openId, mfaVersion: 7 })
    );
    expect(mock.issue).toHaveBeenCalledWith(
      ADMIN.openId,
      expect.objectContaining({ mfaVersion: 8, mfaVerified: true })
    );
  });
  it("does not rotate a cookie after failed removal", async () => {
    mock.removeCredential.mockRejectedValue(new Error("Not owned"));
    await expect(
      caller(await own()).removeCredential({
        credentialId: ID,
        password: "private-password",
      })
    ).rejects.toBeDefined();
    expect(mock.issue).not.toHaveBeenCalled();
  });
  it("preserves the old login path when new passkey storage is unavailable", async () => {
    mock.status.mockResolvedValue({
      available: false,
      canEnrol: false,
      credentials: [],
    });
    expect(await caller(await own()).status()).toEqual({
      available: false,
      canEnrol: false,
      credentials: [],
    });
    expect(mock.issue).not.toHaveBeenCalled();
  });
  it("rejects browser-supplied identity, token or MFA flags", async () => {
    await expect(
      caller(context()).finishAuthentication({
        response: assertion,
        userId: 47,
        mfaVerified: true,
        token: TOKEN,
      } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mock.finishAuthentication).not.toHaveBeenCalled();
  });
});

describe("active agent passkey router eligibility and unchanged security boundaries", () => {
  const agent = { ...ADMIN, role: "agent" };
  beforeEach(() => {
    mock.byId.mockResolvedValue({ ...agent });
    mock.byOpenId.mockResolvedValue({ ...agent });
  });
  it("permits an agent's own metadata and password-reauthenticated browser-bound registration", async () => {
    const ctx = await own({}, agent);
    expect(await caller(ctx).status()).toMatchObject({
      available: true,
      canEnrol: true,
    });
    await caller(ctx).beginRegistration({
      password: "private-password",
      label: "Agent laptop",
    });
    expect(mock.password).toHaveBeenCalledWith(47, "private-password");
    expect(mock.beginRegistration).toHaveBeenCalledWith(
      47,
      expect.objectContaining({ version: 7 }),
      expect.stringMatching(/^[a-f0-9]{64}$/),
      "Agent laptop",
      expect.objectContaining({ mfaVerified: true })
    );
    expect(ctx.res.cookie).toHaveBeenCalledWith(
      PASSKEY_REGISTRATION_COOKIE,
      TOKEN,
      expect.objectContaining({ httpOnly: true, sameSite: "strict" })
    );
    expect(mock.session).toHaveBeenCalledTimes(2);
  });
  it("finishes an own agent registration and refreshes its verified cookie without disabling Authenticator", async () => {
    const ctx = await own({}, agent);
    ctx.req.headers.cookie += `; ${PASSKEY_REGISTRATION_COOKIE}=${TOKEN}`;
    expect(
      await caller(ctx).finishRegistration({ response: registration })
    ).toEqual({ success: true });
    expect(mock.issue).toHaveBeenCalledWith(
      agent.openId,
      expect.objectContaining({ mfaVersion: 7, mfaVerified: true })
    );
  });
  it("keeps saved agent sign-in and removal eligible with new general-agent rollout explicitly false", async () => {
    vi.stubEnv("PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED", "false");
    mock.status.mockResolvedValue({
      available: true,
      canEnrol: false,
      credentials: [{ id: ID }],
    });
    const ctx = await own({}, agent);
    expect(await caller(ctx).status()).toMatchObject({
      canEnrol: false,
      credentials: [{ id: ID }],
    });
    expect(
      await caller(ctx).removeCredential({
        credentialId: ID,
        password: "private-password",
      })
    ).toEqual({ success: true });
    const signedIn = await caller(
      context(null, `${PASSKEY_LOGIN_COOKIE}=${TOKEN}`)
    ).finishAuthentication({ response: assertion });
    expect(signedIn).toMatchObject({ success: true, user: { role: "agent" } });
    expect(mock.issue).toHaveBeenCalledWith(
      agent.openId,
      expect.objectContaining({ mfaVerified: true })
    );
  });
  it("issues a verified agent session without password/TOTP input after a verified passkey assertion", async () => {
    const ctx = context(null, `${PASSKEY_LOGIN_COOKIE}=${TOKEN}`);
    const result = await caller(ctx).finishAuthentication({
      response: assertion,
    });
    expect(result).toMatchObject({
      success: true,
      mustChangePassword: false,
      user: { role: "agent" },
    });
    expect(result.user).not.toHaveProperty("tempPassword");
    expect(mock.password).not.toHaveBeenCalled();
    expect(mock.issue).toHaveBeenCalledWith(
      agent.openId,
      expect.objectContaining({
        mfaVersion: 7,
        mfaVerified: true,
        expiresInMs: 43_200_000,
      })
    );
  });
  it.each([
    { impersonatedBy: 99 },
    { mfaVerified: false },
    { mfaVersion: 6 },
    { openId: "other-agent" },
  ])(
    "rejects restricted agent session before password reauthentication: %j",
    async claims => {
      await expect(
        caller(await own(claims, agent)).beginRegistration({
          password: "private-password",
          label: "Agent laptop",
        })
      ).rejects.toBeDefined();
      expect(mock.password).not.toHaveBeenCalled();
      expect(mock.beginRegistration).not.toHaveBeenCalled();
    }
  );
  it("rejects an agent's revoked persisted session and pending recovery before management", async () => {
    mock.session.mockRejectedValue(
      new Error("Persisted agent session revoked")
    );
    await expect(
      caller(await own({}, agent)).beginRegistration({
        password: "private-password",
        label: "Agent laptop",
      })
    ).rejects.toBeDefined();
    mock.session.mockResolvedValue(undefined);
    mock.state.mockResolvedValue({
      enabled: true,
      recoveryRequired: true,
      version: 7,
      recoveryCodesRemaining: 0,
    });
    await expect(
      caller(await own({}, agent)).beginRegistration({
        password: "private-password",
        label: "Agent laptop",
      })
    ).rejects.toBeDefined();
    expect(mock.password).not.toHaveBeenCalled();
    expect(mock.beginRegistration).not.toHaveBeenCalled();
  });
  it("does not issue an agent session when recovery becomes pending after verified assertion", async () => {
    const actual =
      await vi.importActual<typeof import("./_core/sdk")>("./_core/sdk");
    mock.state.mockResolvedValue({
      enabled: true,
      recoveryRequired: true,
      version: 7,
      recoveryCodesRemaining: 0,
    });
    mock.issue.mockImplementation((...args) =>
      actual.sdk.createSessionToken(
        ...(args as Parameters<typeof actual.sdk.createSessionToken>)
      )
    );
    const ctx = context(null, `${PASSKEY_LOGIN_COOKIE}=${TOKEN}`);
    await expect(
      caller(ctx).finishAuthentication({ response: assertion })
    ).rejects.toBeDefined();
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });
  it.each([
    { isActive: false },
    { portalStatus: "onboarding" },
    { portalStatus: "paused" },
    { mustChangePassword: true },
    { loginMethod: "oauth" },
    { email: "1t0pbsh3@mail.grokbot.com" },
  ])(
    "rejects freshly restricted agent management and verified login: %j",
    async fields => {
      mock.byId.mockResolvedValue({ ...agent, ...fields });
      await expect(caller(await own({}, agent)).status()).rejects.toBeDefined();
      await expect(
        caller(
          context(null, `${PASSKEY_LOGIN_COOKIE}=${TOKEN}`)
        ).finishAuthentication({ response: assertion })
      ).rejects.toBeDefined();
      expect(mock.status).not.toHaveBeenCalled();
      expect(mock.issue).not.toHaveBeenCalled();
    }
  );
  it("rejects a freshly merged agent before metadata or verified session issuance", async () => {
    mock.merged.mockRejectedValue(new Error("Merged agent"));
    await expect(caller(await own({}, agent)).status()).rejects.toBeDefined();
    await expect(
      caller(
        context(null, `${PASSKEY_LOGIN_COOKIE}=${TOKEN}`)
      ).finishAuthentication({ response: assertion })
    ).rejects.toBeDefined();
    expect(mock.status).not.toHaveBeenCalled();
    expect(mock.issue).not.toHaveBeenCalled();
  });
});

describe("passkey request and token boundary regressions", () => {
  it("does not derive RP origin from forged Host or proxy headers", async () => {
    const ctx = context(null, "", "https://attacker.example");
    ctx.req.headers.host = "portal.thejltgroup.co.uk";
    ctx.req.headers["x-forwarded-host"] = "portal.thejltgroup.co.uk";
    ctx.req.headers["x-forwarded-proto"] = "https";
    await expect(caller(ctx).beginAuthentication()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mock.beginAuthentication).not.toHaveBeenCalled();
  });
  it("does not let caller-supplied forwarded IP rotate the durable rate key", async () => {
    const first = context();
    first.req.headers["x-forwarded-for"] = "203.0.113.1";
    const second = context();
    second.req.headers["x-forwarded-for"] = "203.0.113.2";
    await caller(first).beginAuthentication();
    await caller(second).beginAuthentication();
    expect(mock.beginAuthentication.mock.calls[0][0]).toBe(
      mock.beginAuthentication.mock.calls[1][0]
    );
  });
  it.each([
    { purpose: "oauth_access_token" },
    { aud: "another-app" },
    { iss: "another-issuer" },
    { appId: "another-app" },
  ])("rejects a signed non-Portal token %j", async claims => {
    await expect(caller(await own(claims)).status()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mock.status).not.toHaveBeenCalled();
  });
  it("rejects a forged session cookie even when request context looks authenticated", async () => {
    await expect(
      caller(context(ADMIN, `${COOKIE_NAME}=forged`)).status()
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.status).not.toHaveBeenCalled();
  });
  it("binds registration to the complete signed session rather than just account ID", async () => {
    await caller(await own({ sessionId: "a".repeat(43) })).beginRegistration({
      password: "private-password",
      label: "First",
    });
    await caller(await own({ sessionId: "b".repeat(43) })).beginRegistration({
      password: "private-password",
      label: "Second",
    });
    expect(mock.beginRegistration.mock.calls[0][2]).not.toBe(
      mock.beginRegistration.mock.calls[1][2]
    );
  });
  it("sets no-store even when strict input validation rejects a secret-bearing payload", async () => {
    const ctx = context();
    await expect(
      caller(ctx).finishAuthentication({
        response: assertion,
        password: "not-allowed",
      } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Pragma", "no-cache");
  });
  it("clears a failed authentication challenge rather than leaving an automatic retry available", async () => {
    mock.finishAuthentication.mockRejectedValue(new Error("Invalid assertion"));
    const ctx = context(null, `${PASSKEY_LOGIN_COOKIE}=${TOKEN}`);
    await expect(
      caller(ctx).finishAuthentication({ response: assertion })
    ).rejects.toBeDefined();
    expect(ctx.res.clearCookie).toHaveBeenCalledWith(
      PASSKEY_LOGIN_COOKIE,
      expect.objectContaining({
        path: "/api/trpc",
        secure: true,
        httpOnly: true,
        sameSite: "strict",
      })
    );
    expect(mock.issue).not.toHaveBeenCalled();
  });
});

describe("passkey security epoch handoff", () => {
  it("refreshes the owning cookie after a first passkey establishes a nonzero epoch", async () => {
    mock.finishRegistration.mockResolvedValue({ success: true, version: 1 });
    const ctx = await own({ mfaVersion: 0, mfaVerified: false });
    mock.state.mockResolvedValue({
      enabled: false,
      version: 0,
      recoveryCodesRemaining: 0,
    });
    ctx.req.headers.cookie += `; ${PASSKEY_REGISTRATION_COOKIE}=${TOKEN}`;
    expect(
      await caller(ctx).finishRegistration({ response: registration })
    ).toEqual({ success: true });
    expect(mock.issue).toHaveBeenCalledWith(
      ADMIN.openId,
      expect.objectContaining({ mfaVersion: 1, mfaVerified: true })
    );
    expect(ctx.res.cookie).toHaveBeenCalledWith(
      COOKIE_NAME,
      "new-signed-portal-session",
      expect.objectContaining({ maxAge: 43_200_000 })
    );
  });
  it("uses the real SDK to reject a password reset after passkey verification but before session issuance", async () => {
    const actual =
      await vi.importActual<typeof import("./_core/sdk")>("./_core/sdk");
    mock.finishAuthentication.mockResolvedValue({
      userId: 47,
      openId: ADMIN.openId,
      version: 1,
    });
    mock.state.mockResolvedValue({
      enabled: false,
      version: 2,
      recoveryCodesRemaining: 0,
    });
    mock.issue.mockImplementation((...args) =>
      actual.sdk.createSessionToken(
        ...(args as Parameters<typeof actual.sdk.createSessionToken>)
      )
    );
    const ctx = context(null, `${PASSKEY_LOGIN_COOKIE}=${TOKEN}`);
    await expect(
      caller(ctx).finishAuthentication({ response: assertion })
    ).rejects.toBeDefined();
    expect(mock.state).toHaveBeenCalledWith(47);
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });
  it("returns no success or renewed cookie after the backend denies a late revoked management session", async () => {
    mock.finishRegistration.mockRejectedValue(
      new Error("Owning session revoked while verifying")
    );
    const ctx = await own();
    ctx.req.headers.cookie += `; ${PASSKEY_REGISTRATION_COOKIE}=${TOKEN}`;
    await expect(
      caller(ctx).finishRegistration({ response: registration })
    ).rejects.toBeDefined();
    expect(mock.issue).not.toHaveBeenCalled();
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });
});
