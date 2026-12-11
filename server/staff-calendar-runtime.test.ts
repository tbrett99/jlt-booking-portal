import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertStaffCalendarSettingsCurrent,
  canSelfBookCalendar,
  currentStaffCalendarBookingToken,
  currentStaffCalendarConfiguration,
  runWithStaffCalendarConfiguration,
  staffCalendarConfigRaw,
  staffCalendarPurposeKey,
  withStaffCalendarRuntime,
} from "./staff-calendar-runtime";
import type { StaffCalendarConfigurationSnapshot } from "../shared/staff-calendar-settings";
const f = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("./staff-calendar-settings", () => ({
  loadStaffCalendarConfiguration: f.load,
}));
const SECRET =
  "f05459e643da997ca38e19b0460b097c62cb9a36dbbefde1eea84f035c6c5417";
const snapshot = (
  overrides: Partial<StaffCalendarConfigurationSnapshot> = {}
): StaffCalendarConfigurationSnapshot => ({
  raw: "request-config",
  revision: 4,
  modes: { 2: "public", 3: "link_only", 4: "staff_only" },
  linkVersions: { 2: 1, 3: 6, 4: 1 },
  ...overrides,
});
beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("JWT_SECRET", SECRET);
  vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", "original-env");
  f.load.mockReset();
  f.load.mockResolvedValue(snapshot());
});
afterEach(() => vi.unstubAllEnvs());
describe("staff calendar request-local runtime", () => {
  it("leaves offline legacy behavior unchanged without importing or reading DB settings", async () => {
    expect(currentStaffCalendarConfiguration()).toBeUndefined();
    expect(canSelfBookCalendar(2)).toBeUndefined();
    expect(staffCalendarConfigRaw()).toBe("original-env");
    await withStaffCalendarRuntime(
      async () => {
        expect(currentStaffCalendarConfiguration()).toBeUndefined();
        expect(currentStaffCalendarBookingToken()).toBeUndefined();
        await assertStaffCalendarSettingsCurrent();
      },
      { bookingLinkToken: "not-used", hostUserId: 2 }
    );
    expect(f.load).not.toHaveBeenCalled();
    expect(process.env.JLT_STAFF_CAL_HOSTS_JSON).toBe("original-env");
  });
  it("does not accidentally fall back to environment when snapshot.raw is undefined", () => {
    runWithStaffCalendarConfiguration(snapshot({ raw: undefined }), () => {
      expect(staffCalendarConfigRaw()).toBeUndefined();
      expect(canSelfBookCalendar(2)).toBe(true);
      expect(canSelfBookCalendar(4, undefined, true)).toBe(false);
      expect(canSelfBookCalendar(99)).toBe(false);
    });
    expect(staffCalendarConfigRaw()).toBe("original-env");
  });
  it("allows only the exact host/version HMAC for a link-only new booking, not a guess or another host", () => {
    const token = createHmac("sha256", staffCalendarPurposeKey("booking-link"))
      .update("3:6")
      .digest("base64url");
    runWithStaffCalendarConfiguration(
      snapshot(),
      () => {
        expect(currentStaffCalendarBookingToken()).toBe(token);
        expect(canSelfBookCalendar(3)).toBe(true);
        expect(canSelfBookCalendar(3, "")).toBe(false);
        expect(canSelfBookCalendar(3, "a".repeat(43))).toBe(false);
        expect(canSelfBookCalendar(4, token)).toBe(false);
        expect(canSelfBookCalendar(3, undefined, true)).toBe(true);
      },
      { bookingLinkToken: token, hostUserId: 3 }
    );
    runWithStaffCalendarConfiguration(
      snapshot({ linkVersions: { 3: 7 } }),
      () => {
        expect(canSelfBookCalendar(3, token)).toBe(false);
        expect(canSelfBookCalendar(3, token, true)).toBe(true);
      }
    );
    runWithStaffCalendarConfiguration(
      snapshot(),
      () => expect(canSelfBookCalendar(3, token)).toBe(false),
      { hostUserId: 2 }
    );
  });
  it("rejects weak or missing token secrets without a fallback capability", () => {
    vi.stubEnv("JWT_SECRET", "weak");
    runWithStaffCalendarConfiguration(snapshot(), () => {
      expect(canSelfBookCalendar(3, "a".repeat(43))).toBe(false);
      expect(canSelfBookCalendar(2)).toBe(true);
    });
    expect(() => staffCalendarPurposeKey("encryption")).toThrow(
      "strong JWT secret"
    );
  });
  it("isolates concurrent async requests and never changes the environment", async () => {
    let release!: () => void;
    const barrier = new Promise<void>(resolve => {
      release = resolve;
    });
    const first = runWithStaffCalendarConfiguration(
      snapshot({ raw: "first" }),
      async () => {
        await barrier;
        expect(staffCalendarConfigRaw()).toBe("first");
        expect(currentStaffCalendarBookingToken()).toBe("first-token");
      },
      { bookingLinkToken: "first-token" }
    );
    const second = runWithStaffCalendarConfiguration(
      snapshot({ raw: "second" }),
      async () => {
        expect(staffCalendarConfigRaw()).toBe("second");
        expect(currentStaffCalendarBookingToken()).toBe("second-token");
        release();
        await barrier;
        expect(staffCalendarConfigRaw()).toBe("second");
      },
      { bookingLinkToken: "second-token" }
    );
    await Promise.all([first, second]);
    expect(staffCalendarConfigRaw()).toBe("original-env");
    expect(currentStaffCalendarBookingToken()).toBeUndefined();
  });
  it("preserves original snapshot and token through nested default wrappers", async () => {
    vi.stubEnv("DATABASE_URL", "synthetic://offline");
    await withStaffCalendarRuntime(
      async () => {
        const original = currentStaffCalendarConfiguration();
        await withStaffCalendarRuntime(
          async () => {
            expect(currentStaffCalendarConfiguration()).toBe(original);
            expect(currentStaffCalendarBookingToken()).toBe("first");
          },
          { bookingLinkToken: "second" }
        );
      },
      { bookingLinkToken: "first" }
    );
    expect(f.load).toHaveBeenCalledTimes(1);
  });
  it("freezes runtime snapshots and exposure maps against accidental cross-layer mutation", () => {
    const source = snapshot();
    runWithStaffCalendarConfiguration(source, () => {
      expect(Object.isFrozen(currentStaffCalendarConfiguration())).toBe(true);
      expect(Object.isFrozen(currentStaffCalendarConfiguration()?.modes)).toBe(
        true
      );
      source.modes[2] = "staff_only";
      expect(canSelfBookCalendar(2)).toBe(true);
    });
  });
  it("rechecks saved revision, raw credential binding, mode, and environment before writes", async () => {
    vi.stubEnv("DATABASE_URL", "synthetic://offline");
    for (const updated of [
      snapshot({ revision: 5 }),
      snapshot({ raw: "replaced-key" }),
      snapshot({ modes: { 2: "staff_only" } }),
      snapshot({ linkVersions: { 3: 7 } }),
    ]) {
      f.load.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(updated);
      await withStaffCalendarRuntime(async () => {
        await expect(
          assertStaffCalendarSettingsCurrent()
        ).rejects.toMatchObject({ code: "CONFLICT" });
      });
    }
    for (const key of [
      "JLT_STAFF_CAL_HOSTS_JSON",
      "DATABASE_URL",
      "JWT_SECRET",
    ]) {
      const original = process.env[key];
      await withStaffCalendarRuntime(async () => {
        vi.stubEnv(key, "changed");
        await expect(
          assertStaffCalendarSettingsCurrent()
        ).rejects.toMatchObject({ code: "CONFLICT" });
      });
      vi.stubEnv(key, original);
    }
  });
  it("rejects a binding change while the fresh configuration is loading", async () => {
    vi.stubEnv("DATABASE_URL", "synthetic://offline");
    f.load.mockImplementationOnce(async () => {
      vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", "rebound");
      return snapshot();
    });
    await expect(
      withStaffCalendarRuntime(async () => undefined)
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
