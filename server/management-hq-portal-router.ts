import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { users } from "../drizzle/schema";
import { protectedProcedure } from "./_core/trpc";
import { getDb, getRawDbPool } from "./db";
import type { HqActor } from "./management-hq-store";
import {
  hqReadRequestActor,
  requireFreshHqReadActor,
} from "./management-hq-read-actor";
import { hqReadDeadline } from "./management-hq-read-deadline";
import { readHqPortalFinance } from "./management-hq-portal-finance";
import { readHqPortalPeople } from "./management-hq-portal-people";
import {
  hqPortalOverviewInput,
  readHqPortalOverview,
} from "./management-hq-portal-overview";
import { createHqActionsStore } from "./management-hq-actions-store";
import {
  hqActionClientSaveSchema,
  HqActionsError,
} from "../shared/management-hq-actions";
import { createHqCostsStore } from "./management-hq-costs-store";
import {
  hqCostClientSaveSchema,
  HqCostsError,
} from "../shared/management-hq-costs";
import { readHqWeeklyScorecard } from "./management-hq-weekly";

import { readPtsFileIncomeReport } from "./pts-file-income";
import {
  ptsFileIncomeReadSchema,
  PtsFileIncomeError,
} from "../shared/pts-file-income";

const yearInput = z
  .object({ year: z.number().int().min(2000).max(2100) })
  .strict();
const peopleInput = yearInput
  .extend({
    month: z.number().int().min(1).max(12).optional(),
    mode: z.enum(["month", "week"]).optional(),
  })
  .strict();
const unavailable = () =>
  new TRPCError({
    code: "PRECONDITION_FAILED",
    message:
      "This HQ section could not be loaded. Other sections remain available. Please retry.",
  });

function safeFailure(error: unknown): never {
  if (
    error instanceof TRPCError &&
    ["FORBIDDEN", "UNAUTHORIZED"].includes(error.code)
  )
    throw new TRPCError({
      code: error.code,
      message: "Active Super Admin access required.",
    });
  if (error instanceof HqActionsError && error.code === "AUTH_DENIED")
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Active Super Admin access required.",
    });
  if (error instanceof HqCostsError && error.code === "AUTH_DENIED")
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Active Super Admin access required.",
    });
  if (error instanceof PtsFileIncomeError && error.code === "AUTH_DENIED")
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Active Super Admin access required.",
    });
  throw unavailable();
}

/** Database and authority only. Orbit settings, publications and import locks
 * are deliberately not dependencies of this management surface. */
const procedure = protectedProcedure.use(async ({ ctx, next, type }) => {
  try {
    const user = hqReadRequestActor(ctx.user, type);
    const database = process.env.DATABASE_URL;
    const db = await getDb();
    if (process.env.DATABASE_URL !== database) throw unavailable();
    await hqReadDeadline(() => requireFreshHqReadActor(db, user));
    if (process.env.DATABASE_URL !== database) throw unavailable();
    return next({
      ctx: {
        ...ctx,
        user,
        portalHqDb: db!,
        portalHqBinding: { db: db!, database },
      },
    });
  } catch (error) {
    safeFailure(error);
  }
});

async function portalAction<T>(
  binding: { db: unknown; database: string | undefined },
  actor: HqActor,
  work: (guard: () => Promise<void>) => Promise<T>,
  readonly: boolean
): Promise<T> {
  const { db, database } = binding;
  let denied: { error: unknown } | undefined;
  let settled = false;
  const guard = async () => {
    try {
      if (settled || process.env.DATABASE_URL !== database) throw unavailable();
      await hqReadDeadline(() => requireFreshHqReadActor(db, actor));
      if (settled || process.env.DATABASE_URL !== database) throw unavailable();
    } catch (error) {
      denied ??= { error };
    }
    if (denied) throw denied.error;
  };
  const run = async () => {
    await guard();
    const result = await work(guard);
    await guard();
    return result;
  };
  try {
    // Never abandon a write or start another attempt after uncertain settlement.
    return await (readonly ? hqReadDeadline(run, 25_000) : run());
  } finally {
    settled = true;
  }
}

export const managementHqPortalProcedures = {
  ptsFileIncome: procedure
    .input(ptsFileIncomeReadSchema)
    .query(async ({ ctx, input }) => {
      try {
        return await portalAction(
          ctx.portalHqBinding,
          ctx.user,
          async guard => {
            const report = await readPtsFileIncomeReport(input, {
              db: ctx.portalHqDb,
              guard,
            });
            await guard();
            return { actorId: ctx.user.id, report };
          },
          true
        );
      } catch (error) {
        safeFailure(error);
      }
    }),
  costs: procedure.input(yearInput).query(async ({ ctx, input }) => {
    try {
      return await portalAction(
        ctx.portalHqBinding,
        ctx.user,
        async guard => {
          const pool = await getRawDbPool();
          await guard();
          return createHqCostsStore(pool, { guard }).read(input.year);
        },
        true
      );
    } catch (error) {
      safeFailure(error);
    }
  }),
  costHistory: procedure
    .input(
      yearInput
        .extend({ page: z.number().int().min(1).max(100000).default(1) })
        .strict()
    )
    .query(async ({ ctx, input }) => {
      try {
        return await portalAction(
          ctx.portalHqBinding,
          ctx.user,
          async guard => {
            const pool = await getRawDbPool();
            await guard();
            return createHqCostsStore(pool, { guard }).history(
              input.year,
              input.page
            );
          },
          true
        );
      } catch (error) {
        safeFailure(error);
      }
    }),
  saveCosts: procedure
    .input(hqCostClientSaveSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        return await portalAction(
          ctx.portalHqBinding,
          ctx.user,
          async guard => {
            const pool = await getRawDbPool();
            await guard();
            return createHqCostsStore(pool, { guard }).save({
              ...input,
              actorId: ctx.user.id,
            });
          },
          false
        );
      } catch (error) {
        if (error instanceof HqCostsError && error.code === "REVISION_CONFLICT")
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "Costs changed. Reload before saving; your draft has not overwritten another change.",
          });
        if (error instanceof HqCostsError && error.code === "INPUT_INVALID")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Check the cost amounts and completeness before saving.",
          });
        safeFailure(error);
      }
    }),
  weeklyScorecard: procedure.input(z.void()).query(async ({ ctx }) => {
    try {
      return await portalAction(
        ctx.portalHqBinding,
        ctx.user,
        guard => readHqWeeklyScorecard({ db: ctx.portalHqDb, guard }),
        true
      );
    } catch (error) {
      safeFailure(error);
    }
  }),
  portalAccess: procedure.input(z.void()).query(async ({ ctx }) => {
    try {
      return await portalAction(
        ctx.portalHqBinding,
        ctx.user,
        async guard => {
          await guard();
          return { actorId: ctx.user.id, checkedAt: new Date().toISOString() };
        },
        true
      );
    } catch (error) {
      safeFailure(error);
    }
  }),
  portalSummary: procedure
    .input(hqPortalOverviewInput)
    .query(async ({ ctx, input }) => {
      try {
        return await portalAction(
          ctx.portalHqBinding,
          ctx.user,
          guard =>
            readHqPortalOverview(input, {
              db: ctx.portalHqDb,
              actorId: ctx.user.id,
              guard,
              academyInsights: async () => {
                await guard();
                const { academyRouter } = await import("./academy-router");
                await guard();
                return academyRouter
                  .createCaller(ctx)
                  .admin.insights({ dueSoonDays: 7 });
              },
            }),
          true
        );
      } catch (error) {
        safeFailure(error);
      }
    }),
  portalFinance: procedure.input(yearInput).query(async ({ ctx, input }) => {
    try {
      return await portalAction(
        ctx.portalHqBinding,
        ctx.user,
        guard => readHqPortalFinance(input, { db: ctx.portalHqDb, guard }),
        true
      );
    } catch (error) {
      safeFailure(error);
    }
  }),
  portalPeople: procedure.input(peopleInput).query(async ({ ctx, input }) => {
    try {
      return await portalAction(
        ctx.portalHqBinding,
        ctx.user,
        guard => readHqPortalPeople(input, { db: ctx.portalHqDb, guard }),
        true
      );
    } catch (error) {
      safeFailure(error);
    }
  }),
  actions: procedure.input(z.void()).query(async ({ ctx }) => {
    try {
      return await portalAction(
        ctx.portalHqBinding,
        ctx.user,
        async guard => {
          await guard();
          const pool = await getRawDbPool();
          await guard();
          return createHqActionsStore(pool, { guard }).read();
        },
        true
      );
    } catch (error) {
      safeFailure(error);
    }
  }),
  actionOwners: procedure.input(z.void()).query(async ({ ctx }) => {
    try {
      return await portalAction(
        ctx.portalHqBinding,
        ctx.user,
        async guard => {
          await guard();
          const rows = await ctx.portalHqDb
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(
              and(
                inArray(users.role, ["admin", "super_admin"]),
                eq(users.isActive, true),
                eq(users.portalStatus, "active")
              )
            )
            .orderBy(asc(users.name), asc(users.id))
            .limit(201);
          await guard();
          if (rows.length > 200) throw unavailable();
          const seen = new Set<number>();
          return rows.map(row => {
            if (!Number.isSafeInteger(row.id) || row.id < 1 || seen.has(row.id))
              throw unavailable();
            seen.add(row.id);
            const name = row.name?.trim();
            return {
              id: row.id,
              name:
                name &&
                name.length <= 255 &&
                !/[\u0000-\u001f\u007f]/.test(name)
                  ? name
                  : `Staff member ${row.id}`,
            };
          });
        },
        true
      );
    } catch (error) {
      safeFailure(error);
    }
  }),
  saveAction: procedure
    .input(hqActionClientSaveSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        return await portalAction(
          ctx.portalHqBinding,
          ctx.user,
          async guard => {
            await guard();
            const pool = await getRawDbPool();
            await guard();
            return createHqActionsStore(pool, { guard }).save({
              ...input,
              actorId: ctx.user.id,
            });
          },
          false
        );
      } catch (error) {
        // Only exact locally-defined codes are rendered; arbitrary SQL messages
        // and errors from external sources never leave the server.
        const code = error instanceof HqActionsError ? error.code : null;
        if (code === "REVISION_CONFLICT")
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "The action list changed. Reload it before saving; your draft has not overwritten another change.",
          });
        if (code === "INPUT_INVALID" || code === "ASSIGNEE_UNAVAILABLE")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Check the action details and choose an active staff owner.",
          });
        safeFailure(error);
      }
    }),
};
