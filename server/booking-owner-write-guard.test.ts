import { beforeEach, describe, expect, it, vi } from "vitest";
import { withCurrentBookingOwner } from "./booking-owner-write-guard";

function fixture(owner: number | null = 10) {
  const state = {
    owner,
    lines: [] as number[],
    lockModes: [] as string[],
    commits: 0,
    rollbacks: 0,
  };
  let queue = Promise.resolve();
  const tx = {
    select: vi.fn(() => ({
      from: () => ({
        where: () => ({
          limit: () => ({
            for: async (mode: string) => {
              state.lockModes.push(mode);
              return state.owner == null
                ? []
                : [{ id: 44, agentId: state.owner }];
            },
          }),
        }),
      }),
    })),
  };
  const db = {
    transaction: vi.fn(
      async (work: (writer: typeof tx) => Promise<unknown>) => {
        const before = queue;
        let release!: () => void;
        queue = new Promise<void>(resolve => {
          release = resolve;
        });
        await before;
        const snapshot = { owner: state.owner, lines: [...state.lines] };
        try {
          const result = await work(tx);
          state.commits++;
          return result;
        } catch (error) {
          state.owner = snapshot.owner;
          state.lines = snapshot.lines;
          state.rollbacks++;
          throw error;
        } finally {
          release();
        }
      }
    ),
  };
  return { db, tx, state };
}
const defer = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(r => {
    resolve = r;
  });
  return { promise, resolve };
};

describe("booking owner matching write guard", () => {
  beforeEach(() => vi.clearAllMocks());
  it.each([null, undefined])(
    "unmatched booking %s preserves the existing writer without opening a transaction",
    async id => {
      const { db } = fixture();
      const work = vi.fn(async writer => ({ writer }));
      expect(await withCurrentBookingOwner(db, id, null, work)).toEqual({
        writer: db,
      });
      expect(db.transaction).not.toHaveBeenCalled();
    }
  );
  it.each([0, -1, 1.5, NaN, Infinity])(
    "invalid booking ID %s cannot write",
    async id => {
      const { db } = fixture();
      const work = vi.fn();
      await expect(
        withCurrentBookingOwner(db, id, 10, work)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(work).not.toHaveBeenCalled();
      expect(db.transaction).not.toHaveBeenCalled();
    }
  );
  it.each([null, undefined, 0, -1, 1.5, NaN])(
    "invalid matched-agent ID %s cannot write",
    async id => {
      const { db } = fixture();
      const work = vi.fn();
      await expect(
        withCurrentBookingOwner(db, 44, id, work)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(work).not.toHaveBeenCalled();
      expect(db.transaction).not.toHaveBeenCalled();
    }
  );
  it("locks the actual parent owner and supplies that same transaction to the write", async () => {
    const { db, tx, state } = fixture();
    const work = vi.fn(async writer => {
      expect(writer).toBe(tx);
      expect(state.lockModes).toEqual(["update"]);
      state.lines.push(10);
      return { id: 7 };
    });
    expect(await withCurrentBookingOwner(db, 44, 10, work)).toEqual({ id: 7 });
    expect(state.lines).toEqual([10]);
    expect(state.commits).toBe(1);
  });
  it("a deleted booking cannot persist a matched payee", async () => {
    const { db, state } = fixture(null);
    const work = vi.fn();
    await expect(
      withCurrentBookingOwner(db, 44, 10, work)
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(work).not.toHaveBeenCalled();
    expect(state.lines).toEqual([]);
    expect(state.rollbacks).toBe(1);
  });
  it("a stale imported or manually matched owner cannot persist a remittance line", async () => {
    const { db, state } = fixture(11);
    const work = vi.fn();
    await expect(
      withCurrentBookingOwner(db, 44, 10, work)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(work).not.toHaveBeenCalled();
    expect(state.lines).toEqual([]);
    expect(state.rollbacks).toBe(1);
  });
  it("failed writes roll back the matched line and do not swallow the failure", async () => {
    const { db, state } = fixture();
    const error = new Error("Synthetic write failure");
    await expect(
      withCurrentBookingOwner(db, 44, 10, async () => {
        state.lines.push(10);
        throw error;
      })
    ).rejects.toBe(error);
    expect(state.lines).toEqual([]);
    expect(state.rollbacks).toBe(1);
    expect(state.commits).toBe(0);
  });
  it("a reassignment winning the synthetic transaction lock denies the queued old-owner match", async () => {
    const { db, state } = fixture();
    const started = defer();
    const hold = defer();
    const transfer = db.transaction(async () => {
      started.resolve();
      await hold.promise;
      state.owner = 11;
    });
    await started.promise;
    const work = vi.fn();
    const match = withCurrentBookingOwner(db, 44, 10, work);
    hold.resolve();
    await transfer;
    await expect(match).rejects.toMatchObject({ code: "CONFLICT" });
    expect(work).not.toHaveBeenCalled();
    expect(state.owner).toBe(11);
    expect(state.lines).toEqual([]);
  });
  it("a matching write holds the synthetic parent lock through line creation, so a queued transfer sees it", async () => {
    const { db, state } = fixture();
    const started = defer();
    const hold = defer();
    const match = withCurrentBookingOwner(db, 44, 10, async () => {
      started.resolve();
      await hold.promise;
      state.lines.push(10);
    });
    await started.promise;
    let transferObserved: number[] = [];
    const transfer = db.transaction(async () => {
      transferObserved = [...state.lines];
      if (!state.lines.length) state.owner = 11;
    });
    expect(state.owner).toBe(10);
    hold.resolve();
    await match;
    await transfer;
    expect(transferObserved).toEqual([10]);
    expect(state.owner).toBe(10);
  });
});
