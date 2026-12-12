import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { emptyMfaFactor, type MfaAccount, type MfaStore } from "./mfa-store";
import type { PortalSession } from "./mfa-session";
import type { PortalSessionRecord } from "./portal-session-store";
import {
  assertPortalSessionRecord,
  portalSessionIdHash,
} from "./portal-session-service";
import type {
  PasskeyChallenge,
  PasskeyCredential,
  PasskeyStore,
  PasskeyTransaction,
} from "./passkey-store";
import { PASSKEY_RP_ID, PASSKEY_ORIGIN } from "../shared/passkeys";

export const digest = (s: string | Uint8Array) =>
  createHash("sha256").update(s).digest();
export const TEST_PASSWORD_HASH = "$2b$12$" + "A".repeat(53);
export const TEST_ENV = {
  PORTAL_MFA_ENABLED: "true",
  PORTAL_MFA_ENCRYPTION_KEY: "a".repeat(64),
  PORTAL_MFA_ENROLMENT_USER_IDS: "",
  PORTAL_MFA_ADMIN_ENROLMENT_ENABLED: "false",
  PORTAL_SESSION_CONTROLS_ENABLED: "true",
};
export const TEST_BINDING = "b".repeat(64);
export const TEST_IP = "c".repeat(64);
export function memoryPasskeyStore(
  options: {
    sessionControlsEnabled?: () => boolean;
    now?: () => Date;
  } = {}
) {
  const controlsEnabled = options.sessionControlsEnabled ?? (() => true);
  const now = options.now ?? (() => new Date("2026-12-01T12:00:00Z"));
  const issuedAt = now();
  const state = {
    factor: emptyMfaFactor(47),
    session: {
      openId: "test-admin",
      appId: "offline-passkeys",
      name: "Admin",
      purpose: "portal_session",
      mfaVersion: 0,
      mfaVerified: true,
      mfaVerifiedAt: Math.floor(issuedAt.getTime() / 1000),
      sessionId: "S".repeat(43),
    } as PortalSession,
    sessionRecord: {
      sessionIdHash: portalSessionIdHash("S".repeat(43)),
      userId: 47,
      mfaVersion: 0,
      issuedAt,
      absoluteExpiresAt: new Date(issuedAt.getTime() + 12 * 60 * 60_000),
      lastActivityAt: issuedAt,
      revokedAt: null,
    } as PortalSessionRecord | null,
    account: {
      id: 47,
      openId: "test-admin",
      email: "admin@example.test",
      role: "admin",
      isActive: true,
      portalStatus: "active",
      mustChangePassword: false,
      loginMethod: "password",
      passwordHash: TEST_PASSWORD_HASH,
      merged: false,
    } as MfaAccount,
    credentials: [] as PasskeyCredential[],
    challenges: [] as PasskeyChallenge[],
    audits: [] as string[],
    rates: new Map<string, { count: number; expires: number }>(),
    fail: false,
    failAudit: false,
  };
  let queue = Promise.resolve();
  async function serial<T>(work: () => Promise<T>): Promise<T> {
    const prior = queue;
    let release!: () => void;
    queue = new Promise(resolve => {
      release = resolve;
    });
    await prior;
    try {
      return await work();
    } finally {
      release();
    }
  }
  const available = () => {
    if (state.fail) throw new Error("ER_NO_SUCH_TABLE secret=never-expose");
  };
  const store: PasskeyStore = {
    async transaction(userId, work) {
      available();
      return serial(async () => {
        const snapshot = structuredClone(state);
        const factor = structuredClone(state.factor);
        const managementVersion = factor.version;
        const managementMfaEnabled = factor.enabled;
        const tx: PasskeyTransaction = {
          factor,
          account:
            userId === state.account.id ? structuredClone(state.account) : null,
          credentials: structuredClone(
            state.credentials.filter(c => c.userId === userId)
          ),
          challenges: structuredClone(
            state.challenges.filter(c => c.userId === userId)
          ),
          async assertManagementSession(session, at) {
            if (
              !session ||
              !tx.account ||
              userId !== tx.account.id ||
              session.openId !== tx.account.openId ||
              session.impersonatedBy !== undefined ||
              !Number.isSafeInteger(session.mfaVersion ?? 0) ||
              (session.mfaVersion ?? 0) !== managementVersion ||
              (managementMfaEnabled && session.mfaVerified !== true)
            )
              throw new Error("Invalid management session");
            if (!controlsEnabled()) return;
            const account = tx.account;
            if (account.role !== "admin" && account.role !== "super_admin")
              throw new Error("Invalid management account");
            assertPortalSessionRecord(
              { ...account, role: account.role },
              session,
              state.sessionRecord,
              new Date(Math.max(at.getTime(), now().getTime()))
            );
          },
          async saveFactor() {
            state.factor = structuredClone(factor);
          },
          async insertCredential(c) {
            if (state.credentials.some(old => old.idHash === c.idHash))
              throw new Error("duplicate key");
            state.credentials.push(structuredClone(c));
          },
          async updateCredential(c, revision) {
            const old = state.credentials.find(
              old =>
                old.userId === userId &&
                old.idHash === c.idHash &&
                !old.revokedAt &&
                old.revision === revision
            );
            if (!old) return false;
            Object.assign(old, structuredClone(c));
            return true;
          },
          async insertChallenge(c) {
            state.challenges.push(structuredClone(c));
          },
          async saveChallenge(c) {
            const old = state.challenges.find(
              old => old.tokenHash === c.tokenHash && old.userId === userId
            );
            if (old) Object.assign(old, structuredClone(c));
          },
          async audit(event) {
            if (state.failAudit) throw new Error("audit failure secret");
            state.audits.push(event);
          },
        };
        try {
          return await work(tx);
        } catch (e) {
          Object.assign(state, snapshot);
          throw e;
        }
      });
    },
    async findCredential(idHash) {
      available();
      return structuredClone(
        state.credentials.find(c => c.idHash === idHash) ?? null
      );
    },
    async claimAuthentication(tokenHash, bindingHash, at) {
      available();
      return serial(async () => {
        const c = state.challenges.find(
          c =>
            c.tokenHash === tokenHash &&
            c.kind === "authentication" &&
            !c.consumedAt
        );
        if (!c) return null;
        c.consumedAt = at;
        return c.bindingHash === bindingHash &&
          c.expiresAt.getTime() > at.getTime()
          ? structuredClone(c)
          : null;
      });
    },
    async insertAuthentication(c) {
      available();
      state.challenges.push(structuredClone(c));
    },
    async takeRate(keyHash, maximum, at) {
      available();
      return serial(async () => {
        let r = state.rates.get(keyHash);
        if (!r || r.expires <= at.getTime()) {
          r = { count: 0, expires: at.getTime() + 15 * 60_000 };
          state.rates.set(keyHash, r);
        }
        if (r.count >= maximum) return false;
        r.count++;
        return true;
      });
    },
    async prune(at) {
      available();
      state.challenges = state.challenges.filter(
        c => c.expiresAt.getTime() >= at.getTime()
      );
    },
  };
  // Shared factor/account state exercises the actual MFA password writer, without
  // importing a database, environment bootstrap, provider, or credential source.
  const mfaStore: MfaStore = {
    async readState() {
      return {
        factor: structuredClone(state.factor),
        recoveryCodesRemaining: 0,
      };
    },
    async findChallenge() {
      return null;
    },
    transaction(userId, work) {
      return store.transaction(userId, tx =>
        work({
          factor: tx.factor,
          account: tx.account,
          saveFactor: () => tx.saveFactor(),
          async writePassword(passwordHash, mustChangePassword) {
            Object.assign(state.account, { passwordHash, mustChangePassword });
          },
          async recoveryCount() {
            return 0;
          },
          async replaceRecoveryHashes() {},
          async consumeRecovery() {
            return false;
          },
          async challenge() {
            return null;
          },
          async challenges() {
            return [];
          },
          async insertChallenge() {
            throw new Error("Unexpected MFA challenge insert");
          },
          async saveChallenge() {
            throw new Error("Unexpected MFA challenge write");
          },
          async invalidateChallenges() {},
          audit: (event, at) => tx.audit(event, at),
        })
      );
    },
  };
  return {
    state,
    store,
    mfaStore,
    session: () => structuredClone(state.session),
    refreshSession(version: number) {
      state.session.mfaVersion = version;
      if (state.sessionRecord) state.sessionRecord.mfaVersion = version;
    },
    proof: () => ({
      userId: 47,
      passwordHash: state.account.passwordHash!,
      version: state.factor.version,
    }),
  };
}

/** Synthetic ES256 authenticator. Only fixture signing/CBOR construction is ours; production verifies via SimpleWebAuthn. */
export function authenticatorFixture() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const jwk = publicKey.export({ format: "jwk" });
  const cose = isoCBOR.encode(
    new Map<number, number | Uint8Array>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, new Uint8Array(Buffer.from(jwk.x!, "base64url"))],
      [-3, new Uint8Array(Buffer.from(jwk.y!, "base64url"))],
    ])
  );
  const id = randomBytes(32).toString("base64url");
  const authData = (rp: string, flags: number, counter: number) => {
    const n = Buffer.alloc(4);
    n.writeUInt32BE(counter);
    return Buffer.concat([digest(rp), Buffer.from([flags]), n]);
  };
  return {
    id,
    publicKey: cose,
    registration(
      challenge: string,
      opts: {
        origin?: string;
        rp?: string;
        flags?: number;
        counter?: number;
      } = {}
    ): RegistrationResponseJSON {
      const idBytes = Buffer.from(id, "base64url");
      const len = Buffer.alloc(2);
      len.writeUInt16BE(idBytes.length);
      const data = Buffer.concat([
        authData(
          opts.rp ?? PASSKEY_RP_ID,
          opts.flags ?? 0x45,
          opts.counter ?? 0
        ),
        Buffer.alloc(16),
        len,
        idBytes,
        cose,
      ]);
      const attestationObject = isoCBOR.encode(
        new Map<string, any>([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", new Uint8Array(data)],
        ])
      );
      return {
        id,
        rawId: id,
        type: "public-key",
        clientExtensionResults: { credProps: { rk: true } },
        response: {
          clientDataJSON: Buffer.from(
            JSON.stringify({
              type: "webauthn.create",
              challenge,
              origin: opts.origin ?? PASSKEY_ORIGIN,
              crossOrigin: false,
            })
          ).toString("base64url"),
          attestationObject:
            Buffer.from(attestationObject).toString("base64url"),
          transports: ["internal"],
        },
      };
    },
    assertion(
      challenge: string,
      userHandle: string,
      opts: {
        origin?: string;
        rp?: string;
        flags?: number;
        counter?: number;
        badSignature?: boolean;
      } = {}
    ): AuthenticationResponseJSON {
      const client = Buffer.from(
        JSON.stringify({
          type: "webauthn.get",
          challenge,
          origin: opts.origin ?? PASSKEY_ORIGIN,
          crossOrigin: false,
        })
      );
      const data = authData(
        opts.rp ?? PASSKEY_RP_ID,
        opts.flags ?? 0x05,
        opts.counter ?? 0
      );
      const signature = sign(
        "sha256",
        Buffer.concat([data, digest(client)]),
        privateKey
      );
      if (opts.badSignature) signature[signature.length - 1] ^= 0x01;
      return {
        id,
        rawId: id,
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: client.toString("base64url"),
          authenticatorData: data.toString("base64url"),
          signature: signature.toString("base64url"),
          userHandle,
        },
      };
    },
  };
}
