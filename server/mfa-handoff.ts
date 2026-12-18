import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import { parse } from "cookie";
import { TRPCError } from "@trpc/server";
import { COOKIE_NAME } from "../shared/const";
import { sdk } from "./_core/sdk";
import { mfaFeatureEnabled, readMfaState } from "./mfa-service";
import { freshMfaUser } from "./mfa-login";
import { and, eq, gt, isNull } from "drizzle-orm";
import {
  agentCrmProfiles,
  agentRecordMerges,
  businessStaffMemberships,
  mfaAuditEvents,
  mfaFactors,
  mfaLoginChallenges,
  mfaRecoveryCodes,
  ssoTokens,
  users,
} from "../drizzle/schema";
import { isReadOnlyPortalAccount } from "./read-only-identity";

type HandoffPurpose = "oauth-code" | "orbit-sso";

function handoffTag(
  nonce: string,
  purpose: HandoffPurpose,
  userId: number,
  version: number,
  enabled: boolean
): string {
  const hex = process.env.PORTAL_MFA_ENCRYPTION_KEY;
  if (!hex || !/^[a-fA-F0-9]{64}$/.test(hex))
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Authentication configuration unavailable.",
    });
  const key = createHmac("sha256", Buffer.from(hex, "hex"))
    .update("JLT Portal MFA handoff key v1")
    .digest();
  return createHmac("sha256", key)
    .update(JSON.stringify([purpose, userId, version, enabled, nonce]))
    .digest("hex")
    .slice(0, 32);
}

/** Same opaque hex lengths as the existing integration: 64 OAuth / 96 SSO. */
export async function createPortalHandoffToken(
  purpose: HandoffPurpose,
  userId: number,
  req: Request
): Promise<string> {
  const totalBytes = purpose === "oauth-code" ? 32 : 48;
  let session = await sdk.verifySession(
    parse(req.headers.cookie ?? "")[COOKIE_NAME],
    { allowExpiredForLifecycle: true }
  );
  if (
    session?.impersonatedBy !== undefined ||
    session?.supportImpersonation !== undefined
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Exit support impersonation before opening Orbit.",
    });
  if (!mfaFeatureEnabled()) return randomBytes(totalBytes).toString("hex");
  session = await sdk.verifySession(
    parse(req.headers.cookie ?? "")[COOKIE_NAME]
  );
  const state = await readMfaState(userId);
  const user = await freshMfaUser(userId);
  if (
    !session ||
    session.openId !== user.openId ||
    (session.mfaVersion ?? 0) !== state.version ||
    (state.enabled &&
      (session.mfaVerified !== true || session.impersonatedBy !== undefined))
  )
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Sign in again before opening Orbit.",
    });
  const nonce = randomBytes(totalBytes - 16).toString("hex");
  return (
    nonce + handoffTag(nonce, purpose, userId, state.version, state.enabled)
  );
}

export async function verifyPortalHandoffToken(
  token: string,
  purpose: HandoffPurpose,
  userId: number
) {
  const state = await readMfaState(userId);
  // Compatibility is only for never-enrolled identities, not previously revoked factors.
  if (state.version === 0 && !state.enabled) return state;
  const length = purpose === "oauth-code" ? 64 : 96;
  if (!new RegExp(`^[a-f0-9]{${length}}$`).test(token))
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Sign in again before opening Orbit.",
    });
  const nonce = token.slice(0, -32);
  const expected = handoffTag(
    nonce,
    purpose,
    userId,
    state.version,
    state.enabled
  );
  if (
    !timingSafeEqual(
      Buffer.from(expected, "hex"),
      Buffer.from(token.slice(-32), "hex")
    )
  )
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Sign in again before opening Orbit.",
    });
  return state;
}

export async function assertOrbitAccessMfa(
  userId: number,
  payload: Record<string, unknown>
): Promise<void> {
  if (payload.purpose !== undefined && payload.purpose !== "orbit_access")
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Invalid access token.",
    });
  const state = await readMfaState(userId);
  if (
    (payload.mfaVersion ?? 0) !== state.version ||
    (state.enabled && payload.mfaVerified !== true)
  )
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Sign in again before opening Orbit.",
    });
}

/** SSO has no later userinfo check: assurance and redemption share the factor lock. */
export async function consumeMfaSsoToken(
  token: string,
  recordId: number,
  userId: number
) {
  const { getDb } = await import("./db");
  const database = await getDb();
  if (!database || !mfaFeatureEnabled())
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Sign in again before opening Orbit.",
    });
  handoffTag("", "orbit-sso", userId, 0, false); // Dedicated key readiness, including never-enrolled identities.
  return database.transaction(async tx => {
    await tx
      .select({ id: mfaRecoveryCodes.id })
      .from(mfaRecoveryCodes)
      .limit(0);
    await tx.select({ id: mfaAuditEvents.id }).from(mfaAuditEvents).limit(0);
    await tx
      .select({ hash: mfaLoginChallenges.tokenHash })
      .from(mfaLoginChallenges)
      .limit(0);
    await tx
      .insert(mfaFactors)
      .values({ userId })
      .onDuplicateKeyUpdate({ set: { userId } });
    const [factor] = await tx
      .select()
      .from(mfaFactors)
      .where(eq(mfaFactors.userId, userId))
      .for("update");
    const [agent] = await tx
      .select()
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    const merged = await tx
      .select({ id: agentRecordMerges.id })
      .from(agentRecordMerges)
      .where(eq(agentRecordMerges.sourceUserId, userId))
      .limit(1)
      .for("update");
    if (
      !factor ||
      !agent ||
      !agent.isActive ||
      merged.length ||
      agent.mustChangePassword ||
      ["cancelled", "paused", "suspended"].includes(agent.portalStatus) ||
      isReadOnlyPortalAccount(agent)
    )
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Sign in again before opening Orbit.",
      });
    // Any staff relationship, including a revoked one, retains the unscoped SSO denial.
    if (agent.role === "agent") {
      const staff = await tx
        .select({ id: businessStaffMemberships.id })
        .from(businessStaffMemberships)
        .where(eq(businessStaffMemberships.staffUserId, userId))
        .limit(1)
        .for("update");
      if (staff.length)
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Business staff sign-in requires Orbit-side support.",
        });
    }
    if (factor.version !== 0 || factor.enabled) {
      if (!/^[a-f0-9]{96}$/.test(token))
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Sign in again before opening Orbit.",
        });
      const expected = handoffTag(
        token.slice(0, -32),
        "orbit-sso",
        userId,
        factor.version,
        factor.enabled
      );
      if (
        !timingSafeEqual(
          Buffer.from(expected, "hex"),
          Buffer.from(token.slice(-32), "hex")
        )
      )
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Sign in again before opening Orbit.",
        });
    }
    const at = new Date();
    const consumed = await tx
      .update(ssoTokens)
      .set({ usedAt: at })
      .where(
        and(
          eq(ssoTokens.id, recordId),
          eq(ssoTokens.token, token),
          eq(ssoTokens.userId, userId),
          isNull(ssoTokens.usedAt),
          gt(ssoTokens.expiresAt, at)
        )
      );
    if (Number((consumed as any)?.[0]?.affectedRows) !== 1)
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Token expired or already used.",
      });
    const [profile] = await tx
      .select({ uniqueAgentId: agentCrmProfiles.uniqueAgentId })
      .from(agentCrmProfiles)
      .where(eq(agentCrmProfiles.userId, userId))
      .limit(1);
    return { agent, uniqueAgentId: profile?.uniqueAgentId ?? null };
  });
}
