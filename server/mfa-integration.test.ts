import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { decodeJwt } from "jose";
import { TRPCError } from "@trpc/server";
import { COOKIE_NAME, ONE_YEAR_MS } from "../shared/const";
import type { TrpcContext } from "./_core/context";

const mocks = vi.hoisted(() => ({
  loginUser: vi.fn(),
  byId: vi.fn(),
  byOpenId: vi.fn(),
  upsert: vi.fn(),
  merged: vi.fn(),
  state: vi.fn(),
  password: vi.fn(),
  begin: vi.fn(),
  confirm: vi.fn(),
  regenerate: vi.fn(),
  disable: vi.fn(),
  createChallenge: vi.fn(),
  readChallenge: vi.fn(),
  verifyChallenge: vi.fn(),
  cancelChallenge: vi.fn(),
}));
vi.mock("./_core/env", () => ({
  ENV: {
    appId: "offline-mfa-integration-app",
    cookieSecret: "offline-integration-only-secret-123456789012345",
    oAuthServerUrl: "https://auth.invalid",
    isProduction: true,
  },
}));
vi.mock("./db", async importOriginal => ({
  ...(await importOriginal<any>()),
  getDb: vi.fn(() => {
    throw new Error(
      "Unexpected real storage access in offline MFA router test"
    );
  }),
  getUserForLoginByEmail: mocks.loginUser,
  getUserById: mocks.byId,
  getUserByOpenId: mocks.byOpenId,
  upsertUser: mocks.upsert,
}));
vi.mock("./agent-merge-identity", async importOriginal => ({
  ...(await importOriginal<any>()),
  assertAgentNotMerged: mocks.merged,
}));
vi.mock("./mfa-service", async importOriginal => ({
  ...(await importOriginal<any>()),
  readMfaState: mocks.state,
  verifyMfaPassword: mocks.password,
  beginMfaEnrolment: mocks.begin,
  confirmMfaEnrolment: mocks.confirm,
  regenerateMfaRecoveryCodes: mocks.regenerate,
  disableMfa: mocks.disable,
  createMfaLoginChallenge: mocks.createChallenge,
  readMfaLoginChallenge: mocks.readChallenge,
  verifyMfaLoginChallenge: mocks.verifyChallenge,
  cancelMfaLoginChallenge: mocks.cancelChallenge,
}));
import { appRouter } from "./routers";
import { sdk } from "./_core/sdk";
import { MFA_LOGIN_COOKIE, MFA_SESSION_MS } from "./mfa-login";

const PASSWORD = "Offline-own-password-47";
const user = {
  id: 47,
  openId: "agent_offline_pilot",
  email: "pilot@example.test",
  name: "Offline pilot",
  role: "admin",
  tempPassword: bcrypt.hashSync(PASSWORD, 4),
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  loginMethod: "password",
  createdAt: new Date(),
  updatedAt: new Date(),
} as any;
const activeState = (enabled = false, version = 0) => ({
  enabled,
  version,
  enabledAt: enabled ? new Date() : null,
  recoveryCodesRemaining: enabled ? 8 : 0,
});
const passwordProof = (version = 0) => ({
  userId: user.id,
  passwordHash: user.tempPassword,
  version,
});
const CHALLENGE = "c".repeat(43);
const ORIGIN = "https://portal.thejltgroup.co.uk";
function context(
  identity: any = null,
  cookie = "",
  origin: string | undefined = ORIGIN
): TrpcContext {
  return {
    user: identity,
    req: {
      headers: { cookie, ...(origin === undefined ? {} : { origin }) },
      protocol: "https",
      hostname: "portal.thejltgroup.co.uk",
    },
    res: { cookie: vi.fn(), clearCookie: vi.fn(), setHeader: vi.fn() },
  } as unknown as TrpcContext;
}
function portalCookie(ctx: TrpcContext) {
  return vi
    .mocked(ctx.res.cookie)
    .mock.calls.find(call => call[0] === COOKIE_NAME);
}
async function ownContext(
  identity = user,
  options: { impersonatedBy?: number; impersonatorMfaVersion?: number } = {}
) {
  const token = await sdk.signSession({
    openId: identity.openId,
    appId: "offline-mfa-integration-app",
    name: identity.name,
    mfaVersion: 0,
    mfaVerified: false,
    ...options,
  });
  return context(identity, `${COOKIE_NAME}=${token}`);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("PORTAL_MFA_ENABLED", "true");
  vi.stubEnv("PORTAL_MFA_ENCRYPTION_KEY", "12".repeat(32));
  vi.stubEnv("PORTAL_MFA_ENROLMENT_USER_IDS", "47");
  vi.stubEnv("PORTAL_MFA_ALLOWED_ORIGINS", ORIGIN);
  mocks.loginUser.mockResolvedValue(user);
  mocks.byId.mockResolvedValue(user);
  mocks.byOpenId.mockResolvedValue(user);
  mocks.upsert.mockResolvedValue(undefined);
  mocks.merged.mockResolvedValue(undefined);
  mocks.state.mockResolvedValue(activeState());
  mocks.password.mockResolvedValue(passwordProof());
  mocks.begin.mockResolvedValue({
    enrolmentId: "e".repeat(43),
    secret: "OFFLINESETUPSEED",
    otpauthUri: "otpauth://totp/Offline",
    expiresAt: new Date(Date.now() + 600_000),
  });
  mocks.createChallenge.mockResolvedValue({
    token: CHALLENGE,
    expiresAt: new Date(Date.now() + 300_000),
  });
  mocks.readChallenge.mockResolvedValue({
    pending: true,
    expiresAt: new Date(Date.now() + 300_000),
  });
  mocks.verifyChallenge.mockResolvedValue({
    userId: user.id,
    openId: user.openId,
    version: 1,
  });
  mocks.cancelChallenge.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe("actual password route before and after pilot enrolment", () => {
  it("correct password plus enrolled factor issues only an opaque challenge, no identity or Portal cookie", async () => {
    mocks.state.mockResolvedValue(activeState(true, 1));
    const ctx = context();
    expect(
      await appRouter
        .createCaller(ctx)
        .auth.loginWithPassword({ email: user.email, password: PASSWORD })
    ).toEqual({ success: false, mfaRequired: true });
    expect(mocks.createChallenge).toHaveBeenCalledWith(user.id, user.openId, {
      version: 1,
      passwordHash: user.tempPassword,
    });
    expect(portalCookie(ctx)).toBeUndefined();
    expect(ctx.res.clearCookie).toHaveBeenCalledWith(
      COOKIE_NAME,
      expect.any(Object)
    );
    expect(ctx.res.cookie).toHaveBeenCalledWith(
      MFA_LOGIN_COOKIE,
      CHALLENGE,
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
        maxAge: expect.any(Number),
      })
    );
  });
  it("wrong password cannot trigger an MFA lookup or challenge", async () => {
    mocks.state.mockResolvedValue(activeState(true, 1));
    const ctx = context();
    await expect(
      appRouter
        .createCaller(ctx)
        .auth.loginWithPassword({
          email: user.email,
          password: "wrong-password",
        })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mocks.state).not.toHaveBeenCalled();
    expect(mocks.createChallenge).not.toHaveBeenCalled();
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });
  it("passes the freshly authenticated password hash into the MFA challenge proof", async () => {
    const freshHash = bcrypt.hashSync("Fresh-primary-password-48", 4);
    mocks.loginUser.mockResolvedValue({ ...user, tempPassword: freshHash });
    mocks.state.mockResolvedValue(activeState(true, 4));
    const ctx = context();
    await appRouter
      .createCaller(ctx)
      .auth.loginWithPassword({
        email: user.email,
        password: "Fresh-primary-password-48",
      });
    expect(mocks.createChallenge).toHaveBeenCalledWith(user.id, user.openId, {
      version: 4,
      passwordHash: freshHash,
    });
  });
  it("unchanged unenrolled login returns sanitized identity and a verifiable long-lived Portal cookie", async () => {
    const ctx = context();
    const result = await appRouter
      .createCaller(ctx)
      .auth.loginWithPassword({ email: user.email, password: PASSWORD });
    expect(result).toMatchObject({
      success: true,
      mustChangePassword: false,
      user: { id: user.id, openId: user.openId },
    });
    expect(result.user).not.toHaveProperty("tempPassword");
    expect(result).not.toHaveProperty("mfaRequired");
    const cookie = portalCookie(ctx)!;
    expect(cookie[2]).toMatchObject({ httpOnly: true, secure: true });
    expect(cookie[2]).not.toHaveProperty("maxAge");
    const claims = decodeJwt(cookie[1]);
    expect(Number(claims.exp) - Number(claims.iat)).toBe(ONE_YEAR_MS / 1000);
    expect(await sdk.verifySession(cookie[1])).toMatchObject({
      openId: user.openId,
      purpose: "portal_session",
      mfaVersion: 0,
      mfaVerified: false,
    });
    expect(mocks.createChallenge).not.toHaveBeenCalled();
  });
  it("replaces and cancels an existing challenge rather than granting a session", async () => {
    mocks.state.mockResolvedValue(activeState(true, 1));
    const ctx = context(null, `${MFA_LOGIN_COOKIE}=old-opaque-challenge`);
    await appRouter
      .createCaller(ctx)
      .auth.loginWithPassword({ email: user.email, password: PASSWORD });
    expect(mocks.cancelChallenge).toHaveBeenCalledWith("old-opaque-challenge");
    expect(portalCookie(ctx)).toBeUndefined();
  });
  it("fails closed on unavailable MFA state after a correct password", async () => {
    mocks.state.mockRejectedValue(
      new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "MFA unavailable",
      })
    );
    const ctx = context();
    await expect(
      appRouter
        .createCaller(ctx)
        .auth.loginWithPassword({ email: user.email, password: PASSWORD })
    ).rejects.toThrow();
    expect(ctx.res.cookie).not.toHaveBeenCalled();
    expect(mocks.createChallenge).not.toHaveBeenCalled();
  });
});

describe("public MFA challenge route authenticates only cookie plus code", () => {
  it("ignores caller-supplied user/token fields when there is no challenge cookie", async () => {
    const ctx = context();
    (ctx.req as any).query = { token: CHALLENGE, userId: user.id };
    (ctx.req.headers as any).authorization = `Bearer ${CHALLENGE}`;
    await expect(
      appRouter
        .createCaller(ctx)
        .mfa.verifyLogin({
          code: "123456",
          token: CHALLENGE,
          userId: user.id,
        } as any)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mocks.verifyChallenge).not.toHaveBeenCalled();
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });
  it("reads pending state from the opaque cookie without returning identity", async () => {
    const empty = context();
    expect(await appRouter.createCaller(empty).mfa.loginChallenge()).toEqual({
      pending: false,
      expiresAt: null,
    });
    expect(mocks.readChallenge).not.toHaveBeenCalled();
    const ctx = context(null, `${MFA_LOGIN_COOKIE}=${CHALLENGE}`);
    expect(await appRouter.createCaller(ctx).mfa.loginChallenge()).toEqual({
      pending: true,
      expiresAt: expect.any(Date),
    });
    expect(mocks.readChallenge).toHaveBeenCalledWith(CHALLENGE);
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
  });
  it("after service consumption rechecks fresh account and issues a versioned fully verified SDK cookie", async () => {
    mocks.state.mockResolvedValue(activeState(true, 1));
    mocks.byId.mockResolvedValue({ ...user, name: "Fresh database name" });
    let consumed = false;
    mocks.verifyChallenge.mockImplementation(async (token, code) => {
      expect(token).toBe(CHALLENGE);
      expect(code).toBe("123456");
      if (consumed)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Consumed challenge",
        });
      consumed = true;
      return { userId: user.id, openId: user.openId, version: 1 };
    });
    const ctx = context(null, `${MFA_LOGIN_COOKIE}=${CHALLENGE}`);
    const result = await appRouter
      .createCaller(ctx)
      .mfa.verifyLogin({
        code: "123456",
        token: "attacker-token",
        userId: 999,
      } as any);
    expect(result).toMatchObject({
      success: true,
      user: { id: user.id, name: "Fresh database name" },
    });
    expect(result.user).not.toHaveProperty("tempPassword");
    expect(mocks.byId).toHaveBeenCalledWith(user.id);
    expect(mocks.merged).toHaveBeenCalledWith(user.id);
    expect(mocks.verifyChallenge.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.byId.mock.invocationCallOrder[0]
    );
    const cookie = portalCookie(ctx)!;
    expect(cookie[2]).toMatchObject({ maxAge: MFA_SESSION_MS, httpOnly: true });
    expect(decodeJwt(cookie[1])).toMatchObject({
      purpose: "portal_session",
      iss: "jlt-portal-session",
      aud: "offline-mfa-integration-app",
      mfaVersion: 1,
      mfaVerified: true,
      mfaVerifiedAt: expect.any(Number),
    });
    expect(await sdk.verifySession(cookie[1])).toMatchObject({
      openId: user.openId,
      mfaVersion: 1,
      mfaVerified: true,
    });
    expect(ctx.res.clearCookie).toHaveBeenCalledWith(
      MFA_LOGIN_COOKIE,
      expect.any(Object)
    );
    const replay = context(null, `${MFA_LOGIN_COOKIE}=${CHALLENGE}`);
    await expect(
      appRouter.createCaller(replay).mfa.verifyLogin({ code: "123456" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(replay.res.cookie).not.toHaveBeenCalled();
  });
  it("passes a recovery code only to the challenge verifier and issues the newly rotated version", async () => {
    mocks.verifyChallenge.mockResolvedValue({
      userId: user.id,
      openId: user.openId,
      version: 3,
    });
    mocks.state.mockResolvedValue(activeState(true, 3));
    const ctx = context(null, `${MFA_LOGIN_COOKIE}=${CHALLENGE}`);
    await appRouter
      .createCaller(ctx)
      .mfa.verifyLogin({ code: "ABCDE-FGHIJ-KLMNO-PQRST-UVWXY" });
    expect(mocks.verifyChallenge).toHaveBeenCalledWith(
      CHALLENGE,
      "ABCDE-FGHIJ-KLMNO-PQRST-UVWXY"
    );
    expect(await sdk.verifySession(portalCookie(ctx)![1])).toMatchObject({
      mfaVersion: 3,
      mfaVerified: true,
    });
  });
  it("verification failure cannot issue a full session", async () => {
    mocks.verifyChallenge.mockRejectedValue(
      new TRPCError({
        code: "BAD_REQUEST",
        message: "Invalid or expired challenge",
      })
    );
    const ctx = context(null, `${MFA_LOGIN_COOKIE}=${CHALLENGE}`);
    await expect(
      appRouter.createCaller(ctx).mfa.verifyLogin({ code: "000000" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.byId).not.toHaveBeenCalled();
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });
  it.each([
    ["deactivated", { isActive: false }],
    ["suspended", { portalStatus: "suspended" }],
    ["changed identity", { openId: "agent_different" }],
    ["read-only bot", { email: "1t0pbsh3@mail.grokbot.com" }],
  ])(
    "rejects consumed proof when the fresh account is %s",
    async (_label, change) => {
      mocks.byId.mockResolvedValue({ ...user, ...change });
      mocks.state.mockResolvedValue(activeState(true, 1));
      const ctx = context(null, `${MFA_LOGIN_COOKIE}=${CHALLENGE}`);
      await expect(
        appRouter.createCaller(ctx).mfa.verifyLogin({ code: "123456" })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(ctx.res.cookie).not.toHaveBeenCalled();
    }
  );
  it("rejects a challenge consumed just before factor version changed", async () => {
    mocks.state.mockResolvedValue(activeState(true, 2));
    const ctx = context(null, `${MFA_LOGIN_COOKIE}=${CHALLENGE}`);
    await expect(
      appRouter.createCaller(ctx).mfa.verifyLogin({ code: "123456" })
    ).rejects.toThrow();
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });
  it("cancel consumes only the cookie challenge and clears it without issuing Portal credentials", async () => {
    const ctx = context(null, `${MFA_LOGIN_COOKIE}=${CHALLENGE}`);
    expect(await appRouter.createCaller(ctx).mfa.cancelLogin()).toEqual({
      success: true,
    });
    expect(mocks.cancelChallenge).toHaveBeenCalledWith(CHALLENGE);
    expect(ctx.res.clearCookie).toHaveBeenCalledWith(
      MFA_LOGIN_COOKIE,
      expect.any(Object)
    );
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });
});

describe("own security management gates on the actual router", () => {
  it("pilot enrolment freshly checks the own user's password before generating setup secrets", async () => {
    const ctx = await ownContext();
    expect(
      await appRouter
        .createCaller(ctx)
        .mfa.beginEnrolment({ password: PASSWORD })
    ).toMatchObject({
      enrolmentId: expect.any(String),
      secret: "OFFLINESETUPSEED",
    });
    expect(mocks.password).toHaveBeenCalledWith(user.id, PASSWORD);
    expect(mocks.begin).toHaveBeenCalledWith(user.id, user.email, passwordProof());
    expect(mocks.password.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.begin.mock.invocationCallOrder[0]
    );
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });
  it("a failed fresh password check cannot start enrolment", async () => {
    mocks.password.mockRejectedValue(
      new TRPCError({ code: "BAD_REQUEST", message: "Fresh password invalid" })
    );
    const ctx = await ownContext();
    await expect(
      appRouter.createCaller(ctx).mfa.beginEnrolment({ password: "wrong" })
    ).rejects.toThrow();
    expect(mocks.begin).not.toHaveBeenCalled();
  });
  it.each([
    ["non-pilot", { id: 48 }],
    ["must change password", { mustChangePassword: true }],
    ["inactive", { isActive: false }],
  ])(
    "cannot begin or confirm enrolment when fresh account is %s",
    async (_label, change) => {
      mocks.byId.mockResolvedValue({ ...user, ...change });
      const ctx = await ownContext();
      const caller = appRouter.createCaller(ctx);
      await expect(
        caller.mfa.beginEnrolment({ password: PASSWORD })
      ).rejects.toThrow();
      await expect(
        caller.mfa.confirmEnrolment({
          enrolmentId: "e".repeat(43),
          code: "123456",
        })
      ).rejects.toThrow();
      expect(mocks.password).not.toHaveBeenCalled();
      expect(mocks.begin).not.toHaveBeenCalled();
      expect(mocks.confirm).not.toHaveBeenCalled();
    }
  );
  it("missing pilot configuration makes enrolment unavailable", async () => {
    vi.stubEnv("PORTAL_MFA_ENROLMENT_USER_IDS", "");
    await expect(
      appRouter
        .createCaller(await ownContext())
        .mfa.beginEnrolment({ password: PASSWORD })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.begin).not.toHaveBeenCalled();
  });
  it("confirm activation issues fresh proof at the service's rotated version", async () => {
    mocks.confirm.mockImplementation(async () => {
      mocks.state.mockResolvedValue(activeState(true, 1));
      return { version: 1, recoveryCodes: ["offline-recovery"] };
    });
    const ctx = await ownContext();
    expect(
      await appRouter
        .createCaller(ctx)
        .mfa.confirmEnrolment({ enrolmentId: "e".repeat(43), code: "123456" })
    ).toEqual({ success: true, recoveryCodes: ["offline-recovery"] });
    expect(mocks.confirm).toHaveBeenCalledWith(
      user.id,
      "e".repeat(43),
      "123456"
    );
    expect(await sdk.verifySession(portalCookie(ctx)![1])).toMatchObject({
      mfaVersion: 1,
      mfaVerified: true,
    });
  });
  it.each(["regenerateRecoveryCodes", "disable"] as const)(
    "%s checks own fresh password before the existing-factor operation",
    async action => {
      const operation = action === "disable" ? mocks.disable : mocks.regenerate;
      operation.mockImplementation(async () => {
        mocks.state.mockResolvedValue(activeState(action !== "disable", 2));
        return { version: 2, recoveryCodes: ["replacement-only"] };
      });
      const ctx = await ownContext();
      const result = await appRouter
        .createCaller(ctx)
        .mfa[action]({ password: PASSWORD, code: "123456" });
      expect(result).toMatchObject({ success: true });
      expect(mocks.password).toHaveBeenCalledWith(user.id, PASSWORD);
      expect(operation).toHaveBeenCalledWith(user.id, "123456", passwordProof());
      expect(mocks.password.mock.invocationCallOrder[0]).toBeLessThan(
        operation.mock.invocationCallOrder[0]
      );
      expect(await sdk.verifySession(portalCookie(ctx)![1])).toMatchObject({
        mfaVersion: 2,
        mfaVerified: action !== "disable",
      });
    }
  );
  it.each(["regenerateRecoveryCodes", "disable"] as const)(
    "wrong own password cannot invoke %s",
    async action => {
      mocks.password.mockRejectedValue(
        new TRPCError({ code: "BAD_REQUEST", message: "Invalid password" })
      );
      const ctx = await ownContext();
      await expect(
        appRouter
          .createCaller(ctx)
          .mfa[action]({ password: "wrong", code: "123456" })
      ).rejects.toThrow();
      expect(mocks.regenerate).not.toHaveBeenCalled();
      expect(mocks.disable).not.toHaveBeenCalled();
      expect(ctx.res.cookie).not.toHaveBeenCalled();
    }
  );
  it.each([
    "beginEnrolment",
    "confirmEnrolment",
    "regenerateRecoveryCodes",
    "disable",
  ] as const)("read-only bot cannot call %s", async action => {
    const bot = { ...user, email: "1t0pbsh3@mail.grokbot.com" };
    mocks.byId.mockResolvedValue(bot);
    const ctx = await ownContext(bot);
    await expect(
      (appRouter.createCaller(ctx).mfa[action] as any)({
        password: PASSWORD,
        code: "123456",
        enrolmentId: "e".repeat(43),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.password).not.toHaveBeenCalled();
    expect(mocks.begin).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.regenerate).not.toHaveBeenCalled();
    expect(mocks.disable).not.toHaveBeenCalled();
  });
  it.each([
    "beginEnrolment",
    "confirmEnrolment",
    "regenerateRecoveryCodes",
    "disable",
  ] as const)("impersonation cannot manage %s", async action => {
    const ctx = await ownContext(user, {
      impersonatedBy: 99,
      impersonatorMfaVersion: 0,
    });
    await expect(
      (appRouter.createCaller(ctx).mfa[action] as any)({
        password: PASSWORD,
        code: "123456",
        enrolmentId: "e".repeat(43),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.password).not.toHaveBeenCalled();
    expect(mocks.begin).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.regenerate).not.toHaveBeenCalled();
    expect(mocks.disable).not.toHaveBeenCalled();
  });
  it("a valid cookie for a different user cannot manage ctx.user credentials", async () => {
    const ctx = await ownContext({ ...user, openId: "agent_somebody_else" });
    ctx.user = user;
    await expect(
      appRouter.createCaller(ctx).mfa.beginEnrolment({ password: PASSWORD })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.password).not.toHaveBeenCalled();
  });
  it("a stale password-only ctx session cannot manage an account enrolled since it was issued", async () => {
    const ctx = await ownContext();
    mocks.state.mockResolvedValue(activeState(true, 1));
    const caller = appRouter.createCaller(ctx);
    await expect(
      caller.mfa.beginEnrolment({ password: PASSWORD })
    ).rejects.toThrow();
    await expect(
      caller.mfa.regenerateRecoveryCodes({ password: PASSWORD, code: "123456" })
    ).rejects.toThrow();
    await expect(
      caller.mfa.disable({ password: PASSWORD, code: "123456" })
    ).rejects.toThrow();
    expect(mocks.password).not.toHaveBeenCalled();
    expect(mocks.begin).not.toHaveBeenCalled();
    expect(mocks.regenerate).not.toHaveBeenCalled();
    expect(mocks.disable).not.toHaveBeenCalled();
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });
  it("status exposes no credentials and marks impersonated sessions ineligible", async () => {
    const ctx = await ownContext(user, {
      impersonatedBy: 99,
      impersonatorMfaVersion: 0,
    });
    const result = await appRouter.createCaller(ctx).mfa.status();
    expect(result).toEqual({
      configured: true,
      enabled: false,
      canEnrol: false,
      adminEnrolmentAvailable: false,
      adminEnrolmentReminder: false,
      mandatory: false,
      recoveryCodesRemaining: 0,
      enabledAt: null,
    });
  });
});

describe("origin CSRF gate precedes MFA state changes", () => {
  it.each([
    undefined,
    "https://evil.example",
    "null",
    "https://portal.thejltgroup.co.uk.evil.example",
    "http://localhost:3000",
  ])(
    "denies public verification and cancellation from origin %s even with a valid cookie",
    async origin => {
      const ctx = context(null, `${MFA_LOGIN_COOKIE}=${CHALLENGE}`, origin);
      if (origin === undefined) delete ctx.req.headers.origin;
      (ctx.req.headers as any).host = "evil.example";
      await expect(
        appRouter.createCaller(ctx).mfa.verifyLogin({ code: "123456" })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        appRouter.createCaller(ctx).mfa.cancelLogin()
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mocks.verifyChallenge).not.toHaveBeenCalled();
      expect(mocks.cancelChallenge).not.toHaveBeenCalled();
      expect(ctx.res.cookie).not.toHaveBeenCalled();
    }
  );
  it("denies security mutations and enrolled password login from a foreign origin", async () => {
    const ctx = await ownContext();
    ctx.req.headers.origin = "https://evil.example";
    const caller = appRouter.createCaller(ctx);
    await expect(
      caller.mfa.beginEnrolment({ password: PASSWORD })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.mfa.regenerateRecoveryCodes({ password: PASSWORD, code: "123456" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.mfa.disable({ password: PASSWORD, code: "123456" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    mocks.state.mockResolvedValue(activeState(true, 1));
    await expect(
      caller.auth.loginWithPassword({ email: user.email, password: PASSWORD })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.password).not.toHaveBeenCalled();
    expect(mocks.createChallenge).not.toHaveBeenCalled();
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });
});
