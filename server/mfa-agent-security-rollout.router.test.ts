import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import { COOKIE_NAME } from "../shared/const";
import type { TrpcContext } from "./_core/context";

const mock = vi.hoisted(() => ({
  byId: vi.fn(),
  merged: vi.fn(),
  sessionFind: vi.fn(),
  sessionInsert: vi.fn(),
  storage: undefined as any,
  realDb: vi.fn(() => {
    throw new Error("Real DB forbidden in isolated test");
  }),
}));
vi.mock("./db", () => ({
  getUserById: mock.byId,
  getUserByOpenId: mock.byId,
  getDb: mock.realDb,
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
    appId: "offline-agent-rollout",
    cookieSecret: "offline-agent-rollout-signing-key",
    oAuthServerUrl: "https://auth.invalid",
    isProduction: true,
  },
}));
// Stub only external storage; the real service, router, SDK/JWT parsing, MFA
// session checks, origin policy, read-only middleware, and session lifecycle run.
vi.mock("./mfa-store", async importOriginal => ({
  ...(await importOriginal<typeof import("./mfa-store")>()),
  defaultMfaStore: {
    readState: (id: number) => mock.storage.readState(id),
    transaction: (id: number, work: any) => mock.storage.transaction(id, work),
    findChallenge: (hash: string) => mock.storage.findChallenge(hash),
  },
}));
vi.mock("./portal-session-store", async importOriginal => ({
  ...(await importOriginal<typeof import("./portal-session-store")>()),
  defaultPortalSessionStore: {
    find: mock.sessionFind,
    insert: mock.sessionInsert,
  },
}));
import { router } from "./_core/trpc";
import { mfaRouter } from "./mfa-router";
import { emptyMfaFactor } from "./mfa-store";
import { fixtureStore, KEY, token } from "./mfa-support-test-fixtures";
import { portalSessionIdHash } from "./portal-session-service";

const testRouter = router({ mfa: mfaRouter });
const ORIGIN = "https://portal.thejltgroup.co.uk";
let db: ReturnType<typeof fixtureStore>;
const account = () => db.state.accounts[2].account!;
const factor = () => db.state.accounts[2].factor;
const user = () =>
  ({ ...account(), tempPassword: account().passwordHash }) as any;
function context(identity: any = user(), cookie = ""): TrpcContext {
  return {
    user: identity,
    req: {
      headers: { cookie, origin: ORIGIN },
      protocol: "https",
      hostname: "portal.thejltgroup.co.uk",
    },
    res: { setHeader: vi.fn(), cookie: vi.fn(), clearCookie: vi.fn() },
  } as unknown as TrpcContext;
}
async function own(
  claims: Record<string, unknown> = {},
  identity: any = user()
) {
  const jwt = await new SignJWT({
    openId: identity.openId,
    appId: "offline-agent-rollout",
    name: "Offline agent",
    purpose: "portal_session",
    mfaVersion: factor().version,
    mfaVerified: factor().enabled,
    ...(factor().enabled
      ? { mfaVerifiedAt: Math.floor(Date.now() / 1000) }
      : {}),
    ...claims,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("jlt-portal-session")
    .setAudience("offline-agent-rollout")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode("offline-agent-rollout-signing-key"));
  return context(identity, `${COOKIE_NAME}=${jwt}`);
}
const caller = async (claims: Record<string, unknown> = {}) =>
  testRouter.createCaller(await own(claims));
beforeEach(() => {
  vi.clearAllMocks();
  db = fixtureStore();
  db.state.accounts[2].factor = emptyMfaFactor(2);
  mock.storage = db.mfa;
  mock.byId.mockImplementation(async () => user());
  mock.merged.mockResolvedValue(undefined);
  mock.sessionInsert.mockResolvedValue(undefined);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("PORTAL_MFA_ENABLED", "true");
  vi.stubEnv("PORTAL_MFA_ENCRYPTION_KEY", KEY);
  vi.stubEnv("PORTAL_MFA_ENROLMENT_USER_IDS", "");
  vi.stubEnv("PORTAL_MFA_ADMIN_ENROLMENT_ENABLED", "true");
  vi.stubEnv("PORTAL_MFA_ALLOWED_ORIGINS", ORIGIN);
  vi.stubEnv("PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED", undefined);
  vi.stubEnv("PORTAL_AGENT_SECURITY_ROLLOUT_REMINDER_ENABLED", undefined);
  vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "false");
});
afterEach(() => {
  expect(mock.realDb).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});

describe("actual MFA agent rollout router with external storage only stubbed", () => {
  it("default-on ordinary non-pilot own agent receives optional non-secret status and real password/TOTP setup", async () => {
    const ctx = await own();
    const c = testRouter.createCaller(ctx);
    expect(await c.mfa.status()).toEqual({
      configured: true,
      enabled: false,
      canEnrol: true,
      agentEnrolmentAvailable: true,
      agentEnrolmentReminder: true,
      agentRolloutReminderEnabled: true,
      adminEnrolmentAvailable: false,
      adminEnrolmentReminder: false,
      mandatory: false,
      recoveryCodesRemaining: 0,
      enabledAt: null,
    });
    expect(ctx.res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    expect(db.trace).toHaveLength(0);
    const pending = await c.mfa.beginEnrolment({
      password: "correct password",
    });
    const result = await c.mfa.confirmEnrolment({
      enrolmentId: pending.enrolmentId,
      code: token(pending.secret, new Date()),
    });
    expect(result).toMatchObject({
      success: true,
      recoveryCodes: expect.any(Array),
    });
    expect(result.recoveryCodes).toHaveLength(10);
    expect(factor().enabled).toBe(true);
    expect(await (await caller()).mfa.status()).toMatchObject({
      enabled: true,
      canEnrol: true,
      agentEnrolmentAvailable: true,
      agentEnrolmentReminder: false,
      agentRolloutReminderEnabled: true,
      mandatory: false,
    });
    vi.stubEnv("PORTAL_AGENT_SECURITY_ROLLOUT_REMINDER_ENABLED", "false");
    expect(await (await caller()).mfa.status()).toMatchObject({
      enabled: true,
      canEnrol: true,
      agentEnrolmentAvailable: true,
      agentEnrolmentReminder: false,
      agentRolloutReminderEnabled: false,
      mandatory: false,
    });
    expect(ctx.res.cookie).toHaveBeenCalledWith(
      COOKIE_NAME,
      expect.any(String),
      expect.any(Object)
    );
  });
  it("reminder-off suppresses only the invitation, not setup availability", async () => {
    vi.stubEnv("PORTAL_AGENT_SECURITY_ROLLOUT_REMINDER_ENABLED", "false");
    expect(await (await caller()).mfa.status()).toMatchObject({
      canEnrol: true,
      agentEnrolmentAvailable: true,
      agentEnrolmentReminder: false,
      agentRolloutReminderEnabled: false,
      mandatory: false,
    });
    await expect(
      (await caller()).mfa.beginEnrolment({ password: "correct password" })
    ).resolves.toHaveProperty("enrolmentId");
  });
  it("global-off removes ordinary agent invitation and setup but retains pilot eligibility", async () => {
    vi.stubEnv("PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED", "false");
    expect(await (await caller()).mfa.status()).toMatchObject({
      canEnrol: false,
      agentEnrolmentAvailable: false,
      agentEnrolmentReminder: false,
    });
    await expect(
      (await caller()).mfa.beginEnrolment({ password: "correct password" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    vi.stubEnv("PORTAL_MFA_ENROLMENT_USER_IDS", "2");
    expect(await (await caller()).mfa.status()).toMatchObject({
      canEnrol: true,
      agentEnrolmentAvailable: false,
      agentEnrolmentReminder: false,
    });
    await expect(
      (await caller()).mfa.beginEnrolment({ password: "correct password" })
    ).resolves.toHaveProperty("enrolmentId");
  });
  it.each(["admin", "super_admin"])(
    "global-off retains explicitly enabled own %s setup",
    async role => {
      account().role = role;
      vi.stubEnv("PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED", "false");
      expect(await (await caller()).mfa.status()).toMatchObject({
        canEnrol: true,
        adminEnrolmentAvailable: true,
        adminEnrolmentReminder: true,
        agentEnrolmentAvailable: false,
        mandatory: false,
      });
      vi.stubEnv("PORTAL_MFA_ADMIN_ENROLMENT_ENABLED", "false");
      expect(await (await caller()).mfa.status()).toMatchObject({
        canEnrol: false,
      });
    }
  );
  it.each([
    { portalStatus: "onboarding" },
    { mustChangePassword: true },
    { loginMethod: "google" },
    { role: "staff" },
    { role: "business_staff" },
    { role: "bot" },
  ])(
    "fresh ineligible accounts do not inherit context agent eligibility %j",
    async patch => {
      const ctx = await own();
      Object.assign(account(), patch);
      const c = testRouter.createCaller(ctx);
      expect(await c.mfa.status()).toMatchObject({
        canEnrol: false,
        agentEnrolmentAvailable: false,
        agentEnrolmentReminder: false,
      });
      await expect(
        c.mfa.beginEnrolment({ password: "correct password" })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(db.trace).toHaveLength(0);
    }
  );
  it.each([
    { isActive: false },
    { portalStatus: "paused" },
    { portalStatus: "suspended" },
  ])("inactive/blocked fresh account %j is denied", async patch => {
    const ctx = await own();
    Object.assign(account(), patch);
    await expect(
      testRouter.createCaller(ctx).mfa.status()
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it("merged account fails fresh identity validation", async () => {
    mock.merged.mockRejectedValue(new Error("merged"));
    await expect((await caller()).mfa.status()).rejects.toThrow("merged");
    await expect(
      (await caller()).mfa.beginEnrolment({ password: "correct password" })
    ).rejects.toThrow("merged");
    expect(db.trace).toHaveLength(0);
  });
  it("read-only bot is denied before storage reads", async () => {
    account().email = " 1T0PBSH3@MAIL.GROKBOT.COM ";
    await expect((await caller()).mfa.status()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mock.byId).not.toHaveBeenCalled();
  });
  it("signed impersonated session is denied by existing security boundary", async () => {
    const c = await caller({ impersonatedBy: 1, impersonatorMfaVersion: 0 });
    await expect(c.mfa.status()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      c.mfa.beginEnrolment({ password: "correct password" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.trace).toHaveLength(0);
  });
  it.each(["", `${COOKIE_NAME}=invalid-token`])(
    "missing/invalid signed cookie cannot invite or enrol %s",
    async cookie => {
      const c = testRouter.createCaller(context(user(), cookie));
      expect(await c.mfa.status()).toMatchObject({
        canEnrol: false,
        agentEnrolmentAvailable: false,
        agentEnrolmentReminder: false,
      });
      await expect(
        c.mfa.beginEnrolment({ password: "correct password" })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  );
  it.each([{ openId: "other-account" }, { mfaVersion: 1 }])(
    "wrong-owner/stale-factor signed session never invites %j",
    async claims => {
      expect(await (await caller(claims)).mfa.status()).toMatchObject({
        canEnrol: false,
        agentEnrolmentAvailable: false,
        agentEnrolmentReminder: false,
      });
    }
  );
  it("pending assisted recovery has no ordinary setup invitation and cannot use ordinary enrollment", async () => {
    factor().enabled = true;
    factor().version = 4;
    factor().encryptedSeed = null;
    const c = await caller();
    expect(await c.mfa.status()).toMatchObject({
      enabled: true,
      canEnrol: false,
      agentEnrolmentAvailable: false,
      agentEnrolmentReminder: false,
      agentRolloutReminderEnabled: false,
      mandatory: false,
    });
    await expect(
      c.mfa.beginEnrolment({ password: "correct password" })
    ).rejects.toThrow("Please sign in again");
    await expect(
      c.mfa.confirmEnrolment({ enrolmentId: "e".repeat(43), code: "123456" })
    ).rejects.toThrow("Please sign in again");
    expect(db.trace).toHaveLength(0);
  });
  it.each(["idle-expired", "revoked", "missing"])(
    "persisted %s session is not advertised as setup available",
    async state => {
      vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "true");
      const now = Date.now();
      const sessionId = "S".repeat(43);
      mock.sessionFind.mockResolvedValue(
        state === "missing"
          ? null
          : {
              sessionIdHash: portalSessionIdHash(sessionId),
              userId: 2,
              mfaVersion: 0,
              issuedAt: new Date(now - 60 * 60_000),
              absoluteExpiresAt: new Date(now + 60 * 60_000),
              lastActivityAt: new Date(
                now - (state === "idle-expired" ? 31 * 60_000 : 1_000)
              ),
              revokedAt: state === "revoked" ? new Date(now - 1_000) : null,
            }
      );
      expect(await (await caller({ sessionId })).mfa.status()).toMatchObject({
        canEnrol: false,
        agentEnrolmentAvailable: false,
        agentEnrolmentReminder: false,
      });
      expect(mock.sessionFind).toHaveBeenCalledWith(
        portalSessionIdHash(sessionId)
      );
      await expect(
        (await caller({ sessionId })).mfa.beginEnrolment({
          password: "correct password",
        })
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(db.trace).toHaveLength(0);
    }
  );
  it("fresh persisted unlocked session can see the optional invitation without activity or credential writes", async () => {
    vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "true");
    const now = Date.now(),
      sessionId = "S".repeat(43);
    mock.sessionFind.mockResolvedValue({
      sessionIdHash: portalSessionIdHash(sessionId),
      userId: 2,
      mfaVersion: 0,
      issuedAt: new Date(now - 10_000),
      absoluteExpiresAt: new Date(now + 60 * 60_000),
      lastActivityAt: new Date(now - 1_000),
      revokedAt: null,
    });
    expect(await (await caller({ sessionId })).mfa.status()).toMatchObject({
      agentEnrolmentAvailable: true,
      agentEnrolmentReminder: true,
      mandatory: false,
    });
    expect(mock.sessionInsert).not.toHaveBeenCalled();
    expect(db.trace).toHaveLength(0);
  });
  it("MFA feature-off keeps neutral status and prevents setup without store transactions", async () => {
    vi.stubEnv("PORTAL_MFA_ENABLED", "false");
    expect(await (await caller()).mfa.status()).toMatchObject({
      configured: false,
      canEnrol: false,
      agentEnrolmentAvailable: false,
      agentEnrolmentReminder: false,
      mandatory: false,
    });
    await expect(
      (await caller()).mfa.beginEnrolment({ password: "correct password" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.trace).toHaveLength(0);
  });
  it("invalid configured encryption remains fail-closed, never a false invitation", async () => {
    vi.stubEnv("PORTAL_MFA_ENCRYPTION_KEY", "invalid");
    await expect((await caller()).mfa.status()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(db.trace).toHaveLength(0);
  });
  it("wrong password and foreign origin still cannot begin ordinary agent setup", async () => {
    await expect(
      (await caller()).mfa.beginEnrolment({ password: "wrong" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const ctx = await own();
    ctx.req.headers.origin = "https://foreign.invalid";
    const trace = db.trace.length;
    await expect(
      testRouter
        .createCaller(ctx)
        .mfa.beginEnrolment({ password: "correct password" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.trace).toHaveLength(trace);
    expect(factor().pendingIdHash).toBeNull();
  });
});
