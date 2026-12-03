import { afterEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
vi.mock("./db", () => ({ getDb: vi.fn() }));
vi.mock("./email", () => ({ sendDirectEmail: vi.fn() }));
import { staffHolidaysService } from "./staff-holidays-service";
import { staffHolidaysRouter } from "./staff-holidays-router";
const user = {
  id: 11,
  role: "admin",
  name: "Synthetic admin",
  isActive: true,
  mustChangePassword: false,
  portalStatus: "active",
};
const caller = () =>
  staffHolidaysRouter.createCaller({
    user,
    req: { headers: {} },
    res: {},
  } as any);
const createInput = {
  clientRequestId: "11111111-1111-4111-8111-111111111111",
  startDate: "2026-12-20",
  endDate: "2026-12-22",
};
afterEach(() => vi.restoreAllMocks());
describe("staff holidays protected sanitized router", () => {
  it.each([
    ["context", undefined],
    ["list", { scope: "mine" }],
    ["create", createInput],
    ["decide", { id: 7, expectedVersion: 2, decision: "approved" }],
    ["cancel", { id: 7, expectedVersion: 2 }],
    ["calendar", { from: "2026-12-20", to: "2026-12-22" }],
    ["retryNotification", { id: 7 }],
  ] as const)(
    "passes exact %s method a server-derived actor id",
    async (name, input) => {
      const spy = vi
        .spyOn(staffHolidaysService, name)
        .mockResolvedValue({ actorId: 11 } as never);
      await (caller()[name] as any)(input);
      expect(spy.mock.calls[0][0]).toBe(11);
      if (name === "list")
        expect(spy.mock.calls[0][1]).toEqual({ scope: "mine", limit: 25 });
    }
  );
  it.each([
    ["create", { ...createInput, requesterId: 47 }],
    [
      "decide",
      { id: 7, expectedVersion: 2, decision: "approved", recipientId: 47 },
    ],
    ["cancel", { id: 7, expectedVersion: 0 }],
    ["retryNotification", { id: 7, toEmail: "attacker@example.invalid" }],
    ["calendar", { from: "2026-02-30", to: "2026-03-01" }],
  ] as const)(
    "rejects strict invalid %s input before the service",
    async (name, input) => {
      const spy = vi.spyOn(staffHolidaysService, name);
      await expect((caller()[name] as any)(input)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expect(spy).not.toHaveBeenCalled();
    }
  );
  it.each([
    new Error("SELECT PRIVATE_NOTE FROM requests password=secret"),
    new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "PRIVATE PROVIDER SECRET",
    }),
  ])("sanitizes raw internal errors", async error => {
    vi.spyOn(staffHolidaysService, "context").mockRejectedValue(error);
    await expect(caller().context()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Holiday requests could not be completed. Reload or contact Max Kelly.",
    });
  });
  it("retains safe domain conflict errors", async () => {
    vi.spyOn(staffHolidaysService, "cancel").mockRejectedValue(
      new TRPCError({ code: "CONFLICT", message: "Request changed; reload" })
    );
    await expect(
      caller().cancel({ id: 7, expectedVersion: 2 })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Request changed; reload",
    });
  });
});
