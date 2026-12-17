import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
const m = vi.hoisted(() => ({
  rawPool: vi.fn(),
  end: vi.fn(),
  reconcile: vi.fn(),
  worker: vi.fn(),
}));
vi.mock("./db", () => ({ getRawDbPool: m.rawPool }));
vi.mock("./membership-payment-sync", () => ({
  reconcileMembershipPayments: m.reconcile,
}));
vi.mock("./membership-payment-enforcement-worker", async importOriginal => ({
  ...(await importOriginal<any>()),
  runMembershipPaymentEnforcementWorker: m.worker,
}));
import {
  loadMembershipPaymentEnforcementWorkerRuntime,
  main,
} from "../scripts/membership-payment-enforcement-worker";
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("DATABASE_URL", "mysql://root@127.0.0.1/fixture");
  m.rawPool.mockResolvedValue({ end: m.end });
  m.end.mockResolvedValue(undefined);
  m.reconcile.mockResolvedValue({ status: "complete" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.exitCode = 0;
});
describe("standalone lazy worker entrypoint", () => {
  it("does not acquire/import runtime when stopped before loading", async () => {
    await expect(
      loadMembershipPaymentEnforcementWorkerRuntime(() => false)
    ).rejects.toThrow("WORKER_STOPPED");
    expect(m.rawPool).not.toHaveBeenCalled();
    expect(m.reconcile).not.toHaveBeenCalled();
  });
  it("invalid DB syntax fails without calling legacy DB logger/runtime", async () => {
    vi.stubEnv("DATABASE_URL", "secret-not-a-url");
    await expect(
      loadMembershipPaymentEnforcementWorkerRuntime(() => true)
    ).rejects.toThrow();
    expect(m.rawPool).not.toHaveBeenCalled();
  });
  it("loads existing pool but not reconciler until run and closes idempotently", async () => {
    const runtime = await loadMembershipPaymentEnforcementWorkerRuntime(
      () => true
    );
    expect(m.rawPool).toHaveBeenCalledOnce();
    expect(m.reconcile).not.toHaveBeenCalled();
    const allowed = () => true;
    await runtime.run(allowed);
    expect(m.reconcile).toHaveBeenCalledWith({ canRun: allowed });
    await runtime.close();
    await runtime.close();
    expect(m.end).toHaveBeenCalledOnce();
  });
  it("a late stop avoids canonical work and still closes pool", async () => {
    const runtime = await loadMembershipPaymentEnforcementWorkerRuntime(
      () => true
    );
    expect(await runtime.run(() => false)).toEqual({
      skipped: "worker_stopped",
    });
    await runtime.close();
    expect(m.reconcile).not.toHaveBeenCalled();
    expect(m.end).toHaveBeenCalledOnce();
  });
  it("canonical failure can be cleaned up without retry", async () => {
    m.reconcile.mockRejectedValue(new Error("secret provider error"));
    const runtime = await loadMembershipPaymentEnforcementWorkerRuntime(
      () => true
    );
    await expect(runtime.run(() => true)).rejects.toThrow();
    await runtime.close();
    expect(m.reconcile).toHaveBeenCalledOnce();
    expect(m.end).toHaveBeenCalledOnce();
  });
  it("main suppresses all legacy runtime output and restores console after sanitized DTO", async () => {
    const logs = vi.spyOn(console, "log").mockImplementation(() => {}),
      errors = vi.spyOn(console, "error").mockImplementation(() => {});
    m.worker.mockImplementation(async deps => {
      console.error("PRIVATE_PROVIDER_SECRET");
      console.log("PRIVATE_EMAIL");
      const result = {
        status: "failed",
        processedEvents: 0,
        failedEvents: 134,
        pendingEvents: 2,
        errorCode: "RECONCILIATION_FAILED",
        exitCode: 1,
      };
      deps.log(result);
      return result;
    });
    await main();
    expect(process.exitCode).toBe(1);
    expect(errors).not.toHaveBeenCalled();
    expect(logs).toHaveBeenCalledOnce();
    expect(logs.mock.calls[0][0]).toBe(
      "[membership payment enforcement worker] status=failed processed=0 failed=134 pending=2 error=RECONCILIATION_FAILED"
    );
    expect(console.log).toBe(logs);
  });
  it("main restores console on unexpected runner throw", async () => {
    const original = console.warn;
    m.worker.mockRejectedValue(new Error("runner"));
    await expect(main()).rejects.toThrow("runner");
    expect(console.warn).toBe(original);
  });
  it("script contains no website bootstrap, hidden timer or activation/mutation call", () => {
    const source = readFileSync(
      "scripts/membership-payment-enforcement-worker.ts",
      "utf8"
    );
    expect(source).not.toMatch(
      /import\(["'][^"']*_core\/index|setInterval\(|setTimeout\(|updateMembershipPaymentControls|catchup|retryPayment|refundPayment|chargePayment/
    );
    expect(source).toMatch(
      /await\s+import\(\s*["']\.\.\/server\/membership-payment-sync["']\s*\)/
    );
  });
});
