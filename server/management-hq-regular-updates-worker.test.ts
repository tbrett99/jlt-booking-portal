import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  createPool: vi.fn(),
  execute: vi.fn(),
  end: vi.fn(),
  initial: vi.fn(),
  regular: vi.fn(),
  stop: vi.fn(),
  initialOptions: null as any,
  regularOptions: null as any,
}));
vi.mock("mysql2/promise", () => ({ createPool: m.createPool }));
vi.mock("dotenv/config", () => ({}));
vi.mock("./management-hq-background", async () => {
  const actual = await vi.importActual<any>("./management-hq-background");
  return {
    ...actual,
    createHqBackgroundCoordinator(options: any) {
      m.initialOptions = options;
      return { run: m.initial };
    },
  };
});
vi.mock("./management-hq-regular-updates", async () => {
  const actual = await vi.importActual<any>("./management-hq-regular-updates");
  return {
    ...actual,
    createHqRegularUpdatesController(options: any) {
      m.regularOptions = options;
      return { run: m.regular, stop: m.stop };
    },
  };
});
let oldExit: string | number | undefined;
let terms: Function[], interrupts: Function[];
let info: ReturnType<typeof vi.spyOn>, errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  oldExit = process.exitCode;
  process.exitCode = undefined;
  terms = process.listeners("SIGTERM");
  interrupts = process.listeners("SIGINT");
  vi.stubEnv(
    "DATABASE_URL",
    "mysql://synthetic-unused@invalid.invalid/offline"
  );
  vi.stubEnv("HQ_INITIAL_BACKGROUND_ENABLED", "false");
  vi.stubEnv("HQ_REGULAR_BACKGROUND_SYNC_ENABLED", "true");
  m.createPool.mockReturnValue({ execute: m.execute, end: m.end });
  m.end.mockResolvedValue(undefined);
  m.execute.mockResolvedValue([
    [{ id: 47, role: "super_admin", isActive: 1, portalStatus: "active" }],
  ]);
  m.initial.mockResolvedValue({ status: "idle", batches: 0 });
  m.regular.mockResolvedValue({ status: "noop" });
  m.initialOptions = null;
  m.regularOptions = null;
  info = vi.spyOn(console, "log").mockImplementation(() => {});
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  for (const fn of process.listeners("SIGTERM"))
    if (!terms.includes(fn)) process.removeListener("SIGTERM", fn);
  for (const fn of process.listeners("SIGINT"))
    if (!interrupts.includes(fn)) process.removeListener("SIGINT", fn);
  process.exitCode = oldExit;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const load = async () => {
  await import("../scripts/management-hq-background-worker");
};
const done = () => vi.waitFor(() => expect(m.end).toHaveBeenCalledTimes(1));
describe("finite regular-update worker lifecycle", () => {
  it("runs regular-only once with one private bounded pool and closes it", async () => {
    await load();
    await done();
    expect(m.regular).toHaveBeenCalledTimes(1);
    expect(m.initial).not.toHaveBeenCalled();
    expect(m.stop).toHaveBeenCalledTimes(1);
    expect(m.createPool).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionLimit: 3,
        queueLimit: 10,
        connectTimeout: 10000,
      })
    );
    expect(info).toHaveBeenCalledWith("[HQ regular updates] noop.");
    expect(process.listeners("SIGTERM")).toEqual(terms);
    expect(process.listeners("SIGINT")).toEqual(interrupts);
  });
  it.each([
    "applied",
    "progress",
    "notdue",
    "busy",
    "disabled",
    "noop",
    "initial_import_active",
  ])("safe native outcome %s is logged once without retries", async status => {
    m.regular.mockResolvedValue({ status });
    await load();
    await done();
    expect(m.regular).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(`[HQ regular updates] ${status}.`);
    expect(process.exitCode).toBeUndefined();
  });
  it.each(["needs_attention", "full_backfill_required"])(
    "attention %s sets safe nonzero exit and stops controller",
    async status => {
      m.regular.mockResolvedValue({ status });
      await load();
      await done();
      expect(process.exitCode).toBe(1);
      expect(m.stop).toHaveBeenCalled();
    }
  );
  it("initial coordinator settles before regular controller is invoked", async () => {
    vi.stubEnv("HQ_INITIAL_BACKGROUND_ENABLED", "true");
    let initialDone = false;
    m.initial.mockImplementation(async () => {
      initialDone = true;
      return { status: "queued", batches: 2 };
    });
    m.regular.mockImplementation(async () => {
      expect(initialDone).toBe(true);
      return { status: "initial_import_active" };
    });
    await load();
    await done();
    expect(m.initial).toHaveBeenCalledTimes(1);
    expect(m.regular).toHaveBeenCalledTimes(1);
    expect(m.initialOptions.pool).toBe(m.regularOptions.pool);
  });
  it.each(["SIGTERM", "SIGINT"] as const)(
    "%s stops active regular controller and latches shared authority",
    async signal => {
      m.regular.mockImplementation(async () => {
        const original = signal === "SIGTERM" ? terms : interrupts;
        const handler = process
          .listeners(signal)
          .find(fn => !original.includes(fn));
        expect(handler).toBeDefined();
        handler!(signal);
        expect(m.stop).toHaveBeenCalledTimes(1);
        await expect(m.regularOptions.authorize(47)).rejects.toThrow(
          "AUTH_DENIED"
        );
        expect(m.execute).not.toHaveBeenCalled();
        return { status: "progress" };
      });
      await load();
      await done();
      expect(m.stop).toHaveBeenCalledTimes(2);
    }
  );
  it("stop during initial coordinator prevents constructing a regular controller", async () => {
    vi.stubEnv("HQ_INITIAL_BACKGROUND_ENABLED", "true");
    m.initial.mockImplementation(async () => {
      process.listeners("SIGTERM").find(fn => !terms.includes(fn))!("SIGTERM");
      return { status: "failed", batches: 0 };
    });
    await load();
    await done();
    expect(m.regularOptions).toBeNull();
    expect(m.regular).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });
  it("regular controller uses fresh parameterized Super Admin authorization", async () => {
    m.regular.mockImplementation(async () => {
      await m.regularOptions.authorize(47);
      return { status: "applied" };
    });
    await load();
    await done();
    expect(m.execute).toHaveBeenCalledWith(
      "SELECT id,role,isActive,portalStatus FROM users WHERE id = ? LIMIT 2",
      [47]
    );
  });
  it("post-await actor revocation and stop reject fresh authority", async () => {
    m.execute.mockImplementation(async () => {
      process.listeners("SIGINT").find(fn => !interrupts.includes(fn))!(
        "SIGINT"
      );
      return [
        [{ id: 47, role: "super_admin", isActive: 1, portalStatus: "active" }],
      ];
    });
    m.regular.mockImplementation(async () => {
      await m.regularOptions.authorize(47);
      return { status: "applied" };
    });
    await load();
    await done();
    await vi.waitFor(() => expect(process.exitCode).toBe(1));
    expect(errors).toHaveBeenCalledTimes(1);
  });
  it("regular failure is never retried; shutdown removes handlers and hides raw details", async () => {
    m.regular.mockRejectedValue(
      new Error("secret raw SQL mysql://private@database")
    );
    await load();
    await done();
    await vi.waitFor(() => expect(process.exitCode).toBe(1));
    expect(m.regular).toHaveBeenCalledTimes(1);
    expect(m.stop).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(
      /secret|raw SQL|mysql:/
    );
  });
  it.each([
    "LEASE_LOST",
    "TIMEOUT",
    "AUTH_DENIED",
    "CONFIG_INVALID",
    "STATE_BYTE_CAP_EXCEEDED",
  ])(
    "records the fixed %s code for a settled regular failure without retries",
    async errorCode => {
      m.regular.mockResolvedValue({ status: "needs_attention", errorCode });
      await load();
      await done();
      expect(info).toHaveBeenCalledWith(
        `[HQ regular updates] needs_attention; code: ${errorCode}.`
      );
      expect(m.regular).toHaveBeenCalledTimes(1);
      expect(process.exitCode).toBe(1);
    }
  );
  it("logs a safe transient code even when the bounded check returns progress", async () => {
    m.regular.mockResolvedValue({ status: "progress", errorCode: "TIMEOUT" });
    await load();
    await done();
    expect(info).toHaveBeenCalledWith(
      "[HQ regular updates] progress; code: TIMEOUT."
    );
    expect(process.exitCode).toBeUndefined();
  });
  it.each(["secret mysql://private@database", { message: "PRIVATE SQL" }])(
    "never logs an arbitrary returned diagnostic value %j",
    async errorCode => {
      m.regular.mockResolvedValue({ status: "needs_attention", errorCode });
      await load();
      await done();
      expect(info).toHaveBeenCalledWith(
        "[HQ regular updates] needs_attention; code: STORE_UNAVAILABLE."
      );
      expect(JSON.stringify([info.mock.calls, errors.mock.calls])).not.toMatch(
        /secret|private|PRIVATE SQL|mysql:/
      );
    }
  );
  it("retains an allowlisted top-level failure code with a worker-neutral label", async () => {
    const { HqLiveError } = await import("./management-hq-live-store");
    m.regular.mockRejectedValue(new HqLiveError("LEASE_LOST"));
    await load();
    await done();
    await vi.waitFor(() => expect(process.exitCode).toBe(1));
    expect(errors).toHaveBeenCalledWith(
      "[HQ background worker] stopped; code: LEASE_LOST; check protected Management HQ status."
    );
  });
  it("never reads a hostile raw error code getter at the top-level diagnostic boundary", async () => {
    const raw = new Error("PRIVATE PROVIDER ERROR");
    const getter = vi.fn(() => {
      throw new Error("PRIVATE GETTER");
    });
    Object.defineProperty(raw, "code", { get: getter });
    m.regular.mockRejectedValue(raw);
    await load();
    await done();
    await vi.waitFor(() => expect(process.exitCode).toBe(1));
    expect(getter).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledWith(
      "[HQ background worker] stopped; code: STORE_UNAVAILABLE; check protected Management HQ status."
    );
    expect(JSON.stringify(errors.mock.calls)).not.toContain("PRIVATE");
  });
  it.each([undefined, "false"])(
    "default-off %s preserves legacy smoke message with no pool",
    async flag => {
      vi.stubEnv("HQ_REGULAR_BACKGROUND_SYNC_ENABLED", flag);
      vi.stubEnv("DATABASE_URL", undefined);
      await load();
      expect(m.createPool).not.toHaveBeenCalled();
      expect(m.regular).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledWith(
        "[HQ initial background] disabled; no import started."
      );
    }
  );
  it("malformed regular flag fails before pool construction", async () => {
    vi.stubEnv("HQ_REGULAR_BACKGROUND_SYNC_ENABLED", "TRUE");
    await load();
    await vi.waitFor(() => expect(process.exitCode).toBe(1));
    expect(m.createPool).not.toHaveBeenCalled();
  });
  it("missing database configuration fails before creating pool", async () => {
    vi.stubEnv("DATABASE_URL", undefined);
    await load();
    await vi.waitFor(() => expect(process.exitCode).toBe(1));
    expect(m.createPool).not.toHaveBeenCalled();
  });
});
