import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pool: { execute: vi.fn() },
  getPool: vi.fn(),
  read: vi.fn(),
  getDb: vi.fn(),
  verifySession: vi.fn(),
  forbidden: vi.fn(() => {
    throw new Error("Operational side effect forbidden");
  }),
}));
vi.mock("./_core/sdk", () => ({ sdk: { verifySession: mocks.verifySession } }));
vi.mock("./db", () => ({
  getDb: mocks.getDb,
  getRawDbPool: mocks.getPool,
  createInAppNotification: mocks.forbidden,
}));
vi.mock("./academy-action-submissions", () => ({
  getAcademyActionSubmissions: mocks.read,
}));
vi.mock("./email", () => ({ sendDirectEmail: mocks.forbidden }));
vi.mock("./storage", () => ({ storagePut: mocks.forbidden }));
vi.mock("./momentum", () => ({
  awardMomentum: mocks.forbidden,
  getMomentumRule: mocks.forbidden,
}));
vi.mock("./academy-email-alerts", () => ({
  dispatchAcademyEmailAlerts: mocks.forbidden,
}));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: async () => ({ managed: false }),
  assertBusinessStaffRouteAllowed: async () => {},
}));

import { agentDevelopmentRouter } from "./agent-development-router";
import { router } from "./_core/trpc";
import { COOKIE_NAME } from "../shared/const";
const root = router({ agentDevelopment: agentDevelopmentRouter });
const actor = {
  id: 1,
  openId: "admin-one",
  name: "Synthetic admin",
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  email: "admin@example.test",
};
const caller = (user: any = actor) =>
  root.createCaller({
    user,
    req: {
      headers: { cookie: `${COOKIE_NAME}=synthetic-signed-cookie` },
    } as any,
    res: { setHeader: vi.fn() } as any,
  }).agentDevelopment.admin;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getDb.mockResolvedValue(null);
  mocks.getPool.mockResolvedValue(mocks.pool);
  mocks.read.mockResolvedValue({ items: [], nextCursor: null });
  mocks.verifySession.mockResolvedValue({ openId: actor.openId });
});

describe("central action submissions actual protected router", () => {
  it("is a read-only query and binds server identity rather than accepting an agent-profile identifier", async () => {
    expect(
      (agentDevelopmentRouter._def.procedures["admin.actionSubmissions"] as any)
        ._def.type
    ).toBe("query");
    const input = {
      query: "Alex",
      campaignId: 7,
      status: "completed" as const,
      cursor: null,
      limit: 25,
    };
    await expect(caller().actionSubmissions(input)).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    expect(mocks.read).toHaveBeenCalledWith(mocks.pool, actor, input);
    expect(mocks.forbidden).not.toHaveBeenCalled();
  });
  it("supports super-admin access to the same central read", async () => {
    await caller({ ...actor, role: "super_admin" }).actionSubmissions({});
    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(mocks.forbidden).not.toHaveBeenCalled();
  });
  it("denies anonymous callers before acquiring a pool", async () => {
    await expect(caller(null).actionSubmissions({})).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(mocks.getPool).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("denies ordinary agents rather than exposing other agents' evidence", async () => {
    await expect(
      caller({ ...actor, role: "agent" }).actionSubmissions({})
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getPool).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it.each([
    null,
    { openId: "different-admin" },
    { openId: "admin-one", impersonatedBy: 7 },
    { openId: "admin-one", supportImpersonation: { mode: "staff_support_v1" } },
  ])(
    "rejects missing, mismatched or impersonated signed sessions %j before a pool read",
    async session => {
      mocks.verifySession.mockResolvedValue(session);
      await expect(caller().actionSubmissions({})).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(mocks.getPool).not.toHaveBeenCalled();
      expect(mocks.read).not.toHaveBeenCalled();
      expect(mocks.forbidden).not.toHaveBeenCalled();
    }
  );
  it.each([
    { query: "x".repeat(161) },
    { campaignId: 0 },
    { limit: 51 },
    { limit: 0 },
    { status: "paid" },
    { cursor: { submittedAt: "not-a-date", id: 1 } },
    { cursor: { submittedAt: "2026-12-19T10:00:00.000Z", id: 0 } },
  ])(
    "rejects invalid or unbounded inputs %j before pool/service work",
    async input => {
      await expect(
        caller().actionSubmissions(input as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mocks.getPool).not.toHaveBeenCalled();
      expect(mocks.read).not.toHaveBeenCalled();
      expect(mocks.forbidden).not.toHaveBeenCalled();
    }
  );
  it("fails visibly when no database pool is available", async () => {
    mocks.getPool.mockResolvedValue(undefined);
    await expect(caller().actionSubmissions({})).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("propagates the protected reader's current-authority rejection without side effects", async () => {
    const { TRPCError } = await import("@trpc/server");
    mocks.read.mockRejectedValue(
      new TRPCError({
        code: "FORBIDDEN",
        message: "Current admin authority required",
      })
    );
    await expect(caller().actionSubmissions({})).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mocks.forbidden).not.toHaveBeenCalled();
  });
});
