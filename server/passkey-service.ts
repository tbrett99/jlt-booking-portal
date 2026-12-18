import { createHash, randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import * as simpleWebAuthn from "@simplewebauthn/server";
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import {
  authenticationResponseSchema,
  registrationResponseSchema,
  passkeyCredentialIdSchema,
  passkeyLabelSchema,
  PASSKEY_RP_ID,
  PASSKEY_ORIGIN,
  PASSKEY_RP_NAME,
  PASSKEY_MAX_CREDENTIALS,
  type PasskeyStatus,
} from "../shared/passkeys";
import { createMfaCrypto, validMfaKey } from "./mfa-crypto";
import {
  agentSecurityRolloutEnabled,
  isAgentSecurityRolloutAccount,
} from "./agent-security-rollout-policy";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import type { MfaAccount } from "./mfa-store";
import type { MfaPasswordProof } from "./mfa-service";
import type { PortalSession } from "./mfa-session";
import {
  defaultPasskeyStore,
  type PasskeyChallenge,
  type PasskeyCredential,
  type PasskeyStore,
  type PasskeyTransaction,
} from "./passkey-store";

type Environment = { [key: string]: string | undefined };
export const passkeysEnabled = (env: Environment = process.env): boolean =>
  env.PORTAL_PASSKEYS_ENABLED !== "false" &&
  env.PORTAL_MFA_ENABLED === "true" &&
  validMfaKey(env.PORTAL_MFA_ENCRYPTION_KEY);
export class PasskeyError extends TRPCError {}
const LIFE = 5 * 60_000;
const WINDOW = 15 * 60_000;
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const token = () => randomBytes(32).toString("base64url");
const validToken = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const validBinding = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const validId = (id: number) =>
  Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
const allowed = (account: MfaAccount | null): account is MfaAccount =>
  !!account &&
  validId(account.id) &&
  account.isActive === true &&
  account.portalStatus === "active" &&
  account.mustChangePassword === false &&
  account.merged === false &&
  account.loginMethod === "password" &&
  (account.role === "admin" ||
    account.role === "super_admin" ||
    isAgentSecurityRolloutAccount(account)) &&
  !isReadOnlyPortalAccount(account) &&
  typeof account.passwordHash === "string" &&
  /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(account.passwordHash);
const blocked = (tx: PasskeyTransaction, at: Date) =>
  !!tx.factor.blockedUntil && tx.factor.blockedUntil.getTime() > at.getTime();
const fresh = (tx: PasskeyTransaction, at: Date) =>
  allowed(tx.account) &&
  !(tx.factor.enabled && !tx.factor.encryptedSeed) &&
  !blocked(tx, at);
const proofMatches = (
  tx: PasskeyTransaction,
  userId: number,
  proof: MfaPasswordProof
) =>
  !!proof &&
  proof.userId === userId &&
  proof.userId === tx.account?.id &&
  tx.factor.userId === userId &&
  typeof proof.passwordHash === "string" &&
  proof.passwordHash === tx.account?.passwordHash &&
  proof.version === tx.factor.version;
const active = (tx: PasskeyTransaction) =>
  tx.credentials.filter(c => !c.revokedAt);
type Failure = { ok: false; limited?: boolean };
type Result<T> = { ok: true; value: T } | Failure;
const no = (): Failure => ({ ok: false });
const yes = <T>(value: T): Result<T> => ({ ok: true, value });
function reject(limited = false): never {
  throw new PasskeyError({
    code: limited ? "TOO_MANY_REQUESTS" : "BAD_REQUEST",
    message: limited
      ? "Too many verification attempts. Try again later."
      : "Passkey verification failed or expired. Start again.",
  });
}
function unwrap<T>(result: Result<T>): T {
  if (!result.ok) return reject(result.limited);
  return result.value;
}
const sameState = (
  tx: PasskeyTransaction,
  expected: { passwordHashDigest: string; version: number },
  at: Date
) =>
  fresh(tx, at) &&
  tx.factor.version === expected.version &&
  hash(tx.account!.passwordHash!) === expected.passwordHashDigest;
const transports = (credential: PasskeyCredential) =>
  credential.transports ? credential.transports.split(",") : [];

/** Library verification is outside SQL locks; every accepted result commits only after fresh locked state/CAS checks. */
export function createPasskeyService(config: {
  store: PasskeyStore;
  env?: () => Environment;
  now?: () => Date;
  webauthn?: Partial<
    Pick<
      typeof simpleWebAuthn,
      | "generateRegistrationOptions"
      | "verifyRegistrationResponse"
      | "generateAuthenticationOptions"
      | "verifyAuthenticationResponse"
    >
  >;
}) {
  const env = config.env ?? (() => process.env);
  const now = config.now ?? (() => new Date());
  const webauthn = { ...simpleWebAuthn, ...config.webauthn };
  const enabled = () => passkeysEnabled(env());
  // Rollback stops NEW agent enrolment only. Saved passkeys, removal and
  // sign-in retain their independent fresh-account/recovery/epoch safeguards.
  const registrationAllowed = (tx: PasskeyTransaction, at: Date) => {
    if (!fresh(tx, at)) return false;
    if (tx.account!.role !== "agent") return true;
    if (
      !agentSecurityRolloutEnabled(env()) ||
      !isAgentSecurityRolloutAccount(tx.account) ||
      !tx.factor.enabled ||
      !tx.factor.encryptedSeed
    )
      return false;
    try {
      // Confirm that the existing Authenticator fallback is usable, without
      // exposing its seed or changing any TOTP/recovery state.
      createMfaCrypto(env().PORTAL_MFA_ENCRYPTION_KEY!).decrypt(
        tx.factor.encryptedSeed,
        tx.account!.id,
        "active"
      );
      return true;
    } catch {
      return false;
    }
  };
  const requireEnabled = () => {
    if (!enabled())
      throw new PasskeyError({
        code: "FORBIDDEN",
        message: "Passkeys are not available.",
      });
  };
  const protect = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      requireEnabled();
      return await work();
    } catch (error) {
      if (error instanceof PasskeyError) throw error;
      throw new PasskeyError({
        code: "INTERNAL_SERVER_ERROR",
        message:
          "Passkeys are temporarily unavailable. Try another sign-in method.",
      });
    }
  };
  const rate = async (purpose: string, key: string, max: number) => {
    if (
      !(await config.store.takeRate(
        hash(`portal:passkeys:v1:${purpose}:${key}`),
        max,
        now()
      ))
    )
      reject(true);
  };
  const failure = async (
    tx: PasskeyTransaction,
    event: string
  ): Promise<Failure> => {
    const at = now();
    if (
      !tx.factor.failureWindowStartedAt ||
      at.getTime() >= tx.factor.failureWindowStartedAt.getTime() + WINDOW
    ) {
      tx.factor.failureWindowStartedAt = at;
      tx.factor.failureCount = 0;
      if (!blocked(tx, at)) tx.factor.blockedUntil = null;
    }
    tx.factor.failureCount = Math.min(tx.factor.failureCount + 1, 2147483647);
    if (tx.factor.failureCount >= 5)
      tx.factor.blockedUntil = new Date(at.getTime() + WINDOW);
    await tx.saveFactor();
    await tx.audit(event, at);
    return { ok: false, limited: tx.factor.failureCount >= 5 };
  };
  const challengeValid = (c: PasskeyChallenge, at: Date) =>
    c.expiresAt.getTime() > at.getTime() && !c.completedAt;
  return {
    passkeysEnabled: enabled,
    async status(userId: number): Promise<PasskeyStatus> {
      const unavailable: PasskeyStatus = {
        available: false,
        canEnrol: false,
        credentials: [],
      };
      if (!enabled() || !validId(userId)) return unavailable;
      try {
        return await config.store.transaction(userId, async tx => {
          if (!allowed(tx.account))
            return { available: true, canEnrol: false, credentials: [] };
          const credentials = active(tx).map(c => ({
            id: c.id,
            label: c.label,
            createdAt: c.createdAt,
            lastUsedAt: c.lastUsedAt,
            deviceType: c.deviceType,
            backedUp: c.backedUp,
          }));
          return {
            available: true,
            canEnrol:
              registrationAllowed(tx, now()) &&
              credentials.length < PASSKEY_MAX_CREDENTIALS,
            credentials,
          };
        });
      } catch {
        return unavailable;
      }
    },
    beginRegistration(
      userId: number,
      proof: MfaPasswordProof,
      sessionBinding: string,
      label: string,
      session: PortalSession
    ) {
      return protect(async () => {
        if (!validId(userId) || !validBinding(sessionBinding)) reject();
        const parsedLabel = passkeyLabelSchema.safeParse(label);
        if (!parsedLabel.success) reject();
        await rate("registration", String(userId), 10);
        await config.store.prune(now());
        const snapshot = unwrap(
          await config.store.transaction(userId, async tx => {
            await tx.assertManagementSession(session, now());
            if (
              !registrationAllowed(tx, now()) ||
              !proofMatches(tx, userId, proof) ||
              active(tx).length >= PASSKEY_MAX_CREDENTIALS
            )
              return no();
            const pending = tx.challenges.find(
              c =>
                c.kind === "registration" &&
                !c.consumedAt &&
                c.expiresAt.getTime() > now().getTime()
            );
            return yes({
              userHandle:
                tx.credentials[0]?.userHandle ?? pending?.userHandle ?? token(),
              displayName:
                tx.account!.role === "agent"
                  ? "Portal agent"
                  : "Portal administrator",
              credentials: active(tx),
            });
          })
        );
        const options = await webauthn.generateRegistrationOptions({
          rpName: PASSKEY_RP_NAME,
          rpID: PASSKEY_RP_ID,
          userID: new Uint8Array(
            Buffer.from(snapshot.userHandle!, "base64url")
          ),
          userName: snapshot.displayName,
          userDisplayName: snapshot.displayName,
          attestationType: "none",
          timeout: LIFE,
          supportedAlgorithmIDs: [-7, -257],
          authenticatorSelection: {
            residentKey: "required",
            requireResidentKey: true,
            userVerification: "required",
          },
          excludeCredentials: snapshot.credentials.map(c => ({
            id: c.id,
            transports: transports(c),
          })),
        });
        const rawToken = token();
        return unwrap(
          await config.store.transaction(userId, async tx => {
            await tx.assertManagementSession(session, now());
            const at = now();
            if (
              !enabled() ||
              !registrationAllowed(tx, at) ||
              !proofMatches(tx, userId, proof) ||
              active(tx).length >= PASSKEY_MAX_CREDENTIALS
            )
              return no();
            const pending = tx.challenges
              .filter(
                c =>
                  c.kind === "registration" &&
                  !c.consumedAt &&
                  c.expiresAt.getTime() > at.getTime()
              )
              .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
            const currentHandle =
              tx.credentials[0]?.userHandle ?? pending[0]?.userHandle;
            if (currentHandle && currentHandle !== snapshot.userHandle)
              return no();
            while (pending.length >= 3) {
              const oldest = pending.shift()!;
              oldest.consumedAt = at;
              await tx.saveChallenge(oldest);
            }
            const expiresAt = new Date(at.getTime() + LIFE);
            await tx.insertChallenge({
              tokenHash: hash(rawToken),
              kind: "registration",
              userId,
              challenge: options.challenge,
              bindingHash: sessionBinding,
              userHandle: snapshot.userHandle!,
              passwordHashDigest: hash(proof.passwordHash),
              factorVersion: proof.version,
              label: parsedLabel.data,
              createdAt: at,
              expiresAt,
              consumedAt: null,
              completedAt: null,
            });
            await tx.audit("passkey_registration_started", at);
            await tx.assertManagementSession(session, now());
            if (
              !enabled() ||
              !registrationAllowed(tx, now()) ||
              expiresAt.getTime() <= now().getTime()
            )
              reject();
            return yes({ token: rawToken, options, expiresAt });
          })
        );
      });
    },
    finishRegistration(
      userId: number,
      rawToken: string,
      sessionBinding: string,
      response: RegistrationResponseJSON,
      session: PortalSession
    ) {
      return protect(async () => {
        if (
          !validId(userId) ||
          !validToken(rawToken) ||
          !validBinding(sessionBinding)
        )
          reject();
        // Consume before parsing or awaiting the library, so even invalid attempts cannot replay.
        const snapshot = unwrap(
          await config.store.transaction(userId, async tx => {
            await tx.assertManagementSession(session, now());
            const c = tx.challenges.find(
              c => c.tokenHash === hash(rawToken) && c.kind === "registration"
            );
            if (!c || c.consumedAt) return no();
            c.consumedAt = now();
            await tx.saveChallenge(c);
            if (
              c.bindingHash !== sessionBinding ||
              !registrationAllowed(tx, now()) ||
              !challengeValid(c, now()) ||
              !sameState(
                tx,
                {
                  passwordHashDigest: c.passwordHashDigest!,
                  version: c.factorVersion!,
                },
                now()
              )
            )
              return failure(tx, "passkey_registration_failed");
            return yes({ challenge: { ...c } });
          })
        );
        const parsed = registrationResponseSchema.safeParse(response);
        let verification:
          | Awaited<
              ReturnType<typeof simpleWebAuthn.verifyRegistrationResponse>
            >
          | undefined;
        try {
          if (parsed.success)
            verification = await webauthn.verifyRegistrationResponse({
              response: parsed.data,
              expectedChallenge: snapshot.challenge.challenge,
              expectedOrigin: PASSKEY_ORIGIN,
              expectedRPID: PASSKEY_RP_ID,
              requireUserPresence: true,
              requireUserVerification: true,
              supportedAlgorithmIDs: [-7, -257],
            });
        } catch {
          /* Generic failure only; library errors may contain credential data. */
        }
        const result = unwrap(
          await config.store.transaction(userId, async tx => {
            await tx.assertManagementSession(session, now());
            const at = now();
            const c = tx.challenges.find(
              c => c.tokenHash === snapshot.challenge.tokenHash
            );
            if (
              !enabled() ||
              !registrationAllowed(tx, at) ||
              !c ||
              !c.consumedAt ||
              !challengeValid(c, at) ||
              c.bindingHash !== sessionBinding ||
              !sameState(
                tx,
                {
                  passwordHashDigest: c.passwordHashDigest!,
                  version: c.factorVersion!,
                },
                at
              )
            )
              return failure(tx, "passkey_registration_failed");
            if (
              !verification?.verified ||
              !verification.registrationInfo.userVerified ||
              active(tx).length >= PASSKEY_MAX_CREDENTIALS
            )
              return failure(tx, "passkey_registration_failed");
            const info = verification.registrationInfo;
            const credential = info.credential;
            if (
              !passkeyCredentialIdSchema.safeParse(credential.id).success ||
              credential.id !== parsed.data?.id ||
              credential.publicKey.length === 0 ||
              credential.publicKey.length > 8192 ||
              !Number.isSafeInteger(credential.counter) ||
              credential.counter < 0 ||
              (tx.credentials[0] &&
                tx.credentials[0].userHandle !== c.userHandle)
            )
              return failure(tx, "passkey_registration_failed");
            await tx.insertCredential({
              idHash: hash(credential.id),
              id: credential.id,
              userId,
              userHandle: c.userHandle!,
              publicKey: Buffer.from(credential.publicKey).toString(
                "base64url"
              ),
              counter: credential.counter,
              revision: 0,
              transports: (credential.transports ?? []).join(","),
              deviceType: info.credentialDeviceType,
              backedUp: info.credentialBackedUp,
              label: c.label!,
              createdAt: at,
              lastUsedAt: null,
              revokedAt: null,
            });
            // Activate the shared security epoch for passkey-only administrators.
            // Legacy password writers already rotate nonzero epochs, even with
            // TOTP off. Keep registered credentials as alternative factors.
            if (tx.factor.version === 0) {
              tx.factor.version = 1;
              tx.factor.pendingIdHash = null;
              tx.factor.pendingEncryptedSeed = null;
              tx.factor.pendingExpiresAt = null;
              tx.factor.pendingVersion = null;
              await tx.saveFactor();
            }
            c.completedAt = at;
            await tx.saveChallenge(c);
            await tx.audit("passkey_registered", at);
            await tx.assertManagementSession(session, now());
            // A slow SQL write must not cross the expiry boundary before commit.
            if (
              !enabled() ||
              !registrationAllowed(tx, now()) ||
              c.expiresAt.getTime() <= now().getTime()
            )
              reject();
            return yes({ success: true as const, version: tx.factor.version });
          })
        );
        if (
          !enabled() ||
          snapshot.challenge.expiresAt.getTime() <= now().getTime()
        )
          reject();
        return result;
      });
    },
    removeCredential(
      userId: number,
      id: string,
      proof: MfaPasswordProof,
      session: PortalSession
    ) {
      return protect(async () => {
        if (
          !validId(userId) ||
          !passkeyCredentialIdSchema.safeParse(id).success
        )
          reject();
        return unwrap(
          await config.store.transaction(userId, async tx => {
            await tx.assertManagementSession(session, now());
            const at = now();
            if (!fresh(tx, at) || !proofMatches(tx, userId, proof)) return no();
            const credential = tx.credentials.find(
              c => c.id === id && c.idHash === hash(id) && !c.revokedAt
            );
            if (
              !credential ||
              credential.revision >= 2147483647 ||
              tx.factor.version >= 2147483647
            )
              return no();
            const revision = credential.revision;
            credential.revision += 1;
            credential.revokedAt = at;
            if (!(await tx.updateCredential(credential, revision))) return no();
            tx.factor.version += 1; // ALWAYS rotate, including accounts with TOTP switched off.
            tx.factor.pendingIdHash = null;
            tx.factor.pendingEncryptedSeed = null;
            tx.factor.pendingExpiresAt = null;
            tx.factor.pendingVersion = null;
            for (const c of tx.challenges)
              if (!c.consumedAt) {
                c.consumedAt = at;
                await tx.saveChallenge(c);
              }
            await tx.saveFactor();
            await tx.audit("passkey_removed", at);
            await tx.assertManagementSession(session, now());
            if (!enabled()) reject();
            return yes({ version: tx.factor.version });
          })
        );
      });
    },
    beginAuthentication(limitKey: string) {
      return protect(async () => {
        if (!validBinding(limitKey)) reject();
        await rate("authentication-begin", limitKey, 20);
        await config.store.prune(now());
        const at = now();
        const options = await webauthn.generateAuthenticationOptions({
          rpID: PASSKEY_RP_ID,
          userVerification: "required",
          timeout: LIFE,
        });
        // Explicitly absent, not an account-specific or empty allow list.
        delete options.allowCredentials;
        if (!enabled() || now().getTime() >= at.getTime() + LIFE) reject();
        const rawToken = token();
        const expiresAt = new Date(at.getTime() + LIFE);
        await config.store.insertAuthentication({
          tokenHash: hash(rawToken),
          kind: "authentication",
          userId: null,
          challenge: options.challenge,
          bindingHash: hash(`portal:passkeys:ip:${limitKey}`),
          userHandle: null,
          passwordHashDigest: null,
          factorVersion: null,
          label: null,
          createdAt: at,
          expiresAt,
          consumedAt: null,
          completedAt: null,
        });
        return { token: rawToken, options, expiresAt };
      });
    },
    finishAuthentication(
      rawToken: string,
      response: AuthenticationResponseJSON,
      limitKey: string
    ) {
      return protect(async () => {
        if (!validToken(rawToken) || !validBinding(limitKey)) reject();
        const challenge = await config.store.claimAuthentication(
          hash(rawToken),
          hash(`portal:passkeys:ip:${limitKey}`),
          now()
        );
        await rate("authentication-finish", limitKey, 10);
        if (!challenge) reject();
        const parsed = authenticationResponseSchema.safeParse(response);
        if (!parsed.success) reject();
        const found = await config.store.findCredential(hash(parsed.data.id));
        if (!found || found.id !== parsed.data.id || found.revokedAt) reject();
        await rate("authentication-account", String(found.userId), 10);
        const snapshot = unwrap(
          await config.store.transaction(found.userId, async tx => {
            const c = tx.credentials.find(c => c.idHash === found.idHash);
            if (
              !c ||
              c.revokedAt ||
              c.id !== parsed.data.id ||
              c.userHandle !== parsed.data.response.userHandle ||
              !fresh(tx, now()) ||
              !challengeValid(challenge, now())
            )
              return failure(tx, "passkey_login_failed");
            return yes({
              credential: { ...c },
              passwordHashDigest: hash(tx.account!.passwordHash!),
              version: tx.factor.version,
              openId: tx.account!.openId,
            });
          })
        );
        let verification:
          | Awaited<
              ReturnType<typeof simpleWebAuthn.verifyAuthenticationResponse>
            >
          | undefined;
        try {
          verification = await webauthn.verifyAuthenticationResponse({
            response: parsed.data,
            expectedChallenge: challenge.challenge,
            expectedOrigin: PASSKEY_ORIGIN,
            expectedRPID: PASSKEY_RP_ID,
            requireUserVerification: true,
            credential: {
              id: snapshot.credential.id,
              publicKey: new Uint8Array(
                Buffer.from(snapshot.credential.publicKey, "base64url")
              ),
              counter: snapshot.credential.counter,
              transports: transports(snapshot.credential),
            },
          });
        } catch {
          /* Never expose verification internals. */
        }
        const result = unwrap(
          await config.store.transaction(found.userId, async tx => {
            const at = now();
            const c = tx.credentials.find(
              c => c.idHash === snapshot.credential.idHash
            );
            if (
              !enabled() ||
              !sameState(tx, snapshot, at) ||
              tx.account!.openId !== snapshot.openId ||
              !challengeValid(challenge, at) ||
              !c ||
              c.revokedAt ||
              c.revision !== snapshot.credential.revision ||
              c.counter !== snapshot.credential.counter ||
              c.publicKey !== snapshot.credential.publicKey ||
              c.userHandle !== parsed.data.response.userHandle
            )
              return failure(tx, "passkey_login_failed");
            const info = verification?.authenticationInfo;
            if (
              !verification?.verified ||
              !info?.userVerified ||
              info.credentialID !== c.id ||
              !Number.isSafeInteger(info.newCounter) ||
              info.newCounter < 0 ||
              ((c.counter !== 0 || info.newCounter !== 0) &&
                info.newCounter <= c.counter) ||
              c.revision >= 2147483647
            )
              return failure(tx, "passkey_login_failed");
            const revision = c.revision;
            c.revision += 1;
            c.counter = info.newCounter;
            c.lastUsedAt = at;
            c.backedUp = info.credentialBackedUp;
            c.deviceType = info.credentialDeviceType;
            if (!(await tx.updateCredential(c, revision)))
              return failure(tx, "passkey_login_failed");
            await tx.audit("passkey_login_verified", at);
            if (!enabled() || challenge.expiresAt.getTime() <= now().getTime())
              reject();
            return yes({
              userId: tx.account!.id,
              openId: tx.account!.openId,
              version: tx.factor.version,
            });
          })
        );
        if (!enabled() || challenge.expiresAt.getTime() <= now().getTime())
          reject();
        return result;
      });
    },
  };
}
export const passkeyService = createPasskeyService({
  store: defaultPasskeyStore,
});
export default passkeyService;
