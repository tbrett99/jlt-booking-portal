import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHqLiveService } from "./management-hq-live-service";
import { createHqLiveConfig } from "./management-hq-live-config";
import {
  createHqLiveStore,
  HqLiveError,
  HQ_LIVE_CONTROL_DATASET_ID as CONTROL,
  HQ_LIVE_SYNC_DATASET_ID as SYNC,
  type HqLiveStore,
} from "./management-hq-live-store";
import { offlineHqV2Pool } from "./management-hq-storage-v2-pool";
import { createHqImplementedSampleReader } from "./management-hq-implemented-fixtures";
import * as codec from "./management-hq-storage-v2";

const forbiddenNetwork = vi.fn(() => {
  throw new Error("network forbidden");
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
function configuration() {
  return createHqLiveConfig({
    HQ_LIVE_SYNC_ENABLED: "true",
    HQ_LIVE_READ_ENABLED: "true",
    HQ_ORBIT_REPORTING_BASE_URL:
      "https://reporting.probe.tld/api/management-hq",
    HQ_ORBIT_REPORTING_API_KEY: "offline-synthetic-key-" + "a".repeat(40),
    HQ_PORTAL_SYNC_TOKEN: "offline-synthetic-token-" + "b".repeat(40),
  });
}

describe("worker repair service diagnostic boundary", () => {
  it.each([
    ["STATE_BYTE_CAP_EXCEEDED", "STATE_BYTE_CAP_EXCEEDED"],
    ["AUTH_DENIED", "AUTH_DENIED"],
    ["private mysql://credential@database", "STORE_UNAVAILABLE"],
    [undefined, undefined],
  ])(
    "forwards only a safe retained attention code %j without source or cleanup",
    async (code, expected) => {
      const acquire = vi.fn(async () => ({
        status: "needs_attention",
        ...(code === undefined ? {} : { errorCode: code }),
      }));
      const createReader = vi.fn();
      const complete = vi.fn();
      const renew = vi.fn();
      const service = createHqLiveService({
        config: configuration(),
        createStore: () =>
          ({ acquire, complete, renew }) as unknown as HqLiveStore,
        createReader,
      });
      expect(await service.invoke()).toEqual({
        status: "needs_attention",
        ...(expected === undefined ? {} : { errorCode: expected }),
      });
      expect(acquire).toHaveBeenCalledTimes(1);
      expect(createReader).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
      expect(renew).not.toHaveBeenCalled();
    }
  );

  it("maps actual asynchronous exact-byte overflow to persistent capacity attention and retains it on the next run", async () => {
    const fixture = offlineHqV2Pool();
    const config = configuration();
    const store = createHqLiveStore(fixture.pool, config);
    const exactMeasurement = codec.hqJsonUtf8BytesAsync;
    vi.spyOn(codec, "hqJsonUtf8BytesAsync").mockImplementation(
      (value, _maximum, checkpoint) => exactMeasurement(value, 1, checkpoint)
    );
    const createReader = vi.fn(() =>
      createHqImplementedSampleReader("initial")
    );
    const service = createHqLiveService({
      config,
      createStore: () => store,
      createReader,
      now: fixture.now,
    });
    expect(await service.invoke()).toEqual({
      status: "needs_attention",
      errorCode: "STATE_BYTE_CAP_EXCEEDED",
    });
    const stopped = Array.from(fixture.rows);
    expect(JSON.parse(fixture.rows.get(CONTROL)!.state)).toMatchObject({
      stageStatus: "needs_attention",
      lastErrorCode: "STATE_BYTE_CAP_EXCEEDED",
      leaseToken: null,
    });
    expect(fixture.rows.has(SYNC)).toBe(false);
    expect(await service.invoke()).toEqual({
      status: "needs_attention",
      errorCode: "STATE_BYTE_CAP_EXCEEDED",
    });
    expect(Array.from(fixture.rows)).toEqual(stopped);
    expect(createReader).toHaveBeenCalledTimes(1);
  });

  it.each([
    new Error("HQ_V2_JSON_BYTE_CAP_EXCEEDED"),
    { code: "HQ_V2_CAPACITY_EXCEEDED" },
  ])(
    "does not classify a forged measurement error as capacity",
    async forged => {
      const fixture = offlineHqV2Pool();
      const config = configuration();
      const store = createHqLiveStore(fixture.pool, config);
      vi.spyOn(codec, "hqJsonUtf8BytesAsync").mockRejectedValue(forged);
      const service = createHqLiveService({
        config,
        createStore: () => store,
        createReader: () => createHqImplementedSampleReader("initial"),
        now: fixture.now,
      });
      const result = await service.invoke();
      expect(result.errorCode).not.toBe("STATE_BYTE_CAP_EXCEEDED");
      expect(
        JSON.parse(fixture.rows.get(CONTROL)!.state).lastErrorCode
      ).not.toBe("STATE_BYTE_CAP_EXCEEDED");
    }
  );

  it("a fresh authority denial during overflow remains latched and prevents attention cleanup", async () => {
    const fixture = offlineHqV2Pool();
    const config = configuration();
    const store = createHqLiveStore(fixture.pool, config);
    let denied = false;
    const exactMeasurement = codec.hqJsonUtf8BytesAsync;
    vi.spyOn(codec, "hqJsonUtf8BytesAsync").mockImplementation(
      async (value, _maximum, checkpoint) => {
        denied = true;
        return exactMeasurement(value, 1, checkpoint);
      }
    );
    const guard = async () => {
      if (denied) throw new HqLiveError("AUTH_DENIED");
    };
    const complete = vi.spyOn(store, "complete");
    const service = createHqLiveService({
      config,
      createStore: () => store,
      createReader: () => createHqImplementedSampleReader("initial"),
      now: fixture.now,
      controlledCatchupGuard: guard,
    });
    expect(await service.invoke()).toEqual({
      status: "needs_attention",
      errorCode: "AUTH_DENIED",
    });
    expect(complete).not.toHaveBeenCalled();
    expect(fixture.rows.has(SYNC)).toBe(false);
    expect(JSON.parse(fixture.rows.get(CONTROL)!.state)).toMatchObject({
      stageStatus: "running",
      lastErrorCode: null,
    });
  });
});
