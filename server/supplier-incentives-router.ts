import { parse } from "cookie";
import { z } from "zod";
import { COOKIE_NAME } from "../shared/const";
import {
  OFFER_TYPE_LABELS,
  SUPPLIER_OFFER_MAX_FILE_BYTES,
  buildSupplierIncentiveList,
  isSupplierIncentiveVisible,
  supplierIncentiveArchiveInputSchema,
  supplierIncentiveIdSchema,
  supplierIncentiveListInputSchema,
  supplierIncentiveLondonDate,
  supplierIncentiveSaveInputSchema,
  supplierIncentiveSupplierIdSchema,
  supplierOfferRemoveAttachmentInputSchema,
  type SupplierIncentive,
} from "../shared/supplier-incentives";
import { supplierOfferImportInputSchema } from "../shared/supplier-offer-import";
import {
  prepareAgentRatesImportInputSchema,
  importAgentRatesInputSchema,
} from "../shared/agent-rates-import";
import {
  prepareAgentRatesImport,
  readAgentRateMatchingSuppliers,
} from "./agent-rates-import";
import {
  createSupplierOfferMatcher,
  isImportedExternalOffer,
  projectImportedSupplierOffers,
} from "./supplier-offer-matching";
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
  supplierOfferAttachmentKey,
  supplierOfferUploadAttachmentInputSchema,
  type SupplierIncentivesActor,
} from "./supplier-incentives";
import { sql } from "drizzle-orm";
import { storageGetRawBounded, decryptPrivateStoragePayload } from "./storage";
import {
  createSupplierOfferImagePreview,
  validateSupplierOfferFile,
} from "./supplier-offer-files";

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
  const effectiveOffers = async (offers: SupplierIncentive[]) => {
    let projected = offers;
    if (offers.some(isImportedExternalOffer)) {
      // One complete directory read per projection, never one query per offer.
      const suppliers = await readAgentRateMatchingSuppliers(await database());
      projected = projectImportedSupplierOffers(
        offers,
        createSupplierOfferMatcher(suppliers)
      );
    }
    const linked = await readExistingIncentiveSuppliers(
      await database(),
      projected.flatMap(offer =>
        offer.supplierId === null ? [] : [offer.supplierId]
      )
    );
    // A match that became unavailable during this read cannot become standalone
    // and accidentally expose code/files without the linked access policy.
    projected.forEach((offer, i) => {
      if (
        offer.supplierId !== offers[i].supplierId &&
        !linked.some(
          supplier =>
            supplier.id === offer.supplierId && supplier.isActive === 1
        )
      )
        supplierIncentivesFail(
          "PRECONDITION_FAILED",
          "The matched supplier is unavailable. Reload before continuing."
        );
    });
    return { offers: projected, linked };
  };
  const visibleOffers = async () => {
    const state = await store.read();
    const at = (deps.now ?? (() => new Date()))();
    const asOf = supplierIncentiveLondonDate(at);
    const visible = state.offers.filter(offer =>
      isSupplierIncentiveVisible(offer, asOf)
    );
    const effective = await effectiveOffers(visible);
    const published = effective.offers;
    const linked = effective.linked;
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
  const canReadFiles = async (
    permission: Awaited<ReturnType<typeof access>>,
    offer: SupplierIncentive,
    linked: Awaited<ReturnType<typeof readExistingIncentiveSuppliers>>
  ) => {
    if (permission.resourceOnly) return false;
    if (offer.supplierId == null) return true;
    const supplier = linked.find(
      value => value.id === offer.supplierId && value.isActive === 1
    );
    return (
      !!supplier && (await stage(permission.actor)) >= supplier.credentialStage
    );
  };
  const hideFiles = (offer: SupplierIncentive): SupplierIncentive => {
    const { attachments: _privateFiles, ...safe } = offer;
    return safe;
  };
  const attachmentAccess = async (
    ctx: TrpcContext,
    offerId: string,
    attachmentId: string
  ) => {
    let offer: SupplierIncentive | undefined;
    if (ctx.user && ["admin", "super_admin"].includes(ctx.user.role)) {
      await admin(ctx as AdminContext);
      const candidates = (await store.read()).offers.filter(
        value => value.id === offerId && value.status !== "archived"
      );
      offer = (await effectiveOffers(candidates)).offers[0];
      await admin(ctx as AdminContext);
    } else {
      await access(ctx);
      const visible = await visibleOffers();
      offer = visible.offers.find(value => value.id === offerId);
      const permission = await access(ctx);
      if (offer && !(await canReadFiles(permission, offer, visible.linked)))
        return forbidden();
      const final = await access(ctx);
      if (final.resourceOnly) return forbidden();
    }
    const file = offer?.attachments?.find(value => value.id === attachmentId);
    if (!offer || !file)
      supplierIncentivesFail(
        "NOT_FOUND",
        "This attachment is not currently available."
      );
    return { offer, file };
  };
  return router({
    prepareAgentRatesImport: protectedProcedure
      .input(prepareAgentRatesImportInputSchema)
      .mutation(({ ctx, input }) =>
        supplierIncentivesSafe(async () => {
          privateResponse(ctx);
          await admin(ctx);
          const catalogue = await store.read();
          const result = await prepareAgentRatesImport(
            input,
            await database(),
            catalogue
          );
          await admin(ctx);
          return result;
        })
      ),
    importAgentRates: protectedProcedure
      .input(importAgentRatesInputSchema)
      .mutation(({ ctx, input }) =>
        supplierIncentivesSafe(async () => {
          privateResponse(ctx);
          return store.importAgentRates(input, async () => admin(ctx));
        })
      ),
    list: protectedProcedure
      .input(supplierIncentiveListInputSchema)
      .query(({ ctx, input }) =>
        supplierIncentivesSafe(async () => {
          privateResponse(ctx);
          await access(ctx);
          const { offers, at, linked } = await visibleOffers();
          const result = buildSupplierIncentiveList(offers, input, at);
          const permission = await access(ctx);
          result.items = await Promise.all(
            result.items.map(async offer =>
              offer.attachments !== undefined &&
              !(await canReadFiles(permission, offer, linked))
                ? hideFiles(offer)
                : offer
            )
          );
          const final = await access(ctx);
          if (final.resourceOnly) result.items = result.items.map(hideFiles);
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
            const { offers, linked } = await visibleOffers();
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
            const visible =
              offer.attachments !== undefined &&
              !(await canReadFiles(final, offer, linked))
                ? hideFiles(offer)
                : offer;
            const last = await access(ctx);
            return {
              ...(last.resourceOnly ? hideFiles(visible) : visible),
              destinations: [...offer.destinations],
              bookingCode: last.resourceOnly ? null : bookingCode,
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
          const state = await store.overview();
          const { offers } = await effectiveOffers(state.offers);
          const result = {
            ...state,
            offers: offers.filter(
              offer =>
                input?.supplierId === undefined ||
                offer.supplierId === input.supplierId
            ),
          };
          await admin(ctx);
          return result;
        })
      ),
    uploadAttachment: protectedProcedure
      .input(supplierOfferUploadAttachmentInputSchema)
      .mutation(({ ctx, input }) =>
        supplierIncentivesSafe(async () => {
          privateResponse(ctx);
          return store.uploadAttachment(input, async () => admin(ctx));
        })
      ),
    removeAttachment: protectedProcedure
      .input(supplierOfferRemoveAttachmentInputSchema)
      .mutation(({ ctx, input }) =>
        supplierIncentivesSafe(async () => {
          privateResponse(ctx);
          return store.removeAttachment(input, async () => admin(ctx));
        })
      ),
    attachment: protectedProcedure
      .input(
        z
          .object({
            offerId: supplierIncentiveIdSchema,
            attachmentId: supplierIncentiveIdSchema,
            preview: z.literal(true).optional(),
          })
          .strict()
      )
      .query(({ ctx, input }) =>
        supplierIncentivesSafe(async () => {
          privateResponse(ctx);
          const before = await attachmentAccess(
            ctx,
            input.offerId,
            input.attachmentId
          );
          // Saved PDFs remain explicit original reads; never fetch one for an image preview.
          if (input.preview && before.file.mimeType === "application/pdf")
            supplierIncentivesFail(
              "BAD_REQUEST",
              "Image previews are available only for saved JPEG, PNG or WebP attachments."
            );
          const encrypted = await storageGetRawBounded(
            supplierOfferAttachmentKey(input.offerId, input.attachmentId),
            SUPPLIER_OFFER_MAX_FILE_BYTES + 64
          );
          if (
            !Buffer.isBuffer(encrypted) ||
            encrypted.length > SUPPLIER_OFFER_MAX_FILE_BYTES + 64
          )
            supplierIncentivesFail(
              "PRECONDITION_FAILED",
              "This attachment could not be verified safely."
            );
          const bytes = decryptPrivateStoragePayload(encrypted);
          if (
            !Buffer.isBuffer(bytes) ||
            bytes.length !== before.file.fileSize ||
            !bytes.length ||
            bytes.length > SUPPLIER_OFFER_MAX_FILE_BYTES
          )
            supplierIncentivesFail(
              "PRECONDITION_FAILED",
              "This attachment could not be verified safely."
            );
          const file = await validateSupplierOfferFile({
            fileName: before.file.fileName,
            mimeType: before.file.mimeType,
            base64: bytes.toString("base64"),
          });
          const responseFile = input.preview
            ? await createSupplierOfferImagePreview(file)
            : file;
          // Recheck fresh authority and binding AFTER every read, validation and optional transform.
          const after = await attachmentAccess(
            ctx,
            input.offerId,
            input.attachmentId
          );
          if (
            JSON.stringify(before.file) !== JSON.stringify(after.file) ||
            before.offer.supplierId !== after.offer.supplierId ||
            before.offer.sourceType !== after.offer.sourceType
          )
            supplierIncentivesFail(
              "NOT_FOUND",
              "This attachment is not currently available."
            );
          return {
            fileName: responseFile.fileName,
            mimeType: responseFile.mimeType,
            base64: responseFile.bytes.toString("base64"),
          };
        })
      ),
    prepareDrafts: protectedProcedure
      .input(supplierOfferImportInputSchema)
      .mutation(({ ctx, input }) =>
        supplierIncentivesSafe(async () => {
          privateResponse(ctx);
          await admin(ctx);
          const source = async () => {
            if (input.source.supplierId == null) return input.source;
            const supplier = (
              await readExistingIncentiveSuppliers(await database(), [
                input.source.supplierId,
              ])
            ).find(
              value =>
                value.id === input.source.supplierId && value.isActive === 1
            );
            if (!supplier)
              supplierIncentivesFail(
                "PRECONDITION_FAILED",
                "The selected supplier is unavailable. Reload before preparing drafts."
              );
            return { ...input.source, supplierName: supplier.name };
          };
          const before = await source();
          await admin(ctx);
          const { prepareSupplierOfferDrafts } = await import(
            "./supplier-offer-import"
          );
          const result = await prepareSupplierOfferDrafts({
            ...input,
            source: before,
          });
          const after = await source();
          await admin(ctx);
          if (before.supplierName !== after.supplierName)
            supplierIncentivesFail(
              "CONFLICT",
              "The selected supplier changed. Prepare the drafts again."
            );
          return result;
        })
      ),
    communityPreview: protectedProcedure
      .input(z.object({ id: supplierIncentiveIdSchema }).strict())
      .query(({ ctx, input }) =>
        supplierIncentivesSafe(async () => {
          privateResponse(ctx);
          await admin(ctx);
          const state = await store.read();
          const candidates = state.offers.filter(
            value => value.id === input.id && value.status === "published"
          );
          const effective = await effectiveOffers(candidates);
          const offer = effective.offers[0];
          if (!offer)
            supplierIncentivesFail(
              "NOT_FOUND",
              "Save and publish this offer before sharing it."
            );
          let supplierName = offer.supplierName;
          if (offer.supplierId != null) {
            const supplier = effective.linked.find(
              value => value.id === offer.supplierId && value.isActive === 1
            );
            if (!supplier)
              supplierIncentivesFail(
                "NOT_FOUND",
                "The linked supplier is unavailable."
              );
            supplierName = supplier.name;
          }
          // Titles/names can repeat private fields; never carry saved codes into Community.
          const protectedCode = offer.bookingCode
            ? new RegExp(
                offer.bookingCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
                "gi"
              )
            : null;
          const synopsis = (value: string) =>
            (protectedCode
              ? value.replace(protectedCode, "[code omitted]")
              : value
            )
              .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[link omitted]")
              .replace(
                /\b[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
                "[email omitted]"
              );
          const safeTitle = synopsis(offer.title);
          supplierName = synopsis(supplierName);
          const escape = (value: string) =>
            value.replace(
              /[&<>"']/g,
              char =>
                ({
                  "&": "&amp;",
                  "<": "&lt;",
                  ">": "&gt;",
                  '"': "&quot;",
                  "'": "&#39;",
                })[char]!
            );
          const dates =
            offer.bookingFrom || offer.bookingUntil
              ? `Booking dates: ${offer.bookingFrom ?? "not specified"} – ${offer.bookingUntil ?? "ongoing"}.`
              : "Booking dates: ongoing / not specified.";
          const result = {
            title: `${supplierName}: ${safeTitle}`.slice(0, 200),
            bodyHtml: `<p>${escape(safeTitle)}</p><p>${escape(supplierName)} · ${escape(OFFER_TYPE_LABELS[offer.offerType])}</p><p>${escape(dates)}</p><p><a href="/incentives?offerId=${offer.id}">View offer in the Portal</a></p>`,
            category: "supplier_news_deals" as const,
            supplierPostType: "deal" as const,
          };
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
