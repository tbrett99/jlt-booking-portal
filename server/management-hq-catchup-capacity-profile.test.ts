import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalHqJson } from "./management-hq-engine";
import { createHqLargeSyntheticReader } from "./management-hq-large-fixtures";
import type {
  HqImplementedRecord,
  HqImplementedSyncState,
} from "./management-hq-ingestion";
import * as codec from "./management-hq-storage-v2";

const FP = "a".repeat(64);
const hash = (raw: string) => createHash("sha256").update(raw).digest("hex");
const checkpoint = async () => {};
afterEach(() => vi.unstubAllGlobals());

async function fixture(large: boolean): Promise<HqImplementedSyncState> {
  const reader = createHqLargeSyntheticReader({
    bookingCount: 1,
    paddingBytes: 0,
  });
  const { ready: _ready, ...metadata } = await reader.status();
  metadata.expiresAt = "2026-12-31T23:59:59.000Z";
  metadata.changeUpper = 400;
  const records = large ? 4000 : 16;
  const published: NonNullable<HqImplementedSyncState["published"]> = {
    wireVersion: "1.0.0",
    version: 1,
    scope: metadata.scope,
    metadata,
    resumeCursor: "fixture.published.checkpoint.one",
    entities: {},
    seqProofs: {},
  };
  const state: HqImplementedSyncState = {
    version: 217,
    published,
    stage: {
      kind: "catchup",
      phase: "changes",
      storageMode: "sparse-catchup-v1",
      basePublishedVersion: 1,
      sparseBasePublishedVersion: 1,
      metadata: {
        ...metadata,
        generationId: metadata.generationId + 1,
        changeUpper: 400 + records,
      },
      cursor: "fixture.opaque.changes.page.forty",
      pendingResumeCursor: "fixture.pending.checkpoint.not-published",
      pages: 40,
      recordsRead: records,
      lastSeq: 400 + records,
      cursors: Array.from(
        { length: 39 },
        (_, i) => `changes:fixture.page.${i + 1}`
      ).concat("changes:fixture.opaque.changes.page.forty"),
      entities: {},
      seqProofs: {},
      feedKeys: { booking: [], business: [] },
      catalogueKeys: { booking: [], business: [] },
    },
  };
  // Entirely invented, source-contract-valid records. Real byte thresholds, no
  // mocked limits: ~96 MiB publication + ~49 MiB sparse delta in compact form.
  // Each diagnostic string stays <=4096 characters; there is no giant string.
  function record(
    index: number,
    revision: number,
    strings: number
  ): HqImplementedRecord {
    const entityId = 910000000 + index;
    const entity = {
      entityType: "booking" as const,
      entityId,
      revision,
      payload: {
        deleted: true as const,
        reason: "source_absent_or_now_explicit_demo" as const,
        entityType: "booking" as const,
        entityId,
        syntheticCapacityExtension: Array(strings).fill("S".repeat(4096)),
        syntheticRaw: {
          exact: "001.01",
          unicode: 'é 英語 😀 "\\\n\ud800',
          flag: false,
          nested: [null, 7],
        },
      },
    };
    return { entity, canonicalPayload: canonicalHqJson(entity), absent: false };
  }
  for (let index = 0; index < (large ? 256 : 16); index++)
    published.entities[`booking:${910000000 + index}`] = record(
      index,
      1,
      large ? 96 : 0
    );
  for (let index = 0; index < records; index++) {
    state.stage!.entities[`booking:${910000000 + index}`] = record(
      index,
      2,
      large ? 3 : 0
    );
    state.stage!.seqProofs[String(401 + index)] = hash(
      `invented-proof:${index}`
    );
  }
  return state;
}

function assertExact(
  actual: HqImplementedSyncState,
  expected: HqImplementedSyncState
) {
  expect(actual.version).toBe(217);
  expect(actual.published!.version).toBe(1);
  expect(actual.published!.resumeCursor).toBe(expected.published!.resumeCursor);
  for (const part of ["published", "stage"] as const) {
    const { entities: actualEntities, ...actualRest } = actual[part]!;
    const { entities: expectedEntities, ...expectedRest } = expected[part]!;
    expect(actualRest).toEqual(expectedRest);
    expect(Object.keys(actualEntities).sort()).toEqual(
      Object.keys(expectedEntities).sort()
    );
    for (const key of Object.keys(expectedEntities)) {
      // Boolean equality avoids a failing assertion formatting a 150 MiB tree.
      expect(
        actualEntities[key].canonicalPayload ===
          expectedEntities[key].canonicalPayload
      ).toBe(true);
      expect(
        canonicalHqJson(actualEntities[key].entity) ===
          expectedEntities[key].canonicalPayload
      ).toBe(true);
      expect(actualEntities[key].absent).toBe(expectedEntities[key].absent);
    }
  }
}

function reconstructedCompactPart(
  manifest: codec.HqV2Manifest,
  part: "published" | "stage"
) {
  const groups = manifest.groups.filter(group => group.part === part);
  const entities = groups.filter(group => group.kind === "entities");
  return (
    codec.hqJsonUtf8Bytes(manifest.sync[part]) +
    Buffer.byteLength(',"entities":{}') +
    entities.reduce((sum, group) => sum + group.byteCount - 2, 0) +
    Math.max(0, entities.length - 1) +
    groups.find(group => group.kind === "aux")!.byteCount -
    1
  );
}

// Physical-only manifest editing is deliberate: these tests prove rejection
// before chunk reads/allocation, not successful large-flow support. That support
// is separately exercised above the real old thresholds in the test below.
function growEntityGroup(
  manifest: codec.HqV2Manifest,
  part: "published" | "stage",
  extra: number
) {
  const group = manifest.groups.find(
    group => group.part === part && group.kind === "entities"
  )!;
  group.byteCount += extra;
  group.chunks = [];
  for (
    let remaining = group.byteCount;
    remaining > 0;
    remaining -= codec.HQ_LIVE_V2_CHUNK_BYTES
  ) {
    const byteCount = Math.min(remaining, codec.HQ_LIVE_V2_CHUNK_BYTES);
    const sha256 = hash(`invented-ref:${part}:${remaining}`);
    group.chunks.push({
      id: "live:company:orbit:v2:chunk:" + hash(FP + ":" + sha256),
      sha256,
      byteCount,
    });
  }
  manifest.compactBytes += extra;
}

describe("bounded two-part sparse catchup capacity profile", () => {
  it("uses only the strictly captured owned tree after checkpoints, never caller accessors", async () => {
    const state = await fixture(false);
    const expected = structuredClone(state);
    let changed = false;
    let checkpoints = 0;
    const encoded = await codec.encodeHqLiveV2SyncOwnedAsync(
      state,
      FP,
      async () => {
        // First checkpoint precedes digestSyncWork; the second follows its
        // root descriptor capture and precedes the first part traversal.
        if (++checkpoints < 2 || changed) return;
        changed = true;
        // Root descriptor values are now snapshotted.
        // These later caller replacements must not become publication authority.
        state.version = 0;
        state.published = null;
        state.stage = null;
      }
    );
    expect(changed).toBe(true);
    assertExact(encoded.candidate.state, expected);
    expect(encoded.manifest).toEqual(
      codec.encodeHqLiveV2Sync(expected, FP).manifest
    );
    const getter = vi.fn(() => expected.published);
    Object.defineProperty(state, "published", {
      enumerable: true,
      get: getter,
    });
    await expect(
      codec.encodeHqLiveV2SyncOwnedAsync(state, FP, checkpoint)
    ).rejects.toThrow(/^HQ_V2_INVALID_STATE$/);
    expect(getter).not.toHaveBeenCalled();
  });

  it("rejects a manifest's exact reconstructed over-part compact size before touching chunks", async () => {
    const state = await fixture(false);
    const { manifest } = codec.encodeHqLiveV2Sync(state, FP);
    const before = reconstructedCompactPart(manifest, "published");
    growEntityGroup(
      manifest,
      "published",
      codec.HQ_LIVE_V2_PER_PART_COMPACT_BYTES - before
    );
    expect(() => codec.validateHqV2Manifest(manifest, 217, FP)).not.toThrow();
    growEntityGroup(manifest, "published", 1);
    expect(manifest.compactBytes).toBeLessThan(codec.HQ_LIVE_V2_COMPACT_BYTES);
    expect(() => codec.validateHqV2Manifest(manifest, 217, FP)).toThrow(
      /^HQ_V2_INVALID_MANIFEST$/
    );
    for (const decode of [
      () => codec.decodeHqLiveV2Sync(manifest, new Map(), FP),
      () => codec.decodeHqLiveV2SyncAsync(manifest, new Map(), FP, checkpoint),
    ])
      await expect(Promise.resolve().then(decode)).rejects.toThrow(
        /^HQ_V2_INVALID_STATE$/
      );
  });

  it("rejects an impossible single-part expanded manifest under the aggregate ceiling", async () => {
    const state = await fixture(false);
    state.stage = null;
    const { manifest } = codec.encodeHqLiveV2Sync(state, FP);
    const envelopeBytes =
      codec.hqJsonUtf8Bytes({ version: 217, published: null, stage: null }) - 4;
    manifest.expandedBytes =
      codec.HQ_LIVE_V2_PER_PART_EXPANDED_BYTES + envelopeBytes;
    expect(() => codec.validateHqV2Manifest(manifest, 217, FP)).not.toThrow();
    manifest.expandedBytes++;
    expect(manifest.expandedBytes).toBeLessThan(
      codec.HQ_LIVE_V2_EXPANDED_BYTES
    );
    expect(() => codec.validateHqV2Manifest(manifest, 217, FP)).toThrow(
      /^HQ_V2_INVALID_MANIFEST$/
    );
  });

  it("roundtrips real above-old-aggregate bytes and >256 refs sync/async, preserving state217's sparse pin, exact payloads and opaque cursors", async () => {
    const network = vi.fn(() => {
      throw new Error("Global/provider fetch forbidden");
    });
    vi.stubGlobal("fetch", network);
    const state = await fixture(true);
    const expandedPartBytes = {
      published: codec.hqJsonUtf8Bytes(state.published),
      stage: codec.hqJsonUtf8Bytes(state.stage),
    };
    for (const bytes of Object.values(expandedPartBytes))
      expect(bytes).toBeLessThan(codec.HQ_LIVE_V2_PER_PART_EXPANDED_BYTES);
    let expectedManifest: codec.HqV2Manifest | undefined;
    let expectedChunks: { id: string; sha256: string }[] | undefined;
    // Sequential runs intentionally release the prior expanded decode/chunks;
    // do not run this real-byte fixture alongside another huge suite.
    for (const mode of ["sync", "async"] as const) {
      const encoded =
        mode === "sync"
          ? codec.encodeHqLiveV2Sync(state, FP)
          : await codec.encodeHqLiveV2SyncAsync(state, FP, checkpoint);
      const refs = encoded.manifest.groups.reduce(
        (sum, group) => sum + group.chunks.length,
        0
      );
      expect(encoded.manifest.compactBytes).toBeGreaterThan(
        codec.HQ_LIVE_V2_PRE_CATCHUP_COMPACT_BYTES
      );
      expect(encoded.manifest.expandedBytes).toBeGreaterThan(
        codec.HQ_LIVE_V2_PRE_CATCHUP_EXPANDED_BYTES
      );
      expect(encoded.manifest.compactBytes).toBeLessThan(
        codec.HQ_LIVE_V2_COMPACT_BYTES
      );
      expect(encoded.manifest.expandedBytes).toBeLessThan(
        codec.HQ_LIVE_V2_EXPANDED_BYTES
      );
      expect(refs).toBeGreaterThan(codec.HQ_LIVE_V2_PRE_CATCHUP_MAX_REFS);
      expect(refs).toBeLessThanOrEqual(codec.HQ_LIVE_V2_MAX_REFS);
      expect(encoded.manifest.groups).toHaveLength(34);
      for (const part of ["published", "stage"] as const)
        expect(reconstructedCompactPart(encoded.manifest, part)).toBeLessThan(
          codec.HQ_LIVE_V2_PER_PART_COMPACT_BYTES
        );
      const chunkDigests = encoded.chunks.map(chunk => ({
        id: chunk.id,
        sha256: hash(chunk.serialized),
      }));
      if (expectedManifest) {
        expect(encoded.manifest).toEqual(expectedManifest);
        expect(chunkDigests).toEqual(expectedChunks);
      } else {
        expectedManifest = encoded.manifest;
        expectedChunks = chunkDigests;
        console.info("real two-part synthetic capacity", {
          compactBytes: encoded.manifest.compactBytes,
          expandedBytes: encoded.manifest.expandedBytes,
          refs,
          groups: encoded.manifest.groups.length,
          perPartExpandedBytes: expandedPartBytes,
          perPartCompactBytes: {
            published: reconstructedCompactPart(encoded.manifest, "published"),
            stage: reconstructedCompactPart(encoded.manifest, "stage"),
          },
        });
      }
      const chunks = new Map(
        encoded.chunks.map(chunk => [chunk.id, chunk.serialized])
      );
      const restored =
        mode === "sync"
          ? codec.decodeHqLiveV2Sync(encoded.manifest, chunks, FP)
          : await codec.decodeHqLiveV2SyncAsync(
              encoded.manifest,
              chunks,
              FP,
              checkpoint
            );
      assertExact(restored, state);
      expect(restored.stage).toMatchObject({
        storageMode: "sparse-catchup-v1",
        basePublishedVersion: 1,
        sparseBasePublishedVersion: 1,
        pages: 40,
        recordsRead: 4000,
      });
    }
    expect(network).not.toHaveBeenCalled();
  }, 300000);
});
