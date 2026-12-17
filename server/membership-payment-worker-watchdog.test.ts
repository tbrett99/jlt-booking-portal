import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
const mocks = vi.hoisted(() => ({ pool: vi.fn(), send: vi.fn() }));
vi.mock("./db", () => ({ getRawDbPool: mocks.pool }));
vi.mock("./email", () => ({ sendDirectEmail: mocks.send }));
import {
  membershipWorkerIncident,
  parseMembershipWorkerHeartbeat,
  runMembershipPaymentWorkerWatchdog,
} from "./membership-payment-worker-watchdog";
const WORKER = "membership-payment-worker-v1";
const ALERT = "membership-payment-worker-alert-v1";
const NOW = Date.parse("2026-12-17T11:00:00.000Z");
const stamp = (offset = 0) => new Date(NOW + offset).toISOString();
const heartbeat = (overrides: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  lastStartedAt: stamp(-120_000),
  lastFinishedAt: stamp(-60_000),
  lastSuccessfulAt: stamp(-60_000),
  status: "completed",
  runId: "test-run-1",
  processedEvents: 3,
  failedEvents: 0,
  pendingEvents: 0,
  errorCode: null,
  ...overrides,
});
const row = (state: unknown, datasetId = WORKER) => ({
  datasetId,
  mode: "live",
  ownerUserId: 0,
  stateVersion: 1,
  state,
});
const target = {
  id: 47,
  email: "max@thejltgroup.co.uk",
  role: "super_admin",
  isActive: 1,
  portalStatus: "active",
  name: "Max Kelly",
  openId: "jlt-superadmin-max",
  loginMethod: "password",
};
const clone = <T>(v: T): T => structuredClone(v);
function fixture() {
  const f = {
    rows: new Map<string, any>(),
    bells: new Map<number, any>(),
    targets: [clone(target)] as any[],
    paused: false,
    now: NOW,
    active: 0,
    commits: 0,
    sends: 0,
    nextId: 1,
    failSave: false,
    trace: [] as string[],
  };
  let tail = Promise.resolve();
  async function execute(
    sql: string,
    args: any[] = [],
    tx = false
  ): Promise<any[]> {
    f.trace.push(sql);
    if (sql.startsWith("SELECT ROUND")) return [[{ nowMs: f.now }]];
    if (sql.startsWith("SELECT datasetId,mode"))
      return [f.rows.has(args[0]) ? [clone(f.rows.get(args[0]))] : []];
    if (sql.startsWith("INSERT INTO management_hq_datasets")) {
      expect(tx).toBe(true);
      if (!f.rows.has(args[0]))
        f.rows.set(args[0], row(JSON.parse(args[1]), args[0]));
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith("UPDATE management_hq_datasets")) {
      expect(tx).toBe(true);
      const old = f.rows.get(args[2]);
      if (f.failSave || !old || old.stateVersion !== args[3])
        return [{ affectedRows: 0 }];
      f.rows.set(args[2], {
        ...old,
        stateVersion: args[0],
        state: JSON.parse(args[1]),
      });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith("SELECT id,email")) return [clone(f.targets)];
    if (sql.startsWith("SELECT value")) return [[{ value: String(f.paused) }]];
    if (sql.startsWith("INSERT INTO in_app_notifications")) {
      expect(tx).toBe(true);
      const insertId = f.nextId++;
      f.bells.set(insertId, {
        userId: args[0],
        message: args[1],
        linkUrl: args[2],
      });
      return [{ affectedRows: 1, insertId }];
    }
    if (sql.startsWith("UPDATE in_app_notifications")) {
      const b = f.bells.get(args[1]);
      if (!b || b.userId !== args[2]) return [{ affectedRows: 0 }];
      b.message = args[0];
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected SQL ${sql}`);
  }
  const pool = {
    getConnection: async () => {
      let release: (() => void) | undefined;
      let oldRows: Map<string, any>, oldBells: Map<number, any>;
      let active = false;
      return {
        beginTransaction: async () => {
          const previous = tail;
          tail = new Promise<void>(r => {
            release = r;
          });
          await previous;
          active = true;
          f.active++;
          oldRows = clone(f.rows);
          oldBells = clone(f.bells);
        },
        execute: (sql: string, args?: any[]) => execute(sql, args, active),
        commit: async () => {
          active = false;
          f.active--;
          f.commits++;
          release?.();
        },
        rollback: async () => {
          if (active) {
            f.rows = oldRows;
            f.bells = oldBells;
            active = false;
            f.active--;
            release?.();
          }
        },
        release: () => {
          expect(active).toBe(false);
        },
      };
    },
  };
  mocks.pool.mockResolvedValue(pool);
  mocks.send.mockImplementation(async () => {
    expect(f.commits).toBeGreaterThan(0);
    expect(f.rows.get(ALERT).state.attempts).toBe(1);
    f.sends++;
    return { success: true, providerMessageId: "test-accepted" };
  });
  return f;
}
let f: ReturnType<typeof fixture>;
beforeEach(() => {
  vi.resetAllMocks();
  f = fixture();
});
function failed() {
  f.rows.set(
    WORKER,
    row(
      heartbeat({
        status: "review_required",
        lastSuccessfulAt: null,
        failedEvents: 134,
        errorCode: "RECOVERY_REVIEW_REQUIRED",
      })
    )
  );
}

describe("independent worker-heartbeat classification", () => {
  it("never treats a missing deployment as healthy", () =>
    expect(membershipWorkerIncident(null, NOW)).toBe("not_started"));
  it("recognises a recent completed successful run", () =>
    expect(
      membershipWorkerIncident(
        parseMembershipWorkerHeartbeat(row(heartbeat())),
        NOW
      )
    ).toBe("healthy"));
  it("recognises a stopped worker independently", () =>
    expect(
      membershipWorkerIncident(
        parseMembershipWorkerHeartbeat(
          row(heartbeat({ status: "stopped", errorCode: "WORKER_STOPPED" }))
        ),
        NOW
      )
    ).toBe("failed"));
  it("recognises stale completed state", () =>
    expect(
      membershipWorkerIncident(
        parseMembershipWorkerHeartbeat(
          row(
            heartbeat({
              lastStartedAt: stamp(-1_000_000),
              lastFinishedAt: stamp(-999_000),
              lastSuccessfulAt: stamp(-999_000),
            })
          )
        ),
        NOW
      )
    ).toBe("stale"));
  it("does not clear an incident merely because the next run started", () =>
    expect(
      membershipWorkerIncident(
        parseMembershipWorkerHeartbeat(
          row(
            heartbeat({
              status: "running",
              lastFinishedAt: null,
              lastSuccessfulAt: null,
            })
          )
        ),
        NOW
      )
    ).toBe("in_progress"));
  it("rejects a false completed success with failed events", () =>
    expect(() =>
      parseMembershipWorkerHeartbeat(row(heartbeat({ failedEvents: 1 })))
    ).toThrow("WORKER_HEARTBEAT_INVALID"));
  it.each([{ mode: "sample" }, { ownerUserId: 47 }, { datasetId: "other" }])(
    "validates exact durable namespace %j",
    value =>
      expect(() =>
        parseMembershipWorkerHeartbeat({ ...row(heartbeat()), ...value })
      ).toThrow()
  );
  it.each([
    { schemaVersion: 2 },
    { runId: "" },
    { processedEvents: -1 },
    { errorCode: "secret details" },
    { lastStartedAt: null },
  ])("rejects malformed metadata %j", value =>
    expect(() =>
      parseMembershipWorkerHeartbeat(row(heartbeat(value)))
    ).toThrow()
  );
  it("rejects future timestamps instead of claiming health", () =>
    expect(() =>
      membershipWorkerIncident(
        parseMembershipWorkerHeartbeat(
          row(
            heartbeat({
              lastStartedAt: stamp(1000),
              lastFinishedAt: stamp(2000),
              lastSuccessfulAt: stamp(2000),
            })
          )
        ),
        NOW
      )
    ).toThrow());
});

describe("persisted once-only operational alert", () => {
  it("does no writes or sends for a worker which never started", async () => {
    expect(await runMembershipPaymentWorkerWatchdog()).toEqual({
      status: "not_started",
      emailAttempted: false,
    });
    expect(f.rows.size).toBe(0);
    expect(f.bells.size).toBe(0);
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("creates one bell and one direct email for an unresolved incident", async () => {
    failed();
    await runMembershipPaymentWorkerWatchdog();
    await runMembershipPaymentWorkerWatchdog();
    expect(f.bells.size).toBe(1);
    expect(f.sends).toBe(1);
    expect(mocks.send.mock.calls[0][0]).toMatchObject({
      toEmail: target.email,
      auditUserId: 47,
    });
    expect(mocks.send.mock.calls[0][0]).not.toHaveProperty("userId");
    expect([...f.bells.values()][0].message).toContain(
      "delivery is not confirmed"
    );
  });
  it("deduplicates two concurrent scheduler checks", async () => {
    failed();
    await Promise.all([
      runMembershipPaymentWorkerWatchdog(),
      runMembershipPaymentWorkerWatchdog(),
    ]);
    expect(f.bells.size).toBe(1);
    expect(f.sends).toBe(1);
  });
  it("does not repeat an incident for a fresh failed run", async () => {
    failed();
    await runMembershipPaymentWorkerWatchdog();
    f.rows.set(
      WORKER,
      row(
        heartbeat({
          status: "failed",
          lastSuccessfulAt: null,
          runId: "test-run-2",
          errorCode: "WORKER_STORAGE_FAILED",
        })
      )
    );
    await runMembershipPaymentWorkerWatchdog();
    expect(f.sends).toBe(1);
  });
  it("preserves the incident throughout a new running launch", async () => {
    failed();
    await runMembershipPaymentWorkerWatchdog();
    f.rows.set(
      WORKER,
      row(
        heartbeat({
          status: "running",
          lastFinishedAt: null,
          lastSuccessfulAt: null,
        })
      )
    );
    await runMembershipPaymentWorkerWatchdog();
    expect(f.rows.get(ALERT).state.status).toBe("active");
    failed();
    await runMembershipPaymentWorkerWatchdog();
    expect(f.sends).toBe(1);
  });
  it("resolves only after success and allows one alert for a later incident", async () => {
    failed();
    await runMembershipPaymentWorkerWatchdog();
    f.rows.set(WORKER, row(heartbeat()));
    await runMembershipPaymentWorkerWatchdog();
    expect(f.rows.get(ALERT).state.status).toBe("resolved");
    f.rows.set(
      WORKER,
      row(heartbeat({ status: "failed", errorCode: "WORKER_STORAGE_FAILED" }))
    );
    await runMembershipPaymentWorkerWatchdog();
    expect(f.sends).toBe(2);
    expect(f.bells.size).toBe(2);
  });
  it("preserves a bell while notifications are paused, and sends once after unpause", async () => {
    failed();
    f.paused = true;
    await runMembershipPaymentWorkerWatchdog();
    expect(f.bells.size).toBe(1);
    expect(f.sends).toBe(0);
    f.paused = false;
    await runMembershipPaymentWorkerWatchdog();
    await runMembershipPaymentWorkerWatchdog();
    expect(f.bells.size).toBe(1);
    expect(f.sends).toBe(1);
  });
  it.each(
    [
      [],
      [target, { ...target, id: 48 }],
      [{ ...target, isActive: 0 }],
      [{ ...target, portalStatus: "suspended" }],
      [{ ...target, loginMethod: "automation" }],
    ].map(targets => ({ targets }))
  )(
    "never substitutes or broadens Max's exact recipient %j",
    async ({ targets }) => {
      failed();
      f.targets = targets;
      await runMembershipPaymentWorkerWatchdog();
      expect(f.sends).toBe(0);
      expect(f.bells.size).toBe(0);
    }
  );
  it("never resends an uncertain provider result", async () => {
    failed();
    mocks.send.mockRejectedValue(new Error("test timeout"));
    await runMembershipPaymentWorkerWatchdog();
    await runMembershipPaymentWorkerWatchdog();
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(f.rows.get(ALERT).state.emailState).toBe("uncertain");
  });
  it("never dispatches when the committed claim cannot be established", async () => {
    failed();
    f.failSave = true;
    await expect(runMembershipPaymentWorkerWatchdog()).rejects.toThrow(
      "WORKER_ALERT_CONFLICT"
    );
    expect(mocks.send).not.toHaveBeenCalled();
    expect(f.bells.size).toBe(0);
    expect(f.rows.has(ALERT)).toBe(false);
  });
  it("leaves an already claimed email uncertain if post-send persistence fails", async () => {
    failed();
    mocks.send.mockImplementation(async () => {
      f.failSave = true;
      return { success: true, providerMessageId: "test-accepted" };
    });
    await expect(runMembershipPaymentWorkerWatchdog()).rejects.toThrow();
    f.failSave = false;
    await runMembershipPaymentWorkerWatchdog();
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(f.rows.get(ALERT).state.emailState).toBe("uncertain");
  });
  it("fails closed on corrupt alert ownership", async () => {
    failed();
    f.rows.set(ALERT, row({ schemaVersion: 1 }, ALERT));
    await expect(runMembershipPaymentWorkerWatchdog()).rejects.toThrow(
      "WORKER_ALERT_INVALID"
    );
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("is not registered while the checker is paused and never runs payments", () => {
    const source = readFileSync(
      new URL("./scheduler.ts", import.meta.url),
      "utf8"
    );
    expect(source).not.toContain("await runMembershipPaymentWorkerWatchdog()");
    expect(source).not.toContain('"./membership-payment-worker-watchdog"');
    expect(source).toContain("no monitoring checks scheduled.");
    const watchdog = readFileSync(
      new URL("./membership-payment-worker-watchdog.ts", import.meta.url),
      "utf8"
    );
    expect(watchdog).not.toContain("reconcileMembershipPayments");
    expect(watchdog).not.toContain("processMembershipPaymentEvent");
    expect(watchdog).not.toContain("setInterval");
  });
});
