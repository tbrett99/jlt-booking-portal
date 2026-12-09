import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPortalSessionService,
  portalSessionControlsEnabled,
  portalSessionIdHash,
  PORTAL_SESSION_MAX_MS,
} from "./portal-session-service";
import type {
  PortalSessionRecord,
  PortalSessionStore,
} from "./portal-session-store";

const ID = "x".repeat(43);
const start = new Date("2026-12-09T12:00:00.250Z");
const user = {
  id: 47,
  openId: "agent_session_test",
  email: "offline@example.test",
  role: "admin",
  isActive: true,
  portalStatus: "active",
} as const;
const session = {
  sessionId: ID,
  openId: user.openId,
  appId: "offline",
  name: "Offline",
  mfaVersion: 2,
};
function fixture(on = true) {
  let time = start.getTime();
  let record: PortalSessionRecord | null = null;
  const store: PortalSessionStore = {
    insert: vi.fn(async row => {
      record = structuredClone(row);
    }),
    find: vi.fn(async () => structuredClone(record)),
    touch: vi.fn(async (row, date, idle) => {
      if (
        !record ||
        record.revokedAt ||
        record.lastActivityAt.getTime() !== row.lastActivityAt.getTime() ||
        date >= record.absoluteExpiresAt ||
        date.getTime() >= record.lastActivityAt.getTime() + idle * 60_000
      )
        return false;
      record.lastActivityAt = date;
      return true;
    }),
    revoke: vi.fn(async (_hash, date) => {
      if (record && !record.revokedAt) record.revokedAt = date;
    }),
  };
  const service = createPortalSessionService({
    store,
    enabled: () => on,
    now: () => new Date(time),
    randomId: () => ID,
  });
  return {
    store,
    service,
    get row() {
      return record!;
    },
    set row(value: PortalSessionRecord) {
      record = value;
    },
    advance(ms: number) {
      time += ms;
    },
  };
}

beforeEach(() => vi.unstubAllEnvs());
describe("server-authoritative session service", () => {
  it("is default-off with only explicit lowercase true opting in", () => {
    vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "");
    expect(portalSessionControlsEnabled()).toBe(false);
    vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "TRUE");
    expect(portalSessionControlsEnabled()).toBe(false);
    vi.stubEnv("PORTAL_SESSION_CONTROLS_ENABLED", "true");
    expect(portalSessionControlsEnabled()).toBe(true);
  });
  it("persists hash only before issuance and fixes a 12h maximum matching whole-second JWT", async () => {
    const f = fixture();
    const issued = await f.service.issue(user, 2, PORTAL_SESSION_MAX_MS * 3);
    expect(issued!.sessionId).toBe(ID);
    expect(f.row).toMatchObject({
      userId: 47,
      mfaVersion: 2,
      sessionIdHash: portalSessionIdHash(ID),
      issuedAt: start,
      lastActivityAt: start,
      revokedAt: null,
    });
    expect(f.row.absoluteExpiresAt.getTime()).toBe(
      Math.floor((start.getTime() + PORTAL_SESSION_MAX_MS) / 1000) * 1000
    );
    expect(JSON.stringify(f.row)).not.toContain(ID);
  });
  it("honors shorter impersonation/caller lifetimes", async () => {
    const f = fixture();
    await f.service.issue(user, 2, 4 * 60 * 60 * 1000);
    expect(
      f.row.absoluteExpiresAt.getTime() - start.getTime()
    ).toBeLessThanOrEqual(4 * 60 * 60 * 1000);
  });
  it.each([NaN, Infinity, 0, -1])(
    "rejects invalid requested expiry %s",
    async duration => {
      const f = fixture();
      await expect(f.service.issue(user, 2, duration)).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect(f.store.insert).not.toHaveBeenCalled();
    }
  );
  it("never consults the store for disabled, read-only bot or verified synthetic cron", async () => {
    for (const [on, account] of [
      [false, user],
      [true, { ...user, email: "1t0pbsh3@mail.grokbot.com" }],
      [true, { ...user, id: -1, isCron: true }],
    ] as const) {
      const f = fixture(on);
      expect(await f.service.issue(account, 2)).toBeNull();
      await f.service.assertAuthenticated(account, {
        ...session,
        sessionId: undefined,
      });
      expect(await f.service.status(account, session)).toEqual({
        controlsEnabled: false,
        authenticated: true,
        serverNow: start,
        expiresAt: null,
        idleExpiresAt: null,
        idleMinutes: null,
      });
      expect(f.store.find).not.toHaveBeenCalled();
      expect(f.store.insert).not.toHaveBeenCalled();
    }
  });
  it("returns exact anonymous DTO without identifiers or dates", async () => {
    const f = fixture();
    expect(await f.service.status(null, null)).toEqual({
      controlsEnabled: true,
      authenticated: false,
      serverNow: start,
      expiresAt: null,
      idleExpiresAt: null,
      idleMinutes: null,
    });
  });
  it("polling never renews, explicit activity throttles and never extends absolute lifetime", async () => {
    const f = fixture();
    await f.service.issue(user, 2);
    const expiry = f.row.absoluteExpiresAt;
    f.advance(10_000);
    await f.service.assertAuthenticated(user, session);
    await f.service.status(user, session);
    await f.service.activity(user, session);
    expect(f.store.touch).not.toHaveBeenCalled();
    expect(f.row.lastActivityAt).toEqual(start);
    f.advance(30_000);
    const status = await f.service.activity(user, session);
    expect(f.store.touch).toHaveBeenCalledTimes(1);
    expect(f.row.lastActivityAt.getTime()).toBe(start.getTime() + 40_000);
    expect(status.idleExpiresAt!.getTime()).toBe(
      f.row.lastActivityAt.getTime() + 60 * 60_000
    );
    expect(f.row.absoluteExpiresAt).toEqual(expiry);
  });
  it("uses the account's current role, not a JWT role, on every check", async () => {
    const f = fixture();
    await f.service.issue(user, 2);
    f.advance(35 * 60_000);
    await expect(
      f.service.assertAuthenticated(user, session)
    ).resolves.toBeUndefined();
    const staff = { ...user, role: "agent" as const };
    await expect(
      f.service.assertAuthenticated(staff, session)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect((await f.service.status(user, session)).idleMinutes).toBe(60);
    expect((await f.service.status(staff, session)).authenticated).toBe(false);
  });
  it("uses 60 minutes for an administrator impersonating an agent and retains shorter absolute limit", async () => {
    const f = fixture();
    const agent = { ...user, role: "agent" as const };
    const impersonation = {
      ...session,
      impersonatedBy: 99,
      impersonatorMfaVersion: 2,
    };
    await f.service.issue(agent, 2, 4 * 60 * 60_000);
    expect((await f.service.status(agent, impersonation)).idleMinutes).toBe(60);
    const absolute = f.row.absoluteExpiresAt;
    f.advance(40_000);
    expect((await f.service.activity(agent, impersonation)).idleMinutes).toBe(
      60
    );
    expect(f.store.touch).toHaveBeenCalledWith(
      expect.any(Object),
      expect.any(Date),
      60
    );
    expect(f.row.absoluteExpiresAt).toEqual(absolute);
    f.advance(60 * 60_000);
    await expect(
      f.service.assertAuthenticated(agent, impersonation)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it.each(["admin", "super_admin", "agent"] as const)(
    "expires exactly at inactivity boundary for %s",
    async role => {
      const f = fixture();
      const account = { ...user, role };
      await f.service.issue(account, 2);
      f.advance((role === "agent" ? 30 : 60) * 60_000);
      await expect(f.service.activity(account, session)).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect(f.store.touch).not.toHaveBeenCalled();
      expect((await f.service.status(account, session)).authenticated).toBe(
        false
      );
    }
  );
  it("absolute expiry cannot be resurrected by activity, including recent prior activity", async () => {
    const f = fixture();
    await f.service.issue(user, 2, 60_000);
    f.advance(59_750);
    await expect(f.service.activity(user, session)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(f.store.touch).not.toHaveBeenCalled();
  });
  it.each([
    ["missing ID", { ...session, sessionId: undefined }],
    ["invalid ID", { ...session, sessionId: "short" }],
    ["mismatched account", { ...session, openId: "another_account" }],
    ["mismatched version", { ...session, mfaVersion: 3 }],
  ])("rejects %s without adopting legacy sessions", async (_label, claims) => {
    const f = fixture();
    await f.service.issue(user, 2);
    await expect(
      f.service.assertAuthenticated(user, claims)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it.each([
    "missing",
    "user",
    "hash",
    "revoked",
    "future",
    "oversize",
    "activity",
  ])("rejects %s persisted row", async defect => {
    const f = fixture();
    await f.service.issue(user, 2);
    if (defect === "missing") vi.mocked(f.store.find).mockResolvedValue(null);
    if (defect === "user") f.row.userId = 99;
    if (defect === "hash") f.row.sessionIdHash = "b".repeat(64);
    if (defect === "revoked") f.row.revokedAt = start;
    if (defect === "future") f.row.issuedAt = new Date(start.getTime() + 1);
    if (defect === "oversize")
      f.row.absoluteExpiresAt = new Date(
        start.getTime() + PORTAL_SESSION_MAX_MS + 1
      );
    if (defect === "activity")
      f.row.lastActivityAt = new Date(start.getTime() + 1);
    await expect(
      f.service.assertAuthenticated(user, session)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await f.service.status(user, session)).toMatchObject({
      authenticated: false,
      expiresAt: null,
      idleExpiresAt: null,
    });
  });
  it("current inactive/blocked users are rejected even with valid persisted rows", async () => {
    const f = fixture();
    await f.service.issue(user, 2);
    await expect(
      f.service.assertAuthenticated({ ...user, isActive: false }, session)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      f.service.assertAuthenticated(
        { ...user, portalStatus: "suspended" },
        session
      )
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it("concurrent revoke winning touch CAS cannot revive or authenticate", async () => {
    const f = fixture();
    await f.service.issue(user, 2);
    f.advance(40_000);
    vi.mocked(f.store.touch).mockImplementation(async () => {
      f.row.revokedAt = new Date();
      return false;
    });
    await expect(f.service.activity(user, session)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });
  it("concurrent newer activity winning CAS stays monotonic", async () => {
    const f = fixture();
    await f.service.issue(user, 2);
    f.advance(40_000);
    vi.mocked(f.store.touch).mockImplementation(async (_row, date) => {
      f.row.lastActivityAt = date;
      return false;
    });
    expect((await f.service.activity(user, session)).authenticated).toBe(true);
  });
  it("time crossing expiry during storage does not renew", async () => {
    const f = fixture();
    await f.service.issue(user, 2);
    f.advance(59 * 60_000);
    vi.mocked(f.store.find).mockImplementation(async () => {
      f.advance(60_000);
      return structuredClone(f.row);
    });
    await expect(f.service.activity(user, session)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(f.store.touch).not.toHaveBeenCalled();
  });
  it.each(["assert", "status"])(
    "delayed find crossing idle expiry is rejected by %s using fresh clock",
    async operation => {
      const f = fixture();
      await f.service.issue(user, 2);
      f.advance(59 * 60_000);
      vi.mocked(f.store.find).mockImplementation(async () => {
        f.advance(60_000);
        return structuredClone(f.row);
      });
      if (operation === "assert")
        await expect(
          f.service.assertAuthenticated(user, session)
        ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      else
        expect(await f.service.status(user, session)).toMatchObject({
          authenticated: false,
          serverNow: new Date(start.getTime() + 60 * 60_000),
          expiresAt: null,
        });
    }
  );
  it("queued touch denied by database-time CAS cannot renew or return authenticated status", async () => {
    const f = fixture();
    await f.service.issue(user, 2);
    f.advance(59 * 60_000);
    vi.mocked(f.store.touch).mockImplementation(async () => {
      f.advance(60_000);
      return false;
    });
    await expect(f.service.activity(user, session)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(f.row.lastActivityAt).toEqual(start);
  });
  it("revoke is persisted idempotently and never clears prior revocation", async () => {
    const f = fixture();
    await f.service.issue(user, 2);
    await f.service.revoke(session);
    const revoked = f.row.revokedAt;
    f.advance(60_000);
    await f.service.revoke(session);
    expect(f.row.revokedAt).toEqual(revoked);
    await expect(f.service.activity(user, session)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });
  it("storage/schema errors fail closed with a fixed non-secret error", async () => {
    const f = fixture();
    vi.mocked(f.store.find).mockRejectedValue(
      new Error("ER_NO_SUCH_TABLE token=never-expose")
    );
    await expect(
      f.service.assertAuthenticated(user, session)
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Session verification is temporarily unavailable. Please try again.",
    });
    vi.mocked(f.store.insert).mockRejectedValue(new Error("private SQL"));
    await expect(f.service.issue(user, 2)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });
});
