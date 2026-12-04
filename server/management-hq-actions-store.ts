import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type {
  Pool,
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";
import { z } from "zod";
import {
  HQ_ACTIONS_NAMESPACE,
  HQ_ACTIONS_MAX_ACTIONS,
  HQ_ACTIONS_MAX_RECORD_BYTES,
  HQ_ACTIONS_MAX_REVISION,
  HqActionsError,
  emptyHqActionBoard,
  hqActionBoardSchema,
  hqActionUserIdSchema,
  hqActionUtcTimestampSchema,
  validateHqActionSave,
  type HqActionBoard,
  type HqActionStoreSaveInput,
  type HqActionsErrorCode,
} from "../shared/management-hq-actions";

export {
  HQ_ACTIONS_NAMESPACE,
  HQ_ACTIONS_MAX_RECORD_BYTES,
} from "../shared/management-hq-actions";
export const HQ_ACTIONS_ROOT_ID = HQ_ACTIONS_NAMESPACE;
export interface HqActionsStoreOptions {
  /** Request-owned fresh authority/configuration check. A denial permanently closes this store. */
  guard?: () => Promise<void>;
}
export interface HqActionsStore {
  read(): Promise<HqActionBoard>;
  save(input: HqActionStoreSaveInput): Promise<HqActionBoard>;
}
const fail = (code: HqActionsErrorCode): never => {
  throw new HqActionsError(code);
};
const auditId = (revision: number) =>
  `${HQ_ACTIONS_ROOT_ID}:audit:${String(revision).padStart(10, "0")}`;
const auditBounds = [auditId(0), `${HQ_ACTIONS_ROOT_ID}:audiu`];
const snapshotSchema = z
  .object({
    format: z.literal(HQ_ACTIONS_NAMESPACE),
    kind: z.enum(["current", "audit"]),
    board: hqActionBoardSchema,
    changedActionId: z.string().uuid(),
    changedBy: hqActionUserIdSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    const action = value.board.actions.find(
      a => a.id === value.changedActionId
    );
    if (
      value.board.revision < 1 ||
      !action ||
      action.updatedBy !== value.changedBy ||
      action.updatedAt !== value.board.updatedAt
    )
      ctx.addIssue({ code: "custom", message: "Invalid change provenance" });
  });
type Snapshot = z.infer<typeof snapshotSchema>;
const COLUMNS = `datasetId,mode,ownerUserId,stateVersion,CAST(UNIX_TIMESTAMP(updatedAt)*1000 AS UNSIGNED) AS updatedAtMs,OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) AS stateBytes,CASE WHEN OCTET_LENGTH(CAST(state AS CHAR CHARACTER SET utf8mb4)) <= ${HQ_ACTIONS_MAX_RECORD_BYTES} THEN state ELSE NULL END AS state`;
const READ_SQL = `SELECT ${COLUMNS} FROM management_hq_datasets WHERE datasetId = ?`;
const AUDIT_COUNT_SQL =
  "SELECT COUNT(*) AS auditCount,MIN(stateVersion) AS firstRevision,MAX(stateVersion) AS lastRevision FROM management_hq_datasets WHERE datasetId >= ? AND datasetId < ?";
const NEWEST_AUDIT_SQL = `SELECT ${COLUMNS} FROM management_hq_datasets WHERE datasetId >= ? AND datasetId < ? ORDER BY datasetId DESC LIMIT ?`;
const INSERT_SQL =
  "INSERT INTO management_hq_datasets (datasetId,mode,ownerUserId,stateVersion,state,updatedAt) VALUES (?,?,?,?,?,FROM_UNIXTIME(?))";
const UPDATE_SQL =
  "UPDATE management_hq_datasets SET stateVersion = ?,state = ?,updatedAt = FROM_UNIXTIME(?) WHERE datasetId = ? AND mode = ? AND ownerUserId = ? AND stateVersion = ?";
const USERS_SQL =
  "SELECT id,role,isActive,portalStatus,CASE WHEN id = ? THEN LEFT(name,201) ELSE NULL END AS name FROM users WHERE id IN (?,?,?) ORDER BY id FOR UPDATE";
const NOW_SQL =
  "SELECT CONCAT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.'),LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%f'),3),'Z') AS nowUtc";
function integer(value: unknown, min: number, max: number): number {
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
function parseRow(row: RowDataPacket, kind: "current" | "audit"): Snapshot {
  try {
    if (!row || row.mode !== "live" || integer(row.ownerUserId, 0, 0) !== 0)
      fail("INVALID_PERSISTED_STATE");
    const revision = integer(row.stateVersion, 1, HQ_ACTIONS_MAX_REVISION);
    integer(row.stateBytes, 1, HQ_ACTIONS_MAX_RECORD_BYTES);
    const text =
      typeof row.state === "string" ? row.state : JSON.stringify(row.state);
    if (
      typeof text !== "string" ||
      Buffer.byteLength(text, "utf8") > HQ_ACTIONS_MAX_RECORD_BYTES
    )
      fail("INVALID_PERSISTED_STATE");
    const value = snapshotSchema.safeParse(JSON.parse(text));
    if (!value.success) return fail("INVALID_PERSISTED_STATE");
    if (
      value.data.kind !== kind ||
      value.data.board.revision !== revision ||
      row.datasetId !==
        (kind === "current" ? HQ_ACTIONS_ROOT_ID : auditId(revision)) ||
      integer(row.updatedAtMs, 1, Number.MAX_SAFE_INTEGER) !==
        Date.parse(value.data.board.updatedAt!)
    )
      fail("INVALID_PERSISTED_STATE");
    return value.data;
  } catch {
    return fail("INVALID_PERSISTED_STATE");
  }
}
function encode(value: Snapshot): string {
  const parsed = snapshotSchema.safeParse(value);
  if (!parsed.success) return fail("INPUT_INVALID");
  const text = JSON.stringify(parsed.data);
  // MySQL renders JSON with a space after each structural comma/colon. Account
  // for those bytes before saving so a boundary-sized save cannot poison reads.
  let quoted = false,
    escaped = false,
    renderingSpaces = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "," || char === ":") renderingSpaces++;
  }
  if (
    Buffer.byteLength(text, "utf8") + renderingSpaces >
    HQ_ACTIONS_MAX_RECORD_BYTES
  )
    fail("INPUT_INVALID");
  return text;
}
function identical(a: Snapshot, b: Snapshot) {
  return (
    JSON.stringify({ ...a, kind: "audit" }) ===
    JSON.stringify({ ...b, kind: "audit" })
  );
}
function contention(error: unknown) {
  const e = error as { code?: unknown; errno?: unknown } | null;
  return (
    !!e &&
    ((e.code === "ER_DUP_ENTRY" && e.errno === 1062) ||
      (e.code === "ER_LOCK_DEADLOCK" && e.errno === 1213) ||
      (e.code === "ER_LOCK_WAIT_TIMEOUT" && e.errno === 1205))
  );
}
function epochSeconds(at: string) {
  const ms = Date.parse(at);
  return `${Math.floor(ms / 1000)}.${String(ms % 1000).padStart(3, "0")}`;
}
function ownerName(value: unknown, id: number): string {
  // A missing/unsafe name never falls back to an email or exposes raw directory data.
  return typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 200 &&
    !/[\u0000-\u001f\u007f<>@]/.test(value)
    ? value.trim()
    : `Staff #${id}`;
}

/** No environment access, pool creation, DDL, source/provider requests or seed writes.
 * All dataset keys are fixed here; only the root is UPDATEd and audits are INSERT-only,
 * forever (no truncation/pruning). Each save changes exactly one action atomically.
 * A parent guard must establish fresh request authority/configuration. Saves additionally
 * lock and validate the current actor, owner and optional linked agent in the transaction.
 * A denial before COMMIT rolls back both writes. Post-COMMIT denial withholds the response
 * but cannot undo an accepted commit and never retries it.
 */
export function createHqActionsStore(
  pool: Pool,
  options: HqActionsStoreOptions = {}
): HqActionsStore {
  if (
    !pool ||
    typeof pool.getConnection !== "function" ||
    !options ||
    typeof options !== "object" ||
    Object.keys(options).some(key => key !== "guard") ||
    (options.guard !== undefined && typeof options.guard !== "function")
  )
    fail("STORE_UNAVAILABLE");
  const guard = options.guard;
  let denial: HqActionsError | TRPCError | undefined;
  const deny = (error?: unknown): never => {
    denial ??=
      error instanceof TRPCError &&
      error.cause === undefined &&
      ((error.code === "FORBIDDEN" &&
        error.message === "Active Super Admin access required.") ||
        (error.code === "INTERNAL_SERVER_ERROR" &&
          error.message === "Management HQ access could not be verified."))
        ? error
        : new HqActionsError("AUTH_DENIED");
    throw denial;
  };
  async function check() {
    if (denial) throw denial;
    try {
      await guard?.();
    } catch (error) {
      deny(error);
    }
    if (denial) throw denial;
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
    lock = false
  ): Promise<Snapshot | null> {
    const rows = await sql<RowDataPacket[]>(
      c,
      READ_SQL + (lock ? " FOR UPDATE" : ""),
      [HQ_ACTIONS_ROOT_ID]
    );
    if (!Array.isArray(rows) || rows.length > 1)
      fail("INVALID_PERSISTED_STATE");
    const current = rows.length ? parseRow(rows[0], "current") : null;
    const counts = await sql<RowDataPacket[]>(c, AUDIT_COUNT_SQL, [
      ...auditBounds,
    ]);
    if (
      !Array.isArray(counts) ||
      counts.length !== 1 ||
      integer(counts[0].auditCount, 0, HQ_ACTIONS_MAX_REVISION) !==
        (current?.board.revision ?? 0)
    )
      fail("INVALID_PERSISTED_STATE");
    if (!current) {
      if (counts[0].firstRevision !== null || counts[0].lastRevision !== null)
        fail("INVALID_PERSISTED_STATE");
      return null;
    }
    if (
      integer(counts[0].firstRevision, 1, 1) !== 1 ||
      integer(counts[0].lastRevision, 1, HQ_ACTIONS_MAX_REVISION) !==
        current.board.revision
    )
      fail("INVALID_PERSISTED_STATE");
    const latest = await sql<RowDataPacket[]>(c, NEWEST_AUDIT_SQL, [
      ...auditBounds,
      "1",
    ]);
    if (
      !Array.isArray(latest) ||
      latest.length !== 1 ||
      !identical(current, parseRow(latest[0], "audit"))
    )
      fail("INVALID_PERSISTED_STATE");
    return current;
  }
  async function lockedUsers(
    c: PoolConnection,
    input: HqActionStoreSaveInput
  ): Promise<string> {
    const rows = await sql<RowDataPacket[]>(c, USERS_SQL, [
      input.ownerUserId,
      input.actorId,
      input.ownerUserId,
      input.agentUserId ?? null,
    ]);
    if (!Array.isArray(rows) || rows.length > 3)
      fail("INVALID_PERSISTED_STATE");
    const wanted = new Set([
      input.actorId,
      input.ownerUserId,
      ...(input.agentUserId ? [input.agentUserId] : []),
    ]);
    const users = new Map<number, RowDataPacket>();
    for (const row of rows) {
      const id = integer(row.id, 1, 2_147_483_647);
      if (!wanted.has(id) || users.has(id)) fail("INVALID_PERSISTED_STATE");
      users.set(id, row);
    }
    const active = (user: RowDataPacket | undefined) =>
      !!user &&
      (user.isActive === true || user.isActive === 1 || user.isActive === "1");
    const actor = users.get(input.actorId);
    if (
      !active(actor) ||
      actor?.role !== "super_admin" ||
      actor?.portalStatus !== "active"
    )
      deny();
    const owner = users.get(input.ownerUserId);
    if (
      !active(owner) ||
      (owner?.role !== "admin" && owner?.role !== "super_admin")
    )
      fail("ASSIGNEE_UNAVAILABLE");
    if (input.agentUserId != null) {
      const agent = users.get(input.agentUserId);
      if (!active(agent) || agent?.role !== "agent")
        fail("ASSIGNEE_UNAVAILABLE");
    }
    return ownerName(owner?.name, input.ownerUserId);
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
      await checked(async () => {
        c = await pool.getConnection();
      });
      await checked(async () => {
        await c!.beginTransaction();
      });
      const result = await work(c!);
      await check(); // Immediate final authority gate, still inside the rollback boundary.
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
          /* Never expose SQL or connection detail. */
        }
      }
      if (denial) throw denial;
      if (write && !commitStarted && contention(error))
        fail("REVISION_CONFLICT");
      if (error instanceof HqActionsError) throw error;
      return fail("STORE_UNAVAILABLE");
    } finally {
      try {
        c?.release();
      } catch {
        if (denial) throw denial;
        fail("STORE_UNAVAILABLE");
      }
    }
  }
  return {
    read() {
      return session(
        false,
        async c => (await verifiedCurrent(c))?.board ?? emptyHqActionBoard()
      );
    },
    async save(input) {
      const captured = validateHqActionSave(input);
      return session(true, async c => {
        const name = await lockedUsers(c, captured);
        const original = await verifiedCurrent(c, true);
        if ((original?.board.revision ?? 0) !== captured.expectedRevision)
          fail("REVISION_CONFLICT");
        if (captured.expectedRevision >= HQ_ACTIONS_MAX_REVISION)
          fail("REVISION_CONFLICT");
        const before = original?.board.actions ?? [];
        const old = captured.id
          ? before.find(a => a.id === captured.id)
          : undefined;
        if (captured.id && !old) fail("INPUT_INVALID");
        if (!old && before.length >= HQ_ACTIONS_MAX_ACTIONS)
          fail("INPUT_INVALID");
        const rows = await sql<RowDataPacket[]>(c, NOW_SQL);
        if (
          !Array.isArray(rows) ||
          rows.length !== 1 ||
          !hqActionUtcTimestampSchema.safeParse(rows[0]?.nowUtc).success
        )
          fail("INVALID_PERSISTED_STATE");
        const at = rows[0].nowUtc as string;
        if (original && Date.parse(at) < Date.parse(original.board.updatedAt!))
          fail("INVALID_PERSISTED_STATE");
        const action = {
          id: old?.id ?? randomUUID(),
          title: captured.title,
          description: captured.description,
          ownerUserId: captured.ownerUserId,
          ownerName: name,
          dueDate: captured.dueDate,
          status: captured.status,
          outcome: captured.outcome,
          agentUserId: captured.agentUserId ?? null,
          createdAt: old?.createdAt ?? at,
          createdBy: old?.createdBy ?? captured.actorId,
          updatedAt: at,
          updatedBy: captured.actorId,
        };
        const board: HqActionBoard = {
          revision: captured.expectedRevision + 1,
          updatedAt: at,
          actions: old
            ? before.map(a => (a.id === old.id ? action : a))
            : [...before, action],
        };
        const value: Snapshot = {
          format: HQ_ACTIONS_NAMESPACE,
          kind: "current",
          board,
          changedActionId: action.id,
          changedBy: captured.actorId,
        };
        const text = encode(value),
          auditText = encode({ ...value, kind: "audit" });
        const time = epochSeconds(at);
        const result = original
          ? await sql<ResultSetHeader>(c, UPDATE_SQL, [
              board.revision,
              text,
              time,
              HQ_ACTIONS_ROOT_ID,
              "live",
              0,
              original.board.revision,
            ])
          : await sql<ResultSetHeader>(c, INSERT_SQL, [
              HQ_ACTIONS_ROOT_ID,
              "live",
              0,
              board.revision,
              text,
              time,
            ]);
        if (result.affectedRows !== 1) fail("REVISION_CONFLICT");
        const appended = await sql<ResultSetHeader>(c, INSERT_SQL, [
          auditId(board.revision),
          "live",
          0,
          board.revision,
          auditText,
          time,
        ]);
        if (appended.affectedRows !== 1) fail("STORE_UNAVAILABLE");
        return board;
      });
    },
  };
}
