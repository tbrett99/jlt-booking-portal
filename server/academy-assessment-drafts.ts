import { randomUUID } from "node:crypto";
import type {
  Pool,
  PoolConnection,
  RowDataPacket,
  ResultSetHeader,
} from "mysql2/promise";
import { getRawDbPool } from "./db";
import {
  academyDraftDto,
  normalizeAcademyDraftAnswers,
  sameAcademyDraftAnswers,
  type AcademyAssessmentDraft,
  type AcademyAssessmentDraftAnswer,
  type AcademyAssessmentDraftRow,
  type AcademyAssessmentDraftStatus,
} from "../shared/academy-assessment-drafts";

export type DraftPool = Pick<Pool, "getConnection" | "execute">;
export type DraftConnection = Pick<
  PoolConnection,
  "beginTransaction" | "commit" | "rollback" | "release" | "execute"
>;
export const MAX_ACADEMY_DRAFT_REVISION = 2_147_483_647;

export class AcademyDraftStoreError extends Error {
  readonly code:
    | "SETUP_UNAVAILABLE"
    | "NOT_FOUND"
    | "CONFLICT"
    | "STALE_REVISION"
    | "INVALID_STATE"
    | "INVALID_INPUT"
    | "MISSING_TABLE";
  constructor(code: AcademyDraftStoreError["code"], message: string) {
    super(message);
    this.name = "AcademyDraftStoreError";
    this.code = code;
  }
}

// Drivers and query layers may wrap an error. Do not trust arbitrary getters or
// recurse indefinitely through cyclic causes, and never classify by SQL alone.
function property(value: unknown, key: string): unknown {
  if (!value || (typeof value !== "object" && typeof value !== "function"))
    return undefined;
  try {
    return Reflect.get(value, key);
  } catch {
    return undefined;
  }
}
function errorChainMatches(
  error: unknown,
  matches: (value: unknown) => boolean
): boolean {
  const seen = new Set<unknown>();
  for (let depth = 0; error && depth < 8 && !seen.has(error); depth++) {
    seen.add(error);
    if (matches(error)) return true;
    error = property(error, "cause");
  }
  return false;
}
export function isMissingDraftTable(error: unknown): boolean {
  return errorChainMatches(error, candidate => {
    if (
      property(candidate, "code") !== "ER_NO_SUCH_TABLE" &&
      property(candidate, "errno") !== 1146
    )
      return false;
    return [
      property(candidate, "sqlMessage"),
      property(candidate, "message"),
    ].some(message => {
      if (typeof message !== "string") return false;
      const match =
        /\bTable\s+['"`]([^'"`]+)['"`]\s+(?:doesn't exist|does not exist|not found)\b/i.exec(
          message
        );
      return (
        match?.[1].split(".").pop()?.toLowerCase() ===
        "academy_assessment_drafts"
      );
    });
  });
}
function isDuplicate(error: unknown): boolean {
  return errorChainMatches(
    error,
    candidate =>
      property(candidate, "code") === "ER_DUP_ENTRY" ||
      property(candidate, "errno") === 1062
  );
}
function isDeadlock(error: unknown): boolean {
  return errorChainMatches(
    error,
    candidate =>
      property(candidate, "code") === "ER_LOCK_DEADLOCK" ||
      property(candidate, "errno") === 1213
  );
}

let injectedPool: DraftPool | null | undefined;
export function setAcademyAssessmentDraftPoolForTests(pool?: DraftPool | null) {
  injectedPool = pool;
}
async function pool(): Promise<DraftPool> {
  try {
    const candidate =
      injectedPool !== undefined ? injectedPool : await getRawDbPool();
    if (!candidate) throw new Error("Unavailable pool");
    return candidate;
  } catch {
    throw new AcademyDraftStoreError(
      "SETUP_UNAVAILABLE",
      "Assessment draft storage is unavailable"
    );
  }
}
function validId(value: number, label: string): void {
  if (
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAX_ACADEMY_DRAFT_REVISION
  ) {
    throw new AcademyDraftStoreError(
      "INVALID_INPUT",
      `${label} must be a positive database integer`
    );
  }
}
function validDraftId(value: string): void {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value
    )
  ) {
    throw new AcademyDraftStoreError(
      "INVALID_INPUT",
      "Draft ID must be a UUID"
    );
  }
}
function validRevision(value: number): void {
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_ACADEMY_DRAFT_REVISION
  ) {
    throw new AcademyDraftStoreError(
      "INVALID_INPUT",
      "Draft revision must be a nonnegative database integer"
    );
  }
}
function validNow(now: Date): void {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
    throw new AcademyDraftStoreError(
      "INVALID_INPUT",
      "Draft timestamp is invalid"
    );
}

const SELECT = `SELECT draftId, enrollmentId, lessonId, revision, status, answers, startedAt, updatedAt, submittedAttemptId FROM academy_assessment_drafts`;
type DraftDbRow = RowDataPacket & {
  draftId: string;
  enrollmentId: number;
  lessonId: number;
  revision: number;
  status: AcademyAssessmentDraftStatus;
  answers: unknown;
  startedAt: Date | string;
  updatedAt: Date | string;
  submittedAttemptId: number | null;
};
function rowToDraft(row: DraftDbRow): AcademyAssessmentDraftRow {
  return {
    draftId: row.draftId,
    enrollmentId: row.enrollmentId,
    lessonId: row.lessonId,
    revision: row.revision,
    status: row.status,
    submittedAttemptId: row.submittedAttemptId,
    answers: normalizeAcademyDraftAnswers(
      typeof row.answers === "string" ? JSON.parse(row.answers) : row.answers
    ),
    startedAt: new Date(row.startedAt),
    savedAt: new Date(row.updatedAt),
  };
}
function output(row: AcademyAssessmentDraftRow): AcademyAssessmentDraft {
  return academyDraftDto(row);
}
function mapStoreError(error: unknown): unknown {
  if (error instanceof AcademyDraftStoreError) return error;
  if (isMissingDraftTable(error))
    return new AcademyDraftStoreError(
      "MISSING_TABLE",
      "Assessment draft storage is not ready"
    );
  return error;
}
async function execute<T extends RowDataPacket[] | ResultSetHeader>(
  executor: { execute: DraftConnection["execute"] },
  sql: string,
  params: unknown[] = []
) {
  try {
    return await executor.execute<T>(sql, params);
  } catch (error) {
    throw mapStoreError(error);
  }
}
async function transaction<T>(
  p: DraftPool,
  work: (c: DraftConnection) => Promise<T>
): Promise<T> {
  const c = (await p.getConnection()) as DraftConnection;
  try {
    await c.beginTransaction();
    const result = await work(c);
    await c.commit();
    return result;
  } catch (error) {
    // Preserve the original failure even if a disconnected connection cannot roll back.
    try {
      await c.rollback();
    } catch {
      /* original failure is authoritative */
    }
    throw mapStoreError(error);
  } finally {
    c.release();
  }
}
async function lockedDraft(
  c: DraftConnection,
  enrollmentId: number,
  draftId: string
): Promise<AcademyAssessmentDraftRow> {
  const [rows] = await execute<DraftDbRow[]>(
    c,
    `${SELECT} WHERE draftId = ? LIMIT 1 FOR UPDATE`,
    [draftId]
  );
  // Do not reveal another enrollment's slot, even if its UUID is known.
  if (!rows[0] || rows[0].enrollmentId !== enrollmentId)
    throw new AcademyDraftStoreError("NOT_FOUND", "Assessment draft not found");
  return rowToDraft(rows[0]);
}
function updated(result: ResultSetHeader): void {
  if (result.affectedRows !== 1)
    throw new AcademyDraftStoreError(
      "STALE_REVISION",
      "Assessment draft changed before it could be saved"
    );
}

/** Internal-only state: callers must project the row to a DTO before disclosure. */
export async function getAcademyAssessmentDraftState(
  enrollmentId: number
): Promise<{ ready: boolean; row: AcademyAssessmentDraftRow | null }> {
  validId(enrollmentId, "Enrollment ID");
  try {
    const p = await pool();
    const [rows] = await execute<DraftDbRow[]>(
      p,
      `${SELECT} WHERE enrollmentId = ? LIMIT 1`,
      [enrollmentId]
    );
    return { ready: true, row: rows[0] ? rowToDraft(rows[0]) : null };
  } catch (error) {
    if (
      error instanceof AcademyDraftStoreError &&
      error.code === "MISSING_TABLE"
    )
      return { ready: false, row: null };
    throw error;
  }
}
export async function getActiveAcademyAssessmentDraft(
  enrollmentId: number
): Promise<AcademyAssessmentDraft | null> {
  const { row } = await getAcademyAssessmentDraftState(enrollmentId);
  return row?.status === "active" ? output(row) : null;
}

export async function startAcademyAssessmentDraft(
  enrollmentId: number,
  lessonId: number,
  now = new Date()
): Promise<AcademyAssessmentDraft> {
  validId(enrollmentId, "Enrollment ID");
  validId(lessonId, "Lesson ID");
  validNow(now);
  const p = await pool();
  let duplicateRetried = false;
  let deadlockRetried = false;
  for (;;) {
    try {
      return await transaction(p, async c => {
        const [rows] = await execute<DraftDbRow[]>(
          c,
          `${SELECT} WHERE enrollmentId = ? LIMIT 1 FOR UPDATE`,
          [enrollmentId]
        );
        const existing = rows[0] ? rowToDraft(rows[0]) : null;
        if (existing?.status === "active") {
          if (existing.lessonId !== lessonId)
            throw new AcademyDraftStoreError(
              "CONFLICT",
              "Another assessment is already in progress"
            );
          return output(existing);
        }
        const draftId = randomUUID();
        if (existing) {
          const [result] = await execute<ResultSetHeader>(
            c,
            `UPDATE academy_assessment_drafts SET draftId = ?, lessonId = ?, revision = 0, status = 'active', answers = ?, startedAt = ?, updatedAt = ?, submittedAttemptId = NULL WHERE enrollmentId = ? AND draftId = ? AND status = ?`,
            [
              draftId,
              lessonId,
              "[]",
              now,
              now,
              enrollmentId,
              existing.draftId,
              existing.status,
            ]
          );
          updated(result);
        } else {
          await execute<ResultSetHeader>(
            c,
            `INSERT INTO academy_assessment_drafts (draftId, enrollmentId, lessonId, revision, status, answers, startedAt, updatedAt, submittedAttemptId) VALUES (?, ?, ?, 0, 'active', ?, ?, ?, NULL)`,
            [draftId, enrollmentId, lessonId, "[]", now, now]
          );
        }
        return {
          draftId,
          lessonId,
          revision: 0,
          answers: [],
          startedAt: new Date(now),
          savedAt: new Date(now),
        };
      });
    } catch (error) {
      // An absent-row lock may race on the unique enrollment key. Re-lock/read
      // after rollback; never upsert over the winning active lesson.
      if (isDuplicate(error) && !duplicateRetried) {
        duplicateRetried = true;
        continue;
      }
      if (isDeadlock(error) && !deadlockRetried) {
        deadlockRetried = true;
        continue;
      }
      throw error;
    }
  }
}

export async function saveAcademyAssessmentDraft(
  enrollmentId: number,
  draftId: string,
  expectedRevision: number,
  answers: AcademyAssessmentDraftAnswer[],
  now = new Date()
): Promise<AcademyAssessmentDraft> {
  validId(enrollmentId, "Enrollment ID");
  validDraftId(draftId);
  validRevision(expectedRevision);
  validNow(now);
  if (expectedRevision === MAX_ACADEMY_DRAFT_REVISION)
    throw new AcademyDraftStoreError(
      "INVALID_INPUT",
      "Draft revision limit reached"
    );
  const canonical = normalizeAcademyDraftAnswers(answers);
  return transaction(await pool(), async c => {
    const existing = await lockedDraft(c, enrollmentId, draftId);
    if (existing.status !== "active")
      throw new AcademyDraftStoreError(
        "INVALID_STATE",
        "Assessment draft is no longer active"
      );
    if (existing.revision !== expectedRevision)
      throw new AcademyDraftStoreError(
        "STALE_REVISION",
        "Assessment draft revision is stale"
      );
    const nextRevision = expectedRevision + 1;
    const [result] = await execute<ResultSetHeader>(
      c,
      `UPDATE academy_assessment_drafts SET answers = ?, revision = ?, updatedAt = ? WHERE enrollmentId = ? AND draftId = ? AND status = 'active' AND revision = ?`,
      [
        JSON.stringify(canonical),
        nextRevision,
        now,
        enrollmentId,
        draftId,
        expectedRevision,
      ]
    );
    updated(result);
    return output({
      ...existing,
      revision: nextRevision,
      answers: canonical,
      savedAt: now,
    });
  });
}

export async function finalizeAcademyAssessmentDraft(args: {
  enrollmentId: number;
  draftId: string;
  expectedRevision: number;
  commitAttempt: (
    connection: DraftConnection,
    answers: AcademyAssessmentDraftAnswer[]
  ) => Promise<number>;
}): Promise<{
  attemptId: number;
  draft: AcademyAssessmentDraft;
  alreadySubmitted: boolean;
}> {
  validId(args.enrollmentId, "Enrollment ID");
  validDraftId(args.draftId);
  validRevision(args.expectedRevision);
  if (typeof args.commitAttempt !== "function")
    throw new AcademyDraftStoreError(
      "INVALID_INPUT",
      "Assessment submission callback is required"
    );
  return transaction(await pool(), async c => {
    const existing = await lockedDraft(c, args.enrollmentId, args.draftId);
    if (
      existing.status === "submitted" &&
      existing.submittedAttemptId !== null
    ) {
      return {
        attemptId: existing.submittedAttemptId,
        draft: output(existing),
        alreadySubmitted: true,
      };
    }
    if (existing.status !== "active")
      throw new AcademyDraftStoreError(
        "INVALID_STATE",
        "Assessment draft is no longer active"
      );
    if (existing.revision !== args.expectedRevision)
      throw new AcademyDraftStoreError(
        "STALE_REVISION",
        "Assessment draft revision is stale"
      );
    const attemptId = await args.commitAttempt(
      c,
      normalizeAcademyDraftAnswers(existing.answers)
    );
    if (
      !Number.isSafeInteger(attemptId) ||
      attemptId <= 0 ||
      attemptId > MAX_ACADEMY_DRAFT_REVISION
    )
      throw new AcademyDraftStoreError(
        "SETUP_UNAVAILABLE",
        "Assessment submission did not return an attempt"
      );
    const now = new Date();
    const [result] = await execute<ResultSetHeader>(
      c,
      `UPDATE academy_assessment_drafts SET status = 'submitted', submittedAttemptId = ?, updatedAt = ? WHERE enrollmentId = ? AND draftId = ? AND status = 'active' AND revision = ?`,
      [attemptId, now, args.enrollmentId, args.draftId, args.expectedRevision]
    );
    updated(result);
    return {
      attemptId,
      draft: output({
        ...existing,
        status: "submitted",
        submittedAttemptId: attemptId,
        savedAt: now,
      }),
      alreadySubmitted: false,
    };
  });
}

export async function releaseAcademyAssessmentDraft(
  enrollmentId: number,
  draftId: string,
  now = new Date(),
  archive?: (
    connection: DraftConnection,
    row: AcademyAssessmentDraftRow
  ) => Promise<void>
): Promise<AcademyAssessmentDraft> {
  validId(enrollmentId, "Enrollment ID");
  validDraftId(draftId);
  validNow(now);
  return transaction(await pool(), async c => {
    const existing = await lockedDraft(c, enrollmentId, draftId);
    if (existing.status === "released") return output(existing);
    if (existing.status !== "active")
      throw new AcademyDraftStoreError(
        "INVALID_STATE",
        "Only active drafts can be released"
      );
    // Archive the exact locked revision on this transaction, before a released
    // slot can be replaced. A failed archive rolls back without releasing it.
    if (archive) await archive(c, existing);
    const [result] = await execute<ResultSetHeader>(
      c,
      `UPDATE academy_assessment_drafts SET status = 'released', updatedAt = ? WHERE enrollmentId = ? AND draftId = ? AND status = 'active'`,
      [now, enrollmentId, draftId]
    );
    updated(result);
    return output({ ...existing, status: "released", savedAt: now });
  });
}

export { sameAcademyDraftAnswers };
