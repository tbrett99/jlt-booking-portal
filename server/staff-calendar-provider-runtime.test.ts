import { afterEach, describe, expect, it, vi } from "vitest";
import { configuredSelfServiceHostIds } from "./staff-calls-provider";
import {
  runWithStaffCalendarConfiguration,
  staffCalendarConfigRaw,
} from "./staff-calendar-runtime";
import type { StaffCalendarConfigurationSnapshot } from "../shared/staff-calendar-settings";
const raw = JSON.stringify({
  7: {
    apiKey: "cal_SyntheticCalendarKey1234",
    expectedCalUserId: 100,
    oneToOne: { eventTypeId: 200, durationMinutes: 15 },
    selfServiceEnabled: true,
  },
  20: {
    apiKey: "cal_SecondSyntheticKey12345",
    expectedCalUserId: 101,
    oneToOne: { eventTypeId: 201, durationMinutes: 15 },
    selfServiceEnabled: true,
  },
});
function snapshot(
  modes: StaffCalendarConfigurationSnapshot["modes"]
): StaffCalendarConfigurationSnapshot {
  return { raw, revision: 1, modes, linkVersions: { 7: 1, 20: 1 } };
}
afterEach(() => vi.unstubAllEnvs());
describe("actual provider public selector with scoped calendar configuration", () => {
  it("preserves the explicit legacy environment opt-in outside a request scope", () => {
    vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", raw);
    expect(configuredSelfServiceHostIds()).toEqual([7, 20]);
  });
  it("never returns link-only or staff-only hosts, even with a supplied capability scope", () => {
    const configured = snapshot({ 7: "link_only", 20: "public" });
    runWithStaffCalendarConfiguration(
      configured,
      () => {
        expect(configuredSelfServiceHostIds()).toEqual([20]);
      },
      { hostUserId: 7, bookingLinkToken: "A".repeat(43) }
    );
    runWithStaffCalendarConfiguration(
      snapshot({ 7: "staff_only", 20: "link_only" }),
      () => {
        expect(configuredSelfServiceHostIds()).toEqual([]);
      }
    );
  });
  it("isolates simultaneous request snapshots without changing process.env", async () => {
    vi.stubEnv("JLT_STAFF_CAL_HOSTS_JSON", "original-environment-binding");
    const result = await Promise.all([
      runWithStaffCalendarConfiguration(
        snapshot({ 7: "public", 20: "link_only" }),
        async () => {
          await Promise.resolve();
          expect(staffCalendarConfigRaw()).toBe(raw);
          return configuredSelfServiceHostIds();
        }
      ),
      runWithStaffCalendarConfiguration(
        snapshot({ 7: "link_only", 20: "public" }),
        async () => {
          await Promise.resolve();
          expect(staffCalendarConfigRaw()).toBe(raw);
          return configuredSelfServiceHostIds();
        }
      ),
    ]);
    expect(result).toEqual([[7], [20]]);
    expect(process.env.JLT_STAFF_CAL_HOSTS_JSON).toBe(
      "original-environment-binding"
    );
    expect(staffCalendarConfigRaw()).toBe("original-environment-binding");
  });
});
