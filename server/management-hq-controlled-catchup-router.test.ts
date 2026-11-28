import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  db: null as any,
  pool: null as any,
  rows: [] as any[],
  helper: vi.fn(),
  poolHook: null as null | (() => void),
  actorHook: null as null | (() => void),
}));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: async () => null,
  assertBusinessStaffRouteAllowed: async () => {},
}));
vi.mock("./db", () => ({
  getDb: async () => m.db,
  getRawDbPool: async () => {
    throw new Error(
      "Operational pool must not be used for controlled catch-up"
    );
  },
}));
vi.mock("./management-hq-background-pool", () => ({
  getHqBackgroundPool: () => {
    m.poolHook?.();
    return m.pool;
  },
  requireHqBackgroundActor: async (_pool: unknown, actorId: number) => {
    m.actorHook?.();
    if (
      m.rows.length !== 1 ||
      m.rows[0].id !== actorId ||
      m.rows[0].role !== "super_admin" ||
      !m.rows[0].isActive ||
      m.rows[0].portalStatus !== "active"
    )
      throw new Error("Fresh reporting authority denied");
  },
}));
vi.mock("./management-hq-controlled-catchup", () => ({
  runHqControlledCatchup: (options: any) => m.helper(options),
}));
import { managementHqRouter } from "./management-hq-router";
import { router } from "./_core/trpc";
import { offlineHqBackgroundPool } from "./management-hq-background-fixture";
import { createHqBackgroundStore } from "./management-hq-background-store";
import { hqBackgroundBinding } from "./management-hq-background-config";
const app = router({ managementHq: managementHqRouter });
const user = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
const caller = (actor: any = { ...user }) =>
  app.createCaller({ user: actor, req: {}, res: {} } as any).managementHq;
const settings = {
  DATABASE_URL: "mysql://synthetic:synthetic@invalid.invalid/synthetic",
  HQ_ORBIT_REPORTING_BASE_URL:
    "https://orbit.thejltgroup.co.uk/api/reporting/v1",
  HQ_ORBIT_REPORTING_API_KEY: "synthetic-key-" + "a".repeat(40),
  HQ_PORTAL_SYNC_TOKEN: "synthetic-token-" + "b".repeat(40),
  HQ_LIVE_SYNC_ENABLED: "true",
  HQ_LIVE_READ_ENABLED: "false",
  HQ_LIVE_INTERVAL_SECONDS: "300",
  HQ_LIVE_FRESHNESS_SECONDS: "900",
  HQ_INITIAL_BACKGROUND_ENABLED: "true",
};
const result = {
  status: "applied",
  checkedAt: "2026-11-28T14:00:00.000Z",
  errorCode: null,
  nextDueAt: null,
  validation: null,
};
let fixture: ReturnType<typeof offlineHqBackgroundPool>;
beforeEach(() => {
  vi.clearAllMocks();
  for (const [key, value] of Object.entries(settings)) vi.stubEnv(key, value);
  fixture = offlineHqBackgroundPool();
  m.pool = fixture.pool;
  m.rows = [{ ...user }];
  m.poolHook = null;
  m.actorHook = null;
  m.db = {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => m.rows }) }),
    }),
  };
  m.helper.mockImplementation(async options => {
    await options.guard();
    return { ...result };
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
describe("protected controlled catch-up router", () => {
  it("passes only server-owned config, isolated pool, DB and fresh guard to one helper invocation", async () => {
    const reply = await caller().catchUpAndCheckInitialPublication();
    expect(reply).toEqual(result);
    expect(m.helper).toHaveBeenCalledTimes(1);
    const options = m.helper.mock.calls[0][0];
    expect(Object.keys(options).sort()).toEqual([
      "config",
      "db",
      "guard",
      "pool",
    ]);
    expect(options.pool).toBe(fixture.pool);
    expect(options.db).toBe(m.db);
    expect(typeof options.guard).toBe("function");
    expect(fixture.rows.size).toBe(0);
    expect(process.env.HQ_LIVE_READ_ENABLED).toBe("false");
    expect(JSON.stringify(reply)).not.toMatch(
      /synthetic|mysql:|https:|sourceBinding|actorId|cursor|token|SELECT/
    );
  });
  it.each([null, { ...user, role: "admin" }, { ...user, role: "agent" }])(
    "denies unauthorized caller %j before catch-up work",
    async actor => {
      await expect(
        caller(actor).catchUpAndCheckInitialPublication()
      ).rejects.toThrow();
      expect(m.helper).not.toHaveBeenCalled();
      expect(fixture.rows.size).toBe(0);
    }
  );
  it("rejects caller-selected parameters because the action is void", async () => {
    await expect(
      (caller().catchUpAndCheckInitialPublication as any)({
        actorId: 47,
        url: "https://invalid.invalid",
        reset: true,
      })
    ).rejects.toThrow();
    expect(m.helper).not.toHaveBeenCalled();
  });
  it.each(["role", "isActive", "portalStatus"])(
    "requires fresh %s",
    async field => {
      m.rows = [
        {
          ...user,
          [field]:
            field === "role"
              ? "admin"
              : field === "isActive"
                ? false
                : "cancelled",
        },
      ];
      await expect(
        caller().catchUpAndCheckInitialPublication()
      ).rejects.toThrow();
      expect(m.helper).not.toHaveBeenCalled();
    }
  );
  it("blocks catch-up while a saved initial background request is queued", async () => {
    await createHqBackgroundStore(fixture.pool).start(
      47,
      hqBackgroundBinding(),
      async () => {}
    );
    const before = JSON.stringify([...fixture.rows]);
    await expect(
      caller().catchUpAndCheckInitialPublication()
    ).rejects.toThrow();
    expect(m.helper).not.toHaveBeenCalled();
    expect(JSON.stringify([...fixture.rows])).toBe(before);
  });
  it("explicit one-time catch-up does not require enabling the background worker", async () => {
    vi.stubEnv("HQ_INITIAL_BACKGROUND_ENABLED", "false");
    expect(await caller().catchUpAndCheckInitialPublication()).toEqual(result);
    expect(m.helper).toHaveBeenCalledTimes(1);
    expect(fixture.trace).toEqual([]);
    expect(process.env.HQ_INITIAL_BACKGROUND_ENABLED).toBe("false");
    expect(process.env.HQ_LIVE_READ_ENABLED).toBe("false");
  });
  it.each(Object.keys(settings))(
    "latches %s rotation across pool acquisition before the helper",
    async key => {
      m.poolHook = () => {
        process.env[key] = settings[key as keyof typeof settings] + "-rotated";
      };
      await expect(
        caller().catchUpAndCheckInitialPublication()
      ).rejects.toThrow();
      expect(m.helper).not.toHaveBeenCalled();
    }
  );
  it("denies a late result after reporting-pool authority is revoked", async () => {
    m.helper.mockImplementation(async () => {
      m.rows = [{ ...user, isActive: false }];
      return { ...result };
    });
    await expect(
      caller().catchUpAndCheckInitialPublication()
    ).rejects.toThrow();
    expect(m.helper).toHaveBeenCalledTimes(1);
  });
  it("does not expose arbitrary rejected helper errors or retry its work", async () => {
    m.helper.mockRejectedValue(
      new Error("mysql://private.invalid SecretCursor SELECT bookingRef")
    );
    await expect(caller().catchUpAndCheckInitialPublication()).rejects.toThrow(
      "Management HQ data or access could not be verified"
    );
    expect(m.helper).toHaveBeenCalledTimes(1);
  });
  it("retains the first raw-setting denial through restoration inside helper work", async () => {
    m.helper.mockImplementation(async options => {
      const original = process.env.HQ_ORBIT_REPORTING_API_KEY;
      process.env.HQ_ORBIT_REPORTING_API_KEY = original + "-rotated";
      await expect(options.guard()).rejects.toThrow();
      process.env.HQ_ORBIT_REPORTING_API_KEY = original;
      await expect(options.guard()).rejects.toThrow();
      return { ...result };
    });
    await expect(
      caller().catchUpAndCheckInitialPublication()
    ).rejects.toThrow();
    expect(m.helper).toHaveBeenCalledTimes(1);
  });
  it("latches reporting denial despite valid cached authority and later restoration", async () => {
    m.helper.mockImplementation(async options => {
      m.actorHook = () => {
        throw new Error("Fresh reporting actor denied");
      };
      await expect(options.guard()).rejects.toThrow();
      m.actorHook = null;
      await expect(options.guard()).rejects.toThrow();
      return { ...result };
    });
    await expect(
      caller().catchUpAndCheckInitialPublication()
    ).rejects.toThrow();
    expect(m.rows).toEqual([user]);
  });
  it("freshly rechecks reporting authority after helper settlement", async () => {
    m.helper.mockImplementation(async () => {
      m.actorHook = () => {
        throw new Error("Late reporting actor denied");
      };
      return { ...result };
    });
    await expect(
      caller().catchUpAndCheckInitialPublication()
    ).rejects.toThrow();
    expect(m.helper).toHaveBeenCalledTimes(1);
    expect(m.rows).toEqual([user]);
  });
});
