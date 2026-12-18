import { describe, expect, it } from "vitest";
import { hashSync } from "bcryptjs";
import { createMfaService } from "./mfa-service";
import {
  AT,
  ENV,
  crypto,
  fixtureStore,
  token,
} from "./mfa-support-test-fixtures";

function fixture() {
  const db = fixtureStore();
  db.state.accounts[2].factor.encryptedSeed = null;
  let at = AT;
  const service = createMfaService({
    store: db.mfa,
    env: () => ENV,
    now: () => at,
  });
  const challenge = () =>
    service.createMfaLoginChallenge(2, "offline-2", {
      version: db.state.accounts[2].factor.version,
      passwordHash: db.state.accounts[2].account!.passwordHash!,
    });
  return {
    db,
    service,
    challenge,
    advance(ms: number) {
      at = new Date(at.getTime() + ms);
    },
    get at() {
      return at;
    },
  };
}
describe("challenge-bound restricted MFA recovery", () => {
  it("requires only existing primary-auth challenge, not pilot eligibility or a Portal session, then confirms real TOTP and returns codes exactly once", async () => {
    const f = fixture();
    // Account availability is expanded, but the pending recovery factor still
    // cannot use ordinary enrolment; only the existing bound challenge can recover.
    expect(f.service.canEnrolMfa(f.db.state.accounts[2].account)).toBe(true);
    expect(await f.service.readMfaState(2)).toMatchObject({
      enabled: true,
      recoveryRequired: true,
    });
    const login = await f.challenge();
    expect(await f.service.readMfaLoginChallenge(login.token)).toEqual({
      pending: true,
      expiresAt: login.expiresAt,
      recoveryRequired: true,
    });
    const setup = await f.service.beginMfaRecovery(login.token);
    expect(setup.expiresAt).toEqual(login.expiresAt);
    expect(f.db.state.accounts[2].factor.encryptedSeed).toBeNull();
    expect(
      crypto.decrypt(
        f.db.state.accounts[2].factor.pendingEncryptedSeed!,
        2,
        "pending"
      )
    ).toBe(setup.secret);
    expect(JSON.stringify(f.db.state)).not.toContain(setup.secret);
    const done = await f.service.confirmMfaRecovery(
      login.token,
      setup.enrolmentId,
      token(setup.secret, f.at)
    );
    expect(done).toMatchObject({ userId: 2, openId: "offline-2", version: 5 });
    expect(done.recoveryCodes).toHaveLength(10);
    expect(
      crypto.decrypt(f.db.state.accounts[2].factor.encryptedSeed!, 2, "active")
    ).toBe(setup.secret);
    expect(f.db.state.accounts[2].factor.pendingEncryptedSeed).toBeNull();
    expect(f.db.state.accounts[2].recoveries).toHaveLength(10);
    for (const code of done.recoveryCodes)
      expect(JSON.stringify(f.db.state)).not.toContain(code);
    expect(await f.service.readMfaLoginChallenge(login.token)).toEqual({
      pending: false,
      expiresAt: null,
    });
    expect(await f.service.readMfaState(2)).not.toHaveProperty(
      "recoveryRequired"
    );
    await expect(
      f.service.confirmMfaRecovery(
        login.token,
        setup.enrolmentId,
        token(setup.secret)
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("ordinary factor verification cannot bypass missing active seed", async () => {
    const f = fixture();
    const login = await f.challenge();
    await expect(
      f.service.verifyMfaLoginChallenge(login.token, token(f.db.seed))
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.db.state.accounts[2].factor.encryptedSeed).toBeNull();
  });
  it("pending setup is bound to the exact browser challenge and superseding setup", async () => {
    const f = fixture();
    const first = await f.challenge(),
      second = await f.challenge();
    const setup = await f.service.beginMfaRecovery(first.token);
    await expect(
      f.service.confirmMfaRecovery(
        second.token,
        setup.enrolmentId,
        token(setup.secret)
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const newer = await f.service.beginMfaRecovery(second.token);
    await expect(
      f.service.confirmMfaRecovery(
        first.token,
        setup.enrolmentId,
        token(setup.secret)
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await f.service.confirmMfaRecovery(
      second.token,
      newer.enrolmentId,
      token(newer.secret)
    );
    expect(f.db.state.accounts[2].challenges.every(row => row.consumedAt)).toBe(
      true
    );
  });
  it.each([
    "cancel",
    "expire",
    "epoch",
    "password",
    "merged",
    "inactive",
    "bot",
    "must-change",
    "identity",
  ] as const)("rejects authority changed after begin: %s", async mode => {
    const f = fixture();
    const login = await f.challenge();
    const setup = await f.service.beginMfaRecovery(login.token);
    if (mode === "cancel") await f.service.cancelMfaLoginChallenge(login.token);
    if (mode === "expire") f.advance(5 * 60_000);
    if (mode === "epoch") f.db.state.accounts[2].factor.version++;
    if (mode === "password")
      f.db.state.accounts[2].account!.passwordHash = hashSync(
        "new password",
        4
      );
    if (mode === "merged") f.db.state.accounts[2].account!.merged = true;
    if (mode === "inactive") f.db.state.accounts[2].account!.isActive = false;
    if (mode === "bot")
      f.db.state.accounts[2].account!.email = "1t0pbsh3@mail.grokbot.com";
    if (mode === "must-change")
      f.db.state.accounts[2].account!.mustChangePassword = true;
    if (mode === "identity") f.db.state.accounts[2].account!.openId = "changed";
    await expect(
      f.service.confirmMfaRecovery(
        login.token,
        setup.enrolmentId,
        token(setup.secret, f.at)
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.db.state.accounts[2].factor.encryptedSeed).toBeNull();
  });
  it("password reset clears pending authority, preserves fail-closed marker and requires a fresh primary challenge", async () => {
    const f = fixture();
    const login = await f.challenge();
    const setup = await f.service.beginMfaRecovery(login.token);
    await f.service.updateMfaPassword(2, hashSync("changed", 4));
    expect(f.db.state.accounts[2].factor).toMatchObject({
      enabled: true,
      encryptedSeed: null,
      version: 5,
      pendingIdHash: null,
    });
    await expect(
      f.service.confirmMfaRecovery(
        login.token,
        setup.enrolmentId,
        token(setup.secret)
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const fresh = await f.challenge();
    const next = await f.service.beginMfaRecovery(fresh.token);
    await expect(
      f.service.confirmMfaRecovery(
        fresh.token,
        next.enrolmentId,
        token(next.secret)
      )
    ).resolves.toMatchObject({ version: 6 });
  });
  it("invalid real codes commit shared attempt limits, and seed reissue cannot clear the account lockout", async () => {
    const f = fixture();
    const login = await f.challenge();
    for (let n = 0; n < 5; n++) {
      const setup = await f.service.beginMfaRecovery(login.token);
      await expect(
        f.service.confirmMfaRecovery(login.token, setup.enrolmentId, "wrong")
      ).rejects.toMatchObject({
        code: n === 4 ? "TOO_MANY_REQUESTS" : "BAD_REQUEST",
      });
      expect(f.db.trace.at(-1)).toBe("commit");
    }
    expect(f.db.state.accounts[2].factor.failureCount).toBe(5);
    await expect(f.service.beginMfaRecovery(login.token)).rejects.toBeDefined();
  });
  it("future TOTP never confirms recovery", async () => {
    const f = fixture();
    const login = await f.challenge();
    const setup = await f.service.beginMfaRecovery(login.token);
    await expect(
      f.service.confirmMfaRecovery(
        login.token,
        setup.enrolmentId,
        token(setup.secret, new Date(AT.getTime() + 30_000))
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("concurrent confirmations publish a single new epoch and disclose recovery codes only once", async () => {
    const f = fixture();
    const login = await f.challenge();
    const setup = await f.service.beginMfaRecovery(login.token);
    const results = await Promise.allSettled([
      f.service.confirmMfaRecovery(
        login.token,
        setup.enrolmentId,
        token(setup.secret)
      ),
      f.service.confirmMfaRecovery(
        login.token,
        setup.enrolmentId,
        token(setup.secret)
      ),
    ]);
    expect(
      results.filter(result => result.status === "fulfilled")
    ).toHaveLength(1);
    expect(f.db.state.accounts[2].factor.version).toBe(5);
  });
  it("audit failure rolls back replacement seed, epoch, recovery codes and all challenge consumption", async () => {
    const f = fixture();
    const login = await f.challenge();
    const setup = await f.service.beginMfaRecovery(login.token);
    const before = structuredClone(f.db.state);
    f.db.failAudit();
    await expect(
      f.service.confirmMfaRecovery(
        login.token,
        setup.enrolmentId,
        token(setup.secret)
      )
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(f.db.state).toEqual(before);
  });
});
