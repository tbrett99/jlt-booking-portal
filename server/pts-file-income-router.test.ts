import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const state = vi.hoisted(() => ({
  fresh: null as any,
  rows: undefined as any[] | undefined,
  opening: vi.fn(),
  authority: vi.fn(),
  getDb: vi.fn(),
  pool: vi.fn(),
  read: vi.fn(),
  db: null as any,
}));

// Keep the real protected procedure, fresh-actor checks, read-only boundary,
// request-owned portalAction guard and strict input schema. Only effects are fake.
vi.mock("./db", () => ({
  getDb: state.getDb,
  getRawDbPool: state.pool,
}));
vi.mock("./pts-file-income", () => ({
  readPtsFileIncomeReport: state.read,
}));

import { users } from "../drizzle/schema";
import { PtsFileIncomeError } from "../shared/pts-file-income";
import { router } from "./_core/trpc";
import { managementHqPortalProcedures } from "./management-hq-portal-router";
import {
  readOnlyMutationPaths,
  readonlyQueryPaths,
} from "./read-only-query-paths";

// The prefix is important: exercise the actual reviewed read-only route name.
const app = router({ managementHq: router(managementHqPortalProcedures) });
const actor = {
  id: 47,
  role: "super_admin",
  isActive: true,
  portalStatus: "active",
};
const bot = {
  ...actor,
  id: 7001,
  email: "1t0pbsh3@mail.grokbot.com",
  portalStatus: "onboarding",
  readOnly: true,
};
const context = (user: any = actor) => ({ user, req: {}, res: {} }) as any;
const caller = (user: any = actor) =>
  app.createCaller(context(user)).managementHq;
const now = "2027-03-10T12:00:00.000Z";
const binding = "offline-pts-income-binding";
const rotatedBinding = "offline-pts-income-rotated-binding";

// Source-service fixture: canonical user-confirmed PTS claim dates, not manual
// monthly counts, batch dates, booking dates or guessed remittance dates.
const report = (year = 2027) => ({
  year,
  asOf: now,
  effectiveFrom: "2026-12-01" as const,
  grossRateMinor: 500 as const,
  netRateMinor: 417 as const,
  source: "portal_confirmed_pts_claims" as const,
  months: Array.from({ length: 12 }, (_, index) => {
    const month = index + 1;
    const beforeStart = year < 2026 || (year === 2026 && month < 12);
    const notStarted = year > 2027 || (year === 2027 && month > 3);
    const count = beforeStart ? 0 : notStarted ? null : month === 1 ? 3 : 0;
    const ytdCount = beforeStart
      ? 0
      : notStarted
        ? null
        : year === 2027
          ? 3
          : 0;
    const firstInvoice = year === 2026 && month === 12;
    return {
      month,
      status: beforeStart
        ? "before_start"
        : notStarted
          ? "not_started"
          : "available",
      eligibleFileCount: count,
      grossMinor: count === null ? null : count * 500,
      netMinor: count === null ? null : count * 417,
      invoiceYear: firstInvoice ? 2026 : year + (month === 12 ? 1 : 0),
      invoiceMonth: firstInvoice ? 12 : month === 12 ? 1 : month + 1,
      yearToDate: {
        eligibleFileCount: ytdCount,
        grossMinor: ytdCount === null ? null : ytdCount * 500,
        netMinor: ytdCount === null ? null : ytdCount * 417,
      },
    };
  }),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("DATABASE_URL", binding);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
  state.fresh = { ...actor };
  state.rows = undefined;
  state.db = {
    select: () => {
      let table: unknown;
      const chain: any = {
        from: (value: unknown) => {
          table = value;
          return chain;
        },
        where: () => chain,
        limit: async () => {
          // Real business-staff middleware may inspect an agent membership.
          // No fabricated membership; its real role check still rejects access.
          if (table !== users) return [];
          await state.authority();
          return state.rows ?? [state.fresh];
        },
      };
      return chain;
    },
  };
  state.getDb.mockImplementation(async () => {
    await state.opening();
    return state.db;
  });
  state.pool.mockResolvedValue({});
  state.read.mockImplementation(async ({ year }, { guard }) => {
    await guard();
    return report(year);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("PTS file income real read-only protected tRPC boundary", () => {
  it("denies anonymous access before database or source work", async () => {
    await expect(
      caller(null).ptsFileIncome({ year: 2027 })
    ).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(state.getDb).not.toHaveBeenCalled();
    expect(state.pool).not.toHaveBeenCalled();
    expect(state.read).not.toHaveBeenCalled();
  });

  it.each(["admin", "agent", "instructor", "business_staff", "engagement"])(
    "denies the %s role before any income source",
    async role => {
      await expect(
        caller({ ...actor, role }).ptsFileIncome({ year: 2027 })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(state.pool).not.toHaveBeenCalled();
      expect(state.read).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["isActive", false],
    ["portalStatus", "suspended"],
    ["portalStatus", "onboarding"],
    ["role", "admin"],
    ["id", 48],
  ])("denies a fresh database %s=%s before the source", async (key, value) => {
    state.fresh[key as string] = value;
    await expect(caller().ptsFileIncome({ year: 2027 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(state.pool).not.toHaveBeenCalled();
    expect(state.read).not.toHaveBeenCalled();
  });

  it.each(["missing", "duplicate"])(
    "denies %s fresh authority rows",
    async kind => {
      state.rows = kind === "missing" ? [] : [{ ...actor }, { ...actor }];
      await expect(
        caller().ptsFileIncome({ year: 2027 })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(state.pool).not.toHaveBeenCalled();
      expect(state.read).not.toHaveBeenCalled();
    }
  );

  it.each(["opening", "authority"] as const)(
    "withholds the source if the database binding changes during %s",
    async seam => {
      state[seam].mockImplementation(async () =>
        vi.stubEnv("DATABASE_URL", rotatedBinding)
      );
      await expect(
        caller().ptsFileIncome({ year: 2027 })
      ).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(state.pool).not.toHaveBeenCalled();
      expect(state.read).not.toHaveBeenCalled();
    }
  );

  it("rechecks fresh authority between middleware and the source", async () => {
    state.authority.mockImplementation(async () => {
      if (state.authority.mock.calls.length === 2) state.fresh.role = "admin";
    });
    await expect(caller().ptsFileIncome({ year: 2027 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(state.read).not.toHaveBeenCalled();
    expect(state.pool).not.toHaveBeenCalled();
  });

  it.each([2000, 2026, 2027, 2028, 2100])(
    "returns the authenticated actor and selected year %s without a pool or write",
    async year => {
      expect(await caller().ptsFileIncome({ year })).toEqual({
        actorId: 47,
        report: report(year),
      });
      expect(state.read).toHaveBeenCalledOnce();
      expect(state.read).toHaveBeenCalledWith(
        { year },
        { db: state.db, guard: expect.any(Function) }
      );
      expect(state.authority.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(state.pool).not.toHaveBeenCalled();
    }
  );

  it("passes through confirmed-claim policy and explicit user rates, not a manual plan", async () => {
    const result = await caller().ptsFileIncome({ year: 2027 });
    expect(Object.keys(result).sort()).toEqual(["actorId", "report"]);
    expect(result.report).toMatchObject({
      effectiveFrom: "2026-12-01",
      grossRateMinor: 500,
      netRateMinor: 417,
      source: "portal_confirmed_pts_claims",
    });
    expect(result.report.months[0]).toMatchObject({
      eligibleFileCount: 3,
      grossMinor: 1500,
      netMinor: 1251,
      invoiceYear: 2027,
      invoiceMonth: 2,
    });
    expect(result).not.toHaveProperty("plan");
    expect(state.pool).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { year: 1999 },
    { year: 2101 },
    { year: 2027.5 },
    { year: "2027" },
    { year: null },
    { year: Number.NaN },
    { year: Number.POSITIVE_INFINITY },
  ])("rejects malformed read input %j before the source", async input => {
    await expect(caller().ptsFileIncome(input as any)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(state.read).not.toHaveBeenCalled();
    expect(state.pool).not.toHaveBeenCalled();
  });

  it.each([
    "actorId",
    "ownerUserId",
    "datasetId",
    "month",
    "eligibleFileCount",
    "expectedRevision",
    "reason",
    "source",
    "sourceUrl",
    "claimDate",
    "now",
  ])("strict schema forbids client-injected %s", async key => {
    await expect(
      caller().ptsFileIncome({ year: 2027, [key]: 7001 } as any)
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(state.read).not.toHaveBeenCalled();
    expect(state.pool).not.toHaveBeenCalled();
  });

  it("allows the confirmed onboarding read-only bot without leaking read provenance into a mutation", async () => {
    state.fresh = { ...bot };
    const ctx = context({ ...bot });
    const routes = app.createCaller(ctx).managementHq;
    const before = Reflect.ownKeys(ctx.user);
    expect(await routes.ptsFileIncome({ year: 2027 })).toEqual({
      actorId: 7001,
      report: report(2027),
    });
    expect(Reflect.ownKeys(ctx.user)).toEqual(before);
    expect(ctx.user).toEqual(bot);
    const sourceCalls = state.read.mock.calls.length;
    state.getDb.mockClear();
    await expect(routes.saveCosts({} as any)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "This account is read-only.",
    });
    expect(state.getDb).not.toHaveBeenCalled();
    expect(state.read).toHaveBeenCalledTimes(sourceCalls);
    expect(state.pool).not.toHaveBeenCalled();
  });

  it("does not admit ordinary onboarding staff through a forged readOnly flag", async () => {
    const forged = { ...bot, email: "ordinary@example.test" };
    state.fresh = { ...forged };
    await expect(
      caller(forged).ptsFileIncome({ year: 2027 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.read).not.toHaveBeenCalled();
  });

  it("withholds a bot result when its confirmed database identity changes inside the read", async () => {
    state.fresh = { ...bot };
    state.read.mockImplementation(async ({ year }, { guard }) => {
      state.fresh.email = "other@example.test";
      await guard();
      return report(year);
    });
    await expect(
      caller(bot).ptsFileIncome({ year: 2027 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it.each(["inside", "after"])(
    "withholds results on database binding changes %s the source read",
    async seam => {
      state.read.mockImplementation(async ({ year }, { guard }) => {
        vi.stubEnv("DATABASE_URL", rotatedBinding);
        if (seam === "inside") await guard();
        return report(year);
      });
      await expect(
        caller().ptsFileIncome({ year: 2027 })
      ).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(state.read).toHaveBeenCalledOnce();
      expect(state.pool).not.toHaveBeenCalled();
    }
  );

  it.each(["isActive", "role", "portalStatus"])(
    "withholds a successful source DTO after fresh %s revocation",
    async key => {
      state.read.mockImplementation(async ({ year }) => {
        state.fresh[key] =
          key === "isActive" ? false : key === "role" ? "admin" : "suspended";
        return report(year);
      });
      await expect(
        caller().ptsFileIncome({ year: 2027 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(state.read).toHaveBeenCalledOnce();
    }
  );

  it("latches a denied source guard even if fresh authority is restored", async () => {
    state.read.mockImplementation(async ({ year }, { guard }) => {
      state.fresh.isActive = false;
      await guard().catch(() => undefined);
      state.fresh.isActive = true;
      await guard().catch(() => undefined);
      return report(year);
    });
    await expect(caller().ptsFileIncome({ year: 2027 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(state.read).toHaveBeenCalledOnce();
  });

  it("latches a changed database binding even if the source restores it", async () => {
    state.read.mockImplementation(async ({ year }, { guard }) => {
      vi.stubEnv("DATABASE_URL", rotatedBinding);
      await guard().catch(() => undefined);
      vi.stubEnv("DATABASE_URL", binding);
      return report(year);
    });
    await expect(caller().ptsFileIncome({ year: 2027 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });

  it.each(["FORBIDDEN", "UNAUTHORIZED"] as const)(
    "sanitizes typed source %s errors",
    async code => {
      state.read.mockRejectedValue(
        new TRPCError({ code, message: "secret private@example.test SQL" })
      );
      await expect(
        caller().ptsFileIncome({ year: 2027 })
      ).rejects.toMatchObject({
        code,
        message: "Active Super Admin access required.",
      });
      expect(state.read).toHaveBeenCalledOnce();
    }
  );

  it("maps the confirmed-claim service's typed authority denial to FORBIDDEN", async () => {
    state.read.mockRejectedValue(new PtsFileIncomeError("AUTH_DENIED"));
    await expect(caller().ptsFileIncome({ year: 2027 })).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Active Super Admin access required.",
    });
    expect(state.read).toHaveBeenCalledOnce();
    expect(state.pool).not.toHaveBeenCalled();
  });

  it.each([
    new Error("secret private@example.test SQL"),
    { code: "AUTH_DENIED", message: "secret private@example.test SQL" },
    { code: "FORBIDDEN", message: "secret private@example.test SQL" },
    new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "secret private@example.test SQL",
    }),
  ])(
    "does not leak raw source failure %# or trust error-shaped objects",
    async error => {
      state.read.mockRejectedValue(error);
      await expect(
        caller().ptsFileIncome({ year: 2027 })
      ).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
        message: expect.not.stringMatching(/secret|private@|SQL/),
      });
      expect(state.read).toHaveBeenCalledOnce();
      expect(state.pool).not.toHaveBeenCalled();
    }
  );

  it("keeps completed prior calls and later existing Portal access outcomes unchanged", async () => {
    const routes = caller();
    const access = await routes.portalAccess();
    const completed = await routes.ptsFileIncome({ year: 2027 });
    const snapshot = structuredClone(completed);
    state.read.mockRejectedValueOnce(new Error("private source failure"));
    await expect(routes.ptsFileIncome({ year: 2027 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(completed).toEqual(snapshot);
    expect(await routes.portalAccess()).toEqual(access);
    expect(await routes.ptsFileIncome({ year: 2028 })).toEqual({
      actorId: 47,
      report: report(2028),
    });
    expect(state.read).toHaveBeenCalledTimes(3);
    expect(state.pool).not.toHaveBeenCalled();
  });

  it("registers only the reviewed PTS query, with no save route or new mutation privilege", () => {
    expect(app._def.procedures["managementHq.ptsFileIncome"]._def.type).toBe(
      "query"
    );
    expect(Object.keys(app._def.procedures)).not.toContain(
      "managementHq.savePtsFileIncome"
    );
    expect(readonlyQueryPaths.has("managementHq.ptsFileIncome")).toBe(true);
    expect(readonlyQueryPaths.has("managementHq.savePtsFileIncome")).toBe(
      false
    );
    expect(readOnlyMutationPaths.has("managementHq.ptsFileIncome")).toBe(false);
    expect(readOnlyMutationPaths.has("managementHq.savePtsFileIncome")).toBe(
      false
    );
  });
});
