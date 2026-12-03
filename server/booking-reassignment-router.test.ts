import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const mock = vi.hoisted(() => ({
  search: vi.fn(),
  history: vi.fn(),
  reassign: vi.fn(),
  businessStaff: false,
}));
vi.mock("./booking-reassignment", () => ({
  searchBookingReassignmentAgents: mock.search,
  getBookingReassignmentHistory: mock.history,
  reassignBookingAgent: mock.reassign,
}));
vi.mock("./business-staff-access", async importOriginal => {
  const actual =
    await importOriginal<typeof import("./business-staff-access")>();
  return {
    ...actual,
    getBusinessStaffAuthority: vi.fn(async () => ({
      managed: mock.businessStaff,
      active: mock.businessStaff,
    })),
    assertBusinessStaffRouteAllowed: vi.fn(async () => undefined),
  };
});
import { appRouter } from "./routers";

function caller(role: "admin" | "super_admin" | "agent" | null) {
  const user =
    role == null
      ? null
      : {
          id: 7,
          name: "Synthetic User",
          role,
          isActive: true,
          openId: "offline-test",
        };
  return appRouter.createCaller({ user, req: {}, res: {} } as TrpcContext)
    .bookings;
}
const payload = {
  bookingId: 44,
  newAgentId: 11,
  expectedAgentId: 10,
  reason: "Correct allocation",
};
const endpoints = [
  ["reassignmentAgents", { query: "Synthetic" }],
  ["reassignmentHistory", { bookingId: 44 }],
  ["reassignAgent", payload],
] as const;

describe("admin booking reassignment actual router boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.businessStaff = false;
    mock.search.mockResolvedValue({ agents: [], hasMore: false });
    mock.history.mockResolvedValue([]);
    mock.reassign.mockResolvedValue({
      success: true,
      bookingId: 44,
      previousAgentId: 10,
      agentId: 11,
    });
  });
  it.each(endpoints)(
    "anonymous %s denies before reassignment service access",
    async (name, input) => {
      await expect(
        (caller(null)[name] as (input: unknown) => Promise<unknown>)(input)
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(mock.search).not.toHaveBeenCalled();
      expect(mock.history).not.toHaveBeenCalled();
      expect(mock.reassign).not.toHaveBeenCalled();
    }
  );
  it.each(endpoints)(
    "independent agent cannot call %s",
    async (name, input) => {
      await expect(
        (caller("agent")[name] as (input: unknown) => Promise<unknown>)(input)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mock.search).not.toHaveBeenCalled();
      expect(mock.history).not.toHaveBeenCalled();
      expect(mock.reassign).not.toHaveBeenCalled();
    }
  );
  it.each(endpoints)(
    "business staff cannot call %s even if route boundary permits the request",
    async (name, input) => {
      mock.businessStaff = true;
      await expect(
        (caller("agent")[name] as (input: unknown) => Promise<unknown>)(input)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mock.search).not.toHaveBeenCalled();
      expect(mock.history).not.toHaveBeenCalled();
      expect(mock.reassign).not.toHaveBeenCalled();
    }
  );
  it.each(["admin", "super_admin"] as const)(
    "%s calls the dedicated transfer with the authenticated actor and trimmed reason",
    async role => {
      await expect(
        caller(role).reassignAgent({
          ...payload,
          reason: "  Correct allocation  ",
        })
      ).resolves.toMatchObject({ agentId: 11 });
      expect(mock.reassign).toHaveBeenCalledWith(
        payload,
        expect.objectContaining({ id: 7, role })
      );
    }
  );
  it.each(["admin", "super_admin"] as const)(
    "%s can search and read history, with actor passed for fresh service verification",
    async role => {
      await caller(role).reassignmentAgents({ query: "  Synthetic  " });
      await caller(role).reassignmentHistory({ bookingId: 44 });
      expect(mock.search).toHaveBeenCalledWith(
        { query: "Synthetic" },
        expect.objectContaining({ id: 7, role })
      );
      expect(mock.history).toHaveBeenCalledWith(
        44,
        expect.objectContaining({ id: 7, role })
      );
    }
  );
  it.each([
    { ...payload, bookingId: 0 },
    { ...payload, bookingId: 1.5 },
    { ...payload, newAgentId: -1 },
    { ...payload, newAgentId: Infinity },
    { ...payload, expectedAgentId: 0 },
    { ...payload, reason: "  " },
    { ...payload, reason: "ab" },
    { ...payload, reason: "x".repeat(501) },
    { ...payload, overrideFinancialHistory: true },
    { ...payload, actorId: 999 },
  ])(
    "strict transfer input rejects invalid or override fields %#",
    async input => {
      await expect(caller("admin").reassignAgent(input)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expect(mock.reassign).not.toHaveBeenCalled();
    }
  );
  it.each([
    { query: "x" },
    { query: " " },
    { query: "x".repeat(101) },
    { query: "Valid", includeStaff: true },
  ])(
    "strict search input cannot expand eligible target scope %#",
    async input => {
      await expect(
        caller("admin").reassignmentAgents(input)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mock.search).not.toHaveBeenCalled();
    }
  );
  it.each([
    { bookingId: 0 },
    { bookingId: 1.5 },
    { bookingId: 44, agentId: 99 },
  ])(
    "strict history input cannot accept arbitrary owner scope %#",
    async input => {
      await expect(
        caller("admin").reassignmentHistory(input)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mock.history).not.toHaveBeenCalled();
    }
  );
});
