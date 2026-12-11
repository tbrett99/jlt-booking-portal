import { TRPCError } from "@trpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const m = vi.hoisted(() => ({
  getDb: vi.fn(),
  teamAvailability: vi.fn(),
  rows: [] as unknown[][],
}));
vi.mock("./db", () => ({ getDb: m.getDb }));
vi.mock("./staff-holidays-service", () => ({
  staffHolidaysService: { teamAvailability: m.teamAvailability },
}));

import { router } from "./_core/trpc";
import { staffHolidaysRouter } from "./staff-holidays-router";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-identity";
import { readonlyQueryPaths } from "./read-only-query-paths";

const app = router({ staffHolidays: staffHolidaysRouter });
const admin = {
  id: 47,
  role: "super_admin",
  email: "synthetic@example.invalid",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
};
const input = { from: "2027-01-10", to: "2027-01-15" };
const caller = (user: unknown = admin, headers: Record<string, string> = {}) =>
  app.createCaller({ user, req: { headers }, res: {} } as TrpcContext)
    .staffHolidays;
const read = (value: unknown, user: unknown = admin) =>
  caller(user).teamAvailability(value as never);

beforeEach(() => {
  vi.resetAllMocks();
  m.rows.length = 0;
  m.getDb.mockImplementation(async () => ({
    select() {
      const chain = {
        from: () => chain,
        where: () => chain,
        limit: () => chain,
        then(
          resolve: (rows: unknown[]) => unknown,
          reject: (error: unknown) => unknown
        ) {
          if (!m.rows.length)
            return Promise.reject(
              new Error("Unexpected offline registry read")
            ).then(resolve, reject);
          return Promise.resolve(m.rows.shift()!).then(resolve, reject);
        },
      };
      return chain;
    },
  }));
  m.teamAvailability.mockResolvedValue({
    actorId: 47,
    ...input,
    checkedAt: new Date("2026-12-11T16:00:00Z"),
    items: [],
    truncated: false,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network is forbidden in holiday route tests");
    })
  );
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("real protected team holiday visibility route", () => {
  it("adds one query and preserves holiday mutations", () => {
    const procedures = app._def.procedures as unknown as Record<
      string,
      { _def: { type: string } }
    >;
    expect(procedures["staffHolidays.teamAvailability"]._def.type).toBe(
      "query"
    );
    for (const method of ["create", "decide", "cancel", "retryNotification"])
      expect(procedures[`staffHolidays.${method}`]._def.type).toBe("mutation");
  });

  it("dispatches only the authenticated actor and exact dates", async () => {
    await expect(read(input)).resolves.toMatchObject({ actorId: 47, ...input });
    expect(m.teamAvailability).toHaveBeenCalledTimes(1);
    expect(m.teamAvailability).toHaveBeenCalledWith(47, input);
    expect(m.getDb).not.toHaveBeenCalled();
  });

  it("denies anonymous access despite unrelated bot API-key headers", async () => {
    await expect(
      caller(null, {
        "x-api-key": "synthetic-key",
        authorization: "Bearer synthetic",
      }).teamAvailability(input)
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(m.teamAvailability).not.toHaveBeenCalled();
    expect(m.getDb).not.toHaveBeenCalled();
  });

  it("preserves the reviewed bot allowlist and denies the new read", async () => {
    expect(
      [...readonlyQueryPaths]
        .filter(path => path.startsWith("staffHolidays."))
        .sort()
    ).toEqual([
      "staffHolidays.calendar",
      "staffHolidays.context",
      "staffHolidays.list",
    ]);
    for (const email of [
      READ_ONLY_PORTAL_EMAIL,
      ` ${READ_ONLY_PORTAL_EMAIL.toUpperCase()} `,
    ])
      await expect(read(input, { ...admin, email })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    expect(m.teamAvailability).not.toHaveBeenCalled();
    expect(m.getDb).not.toHaveBeenCalled();
  });

  it("rechecks the real delegated-staff registry instead of trusting an administrator-shaped request", async () => {
    const employee = { ...admin, id: 12, role: "agent" };
    m.rows.push(
      [
        {
          id: 1,
          staffUserId: 12,
          ownerUserId: 13,
          status: "revoked",
          permissions: {},
        },
      ],
      []
    );
    await expect(read(input, employee)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(m.teamAvailability).not.toHaveBeenCalled();
    expect(m.rows).toHaveLength(0);
  });

  it.each([
    { from: "2027-02-30", to: "2027-03-01" },
    { from: "2027-01-15", to: "2027-01-10" },
    { from: "2027-01-01", to: "2028-01-02" },
    { from: "1999-12-31", to: "2000-01-01" },
    { ...input, actorId: 48 },
    { ...input, requesterId: 48 },
    { ...input, staffIds: [48] },
    { ...input, scope: "approvals" },
    { ...input, status: "pending" },
    { ...input, note: "private" },
    { ...input, to: new Date("2027-01-15") },
  ])(
    "rejects malformed, oversized or authority-widening input %#",
    async value => {
      await expect(read(value)).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(m.teamAvailability).not.toHaveBeenCalled();
    }
  );

  it("accepts inclusive leap-year and full 366-day ranges without widening the old calendar contract", async () => {
    for (const value of [
      { from: "2028-02-29", to: "2028-02-29" },
      { from: "2028-01-01", to: "2028-12-31" },
    ]) {
      await read(value);
      expect(m.teamAvailability).toHaveBeenLastCalledWith(47, value);
    }
  });

  it.each([
    new Error(
      "SELECT PRIVATE_NOTE FROM staff_holiday_requests password=secret"
    ),
    new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "PRIVATE SQL" }),
  ])("sanitizes storage failures", async error => {
    m.teamAvailability.mockRejectedValue(error);
    await expect(read(input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Holiday requests could not be completed. Reload or contact Max Kelly.",
    });
  });

  it("retains a safe service authority failure", async () => {
    m.teamAvailability.mockRejectedValue(
      new TRPCError({
        code: "FORBIDDEN",
        message: "Active internal staff access is required",
      })
    );
    await expect(read(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Active internal staff access is required",
    });
  });
});
