import { SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_NAME } from "../shared/const";
import type { TrpcContext } from "./_core/context";
const mock = vi.hoisted(() => ({
  user: vi.fn(),
  merged: vi.fn(),
  state: vi.fn(),
  persisted: vi.fn(),
  progress: vi.fn(),
}));
vi.mock("./db", () => ({
  getUserById: mock.user,
  getDb: () => {
    throw new Error("Live SQL forbidden");
  },
}));
vi.mock("./agent-merge-identity", () => ({
  assertAgentNotMerged: mock.merged,
}));
vi.mock("./business-staff-access", () => ({
  assertBusinessStaffRouteAllowed: vi.fn(async () => {}),
  getBusinessStaffAuthority: vi.fn(async () => ({ managed: false })),
}));
vi.mock("./_core/env", () => ({
  ENV: {
    appId: "rollout-router",
    cookieSecret: "synthetic-rollout-router-secret",
    oAuthServerUrl: "https://example.invalid",
  },
}));
vi.mock("./_core/sdk", async original => {
  const actual = await original<typeof import("./_core/sdk")>();
  return { sdk: { verifySession: actual.sdk.verifySession.bind(actual.sdk) } };
});
vi.mock("./mfa-service", async original => ({
  ...(await original<typeof import("./mfa-service")>()),
  readMfaState: mock.state,
}));
vi.mock("./portal-session-service", async original => ({
  ...(await original<typeof import("./portal-session-service")>()),
  portalSessionService: { assertAuthenticated: mock.persisted },
}));
vi.mock("./agent-security-rollout-progress", async original => ({
  ...(await original<typeof import("./agent-security-rollout-progress")>()),
  agentSecurityRolloutProgress: { status: mock.progress },
}));
import { router } from "./_core/trpc";
import { mfaSupportRouter } from "./mfa-support-router";
const testRouter = router({ mfaSupport: mfaSupportRouter });
const ADMIN = {
  id: 47,
  openId: "rollout-staff",
  name: "Staff",
  email: "staff@example.test",
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  loginMethod: "password",
} as any;
async function own(claims: Record<string, unknown> = {}, user: any = ADMIN) {
  const jwt = await new SignJWT({
    openId: ADMIN.openId,
    appId: "rollout-router",
    purpose: "portal_session",
    mfaVersion: 7,
    mfaVerified: true,
    mfaVerifiedAt: Math.floor(Date.now() / 1000),
    sessionId: "s".repeat(43),
    ...claims,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("jlt-portal-session")
    .setAudience("rollout-router")
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode("synthetic-rollout-router-secret"));
  return {
    user,
    req: { headers: { cookie: `${COOKIE_NAME}=${jwt}` } },
    res: { setHeader: vi.fn(), cookie: vi.fn(), clearCookie: vi.fn() },
  } as unknown as TrpcContext;
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PORTAL_MFA_ENABLED", "true");
  mock.user.mockResolvedValue({ ...ADMIN });
  mock.merged.mockResolvedValue(undefined);
  mock.state.mockResolvedValue({
    enabled: true,
    version: 7,
    recoveryRequired: false,
  });
  mock.persisted.mockResolvedValue(undefined);
  mock.progress.mockResolvedValue({ agents: [], nextCursor: null });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
describe("actual mfaSupport.rolloutStatus router", () => {
  it("applies own signed session checks, no-store and default bounded input", async () => {
    const ctx = await own();
    expect(
      await testRouter.createCaller(ctx).mfaSupport.rolloutStatus({})
    ).toEqual({ agents: [], nextCursor: null });
    expect(mock.progress).toHaveBeenCalledWith(
      47,
      { limit: 25 },
      expect.objectContaining({
        openId: ADMIN.openId,
        sessionId: "s".repeat(43),
        mfaVersion: 7,
      })
    );
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Pragma", "no-cache");
    expect(mock.persisted).toHaveBeenCalledTimes(1);
  });
  it("passes valid max50 cursor and freshly verified super admin", async () => {
    mock.user.mockResolvedValue({ ...ADMIN, role: "super_admin" });
    await testRouter
      .createCaller(await own())
      .mfaSupport.rolloutStatus({ afterId: 20, limit: 50 });
    expect(mock.progress).toHaveBeenCalledWith(
      47,
      { afterId: 20, limit: 50 },
      expect.anything()
    );
  });
  it.each([
    { afterId: 0 },
    { afterId: 1.2 },
    { afterId: Number.MAX_SAFE_INTEGER + 1 },
    { limit: 0 },
    { limit: 51 },
    { all: true },
  ])(
    "rejects invalid input %j before private reads and marks no-store",
    async input => {
      const ctx = await own();
      await expect(
        testRouter.createCaller(ctx).mfaSupport.rolloutStatus(input as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mock.progress).not.toHaveBeenCalled();
      expect(ctx.res.setHeader).toHaveBeenCalledWith(
        "Cache-Control",
        "no-store"
      );
    }
  );
  it.each([
    { isActive: false },
    { portalStatus: "onboarding" },
    { portalStatus: "suspended" },
    { mustChangePassword: true },
    { role: "agent" },
    { email: "1t0pbsh3@mail.grokbot.com" },
  ])("denies fresh actor %j", async patch => {
    mock.user.mockResolvedValue({ ...ADMIN, ...patch });
    await expect(
      testRouter.createCaller(await own()).mfaSupport.rolloutStatus({})
    ).rejects.toBeDefined();
    expect(mock.progress).not.toHaveBeenCalled();
  });
  it("denies a merged actor", async () => {
    mock.merged.mockRejectedValue(new Error("merged"));
    await expect(
      testRouter.createCaller(await own()).mfaSupport.rolloutStatus({})
    ).rejects.toBeDefined();
    expect(mock.progress).not.toHaveBeenCalled();
  });
  it.each([
    { openId: "another-staff" },
    { impersonatedBy: 99, impersonatorMfaVersion: 7 },
    { mfaVersion: 6 },
    { mfaVerified: false },
    { purpose: "oauth_access" },
  ])("denies mismatched/impersonated/unproved cookie %j", async claims => {
    await expect(
      testRouter.createCaller(await own(claims)).mfaSupport.rolloutStatus({})
    ).rejects.toBeDefined();
    expect(mock.progress).not.toHaveBeenCalled();
  });
  it("denies recovery actor", async () => {
    mock.state.mockResolvedValue({
      enabled: true,
      version: 7,
      recoveryRequired: true,
    });
    await expect(
      testRouter.createCaller(await own()).mfaSupport.rolloutStatus({})
    ).rejects.toBeDefined();
    expect(mock.progress).not.toHaveBeenCalled();
  });
  it("denies locked/revoked owning session", async () => {
    mock.persisted.mockRejectedValue(new Error("locked"));
    await expect(
      testRouter.createCaller(await own()).mfaSupport.rolloutStatus({})
    ).rejects.toBeDefined();
    expect(mock.progress).not.toHaveBeenCalled();
  });
  it("denies missing and read-only context before direct listing", async () => {
    for (const user of [null, { ...ADMIN, email: "1t0pbsh3@mail.grokbot.com" }])
      await expect(
        testRouter
          .createCaller(await own({}, user))
          .mfaSupport.rolloutStatus({})
      ).rejects.toBeDefined();
    expect(mock.progress).not.toHaveBeenCalled();
  });
});
