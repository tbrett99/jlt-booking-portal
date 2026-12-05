import { describe, expect, it, vi, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import type { Request, Response } from "express";

const state = vi.hoisted(() => ({
  getDb: vi.fn(),
  secret: "readonly-external-access-test-secret",
}));

vi.mock("./db", () => ({ getDb: state.getDb }));
vi.mock("./_core/env", () => ({ ENV: { cookieSecret: state.secret } }));

import { isReadOnlyPortalAccount } from "./read-only-account";
import { legacyExternalSignInAllowed } from "./business-staff-external-access";
import { oauth2Router } from "./oauth2-server";

function routeHandler(path: string): any {
  const layer = (oauth2Router as any).stack.find(
    (item: any) => item.route?.path === path
  );
  if (!layer?.route) throw new Error(`OAuth route ${path} missing`);
  return layer.route.stack[0].handle;
}

function response() {
  return {
    statusCode: 200,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json: vi.fn(),
    send: vi.fn(),
    redirect: vi.fn(),
  } as any as Response & {
    statusCode: number;
    json: ReturnType<typeof vi.fn>;
    send: ReturnType<typeof vi.fn>;
  };
}

beforeEach(() => {
  state.getDb.mockReset();
});

describe("readonly external access", () => {
  it("matches only the normalized owner email and ignores role or flags", () => {
    expect(
      isReadOnlyPortalAccount({ email: "  1T0PBSH3@MAIL.GROKBOT.COM " })
    ).toBe(true);
    expect(
      isReadOnlyPortalAccount({ email: "1t0pbsh3@mail.grokbot.com.evil" })
    ).toBe(false);
    expect(isReadOnlyPortalAccount({ email: undefined })).toBe(false);
    expect(isReadOnlyPortalAccount(null)).toBe(false);
  });

  it("rejects readonly legacy external sign-in before business-staff queries", async () => {
    await expect(
      legacyExternalSignInAllowed({
        id: 13,
        role: "agent",
        email: "  1T0PBSH3@MAIL.GROKBOT.COM ",
        isActive: true,
        portalStatus: "active",
      })
    ).resolves.toBe(false);
    expect(state.getDb).not.toHaveBeenCalled();
  });

  it("rejects a bearer token using fresh DB email, not the token profile", async () => {
    const token = jwt.sign(
      {
        sub: "13",
        email: "old@example.test",
        role: "agent",
        openId: "readonly-owner",
        aud: "crm",
      },
      state.secret,
      { expiresIn: "1h" }
    );

    const db = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(() =>
              Promise.resolve([
                {
                  id: 13,
                  email: "1t0pbsh3@mail.grokbot.com",
                  name: "Readonly",
                  role: "admin",
                  openId: "readonly-owner",
                  isActive: true,
                  portalStatus: "active",
                  mustChangePassword: false,
                },
              ])
            ),
          })),
        })),
      })),
    };
    state.getDb.mockResolvedValue(db);

    const res = response();
    await routeHandler("/userinfo")(
      { headers: { authorization: `Bearer ${token}` } } as Request,
      res,
      vi.fn()
    );
    expect(res.statusCode).toBe(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: "invalid_token" })
    );
    expect(res.json.mock.calls[0][0]).not.toHaveProperty("email");
  });
});
