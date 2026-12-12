import { hashSync } from "bcryptjs";
import { Secret, TOTP } from "otpauth";
import { vi } from "vitest";
import {
  emptyMfaFactor,
  type MfaAccount,
  type MfaChallenge,
  type MfaFactor,
  type MfaStore,
  type MfaTransaction,
} from "./mfa-store";
import { createMfaCrypto } from "./mfa-crypto";
import type {
  MfaSupportRecord,
  MfaSupportStore,
  MfaSupportTransaction,
} from "./mfa-support-store";
import type { PortalSession } from "./mfa-session";

export const KEY = "8a".repeat(32);
export const ENV = {
  PORTAL_MFA_ENABLED: "true",
  PORTAL_MFA_ENCRYPTION_KEY: KEY,
  PORTAL_MFA_ENROLMENT_USER_IDS: "",
  PORTAL_MFA_ADMIN_ENROLMENT_ENABLED: "false",
};
export const AT = new Date("2026-12-12T12:00:00Z");
export const crypto = createMfaCrypto(KEY);
export const token = (seed: string, at = AT) =>
  new TOTP({
    secret: Secret.fromBase32(seed),
    digits: 6,
    period: 30,
    algorithm: "SHA1",
  }).generate({ timestamp: at.getTime() });
export const SESSION: PortalSession = {
  openId: "offline-1",
  appId: "offline",
  name: "Admin",
  purpose: "portal_session",
  mfaVersion: 4,
  mfaVerified: true,
  sessionId: "S".repeat(43),
};
type AccountData = {
  account: MfaAccount | null;
  factor: MfaFactor;
  challenges: MfaChallenge[];
  recoveries: Array<{ hash: string; usedAt: Date | null }>;
  audits: string[];
};
type State = {
  accounts: Record<number, AccountData>;
  records: MfaSupportRecord[];
  notices: Record<
    string,
    { status: "pending" | "accepted" | "failed"; claimed: boolean }
  >;
  sessionActive: boolean;
};
export function fixtureStore() {
  const seed = crypto.newSecret();
  const passwordHash = hashSync("correct password", 4);
  const account = (id: number, role: string): AccountData => ({
    account: {
      id,
      openId: `offline-${id}`,
      email: `user${id}@example.test`,
      name: `User ${id}`,
      role,
      isActive: true,
      portalStatus: "active",
      mustChangePassword: false,
      merged: false,
      loginMethod: "password",
      passwordHash,
    },
    factor: {
      ...emptyMfaFactor(id),
      version: 4,
      enabled: true,
      encryptedSeed: crypto.encrypt(seed, id, "active"),
      enabledAt: AT,
    },
    challenges: [],
    recoveries: [],
    audits: [],
  });
  let state: State = {
    accounts: {
      1: account(1, "admin"),
      2: account(2, "agent"),
      3: account(3, "admin"),
    },
    records: [],
    notices: {},
    sessionActive: true,
  };
  let queue = Promise.resolve();
  const trace: string[] = [];
  let auditFails = false;
  let guardHook: (() => void) | undefined;
  async function transaction<T>(
    work: (snapshot: State) => Promise<T>
  ): Promise<T> {
    const previous = queue;
    let release!: () => void;
    queue = new Promise<void>(resolve => {
      release = resolve;
    });
    await previous;
    const snapshot = structuredClone(state);
    trace.push("begin");
    try {
      const result = await work(snapshot);
      state = snapshot;
      trace.push("commit");
      return result;
    } catch (error) {
      trace.push("rollback");
      throw error;
    } finally {
      release();
    }
  }
  const unit = (snapshot: State, id: number): MfaTransaction => {
    const data = snapshot.accounts[id];
    return {
      factor: data.factor,
      account: data.account,
      async saveFactor() {
        trace.push(`save:${id}`);
      },
      async writePassword(hash, mustChange) {
        data.account!.passwordHash = hash;
        data.account!.mustChangePassword = mustChange;
      },
      async recoveryCount() {
        return data.recoveries.filter(row => !row.usedAt).length;
      },
      async replaceRecoveryHashes(hashes) {
        data.recoveries = hashes.map(hash => ({ hash, usedAt: null }));
      },
      async consumeRecovery(hash, at) {
        const row = data.recoveries.find(row => row.hash === hash);
        if (!row || row.usedAt) return false;
        row.usedAt = at;
        return true;
      },
      async challenge(hash) {
        return data.challenges.find(row => row.tokenHash === hash) ?? null;
      },
      async challenges() {
        return data.challenges;
      },
      async insertChallenge(challenge) {
        data.challenges.push(challenge);
      },
      async saveChallenge(challenge) {
        data.challenges[
          data.challenges.findIndex(
            row => row.tokenHash === challenge.tokenHash
          )
        ] = challenge;
      },
      async invalidateChallenges(at) {
        data.challenges
          .filter(row => !row.consumedAt)
          .forEach(row => {
            row.consumedAt = at;
          });
      },
      async audit(event) {
        trace.push(`audit:${event}`);
        if (auditFails) throw new Error("private SQL password material");
        data.audits.push(event);
      },
    };
  };
  const mfa: MfaStore = {
    async readState(id) {
      const data = state.accounts[id];
      return structuredClone({
        factor: data.factor,
        recoveryCodesRemaining: data.recoveries.filter(row => !row.usedAt)
          .length,
      });
    },
    async findChallenge(hash) {
      return structuredClone(
        Object.values(state.accounts)
          .flatMap(data => data.challenges)
          .find(row => row.tokenHash === hash) ?? null
      );
    },
    async transaction(id, work) {
      return transaction(snapshot => work(unit(snapshot, id)));
    },
  };
  const support: MfaSupportStore = {
    async transaction(actorId, targetId, work) {
      return transaction(async snapshot => {
        let guards = 0;
        const tx: MfaSupportTransaction = {
          actor: unit(snapshot, actorId),
          target: unit(snapshot, targetId),
          async assertActorSession(session) {
            trace.push("session_guard");
            guards += 1;
            if (guards > 1) guardHook?.();
            if (
              !state.sessionActive ||
              !snapshot.sessionActive ||
              session.openId !== snapshot.accounts[actorId].account?.openId ||
              session.impersonatedBy !== undefined ||
              session.mfaVerified !== true ||
              session.mfaVersion !== snapshot.accounts[actorId].factor.version
            )
              throw new Error("private invalid session");
          },
          async request(requestId) {
            return (
              snapshot.records.find(record => record.requestId === requestId) ??
              null
            );
          },
          async insertRequest(record) {
            if (
              snapshot.records.some(row => row.requestId === record.requestId)
            )
              throw new Error("duplicate request");
            snapshot.records.push(record);
            snapshot.notices[record.requestId] = {
              status: "pending",
              claimed: false,
            };
          },
          async notificationStatus(id) {
            return snapshot.notices[id].status;
          },
          async history() {
            return snapshot.records
              .filter(record => record.targetId === targetId)
              .slice(-10)
              .reverse()
              .map(record => ({
                ...record,
                notificationStatus: snapshot.notices[record.requestId].status,
              }));
          },
        };
        return work(tx);
      });
    },
    claimNotification: vi.fn(async id =>
      transaction(async snapshot => {
        trace.push("claim_notification");
        const notice = snapshot.notices[id];
        if (notice.claimed || notice.status !== "pending") return null;
        notice.claimed = true;
        return snapshot.records.find(record => record.requestId === id)!;
      })
    ),
    finishNotification: vi.fn(async (id, status) =>
      transaction(async snapshot => {
        snapshot.notices[id].status = status;
      })
    ),
  };
  return {
    mfa,
    support,
    seed,
    trace,
    get state() {
      return state;
    },
    failAudit() {
      auditFails = true;
    },
    secondGuard(hook: () => void) {
      guardHook = hook;
    },
  };
}
