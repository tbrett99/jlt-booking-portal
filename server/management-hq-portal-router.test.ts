import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
const state = vi.hoisted(() => ({
  fresh: {
    id: 47,
    role: "super_admin",
    isActive: true,
    portalStatus: "active",
  } as any,
  owners: [{ id: 47, name: "Max Kelly" }] as any[],
  summary: vi.fn(),
  finance: vi.fn(),
  people: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  pool: vi.fn(),
  opening: vi.fn(),
  authority: vi.fn(),
}));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: async () => null,
  assertBusinessStaffRouteAllowed: async () => undefined,
}));
vi.mock("./db", () => ({
  getDb: async () => {
    await state.opening();
    return {
      select: (fields: any) => {
        const rows = "isActive" in fields ? [state.fresh] : state.owners;
        const chain: any = {
          from: () => chain,
          where: () => chain,
          orderBy: () => chain,
          limit: async () => {
            if ("isActive" in fields) await state.authority();
            return rows;
          },
        };
        return chain;
      },
    };
  },
  getRawDbPool: state.pool,
}));
vi.mock("./management-hq-portal-overview", async () => {
  const actual: any = await vi.importActual("./management-hq-portal-overview");
  return { ...actual, readHqPortalOverview: state.summary };
});
vi.mock("./management-hq-portal-finance", () => ({
  readHqPortalFinance: state.finance,
}));
vi.mock("./management-hq-portal-people", () => ({
  readHqPortalPeople: state.people,
}));
vi.mock("./management-hq-actions-store", () => ({
  createHqActionsStore: (_pool: any, options: any) => ({
    read: async () => {
      await options.guard();
      return state.read();
    },
    save: async (input: any) => {
      await options.guard();
      return state.save(input);
    },
  }),
}));
import { router } from "./_core/trpc";
import { managementHqPortalProcedures } from "./management-hq-portal-router";
import { HqActionsError } from "../shared/management-hq-actions";
const routes = router(managementHqPortalProcedures);
const fresh = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
const caller = (user: any = fresh) =>
  routes.createCaller({ user, req: {}, res: {} } as any);
const action = {
  expectedRevision: 0,
  title: "Review overdue amendments",
  description: "Check the queue",
  ownerUserId: 47,
  dueDate: "2026-12-08",
  status: "open" as const,
  outcome: "",
  agentUserId: null,
};
const methods = [
  ["portalAccess", undefined],
  ["portalSummary", { year: 2026, month: 12, section: "workload" }],
  ["portalFinance", { year: 2026 }],
  ["portalPeople", { year: 2026, month: 12 }],
  ["actions", undefined],
  ["actionOwners", undefined],
  ["saveAction", action],
] as const;
beforeEach(() => {
  vi.clearAllMocks();
  state.opening.mockReset();
  state.authority.mockReset();
  state.fresh = { ...fresh };
  state.owners = [{ id: 47, name: "Max Kelly" }];
  state.pool.mockResolvedValue({});
  state.summary.mockImplementation(async (input, options) => {
    await options.guard();
    return { section: input.section, status: "available", data: { count: 1 } };
  });
  state.finance.mockImplementation(async (input, options) => {
    await options.guard();
    return { year: input.year, months: [] };
  });
  state.people.mockImplementation(async (input, options) => {
    await options.guard();
    return { period: input };
  });
  state.read.mockResolvedValue({ revision: 0, updatedAt: null, actions: [] });
  state.save.mockResolvedValue({
    revision: 1,
    updatedAt: "2026-12-04T16:00:00.000Z",
    actions: [],
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Portal-first HQ real tRPC boundary", () => {
  it.each(methods)(
    "anonymous %s denied before any source or store",
    async (name, input) => {
      await expect((caller(null)[name] as any)(input)).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect(state.finance).not.toHaveBeenCalled();
      expect(state.people).not.toHaveBeenCalled();
      expect(state.pool).not.toHaveBeenCalled();
    }
  );
  it.each(["admin", "agent", "instructor", "engagement", "business_staff"])(
    "%s cannot inherit management access",
    async role => {
      for (const [name, input] of methods)
        await expect(
          (caller({ ...fresh, role })[name] as any)(input)
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(state.pool).not.toHaveBeenCalled();
      expect(state.finance).not.toHaveBeenCalled();
    }
  );
  it.each(methods)(
    "revoked current database authority blocks %s",
    async (name, input) => {
      state.fresh.isActive = false;
      await expect((caller()[name] as any)(input)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(state.pool).not.toHaveBeenCalled();
      expect(state.finance).not.toHaveBeenCalled();
    }
  );
  it("access check reads no report or store and is actor-pinned", async () => {
    expect(await caller().portalAccess()).toMatchObject({
      actorId: 47,
      checkedAt: expect.any(String),
    });
    expect(state.finance).not.toHaveBeenCalled();
    expect(state.pool).not.toHaveBeenCalled();
  });
  it("finance works without any Orbit variables or publication", async () => {
    for (const name of [
      "HQ_ORBIT_REPORTING_BASE_URL",
      "HQ_ORBIT_REPORTING_API_KEY",
      "HQ_LIVE_READ_ENABLED",
      "HQ_LIVE_SYNC_ENABLED",
    ])
      vi.stubEnv(name, "");
    expect(await caller().portalFinance({ year: 2026 })).toEqual({
      year: 2026,
      months: [],
    });
    expect(state.pool).not.toHaveBeenCalled();
  });
  it("operational summaries ignore Orbit configuration and read no commercial store", async () => {
    vi.stubEnv("HQ_ORBIT_REPORTING_BASE_URL", "invalid but irrelevant");
    expect(
      await caller().portalSummary({
        year: 2026,
        month: 12,
        section: "workload",
      })
    ).toMatchObject({ section: "workload", status: "available" });
    expect(state.pool).not.toHaveBeenCalled();
    expect(state.finance).not.toHaveBeenCalled();
  });
  it("people has no commercial dependency and passes the selected period", async () => {
    expect(await caller().portalPeople({ year: 2026, month: 6 })).toMatchObject(
      { period: { year: 2026, month: 6 } }
    );
    expect(state.finance).not.toHaveBeenCalled();
    expect(state.pool).not.toHaveBeenCalled();
  });
  it("a failed financial section does not poison an independent people read", async () => {
    state.finance.mockRejectedValue(
      new Error("private sql and customer@example.test")
    );
    await expect(caller().portalFinance({ year: 2026 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(await caller().portalPeople({ year: 2026 })).toMatchObject({
      period: { year: 2026 },
    });
  });
  it("authority is checked after source work before returning its values", async () => {
    state.finance.mockImplementation(async () => {
      state.fresh.role = "admin";
      return { amount: "private" };
    });
    await expect(caller().portalFinance({ year: 2026 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it("failed then restored authority stays denied for the entire action", async () => {
    state.finance.mockImplementation(async (_input, options) => {
      state.fresh.isActive = false;
      await options.guard().catch(() => undefined);
      state.fresh.isActive = true;
      await options.guard();
      return { year: 2026 };
    });
    await expect(caller().portalFinance({ year: 2026 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it("database setting changes latch denial rather than switching sources", async () => {
    state.finance.mockImplementation(async () => {
      vi.stubEnv("DATABASE_URL", "mysql://synthetic.invalid/never-contacted");
      return { year: 2026 };
    });
    await expect(caller().portalFinance({ year: 2026 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });
  it.each(methods)(
    "database rotation during connection acquisition blocks %s",
    async (name, input) => {
      state.opening.mockImplementationOnce(async () => {
        vi.stubEnv("DATABASE_URL", "mysql://synthetic.invalid/never-contacted");
      });
      await expect((caller()[name] as any)(input)).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(state.finance).not.toHaveBeenCalled();
      expect(state.people).not.toHaveBeenCalled();
      expect(state.summary).not.toHaveBeenCalled();
      expect(state.pool).not.toHaveBeenCalled();
    }
  );
  it.each(methods)(
    "database rotation during opening authority read blocks %s",
    async (name, input) => {
      state.authority.mockImplementationOnce(async () => {
        vi.stubEnv("DATABASE_URL", "mysql://synthetic.invalid/never-contacted");
      });
      await expect((caller()[name] as any)(input)).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(state.finance).not.toHaveBeenCalled();
      expect(state.people).not.toHaveBeenCalled();
      expect(state.summary).not.toHaveBeenCalled();
      expect(state.pool).not.toHaveBeenCalled();
    }
  );
  it("a timed-out read cannot continue guarded source work after settlement", async () => {
    vi.useFakeTimers();
    let lateGuard: (() => Promise<void>) | undefined;
    state.finance.mockImplementation(async (_input, options) => {
      lateGuard = options.guard;
      return new Promise(() => undefined);
    });
    const result = caller()
      .portalFinance({ year: 2026 })
      .catch(error => error);
    await vi.advanceTimersByTimeAsync(25_001);
    expect(await result).toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(lateGuard!()).rejects.toBeDefined();
  });
  it.each([
    { year: 1999 },
    { year: 2101 },
    { year: 2026, sourceUrl: "https://untrusted.test" },
    { year: 2026.5 },
  ])("rejects invalid/unexpected finance inputs %j", async input => {
    await expect(caller().portalFinance(input as any)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(state.finance).not.toHaveBeenCalled();
  });
  it("owner lookup returns only the explicit id and name fields", async () => {
    state.owners = [
      {
        id: 47,
        name: " Max Kelly ",
        email: "private@example.test",
        salary: 100,
      },
    ];
    expect(await caller().actionOwners()).toEqual([
      { id: 47, name: "Max Kelly" },
    ]);
  });
  it("invalid owner names use a safe stable fallback", async () => {
    state.owners = [{ id: 47, name: "bad\u0000name" }];
    expect(await caller().actionOwners()).toEqual([
      { id: 47, name: "Staff member 47" },
    ]);
  });
  it("oversized owner results are withheld, not partially returned", async () => {
    state.owners = Array.from({ length: 201 }, (_, i) => ({
      id: i + 1,
      name: "Staff",
    }));
    await expect(caller().actionOwners()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });
  it("duplicate owner identities are rejected", async () => {
    state.owners = [
      { id: 47, name: "A" },
      { id: 47, name: "B" },
    ];
    await expect(caller().actionOwners()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });
  it("empty action read never creates a board", async () => {
    expect(await caller().actions()).toEqual({
      revision: 0,
      updatedAt: null,
      actions: [],
    });
    expect(state.save).not.toHaveBeenCalled();
  });
  it("save attaches authenticated actor provenance, not a client-supplied actor", async () => {
    await caller().saveAction(action);
    expect(state.save).toHaveBeenCalledWith({ ...action, actorId: 47 });
  });
  it.each(["actorId", "datasetId", "mode", "createdBy", "ownerName"])(
    "client cannot supply server field %s",
    async key => {
      await expect(
        caller().saveAction({ ...action, [key]: 99 } as any)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(state.save).not.toHaveBeenCalled();
    }
  );
  it("real revision conflict is a safe conflict, not a forced overwrite", async () => {
    state.save.mockRejectedValue(new HqActionsError("REVISION_CONFLICT"));
    await expect(caller().saveAction(action)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(state.save).toHaveBeenCalledOnce();
  });
  it.each(["INPUT_INVALID", "ASSIGNEE_UNAVAILABLE"] as const)(
    "known %s save rejection has a useful safe message",
    async code => {
      state.save.mockRejectedValue(new HqActionsError(code));
      await expect(caller().saveAction(action)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    }
  );
  it("arbitrary SQL properties cannot impersonate a local action error", async () => {
    state.save.mockRejectedValue({
      code: "REVISION_CONFLICT",
      message: "private SQL",
    });
    await expect(caller().saveAction(action)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });
  it("raw typed source errors are not disclosed", async () => {
    state.finance.mockRejectedValue(
      new TRPCError({
        code: "FORBIDDEN",
        message: "private@example.test secret key",
      })
    );
    try {
      await caller().portalFinance({ year: 2026 });
      throw new Error("not denied");
    } catch (error: any) {
      expect(error.code).toBe("FORBIDDEN");
      expect(error.message).not.toMatch(/private@|secret/);
    }
  });
  it("writes are not abandoned or retried by the read deadline", async () => {
    vi.useFakeTimers();
    let resolve!: (value: any) => void;
    state.save.mockImplementation(
      () =>
        new Promise(done => {
          resolve = done;
        })
    );
    let done = false;
    const saved = caller()
      .saveAction(action)
      .then(value => {
        done = true;
        return value;
      });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(done).toBe(false);
    expect(state.save).toHaveBeenCalledOnce();
    resolve({
      revision: 1,
      updatedAt: "2026-12-04T16:00:00.000Z",
      actions: [],
    });
    expect(await saved).toMatchObject({ revision: 1 });
  });
});
