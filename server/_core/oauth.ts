import type { Express, Request, Response } from "express";
import * as db from "../db";
import { sdk } from "./sdk";
import { isReadOnlyPortalAccount } from "../read-only-identity";
import { updateReadOnlyLastSignIn } from "../read-only-sign-in";
import { beginPortalLogin } from "../mfa-login";

function getQueryParam(req: Request, key: string): string | undefined {
  const value = req.query[key];
  return typeof value === "string" ? value : undefined;
}

export function registerOAuthRoutes(app: Express) {
  app.get("/api/oauth/callback", async (req: Request, res: Response) => {
    const code = getQueryParam(req, "code");
    const state = getQueryParam(req, "state");

    if (!code || !state) {
      res.status(400).json({ error: "code and state are required" });
      return;
    }

    try {
      const tokenResponse = await sdk.exchangeCodeForToken(code, state);
      const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);

      if (!userInfo.openId) {
        res.status(400).json({ error: "openId missing from user info" });
        return;
      }

      const existing = await db.getUserByOpenId(userInfo.openId);
      if (isReadOnlyPortalAccount(existing) || isReadOnlyPortalAccount(userInfo)) {
        if (!existing || !isReadOnlyPortalAccount(existing) || !existing.isActive) {
          res.status(403).json({ error: "Account authentication unavailable" });
          return;
        }
        await updateReadOnlyLastSignIn(existing.id, existing.openId, new Date());
      } else {
        await db.upsertUser({
          openId: userInfo.openId,
          name: userInfo.name || null,
          email: userInfo.email ?? null,
          loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
          lastSignedIn: new Date(),
        });
      }

      const account = await db.getUserByOpenId(userInfo.openId);
      if (!account || !account.isActive || ["cancelled", "paused", "suspended"].includes(account.portalStatus)) {
        res.status(403).json({ error: "Account authentication unavailable" });
        return;
      }
      const login = await beginPortalLogin(account, req, res, true);
      res.redirect(302, login.mfaRequired ? "/login?mfa=1" : "/");
    } catch (error) {
      console.error("[OAuth] Callback failed");
      res.status(500).json({ error: "OAuth callback failed" });
    }
  });
}
