import { describe, expect, it, vi } from "vitest";
import { createMfaSupportService } from "./mfa-support-service";
import {
  mfaSupportResetInput,
  mfaSupportStatusInput,
} from "../shared/mfa-support";
import {
  AT,
  ENV,
  SESSION,
  crypto,
  fixtureStore,
  token,
} from "./mfa-support-test-fixtures";

const REQUEST = "840a660f-d127-4f8d-8d35-c4b7a7510bee";
const input = (seed: string) => ({
  targetId: 2,
  expectedVersion: 4,
  requestId: REQUEST,
  reason: "Identity checked over approved support call",
  password: "correct password",
  code: token(seed),
  identityConfirmed: true as const,
});
function fixture() {
  const db = fixtureStore();
  const send = vi.fn(async () => {
    db.trace.push("send");
    return true;
  });
  const service = createMfaSupportService({
    store: db.support,
    env: () => ENV,
    now: () => AT,
    send,
  });
  return { db, send, service, input: input(db.seed) };
}
describe("strict support DTOs", () => {
  it("rejects extra keys, false identity, malformed UUIDs, noninteger ids, oversized byte passwords and control-character reasons", () => {
    const value = input(crypto.newSecret());
    for (const patch of [
      { extra: true },
      { identityConfirmed: false },
      { requestId: "x" },
      { targetId: 1.2 },
      { password: "£".repeat(40) },
      { reason: "Identity\nchecked" },
    ])
      expect(
        mfaSupportResetInput.safeParse({ ...value, ...patch }).success
      ).toBe(false);
    expect(
      mfaSupportStatusInput.safeParse({ targetId: 2, secret: true }).success
    ).toBe(false);
  });
});
describe("atomic support reset", () => {
  it("consumes a real current TOTP, rotates only target epoch, removes credential authority, audits and notifies only after commit", async () => {
    const f = fixture();
    f.db.state.accounts[2].recoveries = [
      { hash: crypto.recoveryHash(crypto.recoveryCodes()[0])!, usedAt: null },
    ];
    f.db.state.accounts[2].factor.pendingEncryptedSeed = "old-pending";
    const result = await f.service.reset(1, f.input, SESSION);
    expect(result).toEqual({
      success: true,
      version: 5,
      recoveryRequired: true,
      notificationStatus: "accepted",
    });
    expect(f.db.state.accounts[2].factor).toMatchObject({
      enabled: true,
      encryptedSeed: null,
      version: 5,
      pendingEncryptedSeed: null,
    });
    expect(f.db.state.accounts[2].recoveries).toEqual([]);
    expect(f.db.state.accounts[1].factor).toMatchObject({
      version: 4,
      lastAcceptedStep: Math.floor(AT.getTime() / 30000),
    });
    expect(f.db.state.accounts[2].audits).toContain(
      "support_recovery_required"
    );
    expect(f.db.trace.indexOf("commit")).toBeLessThan(
      f.db.trace.indexOf("claim_notification")
    );
    expect(f.db.trace.indexOf("claim_notification")).toBeLessThan(
      f.db.trace.indexOf("send")
    );
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(f.db.state.records)).not.toContain(f.input.password);
    expect(JSON.stringify(f.db.state.records)).not.toContain(f.input.code);
    const status = await f.service.status(1, 2, SESSION);
    expect(status).toMatchObject({
      enabled: true,
      version: 5,
      recoveryRequired: true,
      canReset: false,
      history: [
        { requestId: REQUEST, actorId: 1, notificationStatus: "accepted" },
      ],
    });
    expect(Object.keys(status.target).sort()).toEqual([
      "email",
      "id",
      "name",
      "role",
    ]);
  });
  it.each(["password", "code"] as const)(
    "commits invalid %s attempts under shared account limits",
    async field => {
      const f = fixture();
      for (let i = 0; i < 5; i++) {
        await expect(
          f.service.reset(
            1,
            { ...f.input, [field]: field === "password" ? "wrong" : "000000" },
            SESSION
          )
        ).rejects.toMatchObject({
          code: i === 4 ? "TOO_MANY_REQUESTS" : "BAD_REQUEST",
        });
        expect(f.db.trace.at(-1)).toBe("commit");
      }
      expect(f.db.state.accounts[1].factor.failureCount).toBe(5);
      expect(f.db.state.accounts[2].factor.version).toBe(4);
      expect(f.send).not.toHaveBeenCalled();
      await expect(f.service.reset(1, f.input, SESSION)).rejects.toMatchObject({
        code: "TOO_MANY_REQUESTS",
      });
    }
  );
  it("accepts a real recovery proof once and cannot replay that proof for another target", async () => {
    const f = fixture();
    f.db.state.accounts[3].account!.role = "agent";
    const code = crypto.recoveryCodes()[0];
    f.db.state.accounts[1].recoveries = [
      { hash: crypto.recoveryHash(code)!, usedAt: null },
    ];
    await f.service.reset(1, { ...f.input, code }, SESSION);
    await expect(
      f.service.reset(
        1,
        {
          ...f.input,
          code,
          targetId: 3,
          requestId: "ff40f296-9606-4f0b-9201-5d9151aa6594",
        },
        SESSION
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.db.state.accounts[1].recoveries[0].usedAt).toEqual(AT);
    expect(f.db.state.accounts[3].factor.version).toBe(4);
  });
  it.each([
    ["actor", { isActive: false }],
    ["actor", { merged: true }],
    ["actor", { role: "agent" }],
    ["actor", { email: "1t0pbsh3@mail.grokbot.com" }],
    ["target", { merged: true }],
    ["target", { isActive: false }],
    ["target", { portalStatus: "paused" }],
    ["target", { mustChangePassword: true }],
    ["target", { email: "1t0pbsh3@mail.grokbot.com" }],
    ["target", { role: "super_admin" }],
  ] as const)("rejects fresh %s account state %j", async (owner, patch) => {
    const f = fixture();
    Object.assign(
      f.db.state.accounts[owner === "actor" ? 1 : 2].account!,
      patch
    );
    await expect(f.service.reset(1, f.input, SESSION)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(f.db.state.records).toHaveLength(0);
    expect(f.send).not.toHaveBeenCalled();
  });
  it("admin cannot recover admins; super can recover other admins/supers but never self", async () => {
    const f = fixture();
    await expect(f.service.status(1, 3, SESSION)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    f.db.state.accounts[1].account!.role = "super_admin";
    await f.service.reset(1, { ...f.input, targetId: 3 }, SESSION);
    await expect(
      f.service.reset(1, { ...f.input, targetId: 1 }, SESSION)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("rejects stale expected epoch and disabled or already pending targets", async () => {
    const f = fixture();
    await expect(
      f.service.reset(1, { ...f.input, expectedVersion: 3 }, SESSION)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    f.db.state.accounts[2].factor.enabled = false;
    await expect(f.service.reset(1, f.input, SESSION)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    f.db.state.accounts[2].factor.enabled = true;
    f.db.state.accounts[2].factor.encryptedSeed = null;
    await expect(f.service.reset(1, f.input, SESSION)).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });
  it("parallel identical UUID reset commits once and never dispatches the same notice twice", async () => {
    const f = fixture();
    const results = await Promise.all([
      f.service.reset(1, f.input, SESSION),
      f.service.reset(1, f.input, SESSION),
    ]);
    expect(results.every(result => result.version === 5)).toBe(true);
    expect(f.db.state.records).toHaveLength(1);
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.db.state.accounts[2].factor.version).toBe(5);
    expect(
      f.db.state.accounts[1].audits.filter(
        event => event === "support_reauthenticated"
      )
    ).toHaveLength(1);
  });
  it("binds UUID to exact actor, target, expected version and reason, and refuses stale completed identities", async () => {
    const f = fixture();
    f.db.state.accounts[3].account!.role = "agent";
    await f.service.reset(1, f.input, SESSION);
    for (const patch of [
      { reason: "Different identity verification reason" },
      { expectedVersion: 5 },
      { targetId: 3 },
    ])
      await expect(
        f.service.reset(1, { ...f.input, ...patch }, SESSION)
      ).rejects.toMatchObject({ code: "CONFLICT" });
    f.db.state.accounts[2].factor.version++;
    await expect(f.service.reset(1, f.input, SESSION)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(f.send).toHaveBeenCalledTimes(1);
  });
  it("different simultaneous UUIDs for same expected epoch never silently double reset", async () => {
    const f = fixture();
    const results = await Promise.allSettled([
      f.service.reset(1, f.input, SESSION),
      f.service.reset(
        1,
        { ...f.input, requestId: "ff40f296-9606-4f0b-9201-5d9151aa6594" },
        SESSION
      ),
    ]);
    expect(
      results.filter(result => result.status === "fulfilled")
    ).toHaveLength(1);
    expect(f.db.state.records).toHaveLength(1);
  });
  it("audit failure rolls back actor proof consumption and all target changes", async () => {
    const f = fixture();
    const before = structuredClone(f.db.state);
    f.db.failAudit();
    await expect(f.service.reset(1, f.input, SESSION)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(f.db.state).toEqual(before);
    expect(f.db.trace.at(-1)).toBe("rollback");
    expect(f.send).not.toHaveBeenCalled();
  });
  it("rechecks owning session after awaited auth/writes and rolls back on late revocation", async () => {
    const f = fixture();
    const before = structuredClone(f.db.state.accounts);
    f.db.secondGuard(() => {
      f.db.state.sessionActive = false;
    });
    await expect(f.service.reset(1, f.input, SESSION)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(f.db.state.accounts).toEqual(before);
    expect(f.db.state.records).toHaveLength(0);
    expect(f.send).not.toHaveBeenCalled();
  });
  it.each([false, "throw"] as const)(
    "notice failure %s is persisted without undoing reset or retrying on identical request",
    async failure => {
      const f = fixture();
      f.send.mockImplementation(async () => {
        if (failure === "throw") throw new Error("private provider error");
        return false;
      });
      await expect(f.service.reset(1, f.input, SESSION)).resolves.toMatchObject(
        { version: 5, notificationStatus: "failed" }
      );
      await expect(f.service.reset(1, f.input, SESSION)).resolves.toMatchObject(
        { notificationStatus: "failed" }
      );
      expect(f.send).toHaveBeenCalledTimes(1);
      expect(f.db.state.accounts[2].factor.encryptedSeed).toBeNull();
    }
  );
  it("uncertain status completion stays pending and is never automatically dispatched again", async () => {
    const f = fixture();
    vi.mocked(f.db.support.finishNotification).mockRejectedValue(
      new Error("offline storage")
    );
    await expect(f.service.reset(1, f.input, SESSION)).resolves.toMatchObject({
      version: 5,
      notificationStatus: "pending",
    });
    await f.service.reset(1, f.input, SESSION);
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.db.state.notices[REQUEST].claimed).toBe(true);
  });
});
