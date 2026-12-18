import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import { TRPCError } from "@trpc/server";
import { COOKIE_NAME } from "../shared/const";
import type { TrpcContext } from "./_core/context";

const mock = vi.hoisted(() => ({
  byId: vi.fn(),
  byOpenId: vi.fn(),
  state: vi.fn(),
  findSession: vi.fn(),
  notMerged: vi.fn(),
  createToken: vi.fn(),
  sendEmail: vi.fn(),
  updatePassword: vi.fn(),
  markTokenUsed: vi.fn(),
  issueSession: vi.fn(),
  supportReset: vi.fn(),
  saveFactor: vi.fn(),
  replaceRecovery: vi.fn(),
  clearPasskeys: vi.fn(),
}));
vi.mock("./db", () => ({
  getUserById: mock.byId,
  getUserByOpenId: mock.byOpenId,
  createPasswordResetToken: mock.createToken,
  updateUserPassword: mock.updatePassword,
  markPasswordResetTokenUsed: mock.markTokenUsed,
  deleteUserPasskeys: mock.clearPasskeys,
  getDb: () => {
    throw new Error("Live SQL forbidden in password reset tests");
  },
}));
vi.mock("./email", () => ({ sendPasswordResetEmail: mock.sendEmail }));
vi.mock("./agent-merge-identity", () => ({
  assertAgentNotMerged: mock.notMerged,
}));
vi.mock("./business-staff-access", () => ({
  assertBusinessStaffRouteAllowed: vi.fn(async () => {}),
  getBusinessStaffAuthority: vi.fn(async () => ({ managed: false })),
}));
vi.mock("./_core/env", () => ({
  ENV: {
    appId: "offline-password-reset",
    cookieSecret: "offline-password-reset-secret-not-production",
    oAuthServerUrl: "https://example.invalid",
  },
}));
vi.mock("./_core/sdk", async original => {
  const actual = await original<typeof import("./_core/sdk")>();
  return {
    sdk: {
      verifySession: actual.sdk.verifySession.bind(actual.sdk),
      createSessionToken: mock.issueSession,
    },
  };
});
vi.mock("./mfa-service", async original => ({
  ...(await original<typeof import("./mfa-service")>()),
  readMfaState: mock.state,
}));
// Mock only persistence, not the authentication function under test.
vi.mock("./portal-session-store", () => ({
  defaultPortalSessionStore: { find: mock.findSession },
}));
vi.mock("./mfa-store", async original => ({
  ...(await original<typeof import("./mfa-store")>()),
  defaultMfaStore: {
    transaction: () => {
      throw new Error("MFA writes forbidden in password reset tests");
    },
    saveFactor: mock.saveFactor,
    replaceRecoveryHashes: mock.replaceRecovery,
  },
}));
vi.mock("./mfa-support-service", () => ({
  mfaSupportService: { status: vi.fn(), reset: mock.supportReset },
}));
import { router } from "./_core/trpc";
import { mfaSupportRouter } from "./mfa-support-router";
import { agentSecurityPasswordResetService } from "./agent-security-password-reset";
import { portalSessionIdHash } from "./portal-session-service";
import type { PortalSession } from "./mfa-session";
const testRouter = router({ mfaSupport: mfaSupportRouter });
const ORIGIN = "https://portal.thejltgroup.co.uk";
const NOW = new Date("2026-12-18T09:00:00.000Z");
const SESSION_ID = "s".repeat(43);
const ADMIN = {
  id: 47,
  openId: "offline-reset-admin",
  name: "Administrator",
  email: "admin@example.test",
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  loginMethod: "password",
} as any;
const TARGET = {
  ...ADMIN,
  id: 123,
  openId: "offline-reset-agent",
  name: "Saved Agent",
  email: "saved.agent@example.test",
  role: "agent",
  tempPassword: "UNCHANGED-PASSWORD-HASH",
  mustChangePassword: true,
  recoveryRequired: true,
} as any;
const SESSION: PortalSession = {
  openId: ADMIN.openId,
  appId: "offline-password-reset",
  name: ADMIN.name,
  purpose: "portal_session",
  mfaVersion: 7,
  mfaVerified: true,
  mfaVerifiedAt: Math.floor(NOW.getTime() / 1000),
  sessionId: SESSION_ID,
};
function persistedRow() {
  return {
    sessionIdHash: portalSessionIdHash(SESSION_ID),
    userId: ADMIN.id,
    mfaVersion: 7,
    issuedAt: new Date(NOW.getTime() - 60_000),
    lastActivityAt: new Date(NOW.getTime() - 10_000),
    absoluteExpiresAt: new Date(NOW.getTime() + 60 * 60_000),
    revokedAt: null,
  };
}
function context(
  user: any = ADMIN,
  cookie = "",
  origin: unknown = ORIGIN
): TrpcContext {
  return {
    user,
    req: {
      headers: { cookie, ...(origin === undefined ? {} : { origin }) },
      protocol: "https",
      hostname: "portal.thejltgroup.co.uk",
      socket: {},
    },
    res: { setHeader: vi.fn(), cookie: vi.fn(), clearCookie: vi.fn() },
  } as any;
}
async function own(claims: Record<string, unknown> = {}, user: any = ADMIN) {
  const jwt = await new SignJWT({ ...SESSION, ...claims })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("jlt-portal-session")
    .setAudience("offline-password-reset")
    .setExpirationTime("5m")
    .sign(
      new TextEncoder().encode("offline-password-reset-secret-not-production")
    );
  return context(user, `${COOKIE_NAME}=${jwt}`);
}
function invoke(ctx: TrpcContext, input: any = { targetId: TARGET.id }) {
  return testRouter.createCaller(ctx).mfaSupport.sendPasswordReset(input);
}
function noSecrets(value: unknown) {
  const serialized = JSON.stringify(value);
  expect(serialized).not.toMatch(
    /PRIVATE|UNCHANGED-PASSWORD-HASH|reset-password\?token|resetUrl/
  );
  const token = mock.createToken.mock.calls[0]?.[1];
  if (token) expect(serialized).not.toContain(token);
}
function noCredentialChanges() {
  for (const fn of [
    mock.updatePassword,
    mock.markTokenUsed,
    mock.clearPasskeys,
    mock.issueSession,
    mock.supportReset,
    mock.saveFactor,
    mock.replaceRecovery,
  ]) {
    expect(fn).not.toHaveBeenCalled();
  }
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("PORTAL_MFA_ENABLED", "true");
  vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "true");
  vi.stubEnv("PORTAL_MFA_ALLOWED_ORIGINS", ORIGIN);
  mock.byId.mockImplementation(async id =>
    id === ADMIN.id
      ? { ...ADMIN }
      : id === TARGET.id
        ? { ...TARGET }
        : undefined
  );
  mock.byOpenId.mockResolvedValue({ ...ADMIN });
  mock.notMerged.mockResolvedValue(undefined);
  mock.state.mockResolvedValue({
    enabled: true,
    version: 7,
    recoveryRequired: false,
  });
  mock.findSession.mockImplementation(async () => persistedRow());
  mock.createToken.mockResolvedValue(undefined);
  mock.sendEmail.mockResolvedValue({ success: true });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Live HTTP forbidden");
    })
  );
});
afterEach(() => {
  noCredentialChanges();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("actual scoped password reset-link route", () => {
  it.each(["admin", "super_admin"])(
    "accepts an active owning %s session with fresh MFA and persisted checks",
    async role => {
      const actor = { ...ADMIN, role };
      mock.byId.mockImplementation(async id =>
        id === actor.id ? { ...actor } : { ...TARGET }
      );
      const ctx = await own({}, actor);
      const result = await invoke(ctx);
      expect(result).toEqual({ success: true, notificationStatus: "accepted" });
      expect(mock.byId.mock.calls.map(([id]) => id)).toEqual([
        47, 47, 123, 47, 123,
      ]);
      expect(mock.state).toHaveBeenCalledTimes(3);
      expect(mock.findSession).toHaveBeenCalledTimes(3);
      expect(mock.findSession).toHaveBeenCalledWith(
        portalSessionIdHash(SESSION_ID)
      );
      expect(mock.notMerged).toHaveBeenCalledWith(TARGET.id);
      expect(ctx.res.setHeader).toHaveBeenCalledWith(
        "Cache-Control",
        "no-store"
      );
      expect(ctx.res.setHeader).toHaveBeenCalledWith("Pragma", "no-cache");
      expect(ctx.res.cookie).not.toHaveBeenCalled();
      expect(ctx.res.clearCookie).not.toHaveBeenCalled();
      noSecrets(result);
    }
  );
  it("uses only the canonical Portal origin and freshly saved recipient with a 48-character one-hour token", async () => {
    vi.stubEnv("PORTAL_BASE_URL", "https://evil.example/redirect");
    const ctx = await own();
    ctx.req.hostname = "evil.example";
    ctx.req.headers.host = "evil.example";
    ctx.req.headers["x-forwarded-host"] = "evil.example";
    const result = await invoke(ctx);
    expect(mock.createToken).toHaveBeenCalledOnce();
    const [id, token, expiry] = mock.createToken.mock.calls[0];
    expect(id).toBe(TARGET.id);
    expect(token).toMatch(/^[A-Za-z0-9_-]{48}$/);
    expect(expiry).toEqual(new Date(NOW.getTime() + 3_600_000));
    expect(mock.sendEmail).toHaveBeenCalledOnce();
    expect(mock.sendEmail).toHaveBeenCalledWith({
      toEmail: TARGET.email,
      toName: TARGET.name,
      resetUrl: `${ORIGIN}/reset-password?token=${token}`,
      userId: TARGET.id,
    });
    expect(mock.createToken.mock.invocationCallOrder[0]).toBeLessThan(
      mock.sendEmail.mock.invocationCallOrder[0]
    );
    noSecrets(result);
  });
  it("permits target password-change and recovery requirements without removing them", async () => {
    const before = structuredClone(TARGET);
    expect(await invoke(await own())).toEqual({
      success: true,
      notificationStatus: "accepted",
    });
    expect(TARGET).toEqual(before);
    expect(mock.state.mock.calls.every(([id]) => id === ADMIN.id)).toBe(true);
  });
  it.each([
    undefined,
    "https://evil.example",
    "https://portal.thejltgroup.co.uk.evil.example",
    [ORIGIN],
  ])(
    "denies foreign/missing origin %j before authentication or token work",
    async origin => {
      const ctx = await own();
      (ctx.req.headers as any).origin = origin;
      await expect(invoke(ctx)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mock.byId).not.toHaveBeenCalled();
      expect(mock.createToken).not.toHaveBeenCalled();
      expect(mock.sendEmail).not.toHaveBeenCalled();
    }
  );
  it.each([
    { targetId: 0 },
    { targetId: -1 },
    { targetId: 1.5 },
    { targetId: "123" },
    {},
    { targetId: 123, email: "evil@example.test" },
    { targetId: 123, origin: "https://evil.example" },
    { targetId: 123, password: "PRIVATE-INPUT-PASSWORD" },
    { targetId: 123, resetUrl: "https://evil.example" },
  ])("rejects malformed or extra input %j with no-store", async input => {
    const ctx = await own();
    await expect(invoke(ctx, input)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    expect(mock.createToken).not.toHaveBeenCalled();
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });
  it("denies anonymous and unsigned-session requests", async () => {
    for (const ctx of [
      context(null),
      context(ADMIN, `${COOKIE_NAME}=unsigned`),
    ]) {
      await expect(invoke(ctx)).rejects.toBeDefined();
    }
    expect(mock.createToken).not.toHaveBeenCalled();
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });
  it.each([
    { openId: "other-user" },
    { impersonatedBy: 99, impersonatorMfaVersion: 7 },
    { mfaVersion: 6 },
    { mfaVerified: false },
    { sessionId: undefined },
  ])("denies invalid owning signed-session proof %j", async claims => {
    await expect(invoke(await own(claims))).rejects.toBeDefined();
    expect(mock.createToken).not.toHaveBeenCalled();
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });
  it.each([
    { role: "agent" },
    { isActive: false },
    { portalStatus: "onboarding" },
    { portalStatus: "paused" },
    { mustChangePassword: true },
    { openId: "changed" },
    { email: " 1T0PBSH3@MAIL.GROKBOT.COM " },
  ])("denies a freshly ineligible actor %j", async patch => {
    mock.byId.mockImplementation(async id =>
      id === ADMIN.id ? { ...ADMIN, ...patch } : { ...TARGET }
    );
    await expect(invoke(await own())).rejects.toBeDefined();
    expect(mock.createToken).not.toHaveBeenCalled();
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });
  it.each([
    null,
    { role: "admin" },
    { role: "super_admin" },
    { role: "supplier" },
    { isActive: false },
    { portalStatus: "onboarding" },
    { portalStatus: "in_notice" },
    { loginMethod: "oauth" },
    { loginMethod: null },
    { isCron: true },
    { email: "1t0pbsh3@mail.grokbot.com" },
    { email: null },
    { email: "" },
    { email: "not-an-email" },
    { email: "agent@example.test\r\nBcc: evil@example.test" },
    { id: 999 },
  ])("denies a freshly ineligible target %j", async patch => {
    mock.byId.mockImplementation(async id =>
      id === ADMIN.id
        ? { ...ADMIN }
        : patch === null
          ? undefined
          : { ...TARGET, ...patch }
    );
    await expect(invoke(await own())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mock.createToken).not.toHaveBeenCalled();
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });
  it("denies self even for a super-administrator", async () => {
    mock.byId.mockResolvedValue({ ...ADMIN, role: "super_admin" });
    await expect(
      invoke(await own(), { targetId: ADMIN.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.createToken).not.toHaveBeenCalled();
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });
  it.each([ADMIN.id, TARGET.id])(
    "denies merged identity %s without a token",
    async mergedId => {
      mock.notMerged.mockImplementation(async id => {
        if (id === mergedId)
          throw new TRPCError({ code: "FORBIDDEN", message: "Merged archive" });
      });
      await expect(invoke(await own())).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(mock.createToken).not.toHaveBeenCalled();
      expect(mock.sendEmail).not.toHaveBeenCalled();
    }
  );
  it.each([
    { revokedAt: NOW },
    { absoluteExpiresAt: NOW },
    { userId: 999 },
    { mfaVersion: 6 },
    { lastActivityAt: new Date(NOW.getTime() - 60 * 60_000) },
  ])("denies stale or revoked current persisted session %j", async patch => {
    mock.findSession.mockResolvedValue({ ...persistedRow(), ...patch });
    await expect(invoke(await own())).rejects.toMatchObject({
      code: "FORBIDDEN",
      cause: undefined,
    });
    expect(mock.createToken).not.toHaveBeenCalled();
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });
  it("denies actor MFA recovery-required state before token work", async () => {
    mock.state.mockResolvedValue({
      enabled: true,
      version: 7,
      recoveryRequired: true,
    });
    await expect(invoke(await own())).rejects.toBeDefined();
    expect(mock.createToken).not.toHaveBeenCalled();
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });
  it("maps an explicit email rejection to failed without provider detail or secrets", async () => {
    mock.sendEmail.mockResolvedValue({
      success: false,
      error: "PRIVATE-PROVIDER-DETAIL",
    });
    const result = await invoke(await own());
    expect(result).toEqual({ success: true, notificationStatus: "failed" });
    expect(mock.createToken).toHaveBeenCalledOnce();
    expect(mock.sendEmail).toHaveBeenCalledOnce();
    noSecrets(result);
  });
  it.each([
    new Error("PRIVATE-PROVIDER-UNCERTAINTY"),
    new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "PRIVATE-PROVIDER-DETAIL",
    }),
    new TRPCError({ code: "FORBIDDEN", message: "PRIVATE-PROVIDER-DETAIL" }),
  ])(
    "sanitizes uncertain email throws without reporting a known failure",
    async error => {
      mock.sendEmail.mockRejectedValue(error);
      const result = await invoke(await own()).catch(error => error);
      expect(result).toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
        cause: undefined,
      });
      expect(result.message).toContain("do not automatically resend");
      expect(result.message).not.toContain("PRIVATE");
      expect(result.notificationStatus).toBeUndefined();
      expect(mock.createToken).toHaveBeenCalledOnce();
      expect(mock.sendEmail).toHaveBeenCalledOnce();
      noSecrets(result);
    }
  );
  it.each([{ success: "true" }, undefined, { success: 1 }])(
    "treats malformed email outcome %j as uncertain",
    async outcome => {
      mock.sendEmail.mockResolvedValue(outcome);
      await expect(invoke(await own())).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
        cause: undefined,
      });
      expect(mock.sendEmail).toHaveBeenCalledOnce();
    }
  );
  it.each(["lookup", "mfa", "session"])(
    "sanitizes initial %s validation failure without private cause",
    async kind => {
      const privateError = new Error("PRIVATE-AUTHENTICATION-DETAIL");
      if (kind === "lookup") mock.byId.mockRejectedValue(privateError);
      if (kind === "mfa") mock.state.mockRejectedValue(privateError);
      if (kind === "session") mock.findSession.mockRejectedValue(privateError);
      const result = await invoke(await own()).catch(error => error);
      expect(result).toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
        cause: undefined,
      });
      expect(result.message).not.toContain("PRIVATE");
      expect(mock.createToken).not.toHaveBeenCalled();
      expect(mock.sendEmail).not.toHaveBeenCalled();
      noSecrets(result);
    }
  );
});

describe("actual reset service revalidates after the route guard and before email", () => {
  it.each([
    { role: "agent" },
    { isActive: false },
    { portalStatus: "paused" },
    { mustChangePassword: true },
    { openId: "changed" },
    { isCron: true },
    { email: "1t0pbsh3@mail.grokbot.com" },
  ])("denies actor changed after ownAdministrator %j", async patch => {
    mock.byId.mockResolvedValueOnce({ ...ADMIN });
    mock.byId.mockImplementation(async id =>
      id === ADMIN.id ? { ...ADMIN, ...patch } : { ...TARGET }
    );
    await expect(invoke(await own())).rejects.toMatchObject({
      code: "FORBIDDEN",
      cause: undefined,
    });
    expect(mock.createToken).not.toHaveBeenCalled();
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });
  it("checks fresh persisted session again before saving the token", async () => {
    mock.findSession
      .mockResolvedValueOnce(persistedRow())
      .mockResolvedValue(null);
    await expect(invoke(await own())).rejects.toMatchObject({
      code: "FORBIDDEN",
      cause: undefined,
    });
    expect(mock.createToken).not.toHaveBeenCalled();
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });
  it("checks fresh MFA version again before saving the token", async () => {
    mock.state
      .mockResolvedValueOnce({ enabled: true, version: 7 })
      .mockResolvedValue({ enabled: true, version: 8 });
    await expect(invoke(await own())).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      cause: undefined,
    });
    expect(mock.createToken).not.toHaveBeenCalled();
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });
  it.each(["actor", "mfa", "session", "target", "email", "merged"])(
    "denies late %s change before email even if token was saved",
    async kind => {
      mock.createToken.mockImplementation(async () => {
        if (kind === "actor")
          mock.byId.mockImplementation(async id =>
            id === ADMIN.id ? { ...ADMIN, role: "agent" } : { ...TARGET }
          );
        if (kind === "mfa")
          mock.state.mockResolvedValue({ enabled: true, version: 8 });
        if (kind === "session")
          mock.findSession.mockResolvedValue({
            ...persistedRow(),
            revokedAt: NOW,
          });
        if (kind === "target")
          mock.byId.mockImplementation(async id =>
            id === ADMIN.id ? { ...ADMIN } : { ...TARGET, isActive: false }
          );
        if (kind === "email")
          mock.byId.mockImplementation(async id =>
            id === ADMIN.id
              ? { ...ADMIN }
              : { ...TARGET, email: "changed@example.test" }
          );
        if (kind === "merged")
          mock.notMerged.mockRejectedValue(
            new TRPCError({
              code: "FORBIDDEN",
              message: "PRIVATE-MERGE-DETAIL",
            })
          );
      });
      const result = await invoke(await own()).catch(error => error);
      expect(result).toBeInstanceOf(TRPCError);
      expect(result.cause).toBeUndefined();
      expect(result.message).not.toContain("PRIVATE");
      expect(mock.createToken).toHaveBeenCalledOnce();
      expect(mock.sendEmail).not.toHaveBeenCalled();
      noSecrets(result);
    }
  );
  it.each([
    new Error("PRIVATE-DB-DETAIL"),
    new TRPCError({ code: "BAD_REQUEST", message: "PRIVATE-SQL-DETAIL" }),
  ])("sanitizes token save failure and never emails", async cause => {
    mock.createToken.mockRejectedValue(cause);
    const result = await invoke(await own()).catch(error => error);
    expect(result).toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      cause: undefined,
    });
    expect(result.message).not.toContain("PRIVATE");
    expect(mock.sendEmail).not.toHaveBeenCalled();
    noSecrets(result);
  });
  it("sanitizes fresh authorization storage failure", async () => {
    mock.byId
      .mockResolvedValueOnce({ ...ADMIN })
      .mockRejectedValue(new Error("PRIVATE-LOOKUP-DETAIL"));
    const result = await invoke(await own()).catch(error => error);
    expect(result).toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      cause: undefined,
    });
    expect(result.message).not.toContain("PRIVATE");
    expect(mock.createToken).not.toHaveBeenCalled();
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });
  it.each([
    { id: -1 },
    { isCron: true },
    { openId: "other-user" },
    { email: "1t0pbsh3@mail.grokbot.com" },
  ])(
    "independently denies synthetic/stale actor input %j without relying on the router",
    async patch => {
      await expect(
        agentSecurityPasswordResetService.sendPasswordReset(
          { ...ADMIN, ...patch },
          TARGET.id,
          SESSION
        )
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mock.createToken).not.toHaveBeenCalled();
      expect(mock.sendEmail).not.toHaveBeenCalled();
    }
  );
  it("independently rejects an impersonated session", async () => {
    await expect(
      agentSecurityPasswordResetService.sendPasswordReset(ADMIN, TARGET.id, {
        ...SESSION,
        impersonatedBy: 99,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.createToken).not.toHaveBeenCalled();
    expect(mock.sendEmail).not.toHaveBeenCalled();
  });
});
