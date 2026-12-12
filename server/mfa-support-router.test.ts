import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import { COOKIE_NAME } from "../shared/const";
import type { TrpcContext } from "./_core/context";

const mock = vi.hoisted(() => ({
  byId: vi.fn(),
  byOpenId: vi.fn(),
  state: vi.fn(),
  persisted: vi.fn(),
  issue: vi.fn(),
  status: vi.fn(),
  reset: vi.fn(),
  begin: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock("./db", () => ({
  getUserById: mock.byId,
  getUserByOpenId: mock.byOpenId,
  getDb: () => {
    throw new Error("Live SQL forbidden in security router tests");
  },
}));
vi.mock("./agent-merge-identity", () => ({
  assertAgentNotMerged: vi.fn(async () => {}),
}));
vi.mock("./business-staff-access", () => ({
  assertBusinessStaffRouteAllowed: vi.fn(async () => {}),
  getBusinessStaffAuthority: vi.fn(async () => ({ managed: false })),
}));
vi.mock("./_core/env", () => ({
  ENV: {
    appId: "offline-mfa-support",
    cookieSecret: "offline-support-secret-not-production",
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
  beginMfaRecovery: mock.begin,
  confirmMfaRecovery: mock.confirm,
}));
vi.mock("./portal-session-service", async original => ({
  ...(await original<typeof import("./portal-session-service")>()),
  portalSessionService: { assertAuthenticated: mock.persisted },
}));
vi.mock("./mfa-support-service", () => ({
  mfaSupportService: { status: mock.status, reset: mock.reset },
}));
import { router } from "./_core/trpc";
import { mfaSupportRouter } from "./mfa-support-router";
import { mfaRouter } from "./mfa-router";
const testRouter = router({ mfaSupport: mfaSupportRouter, mfa: mfaRouter });
const ORIGIN = "https://portal.thejltgroup.co.uk";
const ADMIN = {
  id: 47,
  openId: "offline-support-admin",
  name: "Admin",
  email: "admin@example.test",
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  loginMethod: "password",
} as any;
const INPUT = {
  targetId: 123,
  expectedVersion: 3,
  requestId: "cdd2c458-7f98-471d-872b-6d12aee9cc5a",
  reason: "Identity verified by established contact",
  password: "PRIVATE-PASSWORD",
  code: "123456",
  identityConfirmed: true as const,
};
function context(
  user: any = null,
  cookie = "",
  origin: unknown = ORIGIN
): TrpcContext {
  return {
    user,
    req: {
      headers: { cookie, ...(origin === undefined ? {} : { origin }) },
      protocol: "https",
      hostname: "portal.thejltgroup.co.uk",
      ip: "192.0.2.11",
      socket: {},
    },
    res: { setHeader: vi.fn(), cookie: vi.fn(), clearCookie: vi.fn() },
  } as any;
}
async function own(claims: Record<string, unknown> = {}) {
  const jwt = await new SignJWT({
    openId: ADMIN.openId,
    appId: "offline-mfa-support",
    purpose: "portal_session",
    mfaVersion: 7,
    mfaVerified: true,
    mfaVerifiedAt: Math.floor(Date.now() / 1000),
    ...claims,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("jlt-portal-session")
    .setAudience("offline-mfa-support")
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode("offline-support-secret-not-production"));
  return context(ADMIN, `${COOKIE_NAME}=${jwt}`);
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("PORTAL_MFA_ENABLED", "true");
  vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "true");
  vi.stubEnv("PORTAL_MFA_ALLOWED_ORIGINS", ORIGIN);
  mock.byId.mockResolvedValue({ ...ADMIN });
  mock.byOpenId.mockResolvedValue({ ...ADMIN });
  mock.state.mockResolvedValue({
    enabled: true,
    version: 7,
    enabledAt: new Date(),
    recoveryCodesRemaining: 8,
  });
  mock.persisted.mockResolvedValue(undefined);
  mock.issue.mockResolvedValue("offline-renewed-session");
  mock.status.mockResolvedValue({
    target: {
      id: 123,
      name: "Trial",
      email: "trial@example.test",
      role: "agent",
    },
    enabled: true,
    version: 3,
    recoveryRequired: false,
    canReset: true,
    history: [],
  });
  mock.reset.mockResolvedValue({
    success: true,
    version: 4,
    recoveryRequired: true,
    notificationStatus: "accepted",
  });
  mock.begin.mockResolvedValue({
    enrolmentId: "e".repeat(43),
    secret: "PRIVATE-SEED",
    otpauthUri: "otpauth://totp/offline",
    expiresAt: new Date(Date.now() + 300000),
  });
  mock.confirm.mockResolvedValue({
    userId: 47,
    openId: ADMIN.openId,
    version: 8,
    recoveryCodes: ["PRIVATE-RECOVERY"],
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Live HTTP forbidden");
    })
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("actual MFA support router", () => {
  it("reads one selected account after own signed-session and persisted-session checks", async () => {
    const ctx = await own();
    const result = await testRouter
      .createCaller(ctx)
      .mfaSupport.status({ targetId: 123 });
    expect(result.version).toBe(3);
    expect(mock.status).toHaveBeenCalledWith(
      47,
      123,
      expect.objectContaining({ openId: ADMIN.openId, mfaVersion: 7 })
    );
    expect(mock.persisted).toHaveBeenCalledOnce();
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    expect(mock.issue).not.toHaveBeenCalled();
  });
  it("passes version-bound explicit reset and verified owning session to the atomic engine", async () => {
    await testRouter.createCaller(await own()).mfaSupport.reset(INPUT);
    expect(mock.reset).toHaveBeenCalledWith(
      47,
      INPUT,
      expect.objectContaining({ mfaVersion: 7 })
    );
    expect(mock.issue).not.toHaveBeenCalled();
  });
  it.each([
    undefined,
    "https://evil.example",
    "https://portal.thejltgroup.co.uk.evil.example",
  ])("rejects reset origin %s before the engine", async origin => {
    const ctx = await own();
    (ctx.req.headers as any).origin = origin;
    await expect(
      testRouter.createCaller(ctx).mfaSupport.reset(INPUT)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.reset).not.toHaveBeenCalled();
  });
  it.each([
    { role: "agent" },
    { isActive: false },
    { portalStatus: "onboarding" },
    { mustChangePassword: true },
    { email: "1t0pbsh3@mail.grokbot.com", role: "super_admin" },
  ])("denies freshly ineligible supporting identity %j", async fields => {
    mock.byId.mockResolvedValue({ ...ADMIN, ...fields });
    await expect(
      testRouter.createCaller(await own()).mfaSupport.status({ targetId: 123 })
    ).rejects.toBeDefined();
    expect(mock.status).not.toHaveBeenCalled();
  });
  it.each([
    { openId: "other-account" },
    { impersonatedBy: 99, impersonatorMfaVersion: 7 },
    { mfaVersion: 6 },
    { mfaVerified: false },
  ])("denies invalid owning-session proof %j", async claims => {
    await expect(
      testRouter.createCaller(await own(claims)).mfaSupport.reset(INPUT)
    ).rejects.toBeDefined();
    expect(mock.reset).not.toHaveBeenCalled();
  });
  it("denies anonymous and unsigned-cookie support requests", async () => {
    for (const ctx of [context(), context(ADMIN, `${COOKIE_NAME}=unsigned`)])
      await expect(
        testRouter.createCaller(ctx).mfaSupport.status({ targetId: 123 })
      ).rejects.toBeDefined();
    expect(mock.status).not.toHaveBeenCalled();
  });
  it("denies a revoked persisted session before changing target security", async () => {
    mock.persisted.mockRejectedValueOnce(new Error("Revoked session"));
    await expect(
      testRouter.createCaller(await own()).mfaSupport.reset(INPUT)
    ).rejects.toThrow();
    expect(mock.reset).not.toHaveBeenCalled();
  });
  it.each([
    { identityConfirmed: false },
    { requestId: "bad" },
    { reason: "short" },
    { expectedVersion: -1 },
    { targetId: -1 },
    { userId: 9 },
  ])("rejects malformed reset %j without reaching engine", async patch => {
    const ctx = await own();
    await expect(
      testRouter
        .createCaller(ctx)
        .mfaSupport.reset({ ...INPUT, ...patch } as any)
    ).rejects.toBeDefined();
    expect(mock.reset).not.toHaveBeenCalled();
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
  });
});

describe("restricted recovery through actual MFA router", () => {
  const recoveryContext = () =>
    context(null, "jlt_mfa_login=" + "b".repeat(43));
  it("begins only from the HttpOnly primary-login challenge, not a target user ID or Portal session", async () => {
    const ctx = recoveryContext();
    const result = await testRouter.createCaller(ctx).mfa.beginRecovery();
    expect(result.secret).toBe("PRIVATE-SEED");
    expect(mock.begin).toHaveBeenCalledWith("b".repeat(43));
    expect(mock.issue).not.toHaveBeenCalled();
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });
  it.each(["beginRecovery", "confirmRecovery"] as const)(
    "requires login cookie for %s even for an authenticated administrator",
    async method => {
      const caller = testRouter.createCaller(await own()).mfa;
      await expect(
        method === "beginRecovery"
          ? caller.beginRecovery()
          : caller.confirmRecovery({
              enrolmentId: "e".repeat(43),
              code: "123456",
            })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(mock.begin).not.toHaveBeenCalled();
      expect(mock.confirm).not.toHaveBeenCalled();
      expect(mock.issue).not.toHaveBeenCalled();
    }
  );
  it.each(["beginRecovery", "confirmRecovery"] as const)(
    "requires exact trusted origin for %s",
    async method => {
      const ctx = recoveryContext();
      ctx.req.headers.origin = "https://evil.example";
      const caller = testRouter.createCaller(ctx).mfa;
      await expect(
        method === "beginRecovery"
          ? caller.beginRecovery()
          : caller.confirmRecovery({
              enrolmentId: "e".repeat(43),
              code: "123456",
            })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mock.begin).not.toHaveBeenCalled();
      expect(mock.confirm).not.toHaveBeenCalled();
    }
  );
  it("issues normal verified session only after engine confirmation and fresh account validation", async () => {
    const ctx = recoveryContext();
    const result = await testRouter
      .createCaller(ctx)
      .mfa.confirmRecovery({ enrolmentId: "e".repeat(43), code: "123456" });
    expect(result).toEqual({
      success: true,
      recoveryCodes: ["PRIVATE-RECOVERY"],
    });
    expect(mock.issue).toHaveBeenCalledWith(
      ADMIN.openId,
      expect.objectContaining({ mfaVersion: 8, mfaVerified: true })
    );
    expect(ctx.res.cookie).toHaveBeenCalledWith(
      COOKIE_NAME,
      "offline-renewed-session",
      expect.anything()
    );
  });
  it("never issues session or returns codes when confirmation fails", async () => {
    mock.confirm.mockRejectedValueOnce(new Error("PRIVATE-CRYPTO-DETAIL"));
    const ctx = recoveryContext();
    await expect(
      testRouter
        .createCaller(ctx)
        .mfa.confirmRecovery({ enrolmentId: "e".repeat(43), code: "123456" })
    ).rejects.toThrow();
    expect(mock.issue).not.toHaveBeenCalled();
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });
  it("rejects a late changed account identity after confirmation", async () => {
    mock.byId.mockResolvedValueOnce({ ...ADMIN, openId: "changed" });
    await expect(
      testRouter
        .createCaller(recoveryContext())
        .mfa.confirmRecovery({ enrolmentId: "e".repeat(43), code: "123456" })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mock.issue).not.toHaveBeenCalled();
  });
  it("rejects extra recovery input fields before consuming any challenge", async () => {
    const ctx = recoveryContext();
    await expect(
      testRouter
        .createCaller(ctx)
        .mfa.confirmRecovery({
          enrolmentId: "e".repeat(43),
          code: "123456",
          targetId: 123,
        } as any)
    ).rejects.toBeDefined();
    expect(mock.confirm).not.toHaveBeenCalled();
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
  });
  it("rejects a client-supplied recovery target before beginning setup", async () => {
    const ctx = recoveryContext();
    await expect(
      testRouter.createCaller(ctx).mfa.beginRecovery({ targetId: 123 } as any)
    ).rejects.toBeDefined();
    expect(mock.begin).not.toHaveBeenCalled();
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
  });
  it.each([
    { enrolmentId: "bad", code: "123456" },
    { enrolmentId: "e".repeat(43), code: "not-a-six-digit-code" },
  ])("rejects malformed recovery proof %j", async input => {
    await expect(
      testRouter.createCaller(recoveryContext()).mfa.confirmRecovery(input)
    ).rejects.toBeDefined();
    expect(mock.confirm).not.toHaveBeenCalled();
    expect(mock.issue).not.toHaveBeenCalled();
  });
});
