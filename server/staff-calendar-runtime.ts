import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { StaffCalendarConfigurationSnapshot } from "../shared/staff-calendar-settings";

export type { StaffCalendarConfigurationSnapshot } from "../shared/staff-calendar-settings";
type RuntimeOptions = { bookingLinkToken?: string; hostUserId?: number };
type Scope = {
  snapshot: StaffCalendarConfigurationSnapshot;
  options?: RuntimeOptions;
  environment: string | undefined;
  database: string | undefined;
  secret: string | undefined;
  online: boolean;
};
const scope = new AsyncLocalStorage<Scope>();
const conflict = () =>
  new TRPCError({
    code: "CONFLICT",
    message: "Staff calendar settings changed. Reload and retry.",
  });

export function runWithStaffCalendarConfiguration<T>(
  snapshot: StaffCalendarConfigurationSnapshot,
  fn: () => T,
  options?: RuntimeOptions
): T {
  const parent = scope.getStore();
  // This explicit primitive also supports a candidate configuration during read-only checks.
  return scope.run(
    {
      snapshot: Object.freeze({
        ...snapshot,
        modes: Object.freeze({ ...snapshot.modes }),
        linkVersions: Object.freeze({ ...snapshot.linkVersions }),
      }),
      options: parent?.options ?? (options ? { ...options } : undefined),
      environment: parent?.environment ?? process.env.JLT_STAFF_CAL_HOSTS_JSON,
      database: parent?.database ?? process.env.DATABASE_URL,
      secret: parent?.secret ?? process.env.JWT_SECRET,
      online: parent?.online ?? false,
    },
    fn
  );
}
export function currentStaffCalendarConfiguration():
  | StaffCalendarConfigurationSnapshot
  | undefined {
  return scope.getStore()?.snapshot;
}
export function staffCalendarConfigRaw(): string | undefined {
  const context = scope.getStore();
  return context ? context.snapshot.raw : process.env.JLT_STAFF_CAL_HOSTS_JSON;
}
export function currentStaffCalendarBookingToken(): string | undefined {
  return scope.getStore()?.options?.bookingLinkToken;
}
export async function withStaffCalendarRuntime<T>(
  fn: () => T | Promise<T>,
  options?: RuntimeOptions
): Promise<T> {
  if (scope.getStore()) return fn();
  const environment = process.env.JLT_STAFF_CAL_HOSTS_JSON;
  const database = process.env.DATABASE_URL;
  const secret = process.env.JWT_SECRET;
  // Legacy/offline tests must not import the DB/service or acquire a connection.
  if (!database) return fn();
  const { loadStaffCalendarConfiguration } = await import(
    "./staff-calendar-settings"
  );
  const snapshot = await loadStaffCalendarConfiguration();
  if (
    environment !== process.env.JLT_STAFF_CAL_HOSTS_JSON ||
    database !== process.env.DATABASE_URL ||
    secret !== process.env.JWT_SECRET
  )
    throw conflict();
  return scope.run(
    {
      snapshot: Object.freeze({
        ...snapshot,
        modes: Object.freeze({ ...snapshot.modes }),
        linkVersions: Object.freeze({ ...snapshot.linkVersions }),
      }),
      options: options ? { ...options } : undefined,
      environment,
      database,
      secret,
      online: true,
    },
    fn
  );
}
export async function assertStaffCalendarSettingsCurrent(): Promise<void> {
  const context = scope.getStore();
  if (!context?.online) return;
  const unchanged = () =>
    context.environment === process.env.JLT_STAFF_CAL_HOSTS_JSON &&
    context.database === process.env.DATABASE_URL &&
    context.secret === process.env.JWT_SECRET;
  if (!unchanged()) throw conflict();
  const { loadStaffCalendarConfiguration } = await import(
    "./staff-calendar-settings"
  );
  const fresh = await loadStaffCalendarConfiguration();
  if (
    !unchanged() ||
    fresh.revision !== context.snapshot.revision ||
    fresh.raw !== context.snapshot.raw ||
    JSON.stringify(fresh.modes) !== JSON.stringify(context.snapshot.modes) ||
    JSON.stringify(fresh.linkVersions) !==
      JSON.stringify(context.snapshot.linkVersions)
  )
    throw conflict();
}
/** Parent retains signed-in-agent and ownership authorization; this is only calendar exposure. */
export function canSelfBookCalendar(
  hostId: number,
  token?: string,
  existingBooking = false
): boolean | undefined {
  const context = scope.getStore();
  if (!context) return undefined;
  const mode = context.snapshot.modes[hostId];
  if (mode === "public") return true;
  if (mode !== "link_only") return false;
  if (existingBooking) return true;
  if (
    context.options?.hostUserId !== undefined &&
    context.options.hostUserId !== hostId
  )
    return false;
  const candidate = token ?? context.options?.bookingLinkToken;
  if (typeof candidate !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(candidate))
    return false;
  try {
    const key = staffCalendarPurposeKey("booking-link");
    const expected = createHmac("sha256", key)
      .update(`${hostId}:${context.snapshot.linkVersions[hostId] ?? 1}`)
      .digest("base64url");
    return timingSafeEqual(Buffer.from(candidate), Buffer.from(expected));
  } catch {
    return false;
  }
}
/** Server-only cryptographic primitive; never accepts a browser-supplied root secret. */
export function staffCalendarPurposeKey(
  purpose: "encryption" | "booking-link"
): Buffer {
  const secret = process.env.JWT_SECRET;
  if (
    !secret ||
    Buffer.byteLength(secret) < 32 ||
    new Set(secret).size < 12 ||
    /^(?:change.?me|your.?secret|default|password|test.?secret)/i.test(secret)
  ) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "A strong JWT secret is required for staff calendar settings.",
    });
  }
  return Buffer.from(
    hkdfSync("sha256", secret, "jlt-staff-calendar-settings-v1", purpose, 32)
  );
}
