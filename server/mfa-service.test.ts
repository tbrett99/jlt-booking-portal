import { describe, expect, it, vi } from "vitest";
import { hashSync } from "bcryptjs";
import { Secret, TOTP } from "otpauth";
import { createMfaService, type MfaPasswordProof } from "./mfa-service";
import { createMfaCrypto, type MfaCrypto } from "./mfa-crypto";
import {
  emptyMfaFactor,
  type MfaAccount,
  type MfaChallenge,
  type MfaFactor,
  type MfaStore,
  type MfaTransaction,
} from "./mfa-store";

const KEY = "12".repeat(32);
const ACCOUNT: MfaAccount = {
  id: 47,
  openId: "password_agent_47",
  email: "pilot@example.test",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  merged: false,
  loginMethod: "password",
  passwordHash: hashSync("correct password", 4),
};
type Data = {
  account: MfaAccount | null;
  factor: MfaFactor | null;
  challenges: MfaChallenge[];
  recoveries: { hash: string; usedAt: Date | null }[];
  audits: { event: string; version: number }[];
};
/** Models serialized factor locking and transaction commit/rollback, never a production connection. */
function fakeStore() {
  let data: Data = {
    account: structuredClone(ACCOUNT),
    factor: null,
    challenges: [],
    recoveries: [],
    audits: [],
  };
  let queue = Promise.resolve();
  let failAudit = false;
  let failPassword = false;
  const trace: string[] = [];
  const store: MfaStore = {
    readState: vi.fn(async () => ({
      factor: structuredClone(data.factor),
      recoveryCodesRemaining: data.recoveries.filter(r => !r.usedAt).length,
    })),
    findChallenge: vi.fn(async hash =>
      structuredClone(data.challenges.find(c => c.tokenHash === hash) ?? null)
    ),
    transaction: vi.fn(
      async <T>(
        userId: number,
        work: (tx: MfaTransaction) => Promise<T>
      ): Promise<T> => {
        const previous = queue;
        let release!: () => void;
        queue = new Promise<void>(resolve => {
          release = resolve;
        });
        await previous;
        const snapshot = structuredClone(data);
        snapshot.factor ??= emptyMfaFactor(userId);
        const factor = snapshot.factor;
        trace.push("begin", "factor_lock", "account_lock", "challenge_lock");
        const tx: MfaTransaction = {
          factor,
          account: snapshot.account,
          async saveFactor() {
            snapshot.factor = structuredClone(factor);
          },
          async writePassword(hash, mustChangePassword) {
            trace.push("password_write");
            if (failPassword)
              throw new Error("password SQL failure private=never-return");
            if (!snapshot.account) throw new Error("Missing account");
            snapshot.account.passwordHash = hash;
            snapshot.account.mustChangePassword = mustChangePassword;
          },
          async recoveryCount() {
            return snapshot.recoveries.filter(r => !r.usedAt).length;
          },
          async replaceRecoveryHashes(hashes) {
            snapshot.recoveries = hashes.map(hash => ({ hash, usedAt: null }));
          },
          async consumeRecovery(hash, at) {
            const row = snapshot.recoveries.find(r => r.hash === hash);
            if (!row || row.usedAt) return false;
            row.usedAt = at;
            return true;
          },
          async challenge(hash) {
            return snapshot.challenges.find(c => c.tokenHash === hash) ?? null;
          },
          async challenges() {
            return snapshot.challenges
              .slice()
              .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
          },
          async insertChallenge(challenge) {
            snapshot.challenges.push(challenge);
          },
          async saveChallenge(challenge) {
            snapshot.challenges[
              snapshot.challenges.findIndex(
                c => c.tokenHash === challenge.tokenHash
              )
            ] = challenge;
          },
          async invalidateChallenges(at) {
            snapshot.challenges
              .filter(c => !c.consumedAt)
              .forEach(c => {
                c.consumedAt = at;
              });
          },
          async audit(event) {
            if (failAudit) throw new Error("SQL failure secret=DO_NOT_RETURN");
            snapshot.audits.push({ event, version: factor.version });
          },
        };
        try {
          const result = await work(tx);
          data = snapshot;
          trace.push("commit");
          return result;
        } catch (error) {
          trace.push("rollback");
          throw error;
        } finally {
          release();
        }
      }
    ),
  };
  return {
    store,
    trace,
    get data() {
      return data;
    },
    failNextAudit() {
      failAudit = true;
    },
    failNextPasswordWrite() {
      failPassword = true;
    },
  };
}
function fixture() {
  const db = fakeStore();
  let at = new Date("2026-12-08T12:00:00.000Z");
  const environment = {
    PORTAL_MFA_ENABLED: "true",
    PORTAL_MFA_ENCRYPTION_KEY: KEY,
    PORTAL_MFA_ENROLMENT_USER_IDS: "47",
  };
  const service = createMfaService({
    store: db.store,
    env: () => environment,
    now: () => new Date(at),
  });
  const token = (seed: string, offset = 0) =>
    new TOTP({
      secret: Secret.fromBase32(seed),
      digits: 6,
      algorithm: "SHA1",
      period: 30,
    }).generate({ timestamp: at.getTime() + offset });
  // Trusted server-only snapshots for existing unit scenarios; reauthentication/race tests
  // below obtain the proof through verifyMfaPassword itself.
  const proof = (): MfaPasswordProof => ({
    userId: db.data.account!.id,
    passwordHash: db.data.account!.passwordHash!,
    version: db.data.factor?.version ?? 0,
  });
  const loginExpected = () => ({
    version: db.data.factor?.version ?? 0,
    passwordHash: db.data.account!.passwordHash!,
  });
  const enrol = async () => {
    const pending = await service.beginMfaEnrolment(
      47,
      "pilot@example.test",
      proof()
    );
    const activated = await service.confirmMfaEnrolment(
      47,
      pending.enrolmentId,
      token(pending.secret)
    );
    return { ...pending, ...activated };
  };
  return {
    db,
    environment,
    service,
    token,
    enrol,
    proof,
    loginExpected,
    advance(ms = 30_000) {
      at = new Date(at.getTime() + ms);
    },
  };
}

describe("MFA configuration and safe storage boundary", () => {
  it("feature off returns neutral without touching SQL, crypto, or dynamic DB imports", async () => {
    const f = fixture();
    f.environment.PORTAL_MFA_ENABLED = "false";
    expect(await f.service.readMfaState(47)).toEqual({
      enabled: false,
      version: 0,
      enabledAt: null,
      recoveryCodesRemaining: 0,
    });
    expect(f.service.mfaConfigured()).toBe(false);
    expect(f.service.canEnrolMfa(ACCOUNT)).toBe(false);
    expect(await f.service.readMfaLoginChallenge("x".repeat(43))).toEqual({
      pending: false,
      expiresAt: null,
    });
    await f.service.cancelMfaLoginChallenge("x".repeat(43));
    expect(f.db.store.readState).not.toHaveBeenCalled();
    expect(f.db.store.transaction).not.toHaveBeenCalled();
    expect(f.db.store.findChallenge).not.toHaveBeenCalled();
  });
  it("password revocation feature-off performs no SQL even for an enrolled factor", async () => {
    const f = fixture();
    await f.enrol();
    f.environment.PORTAL_MFA_ENABLED = "false";
    vi.mocked(f.db.store.readState).mockClear();
    vi.mocked(f.db.store.transaction).mockClear();
    await f.service.revokeMfaSessions(47, "password_changed");
    expect(f.db.store.readState).not.toHaveBeenCalled();
    expect(f.db.store.transaction).not.toHaveBeenCalled();
    expect(f.db.data.factor!.enabled).toBe(true);
    expect(f.db.data.factor!.version).toBe(1);
  });
  it("atomic password update feature-off performs no SQL or password write", async () => {
    const f = fixture();
    f.environment.PORTAL_MFA_ENABLED = "false";
    await f.service.updateMfaPassword(47, hashSync("new password", 4), false);
    expect(f.db.store.readState).not.toHaveBeenCalled();
    expect(f.db.store.transaction).not.toHaveBeenCalled();
    expect(f.db.trace).not.toContain("password_write");
  });
  it.each(["", "not-a-key", "00".repeat(31), "z".repeat(64)])(
    "enabled with bad key %s fails closed without SQL",
    async key => {
      const f = fixture();
      f.environment.PORTAL_MFA_ENCRYPTION_KEY = key;
      await expect(f.service.readMfaState(47)).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
      });
      expect(f.db.store.readState).not.toHaveBeenCalled();
    }
  );
  it("missing storage fails closed and never exposes the SQL cause", async () => {
    const f = fixture();
    vi.mocked(f.db.store.readState).mockRejectedValue(
      new Error("password=secret; DB hostname")
    );
    await expect(f.service.readMfaState(47)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "MFA is temporarily unavailable. Try again later.",
    });
  });
  it.each([
    { isActive: false },
    { portalStatus: "paused" },
    { mustChangePassword: true },
    { email: " 1T0PBSH3@mail.grokbot.com " },
    { id: 48 },
    { id: -1 },
  ])("restricts pilot enrollment %j", async patch => {
    const f = fixture();
    expect(f.service.canEnrolMfa({ ...ACCOUNT, ...patch })).toBe(false);
  });
  it("rejects invalid pilot config but allows existing factors independently of pilot IDs", async () => {
    const f = fixture();
    const factor = await f.enrol();
    f.environment.PORTAL_MFA_ENROLMENT_USER_IDS = "47,invalid";
    expect(f.service.canEnrolMfa(ACCOUNT)).toBe(false);
    f.advance();
    const challenge = await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      f.loginExpected()
    );
    await expect(
      f.service.verifyMfaLoginChallenge(challenge.token, f.token(factor.secret))
    ).resolves.toMatchObject({ userId: 47 });
  });
});

describe("enrollment and durable reauthentication", () => {
  it("persists encrypted pending/active seeds and hashed identifiers/codes only", async () => {
    const f = fixture();
    const pending = await f.service.beginMfaEnrolment(
      47,
      "pilot@example.test",
      f.proof()
    );
    expect(f.db.data.factor!.pendingIdHash).toBe(
      createMfaCrypto(KEY).hash(pending.enrolmentId)
    );
    expect(f.db.data.factor!.pendingEncryptedSeed).not.toContain(
      pending.secret
    );
    const active = await f.service.confirmMfaEnrolment(
      47,
      pending.enrolmentId,
      f.token(pending.secret)
    );
    expect(active.version).toBe(1);
    expect(active.recoveryCodes).toHaveLength(10);
    expect(f.db.data.factor!.encryptedSeed).not.toContain(pending.secret);
    expect(f.db.data.factor!.pendingEncryptedSeed).toBeNull();
    expect(f.db.data.factor!.pendingIdHash).toBeNull();
    expect(JSON.stringify(f.db.data)).not.toContain(pending.secret);
    for (const code of active.recoveryCodes)
      expect(JSON.stringify(f.db.data)).not.toContain(code);
    expect(await f.service.readMfaState(47)).toMatchObject({
      enabled: true,
      version: 1,
      recoveryCodesRemaining: 10,
    });
    expect(f.db.data.audits.map(a => a.event)).toEqual([
      "enrolment_started",
      "enabled",
    ]);
  });
  it.each([
    { isActive: false },
    { portalStatus: "suspended" },
    { mustChangePassword: true },
    { merged: true },
    { email: "1t0pbsh3@mail.grokbot.com" },
  ])("fresh confirmation eligibility is rechecked %j", async patch => {
    const f = fixture();
    const pending = await f.service.beginMfaEnrolment(47, "Pilot", f.proof());
    Object.assign(f.db.data.account!, patch);
    await expect(
      f.service.confirmMfaEnrolment(
        47,
        pending.enrolmentId,
        f.token(pending.secret)
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.db.data.factor!.enabled).toBe(false);
  });
  it("rechecks pilot eligibility at confirmation", async () => {
    const f = fixture();
    const pending = await f.service.beginMfaEnrolment(47, "Pilot", f.proof());
    f.environment.PORTAL_MFA_ENROLMENT_USER_IDS = "48";
    await expect(
      f.service.confirmMfaEnrolment(
        47,
        pending.enrolmentId,
        f.token(pending.secret)
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("superseded, wrong-owner, expired, and stale-version enrollments never activate", async () => {
    const f = fixture();
    const first = await f.service.beginMfaEnrolment(47, "Pilot", f.proof());
    const second = await f.service.beginMfaEnrolment(47, "Pilot", f.proof());
    await expect(
      f.service.confirmMfaEnrolment(
        47,
        first.enrolmentId,
        f.token(first.secret)
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    f.db.data.factor!.version += 1;
    await expect(
      f.service.confirmMfaEnrolment(
        47,
        second.enrolmentId,
        f.token(second.secret)
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const third = await f.service.beginMfaEnrolment(47, "Pilot", f.proof());
    f.advance(10 * 60_000);
    await expect(
      f.service.confirmMfaEnrolment(
        47,
        third.enrolmentId,
        f.token(third.secret)
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.db.data.factor!.enabled).toBe(false);
    expect(f.db.data.factor!.failureCount).toBe(3);
  });
  it("wrong password failures COMMIT and are shared with MFA code limits", async () => {
    const f = fixture();
    await f.enrol();
    await f.service.verifyMfaPassword(47, "correct password");
    for (let n = 0; n < 4; n++) {
      await expect(
        f.service.verifyMfaPassword(47, "incorrect")
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(f.db.trace.at(-1)).toBe("commit");
    }
    const challenge = await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      f.loginExpected()
    );
    await expect(
      f.service.verifyMfaLoginChallenge(challenge.token, "bad")
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(f.db.data.factor!.failureCount).toBe(5);
    await expect(
      f.service.verifyMfaPassword(47, "correct password")
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    f.advance(15 * 60_000);
    await expect(
      f.service.verifyMfaPassword(47, "correct password")
    ).resolves.toEqual(f.proof());
  });
  it("oversized password input fails safely and counts against the same account limit", async () => {
    const f = fixture();
    await expect(
      f.service.verifyMfaPassword(47, "x".repeat(73))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.db.data.factor!.failureCount).toBe(1);
    expect(f.db.trace.at(-1)).toBe("commit");
  });
  it("begin again does not reset failed enrollment limits", async () => {
    const f = fixture();
    for (let n = 0; n < 5; n++) {
      const pending = await f.service.beginMfaEnrolment(47, "Pilot", f.proof());
      await expect(
        f.service.confirmMfaEnrolment(47, pending.enrolmentId, "bad")
      ).rejects.toMatchObject({
        code: n === 4 ? "TOO_MANY_REQUESTS" : "BAD_REQUEST",
      });
    }
    await expect(
      f.service.beginMfaEnrolment(47, "Pilot", f.proof())
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  });
  it("successful enrollment rolls back all factor/recovery/audit state when audit fails", async () => {
    const f = fixture();
    const pending = await f.service.beginMfaEnrolment(47, "Pilot", f.proof());
    const before = structuredClone(f.db.data);
    f.db.failNextAudit();
    await expect(
      f.service.confirmMfaEnrolment(
        47,
        pending.enrolmentId,
        f.token(pending.secret)
      )
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(f.db.data).toEqual(before);
    expect(f.db.trace.at(-1)).toBe("rollback");
  });
});

describe("login challenges, replay and account-wide throttling", () => {
  it("issues only random opaque token with hash stored and bounded active challenges", async () => {
    const f = fixture();
    await f.enrol();
    const challenges = [];
    for (let n = 0; n < 4; n++) {
      challenges.push(
        await f.service.createMfaLoginChallenge(
          47,
          ACCOUNT.openId,
          f.loginExpected()
        )
      );
      f.advance(1);
    }
    expect(challenges[0].token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenges[0].token.split(".")).toHaveLength(1);
    expect(JSON.stringify(f.db.data)).not.toContain(challenges[0].token);
    expect(f.db.data.challenges.filter(c => !c.consumedAt)).toHaveLength(3);
    expect(await f.service.readMfaLoginChallenge(challenges[0].token)).toEqual({
      pending: false,
      expiresAt: null,
    });
    expect(
      await f.service.readMfaLoginChallenge(challenges[3].token)
    ).toMatchObject({ pending: true });
  });
  it("enrollment's code cannot be replayed for login; successful TOTP atomically consumes challenge", async () => {
    const f = fixture();
    const factor = await f.enrol();
    const challenge = await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      f.loginExpected()
    );
    await expect(
      f.service.verifyMfaLoginChallenge(challenge.token, f.token(factor.secret))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    f.advance();
    await expect(
      f.service.verifyMfaLoginChallenge(challenge.token, f.token(factor.secret))
    ).resolves.toEqual({ userId: 47, openId: ACCOUNT.openId, version: 1 });
    await expect(
      f.service.verifyMfaLoginChallenge(challenge.token, f.token(factor.secret))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.db.data.factor!.version).toBe(1);
  });
  it("two parallel challenges using one TOTP succeed exactly once under the factor lock", async () => {
    const f = fixture();
    const factor = await f.enrol();
    f.advance();
    const [a, b] = await Promise.all([
      f.service.createMfaLoginChallenge(47, ACCOUNT.openId, f.loginExpected()),
      f.service.createMfaLoginChallenge(47, ACCOUNT.openId, f.loginExpected()),
    ]);
    const results = await Promise.allSettled([
      f.service.verifyMfaLoginChallenge(a.token, f.token(factor.secret)),
      f.service.verifyMfaLoginChallenge(b.token, f.token(factor.secret)),
    ]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(f.db.data.factor!.failureCount).toBe(1);
    expect(f.db.data.challenges.filter(c => c.consumedAt)).toHaveLength(1);
  });
  it("accepts only current or previous step, never future or an accepted/older step", async () => {
    const f = fixture();
    const factor = await f.enrol();
    f.advance(90_000);
    const a = await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      f.loginExpected()
    );
    await expect(
      f.service.verifyMfaLoginChallenge(a.token, f.token(factor.secret, 30_000))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      f.service.verifyMfaLoginChallenge(
        a.token,
        f.token(factor.secret, -60_000)
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      f.service.verifyMfaLoginChallenge(
        a.token,
        f.token(factor.secret, -30_000)
      )
    ).resolves.toMatchObject({ version: 1 });
    const b = await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      f.loginExpected()
    );
    await expect(
      f.service.verifyMfaLoginChallenge(
        b.token,
        f.token(factor.secret, -30_000)
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      f.service.verifyMfaLoginChallenge(b.token, f.token(factor.secret))
    ).resolves.toMatchObject({ version: 1 });
  });
  it("cancel/reissue cannot reset account attempts; expiry and cancellation consume authority", async () => {
    const f = fixture();
    await f.enrol();
    for (let n = 0; n < 5; n++) {
      const challenge = await f.service.createMfaLoginChallenge(
        47,
        ACCOUNT.openId,
        f.loginExpected()
      );
      await expect(
        f.service.verifyMfaLoginChallenge(challenge.token, "bad")
      ).rejects.toMatchObject({
        code: n === 4 ? "TOO_MANY_REQUESTS" : "BAD_REQUEST",
      });
      await f.service.cancelMfaLoginChallenge(challenge.token);
    }
    expect(f.db.data.factor!.failureCount).toBe(5);
    await expect(
      f.service.createMfaLoginChallenge(47, ACCOUNT.openId, f.loginExpected())
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    f.advance(15 * 60_000);
    const expired = await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      f.loginExpected()
    );
    f.advance(5 * 60_000);
    await expect(
      f.service.verifyMfaLoginChallenge(expired.token, "bad")
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.db.data.challenges.at(-1)!.consumedAt).not.toBeNull();
  });
  it("limits challenge issue volume even when challenges are cancelled", async () => {
    const f = fixture();
    await f.enrol();
    for (let n = 0; n < 10; n++) {
      const c = await f.service.createMfaLoginChallenge(
        47,
        ACCOUNT.openId,
        f.loginExpected()
      );
      await f.service.cancelMfaLoginChallenge(c.token);
    }
    await expect(
      f.service.createMfaLoginChallenge(47, ACCOUNT.openId, f.loginExpected())
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  });
  it.each([
    { isActive: false },
    { portalStatus: "paused" },
    { mustChangePassword: true },
    { merged: true },
    { openId: "changed" },
    { email: "1t0pbsh3@mail.grokbot.com" },
  ])("rechecks challenge identity/status at verification %j", async patch => {
    const f = fixture();
    const factor = await f.enrol();
    const challenge = await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      f.loginExpected()
    );
    f.advance();
    Object.assign(f.db.data.account!, patch);
    expect(await f.service.readMfaLoginChallenge(challenge.token)).toEqual({
      pending: false,
      expiresAt: null,
    });
    await expect(
      f.service.verifyMfaLoginChallenge(challenge.token, f.token(factor.secret))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.db.data.challenges[0].consumedAt).not.toBeNull();
  });
  it("stale factor version consumes challenge and does not verify", async () => {
    const f = fixture();
    const factor = await f.enrol();
    const challenge = await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      f.loginExpected()
    );
    f.advance();
    f.db.data.factor!.version += 1;
    await expect(
      f.service.verifyMfaLoginChallenge(challenge.token, f.token(factor.secret))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.db.data.challenges[0].consumedAt).not.toBeNull();
  });
});

describe("single-use recovery and self-service lifecycle", () => {
  it("recovery login consumes code, increments version and revokes all prior challenges", async () => {
    const f = fixture();
    const factor = await f.enrol();
    const [a, b] = await Promise.all([
      f.service.createMfaLoginChallenge(47, ACCOUNT.openId, f.loginExpected()),
      f.service.createMfaLoginChallenge(47, ACCOUNT.openId, f.loginExpected()),
    ]);
    const results = await Promise.allSettled([
      f.service.verifyMfaLoginChallenge(
        a.token,
        factor.recoveryCodes[0].toLowerCase().replaceAll("-", " ")
      ),
      f.service.verifyMfaLoginChallenge(b.token, factor.recoveryCodes[0]),
    ]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(f.db.data.factor!.version).toBe(2);
    expect(f.db.data.recoveries.filter(r => !r.usedAt)).toHaveLength(9);
    expect(f.db.data.challenges.every(c => c.consumedAt)).toBe(true);
    const c = await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      f.loginExpected()
    );
    await expect(
      f.service.verifyMfaLoginChallenge(c.token, factor.recoveryCodes[0])
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("recovery verification rolls back consumption, version and challenge when audit fails", async () => {
    const f = fixture();
    const factor = await f.enrol();
    const challenge = await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      f.loginExpected()
    );
    const before = structuredClone(f.db.data);
    f.db.failNextAudit();
    await expect(
      f.service.verifyMfaLoginChallenge(
        challenge.token,
        factor.recoveryCodes[0]
      )
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(f.db.data).toEqual(before);
    expect(f.db.trace.at(-1)).toBe("rollback");
  });
  it.each(["password_changed", "password_reset"] as const)(
    "%s rotates version, revokes challenges and preserves active credentials/attempts",
    async reason => {
      const f = fixture();
      await f.enrol();
      const challenge = await f.service.createMfaLoginChallenge(
        47,
        ACCOUNT.openId,
        f.loginExpected()
      );
      await expect(
        f.service.verifyMfaPassword(47, "wrong")
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      const before = structuredClone(f.db.data);
      await f.service.revokeMfaSessions(47, reason);
      expect(f.db.data.factor).toMatchObject({
        enabled: true,
        version: 2,
        encryptedSeed: before.factor!.encryptedSeed,
        lastAcceptedStep: before.factor!.lastAcceptedStep,
        enabledAt: before.factor!.enabledAt,
        failureCount: 1,
      });
      expect(f.db.data.recoveries).toEqual(before.recoveries);
      expect(await f.service.readMfaLoginChallenge(challenge.token)).toEqual({
        pending: false,
        expiresAt: null,
      });
      expect(f.db.data.audits.at(-1)!.event).toBe(reason);
    }
  );
  it("password revocation clears a pending v0 enrollment without enabling or versioning the factor", async () => {
    const f = fixture();
    const pending = await f.service.beginMfaEnrolment(47, "Pilot", f.proof());
    await f.service.revokeMfaSessions(47, "password_changed");
    expect(f.db.data.factor).toMatchObject({
      enabled: false,
      version: 0,
      pendingIdHash: null,
      pendingEncryptedSeed: null,
      pendingExpiresAt: null,
      pendingVersion: null,
    });
    await expect(
      f.service.confirmMfaEnrolment(
        47,
        pending.enrolmentId,
        f.token(pending.secret)
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("password revocation for a never-enrolled account creates no MFA row and performs no mutation", async () => {
    const f = fixture();
    await f.service.revokeMfaSessions(47, "password_changed");
    expect(f.db.data.factor).toBeNull();
    expect(f.db.store.transaction).not.toHaveBeenCalled();
    expect(f.db.data.audits).toEqual([]);
  });
  it("password revocation still increments the retained version of a disabled factor", async () => {
    const f = fixture();
    const factor = await f.enrol();
    await f.service.disableMfa(47, factor.recoveryCodes[0], f.proof());
    await f.service.revokeMfaSessions(47, "password_reset");
    expect(f.db.data.factor).toMatchObject({
      enabled: false,
      version: 3,
      encryptedSeed: null,
    });
  });
  it("password revocation failure rolls back and fails closed without exposing audit storage cause", async () => {
    const f = fixture();
    await f.enrol();
    const before = structuredClone(f.db.data);
    f.db.failNextAudit();
    await expect(
      f.service.revokeMfaSessions(47, "password_changed")
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "MFA is temporarily unavailable. Try again later.",
    });
    expect(f.db.data).toEqual(before);
  });
  it("atomic password update preserves factor credentials and invalidates all old version authority", async () => {
    const f = fixture();
    await f.enrol();
    const c = await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      f.loginExpected()
    );
    const before = structuredClone(f.db.data);
    const passwordHash = hashSync("replacement password", 4);
    await f.service.updateMfaPassword(47, passwordHash, true);
    expect(f.db.data.account).toMatchObject({
      passwordHash,
      mustChangePassword: true,
    });
    expect(f.db.data.factor).toMatchObject({
      enabled: true,
      version: 2,
      encryptedSeed: before.factor!.encryptedSeed,
      lastAcceptedStep: before.factor!.lastAcceptedStep,
      failureCount: before.factor!.failureCount,
    });
    expect(f.db.data.recoveries).toEqual(before.recoveries);
    expect(f.db.trace.slice(-6)).toEqual([
      "begin",
      "factor_lock",
      "account_lock",
      "challenge_lock",
      "password_write",
      "commit",
    ]);
    expect(await f.service.readMfaLoginChallenge(c.token)).toEqual({
      pending: false,
      expiresAt: null,
    });
    expect(JSON.stringify(f.db.data.audits)).not.toContain(passwordHash);
  });
  it("atomic password writer denies merged accounts but preserves inactive admin resets and default false", async () => {
    const f = fixture();
    f.db.data.account!.merged = true;
    await expect(
      f.service.updateMfaPassword(47, hashSync("new password", 4))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.db.trace).not.toContain("password_write");
    f.db.data.account!.merged = false;
    f.db.data.account!.isActive = false;
    f.db.data.account!.portalStatus = "suspended";
    f.db.data.account!.mustChangePassword = true;
    const passwordHash = hashSync("replacement password", 4);
    await f.service.updateMfaPassword(47, passwordHash);
    expect(f.db.data.account).toMatchObject({
      passwordHash,
      mustChangePassword: false,
      isActive: false,
      portalStatus: "suspended",
    });
    expect(f.db.data.factor).toMatchObject({ enabled: false, version: 0 });
  });
  it("atomic password update clears pending v0 enrollment and missing user never succeeds", async () => {
    const f = fixture();
    const pending = await f.service.beginMfaEnrolment(47, "Pilot", f.proof());
    await f.service.updateMfaPassword(47, hashSync("new password", 4), false);
    expect(f.db.data.factor).toMatchObject({
      enabled: false,
      version: 0,
      pendingIdHash: null,
    });
    await expect(
      f.service.confirmMfaEnrolment(
        47,
        pending.enrolmentId,
        f.token(pending.secret)
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    f.db.data.account = null;
    await expect(
      f.service.updateMfaPassword(47, hashSync("other password", 4), false)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("atomic password update rollback restores factor, challenge and password on write failure", async () => {
    const f = fixture();
    await f.enrol();
    await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      f.loginExpected()
    );
    const before = structuredClone(f.db.data);
    f.db.failNextPasswordWrite();
    await expect(
      f.service.updateMfaPassword(47, hashSync("new password", 4), false)
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(f.db.data).toEqual(before);
    expect(f.db.trace.at(-1)).toBe("rollback");
  });
  it("atomic password update rollback also restores password on later audit failure", async () => {
    const f = fixture();
    await f.enrol();
    const before = structuredClone(f.db.data);
    f.db.failNextAudit();
    await expect(
      f.service.updateMfaPassword(47, hashSync("new password", 4), false)
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(f.db.data).toEqual(before);
  });
  it("concurrent challenge creation before password write is revoked under the common factor lock", async () => {
    const f = fixture();
    await f.enrol();
    const [challenge] = await Promise.all([
      f.service.createMfaLoginChallenge(47, ACCOUNT.openId, f.loginExpected()),
      f.service.updateMfaPassword(47, hashSync("new password", 4), false),
    ]);
    expect(f.db.data.factor!.version).toBe(2);
    expect(await f.service.readMfaLoginChallenge(challenge.token)).toEqual({
      pending: false,
      expiresAt: null,
    });
    await f.service.verifyMfaPassword(47, "new password");
    await expect(
      f.service.verifyMfaPassword(47, "correct password")
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("concurrent v0 enrollment confirmation before password write activates then is atomically version-revoked", async () => {
    const f = fixture();
    const pending = await f.service.beginMfaEnrolment(47, "Pilot", f.proof());
    await Promise.all([
      f.service.confirmMfaEnrolment(
        47,
        pending.enrolmentId,
        f.token(pending.secret)
      ),
      f.service.updateMfaPassword(47, hashSync("new password", 4), false),
    ]);
    expect(f.db.data.factor).toMatchObject({
      enabled: true,
      version: 2,
      pendingIdHash: null,
    });
  });
  it("concurrent password write before v0 enrollment confirmation clears its authority", async () => {
    const f = fixture();
    const pending = await f.service.beginMfaEnrolment(47, "Pilot", f.proof());
    const results = await Promise.allSettled([
      f.service.updateMfaPassword(47, hashSync("new password", 4), false),
      f.service.confirmMfaEnrolment(
        47,
        pending.enrolmentId,
        f.token(pending.secret)
      ),
    ]);
    expect(results[0].status).toBe("fulfilled");
    expect(results[1].status).toBe("rejected");
    expect(f.db.data.factor).toMatchObject({
      enabled: false,
      version: 0,
      pendingIdHash: null,
    });
  });
  it("regeneration requires current TOTP, replaces codes and revokes sessions/challenges", async () => {
    const f = fixture();
    const factor = await f.enrol();
    const challenge = await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      f.loginExpected()
    );
    await expect(
      f.service.regenerateMfaRecoveryCodes(
        47,
        factor.recoveryCodes[0],
        f.proof()
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    f.advance();
    const regenerated = await f.service.regenerateMfaRecoveryCodes(
      47,
      f.token(factor.secret),
      f.proof()
    );
    expect(regenerated.version).toBe(2);
    expect(regenerated.recoveryCodes).toHaveLength(10);
    expect(await f.service.readMfaLoginChallenge(challenge.token)).toEqual({
      pending: false,
      expiresAt: null,
    });
    const next = await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      f.loginExpected()
    );
    await expect(
      f.service.verifyMfaLoginChallenge(next.token, factor.recoveryCodes[0])
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it.each(["totp", "recovery"])(
    "disables self-service with %s, removes secrets/codes and retains incremented version",
    async mode => {
      const f = fixture();
      const factor = await f.enrol();
      const challenge = await f.service.createMfaLoginChallenge(
        47,
        ACCOUNT.openId,
        f.loginExpected()
      );
      f.advance();
      const result = await f.service.disableMfa(
        47,
        mode === "totp" ? f.token(factor.secret) : factor.recoveryCodes[0],
        f.proof()
      );
      expect(result.version).toBe(2);
      expect(await f.service.readMfaState(47)).toEqual({
        enabled: false,
        version: 2,
        enabledAt: null,
        recoveryCodesRemaining: 0,
      });
      expect(f.db.data.factor!.encryptedSeed).toBeNull();
      expect(f.db.data.recoveries).toEqual([]);
      expect(await f.service.readMfaLoginChallenge(challenge.token)).toEqual({
        pending: false,
        expiresAt: null,
      });
      expect(f.db.data.audits.at(-1)!.event).toBe("disabled");
      const newFactor = await f.enrol();
      expect(newFactor.version).toBe(3);
    }
  );
  it("uses an injected fake cryptography provider without real seed storage/provider calls", async () => {
    const db = fakeStore();
    const fakeCrypto: MfaCrypto = {
      randomToken: () => "x".repeat(43),
      hash: value => `hash:${value}`,
      newSecret: () => "FAKE_TEST_SECRET",
      encrypt: (_, id, purpose) => `encrypted:${id}:${purpose}`,
      decrypt: () => "FAKE_TEST_SECRET",
      uri: () => "otpauth://fake-test-only",
      acceptedStep: (_, code) => (code === "123456" ? 100 : null),
      recoveryCodes: () => ["fake-test-recovery"],
      recoveryHash: code => `fake-test-hash:${code}`,
    };
    const s = createMfaService({
      store: db.store,
      crypto: () => fakeCrypto,
      env: () => ({
        PORTAL_MFA_ENABLED: "true",
        PORTAL_MFA_ENCRYPTION_KEY: KEY,
        PORTAL_MFA_ENROLMENT_USER_IDS: "47",
      }),
    });
    const pending = await s.beginMfaEnrolment(
      47,
      "Fake",
      await s.verifyMfaPassword(47, "correct password")
    );
    const result = await s.confirmMfaEnrolment(
      47,
      pending.enrolmentId,
      "123456"
    );
    expect(result).toEqual({
      version: 1,
      recoveryCodes: ["fake-test-recovery"],
    });
    expect(db.data.factor!.encryptedSeed).toBe("encrypted:47:active");
    expect(JSON.stringify(db.data)).not.toContain("FAKE_TEST_SECRET");
  });
});

describe("locked password proof and primary-authentication snapshots", () => {
  const operations = ["begin", "regenerate", "disable"] as const;
  type Operation = (typeof operations)[number];
  async function managementFixture(operation: Operation) {
    const f = fixture();
    const factor = operation === "begin" ? null : await f.enrol();
    const proof = await f.service.verifyMfaPassword(47, "correct password");
    if (operation === "begin")
      await f.service.beginMfaEnrolment(47, "Existing pending setup", proof);
    f.advance();
    const code = factor ? f.token(factor.secret) : "unused";
    const run = (serverProof: MfaPasswordProof) => {
      if (operation === "begin")
        return f.service.beginMfaEnrolment(47, "Pilot", serverProof);
      if (operation === "regenerate")
        return f.service.regenerateMfaRecoveryCodes(47, code, serverProof);
      return f.service.disableMfa(47, code, serverProof);
    };
    return { ...f, proof, factor, run };
  }

  it("returns only the internal account/hash/version proof without adding it to audits", async () => {
    const f = fixture();
    const proof = await f.service.verifyMfaPassword(47, "correct password");
    expect(proof).toEqual({
      userId: 47,
      passwordHash: ACCOUNT.passwordHash,
      version: 0,
    });
    expect(f.db.trace.at(-1)).toBe("commit");
    expect(f.db.data.audits).toEqual([
      { event: "password_reauthenticated", version: 0 },
    ]);
    expect(JSON.stringify(f.db.data.audits)).not.toContain(proof.passwordHash);
    await f.enrol();
    expect(await f.service.verifyMfaPassword(47, "correct password")).toEqual({
      ...proof,
      version: 1,
    });
  });

  for (const operation of operations) {
    it.each(["missing", "userId", "passwordHash", "version"] as const)(
      `${operation} denies %s proof before any pending/code/version/audit mutation`,
      async fault => {
        const f = await managementFixture(operation);
        const proof =
          fault === "missing"
            ? (undefined as unknown as MfaPasswordProof)
            : {
                ...f.proof,
                ...(fault === "userId" ? { userId: 48 } : {}),
                ...(fault === "passwordHash"
                  ? { passwordHash: hashSync("other password", 4) }
                  : {}),
                ...(fault === "version"
                  ? { version: f.proof.version + 1 }
                  : {}),
              };
        const before = structuredClone(f.db.data);
        await expect(f.run(proof)).rejects.toMatchObject({
          code: "BAD_REQUEST",
          message: "Verification failed or expired. Try again.",
        });
        expect(f.db.data).toEqual(before);
        expect(f.db.trace.at(-1)).toBe("commit");
        expect(JSON.stringify(f.db.data.audits)).not.toContain(
          f.proof.passwordHash
        );
      }
    );

    it.each(["atomic reset", "same-version hash change"] as const)(
      `${operation} rejects reauthentication followed by %s and permits a fresh proof`,
      async reset => {
        const f = await managementFixture(operation);
        const passwordHash = hashSync("replacement password", 4);
        if (reset === "atomic reset")
          await f.service.updateMfaPassword(47, passwordHash, false);
        else f.db.data.account!.passwordHash = passwordHash;
        expect(f.db.data.factor!.version).toBe(
          reset === "atomic reset" && operation !== "begin"
            ? f.proof.version + 1
            : f.proof.version
        );
        const before = structuredClone(f.db.data);
        await expect(f.run(f.proof)).rejects.toMatchObject({
          code: "BAD_REQUEST",
          message: "Verification failed or expired. Try again.",
        });
        // In particular, v0 resets cannot rely on a version bump, and denial
        // must not replace pending setup, consume a code, or alter failures/audits.
        expect(f.db.data).toEqual(before);
        const proof = await f.service.verifyMfaPassword(
          47,
          "replacement password"
        );
        expect(proof).toEqual({
          userId: 47,
          passwordHash,
          version: before.factor!.version,
        });
        await expect(f.run(proof)).resolves.toBeDefined();
        expect(JSON.stringify(f.db.data.audits)).not.toContain(passwordHash);
        expect(JSON.stringify(f.db.data.audits)).not.toContain(
          f.proof.passwordHash
        );
      }
    );
  }

  it("omitting the required third arguments fails closed at runtime", async () => {
    const f = fixture();
    await f.service.verifyMfaPassword(47, "correct password");
    const before = structuredClone(f.db.data);
    // @ts-expect-error Deliberately exercise a missing internal proof at runtime.
    await expect(
      f.service.beginMfaEnrolment(47, "Pilot")
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // @ts-expect-error Deliberately exercise a missing internal proof at runtime.
    await expect(
      f.service.regenerateMfaRecoveryCodes(47, "bad")
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // @ts-expect-error Deliberately exercise a missing internal proof at runtime.
    await expect(f.service.disableMfa(47, "bad")).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(f.db.data).toEqual(before);
  });

  it("a reset of a disabled factor rejects its earlier begin proof and preserves retained version", async () => {
    const f = fixture();
    const factor = await f.enrol();
    await f.service.disableMfa(
      47,
      factor.recoveryCodes[0],
      await f.service.verifyMfaPassword(47, "correct password")
    );
    const proof = await f.service.verifyMfaPassword(47, "correct password");
    expect(proof.version).toBe(2);
    await f.service.updateMfaPassword(
      47,
      hashSync("replacement password", 4),
      false
    );
    const before = structuredClone(f.db.data);
    await expect(
      f.service.beginMfaEnrolment(47, "Pilot", proof)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.db.data).toEqual(before);
    expect(f.db.data.factor).toMatchObject({
      enabled: false,
      version: 3,
      pendingIdHash: null,
    });
  });

  it("stale disable proof cannot consume a recovery code after reset", async () => {
    const f = fixture();
    const factor = await f.enrol();
    const proof = await f.service.verifyMfaPassword(47, "correct password");
    await f.service.updateMfaPassword(
      47,
      hashSync("replacement password", 4),
      false
    );
    const before = structuredClone(f.db.data);
    await expect(
      f.service.disableMfa(47, factor.recoveryCodes[0], proof)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.db.data).toEqual(before);
    expect(f.db.data.recoveries.filter(r => !r.usedAt)).toHaveLength(10);
  });

  it.each(["missing", "version", "passwordHash", "undefined hash"] as const)(
    "challenge issuance denies %s primary snapshot without issuing or revoking challenges",
    async fault => {
      const f = fixture();
      await f.enrol();
      await f.service.createMfaLoginChallenge(
        47,
        ACCOUNT.openId,
        f.loginExpected()
      );
      const expected =
        fault === "missing"
          ? (undefined as unknown as { version: number; passwordHash?: string })
          : {
              ...f.loginExpected(),
              ...(fault === "version" ? { version: 0 } : {}),
              ...(fault === "passwordHash"
                ? { passwordHash: hashSync("other password", 4) }
                : {}),
              ...(fault === "undefined hash"
                ? { passwordHash: undefined }
                : {}),
            };
      const before = structuredClone(f.db.data);
      await expect(
        f.service.createMfaLoginChallenge(47, ACCOUNT.openId, expected)
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: "Verification failed or expired. Try again.",
      });
      expect(f.db.data).toEqual(before);
    }
  );

  it("password reset between old-hash primary authentication and issuance rejects old version and old hash", async () => {
    const f = fixture();
    await f.enrol();
    const expected = f.loginExpected();
    await f.service.updateMfaPassword(
      47,
      hashSync("replacement password", 4),
      false
    );
    const before = structuredClone(f.db.data);
    await expect(
      f.service.createMfaLoginChallenge(47, ACCOUNT.openId, expected)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // A newer factor snapshot is not sufficient when bcrypt authenticated the old hash.
    await expect(
      f.service.createMfaLoginChallenge(47, ACCOUNT.openId, {
        ...expected,
        version: f.db.data.factor!.version,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.db.data).toEqual(before);
    expect(f.db.data.challenges).toHaveLength(0);
    await expect(
      f.service.createMfaLoginChallenge(47, ACCOUNT.openId, f.loginExpected())
    ).resolves.toBeDefined();
  });

  it("external-primary issuance allows no hash but always requires the locked factor version", async () => {
    const f = fixture();
    await f.enrol();
    const expected = { version: f.db.data.factor!.version };
    f.db.data.account!.loginMethod = "oauth";
    f.db.data.account!.passwordHash = null;
    const challenge = await f.service.createMfaLoginChallenge(
      47,
      ACCOUNT.openId,
      expected
    );
    expect(
      await f.service.readMfaLoginChallenge(challenge.token)
    ).toMatchObject({ pending: true });
    await f.service.updateMfaPassword(
      47,
      hashSync("replacement password", 4),
      false
    );
    const before = structuredClone(f.db.data);
    await expect(
      f.service.createMfaLoginChallenge(47, ACCOUNT.openId, expected)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // @ts-expect-error External authentication must still supply the required version snapshot.
    await expect(
      f.service.createMfaLoginChallenge(47, ACCOUNT.openId)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.db.data).toEqual(before);
    await expect(
      f.service.createMfaLoginChallenge(47, ACCOUNT.openId, {
        version: f.db.data.factor!.version,
      })
    ).resolves.toBeDefined();
  });

  it("a password reset queued before challenge issuance rejects the earlier primary snapshot under the common lock", async () => {
    const f = fixture();
    await f.enrol();
    const expected = f.loginExpected();
    const results = await Promise.allSettled([
      f.service.updateMfaPassword(
        47,
        hashSync("replacement password", 4),
        false
      ),
      f.service.createMfaLoginChallenge(47, ACCOUNT.openId, expected),
    ]);
    expect(results[0].status).toBe("fulfilled");
    expect(results[1]).toMatchObject({
      status: "rejected",
      reason: { code: "BAD_REQUEST" },
    });
    expect(f.db.data.factor).toMatchObject({
      enabled: true,
      version: 2,
      challengeCount: 0,
    });
    expect(f.db.data.challenges).toEqual([]);
    expect(f.db.data.audits.at(-1)!.event).toBe("password_changed");
  });
});
