import { beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import {
  agentRecordMerges,
  joinSessions,
  mfaAuditEvents,
  mfaFactors,
  mfaLoginChallenges,
  users,
} from "../drizzle/schema";
const mocks = vi.hoisted(() => ({
  db: vi.fn(),
  feature: vi.fn(),
  configured: vi.fn(),
}));
vi.mock("./db", () => ({ getDb: mocks.db }));
vi.mock("./mfa-service", () => ({
  mfaFeatureEnabled: mocks.feature,
  mfaConfigured: mocks.configured,
}));
import { completeJoinPassword } from "./mfa-join-password";

const TOKEN = "offline-join-capability";
const PASSWORD = "Offline-new-password-47";
const dialect = new MySqlDialect();
function fixture() {
  let stored: any = {
    session: {
      id: 81,
      sessionToken: TOKEN,
      userId: 47,
      step: "complete",
      expiresAt: new Date(Date.now() + 60_000),
    },
    user: {
      id: 47,
      openId: "agent_offline_join",
      email: "pilot@example.test",
      isActive: true,
      portalStatus: "active",
      tempPassword: "untouched-original-hash",
      mustChangePassword: true,
    },
    factor: null,
    challenges: [] as any[],
    audits: [] as any[],
    merge: null,
  };
  const events: string[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  let failConsumption = false;
  const database = {
    transaction: async (work: (tx: any) => Promise<unknown>) => {
      const pending = tail.then(async () => {
        events.push("begin");
        const copy = structuredClone(stored);
        const tx = {
          select: () => {
            let table: any;
            let condition: any;
            const query: any = {
              from: (value: any) => {
                table = value;
                return query;
              },
              where: (value: any) => {
                condition = value;
                return query;
              },
              limit: (value: number) => {
                expect([0, 1]).toContain(value);
                return query;
              },
              then: (resolve: (value: any[]) => unknown) => {
                if (table === mfaLoginChallenges || table === mfaAuditEvents) {
                  return Promise.resolve(resolve([]));
                }
                return Promise.resolve(resolve([]));
              },
              for: async (lock: string) => {
                expect(lock).toBe("update");
                const params = dialect.sqlToQuery(condition).params;
                if (table === joinSessions) {
                  events.push("lock-session");
                  return copy.session && copy.session.sessionToken === params[0]
                    ? [copy.session]
                    : [];
                }
                if (table === users) {
                  events.push("lock-user");
                  return copy.user && copy.user.id === params[0]
                    ? [copy.user]
                    : [];
                }
                if (table === mfaFactors) {
                  events.push("lock-factor");
                  return copy.factor && copy.factor.userId === params[0]
                    ? [copy.factor]
                    : [];
                }
                if (table === agentRecordMerges) {
                  events.push("lock-merge");
                  return copy.merge && copy.merge.sourceUserId === params[0]
                    ? [copy.merge]
                    : [];
                }
                throw new Error("Unexpected signup read table");
              },
            };
            return query;
          },
          update: (table: any) => ({
            set: (values: any) => ({
              where: async (condition: any) => {
                const params = dialect.sqlToQuery(condition).params;
                if (table === users) {
                  expect(params).toEqual([copy.user.id]);
                  events.push("write-password");
                  Object.assign(copy.user, values);
                  return;
                }
                if (table === joinSessions) {
                  expect(params).toEqual([copy.session.id]);
                  events.push("consume-session");
                  if (failConsumption)
                    throw new Error("Offline consumption failure");
                  Object.assign(copy.session, values);
                  return;
                }
                if (table === mfaFactors) {
                  events.push("write-factor");
                  Object.assign(copy.factor, values);
                  return;
                }
                if (table === mfaLoginChallenges) {
                  events.push("revoke-challenges");
                  copy.challenges = copy.challenges.map((challenge: any) =>
                    challenge.userId === copy.user.id && !challenge.consumedAt
                      ? { ...challenge, ...values }
                      : challenge
                  );
                  return;
                }
                throw new Error("Unexpected signup write table");
              },
            }),
          }),
        };
        tx.insert = (table: any) => ({
          values: (values: any) => {
            const operation = {
              onDuplicateKeyUpdate: async () => {
                if (table === mfaFactors && !copy.factor) {
                  events.push("insert-factor");
                  copy.factor = {
                    userId: values.userId,
                    enabled: false,
                    version: 0,
                    pendingIdHash: null,
                    pendingEncryptedSeed: null,
                    pendingExpiresAt: null,
                    pendingVersion: null,
                  };
                }
              },
              then: async (resolve: (value: unknown) => unknown) => {
                if (table === mfaAuditEvents) {
                  events.push("audit-password-change");
                  copy.audits.push(values);
                }
                return resolve(undefined);
              },
            };
            return operation;
          },
        });
        try {
          const result = await work(tx);
          stored = copy;
          events.push("commit");
          return result;
        } catch (error) {
          events.push("rollback");
          throw error;
        }
      });
      tail = pending.catch(() => undefined);
      return pending;
    },
  };
  mocks.db.mockResolvedValue(database);
  return {
    get stored() {
      return stored;
    },
    events,
    failConsumption: () => {
      failConsumption = true;
    },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.feature.mockReturnValue(false);
  mocks.configured.mockReturnValue(true);
});

describe("actual signup password capability is consumed atomically", () => {
  it("locks both rows, sets a bcrypt password and expires the bearer in the same commit", async () => {
    const f = fixture();
    const result = await completeJoinPassword(TOKEN, PASSWORD);
    expect(await bcrypt.compare(PASSWORD, result.tempPassword)).toBe(true);
    expect(result.mustChangePassword).toBe(false);
    expect(f.stored.user.tempPassword).toBe(result.tempPassword);
    expect(f.stored.user.mustChangePassword).toBe(false);
    expect(f.stored.session.expiresAt.getTime()).toBeLessThanOrEqual(
      Date.now()
    );
    expect(f.events).toEqual([
      "begin",
      "lock-session",
      "lock-user",
      "lock-merge",
      "write-password",
      "consume-session",
      "commit",
    ]);
  });
  it("a consumed signup capability cannot reset the new credentials", async () => {
    const f = fixture();
    await completeJoinPassword(TOKEN, PASSWORD);
    const firstHash = f.stored.user.tempPassword;
    await expect(
      completeJoinPassword(TOKEN, "Different-offline-password")
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(f.stored.user.tempPassword).toBe(firstHash);
    expect(f.events.filter(event => event === "write-password")).toHaveLength(
      1
    );
  });
  it("concurrent signup submissions have only one consuming commit", async () => {
    const f = fixture();
    const outcomes = await Promise.allSettled([
      completeJoinPassword(TOKEN, PASSWORD),
      completeJoinPassword(TOKEN, "Another-offline-password"),
    ]);
    expect(
      outcomes.filter(outcome => outcome.status === "fulfilled")
    ).toHaveLength(1);
    const rejected = outcomes.find(
      outcome => outcome.status === "rejected"
    ) as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: "NOT_FOUND" });
    expect(f.events.filter(event => event === "commit")).toHaveLength(1);
    expect(f.events.filter(event => event === "write-password")).toHaveLength(
      1
    );
  });
  it("rollback of consumption failure also rolls back the password change", async () => {
    const f = fixture();
    const expires = f.stored.session.expiresAt;
    f.failConsumption();
    await expect(completeJoinPassword(TOKEN, PASSWORD)).rejects.toThrow(
      "Offline consumption failure"
    );
    expect(f.stored.user.tempPassword).toBe("untouched-original-hash");
    expect(f.stored.user.mustChangePassword).toBe(true);
    expect(f.stored.session.expiresAt).toEqual(expires);
    expect(f.events.at(-1)).toBe("rollback");
    expect(f.events).not.toContain("commit");
  });
  it.each(["already expired", "exactly expires now"])(
    "rejects a signup capability that is %s before writing credentials",
    async label => {
      const f = fixture();
      f.stored.session.expiresAt = new Date(
        Date.now() - (label === "already expired" ? 60_000 : 0)
      );
      await expect(completeJoinPassword(TOKEN, PASSWORD)).rejects.toMatchObject(
        { code: "NOT_FOUND" }
      );
      expect(f.stored.user.tempPassword).toBe("untouched-original-hash");
      expect(f.events).not.toContain("write-password");
    }
  );
  it("rejects a token for another signup session", async () => {
    const f = fixture();
    await expect(
      completeJoinPassword("different-capability", PASSWORD)
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(f.events).not.toContain("write-password");
  });
  it("an old still-live signup capability cannot overwrite enrolled credentials", async () => {
    const f = fixture();
    mocks.feature.mockReturnValue(true);
    f.stored.factor = {
      userId: 47,
      enabled: true,
      version: 1,
      pendingIdHash: null,
      pendingEncryptedSeed: null,
      pendingExpiresAt: null,
      pendingVersion: null,
    };
    await expect(completeJoinPassword(TOKEN, PASSWORD)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(f.stored.user.tempPassword).toBe("untouched-original-hash");
    expect(f.stored.user.mustChangePassword).toBe(true);
    expect(f.events).not.toContain("write-password");
    expect(f.events).not.toContain("consume-session");
  });
  it.each([
    ["unconfirmed payment", "session", { step: "payment" }, "BAD_REQUEST"],
    ["no created user", "session", { userId: null }, "BAD_REQUEST"],
    ["inactive account", "user", { isActive: false }, "FORBIDDEN"],
    ["paused account", "user", { portalStatus: "paused" }, "FORBIDDEN"],
    [
      "read-only bot",
      "user",
      { email: "1t0pbsh3@mail.grokbot.com" },
      "FORBIDDEN",
    ],
  ])(
    "does not write credentials for %s",
    async (_label, target, change, code) => {
      const f = fixture();
      Object.assign(f.stored[target], change);
      await expect(completeJoinPassword(TOKEN, PASSWORD)).rejects.toMatchObject(
        { code }
      );
      expect(f.events).not.toContain("write-password");
      expect(f.events).not.toContain("consume-session");
    }
  );
  it("cancels a pending enrollment, revokes challenges, and preserves version zero", async () => {
    const f = fixture();
    mocks.feature.mockReturnValue(true);
    f.stored.factor = { userId: 47, enabled: false, version: 0,
      pendingIdHash: "pending", pendingEncryptedSeed: "seed",
      pendingExpiresAt: new Date(Date.now() + 60_000), pendingVersion: 0 };
    f.stored.challenges = [{ userId: 47, consumedAt: null }];
    await completeJoinPassword(TOKEN, PASSWORD);
    expect(f.stored.factor).toMatchObject({ enabled: false, version: 0,
      pendingIdHash: null, pendingEncryptedSeed: null,
      pendingExpiresAt: null, pendingVersion: null });
    expect(f.stored.challenges[0].consumedAt).toBeTruthy();
    expect(f.stored.audits.at(-1)).toMatchObject({ event: "password_changed", factorVersion: 0 });
  });
  it("bumps a previous disabled factor version while revoking its pending state", async () => {
    const f = fixture();
    mocks.feature.mockReturnValue(true);
    f.stored.factor = { userId: 47, enabled: false, version: 4,
      pendingIdHash: "pending", pendingEncryptedSeed: "seed",
      pendingExpiresAt: new Date(Date.now() + 60_000), pendingVersion: 4 };
    await completeJoinPassword(TOKEN, PASSWORD);
    expect(f.stored.factor).toMatchObject({ enabled: false, version: 5,
      pendingIdHash: null, pendingEncryptedSeed: null,
      pendingExpiresAt: null, pendingVersion: null });
    expect(f.stored.audits.at(-1)).toMatchObject({ factorVersion: 5 });
  });
  it("missing storage cannot complete signup", async () => {
    mocks.db.mockResolvedValue(null);
    await expect(completeJoinPassword(TOKEN, PASSWORD)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });
});
