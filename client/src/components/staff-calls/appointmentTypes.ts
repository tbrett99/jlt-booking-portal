import type { StaffCallAppointmentType } from "@shared/staff-calls";

export type AppointmentType = StaffCallAppointmentType;
const APPOINTMENT_PROFILES = {
  support: {
    label: "Support quick questions 1:1 · 15 minutes",
    minutes: 15,
  },
  accountability: {
    label: "Accountability & motivational support · 15 minutes",
    minutes: 15,
  },
  orbit_support: {
    label: "Orbit support & enquiry/booking help · 30 minutes",
    minutes: 30,
  },
  development: {
    label: "Development / coaching · 30 minutes",
    minutes: 30,
  },
} as const satisfies Record<
  AppointmentType,
  { label: string; minutes: number }
>;

// Legacy development remains valid for existing calls, not new-booking choices.
export const APPOINTMENT_TYPES = [
  { key: "support", ...APPOINTMENT_PROFILES.support },
  { key: "accountability", ...APPOINTMENT_PROFILES.accountability },
  { key: "orbit_support", ...APPOINTMENT_PROFILES.orbit_support },
] as const;

export function isAppointmentType(value: unknown): value is AppointmentType {
  return (
    value === "support" ||
    value === "accountability" ||
    value === "orbit_support" ||
    value === "development"
  );
}
export function fixedDuration(
  slot: { startAt: Date | string; endAt: Date | string },
  type: AppointmentType
) {
  const minutes = APPOINTMENT_PROFILES[type].minutes;
  return (
    Number.isFinite(+new Date(slot.startAt)) &&
    +new Date(slot.endAt) - +new Date(slot.startAt) === minutes * 60_000
  );
}
export function appointmentLabel(type: AppointmentType) {
  return APPOINTMENT_PROFILES[type].label;
}
