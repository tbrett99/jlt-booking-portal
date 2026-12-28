import { sql } from "drizzle-orm";
import { notes } from "../drizzle/schema";
import {
  PtsFileIncomeError,
  ptsFileIncomeReadSchema,
  ptsFileIncomeLondonMonth,
  buildPtsFileIncomeReport,
  type PtsFileIncomeReport,
} from "../shared/pts-file-income";

export const PTS_CLAIM_EVIDENCE_LIMIT = 20_000;
export const PTS_CLAIM_READ_DEADLINE_MS = 8_000;
export const PTS_CLAIM_NOTE_PREFIX = "[System] Commission processed in PTS by ";
export const PTS_CLAIM_NOTE_SUFFIX =
  "; booking moved to Commission Due for Payment.";
/** Private service evidence; report responses expose no booking IDs, authors or note content. */
export interface PtsClaimEvidence {
  id: number;
  bookingId: number;
  createdAt: Date | string;
}
export interface PtsFileIncomeReadOptions {
  db: any;
  guard: () => Promise<void>;
  now?: () => Date;
  /** Test/integration seam for this exact immutable-confirmation source, not an alternate provider. */
  reader?: () => Promise<PtsClaimEvidence[]>;
}
const escapeLike = (text: string) =>
  text.replace(/[=%_]/g, value => `=${value}`);
const markerPattern = `${escapeLike(PTS_CLAIM_NOTE_PREFIX)}%${escapeLike(PTS_CLAIM_NOTE_SUFFIX)}`;

/** Only the exact system confirmation marker created by commissions.markPaid. Group across
 * ALL history before applying earning-year/effective-date filters: a pre-December-2026 confirmation
 * followed by a duplicate must not become a new fee. Cap unique booking/file groups + sentinel.
 * No mutable paidAt/current-status/remittance/provider/booking-creation inference. */
export async function selectPtsClaimEvidence(
  db: any
): Promise<PtsClaimEvidence[]> {
  if (!db || typeof db.select !== "function")
    throw new PtsFileIncomeError("STORE_UNAVAILABLE");
  return db
    .select({
      bookingId: notes.bookingId,
      id: sql<number>`MIN(${notes.id})`.mapWith(notes.id),
      createdAt: sql<Date>`MIN(${notes.createdAt})`.mapWith(notes.createdAt),
    })
    .from(notes)
    .where(sql`BINARY ${notes.content} LIKE ${markerPattern} ESCAPE '='`)
    .groupBy(notes.bookingId)
    .orderBy(notes.bookingId)
    .limit(PTS_CLAIM_EVIDENCE_LIMIT + 1);
}
function evidenceDate(value: unknown): number {
  if (value instanceof Date && Number.isFinite(value.getTime()))
    return value.getTime();
  if (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  ) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms) && new Date(ms).toISOString() === value) return ms;
  }
  throw new PtsFileIncomeError("INVALID_PERSISTED_STATE");
}
function aggregate(evidence: unknown, year: number, asOf: Date): number[] {
  if (!Array.isArray(evidence) || evidence.length > PTS_CLAIM_EVIDENCE_LIMIT)
    throw new PtsFileIncomeError("INVALID_PERSISTED_STATE");
  const earliest = new Map<number, number>();
  const ids = new Set<number>();
  for (const item of evidence) {
    if (
      !item ||
      typeof item !== "object" ||
      !Number.isSafeInteger(item.id) ||
      item.id <= 0 ||
      ids.has(item.id) ||
      !Number.isSafeInteger(item.bookingId) ||
      item.bookingId <= 0
    )
      throw new PtsFileIncomeError("INVALID_PERSISTED_STATE");
    ids.add(item.id);
    const at = evidenceDate(item.createdAt);
    earliest.set(
      item.bookingId,
      Math.min(earliest.get(item.bookingId) ?? Infinity, at)
    );
  }
  const counts = Array<number>(12).fill(0);
  const cutoff = Date.parse("2026-12-01T00:00:00.000Z");
  for (const at of Array.from(earliest.values())) {
    // Current-month MTD includes events at the captured server observation instant.
    if (at < cutoff || at > asOf.getTime()) continue;
    const calendar = ptsFileIncomeLondonMonth(new Date(at));
    if (calendar.year === year) counts[calendar.month - 1]++;
  }
  return counts;
}
/** Fresh caller-owned guard on both sides of every asynchronous read, including failures.
 * One finite read, no retries/providers/env/bootstrap/writes. Bounded timeout or corrupt/partial
 * source withholds all elapsed eligible income (unavailable), not a plausible zero subtotal.
 * An authority failure always rejects safely and never returns a previously observed report. */
export async function readPtsFileIncomeReport(
  raw: { year: number },
  options: PtsFileIncomeReadOptions
): Promise<PtsFileIncomeReport> {
  const parsed = ptsFileIncomeReadSchema.safeParse(raw);
  if (!parsed.success) throw new PtsFileIncomeError("INPUT_INVALID");
  const year = parsed.data.year;
  if (
    !options ||
    typeof options !== "object" ||
    typeof options.guard !== "function" ||
    (options.now !== undefined && typeof options.now !== "function") ||
    (options.reader !== undefined && typeof options.reader !== "function")
  )
    throw new PtsFileIncomeError("CONFIG_INVALID");
  let asOf: Date;
  try {
    const sampled = (options.now ?? (() => new Date()))();
    ptsFileIncomeLondonMonth(sampled);
    asOf = new Date(sampled.getTime());
  } catch {
    throw new PtsFileIncomeError("CONFIG_INVALID");
  }
  let denied = false;
  let expired = false;
  async function check(): Promise<void> {
    if (denied) throw new PtsFileIncomeError("AUTH_DENIED");
    try {
      await options.guard();
    } catch {
      denied = true;
    }
    if (denied) throw new PtsFileIncomeError("AUTH_DENIED");
  }
  const unavailable = () =>
    buildPtsFileIncomeReport({ year, counts: Array(12).fill(null) }, asOf);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(new PtsFileIncomeError("STORE_UNAVAILABLE"));
    }, PTS_CLAIM_READ_DEADLINE_MS);
  });
  const work = (async () => {
    await check();
    if (expired) throw new PtsFileIncomeError("STORE_UNAVAILABLE");
    let counts: (number | null)[];
    try {
      const evidence = await (
        options.reader ?? (() => selectPtsClaimEvidence(options.db))
      )();
      counts = aggregate(evidence, year, asOf);
    } catch (error) {
      if (error instanceof PtsFileIncomeError && error.code === "AUTH_DENIED")
        denied = true;
      counts = Array(12).fill(null);
    } finally {
      await check();
    }
    if (expired) throw new PtsFileIncomeError("STORE_UNAVAILABLE");
    return buildPtsFileIncomeReport({ year, counts }, asOf);
  })();
  try {
    return await Promise.race([work, timeout]);
  } catch (error) {
    if (
      denied ||
      (error instanceof PtsFileIncomeError && error.code === "AUTH_DENIED")
    )
      throw new PtsFileIncomeError("AUTH_DENIED");
    // No information is disclosed if an unfinished guard/read exceeds the deadline.
    return unavailable();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
