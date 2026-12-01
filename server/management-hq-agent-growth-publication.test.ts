import { describe, expect, it, vi } from "vitest";
import { withHqGrowthPublication } from "./management-hq-agent-growth-publication";

function harness() {
  const anchor = {
    sourceFingerprint: "a".repeat(64),
    publishedVersion: 7,
    publishedSkeletonHash: "b".repeat(64),
    publishedGroupsHash: "c".repeat(64),
  };
  const state: any = { version: 7, metadata: { generationId: 9 } };
  const snapshot = {
    state,
    syncVersion: 19,
    manifestHash: "d".repeat(64),
    publishedSkeletonHash: anchor.publishedSkeletonHash,
    publishedGroupsHash: anchor.publishedGroupsHash,
  };
  const guard = vi.fn(async () => {});
  const readOverviewPublication = vi.fn(async () => snapshot as any);
  const readAnchor = vi.fn(async () => ({ ...anchor }));
  const options = {
    live: { readOverviewPublication },
    sourceFingerprint: anchor.sourceFingerprint,
    guard,
    readAnchor,
  };
  const build = vi.fn(async () => ({ rows: [{ userId: 101 }], total: 1 }));
  return {
    anchor,
    state,
    snapshot,
    guard,
    readOverviewPublication,
    readAnchor,
    options,
    build,
  };
}
describe("request-owned growth publication", () => {
  it("loads exactly one strong saved publication and one final bounded anchor", async () => {
    const h = harness();
    await expect(withHqGrowthPublication(h.options, h.build)).resolves.toEqual({
      rows: [{ userId: 101 }],
      total: 1,
    });
    expect(h.readOverviewPublication).toHaveBeenCalledOnce();
    expect(h.readAnchor).toHaveBeenCalledOnce();
    expect(h.build.mock.calls[0][0]).toBe(h.state);
    expect(h.guard.mock.calls.length).toBeGreaterThanOrEqual(7);
  });
  it("ignores sync-version/root-hash drift that does not replace the publication", async () => {
    const h = harness();
    h.snapshot.syncVersion = 500;
    h.snapshot.manifestHash = "e".repeat(64);
    await expect(
      withHqGrowthPublication(h.options, h.build)
    ).resolves.toHaveProperty("total", 1);
  });
  it.each([
    "sourceFingerprint",
    "publishedVersion",
    "publishedSkeletonHash",
    "publishedGroupsHash",
  ] as const)(
    "rejects changed %s before returning derived facts",
    async field => {
      const h = harness();
      h.readAnchor.mockResolvedValue({
        ...h.anchor,
        [field]: field === "publishedVersion" ? 8 : "f".repeat(64),
      });
      await expect(withHqGrowthPublication(h.options, h.build)).rejects.toThrow(
        "PUBLICATION_CHANGED"
      );
      expect(h.build).toHaveBeenCalledOnce();
    }
  );
  it("rejects an absent final publication", async () => {
    const h = harness();
    h.readAnchor.mockResolvedValue(null as any);
    await expect(withHqGrowthPublication(h.options, h.build)).rejects.toThrow(
      "PUBLICATION_CHANGED"
    );
  });
  it("does not build when no complete publication exists", async () => {
    const h = harness();
    h.readOverviewPublication.mockResolvedValue(null);
    await expect(withHqGrowthPublication(h.options, h.build)).rejects.toThrow(
      "UNAVAILABLE"
    );
    expect(h.build).not.toHaveBeenCalled();
    expect(h.readAnchor).not.toHaveBeenCalled();
  });
  it.each(["publishedSkeletonHash", "publishedGroupsHash"] as const)(
    "refuses missing or malformed strong proof %s",
    async field => {
      const h = harness();
      h.snapshot[field] = "not-a-proof";
      await expect(withHqGrowthPublication(h.options, h.build)).rejects.toThrow(
        "UNAVAILABLE"
      );
      expect(h.build).not.toHaveBeenCalled();
    }
  );
  it("does not admit a missing strong-read method", async () => {
    const h = harness();
    delete (h.options.live as any).readOverviewPublication;
    await expect(withHqGrowthPublication(h.options, h.build)).rejects.toThrow(
      "UNAVAILABLE"
    );
    expect(h.build).not.toHaveBeenCalled();
  });
  it("validates source fingerprint before reading", async () => {
    const h = harness();
    h.options.sourceFingerprint = "bad";
    await expect(withHqGrowthPublication(h.options, h.build)).rejects.toThrow(
      "UNAVAILABLE"
    );
    expect(h.readOverviewPublication).not.toHaveBeenCalled();
  });
  it("does not salvage a strong-read failure", async () => {
    const h = harness();
    h.readOverviewPublication.mockRejectedValue(
      new Error("corrupt saved chunks")
    );
    await expect(withHqGrowthPublication(h.options, h.build)).rejects.toThrow();
    expect(h.build).not.toHaveBeenCalled();
    expect(h.readAnchor).not.toHaveBeenCalled();
  });
  it("propagates builder failure without publishing partial results", async () => {
    const h = harness();
    h.build.mockRejectedValue(new Error("incomplete context"));
    await expect(withHqGrowthPublication(h.options, h.build)).rejects.toThrow();
    expect(h.readAnchor).not.toHaveBeenCalled();
  });
  it("propagates a final root read failure", async () => {
    const h = harness();
    h.readAnchor.mockRejectedValue(new Error("SQL unavailable"));
    await expect(withHqGrowthPublication(h.options, h.build)).rejects.toThrow();
    expect(h.readOverviewPublication).toHaveBeenCalledOnce();
  });
  it("denies before reading when current authority is absent", async () => {
    const h = harness();
    h.guard.mockRejectedValue(new Error("denied"));
    await expect(withHqGrowthPublication(h.options, h.build)).rejects.toThrow(
      "denied"
    );
    expect(h.readOverviewPublication).not.toHaveBeenCalled();
  });
  it.each([null, undefined, new Error("denied")])(
    "latches a swallowed guard denial even after authority restoration: %s",
    async denial => {
      const h = harness();
      let allowed = true;
      h.guard.mockImplementation(async () => {
        if (!allowed) throw denial;
      });
      const result = withHqGrowthPublication(
        h.options,
        async (_state, guard) => {
          allowed = false;
          try {
            await guard();
          } catch {
            /* builder cannot salvage revoked authority */
          }
          allowed = true;
          return { privateRows: [101] };
        }
      );
      let rejected = false;
      try {
        await result;
      } catch {
        rejected = true;
      }
      expect(rejected).toBe(true);
      expect(h.readAnchor).not.toHaveBeenCalled();
    }
  );
  it("rechecks after a rejected source read", async () => {
    const h = harness();
    let before = 0;
    h.readOverviewPublication.mockImplementation(async () => {
      before = h.guard.mock.calls.length;
      throw new Error("source failed");
    });
    await expect(withHqGrowthPublication(h.options, h.build)).rejects.toThrow();
    expect(h.guard.mock.calls.length).toBeGreaterThan(before);
  });
  it("rejects authority loss at final settlement", async () => {
    const h = harness();
    let allowed = true;
    h.guard.mockImplementation(async () => {
      if (!allowed) throw new Error("final denial");
    });
    h.readAnchor.mockImplementation(async () => {
      allowed = false;
      return h.anchor;
    });
    await expect(withHqGrowthPublication(h.options, h.build)).rejects.toThrow(
      "final denial"
    );
  });
});
