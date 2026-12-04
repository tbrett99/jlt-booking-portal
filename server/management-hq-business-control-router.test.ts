import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import {
  emptyHqCostMonth,
  emptyHqCostPlan,
  HqCostsError,
} from "../shared/management-hq-costs";
const state = vi.hoisted(() => ({
  fresh: {
    id: 47,
    role: "super_admin",
    isActive: true,
    portalStatus: "active",
  } as any,
  opening: vi.fn(),
  authority: vi.fn(),
  pool: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  history: vi.fn(),
  weekly: vi.fn(),
}));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: async () => null,
  assertBusinessStaffRouteAllowed: async () => undefined,
}));
vi.mock("./db", () => ({
  getDb: async () => {
    await state.opening();
    return {
      select: () => {
        const chain: any = {
          from: () => chain,
          where: () => chain,
          limit: async () => {
            await state.authority();
            return [state.fresh];
          },
        };
        return chain;
      },
    };
  },
  getRawDbPool: state.pool,
}));
vi.mock("./management-hq-costs-store", () => ({
  createHqCostsStore: (_pool: any, { guard }: any) => ({
    read: async (year: number) => {
      await guard();
      return state.read(year, guard);
    },
    save: async (input: any) => {
      await guard();
      return state.save(input, guard);
    },
    history: async (year: number, page: number) => {
      await guard();
      return state.history(year, page, guard);
    },
  }),
}));
vi.mock("./management-hq-weekly", () => ({
  readHqWeeklyScorecard: state.weekly,
}));
import { router } from "./_core/trpc";
import { managementHqPortalProcedures } from "./management-hq-portal-router";
const routes = router(managementHqPortalProcedures);
const actor = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
const caller = (user: any = actor) =>
  routes.createCaller({ user, req: {}, res: {} } as any);
const draft = () => ({
  year: 2026,
  month: 12,
  expectedRevision: null,
  values: emptyHqCostMonth(),
  reason: "Monthly cost review",
});
const methods = () =>
  [
    ["costs", { year: 2026 }],
    ["costHistory", { year: 2026, page: 1 }],
    ["saveCosts", draft()],
    ["weeklyScorecard", undefined],
  ] as const;
beforeEach(() => {
  vi.clearAllMocks();
  state.opening.mockReset();
  state.authority.mockReset();
  state.fresh = { ...actor };
  state.pool.mockResolvedValue({});
  state.read.mockImplementation(async year => emptyHqCostPlan(year));
  state.save.mockImplementation(async input => ({
    ...emptyHqCostPlan(input.year),
    revision: 1,
    updatedAt: "2026-12-04T12:00:00.000Z",
    updatedBy: 47,
  }));
  state.history.mockResolvedValue({
    year: 2026,
    page: 1,
    pageSize: 25,
    entries: [],
    hasMore: false,
  });
  state.weekly.mockImplementation(async ({ guard }) => {
    await guard();
    return { fixture: "bounded weekly reader" };
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
describe("business controls real protected tRPC boundary", () => {
  it.each(["costs", "costHistory", "saveCosts", "weeklyScorecard"] as const)(
    "anonymous %s is denied before any source",
    async name => {
      const input = methods().find(([method]) => method === name)![1];
      await expect((caller(null)[name] as any)(input)).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect(state.pool).not.toHaveBeenCalled();
      expect(state.weekly).not.toHaveBeenCalled();
      expect(state.save).not.toHaveBeenCalled();
    }
  );
  it.each(["admin", "agent", "instructor", "business_staff", "engagement"])(
    "%s cannot use any business control",
    async role => {
      for (const [name, input] of methods())
        await expect(
          (caller({ ...actor, role })[name] as any)(input)
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(state.pool).not.toHaveBeenCalled();
      expect(state.weekly).not.toHaveBeenCalled();
    }
  );
  it.each(["isActive", "portalStatus", "role"])(
    "fresh database %s revocation denies all controls",
    async key => {
      state.fresh[key] =
        key === "isActive" ? false : key === "role" ? "admin" : "suspended";
      for (const [name, input] of methods())
        await expect((caller()[name] as any)(input)).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
      expect(state.pool).not.toHaveBeenCalled();
    }
  );
  it.each(["opening", "authority"] as const)(
    "database rotation during %s cannot switch business sources",
    async seam => {
      state[seam].mockImplementation(async () =>
        vi.stubEnv("DATABASE_URL", "mysql://synthetic.invalid/never-contacted")
      );
      for (const [name, input] of methods()) {
        vi.stubEnv("DATABASE_URL", "");
        await expect((caller()[name] as any)(input)).rejects.toMatchObject({
          code: "PRECONDITION_FAILED",
        });
      }
      expect(state.pool).not.toHaveBeenCalled();
      expect(state.weekly).not.toHaveBeenCalled();
    }
  );
  it("read returns an empty year without writing or consulting Orbit", async () => {
    vi.stubEnv(
      "HQ_ORBIT_REPORTING_BASE_URL",
      "invalid and deliberately irrelevant"
    );
    expect(await caller().costs({ year: 2027 })).toEqual(emptyHqCostPlan(2027));
    expect(state.read).toHaveBeenCalledWith(2027, expect.any(Function));
    expect(state.save).not.toHaveBeenCalled();
    expect(state.weekly).not.toHaveBeenCalled();
  });
  it("history passes only validated year and page", async () => {
    await caller().costHistory({ year: 2026, page: 2 });
    expect(state.history).toHaveBeenCalledWith(2026, 2, expect.any(Function));
    expect(state.save).not.toHaveBeenCalled();
  });
  it("save attaches authenticated actor and preserves explicit selected month", async () => {
    await caller().saveCosts(draft());
    expect(state.save).toHaveBeenCalledWith(
      { ...draft(), actorId: 47 },
      expect.any(Function)
    );
    expect(state.save).toHaveBeenCalledOnce();
  });
  it.each(["actorId", "datasetId", "mode", "ownerUserId", "updatedAt"])(
    "client cannot inject %s",
    async key => {
      await expect(
        caller().saveCosts({ ...draft(), [key]: 47 } as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(state.save).not.toHaveBeenCalled();
    }
  );
  it.each([
    { year: 1999 },
    { year: 2101 },
    { year: 2026, month: 1 },
    { year: 2026.1 },
  ])("strict cost read rejects %j", async input => {
    await expect(caller().costs(input as any)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(state.read).not.toHaveBeenCalled();
  });
  it.each([0, 13, 1.5])(
    "invalid save month %s cannot enter the store",
    async month => {
      await expect(
        caller().saveCosts({ ...draft(), month })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(state.save).not.toHaveBeenCalled();
    }
  );
  it("unknown costs cannot be marked complete", async () => {
    const input = draft();
    input.values.actualComplete = true;
    await expect(caller().saveCosts(input)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(state.save).not.toHaveBeenCalled();
  });
  it("local revision conflict is exposed safely once", async () => {
    state.save.mockRejectedValue(new HqCostsError("REVISION_CONFLICT"));
    await expect(caller().saveCosts(draft())).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(state.save).toHaveBeenCalledOnce();
  });
  it.each(["read", "save", "history"] as const)(
    "local %s authority denial is forbidden",
    async operation => {
      state[operation].mockRejectedValue(new HqCostsError("AUTH_DENIED"));
      const promise =
        operation === "read"
          ? caller().costs({ year: 2026 })
          : operation === "save"
            ? caller().saveCosts(draft())
            : caller().costHistory({ year: 2026, page: 1 });
      await expect(promise).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  );
  it("raw errors cannot impersonate local cost conflict or disclose SQL", async () => {
    state.save.mockRejectedValue({
      code: "REVISION_CONFLICT",
      message: "secret private@example.test SQL",
    });
    await expect(caller().saveCosts(draft())).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.not.stringMatching(/secret|private@|SQL/),
    });
  });
  it("post-read authority loss withholds an otherwise valid cost plan", async () => {
    state.read.mockImplementation(async year => {
      state.fresh.isActive = false;
      return emptyHqCostPlan(year);
    });
    await expect(caller().costs({ year: 2026 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it("failed and restored authority stays latched within a cost read", async () => {
    state.read.mockImplementation(async (year, guard) => {
      state.fresh.isActive = false;
      await guard().catch(() => undefined);
      state.fresh.isActive = true;
      await guard();
      return emptyHqCostPlan(year);
    });
    await expect(caller().costs({ year: 2026 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it("pool acquisition is followed by a fresh binding guard", async () => {
    state.pool.mockImplementation(async () => {
      vi.stubEnv("DATABASE_URL", "mysql://synthetic.invalid/never-contacted");
      return {};
    });
    await expect(caller().costs({ year: 2026 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(state.read).not.toHaveBeenCalled();
  });
  it("weekly reader receives the request-owned guard and no arbitrary date or source", async () => {
    expect(await caller().weeklyScorecard()).toEqual({
      fixture: "bounded weekly reader",
    });
    expect(state.weekly).toHaveBeenCalledWith({
      db: expect.any(Object),
      guard: expect.any(Function),
    });
    expect(state.pool).not.toHaveBeenCalled();
    await expect(
      caller().weeklyScorecard({ sourceUrl: "https://untrusted.test" } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("weekly authority loss is not hidden behind a successful result", async () => {
    state.weekly.mockImplementation(async () => {
      state.fresh.role = "admin";
      return {};
    });
    await expect(caller().weeklyScorecard()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it("typed private source messages are sanitized", async () => {
    state.weekly.mockRejectedValue(
      new TRPCError({
        code: "FORBIDDEN",
        message: "secret private@example.test",
      })
    );
    await expect(caller().weeklyScorecard()).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Active Super Admin access required.",
    });
  });
  it("cost writes are never abandoned or retried at the read deadline", async () => {
    vi.useFakeTimers();
    let settle!: (value: any) => void;
    state.save.mockImplementation(
      () =>
        new Promise(resolve => {
          settle = resolve;
        })
    );
    let done = false;
    const result = caller()
      .saveCosts(draft())
      .then(value => {
        done = true;
        return value;
      });
    await vi.advanceTimersByTimeAsync(30000);
    expect(done).toBe(false);
    expect(state.save).toHaveBeenCalledOnce();
    settle({
      ...emptyHqCostPlan(2026),
      revision: 1,
      updatedAt: "2026-12-04T12:00:00.000Z",
      updatedBy: 47,
    });
    expect(await result).toMatchObject({ revision: 1 });
    expect(state.save).toHaveBeenCalledOnce();
  });
});
