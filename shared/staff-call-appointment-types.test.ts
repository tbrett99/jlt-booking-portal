import { describe, expect, it } from "vitest";
import {
  staffCallTypeKey,
  staffCallAppointmentDefinition,
  staffCallAppointmentCatalogue,
  staffCallAppointmentOption,
  publicAppointmentOption,
} from "./staff-call-appointment-types";
import { staffCalendarSaveInput } from "./staff-calendar-settings";

const definition = (overrides = {}) => ({
  key: "custom_quick",
  label: "Support quick questions 1:1",
  durationMinutes: 15,
  eventTypeId: 103,
  ...overrides,
});
const base = {
  hostUserId: 2,
  expectedRevision: 0,
  expectedCalUserId: 20,
  mode: "public",
};

describe("staff call appointment keys and catalogue schema", () => {
  it.each([
    "support",
    "development",
    "accountability",
    "orbit_support",
    "custom_a",
    "custom_sen_support-1",
    `custom_${"a".repeat(40)}`,
  ])("accepts stable key %s", key => {
    expect(staffCallTypeKey.safeParse(key).success).toBe(true);
  });
  it.each([
    "group",
    "custom_",
    "custom_UPPER",
    "custom_space here",
    "custom_/path",
    `custom_${"a".repeat(41)}`,
    " support",
    "custom_é",
  ])("rejects invalid key %s", key => {
    expect(staffCallTypeKey.safeParse(key).success).toBe(false);
  });
  it.each([
    ["support", 15],
    ["development", 30],
    ["accountability", 15],
    ["orbit_support", 30],
  ] as const)(
    "retains the fixed legacy %s duration",
    (key, durationMinutes) => {
      expect(
        staffCallAppointmentDefinition.safeParse(
          definition({ key, durationMinutes })
        ).success
      ).toBe(true);
      expect(
        staffCallAppointmentDefinition.safeParse(
          definition({ key, durationMinutes: durationMinutes + 1 })
        ).success
      ).toBe(false);
    }
  );
  it("bounds custom durations and event IDs without inferring minutes from labels or descriptions", () => {
    for (const durationMinutes of [1, 15, 30, 45, 480])
      expect(
        staffCallAppointmentDefinition.safeParse(
          definition({ durationMinutes, description: "URL slug says 30min" })
        ).success
      ).toBe(true);
    for (const durationMinutes of [0, -1, 481, 1.5, "15", Infinity])
      expect(
        staffCallAppointmentDefinition.safeParse(
          definition({ durationMinutes })
        ).success
      ).toBe(false);
    for (const eventTypeId of [0, -1, 1.5, "103", Number.MAX_SAFE_INTEGER + 1])
      expect(
        staffCallAppointmentDefinition.safeParse(definition({ eventTypeId }))
          .success
      ).toBe(false);
  });
  it("bounds catalogue entries and forbids duplicate keys or event IDs", () => {
    const entries = Array.from({ length: 12 }, (_, index) =>
      definition({ key: `custom_${index}`, eventTypeId: index + 1 })
    );
    expect(staffCallAppointmentCatalogue.safeParse(entries).success).toBe(true);
    for (const value of [
      [],
      [...entries, definition()],
      [definition(), definition({ eventTypeId: 104 })],
      [definition(), definition({ key: "custom_other" })],
    ])
      expect(staffCallAppointmentCatalogue.safeParse(value).success).toBe(
        false
      );
  });
  it("rejects blank, unbounded, control-character or unknown presentation fields", () => {
    for (const overrides of [
      { label: " " },
      { label: "a".repeat(121) },
      { label: "bad\nlabel" },
      { description: "a".repeat(401) },
      { description: "bad\u0000text" },
      { apiKey: "cal_NeverPublicCredential" },
      { slug: "30min" },
    ])
      expect(
        staffCallAppointmentDefinition.safeParse(definition(overrides)).success
      ).toBe(false);
  });
  it("projects only public presentation fields, never provider identity or credentials", () => {
    const publicOption = publicAppointmentOption(
      staffCallAppointmentDefinition.parse(
        definition({ description: " Quick questions " })
      )
    );
    expect(publicOption).toEqual({
      key: "custom_quick",
      label: "Support quick questions 1:1",
      durationMinutes: 15,
      description: "Quick questions",
    });
    expect(staffCallAppointmentOption.safeParse(publicOption).success).toBe(
      true
    );
    expect(publicOption).not.toHaveProperty("eventTypeId");
    expect(staffCallAppointmentOption.safeParse(definition()).success).toBe(
      false
    );
  });
});

describe("settings catalogue save contract", () => {
  it("accepts catalogue-only input without any fake support ID", () => {
    const parsed = staffCalendarSaveInput.parse({
      ...base,
      appointmentTypes: [definition()],
    });
    expect(parsed).not.toHaveProperty("oneToOneEventTypeId");
    expect(parsed).not.toHaveProperty("oneToOneDurationMinutes");
  });
  it("preserves the legacy contract when the catalogue is omitted", () => {
    expect(
      staffCalendarSaveInput.safeParse({
        ...base,
        oneToOneEventTypeId: 30,
        oneToOneDurationMinutes: 15,
      }).success
    ).toBe(true);
    expect(staffCalendarSaveInput.safeParse(base).success).toBe(false);
    expect(
      staffCalendarSaveInput.safeParse({ ...base, oneToOneEventTypeId: 30 })
        .success
    ).toBe(false);
    expect(
      staffCalendarSaveInput.safeParse({ ...base, oneToOneDurationMinutes: 15 })
        .success
    ).toBe(false);
  });
  it.each([
    { oneToOneEventTypeId: 30 },
    { oneToOneDurationMinutes: 15 },
    { developmentEventTypeId: 31 },
    { accountabilityEventTypeId: null },
    { orbitSupportEventTypeId: undefined },
  ])("rejects mixed catalogue and submitted legacy field %j", legacy => {
    expect(
      staffCalendarSaveInput.safeParse({
        ...base,
        appointmentTypes: [definition()],
        ...legacy,
      }).success
    ).toBe(false);
  });
});
