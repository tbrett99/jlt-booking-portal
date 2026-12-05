import { describe, expect, it, vi } from "vitest";
import { appRouter } from "./routers";
import { READ_ONLY_PORTAL_EMAIL } from "./read-only-account";
import {
  readOnlyQueryPaths,
  readOnlyMutationPaths,
} from "./read-only-query-paths";
import type { TrpcContext } from "./_core/context";

function context(email = READ_ONLY_PORTAL_EMAIL): TrpcContext {
  return {
    user: {
      id: 7001,
      openId: "agent_synthetic_readonly",
      name: "Synthetic read-only administrator",
      email,
      role: "super_admin",
      isActive: true,
      tempPassword: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      lastSignedIn: new Date(0),
    } as NonNullable<TrpcContext["user"]>,
    req: { headers: {}, protocol: "https" } as TrpcContext["req"],
    res: {
      cookie: vi.fn(),
      clearCookie: vi.fn(),
    } as unknown as TrpcContext["res"],
  };
}
const procedures = Object.entries(appRouter._def.procedures);
const businessWrites = procedures.filter(
  ([path, procedure]) =>
    procedure._def.type !== "query" &&
    !["auth.logout", "auth.changePassword"].includes(path) &&
    !readOnlyMutationPaths.has(path)
);

describe("registered Portal read-only account boundary", () => {
  it.each(businessWrites.map(([path]) => [path]))(
    "blocks %s before its resolver or input middleware",
    async path => {
      let procedure: any = appRouter.createCaller(context());
      for (const part of path.split(".")) procedure = procedure[part];
      await expect(procedure(undefined)).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "This account is read-only.",
      });
    }
  );

  it("keeps the existing administrator role and exposes only the read-only capability", async () => {
    const user = await appRouter.createCaller(context()).auth.me();
    expect(user).toMatchObject({
      role: "super_admin",
      email: READ_ONLY_PORTAL_EMAIL,
      readOnly: true,
    });
    expect(user).not.toHaveProperty("tempPassword");
  });

  it("does not change another administrator's authentication projection", async () => {
    const user = await appRouter
      .createCaller(context("ordinary-admin@example.test"))
      .auth.me();
    expect(user?.role).toBe("super_admin");
    expect(user).not.toHaveProperty("readOnly");
  });

  it("allows logout without any business operation", async () => {
    const ctx = context();
    await expect(appRouter.createCaller(ctx).auth.logout()).resolves.toEqual({
      success: true,
    });
    expect(ctx.res.clearCookie).toHaveBeenCalled();
    expect(ctx.res.cookie).not.toHaveBeenCalled();
  });

  it("has an explicit registered query-only allowlist", () => {
    expect(readOnlyQueryPaths.has("auth.me")).toBe(true);
    expect(readOnlyQueryPaths.size).toBeGreaterThan(250);
    for (const path of Array.from(readOnlyQueryPaths)) {
      expect(appRouter._def.procedures[path]?._def.type, path).toBe("query");
    }
  });
});
