import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  HqWireChange,
  HqWireEntity,
  HqWireMetadata,
  HqWirePageQuery,
  HqWireReader,
} from "../shared/management-hq-wire";
import {
  createHqImplementedEngine,
  createHqImplementedMemoryStore,
  validateHqImplementedSyncState,
  validateHqImplementedSyncStateAsync,
  type HqImplementedRecord,
  type HqImplementedState,
  type HqImplementedStore,
  type HqImplementedSyncState,
} from "./management-hq-ingestion";
import { canonicalHqJson, getHqReport } from "./management-hq-engine";
import {
  createHqImplementedSampleDirectory,
  createHqImplementedSampleReader,
} from "./management-hq-implemented-fixtures";
import { createHqLargeSyntheticReader } from "./management-hq-large-fixtures";
import {
  decodeHqLiveV2Sync,
  decodeHqLiveV2SyncAsync,
  encodeHqLiveV2Sync,
  encodeHqLiveV2SyncAsync,
  hqJsonUtf8Bytes,
  hqJsonUtf8BytesAsync,
  HQ_LIVE_V2_COMPACT_BYTES,
  HQ_LIVE_V2_EXPANDED_BYTES,
  HQ_LIVE_V2_PRE_CATCHUP_EXPANDED_BYTES,
  HQ_LIVE_V2_PER_PART_EXPANDED_BYTES,
  HQ_LIVE_V2_VALIDATION_OPTIONS,
  validateHqV2Manifest,
} from "./management-hq-storage-v2";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const FP = "a".repeat(64);
const checkpoint = async () => {};
afterEach(() => vi.unstubAllGlobals());
function forbidNetwork() {
  const network = vi.fn(() => {
    throw new Error("External network forbidden");
  });
  vi.stubGlobal("fetch", network);
  return network;
}
async function seed() {
  const store = createHqImplementedMemoryStore();
  expect(
    (
      await createHqImplementedEngine(
        createHqImplementedSampleReader("initial"),
        store
      ).backfill()
    ).status
  ).toBe("applied");
  return store;
}
async function changePage() {
  const base = createHqImplementedSampleReader("amended");
  return {
    base,
    page: await base.changes(
      (await createHqImplementedSampleReader("initial").bookings()).resumeCursor
    ),
  };
}
async function stageChanges(items?: HqWireChange[]) {
  const store = await seed();
  const before = (await store.readSync())!;
  const { base, page } = await changePage();
  let remaining = 3;
  const reader: HqWireReader = {
    ...base,
    changes: async cursor => {
      expect(cursor).toBe(before.published!.resumeCursor);
      return {
        ...copy(page),
        items: copy(items ?? page.items),
        complete: false,
        nextCursor: "sparse-page-two",
        resumeCursor: "pending-only",
      };
    },
  };
  const result = await createHqImplementedEngine(reader, store, {
    shouldContinue: () => remaining-- > 0,
  }).catchup();
  expect(result.status).toBe("yielded");
  return { store, before, staged: (await store.readSync())!, base, page };
}
function record(entity: HqWireEntity): HqImplementedRecord {
  return {
    entity: copy(entity),
    canonicalPayload: canonicalHqJson(entity),
    absent: false,
  };
}
function entityDigest(state: HqImplementedState) {
  const digest = createHash("sha256");
  for (const id of Object.keys(state.entities).sort()) {
    const value = state.entities[id];
    expect(value.canonicalPayload).toBe(canonicalHqJson(value.entity));
    digest
      .update(id)
      .update(value.canonicalPayload)
      .update(String(value.absent));
  }
  return digest.digest("hex");
}

// Reads are fixture pages only: assemble once to avoid a repeated full backfill/CAS.
async function fullPublication() {
  const reader = createHqLargeSyntheticReader({
    bookingCount: 8115,
    paddingBytes: 4800,
  });
  const { ready: _ready, ...metadata } = await reader.status();
  const published: HqImplementedState = {
    wireVersion: "1.0.0",
    version: 1,
    scope: metadata.scope,
    resumeCursor: "",
    metadata,
    entities: {},
    seqProofs: {},
  };
  for (const read of [reader.bookings, reader.businessMappings]) {
    let query: HqWirePageQuery | undefined;
    for (;;) {
      const page = await read(query);
      published.resumeCursor = page.resumeCursor;
      for (const entity of page.items)
        published.entities[`${entity.entityType}:${entity.entityId}`] =
          record(entity);
      if (page.nextCursor === null) break;
      query = { cursor: page.nextCursor };
    }
  }
  const template = Object.values(published.entities).find(
    value => value.entity.entityType === "business"
  )!.entity;
  for (let index = 3; index < 518; index++) {
    const entity = copy(template);
    entity.entityId = 820000001 + index;
    entity.revision = 8116 + index;
    const payload = entity.payload as any;
    payload.orbitTenantId = entity.entityId;
    payload.identity.orbitTenantId = entity.entityId;
    for (const member of [
      ...payload.identity.members,
      ...payload.identity.ownerCandidates,
    ])
      member.tenantId = entity.entityId;
    published.entities[`business:${entity.entityId}`] = record(entity);
  }
  published.metadata.counts = { bookingCount: 8115, businessCount: 518 };
  published.metadata.changeUpper = 8633;
  const sample = Object.values(published.entities).find(
    value => value.entity.entityType === "booking"
  )!;
  // Pad with separately bounded diagnostic strings until publication alone is
  // above half of the UNCHANGED expanded cap. This diagnoses structural duplication.
  const padding = (sample.entity.payload as any).syntheticDiagnostics
    .padding as string[];
  padding.push("S".repeat(3200));
  for (const value of Object.values(published.entities)) {
    if (value.entity.entityType !== "booking") continue;
    (value.entity.payload as any).syntheticDiagnostics.padding = [...padding];
    value.canonicalPayload = canonicalHqJson(value.entity);
  }
  return { reader, published };
}

describe("sparse catchup internal persistence, original source/financial contract", () => {
  it("stores only a changed full entity/new proof, keeps the original publication and continues from the exact opaque cursor", async () => {
    const network = forbidNetwork();
    const { before, staged, base, page } = await stageChanges();
    expect(staged.published).toEqual(before.published);
    expect(staged.stage).toMatchObject({
      storageMode: "sparse-catchup-v1",
      basePublishedVersion: before.published!.version,
      sparseBasePublishedVersion: before.published!.version,
      pages: 1,
      recordsRead: 1,
      cursor: "sparse-page-two",
      pendingResumeCursor: "pending-only",
    });
    expect(Object.keys(staged.stage!.entities)).toEqual(["booking:1"]);
    expect(Object.keys(staged.stage!.seqProofs)).toEqual(["2"]);
    expect(staged.stage!.entities["booking:1"]).toEqual(
      record({
        entityType: page.items[0].entityType,
        entityId: page.items[0].entityId,
        revision: page.items[0].revision,
        payload: page.items[0].payload,
      } as HqWireEntity)
    );
    const encoded = encodeHqLiveV2Sync(staged, FP);
    const restored = decodeHqLiveV2Sync(
      encoded.manifest,
      new Map(encoded.chunks.map(chunk => [chunk.id, chunk.serialized])),
      FP
    );
    expect(restored).toEqual(staged);
    const calls: string[] = [];
    const store = createHqImplementedMemoryStore(restored);
    const result = await createHqImplementedEngine(
      {
        ...base,
        changes: async cursor => {
          calls.push(cursor);
          return { ...copy(page), items: [] };
        },
      },
      store,
      { cooperativeCheckpoint: checkpoint }
    ).sync();
    expect(result.status).toBe("applied");
    expect(calls).toEqual(["sparse-page-two"]);
    expect((await store.readSync())!.stage).toBeNull();
    const final = (await store.readSync())!.published!;
    expect(final.entities["business:90052"]).toEqual(
      before.published!.entities["business:90052"]
    );
    expect(final.entities["booking:1"]).toEqual(
      staged.stage!.entities["booking:1"]
    );
    expect(final.resumeCursor).toBe(page.resumeCursor);
    const report = await getHqReport(
      final,
      createHqImplementedSampleDirectory(),
      { year: 2026 }
    );
    expect(report.status).toBe("available");
    expect(network).not.toHaveBeenCalled();
  });

  it("preserves raw extras and exact pence through business replacements, tombstones, cancellation and registration", async () => {
    const network = forbidNetwork();
    const store = await seed();
    const { base, page } = await changePage();
    const booking = copy(page.items[0]);
    (booking.payload as any).additionalDiagnostics = {
      penny: "0.01",
      unicode: "é\\u0000",
      nested: [1, null, { exact: "001.00" }],
    };
    const business = copy(
      (await store.readSync())!.published!.entities["business:90052"].entity
    );
    business.revision = 3;
    (business.payload as any).account.businessName = "Changed exact business";
    const changes = [
      booking,
      { ...business, seq: 3, operation: "upsert" } as HqWireChange,
    ];
    expect(
      (
        await createHqImplementedEngine(
          {
            ...base,
            changes: async () => ({
              ...copy(page),
              generationId: 3,
              changeUpper: 3,
              items: changes,
            }),
          },
          store
        ).catchup()
      ).status
    ).toBe("applied");
    const publication = (await store.readSync())!.published!;
    expect(publication.entities["booking:1"].entity.payload).toEqual(
      booking.payload
    );
    expect(publication.entities["booking:1"].canonicalPayload).toBe(
      canonicalHqJson(publication.entities["booking:1"].entity)
    );
    expect(publication.entities["business:90052"]).toEqual(record(business));
    for (const sample of ["cancelled", "registered"] as const) {
      // Fixture cancellation starts at generation 3/changeUpper 3; use a fresh
      // source-bank seed to exercise its original exactly supplied contract.
      const scenario = await seed();
      expect(
        (
          await createHqImplementedEngine(
            createHqImplementedSampleReader(sample),
            scenario
          ).backfill()
        ).status
      ).toBe("applied");
      const original = (await scenario.readSync())!.published!;
      const result = await createHqImplementedEngine(
        createHqImplementedSampleReader(sample),
        scenario
      ).catchup();
      expect(result).toMatchObject({
        status: "applied",
        unchanged: true,
        state: original,
      });
    }
    const tombstone: HqWireChange = {
      entityType: "business",
      entityId: 90052,
      revision: 4,
      seq: 4,
      operation: "delete",
      payload: {
        deleted: true,
        reason: "source_absent_or_now_explicit_demo",
        entityType: "business",
        entityId: 90052,
      },
    };
    expect(
      (
        await createHqImplementedEngine(
          {
            ...base,
            changes: async () => ({
              ...copy(page),
              generationId: 4,
              changeUpper: 4,
              items: [tombstone],
            }),
          },
          store
        ).catchup()
      ).status
    ).toBe("applied");
    const report = await getHqReport(
      (await store.readSync())!.published!,
      createHqImplementedSampleDirectory(),
      { year: 2026 }
    );
    expect(report.bookings[0].currentOwner).toBeNull();
    expect(report.totals.grossSales.knownSum).toBe("11000.00");
    expect(network).not.toHaveBeenCalled();
  });

  it("uses base replay proofs without retaining duplicates, including historical events after a newer revision", async () => {
    const store = await seed();
    const { base, page } = await changePage();
    expect(
      (await createHqImplementedEngine(base, store).catchup()).status
    ).toBe("applied");
    const newer = copy(page.items[0]);
    newer.seq = 3;
    newer.revision = 3;
    (newer.payload as any).bookingRef = "newest";
    const latestPage = {
      ...copy(page),
      generationId: 3,
      changeUpper: 3,
      resumeCursor: "latest-committed",
      items: [newer],
    };
    expect(
      (
        await createHqImplementedEngine(
          { ...base, changes: async () => latestPage },
          store
        ).catchup()
      ).status
    ).toBe("applied");
    const before = (await store.readSync())!;
    let remaining = 3;
    const replayPage = {
      ...copy(latestPage),
      items: copy(page.items),
      complete: false,
      nextCursor: "replay-continuation",
    };
    expect(
      (
        await createHqImplementedEngine(
          { ...base, changes: async () => replayPage },
          store,
          { shouldContinue: () => remaining-- > 0 }
        ).catchup()
      ).status
    ).toBe("yielded");
    const staged = (await store.readSync())!;
    expect(staged.stage!.entities).toEqual({});
    expect(staged.stage!.seqProofs).toEqual({});
    expect(staged.stage!.lastSeq).toBe(2);
    expect(() => validateHqImplementedSyncState(staged)).not.toThrow();
    expect(
      await createHqImplementedEngine(
        { ...base, changes: async () => ({ ...copy(latestPage), items: [] }) },
        store
      ).sync()
    ).toMatchObject({
      status: "applied",
      unchanged: true,
      state: before.published,
    });
    const conflict = copy(page.items[0]);
    (conflict.payload as any).bookingRef = "conflicting";
    expect(
      await createHqImplementedEngine(
        {
          ...base,
          changes: async () => ({ ...copy(latestPage), items: [conflict] }),
        },
        store
      ).catchup()
    ).toMatchObject({ status: "unavailable", code: "SEQUENCE_CONFLICT" });
  });

  it("continues valid unmarked full stages and keeps legacy V2 grammar unchanged", async () => {
    const { staged, before, base, page } = await stageChanges();
    delete staged.stage!.storageMode;
    delete staged.stage!.sparseBasePublishedVersion;
    staged.stage!.entities = {
      ...copy(before.published!.entities),
      ...staged.stage!.entities,
    };
    staged.stage!.seqProofs = {
      ...before.published!.seqProofs,
      ...staged.stage!.seqProofs,
    };
    expect(() => validateHqImplementedSyncState(staged)).not.toThrow();
    const encoded = encodeHqLiveV2Sync(staged, FP);
    expect(Object.hasOwn(encoded.manifest.sync.stage!, "storageMode")).toBe(
      false
    );
    expect(
      Object.hasOwn(encoded.manifest.sync.stage!, "sparseBasePublishedVersion")
    ).toBe(false);
    const restored = decodeHqLiveV2Sync(
      encoded.manifest,
      new Map(encoded.chunks.map(chunk => [chunk.id, chunk.serialized])),
      FP
    );
    expect(
      (
        await createHqImplementedEngine(
          { ...base, changes: async () => ({ ...copy(page), items: [] }) },
          createHqImplementedMemoryStore(restored)
        ).sync()
      ).status
    ).toBe("applied");
  });

  it("retains only one delta/proof for same-sequence delivery across pages and refuses conflicting or stale base/delta replacements", async () => {
    const { staged, base, page } = await stageChanges();
    const repeated = createHqImplementedMemoryStore(staged);
    expect(
      (
        await createHqImplementedEngine(
          {
            ...base,
            changes: async cursor => {
              expect(cursor).toBe("sparse-page-two");
              return copy(page);
            },
          },
          repeated
        ).sync()
      ).status
    ).toBe("applied");
    expect(
      Object.keys((await repeated.readSync())!.published!.seqProofs)
    ).toEqual(["2"]);
    const conflict = copy(page.items[0]);
    (conflict.payload as any).bookingRef = "same seq conflict";
    const conflicted = createHqImplementedMemoryStore(staged);
    expect(
      await createHqImplementedEngine(
        {
          ...base,
          changes: async () => ({ ...copy(page), items: [conflict] }),
        },
        conflicted
      ).sync()
    ).toMatchObject({ code: "SEQUENCE_CONFLICT" });
    expect((await conflicted.readSync())!.published).toEqual(staged.published);
    const stale = copy(page.items[0]);
    stale.seq = 3;
    stale.revision = 1;
    const againstDelta = createHqImplementedMemoryStore(staged);
    expect(
      await createHqImplementedEngine(
        {
          ...base,
          changes: async () => ({
            ...copy(page),
            generationId: 3,
            changeUpper: 3,
            items: [stale],
          }),
        },
        againstDelta
      ).sync()
    ).toMatchObject({ code: "GENERATION_METADATA_DRIFT" });
    const publishedOnly = (await repeated.readSync())!;
    const againstBase = createHqImplementedMemoryStore(publishedOnly);
    expect(
      await createHqImplementedEngine(
        {
          ...base,
          changes: async () => ({
            ...copy(page),
            generationId: 3,
            changeUpper: 3,
            items: [stale],
          }),
        },
        againstBase
      ).catchup()
    ).toMatchObject({ code: "STALE_REVISION" });
    stale.revision = 2;
    (stale.payload as any).bookingRef = "equal revision conflict";
    expect(
      await createHqImplementedEngine(
        {
          ...base,
          changes: async () => ({
            ...copy(page),
            generationId: 3,
            changeUpper: 3,
            items: [stale],
          }),
        },
        againstBase
      ).catchup()
    ).toMatchObject({ code: "REVISION_CONFLICT" });
  });

  it("an empty new generation publishes only source metadata/cursor while preserving exact raw entities", async () => {
    const store = await seed();
    const before = (await store.readSync())!;
    const { base, page } = await changePage();
    const result = await createHqImplementedEngine(
      { ...base, changes: async () => ({ ...copy(page), items: [] }) },
      store
    ).catchup();
    expect(result).toMatchObject({
      status: "applied",
      unchanged: false,
      state: { metadata: { generationId: 2, changeUpper: 2 } },
    });
    expect((await store.readSync())!.published!.entities).toEqual(
      before.published!.entities
    );
    expect((await store.readSync())!.published!.seqProofs).toEqual(
      before.published!.seqProofs
    );
  });

  it("a new sequence carrying an equal canonical full entity stores only its new proof", async () => {
    const store = await seed();
    const before = (await store.readSync())!;
    const { base, page } = await changePage();
    const change = {
      ...copy(before.published!.entities["booking:1"].entity),
      seq: 2,
      operation: "upsert",
    } as HqWireChange;
    let remaining = 3;
    expect(
      (
        await createHqImplementedEngine(
          {
            ...base,
            changes: async () => ({
              ...copy(page),
              items: [change],
              complete: false,
              nextCursor: "equal-new-sequence",
            }),
          },
          store,
          { shouldContinue: () => remaining-- > 0 }
        ).catchup()
      ).status
    ).toBe("yielded");
    const staged = (await store.readSync())!;
    expect(staged.stage!.entities).toEqual({});
    expect(Object.keys(staged.stage!.seqProofs)).toEqual(["2"]);
    expect(() => validateHqImplementedSyncState(staged)).not.toThrow();
    expect(
      (
        await createHqImplementedEngine(
          { ...base, changes: async () => ({ ...copy(page), items: [] }) },
          store
        ).sync()
      ).status
    ).toBe("applied");
    expect((await store.readSync())!.published!.entities).toEqual(
      before.published!.entities
    );
    expect(Object.keys((await store.readSync())!.published!.seqProofs)).toEqual(
      ["2"]
    );
  });

  it("equal canonical replacement can restore an absent base without aliasing or duplicating any other record", async () => {
    const original = (await (await seed()).readSync())!;
    original.published!.entities["booking:1"].absent = true;
    const store = createHqImplementedMemoryStore(original);
    const { base, page } = await changePage();
    const entity = copy(original.published!.entities["booking:1"].entity);
    const change = { ...entity, seq: 2, operation: "upsert" } as HqWireChange;
    expect(
      (
        await createHqImplementedEngine(
          {
            ...base,
            changes: async () => ({ ...copy(page), items: [change] }),
          },
          store
        ).catchup()
      ).status
    ).toBe("applied");
    expect(
      (await store.readSync())!.published!.entities["booking:1"].absent
    ).toBe(false);
    expect(original.published!.entities["booking:1"].absent).toBe(true);
  });

  it("an incomplete changed-page source failure keeps the exact sparse stage and visible publication", async () => {
    const { store, staged, base } = await stageChanges();
    expect(
      await createHqImplementedEngine(
        {
          ...base,
          changes: async cursor => {
            expect(cursor).toBe("sparse-page-two");
            throw Object.assign(new Error("offline unavailability"), {
              code: "UNAVAILABLE",
            });
          },
        },
        store
      ).sync()
    ).toMatchObject({
      status: "unavailable",
      code: "UNAVAILABLE",
      state: staged.published,
    });
    expect(await store.readSync()).toEqual(staged);
  });

  it("restarts a partial sparse stage via original 410 backfill intent and explicit restart without changing the last good view", async () => {
    const { store, before, base } = await stageChanges();
    const changes = vi.fn(async () => {
      throw Object.assign(new Error("expired"), {
        status: 410,
        code: "RESTART_REQUIRED",
      });
    });
    let writes = 0;
    const inspecting: HqImplementedStore = {
      readSync: () => store.readSync(),
      compareAndSwapSync: async (expected, next) => {
        if (++writes === 1) {
          expect(next.published).toEqual(before.published);
          expect(next.stage).toMatchObject({
            kind: "backfill",
            metadata: null,
            pages: 0,
          });
          expect(Object.hasOwn(next.stage!, "storageMode")).toBe(false);
          expect(Object.hasOwn(next.stage!, "sparseBasePublishedVersion")).toBe(
            false
          );
        }
        return store.compareAndSwapSync(expected, next);
      },
    };
    expect(
      (await createHqImplementedEngine({ ...base, changes }, inspecting).sync())
        .status
    ).toBe("applied");
    expect(changes).toHaveBeenCalledOnce();
    const second = await stageChanges();
    expect(
      (
        await createHqImplementedEngine(
          second.base,
          second.store
        ).restartBackfill()
      ).status
    ).toBe("applied");
    expect((await second.store.readSync())!.stage).toBeNull();
  });

  it.each([
    [
      "base pin",
      (value: HqImplementedSyncState) => {
        value.stage!.basePublishedVersion!++;
      },
    ],
    [
      "unknown marker",
      (value: HqImplementedSyncState) => {
        (value.stage as any).storageMode = "sparse-catchup-v2";
      },
    ],
    [
      "marker on backfill",
      (value: HqImplementedSyncState) => {
        value.stage!.kind = "backfill";
      },
    ],
    [
      "stripped marker leaves sparse-only field",
      (value: HqImplementedSyncState) => {
        delete value.stage!.storageMode;
      },
    ],
    [
      "missing sparse-only field",
      (value: HqImplementedSyncState) => {
        delete value.stage!.sparseBasePublishedVersion;
      },
    ],
    [
      "undefined sparse-only field",
      (value: HqImplementedSyncState) => {
        value.stage!.sparseBasePublishedVersion = undefined;
      },
    ],
    [
      "mismatched sparse publication pin",
      (value: HqImplementedSyncState) => {
        value.stage!.sparseBasePublishedVersion!++;
      },
    ],
    [
      "unmarked undefined sparse-only field",
      (value: HqImplementedSyncState) => {
        delete value.stage!.storageMode;
        value.stage!.sparseBasePublishedVersion = undefined;
      },
    ],
    [
      "undefined marker",
      (value: HqImplementedSyncState) => {
        value.stage!.storageMode = undefined;
      },
    ],
    [
      "redundant equal base record",
      (value: HqImplementedSyncState) => {
        value.stage!.entities["booking:1"] = copy(
          value.published!.entities["booking:1"]
        );
      },
    ],
    [
      "cursor progress mismatch",
      (value: HqImplementedSyncState) => {
        value.stage!.cursors = [];
      },
    ],
    [
      "stale revision",
      (value: HqImplementedSyncState) => {
        value.stage!.entities["booking:1"] = record(
          value.published!.entities["booking:1"].entity
        );
        value.stage!.entities["booking:1"].entity.revision = 0;
      },
    ],
    [
      "equal canonical conflict",
      (value: HqImplementedSyncState) => {
        const entity = copy(value.published!.entities["booking:1"].entity);
        (entity.payload as any).bookingRef = "conflict";
        value.stage!.entities["booking:1"] = record(entity);
      },
    ],
    [
      "raw canonical conflict",
      (value: HqImplementedSyncState) => {
        value.stage!.entities["booking:1"].canonicalPayload = "{}";
      },
    ],
    [
      "absence reconciliation",
      (value: HqImplementedSyncState) => {
        value.stage!.entities["booking:1"].absent = true;
      },
    ],
    [
      "base proof collision",
      (value: HqImplementedSyncState) => {
        value.stage!.seqProofs["1"] = "a".repeat(64);
      },
    ],
    [
      "proof beyond last seq",
      (value: HqImplementedSyncState) => {
        value.stage!.metadata!.changeUpper = 3;
        value.stage!.seqProofs["3"] = "a".repeat(64);
      },
    ],
    [
      "replacement without new proof",
      (value: HqImplementedSyncState) => {
        value.stage!.seqProofs = {};
        value.stage!.lastSeq = 1;
        value.published!.seqProofs["1"] = "a".repeat(64);
      },
    ],
    [
      "generation regression",
      (value: HqImplementedSyncState) => {
        value.stage!.metadata!.generationId = 0;
      },
    ],
    [
      "invalid counts",
      (value: HqImplementedSyncState) => {
        (value.stage!.metadata!.counts as any).bookingCount = -1;
      },
    ],
    [
      "records progress",
      (value: HqImplementedSyncState) => {
        value.stage!.recordsRead = 0;
      },
    ],
    [
      "pending cursor",
      (value: HqImplementedSyncState) => {
        value.stage!.pendingResumeCursor = null;
      },
    ],
    [
      "incomplete cursor",
      (value: HqImplementedSyncState) => {
        value.stage!.cursor = null;
      },
    ],
    [
      "membership",
      (value: HqImplementedSyncState) => {
        value.stage!.feedKeys.booking = ["booking:1"];
      },
    ],
  ] as const)(
    "refuses %s corruption before source calls in sync and sync/async validators",
    async (_label, mutate) => {
      const { staged, base } = await stageChanges();
      mutate(staged);
      expect(() => validateHqImplementedSyncState(staged)).toThrow(
        "INVALID_PERSISTED_STATE"
      );
      await expect(
        validateHqImplementedSyncStateAsync(staged, {}, checkpoint)
      ).rejects.toThrow("INVALID_PERSISTED_STATE");
      const calls = Object.values(base).map(method => vi.fn(method));
      const reader = Object.fromEntries(
        Object.keys(base).map((name, index) => [name, calls[index]])
      ) as unknown as HqWireReader;
      const compareAndSwapSync = vi.fn(async () => false);
      // A JSON-copying memory store would silently drop explicit undefined fields.
      const store: HqImplementedStore = {
        readSync: async () => staged,
        compareAndSwapSync,
      };
      for (const cooperativeCheckpoint of [undefined, checkpoint]) {
        expect(
          await createHqImplementedEngine(reader, store, {
            cooperativeCheckpoint,
          }).sync()
        ).toMatchObject({
          status: "unavailable",
          code: "INVALID_PERSISTED_STATE",
          state: null,
        });
        expect(
          await createHqImplementedEngine(reader, store, {
            cooperativeCheckpoint,
          }).catchup()
        ).toMatchObject({ status: "unavailable", state: null });
      }
      for (const call of calls) expect(call).not.toHaveBeenCalled();
      expect(compareAndSwapSync).not.toHaveBeenCalled();
      expect(() => encodeHqLiveV2Sync(staged, FP)).toThrow(
        "HQ_V2_INVALID_STATE"
      );
      await expect(
        encodeHqLiveV2SyncAsync(staged, FP, checkpoint)
      ).rejects.toThrow("HQ_V2_INVALID_STATE");
    }
  );

  it("refuses non-positive, non-integer and non-number sparse pins without treating them as a legacy field", async () => {
    const { staged, base } = await stageChanges();
    const status = vi.spyOn(base, "status");
    for (const pin of [
      null,
      0,
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
      "1",
      NaN,
      Infinity,
    ]) {
      const value = copy(staged);
      (
        value.stage as unknown as Record<string, unknown>
      ).sparseBasePublishedVersion = pin;
      expect(() => validateHqImplementedSyncState(value)).toThrow(
        "INVALID_PERSISTED_STATE"
      );
      await expect(
        validateHqImplementedSyncStateAsync(value, {}, checkpoint)
      ).rejects.toThrow("INVALID_PERSISTED_STATE");
      expect(() => encodeHqLiveV2Sync(value, FP)).toThrow(
        "HQ_V2_INVALID_STATE"
      );
      await expect(
        encodeHqLiveV2SyncAsync(value, FP, checkpoint)
      ).rejects.toThrow("HQ_V2_INVALID_STATE");
      expect(
        await createHqImplementedEngine(base, {
          readSync: async () => value,
          compareAndSwapSync: vi.fn(async () => false),
        }).sync()
      ).toMatchObject({ code: "INVALID_PERSISTED_STATE", state: null });
    }
    expect(status).not.toHaveBeenCalled();
  });

  it("requires exactly the paired sparse fields in the manifest skeleton before decoding", async () => {
    const { staged } = await stageChanges();
    const encoded = encodeHqLiveV2Sync(staged, FP);
    const chunks = new Map(
      encoded.chunks.map(chunk => [chunk.id, chunk.serialized])
    );
    const mutations = [
      (stage: Record<string, unknown>) => {
        delete stage.storageMode;
      },
      (stage: Record<string, unknown>) => {
        delete stage.sparseBasePublishedVersion;
      },
      (stage: Record<string, unknown>) => {
        stage.sparseBasePublishedVersion = undefined;
      },
      (stage: Record<string, unknown>) => {
        delete stage.storageMode;
        stage.sparseBasePublishedVersion = undefined;
      },
      (stage: Record<string, unknown>) => {
        stage.storageMode = undefined;
      },
      (stage: Record<string, unknown>) => {
        stage.sparseBasePublishedVersion = staged.published!.version + 1;
      },
      (stage: Record<string, unknown>) => {
        stage.unrecognizedSparseField = true;
      },
    ];
    for (const mutate of mutations) {
      const manifest = copy(encoded.manifest);
      mutate(manifest.sync.stage as unknown as Record<string, unknown>);
      expect(() => validateHqV2Manifest(manifest, staged.version, FP)).toThrow(
        "HQ_V2_INVALID_MANIFEST"
      );
      expect(() => decodeHqLiveV2Sync(manifest, chunks, FP)).toThrow(
        "HQ_V2_INVALID_STATE"
      );
      await expect(
        decodeHqLiveV2SyncAsync(manifest, chunks, FP, checkpoint)
      ).rejects.toThrow("HQ_V2_INVALID_STATE");
    }
  });

  it("enforces resolved base+delta entity/proof caps, not just sparse map counts", async () => {
    const { staged } = await stageChanges();
    const entity = copy(staged.stage!.entities["booking:1"].entity);
    entity.entityId = 2;
    (entity.payload as any).orbitBookingId = 2;
    staged.stage!.entities = { "booking:2": record(entity) };
    expect(() =>
      validateHqImplementedSyncState(staged, { maxRecords: 2 })
    ).toThrow("INVALID_PERSISTED_STATE");
    const { base } = await changePage();
    expect(
      await createHqImplementedEngine(
        base,
        createHqImplementedMemoryStore(staged),
        { maxRecords: 2 }
      ).sync()
    ).toMatchObject({ code: "STATE_RECORD_CAP_EXCEEDED" });
  });

  it("enforces cumulative replay proofs over base plus sparse proofs", async () => {
    const { staged, base } = await stageChanges();
    staged.published!.seqProofs["1"] = "a".repeat(64);
    expect(() =>
      validateHqImplementedSyncState(staged, { maxRecords: 2 })
    ).not.toThrow();
    staged.published!.metadata.changeUpper = 2;
    staged.published!.seqProofs["2"] = staged.stage!.seqProofs["2"];
    staged.stage!.metadata!.changeUpper = 3;
    staged.stage!.seqProofs = { "3": "b".repeat(64) };
    staged.stage!.lastSeq = 3;
    staged.stage!.entities = {};
    expect(() =>
      validateHqImplementedSyncState(staged, { maxRecords: 2 })
    ).toThrow("INVALID_PERSISTED_STATE");
    expect(
      await createHqImplementedEngine(
        base,
        createHqImplementedMemoryStore(staged),
        { maxRecords: 2 }
      ).sync()
    ).toMatchObject({ code: "REPLAY_PROOF_CAP_EXCEEDED" });
  });

  it("atomically refuses publication when original final CAS loses, returning the newer last-good publication", async () => {
    const { staged, before, base, page } = await stageChanges();
    let current = copy(staged),
      writes = 0;
    const winner = copy(before);
    winner.version = 99;
    winner.published!.version = 2;
    const store: HqImplementedStore = {
      readSync: async () => copy(current),
      compareAndSwapSync: async (expected, next) => {
        expect(expected).toBe(current.version);
        if (++writes === 2) {
          current = copy(winner);
          return false;
        }
        current = copy(next);
        return true;
      },
    };
    expect(
      await createHqImplementedEngine(
        { ...base, changes: async () => ({ ...copy(page), items: [] }) },
        store
      ).sync()
    ).toMatchObject({
      status: "unavailable",
      code: "CAS_CONFLICT",
      state: winner.published,
    });
    expect(writes).toBe(2);
    expect(current).toEqual(winner);
  });
});

describe("full 8115-booking sparse no-op, preserved per-part storage caps", () => {
  it("avoids the old duplicate-state budget, preserves every exact entity/financial total, and reuses published chunks", async () => {
    const network = forbidNetwork();
    const { reader, published } = await fullPublication();
    const initial: HqImplementedSyncState = {
      version: 1,
      published,
      stage: null,
    };
    const originalDigest = entityDigest(published);
    const originalBytes = hqJsonUtf8Bytes(initial);
    expect(Object.keys(published.entities)).toHaveLength(8633);
    expect(originalBytes * 2).toBeGreaterThan(
      HQ_LIVE_V2_PRE_CATCHUP_EXPANDED_BYTES
    );
    expect(originalBytes).toBeLessThan(HQ_LIVE_V2_PER_PART_EXPANDED_BYTES);
    const before = await getHqReport(
      published,
      { resolve: async () => null },
      { year: 2026 },
      { details: { kind: "summary" } }
    );
    expect(before).toMatchObject({
      status: "available",
      totals: {
        bookingCount: 4869,
        grossSales: { knownSum: "5842800.00" },
        grossProfit: { knownSum: "973800.00" },
      },
      cohorts: { pendingCount: 3246, cancelledCount: 1623 },
    });
    const original = encodeHqLiveV2Sync(initial, FP);
    let current = initial;
    const writes: HqImplementedSyncState[] = [];
    // This deliberately borrowed immutable base exposes engine cloning/mutation:
    // every staged CAS must retain that identical publication reference.
    const store: HqImplementedStore = {
      readSync: async () => current,
      compareAndSwapSync: async (expected, next) => {
        expect(expected).toBe(current.version);
        if (next.stage) expect(next.published).toBe(published);
        writes.push(next);
        current = next;
        return true;
      },
    };
    const noop: HqWireReader = {
      ...reader,
      status: async () => ({ ...copy(published.metadata), ready: true }),
      changes: async () => ({
        ...copy(published.metadata),
        entityType: "mixed",
        items: [],
        complete: true,
        nextCursor: null,
        resumeCursor: published.resumeCursor,
        checkpointInstructions:
          "Persist only after the complete fixture changes generation.",
      }),
    };
    const result = await createHqImplementedEngine(noop, store, {
      ...HQ_LIVE_V2_VALIDATION_OPTIONS,
      cooperativeCheckpoint: checkpoint,
      measureStateBytesAsync: (value, max) =>
        hqJsonUtf8BytesAsync(value, max, checkpoint),
    }).catchup();
    if (result.status !== "applied")
      throw new Error(
        `Full-size no-op failed: ${result.code}; writes=${writes.length}; phase=${current.stage?.phase ?? "none"}`
      );
    expect(result).toMatchObject({
      status: "applied",
      unchanged: true,
      pages: 1,
      recordsRead: 0,
    });
    expect(writes).toHaveLength(2);
    const staged = writes[0];
    expect(staged.stage!.entities).toEqual({});
    expect(staged.stage!.seqProofs).toEqual({});
    expect(staged.published).toBe(published);
    expect(hqJsonUtf8Bytes(staged) - originalBytes).toBeLessThan(2048);
    expect(() =>
      validateHqImplementedSyncState(staged, HQ_LIVE_V2_VALIDATION_OPTIONS)
    ).not.toThrow();
    const encoded = await encodeHqLiveV2SyncAsync(staged, FP, checkpoint);
    expect(encoded.manifest.expandedBytes).toBeLessThan(
      HQ_LIVE_V2_EXPANDED_BYTES
    );
    expect(encoded.manifest.compactBytes).toBeLessThan(
      HQ_LIVE_V2_COMPACT_BYTES
    );
    expect(
      encoded.manifest.groups
        .filter(group => group.part === "stage")
        .map(group => group.kind)
    ).toEqual(["aux"]);
    expect(
      encoded.manifest.groups.filter(group => group.part === "published")
    ).toEqual(original.manifest.groups);
    const originalChunks = new Set(original.chunks.map(chunk => chunk.id));
    expect(
      encoded.chunks.filter(chunk => originalChunks.has(chunk.id))
    ).toHaveLength(original.chunks.length);
    expect(() =>
      validateHqV2Manifest(encoded.manifest, staged.version, FP)
    ).not.toThrow();
    const restored = await decodeHqLiveV2SyncAsync(
      encoded.manifest,
      new Map(encoded.chunks.map(chunk => [chunk.id, chunk.serialized])),
      FP,
      checkpoint
    );
    expect(restored.stage!.storageMode).toBe("sparse-catchup-v1");
    expect(restored.stage!.sparseBasePublishedVersion).toBe(published.version);
    expect(entityDigest(restored.published!)).toBe(originalDigest);
    const resultState = result.status === "applied" ? result.state : null;
    expect(resultState).not.toBeNull();
    expect(entityDigest(resultState!)).toBe(originalDigest);
    expect(entityDigest(published)).toBe(originalDigest);
    expect(entityDigest(current.published!)).toBe(originalDigest);
    const after = await getHqReport(
      current.published!,
      { resolve: async () => null },
      { year: 2026 },
      { details: { kind: "summary" } }
    );
    expect(after).toEqual(before);
    const changed = copy(
      current.published!.entities["booking:810000001"].entity
    );
    (changed.payload as any).bookingRef = "owned-result-only";
    current.published!.entities["booking:810000001"] = record(changed);
    expect(entityDigest(published)).toBe(originalDigest);
    expect(network).not.toHaveBeenCalled();
    console.log("SPARSE_CAPACITY", {
      originalBytes,
      stagedBytes: encoded.manifest.expandedBytes,
      compactBytes: encoded.manifest.compactBytes,
      entityCount: Object.keys(published.entities).length,
      chunksReused: original.chunks.length,
    });
  }, 240000);
});
