import { describe, expect, it, vi } from "vitest";
import { createHqCpuCheckpoint } from "./management-hq-cooperative";
import {
  decodeHqLiveV2Sync,
  decodeHqLiveV2SyncAsync,
  encodeHqLiveV2Sync,
  hqJsonUtf8Bytes,
  hqJsonUtf8BytesAsync,
  HqV2CapacityError,
  isHqLiveV2CapacityError,
} from "./management-hq-storage-v2";

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected rejection");
}
async function rejected(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected rejection");
}
function expectCapacity(error: unknown, limit: number) {
  expect(error).toBeInstanceOf(HqV2CapacityError);
  expect(isHqLiveV2CapacityError(error)).toBe(true);
  expect(error).toMatchObject({
    code: "HQ_V2_CAPACITY_EXCEEDED",
    dimension: "expanded",
    limit,
    message: "HQ_V2_JSON_BYTE_CAP_EXCEEDED",
  });
  expect((error as { observed: number }).observed).toBeGreaterThan(limit);
}

describe("native exact-byte measurement capacity", () => {
  it.each(["", "é", "😀", "\ud800", "\udfff", "\ud800\udfff", '"\\\n\u0000'])(
    "keeps sync and real async native JSON bytes and tiny cap boundaries %#",
    async text => {
      const value = { text };
      const bytes = Buffer.byteLength(JSON.stringify(value), "utf8");
      expect(hqJsonUtf8Bytes(value, bytes)).toBe(bytes);
      expect(
        await hqJsonUtf8BytesAsync(value, bytes, createHqCpuCheckpoint())
      ).toBe(bytes);
      expectCapacity(
        thrown(() => hqJsonUtf8Bytes(value, bytes - 1)),
        bytes - 1
      );
      expectCapacity(
        await rejected(() =>
          hqJsonUtf8BytesAsync(value, bytes - 1, createHqCpuCheckpoint())
        ),
        bytes - 1
      );
    }
  );

  it("records actual overflow without accepting an invalid later child", async () => {
    const value = { a: "prefix", z: BigInt(1) };
    expectCapacity(
      thrown(() => hqJsonUtf8Bytes(value, 1)),
      1
    );
    expectCapacity(
      await rejected(() =>
        hqJsonUtf8BytesAsync(value, 1, createHqCpuCheckpoint())
      ),
      1
    );
    expect(hqJsonUtf8Bytes(undefined, 0)).toBe(0);
    expect(
      await hqJsonUtf8BytesAsync(undefined, 0, createHqCpuCheckpoint())
    ).toBe(0);
  });

  it.each([
    new Error("HQ_V2_JSON_BYTE_CAP_EXCEEDED"),
    new Error("HQ_V2_CAPACITY_EXCEEDED"),
    {
      name: "HqV2CapacityError",
      message: "HQ_V2_JSON_BYTE_CAP_EXCEEDED",
      code: "HQ_V2_CAPACITY_EXCEEDED",
      dimension: "expanded",
      limit: 0,
      observed: 99,
    },
    new HqV2CapacityError("expanded", 0, 99),
  ])(
    "does not classify a caller-thrown message or shape as overflow %#",
    async forgery => {
      if (!(forgery instanceof HqV2CapacityError))
        expect(isHqLiveV2CapacityError(forgery)).toBe(false);
      const value = {
        toJSON() {
          throw forgery;
        },
      };
      for (const error of [
        thrown(() => hqJsonUtf8Bytes(value, 0)),
        await rejected(() =>
          hqJsonUtf8BytesAsync(value, 0, createHqCpuCheckpoint())
        ),
      ]) {
        expect(isHqLiveV2CapacityError(error)).toBe(false);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe("HQ_V2_INVALID_JSON");
      }
    }
  );

  it("preserves checkpoint failure identity before reporting the same fragment's overflow", async () => {
    const denial = new Error("AUTHORITY_REVOKED");
    const checkpoint = vi.fn(async () => {
      throw denial;
    });
    const error = await rejected(() =>
      hqJsonUtf8BytesAsync(null, 0, checkpoint)
    );
    expect(checkpoint).toHaveBeenCalledTimes(1);
    expect(error).toBe(denial);
    expect(isHqLiveV2CapacityError(error)).toBe(false);
  });

  it("preserves real CPU authority guard failure over the same tiny overflow", async () => {
    const denial = new Error("AUTHORITY_REVOKED");
    const guard = vi.fn(async () => {
      throw denial;
    });
    const checkpoint = createHqCpuCheckpoint(guard);
    await new Promise(resolve => setTimeout(resolve, 12));
    expect(
      await rejected(() => hqJsonUtf8BytesAsync(null, 0, checkpoint))
    ).toBe(denial);
    expect(guard).toHaveBeenCalledTimes(1);
    expect(await rejected(checkpoint)).toBe(denial);
  });

  it("keeps persisted byte corruption a decoder failure, not capacity", async () => {
    const fingerprint = "a".repeat(64);
    const encoded = encodeHqLiveV2Sync(
      { version: 1, published: null, stage: null },
      fingerprint
    );
    encoded.manifest.expandedBytes--;
    for (const error of [
      thrown(() =>
        decodeHqLiveV2Sync(encoded.manifest, new Map(), fingerprint)
      ),
      await rejected(() =>
        decodeHqLiveV2SyncAsync(
          encoded.manifest,
          new Map(),
          fingerprint,
          createHqCpuCheckpoint()
        )
      ),
    ]) {
      expect(isHqLiveV2CapacityError(error)).toBe(false);
      expect((error as Error).message).toBe("HQ_V2_INVALID_STATE");
    }
  });
});
