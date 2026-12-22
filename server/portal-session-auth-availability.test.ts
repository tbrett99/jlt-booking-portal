import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import { HttpError } from "@shared/_core/errors";
import { createContext } from "./_core/context";
import { adminProcedure, protectedProcedure, publicProcedure, router } from "./_core/trpc";
import { portalSessionRouter } from "./portal-session-router";

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  verifySession: vi.fn(),
  handler: vi.fn(),
}));

vi.mock("./_core/sdk", () => ({ sdk: mocks }));

const request = () => ({ headers: {} }) as any;
const response = () => ({ setHeader: vi.fn() }) as any;
const context = (overrides: Record<string, unknown> = {}) => ({
  req: request(),
  res: response(),
  user: null,
  ...overrides,
});

const authRouter = router({
  auth: router({
    me: publicProcedure.query(async ({ ctx }) => {
      mocks.handler();
      return ctx.user;
    }),
  }),
});
const privateRouter = router({
  protectedRead: protectedProcedure.query(async () => {
    mocks.handler();
    return "private";
  }),
  adminRead: adminProcedure.query(async () => {
    mocks.handler();
    return "admin";
  }),
});
const portalRootRouter = router({ portalSession: portalSessionRouter });

const call = (root: any, ctx: any) => root.createCaller(ctx);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.verifySession.mockResolvedValue(null);
});

describe("authentication availability boundary", () => {
  it("marks unknown SDK/database failures without exposing the error", async () => {
    const raw = new Error("SQL private token=must-not-leak");
    mocks.authenticateRequest.mockRejectedValue(raw);

    const ctx = await createContext({ req: request(), res: response() } as any);

    expect(ctx.user).toBeNull();
    expect(ctx.authenticationUnavailable).toBe(true);
    expect(JSON.stringify(ctx)).not.toContain("must-not-leak");

    await expect(call(authRouter, ctx).auth.me()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Authentication temporarily unavailable. Please retry.",
    });
    await expect(call(privateRouter, ctx).protectedRead()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Authentication temporarily unavailable. Please retry.",
    });
    await expect(call(privateRouter, ctx).adminRead()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Authentication temporarily unavailable. Please retry.",
    });
    expect(mocks.handler).not.toHaveBeenCalled();
  });

  it("uses the same safe internal response for real portal status and activity procedures", async () => {
    mocks.authenticateRequest.mockRejectedValue(new Error("DB unavailable"));
    const ctx = await createContext({ req: request(), res: response() } as any);
    const caller = call(portalRootRouter, ctx).portalSession;

    await expect(caller.status()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Authentication temporarily unavailable. Please retry.",
    });
    await expect(caller.activity()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Authentication temporarily unavailable. Please retry.",
    });
    expect(mocks.verifySession).not.toHaveBeenCalled();
  });

  it("preserves ordinary public availability, including login-like public procedures", async () => {
    const publicRouter = router({
      loginLike: publicProcedure.mutation(async () => {
        mocks.handler();
        return { available: true };
      }),
    });
    const ctx = context({ authenticationUnavailable: true });

    await expect(call(publicRouter, ctx).loginLike()).resolves.toEqual({
      available: true,
    });
    expect(mocks.handler).toHaveBeenCalledTimes(1);
  });

  it.each([
    new HttpError(401, "expired"),
    new HttpError(403, "revoked or missing"),
    new TRPCError({ code: "UNAUTHORIZED", message: "denied" }),
    new TRPCError({ code: "FORBIDDEN", message: "denied" }),
  ])("preserves genuine authentication denial %s as normal anonymous context", async denial => {
    mocks.authenticateRequest.mockRejectedValue(denial);
    const ctx = await createContext({ req: request(), res: response() } as any);

    expect(ctx.user).toBeNull();
    expect(ctx.authenticationUnavailable).toBeUndefined();
    await expect(call(authRouter, ctx).auth.me()).resolves.toBeNull();
    await expect(call(privateRouter, ctx).protectedRead()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(call(privateRouter, ctx).adminRead()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it.each([
    { isActive: false, portalStatus: "active" },
    { isActive: true, portalStatus: "paused" },
    { isActive: true, portalStatus: "suspended" },
    { isActive: true, portalStatus: "cancelled" },
  ])("keeps inactive/blocked users as ordinary denials (%j)", async user => {
    mocks.authenticateRequest.mockResolvedValue({ id: 47, role: "admin", ...user });
    const ctx = await createContext({ req: request(), res: response() } as any);

    expect(ctx.user).toBeNull();
    expect(ctx.authenticationUnavailable).toBeUndefined();
    await expect(call(privateRouter, ctx).protectedRead()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });
});
