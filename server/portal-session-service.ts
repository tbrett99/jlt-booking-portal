import { createHash, randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { Request } from "express";
import { parse } from "cookie";
import { COOKIE_NAME } from "../shared/const";
import type { User } from "../drizzle/schema";
import type { PortalSession } from "./mfa-session";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import {
  defaultPortalSessionStore,
  type PortalSessionRecord,
  type PortalSessionStore,
} from "./portal-session-store";

export const PORTAL_SESSION_MAX_MS = 12 * 60 * 60 * 1000;
export const PORTAL_SESSION_ACTIVITY_THROTTLE_MS = 30_000;
export type PortalSessionStatus = {
  controlsEnabled: boolean;
  authenticated: boolean;
  serverNow: Date;
  expiresAt: Date | null;
  idleExpiresAt: Date | null;
  idleMinutes: number | null;
  supportImpersonation?: boolean;
};
type SessionUser = Pick<
  User,
  "id" | "openId" | "email" | "role" | "isActive" | "portalStatus"
> & { isCron?: boolean };
export function portalSessionControlsEnabled(): boolean {
  return process.env.PORTAL_SESSION_CONTROLS_ENABLED === "true";
}
export function portalSessionIdHash(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex");
}
export function validPortalSessionId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}
export function portalSessionIdleMinutes(
  user: Pick<User, "role">,
  session?: Pick<PortalSession, "impersonatedBy">
): number {
  return session?.impersonatedBy !== undefined ||
    user.role === "admin" ||
    user.role === "super_admin"
    ? 60
    : 30;
}
const expired = () =>
  new TRPCError({
    code: "UNAUTHORIZED",
    message: "Your session has expired. Please sign in again.",
  });
const unavailable = () =>
  new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message:
      "Session verification is temporarily unavailable. Please try again.",
  });
const human = (user: SessionUser) =>
  !user.isCron && !isReadOnlyPortalAccount(user);
const active = (user: SessionUser) =>
  Number.isSafeInteger(user.id) &&
  user.id > 0 &&
  user.isActive === true &&
  !["cancelled", "paused", "suspended"].includes(user.portalStatus);

/** Reuse identical expiry/revocation rules while a caller holds this session row locked. */
export function assertPortalSessionRecord(
  user: SessionUser,
  session: PortalSession,
  row: PortalSessionRecord | null,
  serverNow: Date
) {
  if (
    !active(user) ||
    !validPortalSessionId(session.sessionId) ||
    session.openId !== user.openId ||
    !row ||
    row.sessionIdHash !== portalSessionIdHash(session.sessionId) ||
    row.userId !== user.id ||
    row.mfaVersion !== (session.mfaVersion ?? 0) ||
    row.revokedAt !== null
  )
    throw expired();
  const issued = row.issuedAt.getTime();
  const absolute = row.absoluteExpiresAt.getTime();
  const activity = row.lastActivityAt.getTime();
  const current = serverNow.getTime();
  if (
    ![issued, absolute, activity, current].every(Number.isFinite) ||
    issued > current ||
    absolute <= issued ||
    absolute - issued > PORTAL_SESSION_MAX_MS ||
    activity < issued ||
    activity > current ||
    current >= absolute ||
    current >= activity + portalSessionIdleMinutes(user, session) * 60_000
  )
    throw expired();
  return row;
}

/** Injectable clock/store for tests; production has no in-process session state. */
export function createPortalSessionService(
  options: {
    store?: PortalSessionStore;
    enabled?: () => boolean;
    now?: () => Date;
    randomId?: () => string;
  } = {}
) {
  const store = options.store ?? defaultPortalSessionStore;
  const enabled = options.enabled ?? portalSessionControlsEnabled;
  const clock = options.now ?? (() => new Date());
  const randomId =
    options.randomId ?? (() => randomBytes(32).toString("base64url"));
  const now = () => new Date(clock().getTime());
  const storage = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch {
      throw unavailable();
    }
  };
  const applies = (user: SessionUser) => enabled() && human(user);
  const blank = (
    controlsEnabled: boolean,
    authenticated: boolean,
    serverNow: Date
  ): PortalSessionStatus => ({
    controlsEnabled,
    authenticated,
    serverNow,
    expiresAt: null,
    idleExpiresAt: null,
    idleMinutes: null,
  });
  const validate = assertPortalSessionRecord;
  const read = async (
    user: SessionUser,
    session: PortalSession,
    serverNow: Date
  ) => {
    if (
      !validPortalSessionId(session.sessionId) ||
      session.openId !== user.openId
    )
      throw expired();
    const row = await storage(() =>
      store.find(portalSessionIdHash(session.sessionId!))
    );
    return validate(
      user,
      session,
      row,
      new Date(Math.max(serverNow.getTime(), now().getTime()))
    );
  };
  const dto = (
    user: SessionUser,
    session: PortalSession,
    row: PortalSessionRecord,
    serverNow: Date
  ): PortalSessionStatus => ({
    controlsEnabled: true,
    authenticated: true,
    serverNow,
    expiresAt: new Date(row.absoluteExpiresAt),
    idleExpiresAt: new Date(
      Math.min(
        row.absoluteExpiresAt.getTime(),
        row.lastActivityAt.getTime() +
          portalSessionIdleMinutes(user, session) * 60_000
      )
    ),
    idleMinutes: portalSessionIdleMinutes(user, session),
  });
  return {
    applies,
    async issue(user: SessionUser, mfaVersion: number, expiresInMs?: number) {
      if (!applies(user)) return null;
      if (!active(user) || !Number.isSafeInteger(mfaVersion) || mfaVersion < 0)
        throw expired();
      const issuedAt = now();
      const duration = expiresInMs ?? PORTAL_SESSION_MAX_MS;
      if (!Number.isFinite(duration) || duration <= 0) throw expired();
      // Match JWT whole-second exp exactly, and honor shorter caller limits (e.g. impersonation).
      const absoluteExpiresAt = new Date(
        Math.floor(
          (issuedAt.getTime() + Math.min(duration, PORTAL_SESSION_MAX_MS)) /
            1000
        ) * 1000
      );
      if (absoluteExpiresAt <= issuedAt) throw expired();
      const sessionId = randomId();
      if (!validPortalSessionId(sessionId)) throw unavailable();
      await storage(() =>
        store.insert({
          sessionIdHash: portalSessionIdHash(sessionId),
          userId: user.id,
          mfaVersion,
          issuedAt,
          absoluteExpiresAt,
          lastActivityAt: issuedAt,
          revokedAt: null,
        })
      );
      return { sessionId, issuedAt, absoluteExpiresAt };
    },
    async assertAuthenticated(
      user: SessionUser,
      session: PortalSession
    ): Promise<void> {
      if (session.supportImpersonation) {
        const { supportImpersonationService } = await import(
          "./support-impersonation-service"
        );
        await supportImpersonationService.validate(user.id, session);
        return;
      }
      if (!applies(user)) return;
      await read(user, session, now());
    },
    async status(
      user: SessionUser | null,
      session: PortalSession | null
    ): Promise<PortalSessionStatus> {
      const serverNow = now();
      if (session?.supportImpersonation) {
        if (!user)
          return {
            ...blank(enabled(), false, serverNow),
            supportImpersonation: true,
          };
        const { supportImpersonationService } = await import(
          "./support-impersonation-service"
        );
        try {
          return await supportImpersonationService.status(user.id, session);
        } catch (e) {
          if (e instanceof TRPCError && e.code === "UNAUTHORIZED")
            return {
              ...blank(enabled(), false, now()),
              supportImpersonation: true,
            };
          throw e;
        }
      }
      if (!enabled() || (user && !human(user)))
        return blank(false, !!user, serverNow);
      if (!user || !session) return blank(true, false, serverNow);
      try {
        const row = await read(user, session, serverNow);
        const responseNow = now();
        return dto(
          user,
          session,
          validate(user, session, row, responseNow),
          responseNow
        );
      } catch (error) {
        if (error instanceof TRPCError && error.code === "UNAUTHORIZED")
          return blank(true, false, now());
        throw error;
      }
    },
    async activity(
      user: SessionUser,
      session: PortalSession
    ): Promise<PortalSessionStatus> {
      let serverNow = now();
      if (session.supportImpersonation) {
        const { supportImpersonationService } = await import(
          "./support-impersonation-service"
        );
        return supportImpersonationService.activity(user.id, session);
      }
      if (!applies(user)) return blank(false, true, serverNow);
      const row = await read(user, session, serverNow);
      if (
        serverNow.getTime() - row.lastActivityAt.getTime() >=
        PORTAL_SESSION_ACTIVITY_THROTTLE_MS
      ) {
        // Capture a fresh clock immediately before CAS; time spent awaiting SQL cannot revive expiry.
        serverNow = now();
        validate(user, session, row, serverNow);
        await storage(() =>
          store.touch(row, serverNow, portalSessionIdleMinutes(user, session))
        );
      }
      // A lost CAS may mean revocation/expiry, not just another successful activity.
      serverNow = now();
      const fresh = await read(user, session, serverNow);
      serverNow = now();
      return dto(
        user,
        session,
        validate(user, session, fresh, serverNow),
        serverNow
      );
    },
    async revoke(session: PortalSession): Promise<void> {
      if (!enabled() || !validPortalSessionId(session.sessionId)) return;
      await storage(() =>
        store.revoke(portalSessionIdHash(session.sessionId!), now())
      );
    },
  };
}

export const portalSessionService = createPortalSessionService();

/** Public logout may lack an authenticated context after idle expiry; verify its signed cookie. */
export async function revokeCurrentPortalSession(req: Request): Promise<void> {
  const token = parse(req.headers.cookie ?? "")[COOKIE_NAME];
  if (!token) return;
  const { sdk } = await import("./_core/sdk");
  const session = await sdk.verifySession(token, {
    allowExpiredForLifecycle: true,
  });
  if (session?.supportImpersonation) {
    const { finishSupportFromCookie } = await import(
      "./support-impersonation-service"
    );
    await finishSupportFromCookie(req, "logged_out");
    return;
  }
  if (session) await portalSessionService.revoke(session);
}
