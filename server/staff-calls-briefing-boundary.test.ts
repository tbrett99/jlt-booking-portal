import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const boundary = vi.hoisted(() => ({ database: vi.fn() }));
vi.mock("./db", () => ({ getDb: boundary.database }));
import { staffCallsRouter } from "./staff-calls-router";

function caller(authenticated: boolean) {
  return staffCallsRouter.createCaller({
    user: authenticated
      ? { id: 9, role: "admin", isActive: true, mustChangePassword: false }
      : null,
    req: {},
    res: {},
  } as TrpcContext);
}

beforeEach(() => {
  vi.clearAllMocks();
  boundary.database.mockImplementation(async () => {
    throw new Error(
      "Private SQL: notes=synthetic-private-body credential=synthetic-secret"
    );
  });
});

describe("call participant briefing router boundary", () => {
  it("denies an anonymous read before touching database or participant records", async () => {
    await expect(
      caller(false).participantBriefing({ callId: 1, participantId: 2 })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(boundary.database).not.toHaveBeenCalled();
  });

  it.each([
    { callId: 0, participantId: 2 },
    { callId: 1, participantId: -1 },
    { callId: 1.5, participantId: 2 },
    { callId: Number.MAX_SAFE_INTEGER + 1, participantId: 2 },
    { callId: 1, participantId: 2, agentId: 3 },
    { callId: 1, participantId: 2, sections: ["finance"] },
    { callId: 1, participantId: 2, role: "super_admin" },
  ])(
    "rejects malformed or browser-selected authority before a read: %j",
    async input => {
      await expect(
        caller(true).participantBriefing(input as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(boundary.database).not.toHaveBeenCalled();
    }
  );

  it("sanitizes a private read failure instead of serializing SQL, notes or credentials", async () => {
    let failure: unknown;
    try {
      await caller(true).participantBriefing({ callId: 1, participantId: 2 });
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "The private diary operation could not be completed. Please reload or contact an administrator.",
    });
    expect((failure as Error).message).not.toContain("synthetic-private-body");
    expect((failure as Error).message).not.toContain("synthetic-secret");
    expect(boundary.database).toHaveBeenCalledOnce();
  });
});
