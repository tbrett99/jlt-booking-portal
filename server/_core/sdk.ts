import { AXIOS_TIMEOUT_MS, COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { ForbiddenError } from "@shared/_core/errors";
import axios, { type AxiosInstance } from "axios";
import { parse as parseCookieHeader } from "cookie";
import type { Request } from "express";
import { SignJWT, jwtVerify } from "jose";
import type { User } from "../../drizzle/schema";
import * as db from "../db";
import { ENV } from "./env";
import { assertAgentNotMerged } from "../agent-merge-identity";
import { isReadOnlyPortalAccount } from "../read-only-identity";
import { updateReadOnlyLastSignIn } from "../read-only-sign-in";
import { readMfaState, mfaFeatureEnabled } from "../mfa-service";
import {
  assertPortalMfaSession,
  parsePortalSessionPayload,
  PORTAL_SESSION_ISSUER,
  PORTAL_SESSION_PURPOSE,
  type PortalSession,
} from "../mfa-session";
import {
  portalSessionControlsEnabled,
  portalSessionService,
} from "../portal-session-service";
import type {
  ExchangeTokenRequest,
  ExchangeTokenResponse,
  GetUserInfoResponse,
  GetUserInfoWithJwtRequest,
  GetUserInfoWithJwtResponse,
} from "./types/manusTypes";
// Utility function
const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

export type SessionPayload = {
  openId: string;
  appId: string;
  name: string;
  mfaVersion?: number;
  mfaVerified?: boolean;
  impersonatedBy?: number;
  impersonatorMfaVersion?: number;
  supportImpersonation?: PortalSession["supportImpersonation"];
};

const EXCHANGE_TOKEN_PATH = `/webdev.v1.WebDevAuthPublicService/ExchangeToken`;
const GET_USER_INFO_PATH = `/webdev.v1.WebDevAuthPublicService/GetUserInfo`;
const GET_USER_INFO_WITH_JWT_PATH = `/webdev.v1.WebDevAuthPublicService/GetUserInfoWithJwt`;
const CRON_OPEN_ID_PREFIX = "cron_";

export type AuthenticatedUser = User & {
  taskUid?: string;
  isCron?: boolean;
};

function buildCronUser(
  userInfo: GetUserInfoWithJwtResponse
): AuthenticatedUser {
  const now = new Date();
  return {
    id: -1,
    openId: userInfo.openId,
    name: userInfo.name || "Manus Scheduled Task",
    email: null,
    loginMethod: null,
    role: "agent",
    createdAt: now,
    updatedAt: now,
    lastSignedIn: now,
    taskUid: userInfo.taskUid ?? undefined,
    isCron: true,
  } as AuthenticatedUser;
}

class OAuthService {
  constructor(private client: ReturnType<typeof axios.create>) {
    console.log("[OAuth] Initialized with baseURL:", ENV.oAuthServerUrl);
    if (!ENV.oAuthServerUrl) {
      console.error(
        "[OAuth] ERROR: OAUTH_SERVER_URL is not configured! Set OAUTH_SERVER_URL environment variable."
      );
    }
  }

  private decodeState(state: string): string {
    const redirectUri = atob(state);
    return redirectUri;
  }

  async getTokenByCode(
    code: string,
    state: string
  ): Promise<ExchangeTokenResponse> {
    const payload: ExchangeTokenRequest = {
      clientId: ENV.appId,
      grantType: "authorization_code",
      code,
      redirectUri: this.decodeState(state),
    };

    const { data } = await this.client.post<ExchangeTokenResponse>(
      EXCHANGE_TOKEN_PATH,
      payload
    );

    return data;
  }

  async getUserInfoByToken(
    token: ExchangeTokenResponse
  ): Promise<GetUserInfoResponse> {
    const { data } = await this.client.post<GetUserInfoResponse>(
      GET_USER_INFO_PATH,
      {
        accessToken: token.accessToken,
      }
    );

    return data;
  }
}

const createOAuthHttpClient = (): AxiosInstance =>
  axios.create({
    baseURL: ENV.oAuthServerUrl,
    timeout: AXIOS_TIMEOUT_MS,
  });

class SDKServer {
  private readonly client: AxiosInstance;
  private readonly oauthService: OAuthService;

  constructor(client: AxiosInstance = createOAuthHttpClient()) {
    this.client = client;
    this.oauthService = new OAuthService(this.client);
  }

  private deriveLoginMethod(
    platforms: unknown,
    fallback: string | null | undefined
  ): string | null {
    if (fallback && fallback.length > 0) return fallback;
    if (!Array.isArray(platforms) || platforms.length === 0) return null;
    const set = new Set<string>(
      platforms.filter((p): p is string => typeof p === "string")
    );
    if (set.has("REGISTERED_PLATFORM_EMAIL")) return "email";
    if (set.has("REGISTERED_PLATFORM_GOOGLE")) return "google";
    if (set.has("REGISTERED_PLATFORM_APPLE")) return "apple";
    if (
      set.has("REGISTERED_PLATFORM_MICROSOFT") ||
      set.has("REGISTERED_PLATFORM_AZURE")
    )
      return "microsoft";
    if (set.has("REGISTERED_PLATFORM_GITHUB")) return "github";
    const first = Array.from(set)[0];
    return first ? first.toLowerCase() : null;
  }

  /**
   * Exchange OAuth authorization code for access token
   * @example
   * const tokenResponse = await sdk.exchangeCodeForToken(code, state);
   */
  async exchangeCodeForToken(
    code: string,
    state: string
  ): Promise<ExchangeTokenResponse> {
    return this.oauthService.getTokenByCode(code, state);
  }

  /**
   * Get user information using access token
   * @example
   * const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);
   */
  async getUserInfo(accessToken: string): Promise<GetUserInfoResponse> {
    const data = await this.oauthService.getUserInfoByToken({
      accessToken,
    } as ExchangeTokenResponse);
    const loginMethod = this.deriveLoginMethod(
      (data as any)?.platforms,
      (data as any)?.platform ?? data.platform ?? null
    );
    return {
      ...(data as any),
      platform: loginMethod,
      loginMethod,
    } as GetUserInfoResponse;
  }

  private parseCookies(cookieHeader: string | undefined) {
    if (!cookieHeader) {
      return new Map<string, string>();
    }

    const parsed = parseCookieHeader(cookieHeader);
    return new Map(Object.entries(parsed));
  }

  private getSessionSecret() {
    const secret = ENV.cookieSecret;
    return new TextEncoder().encode(secret);
  }

  /**
   * Create a session token for a Manus user openId
   * @example
   * const sessionToken = await sdk.createSessionToken(userInfo.openId);
   */
  async createSessionToken(
    openId: string,
    options: {
      expiresInMs?: number;
      name?: string;
      mfaVersion?: number;
      mfaVerified?: boolean;
      impersonatedBy?: number;
      impersonatorMfaVersion?: number;
      supportImpersonation?: PortalSession["supportImpersonation"];
      supportParentSession?: PortalSession;
    } = {}
  ): Promise<string> {
    const user = await db.getUserByOpenId(openId);
    if (user) await assertAgentNotMerged(user.id);
    if (!user && mfaFeatureEnabled()) throw ForbiddenError("User not found");
    if (
      !user &&
      portalSessionControlsEnabled() &&
      !openId.startsWith(CRON_OPEN_ID_PREFIX)
    )
      throw ForbiddenError("User not found");
    const state = user
      ? await readMfaState(user.id)
      : { enabled: false, version: 0, recoveryRequired: false };
    if (options.supportImpersonation !== undefined) {
      if (
        !user ||
        !options.supportParentSession ||
        options.mfaVerified === true ||
        (options as PortalSession).mfaVerifiedAt !== undefined
      )
        throw ForbiddenError("Invalid support session.");
      return this.signSession(
        {
          openId,
          appId: ENV.appId || "jlt-portal",
          name: options.name || "",
          mfaVersion: options.mfaVersion ?? state.version,
          mfaVerified: false,
          impersonatedBy: options.impersonatedBy,
          impersonatorMfaVersion: options.impersonatorMfaVersion,
          supportImpersonation: options.supportImpersonation,
        },
        options
      );
    }
    if (options.impersonatedBy !== undefined && user?.role === "agent")
      throw ForbiddenError(
        "Agent support requires a verified staff delegation."
      );
    if (
      state.recoveryRequired === true ||
      (options.mfaVersion ?? state.version) !== state.version ||
      (state.enabled &&
        (options.mfaVerified !== true || options.impersonatedBy !== undefined))
    ) {
      throw ForbiddenError(
        "Two-factor authentication must be completed before creating a session."
      );
    }
    return this.signSession(
      {
        openId,
        appId: ENV.appId || "jlt-portal",
        name: options.name || "",
        mfaVersion: state.version,
        mfaVerified: state.enabled && options.mfaVerified === true,
        ...(options.impersonatedBy === undefined
          ? {}
          : {
              impersonatedBy: options.impersonatedBy,
              impersonatorMfaVersion: options.impersonatorMfaVersion,
            }),
      },
      options
    );
  }

  async signSession(
    payload: SessionPayload,
    options: { expiresInMs?: number; supportParentSession?: PortalSession } = {}
  ): Promise<string> {
    if (payload.supportImpersonation !== undefined) {
      const { supportImpersonationService } = await import(
        "../support-impersonation-service"
      );
      const parent = options.supportParentSession;
      const target = await db.getUserByOpenId(payload.openId);
      if (
        !parent ||
        !target ||
        !payload.impersonatedBy ||
        payload.appId !== (ENV.appId || "jlt-portal") ||
        payload.mfaVerified !== false ||
        (payload as PortalSession).mfaVerifiedAt !== undefined ||
        payload.impersonatorMfaVersion !== parent.mfaVersion
      )
        throw ForbiddenError("Invalid support session.");
      const issued = await supportImpersonationService.issue(
        target.id,
        payload.impersonatedBy,
        parent,
        payload.supportImpersonation,
        payload.mfaVersion ?? 0
      );
      if (payload.mfaVersion !== issued.mfaVersion)
        throw ForbiddenError("Target security changed. Start again.");
      return new SignJWT({
        openId: issued.openId,
        appId: payload.appId,
        name: issued.name,
        purpose: PORTAL_SESSION_PURPOSE,
        mfaVersion: issued.mfaVersion,
        mfaVerified: false,
        impersonatedBy: payload.impersonatedBy,
        impersonatorMfaVersion: issued.actorEpoch,
        supportImpersonation: payload.supportImpersonation,
        sessionId: issued.sessionId,
      })
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setIssuer(PORTAL_SESSION_ISSUER)
        .setAudience(ENV.appId || "jlt-portal")
        .setIssuedAt(Math.floor(issued.issuedAt.getTime() / 1000))
        .setExpirationTime(
          Math.floor(issued.absoluteExpiresAt.getTime() / 1000)
        )
        .sign(this.getSessionSecret());
    }
    if (payload.impersonatedBy !== undefined) {
      const target = await db.getUserByOpenId(payload.openId);
      if (!target || target.role === "agent" || target.role === "super_admin")
        throw ForbiddenError(
          "Agent support requires a verified staff delegation."
        );
      const state = await readMfaState(target.id);
      if (
        state.enabled ||
        state.recoveryRequired ||
        state.version !== (payload.mfaVersion ?? 0)
      )
        throw ForbiddenError(
          "Authenticator-protected accounts cannot be impersonated."
        );
    }
    const issuedAt = Date.now();
    const expiresInMs = options.expiresInMs ?? ONE_YEAR_MS;
    let persisted: Awaited<ReturnType<typeof portalSessionService.issue>> =
      null;
    if (
      mfaFeatureEnabled() &&
      !portalSessionControlsEnabled() &&
      !payload.openId.startsWith(CRON_OPEN_ID_PREFIX)
    ) {
      const user = await db.getUserByOpenId(payload.openId);
      if (user) {
        const state = await readMfaState(user.id);
        if (state.recoveryRequired === true)
          throw ForbiddenError(
            "Complete authenticator recovery before creating a session."
          );
        if (
          (payload.mfaVersion ?? 0) !== state.version ||
          (state.enabled &&
            (payload.mfaVerified !== true ||
              payload.impersonatedBy !== undefined))
        )
          throw ForbiddenError(
            "Two-factor authentication must be completed before creating a session."
          );
      }
      if (payload.impersonatedBy !== undefined) {
        const administrator = await db.getUserById(payload.impersonatedBy);
        if (
          administrator &&
          (await readMfaState(administrator.id)).recoveryRequired === true
        ) {
          throw ForbiddenError("Please sign in again as the administrator.");
        }
      }
    }
    if (
      portalSessionControlsEnabled() &&
      !payload.openId.startsWith(CRON_OPEN_ID_PREFIX)
    ) {
      const user = await db.getUserByOpenId(payload.openId);
      if (!user) throw ForbiddenError("User not found");
      if (!isReadOnlyPortalAccount(user)) {
        await assertAgentNotMerged(user.id);
        const state = await readMfaState(user.id);
        if (
          state.recoveryRequired === true ||
          (payload.mfaVersion ?? 0) !== state.version ||
          (state.enabled &&
            (payload.mfaVerified !== true ||
              payload.impersonatedBy !== undefined))
        )
          throw ForbiddenError(
            "Two-factor authentication must be completed before creating a session."
          );
        if (payload.impersonatedBy !== undefined) {
          const administrator = await db.getUserById(payload.impersonatedBy);
          if (
            !administrator ||
            administrator.role !== "super_admin" ||
            !administrator.isActive ||
            ["cancelled", "paused", "suspended"].includes(
              administrator.portalStatus
            )
          )
            throw ForbiddenError("Impersonation administrator is unavailable.");
          await assertAgentNotMerged(administrator.id);
          const adminMfa = await readMfaState(administrator.id);
          if (
            adminMfa.recoveryRequired === true ||
            adminMfa.version !== payload.impersonatorMfaVersion
          )
            throw ForbiddenError("Please sign in again as the administrator.");
        }
        persisted = await portalSessionService.issue(
          user,
          state.version,
          options.expiresInMs
        );
      }
    }
    const tokenIssuedAt = persisted?.issuedAt.getTime() ?? issuedAt;
    const expirationSeconds = persisted
      ? Math.floor(persisted.absoluteExpiresAt.getTime() / 1000)
      : Math.floor((issuedAt + expiresInMs) / 1000);
    const secretKey = this.getSessionSecret();

    return new SignJWT({
      openId: payload.openId,
      appId: payload.appId,
      name: payload.name,
      purpose: PORTAL_SESSION_PURPOSE,
      mfaVersion: payload.mfaVersion ?? 0,
      mfaVerified: payload.mfaVerified === true,
      ...(payload.mfaVerified === true
        ? { mfaVerifiedAt: Math.floor(tokenIssuedAt / 1000) }
        : {}),
      ...(payload.impersonatedBy === undefined
        ? {}
        : {
            impersonatedBy: payload.impersonatedBy,
            impersonatorMfaVersion: payload.impersonatorMfaVersion,
          }),
      ...(persisted ? { sessionId: persisted.sessionId } : {}),
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(PORTAL_SESSION_ISSUER)
      .setAudience(ENV.appId || "jlt-portal")
      .setIssuedAt(Math.floor(tokenIssuedAt / 1000))
      .setExpirationTime(expirationSeconds)
      .sign(secretKey);
  }

  async verifySession(
    cookieValue: string | undefined | null,
    options: { allowExpiredForLifecycle?: boolean } = {}
  ): Promise<PortalSession | null> {
    if (!cookieValue) {
      console.warn("[Auth] Missing session cookie");
      return null;
    }

    try {
      const secretKey = this.getSessionSecret();
      const { payload } = await jwtVerify(cookieValue, secretKey, {
        algorithms: ["HS256"],
        ...(options.allowExpiredForLifecycle
          ? { currentDate: new Date(0) }
          : {}),
      });
      return parsePortalSessionPayload(payload as Record<string, unknown>);
    } catch (error) {
      console.warn("[Auth] Session verification failed");
      return null;
    }
  }

  async getUserInfoWithJwt(
    jwtToken: string
  ): Promise<GetUserInfoWithJwtResponse> {
    const payload: GetUserInfoWithJwtRequest = {
      jwtToken,
      projectId: ENV.appId,
    };

    const { data } = await this.client.post<GetUserInfoWithJwtResponse>(
      GET_USER_INFO_WITH_JWT_PATH,
      payload
    );

    const loginMethod = this.deriveLoginMethod(
      (data as any)?.platforms,
      (data as any)?.platform ?? data.platform ?? null
    );
    return {
      ...(data as any),
      platform: loginMethod,
      loginMethod,
    } as GetUserInfoWithJwtResponse;
  }

  async authenticateRequest(req: Request): Promise<AuthenticatedUser> {
    // Regular authentication flow
    const cookies = this.parseCookies(req.headers.cookie);
    const sessionCookie = cookies.get(COOKIE_NAME);
    const session = await this.verifySession(sessionCookie);

    if (!session) {
      throw ForbiddenError("Invalid session cookie");
    }

    if (session.openId.startsWith(CRON_OPEN_ID_PREFIX)) {
      const userInfo = await this.getUserInfoWithJwt(sessionCookie ?? "");
      if (!userInfo.taskUid)
        throw ForbiddenError("Cron session missing task UID");
      return buildCronUser(userInfo);
    }

    const sessionUserId = session.openId;
    const signedInAt = new Date();
    let user = await db.getUserByOpenId(sessionUserId);

    // If user not in DB, sync from OAuth server automatically.
    // Skip OAuth sync for locally-created users (openId starts with "agent_") —
    // these users were created via the portal's own password system and are not
    // registered with Manus OAuth, so calling getUserInfoWithJwt would fail.
    // An existing cookie must not recreate a deleted MFA identity with version zero.
    if (!user && mfaFeatureEnabled()) throw ForbiddenError("User not found");
    if (!user && portalSessionControlsEnabled())
      throw ForbiddenError("User not found");
    if (!user && !sessionUserId.startsWith("agent_")) {
      try {
        const userInfo = await this.getUserInfoWithJwt(sessionCookie ?? "");
        if (isReadOnlyPortalAccount(userInfo))
          throw ForbiddenError("User not found");
        await db.upsertUser({
          openId: userInfo.openId,
          name: userInfo.name || null,
          email: userInfo.email ?? null,
          loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
          lastSignedIn: signedInAt,
        });
        user = await db.getUserByOpenId(userInfo.openId);
      } catch (error) {
        console.error("[Auth] Failed to sync user from OAuth");
        throw ForbiddenError("Failed to sync user info");
      }
    }

    if (!user) {
      throw ForbiddenError("User not found");
    }

    // Enforce deactivation on every authenticated route, not only tRPC context.
    // Verified synthetic cron users return earlier and retain their existing scope.
    if (user.isActive !== true) {
      throw ForbiddenError("This account is inactive");
    }
    await assertAgentNotMerged(user.id);
    if (
      session.impersonatedBy !== undefined &&
      !session.supportImpersonation &&
      (user.role === "agent" || user.role === "super_admin")
    )
      throw ForbiddenError(
        "Agent support requires a verified staff delegation."
      );
    await assertPortalMfaSession(user.id, session);
    await portalSessionService.assertAuthenticated(user, session);
    if (
      (mfaFeatureEnabled() || portalSessionControlsEnabled()) &&
      session.impersonatedBy !== undefined &&
      !session.supportImpersonation
    ) {
      const administrator = await db.getUserById(session.impersonatedBy);
      if (
        !administrator ||
        administrator.role !== "super_admin" ||
        !administrator.isActive ||
        ["cancelled", "paused", "suspended"].includes(
          administrator.portalStatus
        )
      )
        throw ForbiddenError("Impersonation administrator is unavailable.");
      await assertAgentNotMerged(administrator.id);
      const adminMfa = await readMfaState(administrator.id);
      if (
        adminMfa.recoveryRequired === true ||
        adminMfa.version !== session.impersonatorMfaVersion
      )
        throw ForbiddenError("Please sign in again as the administrator.");
    }
    if (isReadOnlyPortalAccount(user)) {
      await updateReadOnlyLastSignIn(user.id, user.openId, signedInAt);
    } else {
      await db.upsertUser({
        openId: user.openId,
        lastSignedIn: signedInAt,
      });
    }

    return user;
  }
}

export const sdk = new SDKServer();
