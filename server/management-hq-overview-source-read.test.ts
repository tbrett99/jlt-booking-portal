import { beforeAll, describe, expect, it, vi, afterEach } from "vitest";
import { createHash } from "node:crypto";
import {
  createHqImplementedEngine,
  createHqImplementedMemoryStore,
  type HqImplementedSyncState,
} from "./management-hq-ingestion";
import { createHqImplementedSampleReader } from "./management-hq-implemented-fixtures";
import { createHqLiveConfig } from "./management-hq-live-config";
import { createHqLiveService } from "./management-hq-live-service";
import {
  createHqLiveStore,
  HQ_LIVE_CONTROL_DATASET_ID as CONTROL,
  HQ_LIVE_SYNC_DATASET_ID as SYNC,
} from "./management-hq-live-store";
import { encodeHqLiveV2Sync } from "./management-hq-storage-v2";
import { offlineHqV2Pool } from "./management-hq-storage-v2-pool";
import { canonicalHqJson } from "./management-hq-engine";
let publication: HqImplementedSyncState;
beforeAll(async () => {
  const memory = createHqImplementedMemoryStore();
  await createHqImplementedEngine(
    createHqImplementedSampleReader("initial"),
    memory
  ).sync();
  publication = (await memory.readSync())!;
  publication.version = 177;
});
afterEach(() => vi.restoreAllMocks());
function setup(read = true, authority?: () => Promise<void>) {
  const env: NodeJS.ProcessEnv = {
    HQ_LIVE_SYNC_ENABLED: "false",
    HQ_LIVE_READ_ENABLED: "true",
    HQ_ORBIT_REPORTING_BASE_URL:
      "https://offline-synthetic.probe.tld/api/management-hq",
    HQ_ORBIT_REPORTING_API_KEY: "synthetic-only-key-" + "a".repeat(40),
  };
  const current = () => createHqLiveConfig(env);
  const config = {
    status: () => current().status(),
    sourceFingerprint: () => current().sourceFingerprint(),
    authorizeTrigger: () => false,
    createReader: () => {
      throw new Error("Provider forbidden");
    },
  };
  const f = offlineHqV2Pool();
  const encoded = encodeHqLiveV2Sync(publication, config.sourceFingerprint()!);
  const put = (id: string, state: unknown, stateVersion = 1) =>
    f.rows.set(id, {
      datasetId: id,
      mode: "live",
      ownerUserId: 0,
      stateVersion,
      state: typeof state === "string" ? state : JSON.stringify(state),
      updatedAt: new Date(f.now()).toISOString(),
    });
  put(CONTROL, {
    format: "hq-live-control-v1",
    version: 1,
    sourceFingerprint: config.sourceFingerprint(),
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
    stageStatus: "applied",
  });
  put(SYNC, encoded.manifest, 177);
  for (const chunk of encoded.chunks) put(chunk.id, chunk.serialized);
  const store = createHqLiveStore(
    f.pool,
    config,
    authority ? { cooperativeGuard: authority } : {}
  );
  const forbiddenReader = vi.fn(() => {
    throw new Error("No source allowed");
  });
  const service = createHqLiveService({
    config,
    createStore: () => store,
    createReader: forbiddenReader,
  });
  if (!read) env.HQ_LIVE_READ_ENABLED = "false";
  return { env, f, put, encoded, store, service, forbiddenReader };
}
const saved = (f: ReturnType<typeof offlineHqV2Pool>) =>
  [...f.rows].map(([key, value]) => [key, { ...value }]);
describe("strong publication source commitment for overview construction", () => {
  it("returns published-only skeleton and group commitments from the strongly validated manifest", async () => {
    const s = setup();
    const result = await s.store.readOverviewPublication!();
    const hash = (value: unknown) =>
      createHash("sha256").update(canonicalHqJson(value)).digest("hex");
    expect(result?.publishedSkeletonHash).toBe(
      hash(s.encoded.manifest.sync.published)
    );
    expect(result?.publishedGroupsHash).toBe(
      hash(s.encoded.manifest.groups.filter(g => g.part === "published"))
    );
    expect(s.f.trace.every(t => t.sql.startsWith("SELECT"))).toBe(true);
    expect(s.forbiddenReader).not.toHaveBeenCalled();
  });
  it("keeps published commitments stable when only the enclosing sync version advances", async () => {
    const s = setup();
    const before = await s.store.readOverviewPublication!();
    const advanced = structuredClone(publication);
    advanced.version += 1;
    const encoded = encodeHqLiveV2Sync(
      advanced,
      createHqLiveConfig(s.env).sourceFingerprint()!
    );
    s.put(SYNC, encoded.manifest, advanced.version);
    for (const chunk of encoded.chunks) s.put(chunk.id, chunk.serialized);
    const after = await s.service.readOverviewPublication!();
    expect(after?.syncVersion).toBe(178);
    expect(after?.manifestHash).not.toBe(before?.manifestHash);
    expect(after?.publishedSkeletonHash).toMatch(/^[a-f0-9]{64}$/);
    expect(after?.publishedSkeletonHash).toBe(before?.publishedSkeletonHash);
    expect(after?.publishedGroupsHash).toBe(before?.publishedGroupsHash);
    expect(after?.state).toEqual(before?.state);
    expect(s.forbiddenReader).not.toHaveBeenCalled();
  });
  it("changes the published skeleton commitment when publication metadata changes", async () => {
    const s = setup();
    const before = await s.store.readOverviewPublication!();
    const advanced = structuredClone(publication);
    advanced.version += 1;
    advanced.published!.metadata.publishedAt = new Date(
      Date.parse(advanced.published!.metadata.publishedAt) + 1
    ).toISOString();
    const encoded = encodeHqLiveV2Sync(
      advanced,
      createHqLiveConfig(s.env).sourceFingerprint()!
    );
    s.put(SYNC, encoded.manifest, advanced.version);
    for (const chunk of encoded.chunks) s.put(chunk.id, chunk.serialized);
    const after = await s.store.readOverviewPublication!();
    expect(after?.publishedSkeletonHash).toMatch(/^[a-f0-9]{64}$/);
    expect(after?.publishedSkeletonHash).not.toBe(
      before?.publishedSkeletonHash
    );
    expect(after?.publishedGroupsHash).toBe(before?.publishedGroupsHash);
    expect(s.forbiddenReader).not.toHaveBeenCalled();
  });
  it("returns the exact owned publication, container version and fully validated manifest hash", async () => {
    const s = setup(),
      before = saved(s.f);
    const result = await s.store.readOverviewPublication!();
    expect(result?.syncVersion).toBe(177);
    expect(result?.state).toEqual(publication.published);
    expect(result?.state.version).toBe(publication.published?.version);
    expect(result?.manifestHash).toBe(
      createHash("sha256")
        .update(canonicalHqJson(s.encoded.manifest))
        .digest("hex")
    );
    expect(saved(s.f)).toEqual(before);
    expect(s.f.trace.every(t => t.sql.startsWith("SELECT"))).toBe(true);
    expect(s.forbiddenReader).not.toHaveBeenCalled();
  });
  it("service retains the same strong source proof without starting native ingestion", async () => {
    const s = setup();
    const source = await s.service.readOverviewPublication!();
    expect(source?.manifestHash).toMatch(/^[a-f0-9]{64}$/);
    expect(source?.syncVersion).toBe(177);
    expect(s.forbiddenReader).not.toHaveBeenCalled();
  });
  it("read OFF refuses before any saved-state query", async () => {
    const s = setup(false);
    expect(await s.service.readOverviewPublication!()).toBeNull();
    expect(s.f.trace).toHaveLength(0);
    expect(s.forbiddenReader).not.toHaveBeenCalled();
  });
  it("incomplete live settings refuse before SQL", async () => {
    const s = setup();
    s.env.HQ_ORBIT_REPORTING_API_KEY = "";
    await expect(s.service.readOverviewPublication!()).rejects.toMatchObject({
      code: "CONFIG_INCOMPLETE",
    });
    expect(s.f.trace).toHaveLength(0);
  });
  it("mutating returned state never mutates stored state or a later source read", async () => {
    const s = setup();
    const result = await s.store.readOverviewPublication!();
    result!.state.version = 999;
    result!.state.entities = {};
    const next = await s.store.readOverviewPublication!();
    expect(next?.state).toEqual(publication.published);
  });
  it("corrupt immutable chunk bytes cannot produce a proof", async () => {
    const s = setup(),
      row = s.f.rows.get(s.encoded.chunks[0].id)!;
    row.state = '{"invalid":"chunk"}';
    await expect(s.store.readOverviewPublication!()).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
  it("missing chunks cannot produce a proof", async () => {
    const s = setup();
    s.f.rows.delete(s.encoded.chunks[0].id);
    await expect(s.store.readOverviewPublication!()).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
  it("row/container version mismatches cannot produce a proof", async () => {
    const s = setup();
    s.f.rows.get(SYNC)!.stateVersion = 178;
    await expect(s.store.readOverviewPublication!()).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
  it("foreign row owner cannot produce a proof", async () => {
    const s = setup();
    s.f.rows.get(SYNC)!.ownerUserId = 47;
    await expect(s.store.readOverviewPublication!()).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
  it("missing native control with persisted data cannot produce a proof", async () => {
    const s = setup();
    s.f.rows.delete(CONTROL);
    await expect(s.store.readOverviewPublication!()).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
  it("source binding change during a SQL read is refused without writes or source requests", async () => {
    const s = setup();
    const before = saved(s.f);
    s.f.setAfterHook(sql => {
      if (sql.startsWith("SELECT"))
        s.env.HQ_ORBIT_REPORTING_API_KEY =
          "synthetic-rotated-key-" + "b".repeat(40);
    });
    await expect(s.store.readOverviewPublication!()).rejects.toMatchObject({
      code: "SOURCE_BINDING_CHANGED",
    });
    expect(saved(s.f)).toEqual(before);
    expect(s.forbiddenReader).not.toHaveBeenCalled();
  });
  it("fresh authority rejection after SQL refuses the proof and preserves all saved rows", async () => {
    let denied = false;
    const s = setup(true, async () => {
      if (denied) throw new Error("revoked");
    });
    const before = saved(s.f);
    s.f.setAfterHook(() => {
      denied = true;
    });
    await expect(s.store.readOverviewPublication!()).rejects.toThrow();
    expect(saved(s.f)).toEqual(before);
    expect(s.forbiddenReader).not.toHaveBeenCalled();
  });
  it("unsupported legacy inline roots cannot silently use the summary proof shortcut", async () => {
    const s = setup();
    s.put(
      SYNC,
      {
        format: "hq-live-sync-v1",
        sourceFingerprint: createHqLiveConfig(s.env).sourceFingerprint(),
        sync: publication,
      },
      177
    );
    expect(await s.store.readPublished()).toEqual(publication.published);
    expect(await s.store.readOverviewPublication!()).toBeNull();
  });
});
