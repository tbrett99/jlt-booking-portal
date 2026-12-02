export const APPOINTMENT_TYPES = [
  { key: "support", label: "Support call · 15 minutes", minutes: 15 },
  {
    key: "development",
    label: "Development / coaching · 30 minutes",
    minutes: 30,
  },
] as const;
export type AppointmentType = (typeof APPOINTMENT_TYPES)[number]["key"];
export function fixedDuration(
  slot: { startAt: Date | string; endAt: Date | string },
  type: AppointmentType
) {
  const minutes = APPOINTMENT_TYPES.find(item => item.key === type)!.minutes;
  return (
    Number.isFinite(+new Date(slot.startAt)) &&
    +new Date(slot.endAt) - +new Date(slot.startAt) === minutes * 60_000
  );
}
export function appointmentLabel(type: AppointmentType) {
  return APPOINTMENT_TYPES.find(item => item.key === type)!.label;
}
