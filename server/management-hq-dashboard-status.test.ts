import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHqLiveConfig } from "./management-hq-live-config";
import {
  buildHqLiveStatus,
  createHqLiveService,
} from "./management-hq-live-service";
import {
  createHqLiveStore,
  HqLiveError,
  HQ_LIVE_CONTROL_DATASET_ID,
  HQ_LIVE_SYNC_DATASET_ID,
  type HqLiveControl,
} from "./management-hq-live-store";
import {
  createHqImplementedEngine,
  createHqImplementedMemoryStore,
  type HqImplementedSyncState,
} from "./management-hq-ingestion";
import { createHqImplementedSampleReader } from "./management-hq-implemented-fixtures";
import * as ingestion from "./management-hq-ingestion";
import * as codec from "./management-hq-storage-v2";
import {
  HQ_PROGRESS_SQL,
  readHqProgressSnapshot,
} from "./management-hq-progress";
import { offlineHqV2Pool } from "./management-hq-storage-v2-pool";

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
let publication: HqImplementedSyncState;
let staged: HqImplementedSyncState;
beforeAll(async () => {
  const memory = createHqImplementedMemoryStore();
  await createHqImplementedEngine(
    createHqImplementedSampleReader("initial"),
    memory
  ).sync();
  publication = { ...(await memory.readSync())!, version: 1 };
  const partial = createHqImplementedMemoryStore();
  let calls = 0;
  await createHqImplementedEngine(
    createHqImplementedSampleReader("initial"),
    partial,
    { shouldContinue: () => ++calls <= 3 }
  ).backfill();
  staged = { ...(await partial.readSync())!, version: 1 };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function fixture(
  state = publication,
  read = true,
  sync = false,
  authority?: () => Promise<void>
) {
  const env = {
    HQ_LIVE_SYNC_ENABLED: sync ? "true" : "false",
    HQ_LIVE_READ_ENABLED: read ? "true" : "false",
    HQ_ORBIT_REPORTING_BASE_URL:
      "https://offline-synthetic.probe.tld/api/management-hq",
    HQ_ORBIT_REPORTING_API_KEY: "synthetic-only-key-" + "a".repeat(40),
    HQ_PORTAL_SYNC_TOKEN: "synthetic-only-token-" + "b".repeat(40),
  };
  const config = {
    status: () => createHqLiveConfig(env).status(),
    sourceFingerprint: () => createHqLiveConfig(env).sourceFingerprint(),
    authorizeTrigger: () => false,
    createReader: (): never => {
      throw new Error("No provider permitted");
    },
  };
  const f = offlineHqV2Pool();
  const encoded = codec.encodeHqLiveV2Sync(state, config.sourceFingerprint()!);
  const control: HqLiveControl = {
    format: "hq-live-control-v1",
    version: 1,
    sourceFingerprint: config.sourceFingerprint()!,
    fencingNumber: 0,
    leaseToken: null,
    leaseExpiresAtMs: null,
    leaseHardExpiresAtMs: null,
    nextDueAtMs: 0,
    consecutiveFailures: 0,
    lastAttemptAtMs: null,
    lastSuccessAtMs: f.now(),
    lastPublishAtMs: f.now(),
    lastErrorCode: null,
    stageStatus: state.stage ? "progress" : "applied",
  };
  const put = (id: string, value: unknown, version = 1) =>
    f.rows.set(id, {
      datasetId: id,
      mode: "live",
      ownerUserId: 0,
      stateVersion: version,
      state: typeof value === "string" ? value : JSON.stringify(value),
      updatedAt: new Date(f.now()).toISOString(),
    });
  put(HQ_LIVE_CONTROL_DATASET_ID, control);
  put(HQ_LIVE_SYNC_DATASET_ID, encoded.manifest);
  for (const chunk of encoded.chunks) put(chunk.id, chunk.serialized);
  const store = createHqLiveStore(f.pool, config, {
    cooperativeGuard: authority,
  });
  const reader = vi.fn((): never => {
    throw new Error("No provider permitted");
  });
  const service = createHqLiveService({
    config,
    createStore: () => store,
    createReader: reader,
    now: f.now,
  });
  return { f, env, config, control, encoded, store, service, reader, put };
}
const saved = (x: ReturnType<typeof fixture>) => clone([...x.f.rows]);

describe("saved dashboard observation is distinct from strong report status", () => {
  it.each([false, true])(
    "readON/sync%s dashboard uses only one bounded unlocked header read, no decoder or provider",
    async sync => {
      const x = fixture(publication, true, sync);
      const before = saved(x);
      const decode = vi.spyOn(codec, "decodeHqLiveV2SyncAsync");
      const snapshot = vi.spyOn(x.store, "readSnapshot");
      const strong = vi.spyOn(x.store, "readValidatedStatusSnapshot");
      const status = await x.service.getDashboardStatus!();
      expect(status).toMatchObject({
        payloadIntegrity: "unchecked",
        hasPublished: true,
        stateVersion: 1,
        generationId: null,
        sourceAgeSeconds: null,
        isStale: null,
        health: "progress",
      });
      expect(JSON.stringify(status)).not.toMatch(
        /sourceFingerprint|resumeCursor|leaseToken|bookingRef|entities|synthetic-only|seqProofs/
      );
      expect(x.f.trace).toHaveLength(1);
      expect(x.f.trace[0]).toMatchObject({
        sql: HQ_PROGRESS_SQL,
        transaction: 0,
      });
      expect(x.f.trace[0].responseBytes).toBeLessThan(6000);
      expect(snapshot).not.toHaveBeenCalled();
      expect(strong).not.toHaveBeenCalled();
      expect(decode).not.toHaveBeenCalled();
      expect(x.reader).not.toHaveBeenCalled();
      expect(x.f.commits.mock.calls).toHaveLength(0);
      expect(saved(x)).toEqual(before);
    }
  );

  it("default progress remains denied at readON; explicit dashboard opt-in cannot work at readOFF", async () => {
    const x = fixture();
    await expect(x.store.readProgressSnapshot!()).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    expect(x.f.trace).toHaveLength(0);
    x.env.HQ_LIVE_READ_ENABLED = "false";
    x.env.HQ_LIVE_SYNC_ENABLED = "true";
    await expect(
      readHqProgressSnapshot(x.f.pool, x.config, { allowReadEnabled: true })
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(x.f.trace).toHaveLength(0);
    expect((await x.service.getDashboardStatus!()).payloadIntegrity).toBe(
      "unchecked"
    );
    expect(x.f.trace).toHaveLength(1);
  });

  it("cheap dashboard never certifies a same-version corrupt chunk; subsequent strong report status denies it", async () => {
    const x = fixture();
    const chunk = x.f.rows.get(x.encoded.chunks[0].id)!;
    const wrapper = JSON.parse(chunk.state);
    const bytes = Buffer.from(wrapper.data, "base64");
    bytes[0] ^= 1;
    wrapper.data = bytes.toString("base64");
    chunk.state = JSON.stringify(wrapper);
    expect(await x.service.getDashboardStatus!()).toMatchObject({
      payloadIntegrity: "unchecked",
      hasPublished: true,
      generationId: null,
    });
    expect(await x.service.getStatus()).toMatchObject({
      health: "needs_attention",
      hasPublished: false,
      lastErrorCode: "INVALID_PERSISTED_STATE",
    });
    await expect(x.service.readPublished()).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });

  it.each(["source", "read-flag"])(
    "denies %s drift during the cheap metadata await",
    async drift => {
      const x = fixture();
      x.f.setAfterHook(sql => {
        if (sql === HQ_PROGRESS_SQL) {
          if (drift === "source") x.env.HQ_ORBIT_REPORTING_API_KEY += "rotated";
          else x.env.HQ_LIVE_READ_ENABLED = "false";
        }
      });
      expect(await x.service.getDashboardStatus!()).toMatchObject({
        health: "needs_attention",
        hasPublished: false,
        lastErrorCode:
          drift === "source" ? "SOURCE_BINDING_CHANGED" : "CONFIG_INVALID",
      });
      expect(x.f.trace).toHaveLength(1);
      expect(x.f.commits.mock.calls).toHaveLength(0);
    }
  );

  it("times out the readON dashboard query once at ten seconds, ignores late data, and never starts strong work", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const x = fixture();
    const before = saved(x);
    let resolve!: (v: any) => void;
    const read = new Promise<any>(yes => {
      resolve = yes;
    });
    const execute = vi
      .spyOn(x.f.pool, "execute")
      .mockImplementation(() => read);
    const connect = vi.spyOn(x.f.pool, "getConnection");
    const decode = vi.spyOn(codec, "decodeHqLiveV2SyncAsync");
    const outcome = x.service.getDashboardStatus!();
    await vi.advanceTimersByTimeAsync(9999);
    expect(execute).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    const status = await outcome;
    expect(status).toMatchObject({
      health: "needs_attention",
      hasPublished: false,
      lastErrorCode: "STORE_UNAVAILABLE",
      readEnabled: true,
    });
    resolve([
      [
        {
          databaseNowMs: x.f.now(),
          controlDatasetId: null,
          syncDatasetId: null,
        },
      ],
    ]);
    await vi.advanceTimersByTimeAsync(60000);
    expect(await outcome).toBe(status);
    expect(execute).toHaveBeenCalledOnce();
    expect(connect).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
    expect(x.reader).not.toHaveBeenCalled();
    expect(saved(x)).toEqual(before);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("strong owned tiny status snapshot", () => {
  it("cold-validates once, returns no entities/cursors, and warm status rereads every exact root/chunk without full-tree clones", async () => {
    const x = fixture();
    const before = saved(x);
    const decode = vi.spyOn(codec, "decodeHqLiveV2SyncAsync");
    const copy = vi.spyOn(ingestion, "cloneHqJsonAsync");
    const validation = vi.spyOn(
      ingestion,
      "validateHqImplementedSyncStateAsync"
    );
    const fullSnapshot = vi.spyOn(x.store, "readSnapshot");
    const tiny = await x.store.readValidatedStatusSnapshot!();
    expect(tiny.sync?.published?.metadata.generationId).toBe(
      publication.published!.metadata.generationId
    );
    expect(JSON.stringify(tiny.sync)).not.toMatch(
      /entities|resumeCursor|seqProofs|canonicalPayload|counts|coverage/
    );
    expect(decode).toHaveBeenCalledOnce();
    expect(copy).not.toHaveBeenCalled();
    const validations = validation.mock.calls.length;
    const from = x.f.trace.length;
    const status = await x.service.getStatus();
    expect(status).toEqual(
      buildHqLiveStatus(
        x.config.status(),
        { control: x.control, sync: publication, databaseNowMs: x.f.now() },
        x.f.now()
      )
    );
    expect(status.payloadIntegrity).toBe("validated");
    expect(fullSnapshot).not.toHaveBeenCalled();
    expect(decode).toHaveBeenCalledOnce();
    expect(copy).not.toHaveBeenCalled();
    expect(validation.mock.calls.length).toBe(validations);
    const reads = x.f.trace.slice(from);
    expect(
      reads.filter(t => t.args[0] === HQ_LIVE_CONTROL_DATASET_ID)
    ).toHaveLength(1);
    expect(
      reads.filter(t => t.args[0] === HQ_LIVE_SYNC_DATASET_ID)
    ).toHaveLength(1);
    expect(
      reads
        .filter(t => t.sql.includes("datasetId IN"))
        .flatMap(t => t.args)
        .sort()
    ).toEqual(
      codec
        .manifestChunkRefs(x.encoded.manifest)
        .map(r => r.id)
        .sort()
    );
    expect(saved(x)).toEqual(before);
    expect(x.reader).not.toHaveBeenCalled();
    tiny.sync!.published!.metadata.generationId = 999;
    tiny.control!.stageStatus = "needs_attention";
    expect(
      (await x.store.readValidatedStatusSnapshot!()).sync!.published!.metadata
        .generationId
    ).toBe(publication.published!.metadata.generationId);
  });

  it("projects owned tiny stage progress with no staged payload or continuation tokens", async () => {
    const x = fixture(staged, false, true);
    const status = await x.service.getValidationStatus!();
    expect(status).toMatchObject({
      payloadIntegrity: "validated",
      hasPublished: false,
      progress: { kind: "backfill", phase: "business" },
    });
    const tiny = await x.store.readValidatedStatusSnapshot!();
    expect(Object.keys(tiny.sync!.stage!).sort()).toEqual([
      "kind",
      "pages",
      "phase",
      "recordsRead",
    ]);
    expect(JSON.stringify(tiny.sync)).not.toMatch(
      /entities|cursor|feedKeys|seqProofs|canonicalPayload/
    );
  });

  it.each([
    "chunk-bytes",
    "chunk-missing",
    "root-hash",
    "root-owner",
    "control",
  ])(
    "warmed strong status denies same-version %s corruption and clears reuse",
    async damage => {
      const x = fixture();
      const decode = vi.spyOn(codec, "decodeHqLiveV2SyncAsync");
      await x.service.getStatus();
      const before = saved(x);
      if (damage === "chunk-bytes")
        x.f.rows.get(x.encoded.chunks[0].id)!.state = "{}";
      if (damage === "chunk-missing") x.f.rows.delete(x.encoded.chunks[0].id);
      if (damage === "root-hash") {
        const row = x.f.rows.get(HQ_LIVE_SYNC_DATASET_ID)!;
        const manifest = JSON.parse(row.state);
        manifest.sha256 = "0".repeat(64);
        row.state = JSON.stringify(manifest);
      }
      if (damage === "root-owner")
        x.f.rows.get(HQ_LIVE_SYNC_DATASET_ID)!.ownerUserId = 47;
      if (damage === "control")
        x.f.rows.get(HQ_LIVE_CONTROL_DATASET_ID)!.mode = "sample";
      expect(await x.service.getStatus()).toMatchObject({
        health: "needs_attention",
        hasPublished: false,
        lastErrorCode: "INVALID_PERSISTED_STATE",
      });
      const calls = decode.mock.calls.length;
      x.f.rows.clear();
      for (const [id, row] of before) x.f.rows.set(id, row);
      expect((await x.service.getStatus()).payloadIntegrity).toBe("validated");
      expect(decode.mock.calls.length).toBe(calls + 1);
    }
  );

  it("final authority denial prevents promotion of a cold candidate and recovery requires a new cold decode", async () => {
    let deny = false;
    const x = fixture(publication, true, false, async () => {
      if (deny) throw new HqLiveError("AUTH_DENIED");
    });
    const before = saved(x);
    const decode = vi.spyOn(codec, "decodeHqLiveV2SyncAsync");
    x.f.setAfterHook(sql => {
      if (sql.startsWith("SELECT CAST")) deny = true;
    });
    expect(await x.service.getStatus()).toMatchObject({
      hasPublished: false,
      lastErrorCode: "AUTH_DENIED",
    });
    expect(decode).toHaveBeenCalledOnce();
    expect(x.f.commits.mock.calls).toHaveLength(0);
    expect(saved(x)).toEqual(before);
    x.f.setAfterHook(null);
    deny = false;
    expect((await x.service.getStatus()).payloadIntegrity).toBe("validated");
    expect(decode).toHaveBeenCalledTimes(2);
  });

  it("strong status fallback still revalidates fixture stores without the tiny capability", async () => {
    const x = fixture();
    const readSnapshot = vi.spyOn(x.store, "readSnapshot");
    x.store.readValidatedStatusSnapshot = undefined;
    const validation = vi.spyOn(
      ingestion,
      "validateHqImplementedSyncStateAsync"
    );
    expect((await x.service.getStatus()).payloadIntegrity).toBe("validated");
    expect(readSnapshot).toHaveBeenCalledOnce();
    expect(validation.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
