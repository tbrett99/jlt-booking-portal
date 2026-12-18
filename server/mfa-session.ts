import { ForbiddenError } from "../shared/_core/errors";
import { ENV } from "./_core/env";
import { readMfaState, mfaFeatureEnabled } from "./mfa-service";

export const PORTAL_SESSION_ISSUER = "jlt-portal-session";
export const PORTAL_SESSION_PURPOSE = "portal_session";
import { z } from "zod";
export const supportImpersonationSchema = z
  .object({
    mode: z.literal("staff_support_v1"),
    requestId: z.uuid(),
    parentSessionId: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    parentMfaVerified: z.literal(true),
    parentMfaVerifiedAt: z.number().int().positive().safe(),
    parentExpiresAt: z.number().int().positive().safe(),
  })
  .strict();
export type SupportImpersonation = z.infer<typeof supportImpersonationSchema>;
export type PortalSession = {
  openId: string;
  appId: string;
  name: string;
  purpose?: string;
  mfaVersion?: number;
  mfaVerified?: boolean;
  mfaVerifiedAt?: number;
  impersonatedBy?: number;
  impersonatorMfaVersion?: number;
  sessionId?: string;
  supportImpersonation?: SupportImpersonation;
  exp?: number;
  iat?: number;
};

/** Only legacy Portal cookies are compatible: outbound OAuth credentials never are. */
export function parsePortalSessionPayload(
  payload: Record<string, unknown>
): PortalSession | null {
  const appId = ENV.appId || "jlt-portal";
  if (
    typeof payload.openId !== "string" ||
    !payload.openId ||
    payload.appId !== appId
  )
    return null;
  if (
    (payload.exp !== undefined &&
      (!Number.isSafeInteger(payload.exp) || Number(payload.exp) <= 0)) ||
    (payload.iat !== undefined &&
      (!Number.isSafeInteger(payload.iat) || Number(payload.iat) <= 0))
  )
    return null;
  const times = {
    ...(payload.exp === undefined ? {} : { exp: payload.exp as number }),
    ...(payload.iat === undefined ? {} : { iat: payload.iat as number }),
  };
  if (payload.purpose === undefined) {
    if (
      payload.iss !== undefined ||
      payload.aud !== undefined ||
      payload.sub !== undefined ||
      payload.token_type !== undefined ||
      payload.supportImpersonation !== undefined ||
      payload.impersonatedBy !== undefined ||
      payload.impersonatorMfaVersion !== undefined
    )
      return null;
    return {
      openId: payload.openId,
      appId,
      name: typeof payload.name === "string" ? payload.name : "",
      ...times,
    };
  }
  if (
    payload.purpose !== PORTAL_SESSION_PURPOSE ||
    payload.iss !== PORTAL_SESSION_ISSUER ||
    payload.aud !== appId
  )
    return null;
  if (
    !Number.isSafeInteger(payload.mfaVersion) ||
    Number(payload.mfaVersion) < 0 ||
    typeof payload.mfaVerified !== "boolean"
  )
    return null;
  if (
    payload.mfaVerified &&
    (!Number.isSafeInteger(payload.mfaVerifiedAt) ||
      Number(payload.mfaVerifiedAt) <= 0 ||
      Number(payload.mfaVerifiedAt) > Math.floor(Date.now() / 1000) + 30)
  )
    return null;
  if (
    payload.impersonatedBy !== undefined &&
    (!Number.isSafeInteger(payload.impersonatedBy) ||
      Number(payload.impersonatedBy) < 1)
  )
    return null;
  if (
    payload.impersonatedBy !== undefined &&
    (!Number.isSafeInteger(payload.impersonatorMfaVersion) ||
      Number(payload.impersonatorMfaVersion) < 0)
  )
    return null;
  if (
    payload.sessionId !== undefined &&
    (typeof payload.sessionId !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(payload.sessionId))
  )
    return null;
  let supportImpersonation: SupportImpersonation | undefined;
  if (payload.supportImpersonation !== undefined) {
    const parsed = supportImpersonationSchema.safeParse(
      payload.supportImpersonation
    );
    if (
      !parsed.success ||
      payload.impersonatedBy === undefined ||
      payload.sessionId === undefined ||
      payload.mfaVerified !== false ||
      payload.mfaVerifiedAt !== undefined ||
      !Number.isSafeInteger(payload.exp) ||
      !Number.isSafeInteger(payload.iat)
    )
      return null;
    supportImpersonation = parsed.data;
    if (
      supportImpersonation.parentSessionId === payload.sessionId ||
      supportImpersonation.parentMfaVerifiedAt > Number(payload.iat) ||
      supportImpersonation.parentExpiresAt < Number(payload.exp) ||
      Number(payload.exp) <= Number(payload.iat) ||
      Number(payload.exp) - Number(payload.iat) > 4 * 60 * 60
    )
      return null;
  }
  return {
    openId: payload.openId,
    appId,
    name: typeof payload.name === "string" ? payload.name : "",
    purpose: PORTAL_SESSION_PURPOSE,
    mfaVersion: Number(payload.mfaVersion),
    mfaVerified: payload.mfaVerified,
    ...(payload.mfaVerified
      ? { mfaVerifiedAt: Number(payload.mfaVerifiedAt) }
      : {}),
    ...(payload.impersonatedBy === undefined
      ? {}
      : {
          impersonatedBy: Number(payload.impersonatedBy),
          impersonatorMfaVersion: Number(payload.impersonatorMfaVersion),
        }),
    ...(payload.sessionId === undefined
      ? {}
      : { sessionId: payload.sessionId as string }),
    ...(supportImpersonation ? { supportImpersonation } : {}),
    ...times,
  };
}

export async function assertPortalMfaSession(
  userId: number,
  session: PortalSession
): Promise<void> {
  if (session.supportImpersonation !== undefined) {
    const { supportImpersonationService } = await import(
      "./support-impersonation-service"
    );
    await supportImpersonationService.validate(userId, session);
    return;
  }
  if (!mfaFeatureEnabled()) return;
  const state = await readMfaState(userId);
  if (
    state.recoveryRequired === true ||
    (session.mfaVersion ?? 0) !== state.version ||
    (state.enabled &&
      (session.mfaVerified !== true || session.impersonatedBy !== undefined))
  ) {
    throw ForbiddenError(
      "Please sign in again to complete two-factor authentication."
    );
  }
}
