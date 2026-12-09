import type { Request, Response } from "express";
import { parse } from "cookie";
import { TRPCError } from "@trpc/server";
import { COOKIE_NAME, ONE_YEAR_MS } from "../shared/const";
import type { User } from "../drizzle/schema";
import { sdk } from "./_core/sdk";
import { getSessionCookieOptions } from "./_core/cookies";
import { getUserById } from "./db";
import { assertAgentNotMerged } from "./agent-merge-identity";
import {
  readMfaState,
  createMfaLoginChallenge,
  cancelMfaLoginChallenge,
} from "./mfa-service";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import { portalSessionControlsEnabled, PORTAL_SESSION_MAX_MS } from "./portal-session-service";

export const MFA_LOGIN_COOKIE = "jlt_mfa_login";
export const MFA_SESSION_MS = 12 * 60 * 60 * 1000;

export function mfaCookieToken(req: Request): string | undefined {
  return parse(req.headers.cookie ?? "")[MFA_LOGIN_COOKIE];
}

export function clearMfaLoginCookie(req: Request, res: Response): void {
  res.clearCookie(MFA_LOGIN_COOKIE, {
    ...getSessionCookieOptions(req),
    sameSite: "lax",
  });
}

/** Security mutations are same-origin; no browser-controlled host is a trusted origin. */
export function assertMfaMutationOrigin(req: Request): void {
  const origin = req.headers.origin;
  const configured = (
    process.env.PORTAL_MFA_ALLOWED_ORIGINS ?? "https://portal.thejltgroup.co.uk"
  )
    .split(",")
    .map(s => s.trim());
  const development =
    process.env.NODE_ENV !== "production" &&
    typeof origin === "string" &&
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (
    typeof origin !== "string" ||
    (!configured.includes(origin) && !development)
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Open Security in the Portal to continue.",
    });
  }
}

export async function freshMfaUser(userId: number): Promise<User> {
  const user = await getUserById(userId);
  if (
    !user ||
    user.isActive !== true ||
    ["cancelled", "paused", "suspended"].includes(user.portalStatus)
  ) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Account authentication unavailable.",
    });
  }
  await assertAgentNotMerged(user.id);
  return user;
}

export async function issuePortalSession(
  user: User,
  req: Request,
  res: Response,
  version?: number,
  verified = false,
  persistent = false
): Promise<void> {
  const controlled = portalSessionControlsEnabled() && !isReadOnlyPortalAccount(user);
  const duration = controlled ? PORTAL_SESSION_MAX_MS : verified ? MFA_SESSION_MS : ONE_YEAR_MS;
  const token = await sdk.createSessionToken(user.openId, {
    name: user.name ?? user.email ?? "",
    expiresInMs: duration,
    ...(version === undefined ? {} : { mfaVersion: version }),
    mfaVerified: verified,
  });
  res.cookie(COOKIE_NAME, token, {
    ...getSessionCookieOptions(req),
    ...(verified || persistent ? { maxAge: duration } : {}),
  });
  clearMfaLoginCookie(req, res);
}

/** Called only AFTER successful primary authentication, never from a user-ID input. */
export async function beginPortalLogin(
  user: User,
  req: Request,
  res: Response,
  oauthCallback = false
): Promise<{ mfaRequired: boolean }> {
  const state = await readMfaState(user.id);
  if (!state.enabled) {
    await issuePortalSession(
      user,
      req,
      res,
      state.version,
      false,
      oauthCallback
    );
    return { mfaRequired: false };
  }
  if (isReadOnlyPortalAccount(user))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This account is read-only.",
    });
  if (!oauthCallback) assertMfaMutationOrigin(req);
  const old = mfaCookieToken(req);
  if (old) await cancelMfaLoginChallenge(old);
  const challenge = await createMfaLoginChallenge(user.id, user.openId, {
    version: state.version,
    ...(oauthCallback ? {} : { passwordHash: user.tempPassword ?? undefined }),
  });
  res.clearCookie(COOKIE_NAME, getSessionCookieOptions(req));
  res.cookie(MFA_LOGIN_COOKIE, challenge.token, {
    ...getSessionCookieOptions(req),
    sameSite: "lax",
    maxAge: Math.max(0, challenge.expiresAt.getTime() - Date.now()),
  });
  return { mfaRequired: true };
}
