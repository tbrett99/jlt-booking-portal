import { beforeAll, describe, expect, it } from "vitest";
import { canonicalHqJson } from "./management-hq-engine";
import {
  createHqImplementedEngine,
  createHqImplementedMemoryStore,
  validateHqImplementedSyncState,
  validateHqImplementedSyncStateAsync,
  type HqImplementedSyncState,
} from "./management-hq-ingestion";
import { createHqImplementedSampleReader } from "./management-hq-implemented-fixtures";
import {
  decodeHqLiveV2Sync,
  decodeHqLiveV2SyncAsync,
  encodeHqLiveV2Sync,
  encodeHqLiveV2SyncAsync,
  HQ_LIVE_V2_VALIDATION_OPTIONS,
} from "./management-hq-storage-v2";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const FP = "a".repeat(64);
const checkpoint = async () => {};
let seed: HqImplementedSyncState;
beforeAll(async () => {
  const store = createHqImplementedMemoryStore();
  expect(
    (
      await createHqImplementedEngine(
        createHqImplementedSampleReader("initial"),
        store
      ).backfill()
    ).status
  ).toBe("applied");
  seed = (await store.readSync())!;
  seed.published!.seqProofs = { "1": "a".repeat(64) };
});

function completedStage(marked: boolean): HqImplementedSyncState {
  const value = copy(seed);
  value.version++;
  value.stage = {
    kind: "catchup",
    ...(marked
      ? {
          storageMode: "sparse-catchup-v1" as const,
          sparseBasePublishedVersion: value.published!.version,
        }
      : {}),
    phase: "finish",
    basePublishedVersion: value.published!.version,
    metadata: { ...copy(value.published!.metadata), changeUpper: 2 },
    cursor: null,
    pendingResumeCursor: "offline-completed-checkpoint",
    entities: marked ? {} : copy(value.published!.entities),
    seqProofs: { "2": "b".repeat(64) },
    feedKeys: { booking: [], business: [] },
    catalogueKeys: { booking: [], business: [] },
    cursors: [],
    pages: 1,
    recordsRead: 1,
    lastSeq: 2,
  };
  return value;
}

async function expectAcceptedRoundtrip(value: HqImplementedSyncState) {
  const before = copy(value);
  expect(() => validateHqImplementedSyncState(value)).not.toThrow();
  await expect(
    validateHqImplementedSyncStateAsync(value, {}, checkpoint)
  ).resolves.toBeUndefined();
  const encoded = encodeHqLiveV2Sync(value, FP);
  expect(await encodeHqLiveV2SyncAsync(value, FP, checkpoint)).toEqual(encoded);
  const chunks = new Map(
    encoded.chunks.map(chunk => [chunk.id, chunk.serialized])
  );
  expect(decodeHqLiveV2Sync(encoded.manifest, chunks, FP)).toEqual(before);
  expect(
    await decodeHqLiveV2SyncAsync(encoded.manifest, chunks, FP, checkpoint)
  ).toEqual(before);
  expect(value).toEqual(before);
  expect(Object.hasOwn(encoded.manifest.sync.stage!, "storageMode")).toBe(
    Object.hasOwn(value.stage!, "storageMode")
  );
  expect(
    Object.hasOwn(encoded.manifest.sync.stage!, "sparseBasePublishedVersion")
  ).toBe(Object.hasOwn(value.stage!, "sparseBasePublishedVersion"));
}

async function expectRejected(value: HqImplementedSyncState) {
  expect(() => validateHqImplementedSyncState(value)).toThrow(
    "INVALID_PERSISTED_STATE"
  );
  await expect(
    validateHqImplementedSyncStateAsync(value, {}, checkpoint)
  ).rejects.toThrow("INVALID_PERSISTED_STATE");
  expect(() => encodeHqLiveV2Sync(value, FP)).toThrow("HQ_V2_INVALID_STATE");
  await expect(encodeHqLiveV2SyncAsync(value, FP, checkpoint)).rejects.toThrow(
    "HQ_V2_INVALID_STATE"
  );
}

describe("optional storage mode preserves the original independent full-stage grammar", () => {
  it.each([
    "same-revision payload",
    "absence",
    "lower revision",
    "missing base member",
    "independent proofs",
  ] as const)(
    "accepts and exactly roundtrips an unmarked legacy stage with %s",
    async mutation => {
      const value = completedStage(false);
      const record = value.stage!.entities["booking:1"];
      if (mutation === "same-revision payload") {
        Object.assign(record.entity.payload, {
          offlineCompatibilityExtension: { exact: "é", ordered: [2, 1] },
        });
        record.canonicalPayload = canonicalHqJson(record.entity);
      }
      if (mutation === "absence") record.absent = true;
      if (mutation === "lower revision") {
        value.published!.entities["booking:1"].entity.revision =
          record.entity.revision + 1;
        value.published!.entities["booking:1"].canonicalPayload =
          canonicalHqJson(value.published!.entities["booking:1"].entity);
      }
      if (mutation === "missing base member")
        delete value.stage!.entities["business:90052"];
      if (mutation === "independent proofs")
        value.stage!.seqProofs["1"] = "c".repeat(64);
      await expectAcceptedRoundtrip(value);
    }
  );

  it("accepts and exactly roundtrips an explicitly marked valid delta", async () => {
    await expectAcceptedRoundtrip(completedStage(true));
  });

  it.each([
    "same-revision payload",
    "absence",
    "redundant base",
    "base proof collision",
    "cursor progress",
    "undefined marker",
  ] as const)(
    "does not relax explicit sparse validation for %s",
    async mutation => {
      const value = completedStage(true);
      if (
        ["same-revision payload", "absence", "redundant base"].includes(
          mutation
        )
      ) {
        const record = copy(value.published!.entities["booking:1"]);
        value.stage!.entities["booking:1"] = record;
        if (mutation === "same-revision payload") {
          Object.assign(record.entity.payload, {
            offlineCompatibilityExtension: true,
          });
          record.canonicalPayload = canonicalHqJson(record.entity);
        }
        if (mutation === "absence") record.absent = true;
      }
      if (mutation === "base proof collision")
        value.stage!.seqProofs["1"] = "a".repeat(64);
      if (mutation === "cursor progress")
        value.stage!.cursors = ["changes:unexpected"];
      if (mutation === "undefined marker")
        (value.stage as unknown as Record<string, unknown>).storageMode =
          undefined;
      await expectRejected(value);
    }
  );

  it("still rejects raw canonical conflicts in an unmarked legacy stage", async () => {
    const value = completedStage(false);
    value.stage!.entities["booking:1"].canonicalPayload = "{}";
    await expectRejected(value);
  });

  it("keeps original state byte validation active without a marker", () => {
    const value = completedStage(false);
    expect(() =>
      validateHqImplementedSyncState(value, {
        ...HQ_LIVE_V2_VALIDATION_OPTIONS,
        maxStateBytes: 1,
      })
    ).toThrow("INVALID_PERSISTED_STATE");
  });
});
