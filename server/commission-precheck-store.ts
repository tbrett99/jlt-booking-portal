import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type {
  Pool,
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";
import { z } from "zod";
import {
  PrecheckError,
  precheckBatchSchema,
  precheckReadSchema,
  precheckStatusSchema,
  precheckWriteSchema,
  precheckDisplay,
  validatePrecheckTime,
  type PrecheckRecord,
  type PrecheckView,
  type PrecheckWrite,
} from "../shared/commission-precheck";

export const COMMISSION_PRECHECK_NAMESPACE = "commission-precheck-v1";
export const COMMISSION_PRECHECK_MAX_RECORD_BYTES = 16 * 1024;
export const COMMISSION_PRECHECK_MAX_SOURCE_ROWS = 256;
const MAX_REVISION = 2_000_000_000;
const MAX_SOURCE_BYTES = 128 * 1024;
const root = (id: number) => `${COMMISSION_PRECHECK_NAMESPACE}:booking:${id}`;
const auditId = (id: number, revision: number) =>
  `${root(id)}:audit:${String(revision).padStart(10, "0")}`;
const KEY_ID = `${COMMISSION_PRECHECK_NAMESPACE}:key`;
const fail = (code: ConstructorParameters<typeof PrecheckError>[0]): never => {
  throw new PrecheckError(code);
};
const hash = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const positive = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const revisionSchema = z.number().int().min(1).max(MAX_REVISION);
const plain = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(s => !/[\u0000-\u001f\u007f]/.test(s));
const canonicalTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine(
    s => Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s
  );
const actorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("staff"), id: positive, name: plain }).strict(),
  z.object({ kind: z.literal("bot"), id: z.literal(0), name: plain }).strict(),
]);
export interface CommissionPrecheckActor {
  kind: "staff" | "bot";
  id: number;
  name: string;
}
export interface CommissionPrecheckStoreOptions {
  guard?: () => Promise<void>;
}
export interface CommissionPrecheckStore {
  read(bookingIds: number[]): Promise<{ asOf: string; rows: PrecheckView[] }>;
  save(
    results: PrecheckWrite[],
    actor: CommissionPrecheckActor
  ): Promise<PrecheckView[]>;
  rotateKey(
    actorId: number
  ): Promise<{ apiKey: string; createdAt: string; prefix: string }>;
  keyInfo(): Promise<{
    configured: boolean;
    createdAt: string | null;
    prefix: string | null;
  }>;
  verifyKey(
    raw: string
  ): Promise<{ fingerprint: string; revision: number } | null>;
}
const recordSchema = z
  .object({
    bookingId: positive,
    revision: revisionSchema,
    status: precheckStatusSchema,
    note: precheckWriteSchema.shape.precheck_note,
    ptsSummary: precheckWriteSchema.shape.precheck_note.nullable(),
    checkedAt: canonicalTime,
    ptsObservedAt: canonicalTime.nullable(),
    receivedAt: canonicalTime,
    checkedBy: plain,
    actorKind: z.enum(["staff", "bot"]),
    sourceFingerprint: digestSchema,
  })
  .strict();
const snapshotSchema = z
  .object({
    format: z.literal(COMMISSION_PRECHECK_NAMESPACE),
    kind: z.enum(["current", "audit"]),
    expectedRevision: z
      .number()
      .int()
      .min(0)
      .max(MAX_REVISION - 1),
    actorId: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    record: recordSchema,
  })
  .strict()
  .refine(v =>
    v.record.actorKind === "bot" ? v.actorId === 0 : v.actorId > 0
  );
type Snapshot = z.infer<typeof snapshotSchema>;
const keySchema = z
  .object({
    format: z.literal(COMMISSION_PRECHECK_NAMESPACE),
    kind: z.literal("key"),
    revision: revisionSchema,
    fingerprint: digestSchema,
    prefix: z.string().regex(/^cp_[A-Za-z0-9_-]{8}$/),
    createdAt: canonicalTime,
    actorId: positive,
  })
  .strict();
type Key = z.infer<typeof keySchema>;
const COLUMNS = `datasetId,mode,ownerUserId,stateVersion,CAST(UNIX_TIMESTAMP(updatedAt)*1000 AS UNSIGNED) AS updatedAtMs,OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) AS stateBytes,CASE WHEN OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) <= ${COMMISSION_PRECHECK_MAX_RECORD_BYTES} THEN state ELSE NULL END AS state`;
const READ_SQL = `SELECT ${COLUMNS} FROM management_hq_datasets WHERE datasetId = ?`;
const HISTORY_SQL = `SELECT ${COLUMNS} FROM management_hq_datasets WHERE datasetId >= ? AND datasetId < ? ORDER BY datasetId DESC LIMIT 1`;
const INSERT_SQL =
  "INSERT INTO management_hq_datasets (datasetId,mode,ownerUserId,stateVersion,state,updatedAt) VALUES (?,?,?,?,?,FROM_UNIXTIME(?))";
const UPDATE_SQL =
  "UPDATE management_hq_datasets SET stateVersion = ?,state = ?,updatedAt = FROM_UNIXTIME(?) WHERE datasetId = ? AND mode = ? AND ownerUserId = ? AND stateVersion = ?";
const NOW_SQL =
  "SELECT CONCAT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.'),LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%f'),3),'Z') AS nowUtc";
const ms = (column: string, alias = column) =>
  `CAST(UNIX_TIMESTAMP(${column})*1000 AS UNSIGNED) AS ${alias}`;
// Same eligibility as getCommissionDueBookings / isBookingReadyForCommissionReview:
// eligible hand-off stages, final-payment UTC day due, seven complete departure days
// for preauthorised files, and no claim of ANY status. No commercial data is returned.
const BOOKING_SQL = `SELECT b.id,b.agentId,b.currentStage,b.ptsRef,b.crmRef,b.topdogRef,b.expectedCommission,b.grossCost,b.orbitMarginPct,b.commissionVat,b.isPersonalBooking,b.commissionPreAuthorised,b.reducedMarginApproved,b.reducedMarginApprovedById,b.fnfVoucherUsed,b.reimbursementsRequired,b.reimbursementDocLateUpload,b.suppliersAndDocsAddedToPts,${ms("b.departureDate", "departureMs")},${ms("b.finalSupplierPaymentDate", "finalPaymentMs")},${ms("b.reducedMarginApprovedAt", "reducedMarginMs")},${ms("b.reimbursementDocUploadedAt", "reimbursementMs")},SHA2(COALESCE(b.reducedMarginEvidenceUrl,''),256) AS reducedEvidenceHash,SHA2(COALESCE(b.reimbursementDocUrl,''),256) AS reimbursementEvidenceHash FROM bookings b WHERE b.id = ? AND b.currentStage IN ('Added to PTS','Commission Ready for Review') AND UNIX_TIMESTAMP(b.finalSupplierPaymentDate) < ? AND (b.commissionPreAuthorised = 0 OR UNIX_TIMESTAMP(b.departureDate) < ?) AND NOT EXISTS (SELECT 1 FROM commission_claims c WHERE c.bookingId = b.id)`;
const ORBIT_SQL = `SELECT id,bookingId,crmRef,currency,grossBookingValue,totalNetCost,netCostSubtotal,netCostStatus,missingNetCostProducts,grossMargin,marginPct,expectedCommission,financialRevision,${ms("financialSnapshotAt", "snapshotMs")} FROM orbit_financial_snapshots WHERE bookingId = ? ORDER BY id LIMIT 2`;
const CLAIM_SQL =
  "SELECT id,bookingId FROM commission_claims WHERE bookingId = ? ORDER BY id LIMIT 2";
const LIMIT = ` LIMIT ${COMMISSION_PRECHECK_MAX_SOURCE_ROWS + 1}`;
const REMITTANCE_SQL = `SELECT id,batchId,bookingId,agentId,ptsRef,currency,totalIn,totalOut,sfi,safi,ptrc,pts,vatFromPts,remittance,vatFromPortal,remit80,jlt20,isMatched,processingClaimId FROM remittance_lines WHERE bookingId = ? OR (? IS NOT NULL AND ptsRef = ?) ORDER BY id${LIMIT}`;
const REMITTANCE_ITEM_SQL = `SELECT id,remittanceId,agentId,bookingRef,amount,SHA2(COALESCE(description,''),256) AS descriptionHash FROM commission_remittance_items WHERE bookingRef IN (?,?,?) ORDER BY id${LIMIT}`;
// Retained private commission notes are hashed IN SQL; note contents never enter the
// store, response, or log. Including all private commission notes avoids pretending
// that unstructured PTS confirmation wording has a complete machine-readable format.
const NOTES_SQL = `SELECT id,bookingId,authorId,${ms("createdAt", "createdMs")},OCTET_LENGTH(content) AS contentBytes,SHA2(CAST(content AS BINARY),256) AS contentHash FROM notes WHERE bookingId = ? AND isInternal = 1 AND tag = 'Commissions' ORDER BY id${LIMIT}`;
const REIMBURSEMENT_SQL = `SELECT id,bookingId,agentId,amount,status,isLate,jltCompanyCard,${ms("scheduledAt", "scheduledMs")},${ms("paidAt", "paidMs")},${ms("actionedAt", "actionedMs")} FROM reimbursement_items WHERE bookingId = ? ORDER BY id${LIMIT}`;
const columnInteger = (
  value: unknown,
  min = 0,
  max = Number.MAX_SAFE_INTEGER
): number => {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value)
        ? Number(value)
        : NaN;
  if (!Number.isSafeInteger(n) || n < min || n > max)
    return fail("UNAVAILABLE");
  return n;
};
// Raw mysql2 returns BIGINT/DECIMAL as strings. Validate and canonicalise before hashing;
// never allow driver timezone settings, object key order, or numeric decoding to alter tokens.
const rawInteger = z
  .union([z.number(), z.string()])
  .transform(v => columnInteger(v));
const rawPositive = rawInteger.refine(v => v > 0);
const rawFlag = rawInteger.refine(v => v === 0 || v === 1);
const decimal = z
  .union([z.string().regex(/^-?\d{1,14}(?:\.\d{1,3})?$/), z.number().finite()])
  .transform(v => {
    const s = String(v);
    if (!/^-?\d{1,14}(?:\.\d{1,3})?$/.test(s)) return fail("UNAVAILABLE");
    // Decimal strings are normalized without floating-point financial calculations.
    const [whole, fraction = ""] = s.split(".");
    const normalized = `${whole.replace(/^(-?)0+(?=\d)/, "$1")}${fraction.replace(/0+$/, "") ? `.${fraction.replace(/0+$/, "")}` : ""}`;
    return /^-0$/.test(normalized) ? "0" : normalized;
  })
  .nullable();
const ref = z
  .string()
  .max(100)
  .refine(s => !/[\u0000-\u001f\u007f]/.test(s))
  .nullable();
const bookingSchema = z
  .object({
    id: rawPositive,
    agentId: rawPositive,
    currentStage: z.enum(["Added to PTS", "Commission Ready for Review"]),
    ptsRef: ref,
    crmRef: ref,
    topdogRef: ref,
    expectedCommission: decimal,
    grossCost: decimal,
    orbitMarginPct: decimal,
    commissionVat: decimal,
    isPersonalBooking: rawFlag,
    commissionPreAuthorised: rawFlag,
    reducedMarginApproved: rawFlag,
    reducedMarginApprovedById: rawPositive.nullable(),
    fnfVoucherUsed: rawFlag,
    reimbursementsRequired: rawFlag,
    reimbursementDocLateUpload: rawFlag,
    suppliersAndDocsAddedToPts: rawFlag,
    departureMs: rawPositive,
    finalPaymentMs: rawPositive,
    reducedMarginMs: rawPositive.nullable(),
    reimbursementMs: rawPositive.nullable(),
    reducedEvidenceHash: digestSchema,
    reimbursementEvidenceHash: digestSchema,
  })
  .strict();
const orbitSchema = z
  .object({
    id: rawPositive,
    bookingId: rawPositive,
    crmRef: z.string().min(1).max(100),
    currency: z.string().regex(/^[A-Z]{3}$/),
    grossBookingValue: decimal,
    totalNetCost: decimal,
    netCostSubtotal: decimal,
    netCostStatus: z.enum(["complete", "incomplete", "unavailable"]),
    missingNetCostProducts: rawInteger,
    grossMargin: decimal,
    marginPct: decimal,
    expectedCommission: decimal,
    financialRevision: z
      .string()
      .min(1)
      .max(64)
      .refine(s => !/[\u0000-\u001f\u007f]/.test(s)),
    snapshotMs: rawPositive,
  })
  .strict();
const remittanceSchema = z
  .object({
    id: rawPositive,
    batchId: rawPositive,
    bookingId: rawPositive.nullable(),
    agentId: rawPositive.nullable(),
    ptsRef: z.string().max(100),
    currency: z.string().max(10).nullable(),
    totalIn: decimal,
    totalOut: decimal,
    sfi: decimal,
    safi: decimal,
    ptrc: decimal,
    pts: decimal,
    vatFromPts: decimal,
    remittance: decimal.refine(v => v !== null),
    vatFromPortal: decimal,
    remit80: decimal,
    jlt20: decimal,
    isMatched: rawFlag,
    processingClaimId: rawPositive.nullable(),
  })
  .strict();
const itemSchema = z
  .object({
    id: rawPositive,
    remittanceId: rawPositive,
    agentId: rawPositive.nullable(),
    bookingRef: ref,
    amount: decimal.refine(v => v !== null),
    descriptionHash: digestSchema,
  })
  .strict();
const noteSchema = z
  .object({
    id: rawPositive,
    bookingId: rawPositive,
    authorId: rawPositive,
    createdMs: rawPositive,
    contentBytes: rawInteger.refine(v => v <= 64 * 1024),
    contentHash: digestSchema,
  })
  .strict();
const reimbursementSchema = z
  .object({
    id: rawPositive,
    bookingId: rawPositive,
    agentId: rawPositive,
    amount: decimal.refine(v => v !== null),
    status: z.enum(["pending", "awaiting_agent", "scheduled", "paid"]),
    isLate: rawFlag,
    jltCompanyCard: rawFlag,
    scheduledMs: rawPositive.nullable(),
    paidMs: rawPositive.nullable(),
    actionedMs: rawPositive.nullable(),
  })
  .strict();
const canonical = (value: unknown): string => {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const v = value as Record<string, unknown>;
  return `{${Object.keys(v)
    .sort()
    .map(k => `${JSON.stringify(k)}:${canonical(v[k])}`)
    .join(",")}}`;
};
const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const result = schema.safeParse(value);
  if (!result.success) return fail("UNAVAILABLE");
  return result.data;
};
function decode(row: RowDataPacket): unknown {
  if (
    !row ||
    row.mode !== "live" ||
    columnInteger(row.ownerUserId, 0, 0) !== 0 ||
    columnInteger(row.stateBytes, 1, COMMISSION_PRECHECK_MAX_RECORD_BYTES) >
      COMMISSION_PRECHECK_MAX_RECORD_BYTES ||
    row.state === null
  )
    fail("UNAVAILABLE");
  const text =
    typeof row.state === "string" ? row.state : JSON.stringify(row.state);
  if (
    typeof text !== "string" ||
    Buffer.byteLength(text, "utf8") > COMMISSION_PRECHECK_MAX_RECORD_BYTES
  )
    fail("UNAVAILABLE");
  try {
    return JSON.parse(text);
  } catch {
    return fail("UNAVAILABLE");
  }
}
function snapshot(
  row: RowDataPacket,
  id: number,
  kind: "current" | "audit"
): Snapshot {
  const value = parse(snapshotSchema, decode(row));
  const r = value.record;
  if (
    value.kind !== kind ||
    r.bookingId !== id ||
    value.expectedRevision !== r.revision - 1 ||
    columnInteger(row.stateVersion, 1, MAX_REVISION) !== r.revision ||
    row.datasetId !==
      (kind === "current" ? root(id) : auditId(id, r.revision)) ||
    columnInteger(row.updatedAtMs, 1) !== Date.parse(r.receivedAt) ||
    Date.parse(r.checkedAt) > Date.parse(r.receivedAt) + 60_000 ||
    Date.parse(r.receivedAt) - Date.parse(r.checkedAt) > 24 * 60 * 60 * 1000 ||
    (r.status === "ready" && r.ptsObservedAt === null) ||
    (r.ptsObservedAt !== null &&
      (Date.parse(r.ptsObservedAt) > Date.parse(r.checkedAt) ||
        Date.parse(r.receivedAt) - Date.parse(r.ptsObservedAt) >
          24 * 60 * 60 * 1000))
  )
    fail("UNAVAILABLE");
  return value;
}
function key(row: RowDataPacket): Key {
  const value = parse(keySchema, decode(row));
  if (
    row.datasetId !== KEY_ID ||
    columnInteger(row.stateVersion, 1, MAX_REVISION) !== value.revision ||
    columnInteger(row.updatedAtMs, 1) !== Date.parse(value.createdAt)
  )
    fail("UNAVAILABLE");
  return value;
}
const encode = (value: Snapshot | Key) => {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text, "utf8") > COMMISSION_PRECHECK_MAX_RECORD_BYTES)
    fail("INPUT_INVALID");
  return text;
};
const epoch = (utc: string) => {
  const n = Date.parse(utc);
  return `${Math.floor(n / 1000)}.${String(n % 1000).padStart(3, "0")}`;
};
const conflict = (e: unknown) =>
  ["ER_DUP_ENTRY", "ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes(
    String((e as { code?: unknown })?.code)
  );
type Source = {
  bookingId: number;
  sourceFingerprint: string;
  orbitRevision: string | null;
  ptsRef: string | null;
  orbitRef: string | null;
};
const view = (
  source: Source,
  value: Snapshot | null,
  now: Date
): PrecheckView => ({
  ...source,
  revision: value?.record.revision ?? 0,
  record: value?.record ?? null,
  ...precheckDisplay(value?.record ?? null, source.sourceFingerprint, now),
});

/** Isolated persistence only: no DB/environment bootstrap, provider/network call, schema
 * change, booking/claim/payment mutation, notification or email. Callers must bind fresh
 * human/key authority to guard; a denial permanently closes this store instance. PTS-only
 * mutations outside retained Portal evidence are undetectable. Audit keys are INSERT-only.
 * A denied/failed/uncertain COMMIT never reports success and is never automatically retried.
 */
export function createCommissionPrecheckStore(
  pool: Pool,
  options: CommissionPrecheckStoreOptions = {}
): CommissionPrecheckStore {
  if (
    !pool ||
    typeof pool.getConnection !== "function" ||
    !options ||
    typeof options !== "object" ||
    Object.keys(options).some(k => k !== "guard") ||
    (options.guard !== undefined && typeof options.guard !== "function")
  )
    fail("INPUT_INVALID");
  const guard = options.guard;
  let denied = false;
  async function check(): Promise<void> {
    if (denied) fail("AUTH_DENIED");
    try {
      await guard?.();
    } catch {
      denied = true;
    }
    if (denied) fail("AUTH_DENIED");
  }
  async function checked<T>(work: () => Promise<T>): Promise<T> {
    await check();
    try {
      return await work();
    } finally {
      await check();
    }
  }
  async function sql<T extends RowDataPacket[] | ResultSetHeader>(
    c: PoolConnection,
    text: string,
    params: unknown[] = []
  ): Promise<T> {
    const [result] = await checked(() => c.execute<T>(text, params));
    return result;
  }
  async function session<T>(
    write: boolean,
    work: (c: PoolConnection) => Promise<T>
  ): Promise<T> {
    let c: PoolConnection | undefined,
      committed = false,
      commitStarted = false;
    try {
      await checked(async () => {
        c = await pool.getConnection();
      });
      await sql<ResultSetHeader>(
        c!,
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"
      );
      await checked(() => c!.beginTransaction());
      const result = await work(c!);
      await check();
      await checked(async () => {
        commitStarted = true;
        await c!.commit();
        committed = true;
      });
      return result;
    } catch (error) {
      if (c && !committed) {
        try {
          await c.rollback();
        } catch {
          if (!denied) return fail("UNAVAILABLE");
        }
      }
      if (denied) return fail("AUTH_DENIED");
      if (write && !commitStarted && conflict(error))
        return fail("REVISION_CONFLICT");
      throw error instanceof PrecheckError
        ? error
        : new PrecheckError("UNAVAILABLE");
    } finally {
      try {
        c?.release();
      } catch {
        fail(denied ? "AUTH_DENIED" : "UNAVAILABLE");
      }
    }
  }
  async function now(c: PoolConnection): Promise<string> {
    const rows = await sql<RowDataPacket[]>(c, NOW_SQL);
    if (!Array.isArray(rows) || rows.length !== 1) return fail("UNAVAILABLE");
    return parse(canonicalTime, rows[0]?.nowUtc);
  }
  async function load(
    c: PoolConnection,
    id: string,
    lock: boolean
  ): Promise<RowDataPacket | null> {
    const rows = await sql<RowDataPacket[]>(
      c,
      READ_SQL + (lock ? " FOR UPDATE" : ""),
      [id]
    );
    if (!Array.isArray(rows) || rows.length > 1) return fail("UNAVAILABLE");
    return rows[0] ?? null;
  }
  async function current(
    c: PoolConnection,
    id: number,
    lock: boolean
  ): Promise<Snapshot | null> {
    const row = await load(c, root(id), lock);
    const latest = await sql<RowDataPacket[]>(
      c,
      HISTORY_SQL + (lock ? " FOR UPDATE" : ""),
      [auditId(id, 0), `${root(id)}:audiu`]
    );
    if (!Array.isArray(latest) || latest.length > 1) return fail("UNAVAILABLE");
    if (!row) {
      if (latest.length) fail("UNAVAILABLE");
      return null;
    }
    const value = snapshot(row, id, "current");
    if (
      latest.length !== 1 ||
      canonical({ ...value, kind: "audit" }) !==
        canonical(snapshot(latest[0], id, "audit"))
    )
      fail("UNAVAILABLE");
    return value;
  }
  async function source(
    c: PoolConnection,
    id: number,
    at: string,
    lock: boolean
  ): Promise<Source | null> {
    const date = new Date(at),
      today = Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate()
      );
    const suffix = lock ? " FOR UPDATE" : "";
    const bookingRows = await sql<RowDataPacket[]>(c, BOOKING_SQL + suffix, [
      id,
      String((today + 86_400_000) / 1000),
      String((today - 6 * 86_400_000) / 1000),
    ]);
    if (!Array.isArray(bookingRows) || bookingRows.length > 1)
      return fail("UNAVAILABLE");
    if (!bookingRows.length) return null;
    const b = parse(bookingSchema, bookingRows[0]);
    if (
      b.id !== id ||
      b.finalPaymentMs >= today + 86_400_000 ||
      (b.commissionPreAuthorised && b.departureMs >= today - 6 * 86_400_000)
    )
      fail("UNAVAILABLE");
    const claims = await sql<RowDataPacket[]>(c, CLAIM_SQL + suffix, [id]);
    if (!Array.isArray(claims) || claims.length) return fail("NOT_DUE");
    const orbitRows = await sql<RowDataPacket[]>(c, ORBIT_SQL + suffix, [id]);
    if (!Array.isArray(orbitRows) || orbitRows.length > 1)
      return fail("UNAVAILABLE");
    const orbit = orbitRows.length ? parse(orbitSchema, orbitRows[0]) : null;
    if (orbit && (orbit.bookingId !== id || orbit.crmRef !== b.crmRef))
      fail("UNAVAILABLE");
    async function bounded<T extends { id: number }>(
      text: string,
      params: unknown[],
      schema: z.ZodType<T>
    ): Promise<T[]> {
      const rows = await sql<RowDataPacket[]>(c, text + suffix, params);
      if (
        !Array.isArray(rows) ||
        rows.length > COMMISSION_PRECHECK_MAX_SOURCE_ROWS
      )
        return fail("UNAVAILABLE");
      const values = rows.map(r => parse(schema, r));
      if (values.some((v, i) => i > 0 && v.id <= values[i - 1].id))
        fail("UNAVAILABLE");
      return values;
    }
    const remittances = await bounded(
      REMITTANCE_SQL,
      [id, b.ptsRef, b.ptsRef],
      remittanceSchema
    );
    if (
      remittances.some(
        r => r.bookingId !== id && (b.ptsRef === null || r.ptsRef !== b.ptsRef)
      )
    )
      fail("UNAVAILABLE");
    const items = await bounded(
      REMITTANCE_ITEM_SQL,
      [b.ptsRef, b.crmRef, b.topdogRef],
      itemSchema
    );
    if (
      items.some(
        r =>
          r.bookingRef === null ||
          ![b.ptsRef, b.crmRef, b.topdogRef].includes(r.bookingRef)
      )
    )
      fail("UNAVAILABLE");
    const notes = await bounded(NOTES_SQL, [id], noteSchema);
    const reimbursements = await bounded(
      REIMBURSEMENT_SQL,
      [id],
      reimbursementSchema
    );
    if (
      notes.some(r => r.bookingId !== id) ||
      reimbursements.some(r => r.bookingId !== id)
    )
      fail("UNAVAILABLE");
    const text = canonical({
      format: COMMISSION_PRECHECK_NAMESPACE,
      booking: b,
      orbit,
      remittances,
      items,
      notes,
      reimbursements,
    });
    if (Buffer.byteLength(text, "utf8") > MAX_SOURCE_BYTES) fail("UNAVAILABLE");
    return {
      bookingId: id,
      sourceFingerprint: hash(text),
      orbitRevision: orbit?.financialRevision ?? null,
      ptsRef: b.ptsRef,
      orbitRef: b.crmRef,
    };
  }
  async function persist(
    c: PoolConnection,
    id: string,
    revision: number,
    value: Snapshot | Key,
    at: string,
    old: number | null
  ): Promise<void> {
    const text = encode(value);
    const result =
      old === null
        ? await sql<ResultSetHeader>(c, INSERT_SQL, [
            id,
            "live",
            0,
            revision,
            text,
            epoch(at),
          ])
        : await sql<ResultSetHeader>(c, UPDATE_SQL, [
            revision,
            text,
            epoch(at),
            id,
            "live",
            0,
            old,
          ]);
    if (!result || result.affectedRows !== 1) fail("REVISION_CONFLICT");
  }
  return {
    async read(bookingIds) {
      const parsed = precheckReadSchema.safeParse({ bookingIds });
      if (!parsed.success) return fail("INPUT_INVALID");
      const ids = parsed.data.bookingIds.slice().sort((a, b) => a - b);
      return session(false, async c => {
        const at = await now(c),
          rows: PrecheckView[] = [];
        for (const id of ids) {
          const src = await source(c, id, at, false);
          if (src)
            rows.push(view(src, await current(c, id, false), new Date(at)));
        }
        return { asOf: at, rows };
      });
    },
    async save(results, actor) {
      // Capture/validate all mutable caller inputs synchronously before any await.
      const batch = precheckBatchSchema.safeParse({ results }),
        a = actorSchema.safeParse(actor);
      if (!batch.success || !a.success) return fail("INPUT_INVALID");
      const inputs = batch.data.results
        .map(r => ({
          ...r,
          precheck_pts_summary: r.precheck_pts_summary ?? null,
          precheck_checked_at: new Date(r.precheck_checked_at).toISOString(),
          precheck_pts_observed_at: r.precheck_pts_observed_at
            ? new Date(r.precheck_pts_observed_at).toISOString()
            : null,
        }))
        .sort((x, y) => x.booking_id - y.booking_id);
      const who = a.data;
      return session(true, async c => {
        const eligibilityAt = await now(c);
        const locked: {
          input: (typeof inputs)[number];
          src: Source;
          original: Snapshot | null;
        }[] = [];
        // Ascending booking order, then its Orbit/evidence/current/audit rows. No
        // read-unlocked-then-write window; absent unique keys get gap locks and INSERT CAS.
        for (const input of inputs) {
          const src = await source(c, input.booking_id, eligibilityAt, true);
          if (!src) return fail("NOT_DUE");
          locked.push({
            input,
            src,
            original: await current(c, input.booking_id, true),
          });
        }
        const at = await now(c),
          date = new Date(at),
          output: PrecheckView[] = [];
        for (const { input, src, original } of locked) {
          validatePrecheckTime(input, date);
          if (src.sourceFingerprint !== input.source_token)
            fail("SOURCE_CHANGED");
          const r = original?.record;
          if (r && Date.parse(at) < Date.parse(r.receivedAt))
            fail("UNAVAILABLE");
          const same =
            !!original &&
            original.expectedRevision === input.expected_revision &&
            original.actorId === who.id &&
            r!.actorKind === who.kind &&
            r!.checkedBy === who.name &&
            r!.sourceFingerprint === input.source_token &&
            r!.status === input.precheck_status &&
            r!.note === input.precheck_note &&
            r!.ptsSummary === input.precheck_pts_summary &&
            r!.checkedAt === input.precheck_checked_at &&
            r!.ptsObservedAt === input.precheck_pts_observed_at;
          if (same) {
            output.push(view(src, original, date));
            continue;
          }
          if (
            who.kind === "bot" &&
            r?.actorKind === "staff" &&
            r.status !== "unchecked"
          )
            fail("STAFF_OWNED");
          if (
            (r?.revision ?? 0) !== input.expected_revision ||
            (r &&
              Date.parse(input.precheck_checked_at) <
                Date.parse(r.checkedAt)) ||
            (r?.revision ?? 0) >= MAX_REVISION
          )
            fail("REVISION_CONFLICT");
          const record: PrecheckRecord = {
            bookingId: input.booking_id,
            revision: (r?.revision ?? 0) + 1,
            status: input.precheck_status,
            note: input.precheck_note,
            ptsSummary: input.precheck_pts_summary,
            checkedAt: input.precheck_checked_at,
            ptsObservedAt: input.precheck_pts_observed_at,
            receivedAt: at,
            checkedBy: who.name,
            actorKind: who.kind,
            sourceFingerprint: src.sourceFingerprint,
          };
          const value = parse(snapshotSchema, {
            format: COMMISSION_PRECHECK_NAMESPACE,
            kind: "current",
            expectedRevision: input.expected_revision,
            actorId: who.id,
            record,
          });
          await persist(
            c,
            root(input.booking_id),
            record.revision,
            value,
            at,
            r?.revision ?? null
          );
          await persist(
            c,
            auditId(input.booking_id, record.revision),
            record.revision,
            { ...value, kind: "audit" },
            at,
            null
          );
          output.push(view(src, value, date));
        }
        return output;
      });
    },
    async rotateKey(actorId) {
      if (!positive.safeParse(actorId).success) return fail("INPUT_INVALID");
      return session(true, async c => {
        const row = await load(c, KEY_ID, true),
          previous = row ? key(row) : null;
        if (previous && previous.revision >= MAX_REVISION)
          fail("REVISION_CONFLICT");
        const at = await now(c);
        if (previous && Date.parse(at) < Date.parse(previous.createdAt))
          fail("UNAVAILABLE");
        const apiKey = `cp_${randomBytes(32).toString("base64url")}`,
          prefix = apiKey.slice(0, 11);
        const value = parse(keySchema, {
          format: COMMISSION_PRECHECK_NAMESPACE,
          kind: "key",
          revision: (previous?.revision ?? 0) + 1,
          fingerprint: hash(apiKey),
          prefix,
          createdAt: at,
          actorId,
        });
        await persist(
          c,
          KEY_ID,
          value.revision,
          value,
          at,
          previous?.revision ?? null
        );
        return { apiKey, createdAt: at, prefix };
      });
    },
    async keyInfo() {
      return session(false, async c => {
        const row = await load(c, KEY_ID, false),
          value = row ? key(row) : null;
        return {
          configured: !!value,
          createdAt: value?.createdAt ?? null,
          prefix: value?.prefix ?? null,
        };
      });
    },
    async verifyKey(raw) {
      await check();
      if (
        typeof raw !== "string" ||
        raw.length > 128 ||
        !/^cp_[A-Za-z0-9_-]{43}$/.test(raw)
      ) {
        await check();
        return null;
      }
      const captured = hash(raw);
      // This is also called by the caller's fresh key guard. Do not create a
      // nested transaction for every authority check: one fresh pool SELECT only.
      try {
        const [rows] = await checked(() =>
          pool.execute<RowDataPacket[]>(READ_SQL, [KEY_ID])
        );
        if (!Array.isArray(rows) || rows.length > 1) return fail("UNAVAILABLE");
        if (!rows.length) return null;
        const value = key(rows[0]);
        return timingSafeEqual(
          Buffer.from(captured, "hex"),
          Buffer.from(value.fingerprint, "hex")
        )
          ? { fingerprint: value.fingerprint, revision: value.revision }
          : null;
      } catch (error) {
        if (denied) return fail("AUTH_DENIED");
        throw error instanceof PrecheckError
          ? error
          : new PrecheckError("UNAVAILABLE");
      }
    },
  };
}
