import { createHash } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { canonicalHqJson } from "./management-hq-engine";
import {
  createHqImplementedEngine,
  createHqImplementedMemoryStore,
  validateHqImplementedSyncState,
  type HqImplementedSyncState,
} from "./management-hq-ingestion";
import { createHqImplementedSampleReader } from "./management-hq-implemented-fixtures";
import {
  createHqLiveConfig,
  type HqLiveConfig,
} from "./management-hq-live-config";
import { createHqLiveService } from "./management-hq-live-service";
import {
  createHqLiveStore,
  HqLiveError,
  HQ_LIVE_CONTROL_DATASET_ID as CONTROL,
  HQ_LIVE_SYNC_DATASET_ID as SYNC,
  parseHqLiveControlRow,
  type HqLiveControl,
  type HqLiveCatchupCapacityRepair,
} from "./management-hq-live-store";
import * as codec from "./management-hq-storage-v2";
import {
  offlineHqV2Pool,
  type HqV2OfflineRow,
} from "./management-hq-storage-v2-pool";

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const MAX_VERSION = 2147483646;
const configFor = (overrides: Record<string, string> = {}) =>
  createHqLiveConfig({
    HQ_LIVE_SYNC_ENABLED: "true",
    HQ_LIVE_READ_ENABLED: "true",
    HQ_ORBIT_REPORTING_BASE_URL:
      "https://offline-synthetic.probe.tld/api/management-hq",
    HQ_ORBIT_REPORTING_API_KEY: "synthetic-key-" + "a".repeat(40),
    HQ_PORTAL_SYNC_TOKEN: "synthetic-token-" + "b".repeat(40),
    ...overrides,
  });
const row = (id: string, state: string, version = 1): HqV2OfflineRow => ({
  datasetId: id,
  state,
  stateVersion: version,
  mode: "live",
  ownerUserId: 0,
  updatedAt: "2026-11-22T11:55:00.000Z",
});
let sparse: HqImplementedSyncState;
beforeAll(async () => {
  const memory = createHqImplementedMemoryStore();
  expect(
    (
      await createHqImplementedEngine(
        createHqImplementedSampleReader("initial"),
        memory
      ).backfill()
    ).status
  ).toBe("applied");
  const state = (await memory.readSync())!;
  const reader = createHqImplementedSampleReader("amended");
  const page = await reader.changes(state.published!.resumeCursor);
  const { ready: _ready, ...metadata } = await reader.status();
  const change = page.items[0];
  const entity = {
    entityType: change.entityType,
    entityId: change.entityId,
    revision: change.revision,
    payload: clone(change.payload),
  };
  state.version = 217;
  state.published!.seqProofs = { "1": "a".repeat(64) };
  const base = state.published!.entities["business:90052"];
  Object.assign(base.entity.payload, {
    offlineExtra: { text: '雪😀é\\"\n', list: [3, null, true] },
  });
  base.canonicalPayload = canonicalHqJson(base.entity);
  state.stage = {
    kind: "catchup",
    phase: "changes",
    basePublishedVersion: state.published!.version,
    storageMode: "sparse-catchup-v1",
    sparseBasePublishedVersion: state.published!.version,
    metadata,
    cursor: "opaque-next/unchanged?x=1",
    pendingResumeCursor: page.resumeCursor,
    entities: {
      "booking:1": {
        entity: entity as any,
        absent: false,
        canonicalPayload: canonicalHqJson(entity),
      },
    },
    seqProofs: {
      "2": createHash("sha256").update(canonicalHqJson(change)).digest("hex"),
    },
    feedKeys: { booking: [], business: [] },
    catalogueKeys: { booking: [], business: [] },
    cursors: [
      "changes:z-first",
      "changes:a-second",
      "changes:opaque-next/unchanged?x=1",
    ],
    pages: 3,
    recordsRead: 7,
    lastSeq: 2,
  };
  validateHqImplementedSyncState(state);
  sparse = state;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// All persisted rows, manifest hashes, chunks and logical states are genuinely
// tiny and fully validated by the REAL codec. Only AFTER successful cold decode
// an explicit test seam substitutes the eligibility evidence dimension. This
// tests the 90% gate without creating a prohibited 120+ MiB fixture or lowering
// any production cap. No test claims these tiny rows really approach capacity.
const realDecode = codec.decodeHqLiveV2Sync;
let evidence: "compact" | "expanded" | "refs" | "below" | "none" = "compact";
function installEvidence() {
  return vi
    .spyOn(codec, "decodeHqLiveV2Sync")
    .mockImplementation((manifest, chunks, fingerprint) => {
      const state = realDecode(manifest, chunks, fingerprint);
      if (evidence === "compact")
        manifest.compactBytes = Math.ceil(
          codec.HQ_LIVE_V2_PRE_CATCHUP_COMPACT_BYTES * 0.9
        );
      if (evidence === "expanded")
        manifest.expandedBytes = Math.ceil(
          codec.HQ_LIVE_V2_PRE_CATCHUP_EXPANDED_BYTES * 0.9
        );
      if (evidence === "refs") {
        // Only the already-decoded in-memory evidence is changed; no subsequent
        // codec/read uses it, and persisted refs/bytes remain genuine and untouched.
        manifest.groups[0].chunks = Array(252).fill(
          manifest.groups[0].chunks[0]
        );
      }
      if (evidence === "below") {
        manifest.compactBytes =
          Math.ceil(codec.HQ_LIVE_V2_PRE_CATCHUP_COMPACT_BYTES * 0.9) - 1;
        manifest.expandedBytes =
          Math.ceil(codec.HQ_LIVE_V2_PRE_CATCHUP_EXPANDED_BYTES * 0.9) - 1;
      }
      return state;
    });
}
type Point = "connection" | "begin" | "commit";
function fixture(state = sparse, near = true) {
  const db = offlineHqV2Pool();
  let current = configFor();
  const config: HqLiveConfig = {
    status: () => current.status(),
    sourceFingerprint: () => current.sourceFingerprint(),
    authorizeTrigger: token => current.authorizeTrigger(token),
    createReader: vi.fn(() => {
      throw new Error("source forbidden");
    }),
  };
  const initial: HqLiveControl = {
    format: "hq-live-control-v1",
    version: 71,
    sourceFingerprint: current.sourceFingerprint()!,
    fencingNumber: 9,
    leaseToken: null,
    leaseExpiresAtMs: null,
    leaseHardExpiresAtMs: null,
    nextDueAtMs: db.now() - 1000,
    consecutiveFailures: 3,
    lastAttemptAtMs: db.now() - 10000,
    lastSuccessAtMs: db.now() - 20000,
    lastPublishAtMs: db.now() - 30000,
    lastErrorCode: "STATE_BYTE_CAP_EXCEEDED",
    stageStatus: "needs_attention",
    initialRecovery: {
      format: "empty-initial-recovery-v1",
      atMs: db.now() - 50000,
      fromControlVersion: 3,
      previousErrorCode: "INVALID_SEMANTICS",
      previousAttemptAtMs: db.now() - 60000,
    },
  };
  db.rows.set(CONTROL, row(CONTROL, JSON.stringify(initial), initial.version));
  const encoded = codec.encodeHqLiveV2Sync(state, initial.sourceFingerprint);
  db.rows.set(
    SYNC,
    row(SYNC, " \n" + JSON.stringify(encoded.manifest) + "\n ", state.version)
  );
  for (const chunk of encoded.chunks) {
    const reversed = Object.fromEntries(
      Object.entries(JSON.parse(chunk.serialized)).reverse()
    );
    db.rows.set(
      chunk.id,
      row(chunk.id, " \n" + JSON.stringify(reversed, null, 2) + "\n ")
    );
  }
  db.rows.set("sample-sync:47", {
    ...row("sample-sync:47", "unrelated sample bytes"),
    mode: "sample",
    ownerUserId: 47,
  });
  const orphan = "live:company:orbit:v2:chunk:" + "f".repeat(64);
  db.rows.set(orphan, row(orphan, "unreferenced orphan bytes"));
  const hooks: Partial<Record<Point, () => void | Promise<void>>> = {};
  const get = db.pool.getConnection.bind(db.pool);
  const connectionSpy = vi
    .spyOn(db.pool, "getConnection")
    .mockImplementation(async () => {
      const c = await get();
      await hooks.connection?.();
      const begin = c.beginTransaction.bind(c),
        commit = c.commit.bind(c);
      c.beginTransaction = async () => {
        await begin();
        await hooks.begin?.();
      };
      c.commit = async () => {
        await hooks.commit?.();
        await commit();
      };
      return c;
    });
  const store = createHqLiveStore(db.pool, config);
  const authority = vi.fn(async () => {});
  if (near && !vi.isMockFunction(codec.decodeHqLiveV2Sync)) {
    evidence = "compact";
    installEvidence();
  }
  return {
    ...db,
    initial,
    config,
    store,
    authority,
    orphan,
    hooks,
    connectionSpy,
    repair: (cv = 71, sv = state.version, guard = authority) =>
      store.repairCatchupCapacity!(cv, sv, guard),
    control: (): HqLiveControl => JSON.parse(db.rows.get(CONTROL)!.state),
    patchControl: (patch: Partial<HqLiveControl>) => {
      const r = db.rows.get(CONTROL)!,
        c = { ...JSON.parse(r.state), ...patch };
      r.stateVersion = c.version;
      r.state = JSON.stringify(c);
    },
    changeConfig: (replacement: HqLiveConfig) => {
      current = replacement;
    },
  };
}
const saved = (f: ReturnType<typeof fixture>) => clone([...f.rows]);
const writes = (f: ReturnType<typeof fixture>) =>
  f.trace.filter(t => /^(INSERT|UPDATE|DELETE)/.test(t.sql));
function onlyControl(f: ReturnType<typeof fixture>) {
  expect(f.config.createReader).not.toHaveBeenCalled();
  for (const t of f.trace) {
    expect(t.sql).not.toMatch(
      /\b(?:INSERT|DELETE|REPLACE|LIKE|REGEXP|CREATE|ALTER|DROP|TRUNCATE)\b/
    );
    if (t.sql.startsWith("UPDATE")) expect(t.args[2]).toBe(CONTROL);
    if (t.sql.includes("datasetId IN")) {
      expect(t.args.length).toBeLessThanOrEqual(4);
      expect(t.sql).toContain("FOR UPDATE");
    }
  }
}
async function unchanged(
  f: ReturnType<typeof fixture>,
  status: string,
  cv = 71,
  sv = 217
) {
  const before = saved(f),
    count = writes(f).length;
  expect(await f.repair(cv, sv)).toBe(status);
  expect(saved(f)).toEqual(before);
  expect(writes(f)).toHaveLength(count);
  onlyControl(f);
}
async function errorUnchanged(
  f: ReturnType<typeof fixture>,
  code: string,
  cv = 71,
  sv = 217
) {
  const before = saved(f),
    commits = f.commits.mock.calls.length;
  await expect(f.repair(cv, sv)).rejects.toMatchObject({ code });
  expect(saved(f)).toEqual(before);
  expect(f.commits.mock.calls.length).toBe(commits);
  onlyControl(f);
}
const marker = (
  f: ReturnType<typeof fixture>
): HqLiveCatchupCapacityRepair => ({
  format: "sparse-catchup-capacity-repair-v1",
  atMs: f.now(),
  fromControlVersion: 71,
  syncVersion: 217,
  previousErrorCode: "STATE_BYTE_CAP_EXCEEDED",
  previousAttemptAtMs: f.initial.lastAttemptAtMs!,
  previousConsecutiveFailures: 3,
  pages: sparse.stage!.pages,
  recordsRead: sparse.stage!.recordsRead,
});

describe("protected sparse catchup capacity repair: control-only offline SQL", () => {
  it("native service resumes exact saved cursor after one repair, publishes, honors due then completes an empty catchup", async () => {
    const f = fixture(),
      before = saved(f);
    const reader = createHqImplementedSampleReader("amended");
    const metadata = clone(sparse.stage!.metadata!);
    const savedCursor = sparse.stage!.cursor!;
    const checkpoint = sparse.stage!.pendingResumeCursor!;
    const changes = vi.fn(async (cursor: string) => {
      expect(cursor).toBe(
        changes.mock.calls.length === 1 ? savedCursor : checkpoint
      );
      return {
        ...clone(metadata),
        entityType: "mixed" as const,
        items: [],
        nextCursor: null,
        resumeCursor: checkpoint,
        complete: true,
        checkpointInstructions:
          "Commit only after the complete aggregate is durably applied.",
      };
    });
    const source = {
      status: vi.fn(async () => ({ ...clone(metadata), ready: true })),
      capabilities: vi.fn(() => reader.capabilities()),
      changes,
      bookings: vi.fn(async () => {
        throw new Error("backfill forbidden");
      }),
      businessMappings: vi.fn(async () => {
        throw new Error("backfill forbidden");
      }),
      catalogue: vi.fn(async () => {
        throw new Error("backfill forbidden");
      }),
    };
    const createReader = vi.fn(() => source);
    const service = createHqLiveService({
      config: f.config,
      createStore: () => f.store,
      createReader,
      now: f.now,
    });
    expect(await service.invoke()).toEqual({
      status: "needs_attention",
      errorCode: "STATE_BYTE_CAP_EXCEEDED",
    });
    expect(createReader).not.toHaveBeenCalled();
    expect(saved(f)).toEqual(before);
    expect(await f.repair()).toBe("repaired");
    expect(saved(f).filter(([id]) => id !== CONTROL)).toEqual(
      before.filter(([id]) => id !== CONTROL)
    );
    const audit = clone(f.control().catchupCapacityRepair);
    expect(await service.invoke()).toEqual({ status: "applied" });
    const applied = (await f.store.readSnapshot()).sync!;
    expect(applied.stage).toBeNull();
    expect(applied.published!.version).toBe(sparse.published!.version + 1);
    expect(applied.published!.resumeCursor).toBe(checkpoint);
    expect(applied.published!.entities).toEqual({
      ...sparse.published!.entities,
      ...sparse.stage!.entities,
    });
    expect(applied.published!.seqProofs).toEqual({
      ...sparse.published!.seqProofs,
      ...sparse.stage!.seqProofs,
    });
    for (const record of Object.values(applied.published!.entities))
      expect(record.canonicalPayload).toBe(canonicalHqJson(record.entity));
    expect(f.control().catchupCapacityRepair).toEqual(audit);
    expect(f.control().consecutiveFailures).toBe(0);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(await service.invoke()).toEqual({ status: "notdue" });
    expect(changes).toHaveBeenCalledTimes(1);
    expect(createReader).toHaveBeenCalledTimes(1);
    f.advance(f.control().nextDueAtMs - f.now());
    expect(await service.invoke()).toEqual({ status: "applied" });
    expect(changes).toHaveBeenCalledTimes(2);
    expect((await f.store.readSnapshot()).sync!.stage).toBeNull();
    for (const call of [
      source.bookings,
      source.businessMappings,
      source.catalogue,
    ])
      expect(call).not.toHaveBeenCalled();
  });
  it("one control CAS preserves every sync/root/chunk/sample/orphan byte and all progress/cursors/history", async () => {
    const f = fixture(),
      before = saved(f);
    const network = vi.fn(() => {
      throw new Error("network forbidden");
    });
    vi.stubGlobal("fetch", network);
    const encode = vi.spyOn(codec, "encodeHqLiveV2SyncAsync");
    expect(await f.repair()).toBe("repaired");
    expect(f.control()).toEqual({
      ...f.initial,
      version: 72,
      fencingNumber: 10,
      stageStatus: "progress",
      lastErrorCode: null,
      catchupCapacityRepair: marker(f),
    });
    expect(saved(f).filter(([id]) => id !== CONTROL)).toEqual(
      before.filter(([id]) => id !== CONTROL)
    );
    expect(encode).toHaveBeenCalledOnce();
    expect(encode.mock.calls[0][0]).toEqual(sparse);
    expect(writes(f)).toHaveLength(1);
    expect(writes(f)[0].args[3]).toBe(71);
    expect(f.trace[0].args).toEqual([CONTROL]);
    expect(f.trace[0].sql).toContain("FOR UPDATE");
    expect(f.trace[1].sql).toMatch(/^SELECT CAST/);
    expect(network).not.toHaveBeenCalled();
    onlyControl(f);
    expect(
      (await createHqLiveStore(f.pool, f.config).readSnapshot()).sync
    ).toEqual(sparse);
  });
  it.each(["compact", "expanded", "refs"] as const)(
    "accepts exact 90%% prior-profile %s evidence",
    async kind => {
      const f = fixture();
      evidence = kind;
      expect(await f.repair()).toBe("repaired");
      onlyControl(f);
    }
  );
  it("refuses genuinely small states and all dimensions one unit below prior 90% thresholds", async () => {
    await unchanged(fixture(sparse, false), "not_repairable");
    const f = fixture();
    evidence = "below";
    await unchanged(f, "not_repairable");
  });
  it("concurrent one winner, stale observation and later attention replay cannot recover again", async () => {
    const f = fixture();
    expect((await Promise.all([f.repair(), f.repair()])).sort()).toEqual([
      "not_repairable",
      "repaired",
    ]);
    const audit = f.control().catchupCapacityRepair;
    await unchanged(f, "not_repairable");
    f.patchControl({
      version: 73,
      stageStatus: "needs_attention",
      lastErrorCode: "STATE_BYTE_CAP_EXCEEDED",
    });
    await unchanged(f, "not_repairable", 73);
    expect(f.control().catchupCapacityRepair).toEqual(audit);
  });
  it("independently cold decodes root and every chunk after a warm read", async () => {
    const f = fixture();
    await f.store.readSnapshot();
    const cold = vi.mocked(codec.decodeHqLiveV2Sync);
    cold.mockClear();
    const warm = vi.spyOn(codec, "decodeHqLiveV2SyncAsync");
    expect(await f.repair()).toBe("repaired");
    expect(cold).toHaveBeenCalledOnce();
    expect(warm).not.toHaveBeenCalled();
  });
  it.each(["changes", "finish"] as const)(
    "accepts %s with exact progress and zero due preserved",
    async phase => {
      const state = clone(sparse);
      state.stage!.phase = phase;
      if (phase === "finish") {
        state.stage!.cursor = null;
        state.stage!.pages++;
      }
      const f = fixture(state);
      f.patchControl({ nextDueAtMs: 0 });
      const before = saved(f);
      expect(await f.repair()).toBe("repaired");
      expect(f.control().nextDueAtMs).toBe(0);
      expect(saved(f).filter(([id]) => id !== CONTROL)).toEqual(
        before.filter(([id]) => id !== CONTROL)
      );
    }
  );
  it.each(["active", "expired", "equal"])(
    "never clears a %s nonnull lease",
    async kind => {
      const f = fixture();
      f.patchControl({
        leaseToken: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        lastAttemptAtMs: f.now() - 1000,
        leaseExpiresAtMs:
          f.now() + (kind === "active" ? 1000 : kind === "equal" ? 0 : -1),
        leaseHardExpiresAtMs: f.now() + 90000,
      });
      await unchanged(f, kind === "active" ? "busy" : "not_repairable");
    }
  );
  it.each([
    { stageStatus: "progress" },
    { lastErrorCode: "INVALID_PERSISTED_STATE" },
    { lastErrorCode: null },
    { consecutiveFailures: 0 },
    { lastAttemptAtMs: null },
    { lastSuccessAtMs: null },
    { lastPublishAtMs: null },
  ] satisfies Partial<HqLiveControl>[])(
    "refuses wrong attention/history predicate %j",
    async patch => {
      const f = fixture();
      f.patchControl(patch);
      await unchanged(f, "not_repairable");
    }
  );
  it("refuses observation mismatches, invalid revisions and missing rows without initialization", async () => {
    for (const [cv, sv] of [
      [70, 217],
      [71, 216],
      [72, 217],
      [71, 218],
      [0, 217],
      [71, NaN],
      [NaN, 217],
      [71, MAX_VERSION + 1],
    ]) {
      const f = fixture();
      await unchanged(f, "not_repairable", cv, sv);
      if (
        !Number.isInteger(cv) ||
        !Number.isInteger(sv) ||
        cv < 1 ||
        sv > MAX_VERSION
      )
        expect(f.connectionSpy).not.toHaveBeenCalled();
    }
    for (const id of [CONTROL, SYNC]) {
      const f = fixture();
      f.rows.delete(id);
      await unchanged(f, "not_repairable");
    }
  });
  it.each(["legacy", "empty-publication", "no-stage", "no-progress"])(
    "refuses valid %s without writes",
    async kind => {
      const state = clone(sparse);
      if (kind === "legacy") {
        delete state.stage!.storageMode;
        delete state.stage!.sparseBasePublishedVersion;
        state.stage!.entities = {
          ...state.published!.entities,
          ...state.stage!.entities,
        };
        state.stage!.seqProofs = {
          ...state.published!.seqProofs,
          ...state.stage!.seqProofs,
        };
      }
      if (kind === "empty-publication") state.published!.entities = {};
      if (kind === "no-stage") state.stage = null;
      if (kind === "no-progress") {
        state.stage!.recordsRead = 0;
        state.stage!.lastSeq = null;
        state.stage!.entities = {};
        state.stage!.seqProofs = {};
      }
      validateHqImplementedSyncState(state);
      await unchanged(fixture(state), "not_repairable");
    }
  );
  it("honors due at fresh postread DB time and refuses expired metadata", async () => {
    const future = fixture();
    future.patchControl({ nextDueAtMs: future.now() + 1 });
    await unchanged(future, "notdue");
    const waited = fixture();
    const due = waited.now() + 10000;
    waited.patchControl({ nextDueAtMs: due });
    let moved = false;
    waited.setAfterHook(sql => {
      if (!moved && sql.includes("datasetId IN")) {
        moved = true;
        waited.advance(10000);
      }
    });
    expect(await waited.repair()).toBe("repaired");
    expect(waited.control().nextDueAtMs).toBe(due);
    expect(waited.control().catchupCapacityRepair!.atMs).toBe(waited.now());
    const expired = fixture();
    expired.setAfterHook(sql => {
      if (sql.includes("datasetId IN"))
        expired.advance(Date.parse("2100-01-01") - expired.now());
    });
    await unchanged(expired, "not_repairable");
  });
  it.each(["encode", "control", "precommit"])(
    "expiry after %s rolls back every byte and audit",
    async point => {
      const f = fixture(),
        before = saved(f);
      if (point === "encode") {
        const original = codec.encodeHqLiveV2SyncAsync;
        vi.spyOn(codec, "encodeHqLiveV2SyncAsync").mockImplementation(
          async (...args) => {
            const encoded = await original(...args);
            f.advance(Date.parse("2100-01-01") - f.now());
            return encoded;
          }
        );
      } else {
        let updated = false;
        f.setAfterHook((sql, args) => {
          if (sql.startsWith("UPDATE") && args[2] === CONTROL) {
            updated = true;
            if (point === "control")
              f.advance(Date.parse("2100-01-01") - f.now());
          } else if (
            point === "precommit" &&
            updated &&
            sql.startsWith("SELECT CAST")
          )
            f.advance(Date.parse("2100-01-01") - f.now());
        });
      }
      expect(await f.repair()).toBe("not_repairable");
      expect(saved(f)).toEqual(before);
      expect(f.commits.mock.calls).toHaveLength(0);
      expect(f.rollbacks.mock.calls).toHaveLength(1);
    }
  );
  it("typed final-codec capacity refusal writes nothing; provider text cannot spoof that type", async () => {
    const encoder = vi
      .spyOn(codec, "encodeHqLiveV2SyncAsync")
      .mockRejectedValueOnce(new codec.HqV2CapacityError("refs", 576, 577));
    await unchanged(fixture(), "not_repairable");
    encoder.mockRejectedValueOnce(new Error("HQ_V2_CAPACITY_EXCEEDED"));
    await errorUnchanged(fixture(), "INVALID_PERSISTED_STATE");
  });
  it.each([
    "root-json",
    "root-version",
    "root-hash",
    "root-binding",
    "missing-chunk",
    "chunk-hash",
    "chunk-mode",
    "chunk-extra",
    "sparse-pin",
  ])("corrupt %s cannot be repaired", async kind => {
    const f = fixture(),
      root = f.rows.get(SYNC)!,
      manifest = JSON.parse(root.state) as codec.HqV2Manifest;
    const ref = codec.manifestChunkRefs(manifest)[0],
      chunk = f.rows.get(ref.id)!;
    if (kind === "root-json") root.state = "{broken";
    if (kind === "root-version") root.stateVersion++;
    if (kind === "root-hash") manifest.sha256 = "0".repeat(64);
    if (kind === "root-binding") manifest.sourceFingerprint = "b".repeat(64);
    if (kind === "sparse-pin")
      manifest.sync.stage!.sparseBasePublishedVersion = 99;
    if (kind === "missing-chunk") f.rows.delete(ref.id);
    if (kind === "chunk-mode") chunk.mode = "sample";
    if (kind === "chunk-hash" || kind === "chunk-extra") {
      const value = JSON.parse(chunk.state);
      if (kind === "chunk-hash") value.sha256 = "0".repeat(64);
      else value.extra = true;
      chunk.state = JSON.stringify(value);
    }
    if (kind !== "root-json") root.state = JSON.stringify(manifest);
    await errorUnchanged(
      f,
      kind === "root-binding"
        ? "SOURCE_BINDING_CHANGED"
        : "INVALID_PERSISTED_STATE"
    );
    expect(writes(f)).toHaveLength(0);
  });
  it("zero control CAS rolls back and never promotes audit", async () => {
    const f = fixture();
    f.setHook((sql, args, draft) => {
      if (sql.startsWith("UPDATE")) draft.get(args[2])!.stateVersion++;
    });
    await errorUnchanged(f, "LEASE_LOST");
    expect(f.rollbacks.mock.calls).toHaveLength(1);
  });
  it("actual post-control UPDATE parent denial rolls back every byte", async () => {
    const f = fixture();
    let denied = false;
    f.setAfterHook(sql => {
      if (sql.startsWith("UPDATE")) denied = true;
    });
    f.authority.mockImplementation(async () => {
      if (denied) throw new HqLiveError("AUTH_DENIED");
    });
    await errorUnchanged(f, "AUTH_DENIED");
    expect(writes(f)).toHaveLength(1);
  });
  it.each([
    "connection",
    "begin",
    "lock",
    "clock",
    "root",
    "chunk",
    "control-update",
  ])("fresh post-%s config denial latches through restoration", async point => {
    const f = fixture();
    let drift = false,
      refreshed = 0;
    const change = () => {
      drift = true;
      f.changeConfig(configFor({ HQ_LIVE_READ_ENABLED: "false" }));
    };
    f.authority.mockImplementation(async () => {
      if (drift) {
        refreshed++;
        f.changeConfig(configFor());
        drift = false;
      }
    });
    if (point === "connection" || point === "begin") f.hooks[point] = change;
    else
      f.setAfterHook((sql, args) => {
        if (
          (point === "lock" && args[0] === CONTROL) ||
          (point === "clock" && sql.startsWith("SELECT CAST")) ||
          (point === "root" && args[0] === SYNC) ||
          (point === "chunk" && sql.includes("datasetId IN")) ||
          (point === "control-update" && sql.startsWith("UPDATE"))
        )
          change();
      });
    await errorUnchanged(f, "CONFIG_INVALID");
    expect(refreshed).toBe(1);
  });
  it.each(["connection", "begin", "root", "chunk", "control-update", "commit"])(
    "rejected %s await refreshes authority then rolls back",
    async point => {
      const f = fixture();
      let failed = false,
        refreshed = 0;
      f.authority.mockImplementation(async () => {
        if (failed) {
          refreshed++;
          throw new HqLiveError("AUTH_DENIED");
        }
      });
      const reject = () => {
        failed = true;
        throw new Error("SECRET rejected SQL");
      };
      if (point === "connection" || point === "begin" || point === "commit")
        f.hooks[point] = reject;
      else
        f.setHook((sql, args) => {
          if (
            (point === "root" && args[0] === SYNC) ||
            (point === "chunk" && sql.includes("datasetId IN")) ||
            (point === "control-update" && sql.startsWith("UPDATE"))
          )
            reject();
        });
      await errorUnchanged(f, "AUTH_DENIED");
      expect(refreshed).toBe(1);
    }
  );
  it("encoder CPU checkpoint denial is permanent and precedes every mutation", async () => {
    const f = fixture();
    let checkpointReached = false;
    vi.spyOn(codec, "encodeHqLiveV2SyncAsync").mockImplementation(
      async (_state, _fingerprint, checkpoint) => {
        checkpointReached = true;
        // Force a real quota-driven handoff, not one arbitrary codec fragment.
        for (let index = 0; index < 8192; index++) await checkpoint();
        throw new Error("must not resume");
      }
    );
    f.authority.mockImplementation(async () => {
      if (checkpointReached) throw new HqLiveError("AUTH_DENIED");
    });
    await errorUnchanged(f, "AUTH_DENIED");
    expect(writes(f)).toHaveLength(0);
  });
  it("bounds fresh authority during many codec fragments instead of querying twice per fragment", async () => {
    const f = fixture();
    const original = codec.encodeHqLiveV2SyncAsync;
    let encoderAuthorityCalls = 0;
    vi.spyOn(codec, "encodeHqLiveV2SyncAsync").mockImplementation(
      async (state, fingerprint, checkpoint) => {
        const before = f.authority.mock.calls.length;
        for (let index = 0; index < 65536; index++) await checkpoint();
        encoderAuthorityCalls = f.authority.mock.calls.length - before;
        return original(state, fingerprint, checkpoint);
      }
    );
    expect(await f.repair()).toBe("repaired");
    expect(encoderAuthorityCalls).toBeGreaterThanOrEqual(1);
    expect(encoderAuthorityCalls).toBeLessThan(100);
    expect(writes(f)).toHaveLength(1);
  });
  it.each([
    { HQ_LIVE_READ_ENABLED: "false" },
    { HQ_LIVE_SYNC_ENABLED: "false" },
    { HQ_LIVE_INTERVAL_SECONDS: "1" },
  ])("requires strict sync-on/read-on %j before SQL", async overrides => {
    const f = fixture();
    f.changeConfig(configFor(overrides));
    await errorUnchanged(f, "CONFIG_INVALID");
    expect(f.authority).toHaveBeenCalledOnce();
    expect(f.connectionSpy).not.toHaveBeenCalled();
  });
  it("requires authority, sanitizes unsafe errors and binds original configuration", async () => {
    const absent = fixture();
    await expect(
      absent.store.repairCatchupCapacity!(71, 217, undefined as any)
    ).rejects.toMatchObject({ code: "AUTH_DENIED" });
    expect(absent.connectionSpy).not.toHaveBeenCalled();
    const unsafe = fixture();
    unsafe.authority.mockRejectedValue(new Error("SECRET provider text"));
    await errorUnchanged(unsafe, "AUTH_DENIED");
    const foreign = fixture();
    foreign.changeConfig(
      configFor({ HQ_ORBIT_REPORTING_API_KEY: "changed-key-" + "z".repeat(40) })
    );
    await errorUnchanged(foreign, "SOURCE_BINDING_CHANGED");
    const during = fixture();
    let updated = false;
    during.setAfterHook(sql => {
      if (sql.startsWith("UPDATE")) {
        updated = true;
        during.changeConfig(
          configFor({
            HQ_ORBIT_REPORTING_API_KEY: "changed-key-" + "z".repeat(40),
          })
        );
      }
    });
    during.authority.mockImplementation(async () => {
      if (updated) during.changeConfig(configFor());
    });
    await errorUnchanged(during, "SOURCE_BINDING_CHANGED");
  });
  it.each(["version", "fence"])(
    "retains native %s exhaustion rollback",
    async kind => {
      const f = fixture();
      f.patchControl(
        kind === "version"
          ? { version: MAX_VERSION }
          : { fencingNumber: MAX_VERSION }
      );
      await errorUnchanged(
        f,
        "VERSION_EXHAUSTED",
        kind === "version" ? MAX_VERSION : 71
      );
      expect(writes(f)).toHaveLength(0);
    }
  );
  it("strict control allowlist and exact audit grammar reject corruption and permit future reads", async () => {
    const f = fixture(),
      valid = { ...marker(f), fromControlVersion: 70 };
    const invalid: unknown[] = [
      null,
      {},
      [],
      { ...valid, extra: true },
      { ...valid, format: "wrong" },
      { ...valid, previousErrorCode: "INVALID_PERSISTED_STATE" },
    ];
    for (const key of Object.keys(valid)) {
      const missing = { ...valid } as any;
      delete missing[key];
      invalid.push(missing);
    }
    for (const key of [
      "atMs",
      "fromControlVersion",
      "syncVersion",
      "previousAttemptAtMs",
      "previousConsecutiveFailures",
      "pages",
      "recordsRead",
    ]) {
      for (const value of [0, -1, 1.5, "1", null, Number.MAX_SAFE_INTEGER + 1])
        invalid.push({ ...valid, [key]: value });
    }
    invalid.push(
      { ...valid, fromControlVersion: 71 },
      { ...valid, syncVersion: MAX_VERSION + 1 },
      { ...valid, pages: 1001 },
      { ...valid, recordsRead: 100001 }
    );
    for (const value of invalid)
      expect(() =>
        parseHqLiveControlRow(
          row(
            CONTROL,
            JSON.stringify({ ...f.initial, catchupCapacityRepair: value }),
            71
          ) as any
        )
      ).toThrow("INVALID_PERSISTED_STATE");
    expect(() =>
      parseHqLiveControlRow(
        row(CONTROL, JSON.stringify({ ...f.initial, unknown: true }), 71) as any
      )
    ).toThrow("INVALID_PERSISTED_STATE");
    f.patchControl({ catchupCapacityRepair: valid });
    await unchanged(f, "not_repairable");
    expect(
      (await f.store.readSnapshot()).control!.catchupCapacityRepair
    ).toEqual(valid);
  });
  it("ordinary acquire remains stopped and reports only the same locked control's safe error", async () => {
    const f = fixture(sparse, false),
      before = saved(f);
    expect(await f.store.acquire()).toEqual({
      status: "needs_attention",
      errorCode: "STATE_BYTE_CAP_EXCEEDED",
    });
    expect(saved(f)).toEqual(before);
    f.patchControl({ lastErrorCode: null });
    expect(await f.store.acquire()).toEqual({ status: "needs_attention" });
    f.patchControl({ lastErrorCode: "unsafe-code" as any });
    await expect(f.store.acquire()).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
  });
});
