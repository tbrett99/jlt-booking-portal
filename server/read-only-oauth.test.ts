import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ row: {} as any, verify: vi.fn() }));
vi.mock("jsonwebtoken", () => ({
  default: { verify: mocks.verify, sign: vi.fn() },
}));
vi.mock("./_core/env", () => ({
  ENV: {
    cookieSecret: "inert-test-secret",
    oAuthServerUrl: "https://auth.example.test",
    appId: "synthetic",
  },
}));
vi.mock("./db", () => ({
  getDb: async () => {
    const chain: any = {
      from: () => chain,
      where: () => chain,
      limit: async () => [mocks.row],
    };
    return { select: () => chain };
  },
}));
import { oauth2Router } from "./oauth2-server";
const handler = (oauth2Router as any).stack.find(
  (layer: any) => layer.route?.path === "/userinfo"
).route.stack[0].handle;
function response() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body: any) => {
    res.body = body;
    return res;
  };
  return res;
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.verify.mockReturnValue({
    sub: "7001",
    email: "old-admin@example.test",
    role: "super_admin",
  });
  mocks.row = {
    id: 7001,
    email: "1t0pbsh3@mail.grokbot.com",
    name: "Synthetic bot",
    role: "super_admin",
    isActive: true,
    mustChangePassword: false,
    portalStatus: "active",
  };
});
describe("already-issued OAuth bearer tokens use fresh account restrictions", () => {
  it("rejects a previously writable token before returning any userinfo", async () => {
    const res = response();
    await handler(
      { headers: { authorization: "Bearer inert-existing-token" } },
      res
    );
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toBe("invalid_token");
    expect(res.body).not.toHaveProperty("email");
    expect(res.body).not.toHaveProperty("openId");
  });
  it("does not trust a stale token email instead of the current normalized database email", async () => {
    mocks.row.email = " 1T0PBSH3@MAIL.GROKBOT.COM ";
    const res = response();
    await handler(
      { headers: { authorization: "Bearer inert-existing-token" } },
      res
    );
    expect(res.statusCode).toBe(401);
  });
  it("preserves ordinary administrator userinfo under the same existing token flow", async () => {
    mocks.row.email = "ordinary-admin@example.test";
    const res = response();
    await handler(
      { headers: { authorization: "Bearer inert-existing-token" } },
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      email: "ordinary-admin@example.test",
      role: "super_admin",
    });
  });
});
