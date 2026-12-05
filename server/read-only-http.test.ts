import { describe, expect, it } from "vitest";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";

const ctx = {
  user: {
    id: 7001,
    openId: "agent_readonly_http",
    email: "1t0pbsh3@mail.grokbot.com",
    role: "super_admin",
    name: "Synthetic bot",
    isActive: true,
  },
  req: { headers: {}, protocol: "https" },
  res: { cookie() {}, clearCookie() {} },
} as unknown as TrpcContext;

const writes = [
  "bookings.create",
  "users.impersonate",
  "sso.generateToken",
  "auth.selfRegister",
  "settings.setNotificationsPaused",
  "inbox.triggerImport",
  "managementHq.saveCosts",
  "staffHolidays.decide",
];

describe("read-only direct HTTP adapter", () => {
  it.each(writes)(
    "rejects an authenticated direct request to %s",
    async path => {
      // Registered names are checked below; malformed input must never reach a write resolver.
      expect(appRouter._def.procedures[path]?._def.type, path).toBe("mutation");
      const response = await fetchRequestHandler({
        endpoint: "/api/trpc",
        router: appRouter,
        createContext: () => ctx,
        req: new Request("https://portal.example.test/api/trpc/" + path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ json: {} }),
        }),
      });
      expect(response.status).toBe(403);
      const body = await response.json();
      expect(body.error.json).toMatchObject({
        message: "This account is read-only.",
        data: { code: "FORBIDDEN" },
      });
    }
  );

  it("returns the read-only capability on an ordinary authenticated GET", async () => {
    const response = await fetchRequestHandler({
      endpoint: "/api/trpc",
      router: appRouter,
      createContext: () => ctx,
      req: new Request("https://portal.example.test/api/trpc/auth.me"),
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result.data.json).toMatchObject({
      email: "1t0pbsh3@mail.grokbot.com",
      role: "super_admin",
      readOnly: true,
    });
  });

  it("rejects anonymous template seeding before any resolver or database work", async () => {
    const response = await fetchRequestHandler({
      endpoint: "/api/trpc",
      router: appRouter,
      createContext: () => ({ ...ctx, user: null }),
      req: new Request(
        "https://portal.example.test/api/trpc/auth.seedTemplates",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ json: {} }),
        }
      ),
    });
    expect(response.status).toBe(401);
    const body = await response.json();
    expect(body.error.json.data.code).toBe("UNAUTHORIZED");
  });
});
