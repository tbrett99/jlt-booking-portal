import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { parse } from "csv-parse/sync";
import { eq, or, sql } from "drizzle-orm";
import { bookings, notes, users } from "../drizzle/schema";
import {
  PTS_REFERENCE_IMPORT_MAX_BYTES,
  PTS_REFERENCE_IMPORT_MAX_ROWS,
  ptsReferenceImportApplySchema,
  ptsReferenceImportPrepareSchema,
  type PtsReferenceImportPreview,
  type PtsReferenceImportPreviewRow,
  type PtsReferenceImportResult,
} from "../shared/pts-reference-import";
import {
  assertBookingReferencesAvailable,
  normaliseBookingReference,
  withBookingReferenceLock,
} from "./booking-reference-guard";
import { getDb } from "./db";
import { isReadOnlyPortalAccount } from "./read-only-identity";

const MAX_COLUMNS = 64;
const MAX_RECORD_SIZE = 32 * 1024;
/** A sentinel above this bound fails closed, including historical duplicates. */
export const PTS_REFERENCE_IMPORT_MAX_PROJECTION_ROWS = 5000;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._/:#-]{0,99}$/;
const CONTROLS = /[\x00-\x1f\x7f]/;

export interface ParsedPtsReferenceImportRow {
  line: number;
  paymentReference: string;
  ptsReference: string;
  reason: string | null;
}

export interface PtsReferenceImportBookingProjection {
  id: number;
  crmRef: string | null;
  ptsRef: string | null;
}

/** Inject only database acquisition/connection effects, never parser or guards. */
export interface PtsReferenceImportDependencies {
  database?: any;
  pool?: any;
  makeDatabase?: (connection: any) => any;
}

function badRequest(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}

function incompleteRead(): never {
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message:
      "The complete booking reference state could not be read. No changes have been saved. Please contact Support.",
  });
}

function checkedInput<T>(
  schema: { safeParse: (input: unknown) => any },
  input: unknown
): T {
  const checked = schema.safeParse(input);
  if (!checked.success)
    badRequest(
      "Choose a valid CSV of 2 MiB or smaller and prepare a fresh preview before importing."
    );
  return checked.data as T;
}

function checkedActorId(actorId: number): void {
  if (!Number.isSafeInteger(actorId) || actorId <= 0)
    badRequest("A valid signed-in staff account is required.");
}

function cellReference(raw: string): { value: string; valid: boolean } {
  const value = raw.trim().toUpperCase();
  // Controls remain invalid even if trim would hide them. No formulas or lists.
  return { value, valid: !CONTROLS.test(raw) && IDENTIFIER.test(value) };
}

/** Source CSV remains in memory; ignored customer columns are never returned. */
export function parsePtsReferenceImportCsv(
  csvContent: string
): ParsedPtsReferenceImportRow[] {
  if (
    typeof csvContent !== "string" ||
    Buffer.byteLength(csvContent, "utf8") > PTS_REFERENCE_IMPORT_MAX_BYTES
  ) {
    badRequest("The CSV must be 2 MiB or smaller.");
  }
  let records: { record: string[]; info: { lines: number } }[];
  try {
    records = parse(csvContent, {
      bom: true,
      columns: false,
      info: true,
      max_record_size: MAX_RECORD_SIZE,
      relax_column_count: false,
      skip_empty_lines: false,
      record_delimiter: ["\r\n", "\n", "\r"],
      on_record: record => {
        // The library's types omit info:true wrappers when columns:false.
        const wrapped = record as unknown as {
          record: string[];
          info: { records: number };
        };
        if (
          wrapped.record.length > MAX_COLUMNS ||
          wrapped.info.records > PTS_REFERENCE_IMPORT_MAX_ROWS + 1
        ) {
          throw new Error("CSV bound exceeded");
        }
        return record;
      },
    }) as unknown as typeof records;
  } catch {
    badRequest(
      "The CSV is invalid or exceeds the limits: 500 data rows, 64 columns and 32 KiB per record. Check its quotes and consistent columns."
    );
  }
  if (!records.length)
    badRequest("The CSV must contain a header and at least one data row.");
  const header = records[0].record.map(value => value.trim());
  const paymentIndexes = header.flatMap((value, index) =>
    value === "Payment Reference" ? [index] : []
  );
  const ptsIndexes = header.flatMap((value, index) =>
    value === "PTS Reference" ? [index] : []
  );
  if (paymentIndexes.length !== 1 || ptsIndexes.length !== 1) {
    badRequest(
      'The CSV must have exactly one "Payment Reference" and one "PTS Reference" column.'
    );
  }
  if (records.length < 2)
    badRequest("The CSV must contain at least one data row.");
  if (records.length - 1 > PTS_REFERENCE_IMPORT_MAX_ROWS)
    badRequest("The CSV must contain 500 data rows or fewer.");
  let previousEndLine = records[0].info.lines;
  return records.slice(1).map(({ record, info }) => {
    const line = previousEndLine + 1;
    previousEndLine = info.lines;
    const payment = cellReference(record[paymentIndexes[0]]);
    const pts = cellReference(record[ptsIndexes[0]]);
    return {
      line,
      paymentReference: payment.value.slice(0, 100),
      ptsReference: pts.value.slice(0, 100),
      reason: !payment.valid
        ? "invalid_payment_reference"
        : !pts.valid
          ? "invalid_pts_reference"
          : null,
    };
  });
}

function ptsTokens(value: string | null): string[] {
  return (value ?? "")
    .split(",")
    .map(normaliseBookingReference)
    .filter((value): value is string => value !== null);
}

function checkedProjection(
  value: unknown
): PtsReferenceImportBookingProjection[] {
  if (
    !Array.isArray(value) ||
    value.length > PTS_REFERENCE_IMPORT_MAX_PROJECTION_ROWS
  )
    incompleteRead();
  const ids = new Set<number>();
  for (const row of value) {
    if (
      !row ||
      !Number.isSafeInteger(row.id) ||
      row.id <= 0 ||
      ids.has(row.id) ||
      !(
        row.crmRef === null ||
        (typeof row.crmRef === "string" && row.crmRef.length <= 100)
      ) ||
      !(
        row.ptsRef === null ||
        (typeof row.ptsRef === "string" && row.ptsRef.length <= 100)
      )
    )
      incompleteRead();
    ids.add(row.id);
  }
  return [...value].sort((a, b) => a.id - b.id);
}

/** Pure exact matching, shared by preview and apply; never guesses an identity. */
export function matchPtsReferenceImportRows(
  parsed: ParsedPtsReferenceImportRow[],
  projection: PtsReferenceImportBookingProjection[]
): PtsReferenceImportPreviewRow[] {
  const state = checkedProjection(projection);
  const payments = new Map<string, PtsReferenceImportBookingProjection[]>();
  const occupied = new Map<string, Set<number>>();
  for (const booking of state) {
    const payment = normaliseBookingReference(booking.crmRef);
    if (payment)
      payments.set(payment, [...(payments.get(payment) ?? []), booking]);
    for (const token of ptsTokens(booking.ptsRef)) {
      const ids = occupied.get(token) ?? new Set<number>();
      ids.add(booking.id);
      occupied.set(token, ids);
    }
  }
  const paymentCounts = new Map<string, number>();
  const ptsCounts = new Map<string, number>();
  for (const row of parsed) {
    paymentCounts.set(
      row.paymentReference,
      (paymentCounts.get(row.paymentReference) ?? 0) + 1
    );
    ptsCounts.set(row.ptsReference, (ptsCounts.get(row.ptsReference) ?? 0) + 1);
  }
  return parsed.map(row => {
    const matches = payments.get(row.paymentReference) ?? [];
    const booking = matches.length === 1 ? matches[0] : null;
    const result: PtsReferenceImportPreviewRow = {
      line: row.line,
      paymentReference: row.paymentReference,
      ptsReference: row.ptsReference,
      status: "exception",
      bookingId: booking?.id ?? null,
      currentPtsRef: booking?.ptsRef ?? null,
      reason: row.reason,
    };
    if (result.reason) return result;
    if (paymentCounts.get(row.paymentReference)! > 1)
      result.reason = "duplicate_payment_reference";
    else if (ptsCounts.get(row.ptsReference)! > 1)
      result.reason = "duplicate_pts_reference";
    else if (!matches.length) result.reason = "booking_not_found";
    else if (matches.length > 1) result.reason = "ambiguous_booking";
    else if (
      Array.from(occupied.get(row.ptsReference) ?? []).some(
        id => id !== booking!.id
      )
    )
      result.reason = "pts_reference_occupied";
    else if (!normaliseBookingReference(booking!.ptsRef))
      result.status = "ready";
    else if (normaliseBookingReference(booking!.ptsRef) === row.ptsReference)
      result.status = "already_set";
    else
      result.reason =
        ptsTokens(booking!.ptsRef).length > 1
          ? "existing_multiple_pts_references"
          : "existing_different_pts_reference";
    return result;
  });
}

async function assertFreshAuthority(
  database: any,
  actorId: number,
  lock: boolean
): Promise<void> {
  let query = database
    .select({
      id: users.id,
      role: users.role,
      isActive: sql`${users.isActive}`,
      portalStatus: users.portalStatus,
      email: users.email,
      mustChangePassword: sql`${users.mustChangePassword}`,
    })
    .from(users)
    .where(eq(users.id, actorId))
    .limit(2);
  if (lock) query = query.for("update");
  const actors = await query;
  if (!Array.isArray(actors)) incompleteRead();
  const actor = actors.length === 1 ? actors[0] : null;
  if (
    !actor ||
    actor.id !== actorId ||
    !["admin", "super_admin"].includes(actor.role) ||
    !(actor.isActive === true || actor.isActive === 1) ||
    actor.portalStatus !== "active" ||
    !(actor.mustChangePassword === false || actor.mustChangePassword === 0) ||
    typeof actor.email !== "string" ||
    !actor.email.trim() ||
    isReadOnlyPortalAccount(actor)
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only a currently active human Admin or Super Admin can import PTS references. No changes have been saved.",
    });
  }
}

function escapedRegex(reference: string): string {
  return reference.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** One bounded projection query, not one booking scan per CSV row. */
async function readProjection(
  database: any,
  parsed: ParsedPtsReferenceImportRow[],
  lock: boolean
): Promise<PtsReferenceImportBookingProjection[]> {
  const valid = parsed.filter(row => row.reason === null);
  const payments = Array.from(
    new Set(valid.map(row => row.paymentReference))
  ).sort();
  const references = Array.from(
    new Set(valid.map(row => row.ptsReference))
  ).sort();
  if (!payments.length) return [];
  // POSIX whitespace includes tab-padded historical CRM values. Exact JS matching
  // below filters any collation/regexp superset; no numeric coercion is used.
  const paymentPattern = `^[[:space:]]*(${payments.map(escapedRegex).join("|")})[[:space:]]*$`;
  const ptsPattern = `(^|,)[[:space:]]*(${references.map(escapedRegex).join("|")})[[:space:]]*(,|$)`;
  let query = database
    .select({
      id: bookings.id,
      crmRef: bookings.crmRef,
      ptsRef: bookings.ptsRef,
    })
    .from(bookings)
    .where(
      or(
        sql`UPPER(${bookings.crmRef}) REGEXP ${paymentPattern}`,
        sql`UPPER(${bookings.ptsRef}) REGEXP ${ptsPattern}`
      )
    )
    .orderBy(bookings.id)
    .limit(PTS_REFERENCE_IMPORT_MAX_PROJECTION_ROWS + 1);
  if (lock) query = query.for("update");
  return checkedProjection(await query);
}

function buildPreview(
  actorId: number,
  csvContent: string,
  parsed: ParsedPtsReferenceImportRow[],
  state: PtsReferenceImportBookingProjection[]
): PtsReferenceImportPreview {
  const rows = matchPtsReferenceImportRows(parsed, state);
  const valid = parsed.filter(row => row.reason === null);
  const payments = new Set(valid.map(row => row.paymentReference));
  const references = new Set(valid.map(row => row.ptsReference));
  // Only relevant mappings and reference occupancy bind the preview. Unrelated
  // status, timestamps, finances, names and occupied-booking CRM fields do not.
  const matching = state
    .filter(row => payments.has(normaliseBookingReference(row.crmRef) ?? ""))
    .map(row => ({
      id: row.id,
      crmRef: normaliseBookingReference(row.crmRef),
      ptsRef: row.ptsRef,
    }));
  const occupied = state
    .map(row => ({
      id: row.id,
      ptsReferences: Array.from(
        new Set(ptsTokens(row.ptsRef).filter(ref => references.has(ref)))
      ).sort(),
    }))
    .filter(row => row.ptsReferences.length > 0);
  const previewHash = createHash("sha256")
    .update(
      JSON.stringify({ version: 1, actorId, csvContent, matching, occupied })
    )
    .digest("hex");
  return {
    actorId,
    previewHash,
    rows,
    readyCount: rows.filter(row => row.status === "ready").length,
    alreadySetCount: rows.filter(row => row.status === "already_set").length,
    exceptionCount: rows.filter(row => row.status === "exception").length,
    totalRows: rows.length,
  };
}

async function prepareOnDatabase(
  database: any,
  actorId: number,
  csvContent: string,
  lock: boolean
): Promise<PtsReferenceImportPreview> {
  await assertFreshAuthority(database, actorId, lock);
  const parsed = parsePtsReferenceImportCsv(csvContent);
  const state = await readProjection(database, parsed, lock);
  await assertFreshAuthority(database, actorId, lock);
  return buildPreview(actorId, csvContent, parsed, state);
}

async function boundedServiceErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "The PTS reference import could not be confirmed. Check the current booking references before preparing another preview; do not assume no changes were saved or retry automatically.",
      cause: error,
    });
  }
}

export async function preparePtsReferenceImport(
  input: { actorId: number; csvContent: string },
  deps?: PtsReferenceImportDependencies
): Promise<PtsReferenceImportPreview> {
  checkedActorId(input.actorId);
  const { csvContent } = checkedInput<{ csvContent: string }>(
    ptsReferenceImportPrepareSchema,
    { csvContent: input.csvContent }
  );
  return boundedServiceErrors(async () => {
    if (deps && !deps.database) incompleteRead();
    const database = deps ? deps.database : await getDb();
    if (!database) incompleteRead();
    return prepareOnDatabase(database, input.actorId, csvContent, false);
  });
}

function assertOneWrite(result: unknown): void {
  if (!Array.isArray(result) || !result[0] || result[0].affectedRows !== 1)
    incompleteRead();
}

export async function applyPtsReferenceImport(
  input: { actorId: number; csvContent: string; expectedPreviewHash: string },
  deps?: PtsReferenceImportDependencies
): Promise<PtsReferenceImportResult> {
  checkedActorId(input.actorId);
  const { csvContent, expectedPreviewHash } = checkedInput<{
    csvContent: string;
    expectedPreviewHash: string;
  }>(ptsReferenceImportApplySchema, {
    csvContent: input.csvContent,
    expectedPreviewHash: input.expectedPreviewHash,
  });
  return boundedServiceErrors(async () => {
    if (deps && (!deps.pool || !deps.makeDatabase)) incompleteRead();
    return withBookingReferenceLock(
      database =>
        database.transaction(async (tx: any) => {
          const preview = await prepareOnDatabase(
            tx,
            input.actorId,
            csvContent,
            true
          );
          if (preview.previewHash !== expectedPreviewHash) {
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "The booking references or file changed after this preview. No changes have been saved. Prepare a fresh preview before importing.",
            });
          }
          const ready = preview.rows
            .filter(row => row.status === "ready")
            .sort((a, b) => a.bookingId! - b.bookingId!);
          // All shared guard checks finish BEFORE the first update/audit insertion.
          for (const row of ready)
            await assertBookingReferencesAvailable(
              tx,
              { ptsRef: row.ptsReference },
              { id: row.bookingId!, ptsRef: row.currentPtsRef }
            );
          for (const row of ready) {
            assertOneWrite(
              await tx
                .update(bookings)
                .set({ ptsRef: row.ptsReference })
                .where(eq(bookings.id, row.bookingId!))
            );
            assertOneWrite(
              await tx.insert(notes).values({
                bookingId: row.bookingId!,
                authorId: input.actorId,
                content: `[PTS reference CSV import] PTS reference ${row.ptsReference} added for Payment Reference ${row.paymentReference}.`,
                isInternal: true,
              })
            );
          }
          await assertFreshAuthority(tx, input.actorId, true);
          return {
            actorId: input.actorId,
            appliedCount: ready.length,
            alreadySetCount: preview.alreadySetCount,
            exceptionCount: preview.exceptionCount,
            totalRows: preview.totalRows,
            rows: preview.rows,
          };
        }),
      deps ? { pool: deps.pool, makeDatabase: deps.makeDatabase! } : undefined
    );
  });
}
