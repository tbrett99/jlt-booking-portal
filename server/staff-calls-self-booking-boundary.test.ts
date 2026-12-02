import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const boundary = vi.hoisted(() => ({
  service: Object.fromEntries(
    [
      "context",
      "hosts",
      "agents",
      "diary",
      "mine",
      "get",
      "availability",
      "book",
      "reschedule",
      "cancel",
      "cancelParticipant",
      "reconcile",
      "saveNotes",
      "shareRecap",
      "draftFollowUp",
      "agentHistory",
      "selfBookingHosts",
      "selfAvailability",
      "selfBook",
      "selfReschedule",
      "selfCancel",
      "selfReconcile",
    ].map(name => [name, vi.fn()])
  ),
  report: vi.fn(),
}));
vi.mock("./staff-calls-service", () => ({
  staffCallsService: boundary.service,
}));
vi.mock("./staff-calls-reporting", () => ({
  getStaffCallReport: boundary.report,
}));
import { staffCallsRouter } from "./staff-calls-router";

const startAt = new Date("2090-01-02T12:00:00Z");
const endAt = new Date("2090-01-02T12:15:00Z");
const requestId = "11111111-1111-4111-8111-111111111111";
const cases = [
  ["selfBookingHosts", undefined],
  [
    "selfAvailability",
    { hostUserId: 7, appointmentType: "support", from: startAt, to: endAt },
  ],
  [
    "selfBook",
    {
      requestId,
      hostUserId: 7,
      appointmentType: "support",
      reasonKey: "training_follow_up",
      startAt,
      endAt,
    },
  ],
  [
    "selfReschedule",
    { requestId, callId: 31, expectedVersion: 1, startAt, endAt },
  ],
  [
    "selfCancel",
    { requestId, callId: 31, expectedVersion: 1, reason: "Cannot attend" },
  ],
  ["selfReconcile", { requestId }],
] as const;

describe("staff-call self-service authentication boundary", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(cases)(
    "denies anonymous %s before service or provider access",
    async (name, input) => {
      const caller = staffCallsRouter.createCaller({
        user: null,
        req: {},
        res: {},
      } as TrpcContext);
      await expect(
        (caller[name] as (input?: unknown) => Promise<unknown>)(input)
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      for (const service of Object.values(boundary.service))
        expect(service).not.toHaveBeenCalled();
      expect(boundary.report).not.toHaveBeenCalled();
    }
  );
});
