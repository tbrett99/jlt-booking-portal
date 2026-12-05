import { beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_NAME } from "../shared/const";
const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  upsert: vi.fn(),
  archived: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("./db", () => ({
  getUserByOpenId: mocks.user,
  upsertUser: mocks.upsert,
}));
vi.mock("./read-only-sign-in", () => ({
  updateReadOnlyLastSignIn: mocks.audit,
}));
vi.mock("./agent-merge-identity", () => ({
  assertAgentNotMerged: mocks.archived,
}));
vi.mock("./_core/env", () => ({
  ENV: { oAuthServerUrl: "https://auth.example.test", appId: "synthetic-app" },
}));
import { sdk } from "./_core/sdk";
import {
  assertReadOnlyPortalOperationAllowed,
  isReadOnlyPortalAccount,
} from "./read-only-account";

const req = {
  headers: { cookie: `${COOKIE_NAME}=INERT_EXISTING_SESSION` },
} as any;
const baseUser = {
  id: 7001,
  openId: "agent_synthetic_bot",
  name: "Synthetic bot",
  role: "super_admin",
  email: "ordinary-admin@example.test",
  isActive: true,
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.spyOn(sdk, "verifySession").mockResolvedValue({
    openId: baseUser.openId,
    appId: "synthetic-app",
    name: baseUser.name,
  });
  mocks.user.mockResolvedValue(baseUser);
  mocks.archived.mockResolvedValue(undefined);
  mocks.upsert.mockResolvedValue(undefined);
});

describe("current-account read-only policy for existing Portal sessions", () => {
  it("reads current database email again on every request using the same previously issued session", async () => {
    const first = await sdk.authenticateRequest(req);
    expect(isReadOnlyPortalAccount(first)).toBe(false);
    mocks.user.mockResolvedValue({
      ...baseUser,
      email: "1t0pbsh3@mail.grokbot.com",
    });
    const second = await sdk.authenticateRequest(req);
    expect(isReadOnlyPortalAccount(second)).toBe(true);
    expect(() =>
      assertReadOnlyPortalOperationAllowed(
        second,
        "bookings.create",
        "mutation"
      )
    ).toThrow("This account is read-only.");
    expect(mocks.user).toHaveBeenCalledTimes(2);
    expect(mocks.user).toHaveBeenNthCalledWith(2, baseUser.openId);
  });

  it("retains only the existing sign-in audit update without changing role, email or business data", async () => {
    mocks.user.mockResolvedValue({
      ...baseUser,
      email: "1t0pbsh3@mail.grokbot.com",
    });
    const user = await sdk.authenticateRequest(req);
    expect(user.role).toBe("super_admin");
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledWith(
      baseUser.id,
      baseUser.openId,
      expect.any(Date)
    );
  });

  it("keeps an unrelated administrator writable under the same existing authentication flow", async () => {
    const user = await sdk.authenticateRequest(req);
    expect(() =>
      assertReadOnlyPortalOperationAllowed(user, "bookings.create", "mutation")
    ).not.toThrow();
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.upsert).toHaveBeenCalledWith({
      openId: baseUser.openId,
      lastSignedIn: expect.any(Date),
    });
  });

  it("does not grant read access to an inactive restricted account", async () => {
    mocks.user.mockResolvedValue({
      ...baseUser,
      email: "1t0pbsh3@mail.grokbot.com",
      isActive: false,
    });
    await expect(sdk.authenticateRequest(req)).rejects.toThrow(
      "This account is inactive"
    );
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});

describe("missing-user OAuth fallback respects the reserved read-only identity", () => {
  it.each(["1t0pbsh3@mail.grokbot.com", " 1T0PBSH3@MAIL.GROKBOT.COM "])(
    "does not create the reserved identity for %s",
    async email => {
      vi.spyOn(sdk, "verifySession").mockResolvedValue({
        openId: "synthetic_oauth",
        appId: "synthetic-app",
        name: "Synthetic",
      });
      vi.spyOn(sdk, "getUserInfoWithJwt").mockResolvedValue({
        openId: "synthetic_oauth",
        email,
        name: "Synthetic",
      } as any);
      mocks.user.mockResolvedValue(undefined);
      await expect(sdk.authenticateRequest(req)).rejects.toThrow(
        "Failed to sync user info"
      );
      expect(mocks.upsert).not.toHaveBeenCalled();
      expect(mocks.audit).not.toHaveBeenCalled();
      expect(mocks.archived).not.toHaveBeenCalled();
    }
  );

  it("preserves ordinary missing-user OAuth synchronization", async () => {
    const user = { ...baseUser, openId: "ordinary_oauth" };
    vi.spyOn(sdk, "verifySession").mockResolvedValue({
      openId: user.openId,
      appId: "synthetic-app",
      name: user.name,
    });
    vi.spyOn(sdk, "getUserInfoWithJwt").mockResolvedValue({
      openId: user.openId,
      email: user.email,
      name: user.name,
    } as any);
    mocks.user.mockResolvedValueOnce(undefined).mockResolvedValueOnce(user);
    await expect(sdk.authenticateRequest(req)).resolves.toBe(user);
    expect(mocks.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.upsert).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ openId: user.openId, email: user.email })
    );
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
