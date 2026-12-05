import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  byId: vi.fn(),
  reset: vi.fn(),
  createReset: vi.fn(),
  update: vi.fn(),
  used: vi.fn(),
  send: vi.fn(),
}));
vi.mock("./db", async importOriginal => ({
  ...(await importOriginal<any>()),
  getUserForLoginByEmail: mocks.login,
  getUserById: mocks.byId,
  getPasswordResetToken: mocks.reset,
  createPasswordResetToken: mocks.createReset,
  updateUserPassword: mocks.update,
  markPasswordResetTokenUsed: mocks.used,
}));
vi.mock("./email", async importOriginal => ({
  ...(await importOriginal<any>()),
  sendPasswordResetEmail: mocks.send,
}));
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
const ctx = {
  user: null,
  req: { headers: {}, protocol: "https" },
  res: { cookie: vi.fn(), clearCookie: vi.fn() },
} as unknown as TrpcContext;
beforeEach(() => {
  vi.resetAllMocks();
  mocks.reset.mockResolvedValue({
    id: 81,
    userId: 7001,
    usedAt: null,
    expiresAt: new Date(Date.now() + 60000),
  });
});

describe("anonymous credential recovery cannot change the restricted identity", () => {
  it("does not let an anonymous session seed or overwrite administrator templates", async () => {
    await expect(
      appRouter.createCaller(ctx).auth.seedTemplates()
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it("returns the non-enumerating forgot-password response without issuing a token or sending mail", async () => {
    mocks.login.mockResolvedValue({
      id: 7001,
      email: "1t0pbsh3@mail.grokbot.com",
      isActive: true,
      loginMethod: "password",
    });
    await expect(
      appRouter.createCaller(ctx).auth.forgotPassword({
        email: "1t0pbsh3@mail.grokbot.com",
        origin: "https://portal.example.test",
      })
    ).resolves.toEqual({ success: true });
    expect(mocks.createReset).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("rejects an already-issued reset token after fresh account lookup without consuming it or changing credentials", async () => {
    mocks.byId.mockResolvedValue({
      id: 7001,
      email: "1t0pbsh3@mail.grokbot.com",
    });
    await expect(
      appRouter.createCaller(ctx).auth.resetPassword({
        token: "inert-existing-token",
        newPassword: "synthetic-test-password",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.byId).toHaveBeenCalledWith(7001);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.used).not.toHaveBeenCalled();
  });
  it("does not create or substitute the configured read-only identity via public self-registration", async () => {
    await expect(
      appRouter.createCaller(ctx).auth.selfRegister({
        name: "Synthetic",
        email: "1t0pbsh3@mail.grokbot.com",
        password: "synthetic-test-password",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });
  it("preserves normal password recovery token and email behavior for unrelated active users", async () => {
    mocks.login.mockResolvedValue({
      id: 7002,
      email: "ordinary@example.test",
      name: "Ordinary",
      isActive: true,
      loginMethod: "password",
    });
    await expect(
      appRouter.createCaller(ctx).auth.forgotPassword({
        email: "ordinary@example.test",
        origin: "https://portal.example.test",
      })
    ).resolves.toEqual({ success: true });
    expect(mocks.createReset).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
});
