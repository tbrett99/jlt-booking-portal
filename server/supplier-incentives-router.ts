import { parse } from "cookie";
import { z } from "zod";
import { COOKIE_NAME } from "../shared/const";
import {
  buildSupplierIncentiveList,
  isSupplierIncentiveActive,
  supplierIncentiveArchiveInputSchema,
  supplierIncentiveIdSchema,
  supplierIncentiveListInputSchema,
  supplierIncentiveLondonDate,
  supplierIncentiveSaveInputSchema,
  supplierIncentiveSupplierIdSchema,
  type SupplierIncentive,
} from "../shared/supplier-incentives";
import { protectedProcedure, router } from "./_core/trpc";
import type { TrpcContext } from "./_core/context";
import { sdk } from "./_core/sdk";
import {
  getBusinessStaffAuthority,
  type BusinessStaffAuthority,
} from "./business-staff-access";
import { getDb } from "./db";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import { assertAgreementAdmin } from "./signed-agreements";
import {
  assertSupplierIncentivesHumanAdmin,
  createSupplierIncentivesStore,
  readExistingIncentiveSuppliers,
  supplierIncentivesFail,
  supplierIncentivesSafe,
  type SupplierIncentivesActor,
} from "./supplier-incentives";
import { sql } from "drizzle-orm";

type AdminContext = Parameters<typeof assertAgreementAdmin>[0];
export interface SupplierIncentivesRouterDependencies {
  getDb?: () => Promise<any | null>;
  now?: () => Date;
  /** External server authority seams, never RPC input. Defaults retain the real authentication guards. */
  assertAgreementAdmin?: (
    ctx: AdminContext
  ) => Promise<SupplierIncentivesActor>;
  assertReader?: (ctx: TrpcContext) => Promise<SupplierIncentivesActor>;
  resourceAuthorizer?: (
    actor: SupplierIncentivesActor
  ) => Promise<BusinessStaffAuthority>;
}
const forbidden = (): never =>
  supplierIncentivesFail(
    "FORBIDDEN",
    "Current incentives access could not be verified."
  );
function checkedReader(actor: SupplierIncentivesActor, ctx: TrpcContext) {
  if (
    !actor ||
    !ctx.user ||
    actor.id !== ctx.user.id ||
    actor.role !== ctx.user.role ||
    !Number.isSafeInteger(actor.id) ||
    actor.id < 1 ||
    actor.isActive !== true ||
    !["agent", "admin", "super_admin"].includes(actor.role) ||
    (!["active", "onboarding"].includes(actor.portalStatus) &&
      !(actor.role === "agent" && actor.portalStatus === "in_notice")) ||
    actor.isCron === true ||
    actor.mustChangePassword === true ||
    isReadOnlyPortalAccount(actor)
  )
    return forbidden();
  return actor;
}
async function realReader(ctx: TrpcContext): Promise<SupplierIncentivesActor> {
  const cookie = parse(ctx.req.headers.cookie ?? "")[COOKIE_NAME];
  if (cookie) {
    const session = await sdk.verifySession(cookie, {
      allowExpiredForLifecycle: true,
    });
    if (
      !session ||
      (session.impersonatedBy !== undefined && !session.supportImpersonation) ||
      (session.supportImpersonation !== undefined &&
        (!Number.isSafeInteger(session.impersonatedBy) ||
          Number(session.impersonatedBy) < 1))
    )
      return forbidden();
  }
  // Paired claims are not authority: the SDK must validate the live support delegation.
  return checkedReader(await sdk.authenticateRequest(ctx.req), ctx);
}
/** Actual tRPC routes; only SQL/authentication/clock boundaries are injectable for isolated tests. */
export function createSupplierIncentivesRouter(
  deps: SupplierIncentivesRouterDependencies = {}
) {
  const store = createSupplierIncentivesStore(deps);
  const database = async () => {
    const db = await (deps.getDb ?? getDb)();
    if (!db || typeof db.execute !== "function")
      supplierIncentivesFail(
        "INTERNAL_SERVER_ERROR",
        "Incentives storage is unavailable."
      );
    return db;
  };
  const privateResponse = (ctx: TrpcContext) =>
    ctx.res.setHeader?.("Cache-Control", "private, no-store");
  const admin = async (ctx: AdminContext) => {
    const cookie = parse(ctx.req.headers.cookie ?? "")[COOKIE_NAME];
    if (cookie) {
      const session = await sdk.verifySession(cookie, {
        allowExpiredForLifecycle: true,
      });
      if (
        !session ||
        session.impersonatedBy !== undefined ||
        session.supportImpersonation !== undefined
      )
        return forbidden();
    }
    const actor = await (deps.assertAgreementAdmin ?? assertAgreementAdmin)(
      ctx
    );
    assertSupplierIncentivesHumanAdmin(actor, ctx.user.id);
    return actor;
  };
  const access = async (ctx: TrpcContext) => {
    const actor = checkedReader(
      await (deps.assertReader ?? realReader)(ctx),
      ctx
    );
    const authority = await (
      deps.resourceAuthorizer ?? getBusinessStaffAuthority
    )(actor);
    if (
      authority.managed &&
      (!authority.active || !authority.membership?.permissions.resourceAccess)
    )
      return forbidden();
    return { actor, resourceOnly: authority.managed };
  };
  const activeOffers = async () => {
    const state = await store.read();
    const at = (deps.now ?? (() => new Date()))();
    const asOf = supplierIncentiveLondonDate(at);
    const published = state.offers.filter(offer =>
      isSupplierIncentiveActive(offer, asOf)
    );
    const linked = await readExistingIncentiveSuppliers(
      await database(),
      published.flatMap(offer =>
        offer.supplierId == null ? [] : [offer.supplierId]
      )
    );
    const offers = published.flatMap(offer => {
      if (offer.supplierId == null) return [offer];
      const supplier = linked.find(
        value => value.id === offer.supplierId && value.isActive === 1
      );
      return supplier ? [{ ...offer, supplierName: supplier.name }] : [];
    });
    return { offers, linked, at };
  };
  const stage = async (actor: SupplierIncentivesActor): Promise<number> => {
    if (["admin", "super_admin"].includes(actor.role)) return 3;
    const result = await (
      await database()
    ).execute(
      sql`SELECT stage FROM agent_supplier_stages WHERE userId = ${actor.id} LIMIT 2`
    );
    if (!Array.isArray(result)) return forbidden();
    const values = Array.isArray(result[0]) ? result[0] : result;
    if (
      values.length > 1 ||
      (values.length &&
        (!values[0] ||
          !Number.isInteger(values[0].stage) ||
          values[0].stage < 1 ||
          values[0].stage > 3))
    )
      return forbidden();
    return values[0]?.stage ?? 1;
  };
  return router({
    list: protectedProcedure
      .input(supplierIncentiveListInputSchema)
      .query(({ ctx, input }) =>
        supplierIncentivesSafe(async () => {
          privateResponse(ctx);
          await access(ctx);
          const { offers, at } = await activeOffers();
          const result = buildSupplierIncentiveList(offers, input, at);
          await access(ctx);
          return result;
        })
      ),
    get: protectedProcedure
      .input(z.object({ id: supplierIncentiveIdSchema }).strict())
      .query(
        ({ ctx, input }): Promise<SupplierIncentive> =>
          supplierIncentivesSafe(async () => {
            privateResponse(ctx);
            await access(ctx);
            const { offers, linked } = await activeOffers();
            const offer = offers.find(value => value.id === input.id);
            if (!offer)
              supplierIncentivesFail(
                "NOT_FOUND",
                "This published offer is not currently available."
              );
            const permission = await access(ctx);
            let bookingCode: string | null = null;
            if (!permission.resourceOnly) {
              if (offer.supplierId == null) bookingCode = offer.bookingCode;
              else {
                const supplier = linked.find(
                  value => value.id === offer.supplierId
                )!;
                if ((await stage(permission.actor)) >= supplier.credentialStage)
                  bookingCode = offer.bookingCode;
              }
            }
            const final = await access(ctx);
            if (final.resourceOnly) bookingCode = null;
            return {
              ...offer,
              destinations: [...offer.destinations],
              bookingCode,
            };
          })
      ),
    adminOverview: protectedProcedure
      .input(
        z
          .object({ supplierId: supplierIncentiveSupplierIdSchema.optional() })
          .strict()
          .optional()
      )
      .query(({ ctx, input }) =>
        supplierIncentivesSafe(async () => {
          privateResponse(ctx);
          await admin(ctx);
          const result = await store.overview(input?.supplierId);
          await admin(ctx);
          return result;
        })
      ),
    save: protectedProcedure
      .input(supplierIncentiveSaveInputSchema)
      .mutation(({ ctx, input }) =>
        supplierIncentivesSafe(async () => {
          privateResponse(ctx);
          return store.save(input, async () => admin(ctx));
        })
      ),
    archive: protectedProcedure
      .input(supplierIncentiveArchiveInputSchema)
      .mutation(({ ctx, input }) =>
        supplierIncentivesSafe(async () => {
          privateResponse(ctx);
          return store.archive(input, async () => admin(ctx));
        })
      ),
  });
}
export const supplierIncentivesRouter = createSupplierIncentivesRouter();
