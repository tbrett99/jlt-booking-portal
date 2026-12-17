import { describe, it, expect, vi } from "vitest";
import { EventEmitter } from "node:events";
import {
  createMembershipPaymentWorkerStore,
  parseMembershipPaymentWorkerRecord,
  runMembershipPaymentEnforcementWorker,
  MEMBERSHIP_PAYMENT_WORKER_KEY,
  MEMBERSHIP_PAYMENT_WORKER_LAUNCH_BUDGET_MS,
  type MembershipPaymentWorkerRecord,
} from "./membership-payment-enforcement-worker";
const at = "2026-12-17T10:00:00.000Z";
const env = () => ({
  MEMBERSHIP_PAYMENT_ENFORCEMENT_WORKER_ENABLED: "true",
  DATABASE_URL: "mysql://fixture:private@127.0.0.1/fixture",
  GOCARDLESS_ACCESS_TOKEN: "SYNTHETIC_SECRET",
  GOCARDLESS_ENVIRONMENT: "live",
});
const complete = () => ({
  status: "complete",
  recovered: { completed: 3, errors: 0, pending: 0, failed: 0, backlog: 0 },
  automationEnabled: false,
});
function harness() {
  const runtime = {
    store: {
      start: vi.fn(async () => true),
      finish: vi.fn(async () => true),
      close: vi.fn(async () => {}),
    },
    run: vi.fn(async (_allowed: () => boolean): Promise<unknown> => complete()),
    close: vi.fn(async () => {}),
  };
  const deps = {
    env: env(),
    loadRuntime: vi.fn(async (_allowed: () => boolean) => runtime),
    signals: new EventEmitter(),
    monotonic: vi.fn(() => 1),
    now: () => new Date(at),
    runId: () => "RUN_A",
    log: vi.fn(),
  };
  return { runtime, deps };
}
describe("exact one-shot payment worker", () => {
  it.each([undefined, "TRUE", "1", "false", " true", "true "])(
    "does not load runtime or inspect credentials without exact opt-in %s",
    async enabled => {
      const h = harness();
      const e: any = { MEMBERSHIP_PAYMENT_ENFORCEMENT_WORKER_ENABLED: enabled };
      Object.defineProperty(e, "DATABASE_URL", {
        get() {
          throw new Error("must not inspect");
        },
      });
      h.deps.env = e;
      expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject(
        { status: "disabled", exitCode: 0 }
      );
      expect(h.deps.loadRuntime).not.toHaveBeenCalled();
      expect(h.deps.monotonic).not.toHaveBeenCalled();
      expect(h.runtime.store.start).not.toHaveBeenCalled();
    }
  );
  it.each(["DATABASE_URL", "GOCARDLESS_ACCESS_TOKEN"] as const)(
    "requires nonempty %s before loading or recording",
    async key => {
      const h = harness();
      h.deps.env[key] = "  ";
      expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject(
        { status: "misconfigured", exitCode: 1 }
      );
      expect(h.deps.loadRuntime).not.toHaveBeenCalled();
    }
  );
  it("runs exactly once, uses canonical counts, finishes owned run, closes both resources", async () => {
    const h = harness();
    const out = await runMembershipPaymentEnforcementWorker(h.deps);
    expect(out).toEqual({
      status: "completed",
      exitCode: 0,
      processedEvents: 3,
      failedEvents: 0,
      pendingEvents: 0,
      errorCode: null,
    });
    expect(h.runtime.run).toHaveBeenCalledOnce();
    expect(h.runtime.store.start).toHaveBeenCalledWith("RUN_A", at);
    expect(h.runtime.store.finish).toHaveBeenCalledWith(
      "RUN_A",
      {
        status: "completed",
        processedEvents: 3,
        failedEvents: 0,
        pendingEvents: 0,
        errorCode: null,
      },
      at
    );
    expect(h.runtime.close).toHaveBeenCalledOnce();
    expect(h.runtime.store.close).toHaveBeenCalledOnce();
    expect(h.deps.signals.listenerCount("SIGTERM")).toBe(0);
  });
  it("concurrent skip cannot run or refresh successful heartbeat", async () => {
    const h = harness();
    h.runtime.store.start.mockResolvedValue(false);
    expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject({
      status: "concurrent_skip",
      exitCode: 0,
    });
    expect(h.runtime.run).not.toHaveBeenCalled();
    expect(h.runtime.store.finish).not.toHaveBeenCalled();
    expect(h.runtime.close).toHaveBeenCalledOnce();
  });
  it.each(["SIGTERM", "SIGINT"])(
    "captures %s during work, awaits completion, never stamps success",
    async signal => {
      const h = harness();
      h.runtime.run.mockImplementation(async allowed => {
        h.deps.signals.emit(signal);
        expect(allowed()).toBe(false);
        return complete();
      });
      expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject(
        { status: "stopped", errorCode: "WORKER_STOPPED" }
      );
      expect(h.runtime.store.finish.mock.calls[0][1].status).toBe("stopped");
      expect(h.runtime.close).toHaveBeenCalledOnce();
    }
  );
  it.each([
    "MEMBERSHIP_PAYMENT_ENFORCEMENT_WORKER_ENABLED",
    "DATABASE_URL",
    "GOCARDLESS_ACCESS_TOKEN",
    "GOCARDLESS_ENVIRONMENT",
  ] as const)(
    "captures changed %s without leaking new or old values",
    async key => {
      const h = harness();
      h.runtime.run.mockImplementation(async allowed => {
        h.deps.env[key] = "CHANGED_SECRET";
        expect(allowed()).toBe(false);
        return complete();
      });
      expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject(
        { status: "stopped", errorCode: "WORKER_CONFIGURATION_CHANGED" }
      );
      expect(JSON.stringify(h.deps.log.mock.calls)).not.toContain("SECRET");
    }
  );
  it("stops launching after monotonic budget and never races in-flight effects", async () => {
    const h = harness();
    h.runtime.run.mockImplementation(async allowed => {
      h.deps.monotonic.mockReturnValue(
        MEMBERSHIP_PAYMENT_WORKER_LAUNCH_BUDGET_MS + 1
      );
      expect(allowed()).toBe(false);
      return complete();
    });
    expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject({
      status: "stopped",
      errorCode: "WORKER_TIMEOUT",
    });
  });
  it.each([NaN, -1])("stops on invalid/backwards clock %s", async tick => {
    const h = harness();
    h.runtime.run.mockImplementation(async allowed => {
      h.deps.monotonic.mockReturnValue(tick);
      expect(allowed()).toBe(false);
      return complete();
    });
    expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject({
      status: "stopped",
      errorCode: "WORKER_TIMEOUT",
    });
  });
  it("incomplete recovery is review-required, not a completed heartbeat", async () => {
    const h = harness();
    h.runtime.run.mockResolvedValue({
      status: "in_progress",
      recovered: { completed: 2, pending: 134, failed: 0, errors: 0 },
    });
    expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject({
      status: "review_required",
      pendingEvents: 134,
      errorCode: "RECOVERY_REVIEW_REQUIRED",
    });
  });
  it("preserves durable mapping failure counts with fixed sanitized error", async () => {
    const h = harness();
    h.runtime.run.mockRejectedValue(
      Object.assign(new Error("secret URI and provider payload"), {
        name: "MembershipRecoveryReviewError",
        progress: { completed: 2, errors: 0, failed: 134, pending: 4 },
      })
    );
    expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject({
      status: "review_required",
      failedEvents: 134,
      pendingEvents: 4,
    });
    expect(JSON.stringify(h.deps.log.mock.calls)).not.toContain("URI");
  });
  it("provider/import failure still closes the existing pool", async () => {
    const h = harness();
    h.runtime.run.mockRejectedValue(new Error("provider secret"));
    expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject({
      status: "failed",
      errorCode: "RECONCILIATION_FAILED",
    });
    expect(h.runtime.close).toHaveBeenCalledOnce();
  });
  it("failed start/storage closes runtime and never starts canonical reconciliation", async () => {
    const h = harness();
    h.runtime.store.start.mockRejectedValue(new Error("WORKER_RECORD_INVALID"));
    expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject({
      status: "failed",
      errorCode: "WORKER_RECORD_INVALID",
    });
    expect(h.runtime.run).not.toHaveBeenCalled();
    expect(h.runtime.close).toHaveBeenCalledOnce();
  });
  it("losing runId CAS never reports success", async () => {
    const h = harness();
    h.runtime.store.finish.mockResolvedValue(false);
    expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject({
      status: "failed",
      errorCode: "WORKER_LEASE_LOST",
    });
  });
  it("unrecognized success and nonzero failed/pending cannot stamp healthy", async () => {
    const h = harness();
    h.runtime.run.mockResolvedValue({
      status: "complete",
      recovered: { completed: 3, pending: 0, errors: 0, failed: 134 },
    });
    expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject({
      status: "failed",
      failedEvents: 134,
    });
  });
  it("logging errors cannot prevent pool cleanup", async () => {
    const h = harness();
    h.deps.log.mockImplementation(() => {
      throw new Error("log");
    });
    expect((await runMembershipPaymentEnforcementWorker(h.deps)).status).toBe(
      "completed"
    );
    expect(h.runtime.close).toHaveBeenCalledOnce();
  });
  it("signal while loading avoids persisted started row and closes acquired runtime", async () => {
    const h = harness();
    h.deps.loadRuntime.mockImplementation(async () => {
      h.deps.signals.emit("SIGTERM");
      return h.runtime;
    });
    expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject({
      status: "stopped",
      errorCode: "WORKER_STOPPED",
    });
    expect(h.runtime.store.start).not.toHaveBeenCalled();
    expect(h.runtime.close).toHaveBeenCalledOnce();
  });
  it("configuration changed during runtime loading cannot record or run", async () => {
    const h = harness();
    h.deps.loadRuntime.mockImplementation(async () => {
      h.deps.env.GOCARDLESS_ACCESS_TOKEN = "changed";
      return h.runtime;
    });
    expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject({
      status: "stopped",
      errorCode: "WORKER_CONFIGURATION_CHANGED",
    });
    expect(h.runtime.store.start).not.toHaveBeenCalled();
    expect(h.runtime.close).toHaveBeenCalledOnce();
  });
  it("failed final persistence returns storage failure and closes both resources", async () => {
    const h = harness();
    h.runtime.store.finish.mockRejectedValue(
      new Error("private storage error")
    );
    expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject({
      status: "failed",
      errorCode: "WORKER_STORAGE_FAILED",
    });
    expect(h.runtime.store.close).toHaveBeenCalledOnce();
    expect(h.runtime.close).toHaveBeenCalledOnce();
  });
  it("store cleanup failure cannot prevent canonical pool close", async () => {
    const h = harness();
    h.runtime.store.close.mockRejectedValue(new Error("cleanup"));
    expect(await runMembershipPaymentEnforcementWorker(h.deps)).toMatchObject({
      status: "failed",
      errorCode: "WORKER_STORAGE_FAILED",
    });
    expect(h.runtime.close).toHaveBeenCalledOnce();
  });
});
function oldRecord(
  status: MembershipPaymentWorkerRecord["status"] = "completed"
): MembershipPaymentWorkerRecord {
  return {
    schemaVersion: 1,
    lastStartedAt: "2026-12-17T09:00:00.000Z",
    lastFinishedAt: status === "running" ? null : "2026-12-17T09:01:00.000Z",
    lastSuccessfulAt: status === "running" ? null : "2026-12-17T09:01:00.000Z",
    status,
    runId: "PREVIOUS",
    processedEvents: 3,
    failedEvents: 0,
    pendingEvents: 0,
    errorCode: null,
  };
}
function storeHarness(previous?: MembershipPaymentWorkerRecord, locked = true) {
  let row: any = previous
    ? {
        datasetId: MEMBERSHIP_PAYMENT_WORKER_KEY,
        mode: "live",
        ownerUserId: 0,
        stateVersion: 2,
        stateBytes: 500,
        state: JSON.stringify(previous),
      }
    : undefined;
  const writes: any[] = [];
  const connection = {
    query: vi.fn(async (query: string) => [
      [
        {
          [query.includes("GET_LOCK") ? "acquired" : "released"]: locked
            ? 1
            : 0,
        },
      ],
      [],
    ]),
    execute: vi.fn(async (query: string, params: any[]) => {
      if (query.startsWith("SELECT")) return [row ? [row] : [], []];
      writes.push({ query, params });
      if (query.startsWith("INSERT"))
        row = {
          datasetId: params[0],
          mode: "live",
          ownerUserId: 0,
          stateVersion: 1,
          stateBytes: 500,
          state: params[1],
        };
      else if (
        row &&
        row.stateVersion === params[2] &&
        (!query.includes("JSON_EXTRACT") ||
          JSON.parse(row.state).runId === params[3])
      ) {
        row.state = params[0];
        row.stateVersion++;
      } else return [{ affectedRows: 0 }, []];
      return [{ affectedRows: 1 }, []];
    }),
    release: vi.fn(),
    destroy: vi.fn(),
  };
  const pool = { getConnection: vi.fn(async () => connection) };
  return {
    store: createMembershipPaymentWorkerStore(pool as any),
    connection,
    writes,
    read: () => row,
    mutate: (value: any) => {
      row = value;
    },
  };
}
describe("worker generic-dataset exact contract", () => {
  it("writes only live owner-0 namespace and preserves successful time on failed run", async () => {
    const h = storeHarness(oldRecord());
    expect(await h.store.start("RUN_A", at)).toBe(true);
    expect(JSON.parse(h.read().state)).toMatchObject({
      status: "running",
      runId: "RUN_A",
      lastSuccessfulAt: "2026-12-17T09:01:00.000Z",
      lastFinishedAt: null,
    });
    expect(
      await h.store.finish(
        "RUN_A",
        {
          status: "failed",
          processedEvents: 2,
          failedEvents: 134,
          pendingEvents: 0,
          errorCode: "RECONCILIATION_FAILED",
        },
        at
      )
    ).toBe(true);
    expect(JSON.parse(h.read().state).lastSuccessfulAt).toBe(
      "2026-12-17T09:01:00.000Z"
    );
    expect(h.writes[1].query).toContain("ownerUserId = 0");
    expect(h.writes[1].query).toContain("'$.runId'");
    await h.store.close();
    await h.store.close();
    expect(h.connection.release).toHaveBeenCalledOnce();
  });
  it("new row is written only after acquired session lock", async () => {
    const h = storeHarness(undefined, false);
    expect(await h.store.start("RUN_A", at)).toBe(false);
    expect(h.writes).toHaveLength(0);
    await h.store.close();
  });
  it("uncertain session-lock acquisition destroys rather than reuses connection", async () => {
    const h = storeHarness();
    h.connection.query.mockRejectedValueOnce(
      new Error("connection lost during GET_LOCK")
    );
    await expect(h.store.start("RUN_A", at)).rejects.toThrow("connection lost");
    await h.store.close();
    expect(h.connection.destroy).toHaveBeenCalledOnce();
    expect(h.connection.release).not.toHaveBeenCalled();
    expect(h.writes).toHaveLength(0);
  });
  it("recent orphan running record is not overwritten and does not refresh heartbeat", async () => {
    const h = storeHarness({
      ...oldRecord("running"),
      lastStartedAt: "2026-12-17T09:59:00.000Z",
    });
    const before = h.read().state;
    expect(await h.store.start("RUN_A", at)).toBe(false);
    expect(h.read().state).toBe(before);
    expect(h.writes).toHaveLength(0);
    await h.store.close();
  });
  it("stale abandoned run can be replaced only after acquiring session lock", async () => {
    const h = storeHarness(oldRecord("running"));
    expect(await h.store.start("RUN_A", at)).toBe(true);
    expect(JSON.parse(h.read().state).status).toBe("running");
    await h.store.close();
  });
  it("cannot update another runId even if local version matches", async () => {
    const h = storeHarness();
    await h.store.start("RUN_A", at);
    const row = h.read();
    h.mutate({
      ...row,
      state: JSON.stringify({ ...JSON.parse(row.state), runId: "RUN_B" }),
    });
    expect(
      await h.store.finish(
        "RUN_A",
        {
          status: "completed",
          processedEvents: 3,
          failedEvents: 0,
          pendingEvents: 0,
          errorCode: null,
        },
        at
      )
    ).toBe(false);
    expect(JSON.parse(h.read().state).runId).toBe("RUN_B");
    await h.store.close();
  });
  it.each(["mode", "ownerUserId", "datasetId", "state", "stateVersion"])(
    "refuses malformed/misbound %s without overwrite",
    async key => {
      const h = storeHarness(oldRecord());
      h.mutate({ ...h.read(), [key]: key === "state" ? "{}" : "bad" });
      await expect(h.store.start("RUN_A", at)).rejects.toThrow(
        "WORKER_RECORD_INVALID"
      );
      expect(h.writes).toHaveLength(0);
      await h.store.close();
    }
  );
  it("completed durable record requires exact zero-backlog truth", async () => {
    const h = storeHarness();
    await h.store.start("RUN_A", at);
    await expect(
      h.store.finish(
        "RUN_A",
        {
          status: "completed",
          processedEvents: 1,
          failedEvents: 134,
          pendingEvents: 0,
          errorCode: null,
        },
        at
      )
    ).rejects.toThrow("WORKER_RECORD_INVALID");
    await h.store.close();
  });
  it("strict reader rejects absent/malformed timestamps, extra keys, unknown errors and false completion", () => {
    const good = oldRecord();
    expect(parseMembershipPaymentWorkerRecord(good)).toEqual(good);
    for (const value of [
      null,
      {},
      { ...good, lastStartedAt: null },
      { ...good, status: "healthy" },
      { ...good, failedEvents: 134 },
      { ...good, errorCode: "PROVIDER_SECRET" },
      { ...good, extra: true },
      { ...good, lastSuccessfulAt: null },
    ])
      expect(parseMembershipPaymentWorkerRecord(value)).toBeNull();
  });
});
