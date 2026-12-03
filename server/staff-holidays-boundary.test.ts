import { describe, expect, it } from "vitest";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";

const context = {
  user: null,
  req: { headers: {} },
  res: {},
} as TrpcContext;

const cases = [
  ["context", undefined],
  ["list", { scope: "mine" }],
  ["calendar", { from: "2090-01-01", to: "2090-01-31", staffIds: [47] }],
  [
    "create",
    {
      clientRequestId: "11111111-1111-4111-8111-111111111111",
      startDate: "2090-01-02",
      endDate: "2090-01-03",
      note: "Synthetic private note; must never be saved by an anonymous caller.",
    },
  ],
  ["decide", { id: 1, expectedVersion: 1, decision: "approved" }],
  ["cancel", { id: 1, expectedVersion: 1 }],
  ["retryNotification", { id: 1 }],
] as const;

describe("staff holidays mounted authentication boundary", () => {
  it.each(cases)(
    "denies anonymous %s at the real app boundary",
    async (name, input) => {
      const caller = appRouter.createCaller(context).staffHolidays;
      await expect(
        (caller[name] as (input?: unknown) => Promise<unknown>)(input)
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }
  );

  it("exposes only a content-free holiday capability in public health", async () => {
    const result = await appRouter
      .createCaller(context)
      .system.health({ timestamp: 0 });
    expect(result.staffHolidayRequestsAndApproval).toBe(1);
    expect(result.staffCallLearningFirstOverview).toBe(1);
    expect(result.privateStaffCalls).toBe(1);
    expect(
      Object.values(result).every(value => value === true || value === 1)
    ).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(
      /max@|requester|decisionNote|startDate|notificationStatus/
    );
  });
});
