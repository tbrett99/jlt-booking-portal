import { afterEach, describe, expect, it, vi } from "vitest";
import { createHqGrowthMergeResolver } from "./management-hq-agent-growth-identity";

function setup(rows: unknown = []) {
  const pool = { execute: vi.fn(async (_sql: string) => [rows, []]) };
  const guard = vi.fn(async () => {});
  return { pool, guard, resolve: createHqGrowthMergeResolver(pool, guard) };
}
afterEach(() => vi.useRealTimers());
describe("request-bound growth merge identity", () => {
  it("returns null for an unmerged user without inventing an identity", async () => {
    const { resolve, pool } = setup();
    expect(await resolve(47)).toBeNull();
    expect(pool.execute).toHaveBeenCalledWith(
      "SELECT sourceUserId, primaryUserId FROM agent_record_merges LIMIT 5001"
    );
  });
  it("preserves numeric existing chain rules and reads once per request", async () => {
    const { resolve, pool } = setup([
      { sourceUserId: "760", primaryUserId: "700" },
      { sourceUserId: 700, primaryUserId: 47 },
    ]);
    expect(await resolve(760)).toBe(47);
    expect(await resolve(700)).toBe(47);
    expect(await resolve(47)).toBeNull();
    expect(pool.execute).toHaveBeenCalledTimes(1);
  });
  it.each([
    [{ sourceUserId: 1, primaryUserId: 1 }],
    [
      { sourceUserId: 1, primaryUserId: 2 },
      { sourceUserId: 2, primaryUserId: 1 },
    ],
    [
      { sourceUserId: 1, primaryUserId: 2 },
      { sourceUserId: 1, primaryUserId: 3 },
    ],
    [{ sourceUserId: 0, primaryUserId: 2 }],
    [{ sourceUserId: 1, primaryUserId: -1 }],
    [{ sourceUserId: 1.5, primaryUserId: 2 }],
    [{ sourceUserId: "not-id", primaryUserId: 2 }],
  ])(
    "rejects malformed or cyclic history %# before returning any target",
    async (...args) => {
      const rows = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
      const { resolve } = setup(rows);
      await expect(resolve(47)).rejects.toThrow(
        "HQ_GROWTH_IDENTITY_UNAVAILABLE"
      );
    }
  );
  it("rejects malformed and over-cap query results", async () => {
    await expect(setup(null).resolve(47)).rejects.toThrow();
    await expect(
      setup(
        Array.from({ length: 5001 }, (_, i) => ({
          sourceUserId: i + 1,
          primaryUserId: i + 2,
        }))
      ).resolve(47)
    ).rejects.toThrow();
  });
  it("rejects a query error without a second query or empty fallback", async () => {
    const { resolve, pool } = setup();
    pool.execute.mockRejectedValueOnce(new Error("offline"));
    await expect(resolve(47)).rejects.toThrow("offline");
    await expect(resolve(48)).rejects.toThrow("offline");
    expect(pool.execute).toHaveBeenCalledTimes(1);
  });
  it.each([null, undefined, new Error("revoked")])(
    "permanently latches authority denial %#, even after restoration",
    async failure => {
      let denied = true;
      const pool = { execute: vi.fn(async () => [[], []]) };
      const resolve = createHqGrowthMergeResolver(pool, async () => {
        if (denied) throw failure;
      });
      await expect(resolve(47)).rejects.toBe(failure);
      denied = false;
      await expect(resolve(47)).rejects.toBe(failure);
      expect(pool.execute).not.toHaveBeenCalled();
    }
  );
  it("checks fresh authority after the actual read", async () => {
    let denied = false;
    const pool = {
      execute: vi.fn(async () => {
        denied = true;
        return [[], []];
      }),
    };
    const resolve = createHqGrowthMergeResolver(pool, async () => {
      if (denied) throw new Error("revoked");
    });
    await expect(resolve(47)).rejects.toThrow("revoked");
  });
  it("times out a stalled read without query cancellation or retry", async () => {
    vi.useFakeTimers();
    const pool = { execute: vi.fn(() => new Promise<any>(() => {})) };
    const resolve = createHqGrowthMergeResolver(pool, async () => {});
    const rejected = expect(resolve(47)).rejects.toThrow("HQ_READ_DEADLINE");
    await vi.advanceTimersByTimeAsync(10001);
    await rejected;
    expect(pool.execute).toHaveBeenCalledTimes(1);
  });
});
