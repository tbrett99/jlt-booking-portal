import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { managementHqDatasets, users } from "../drizzle/schema";
import type { AgreementFeeSchedule } from "../shared/agreement-fee-schedule";
import {
  MEMBERSHIP_FEE_MAX_PUBLICATIONS,
  buildFeeRegistryOverview,
  londonCalendarDate,
  londonMidnightIso,
  membershipFeeRegistrySchema,
  publishMembershipFeesInputSchema,
  type FeeRegistryOverview,
  type MembershipFeeRegistry,
} from "../shared/membership-fee-management";
import { getDb } from "./db";
import { isReadOnlyPortalAccount } from "./read-only-identity";

export const MEMBERSHIP_FEE_REGISTRY_NAMESPACE =
  "membership-fee-registry-v1:current";
const MAX_BYTES = 512 * 1024;
const format = "membership-fee-registry-v1" as const;
const storedSchema = z
  .object({
    format: z.literal(format),
    revision: z.number().int().min(1).max(MEMBERSHIP_FEE_MAX_PUBLICATIONS),
    publications: membershipFeeRegistrySchema.shape.publications,
    integrityMac: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
type Stored = z.infer<typeof storedSchema>;
export type MembershipFeeAuthority = (writer: any) => Promise<{
  id: number;
  role: string;
  isActive: boolean;
  portalStatus: string;
  email?: unknown;
  isCron?: boolean;
  mustChangePassword?: boolean;
}>;
export interface MembershipFeeRegistryDependencies {
  getDb?: () => Promise<any | null>;
  now?: () => Date;
}
function fail(
  code:
    | "BAD_REQUEST"
    | "FORBIDDEN"
    | "CONFLICT"
    | "PRECONDITION_FAILED"
    | "INTERNAL_SERVER_ERROR",
  message: string
): never {
  throw new TRPCError({ code, message });
}
const invalid = (): never =>
  fail(
    "PRECONDITION_FAILED",
    "Membership fee registry cannot be verified safely."
  );
const unavailable = (): never =>
  fail(
    "INTERNAL_SERVER_ERROR",
    "Membership fee storage is unavailable. No fees have been changed."
  );
const conflict = (): never =>
  fail(
    "CONFLICT",
    "Membership fees changed. Reload the preview before publishing."
  );
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)])
    );
  return value;
}
function secret(): string {
  const value = process.env.JWT_SECRET;
  if (!value || !value.trim())
    fail(
      "PRECONDITION_FAILED",
      "Membership fee integrity secret is not configured."
    );
  return value;
}
function mac(body: Omit<Stored, "integrityMac">, key: string): string {
  return createHmac("sha256", key)
    .update(
      `${MEMBERSHIP_FEE_REGISTRY_NAMESPACE}\n${JSON.stringify(canonical(body))}`
    )
    .digest("hex");
}
function resultRows(result: unknown): Record<string, unknown>[] {
  if (!Array.isArray(result)) return invalid();
  const rows = Array.isArray(result[0]) ? result[0] : result;
  if (
    rows.length > 1 ||
    rows.some(row => !row || typeof row !== "object" || Array.isArray(row))
  )
    return invalid();
  return rows as Record<string, unknown>[];
}
function affected(result: unknown): number {
  const head = Array.isArray(result) ? result[0] : result;
  const value = (head as { affectedRows?: unknown } | null)?.affectedRows;
  return typeof value === "number" && Number.isSafeInteger(value) ? value : -1;
}
function detached(registry: MembershipFeeRegistry): MembershipFeeRegistry {
  const overview = buildFeeRegistryOverview(registry);
  return Object.freeze({
    revision: overview.revision,
    publications: overview.publications,
  });
}
async function load(db: any, locked = false): Promise<MembershipFeeRegistry> {
  const rows = resultRows(
    await db.execute(sql`SELECT datasetId, mode, ownerUserId, stateVersion,
    OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) AS stateBytes,
    CASE WHEN OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) <= ${MAX_BYTES} THEN state ELSE NULL END AS state
    FROM management_hq_datasets WHERE datasetId = ${MEMBERSHIP_FEE_REGISTRY_NAMESPACE} LIMIT 2 ${locked ? sql`FOR UPDATE` : sql``}`)
  );
  if (!rows.length) return detached({ revision: 0, publications: [] });
  const row = rows[0];
  if (
    row.datasetId !== MEMBERSHIP_FEE_REGISTRY_NAMESPACE ||
    row.mode !== "live" ||
    Number(row.ownerUserId) !== 0 ||
    !Number.isSafeInteger(Number(row.stateVersion)) ||
    Number(row.stateVersion) < 1 ||
    Number(row.stateVersion) > MEMBERSHIP_FEE_MAX_PUBLICATIONS ||
    !Number.isSafeInteger(Number(row.stateBytes)) ||
    Number(row.stateBytes) < 1 ||
    Number(row.stateBytes) > MAX_BYTES ||
    row.state == null
  )
    return invalid();
  let stored: Stored;
  try {
    const result = storedSchema.safeParse(
      typeof row.state === "string" ? JSON.parse(row.state) : row.state
    );
    if (
      !result.success ||
      Buffer.byteLength(JSON.stringify(result.data)) > MAX_BYTES
    )
      return invalid();
    stored = result.data;
  } catch {
    return invalid();
  }
  const { integrityMac, ...body } = stored;
  if (stored.revision !== Number(row.stateVersion)) return invalid();
  const registry = membershipFeeRegistrySchema.safeParse({
    revision: stored.revision,
    publications: stored.publications,
  });
  if (!registry.success) return invalid();
  if (
    !timingSafeEqual(
      Buffer.from(integrityMac, "hex"),
      Buffer.from(mac(body, secret()), "hex")
    )
  )
    return invalid();
  return detached(registry.data);
}
function activeHuman(actor: Awaited<ReturnType<MembershipFeeAuthority>>): void {
  if (
    !actor ||
    !Number.isSafeInteger(actor.id) ||
    actor.id < 1 ||
    !["admin", "super_admin"].includes(actor.role) ||
    actor.isActive !== true ||
    actor.portalStatus !== "active" ||
    actor.mustChangePassword === true ||
    actor.isCron === true ||
    isReadOnlyPortalAccount(actor)
  )
    fail(
      "FORBIDDEN",
      "An active human administrator is required to publish membership fees."
    );
}
/** Only the external DB/authority/clock boundaries are replaceable. Public reads never import signing modules. */
export function createMembershipFeeRegistry(
  deps: MembershipFeeRegistryDependencies = {}
) {
  const now = () => {
    const at = (deps.now ?? (() => new Date()))();
    if (!(at instanceof Date) || !Number.isFinite(at.getTime()))
      return invalid();
    return new Date(at.getTime());
  };
  const database = async (writer?: any) => {
    const db = writer ?? (await (deps.getDb ?? getDb)());
    if (!db || typeof db.execute !== "function") return unavailable();
    return db;
  };
  const safe = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      return unavailable();
    }
  };
  async function readMembershipFeeRegistry(
    writer?: any
  ): Promise<MembershipFeeRegistry> {
    return safe(async () => load(await database(writer)));
  }
  async function readMembershipFeeSchedule(
    at: Date = new Date(),
    writer?: any
  ): Promise<AgreementFeeSchedule> {
    if (!(at instanceof Date) || !Number.isFinite(at.getTime()))
      fail("BAD_REQUEST", "A valid fee schedule date is required.");
    const captured = new Date(at.getTime());
    return buildFeeRegistryOverview(
      await readMembershipFeeRegistry(writer),
      captured
    ).current;
  }
  async function getMembershipFeeOverview(
    writer?: any
  ): Promise<FeeRegistryOverview> {
    const captured = now();
    return buildFeeRegistryOverview(
      await readMembershipFeeRegistry(writer),
      captured
    );
  }
  async function publishMembershipFees(
    raw: unknown,
    authorize: MembershipFeeAuthority
  ): Promise<FeeRegistryOverview> {
    const parsed = publishMembershipFeesInputSchema.safeParse(raw);
    if (!parsed.success)
      fail(
        "BAD_REQUEST",
        "Preview valid fees, a future effective date and a reason, then explicitly confirm publication."
      );
    // zod detaches all caller-owned input before any await.
    const input = parsed.data;
    if (typeof authorize !== "function")
      fail("FORBIDDEN", "Current administrator authority is required.");
    return safe(async () => {
      const key = secret();
      const db = await database();
      if (typeof db.transaction !== "function") return unavailable();
      const guard = async (writer: any, expectedId?: number) => {
        const actor = await authorize(writer);
        activeHuman(actor);
        if (expectedId !== undefined && actor.id !== expectedId)
          fail("FORBIDDEN", "Administrator authority changed.");
        if (secret() !== key) return conflict();
        return actor;
      };
      const initial = await guard(db);
      return db.transaction(
        async (tx: any) => {
          const actor = await guard(tx, initial.id);
          // Lock current human identity as well as the fee registry; revocation cannot race a commit.
          const [fresh] = await tx
            .select({
              id: users.id,
              role: users.role,
              isActive: users.isActive,
              portalStatus: users.portalStatus,
              email: users.email,
              mustChangePassword: users.mustChangePassword,
            })
            .from(users)
            .where(eq(users.id, actor.id))
            .limit(1)
            .for("update");
          activeHuman(fresh);
          if (fresh.id !== actor.id || fresh.role !== actor.role)
            fail("FORBIDDEN", "Administrator authority changed.");
          const loaded = await load(tx, true);
          await guard(tx, actor.id);
          if (loaded.revision !== input.expectedRevision) return conflict();
          if (loaded.publications.length >= MEMBERSHIP_FEE_MAX_PUBLICATIONS)
            fail(
              "PRECONDITION_FAILED",
              "Membership fee history is full. No publications can be removed or overwritten."
            );
          const publishedAt = now();
          if (input.effectiveDate <= londonCalendarDate(publishedAt))
            fail(
              "BAD_REQUEST",
              "Fees must start on a future London calendar day (tomorrow at the earliest)."
            );
          const effectiveFrom = londonMidnightIso(input.effectiveDate);
          const last = loaded.publications.at(-1);
          if (last && effectiveFrom <= last.effectiveFrom)
            fail(
              "BAD_REQUEST",
              "The effective date must be later than the last published fee schedule."
            );
          const schedule = {
            version: `membership-fees-${input.effectiveDate}-${randomUUID()}`,
            currency: "GBP" as const,
            vatIncluded: true as const,
            prices: input.prices,
          };
          const registry = membershipFeeRegistrySchema.parse({
            revision: loaded.revision + 1,
            publications: [
              ...loaded.publications,
              {
                schedule,
                effectiveFrom,
                publishedAt: publishedAt.toISOString(),
                publishedById: actor.id,
                reason: input.reason,
              },
            ],
          });
          const body = { format, ...registry };
          const state: Stored = { ...body, integrityMac: mac(body, key) };
          if (Buffer.byteLength(JSON.stringify(state)) > MAX_BYTES)
            return invalid();
          await guard(tx, actor.id);
          // INSERT IGNORE is the CAS for an absent row: no seed write and no overwrite on concurrent first publication.
          const result =
            loaded.revision === 0
              ? await tx.execute(
                  sql`INSERT IGNORE INTO management_hq_datasets (datasetId, mode, ownerUserId, stateVersion, state, updatedAt) VALUES (${MEMBERSHIP_FEE_REGISTRY_NAMESPACE}, 'live', 0, ${registry.revision}, ${JSON.stringify(state)}, ${publishedAt})`
                )
              : await tx
                  .update(managementHqDatasets)
                  .set({
                    stateVersion: registry.revision,
                    state,
                    updatedAt: publishedAt,
                  })
                  .where(
                    and(
                      eq(
                        managementHqDatasets.datasetId,
                        MEMBERSHIP_FEE_REGISTRY_NAMESPACE
                      ),
                      eq(managementHqDatasets.mode, "live"),
                      eq(managementHqDatasets.ownerUserId, 0),
                      eq(managementHqDatasets.stateVersion, loaded.revision)
                    )
                  );
          if (affected(result) !== 1) return conflict();
          // A changed authority or secret after the write rolls back the entire publication.
          await guard(tx, actor.id);
          const saved = await load(tx, true);
          if (saved.revision !== registry.revision) return conflict();
          await guard(tx, actor.id);
          return buildFeeRegistryOverview(saved, publishedAt);
        },
        { isolationLevel: "serializable" }
      );
    });
  }
  return {
    readMembershipFeeRegistry,
    readMembershipFeeSchedule,
    getMembershipFeeOverview,
    publishMembershipFees,
  };
}
export const membershipFeeRegistry = createMembershipFeeRegistry();
export const readMembershipFeeRegistry =
  membershipFeeRegistry.readMembershipFeeRegistry;
export const readMembershipFeeSchedule =
  membershipFeeRegistry.readMembershipFeeSchedule;
export const getMembershipFeeOverview =
  membershipFeeRegistry.getMembershipFeeOverview;
export const publishMembershipFees =
  membershipFeeRegistry.publishMembershipFees;
