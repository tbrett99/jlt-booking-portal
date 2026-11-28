import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { performance } from "node:perf_hooks";
import * as cooperative from "./management-hq-cooperative";
import type { HqWireReader } from "../shared/management-hq-wire";
import {
  createHqImplementedEngine,
  createHqImplementedMemoryStore,
  type HqImplementedSyncState,
} from "./management-hq-ingestion";
import * as ingestion from "./management-hq-ingestion";
import {
  createHqImplementedSampleReader,
  createHqImplementedSampleDirectory,
} from "./management-hq-implemented-fixtures";
import { createHqLiveConfig } from "./management-hq-live-config";
import {
  createHqLiveStore,
  HqLiveError,
  HQ_LIVE_CONTROL_DATASET_ID as CONTROL,
  HQ_LIVE_SYNC_DATASET_ID as SYNC,
  HQ_LIVE_LEASE_SECONDS,
  HQ_LIVE_MAX_LEASE_SECONDS,
} from "./management-hq-live-store";
import {
  createHqLiveService,
  type HqLiveServiceOptions,
} from "./management-hq-live-service";
import { offlineHqV2Pool } from "./management-hq-storage-v2-pool";
import { encodeHqLiveV2Sync } from "./management-hq-storage-v2";
import { HqContractError } from "./management-hq-contract";
import { HqOrbitClient } from "./management-hq-orbit-client";
import { getHqReport } from "./management-hq-engine";
import { runHqControlledCatchup } from "./management-hq-controlled-catchup";

vi.mock("./agent-merge-identity", () => ({
  getAgentMergeTarget: vi.fn(async () => null),
}));
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const forbiddenNetwork = vi.fn(() => {
  throw new Error("offline only");
});
beforeEach(() => {
  forbiddenNetwork.mockClear();
  vi.stubGlobal("fetch", forbiddenNetwork);
});
afterEach(() => {
  expect(forbiddenNetwork).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function emptyDb(afterRead?: () => void) {
  const select = vi.fn(() => {
    const chain: any = {
      from: () => chain,
      leftJoin: () => chain,
      where: () => chain,
      limit: async () => {
        afterRead?.();
        return [];
      },
    };
    return chain;
  });
  return { select };
}
const safe = (result: unknown) =>
  expect(JSON.stringify(result)).not.toMatch(
    /canonicalPayload|resumeCursor|sourceFingerprint|leaseToken|chunk:|SYN-HQ|SYN-MEMBER|https:|secret|raw SQL/i
  );
async function setup() {
  const config = createHqLiveConfig({
    HQ_LIVE_SYNC_ENABLED: "true",
    HQ_LIVE_READ_ENABLED: "false",
    HQ_ORBIT_REPORTING_BASE_URL:
      "https://reporting.probe.tld/api/management-hq",
    HQ_ORBIT_REPORTING_API_KEY: "offline-not-real-orbit-key-" + "a".repeat(40),
    HQ_PORTAL_SYNC_TOKEN: "offline-not-real-portal-token-" + "b".repeat(40),
  });
  const f = offlineHqV2Pool();
  vi.spyOn(Date, "now").mockImplementation(f.now);
  const store = createHqLiveStore(f.pool, config);
  const initial = createHqImplementedSampleReader("initial");
  expect(
    await createHqLiveService({
      config,
      createStore: () => store,
      createReader: () => initial,
      now: f.now,
    }).invoke()
  ).toEqual({ status: "applied" });
  f.advance(300000);
  const guard = vi.fn(async () => {});
  const db = emptyDb();
  const reader = createHqImplementedSampleReader("initial");
  const createReader = vi.fn(() => reader);
  const options = { config, pool: f.pool, db, guard, createReader };
  const run = (
    overrides: Partial<Parameters<typeof runHqControlledCatchup>[0]> = {}
  ) => runHqControlledCatchup({ ...options, ...overrides });
  return { f, store, config, guard, db, reader, createReader, options, run };
}
function syncRows(s: Awaited<ReturnType<typeof setup>>) {
  return clone(Array.from(s.f.rows).filter(([id]) => id !== CONTROL));
}
function control(s: Awaited<ReturnType<typeof setup>>) {
  return JSON.parse(s.f.rows.get(CONTROL)!.state);
}
function writeSync(
  s: Awaited<ReturnType<typeof setup>>,
  sync: HqImplementedSyncState
) {
  const row = s.f.rows.get(SYNC)!;
  row.stateVersion = sync.version;
  row.state = JSON.stringify({
    format: "hq-live-sync-v1",
    sourceFingerprint: s.config.sourceFingerprint(),
    sync,
  });
}
function writeV2(
  s: Awaited<ReturnType<typeof setup>>,
  sync: HqImplementedSyncState
) {
  for (const [id] of syncRows(s)) s.f.rows.delete(id);
  const encoded = encodeHqLiveV2Sync(sync, s.config.sourceFingerprint()!);
  const row = (id: string, state: string, version = 1) => ({
    datasetId: id,
    mode: "live",
    ownerUserId: 0,
    stateVersion: version,
    state,
    updatedAt: new Date(s.f.now()).toISOString(),
  });
  s.f.rows.set(SYNC, row(SYNC, JSON.stringify(encoded.manifest), sync.version));
  encoded.chunks.forEach(chunk =>
    s.f.rows.set(chunk.id, row(chunk.id, chunk.serialized))
  );
}
function retime(reader: HqWireReader, now: () => number): HqWireReader {
  const fresh = <T>(value: T): T => ({
    ...value,
    sourceObservationWindow: {
      from: new Date(now() - 1000).toISOString(),
      to: new Date(now()).toISOString(),
    },
    publishedAt: new Date(now()).toISOString(),
    expiresAt: new Date(now() + 86400000).toISOString(),
    sourceAgeSeconds: 0,
    stale: false,
  });
  return {
    ...reader,
    status: async () => fresh(await reader.status()),
    changes: async (cursor, limit) =>
      fresh(await reader.changes(cursor, limit)),
  };
}
async function backfillIntent(sync: HqImplementedSyncState) {
  const memory = createHqImplementedMemoryStore(sync);
  const reader = createHqImplementedSampleReader("initial");
  reader.changes = async () => {
    throw new HqContractError("RESTART_REQUIRED");
  };
  let methods = 0;
  await createHqImplementedEngine(reader, memory, {
    shouldContinue: () => ++methods <= 3,
  }).sync();
  return (await memory.readSync())!;
}

describe("controlled catch-up uses one original native batch, with reports and recurring updates off", () => {
  it("empty changes renews the real successful check and fresh metadata, without importing full feeds", async () => {
    const s = await setup();
    const old = await s.store.readSnapshot();
    const source = retime(s.reader, s.f.now);
    const spies = [
      vi.spyOn(source, "status"),
      vi.spyOn(source, "capabilities"),
      vi.spyOn(source, "changes"),
    ];
    const denied = [
      vi.spyOn(source, "bookings"),
      vi.spyOn(source, "businessMappings"),
      vi.spyOn(source, "catalogue"),
    ];
    const outcome = await s.run({ createReader: () => source });
    expect(outcome).toMatchObject({
      status: "applied",
      errorCode: null,
      validation: {
        status: "checks_ready",
        manualChecksPending: true,
        years: [
          {
            year: 2026,
            activeBookings: 1,
            grossSales: "10000.00",
            grossProfit: "1500.00",
          },
        ],
      },
    });
    const after = await s.store.readSnapshot();
    expect(after.control!.lastSuccessAtMs).toBe(s.f.now());
    expect(after.control!.lastSuccessAtMs).toBeGreaterThan(
      old.control!.lastSuccessAtMs!
    );
    expect(after.sync!.published!.metadata.sourceObservationWindow.to).toBe(
      new Date(s.f.now()).toISOString()
    );
    expect(after.sync!.published!.entities).toEqual(
      old.sync!.published!.entities
    );
    expect(after.sync!.stage).toBeNull();
    spies.forEach(spy => expect(spy).toHaveBeenCalledTimes(1));
    denied.forEach(spy => expect(spy).not.toHaveBeenCalled());
    expect(s.config.status().readEnabled).toBe(false);
    expect(
      await createHqLiveService({
        config: s.config,
        createStore: () => s.store,
      }).readPublished()
    ).toBeNull();
    safe(outcome);
  });

  it("a native unchanged publication keeps its version while successful-check time actually renews", async () => {
    const s = await setup();
    const old = await s.store.readPublished();
    expect((await s.run()).status).toBe("applied");
    expect(await s.store.readPublished()).toEqual(old);
    expect(control(s).lastSuccessAtMs).toBe(s.f.now());
  });

  it("applies Orbit amendment amounts in January, then cancellation, without recalculating or fabricating acceptance", async () => {
    const s = await setup();
    const amended = await s.run({
      createReader: () => createHqImplementedSampleReader("amended"),
    });
    expect(amended).toMatchObject({
      status: "applied",
      validation: {
        manualChecksPending: true,
        years: [
          {
            activeBookings: 1,
            grossSales: "11000.00",
            grossProfit: "2500.00",
            cancelledBookings: 0,
          },
        ],
      },
    });
    const state = (await s.store.readPublished())!;
    const report = await getHqReport(
      state,
      createHqImplementedSampleDirectory(),
      { year: 2026 }
    );
    expect(report.monthly[0].totals.grossSales.knownSum).toBe("11000.00");
    expect(report.monthly[1].totals.grossSales.knownSum).toBeNull();
    expect(state.entities["booking:1"].entity.payload.dates).toMatchObject({
      managementDate: "2026-01-10",
    });
    s.f.advance(300000);
    const cancelled = await s.run({
      createReader: () => createHqImplementedSampleReader("cancelled"),
    });
    expect(cancelled).toMatchObject({
      status: "applied",
      validation: {
        manualChecksPending: true,
        years: [
          {
            activeBookings: 0,
            grossSales: null,
            grossProfit: null,
            cancelledBookings: 1,
          },
        ],
      },
    });
    expect(
      (await s.store.readPublished())!.entities["booking:1"].entity.payload
        .financials
    ).toMatchObject({ grossBookingValue: 11000 });
    safe(amended);
    safe(cancelled);
  });

  it.each(["notdue", "busy"] as const)(
    "%s does no further work or creates a reader",
    async status => {
      const s = await setup();
      const c = control(s);
      if (status === "notdue") c.nextDueAtMs = s.f.now() + 60000;
      else {
        c.leaseToken =
          "a".repeat(8) +
          "-" +
          "a".repeat(4) +
          "-" +
          "a".repeat(4) +
          "-" +
          "a".repeat(4) +
          "-" +
          "a".repeat(12);
        c.lastAttemptAtMs = s.f.now();
        c.leaseExpiresAtMs = s.f.now() + 30000;
        c.leaseHardExpiresAtMs = s.f.now() + 95000;
        c.stageStatus = "running";
      }
      s.f.rows.get(CONTROL)!.state = JSON.stringify(c);
      const old = syncRows(s);
      expect(await s.run()).toMatchObject({ status, validation: null });
      expect(syncRows(s)).toEqual(old);
      expect(s.createReader).not.toHaveBeenCalled();
      expect(s.db.select).not.toHaveBeenCalled();
    }
  );

  it("caps the native source budget at25 methods, preserves publication during progress, never loops", async () => {
    const s = await setup();
    const old = await s.store.readPublished();
    let pages = 0;
    const source = s.reader;
    const changes = source.changes.bind(source);
    source.changes = vi.fn(async () => {
      const page = await changes(old!.resumeCursor, 100);
      return {
        ...page,
        complete: false,
        nextCursor: `offline-page-${++pages}`,
      };
    });
    const status = vi.spyOn(source, "status"),
      capabilities = vi.spyOn(source, "capabilities");
    expect(await s.run()).toMatchObject({
      status: "progress",
      errorCode: null,
      validation: null,
    });
    expect(
      pages + status.mock.calls.length + capabilities.mock.calls.length
    ).toBe(25);
    const snapshot = await s.store.readSnapshot();
    expect(snapshot.sync!.published).toEqual(old);
    expect(snapshot.sync!.stage).toMatchObject({ kind: "catchup", pages: 23 });
    expect(snapshot.control!.nextDueAtMs - s.f.now()).toBe(60000);
    expect(s.db.select).not.toHaveBeenCalled();
  });

  it("pre-source authority time consumes the75s native start deadline", async () => {
    const s = await setup();
    const guard = async () => {
      if (s.createReader.mock.calls.length) s.f.advance(76000);
    };
    const status = vi.spyOn(s.reader, "status");
    const old = syncRows(s);
    expect(await s.run({ guard })).toMatchObject({
      status: "needs_attention",
      validation: null,
    });
    expect(status).not.toHaveBeenCalled();
    expect(syncRows(s)).toEqual(old);
  });
});

describe("full-backfill refusal preserves exact saved publication/root/chunks and does not terminally complete", () => {
  it("intercepts the original client410 before any backfill intent SQL and lets the acquired lease expire", async () => {
    const s = await setup();
    writeV2(s, (await s.store.readSnapshot()).sync!);
    const old = syncRows(s);
    const requests: string[] = [];
    const client = new HqOrbitClient({
      baseUrl: "https://offline-catchup.test/api/management-hq",
      apiKey: "offline-fixture-not-real-key-" + "a".repeat(40),
      scopeId: "company_all_real_and_unattributed",
      enabled: true,
      allowFixtureTransport: true,
      fetcher: async input => {
        const endpoint = new URL(String(input)).pathname.split("/").at(-1)!;
        requests.push(endpoint);
        const body =
          endpoint === "status"
            ? await s.reader.status()
            : endpoint === "capabilities"
              ? await s.reader.capabilities()
              : { message: "secret provider URL and raw IDs must not escape" };
        return new Response(JSON.stringify(body), {
          status: endpoint === "changes" ? 410 : 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    const start = s.f.trace.length;
    const result = await s.run({ createReader: () => client });
    expect(result).toMatchObject({
      status: "full_backfill_required",
      errorCode: "full_backfill_requested",
      validation: null,
    });
    expect(requests).toEqual(["status", "capabilities", "changes"]);
    expect(syncRows(s)).toEqual(old);
    expect(control(s)).toMatchObject({
      stageStatus: "running",
      lastErrorCode: null,
      consecutiveFailures: 0,
    });
    expect(control(s).leaseToken).not.toBeNull();
    expect(
      s.f.trace
        .slice(start)
        .filter(
          x =>
            /^(INSERT|UPDATE|DELETE)/.test(x.sql) &&
            (x.args[0] === SYNC ||
              x.args[2] === SYNC ||
              String(x.args[0]).includes(":chunk:"))
        )
    ).toEqual([]);
    safe(result);
  });

  it("410 with an existing catchup stage preserves that exact stage/root/chunks", async () => {
    const s = await setup();
    const memory = createHqImplementedMemoryStore(
      (await s.store.readSnapshot()).sync
    );
    const source = s.reader,
      original = source.changes.bind(source);
    source.changes = async (cursor, limit) => ({
      ...(await original(cursor, limit)),
      complete: false,
      nextCursor: "offline-next-page",
    });
    let methods = 0;
    await createHqImplementedEngine(source, memory, {
      shouldContinue: () => ++methods <= 3,
    }).sync();
    const staged = (await memory.readSync())!;
    expect(staged.stage!.kind).toBe("catchup");
    writeV2(s, staged);
    const old = syncRows(s);
    source.changes = async () => {
      throw new HqContractError("RESTART_REQUIRED");
    };
    expect((await s.run()).status).toBe("full_backfill_required");
    expect(syncRows(s)).toEqual(old);
    expect(control(s).stageStatus).toBe("running");
  });

  it.each(["missing", "backfill"] as const)(
    "rejects existing %s before reader creation or acquisition",
    async kind => {
      const s = await setup();
      if (kind === "missing") s.f.rows.delete(SYNC);
      else
        writeV2(s, await backfillIntent((await s.store.readSnapshot()).sync!));
      const old = clone(Array.from(s.f.rows));
      expect((await s.run()).status).toBe("full_backfill_required");
      expect(Array.from(s.f.rows)).toEqual(old);
      expect(s.createReader).not.toHaveBeenCalled();
    }
  );

  it.each(["missing", "backfill"] as const)(
    "rechecks %s acquired-race state before constructing source",
    async kind => {
      const s = await setup();
      const sync = (await s.store.readSnapshot()).sync!;
      const raced =
        kind === "missing"
          ? { ...sync, published: null, stage: null }
          : await backfillIntent(sync);
      let written = false,
        raceRows: unknown;
      const createStore: NonNullable<
        Parameters<typeof s.run>[0]
      >["createStore"] = (pool, config, options) => {
        const raw = createHqLiveStore(pool, config, options),
          acquire = raw.acquire.bind(raw);
        raw.acquire = async () => {
          const lease = await acquire();
          if (lease.status === "acquired" && !written) {
            writeSync(s, raced);
            raceRows = syncRows(s);
            written = true;
          }
          return lease;
        };
        return raw;
      };
      expect((await s.run({ createStore })).status).toBe(
        "full_backfill_required"
      );
      expect(syncRows(s)).toEqual(raceRows);
      expect(s.createReader).not.toHaveBeenCalled();
      expect(control(s).stageStatus).toBe("running");
    }
  );

  it.each([
    "backfill",
    "publishednull",
    "bookings",
    "businessMappings",
    "catalogue",
  ] as const)(
    "rejects attempted %s at the fenced write/reader boundary before SQL or forbidden GET",
    async mode => {
      const s = await setup();
      const sync = (await s.store.readSnapshot()).sync!;
      const intent = await backfillIntent(sync);
      const old = syncRows(s);
      const spies = [
        vi.spyOn(s.reader, "bookings"),
        vi.spyOn(s.reader, "businessMappings"),
        vi.spyOn(s.reader, "catalogue"),
      ];
      vi.spyOn(ingestion, "createHqImplementedEngine").mockImplementation(
        (reader, fenced) =>
          ({
            async sync() {
              if (mode === "backfill" || mode === "publishednull")
                await fenced.compareAndSwapSync(
                  sync.version,
                  mode === "backfill"
                    ? intent
                    : { ...sync, version: sync.version + 1, published: null }
                );
              else if (mode === "catalogue") await reader.catalogue("booking");
              else await reader[mode]();
              throw new Error("must refuse");
            },
          }) as any
      );
      expect((await s.run()).status).toBe("full_backfill_required");
      expect(syncRows(s)).toEqual(old);
      spies.forEach(spy => expect(spy).not.toHaveBeenCalled());
      expect(control(s).stageStatus).toBe("running");
    }
  );
});

describe("guard denial and errors never grant stale figures or automatic retries", () => {
  it.each(["AUTH_DENIED", "CONFIG_INVALID"] as const)(
    "latches %s across a source await, sanitized engine error and raw-setting restoration",
    async code => {
      const s = await setup();
      const denial = new HqLiveError(code);
      let rejectOnce = false,
        denied = false;
      const guard = vi.fn(async () => {
        if (rejectOnce && !denied) {
          denied = true;
          throw denial;
        }
      });
      s.reader.changes = async () => {
        rejectOnce = true;
        throw new Error("secret provider failure");
      };
      const old = syncRows(s);
      await expect(s.run({ guard })).rejects.toBe(denial);
      expect(denied).toBe(true);
      expect(syncRows(s)).toEqual(old);
      expect(control(s)).toMatchObject({
        stageStatus: "running",
        lastErrorCode: null,
      });
    }
  );

  it.each(["AUTH_DENIED", "CONFIG_INVALID"] as const)(
    "%s after root SQL rolls back and blocks chunk/control cleanup",
    async code => {
      const s = await setup();
      writeV2(s, (await s.store.readSnapshot()).sync!);
      const old = syncRows(s);
      let failed = false,
        fired = false;
      const denial = new HqLiveError(code);
      s.f.setAfterHook((sql, args) => {
        if (!fired && sql.startsWith("UPDATE") && args[2] === SYNC) {
          failed = true;
          fired = true;
        }
      });
      const guard = vi.fn(async () => {
        if (failed) {
          failed = false;
          throw denial;
        }
      });
      const start = s.f.trace.length;
      await expect(s.run({ guard })).rejects.toBe(denial);
      expect(fired).toBe(true);
      expect(syncRows(s)).toEqual(old);
      const trace = s.f.trace.slice(start);
      const root = trace.findIndex(
        x => x.sql.startsWith("UPDATE") && x.args[2] === SYNC
      );
      expect(
        trace.slice(root + 1).filter(x => /^(DELETE|UPDATE|INSERT)/.test(x.sql))
      ).toEqual([]);
      expect(s.f.rollbacks.mock.calls.length).toBeGreaterThan(0);
      expect(control(s).stageStatus).toBe("running");
    }
  );

  it("revocation during successful source await prevents stage CAS and native settlement", async () => {
    const s = await setup();
    let revoked = false;
    const original = s.reader.changes.bind(s.reader);
    s.reader.changes = async (cursor, limit) => {
      const page = await original(cursor, limit);
      revoked = true;
      return page;
    };
    const denial = new HqLiveError("AUTH_DENIED");
    const old = syncRows(s);
    await expect(
      s.run({
        guard: async () => {
          if (revoked) throw denial;
        },
      })
    ).rejects.toBe(denial);
    expect(syncRows(s)).toEqual(old);
    expect(control(s).stageStatus).toBe("running");
  });

  it.each(["RATE_LIMITED", "UNAVAILABLE", "INVALID_PAYLOAD"] as const)(
    "%s stops with fixed code and preserves good publication, no automatic retry",
    async code => {
      const s = await setup();
      const old = syncRows(s);
      s.reader.changes = vi.fn(async () => {
        throw new HqContractError(code, 120);
      });
      const result = await s.run();
      expect(result).toMatchObject({
        status: "needs_attention",
        errorCode: code,
        validation: null,
      });
      expect(s.reader.changes).toHaveBeenCalledTimes(1);
      expect(syncRows(s)).toEqual(old);
      expect(control(s).stageStatus).toBe(
        code === "INVALID_PAYLOAD" ? "needs_attention" : "backoff"
      );
      const attempts = s.createReader.mock.calls.length;
      expect(await s.run()).toMatchObject({
        status: "needs_attention",
        errorCode: code,
      });
      expect(s.createReader).toHaveBeenCalledTimes(attempts);
      safe(result);
    }
  );

  it("a capacity error from the unchanged native profile stops and retains the old publication", async () => {
    const s = await setup();
    const old = syncRows(s);
    const createStore: NonNullable<
      Parameters<typeof s.run>[0]
    >["createStore"] = (pool, config, options) => {
      const raw = createHqLiveStore(pool, config, options),
        fencedSyncStore = raw.fencedSyncStore.bind(raw);
      raw.fencedSyncStore = lease => ({
        ...fencedSyncStore(lease),
        compareAndSwapSync: async () => {
          throw new HqLiveError("STATE_BYTE_CAP_EXCEEDED");
        },
      });
      return raw;
    };
    expect(await s.run({ createStore })).toMatchObject({
      status: "needs_attention",
      errorCode: "STATE_BYTE_CAP_EXCEEDED",
      validation: null,
    });
    expect(syncRows(s)).toEqual(old);
    expect(control(s).stageStatus).toBe("needs_attention");
  });

  it("denial during completion SQL rolls back settlement without resetting the committed publication", async () => {
    const s = await setup();
    let revoked = false,
      fired = false;
    const denial = new HqLiveError("AUTH_DENIED");
    s.f.setAfterHook((sql, args) => {
      if (
        !fired &&
        sql.startsWith("UPDATE") &&
        args[2] === CONTROL &&
        JSON.parse(args[1]).leaseToken === null
      ) {
        revoked = true;
        fired = true;
      }
    });
    await expect(
      s.run({
        guard: async () => {
          if (revoked) {
            revoked = false;
            throw denial;
          }
        },
      })
    ).rejects.toBe(denial);
    expect(fired).toBe(true);
    expect(control(s)).toMatchObject({
      stageStatus: "running",
      lastErrorCode: null,
    });
    expect(control(s).leaseToken).not.toBeNull();
    expect((await s.store.readSnapshot()).sync!.published).not.toBeNull();
  });

  it("cooperative CPU authorization denial stays latched through native sanitization", async () => {
    const s = await setup();
    const old = syncRows(s),
      denial = new HqLiveError("CONFIG_INVALID");
    let cpuPhase = false,
      denied = false;
    vi.spyOn(ingestion, "createHqImplementedEngine").mockImplementation(
      (_reader, _store, options) =>
        ({
          async sync() {
            cpuPhase = true;
            try {
              for (let n = 0; n < 9000; n++)
                await options!.cooperativeCheckpoint!();
            } catch {
              /* emulate native error sanitization */
            }
            return {
              status: "unavailable",
              code: "SOURCE_OR_STORE_UNAVAILABLE",
              state: null,
            };
          },
        }) as any
    );
    await expect(
      s.run({
        guard: async () => {
          if (cpuPhase && !denied) {
            denied = true;
            throw denial;
          }
        },
      })
    ).rejects.toBe(denial);
    expect(denied).toBe(true);
    expect(syncRows(s)).toEqual(old);
    expect(control(s).stageStatus).toBe("running");
  });

  it("does not return partial totals when freshness fails", async () => {
    const s = await setup();
    s.f.advance(1000000);
    const result = await s.run();
    expect(result).toMatchObject({
      status: "needs_attention",
      errorCode: "checks_not_current",
      validation: null,
    });
    expect(s.db.select).not.toHaveBeenCalled();
    safe(result);
  });

  it("directory guard revocation survives the validator's generic sanitized error", async () => {
    const s = await setup();
    let revoked = false;
    const denial = new HqLiveError("AUTH_DENIED");
    const db = emptyDb(() => {
      revoked = true;
    });
    await expect(
      s.run({
        db,
        guard: async () => {
          if (revoked) throw denial;
        },
      })
    ).rejects.toBe(denial);
    expect(db.select).toHaveBeenCalled();
  });

  it("strong postvalidation container pin change drops all totals", async () => {
    const s = await setup();
    let statuses = 0;
    const createService = (options: HqLiveServiceOptions) => {
      const service = createHqLiveService(options),
        strong = service.getValidationStatus!.bind(service);
      service.getValidationStatus = async () => {
        const status = await strong();
        if (++statuses === 2) status.stateVersion!++;
        return status;
      };
      return service;
    };
    expect(await s.run({ createService })).toMatchObject({
      status: "needs_attention",
      errorCode: "checks_not_current",
      validation: null,
    });
    expect(statuses).toBe(2);
  });

  it("final fresh authority await cannot release figures that became stale during that await", async () => {
    const s = await setup();
    let statuses = 0,
      after = false,
      guards = 0;
    const createService = (options: HqLiveServiceOptions) => {
      const service = createHqLiveService(options),
        strong = service.getValidationStatus!.bind(service);
      service.getValidationStatus = async () => {
        const status = await strong();
        if (++statuses === 2) after = true;
        return status;
      };
      return service;
    };
    const result = await s.run({
      createService,
      guard: async () => {
        // First post-read guard preserves the ready pin. Final authority await
        // crosses freshness; the helper must tighten, not release cached totals.
        if (after && ++guards === 2) s.f.advance(1000000);
      },
    });
    expect(result).toMatchObject({
      status: "needs_attention",
      errorCode: "checks_not_current",
      validation: null,
    });
    expect(statuses).toBe(2);
    expect(guards).toBe(2);
  });

  it("invalid/read-on config touches no pool or source", async () => {
    const guard = vi.fn(async () => {}),
      getConnection = vi.fn(),
      createReader = vi.fn();
    const result = await runHqControlledCatchup({
      config: createHqLiveConfig({ HQ_LIVE_READ_ENABLED: "true" }),
      pool: { getConnection } as any,
      db: emptyDb(),
      guard,
      createReader,
    });
    expect(result).toMatchObject({
      status: "needs_attention",
      validation: null,
    });
    expect(getConnection).not.toHaveBeenCalled();
    expect(createReader).not.toHaveBeenCalled();
  });

  it("original native defaults still backfill without controlled opt-in", async () => {
    const s = await setup();
    s.f.rows.clear();
    const denied = vi.fn(async () => {
      throw new HqLiveError("AUTH_DENIED");
    });
    const source = createHqImplementedSampleReader("initial"),
      bookings = vi.spyOn(source, "bookings");
    const service = createHqLiveService({
      config: s.config,
      createStore: () => s.store,
      createReader: () => source,
      now: s.f.now,
      initialImportGuard: denied,
    });
    expect(await service.invoke()).toEqual({ status: "applied" });
    expect(denied).not.toHaveBeenCalled();
    expect(bookings).toHaveBeenCalledTimes(1);
  });
});

/** Latency only: the original checkpoint receives the CURRENT helper callback.
 * This shim never calls a renewal, changes a guard, or fabricates a lease error. */
async function helperLeaseLatency({
  totalMs = 33000,
  stepMs = 2000,
  preflight = false,
  fallback = false,
  denyAt,
  denialCode = "AUTH_DENIED",
}: {
  totalMs?: number;
  stepMs?: number;
  preflight?: boolean;
  fallback?: boolean;
  denyAt?: "before" | "after";
  denialCode?: "AUTH_DENIED" | "CONFIG_INVALID";
} = {}) {
  const s = await setup();
  const sync = (await s.store.readSnapshot()).sync!;
  sync.version = 177;
  writeV2(s, sync);
  const saved = syncRows(s),
    before = clone(control(s));
  let monoMs = 0,
    elapsedMs = 0,
    checkpoints = 0,
    reads = 0;
  let armed = preflight,
    inHelperCpu = false,
    completeCalls = 0;
  let denied = false,
    denyOnce = false,
    renewalUpdate = false;
  const denial = new HqLiveError(denialCode);
  const renewals: {
    elapsedMs: number;
    valid: boolean;
    hard: number;
    token: string;
  }[] = [];
  const originalCheckpoint = cooperative.createHqCpuCheckpoint;
  vi.spyOn(performance, "now").mockImplementation(() => monoMs);
  vi.spyOn(cooperative, "createHqCpuCheckpoint").mockImplementation(guard => {
    const helper = new Error().stack?.includes("validateExisting") === true;
    const cpu = originalCheckpoint(guard);
    if (!helper) return cpu;
    return async () => {
      if (armed && elapsedMs < totalMs) {
        const increment = Math.min(stepMs, totalMs - elapsedMs);
        s.f.advance(increment);
        monoMs += increment;
        elapsedMs += increment;
        checkpoints++;
      }
      inHelperCpu = true;
      try {
        await cpu();
      } finally {
        inHelperCpu = false;
      }
    };
  });
  const methods: string[] = [];
  const sample = s.reader;
  const client = new HqOrbitClient({
    baseUrl: "https://offline-catchup.test/api/management-hq",
    apiKey: "offline-fixture-not-real-key-" + "a".repeat(40),
    scopeId: "company_all_real_and_unattributed",
    enabled: true,
    allowFixtureTransport: true,
    fetcher: async input => {
      const endpoint = new URL(String(input)).pathname.split("/").at(-1)!;
      methods.push(endpoint);
      const body =
        endpoint === "status"
          ? await sample.status()
          : endpoint === "capabilities"
            ? await sample.capabilities()
            : {};
      return new Response(JSON.stringify(body), {
        status: endpoint === "changes" ? 410 : 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const traceStart = s.f.trace.length;
  s.f.setAfterHook((sql, args) => {
    if (
      denyAt === "before" &&
      inHelperCpu &&
      elapsedMs >= 16000 &&
      sql.startsWith("SELECT")
    ) {
      denyOnce = true;
    }
    if (
      denyAt === "after" &&
      inHelperCpu &&
      sql.startsWith("UPDATE") &&
      args[2] === CONTROL
    ) {
      renewalUpdate = true;
      denyOnce = true;
    }
  });
  const guard = async () => {
    if (denyOnce && !denied) {
      denied = true;
      denyOnce = false;
      throw denial;
    }
  };
  const run = () =>
    s.run({
      guard,
      createReader: () => client,
      createStore: (pool, config, options) => {
        const raw = createHqLiveStore(pool, config, options);
        const fenced = raw.fencedSyncStore.bind(raw),
          complete = raw.complete.bind(raw);
        const renew = raw.renew.bind(raw),
          renewCooperative = raw.renewCooperative!.bind(raw);
        const observe = async (
          lease: Parameters<typeof renew>[0],
          work: () => Promise<void>
        ) => {
          if (inHelperCpu) {
            const c = control(s);
            renewals.push({
              elapsedMs,
              valid:
                s.f.now() < c.leaseExpiresAtMs &&
                s.f.now() < c.leaseHardExpiresAtMs,
              hard: c.leaseHardExpiresAtMs - c.lastAttemptAtMs,
              token: lease.token,
            });
          }
          await work();
        };
        raw.renew = lease => observe(lease, () => renew(lease));
        if (fallback) delete raw.renewCooperative;
        else
          raw.renewCooperative = lease =>
            observe(lease, () => renewCooperative(lease));
        raw.fencedSyncStore = lease => {
          const native = fenced(lease);
          return {
            ...native,
            readSync: async () => {
              const state = await native.readSync();
              if (++reads === 1 && !preflight) armed = true;
              if (preflight) armed = false;
              return state;
            },
          };
        };
        raw.complete = async (lease, completion) => {
          completeCalls++;
          await complete(lease, completion);
        };
        return raw;
      },
    });
  return {
    s,
    saved,
    before,
    run,
    denial,
    methods,
    renewals,
    observation: () => ({
      elapsedMs,
      checkpoints,
      reads,
      completeCalls,
      denied,
      renewalUpdate,
    }),
    trace: () => s.f.trace.slice(traceStart),
  };
}
function expectLeaseSafety(p: Awaited<ReturnType<typeof helperLeaseLatency>>) {
  expect(HQ_LIVE_LEASE_SECONDS).toBe(30);
  expect(HQ_LIVE_MAX_LEASE_SECONDS).toBe(95);
  expect(syncRows(p.s)).toEqual(p.saved);
  expect(p.s.f.rows.get(SYNC)!.stateVersion).toBe(177);
  const c = control(p.s);
  expect(c).toMatchObject({
    stageStatus: "running",
    lastErrorCode: null,
    consecutiveFailures: 0,
    lastSuccessAtMs: p.before.lastSuccessAtMs,
    lastPublishAtMs: p.before.lastPublishAtMs,
    nextDueAtMs: p.before.nextDueAtMs,
  });
  expect(c.leaseHardExpiresAtMs - c.lastAttemptAtMs).toBe(95000);
  expect(
    p
      .trace()
      .filter(
        x =>
          /^(UPDATE|INSERT|DELETE)/.test(x.sql) &&
          (x.args[0] === SYNC ||
            x.args[2] === SYNC ||
            String(x.args[0]).includes(":chunk:") ||
            String(x.args[2]).includes(":chunk:"))
      )
  ).toEqual([]);
  expect(p.s.db.select).not.toHaveBeenCalled();
}

describe("lease-bound helper CPU checkpoints use native renewal without widening bounds", () => {
  it.each([false, true])(
    "gradual33s helper validation reaches only status/capabilities/changes and preserves410 (fallback=%s)",
    async fallback => {
      const p = await helperLeaseLatency({ fallback });
      expect(await p.run()).toMatchObject({
        status: "full_backfill_required",
        errorCode: "full_backfill_requested",
        validation: null,
      });
      expect(p.observation()).toMatchObject({
        elapsedMs: 33000,
        checkpoints: 17,
        reads: 2,
        completeCalls: 0,
      });
      expect(p.renewals.map(x => x.elapsedMs)).toEqual([
        8000, 16000, 24000, 32000,
      ]);
      expect(p.renewals.every(x => x.valid && x.hard === 95000)).toBe(true);
      expect(new Set(p.renewals.map(x => x.token)).size).toBe(1);
      expect(p.methods).toEqual(["status", "capabilities", "changes"]);
      expect(control(p.s).leaseExpiresAtMs).toBeGreaterThan(p.s.f.now());
      expectLeaseSafety(p);
    }
  );

  it("gradual checkpoints cannot renew past the native95s hard expiry or revive it", async () => {
    const p = await helperLeaseLatency({ totalMs: 96000, stepMs: 8000 });
    expect(await p.run()).toMatchObject({
      status: "needs_attention",
      errorCode: "LEASE_LOST",
      validation: null,
    });
    expect(p.observation().elapsedMs).toBe(96000);
    expect(p.methods).toEqual([]);
    expect(p.renewals.at(-1)).toMatchObject({
      elapsedMs: 96000,
      valid: false,
      hard: 95000,
    });
    expect(control(p.s).leaseExpiresAtMs).toBeLessThanOrEqual(
      control(p.s).leaseHardExpiresAtMs
    );
    expectLeaseSafety(p);
  });

  it("an uninterruptible30001ms gap cannot revive the original30s soft lease", async () => {
    const p = await helperLeaseLatency({ totalMs: 30001, stepMs: 30001 });
    expect(await p.run()).toMatchObject({
      status: "needs_attention",
      errorCode: "LEASE_LOST",
      validation: null,
    });
    expect(p.renewals).toHaveLength(1);
    expect(p.renewals[0].valid).toBe(false);
    expect(p.methods).toEqual([]);
    expect(control(p.s).leaseExpiresAtMs - control(p.s).lastAttemptAtMs).toBe(
      30000
    );
    expectLeaseSafety(p);
  });

  it("preflight CPU time has no holder and never renews a lease", async () => {
    const p = await helperLeaseLatency({ totalMs: 22000, preflight: true });
    expect(await p.run()).toMatchObject({
      status: "full_backfill_required",
      validation: null,
    });
    expect(p.observation().elapsedMs).toBe(22000);
    expect(p.renewals).toEqual([]);
    expect(p.methods).toEqual(["status", "capabilities", "changes"]);
    expectLeaseSafety(p);
  });

  it.each([
    ["before", "AUTH_DENIED"],
    ["after", "AUTH_DENIED"],
    ["before", "CONFIG_INVALID"],
    ["after", "CONFIG_INVALID"],
  ] as const)(
    "fresh denial %s cooperative renewal UPDATE (%s) stays latched and rolls back without source/CAS/settlement",
    async (denyAt, denialCode) => {
      const p = await helperLeaseLatency({ denyAt, denialCode });
      await expect(p.run()).rejects.toBe(p.denial);
      expect(p.observation()).toMatchObject({ denied: true, completeCalls: 0 });
      expect(p.methods).toEqual([]);
      expect(control(p.s).leaseExpiresAtMs - control(p.s).lastAttemptAtMs).toBe(
        30000
      );
      expect(p.s.f.rollbacks.mock.calls.length).toBeGreaterThan(0);
      if (denyAt === "after") {
        expect(p.observation().renewalUpdate).toBe(true);
        const trace = p.trace();
        const update = trace.findLastIndex(
          x => x.sql.startsWith("UPDATE") && x.args[2] === CONTROL
        );
        expect(
          trace
            .slice(update + 1)
            .filter(x => /^(UPDATE|INSERT|DELETE)/.test(x.sql))
        ).toEqual([]);
      }
      expectLeaseSafety(p);
    }
  );
});
