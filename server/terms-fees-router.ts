import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { contractTemplates, termsVersions } from "../drizzle/schema";
import { publishMembershipFeesInputSchema } from "../shared/membership-fee-management";
import { protectedProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import {
  createMembershipFeeRegistry,
  type MembershipFeeAuthority,
} from "./membership-fee-registry";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import {
  assertAgreementAdmin,
  getFrozenTermsVersion,
} from "./signed-agreements";

type AdminContext = Parameters<typeof assertAgreementAdmin>[0];
export interface TermsFeesRouterDependencies {
  getDb?: () => Promise<any | null>;
  now?: () => Date;
  /** Server-only external authority seam; never supplied by RPC callers. */
  assertAgreementAdmin?: (
    ctx: AdminContext
  ) => ReturnType<MembershipFeeAuthority>;
}
const unavailable = (): never => {
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "Terms and fees cannot be read safely right now.",
  });
};
/** Read metadata only: no agent queue, storage provider, seed write, scheduler or activation. */
export function createTermsFeesRouter(deps: TermsFeesRouterDependencies = {}) {
  const fees = createMembershipFeeRegistry({
    getDb: deps.getDb,
    now: deps.now,
  });
  const authorize = async (ctx: AdminContext) => {
    const actor = await (deps.assertAgreementAdmin ?? assertAgreementAdmin)(
      ctx
    );
    if (
      !actor ||
      !Number.isSafeInteger(actor.id) ||
      actor.id < 1 ||
      actor.id !== ctx.user.id ||
      !["admin", "super_admin"].includes(actor.role) ||
      actor.isActive !== true ||
      actor.portalStatus !== "active" ||
      actor.mustChangePassword === true ||
      actor.isCron === true ||
      isReadOnlyPortalAccount(actor)
    )
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "An active human administrator is required.",
      });
    return actor;
  };
  const safely = async <T>(operation: () => Promise<T>) => {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      return unavailable();
    }
  };
  return router({
    getFeeSchedule: protectedProcedure.query(({ ctx }) =>
      safely(async () => {
        ctx.res.setHeader?.("Cache-Control", "private, no-store");
        await authorize(ctx);
        const at = (deps.now ?? (() => new Date()))();
        const schedule = await fees.readMembershipFeeSchedule(at);
        await authorize(ctx);
        return schedule;
      })
    ),
    getOverview: protectedProcedure.query(({ ctx }) =>
      safely(async () => {
        ctx.res.setHeader?.("Cache-Control", "private, no-store");
        await authorize(ctx);
        const db = await (deps.getDb ?? getDb)();
        if (!db) return unavailable();
        await authorize(ctx);
        const terms = await db
          .select({
            id: termsVersions.id,
            versionLabel: termsVersions.versionLabel,
            sentAt: termsVersions.sentAt,
            deadline: termsVersions.deadline,
          })
          .from(termsVersions)
          .where(eq(termsVersions.isActive, true))
          .limit(2);
        await authorize(ctx);
        if (terms.length > 1) return unavailable();
        const active = terms[0] ?? null;
        await authorize(ctx);
        const frozen = active
          ? await getFrozenTermsVersion(active.id, db)
          : null;
        await authorize(ctx);
        const contracts = await db
          .select({
            id: contractTemplates.id,
            name: contractTemplates.name,
            pdfUrl: contractTemplates.pdfUrl,
            isActive: contractTemplates.isActive,
          })
          .from(contractTemplates)
          .where(eq(contractTemplates.isActive, true))
          .limit(2);
        await authorize(ctx);
        if (contracts.length > 1) return unavailable();
        await authorize(ctx);
        const overview = await fees.getMembershipFeeOverview(db);
        await authorize(ctx);
        return {
          fees: overview,
          activeTerms: active
            ? {
                id: active.id as number,
                versionLabel: active.versionLabel as string,
                sentAt: active.sentAt as Date | null,
                deadline: active.deadline as Date | null,
                documentSha256: frozen?.documentSha256 ?? null,
                documentUrl: frozen
                  ? `/api/agreement-versions/terms/${active.id}/original`
                  : null,
              }
            : null,
          activeContract: contracts[0]
            ? {
                id: contracts[0].id as number,
                name: contracts[0].name as string,
                pdfUrl: contracts[0].pdfUrl as string,
                isActive: contracts[0].isActive as boolean,
              }
            : null,
        };
      })
    ),
    publishFees: protectedProcedure
      .input(publishMembershipFeesInputSchema)
      .mutation(({ ctx, input }) =>
        safely(async () => {
          ctx.res.setHeader?.("Cache-Control", "private, no-store");
          await authorize(ctx);
          const overview = await fees.publishMembershipFees(input, async () =>
            authorize(ctx)
          );
          await authorize(ctx);
          return { fees: overview };
        })
      ),
  });
}
export const termsFeesRouter = createTermsFeesRouter();
