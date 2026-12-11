import { describe, expect, it } from "vitest";
import {
  staffCallAdHocCheckInput,
  staffCallBookInput,
  staffCallSelfBookInput,
  staffCallSelfAvailabilityInput,
} from "./staff-calls";
const check = {
  hostUserId: 7,
  appointmentType: "development",
  startAt: new Date("2090-01-02T12:00:00Z"),
  endAt: new Date("2090-01-02T12:30:00Z"),
  agentIds: [12],
};
const book = {
  ...check,
  requestId: "11111111-1111-4111-8111-111111111111",
  format: "one_to_one",
  reasonKey: "business_review",
};
describe("strict staff-only ad-hoc contracts", () => {
  it.each(["support", "development", "accountability", "orbit_support"])(
    "accepts only the exact existing %s duration",
    appointmentType => {
      const minutes =
        appointmentType === "support" || appointmentType === "accountability"
          ? 15
          : 30;
      const input = {
        ...check,
        appointmentType,
        endAt: new Date(check.startAt.getTime() + minutes * 60_000),
      };
      expect(staffCallAdHocCheckInput.safeParse(input).success).toBe(true);
      expect(
        staffCallAdHocCheckInput.safeParse({
          ...input,
          endAt: new Date(input.endAt.getTime() + 1),
        }).success
      ).toBe(false);
    }
  );
  it.each([
    { agentIds: [] },
    { agentIds: [12, 13] },
    { agentIds: [12, 12] },
    { agentIds: [0] },
    { appointmentType: undefined },
    { appointmentType: "unknown" },
    { hostUserId: -1 },
    { startAt: check.startAt.toISOString() },
    { endAt: new Date(NaN) },
    { adHoc: { overrideBusy: true } },
    { actorId: 20 },
    { allowConflicts: true },
  ])("rejects invalid or surplus check fields %j", change => {
    expect(
      staffCallAdHocCheckInput.safeParse({ ...check, ...change }).success
    ).toBe(false);
  });
  it.each([undefined, { overrideBusy: false }, { overrideBusy: true }])(
    "keeps normal booking default and allows explicit boolean %j",
    adHoc => {
      expect(
        staffCallBookInput.safeParse({ ...book, ...(adHoc ? { adHoc } : {}) })
          .success
      ).toBe(true);
    }
  );
  it.each([
    {},
    { overrideBusy: "true" },
    { overrideBusy: true, skipBookingLimits: true },
    null,
  ])("rejects malformed adHoc %j", adHoc => {
    expect(staffCallBookInput.safeParse({ ...book, adHoc }).success).toBe(
      false
    );
  });
  it.each([
    { format: "group", agentIds: [12, 13], appointmentType: undefined },
    { appointmentType: undefined },
  ])("never grants untyped/group overrides %j", change => {
    expect(
      staffCallBookInput.safeParse({
        ...book,
        ...change,
        adHoc: { overrideBusy: true },
      }).success
    ).toBe(false);
  });
  it("rejects provider bypass fields at the public boundary", () => {
    expect(
      staffCallBookInput.safeParse({ ...book, allowConflicts: true }).success
    ).toBe(false);
    expect(
      staffCallBookInput.safeParse({ ...book, skipBookingLimits: true }).success
    ).toBe(false);
  });
  it("keeps self-booking and self-availability strict with no ad-hoc path", () => {
    const { agentIds: _a, format: _f, ...self } = book;
    expect(staffCallSelfBookInput.safeParse(self).success).toBe(true);
    expect(
      staffCallSelfBookInput.safeParse({
        ...self,
        adHoc: { overrideBusy: true },
      }).success
    ).toBe(false);
    expect(
      staffCallSelfAvailabilityInput.safeParse({
        hostUserId: 7,
        appointmentType: "development",
        from: check.startAt,
        to: check.endAt,
        adHoc: { overrideBusy: true },
      }).success
    ).toBe(false);
  });
});
