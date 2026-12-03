import { describe, expect, it } from "vitest";
import {
  MEMBERSHIP_FAILURE_NOTIFICATIONS_KEY,
  parseMembershipFailureNotificationControl,
  resolveMembershipFailureNotifications,
} from "./membership-payment-notification-control";

const activatedAt = new Date("2026-12-03T17:20:00.000Z");

describe("independent failed-payment notification control", () => {
  it("uses one fixed existing system_settings key", () => {
    expect(MEMBERSHIP_FAILURE_NOTIFICATIONS_KEY).toBe(
      "membership_failure_notifications_v1"
    );
  });

  it.each([undefined, null])(
    "only an absent value (%s) permits legacy fallback",
    value => {
      expect(parseMembershipFailureNotificationControl(value)).toBeNull();
    }
  );

  it.each([
    "",
    "not-json",
    "null",
    "[]",
    "true",
    "{}",
    '{"version":2,"enabled":true,"activatedAt":"2026-12-03T17:20:00.000Z"}',
    '{"version":1,"enabled":"true","activatedAt":null}',
    '{"version":1,"enabled":true}',
    '{"version":1,"enabled":true,"activatedAt":null}',
    '{"version":1,"enabled":true,"activatedAt":"not-a-date"}',
    '{"version":1,"enabled":true,"activatedAt":1733246400000}',
  ])("fails closed for a present invalid value: %s", value => {
    const parsed = parseMembershipFailureNotificationControl(value);
    expect(parsed).toEqual({ version: 1, enabled: false, activatedAt: null });
    expect(
      resolveMembershipFailureNotifications(
        { enabled: true, activatedAt },
        parsed
      )
    ).toEqual({ enabled: false, activatedAt: null, source: "independent" });
  });

  it("parses the persisted ISO cutoff and permits audit metadata", () => {
    expect(
      parseMembershipFailureNotificationControl(
        JSON.stringify({
          version: 1,
          enabled: true,
          activatedAt: activatedAt.toISOString(),
          updatedById: 42,
          updatedAt: activatedAt.toISOString(),
        })
      )
    ).toEqual({ version: 1, enabled: true, activatedAt });
    expect(
      parseMembershipFailureNotificationControl(
        '{"version":1,"enabled":false,"activatedAt":null}'
      )
    ).toEqual({ version: 1, enabled: false, activatedAt: null });
  });

  it("falls back exactly to the original control only when independent is absent", () => {
    for (const independent of [undefined, null]) {
      expect(
        resolveMembershipFailureNotifications(
          { enabled: true, activatedAt },
          independent
        )
      ).toEqual({ enabled: true, activatedAt, source: "payment_rules" });
      expect(
        resolveMembershipFailureNotifications(
          { enabled: false, activatedAt: null },
          independent
        )
      ).toEqual({ enabled: false, activatedAt: null, source: "payment_rules" });
    }
    expect(resolveMembershipFailureNotifications(null, null)).toEqual({
      enabled: false,
      activatedAt: null,
      source: "payment_rules",
    });
  });

  it("independent enable and pause override enforcement without changing its cutoff", () => {
    expect(
      resolveMembershipFailureNotifications(
        { enabled: false, activatedAt: null },
        { version: 1, enabled: true, activatedAt }
      )
    ).toEqual({ enabled: true, activatedAt, source: "independent" });
    expect(
      resolveMembershipFailureNotifications(
        { enabled: true, activatedAt: new Date(0) },
        { version: 1, enabled: false, activatedAt }
      )
    ).toEqual({ enabled: false, activatedAt, source: "independent" });
  });
});
