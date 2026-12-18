import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT, jwtVerify } from "jose";
import { COOKIE_NAME } from "../shared/const";
import type { TrpcContext } from "./_core/context";

const mock = vi.hoisted(() => ({
  byId: vi.fn(),
  merged: vi.fn(),
  state: vi.fn(),
  password: vi.fn(),
  begin: vi.fn(),
  confirm: vi.fn(),
  issue: vi.fn(),
  db: vi.fn(() => {
    throw new Error("Real DB forbidden");
  }),
}));
vi.mock("./db", () => ({ getUserById: mock.byId, getDb: mock.db }));
vi.mock("./agent-merge-identity", () => ({
  assertAgentNotMerged: mock.merged,
}));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: vi.fn(async () => ({ managed: false })),
  assertBusinessStaffRouteAllowed: vi.fn(async () => {}),
}));
vi.mock("./_core/env", () => ({ ENV: { appId: "offline-admin-rollout" } }));
// The actual router, MFA login freshness/origin checks, session-version checks,
// read-only middleware, and service eligibility run. Only external boundaries
// and factor mutation outcomes are mocked; no app/bootstrap/provider imports.
vi.mock("./_core/sdk", async () => {
  const { jwtVerify } = await import("jose");
  return {
    sdk: {
      verifySession: async (token: string | undefined) => {
        if (!token) return null;
        try {
          return (
            await jwtVerify(
              token,
              new TextEncoder().encode("offline-admin-test-signing-key")
            )
          ).payload;
        } catch {
          return null;
        }
      },
      createSessionToken: mock.issue,
    },
  };
});
vi.mock("./mfa-service", async importOriginal => ({
  ...(await importOriginal<typeof import("./mfa-service")>()),
  readMfaState: mock.state,
  verifyMfaPassword: mock.password,
  beginMfaEnrolment: mock.begin,
  confirmMfaEnrolment: mock.confirm,
}));
import { router } from "./_core/trpc";
import { mfaRouter } from "./mfa-router";
const testRouter = router({ mfa: mfaRouter });
const ORIGIN = "https://portal.thejltgroup.co.uk";
const ADMIN = {
  id: 81,
  openId: "offline-admin-81",
  email: "admin@example.test",
  name: "Offline admin",
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  loginMethod: "password",
  tempPassword: "server-only-hash",
} as any;
function ctx(
  user: any = ADMIN,
  cookie = "",
  origin: string | undefined = ORIGIN
): TrpcContext {
  return {
    user,
    req: {
      headers: { cookie, ...(origin ? { origin } : {}) },
      protocol: "https",
      hostname: "portal.thejltgroup.co.uk",
    },
    res: { setHeader: vi.fn(), cookie: vi.fn(), clearCookie: vi.fn() },
  } as unknown as TrpcContext;
}
async function own(user: any = ADMIN, session: Record<string, unknown> = {}) {
  const token = await new SignJWT({
    openId: user.openId,
    mfaVersion: 0,
    mfaVerified: false,
    ...session,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode("offline-admin-test-signing-key"));
  // Verify each test token before using it, rather than passing arbitrary identity as a session.
  await jwtVerify(
    token,
    new TextEncoder().encode("offline-admin-test-signing-key")
  );
  return ctx(user, `${COOKIE_NAME}=${token}`);
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PORTAL_MFA_ENABLED", "true");
  vi.stubEnv("PORTAL_MFA_ENCRYPTION_KEY", "12".repeat(32));
  vi.stubEnv("PORTAL_MFA_ENROLMENT_USER_IDS", "47");
  vi.stubEnv("PORTAL_MFA_ADMIN_ENROLMENT_ENABLED", "true");
  vi.stubEnv("PORTAL_MFA_ALLOWED_ORIGINS", ORIGIN);
  vi.stubEnv("NODE_ENV", "production");
  mock.byId.mockResolvedValue({ ...ADMIN });
  mock.merged.mockResolvedValue(undefined);
  mock.state.mockResolvedValue({
    enabled: false,
    version: 0,
    enabledAt: null,
    recoveryCodesRemaining: 0,
  });
  mock.password.mockResolvedValue({
    userId: 81,
    passwordHash: "server-only-hash",
    version: 0,
  });
  mock.begin.mockResolvedValue({
    enrolmentId: "offline-pending",
    secret: "PRIVATE-SETUP",
    expiresAt: new Date(),
    otpauthUri: "otpauth://offline",
  });
  mock.confirm.mockResolvedValue({
    version: 1,
    recoveryCodes: ["PRIVATE-RECOVERY"],
  });
  mock.issue.mockResolvedValue("offline-new-session");
});
afterEach(() => {
  expect(mock.db).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});

describe("real MFA router optional admin-first status", () => {
  it.each(["admin", "super_admin"])(
    "fresh own eligible %s gets optional non-secret reminder",
    async role => {
      mock.byId.mockResolvedValue({ ...ADMIN, role });
      const context = await own({ ...ADMIN, role });
      expect(await testRouter.createCaller(context).mfa.status()).toEqual({
        configured: true,
        enabled: false,
        canEnrol: true,
        mandatory: false,
        adminEnrolmentAvailable: true,
        adminEnrolmentReminder: true,
        agentEnrolmentAvailable: false,
        agentEnrolmentReminder: false,
        agentRolloutReminderEnabled: false,
        recoveryCodesRemaining: 0,
        enabledAt: null,
      });
      expect(context.res.setHeader).toHaveBeenCalledWith(
        "Cache-Control",
        "no-store"
      );
      expect(context.res.setHeader).toHaveBeenCalledWith("Pragma", "no-cache");
      expect(mock.byId).toHaveBeenCalledWith(81);
      expect(mock.password).not.toHaveBeenCalled();
      expect(mock.begin).not.toHaveBeenCalled();
      expect(mock.confirm).not.toHaveBeenCalled();
    }
  );
  it.each(["", "false", "TRUE", "1", " true", "true "])(
    "nonexact admin flag %s leaves pilot behavior unchanged",
    async flag => {
      vi.stubEnv("PORTAL_MFA_ADMIN_ENROLMENT_ENABLED", flag);
      expect(
        await testRouter.createCaller(await own()).mfa.status()
      ).toMatchObject({
        canEnrol: false,
        adminEnrolmentAvailable: false,
        adminEnrolmentReminder: false,
        mandatory: false,
      });
      vi.stubEnv("PORTAL_MFA_ENROLMENT_USER_IDS", "81");
      expect(
        await testRouter.createCaller(await own()).mfa.status()
      ).toMatchObject({
        canEnrol: true,
        adminEnrolmentAvailable: false,
        adminEnrolmentReminder: false,
      });
    }
  );
  it("unset admin flag is default-off", async () => {
    vi.stubEnv("PORTAL_MFA_ADMIN_ENROLMENT_ENABLED", undefined);
    expect(
      await testRouter.createCaller(await own()).mfa.status()
    ).toMatchObject({
      canEnrol: false,
      adminEnrolmentAvailable: false,
      adminEnrolmentReminder: false,
    });
  });
  it.each(["agent", "staff", "business_staff"])(
    "fresh %s role cannot inherit stale context admin eligibility",
    async role => {
      mock.byId.mockResolvedValue({ ...ADMIN, role });
      expect(
        await testRouter.createCaller(await own()).mfa.status()
      ).toMatchObject({
        canEnrol: role === "agent",
        agentEnrolmentAvailable: role === "agent",
        agentEnrolmentReminder: role === "agent",
        adminEnrolmentAvailable: false,
        adminEnrolmentReminder: false,
      });
    }
  );
  it("fresh promoted admin can enrol even if authenticated context has old agent role", async () => {
    expect(
      await testRouter
        .createCaller(await own({ ...ADMIN, role: "agent" }))
        .mfa.status()
    ).toMatchObject({ canEnrol: true, adminEnrolmentReminder: true });
  });
  it("explicit pilot agent retains enrolment but gets no admin reminder", async () => {
    const agent = { ...ADMIN, id: 47, role: "agent" };
    mock.byId.mockResolvedValue(agent);
    expect(
      await testRouter.createCaller(await own(agent)).mfa.status()
    ).toMatchObject({
      canEnrol: true,
      adminEnrolmentAvailable: false,
      adminEnrolmentReminder: false,
    });
  });
  it.each([
    { impersonatedBy: 9, impersonatorMfaVersion: 0 },
    { openId: "other-owner" },
  ])(
    "signed impersonated/wrong-owner session hides rollout %j",
    async session => {
      expect(
        await testRouter.createCaller(await own(ADMIN, session)).mfa.status()
      ).toMatchObject({
        canEnrol: false,
        adminEnrolmentAvailable: false,
        adminEnrolmentReminder: false,
      });
    }
  );
  it.each(["", `${COOKIE_NAME}=invalid-token`])(
    "missing/invalid signed session cannot show reminder %s",
    async cookie => {
      expect(
        await testRouter.createCaller(ctx(ADMIN, cookie)).mfa.status()
      ).toMatchObject({
        canEnrol: false,
        adminEnrolmentAvailable: false,
        adminEnrolmentReminder: false,
      });
    }
  );
  it("already-enrolled admin retains availability but no reminder", async () => {
    mock.state.mockResolvedValue({
      enabled: true,
      version: 2,
      enabledAt: new Date(),
      recoveryCodesRemaining: 8,
    });
    expect(
      await testRouter
        .createCaller(await own(ADMIN, { mfaVersion: 2, mfaVerified: true }))
        .mfa.status()
    ).toMatchObject({
      enabled: true,
      adminEnrolmentAvailable: true,
      adminEnrolmentReminder: false,
      mandatory: false,
    });
  });
  it.each([
    { isActive: false },
    { portalStatus: "paused" },
    { portalStatus: "suspended" },
  ])("fresh disabled account cannot read eligible status %j", async patch => {
    mock.byId.mockResolvedValue({ ...ADMIN, ...patch });
    await expect(
      testRouter.createCaller(await own()).mfa.status()
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it.each([
    { portalStatus: "pending" },
    { mustChangePassword: true },
    { email: " 1T0PBSH3@mail.grokbot.com " },
  ])("fresh ineligible account has no reminder %j", async patch => {
    mock.byId.mockResolvedValue({ ...ADMIN, ...patch });
    vi.stubEnv("PORTAL_MFA_ENROLMENT_USER_IDS", "81");
    expect(
      await testRouter.createCaller(await own()).mfa.status()
    ).toMatchObject({
      canEnrol: false,
      adminEnrolmentAvailable: false,
      adminEnrolmentReminder: false,
    });
  });
  it("read-only bot is denied by real middleware before fresh reads", async () => {
    const bot = { ...ADMIN, email: "1t0pbsh3@mail.grokbot.com" };
    await expect(
      testRouter.createCaller(await own(bot)).mfa.status()
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.byId).not.toHaveBeenCalled();
    expect(mock.state).not.toHaveBeenCalled();
  });
  it.each([
    { PORTAL_MFA_ENABLED: "false" },
    { PORTAL_MFA_ENCRYPTION_KEY: "invalid" },
  ])(
    "disabled/unconfigured MFA status suppresses admin reminder %j",
    async patch => {
      for (const [key, value] of Object.entries(patch)) vi.stubEnv(key, value);
      expect(
        await testRouter.createCaller(await own()).mfa.status()
      ).toMatchObject({
        configured: false,
        canEnrol: false,
        adminEnrolmentAvailable: false,
        adminEnrolmentReminder: false,
      });
    }
  );
  it("anonymous status stays protected", async () => {
    await expect(
      testRouter.createCaller(ctx(null)).mfa.status()
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mock.byId).not.toHaveBeenCalled();
  });
  it("merged account fails freshness before status", async () => {
    mock.merged.mockRejectedValue(new Error("merged"));
    await expect(
      testRouter.createCaller(await own()).mfa.status()
    ).rejects.toThrow();
    expect(mock.state).not.toHaveBeenCalled();
  });
});

describe("real optional admin MFA mutations preserve ownership and freshness", () => {
  it("own eligible admin begins only after fresh password proof", async () => {
    await testRouter
      .createCaller(await own())
      .mfa.beginEnrolment({ password: "offline-password" });
    expect(mock.password).toHaveBeenCalledWith(81, "offline-password");
    expect(mock.begin).toHaveBeenCalledWith(81, ADMIN.email, {
      userId: 81,
      passwordHash: "server-only-hash",
      version: 0,
    });
  });
  it.each(["agent", "staff", "business_staff"])(
    "fresh demoted %s cannot begin or confirm based on old admin context",
    async role => {
      mock.byId.mockResolvedValue({ ...ADMIN, role });
      const caller = testRouter.createCaller(await own());
      if (role === "agent") {
        // Current active password agents qualify without inheriting stale admin scope.
        await expect(
          caller.mfa.beginEnrolment({ password: "offline-password" })
        ).resolves.toHaveProperty("enrolmentId");
        await expect(
          caller.mfa.confirmEnrolment({
            enrolmentId: "offline-pending",
            code: "123456",
          })
        ).resolves.toMatchObject({ success: true });
        expect(mock.password).toHaveBeenCalled();
        return;
      }
      await expect(
        caller.mfa.beginEnrolment({ password: "offline-password" })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller.mfa.confirmEnrolment({
          enrolmentId: "offline-pending",
          code: "123456",
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mock.password).not.toHaveBeenCalled();
      expect(mock.begin).not.toHaveBeenCalled();
      expect(mock.confirm).not.toHaveBeenCalled();
    }
  );
  it("impersonated admin cannot begin or confirm", async () => {
    const caller = testRouter.createCaller(
      await own(ADMIN, { impersonatedBy: 9, impersonatorMfaVersion: 0 })
    );
    await expect(
      caller.mfa.beginEnrolment({ password: "offline-password" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.mfa.confirmEnrolment({
        enrolmentId: "offline-pending",
        code: "123456",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.password).not.toHaveBeenCalled();
    expect(mock.confirm).not.toHaveBeenCalled();
  });
  it("same-origin mutation checks remain required", async () => {
    const context = await own();
    delete context.req.headers.origin;
    await expect(
      testRouter
        .createCaller(context)
        .mfa.beginEnrolment({ password: "offline-password" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.byId).not.toHaveBeenCalled();
    expect(mock.password).not.toHaveBeenCalled();
  });
  it("MFA session-version mutation checks remain required", async () => {
    await expect(
      testRouter
        .createCaller(await own(ADMIN, { mfaVersion: 1 }))
        .mfa.beginEnrolment({ password: "offline-password" })
    ).rejects.toThrow(
      "Please sign in again to complete two-factor authentication."
    );
    expect(mock.password).not.toHaveBeenCalled();
  });
  it("switching flag off prevents fresh non-pilot admin confirm", async () => {
    vi.stubEnv("PORTAL_MFA_ADMIN_ENROLMENT_ENABLED", "false");
    await expect(
      testRouter.createCaller(await own()).mfa.confirmEnrolment({
        enrolmentId: "offline-pending",
        code: "123456",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.confirm).not.toHaveBeenCalled();
    expect(mock.issue).not.toHaveBeenCalled();
  });
});
