import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PAYMENT_FOLLOWUP_DIGEST_WORKER_LAUNCH_BUDGET_MS,
  runPaymentFollowupDigestWorker,
  type PaymentFollowupDigestWorkerDependencies,
} from "./payment-followup-digest-worker";

const entry = vi.hoisted(() => ({
  dbImported: vi.fn(),
  digestImported: vi.fn(),
  pool: vi.fn(),
  end: vi.fn(),
  build: vi.fn(),
  run: vi.fn(),
}));

const enabledEnv = () => ({
  PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED: "true",
  DATABASE_URL: "mysql://PRIVATE_DATABASE_BINDING.invalid/db",
  RESEND_API_KEY: "PRIVATE_EMAIL_BINDING",
});
function fixture() {
  const env = enabledEnv();
  const signals = new EventEmitter();
  const runtime = {
    run: vi.fn(
      async (_allowed: () => boolean) =>
        ({
          ok: true,
          accepted: 2,
          skipped: 1,
        }) as {
          ok: boolean;
          accepted?: number;
          skipped?: number | string;
          error?: string | null;
        }
    ),
    close: vi.fn(async () => {}),
  };
  const loadRuntime = vi.fn(async (_allowed: () => boolean) => runtime);
  const log = vi.fn();
  let now = 0;
  const deps: PaymentFollowupDigestWorkerDependencies = {
    env,
    signals,
    loadRuntime,
    log,
    monotonic: () => now,
  };
  const run = () => runPaymentFollowupDigestWorker(deps);
  const clean = () => {
    expect(signals.listenerCount("SIGTERM")).toBe(0);
    expect(signals.listenerCount("SIGINT")).toBe(0);
  };
  return {
    env,
    signals,
    runtime,
    loadRuntime,
    log,
    deps,
    run,
    clean,
    setNow: (n: number) => {
      now = n;
    },
  };
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("finite payment follow-up digest worker", () => {
  it.each([
    undefined,
    "",
    "false",
    "TRUE",
    "True",
    "1",
    " true",
    "true ",
    "yes",
  ])(
    "is default-off for the non-exact flag %j before poison runtime, credentials, signals or clock",
    async flag => {
      const f = fixture();
      const env = { PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED: flag };
      Object.defineProperties(env, {
        DATABASE_URL: {
          get() {
            throw new Error("credential read forbidden");
          },
        },
        RESEND_API_KEY: {
          get() {
            throw new Error("credential read forbidden");
          },
        },
      });
      f.deps.env = env;
      Object.defineProperties(f.deps, {
        loadRuntime: {
          get() {
            throw new Error("runtime import forbidden");
          },
        },
        signals: {
          get() {
            throw new Error("signal access forbidden");
          },
        },
        monotonic: {
          get() {
            throw new Error("clock access forbidden");
          },
        },
      });
      expect(await f.run()).toEqual({
        status: "disabled",
        exitCode: 0,
        accepted: 0,
        skipped: 0,
      });
      f.clean();
    }
  );
  it.each(["DATABASE_URL", "RESEND_API_KEY"] as const)(
    "rejects missing/blank %s without importing runtime or leaking configuration",
    async key => {
      for (const value of [undefined, "", " \n\t "]) {
        const f = fixture();
        f.deps.env = { ...f.env, [key]: value };
        expect(await f.run()).toEqual({
          status: "misconfigured",
          exitCode: 1,
          accepted: 0,
          skipped: 0,
        });
        expect(f.loadRuntime).not.toHaveBeenCalled();
        expect(JSON.stringify(f.log.mock.calls)).not.toContain("PRIVATE");
        f.clean();
      }
    }
  );
  it("fails closed on a throwing flag getter without logging the exception", async () => {
    const f = fixture();
    Object.defineProperty(f.env, "PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED", {
      get() {
        throw new Error("PRIVATE");
      },
    });
    expect((await f.run()).status).toBe("misconfigured");
    expect(f.loadRuntime).not.toHaveBeenCalled();
    expect(JSON.stringify(f.log.mock.calls)).not.toContain("PRIVATE");
    f.clean();
  });
  it("fails closed on a throwing readiness getter", async () => {
    const f = fixture();
    Object.defineProperty(f.env, "DATABASE_URL", {
      get() {
        throw new Error("PRIVATE");
      },
    });
    expect((await f.run()).exitCode).toBe(1);
    expect(f.loadRuntime).not.toHaveBeenCalled();
    f.clean();
  });
  it("runs once with the same permission callback, awaits close and revokes retained authority", async () => {
    const f = fixture();
    let allowed!: () => boolean;
    f.loadRuntime.mockImplementation(async guard => {
      allowed = guard;
      expect(guard()).toBe(true);
      return f.runtime;
    });
    const closing = deferred();
    f.runtime.close.mockImplementation(async () => {
      expect(allowed()).toBe(false);
      await closing.promise;
    });
    let done = false;
    const running = f.run().then(result => {
      done = true;
      return result;
    });
    await vi.waitFor(() => expect(f.runtime.close).toHaveBeenCalledOnce());
    expect(done).toBe(false);
    expect(f.signals.listenerCount("SIGTERM")).toBe(1);
    closing.resolve();
    expect(await running).toEqual({
      status: "completed",
      exitCode: 0,
      accepted: 2,
      skipped: 1,
    });
    expect(f.runtime.run).toHaveBeenCalledOnce();
    expect(f.runtime.run).toHaveBeenCalledWith(allowed);
    expect(f.loadRuntime).toHaveBeenCalledOnce();
    expect(allowed()).toBe(false);
    expect(f.log).toHaveBeenCalledOnce();
    f.clean();
  });
  it.each([
    ["paused_or_unrecognised_schedule", "paused"],
    ["outside_london_weekday_window", "outside_window"],
    ["PRIVATE unrecognised status", "completed"],
  ])(
    "maps service result %s to a fixed safe label",
    async (skipped, status) => {
      const f = fixture();
      f.runtime.run.mockResolvedValue({ ok: true, skipped });
      expect(await f.run()).toEqual({
        status,
        exitCode: 0,
        accepted: 0,
        skipped: 0,
      });
      expect(JSON.stringify(f.log.mock.calls)).not.toContain("PRIVATE");
      expect(f.runtime.close).toHaveBeenCalledOnce();
      f.clean();
    }
  );
  it("preserves dedupe counts without retrying or introducing sends", async () => {
    const f = fixture();
    f.runtime.run.mockResolvedValue({ ok: true, accepted: 0, skipped: 3 });
    expect(await f.run()).toEqual({
      status: "completed",
      exitCode: 0,
      accepted: 0,
      skipped: 3,
    });
    expect(f.runtime.run).toHaveBeenCalledOnce();
    expect(f.runtime.close).toHaveBeenCalledOnce();
    f.clean();
  });
  it("never logs service errors or arbitrary provider payloads", async () => {
    const f = fixture();
    f.runtime.run.mockResolvedValue({
      ok: false,
      accepted: 1,
      skipped: 2,
      error: "PRIVATE provider payload",
    });
    expect(await f.run()).toEqual({
      status: "failed",
      exitCode: 1,
      accepted: 1,
      skipped: 2,
    });
    expect(JSON.stringify(f.log.mock.calls)).not.toContain("PRIVATE");
    expect(f.runtime.close).toHaveBeenCalledOnce();
    f.clean();
  });
  it.each([-1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "does not log an invalid count %s",
    async number => {
      const f = fixture();
      f.runtime.run.mockResolvedValue({
        ok: true,
        accepted: number,
        skipped: number,
      });
      expect(await f.run()).toEqual({
        status: "completed",
        exitCode: 0,
        accepted: 0,
        skipped: 0,
      });
      f.clean();
    }
  );
  it("load failure reports no exception and unregisters all signals", async () => {
    const f = fixture();
    f.loadRuntime.mockRejectedValue(
      new Error("PRIVATE DATABASE_URL mysql://secret")
    );
    expect((await f.run()).status).toBe("failed");
    expect(f.loadRuntime).toHaveBeenCalledOnce();
    expect(f.runtime.close).not.toHaveBeenCalled();
    expect(JSON.stringify(f.log.mock.calls)).not.toContain("PRIVATE");
    f.clean();
  });
  it("run failure still awaits close with no retry or raw error output", async () => {
    const f = fixture();
    f.runtime.run.mockRejectedValue(new Error("PRIVATE email"));
    expect((await f.run()).status).toBe("failed");
    expect(f.runtime.run).toHaveBeenCalledOnce();
    expect(f.runtime.close).toHaveBeenCalledOnce();
    expect(JSON.stringify(f.log.mock.calls)).not.toContain("PRIVATE");
    f.clean();
  });
  it.each([false, true])(
    "close failure is nonzero and does not retry, including after run failure=%s",
    async runFailed => {
      const f = fixture();
      if (runFailed) f.runtime.run.mockRejectedValue(new Error("PRIVATE run"));
      f.runtime.close.mockRejectedValue(new Error("PRIVATE close"));
      expect((await f.run()).exitCode).toBe(1);
      expect(f.runtime.close).toHaveBeenCalledOnce();
      expect(JSON.stringify(f.log.mock.calls)).not.toContain("PRIVATE");
      f.clean();
    }
  );
  it.each(["SIGTERM", "SIGINT"] as const)(
    "latches %s received during load and closes without a run",
    async signal => {
      const f = fixture();
      f.loadRuntime.mockImplementation(async guard => {
        f.signals.emit(signal);
        expect(guard()).toBe(false);
        return f.runtime;
      });
      expect((await f.run()).status).toBe("stopped");
      expect(f.runtime.run).not.toHaveBeenCalled();
      expect(f.runtime.close).toHaveBeenCalledOnce();
      f.clean();
    }
  );
  it.each(["SIGTERM", "SIGINT"] as const)(
    "does not cancel in-flight work when %s arrives or start an extra attempt",
    async signal => {
      const f = fixture();
      const inFlight = deferred();
      const entered = deferred();
      let allowed!: () => boolean;
      f.runtime.run.mockImplementation(async guard => {
        allowed = guard;
        entered.resolve();
        await inFlight.promise;
        expect(guard()).toBe(false);
        return { ok: true, accepted: 1 };
      });
      const running = f.run();
      await entered.promise;
      f.signals.emit(signal);
      expect(allowed()).toBe(false);
      expect(f.runtime.close).not.toHaveBeenCalled();
      inFlight.resolve();
      expect(await running).toEqual({
        status: "stopped",
        exitCode: 0,
        accepted: 1,
        skipped: 0,
      });
      expect(f.runtime.run).toHaveBeenCalledOnce();
      expect(f.runtime.close).toHaveBeenCalledOnce();
      f.clean();
    }
  );
  it("stops before loading when the monotonic launch budget has expired", async () => {
    const f = fixture();
    let reads = 0;
    f.deps.monotonic = () =>
      reads++ === 0 ? 0 : PAYMENT_FOLLOWUP_DIGEST_WORKER_LAUNCH_BUDGET_MS;
    expect((await f.run()).status).toBe("stopped");
    expect(f.loadRuntime).not.toHaveBeenCalled();
    f.clean();
  });
  it("stops between loading and running on the exact budget boundary", async () => {
    const f = fixture();
    f.loadRuntime.mockImplementation(async () => {
      f.setNow(120_000);
      return f.runtime;
    });
    expect((await f.run()).status).toBe("stopped");
    expect(f.runtime.run).not.toHaveBeenCalled();
    expect(f.runtime.close).toHaveBeenCalledOnce();
    f.clean();
  });
  it("budget expiry permanently stops later launches without aborting in-flight work", async () => {
    const f = fixture();
    f.runtime.run.mockImplementation(async guard => {
      f.setNow(119_999);
      expect(guard()).toBe(true);
      f.setNow(120_000);
      expect(guard()).toBe(false);
      f.setNow(1);
      expect(guard()).toBe(false);
      return { ok: true, accepted: 1 };
    });
    expect((await f.run()).status).toBe("stopped");
    expect(f.runtime.run).toHaveBeenCalledOnce();
    f.clean();
  });
  it.each([
    "PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED",
    "DATABASE_URL",
    "RESEND_API_KEY",
  ] as const)(
    "latches exact %s rotation even if the original value is restored",
    async key => {
      const f = fixture();
      f.runtime.run.mockImplementation(async guard => {
        const old = f.env[key];
        f.env[key] = `${old} `;
        expect(guard()).toBe(false);
        f.env[key] = old;
        expect(guard()).toBe(false);
        return { ok: true, accepted: 0 };
      });
      expect((await f.run()).status).toBe("stopped");
      expect(f.runtime.run).toHaveBeenCalledOnce();
      expect(f.runtime.close).toHaveBeenCalledOnce();
      f.clean();
    }
  );
  it("checks configuration before load, not just initial readiness", async () => {
    const f = fixture();
    f.deps.monotonic = () => {
      f.env.DATABASE_URL += "/rotated";
      return 0;
    };
    expect((await f.run()).status).toBe("stopped");
    expect(f.loadRuntime).not.toHaveBeenCalled();
    f.clean();
  });
  it("checks configuration after load and closes without an extra attempt", async () => {
    const f = fixture();
    f.loadRuntime.mockImplementation(async () => {
      f.env.RESEND_API_KEY += "rotated";
      return f.runtime;
    });
    expect((await f.run()).status).toBe("stopped");
    expect(f.runtime.run).not.toHaveBeenCalled();
    expect(f.runtime.close).toHaveBeenCalledOnce();
    f.clean();
  });
  it.each(["throw", "nan", "backwards"])(
    "fails closed if the guard clock becomes %s",
    async condition => {
      const f = fixture();
      f.runtime.run.mockImplementation(async guard => {
        f.deps.monotonic = () => 0; // the originally captured dependency is retained
        f.setNow(condition === "nan" ? NaN : -1);
        if (condition === "throw")
          Object.defineProperty(f.env, "DATABASE_URL", {
            get() {
              throw new Error("PRIVATE");
            },
          });
        expect(guard()).toBe(false);
        f.setNow(0);
        expect(guard()).toBe(false);
        return { ok: true };
      });
      expect((await f.run()).status).toBe("stopped");
      expect(JSON.stringify(f.log.mock.calls)).not.toContain("PRIVATE");
      f.clean();
    }
  );
  it.each([NaN, Infinity, -Infinity])(
    "never imports runtime for an unusable initial clock %s",
    async value => {
      const f = fixture();
      f.deps.monotonic = () => value;
      expect((await f.run()).status).toBe("stopped");
      expect(f.loadRuntime).not.toHaveBeenCalled();
      f.clean();
    }
  );
  it("handles a throwing initial clock without listeners or imports", async () => {
    const f = fixture();
    f.deps.monotonic = () => {
      throw new Error("PRIVATE");
    };
    expect((await f.run()).status).toBe("stopped");
    expect(f.loadRuntime).not.toHaveBeenCalled();
    f.clean();
  });
  it("removes a listener even if signal registration throws after adding it", async () => {
    const f = fixture();
    const on = f.signals.on.bind(f.signals);
    f.signals.on = ((signal: string, listener: () => void) => {
      on(signal, listener);
      if (signal === "SIGINT") throw new Error("PRIVATE");
      return f.signals;
    }) as typeof f.signals.on;
    expect((await f.run()).status).toBe("failed");
    expect(f.loadRuntime).not.toHaveBeenCalled();
    f.clean();
  });
  it("a logging failure does not skip cleanup or throw", async () => {
    const f = fixture();
    f.log.mockImplementation(() => {
      throw new Error("PRIVATE logger");
    });
    expect((await f.run()).status).toBe("completed");
    expect(f.runtime.close).toHaveBeenCalledOnce();
    f.clean();
  });
});

describe("standalone worker runtime adapter (mock imports, no DB/provider calls)", () => {
  beforeEach(() => {
    vi.resetModules();
    for (const mock of Object.values(entry)) mock.mockReset();
    entry.pool.mockResolvedValue({ end: entry.end });
    entry.end.mockResolvedValue(undefined);
    entry.build.mockReturnValue({ run: entry.run });
    entry.run.mockResolvedValue({ ok: true, accepted: 2, skipped: 0 });
    vi.doMock("./db", () => {
      entry.dbImported();
      return { getRawDbPool: entry.pool };
    });
    vi.doMock("./payment-followup-digest", () => {
      entry.digestImported();
      return { createPaymentFollowupDigestRuntime: entry.build };
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  async function load() {
    return import("../scripts/payment-followup-digest-worker");
  }
  it("importing the entry has no DB/digest/auto-main effect", async () => {
    await load();
    expect(entry.dbImported).not.toHaveBeenCalled();
    expect(entry.digestImported).not.toHaveBeenCalled();
    expect(entry.pool).not.toHaveBeenCalled();
  });
  it("refuses to import DB at all when launch permission is false", async () => {
    const { loadPaymentFollowupDigestWorkerRuntime: loader } = await load();
    await expect(loader(() => false)).rejects.toThrow("WORKER_STOPPED");
    expect(entry.dbImported).not.toHaveBeenCalled();
    expect(entry.pool).not.toHaveBeenCalled();
  });
  it("checks again after the DB import before opening a pool", async () => {
    const { loadPaymentFollowupDigestWorkerRuntime: loader } = await load();
    let reads = 0;
    await expect(loader(() => ++reads === 1)).rejects.toThrow("WORKER_STOPPED");
    expect(entry.dbImported).toHaveBeenCalledOnce();
    expect(entry.pool).not.toHaveBeenCalled();
  });
  it("reuses the existing raw pool and defers digest building until run, with fixed private UID", async () => {
    const { loadPaymentFollowupDigestWorkerRuntime: loader } = await load();
    const guard = () => true;
    const runtime = await loader(guard);
    expect(entry.pool).toHaveBeenCalledOnce();
    expect(entry.digestImported).not.toHaveBeenCalled();
    expect(await runtime.run(guard)).toEqual({
      ok: true,
      accepted: 2,
      skipped: 0,
    });
    expect(entry.build).toHaveBeenCalledOnce();
    expect(entry.build).toHaveBeenCalledWith({ canRun: guard });
    expect(entry.run).toHaveBeenCalledOnce();
    expect(entry.run).toHaveBeenCalledWith(
      "railway:membership-payment-followup-digest:v1"
    );
    await runtime.close();
    await runtime.close();
    expect(entry.end).toHaveBeenCalledOnce();
  });
  it("closes without importing digest when stopped immediately before run", async () => {
    const { loadPaymentFollowupDigestWorkerRuntime: loader } = await load();
    const runtime = await loader(() => true);
    expect(await runtime.run(() => false)).toEqual({
      ok: true,
      skipped: "worker_stopped",
    });
    await runtime.close();
    expect(entry.digestImported).not.toHaveBeenCalled();
    expect(entry.end).toHaveBeenCalledOnce();
  });
  it.each(["digest_import", "builder", "service_run", "close"])(
    "core awaits the existing pool closure on %s failure without retry",
    async failure => {
      const { loadPaymentFollowupDigestWorkerRuntime: loader } = await load();
      const secret = new Error("PRIVATE mysql://credentials provider payload");
      if (failure === "digest_import")
        entry.digestImported.mockImplementation(() => {
          throw secret;
        });
      if (failure === "builder")
        entry.build.mockImplementation(() => {
          throw secret;
        });
      if (failure === "service_run") entry.run.mockRejectedValue(secret);
      if (failure === "close") entry.end.mockRejectedValue(secret);
      const f = fixture();
      f.deps.loadRuntime = loader;
      expect((await f.run()).status).toBe("failed");
      expect(entry.end).toHaveBeenCalledOnce();
      expect(entry.pool).toHaveBeenCalledOnce();
      expect(JSON.stringify(f.log.mock.calls)).not.toContain("PRIVATE");
      f.clean();
    }
  );
  it("when stopped by digest import, does not build or run and still closes", async () => {
    const { loadPaymentFollowupDigestWorkerRuntime: loader } = await load();
    const f = fixture();
    f.deps.loadRuntime = loader;
    entry.digestImported.mockImplementation(() => {
      f.signals.emit("SIGTERM");
    });
    expect((await f.run()).status).toBe("stopped");
    expect(entry.build).not.toHaveBeenCalled();
    expect(entry.run).not.toHaveBeenCalled();
    expect(entry.end).toHaveBeenCalledOnce();
    f.clean();
  });
  it("when stopped by builder, never starts a service run and still closes", async () => {
    const { loadPaymentFollowupDigestWorkerRuntime: loader } = await load();
    const f = fixture();
    f.deps.loadRuntime = loader;
    entry.build.mockImplementation(() => {
      f.env.RESEND_API_KEY += "rotated";
      return { run: entry.run };
    });
    expect((await f.run()).status).toBe("stopped");
    expect(entry.run).not.toHaveBeenCalled();
    expect(entry.end).toHaveBeenCalledOnce();
    f.clean();
  });
  it("DB import failure is nonzero without any pool or service attempt", async () => {
    const { loadPaymentFollowupDigestWorkerRuntime: loader } = await load();
    entry.dbImported.mockImplementation(() => {
      throw new Error("PRIVATE");
    });
    const f = fixture();
    f.deps.loadRuntime = loader;
    expect((await f.run()).status).toBe("failed");
    expect(entry.pool).not.toHaveBeenCalled();
    expect(entry.end).not.toHaveBeenCalled();
    expect(entry.build).not.toHaveBeenCalled();
    f.clean();
  });
  it("pool acquisition failure never imports the digest or retries", async () => {
    const { loadPaymentFollowupDigestWorkerRuntime: loader } = await load();
    entry.pool.mockRejectedValue(new Error("PRIVATE"));
    const f = fixture();
    f.deps.loadRuntime = loader;
    expect((await f.run()).status).toBe("failed");
    expect(entry.pool).toHaveBeenCalledOnce();
    expect(entry.end).not.toHaveBeenCalled();
    expect(entry.digestImported).not.toHaveBeenCalled();
    f.clean();
  });
});

describe("standalone compiled graph", () => {
  it("keeps the disabled entry provider-free, excludes bootstraps/schedulers and naturally exits with an empty environment", async () => {
    const root = path.resolve(import.meta.dirname, "..");
    const temp = await mkdtemp(
      path.join(tmpdir(), "payment-followup-worker-build-")
    );
    try {
      const compiled = await build({
        absWorkingDir: root,
        entryPoints: ["scripts/payment-followup-digest-worker.ts"],
        platform: "node",
        packages: "external",
        bundle: true,
        format: "esm",
        splitting: true,
        outdir: temp,
        outExtension: { ".js": ".mjs" },
        chunkNames: "payment-followup-digest-worker-chunks/[name]-[hash]",
        write: false,
        metafile: true,
        logLevel: "silent",
      });
      const inputs = Object.keys(compiled.metafile.inputs);
      expect(inputs).toContain("server/db.ts");
      expect(inputs).toContain("server/payment-followup-digest.ts");
      for (const input of inputs) {
        expect(input).not.toMatch(/(?:^|\/)migrations?(?:\/|\.)/i);
        expect(input).not.toMatch(/server\/_core\/index\./);
        expect(input).not.toMatch(
          /management-hq|notification-scheduler|process-scheduler|systemRouter|server\/_core\/sdk\./
        );
      }
      const outputs = compiled.metafile.outputs;
      const entryKey = Object.keys(outputs).find(
        key =>
          outputs[key].entryPoint ===
          "scripts/payment-followup-digest-worker.ts"
      )!;
      const visited = new Set<string>();
      const externalImports = new Set<string>();
      function walk(key: string) {
        if (visited.has(key)) return;
        visited.add(key);
        for (const imported of outputs[key].imports) {
          if (imported.kind === "dynamic-import") continue;
          if (imported.external) externalImports.add(imported.path);
          else walk(imported.path);
        }
      }
      walk(entryKey);
      expect([...externalImports]).toEqual(["node:url"]);
      for (const key of visited) {
        expect(
          Object.keys(outputs[key].inputs).every(input =>
            [
              "scripts/payment-followup-digest-worker.ts",
              "server/payment-followup-digest-worker.ts",
              "server/payment-followup-digest-worker-policy.ts",
            ].includes(input)
          )
        ).toBe(true);
      }
      for (const file of compiled.outputFiles) {
        await mkdir(path.dirname(file.path), { recursive: true });
        await writeFile(file.path, file.contents);
      }
      // No node_modules in this temporary location: an eager provider import
      // would fail even without this loader's explicit rejection.
      const guardPath = path.join(temp, "reject-external.mjs");
      await writeFile(
        guardPath,
        `export async function resolve(specifier, context, next) {
        if (!specifier.startsWith('node:') && !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('file:')) throw new Error('FORBIDDEN_EXTERNAL_IMPORT');
        return next(specifier, context);
      }\n`
      );
      const entryPath = path.resolve(root, entryKey);
      const smoke = spawnSync(
        process.execPath,
        ["--no-warnings", "--experimental-loader", guardPath, entryPath],
        {
          env: {},
          encoding: "utf8",
          timeout: 10_000,
        }
      );
      expect(smoke.error).toBeUndefined();
      expect(smoke.status).toBe(0);
      expect(smoke.stderr).toBe("");
      expect(smoke.stdout).toBe(
        "[payment follow-up digest worker] status=disabled accepted=0 skipped=0\n"
      );
      for (const env of [
        { PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED: "true" },
        {
          PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED: "true",
          RESEND_API_KEY: "PRIVATE",
        },
      ]) {
        const missing = spawnSync(
          process.execPath,
          ["--no-warnings", "--experimental-loader", guardPath, entryPath],
          { env, encoding: "utf8", timeout: 10_000 }
        );
        expect(missing.status).toBe(1);
        expect(missing.stderr).toBe("");
        expect(missing.stdout).toBe(
          "[payment follow-up digest worker] status=misconfigured accepted=0 skipped=0\n"
        );
      }
      // CLI must preserve code splitting: a one-file bundle hoists external
      // ESM imports and breaks the exact disabled-before-provider-import promise.
      const manifest = JSON.parse(
        await readFile(path.join(root, "package.json"), "utf8")
      );
      expect(
        manifest.scripts["build:payment-followup-digest-worker"]
      ).toContain("--splitting");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 15_000);
});
