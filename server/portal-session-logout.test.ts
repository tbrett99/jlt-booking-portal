import { afterEach, describe, expect, it, vi } from "vitest";
import { appRouter } from "./routers";
import * as sessions from "./portal-session-service";
import { COOKIE_NAME } from "../shared/const";
import type { TrpcContext } from "./_core/context";
function context() {
  const calls: Array<{ name: string; options: Record<string, unknown> }> = [];
  const ctx = {
    user: null,
    req: {
      protocol: "https",
      headers: { cookie: "app_session_id=signed-session-placeholder" },
    },
    res: {
      clearCookie(name: string, options: Record<string, unknown>) {
        calls.push({ name, options });
      },
    },
  } as unknown as TrpcContext;
  return { ctx, calls };
}
afterEach(() => vi.restoreAllMocks());
describe("Explicit Portal logout integrates current-session revocation", () => {
  it("revokes the signed current request before clearing its cookie and reporting success", async () => {
    const { ctx, calls } = context();
    const revoke = vi
      .spyOn(sessions, "revokeCurrentPortalSession")
      .mockImplementation(async request => {
        expect(request).toBe(ctx.req);
        expect(calls).toEqual([]);
      });
    await expect(appRouter.createCaller(ctx).auth.logout()).resolves.toEqual({
      success: true,
    });
    expect(revoke).toHaveBeenCalledOnce();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      name: COOKIE_NAME,
      options: { maxAge: -1, httpOnly: true, secure: true },
    });
  });
  it("does not falsely report completed logout or clear only the browser cookie when server revocation fails", async () => {
    const { ctx, calls } = context();
    vi.spyOn(sessions, "revokeCurrentPortalSession").mockRejectedValue(
      new Error("Session service unavailable")
    );
    await expect(appRouter.createCaller(ctx).auth.logout()).rejects.toThrow();
    expect(calls).toEqual([]);
  });
  it("waits for server completion rather than leaving a detached revocation promise", async () => {
    const { ctx, calls } = context();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => {
      finish = resolve;
    });
    let entered = false;
    vi.spyOn(sessions, "revokeCurrentPortalSession").mockImplementation(
      async () => {
        entered = true;
        await pending;
      }
    );
    const result = appRouter.createCaller(ctx).auth.logout();
    await vi.waitFor(() => expect(entered).toBe(true));
    expect(calls).toEqual([]);
    finish();
    await expect(result).resolves.toEqual({ success: true });
    expect(calls).toHaveLength(1);
  });
});
