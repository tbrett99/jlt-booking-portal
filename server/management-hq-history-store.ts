import type {
  Pool,
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";
import { z } from "zod";
import {
  HQ_HISTORY_PAGE_SIZE,
  HQ_HISTORY_MAX_REVISION,
  HQ_HISTORY_MAX_RECORD_BYTES,
  HQ_HISTORY_METRICS,
  HqHistoryError,
  emptyHqHistoricalBaseline,
  editableHqHistoryMonths,
  hqHistorySnapshotSchema,
  hqHistoryEditableMonthsSchema,
  hqHistoryUtcTimestampSchema,
  hqHistoryYearSchema,
  validateHqHistorySave,
  type HqHistoryAuditEntry,
  type HqHistoryPage,
  type HqHistoricalBaseline,
  type HqHistorySaveInput,
  type HqHistoryMonth,
} from "../shared/management-hq-history";

export const HQ_HISTORY_NAMESPACE = "hq-history-v1";
export { HQ_HISTORY_MAX_RECORD_BYTES } from "../shared/management-hq-history";
export interface HqHistoryStoreOptions {
  /** Fresh authority/configuration checks owned by the caller. Once denied this store never reopens. */
  guard?: () => Promise<void>;
}
export interface HqHistoryStore {
  read(year: number): Promise<HqHistoricalBaseline>;
  save(input: HqHistorySaveInput): Promise<HqHistoricalBaseline>;
  /** One-based pages, newest revision first. At most 25 immutable snapshots. */
  history(year: number, page?: number): Promise<HqHistoryPage>;
}
const fail = (code: ConstructorParameters<typeof HqHistoryError>[0]): never => {
  throw new HqHistoryError(code);
};
const safeError = (error: unknown): HqHistoryError =>
  error instanceof HqHistoryError
    ? error
    : new HqHistoryError("STORE_UNAVAILABLE");
const currentId = (year: number): string => `${HQ_HISTORY_NAMESPACE}:${year}`;
/** Zero padding makes lexical key ordering match revision ordering. IDs are never input parameters. */
const auditId = (year: number, revision: number): string =>
  `${currentId(year)}:audit:${String(revision).padStart(10, "0")}`;
const snapshotSchema = hqHistorySnapshotSchema;
type Snapshot = z.infer<typeof snapshotSchema>;
const COLUMNS = `datasetId,mode,ownerUserId,stateVersion,CAST(UNIX_TIMESTAMP(updatedAt)*1000 AS UNSIGNED) AS updatedAtMs,OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) AS stateBytes,CASE WHEN OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) <= ${HQ_HISTORY_MAX_RECORD_BYTES} THEN state ELSE NULL END AS state`;
const READ_SQL = `SELECT ${COLUMNS} FROM management_hq_datasets WHERE datasetId = ?`;
const HISTORY_SQL = `SELECT ${COLUMNS} FROM management_hq_datasets WHERE datasetId >= ? AND datasetId < ? ORDER BY datasetId DESC LIMIT ? OFFSET ?`;
const INSERT_SQL =
  "INSERT INTO management_hq_datasets (datasetId,mode,ownerUserId,stateVersion,state,updatedAt) VALUES (?,?,?,?,?,FROM_UNIXTIME(?))";
const UPDATE_SQL =
  "UPDATE management_hq_datasets SET stateVersion = ?,state = ?,updatedAt = FROM_UNIXTIME(?) WHERE datasetId = ? AND mode = ? AND ownerUserId = ? AND stateVersion = ?";
const NOW_SQL =
  "SELECT CONCAT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.'),LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%f'),3),'Z') AS nowUtc";
function columnInteger(value: unknown, min: number, max: number): number {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value)
        ? Number(value)
        : NaN;
  if (!Number.isSafeInteger(n) || n < min || n > max)
    fail("INVALID_PERSISTED_STATE");
  return n;
}
function validateSnapshot(value: unknown): Snapshot {
  const result = snapshotSchema.safeParse(value);
  if (!result.success) return fail("INVALID_PERSISTED_STATE");
  return result.data;
}
function parseRow(
  row: RowDataPacket,
  year: number,
  kind: "current" | "audit"
): Snapshot {
  try {
    if (
      !row ||
      typeof row !== "object" ||
      row.mode !== "live" ||
      columnInteger(row.ownerUserId, 0, 0) !== 0
    )
      fail("INVALID_PERSISTED_STATE");
    const version = columnInteger(row.stateVersion, 1, HQ_HISTORY_MAX_REVISION);
    const bytes = columnInteger(row.stateBytes, 1, HQ_HISTORY_MAX_RECORD_BYTES);
    if (row.state === null) fail("INVALID_PERSISTED_STATE");
    const text =
      typeof row.state === "string" ? row.state : JSON.stringify(row.state);
    // MySQL's JSON rendering may include spaces; independently enforce the cap, not byte equality.
    if (
      typeof text !== "string" ||
      Buffer.byteLength(text, "utf8") > HQ_HISTORY_MAX_RECORD_BYTES ||
      bytes > HQ_HISTORY_MAX_RECORD_BYTES
    )
      fail("INVALID_PERSISTED_STATE");
    const value = validateSnapshot(JSON.parse(text));
    if (
      value.kind !== kind ||
      value.year !== year ||
      value.revision !== version ||
      row.datasetId !==
        (kind === "current" ? currentId(year) : auditId(year, version)) ||
      columnInteger(row.updatedAtMs, 1, Number.MAX_SAFE_INTEGER) !==
        Date.parse(value.updatedAt)
    )
      fail("INVALID_PERSISTED_STATE");
    return value;
  } catch {
    return fail("INVALID_PERSISTED_STATE");
  }
}
function encode(value: Snapshot): string {
  const text = JSON.stringify(validateSnapshot(value));
  if (Buffer.byteLength(text, "utf8") > HQ_HISTORY_MAX_RECORD_BYTES)
    fail("INPUT_INVALID");
  return text;
}
function plan(value: Snapshot): HqHistoricalBaseline {
  const { format: _format, kind: _kind, ...baseline } = value;
  return baseline as HqHistoricalBaseline;
}
function audit(value: Snapshot): HqHistoryAuditEntry {
  return plan(value) as HqHistoryAuditEntry;
}
function identical(a: Snapshot, b: Snapshot): boolean {
  return (
    JSON.stringify({ ...a, kind: "audit" }) ===
    JSON.stringify({ ...b, kind: "audit" })
  );
}
function conflict(error: unknown): boolean {
  const e = error as { code?: unknown; errno?: unknown } | null;
  return (
    !!e &&
    ((e.code === "ER_DUP_ENTRY" && e.errno === 1062) ||
      (e.code === "ER_LOCK_DEADLOCK" && e.errno === 1213) ||
      (e.code === "ER_LOCK_WAIT_TIMEOUT" && e.errno === 1205))
  );
}
function epochSeconds(utc: string): string {
  const ms = Date.parse(utc);
  return `${Math.floor(ms / 1000)}.${String(ms % 1000).padStart(3, "0")}`;
}

function withCellMetadata(
  input: HqHistorySaveInput,
  original: Snapshot | null,
  revision: number,
  at: string
): Snapshot["months"] {
  const before = hqHistoryEditableMonthsSchema.parse(
    original
      ? editableHqHistoryMonths(original.months as HqHistoryMonth[])
      : editableHqHistoryMonths(emptyHqHistoricalBaseline().months)
  );
  const empty = emptyHqHistoricalBaseline().months;
  return input.months.map((month, index) => ({
    month: month.month,
    ...Object.fromEntries(
      HQ_HISTORY_METRICS.map(metric => {
        const unchanged =
          JSON.stringify(month[metric]) ===
          JSON.stringify(before[index][metric]);
        const old = original?.months[index][metric] ?? empty[index][metric];
        return [
          metric,
          unchanged
            ? old
            : {
                ...month[metric],
                changedRevision: revision,
                updatedAt: at,
                updatedBy: input.actorId,
              },
        ];
      })
    ),
  })) as Snapshot["months"];
}

/** No environment access, connection creation, schema migration, source/provider request, or seed writes. No Orbit, target, sample, cache or worker namespace is touched.
 * All SQL is fixed and parameterized. Only save mutates, and audit keys are INSERT-only.
 * Use a fresh store bound to the active startup/config pool and a fresh active-superadmin guard.
 * Pre-COMMIT denial rolls back both rows. As with any DB transaction, authority cannot retract
 * an already accepted COMMIT; a post-COMMIT denial withholds the response, never retries.
 */
export function createHqHistoryStore(
  pool: Pool,
  options: HqHistoryStoreOptions = {}
): HqHistoryStore {
  if (
    !pool ||
    typeof pool.getConnection !== "function" ||
    !options ||
    typeof options !== "object" ||
    Object.keys(options).some(k => k !== "guard") ||
    (options.guard !== undefined && typeof options.guard !== "function")
  )
    fail("CONFIG_INVALID");
  const guard = options.guard;
  let denied = false;
  const check = async (): Promise<void> => {
    if (denied) fail("AUTH_DENIED");
    try {
      await guard?.();
    } catch {
      denied = true;
    }
    if (denied) fail("AUTH_DENIED");
  };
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
  async function load(
    c: PoolConnection,
    year: number,
    lock = false,
    revision?: number
  ): Promise<Snapshot | null> {
    const rows = await sql<RowDataPacket[]>(
      c,
      READ_SQL + (lock ? " FOR UPDATE" : ""),
      [revision === undefined ? currentId(year) : auditId(year, revision)]
    );
    if (!Array.isArray(rows) || rows.length > 1)
      fail("INVALID_PERSISTED_STATE");
    return rows.length
      ? parseRow(rows[0], year, revision === undefined ? "current" : "audit")
      : null;
  }
  async function verifiedCurrent(
    c: PoolConnection,
    year: number,
    lock = false
  ): Promise<Snapshot | null> {
    const current = await load(c, year, lock);
    if (current) {
      const latest = await load(c, year, false, current.revision);
      if (!latest || !identical(current, latest))
        fail("INVALID_PERSISTED_STATE");
      const newest = await sql<RowDataPacket[]>(c, HISTORY_SQL, [
        auditId(year, 0),
        `${currentId(year)}:audiu`,
        "1",
        "0",
      ]);
      if (
        !Array.isArray(newest) ||
        newest.length !== 1 ||
        !identical(current, parseRow(newest[0], year, "audit"))
      )
        fail("INVALID_PERSISTED_STATE");
    } else {
      // An absent current row with history is corruption, not a fresh plan to overwrite.
      const rows = await sql<RowDataPacket[]>(c, HISTORY_SQL, [
        auditId(year, 0),
        // Alphabetic prefix successor also orders correctly in MySQL linguistic collations.
        // A punctuation sentinel such as audit; can sort before valid audit:<digits>.
        `${currentId(year)}:audiu`,
        // mysql2 encodes JS numbers as DOUBLE; MySQL prepared LIMIT/OFFSET reject that type.
        "1",
        "0",
      ]);
      if (!Array.isArray(rows) || rows.length) fail("INVALID_PERSISTED_STATE");
    }
    return current;
  }
  async function session<T>(
    write: boolean,
    work: (c: PoolConnection) => Promise<T>
  ): Promise<T> {
    let c: PoolConnection | undefined;
    let committed = false,
      commitStarted = false;
    try {
      await check();
      // Assign before post-acquisition guard so a revoked request never leaks its connection.
      await checked(async () => {
        c = await pool.getConnection();
      });
      await checked(async () => {
        await c!.beginTransaction();
      });
      const result = await work(c!);
      await check(); // final awaited authority gate within rollback boundary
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
          /* fail closed; no raw SQL/provider text */
        }
      }
      if (denied) fail("AUTH_DENIED");
      if (write && !commitStarted && conflict(error)) fail("REVISION_CONFLICT");
      throw safeError(error);
    } finally {
      try {
        c?.release();
      } catch {
        fail("STORE_UNAVAILABLE");
      }
    }
  }
  const yearInput = (year: number): number => {
    if (!hqHistoryYearSchema.safeParse(year).success) fail("INPUT_INVALID");
    return year;
  };
  return {
    async read(year) {
      yearInput(year);
      return session(false, async c => {
        const value = await verifiedCurrent(c, year);
        return value ? plan(value) : emptyHqHistoricalBaseline();
      });
    },
    async save(input) {
      // Parsing makes an owned deep copy synchronously before any await.
      const captured = validateHqHistorySave(input);
      return session(true, async c => {
        const original = await verifiedCurrent(c, captured.year, true);
        if ((original?.revision ?? null) !== captured.expectedRevision)
          fail("REVISION_CONFLICT");
        if (original && original.revision >= HQ_HISTORY_MAX_REVISION)
          fail("VERSION_EXHAUSTED");
        const rows = await sql<RowDataPacket[]>(c, NOW_SQL);
        if (
          !Array.isArray(rows) ||
          rows.length !== 1 ||
          !hqHistoryUtcTimestampSchema.safeParse(rows[0]?.nowUtc).success
        )
          fail("INVALID_PERSISTED_STATE");
        const at = rows[0].nowUtc as string;
        if (original && Date.parse(at) < Date.parse(original.updatedAt))
          fail("INVALID_PERSISTED_STATE");
        const revision = (original?.revision ?? 0) + 1;
        const value: Snapshot = {
          format: "hq-history-v1",
          kind: "current",
          year: captured.year,
          revision,
          scope: "company",
          currency: "GBP",
          months: withCellMetadata(captured, original, revision, at),
          reason: captured.reason,
          updatedAt: at,
          updatedBy: captured.actorId,
        };
        const text = encode(value),
          historyText = encode({ ...value, kind: "audit" });
        const time = epochSeconds(at);
        const result = original
          ? await sql<ResultSetHeader>(c, UPDATE_SQL, [
              revision,
              text,
              time,
              currentId(captured.year),
              "live",
              0,
              original.revision,
            ])
          : await sql<ResultSetHeader>(c, INSERT_SQL, [
              currentId(captured.year),
              "live",
              0,
              revision,
              text,
              time,
            ]);
        if (result.affectedRows !== 1) fail("REVISION_CONFLICT");
        const appended = await sql<ResultSetHeader>(c, INSERT_SQL, [
          auditId(captured.year, revision),
          "live",
          0,
          revision,
          historyText,
          time,
        ]);
        if (appended.affectedRows !== 1) fail("STORE_UNAVAILABLE");
        return plan(value);
      });
    },
    async history(year, page = 1) {
      yearInput(year);
      if (
        !Number.isSafeInteger(page) ||
        page < 1 ||
        page > Math.ceil(HQ_HISTORY_MAX_REVISION / HQ_HISTORY_PAGE_SIZE)
      )
        fail("INPUT_INVALID");
      return session(false, async c => {
        const current = await verifiedCurrent(c, year);
        if (!current)
          return {
            year: 2026,
            page,
            pageSize: 25,
            entries: [],
            hasMore: false,
          };
        const offset = (page - 1) * HQ_HISTORY_PAGE_SIZE;
        // The validated current revision bounds pagination; no extra sentinel row is needed.
        const rows = await sql<RowDataPacket[]>(c, HISTORY_SQL, [
          auditId(year, 0),
          `${currentId(year)}:audiu`,
          String(HQ_HISTORY_PAGE_SIZE),
          String(offset),
        ]);
        if (!Array.isArray(rows) || rows.length > HQ_HISTORY_PAGE_SIZE)
          fail("INVALID_PERSISTED_STATE");
        const values = rows.map(row => parseRow(row, year, "audit"));
        const expected = current.revision - offset;
        if (
          values.length !==
            Math.max(0, Math.min(HQ_HISTORY_PAGE_SIZE, expected)) ||
          values.some(
            (v, index) =>
              v.revision !== expected - index ||
              Date.parse(v.updatedAt) > Date.parse(current.updatedAt) ||
              (index > 0 &&
                Date.parse(v.updatedAt) >
                  Date.parse(values[index - 1].updatedAt))
          )
        )
          fail("INVALID_PERSISTED_STATE");
        return {
          year: 2026,
          page,
          pageSize: 25,
          entries: values.map(audit),
          hasMore: expected > HQ_HISTORY_PAGE_SIZE,
        };
      });
    },
  };
}
