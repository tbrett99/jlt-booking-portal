import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "mysql2/promise";
import {
  createHqRegularUpdatesController,
  hqRegularUpdatesBinding,
} from "./management-hq-regular-updates";
import {
  HQ_REGULAR_UPDATES_DATASET_ID,
  HQ_REGULAR_UPDATES_FORMAT,
} from "../shared/management-hq-regular-updates";
afterEach(() => vi.useRealTimers());
describe("regular update read-only result deadlines", () => {
  it("returns ordinary bounded disabled metadata without source or transaction work", async () => {
    const execute = vi.fn(async () => [[], []]);
    const getConnection = vi.fn(() => {
      throw new Error("Transaction forbidden");
    });
    const controller = createHqRegularUpdatesController({
      pool: { execute, getConnection } as unknown as Pool,
      authorize: vi.fn(),
      env: {},
    });
    expect(await controller.status()).toMatchObject({
      enabled: false,
      enabledByConfiguration: false,
      revision: null,
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(getConnection).not.toHaveBeenCalled();
  });
  it("abandons a stuck unlocked status after ten seconds without retry or source work", async () => {
    vi.useFakeTimers();
    const execute = vi.fn(() => new Promise<any>(() => {}));
    const controller = createHqRegularUpdatesController({
      pool: { execute } as unknown as Pool,
      authorize: vi.fn(),
      env: {},
    });
    const settled = controller.status().then(
      value => ({ value, error: null }),
      error => ({ value: null, error })
    );
    await vi.advanceTimersByTimeAsync(9999);
    expect(execute).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await settled).error?.message).toBe("HQ_READ_DEADLINE");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("a late abandoned status result cannot become a successful observation", async () => {
    vi.useFakeTimers();
    let complete!: (value: any) => void;
    const execute = vi.fn(
      () =>
        new Promise<any>(resolve => {
          complete = resolve;
        })
    );
    const controller = createHqRegularUpdatesController({
      pool: { execute } as unknown as Pool,
      authorize: vi.fn(),
      env: {},
    });
    const settled = controller.status().then(
      () => "available",
      () => "unavailable"
    );
    await vi.advanceTimersByTimeAsync(10000);
    expect(await settled).toBe("unavailable");
    complete([[], []]);
    await Promise.resolve();
    expect(await settled).toBe("unavailable");
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it("never races a held transaction's locked read or COMMIT against a result deadline", async () => {
    vi.useFakeTimers();
    const now = Date.parse("2026-11-28T19:00:00.000Z");
    const env = {};
    const intent = {
      format: HQ_REGULAR_UPDATES_FORMAT,
      version: 1,
      sourceBinding: hqRegularUpdatesBinding(env),
      actorId: 47,
      status: "paused",
      createdAtMs: now,
      updatedAtMs: now,
      lastRunAtMs: null,
      lastOutcome: null,
    };
    const row = {
      datasetId: HQ_REGULAR_UPDATES_DATASET_ID,
      mode: "live",
      ownerUserId: 0,
      stateVersion: 1,
      stateBytes: JSON.stringify(intent).length,
      state: intent,
    };
    let complete!: (value: any) => void;
    const commit = vi.fn(async () => {});
    const rollback = vi.fn(async () => {});
    const connection = {
      beginTransaction: vi.fn(async () => {}),
      commit,
      rollback,
      release: vi.fn(),
      execute: vi.fn((sql: string) =>
        sql.includes("FOR UPDATE")
          ? new Promise<any>(resolve => {
              complete = resolve;
            })
          : Promise.resolve([[{ nowMs: now }], []])
      ),
    };
    const controller = createHqRegularUpdatesController({
      pool: { getConnection: async () => connection } as unknown as Pool,
      authorize: vi.fn(async () => {}),
      env,
    });
    const action = controller.pause(47, 1);
    await vi.advanceTimersByTimeAsync(20000);
    expect(commit).not.toHaveBeenCalled();
    expect(rollback).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    complete([[row], []]);
    expect(await action).toMatchObject({ revision: 1, enabled: false });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(rollback).not.toHaveBeenCalled();
  });
});
