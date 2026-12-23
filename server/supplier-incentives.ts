import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import {
  SUPPLIER_INCENTIVE_MAX_ACTIONS,
  SUPPLIER_INCENTIVE_MAX_BYTES,
  SUPPLIER_INCENTIVE_MAX_OFFERS,
  SUPPLIER_OFFER_MAX_ATTACHMENTS,
  supplierIncentiveActionSchema,
  supplierIncentiveArchiveInputSchema,
  supplierIncentiveSaveInputSchema,
  supplierIncentiveSchema,
  supplierIncentiveIdSchema,
  supplierIncentiveRevisionSchema,
  supplierOfferAttachmentSchema,
  supplierOfferRemoveAttachmentInputSchema,
  type SupplierIncentive,
  type SupplierIncentiveOverview,
} from "../shared/supplier-incentives";
import { getDb } from "./db";
import { isReadOnlyPortalAccount } from "./read-only-identity";
import { storagePutEncrypted } from "./storage";
import {
  importAgentRatesInputSchema,
  type AgentRatesImportResult,
} from "../shared/agent-rates-import";
import { agentRateProgrammeIdentity } from "./agent-rates-import";
import {
  supplierOfferFileInputSchema,
  validateSupplierOfferFile,
} from "./supplier-offer-files";

export const supplierOfferUploadAttachmentInputSchema = z
  .object({
    offerId: supplierIncentiveIdSchema,
    expectedRevision: supplierIncentiveRevisionSchema,
    file: supplierOfferFileInputSchema,
  })
  .strict();
const addAttachmentSchema = z
  .object({
    offerId: supplierIncentiveIdSchema,
    expectedRevision: supplierIncentiveRevisionSchema,
    attachment: supplierOfferAttachmentSchema,
  })
  .strict();
export function supplierOfferAttachmentKey(
  offerId: string,
  attachmentId: string
): string {
  return `private/supplier-incentives/${supplierIncentiveIdSchema.parse(offerId)}/${supplierIncentiveIdSchema.parse(attachmentId)}`;
}

export const SUPPLIER_INCENTIVES_NAMESPACE = "supplier-incentives-v1";
export type SupplierIncentivesActor = {
  id: number;
  role: string;
  isActive: boolean;
  portalStatus: string;
  email?: unknown;
  mustChangePassword?: boolean;
  isCron?: boolean;
};
export type SupplierIncentivesAuthority = (
  writer: any
) => Promise<SupplierIncentivesActor>;
export interface SupplierIncentivesDependencies {
  getDb?: () => Promise<any | null>;
  now?: () => Date;
}
export type ExistingIncentiveSupplier = {
  id: number;
  name: string;
  isActive: number;
  credentialStage: number;
};
const storedSchema = z
  .object({
    format: z.literal(SUPPLIER_INCENTIVES_NAMESPACE),
    revision: z.number().int().min(1).max(SUPPLIER_INCENTIVE_MAX_ACTIONS),
    offers: z
      .array(supplierIncentiveSchema)
      .min(1)
      .max(SUPPLIER_INCENTIVE_MAX_OFFERS),
    history: z
      .array(supplierIncentiveActionSchema)
      .min(1)
      .max(SUPPLIER_INCENTIVE_MAX_ACTIONS),
  })
  .strict();
type Registry = Omit<z.infer<typeof storedSchema>, "format">;
const supplierSchema = z
  .object({
    id: z.number().int().positive().max(2147483647),
    name: z
      .string()
      .min(1)
      .max(160)
      .refine(
        value =>
          value.trim() === value &&
          !/[<>\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/.test(
            value
          )
      ),
    isActive: z.number().int().min(0).max(1),
    credentialStage: z.number().int().min(1).max(3),
  })
  .strict();
export function supplierIncentivesFail(
  code:
    | "BAD_REQUEST"
    | "FORBIDDEN"
    | "CONFLICT"
    | "NOT_FOUND"
    | "PRECONDITION_FAILED"
    | "INTERNAL_SERVER_ERROR",
  message: string
): never {
  throw new TRPCError({ code, message });
}
const invalid = (): never =>
  supplierIncentivesFail(
    "PRECONDITION_FAILED",
    "The incentives catalogue cannot be verified safely."
  );
const unavailable = (): never =>
  supplierIncentivesFail(
    "INTERNAL_SERVER_ERROR",
    "Incentives storage is unavailable. No offers have been changed."
  );
const conflict = (): never =>
  supplierIncentivesFail(
    "CONFLICT",
    "The incentives catalogue changed. Reload before saving again."
  );
export async function supplierIncentivesSafe<T>(
  operation: () => Promise<T>
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    return unavailable();
  }
}
function rows(result: unknown, max: number): Record<string, any>[] {
  if (!Array.isArray(result)) return invalid();
  const values = Array.isArray(result[0]) ? result[0] : result;
  if (
    values.length > max ||
    values.some(row => !row || typeof row !== "object" || Array.isArray(row))
  )
    return invalid();
  return values;
}
function affected(result: any): number {
  const count = (Array.isArray(result) ? result[0] : result)?.affectedRows;
  return Number.isSafeInteger(count) ? count : -1;
}
export function assertSupplierIncentivesHumanAdmin(
  actor: SupplierIncentivesActor,
  expectedId?: number
): void {
  if (
    !actor ||
    !Number.isSafeInteger(actor.id) ||
    actor.id < 1 ||
    (expectedId !== undefined && actor.id !== expectedId) ||
    !["admin", "super_admin"].includes(actor.role) ||
    actor.isActive !== true ||
    actor.portalStatus !== "active" ||
    actor.mustChangePassword === true ||
    actor.isCron === true ||
    isReadOnlyPortalAccount(actor)
  )
    supplierIncentivesFail(
      "FORBIDDEN",
      "An active full human administrator is required."
    );
}
function validateRegistry(value: unknown): Registry {
  const parsed = storedSchema.safeParse(value);
  if (!parsed.success) return invalid();
  const state = parsed.data;
  if (
    state.revision !== state.history.length ||
    new Set(state.offers.map(offer => offer.id)).size !== state.offers.length ||
    new Set(state.history.map(action => action.id)).size !==
      state.history.length
  )
    return invalid();
  const sourceKeys = state.offers.flatMap(offer =>
    offer.importSourceKey ? [offer.importSourceKey] : []
  );
  if (new Set(sourceKeys).size !== sourceKeys.length) return invalid();
  const byId = new Map(state.offers.map(offer => [offer.id, offer]));
  const last = new Map<string, z.infer<typeof supplierIncentiveActionSchema>>();
  let previousAt = "";
  for (const action of state.history) {
    const offer = byId.get(action.offerId),
      prior = last.get(action.offerId);
    if (
      !offer ||
      action.at < previousAt ||
      (!prior && action.action !== "created") ||
      (prior && (action.action === "created" || prior.action === "archived")) ||
      (!prior && action.at !== offer.createdAt)
    )
      return invalid();
    last.set(action.offerId, action);
    previousAt = action.at;
  }
  for (const offer of state.offers) {
    const action = last.get(offer.id);
    if (
      !action ||
      action.at !== offer.updatedAt ||
      (offer.status === "archived") !== (action.action === "archived")
    )
      return invalid();
  }
  return {
    revision: state.revision,
    offers: state.offers,
    history: state.history,
  };
}
async function load(db: any, locked = false): Promise<Registry> {
  const result = rows(
    await db.execute(sql`SELECT datasetId, mode, ownerUserId, stateVersion,
    OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) AS stateBytes,
    CASE WHEN OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) <= ${SUPPLIER_INCENTIVE_MAX_BYTES} THEN state ELSE NULL END AS state
    FROM management_hq_datasets WHERE datasetId = ${SUPPLIER_INCENTIVES_NAMESPACE} LIMIT 2 ${locked ? sql`FOR UPDATE` : sql``}`),
    1
  );
  if (!result.length) return { revision: 0, offers: [], history: [] };
  const row = result[0];
  if (
    row.datasetId !== SUPPLIER_INCENTIVES_NAMESPACE ||
    row.mode !== "live" ||
    row.ownerUserId !== 0 ||
    !Number.isSafeInteger(Number(row.stateVersion)) ||
    Number(row.stateVersion) < 1 ||
    !Number.isSafeInteger(Number(row.stateBytes)) ||
    Number(row.stateBytes) < 1 ||
    Number(row.stateBytes) > SUPPLIER_INCENTIVE_MAX_BYTES ||
    row.state == null
  )
    return invalid();
  let state: Registry;
  try {
    state = validateRegistry(
      typeof row.state === "string" ? JSON.parse(row.state) : row.state
    );
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    return invalid();
  }
  if (
    state.revision !== Number(row.stateVersion) ||
    Buffer.byteLength(JSON.stringify(row.state)) > SUPPLIER_INCENTIVE_MAX_BYTES
  )
    return invalid();
  return state;
}
/** Positive projection only; no supplier password, admin notes, login request or credentials are read. */
export async function readExistingIncentiveSuppliers(
  db: any,
  ids: number[],
  locked = false
): Promise<ExistingIncentiveSupplier[]> {
  if (!ids.length) return [];
  const unique = Array.from(new Set(ids)).sort((a, b) => a - b);
  if (unique.length > SUPPLIER_INCENTIVE_MAX_OFFERS) return invalid();
  const values = rows(
    await db.execute(sql`SELECT id, name, isActive, credentialStage FROM suppliers
    WHERE id IN (${sql.join(
      unique.map(id => sql`${id}`),
      sql`, `
    )}) ORDER BY id LIMIT ${SUPPLIER_INCENTIVE_MAX_OFFERS + 1} ${locked ? sql`FOR UPDATE` : sql``}`),
    SUPPLIER_INCENTIVE_MAX_OFFERS
  );
  const parsed = values.map(value => {
    const result = supplierSchema.safeParse(value);
    if (!result.success || !unique.includes(result.data.id)) return invalid();
    return result.data;
  });
  if (new Set(parsed.map(value => value.id)).size !== parsed.length)
    return invalid();
  return parsed;
}
export function createSupplierIncentivesStore(
  deps: SupplierIncentivesDependencies = {}
) {
  const database = async () => {
    const db = await (deps.getDb ?? getDb)();
    if (!db || typeof db.execute !== "function") return unavailable();
    return db;
  };
  const now = () => {
    const date = (deps.now ?? (() => new Date()))();
    if (!(date instanceof Date) || !Number.isFinite(date.getTime()))
      return invalid();
    return new Date(date.getTime());
  };
  const read = () => supplierIncentivesSafe(async () => load(await database()));
  async function write(
    raw: unknown,
    authorize: SupplierIncentivesAuthority,
    operation: "save" | "archive" | "attachment_added" | "attachment_removed"
  ) {
    const parsed = (
      operation === "archive"
        ? supplierIncentiveArchiveInputSchema
        : operation === "attachment_added"
          ? addAttachmentSchema
          : operation === "attachment_removed"
            ? supplierOfferRemoveAttachmentInputSchema
            : supplierIncentiveSaveInputSchema
    ).safeParse(raw);
    if (!parsed.success)
      supplierIncentivesFail(
        "BAD_REQUEST",
        "Enter a valid offer and catalogue revision."
      );
    const input = parsed.data;
    if (typeof authorize !== "function")
      supplierIncentivesFail(
        "FORBIDDEN",
        "Current administrator authority is required."
      );
    return supplierIncentivesSafe(async () => {
      const db = await database();
      if (typeof db.transaction !== "function") return unavailable();
      const guard = async (writer: any, expectedId?: number) => {
        const actor = await authorize(writer);
        assertSupplierIncentivesHumanAdmin(actor, expectedId);
        return actor;
      };
      const initial = await guard(db);
      return db.transaction(
        async (tx: any) => {
          const actor = await guard(tx, initial.id);
          const loaded = await load(tx, true);
          await guard(tx, actor.id);
          if (loaded.revision !== input.expectedRevision) return conflict();
          if (loaded.history.length >= SUPPLIER_INCENTIVE_MAX_ACTIONS)
            supplierIncentivesFail(
              "PRECONDITION_FAILED",
              "The append-only incentives history is full."
            );
          const offerId = "id" in input ? input.id : input.offerId;
          const previous = offerId
            ? loaded.offers.find(offer => offer.id === offerId)
            : undefined;
          if (offerId && !previous)
            supplierIncentivesFail("NOT_FOUND", "This offer no longer exists.");
          if (previous?.status === "archived")
            supplierIncentivesFail(
              "CONFLICT",
              "This offer has already been archived."
            );
          if (
            !previous &&
            loaded.offers.length >= SUPPLIER_INCENTIVE_MAX_OFFERS
          )
            supplierIncentivesFail(
              "PRECONDITION_FAILED",
              "The incentives catalogue is full."
            );
          const at = now();
          if (at.toISOString() < (loaded.history.at(-1)?.at ?? ""))
            return invalid();
          let offer: SupplierIncentive;
          if ("offer" in input) {
            if (input.offer.status === "archived")
              supplierIncentivesFail(
                "BAD_REQUEST",
                "Use the explicit Archive action to archive an offer."
              );
            const candidate = { ...input.offer };
            // Lock both the previous and next linked supplier so stale editor bindings cannot survive a save.
            const linked = await readExistingIncentiveSuppliers(
              tx,
              [previous?.supplierId, candidate.supplierId].filter(
                (id): id is number => id != null
              ),
              true
            );
            for (const id of [previous?.supplierId, candidate.supplierId]) {
              if (
                id != null &&
                !linked.some(
                  supplier => supplier.id === id && supplier.isActive === 1
                )
              )
                supplierIncentivesFail(
                  "PRECONDITION_FAILED",
                  "The linked supplier is unavailable. Reload before saving."
                );
            }
            if (candidate.supplierId != null)
              candidate.supplierName = linked.find(
                supplier => supplier.id === candidate.supplierId
              )!.name;
            offer = supplierIncentiveSchema.parse({
              ...candidate,
              id: previous?.id ?? randomUUID(),
              createdAt: previous?.createdAt ?? at.toISOString(),
              updatedAt: at.toISOString(),
              ...(previous?.attachments !== undefined
                ? { attachments: previous.attachments }
                : {}),
              ...(previous?.importSourceKey !== undefined
                ? { importSourceKey: previous.importSourceKey }
                : {}),
            });
          } else if ("attachment" in input || "attachmentId" in input) {
            if (!previous) return invalid();
            const linked = await readExistingIncentiveSuppliers(
              tx,
              previous.supplierId == null ? [] : [previous.supplierId],
              true
            );
            if (
              previous.supplierId != null &&
              !linked.some(
                supplier =>
                  supplier.id === previous.supplierId && supplier.isActive === 1
              )
            )
              supplierIncentivesFail(
                "PRECONDITION_FAILED",
                "The linked supplier is unavailable. Reload before saving."
              );
            const attachments = previous.attachments ?? [];
            if ("attachment" in input) {
              if (attachments.length >= SUPPLIER_OFFER_MAX_ATTACHMENTS)
                supplierIncentivesFail(
                  "PRECONDITION_FAILED",
                  "An offer can have at most five attachments."
                );
              if (
                loaded.offers.some(value =>
                  value.attachments?.some(
                    file => file.id === input.attachment.id
                  )
                )
              )
                return conflict();
            } else if (
              !attachments.some(file => file.id === input.attachmentId)
            ) {
              supplierIncentivesFail(
                "NOT_FOUND",
                "This attachment is no longer available."
              );
            }
            offer = supplierIncentiveSchema.parse({
              ...previous,
              updatedAt: at.toISOString(),
              attachments:
                "attachment" in input
                  ? [...attachments, input.attachment]
                  : attachments.filter(file => file.id !== input.attachmentId),
            });
          } else {
            offer = supplierIncentiveSchema.parse({
              ...previous!,
              status: "archived",
              updatedAt: at.toISOString(),
            });
          }
          const registry: Registry = {
            revision: loaded.revision + 1,
            offers: previous
              ? loaded.offers.map(value =>
                  value.id === offer.id ? offer : value
                )
              : [...loaded.offers, offer],
            history: [
              ...loaded.history,
              {
                id: randomUUID(),
                offerId: offer.id,
                action:
                  operation === "archive"
                    ? "archived"
                    : operation !== "save"
                      ? operation
                      : previous
                        ? "updated"
                        : "created",
                actorId: actor.id,
                at: at.toISOString(),
              },
            ],
          };
          const state = { format: SUPPLIER_INCENTIVES_NAMESPACE, ...registry };
          validateRegistry(state);
          const encoded = JSON.stringify(state);
          if (Buffer.byteLength(encoded) > SUPPLIER_INCENTIVE_MAX_BYTES)
            supplierIncentivesFail(
              "PRECONDITION_FAILED",
              "The incentives catalogue storage capacity is full."
            );
          await guard(tx, actor.id);
          const result =
            loaded.revision === 0
              ? await tx.execute(sql`INSERT IGNORE INTO management_hq_datasets (datasetId, mode, ownerUserId, stateVersion, state, updatedAt)
            VALUES (${SUPPLIER_INCENTIVES_NAMESPACE}, 'live', 0, ${registry.revision}, ${encoded}, ${at})`)
              : await tx.execute(sql`UPDATE management_hq_datasets SET stateVersion = ${registry.revision}, state = ${encoded}, updatedAt = ${at}
            WHERE datasetId = ${SUPPLIER_INCENTIVES_NAMESPACE} AND mode = 'live' AND ownerUserId = 0 AND stateVersion = ${loaded.revision}`);
          if (affected(result) !== 1) return conflict();
          // Real authentication refresh may update lastSignedIn. Do it BEFORE taking the final user lock,
          // avoiding a self-deadlock with the existing SDK's separate connection. No refresh follows this lock.
          await guard(tx, actor.id);
          const saved = await load(tx, true);
          if (JSON.stringify(saved) !== JSON.stringify(registry))
            return conflict();
          await guard(tx, actor.id);
          const people = rows(
            await tx.execute(
              sql`SELECT id, role, isActive, portalStatus, email, mustChangePassword FROM users WHERE id = ${actor.id} LIMIT 2 FOR UPDATE`
            ),
            1
          );
          const fresh = people[0];
          assertSupplierIncentivesHumanAdmin(
            fresh &&
              ({
                ...fresh,
                isActive: fresh.isActive === true || fresh.isActive === 1,
                mustChangePassword:
                  fresh.mustChangePassword !== false &&
                  fresh.mustChangePassword !== 0,
              } as SupplierIncentivesActor),
            actor.id
          );
          if (fresh.role !== actor.role)
            supplierIncentivesFail(
              "FORBIDDEN",
              "Administrator authority changed."
            );
          return { revision: saved.revision, offer };
        },
        { isolationLevel: "read committed" }
      );
    });
  }
  return {
    read,
    importAgentRates: async (
      raw: unknown,
      authorize: SupplierIncentivesAuthority
    ): Promise<AgentRatesImportResult> => {
      const parsed = importAgentRatesInputSchema.safeParse(raw);
      if (!parsed.success)
        supplierIncentivesFail(
          "BAD_REQUEST",
          "Select valid agent rates or incentives and individually review each publication."
        );
      if (typeof authorize !== "function")
        supplierIncentivesFail(
          "FORBIDDEN",
          "Current administrator authority is required."
        );
      const input = parsed.data;
      return supplierIncentivesSafe(async () => {
        const db = await database();
        if (typeof db.transaction !== "function") return unavailable();
        const guard = async (writer: any, expectedId?: number) => {
          const actor = await authorize(writer);
          assertSupplierIncentivesHumanAdmin(actor, expectedId);
          return actor;
        };
        const initial = await guard(db);
        return db.transaction(
          async (tx: any) => {
            const actor = await guard(tx, initial.id);
            const loaded = await load(tx, true);
            await guard(tx, actor.id);
            if (loaded.revision !== input.expectedRevision) return conflict();
            if (
              loaded.offers.length + input.entries.length >
                SUPPLIER_INCENTIVE_MAX_OFFERS ||
              loaded.history.length + input.entries.length >
                SUPPLIER_INCENTIVE_MAX_ACTIONS
            )
              supplierIncentivesFail(
                "PRECONDITION_FAILED",
                "The incentives catalogue or append-only history is full."
              );
            const linked = await readExistingIncentiveSuppliers(
              tx,
              input.entries.flatMap(entry =>
                entry.offer.supplierId == null ? [] : [entry.offer.supplierId]
              ),
              true
            );
            const at = now();
            if (at.toISOString() < (loaded.history.at(-1)?.at ?? ""))
              return invalid();
            const sourceKeys = new Set(
              loaded.offers.flatMap(offer =>
                offer.importSourceKey ? [offer.importSourceKey] : []
              )
            );
            const programmes = new Set(
              loaded.offers
                .filter(offer =>
                  ["agent_rate", "incentive"].includes(offer.offerType)
                )
                .map(agentRateProgrammeIdentity)
            );
            const offers = input.entries.map(entry => {
              const candidate = { ...entry.offer };
              if (candidate.supplierId != null) {
                const supplier = linked.find(
                  value =>
                    value.id === candidate.supplierId && value.isActive === 1
                );
                if (!supplier)
                  supplierIncentivesFail(
                    "PRECONDITION_FAILED",
                    "A linked supplier is unavailable. Reload before importing."
                  );
                candidate.supplierName = supplier.name;
              }
              const programme = agentRateProgrammeIdentity(candidate);
              if (sourceKeys.has(entry.sourceKey) || programmes.has(programme))
                supplierIncentivesFail(
                  "CONFLICT",
                  "A selected source row or exact programme is already in the catalogue. Review the saved catalogue before importing again."
                );
              sourceKeys.add(entry.sourceKey);
              programmes.add(programme);
              return supplierIncentiveSchema.parse({
                ...candidate,
                id: randomUUID(),
                createdAt: at.toISOString(),
                updatedAt: at.toISOString(),
                importSourceKey: entry.sourceKey,
              });
            });
            const registry: Registry = {
              revision: loaded.revision + offers.length,
              offers: [...loaded.offers, ...offers],
              history: [
                ...loaded.history,
                ...offers.map(offer => ({
                  id: randomUUID(),
                  offerId: offer.id,
                  action: "created" as const,
                  actorId: actor.id,
                  at: at.toISOString(),
                })),
              ],
            };
            const state = {
              format: SUPPLIER_INCENTIVES_NAMESPACE,
              ...registry,
            };
            validateRegistry(state);
            const encoded = JSON.stringify(state);
            if (Buffer.byteLength(encoded) > SUPPLIER_INCENTIVE_MAX_BYTES)
              supplierIncentivesFail(
                "PRECONDITION_FAILED",
                "The incentives catalogue storage capacity is full."
              );
            await guard(tx, actor.id);
            const result =
              loaded.revision === 0
                ? await tx.execute(sql`INSERT IGNORE INTO management_hq_datasets (datasetId, mode, ownerUserId, stateVersion, state, updatedAt)
              VALUES (${SUPPLIER_INCENTIVES_NAMESPACE}, 'live', 0, ${registry.revision}, ${encoded}, ${at})`)
                : await tx.execute(sql`UPDATE management_hq_datasets SET stateVersion = ${registry.revision}, state = ${encoded}, updatedAt = ${at}
              WHERE datasetId = ${SUPPLIER_INCENTIVES_NAMESPACE} AND mode = 'live' AND ownerUserId = 0 AND stateVersion = ${loaded.revision}`);
            if (affected(result) !== 1) return conflict();
            await guard(tx, actor.id);
            const saved = await load(tx, true);
            if (JSON.stringify(saved) !== JSON.stringify(registry))
              return conflict();
            // Refresh authentication before the final user lock; never refresh using a separate connection after it.
            await guard(tx, actor.id);
            const people = rows(
              await tx.execute(
                sql`SELECT id, role, isActive, portalStatus, email, mustChangePassword FROM users WHERE id = ${actor.id} LIMIT 2 FOR UPDATE`
              ),
              1
            );
            const fresh = people[0];
            assertSupplierIncentivesHumanAdmin(
              fresh &&
                ({
                  ...fresh,
                  isActive: fresh.isActive === true || fresh.isActive === 1,
                  mustChangePassword:
                    fresh.mustChangePassword !== false &&
                    fresh.mustChangePassword !== 0,
                } as SupplierIncentivesActor),
              actor.id
            );
            if (fresh.role !== actor.role)
              supplierIncentivesFail(
                "FORBIDDEN",
                "Administrator authority changed."
              );
            return { revision: saved.revision, offers };
          },
          { isolationLevel: "read committed" }
        );
      });
    },
    overview: async (
      supplierId?: number
    ): Promise<SupplierIncentiveOverview> => {
      const state = await read();
      return {
        revision: state.revision,
        offers: state.offers.filter(
          offer => supplierId === undefined || offer.supplierId === supplierId
        ),
        history: state.history.slice(-100),
      };
    },
    save: (
      input: unknown,
      authorize: SupplierIncentivesAuthority
    ): Promise<{ revision: number; offer: SupplierIncentive }> =>
      write(input, authorize, "save"),
    uploadAttachment: (
      raw: unknown,
      authorize: SupplierIncentivesAuthority
    ): Promise<{ revision: number; offer: SupplierIncentive }> =>
      supplierIncentivesSafe(async () => {
        const parsed = supplierOfferUploadAttachmentInputSchema.safeParse(raw);
        if (!parsed.success)
          supplierIncentivesFail(
            "BAD_REQUEST",
            "Enter a valid file, saved offer and catalogue revision."
          );
        if (typeof authorize !== "function")
          supplierIncentivesFail(
            "FORBIDDEN",
            "Current administrator authority is required."
          );
        const input = parsed.data;
        const db = await database();
        const initial = await authorize(db);
        assertSupplierIncentivesHumanAdmin(initial);
        const guard: SupplierIncentivesAuthority = async writer => {
          const actor = await authorize(writer);
          assertSupplierIncentivesHumanAdmin(actor, initial.id);
          return actor;
        };
        const state = await load(db);
        if (state.revision !== input.expectedRevision) return conflict();
        const previous = state.offers.find(offer => offer.id === input.offerId);
        if (!previous)
          supplierIncentivesFail("NOT_FOUND", "This offer no longer exists.");
        if (previous.status === "archived")
          supplierIncentivesFail(
            "CONFLICT",
            "This offer has already been archived."
          );
        if (
          (previous.attachments?.length ?? 0) >= SUPPLIER_OFFER_MAX_ATTACHMENTS
        )
          supplierIncentivesFail(
            "PRECONDITION_FAILED",
            "An offer can have at most five attachments."
          );
        if (state.history.length >= SUPPLIER_INCENTIVE_MAX_ACTIONS)
          supplierIncentivesFail(
            "PRECONDITION_FAILED",
            "The append-only incentives history is full."
          );
        const linked = await readExistingIncentiveSuppliers(
          db,
          previous.supplierId == null ? [] : [previous.supplierId]
        );
        if (
          previous.supplierId != null &&
          !linked.some(
            supplier =>
              supplier.id === previous.supplierId && supplier.isActive === 1
          )
        )
          supplierIncentivesFail(
            "PRECONDITION_FAILED",
            "The linked supplier is unavailable. Reload before saving."
          );
        const file = await validateSupplierOfferFile(input.file);
        const at = now().toISOString();
        if (at < (state.history.at(-1)?.at ?? "")) return invalid();
        const attachment = supplierOfferAttachmentSchema.parse({
          id: randomUUID(),
          fileName: file.fileName,
          mimeType: file.mimeType,
          fileSize: file.bytes.length,
          uploadedAt: at,
        });
        const projected = {
          format: SUPPLIER_INCENTIVES_NAMESPACE,
          revision: state.revision + 1,
          offers: state.offers.map(offer =>
            offer.id === previous.id
              ? {
                  ...offer,
                  updatedAt: at,
                  attachments: [...(offer.attachments ?? []), attachment],
                }
              : offer
          ),
          history: [
            ...state.history,
            {
              id: randomUUID(),
              offerId: previous.id,
              action: "attachment_added",
              actorId: initial.id,
              at,
            },
          ],
        };
        validateRegistry(projected);
        if (
          Buffer.byteLength(JSON.stringify(projected)) >
          SUPPLIER_INCENTIVE_MAX_BYTES
        )
          supplierIncentivesFail(
            "PRECONDITION_FAILED",
            "The incentives catalogue storage capacity is full."
          );
        await guard(db);
        // Server-owned UUID key is never reused. Failed post-upload CAS leaves only inaccessible ciphertext.
        await storagePutEncrypted(
          supplierOfferAttachmentKey(previous.id, attachment.id),
          file.bytes
        );
        await guard(db);
        return write(
          {
            offerId: previous.id,
            expectedRevision: input.expectedRevision,
            attachment,
          },
          guard,
          "attachment_added"
        );
      }),
    removeAttachment: (
      input: unknown,
      authorize: SupplierIncentivesAuthority
    ): Promise<{ revision: number; offer: SupplierIncentive }> =>
      write(input, authorize, "attachment_removed"),
    archive: async (
      input: unknown,
      authorize: SupplierIncentivesAuthority
    ): Promise<{ revision: number }> => ({
      revision: (await write(input, authorize, "archive")).revision,
    }),
  };
}
