import { describe, expect, it, vi } from "vitest";
import type { PortalSession } from "./mfa-session";
import {
  createPortalSessionService,
  PORTAL_SESSION_MAX_MS,
} from "./portal-session-service";
import type {
  PortalSessionRecord,
  PortalSessionStore,
} from "./portal-session-store";

const MINUTE = 60_000;
const start = new Date("2026-12-09T12:00:00.000Z");
const user = {
  id: 47,
  openId: "admin60_offline",
  email: "admin60@example.test",
  role: "admin",
  isActive: true,
  portalStatus: "active",
} as const;
const session: PortalSession = {
  sessionId: "a".repeat(43),
  openId: user.openId,
  appId: "offline",
  name: "Admin60",
  mfaVersion: 2,
};

function fixture() {
  let time = start.getTime();
  let record: PortalSessionRecord | null = null;
  const store: PortalSessionStore = {
    insert: vi.fn(async row => {
      record = structuredClone(row);
    }),
    find: vi.fn(async hash =>
      record?.sessionIdHash === hash ? structuredClone(record) : null
    ),
    touch: vi.fn(async (observed, date, idleMinutes) => {
      if (
        !record ||
        record.revokedAt !== null ||
        record.sessionIdHash !== observed.sessionIdHash ||
        record.userId !== observed.userId ||
        record.mfaVersion !== observed.mfaVersion ||
        record.issuedAt.getTime() !== observed.issuedAt.getTime() ||
        record.absoluteExpiresAt.getTime() !==
          observed.absoluteExpiresAt.getTime() ||
        record.lastActivityAt.getTime() !== observed.lastActivityAt.getTime() ||
        date >= record.absoluteExpiresAt ||
        date.getTime() >=
          record.lastActivityAt.getTime() + idleMinutes * MINUTE ||
        date <= record.lastActivityAt
      )
        return false;
      record.lastActivityAt = new Date(date);
      return true;
    }),
    revoke: vi.fn(async (hash, date) => {
      if (record?.sessionIdHash === hash && record.revokedAt === null)
        record.revokedAt = new Date(date);
    }),
  };
  return {
    store,
    service: createPortalSessionService({
      store,
      enabled: () => true,
      now: () => new Date(time),
      randomId: () => session.sessionId!,
    }),
    at(elapsed: number) {
      time = start.getTime() + elapsed;
    },
    get row() {
      return record!;
    },
  };
}

describe("admin60 inactivity policy regressions", () => {
  it.each(["admin", "super_admin"] as const)(
    "%s survives idle 15m, 30m and 59:59 but rejects exactly 60m without read renewal",
    async role => {
      const f = fixture();
      const account = { ...user, role };
      await f.service.issue(account, 2);
      for (const elapsed of [15 * MINUTE, 30 * MINUTE, 60 * MINUTE - 1000]) {
        f.at(elapsed);
        await expect(
          f.service.assertAuthenticated(account, session)
        ).resolves.toBeUndefined();
        expect(await f.service.status(account, session)).toMatchObject({
          authenticated: true,
          idleMinutes: 60,
          idleExpiresAt: new Date(start.getTime() + 60 * MINUTE),
        });
      }
      expect(f.row.lastActivityAt).toEqual(start);
      expect(f.store.touch).not.toHaveBeenCalled();
      f.at(60 * MINUTE);
      await expect(
        f.service.assertAuthenticated(account, session)
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect((await f.service.status(account, session)).authenticated).toBe(
        false
      );
    }
  );

  it.each(["admin", "super_admin"] as const)(
    "%s activity at and after 60m cannot revive the expired row",
    async role => {
      const f = fixture();
      const account = { ...user, role };
      await f.service.issue(account, 2);
      const original = structuredClone(f.row);
      for (const elapsed of [60 * MINUTE, 61 * MINUTE]) {
        f.at(elapsed);
        await expect(
          f.service.activity(account, session)
        ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
        expect((await f.service.status(account, session)).authenticated).toBe(
          false
        );
      }
      expect(f.store.touch).not.toHaveBeenCalled();
      expect(f.row).toEqual(original);
    }
  );

  it("agent survives 29:59 but still expires at exactly 30m", async () => {
    const f = fixture();
    const agent = { ...user, role: "agent" as const };
    await f.service.issue(agent, 2);
    f.at(30 * MINUTE - 1000);
    expect(await f.service.status(agent, session)).toMatchObject({
      authenticated: true,
      idleMinutes: 30,
      idleExpiresAt: new Date(start.getTime() + 30 * MINUTE),
    });
    f.at(30 * MINUTE);
    await expect(f.service.activity(agent, session)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(f.store.touch).not.toHaveBeenCalled();
    expect(f.row.lastActivityAt).toEqual(start);
  });

  it.each(["admin", "super_admin"] as const)(
    "%s renewed activity still stops at the fixed 12h maximum",
    async role => {
      const f = fixture();
      const account = { ...user, role };
      await f.service.issue(account, 2, PORTAL_SESSION_MAX_MS * 2);
      const absolute = new Date(start.getTime() + PORTAL_SESSION_MAX_MS);
      for (
        let elapsed = 59 * MINUTE;
        elapsed < PORTAL_SESSION_MAX_MS;
        elapsed += 59 * MINUTE
      ) {
        f.at(elapsed);
        expect((await f.service.activity(account, session)).authenticated).toBe(
          true
        );
        expect(f.row.absoluteExpiresAt).toEqual(absolute);
      }
      f.at(PORTAL_SESSION_MAX_MS - 1000);
      expect(await f.service.status(account, session)).toMatchObject({
        authenticated: true,
        idleMinutes: 60,
        expiresAt: absolute,
        idleExpiresAt: absolute,
      });
      const lastActivity = new Date(f.row.lastActivityAt);
      const touches = vi.mocked(f.store.touch).mock.calls.length;
      f.at(PORTAL_SESSION_MAX_MS);
      await expect(f.service.activity(account, session)).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect(f.store.touch).toHaveBeenCalledTimes(touches);
      expect(f.row.lastActivityAt).toEqual(lastActivity);
      expect(f.row.absoluteExpiresAt).toEqual(absolute);
    }
  );

  it("promotion and downgrade use the current role on the same unchanged session row", async () => {
    const f = fixture();
    const agent = { ...user, role: "agent" as const };
    const promoted = { ...user, role: "super_admin" as const };
    await f.service.issue(agent, 2);
    const original = structuredClone(f.row);
    f.at(35 * MINUTE);
    expect(await f.service.status(promoted, session)).toMatchObject({
      authenticated: true,
      idleMinutes: 60,
      idleExpiresAt: new Date(start.getTime() + 60 * MINUTE),
    });
    await expect(
      f.service.assertAuthenticated(promoted, session)
    ).resolves.toBeUndefined();
    await expect(
      f.service.assertAuthenticated(agent, session)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(f.store.touch).not.toHaveBeenCalled();
    expect(f.row).toEqual(original);
  });

  it("impersonating admin gets 60m inactivity while renewed activity cannot exceed the original 4h", async () => {
    const f = fixture();
    const agent = { ...user, role: "agent" as const };
    const impersonation = {
      ...session,
      impersonatedBy: 99,
      impersonatorMfaVersion: 2,
    };
    const fourHours = 4 * 60 * MINUTE;
    await f.service.issue(agent, 2, fourHours);
    const absolute = new Date(start.getTime() + fourHours);
    for (const elapsed of [15 * MINUTE, 30 * MINUTE, 60 * MINUTE - 1000]) {
      f.at(elapsed);
      expect(await f.service.status(agent, impersonation)).toMatchObject({
        authenticated: true,
        idleMinutes: 60,
        expiresAt: absolute,
      });
    }
    for (
      let elapsed = 59 * MINUTE + 59_000;
      elapsed < fourHours;
      elapsed += 59 * MINUTE + 59_000
    ) {
      f.at(elapsed);
      expect(
        (await f.service.activity(agent, impersonation)).authenticated
      ).toBe(true);
      expect(f.store.touch).toHaveBeenLastCalledWith(
        expect.any(Object),
        new Date(start.getTime() + elapsed),
        60
      );
    }
    f.at(fourHours - 1000);
    expect(await f.service.status(agent, impersonation)).toMatchObject({
      authenticated: true,
      idleMinutes: 60,
      expiresAt: absolute,
      idleExpiresAt: absolute,
    });
    const lastActivity = new Date(f.row.lastActivityAt);
    const touches = vi.mocked(f.store.touch).mock.calls.length;
    f.at(fourHours);
    await expect(
      f.service.activity(agent, impersonation)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(f.store.touch).toHaveBeenCalledTimes(touches);
    expect(f.row.lastActivityAt).toEqual(lastActivity);
    expect(f.row.absoluteExpiresAt).toEqual(absolute);
  });
});
