export const MEMBERSHIP_FAILURE_NOTIFICATIONS_KEY =
  "membership_failure_notifications_v1";

export type MembershipFailureNotificationControl = {
  version: 1;
  enabled: boolean;
  activatedAt: Date | null;
};

/** Only a missing row permits legacy fallback. A present invalid row is a pause. */
export function parseMembershipFailureNotificationControl(
  value: string | null | undefined
): MembershipFailureNotificationControl | null {
  if (value == null) return null;
  const disabled: MembershipFailureNotificationControl = {
    version: 1,
    enabled: false,
    activatedAt: null,
  };
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return disabled;
    const setting = parsed as Record<string, unknown>;
    if (setting.version !== 1 || typeof setting.enabled !== "boolean")
      return disabled;
    let activatedAt: Date | null = null;
    if (setting.activatedAt !== null) {
      if (
        typeof setting.activatedAt !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(
          setting.activatedAt
        )
      )
        return disabled;
      activatedAt = new Date(setting.activatedAt);
      if (
        !Number.isFinite(activatedAt.getTime()) ||
        activatedAt.toISOString().slice(0, 19) !==
          setting.activatedAt.slice(0, 19)
      )
        return disabled;
    }
    if (setting.enabled && !activatedAt) return disabled;
    return { version: 1, enabled: setting.enabled, activatedAt };
  } catch {
    return disabled;
  }
}

export function resolveMembershipFailureNotifications(
  control: { enabled: boolean; activatedAt: Date | null } | null,
  independent: MembershipFailureNotificationControl | null | undefined
): {
  enabled: boolean;
  activatedAt: Date | null;
  source: "independent" | "payment_rules";
} {
  return independent != null
    ? {
        enabled: independent.enabled,
        activatedAt: independent.activatedAt,
        source: "independent",
      }
    : {
        enabled: control?.enabled ?? false,
        activatedAt: control?.activatedAt ?? null,
        source: "payment_rules",
      };
}
