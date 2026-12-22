import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_NAME } from "../shared/const";
import type { PortalSessionRecord } from "./portal-session-store";

const mocks = vi.hoisted(() => ({
  byOpenId: vi.fn(), byId: vi.fn(), upsert: vi.fn(), merged: vi.fn(),
  state: vi.fn(), enabled: vi.fn(), insert: vi.fn(), find: vi.fn(),
  touch: vi.fn(), revoke: vi.fn(), readOnlySignIn: vi.fn(),
}));
vi.mock("./_core/env", () => ({ ENV: {
  appId: "offline-context-regression",
  cookieSecret: "offline-context-regression-not-real-secrets-12345678",
  oAuthServerUrl: "https://auth.invalid", isProduction: true,
} }));
vi.mock("./db", () => ({
  getUserByOpenId: mocks.byOpenId, getUserById: mocks.byId, upsertUser: mocks.upsert,
}));
vi.mock("./agent-merge-identity", () => ({ assertAgentNotMerged: mocks.merged }));
vi.mock("./read-only-sign-in", () => ({ updateReadOnlyLastSignIn: mocks.readOnlySignIn }));
vi.mock("./mfa-service", () => ({
  readMfaState: mocks.state, mfaFeatureEnabled: mocks.enabled,
  createMfaLoginChallenge: vi.fn(), cancelMfaLoginChallenge: vi.fn(),
}));
vi.mock("./portal-session-store", () => ({ defaultPortalSessionStore: {
  insert: mocks.insert, find: mocks.find, touch: mocks.touch, revoke: mocks.revoke,
} }));

import { sdk } from "./_core/sdk";
import { createContext } from "./_core/context";
import { router } from "./_core/trpc";
import { portalSessionRouter } from "./portal-session-router";
import { portalSessionIdHash } from "./portal-session-service";

const api = router({ portalSession: portalSessionRouter });
const user = { id: 47, openId: "agent_offline_context", role: "admin",
  email: "offline@example.test", name: "Offline", isActive: true,
  portalStatus: "active" } as any;
let rows: Map<string, PortalSessionRecord>;
const start = new Date("2026-12-22T10:00:00Z");

beforeEach(() => {
  vi.resetAllMocks(); vi.useFakeTimers(); vi.setSystemTime(start);
  vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "true");
  vi.stubEnv("NODE_ENV", "production"); rows = new Map();
  mocks.byOpenId.mockResolvedValue(user);
  mocks.byId.mockResolvedValue(user);
  mocks.state.mockResolvedValue({ enabled: false, version: 2 });
  mocks.enabled.mockReturnValue(true);
  mocks.insert.mockImplementation(async (row: PortalSessionRecord) => {
    rows.set(row.sessionIdHash, structuredClone(row));
  });
  mocks.find.mockImplementation(async (hash: string) => structuredClone(rows.get(hash) ?? null));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function request() {
  const token = await sdk.createSessionToken(user.openId, { name: user.name });
  const opts = { req: { headers: { cookie: `${COOKIE_NAME}=${token}`,
    origin: "https://portal.thejltgroup.co.uk" } },
    res: { setHeader: vi.fn(), cookie: vi.fn(), clearCookie: vi.fn() } } as any;
  return { token, opts };
}

const unavailable = { code: "INTERNAL_SERVER_ERROR", message: "Authentication temporarily unavailable. Please retry." };

describe("real SDK, context and root session router availability", () => {
  it("keeps a valid persisted session authenticated through the real context and router", async () => {
    const { opts } = await request();
    const ctx = await createContext(opts);
    expect(ctx.user).toBe(user);
    expect(ctx.authenticationUnavailable).toBeUndefined();
    await expect(api.createCaller(ctx).portalSession.status()).resolves.toMatchObject({
      controlsEnabled: true, authenticated: true,
    });
  });
  it("returns safe unavailability, not a logged-out status, after transient user lookup failure", async () => {
    const { token, opts } = await request();
    expect(await sdk.verifySession(token)).not.toBeNull();
    mocks.byOpenId.mockRejectedValueOnce(new Error("PRIVATE synthetic database details"));
    const ctx = await createContext(opts);
    expect(ctx.user).toBeNull();
    expect(ctx.authenticationUnavailable).toBe(true);
    await expect(api.createCaller(ctx).portalSession.status()).rejects.toMatchObject(unavailable);
    await expect(api.createCaller(ctx).portalSession.activity()).rejects.toMatchObject(unavailable);
    expect([...rows.values()][0].revokedAt).toBeNull();
  });
  it("returns safe unavailability after failed post-authentication bookkeeping without authorizing a user", async () => {
    const { opts } = await request();
    mocks.upsert.mockRejectedValueOnce(new Error("PRIVATE synthetic user-row lock timeout"));
    const ctx = await createContext(opts);
    expect(mocks.find).toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalled();
    expect(ctx.user).toBeNull();
    expect(ctx.authenticationUnavailable).toBe(true);
    await expect(api.createCaller(ctx).portalSession.status()).rejects.toMatchObject(unavailable);
    await expect(api.createCaller(ctx).portalSession.activity()).rejects.toMatchObject(unavailable);
    expect([...rows.values()][0].revokedAt).toBeNull();
  });
  it("requires fresh successful authentication after temporary failure and does not create or extend a session", async () => {
    const { opts } = await request();
    mocks.byOpenId.mockRejectedValueOnce(new Error("Synthetic temporary failure"));
    const first = await createContext(opts);
    await expect(api.createCaller(first).portalSession.status()).rejects.toMatchObject(unavailable);
    const before = structuredClone([...rows.values()][0]);
    const fresh = await createContext(opts);
    expect(fresh.user).toBe(user);
    await expect(api.createCaller(fresh).portalSession.status()).resolves.toMatchObject({ authenticated: true });
    expect([...rows.values()][0]).toEqual(before);
    expect(mocks.touch).not.toHaveBeenCalled();
    expect(mocks.insert).toHaveBeenCalledOnce();
  });
  it("preserves safe INTERNAL_SERVER_ERROR for session-storage failure through actual SDK/context", async () => {
    const { opts } = await request();
    mocks.find.mockRejectedValueOnce(new Error("PRIVATE temporary session store failure"));
    const ctx = await createContext(opts);
    expect(ctx.user).toBeNull();
    expect(ctx.authenticationUnavailable).toBe(true);
    await expect(api.createCaller(ctx).portalSession.status()).rejects.toMatchObject(unavailable);
  });
  it("keeps genuine session revocation unauthenticated, not temporarily unavailable", async () => {
    const { token, opts } = await request();
    const claims = await sdk.verifySession(token);
    rows.get(portalSessionIdHash(claims!.sessionId!))!.revokedAt = new Date();
    const ctx = await createContext(opts);
    expect(ctx.user).toBeNull();
    expect(ctx.authenticationUnavailable).toBeUndefined();
    await expect(api.createCaller(ctx).portalSession.status()).resolves.toMatchObject({ authenticated: false });
    await expect(api.createCaller(ctx).portalSession.activity()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it("keeps genuine inactivity expiry unauthenticated and never revives the stored row", async () => {
    const { opts } = await request();
    vi.setSystemTime(new Date(start.getTime() + 61 * 60_000));
    const ctx = await createContext(opts);
    expect(ctx.user).toBeNull();
    expect(ctx.authenticationUnavailable).toBeUndefined();
    await expect(api.createCaller(ctx).portalSession.status()).resolves.toMatchObject({ authenticated: false });
    expect(mocks.touch).not.toHaveBeenCalled();
  });
  it("keeps genuinely missing cookies unauthenticated", async () => {
    const { opts } = await request(); opts.req.headers.cookie = "";
    const ctx = await createContext(opts);
    expect(ctx.user).toBeNull();
    expect(ctx.authenticationUnavailable).toBeUndefined();
    await expect(api.createCaller(ctx).portalSession.status()).resolves.toMatchObject({ authenticated: false });
  });
});
