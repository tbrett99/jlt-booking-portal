import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  save: vi.fn(),
  rotateLink: vi.fn(),
  shareLink: vi.fn(),
  saveDiscovery: vi.fn(),
}));
vi.mock("./staff-calendar-settings", () => ({
  staffCalendarSettingsService: mocks,
}));
import { staffCalendarSettingsRouter } from "./staff-calendar-settings-router";

const save = {
  hostUserId: 649,
  expectedRevision: 4,
  expectedCalUserId: 901,
  mode: "link_only",
  oneToOneEventTypeId: 2201,
  oneToOneDurationMinutes: 15,
} as const;
const calls = [
  ["list", undefined],
  ["save", save],
  ["rotateLink", { hostUserId: 649, expectedRevision: 4 }],
  ["shareLink", { hostUserId: 649 }],
  [
    "saveDiscovery",
    {
      expectedRevision: 4,
      eventTypeIds: [9001],
      eventSlugs: ["jlt-discovery"],
    },
  ],
] as const;
function caller(user: unknown) {
  return staffCalendarSettingsRouter.createCaller({
    user,
    req: {},
    res: {},
  } as TrpcContext);
}
describe("staff calendar settings protected router", () => {
  beforeEach(() => vi.clearAllMocks());
  it.each(calls)(
    "rejects anonymous %s before settings access",
    async (name, input) => {
      await expect((caller(null)[name] as any)(input)).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      for (const fn of Object.values(mocks)) expect(fn).not.toHaveBeenCalled();
    }
  );
  it.each(calls)(
    "forwards the authenticated identity for %s",
    async (name, input) => {
      mocks[name].mockResolvedValue({ actorId: 47, revision: 4 });
      const result = await (
        caller({
          id: 47,
          role: "super_admin",
          email: "synthetic@example.test",
        })[name] as any
      )(input);
      expect(result).toEqual({ actorId: 47, revision: 4 });
      expect(mocks[name]).toHaveBeenCalledWith(
        ...(input === undefined ? [47] : [47, input])
      );
    }
  );
  it.each([
    ["save", { ...save, actorId: 48 }],
    ["save", { ...save, apiKey: "not-a-calendar-key" }],
    ["save", { ...save, oneToOneDurationMinutes: 30 }],
    ["save", { ...save, expectedRevision: -1 }],
    ["rotateLink", { hostUserId: 649, expectedRevision: 4, mode: "public" }],
    ["shareLink", { hostUserId: 649, apiKey: "cal_secret-value" }],
    [
      "saveDiscovery",
      { expectedRevision: 4, eventTypeIds: [2, 2], eventSlugs: [] },
    ],
    [
      "saveDiscovery",
      { expectedRevision: 4, eventTypeIds: [], eventSlugs: ["Discovery Call"] },
    ],
  ])(
    "rejects malformed %s without calling the settings service",
    async (name, input) => {
      await expect(
        (
          caller({ id: 47, role: "super_admin" })[
            name as keyof ReturnType<typeof caller>
          ] as any
        )(input)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      for (const fn of Object.values(mocks)) expect(fn).not.toHaveBeenCalled();
    }
  );
  it("does not serialize private backend errors", async () => {
    mocks.list.mockRejectedValue(
      new Error("SELECT private_api_key FROM private_calendar_data")
    );
    await expect(
      caller({ id: 47, role: "super_admin" }).list()
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Calendar settings could not be verified. Reload or contact Max Kelly.",
    });
  });
});
