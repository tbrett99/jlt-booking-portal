import { createHash } from "node:crypto";
import { z } from "zod";
import type { Pool } from "mysql2/promise";
import type { HqReport } from "../shared/management-hq-report";
import type { HqBusinessOverviewInput } from "../shared/management-hq-business-overview";
import { canonicalHqJson } from "./management-hq-engine";
import { HQ_LIVE_SYNC_DATASET_ID } from "./management-hq-live-store";
import {
  validateHqV2Manifest,
  type HqV2Manifest,
} from "./management-hq-storage-v2";
import { hqReadDeadline } from "./management-hq-read-deadline";

export const HQ_OVERVIEW_MAX_BYTES = 2 * 1024 * 1024;
export const HQ_OVERVIEW_CALCULATION_VERSION =
  "hq-engine-registered-pending-v1/annual-periods-v2";
export const HQ_OVERVIEW_CACHE_IDS = Object.freeze(
  Array.from({ length: 101 }, (_, i) => `live:company:overview:v1:${2000 + i}`)
);
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const version = count.min(1).max(2_147_483_646);
const iso = z
  .string()
  .max(32)
  .refine(
    s => Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s
  );
const money = z
  .string()
  .max(64)
  .regex(/^-?(?:0|[1-9][0-9]*)\.[0-9]{2}$/)
  .nullable();
const fraction = z
  .string()
  .max(64)
  .regex(/^-?(?:0|[1-9][0-9]*)\.[0-9]{6}$/)
  .nullable();
const coverage = z
  .object({
    knownSum: money,
    coveredCount: count,
    eligibleCount: count,
    missingCount: count,
    notApplicableCount: count.optional(),
    estimatedCount: count,
    actualRecordedCount: count,
  })
  .strict()
  .refine(
    v =>
      v.coveredCount <= v.eligibleCount &&
      v.missingCount <= v.eligibleCount &&
      v.coveredCount + v.missingCount <= v.eligibleCount &&
      (v.notApplicableCount ?? 0) <= v.eligibleCount &&
      v.estimatedCount + v.actualRecordedCount <= v.coveredCount &&
      (v.coveredCount === 0 ? v.knownSum === null : v.knownSum !== null)
  );
const totalsSchema = z
  .object({
    bookingCount: count,
    passengerCount: count,
    unknownPassengerCount: count,
    grossSales: coverage,
    supplierNetCost: coverage,
    knownSupplierNetSubtotal: coverage,
    grossProfit: coverage,
    weightedMargin: z
      .object({
        fraction,
        coveredCount: count,
        coveredGross: money,
        coveredProfit: money,
      })
      .strict()
      .refine(v =>
        v.coveredCount === 0
          ? v.fraction === null &&
            v.coveredGross === null &&
            v.coveredProfit === null
          : v.coveredGross !== null && v.coveredProfit !== null
      ),
    applicableVat: coverage,
    ptsFees: coverage,
    actualCardFees: coverage,
    estimatedCardFees: coverage,
    baselineAgentCommission: coverage,
    baselineJltRetainedCommission: coverage,
    completeAgentCommission: coverage,
    completeJltRetainedCommission: coverage,
    settledJltIncome: coverage,
  })
  .strict()
  .refine(v => v.unknownPassengerCount <= v.bookingCount);
const periodSchema = z
  .object({
    year: z.number().int().min(2000).max(2100),
    month: z.number().int().min(1).max(12).nullable(),
  })
  .strict();
const windowSchema = z
  .object({ from: iso, to: iso })
  .strict()
  .refine(v => v.from <= v.to);
export const hqOverviewReportSchema = z
  .object({
    status: z.literal("available"),
    unavailableReason: z.null(),
    liveReady: z.literal(false),
    scopeId: z.literal("company_all_real_and_unattributed"),
    watermark: z.literal(""),
    snapshotId: z
      .string()
      .regex(/^[1-9][0-9]*$/)
      .max(20),
    filters: periodSchema,
    currency: z.literal("GBP"),
    totals: totalsSchema,
    cohorts: z
      .object({
        pendingCount: count,
        cancelledCount: count,
        exceptionCount: count,
        undatedCount: count,
        unmatchedBusinessCount: count,
        unattributedCount: count,
        excludedDemoCount: count,
        tombstoneCount: count,
        unsupportedCurrencyCount: count,
      })
      .strict(),
    monthly: z
      .array(
        z
          .object({
            month: z.number().int().min(1).max(12),
            totals: totalsSchema,
            pendingCount: count,
            cancelledCount: count,
            exceptionCount: count,
          })
          .strict()
      )
      .length(12),
    agents: z.array(z.never()).length(0),
    bookings: z.array(z.never()).length(0),
    undatedExceptions: z.array(z.never()).length(0),
    exportComplete: z.boolean(),
    detailMode: z.literal("summary"),
    limitations: z.array(z.string().max(2048)).max(32),
    sourceMode: z.literal("live"),
    stateVersion: version,
    sourceContract: z.literal("implemented_1.0.0"),
    generationId: count.min(1),
    sourceObservationWindow: windowSchema,
    publishedAt: iso,
    sourceAgeSeconds: count,
    freshnessTargetSeconds: count.min(1),
    stale: z.boolean(),
  })
  .strict()
  .refine(
    r =>
      r.snapshotId === String(r.generationId) &&
      r.monthly.every((m, i) => m.month === i + 1) &&
      ["bookingCount", "passengerCount", "unknownPassengerCount"].every(
        k =>
          r.monthly.reduce(
            (sum, m) => sum + m.totals[k as "bookingCount"],
            0
          ) === r.totals[k as "bookingCount"]
      ) &&
      r.monthly.reduce((sum, m) => sum + m.pendingCount, 0) ===
        r.cohorts.pendingCount &&
      r.monthly.reduce((sum, m) => sum + m.cancelledCount, 0) ===
        r.cohorts.cancelledCount &&
      r.monthly.reduce((sum, m) => sum + m.exceptionCount, 0) ===
        r.cohorts.exceptionCount &&
      (r.filters.month === null ||
        r.monthly.every(
          m =>
            m.month === r.filters.month ||
            (m.totals.bookingCount === 0 &&
              m.pendingCount === 0 &&
              m.cancelledCount === 0 &&
              m.exceptionCount === 0)
        ))
  );
const metadataSchema = z
  .object({
    generationId: count.min(1),
    sourceObservationWindow: windowSchema,
    publishedAt: iso,
    sourceAgeSeconds: count,
    freshnessTargetSeconds: count.min(1),
    stale: z.boolean(),
  })
  .strict();
export type HqOverviewValidatedMetadata = z.infer<typeof metadataSchema>;
const anchorSchema = z
  .object({
    publishedVersion: version,
    sourceFingerprint: hashSchema,
    publishedSkeletonHash: hashSchema,
    publishedGroupsHash: hashSchema,
  })
  .strict();
export type HqOverviewPublicationAnchor = z.infer<typeof anchorSchema>;
const documentBodySchema = z
  .object({
    format: z.literal("hq-business-overview-v2"),
    calculationVersion: z.literal(HQ_OVERVIEW_CALCULATION_VERSION),
    bindingHash: hashSchema,
    anchor: anchorSchema,
    metadata: metadataSchema,
    summaryBuiltAt: iso,
    report: hqOverviewReportSchema,
    provisionalCurrentOwnerParticipationCount: count,
    provisionalActiveBookingOwnerCount: count,
    months: z
      .array(
        z
          .object({
            report: hqOverviewReportSchema,
            provisionalCurrentOwnerParticipationCount: count,
            provisionalActiveBookingOwnerCount: count,
          })
          .strict()
      )
      .length(12),
  })
  .strict();
function documentConsistent(
  d: z.infer<typeof documentBodySchema>,
  sourceVersion: number
): boolean {
  return (
    d.report.stateVersion === sourceVersion &&
    d.report.filters.month === null &&
    d.provisionalActiveBookingOwnerCount <=
      d.provisionalCurrentOwnerParticipationCount &&
    d.provisionalActiveBookingOwnerCount <= d.report.totals.bookingCount &&
    d.months.every(
      (m, i) =>
        m.report.filters.year === d.report.filters.year &&
        m.report.filters.month === i + 1 &&
        m.report.stateVersion === sourceVersion &&
        m.report.generationId === d.metadata.generationId &&
        m.report.publishedAt === d.metadata.publishedAt &&
        canonicalHqJson(m.report.sourceObservationWindow) ===
          canonicalHqJson(d.metadata.sourceObservationWindow) &&
        m.report.sourceAgeSeconds === d.metadata.sourceAgeSeconds &&
        m.report.freshnessTargetSeconds === d.metadata.freshnessTargetSeconds &&
        m.report.stale === d.metadata.stale &&
        m.provisionalActiveBookingOwnerCount <=
          m.provisionalCurrentOwnerParticipationCount &&
        m.provisionalActiveBookingOwnerCount <= m.report.totals.bookingCount &&
        canonicalHqJson(m.report.totals) ===
          canonicalHqJson(d.report.monthly[i].totals) &&
        m.report.cohorts.undatedCount === d.report.cohorts.undatedCount &&
        m.report.cohorts.excludedDemoCount ===
          d.report.cohorts.excludedDemoCount &&
        m.report.cohorts.tombstoneCount === d.report.cohorts.tombstoneCount
    ) &&
    d.report.generationId === d.metadata.generationId &&
    d.report.publishedAt === d.metadata.publishedAt &&
    canonicalHqJson(d.report.sourceObservationWindow) ===
      canonicalHqJson(d.metadata.sourceObservationWindow) &&
    d.report.sourceAgeSeconds === d.metadata.sourceAgeSeconds &&
    d.report.freshnessTargetSeconds === d.metadata.freshnessTargetSeconds &&
    d.report.stale === d.metadata.stale &&
    d.provisionalCurrentOwnerParticipationCount <=
      d.report.totals.bookingCount +
        d.report.cohorts.pendingCount +
        d.report.cohorts.cancelledCount +
        d.report.cohorts.exceptionCount
  );
}
const documentSchema = documentBodySchema.refine(d =>
  documentConsistent(d, d.anchor.publishedVersion)
);
export type HqOverviewDocument = z.infer<typeof documentSchema>;
const envelopeSchema = z
  .object({
    format: z.literal("hq-business-overview-envelope-v2"),
    bodyHash: hashSchema,
    body: documentSchema,
  })
  .strict();
// Supported released v1 documents must pass their ENTIRE original strict shape,
// consistency checks and body hash before they may become a cold miss. Never
// reinterpret old totals as publication-stable evidence or discard corruption.
const legacyDocumentSchema = documentBodySchema
  .extend({
    format: z.literal("hq-business-overview-v1"),
    anchor: anchorSchema
      .extend({ sourceVersion: version, rootHash: hashSchema })
      .strict()
      .refine(a => a.publishedVersion <= a.sourceVersion),
  })
  .strict()
  .refine(d =>
    documentConsistent(
      { ...d, format: "hq-business-overview-v2" },
      d.anchor.sourceVersion
    )
  );
const legacyEnvelopeSchema = z
  .object({
    format: z.literal("hq-business-overview-envelope-v1"),
    bodyHash: hashSchema,
    body: legacyDocumentSchema,
  })
  .strict();
export function hqOverviewHash(value: unknown): string {
  return createHash("sha256").update(canonicalHqJson(value)).digest("hex");
}
/** Reject getters, prototypes, holes, non-finite/unsafe primitives before serialization.
 * Small derived objects are copied, never retained by reference. */
function ownedJson(value: unknown): unknown {
  let nodes = 0,
    units = 0;
  const active = new Set<object>();
  const visit = (v: unknown, depth: number): unknown => {
    if (++nodes > 100000 || depth > 24)
      throw new Error("HQ_OVERVIEW_INVALID_CACHE");
    if (v === null || typeof v === "boolean") return v;
    if (typeof v === "string") {
      units += v.length;
      if (units > HQ_OVERVIEW_MAX_BYTES)
        throw new Error("HQ_OVERVIEW_INVALID_CACHE");
      return v;
    }
    if (typeof v === "number" && Number.isSafeInteger(v)) return v;
    if (
      !v ||
      typeof v !== "object" ||
      active.has(v) ||
      Object.getOwnPropertySymbols(v).length ||
      (!Array.isArray(v) &&
        Object.getPrototypeOf(v) !== Object.prototype &&
        Object.getPrototypeOf(v) !== null)
    )
      throw new Error("HQ_OVERVIEW_INVALID_CACHE");
    active.add(v);
    const out: any = Array.isArray(v) ? [] : {};
    const names = Object.getOwnPropertyNames(v);
    if (Array.isArray(v) && Object.keys(v).length !== v.length)
      throw new Error("HQ_OVERVIEW_INVALID_CACHE");
    for (const key of names) {
      if (Array.isArray(v) && key === "length") continue;
      const d = Object.getOwnPropertyDescriptor(v, key)!;
      if (
        !d.enumerable ||
        !Object.hasOwn(d, "value") ||
        ["__proto__", "constructor", "prototype"].includes(key) ||
        (Array.isArray(v) && !/^(?:0|[1-9][0-9]*)$/.test(key))
      )
        throw new Error("HQ_OVERVIEW_INVALID_CACHE");
      out[key] = visit(d.value, depth + 1);
    }
    active.delete(v);
    return out;
  };
  return visit(value, 0);
}
export function validateHqOverviewDocument(value: unknown): HqOverviewDocument {
  const owned = ownedJson(value);
  if (Buffer.byteLength(JSON.stringify(owned)) > HQ_OVERVIEW_MAX_BYTES)
    throw new Error("HQ_OVERVIEW_INVALID_CACHE");
  return documentSchema.parse(owned);
}
export function encodeHqOverviewDocument(value: HqOverviewDocument): string {
  const body = validateHqOverviewDocument(value);
  const text = JSON.stringify({
    format: "hq-business-overview-envelope-v2",
    bodyHash: hqOverviewHash(body),
    body,
  });
  if (Buffer.byteLength(text) > HQ_OVERVIEW_MAX_BYTES)
    throw new Error("HQ_OVERVIEW_INVALID_CACHE");
  return text;
}
function decodeStoredDocument(text: string): HqOverviewDocument | null {
  if (
    typeof text !== "string" ||
    Buffer.byteLength(text) > HQ_OVERVIEW_MAX_BYTES
  )
    throw new Error("HQ_OVERVIEW_INVALID_CACHE");
  const value = ownedJson(JSON.parse(text));
  if (
    value &&
    typeof value === "object" &&
    "format" in value &&
    value.format === "hq-business-overview-envelope-v1"
  ) {
    const legacy = legacyEnvelopeSchema.parse(value);
    if (hqOverviewHash(legacy.body) !== legacy.bodyHash)
      throw new Error("HQ_OVERVIEW_INVALID_CACHE");
    return null;
  }
  const e = envelopeSchema.parse(value);
  if (hqOverviewHash(e.body) !== e.bodyHash)
    throw new Error("HQ_OVERVIEW_INVALID_CACHE");
  return validateHqOverviewDocument(e.body);
}
export function decodeHqOverviewDocument(text: string): HqOverviewDocument {
  const document = decodeStoredDocument(text);
  if (!document) throw new Error("HQ_OVERVIEW_INVALID_CACHE");
  return document;
}
export function hqOverviewCacheId(input: HqBusinessOverviewInput): string {
  periodSchema.parse({ year: input.year, month: input.month ?? null });
  return HQ_OVERVIEW_CACHE_IDS[input.year - 2000];
}
export interface HqOverviewReadObservation {
  anchor: HqOverviewPublicationAnchor | null;
  document: HqOverviewDocument | null;
  /** Mutable root observations are never persisted as publication identity. */
  syncVersion: number | null;
  manifestHash: string | null;
}
export interface HqBusinessOverviewStore {
  read(
    input: HqBusinessOverviewInput,
    sourceFingerprint: string
  ): Promise<HqOverviewReadObservation>;
  /** Authority must be checked inside the transaction immediately before COMMIT. */
  publish(
    input: HqBusinessOverviewInput,
    document: HqOverviewDocument,
    guard: () => Promise<void>
  ): Promise<boolean>;
}
export interface HqOverviewSqlConnection {
  execute(sql: string, values?: unknown[]): Promise<[any, any]>;
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
}
export interface HqOverviewSqlPool {
  execute(sql: string, values?: unknown[]): Promise<[any, any]>;
  getConnection(): Promise<HqOverviewSqlConnection>;
}
// The root is a manifest only; legacy inline roots deliberately cannot use this
// overview shortcut. No chunks, catalogue scans or general namespace scans occur.
const ROOT_SQL = `SELECT datasetId,mode,ownerUserId,stateVersion,OCTET_LENGTH(CAST(state AS CHAR)) AS bytes,CASE WHEN OCTET_LENGTH(CAST(state AS CHAR)) <= ${HQ_OVERVIEW_MAX_BYTES} THEN state ELSE NULL END AS state FROM management_hq_datasets WHERE datasetId = ? AND mode = 'live' AND ownerUserId = 0 LIMIT 1`;
const CACHE_SQL = ROOT_SQL;
function rowValid(row: any, id: string): boolean {
  return (
    row &&
    row.datasetId === id &&
    row.mode === "live" &&
    Number(row.ownerUserId) === 0 &&
    Number.isSafeInteger(Number(row.stateVersion)) &&
    Number(row.stateVersion) >= 1 &&
    Number(row.stateVersion) <= 2_147_483_646 &&
    Number.isSafeInteger(Number(row.bytes)) &&
    Number(row.bytes) > 0 &&
    Number(row.bytes) <= HQ_OVERVIEW_MAX_BYTES &&
    row.state !== null
  );
}
function rowText(row: any): string {
  return typeof row.state === "string" ? row.state : JSON.stringify(row.state);
}
function anchorFromRow(
  row: any,
  fingerprint: string
): Omit<HqOverviewReadObservation, "document"> {
  if (!rowValid(row, HQ_LIVE_SYNC_DATASET_ID))
    throw new Error("HQ_OVERVIEW_INVALID_PUBLICATION");
  const root: HqV2Manifest = JSON.parse(rowText(row));
  validateHqV2Manifest(root, Number(row.stateVersion), fingerprint);
  return {
    syncVersion: root.syncVersion,
    manifestHash: hqOverviewHash(root),
    anchor: root.sync.published
      ? anchorSchema.parse({
          publishedVersion: root.sync.published.version,
          sourceFingerprint: fingerprint,
          publishedSkeletonHash: hqOverviewHash(root.sync.published),
          publishedGroupsHash: hqOverviewHash(
            root.groups.filter(g => g.part === "published")
          ),
        })
      : null,
  };
}
export function sameHqOverviewAnchor(
  a: HqOverviewPublicationAnchor | null,
  b: HqOverviewPublicationAnchor | null
): boolean {
  return a !== null && b !== null && canonicalHqJson(a) === canonicalHqJson(b);
}
/** Read-only publication pin for derived, request-owned reports. This validates
 * the same bounded manifest as overview reuse, without reading or writing a
 * company-summary cache. The caller must supply fresh authority around awaits.
 */
export async function readHqOverviewPublicationAnchor(
  pool: HqOverviewSqlPool | Pool,
  fingerprint: string
): Promise<HqOverviewPublicationAnchor | null> {
  hashSchema.parse(fingerprint);
  const [rows] = await hqReadDeadline(() =>
    (pool as HqOverviewSqlPool).execute(ROOT_SQL, [HQ_LIVE_SYNC_DATASET_ID])
  );
  if (!Array.isArray(rows) || rows.length > 1)
    throw new Error("HQ_OVERVIEW_INVALID_PUBLICATION");
  return rows.length ? anchorFromRow(rows[0], fingerprint).anchor : null;
}
/** A durable VALIDATED DERIVED SNAPSHOT, not an assertion that current raw chunks
 * were revalidated. At build, readPublished cold-validates the complete source.
 * The manifest's content-addressed hashes identify those validated immutable
 * chunks. The body stores only the resulting engine totals, exact published
 * skeleton and ALL published group commitments (including auxiliary proofs),
 * private binding and proven metadata. On reuse, its own strict schema/body hash
 * and exact current publication comparison validate the saved derived snapshot;
 * stage, root digest and sync-version changes do not invalidate it. The entire
 * bounded manifest is still strictly validated on every observation. Raw
 * chunk corruption cannot change these saved totals. Raw/detail endpoints still
 * perform full validation. This is not authentication against an attacker able
 * to rewrite both cache body and hash; use the existing protected DB boundary.
 * No blanket TTL, last-good cross-publication fallback, timers, DDL or source IO.
 */
export function createHqBusinessOverviewStore(
  pool: HqOverviewSqlPool | Pool,
  options: { readDeadlineMs?: number } = {}
): HqBusinessOverviewStore {
  const sqlPool = pool as HqOverviewSqlPool;
  const timeout = options.readDeadlineMs ?? 10000;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 10000)
    throw new Error("HQ_OVERVIEW_INVALID_DEADLINE");
  return {
    async read(input, fingerprint) {
      hashSchema.parse(fingerprint);
      const id = hqOverviewCacheId(input);
      const [[roots], [caches]] = await hqReadDeadline(
        () =>
          Promise.all([
            sqlPool.execute(ROOT_SQL, [HQ_LIVE_SYNC_DATASET_ID]),
            sqlPool.execute(CACHE_SQL, [id]),
          ]),
        timeout
      );
      if (roots.length > 1 || caches.length > 1)
        throw new Error("HQ_OVERVIEW_INVALID_CACHE");
      const observation = roots.length
        ? anchorFromRow(roots[0], fingerprint)
        : { anchor: null, syncVersion: null, manifestHash: null };
      let document: HqOverviewDocument | null = null;
      if (caches.length) {
        if (!rowValid(caches[0], id) || Number(caches[0].stateVersion) !== 1)
          throw new Error("HQ_OVERVIEW_INVALID_CACHE");
        document = decodeStoredDocument(rowText(caches[0]));
      }
      return { ...observation, document };
    },
    async publish(input, value, guard) {
      if (typeof guard !== "function")
        throw new Error("HQ_OVERVIEW_AUTH_REQUIRED");
      // Capture BEFORE any await. Never publish caller-mutated objects.
      const document = validateHqOverviewDocument(value),
        text = encodeHqOverviewDocument(document),
        id = hqOverviewCacheId(input);
      if (
        document.report.filters.year !== input.year ||
        document.report.filters.month !== null
      )
        throw new Error("HQ_OVERVIEW_INVALID_CACHE");
      let c: HqOverviewSqlConnection | undefined;
      try {
        await guard();
        c = await sqlPool.getConnection();
        await guard();
        await c.beginTransaction();
        await guard();
        // All existing source mutations lock control first. Keep the same lock
        // order, without modifying live control/root or starting ingestion.
        await c.execute(
          "SELECT datasetId FROM management_hq_datasets WHERE datasetId = 'live:company:orbit:v1:control' AND mode = 'live' AND ownerUserId = 0 LIMIT 1 FOR UPDATE"
        );
        const [roots] = await c.execute(ROOT_SQL + " FOR UPDATE", [
          HQ_LIVE_SYNC_DATASET_ID,
        ]);
        await guard();
        const anchor =
          roots.length === 1
            ? anchorFromRow(roots[0], document.anchor.sourceFingerprint).anchor
            : null;
        if (!sameHqOverviewAnchor(document.anchor, anchor)) {
          await c.rollback();
          return false;
        }
        const [existing] = await c.execute(CACHE_SQL + " FOR UPDATE", [id]);
        await guard();
        if (
          existing.length > 1 ||
          (existing.length === 1 &&
            (!rowValid(existing[0], id) ||
              Number(existing[0].stateVersion) !== 1))
        )
          throw new Error("HQ_OVERVIEW_INVALID_CACHE");
        if (existing.length) {
          decodeStoredDocument(rowText(existing[0]));
          const [result] = await c.execute(
            "UPDATE management_hq_datasets SET state = ?,updatedAt = UTC_TIMESTAMP(3) WHERE datasetId = ? AND mode = 'live' AND ownerUserId = 0 AND stateVersion = 1",
            [text, id]
          );
          if (result.affectedRows !== 1)
            throw new Error("HQ_OVERVIEW_INVALID_CACHE");
        } else {
          const [result] = await c.execute(
            "INSERT INTO management_hq_datasets (datasetId,mode,ownerUserId,stateVersion,state,updatedAt) VALUES (?,'live',0,1,?,UTC_TIMESTAMP(3))",
            [id, text]
          );
          if (result.affectedRows !== 1)
            throw new Error("HQ_OVERVIEW_INVALID_CACHE");
        }
        await guard();
        // No read deadline/race on any write or COMMIT. An uncertain COMMIT is
        // unavailable, never promoted into process memory or claimed successful.
        await c.commit();
        await guard();
        return true;
      } catch {
        if (c) {
          try {
            await c.rollback();
          } catch {
            /* sanitized */
          }
        }
        throw new Error("HQ_OVERVIEW_STORE_UNAVAILABLE");
      } finally {
        c?.release();
      }
    },
  };
}
/** Explicit whitelisted projection: raw rows and individual attribution never
 * enter the persisted body. Uses existing engine values without fee arithmetic. */
export function stripHqOverviewReport(
  report: HqReport,
  sourceVersion: number
): HqOverviewDocument["report"] {
  return hqOverviewReportSchema.parse(
    ownedJson({
      status: report.status,
      unavailableReason: report.unavailableReason,
      liveReady: false,
      scopeId: report.scopeId,
      watermark: report.watermark,
      snapshotId: report.snapshotId,
      filters: report.filters,
      currency: report.currency,
      totals: report.totals,
      cohorts: report.cohorts,
      monthly: report.monthly,
      agents: [],
      bookings: [],
      undatedExceptions: [],
      exportComplete: report.exportComplete,
      detailMode: "summary",
      limitations: report.limitations,
      sourceMode: "live",
      stateVersion: sourceVersion,
      sourceContract: report.sourceContract,
      generationId: report.generationId,
      sourceObservationWindow: report.sourceObservationWindow,
      publishedAt: report.publishedAt,
      sourceAgeSeconds: report.sourceAgeSeconds,
      freshnessTargetSeconds: report.freshnessTargetSeconds,
      stale: report.stale,
    })
  );
}
