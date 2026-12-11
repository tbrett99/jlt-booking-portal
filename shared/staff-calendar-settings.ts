import { z } from "zod";
import {
  staffCallAppointmentCatalogue,
  type StaffCallAppointmentDefinition,
} from "./staff-call-appointment-types";

export const STAFF_CALENDAR_SETTINGS_NAMESPACE = "staff-calendar-settings-v1";
export const STAFF_CALENDAR_SETTINGS_MAX_BYTES = 64 * 1024;
export const STAFF_CALENDAR_SETTINGS_MAX_HOSTS = 100;
export const staffCalendarMode = z.enum(["public", "link_only", "staff_only"]);
export type StaffCalendarMode = z.infer<typeof staffCalendarMode>;
const id = z.number().int().positive().safe();
const revision = z.number().int().min(0).max(2_147_483_645);
export const staffCalendarSaveInput = z
  .object({
    hostUserId: id,
    expectedRevision: revision,
    expectedCalUserId: id,
    apiKey: z
      .string()
      .regex(/^cal_[A-Za-z0-9_-]{8,252}$/)
      .optional(),
    mode: staffCalendarMode,
    appointmentTypes: staffCallAppointmentCatalogue.optional(),
    oneToOneEventTypeId: id.optional(),
    oneToOneDurationMinutes: z.literal(15).optional(),
    developmentEventTypeId: id.nullable().optional(),
    accountabilityEventTypeId: id.nullable().optional(),
    orbitSupportEventTypeId: id.nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const legacyFields = [
      "oneToOneEventTypeId",
      "oneToOneDurationMinutes",
      "developmentEventTypeId",
      "accountabilityEventTypeId",
      "orbitSupportEventTypeId",
    ] as const;
    if (value.appointmentTypes !== undefined) {
      for (const field of legacyFields) {
        if (Object.prototype.hasOwnProperty.call(value, field))
          ctx.addIssue({
            code: "custom",
            path: [field],
            message: "Submit appointment types without legacy profile fields.",
          });
      }
    } else if (
      value.oneToOneEventTypeId === undefined ||
      value.oneToOneDurationMinutes === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["oneToOneEventTypeId"],
        message: "Choose legacy support settings or an appointment catalogue.",
      });
    }
  });
export const staffCalendarRotateLinkInput = z
  .object({
    hostUserId: id,
    expectedRevision: revision,
  })
  .strict();
export const staffCalendarShareLinkInput = z
  .object({ hostUserId: id })
  .strict();
export const staffCalendarSaveDiscoveryInput = z
  .object({
    expectedRevision: revision,
    eventTypeIds: z
      .array(id)
      .max(100)
      .refine(v => new Set(v).size === v.length),
    eventSlugs: z
      .array(
        z
          .string()
          .min(1)
          .max(128)
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      )
      .max(100)
      .refine(v => new Set(v).size === v.length),
  })
  .strict();
export type StaffCalendarSaveInput = z.infer<typeof staffCalendarSaveInput>;
export type StaffCalendarRotateLinkInput = z.infer<
  typeof staffCalendarRotateLinkInput
>;
export type StaffCalendarShareLinkInput = z.infer<
  typeof staffCalendarShareLinkInput
>;
export type StaffCalendarSaveDiscoveryInput = z.infer<
  typeof staffCalendarSaveDiscoveryInput
>;
export type StaffCalendarDiscoveryScope = {
  eventTypeIds: number[];
  eventSlugs: string[];
};
export type StaffCalendarSettingsHost = {
  hostUserId: number;
  name: string;
  mode: StaffCalendarMode;
  source: "environment" | "portal";
  configured: boolean;
  hasApiKey: boolean;
  expectedCalUserId: number | null;
  appointmentTypes?: StaffCallAppointmentDefinition[];
  oneToOneEventTypeId: number | null;
  oneToOneDurationMinutes: number;
  developmentEventTypeId: number | null;
  accountabilityEventTypeId: number | null;
  orbitSupportEventTypeId: number | null;
  /** Public path only; call shareLink to obtain a link-only capability. */
  bookingPath: string | null;
};
export type StaffCalendarSettingsDto = {
  actorId: number;
  revision: number;
  hosts: StaffCalendarSettingsHost[];
  discovery: StaffCalendarDiscoveryScope;
};
export type StaffCalendarShareLinkResult = {
  actorId: number;
  hostUserId: number;
  bookingPath: string;
  revision: number;
  mode: StaffCalendarMode;
};
/** Request-local provider configuration. Never serialize this internal snapshot to a client. */
export type StaffCalendarConfigurationSnapshot = {
  raw: string | undefined;
  revision: number;
  modes: Record<number, StaffCalendarMode>;
  linkVersions: Record<number, number>;
};
