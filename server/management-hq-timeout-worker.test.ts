import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  createPool: vi.fn(),
  end: vi.fn(),
  run: vi.fn(),
  stop: vi.fn(),
  createRegular: vi.fn(),
  options: null as any,
}));
vi.mock("dotenv/config", () => ({}));
vi.mock("mysql2/promise", () => ({ createPool: m.createPool }));
vi.mock("./management-hq-background", () => ({
  hqBackgroundEnabled: () => false,
  createHqBackgroundCoordinator: vi.fn(() => {
    throw new Error("initial import forbidden");
  }),
}));
vi.mock("./management-hq-regular-updates", () => ({
  hqRegularUpdatesEnabled: () => true,
  createHqRegularUpdatesController: (options: any) => {
    m.options = options;
    m.createRegular(options);
    return { run: m.run, stop: m.stop };
  },
}));

let log: ReturnType<typeof vi.spyOn>, error: ReturnType<typeof vi.spyOn>;
let oldExit: number | string | undefined;
let oldTerm: NodeJS.SignalsListener[], oldInt: NodeJS.SignalsListener[];
const row = () => ({
  version: 1,
  origin: "provider_request",
  endpoint: "changes",
  requestPhase: "headers",
  elapsedMs: 12000,
  requestElapsedMs: 10000,
  sourceMethodsStarted: 3,
  pagesBefore: 683,
  pagesAfter: 683,
});
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  oldExit = process.exitCode;
  process.exitCode = undefined;
  oldTerm = process.listeners("SIGTERM") as NodeJS.SignalsListener[];
  oldInt = process.listeners("SIGINT") as NodeJS.SignalsListener[];
  vi.stubEnv(
    "DATABASE_URL",
    "mysql://offline-unused@invalid.invalid/synthetic"
  );
  m.createPool.mockReturnValue({ end: m.end });
  m.end.mockResolvedValue(undefined);
  m.run.mockImplementation(async () => {
    m.options.onTimeoutDiagnostic(row());
    return { status: "progress", errorCode: "TIMEOUT" };
  });
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  for (const f of process.listeners("SIGTERM"))
    if (!oldTerm.includes(f as NodeJS.SignalsListener))
      process.removeListener("SIGTERM", f);
  for (const f of process.listeners("SIGINT"))
    if (!oldInt.includes(f as NodeJS.SignalsListener))
      process.removeListener("SIGINT", f);
  process.exitCode = oldExit;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const load = async () => {
  await import("../scripts/management-hq-background-worker");
  await vi.waitFor(() => expect(m.end).toHaveBeenCalledTimes(1));
};

describe("finite Railway worker timeout log wiring", () => {
  it("logs provenance once and retains the old progress/TIMEOUT summary and exit behaviour", async () => {
    await load();
    expect(m.createRegular).toHaveBeenCalledTimes(1);
    expect(m.run).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      "[HQ timeout diagnostic] v1; origin: provider_request; endpoint: changes; phase: headers; elapsed_ms: 12000; request_ms: 10000; methods_started: 3; pages_before: 683; pages_after: 683."
    );
    expect(log).toHaveBeenCalledWith(
      "[HQ regular updates] progress; code: TIMEOUT."
    );
    expect(log).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
    expect(m.stop).toHaveBeenCalledTimes(1);
    expect(process.listeners("SIGTERM")).toEqual(oldTerm);
    expect(process.listeners("SIGINT")).toEqual(oldInt);
  });
  it("rejects unsafe diagnostic content while still reporting the native outcome", async () => {
    const getter = vi.fn(() => {
      throw new Error("private-key");
    });
    m.run.mockImplementation(async () => {
      const bad = row();
      Object.defineProperty(bad, "endpoint", { get: getter });
      m.options.onTimeoutDiagnostic(bad);
      return { status: "progress", errorCode: "TIMEOUT" };
    });
    await load();
    expect(getter).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      "[HQ regular updates] progress; code: TIMEOUT."
    );
    expect(error).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });
  it("does not invent a timeout when an ordinary progress result is returned", async () => {
    m.run.mockResolvedValue({ status: "progress" });
    await load();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("[HQ regular updates] progress.");
  });
  it("retains the original nonzero exit for attention without logging arbitrary error fields", async () => {
    m.run.mockResolvedValue({
      status: "needs_attention",
      errorCode: "STORE_UNAVAILABLE",
      message: "private-key mysql://secret",
    });
    await load();
    expect(process.exitCode).toBe(1);
    expect(log).toHaveBeenCalledWith(
      "[HQ regular updates] needs_attention; code: STORE_UNAVAILABLE."
    );
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private-key|mysql:/);
  });
});
