import type {
  Pool,
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";
import { z } from "zod";
import {
  HQ_COSTS_NAMESPACE,
  HQ_COSTS_MAX_RECORD_BYTES,
  HQ_COST_MAX_REVISION,
  HQ_COST_HISTORY_PAGE_SIZE,
  HqCostsError,
  emptyHqCostPlan,
  hqCostPersistedMonthSchema,
  hqCostClientSaveSchema,
  hqCostYearSchema,
  hqCostRevisionSchema,
  hqCostActorIdSchema,
  hqCostUtcTimestampSchema,
  validateHqCostSave,
  type HqCostPlan,
  type HqCostStoreSave,
  type HqCostAuditEntry,
  type HqCostHistoryPage,
  type HqCostsErrorCode,
} from "../shared/management-hq-costs";

export {
  HQ_COSTS_NAMESPACE,
  HQ_COSTS_MAX_RECORD_BYTES,
} from "../shared/management-hq-costs";
export interface HqCostsStoreOptions {
  /** Fresh authority/configuration check owned by the caller; denial permanently closes this store. */
  guard?: () => Promise<void>;
}
export interface HqCostsStore {
  read(year: number): Promise<HqCostPlan>;
  save(input: HqCostStoreSave): Promise<HqCostPlan>;
  /** One-based pages, newest first, at most 25 immutable full-year snapshots. */
  history(year: number, page?: number): Promise<HqCostHistoryPage>;
}
const fail = (code: HqCostsErrorCode): never => {
  throw new HqCostsError(code);
};
const currentId = (year: number) => `${HQ_COSTS_NAMESPACE}:${year}`;
const auditId = (year: number, revision: number) =>
  `${currentId(year)}:audit:${String(revision).padStart(10, "0")}`;
// Alphabetic successor is safe under MySQL linguistic collations as well as binary ordering.
const auditBounds = (year: number) => [
  auditId(year, 0),
  `${currentId(year)}:audiu`,
];
const snapshotSchema = z
  .object({
    format: z.literal(HQ_COSTS_NAMESPACE),
    kind: z.enum(["current", "audit"]),
    year: hqCostYearSchema,
    revision: hqCostRevisionSchema,
    months: z.array(hqCostPersistedMonthSchema).length(12),
    month: hqCostClientSaveSchema.shape.month,
    reason: hqCostClientSaveSchema.shape.reason,
    updatedAt: hqCostUtcTimestampSchema,
    updatedBy: hqCostActorIdSchema,
  })
  .strict();
type Snapshot = z.infer<typeof snapshotSchema>;
const COLUMNS = `datasetId,mode,ownerUserId,stateVersion,CAST(UNIX_TIMESTAMP(updatedAt)*1000 AS UNSIGNED) AS updatedAtMs,OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) AS stateBytes,CASE WHEN OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) <= ${HQ_COSTS_MAX_RECORD_BYTES} THEN state ELSE NULL END AS state`;
const READ_SQL = `SELECT ${COLUMNS} FROM management_hq_datasets WHERE datasetId = ?`;
const AUDIT_COUNT_SQL =
  "SELECT COUNT(*) AS auditCount,COUNT(DISTINCT stateVersion) AS distinctRevisions,MIN(stateVersion) AS firstRevision,MAX(stateVersion) AS lastRevision FROM management_hq_datasets WHERE datasetId >= ? AND datasetId < ?";
const HISTORY_SQL = `SELECT ${COLUMNS} FROM management_hq_datasets WHERE datasetId >= ? AND datasetId < ? ORDER BY datasetId DESC LIMIT ? OFFSET ?`;
const INSERT_SQL =
  "INSERT INTO management_hq_datasets (datasetId,mode,ownerUserId,stateVersion,state,updatedAt) VALUES (?,?,?,?,?,FROM_UNIXTIME(?))";
const UPDATE_SQL =
  "UPDATE management_hq_datasets SET stateVersion = ?,state = ?,updatedAt = FROM_UNIXTIME(?) WHERE datasetId = ? AND mode = ? AND ownerUserId = ? AND stateVersion = ?";
const NOW_SQL =
  "SELECT CONCAT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.'),LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%f'),3),'Z') AS nowUtc";
function integer(value: unknown, min: number, max: number): number {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^(0|[1-9][0-9]*)$(?![\s\S])/.test(value)
        ? Number(value)
        : NaN;
  if (!Number.isSafeInteger(n) || n < min || n > max)
    fail("INVALID_PERSISTED_STATE");
  return n;
}
function parseRow(
  row: RowDataPacket,
  year: number,
  kind: "current" | "audit"
): Snapshot {
  try {
    if (!row || row.mode !== "live" || integer(row.ownerUserId, 0, 0) !== 0)
      fail("INVALID_PERSISTED_STATE");
    const revision = integer(row.stateVersion, 1, HQ_COST_MAX_REVISION);
    integer(row.stateBytes, 1, HQ_COSTS_MAX_RECORD_BYTES);
    const text =
      typeof row.state === "string" ? row.state : JSON.stringify(row.state);
    if (
      typeof text !== "string" ||
      Buffer.byteLength(text, "utf8") > HQ_COSTS_MAX_RECORD_BYTES
    )
      fail("INVALID_PERSISTED_STATE");
    const parsed = snapshotSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return fail("INVALID_PERSISTED_STATE");
    const value = parsed.data;
    // Persisted strings must already be canonical; validation may not silently trim a reason.
    if (
      JSON.parse(text).reason !== value.reason ||
      value.kind !== kind ||
      value.year !== year ||
      value.revision !== revision ||
      row.datasetId !==
        (kind === "current" ? currentId(year) : auditId(year, revision)) ||
      integer(row.updatedAtMs, 1, Number.MAX_SAFE_INTEGER) !==
        Date.parse(value.updatedAt)
    )
      fail("INVALID_PERSISTED_STATE");
    return value;
  } catch {
    return fail("INVALID_PERSISTED_STATE");
  }
}
function encode(value: Snapshot): string {
  const parsed = snapshotSchema.safeParse(value);
  if (!parsed.success) return fail("INPUT_INVALID");
  const text = JSON.stringify(parsed.data);
  // Account for MySQL JSON rendering spaces after structural punctuation, not punctuation in strings.
  let quoted = false,
    escaped = false,
    spaces = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "," || char === ":") spaces++;
  }
  if (Buffer.byteLength(text, "utf8") + spaces > HQ_COSTS_MAX_RECORD_BYTES)
    fail("INPUT_INVALID");
  return text;
}
function plan(value: Snapshot): HqCostPlan {
  return {
    year: value.year,
    revision: value.revision,
    months: value.months,
    updatedAt: value.updatedAt,
    updatedBy: value.updatedBy,
  };
}
function audit(value: Snapshot): HqCostAuditEntry {
  return {
    ...plan(value),
    revision: value.revision,
    updatedAt: value.updatedAt,
    updatedBy: value.updatedBy,
    month: value.month,
    reason: value.reason,
  };
}
function identical(a: Snapshot, b: Snapshot) {
  return (
    JSON.stringify({ ...a, kind: "audit" }) ===
    JSON.stringify({ ...b, kind: "audit" })
  );
}
function contention(error: unknown): boolean {
  const e = error as { code?: unknown; errno?: unknown } | null;
  return (
    !!e &&
    ((e.code === "ER_DUP_ENTRY" && e.errno === 1062) ||
      (e.code === "ER_LOCK_DEADLOCK" && e.errno === 1213) ||
      (e.code === "ER_LOCK_WAIT_TIMEOUT" && e.errno === 1205))
  );
}
function epochSeconds(at: string): string {
  const ms = Date.parse(at);
  return `${Math.floor(ms / 1000)}.${String(ms % 1000).padStart(3, "0")}`;
}

/** No environment access, connection creation, DDL, providers, operational imports or seed writes.
 * Only fixed year keys in the costs namespace are touched. Only current rows UPDATE; audits INSERT
 * forever. A save replaces precisely one locked month, preserving all other months. The caller owns
 * fresh active-superadmin/config checks. Revocation before COMMIT rolls back; an uncertain/accepted
 * COMMIT cannot be retracted and is never retried. Post-COMMIT denial withholds the response.
 */
export function createHqCostsStore(
  pool: Pool,
  options: HqCostsStoreOptions = {}
): HqCostsStore {
  if (
    !pool ||
    typeof pool.getConnection !== "function" ||
    !options ||
    typeof options !== "object" ||
    Object.keys(options).some(key => key !== "guard") ||
    (options.guard !== undefined && typeof options.guard !== "function")
  )
    fail("CONFIG_INVALID");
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
  async function verifiedCurrent(
    c: PoolConnection,
    year: number,
    lock = false
  ): Promise<Snapshot | null> {
    const rows = await sql<RowDataPacket[]>(
      c,
      READ_SQL + (lock ? " FOR UPDATE" : ""),
      [currentId(year)]
    );
    if (!Array.isArray(rows) || rows.length > 1)
      fail("INVALID_PERSISTED_STATE");
    const current = rows.length ? parseRow(rows[0], year, "current") : null;
    const counts = await sql<RowDataPacket[]>(
      c,
      AUDIT_COUNT_SQL,
      auditBounds(year)
    );
    const revision = current?.revision ?? 0;
    if (
      !Array.isArray(counts) ||
      counts.length !== 1 ||
      integer(counts[0].auditCount, 0, HQ_COST_MAX_REVISION) !== revision ||
      integer(counts[0].distinctRevisions, 0, HQ_COST_MAX_REVISION) !== revision
    )
      fail("INVALID_PERSISTED_STATE");
    if (!current) {
      if (counts[0].firstRevision !== null || counts[0].lastRevision !== null)
        fail("INVALID_PERSISTED_STATE");
      return null;
    }
    if (
      integer(counts[0].firstRevision, 1, 1) !== 1 ||
      integer(counts[0].lastRevision, 1, HQ_COST_MAX_REVISION) !== revision
    )
      fail("INVALID_PERSISTED_STATE");
    const latest = await sql<RowDataPacket[]>(c, HISTORY_SQL, [
      ...auditBounds(year),
      "1",
      "0",
    ]);
    if (
      !Array.isArray(latest) ||
      latest.length !== 1 ||
      !identical(current, parseRow(latest[0], year, "audit"))
    )
      fail("INVALID_PERSISTED_STATE");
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
      // Assign before the post-acquisition check so revocation cannot leak an acquired connection.
      await checked(async () => {
        c = await pool.getConnection();
      });
      await checked(() => c!.beginTransaction());
      const result = await checked(() => work(c!));
      await check(); // Final authority gate remains inside the rollback boundary.
      await checked(async () => {
        commitStarted = true;
        await c!.commit();
        committed = true;
      });
      return result;
    } catch (error) {
      if (c && !committed) {
        // Cleanup must run even after denial. Still observe/latch guard failures on both sides,
        // including when rollback rejects; never let authority denial prevent rollback itself.
        try {
          await check();
        } catch {
          /* latched */
        }
        try {
          await c.rollback();
        } catch {
          /* fail closed, no raw connection detail */
        } finally {
          try {
            await check();
          } catch {
            /* latched */
          }
        }
      }
      if (denied) fail("AUTH_DENIED");
      if (write && !commitStarted && contention(error))
        fail("REVISION_CONFLICT");
      if (error instanceof HqCostsError) throw error;
      return fail("STORE_UNAVAILABLE");
    } finally {
      try {
        c?.release();
      } catch {
        if (denied) fail("AUTH_DENIED");
        fail("STORE_UNAVAILABLE");
      }
    }
  }
  function yearInput(year: number): void {
    if (!hqCostYearSchema.safeParse(year).success) fail("INPUT_INVALID");
  }
  return {
    async read(year) {
      yearInput(year);
      return session(false, async c => {
        const current = await verifiedCurrent(c, year);
        return current ? plan(current) : emptyHqCostPlan(year);
      });
    },
    async save(input) {
      const captured = validateHqCostSave(input);
      return session(true, async c => {
        const original = await verifiedCurrent(c, captured.year, true);
        if (
          (original?.revision ?? null) !== captured.expectedRevision ||
          (original && original.revision >= HQ_COST_MAX_REVISION)
        )
          fail("REVISION_CONFLICT");
        const months = (
          original?.months ?? emptyHqCostPlan(captured.year).months
        ).map((month, index) =>
          index === captured.month - 1 ? captured.values : month
        );
        const rows = await sql<RowDataPacket[]>(c, NOW_SQL);
        if (
          !Array.isArray(rows) ||
          rows.length !== 1 ||
          !hqCostUtcTimestampSchema.safeParse(rows[0]?.nowUtc).success
        )
          fail("INVALID_PERSISTED_STATE");
        const at = rows[0].nowUtc as string;
        if (original && Date.parse(at) < Date.parse(original.updatedAt))
          fail("INVALID_PERSISTED_STATE");
        const revision = (original?.revision ?? 0) + 1;
        const value: Snapshot = {
          format: HQ_COSTS_NAMESPACE,
          kind: "current",
          year: captured.year,
          revision,
          months,
          month: captured.month,
          reason: captured.reason,
          updatedAt: at,
          updatedBy: captured.actorId,
        };
        const text = encode(value),
          auditText = encode({ ...value, kind: "audit" }),
          time = epochSeconds(at);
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
          auditText,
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
        page > Math.ceil(HQ_COST_MAX_REVISION / HQ_COST_HISTORY_PAGE_SIZE)
      )
        fail("INPUT_INVALID");
      return session(false, async c => {
        const current = await verifiedCurrent(c, year);
        if (!current)
          return { year, page, pageSize: 25, entries: [], hasMore: false };
        const offset = (page - 1) * HQ_COST_HISTORY_PAGE_SIZE;
        const rows = await sql<RowDataPacket[]>(c, HISTORY_SQL, [
          ...auditBounds(year),
          String(HQ_COST_HISTORY_PAGE_SIZE),
          String(offset),
        ]);
        if (!Array.isArray(rows) || rows.length > HQ_COST_HISTORY_PAGE_SIZE)
          fail("INVALID_PERSISTED_STATE");
        const values = rows.map(row => parseRow(row, year, "audit"));
        const expected = current.revision - offset;
        if (
          values.length !==
            Math.max(0, Math.min(HQ_COST_HISTORY_PAGE_SIZE, expected)) ||
          values.some(
            (value, index) =>
              value.revision !== expected - index ||
              Date.parse(value.updatedAt) > Date.parse(current.updatedAt) ||
              (index > 0 &&
                Date.parse(value.updatedAt) >
                  Date.parse(values[index - 1].updatedAt))
          )
        )
          fail("INVALID_PERSISTED_STATE");
        return {
          year,
          page,
          pageSize: 25,
          entries: values.map(audit),
          hasMore: expected > HQ_COST_HISTORY_PAGE_SIZE,
        };
      });
    },
  };
}
