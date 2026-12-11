import {
  staffCallTypeKey,
  type StaffCallTypeKey,
  type StaffCallAppointmentOption,
} from "@shared/staff-call-appointment-types";

export type AppointmentType = StaffCallTypeKey;
export type AppointmentOption = StaffCallAppointmentOption;
const APPOINTMENT_PROFILES = {
  support: { label: "Support quick questions 1:1", minutes: 15 },
  accountability: {
    label: "Accountability & motivational support",
    minutes: 15,
  },
  orbit_support: { label: "Orbit support & enquiry/booking help", minutes: 30 },
  development: { label: "Development / coaching", minutes: 30 },
} as const;

// Development remains valid for retained calls, but is not a new-booking default.
export const APPOINTMENT_TYPES = (
  ["support", "accountability", "orbit_support"] as const
).map(key => ({
  key,
  label: `${APPOINTMENT_PROFILES[key].label} · ${APPOINTMENT_PROFILES[key].minutes} minutes`,
  minutes: APPOINTMENT_PROFILES[key].minutes,
}));
const LEGACY_OPTIONS: readonly AppointmentOption[] = APPOINTMENT_TYPES.map(
  type => ({
    key: type.key,
    label: APPOINTMENT_PROFILES[type.key].label,
    durationMinutes: type.minutes,
  })
);

/** An explicit empty catalogue is authoritative, never permission for Matt's defaults. */
export function appointmentOptions(options?: readonly AppointmentOption[]) {
  return options === undefined ? LEGACY_OPTIONS : options;
}
export function catalogueKey(options?: readonly AppointmentOption[]) {
  return JSON.stringify([
    options === undefined ? "legacy" : "catalogue",
    appointmentOptions(options).map(
      ({ key, label, durationMinutes, description }) => [
        key,
        label,
        durationMinutes,
        description ?? "",
      ]
    ),
  ]);
}
export function isAppointmentType(value: unknown): value is AppointmentType {
  return staffCallTypeKey.safeParse(value).success;
}
export function appointmentDuration(
  type: AppointmentType,
  options?: readonly AppointmentOption[]
) {
  if (options !== undefined) {
    const minutes = options.find(
      option => option.key === type
    )?.durationMinutes;
    return minutes !== undefined &&
      Number.isInteger(minutes) &&
      minutes > 0 &&
      minutes <= 480
      ? minutes
      : undefined;
  }
  return APPOINTMENT_PROFILES[type as keyof typeof APPOINTMENT_PROFILES]
    ?.minutes;
}
export function fixedDuration(
  slot: { startAt: Date | string; endAt: Date | string },
  type: AppointmentType,
  options?: readonly AppointmentOption[]
) {
  const minutes = appointmentDuration(type, options);
  return (
    minutes !== undefined &&
    Number.isFinite(+new Date(slot.startAt)) &&
    +new Date(slot.endAt) - +new Date(slot.startAt) === minutes * 60_000
  );
}
export function appointmentLabel(
  type: AppointmentType,
  options?: readonly AppointmentOption[]
) {
  const option =
    options === undefined
      ? APPOINTMENT_PROFILES[type as keyof typeof APPOINTMENT_PROFILES]
      : options.find(option => option.key === type);
  const minutes = appointmentDuration(type, options);
  return option && minutes !== undefined
    ? `${option.label} · ${minutes} minutes`
    : "Call type unavailable";
}
/** Retained bookings use their immutable server snapshot, never the host's renamed catalogue. */
export function callAppointmentOptions(call: {
  appointmentType?: string | null;
  appointmentLabel?: string;
  appointmentDurationMinutes?: number;
}): readonly AppointmentOption[] | undefined {
  if (
    !isAppointmentType(call.appointmentType) ||
    !call.appointmentLabel ||
    !Number.isInteger(call.appointmentDurationMinutes) ||
    call.appointmentDurationMinutes! < 1 ||
    call.appointmentDurationMinutes! > 480
  )
    return undefined;
  return [
    {
      key: call.appointmentType,
      label: call.appointmentLabel,
      durationMinutes: call.appointmentDurationMinutes!,
    },
  ];
}
