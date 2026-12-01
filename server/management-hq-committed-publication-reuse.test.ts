import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { canonicalHqJson } from "./management-hq-engine";
import { createHqLiveConfig } from "./management-hq-live-config";
import * as cooperation from "./management-hq-cooperative";
import * as ingestion from "./management-hq-ingestion";
import {
  createHqImplementedEngine,
  createHqImplementedMemoryStore,
  type HqImplementedSyncState,
} from "./management-hq-ingestion";
import { createHqImplementedSampleReader } from "./management-hq-implemented-fixtures";
import {
  createHqLiveStore,
  HqLiveError,
  HQ_LIVE_CONTROL_DATASET_ID,
  HQ_LIVE_SYNC_DATASET_ID,
} from "./management-hq-live-store";
import * as codec from "./management-hq-storage-v2";
import {
  offlineHqV2Pool,
  type HqV2OfflineRow,
} from "./management-hq-storage-v2-pool";
import { validateHqWireEntity } from "./management-hq-wire-contract";

// Tiny real-engine snapshots, genuine V2 rows and the offline bounded SQL model.
// No provider, network, database, environment mutation or performance claim.
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const digest = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
const configuration = () =>
  createHqLiveConfig({
    HQ_LIVE_SYNC_ENABLED: "true",
    HQ_LIVE_READ_ENABLED: "false",
    HQ_ORBIT_REPORTING_BASE_URL:
      "https://offline-synthetic.probe.tld/api/management-hq",
    HQ_ORBIT_REPORTING_API_KEY: "synthetic-only-key-" + "a".repeat(40),
    HQ_PORTAL_SYNC_TOKEN: "synthetic-only-token-" + "b".repeat(40),
  });
const row = (
  datasetId: string,
  state: string,
  version = 1
): HqV2OfflineRow => ({
  datasetId,
  state,
  mode: "live",
  ownerUserId: 0,
  stateVersion: version,
  updatedAt: "2026-11-22T12:00:00.000Z",
});
type Options = NonNullable<Parameters<typeof createHqLiveStore>[2]>;
let initialPages: HqImplementedSyncState[];
let published: HqImplementedSyncState;
let catchupPages: HqImplementedSyncState[];
beforeAll(async () => {
  const memory = createHqImplementedMemoryStore();
  const recorded: HqImplementedSyncState[] = [];
  const observed = {
    readSync: () => memory.readSync(),
    async compareAndSwapSync(
      expected: number | null,
      next: HqImplementedSyncState
    ) {
      const result = await memory.compareAndSwapSync(expected, next);
      if (result) recorded.push(clone(next));
      return result;
    },
  };
  expect(
    (
      await createHqImplementedEngine(
        createHqImplementedSampleReader("initial"),
        observed
      ).backfill()
    ).status
  ).toBe("applied");
  initialPages = recorded.splice(0);
  published = initialPages.pop()!;
  expect(
    (
      await createHqImplementedEngine(
        createHqImplementedSampleReader("amended"),
        observed
      ).catchup()
    ).status
  ).toBe("applied");
  catchupPages = recorded;
  expect(catchupPages).toHaveLength(2);
  expect(catchupPages[0].stage!.storageMode).toBe("sparse-catchup-v1");
  expect(Object.keys(catchupPages[0].stage!.entities)).toHaveLength(1);
  expect(catchupPages.at(-1)!.stage).toBeNull();
  expect(Object.keys(published.published!.entities)).toHaveLength(2);
});
afterEach(() => vi.restoreAllMocks());

async function seed(state = published, options: Options = {}) {
  const fixture = offlineHqV2Pool();
  const config = { ...configuration() };
  const acquired = await createHqLiveStore(fixture.pool, config).acquire();
  if (acquired.status !== "acquired") throw new Error("offline lease required");
  const lease = acquired.lease;
  const encoded = codec.encodeHqLiveV2Sync(state, lease.sourceFingerprint);
  fixture.rows.set(
    HQ_LIVE_SYNC_DATASET_ID,
    row(
      HQ_LIVE_SYNC_DATASET_ID,
      JSON.stringify(encoded.manifest),
      state.version
    )
  );
  for (const chunk of encoded.chunks)
    fixture.rows.set(chunk.id, row(chunk.id, chunk.serialized));
  const request = (overrides: Options = {}) => {
    const store = createHqLiveStore(fixture.pool, config, {
      reuseCommittedPublicationWrites: true,
      cooperativeGuard: async () => {},
      cooperativeYieldGuard: async () => {},
      ...options,
      ...overrides,
    });
    return { store, fenced: store.fencedSyncStore(lease) };
  };
  return { fixture, config, lease, encoded, request };
}
const savedRows = (fixture: ReturnType<typeof offlineHqV2Pool>) =>
  clone([...fixture.rows]);
const root = (fixture: ReturnType<typeof offlineHqV2Pool>) =>
  fixture.rows.get(HQ_LIVE_SYNC_DATASET_ID)!;
const decodeSpy = () => vi.spyOn(codec, "decodeHqLiveV2SyncAsync");
const rootUpdate = (sql: string, args: any[]) =>
  sql.startsWith("UPDATE") && args[2] === HQ_LIVE_SYNC_DATASET_ID;
const exactCpuSeam = () =>
  vi
    .spyOn(cooperation, "createHqCpuCheckpoint")
    .mockImplementation(guard => async () => {
      await guard?.();
    });

describe("store-local committed publication write reuse, tiny offline V2 fixture", () => {
  it("avoids the cold decode after each successful sparse page CAS and completion only when explicitly enabled", async () => {
    const run = async (enabled: boolean) => {
      const seeded = await seed();
      const { store, fenced } = seeded.request({
        reuseCommittedPublicationWrites: enabled,
      });
      const decode = decodeSpy();
      expect(await fenced.readSync()).toEqual(published);
      for (const next of catchupPages) {
        expect(
          await fenced.compareAndSwapSync(next.version - 1, clone(next))
        ).toBe(true);
        expect(await fenced.readSync()).toEqual(next);
      }
      await store.complete(seeded.lease, {
        status: "applied",
        delaySeconds: 0,
      });
      const count = decode.mock.calls.length;
      decode.mockRestore();
      return count;
    };
    expect(await run(false)).toBe(1 + catchupPages.length);
    expect(await run(true)).toBe(1);
  });
});

// Rehash every physical/logical commitment at the SAME version; only the actual
// wire entity semantics fail. A root/version/hash-only hit must not accept this.
function invalidatePublishedSemantics(
  seeded: Awaited<ReturnType<typeof seed>>,
  state: HqImplementedSyncState
) {
  const { fixture, lease } = seeded;
  const manifest = JSON.parse(root(fixture).state) as codec.HqV2Manifest;
  const expanded = clone(state);
  const record = expanded.published!.entities["booking:1"];
  Object.assign(record.entity.payload, { orbitBookingId: "not-an-integer" });
  record.canonicalPayload = canonicalHqJson(record.entity);
  expect(() => validateHqWireEntity(record.entity)).toThrow();
  const compact = clone(expanded) as any;
  for (const part of [compact.published, compact.stage])
    if (part)
      for (const current of Object.values(part.entities) as any[])
        delete current.entity;
  const group = manifest.groups.find(
    g => g.part === "published" && g.kind === "entities" && g.bucket === 1
  )!;
  const contents = JSON.parse(
    Buffer.concat(
      group.chunks.map(ref =>
        codec.validateHqV2Chunk(
          fixture.rows.get(ref.id)!.state,
          ref,
          lease.sourceFingerprint
        )
      )
    ).toString("utf8")
  );
  contents["booking:1"].canonicalPayload = record.canonicalPayload;
  const bytes = Buffer.from(canonicalHqJson(contents));
  const sha256 = digest(bytes);
  const id =
    "live:company:orbit:v2:chunk:" +
    digest(lease.sourceFingerprint + ":" + sha256);
  group.byteCount = bytes.length;
  group.sha256 = sha256;
  group.chunks = [{ id, sha256, byteCount: bytes.length }];
  fixture.rows.set(
    id,
    row(
      id,
      canonicalHqJson({
        format: "hq-live-sync-chunk-v2",
        sourceFingerprint: lease.sourceFingerprint,
        sha256,
        byteCount: bytes.length,
        data: bytes.toString("base64"),
      })
    )
  );
  manifest.compactBytes = codec.hqJsonUtf8Bytes(compact);
  manifest.expandedBytes = codec.hqJsonUtf8Bytes(expanded);
  manifest.sha256 = digest(canonicalHqJson(compact));
  codec.validateHqV2Manifest(
    manifest,
    expanded.version,
    lease.sourceFingerprint
  );
  for (const ref of codec.manifestChunkRefs(manifest))
    expect(
      codec.validateHqV2Chunk(
        fixture.rows.get(ref.id)!.state,
        ref,
        lease.sourceFingerprint
      ).length
    ).toBe(ref.byteCount);
  root(fixture).state = JSON.stringify(manifest);
}

describe("committed publication local candidate integrity and boundaries", () => {
  it("real sparse catchup engine keeps exact root/chunks, source records, publication and SQL semantics", async () => {
    const run = async (enabled: boolean) => {
      const seeded = await seed();
      const { store, fenced } = seeded.request({
        reuseCommittedPublicationWrites: enabled,
      });
      const decode = decodeSpy();
      const result = await createHqImplementedEngine(
        createHqImplementedSampleReader("amended"),
        fenced
      ).catchup();
      expect(result.status).toBe("applied");
      await store.complete(seeded.lease, {
        status: "applied",
        delaySeconds: 0,
      });
      const persisted = [...seeded.fixture.rows]
        .filter(([id]) => id !== HQ_LIVE_CONTROL_DATASET_ID)
        .sort(([a], [b]) => a.localeCompare(b));
      const sql = seeded.fixture.trace.map(t => ({
        sql: t.sql,
        args:
          t.args[2] === HQ_LIVE_CONTROL_DATASET_ID
            ? [t.args[0], "control", ...t.args.slice(2)]
            : t.args[0] === HQ_LIVE_CONTROL_DATASET_ID &&
                t.sql.startsWith("INSERT")
              ? [t.args[0], "control"]
              : t.args,
      }));
      const count = decode.mock.calls.length;
      decode.mockRestore();
      return { result, persisted, sql, count };
    };
    const baseline = await run(false);
    const local = await run(true);
    expect(local.result).toEqual(baseline.result);
    expect(local.persisted).toEqual(baseline.persisted);
    expect(local.sql).toEqual(baseline.sql);
    expect(baseline.count).toBe(3);
    expect(local.count).toBe(1);
    const final = catchupPages.at(-1)!.published!;
    expect(local.result).toMatchObject({ state: final });
    expect(final.entities["business:90052"]).toEqual(
      published.published!.entities["business:90052"]
    );
    expect(final.entities["booking:1"].entity.payload).not.toEqual(
      published.published!.entities["booking:1"].entity.payload
    );
  });

  it.each([0, 1])(
    "committed snapshot %s still reads bounded root/all chunks and exact bytes for read and completion",
    async index => {
      const current = index === 0 ? published : catchupPages[0];
      const next = catchupPages[index];
      const seeded = await seed(current);
      const { store, fenced } = seeded.request();
      const decode = decodeSpy();
      await fenced.readSync();
      expect(
        await fenced.compareAndSwapSync(current.version, clone(next))
      ).toBe(true);
      const encoded = codec.encodeHqLiveV2Sync(
        next,
        seeded.lease.sourceFingerprint
      );
      expect(root(seeded.fixture).state).toBe(JSON.stringify(encoded.manifest));
      for (const chunk of encoded.chunks)
        expect(seeded.fixture.rows.get(chunk.id)!.state).toBe(chunk.serialized);
      const refs = codec.manifestChunkRefs(encoded.manifest);
      const from = seeded.fixture.trace.length;
      const validate = vi.spyOn(codec, "validateHqV2Chunk");
      const equals = vi.spyOn(Buffer.prototype, "equals");
      // SQL JSON wrapper order/whitespace is not the validated buffer identity.
      for (const currentRow of seeded.fixture.rows.values()) {
        if (currentRow.datasetId === HQ_LIVE_CONTROL_DATASET_ID) continue;
        currentRow.state =
          " \n" +
          JSON.stringify(
            Object.fromEntries(
              Object.entries(JSON.parse(currentRow.state)).reverse()
            ),
            null,
            2
          );
      }
      expect(await fenced.readSync()).toEqual(next);
      await store.complete(seeded.lease, {
        status: index === 0 ? "progress" : "applied",
        delaySeconds: 0,
      });
      expect(decode).toHaveBeenCalledTimes(1);
      const trace = seeded.fixture.trace.slice(from);
      expect(
        trace.filter(
          t =>
            t.sql.startsWith("SELECT datasetId") &&
            t.args[0] === HQ_LIVE_SYNC_DATASET_ID
        )
      ).toHaveLength(2);
      const chunkReads = trace.filter(t => t.sql.includes("datasetId IN"));
      expect(
        chunkReads.every(
          t => t.sql.endsWith("FOR UPDATE") && t.args.length <= 4
        )
      ).toBe(true);
      expect(chunkReads.flatMap(t => t.args)).toEqual([
        ...refs.map(ref => ref.id),
        ...refs.map(ref => ref.id),
      ]);
      expect(validate).toHaveBeenCalledTimes(4 * refs.length);
      expect(equals.mock.calls.length).toBeGreaterThanOrEqual(2 * refs.length);
    }
  );

  it("does not share committed publications between stores, even with the option and same pool", async () => {
    const seeded = await seed();
    const first = seeded.request();
    const decode = decodeSpy();
    await first.fenced.readSync();
    expect(
      await first.fenced.compareAndSwapSync(
        published.version,
        clone(catchupPages[0])
      )
    ).toBe(true);
    expect(await first.fenced.readSync()).toEqual(catchupPages[0]);
    expect(decode).toHaveBeenCalledTimes(1);
    const second = seeded.request();
    expect(await second.fenced.readSync()).toEqual(catchupPages[0]);
    expect(decode).toHaveBeenCalledTimes(2);
    expect(await first.fenced.readSync()).toEqual(catchupPages[0]);
    expect(decode).toHaveBeenCalledTimes(2);
  });

  it("owns captured financial/identity/Unicode values across encoding and SQL awaits and return mutation", async () => {
    exactCpuSeam();
    const seeded = await seed();
    const { fenced } = seeded.request();
    const decode = decodeSpy();
    await fenced.readSync();
    const next = clone(catchupPages[0]);
    const base = next.published!.entities["booking:1"];
    Object.assign(base.entity.payload, {
      offlineExtra: { exact: ['漢字😀\\\"\n', "\ud800", -0] },
    });
    base.canonicalPayload = canonicalHqJson(base.entity);
    const captured = clone(next);
    const originalValidate = ingestion.validateHqImplementedSyncStateAsync;
    const validation = vi
      .spyOn(ingestion, "validateHqImplementedSyncStateAsync")
      .mockImplementation(async (...args) => {
        if (args[0]?.version === next.version) {
          expect(args[0]).not.toBe(next);
          next.published!.entities["booking:1"].canonicalPayload =
            "mutated during encode await";
        }
        await originalValidate(...args);
      });
    let mutatedAtSql = false;
    seeded.fixture.setHook((sql, args) => {
      if (
        !mutatedAtSql &&
        sql.startsWith("SELECT") &&
        args[0] === HQ_LIVE_CONTROL_DATASET_ID
      ) {
        mutatedAtSql = true;
        next.published!.entities["booking:1"].entity.payload = {
          poison: true,
        } as never;
        next.stage!.entities["booking:1"].entity.payload = {
          poison: true,
        } as never;
        next.stage!.metadata = null;
      }
    });
    expect(await fenced.compareAndSwapSync(published.version, next)).toBe(true);
    validation.mockRestore();
    seeded.fixture.setHook(null);
    expect(mutatedAtSql).toBe(true);
    next.published = null;
    next.stage = null;
    const expected = codec.encodeHqLiveV2Sync(
      captured,
      seeded.lease.sourceFingerprint
    );
    expect(root(seeded.fixture).state).toBe(JSON.stringify(expected.manifest));
    for (const chunk of expected.chunks)
      expect(seeded.fixture.rows.get(chunk.id)!.state).toBe(chunk.serialized);
    const returned = (await fenced.readSync())!;
    expect(returned).toEqual(captured);
    returned.published!.entities["booking:1"].entity.payload = {
      poison: true,
    } as never;
    returned.stage!.entities["booking:1"].canonicalPayload = "poison";
    expect(await fenced.readSync()).toEqual(captured);
    expect(decode).toHaveBeenCalledTimes(1);
  });

  it.each([
    "post-root-authority",
    "final-commit-denial",
    "post-root-expiry",
    "zero-cas",
    "root-sql-reject",
    "sql-commit-reject",
  ] as const)(
    "%s rolls back exact rows and invalidates old and prepared local candidates",
    async damage => {
      const seeded = await seed();
      let updated = false,
        denied = false;
      const { fenced } = seeded.request({
        cooperativeGuard: async () => {
          if (denied || (damage === "final-commit-denial" && updated))
            throw new HqLiveError("AUTH_DENIED");
        },
        cooperativeYieldGuard: async () => {},
      });
      const decode = decodeSpy();
      await fenced.readSync();
      const before = savedRows(seeded.fixture);
      seeded.fixture.setHook((sql, args, draft) => {
        if (!rootUpdate(sql, args)) return;
        if (damage === "zero-cas")
          draft.get(HQ_LIVE_SYNC_DATASET_ID)!.stateVersion++;
        if (damage === "root-sql-reject") {
          updated = true;
          throw new Error("offline root SQL denied");
        }
      });
      seeded.fixture.setAfterHook((sql, args) => {
        if (rootUpdate(sql, args)) {
          updated = true;
          if (damage === "post-root-authority") denied = true;
          if (damage === "post-root-expiry") seeded.fixture.advance(30001);
        }
      });
      let commitSpy: ReturnType<typeof vi.spyOn> | undefined;
      if (damage === "sql-commit-reject") {
        const get = seeded.fixture.pool.getConnection.bind(seeded.fixture.pool);
        commitSpy = vi
          .spyOn(seeded.fixture.pool, "getConnection")
          .mockImplementation(async () => {
            const connection = await get();
            connection.commit = async () => {
              throw new Error("offline COMMIT rejected");
            };
            return connection;
          });
      }
      await expect(
        fenced.compareAndSwapSync(published.version, clone(catchupPages[0]))
      ).rejects.toMatchObject({
        code: damage.includes("reject")
          ? "STORE_UNAVAILABLE"
          : damage.includes("denial") || damage.includes("authority")
            ? "AUTH_DENIED"
            : "LEASE_LOST",
      });
      commitSpy?.mockRestore();
      expect(updated).toBe(true);
      expect(savedRows(seeded.fixture)).toEqual(before);
      expect(seeded.fixture.rollbacks.mock.calls.length).toBeGreaterThan(0);
      seeded.fixture.setHook(null);
      seeded.fixture.setAfterHook(null);
      denied = false;
      updated = false;
      const count = decode.mock.calls.length;
      expect(await fenced.readSync()).toEqual(published);
      expect(decode.mock.calls.length).toBe(count + 1);
    }
  );

  it("false expected-version CAS does not promote even its old-root pending decode", async () => {
    const seeded = await seed();
    const { fenced } = seeded.request();
    const decode = decodeSpy();
    await fenced.readSync();
    const before = savedRows(seeded.fixture);
    const wrong = clone(catchupPages[0]);
    wrong.version++;
    expect(await fenced.compareAndSwapSync(published.version + 1, wrong)).toBe(
      false
    );
    expect(savedRows(seeded.fixture)).toEqual(before);
    expect(await fenced.readSync()).toEqual(published);
    expect(decode).toHaveBeenCalledTimes(2);
  });

  it.each(["authority", "expiry", "wrong-token"] as const)(
    "completion still rejects %s after a successful local candidate commit and clears reuse",
    async damage => {
      const seeded = await seed();
      let denied = false;
      const { store, fenced } = seeded.request({
        cooperativeGuard: async () => {
          if (denied) throw new HqLiveError("AUTH_DENIED");
        },
      });
      const decode = decodeSpy();
      await fenced.readSync();
      await fenced.compareAndSwapSync(
        published.version,
        clone(catchupPages[0])
      );
      const before = savedRows(seeded.fixture);
      if (damage === "authority") denied = true;
      if (damage === "expiry") seeded.fixture.advance(30001);
      await expect(
        store.complete(
          damage === "wrong-token"
            ? { ...seeded.lease, token: randomUUID() }
            : seeded.lease,
          { status: "progress", delaySeconds: 0 }
        )
      ).rejects.toMatchObject({
        code: damage === "authority" ? "AUTH_DENIED" : "LEASE_LOST",
      });
      expect(savedRows(seeded.fixture)).toEqual(before);
      denied = false;
      expect(await fenced.readSync()).toEqual(catchupPages[0]);
      expect(decode).toHaveBeenCalledTimes(2);
    }
  );

  it("same-version fully rehashed publication semantic corruption forces validation, rejection and invalidation", async () => {
    const seeded = await seed();
    const { fenced } = seeded.request();
    const decode = decodeSpy();
    await fenced.readSync();
    await fenced.compareAndSwapSync(published.version, clone(catchupPages[0]));
    const before = savedRows(seeded.fixture);
    invalidatePublishedSemantics(seeded, catchupPages[0]);
    expect(root(seeded.fixture).stateVersion).toBe(catchupPages[0].version);
    await expect(fenced.readSync()).rejects.toMatchObject({
      code: "INVALID_PERSISTED_STATE",
    });
    expect(decode).toHaveBeenCalledTimes(2);
    seeded.fixture.rows.clear();
    for (const [id, current] of before) seeded.fixture.rows.set(id, current);
    expect(await fenced.readSync()).toEqual(catchupPages[0]);
    expect(decode).toHaveBeenCalledTimes(3);
  });

  it.each([
    "root",
    "chunk",
    "missing-chunk",
    "control",
    "binding",
    "config",
    "encode",
    "version",
  ] as const)(
    "%s error invalidates a committed local candidate",
    async damage => {
      const seeded = await seed();
      const { fenced } = seeded.request();
      const decode = decodeSpy();
      await fenced.readSync();
      await fenced.compareAndSwapSync(
        published.version,
        clone(catchupPages[0])
      );
      const before = savedRows(seeded.fixture);
      const manifest = JSON.parse(
        root(seeded.fixture).state
      ) as codec.HqV2Manifest;
      const ref = codec.manifestChunkRefs(manifest)[0];
      let restore: (() => void) | undefined;
      if (damage === "root") root(seeded.fixture).state = "{";
      if (damage === "chunk") seeded.fixture.rows.get(ref.id)!.ownerUserId = 4;
      if (damage === "missing-chunk") seeded.fixture.rows.delete(ref.id);
      if (damage === "control")
        seeded.fixture.rows.get(HQ_LIVE_CONTROL_DATASET_ID)!.mode = "sample";
      if (damage === "binding") {
        manifest.sourceFingerprint = "f".repeat(64);
        root(seeded.fixture).state = JSON.stringify(manifest);
      }
      if (damage === "config") {
        const spy = vi
          .spyOn(seeded.config, "status")
          .mockReturnValue({ ...seeded.config.status(), configured: false });
        restore = () => spy.mockRestore();
      }
      const op =
        damage === "encode"
          ? fenced.compareAndSwapSync(catchupPages[0].version, {
              ...clone(catchupPages[1]),
              extra: true,
            } as HqImplementedSyncState)
          : damage === "version"
            ? fenced.compareAndSwapSync(catchupPages[0].version, {
                ...clone(catchupPages[1]),
                version: 0,
              })
            : fenced.readSync();
      await expect(op).rejects.toMatchObject({
        code:
          damage === "config"
            ? "CONFIG_INVALID"
            : damage === "binding"
              ? "SOURCE_BINDING_CHANGED"
              : "INVALID_PERSISTED_STATE",
      });
      restore?.();
      seeded.fixture.rows.clear();
      for (const [id, current] of before) seeded.fixture.rows.set(id, current);
      const count = decode.mock.calls.length;
      expect(await fenced.readSync()).toEqual(catchupPages[0]);
      expect(decode.mock.calls.length).toBe(count + 1);
    }
  );

  it("requires an explicit full cooperativeGuard, not only a cooperativeYieldGuard, before opening SQL", async () => {
    const seeded = await seed();
    const from = seeded.fixture.trace.length;
    const { fenced } = seeded.request({
      cooperativeGuard: undefined,
      cooperativeYieldGuard: async () => {},
    });
    await expect(fenced.readSync()).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    await expect(
      fenced.compareAndSwapSync(published.version, clone(catchupPages[0]))
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(seeded.fixture.trace).toHaveLength(from);
    expect(
      await seeded
        .request({
          reuseCommittedPublicationWrites: false,
          cooperativeGuard: undefined,
        })
        .fenced.readSync()
    ).toEqual(published);
  });

  it("retains current configured/read/sync flag requirements with the new option", async () => {
    const seeded = await seed();
    const { fenced } = seeded.request();
    const status = seeded.config.status();
    const spy = vi.spyOn(seeded.config, "status");
    spy.mockReturnValue({ ...status, syncEnabled: false, readEnabled: false });
    await expect(fenced.readSync()).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    spy.mockReturnValue({ ...status, syncEnabled: false, readEnabled: true });
    expect(await fenced.readSync()).toEqual(published);
    await expect(
      fenced.compareAndSwapSync(published.version, clone(catchupPages[0]))
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    spy.mockReturnValue({ ...status, configured: false });
    await expect(fenced.readSync()).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
  });

  it("does not broaden first/global eligibility when combined with an initial reuse scope", async () => {
    const scope = digest("initial-only:" + randomUUID());
    const seeded = await seed(initialPages.at(-1)!, {
      validatedInitialReuseScope: scope,
    });
    const decode = decodeSpy();
    const initial = seeded.request();
    await initial.fenced.readSync();
    expect(await seeded.request().fenced.readSync()).toEqual(
      initialPages.at(-1)
    );
    expect(decode).toHaveBeenCalledTimes(1);
    expect(
      await initial.fenced.compareAndSwapSync(
        initialPages.at(-1)!.version,
        clone(published)
      )
    ).toBe(true);
    expect(await initial.fenced.readSync()).toEqual(published);
    expect(await initial.fenced.readSync()).toEqual(published);
    expect(await seeded.request().fenced.readSync()).toEqual(published);
    expect(decode).toHaveBeenCalledTimes(4);
  });

  it("local option does not add committed-write reuse to unpublished initial/default states", async () => {
    const seeded = await seed(initialPages[0]);
    const { fenced } = seeded.request();
    const decode = decodeSpy();
    await fenced.readSync();
    expect(
      await fenced.compareAndSwapSync(
        initialPages[0].version,
        clone(initialPages[1])
      )
    ).toBe(true);
    expect(await fenced.readSync()).toEqual(initialPages[1]);
    expect(decode).toHaveBeenCalledTimes(2);
  });
});
