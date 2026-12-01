import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "mysql2/promise";
import {
  HQ_REGULAR_UPDATES_DATASET_ID,
  HQ_REGULAR_UPDATES_FORMAT,
  type HqRegularUpdatesIntent,
} from "../shared/management-hq-regular-updates";
import {
  createHqRegularUpdatesController,
  hqRegularUpdatesBinding,
} from "./management-hq-regular-updates";

const NOW = Date.parse("2026-12-01T16:00:00.000Z");
const network = vi.fn(() => {
  throw new Error("Network forbidden");
});
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  network.mockClear();
  vi.stubGlobal("fetch", network);
});
afterEach(() => {
  expect(network).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function fixture() {
  const env: NodeJS.ProcessEnv = {
    HQ_REGULAR_BACKGROUND_SYNC_ENABLED: "true",
    HQ_INITIAL_BACKGROUND_ENABLED: "false",
    HQ_LIVE_SYNC_ENABLED: "true",
    HQ_LIVE_READ_ENABLED: "true",
    HQ_ORBIT_REPORTING_BASE_URL:
      "https://reporting.probe.tld/api/management-hq",
    HQ_ORBIT_REPORTING_API_KEY: "offline-only-key-" + "a".repeat(40),
    HQ_PORTAL_SYNC_TOKEN: "offline-only-token-" + "b".repeat(40),
    HQ_LIVE_INTERVAL_SECONDS: "300",
  };
  const intent: HqRegularUpdatesIntent = {
    format: HQ_REGULAR_UPDATES_FORMAT,
    version: 4,
    sourceBinding: hqRegularUpdatesBinding(env),
    actorId: 47,
    status: "enabled",
    createdAtMs: NOW - 600_000,
    updatedAtMs: NOW - 60_000,
    lastRunAtMs: NOW - 60_000,
    lastOutcome: "applied",
  };
  let present = true;
  const execute = vi.fn(async (sql: string, values: unknown[]) => {
    expect(sql).toContain("CASE WHEN OCTET_LENGTH");
    expect(sql).toContain("LIMIT 1");
    expect(sql).not.toMatch(/FOR UPDATE|INSERT|UPDATE |DELETE/);
    expect(values).toEqual([HQ_REGULAR_UPDATES_DATASET_ID]);
    const state = JSON.stringify(intent);
    return [
      present
        ? [
            {
              datasetId: HQ_REGULAR_UPDATES_DATASET_ID,
              mode: "live",
              ownerUserId: 0,
              stateVersion: intent.version,
              stateBytes: Buffer.byteLength(state),
              state,
            },
          ]
        : [],
    ];
  });
  const getConnection = vi.fn(() => {
    throw new Error("Transaction forbidden");
  });
  const authorize = vi.fn(async () => {});
  const createStore = vi.fn(() => {
    throw new Error("Native store forbidden");
  });
  const createReader = vi.fn(() => {
    throw new Error("Source forbidden");
  });
  const controller = createHqRegularUpdatesController({
    env,
    pool: { execute, getConnection } as unknown as Pool,
    authorize,
    createStore,
    createReader,
  });
  return {
    controller,
    env,
    intent,
    execute,
    getConnection,
    authorize,
    createStore,
    createReader,
    remove: () => {
      present = false;
    },
  };
}
describe("regular update read-only historical evidence", () => {
  it("projects a recent historical check, never a current-binding success or source fact", async () => {
    const s = fixture();
    const before = JSON.stringify(s.intent);
    const dto = await s.controller.status();
    expect(dto.currentBindingMatches).toBe(true);
    expect(dto.lastCheck).toEqual({
      bindingEvidence: "historical_unverified",
      recency: "recent",
      intervalSeconds: 300,
    });
    expect(dto.lastRunAt).toBe(new Date(s.intent.lastRunAtMs!).toISOString());
    expect(JSON.stringify(dto)).not.toMatch(
      /sourceBinding|sourceFingerprint|leaseToken|resumeCursor|https:|mysql:|offline-only|lastSuccessful|isFresh|running/
    );
    expect(JSON.stringify(s.intent)).toBe(before);
    expect(s.execute).toHaveBeenCalledOnce();
    [s.getConnection, s.authorize, s.createStore, s.createReader].forEach(
      mock => expect(mock).not.toHaveBeenCalled()
    );
  });
  it.each([
    [300_000, "recent"],
    [300_001, "overdue"],
    [600_000, "overdue"],
  ] as const)(
    "uses only saved check time and configured interval for age %s",
    async (age, recency) => {
      const s = fixture();
      s.intent.updatedAtMs = s.intent.lastRunAtMs = NOW - age;
      expect((await s.controller.status()).lastCheck?.recency).toBe(recency);
    }
  );
  it("observes elapsed time on explicit status reads without a timer or write", async () => {
    const s = fixture();
    expect((await s.controller.status()).lastCheck?.recency).toBe("recent");
    vi.mocked(Date.now).mockReturnValue(NOW + 300_000);
    expect((await s.controller.status()).lastCheck?.recency).toBe("overdue");
    expect(s.execute).toHaveBeenCalledTimes(2);
    expect(s.getConnection).not.toHaveBeenCalled();
  });
  it("reports missing intent separately from missing run", async () => {
    const s = fixture();
    s.remove();
    expect(await s.controller.status()).toMatchObject({
      currentBindingMatches: null,
      lastCheck: { recency: "none", bindingEvidence: "historical_unverified" },
    });
  });
  it("enabled configuration and Start-shaped intent do not prove a run", async () => {
    const s = fixture();
    s.intent.lastRunAtMs = null;
    s.intent.lastOutcome = null;
    expect(await s.controller.status()).toMatchObject({
      enabled: true,
      configured: true,
      currentBindingMatches: true,
      lastRunAt: null,
      lastOutcome: null,
      lastCheck: { recency: "none" },
    });
  });
  it("settings rotation retains historical outcome but cannot present it as current evidence", async () => {
    const s = fixture();
    s.env.HQ_PORTAL_SYNC_TOKEN = "rotated-offline-token-" + "z".repeat(40);
    expect(await s.controller.status()).toMatchObject({
      enabled: true,
      configured: true,
      currentBindingMatches: false,
      lastOutcome: "applied",
      lastCheck: { recency: "unverified" },
    });
  });
  it("a rebound matching intent cannot establish the binding of its retained history", async () => {
    const s = fixture();
    s.env.HQ_PORTAL_SYNC_TOKEN = "rotated-offline-token-" + "z".repeat(40);
    s.intent.sourceBinding = hqRegularUpdatesBinding(s.env);
    s.intent.updatedAtMs = NOW;
    expect(await s.controller.status()).toMatchObject({
      currentBindingMatches: true,
      lastOutcome: "applied",
      lastCheck: {
        recency: "unverified",
        bindingEvidence: "historical_unverified",
      },
    });
  });
  it("same-millisecond events still never prove current-binding execution", async () => {
    const s = fixture();
    s.intent.createdAtMs = s.intent.updatedAtMs = s.intent.lastRunAtMs = NOW;
    expect((await s.controller.status()).lastCheck?.bindingEvidence).toBe(
      "historical_unverified"
    );
  });
  it.each(["needs_attention", "full_backfill_required", "progress"] as const)(
    "recent %s is recorded history, not a successful-check assertion",
    async outcome => {
      const s = fixture();
      s.intent.lastOutcome = outcome;
      const dto = await s.controller.status();
      expect(dto.lastOutcome).toBe(outcome);
      expect(dto.lastCheck?.recency).toBe("recent");
    }
  );
  it.each(["lastRunAtMs", "lastOutcome"] as const)(
    "incomplete legacy evidence (%s) is unverified rather than recent",
    async key => {
      const s = fixture();
      s.intent[key] = null;
      expect((await s.controller.status()).lastCheck?.recency).toBe(
        "unverified"
      );
    }
  );
  it("future saved times do not count as recent or overdue", async () => {
    const s = fixture();
    s.intent.updatedAtMs = s.intent.lastRunAtMs = NOW + 1;
    expect((await s.controller.status()).lastCheck?.recency).toBe("unverified");
  });
  it("disabled configuration cannot lend a fallback interval to historical evidence", async () => {
    const s = fixture();
    s.env.HQ_REGULAR_BACKGROUND_SYNC_ENABLED = "false";
    expect(await s.controller.status()).toMatchObject({
      configured: false,
      currentBindingMatches: false,
      lastCheck: { recency: "unverified", intervalSeconds: null },
    });
  });
  it("invalid interval cannot lend a default interval to recency", async () => {
    const s = fixture();
    s.env.HQ_LIVE_INTERVAL_SECONDS = "bad";
    s.intent.sourceBinding = hqRegularUpdatesBinding(s.env);
    expect(await s.controller.status()).toMatchObject({
      configured: false,
      lastCheck: { recency: "unverified", intervalSeconds: null },
    });
  });
  it("rejects safe integers outside the representable date range", async () => {
    const s = fixture();
    s.intent.updatedAtMs = s.intent.lastRunAtMs = Number.MAX_SAFE_INTEGER;
    await expect(s.controller.status()).rejects.toThrow(
      "INVALID_PERSISTED_STATE"
    );
  });
  it("new evidence never weakens strict saved schema validation", async () => {
    const s = fixture();
    Object.assign(s.intent, { lastCheck: { recency: "recent" } });
    await expect(s.controller.status()).rejects.toThrow(
      "INVALID_PERSISTED_STATE"
    );
  });
});
