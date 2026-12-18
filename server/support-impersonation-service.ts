import { randomBytes, randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { Request, Response } from "express";
import { parse } from "cookie";
import { COOKIE_NAME } from "../shared/const";
import { ENV } from "./_core/env";
import { getSessionCookieOptions } from "./_core/cookies";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import { mfaFeatureEnabled, isMfaRecoveryRequired } from "./mfa-service";
import {
  assertPortalSessionRecord,
  portalSessionIdHash,
  portalSessionControlsEnabled,
  PORTAL_SESSION_ACTIVITY_THROTTLE_MS,
  type PortalSessionStatus,
} from "./portal-session-service";
import {
  parsePortalSessionPayload,
  PORTAL_SESSION_ISSUER,
  PORTAL_SESSION_PURPOSE,
  type PortalSession,
  supportImpersonationSchema,
  type SupportImpersonation,
} from "./mfa-session";
import {
  defaultSupportImpersonationStore,
  type SupportImpersonationStore,
  type SupportTransaction,
  type SupportAudit,
  type SupportAccount,
} from "./support-impersonation-store";

export const SUPPORT_MAX_MS = 4 * 60 * 60_000;
const denied = () =>
  new TRPCError({
    code: "UNAUTHORIZED",
    message:
      "Support session unavailable. Sign in again as the administrator with MFA.",
  });
const unavailable = () =>
  new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "Support session verification is temporarily unavailable.",
  });
const allowed = (u: SupportAccount | null): u is SupportAccount =>
  !!u &&
  u.isActive === true &&
  u.portalStatus === "active" &&
  u.mustChangePassword === false &&
  !u.merged &&
  !isReadOnlyPortalAccount(u);
const strictSession = (session: PortalSession) =>
  parsePortalSessionPayload({
    ...session,
    purpose: PORTAL_SESSION_PURPOSE,
    iss: PORTAL_SESSION_ISSUER,
    aud: ENV.appId || "jlt-portal",
  });
export function createSupportImpersonationService(
  options: {
    store?: SupportImpersonationStore;
    now?: () => Date;
    enabled?: () => boolean;
    randomId?: () => string;
  } = {}
) {
  const store = options.store ?? defaultSupportImpersonationStore;
  const now = options.now ?? (() => new Date());
  const enabled =
    options.enabled ??
    (() => mfaFeatureEnabled() && portalSessionControlsEnabled());
  const randomId =
    options.randomId ?? (() => randomBytes(32).toString("base64url"));
  const storage = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (e) {
      if (e instanceof TRPCError) throw e;
      throw unavailable();
    }
  };
  const parent = async (
    tx: SupportTransaction,
    session: PortalSession,
    at: Date
  ) => {
    if (
      !allowed(tx.actor) ||
      tx.actor.role !== "super_admin" ||
      !tx.actorFactor.enabled ||
      isMfaRecoveryRequired(tx.actorFactor) ||
      session.impersonatedBy !== undefined ||
      session.supportImpersonation !== undefined ||
      session.openId !== tx.actor.openId ||
      session.mfaVersion !== tx.actorFactor.version ||
      session.mfaVerified !== true ||
      !Number.isSafeInteger(session.mfaVerifiedAt) ||
      session.mfaVerifiedAt! <= 0 ||
      !Number.isSafeInteger(session.exp) ||
      !Number.isSafeInteger(session.iat) ||
      session.mfaVerifiedAt! > session.iat! ||
      session.iat! > Math.floor(at.getTime() / 1000) ||
      session.exp! * 1000 <= at.getTime()
    )
      throw denied();
    const row = assertPortalSessionRecord(tx.actor, session, tx.parent, at);
    if (session.iat !== Math.floor(row.issuedAt.getTime() / 1000))
      throw denied();
    await tx.assertLive(row, 60, session.exp!);
    return row;
  };
  const auditBinding = async (
    tx: SupportTransaction,
    session: PortalSession
  ) => {
    const claim = session.supportImpersonation!;
    const started = await tx.audit(claim.requestId, "started");
    if (
      !started ||
      started.actorEpoch !== session.impersonatorMfaVersion ||
      started.targetEpoch !== session.mfaVersion ||
      started.parentMfaVerifiedAt !== claim.parentMfaVerifiedAt ||
      started.parentExpiresAt !== claim.parentExpiresAt ||
      started.childExpiresAt !== session.exp ||
      (tx.child &&
        (tx.child.userId !== started.targetId ||
          tx.child.mfaVersion !== started.targetEpoch ||
          tx.child.absoluteExpiresAt.getTime() !==
            started.childExpiresAt * 1000 ||
          Math.floor(tx.child.issuedAt.getTime() / 1000) !== session.iat))
    )
      throw denied();
    return started;
  };
  const boundParent = (
    tx: SupportTransaction,
    child: PortalSession
  ): PortalSession => ({
    openId: tx.actor?.openId ?? "",
    appId: child.appId,
    name: "",
    purpose: PORTAL_SESSION_PURPOSE,
    sessionId: child.supportImpersonation!.parentSessionId,
    mfaVersion: child.impersonatorMfaVersion,
    mfaVerified: true,
    mfaVerifiedAt: child.supportImpersonation!.parentMfaVerifiedAt,
    exp: child.supportImpersonation!.parentExpiresAt,
    iat: tx.parent
      ? Math.floor(tx.parent.issuedAt.getTime() / 1000)
      : undefined,
  });
  const check = async (
    tx: SupportTransaction,
    session: PortalSession,
    targetId: number
  ) => {
    if (!enabled()) throw denied();
    const at = now();
    if (
      !allowed(tx.target) ||
      tx.target.role !== "agent" ||
      tx.target.id !== targetId ||
      tx.target.openId !== session.openId ||
      isMfaRecoveryRequired(tx.targetFactor) ||
      tx.targetFactor.version !== session.mfaVersion ||
      session.exp! * 1000 <= at.getTime()
    )
      throw denied();
    await parent(tx, boundParent(tx, session), at);
    const child = assertPortalSessionRecord(tx.target, session, tx.child, at);
    await tx.assertLive(child, 60, session.exp!);
    return child;
  };
  const withChild = async <T>(
    targetId: number,
    session: PortalSession,
    work: (tx: SupportTransaction) => Promise<T>
  ) => {
    const parsed = strictSession(session);
    if (
      !parsed?.supportImpersonation ||
      !parsed.sessionId ||
      !parsed.impersonatedBy
    )
      throw denied();
    return storage(() =>
      store.transaction(
        parsed.impersonatedBy!,
        targetId,
        portalSessionIdHash(parsed.supportImpersonation!.parentSessionId),
        portalSessionIdHash(parsed.sessionId!),
        work
      )
    );
  };
  const dto = (
    tx: SupportTransaction,
    session: PortalSession
  ): PortalSessionStatus => {
    const expiresAt = Math.min(
      session.exp! * 1000,
      session.supportImpersonation!.parentExpiresAt * 1000,
      tx.child!.absoluteExpiresAt.getTime(),
      tx.parent!.absoluteExpiresAt.getTime()
    );
    return {
      controlsEnabled: true,
      authenticated: true,
      serverNow: now(),
      expiresAt: new Date(expiresAt),
      idleExpiresAt: new Date(
        Math.min(
          expiresAt,
          tx.child!.lastActivityAt.getTime() + 60 * 60_000,
          tx.parent!.lastActivityAt.getTime() + 60 * 60_000
        )
      ),
      idleMinutes: 60,
      supportImpersonation: true,
    };
  };
  return {
    async issue(
      targetId: number,
      actorId: number,
      original: PortalSession,
      claim: SupportImpersonation,
      expectedTargetEpoch: number
    ) {
      if (
        !enabled() ||
        !supportImpersonationSchema.safeParse(claim).success ||
        !strictSession(original) ||
        original.impersonatedBy !== undefined ||
        original.supportImpersonation !== undefined ||
        claim.parentSessionId !== original.sessionId ||
        claim.parentExpiresAt !== original.exp ||
        claim.parentMfaVerifiedAt !== original.mfaVerifiedAt ||
        claim.parentMfaVerified !== true
      )
        throw denied();
      const sessionId = randomId();
      if (
        !/^[A-Za-z0-9_-]{43}$/.test(sessionId) ||
        sessionId === original.sessionId
      )
        throw unavailable();
      return storage(() =>
        store.transaction(
          actorId,
          targetId,
          portalSessionIdHash(original.sessionId!),
          portalSessionIdHash(sessionId),
          async tx => {
            if (!enabled()) throw denied();
            const at = now();
            const owner = await parent(tx, original, at);
            if (
              !allowed(tx.target) ||
              tx.target.role !== "agent" ||
              tx.targetFactor.version !== expectedTargetEpoch ||
              isMfaRecoveryRequired(tx.targetFactor)
            )
              throw denied();
            const absoluteExpiresAt = new Date(
              Math.floor(
                Math.min(
                  at.getTime() + SUPPORT_MAX_MS,
                  original.exp! * 1000,
                  owner.absoluteExpiresAt.getTime()
                ) / 1000
              ) * 1000
            );
            if (absoluteExpiresAt <= at) throw denied();
            const row = {
              sessionIdHash: portalSessionIdHash(sessionId),
              userId: targetId,
              mfaVersion: tx.targetFactor.version,
              issuedAt: at,
              absoluteExpiresAt,
              lastActivityAt: at,
              revokedAt: null,
            };
            await tx.insertChild(row);
            const record: SupportAudit = {
              mode: "staff_support_v1",
              requestId: claim.requestId,
              event: "started",
              actorId,
              targetId,
              reason: "CRM account support",
              at: at.toISOString(),
              parentSessionHash: owner.sessionIdHash,
              childSessionHash: row.sessionIdHash,
              actorEpoch: tx.actorFactor.version,
              targetEpoch: tx.targetFactor.version,
              parentMfaVerifiedAt: original.mfaVerifiedAt!,
              parentExpiresAt: original.exp!,
              childExpiresAt: Math.floor(absoluteExpiresAt.getTime() / 1000),
            };
            // Recheck live parent after waiting on insert; an audit failure rolls back the child.
            await tx.assertLive(owner, 60, original.exp!);
            await tx.insertAudit(record);
            await parent(tx, original, now());
            if (!enabled() || now() >= absoluteExpiresAt) throw denied();
            return {
              sessionId,
              issuedAt: at,
              absoluteExpiresAt,
              mfaVersion: row.mfaVersion,
              openId: tx.target.openId,
              name: tx.target.name ?? "",
              actorEpoch: tx.actorFactor.version,
            };
          }
        )
      );
    },
    async validate(targetId: number, session: PortalSession) {
      return withChild(targetId, session, async tx => {
        await check(tx, session, targetId);
        await auditBinding(tx, session);
        // No polling or authentication touch; recheck clocks after dataset access.
        await check(tx, session, targetId);
        return {
          mode: "staff_support_v1" as const,
          actorId: tx.actor!.id,
          targetId,
          targetName: tx.target!.name ?? "",
        };
      });
    },
    async status(targetId: number, session: PortalSession) {
      return withChild(targetId, session, async tx => {
        await check(tx, session, targetId);
        await auditBinding(tx, session);
        await check(tx, session, targetId);
        return dto(tx, session);
      });
    },
    async activity(targetId: number, session: PortalSession) {
      return withChild(targetId, session, async tx => {
        await check(tx, session, targetId);
        await auditBinding(tx, session);
        await check(tx, session, targetId);
        const at = now();
        // Both touches commit together or neither does. SQL CAS checks both clocks.
        for (const [row, exp] of [
          [tx.parent!, session.supportImpersonation!.parentExpiresAt],
          [tx.child!, session.exp!],
        ] as const) {
          if (
            at.getTime() - row.lastActivityAt.getTime() >=
            PORTAL_SESSION_ACTIVITY_THROTTLE_MS
          )
            await tx.touch(row, at, 60, exp);
        }
        await check(tx, session, targetId);
        return dto(tx, session);
      });
    },
    async finish(
      targetId: number,
      session: PortalSession,
      event: "exited" | "logged_out",
      backup?: PortalSession | null
    ) {
      return withChild(targetId, session, async tx => {
        const started = await auditBinding(tx, session);
        // Require the durable exact child and parent bindings, but not a live target.
        if (
          !tx.child ||
          !tx.parent ||
          tx.parent.userId !== started.actorId ||
          tx.parent.mfaVersion !== started.actorEpoch
        )
          throw denied();
        let restore = false;
        if (
          event === "exited" &&
          backup &&
          backup.openId === tx.actor?.openId &&
          backup.impersonatedBy === undefined &&
          backup.supportImpersonation === undefined &&
          backup.sessionId === session.supportImpersonation!.parentSessionId &&
          backup.mfaVersion === started.actorEpoch &&
          backup.mfaVerified === true &&
          backup.mfaVerifiedAt === started.parentMfaVerifiedAt &&
          backup.exp === started.parentExpiresAt
        ) {
          try {
            await parent(tx, backup, now());
            restore = true;
          } catch {
            restore = false;
          }
        }
        const at = now();
        await tx.revoke(tx.child, at);
        if (event === "logged_out") await tx.revoke(tx.parent, at);
        if (!(await tx.audit(started.requestId, event)))
          await tx.insertAudit({ ...started, event, at: at.toISOString() });
        return restore;
      });
    },
  };
}
export const supportImpersonationService = createSupportImpersonationService();

export function newSupportClaim(parent: PortalSession): SupportImpersonation {
  if (
    !parent.sessionId ||
    parent.mfaVerified !== true ||
    !parent.mfaVerifiedAt ||
    !parent.exp ||
    parent.impersonatedBy !== undefined ||
    parent.supportImpersonation !== undefined
  )
    throw denied();
  return {
    mode: "staff_support_v1",
    requestId: randomUUID(),
    parentSessionId: parent.sessionId,
    parentMfaVerified: true,
    parentMfaVerifiedAt: parent.mfaVerifiedAt,
    parentExpiresAt: parent.exp,
  };
}
export function clearImpersonationCookies(req: Request, res: Response) {
  const options = getSessionCookieOptions(req);
  for (const name of [
    COOKIE_NAME,
    "app_session_admin_backup",
    "is_impersonating",
  ])
    res.clearCookie(name, { ...options, maxAge: -1 });
}
export function supportNoStore(res: Response) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
}

/** Signed expired cookies are usable only for precise lifecycle revocation, never access. */
export async function finishSupportFromCookie(
  req: Request,
  event: "exited" | "logged_out"
) {
  const { sdk } = await import("./_core/sdk");
  const cookies = parse(req.headers.cookie ?? "");
  const session = await sdk.verifySession(cookies[COOKIE_NAME], {
    allowExpiredForLifecycle: true,
  });
  if (!session?.supportImpersonation)
    return { support: false, restore: false, token: null as string | null };
  // A deleted target need not exist: the signed openId maps to the durable audited owner.
  const { getUserByOpenId, getDb } = await import("./db");
  const target = await getUserByOpenId(session.openId);
  let targetId = target?.id;
  if (!targetId) {
    const db = await getDb();
    if (!db) throw unavailable();
    const { portalSessions } = await import("../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const [row] = await db
      .select()
      .from(portalSessions)
      .where(
        eq(
          portalSessions.sessionIdHash,
          portalSessionIdHash(session.sessionId!)
        )
      )
      .limit(1);
    targetId = row?.userId;
  }
  if (!targetId) throw denied();
  const token = cookies.app_session_admin_backup ?? null;
  const backup = event === "exited" ? await sdk.verifySession(token) : null;
  const restore = await supportImpersonationService.finish(
    targetId,
    session,
    event,
    backup
  );
  return { support: true, restore, token, expiresAt: backup?.exp };
}
