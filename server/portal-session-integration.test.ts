import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { decodeJwt, SignJWT } from "jose";
import { COOKIE_NAME, ONE_YEAR_MS } from "../shared/const";
import type { PortalSessionRecord } from "./portal-session-store";
const mocks = vi.hoisted(() => ({
  byOpenId: vi.fn(),
  byId: vi.fn(),
  upsert: vi.fn(),
  merged: vi.fn(),
  state: vi.fn(),
  enabled: vi.fn(),
  insert: vi.fn(),
  find: vi.fn(),
  touch: vi.fn(),
  revoke: vi.fn(),
  readOnlySignIn: vi.fn(),
}));
vi.mock("./_core/env", () => ({
  ENV: {
    appId: "offline-session-integration",
    cookieSecret: "offline-session-tests-not-real-secrets-12345678",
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
  createMfaLoginChallenge: vi.fn(),
  cancelMfaLoginChallenge: vi.fn(),
}));
vi.mock("./portal-session-store", () => ({
  defaultPortalSessionStore: {
    insert: mocks.insert,
    find: mocks.find,
    touch: mocks.touch,
    revoke: mocks.revoke,
  },
}));
import { sdk } from "./_core/sdk";
import { portalSessionRouter } from "./portal-session-router";
import {
  portalSessionIdHash,
  revokeCurrentPortalSession,
  PORTAL_SESSION_MAX_MS,
} from "./portal-session-service";
import { issuePortalSession } from "./mfa-login";
const user = {
  id: 47,
  openId: "agent_offline_session",
  role: "admin",
  email: "offline@example.test",
  name: "Offline",
  isActive: true,
  portalStatus: "active",
} as any;
const start = new Date("2026-12-09T12:00:00.000Z");
let rows: Map<string, PortalSessionRecord>;
const req = (
  token?: string,
  origin: unknown = "https://portal.thejltgroup.co.uk"
) =>
  ({
    headers: {
      ...(token ? { cookie: `${COOKIE_NAME}=${token}` } : {}),
      origin,
    },
  }) as any;
const res = () =>
  ({ setHeader: vi.fn(), cookie: vi.fn(), clearCookie: vi.fn() }) as any;
const caller = (token?: string, account: any = user, origin?: unknown) => {
  const response = res();
  return {
    response,
    api: portalSessionRouter.createCaller({
      req: req(token, origin),
      res: response,
      user: account,
    }),
  };
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(start);
  vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "true");
  vi.stubEnv("NODE_ENV", "production");
  rows = new Map();
  mocks.byOpenId.mockResolvedValue(user);
  mocks.byId.mockResolvedValue({ ...user, id: 99, role: "super_admin" });
  mocks.state.mockResolvedValue({ enabled: false, version: 2 });
  mocks.enabled.mockReturnValue(true);
  mocks.insert.mockImplementation(async (row: PortalSessionRecord) => {
    rows.set(row.sessionIdHash, structuredClone(row));
  });
  mocks.find.mockImplementation(async (hash: string) =>
    structuredClone(rows.get(hash) ?? null)
  );
  mocks.touch.mockImplementation(
    async (row: PortalSessionRecord, date: Date) => {
      const current = rows.get(row.sessionIdHash);
      if (!current || current.revokedAt) return false;
      current.lastActivityAt = date;
      return true;
    }
  );
  mocks.revoke.mockImplementation(async (hash: string, date: Date) => {
    const row = rows.get(hash);
    if (row && !row.revokedAt) row.revokedAt = date;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
async function token(options = {}) {
  return sdk.createSessionToken(user.openId, { name: user.name, ...options });
}

describe("enabled persisted sessions through actual SDK and router", () => {
  it("signs random session ID only after SQL insertion, capping long expiry", async () => {
    const jwt = await token({ expiresInMs: ONE_YEAR_MS });
    const claims = decodeJwt(jwt);
    expect(claims.sessionId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Number(claims.exp) - Number(claims.iat)).toBe(
      PORTAL_SESSION_MAX_MS / 1000
    );
    expect(mocks.insert).toHaveBeenCalledTimes(1);
    expect(rows.has(portalSessionIdHash(claims.sessionId as string))).toBe(
      true
    );
    await expect(sdk.authenticateRequest(req(jwt))).resolves.toBe(user);
    expect(mocks.touch).not.toHaveBeenCalled();
  });
  it("does not return JWT or cookie on insert failure and exposes no SQL credentials", async () => {
    mocks.insert.mockRejectedValue(
      new Error("SQL private token=do-not-return")
    );
    await expect(token()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Session verification is temporarily unavailable. Please try again.",
    });
    const response = res();
    await expect(
      issuePortalSession(user, req(), response, 2)
    ).rejects.toThrow();
    expect(response.cookie).not.toHaveBeenCalled();
  });
  it("checks persisted row on every SDK request but never renews from reads or status", async () => {
    const jwt = await token();
    for (let i = 0; i < 3; i++) await sdk.authenticateRequest(req(jwt));
    const c = caller(jwt);
    const result = await c.api.status();
    expect(result).toEqual({
      controlsEnabled: true,
      authenticated: true,
      serverNow: start,
      expiresAt: new Date(start.getTime() + PORTAL_SESSION_MAX_MS),
      idleExpiresAt: new Date(start.getTime() + 15 * 60_000),
      idleMinutes: 15,
    });
    expect(c.response.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "no-store"
    );
    expect(mocks.find).toHaveBeenCalledTimes(4);
    expect(mocks.touch).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("sessionId");
  });
  it.each(["missing", "revoked", "idle"])(
    "SDK rejects %s row before normal account bookkeeping",
    async reason => {
      const jwt = await token();
      const hash = portalSessionIdHash(decodeJwt(jwt).sessionId as string);
      if (reason === "missing") rows.delete(hash);
      if (reason === "revoked") rows.get(hash)!.revokedAt = start;
      if (reason === "idle")
        vi.setSystemTime(new Date(start.getTime() + 15 * 60_000));
      await expect(sdk.authenticateRequest(req(jwt))).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect(mocks.upsert).not.toHaveBeenCalled();
      expect(mocks.touch).not.toHaveBeenCalled();
    }
  );
  it("rejects deleted account without OAuth resurrection or upsert even when MFA off", async () => {
    const jwt = await token();
    mocks.enabled.mockReturnValue(false);
    mocks.byOpenId.mockResolvedValue(null);
    const provider = vi.spyOn(sdk, "getUserInfoWithJwt");
    await expect(sdk.authenticateRequest(req(jwt))).rejects.toThrow(
      "User not found"
    );
    expect(provider).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
    provider.mockRestore();
  });
  it("never adopts an old signed cookie when on, but preserves it when controls are off", async () => {
    const jwt = await new SignJWT({
      openId: user.openId,
      appId: "offline-session-integration",
      name: "Offline",
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(
        new TextEncoder().encode(
          "offline-session-tests-not-real-secrets-12345678"
        )
      );
    mocks.state.mockResolvedValue({ enabled: false, version: 0 });
    await expect(sdk.authenticateRequest(req(jwt))).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "false");
    await expect(sdk.authenticateRequest(req(jwt))).resolves.toBe(user);
    expect(mocks.find).not.toHaveBeenCalled();
  });
  it("retains current MFA version proof and actor locks on enabled persisted sessions", async () => {
    const jwt = await token();
    mocks.state.mockResolvedValue({ enabled: true, version: 3 });
    await expect(sdk.authenticateRequest(req(jwt))).rejects.toThrow(
      "two-factor"
    );
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
  it("honors impersonation 4h max and verifies active super-admin and MFA version", async () => {
    const jwt = await token({
      expiresInMs: 4 * 60 * 60_000,
      impersonatedBy: 99,
      impersonatorMfaVersion: 2,
    });
    const claims = decodeJwt(jwt);
    expect(Number(claims.exp) - Number(claims.iat)).toBe(4 * 60 * 60);
    await expect(sdk.authenticateRequest(req(jwt))).resolves.toBe(user);
    expect(mocks.merged).toHaveBeenCalledWith(99);
    mocks.byId.mockResolvedValue({ ...user, id: 99, role: "admin" });
    await expect(sdk.authenticateRequest(req(jwt))).rejects.toThrow(
      "administrator"
    );
  });
  it("explicit same-origin activity renews inactivity only with current SDK reauthentication", async () => {
    const jwt = await token();
    vi.setSystemTime(new Date(start.getTime() + 40_000));
    const c = caller(jwt);
    const result = await c.api.activity();
    expect(result.idleExpiresAt).toEqual(
      new Date(start.getTime() + 40_000 + 15 * 60_000)
    );
    expect(result.expiresAt).toEqual(
      new Date(start.getTime() + PORTAL_SESSION_MAX_MS)
    );
    expect(mocks.touch).toHaveBeenCalledTimes(1);
    expect(c.response.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "no-store"
    );
  });
  it.each(["https://evil.invalid", "null", ""])(
    "rejects activity Origin %s without touching",
    async origin => {
      const jwt = await token();
      vi.setSystemTime(new Date(start.getTime() + 40_000));
      await expect(
        caller(jwt, user, origin).api.activity()
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mocks.touch).not.toHaveBeenCalled();
    }
  );
  it("rejects anonymous activity with no-store and status anonymous exact contract", async () => {
    const c = caller(undefined, null);
    expect(await c.api.status()).toEqual({
      controlsEnabled: true,
      authenticated: false,
      serverNow: start,
      expiresAt: null,
      idleExpiresAt: null,
      idleMinutes: null,
    });
    await expect(c.api.activity()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(c.response.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "no-store"
    );
  });
  it("logout revokes an idle-expired current signed row without authenticated context", async () => {
    const jwt = await token();
    vi.setSystemTime(new Date(start.getTime() + 15 * 60_000));
    await revokeCurrentPortalSession(req(jwt));
    expect(
      rows.get(portalSessionIdHash(decodeJwt(jwt).sessionId as string))!
        .revokedAt
    ).not.toBeNull();
    await expect(sdk.authenticateRequest(req(jwt))).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });
  it("bot retains one-year issuance and existing auth bookkeeping, with no session SQL", async () => {
    const bot = { ...user, email: "1t0pbsh3@mail.grokbot.com" };
    mocks.byOpenId.mockResolvedValue(bot);
    const jwt = await token();
    const claims = decodeJwt(jwt);
    expect(claims.sessionId).toBeUndefined();
    expect(Number(claims.exp) - Number(claims.iat)).toBe(ONE_YEAR_MS / 1000);
    await expect(sdk.authenticateRequest(req(jwt))).resolves.toBe(bot);
    expect(mocks.readOnlySignIn).toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.find).not.toHaveBeenCalled();
  });
  it("verified synthetic cron still uses provider task UID and no persisted session lookup", async () => {
    const jwt = await sdk.signSession({
      openId: "cron_offline",
      appId: "offline-session-integration",
      name: "Cron",
    });
    const provider = vi
      .spyOn(sdk, "getUserInfoWithJwt")
      .mockResolvedValue({
        openId: "cron_offline",
        taskUid: "offline-task",
      } as any);
    await expect(sdk.authenticateRequest(req(jwt))).resolves.toMatchObject({
      id: -1,
      isCron: true,
      taskUid: "offline-task",
    });
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.find).not.toHaveBeenCalled();
    provider.mockRestore();
  });
  it("off password cookie flags and duration remain unchanged; on human expiry is capped", async () => {
    vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "false");
    const old = res();
    await issuePortalSession(user, req(), old, 2, false, true);
    expect(old.cookie.mock.calls[0][2].maxAge).toBe(ONE_YEAR_MS);
    expect(decodeJwt(old.cookie.mock.calls[0][1]).sessionId).toBeUndefined();
    vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "true");
    const fresh = res();
    await issuePortalSession(user, req(), fresh, 2, false, true);
    expect(fresh.cookie.mock.calls[0][2].maxAge).toBe(PORTAL_SESSION_MAX_MS);
    expect(decodeJwt(fresh.cookie.mock.calls[0][1]).sessionId).toMatch(
      /^[A-Za-z0-9_-]{43}$/
    );
  });
});
