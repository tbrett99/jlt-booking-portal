import { z } from "zod";

export const staffCallLegacyAppointmentType = z.enum([
  "support",
  "development",
  "accountability",
  "orbit_support",
]);
export const staffCallTypeKey = z.union([
  staffCallLegacyAppointmentType,
  z.string().regex(/^custom_[a-z0-9_-]{1,40}$/),
]);
export type StaffCallTypeKey = z.infer<typeof staffCallTypeKey>;
const text = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine(value => !/[\x00-\x1f\x7f]/.test(value));
export const staffCallAppointmentOption = z
  .object({
    key: staffCallTypeKey,
    label: text,
    durationMinutes: z.number().int().min(1).max(480),
    description: z
      .string()
      .trim()
      .max(400)
      .refine(value => !/[\x00-\x1f\x7f]/.test(value))
      .optional(),
  })
  .strict();
export type StaffCallAppointmentOption = z.infer<
  typeof staffCallAppointmentOption
>;
export function legacyAppointmentDuration(key: string): number | undefined {
  if (key === "support" || key === "accountability") return 15;
  if (key === "development" || key === "orbit_support") return 30;
  return undefined;
}
export const staffCallAppointmentDefinition = staffCallAppointmentOption
  .extend({
    eventTypeId: z.number().int().positive().safe(),
  })
  .strict()
  .refine(value => {
    const duration = legacyAppointmentDuration(value.key);
    return duration === undefined || duration === value.durationMinutes;
  }, "An existing appointment key must retain its original duration; use a new custom type for a different duration");
export type StaffCallAppointmentDefinition = z.infer<
  typeof staffCallAppointmentDefinition
>;
export const staffCallAppointmentCatalogue = z
  .array(staffCallAppointmentDefinition)
  .min(1)
  .max(12)
  .refine(
    values => new Set(values.map(value => value.key)).size === values.length,
    "Call type keys must be unique"
  )
  .refine(
    values =>
      new Set(values.map(value => value.eventTypeId)).size === values.length,
    "Each call type must use a distinct event"
  );
export function publicAppointmentOption(
  value: StaffCallAppointmentDefinition
): StaffCallAppointmentOption {
  return {
    key: value.key,
    label: value.label,
    durationMinutes: value.durationMinutes,
    ...(value.description ? { description: value.description } : {}),
  };
}
