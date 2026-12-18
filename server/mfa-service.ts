import { TRPCError } from "@trpc/server";
import { compare } from "bcryptjs";
import { createMfaCrypto, validMfaKey, type MfaCrypto } from "./mfa-crypto";
import {
  defaultMfaStore,
  type MfaAccount,
  type MfaStore,
  type MfaTransaction,
} from "./mfa-store";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import {
  agentSecurityRolloutEnabled,
  isAgentSecurityRolloutAccount,
} from "./agent-security-rollout-policy";

export class MfaError extends TRPCError {}
/** Server-internal reauthentication snapshot. Never return it from a route or include it in audit/errors. */
export type MfaPasswordProof = {
  userId: number;
  passwordHash: string;
  version: number;
};
type Failure = {
  ok: false;
  kind: "invalid" | "limited" | "ineligible" | "conflict";
};
type Outcome<T> = { ok: true; value: T } | Failure;
type Environment = Pick<
  NodeJS.ProcessEnv,
  | "PORTAL_MFA_ENABLED"
  | "PORTAL_MFA_ENCRYPTION_KEY"
  | "PORTAL_MFA_ENROLMENT_USER_IDS"
  | "PORTAL_MFA_ADMIN_ENROLMENT_ENABLED"
  | "PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED"
>;
export type MfaEligibilityUser = {
  id: number;
  email?: unknown;
  // Optional for legacy pilot snapshots; admin enrolment requires a fresh role.
  role?: unknown;
  isActive: boolean;
  portalStatus: string;
  mustChangePassword: boolean;
  loginMethod?: unknown;
  merged?: unknown;
};
const WINDOW = 15 * 60_000;
const ENROLMENT_LIFETIME = 10 * 60_000;
const CHALLENGE_LIFETIME = 5 * 60_000;
const MAX_FAILURES = 5;
const MAX_ACTIVE_CHALLENGES = 3;
const MAX_CHALLENGE_ISSUES = 10;
const neutral = () => ({
  enabled: false,
  version: 0,
  enabledAt: null as Date | null,
  recoveryCodesRemaining: 0,
});
const invalid = (): Failure => ({ ok: false, kind: "invalid" });
const validId = (id: number) =>
  Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
const validToken = (token: string) =>
  typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);
function throwFailure(failure: Failure): never {
  if (failure.kind === "limited")
    throw new MfaError({
      code: "TOO_MANY_REQUESTS",
      message: "Too many verification attempts. Try again later.",
    });
  if (failure.kind === "ineligible")
    throw new MfaError({
      code: "FORBIDDEN",
      message: "This account cannot manage or verify MFA.",
    });
  if (failure.kind === "conflict")
    throw new MfaError({
      code: "CONFLICT",
      message: "MFA state changed. Start again.",
    });
  throw new MfaError({
    code: "BAD_REQUEST",
    message: "Verification failed or expired. Try again.",
  });
}
function safeError(error: unknown): MfaError {
  return error instanceof MfaError
    ? error
    : new MfaError({
        code: "INTERNAL_SERVER_ERROR",
        message: "MFA is temporarily unavailable. Try again later.",
      });
}
function accountAllowed(user: MfaEligibilityUser | null | undefined): boolean {
  return (
    !!user &&
    validId(user.id) &&
    user.isActive === true &&
    user.portalStatus === "active" &&
    user.mustChangePassword === false &&
    !isReadOnlyPortalAccount(user)
  );
}
function freshAllowed(account: MfaAccount | null): account is MfaAccount {
  return accountAllowed(account) && account?.merged === false;
}

/** The seed-less enabled marker is restricted even without support metadata. */
export function isMfaRecoveryRequired(
  factor: { enabled: boolean; encryptedSeed: string | null } | null | undefined
): boolean {
  return !!factor?.enabled && !factor.encryptedSeed;
}

const blocked = (tx: MfaTransaction, at: Date) =>
  !!tx.factor.blockedUntil && tx.factor.blockedUntil.getTime() > at.getTime();
const failed = async (
  tx: MfaTransaction,
  at: Date,
  event: string
): Promise<Failure> => {
  const factor = tx.factor;
  if (
    !factor.failureWindowStartedAt ||
    at.getTime() >= factor.failureWindowStartedAt.getTime() + WINDOW
  ) {
    factor.failureWindowStartedAt = at;
    factor.failureCount = 0;
    factor.blockedUntil = null;
  }
  factor.failureCount += 1;
  if (factor.failureCount >= MAX_FAILURES)
    factor.blockedUntil = new Date(at.getTime() + WINDOW);
  await tx.saveFactor();
  await tx.audit(event, at);
  return factor.failureCount >= MAX_FAILURES
    ? { ok: false, kind: "limited" }
    : invalid();
};

const checkActiveCode = async (
  tx: MfaTransaction,
  crypto: MfaCrypto,
  code: string,
  at: Date,
  allowRecovery: boolean
) => {
  if (!tx.factor.encryptedSeed)
    throw new Error("MFA cryptography unavailable.");
  const seed = crypto.decrypt(
    tx.factor.encryptedSeed,
    tx.factor.userId,
    "active"
  );
  const step = crypto.acceptedStep(seed, code, at, tx.factor.lastAcceptedStep);
  if (step !== null) {
    tx.factor.lastAcceptedStep = step;
    return "totp" as const;
  }
  const hash = allowRecovery ? crypto.recoveryHash(code) : null;
  return hash && (await tx.consumeRecovery(hash, at))
    ? ("recovery" as const)
    : null;
};

/** Fresh proof is verified and consumed under the caller's locked actor transaction. */
export async function verifyMfaActorProof(
  tx: MfaTransaction,
  crypto: MfaCrypto,
  password: string,
  code: string,
  at: Date
): Promise<Outcome<void>> {
  if (
    !freshAllowed(tx.account) ||
    !tx.factor.enabled ||
    !tx.factor.encryptedSeed
  )
    return { ok: false, kind: "ineligible" };
  if (blocked(tx, at)) return { ok: false, kind: "limited" };
  const account = tx.account;
  if (
    account.loginMethod !== "password" ||
    !account.passwordHash ||
    typeof password !== "string" ||
    password.length === 0 ||
    Buffer.byteLength(password, "utf8") > 72 ||
    !/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(account.passwordHash) ||
    !(await compare(password, account.passwordHash))
  )
    return failed(tx, at, "support_password_failed");
  if (!(await checkActiveCode(tx, crypto, code, at, true)))
    return failed(tx, at, "support_factor_failed");
  await tx.saveFactor();
  await tx.audit("support_reauthenticated", at);
  return { ok: true, value: undefined };
}

/** Injectable clock/store/cryptography enable offline tests without providers or real storage. */
export function createMfaService(options: {
  store: MfaStore;
  env?: () => Environment;
  now?: () => Date;
  crypto?: (key: string) => MfaCrypto;
}) {
  const env = options.env ?? (() => process.env);
  const now = options.now ?? (() => new Date());
  const featureEnabled = () => env().PORTAL_MFA_ENABLED === "true";
  const configured = () =>
    featureEnabled() && validMfaKey(env().PORTAL_MFA_ENCRYPTION_KEY);
  const cryptography = () => {
    if (!configured())
      throw new MfaError({
        code: "INTERNAL_SERVER_ERROR",
        message: "MFA is temporarily unavailable. Try again later.",
      });
    return (options.crypto ?? createMfaCrypto)(
      env().PORTAL_MFA_ENCRYPTION_KEY!
    );
  };
  const pilot = (userId: number) => {
    const ids = env().PORTAL_MFA_ENROLMENT_USER_IDS;
    if (!ids || !/^\s*[1-9]\d*(\s*,\s*[1-9]\d*)*\s*$/.test(ids)) return false;
    return ids.split(",").some(id => Number(id.trim()) === userId);
  };
  const adminEnrolmentAvailable = (
    user: MfaEligibilityUser | null | undefined
  ) =>
    configured() &&
    env().PORTAL_MFA_ADMIN_ENROLMENT_ENABLED === "true" &&
    accountAllowed(user) &&
    (user!.role === "admin" || user!.role === "super_admin");
  const agentEnrolmentAvailable = (
    user: MfaEligibilityUser | null | undefined
  ) =>
    configured() &&
    agentSecurityRolloutEnabled(env()) &&
    isAgentSecurityRolloutAccount(user);
  const canEnrol = (user: MfaEligibilityUser | null | undefined) =>
    configured() &&
    accountAllowed(user) &&
    (pilot(user!.id) ||
      adminEnrolmentAvailable(user) ||
      agentEnrolmentAvailable(user));
  const transaction = async <T>(
    userId: number,
    work: (
      tx: MfaTransaction,
      crypto: MfaCrypto,
      at: Date
    ) => Promise<Outcome<T>>
  ): Promise<T> => {
    try {
      const crypto = cryptography();
      if (!validId(userId))
        return throwFailure({ ok: false, kind: "ineligible" });
      const result = await options.store.transaction(userId, tx =>
        work(tx, crypto, now())
      );
      // Intentional: verification failures are thrown only after COMMIT so attempt/audit writes survive.
      if (!result.ok) return throwFailure(result);
      return result.value;
    } catch (error) {
      throw safeError(error);
    }
  };
  const clearPending = (tx: MfaTransaction) => {
    tx.factor.pendingIdHash = null;
    tx.factor.pendingEncryptedSeed = null;
    tx.factor.pendingExpiresAt = null;
    tx.factor.pendingVersion = null;
  };
  const matchesPasswordProof = (
    tx: MfaTransaction,
    userId: number,
    proof: MfaPasswordProof
  ) =>
    !!proof &&
    proof.userId === userId &&
    proof.userId === tx.account?.id &&
    proof.userId === tx.factor.userId &&
    tx.account?.loginMethod === "password" &&
    typeof proof.passwordHash === "string" &&
    proof.passwordHash.length > 0 &&
    proof.passwordHash === tx.account.passwordHash &&
    proof.version === tx.factor.version;
  const rotateVersion = (tx: MfaTransaction) => {
    if (tx.factor.version >= 2147483647)
      throw new Error("MFA version exhausted.");
    tx.factor.version += 1;
  };
  const makeRecovery = async (tx: MfaTransaction, crypto: MfaCrypto) => {
    const recoveryCodes = crypto.recoveryCodes();
    const hashes = recoveryCodes.map(code => crypto.recoveryHash(code));
    if (
      hashes.some(hash => !hash) ||
      new Set(hashes).size !== recoveryCodes.length
    )
      throw new Error("MFA cryptography unavailable.");
    await tx.replaceRecoveryHashes(hashes as string[]);
    return recoveryCodes;
  };
  return {
    mfaFeatureEnabled: featureEnabled,
    mfaConfigured: configured,
    canEnrolMfa: canEnrol,
    adminMfaEnrolmentAvailable: adminEnrolmentAvailable,
    agentMfaEnrolmentAvailable: agentEnrolmentAvailable,
    async updateMfaPassword(
      userId: number,
      passwordHash: string,
      mustChangePassword = false
    ): Promise<void> {
      // The central DB writer retains its legacy write when the feature is off.
      if (!featureEnabled()) return;
      await transaction(userId, async (tx, _, at) => {
        if (!tx.account || tx.account.merged)
          return { ok: false, kind: "ineligible" };
        if (
          typeof passwordHash !== "string" ||
          !/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(passwordHash) ||
          typeof mustChangePassword !== "boolean"
        )
          return invalid();
        if (tx.factor.enabled || tx.factor.version > 0) rotateVersion(tx);
        clearPending(tx);
        await tx.invalidateChallenges(at);
        await tx.saveFactor();
        await tx.writePassword(passwordHash, mustChangePassword);
        await tx.audit("password_changed", at);
        return { ok: true, value: undefined };
      });
    },
    async revokeMfaSessions(
      userId: number,
      reason: "password_changed" | "password_reset"
    ): Promise<void> {
      if (!featureEnabled()) return;
      try {
        cryptography();
        if (
          !validId(userId) ||
          (reason !== "password_changed" && reason !== "password_reset")
        ) {
          return throwFailure({ ok: false, kind: "ineligible" });
        }
        const state = await options.store.readState(userId);
        // Credential writes for never-enrolled accounts do not create MFA rows.
        if (
          !state.factor ||
          (!state.factor.enabled &&
            state.factor.version === 0 &&
            !state.factor.pendingIdHash)
        )
          return;
        await transaction(userId, async (tx, _, at) => {
          if (
            !tx.factor.enabled &&
            tx.factor.version === 0 &&
            !tx.factor.pendingIdHash
          ) {
            return { ok: true, value: undefined };
          }
          if (tx.factor.enabled || tx.factor.version > 0) rotateVersion(tx);
          clearPending(tx);
          await tx.invalidateChallenges(at);
          await tx.saveFactor();
          await tx.audit(reason, at);
          return { ok: true, value: undefined };
        });
      } catch (error) {
        throw safeError(error);
      }
    },
    verifyMfaPassword(
      userId: number,
      password: string
    ): Promise<MfaPasswordProof> {
      return transaction(userId, async (tx, _, at) => {
        if (!freshAllowed(tx.account)) return { ok: false, kind: "ineligible" };
        if (blocked(tx, at)) return { ok: false, kind: "limited" };
        const account = tx.account;
        if (
          account.loginMethod !== "password" ||
          !account.passwordHash ||
          typeof password !== "string" ||
          password.length === 0 ||
          Buffer.byteLength(password, "utf8") > 72 ||
          !/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(account.passwordHash) ||
          !(await compare(password, account.passwordHash))
        )
          return failed(tx, at, "password_reauthentication_failed");
        await tx.audit("password_reauthenticated", at);
        return {
          ok: true,
          value: {
            userId: account.id,
            passwordHash: account.passwordHash,
            version: tx.factor.version,
          },
        };
      });
    },
    async readMfaState(
      userId: number
    ): Promise<ReturnType<typeof neutral> & { recoveryRequired?: true }> {
      if (!featureEnabled()) return neutral();
      try {
        cryptography();
        if (!validId(userId)) throwFailure({ ok: false, kind: "ineligible" });
        const state = await options.store.readState(userId);
        return state.factor
          ? {
              enabled: state.factor.enabled,
              ...(isMfaRecoveryRequired(state.factor)
                ? { recoveryRequired: true as const }
                : {}),
              version: state.factor.version,
              enabledAt: state.factor.enabledAt,
              recoveryCodesRemaining: state.factor.enabled
                ? state.recoveryCodesRemaining
                : 0,
            }
          : neutral();
      } catch (error) {
        throw safeError(error);
      }
    },
    beginMfaEnrolment(userId: number, label: string, proof: MfaPasswordProof) {
      return transaction(userId, async (tx, crypto, at) => {
        if (
          !freshAllowed(tx.account) ||
          !canEnrol(tx.account) ||
          isMfaRecoveryRequired(tx.factor)
        )
          return { ok: false, kind: "ineligible" };
        if (!matchesPasswordProof(tx, userId, proof)) return invalid();
        if (tx.factor.enabled) return { ok: false, kind: "conflict" };
        if (blocked(tx, at)) return { ok: false, kind: "limited" };
        if (
          typeof label !== "string" ||
          label.length === 0 ||
          label.length > 320 ||
          /[\x00-\x1f\x7f]/.test(label)
        )
          return invalid();
        const enrolmentId = crypto.randomToken();
        const secret = crypto.newSecret();
        const expiresAt = new Date(at.getTime() + ENROLMENT_LIFETIME);
        tx.factor.pendingIdHash = crypto.hash(enrolmentId);
        tx.factor.pendingEncryptedSeed = crypto.encrypt(
          secret,
          userId,
          "pending"
        );
        tx.factor.pendingExpiresAt = expiresAt;
        tx.factor.pendingVersion = tx.factor.version;
        await tx.saveFactor();
        await tx.audit("enrolment_started", at);
        return {
          ok: true,
          value: {
            enrolmentId,
            secret,
            otpauthUri: crypto.uri(secret, label),
            expiresAt,
          },
        };
      });
    },
    confirmMfaEnrolment(userId: number, enrolmentId: string, code: string) {
      return transaction(userId, async (tx, crypto, at) => {
        // Password reauthentication by the route is not a substitute for this fresh locked eligibility check.
        if (
          !freshAllowed(tx.account) ||
          !canEnrol(tx.account) ||
          isMfaRecoveryRequired(tx.factor)
        )
          return { ok: false, kind: "ineligible" };
        if (blocked(tx, at)) return { ok: false, kind: "limited" };
        const factor = tx.factor;
        if (
          factor.enabled ||
          !validToken(enrolmentId) ||
          factor.pendingIdHash !== crypto.hash(enrolmentId) ||
          !factor.pendingEncryptedSeed ||
          !factor.pendingExpiresAt ||
          factor.pendingExpiresAt.getTime() <= at.getTime() ||
          factor.pendingVersion !== factor.version
        )
          return failed(tx, at, "enrolment_failed");
        const seed = crypto.decrypt(
          factor.pendingEncryptedSeed,
          userId,
          "pending"
        );
        const step = crypto.acceptedStep(seed, code, at, null);
        if (step === null) return failed(tx, at, "enrolment_failed");
        factor.encryptedSeed = crypto.encrypt(seed, userId, "active");
        factor.enabled = true;
        factor.enabledAt = at;
        factor.lastAcceptedStep = step;
        clearPending(tx);
        rotateVersion(tx);
        const recoveryCodes = await makeRecovery(tx, crypto);
        await tx.invalidateChallenges(at);
        await tx.saveFactor();
        await tx.audit("enabled", at);
        return { ok: true, value: { version: factor.version, recoveryCodes } };
      });
    },
    regenerateMfaRecoveryCodes(
      userId: number,
      code: string,
      proof: MfaPasswordProof
    ) {
      return transaction(userId, async (tx, crypto, at) => {
        if (!freshAllowed(tx.account)) return { ok: false, kind: "ineligible" };
        if (!matchesPasswordProof(tx, userId, proof)) return invalid();
        if (blocked(tx, at)) return { ok: false, kind: "limited" };
        if (!tx.factor.enabled) return invalid();
        if (!(await checkActiveCode(tx, crypto, code, at, false)))
          return failed(tx, at, "recovery_regeneration_failed");
        rotateVersion(tx);
        clearPending(tx);
        const recoveryCodes = await makeRecovery(tx, crypto);
        await tx.invalidateChallenges(at);
        await tx.saveFactor();
        await tx.audit("recovery_regenerated", at);
        return {
          ok: true,
          value: { version: tx.factor.version, recoveryCodes },
        };
      });
    },
    disableMfa(userId: number, code: string, proof: MfaPasswordProof) {
      return transaction(userId, async (tx, crypto, at) => {
        if (!freshAllowed(tx.account)) return { ok: false, kind: "ineligible" };
        if (!matchesPasswordProof(tx, userId, proof)) return invalid();
        if (blocked(tx, at)) return { ok: false, kind: "limited" };
        if (!tx.factor.enabled) return invalid();
        if (!(await checkActiveCode(tx, crypto, code, at, true)))
          return failed(tx, at, "disable_failed");
        tx.factor.enabled = false;
        tx.factor.encryptedSeed = null;
        tx.factor.enabledAt = null;
        tx.factor.lastAcceptedStep = null;
        clearPending(tx);
        rotateVersion(tx);
        await tx.replaceRecoveryHashes([]);
        await tx.invalidateChallenges(at);
        await tx.saveFactor();
        await tx.audit("disabled", at);
        return { ok: true, value: { version: tx.factor.version } };
      });
    },
    createMfaLoginChallenge(
      userId: number,
      openId: string,
      expected: { version: number; passwordHash?: string }
    ) {
      return transaction(userId, async (tx, crypto, at) => {
        if (!freshAllowed(tx.account) || tx.account.openId !== openId)
          return { ok: false, kind: "ineligible" };
        if (
          !expected ||
          expected.version !== tx.factor.version ||
          (Object.prototype.hasOwnProperty.call(expected, "passwordHash") &&
            (typeof expected.passwordHash !== "string" ||
              expected.passwordHash !== tx.account.passwordHash))
        )
          return invalid();
        if (!tx.factor.enabled) return invalid();
        if (blocked(tx, at)) return { ok: false, kind: "limited" };
        const factor = tx.factor;
        if (
          !factor.challengeWindowStartedAt ||
          at.getTime() >= factor.challengeWindowStartedAt.getTime() + WINDOW
        ) {
          factor.challengeWindowStartedAt = at;
          factor.challengeCount = 0;
        }
        if (factor.challengeCount >= MAX_CHALLENGE_ISSUES)
          return { ok: false, kind: "limited" };
        factor.challengeCount += 1;
        const active = [];
        for (const challenge of await tx.challenges()) {
          if (challenge.consumedAt) continue;
          if (
            challenge.expiresAt.getTime() <= at.getTime() ||
            challenge.factorVersion !== factor.version
          ) {
            challenge.consumedAt = at;
            await tx.saveChallenge(challenge);
          } else active.push(challenge);
        }
        // Revoke oldest before inserting so parallel password/OAuth attempts never exceed the bound.
        while (active.length >= MAX_ACTIVE_CHALLENGES) {
          const oldest = active.shift()!;
          oldest.consumedAt = at;
          await tx.saveChallenge(oldest);
        }
        const token = crypto.randomToken();
        const expiresAt = new Date(at.getTime() + CHALLENGE_LIFETIME);
        await tx.insertChallenge({
          tokenHash: crypto.hash(token),
          userId,
          openId,
          factorVersion: factor.version,
          expiresAt,
          createdAt: at,
          consumedAt: null,
          attempts: 0,
        });
        await tx.saveFactor();
        await tx.audit("challenge_created", at);
        return { ok: true, value: { token, expiresAt } };
      });
    },
    async readMfaLoginChallenge(token: string) {
      if (!featureEnabled()) return { pending: false, expiresAt: null };
      try {
        const crypto = cryptography();
        if (!validToken(token)) return { pending: false, expiresAt: null };
        const found = await options.store.findChallenge(crypto.hash(token));
        if (!found) return { pending: false, expiresAt: null };
        return await transaction(found.userId, async (tx, _, at) => {
          const challenge = await tx.challenge(found.tokenHash);
          const pending =
            !!challenge &&
            freshAllowed(tx.account) &&
            tx.account.openId === challenge.openId &&
            tx.factor.enabled &&
            tx.factor.version === challenge.factorVersion &&
            !blocked(tx, at) &&
            !challenge.consumedAt &&
            challenge.attempts < MAX_FAILURES &&
            challenge.expiresAt.getTime() > at.getTime();
          return {
            ok: true,
            value: {
              pending,
              expiresAt: pending ? challenge!.expiresAt : null,
              ...(pending && isMfaRecoveryRequired(tx.factor)
                ? { recoveryRequired: true as const }
                : {}),
            },
          };
        });
      } catch (error) {
        throw safeError(error);
      }
    },
    async verifyMfaLoginChallenge(token: string, code: string) {
      try {
        const crypto = cryptography();
        if (!validToken(token)) return throwFailure(invalid());
        const found = await options.store.findChallenge(crypto.hash(token));
        if (!found) return throwFailure(invalid());
        return await transaction(
          found.userId,
          async (tx, currentCrypto, at) => {
            const challenge = await tx.challenge(found.tokenHash);
            if (!challenge || challenge.consumedAt) return invalid();
            if (
              !freshAllowed(tx.account) ||
              tx.account.openId !== challenge.openId ||
              !tx.factor.enabled ||
              isMfaRecoveryRequired(tx.factor) ||
              tx.factor.version !== challenge.factorVersion ||
              challenge.expiresAt.getTime() <= at.getTime()
            ) {
              challenge.consumedAt = at;
              await tx.saveChallenge(challenge);
              await tx.audit("challenge_rejected", at);
              return invalid();
            }
            if (blocked(tx, at)) return { ok: false, kind: "limited" };
            if (challenge.attempts >= MAX_FAILURES) return invalid();
            const accepted = await checkActiveCode(
              tx,
              currentCrypto,
              code,
              at,
              true
            );
            if (!accepted) {
              challenge.attempts += 1;
              if (challenge.attempts >= MAX_FAILURES) challenge.consumedAt = at;
              await tx.saveChallenge(challenge);
              return failed(tx, at, "login_verification_failed");
            }
            challenge.consumedAt = at;
            await tx.saveChallenge(challenge);
            if (accepted === "recovery") {
              rotateVersion(tx);
              clearPending(tx);
              await tx.invalidateChallenges(at);
            }
            await tx.saveFactor();
            await tx.audit(
              accepted === "recovery"
                ? "login_recovery_verified"
                : "login_totp_verified",
              at
            );
            return {
              ok: true,
              value: {
                userId: tx.account.id,
                openId: tx.account.openId,
                version: tx.factor.version,
              },
            };
          }
        );
      } catch (error) {
        throw safeError(error);
      }
    },
    async beginMfaRecovery(token: string) {
      try {
        const crypto = cryptography();
        if (!validToken(token)) return throwFailure(invalid());
        const found = await options.store.findChallenge(crypto.hash(token));
        if (!found) return throwFailure(invalid());
        return await transaction(
          found.userId,
          async (tx, currentCrypto, at) => {
            const challenge = await tx.challenge(found.tokenHash);
            if (
              !challenge ||
              challenge.consumedAt ||
              !freshAllowed(tx.account) ||
              tx.account.openId !== challenge.openId ||
              !isMfaRecoveryRequired(tx.factor) ||
              challenge.factorVersion !== tx.factor.version ||
              challenge.expiresAt.getTime() <= at.getTime() ||
              challenge.attempts >= MAX_FAILURES
            )
              return invalid();
            if (blocked(tx, at)) return { ok: false, kind: "limited" };
            // Share the durable challenge issuance window; reissuing setup cannot create unbounded seeds.
            if (tx.factor.challengeCount >= MAX_CHALLENGE_ISSUES)
              return { ok: false, kind: "limited" };
            tx.factor.challengeCount += 1;
            const enrolmentId = currentCrypto.randomToken();
            const secret = currentCrypto.newSecret();
            const expiresAt = new Date(
              Math.min(
                at.getTime() + ENROLMENT_LIFETIME,
                challenge.expiresAt.getTime()
              )
            );
            const passwordState = tx.account.passwordHash ?? "";
            tx.factor.pendingIdHash = currentCrypto.hash(
              `portal:mfa:recovery:v1:${challenge.tokenHash}:${passwordState}:${enrolmentId}`
            );
            tx.factor.pendingEncryptedSeed = currentCrypto.encrypt(
              secret,
              tx.account.id,
              "pending"
            );
            tx.factor.pendingExpiresAt = expiresAt;
            tx.factor.pendingVersion = tx.factor.version;
            await tx.saveFactor();
            await tx.audit("recovery_setup_started", at);
            if (expiresAt.getTime() <= now().getTime())
              throw new Error("Recovery expired");
            return {
              ok: true,
              value: {
                enrolmentId,
                secret,
                otpauthUri: currentCrypto.uri(
                  secret,
                  String(tx.account.email || "Portal")
                ),
                expiresAt,
              },
            };
          }
        );
      } catch (error) {
        throw safeError(error);
      }
    },
    async confirmMfaRecovery(token: string, enrolmentId: string, code: string) {
      try {
        const crypto = cryptography();
        if (!validToken(token)) return throwFailure(invalid());
        const found = await options.store.findChallenge(crypto.hash(token));
        if (!found) return throwFailure(invalid());
        return await transaction(
          found.userId,
          async (tx, currentCrypto, at) => {
            const challenge = await tx.challenge(found.tokenHash);
            if (!challenge || challenge.consumedAt) return invalid();
            if (
              !freshAllowed(tx.account) ||
              tx.account.openId !== challenge.openId ||
              !isMfaRecoveryRequired(tx.factor) ||
              challenge.factorVersion !== tx.factor.version ||
              challenge.expiresAt.getTime() <= at.getTime()
            ) {
              challenge.consumedAt = at;
              await tx.saveChallenge(challenge);
              return invalid();
            }
            if (blocked(tx, at)) return { ok: false, kind: "limited" };
            if (challenge.attempts >= MAX_FAILURES) return invalid();
            const factor = tx.factor;
            const expected = validToken(enrolmentId)
              ? currentCrypto.hash(
                  `portal:mfa:recovery:v1:${challenge.tokenHash}:${tx.account.passwordHash ?? ""}:${enrolmentId}`
                )
              : null;
            const fail = async () => {
              challenge.attempts += 1;
              if (challenge.attempts >= MAX_FAILURES) challenge.consumedAt = at;
              await tx.saveChallenge(challenge);
              return failed(tx, at, "recovery_setup_failed");
            };
            if (
              !expected ||
              factor.pendingIdHash !== expected ||
              !factor.pendingEncryptedSeed ||
              !factor.pendingExpiresAt ||
              factor.pendingExpiresAt.getTime() <= at.getTime() ||
              factor.pendingVersion !== factor.version
            )
              return fail();
            const expiresAt = Math.min(
              challenge.expiresAt.getTime(),
              factor.pendingExpiresAt.getTime()
            );
            const seed = currentCrypto.decrypt(
              factor.pendingEncryptedSeed,
              tx.account.id,
              "pending"
            );
            const step = currentCrypto.acceptedStep(seed, code, at, null);
            if (step === null) return fail();
            factor.encryptedSeed = currentCrypto.encrypt(
              seed,
              tx.account.id,
              "active"
            );
            factor.enabled = true;
            factor.enabledAt = at;
            factor.lastAcceptedStep = step;
            clearPending(tx);
            rotateVersion(tx);
            const recoveryCodes = await makeRecovery(tx, currentCrypto);
            await tx.invalidateChallenges(at);
            await tx.saveFactor();
            await tx.audit("recovery_setup_completed", at);
            if (expiresAt <= now().getTime())
              throw new Error("Recovery expired");
            return {
              ok: true,
              value: {
                userId: tx.account.id,
                openId: tx.account.openId,
                version: factor.version,
                recoveryCodes,
              },
            };
          }
        );
      } catch (error) {
        throw safeError(error);
      }
    },
    async cancelMfaLoginChallenge(token: string): Promise<void> {
      if (!featureEnabled()) return;
      try {
        const crypto = cryptography();
        if (!validToken(token)) return;
        const found = await options.store.findChallenge(crypto.hash(token));
        if (!found) return;
        await transaction(found.userId, async (tx, _, at) => {
          const challenge = await tx.challenge(found.tokenHash);
          if (challenge && !challenge.consumedAt) {
            challenge.consumedAt = at;
            await tx.saveChallenge(challenge);
            await tx.audit("challenge_cancelled", at);
          }
          return { ok: true, value: undefined };
        });
      } catch (error) {
        throw safeError(error);
      }
    },
  };
}

const service = createMfaService({ store: defaultMfaStore });
export const {
  mfaFeatureEnabled,
  mfaConfigured,
  canEnrolMfa,
  adminMfaEnrolmentAvailable,
  agentMfaEnrolmentAvailable,
  verifyMfaPassword,
  updateMfaPassword,
  revokeMfaSessions,
  readMfaState,
  beginMfaEnrolment,
  confirmMfaEnrolment,
  regenerateMfaRecoveryCodes,
  disableMfa,
  createMfaLoginChallenge,
  readMfaLoginChallenge,
  verifyMfaLoginChallenge,
  cancelMfaLoginChallenge,
  beginMfaRecovery,
  confirmMfaRecovery,
} = service;
