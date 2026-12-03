import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { router } from "./_core/trpc";
import type { TrpcContext } from "./_core/context";
import { membershipPaymentControl, systemSettings } from "../drizzle/schema";

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("./db", () => ({ getDb: mocks.getDb }));
import { membershipPaymentNotificationProcedures } from "./membership-payment-notification-procedures";
import { MEMBERSHIP_FAILURE_NOTIFICATIONS_KEY } from "./membership-payment-notification-control";

const api = router(membershipPaymentNotificationProcedures);
const caller = (role: string | null = "super_admin", id = 47) =>
  api.createCaller({
    user: role ? { role, id } : null,
    req: {},
    res: {},
  } as TrpcContext);
const now = new Date("2026-12-03T17:30:00.000Z");
function harness(previous: string | null = null, hasControl = true) {
  let saved = previous;
  let mutex = Promise.resolve();
  const reads: unknown[] = [],
    locks: string[] = [],
    writes: { table: unknown; value: any }[] = [];
  const control = {
    id: 1,
    enabled: false,
    activatedAt: null,
    lastSuccessAt: null,
    lastError: "118 payment events require recovery or mapping review",
  };
  let rejectWrite = false;
  const db = {
    async transaction(work: (tx: any) => Promise<unknown>) {
      const prior = mutex;
      let release!: () => void;
      mutex = new Promise<void>(resolve => {
        release = resolve;
      });
      await prior;
      let draft = saved;
      const tx = {
        select: () => ({
          from: (table: unknown) => ({
            where: () => {
              reads.push(table);
              const rows =
                table === membershipPaymentControl
                  ? hasControl
                    ? [structuredClone(control)]
                    : []
                  : draft === null
                    ? []
                    : [
                        {
                          key: MEMBERSHIP_FAILURE_NOTIFICATIONS_KEY,
                          value: draft,
                        },
                      ];
              return {
                for: async (mode: string) => {
                  locks.push(mode);
                  return rows;
                },
                then: (resolve: (v: unknown) => unknown) =>
                  Promise.resolve(rows).then(resolve),
              };
            },
          }),
        }),
        insert: (table: unknown) => ({
          values: (value: any) => ({
            onDuplicateKeyUpdate: async (update: any) => {
              writes.push({ table, value });
              expect(table).toBe(systemSettings);
              expect(value.key).toBe(MEMBERSHIP_FAILURE_NOTIFICATIONS_KEY);
              expect(update).toEqual({ set: { value: value.value } });
              if (rejectWrite) throw new Error("setting save failed");
              draft = value.value;
            },
          }),
        }),
        update: () => {
          throw new Error(
            "Financial updates are forbidden in email-only activation"
          );
        },
      };
      try {
        const result = await work(tx);
        saved = draft;
        return result;
      } finally {
        release();
      }
    },
  };
  mocks.getDb.mockResolvedValue(db);
  return {
    control,
    reads,
    locks,
    writes,
    get saved() {
      return saved;
    },
    failWrite() {
      rejectWrite = true;
    },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("independent future failed-payment email control", () => {
  it.each([null, "agent", "admin", "finance", "support", "unknown"])(
    "rejects %s before database access",
    async role => {
      await expect(
        caller(role).setFailureNotifications({ enabled: true })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mocks.getDb).not.toHaveBeenCalled();
    }
  );
  it.each([
    {},
    { enabled: "true" },
    { enabled: 1 },
    { enabled: null },
    { enabled: true, activatedAt: "2020-01-01" },
    { enabled: true, actorId: 999 },
  ])("rejects malformed or authority-expanding input %j", async input => {
    await expect(
      caller().setFailureNotifications(input as never)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it("enables new warnings despite stale initial recovery, without changing enforcement, fees or queues", async () => {
    const h = harness();
    const before = structuredClone(h.control);
    const result = await caller().setFailureNotifications({ enabled: true });
    expect(result).toEqual({
      enabled: true,
      activatedAt: now,
      source: "independent",
    });
    expect(h.control).toEqual(before);
    expect(h.reads).toEqual([membershipPaymentControl, systemSettings]);
    expect(h.locks).toEqual(["update"]);
    expect(h.writes).toHaveLength(1);
    expect(JSON.parse(h.saved!)).toEqual({
      version: 1,
      enabled: true,
      activatedAt: now.toISOString(),
      updatedById: 47,
      updatedAt: now.toISOString(),
    });
    expect(Object.keys(api._def.procedures)).toEqual([
      "setFailureNotifications",
    ]);
  });
  it("preserves the first cutoff on repeated enable and pause/resume", async () => {
    const h = harness();
    await caller().setFailureNotifications({ enabled: true });
    vi.setSystemTime(new Date(now.getTime() + 60_000));
    expect(await caller().setFailureNotifications({ enabled: false })).toEqual({
      enabled: false,
      activatedAt: now,
      source: "independent",
    });
    vi.setSystemTime(new Date(now.getTime() + 120_000));
    expect(await caller().setFailureNotifications({ enabled: true })).toEqual({
      enabled: true,
      activatedAt: now,
      source: "independent",
    });
    expect(JSON.parse(h.saved!).activatedAt).toBe(now.toISOString());
  });
  it("pauses without inventing an activation and starts the cutoff only when explicitly enabled", async () => {
    const h = harness();
    expect(
      await caller().setFailureNotifications({ enabled: false })
    ).toMatchObject({ enabled: false, activatedAt: null });
    vi.setSystemTime(new Date(now.getTime() + 120_000));
    await caller().setFailureNotifications({ enabled: true });
    expect(JSON.parse(h.saved!).activatedAt).toBe(
      new Date(now.getTime() + 120_000).toISOString()
    );
  });
  it("serializes concurrent first activations through the existing singleton", async () => {
    const h = harness();
    const [first, second] = await Promise.all([
      caller().setFailureNotifications({ enabled: true }),
      caller().setFailureNotifications({ enabled: true }),
    ]);
    expect(first).toEqual(second);
    expect(h.locks).toEqual(["update", "update"]);
    expect(JSON.parse(h.saved!).activatedAt).toBe(now.toISOString());
  });
  it("uses a fresh cutoff when explicitly repairing a malformed saved email setting", async () => {
    const h = harness('{"enabled":true,"activatedAt":"2020-01-01"}');
    expect(
      await caller().setFailureNotifications({ enabled: true })
    ).toMatchObject({ enabled: true, activatedAt: now });
    expect(JSON.parse(h.saved!).version).toBe(1);
  });
  it("fails without writing if the existing payment singleton is absent", async () => {
    const h = harness(null, false);
    await expect(
      caller().setFailureNotifications({ enabled: true })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(h.writes).toHaveLength(0);
  });
  it("reports unavailable persistence without claiming activation", async () => {
    mocks.getDb.mockResolvedValue(null);
    await expect(
      caller().setFailureNotifications({ enabled: true })
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
  it("does not publish success or change the saved cutoff on a failed write", async () => {
    const h = harness();
    h.failWrite();
    await expect(
      caller().setFailureNotifications({ enabled: true })
    ).rejects.toThrow("setting save failed");
    expect(h.saved).toBeNull();
  });
});
