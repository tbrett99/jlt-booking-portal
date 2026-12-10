import { afterEach, describe, expect, it, vi } from "vitest";
import { getRawDbPool } from "./db";
import {
  finalizeAcademyAssessmentDraft,
  getAcademyAssessmentDraftState,
  getActiveAcademyAssessmentDraft,
  isMissingDraftTable,
  MAX_ACADEMY_DRAFT_REVISION,
  releaseAcademyAssessmentDraft,
  saveAcademyAssessmentDraft,
  setAcademyAssessmentDraftPoolForTests,
  startAcademyAssessmentDraft,
  type DraftConnection,
  type DraftPool,
} from "./academy-assessment-drafts";
import type { AcademyAssessmentDraftRow } from "../shared/academy-assessment-drafts";

// No real database module, application bootstrap, credentials or network access.
vi.mock("./db", () => ({ getRawDbPool: vi.fn() }));

type Row = {
  draftId: string;
  enrollmentId: number;
  lessonId: number;
  revision: number;
  status: string;
  answers: string;
  startedAt: Date;
  updatedAt: Date;
  submittedAttemptId: number | null;
};
const instant = new Date("2026-01-01T00:00:00Z");
const uuid = "00000000-0000-4000-8000-000000000001";
const base: Row = {
  draftId: uuid,
  enrollmentId: 4,
  lessonId: 8,
  revision: 0,
  status: "active",
  answers: "[]",
  startedAt: instant,
  updatedAt: instant,
  submittedAttemptId: null,
};
const missing = (table = "academy_assessment_drafts") =>
  Object.assign(new Error(`Table 'portal.${table}' doesn't exist`), {
    code: "ER_NO_SUCH_TABLE",
    errno: 1146,
    sqlMessage: `Table 'portal.${table}' doesn't exist`,
  });
const duplicate = () =>
  Object.assign(new Error("Duplicate enrollment"), {
    code: "ER_DUP_ENTRY",
    errno: 1062,
  });
const deadlock = () =>
  Object.assign(new Error("Deadlock"), {
    code: "ER_LOCK_DEADLOCK",
    errno: 1213,
  });

/** A SQL-aware transaction fake. Existing-row SELECT locks serialize callers;
 * absent rows may race until the unique enrollment INSERT is checked. Writes
 * (including attempt inserts) are staged until commit and discarded on rollback.
 */
function fakePool(initial: Row[] = [base], raceAbsent = false) {
  let rows = initial.map(row => ({ ...row }));
  let attempts: number[] = [];
  let archives: unknown[][] = [];
  let tail = Promise.resolve();
  let absentReaders = 0;
  let openAbsent!: () => void;
  const absentBarrier = new Promise<void>(resolve => {
    openAbsent = resolve;
  });
  const sqlLog: { sql: string; params: unknown[] }[] = [];
  const connections: ReturnType<typeof connection>[] = [];
  const controls = {
    fail: undefined as unknown,
    failures: 0,
    zeroUpdate: false,
    rollbackFailure: false,
    onSelect: undefined as (() => void) | undefined,
  };
  async function acquire() {
    const previous = tail;
    let unlock!: () => void;
    tail = new Promise<void>(resolve => {
      unlock = resolve;
    });
    await previous;
    return unlock;
  }
  function find(source: Row[], sql: string, params: unknown[]) {
    return source.find(row =>
      sql.includes("WHERE enrollmentId = ?")
        ? row.enrollmentId === params[0]
        : row.draftId === params[0]
    );
  }
  function checkFailure() {
    if (controls.fail && controls.failures > 0) {
      controls.failures--;
      throw controls.fail;
    }
  }
  function connection() {
    let unlock: (() => void) | undefined;
    let localRows: Row[] | undefined;
    let localAttempts: number[] | undefined;
    let localArchives: unknown[][] | undefined;
    const lock = async () => {
      if (!unlock) {
        unlock = await acquire();
        localRows = rows.map(row => ({ ...row }));
        localAttempts = [...attempts];
        localArchives = [...archives];
      }
    };
    const finish = () => {
      unlock?.();
      unlock = undefined;
      localRows = undefined;
      localAttempts = undefined;
      localArchives = undefined;
    };
    const c = {
      beginTransaction: vi.fn(async () => undefined),
      commit: vi.fn(async () => {
        if (localRows) {
          rows = localRows;
          attempts = localAttempts!;
          archives = localArchives!;
        }
        finish();
      }),
      rollback: vi.fn(async () => {
        finish();
        if (controls.rollbackFailure) throw new Error("rollback disconnected");
      }),
      release: vi.fn(() => {
        finish();
      }),
      execute: vi.fn(async (sql: string, params: unknown[] = []) => {
        sqlLog.push({ sql, params });
        checkFailure();
        if (sql.startsWith("SELECT")) {
          expect(sql).toContain("FOR UPDATE");
          controls.onSelect?.();
          if (find(rows, sql, params)) await lock();
          const row = find(localRows ?? rows, sql, params);
          if (!row && raceAbsent && absentReaders < 2) {
            absentReaders++;
            if (absentReaders === 2) openAbsent();
            await absentBarrier;
          }
          return [row ? [{ ...row }] : [], []];
        }
        await lock();
        if (sql.startsWith("INSERT INTO fake_attempts")) {
          localAttempts!.push(params[0] as number);
          return [{ affectedRows: 1, insertId: params[0] }, []];
        }
        if (sql.startsWith("INSERT INTO fake_archives")) {
          localArchives!.push([...params]);
          return [{ affectedRows: 1 }, []];
        }
        if (sql.startsWith("INSERT INTO academy_assessment_drafts")) {
          if (
            localRows!.some(
              row => row.enrollmentId === params[1] || row.draftId === params[0]
            )
          )
            throw duplicate();
          localRows!.push({
            draftId: params[0] as string,
            enrollmentId: params[1] as number,
            lessonId: params[2] as number,
            revision: 0,
            status: "active",
            answers: params[3] as string,
            startedAt: params[4] as Date,
            updatedAt: params[5] as Date,
            submittedAttemptId: null,
          });
          return [{ affectedRows: 1 }, []];
        }
        if (!sql.startsWith("UPDATE academy_assessment_drafts"))
          throw new Error(`Unexpected SQL: ${sql}`);
        if (controls.zeroUpdate) return [{ affectedRows: 0 }, []];
        let row: Row | undefined;
        if (sql.includes("SET draftId = ?")) {
          row = localRows!.find(
            row =>
              row.enrollmentId === params[5] &&
              row.draftId === params[6] &&
              row.status === params[7]
          );
          if (row)
            Object.assign(row, {
              draftId: params[0],
              lessonId: params[1],
              revision: 0,
              status: "active",
              answers: params[2],
              startedAt: params[3],
              updatedAt: params[4],
              submittedAttemptId: null,
            });
        } else if (sql.includes("SET answers = ?")) {
          row = localRows!.find(
            row =>
              row.enrollmentId === params[3] &&
              row.draftId === params[4] &&
              row.status === "active" &&
              row.revision === params[5]
          );
          if (row)
            Object.assign(row, {
              answers: params[0],
              revision: params[1],
              updatedAt: params[2],
            });
        } else if (sql.includes("SET status = 'submitted'")) {
          row = localRows!.find(
            row =>
              row.enrollmentId === params[2] &&
              row.draftId === params[3] &&
              row.status === "active" &&
              row.revision === params[4]
          );
          if (row)
            Object.assign(row, {
              status: "submitted",
              submittedAttemptId: params[0],
              updatedAt: params[1],
            });
        } else if (sql.includes("SET status = 'released'")) {
          row = localRows!.find(
            row =>
              row.enrollmentId === params[1] &&
              row.draftId === params[2] &&
              row.status === "active"
          );
          if (row)
            Object.assign(row, { status: "released", updatedAt: params[0] });
        } else throw new Error(`Unexpected UPDATE: ${sql}`);
        return [{ affectedRows: row ? 1 : 0 }, []];
      }),
    };
    return c;
  }
  const p = {
    getConnection: vi.fn(async () => {
      const c = connection();
      connections.push(c);
      return c;
    }),
    execute: vi.fn(async (sql: string, params: unknown[] = []) => {
      sqlLog.push({ sql, params });
      checkFailure();
      if (!sql.startsWith("SELECT") || sql.includes("FOR UPDATE"))
        throw new Error("Unexpected passive SQL");
      const row = find(rows, sql, params);
      return [row ? [{ ...row }] : [], []];
    }),
  };
  setAcademyAssessmentDraftPoolForTests(p as unknown as DraftPool);
  return {
    p,
    controls,
    connections,
    sqlLog,
    rows: () => rows,
    attempts: () => attempts,
    archives: () => archives,
  };
}
function finalArgs(commitAttempt = vi.fn(async () => 77)) {
  return { enrollmentId: 4, draftId: uuid, expectedRevision: 0, commitAttempt };
}
afterEach(() => {
  setAcademyAssessmentDraftPoolForTests();
  vi.clearAllMocks();
});

describe("academy assessment draft SQL store", () => {
  it("recognizes only named missing-table errors and safely inspects wrapped causes", () => {
    expect(isMissingDraftTable(missing())).toBe(true);
    expect(isMissingDraftTable({ cause: missing() })).toBe(true);
    expect(
      isMissingDraftTable({
        errno: 1146,
        message: "Table 'academy_assessment_drafts' doesn't exist",
      })
    ).toBe(true);
    expect(isMissingDraftTable(missing("users"))).toBe(false);
    expect(isMissingDraftTable({ code: "ER_NO_SUCH_TABLE" })).toBe(false);
    expect(
      isMissingDraftTable({
        code: "ER_PARSE_ERROR",
        sqlMessage: "UPDATE academy_assessment_drafts failed",
      })
    ).toBe(false);
    expect(isMissingDraftTable(missing("not_academy_assessment_drafts"))).toBe(
      false
    );
    const cycle: { cause?: unknown } = {};
    cycle.cause = cycle;
    expect(isMissingDraftTable(cycle)).toBe(false);
    expect(
      isMissingDraftTable(
        new Proxy(
          {},
          {
            get() {
              throw new Error("unsafe getter");
            },
          }
        )
      )
    ).toBe(false);
  });

  it("returns ready:false only for a missing draft table without starting a transaction", async () => {
    const f = fakePool();
    f.controls.fail = missing();
    f.controls.failures = 2;
    await expect(getAcademyAssessmentDraftState(4)).resolves.toEqual({
      ready: false,
      row: null,
    });
    await expect(getActiveAcademyAssessmentDraft(4)).resolves.toBeNull();
    expect(f.p.getConnection).not.toHaveBeenCalled();
  });

  it("distinguishes an available empty table from an unavailable table", async () => {
    fakePool([]);
    await expect(getAcademyAssessmentDraftState(4)).resolves.toEqual({
      ready: true,
      row: null,
    });
  });

  it("returns internal submitted state but never leaks row fields through the active DTO", async () => {
    fakePool([{ ...base, status: "submitted", submittedAttemptId: 77 }]);
    await expect(getAcademyAssessmentDraftState(4)).resolves.toMatchObject({
      ready: true,
      row: { enrollmentId: 4, status: "submitted", submittedAttemptId: 77 },
    });
    await expect(getActiveAcademyAssessmentDraft(4)).resolves.toBeNull();
    fakePool();
    const dto = await getActiveAcademyAssessmentDraft(4);
    expect(Object.keys(dto!).sort()).toEqual(
      [
        "answers",
        "draftId",
        "lessonId",
        "revision",
        "savedAt",
        "startedAt",
      ].sort()
    );
  });

  it("propagates other missing-table and SQL failures mentioning the draft table", async () => {
    const f = fakePool();
    for (const error of [
      missing("users"),
      Object.assign(new Error("syntax"), {
        code: "ER_PARSE_ERROR",
        sqlMessage: "academy_assessment_drafts",
      }),
      new Error("connection lost"),
    ]) {
      f.controls.fail = error;
      f.controls.failures = 1;
      await expect(getAcademyAssessmentDraftState(4)).rejects.toBe(error);
    }
  });

  it("uses a static unavailable error for null or failing pool initialization", async () => {
    setAcademyAssessmentDraftPoolForTests(null);
    await expect(getAcademyAssessmentDraftState(4)).rejects.toMatchObject({
      code: "SETUP_UNAVAILABLE",
      message: "Assessment draft storage is unavailable",
    });
    setAcademyAssessmentDraftPoolForTests();
    vi.mocked(getRawDbPool).mockRejectedValueOnce(
      new Error("private connection details")
    );
    await expect(startAcademyAssessmentDraft(4, 8)).rejects.toMatchObject({
      code: "SETUP_UNAVAILABLE",
      message: "Assessment draft storage is unavailable",
    });
  });

  it("fails writes on missing schema and rolls back/releases rather than silently succeeding", async () => {
    const f = fakePool();
    f.controls.fail = missing();
    f.controls.failures = 1;
    await expect(startAcademyAssessmentDraft(4, 8)).rejects.toMatchObject({
      code: "MISSING_TABLE",
    });
    expect(f.connections[0].rollback).toHaveBeenCalledOnce();
    expect(f.connections[0].release).toHaveBeenCalledOnce();
  });

  it("starts idempotently for an existing active lesson without writing", async () => {
    const f = fakePool();
    await expect(startAcademyAssessmentDraft(4, 8)).resolves.toMatchObject({
      draftId: uuid,
      revision: 0,
    });
    expect(f.sqlLog.every(entry => entry.sql.startsWith("SELECT"))).toBe(true);
  });

  it("rejects a different active lesson without overwriting its work", async () => {
    const f = fakePool([
      { ...base, answers: '[{"questionId":1,"responseText":"work"}]' },
    ]);
    await expect(startAcademyAssessmentDraft(4, 9)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(f.rows()[0].answers).toContain("work");
    expect(f.connections[0].rollback).toHaveBeenCalledOnce();
  });

  it("recovers a real absent-row duplicate race for concurrent same-lesson starts", async () => {
    const f = fakePool([], true);
    const [a, b] = await Promise.all([
      startAcademyAssessmentDraft(4, 8),
      startAcademyAssessmentDraft(4, 8),
    ]);
    expect(a.draftId).toBe(b.draftId);
    expect(f.rows()).toHaveLength(1);
    expect(f.connections).toHaveLength(3);
    expect(
      f.connections.filter(c => c.rollback.mock.calls.length)
    ).toHaveLength(1);
  });

  it("does not overwrite the winning lesson on concurrent different-lesson starts", async () => {
    const f = fakePool([], true);
    const results = await Promise.allSettled([
      startAcademyAssessmentDraft(4, 8),
      startAcademyAssessmentDraft(4, 9),
    ]);
    expect(
      results.filter(result => result.status === "fulfilled")
    ).toHaveLength(1);
    const rejected = results.find(
      result => result.status === "rejected"
    ) as PromiseRejectedResult;
    expect(rejected.reason.code).toBe("CONFLICT");
    const winner = results.find(
      result => result.status === "fulfilled"
    ) as PromiseFulfilledResult<{ lessonId: number }>;
    expect(f.rows()[0].lessonId).toBe(winner.value.lessonId);
  });

  it("rolls back a deadlock and retries start only once", async () => {
    const f = fakePool();
    f.controls.fail = deadlock();
    f.controls.failures = 1;
    await expect(startAcademyAssessmentDraft(4, 8)).resolves.toMatchObject({
      draftId: uuid,
    });
    expect(f.connections).toHaveLength(2);
    expect(f.connections[0].rollback).toHaveBeenCalledOnce();
  });

  it("bounds persistent duplicate and deadlock retries", async () => {
    for (const error of [duplicate(), deadlock()]) {
      const f = fakePool();
      f.controls.fail = error;
      f.controls.failures = 10;
      await expect(startAcademyAssessmentDraft(4, 8)).rejects.toBe(error);
      expect(f.connections).toHaveLength(2);
      expect(
        f.connections.every(
          c =>
            c.rollback.mock.calls.length === 1 &&
            c.release.mock.calls.length === 1
        )
      ).toBe(true);
    }
  });

  it("replaces released and submitted slots with a fresh UUID, empty work and revision zero", async () => {
    for (const status of ["released", "submitted"]) {
      const f = fakePool([
        {
          ...base,
          status,
          revision: 5,
          answers: '[{"questionId":1,"responseText":"old"}]',
          submittedAttemptId: status === "submitted" ? 77 : null,
        },
      ]);
      const dto = await startAcademyAssessmentDraft(4, 9, instant);
      expect(dto.draftId).not.toBe(uuid);
      expect(dto.draftId).toMatch(/^[0-9a-f-]{36}$/);
      expect(dto).toMatchObject({
        lessonId: 9,
        revision: 0,
        answers: [],
        savedAt: instant,
      });
      expect(f.rows()[0]).toMatchObject({
        status: "active",
        submittedAttemptId: null,
      });
    }
  });

  it("validates enrollment, lesson and draft IDs independently before acquiring connections", async () => {
    const f = fakePool();
    for (const enrollmentId of [
      0,
      -1,
      1.5,
      NaN,
      Infinity,
      MAX_ACADEMY_DRAFT_REVISION + 1,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      await expect(
        startAcademyAssessmentDraft(enrollmentId, 8)
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      await expect(
        getAcademyAssessmentDraftState(enrollmentId)
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      await expect(
        saveAcademyAssessmentDraft(enrollmentId, uuid, 0, [])
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      await expect(
        finalizeAcademyAssessmentDraft({ ...finalArgs(), enrollmentId })
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      await expect(
        releaseAcademyAssessmentDraft(enrollmentId, uuid)
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    await expect(startAcademyAssessmentDraft(4, 0)).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    await expect(
      saveAcademyAssessmentDraft(4, "bad", 0, [])
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(
      finalizeAcademyAssessmentDraft({ ...finalArgs(), draftId: "bad" })
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(releaseAcademyAssessmentDraft(4, "bad")).rejects.toMatchObject(
      { code: "INVALID_INPUT" }
    );
    expect(f.p.getConnection).not.toHaveBeenCalled();
  });

  it("validates revision safe integers and prevents SQL INT overflow on save", async () => {
    const f = fakePool();
    for (const expectedRevision of [
      -1,
      0.5,
      NaN,
      Infinity,
      MAX_ACADEMY_DRAFT_REVISION + 1,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      await expect(
        saveAcademyAssessmentDraft(4, uuid, expectedRevision, [])
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      await expect(
        finalizeAcademyAssessmentDraft({ ...finalArgs(), expectedRevision })
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    await expect(
      saveAcademyAssessmentDraft(4, uuid, MAX_ACADEMY_DRAFT_REVISION, [])
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(f.p.getConnection).not.toHaveBeenCalled();
    fakePool([{ ...base, revision: MAX_ACADEMY_DRAFT_REVISION - 1 }]);
    await expect(
      saveAcademyAssessmentDraft(4, uuid, MAX_ACADEMY_DRAFT_REVISION - 1, [])
    ).resolves.toMatchObject({ revision: MAX_ACADEMY_DRAFT_REVISION });
    await expect(
      finalizeAcademyAssessmentDraft({
        ...finalArgs(),
        expectedRevision: MAX_ACADEMY_DRAFT_REVISION,
      })
    ).resolves.toMatchObject({ attemptId: 77 });
  });

  it("saves sorted canonical answers without trimming whitespace and allows blank/null/max writing", async () => {
    const f = fakePool();
    const dto = await saveAcademyAssessmentDraft(
      4,
      uuid,
      0,
      [
        { questionId: 4, responseText: "x".repeat(20_000) },
        { questionId: 2, responseText: "" },
        { questionId: 1, responseText: "  work\n " },
        { questionId: 3, selectedIndex: null, responseText: null },
      ],
      instant
    );
    expect(dto.revision).toBe(1);
    expect(dto.answers.map(answer => answer.questionId)).toEqual([1, 2, 3, 4]);
    expect(dto.answers[0].responseText).toBe("  work\n ");
    expect(JSON.parse(f.rows()[0].answers)).toEqual(dto.answers);
  });

  it("rejects invalid and duplicate answers before transaction work", async () => {
    const f = fakePool();
    for (const answers of [
      [{ questionId: 1 }, { questionId: 1 }],
      [{ questionId: 1, responseText: "x".repeat(20_001) }],
      [{ questionId: 1, selectedIndex: -1 }],
      [{ questionId: Number.MAX_SAFE_INTEGER + 1 }],
    ]) {
      await expect(
        saveAcademyAssessmentDraft(4, uuid, 0, answers)
      ).rejects.toMatchObject({ code: "INVALID_DRAFT_ANSWERS" });
    }
    expect(f.p.getConnection).not.toHaveBeenCalled();
  });

  it("rejects stale save and finalize without calling attempt work", async () => {
    const f = fakePool([{ ...base, revision: 1 }]);
    const callback = vi.fn(async () => 77);
    await expect(
      saveAcademyAssessmentDraft(4, uuid, 0, [])
    ).rejects.toMatchObject({ code: "STALE_REVISION" });
    await expect(
      finalizeAcademyAssessmentDraft(finalArgs(callback))
    ).rejects.toMatchObject({ code: "STALE_REVISION" });
    expect(callback).not.toHaveBeenCalled();
    expect(f.rows()[0].revision).toBe(1);
  });

  it("checks locked-row enrollment for save, finalize, duplicate-finalize and release", async () => {
    for (const status of ["active", "submitted"]) {
      const f = fakePool([
        {
          ...base,
          enrollmentId: 5,
          status,
          submittedAttemptId: status === "submitted" ? 77 : null,
        },
      ]);
      const callback = vi.fn(async () => 77);
      await expect(
        saveAcademyAssessmentDraft(4, uuid, 0, [])
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        finalizeAcademyAssessmentDraft(finalArgs(callback))
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        releaseAcademyAssessmentDraft(4, uuid)
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(callback).not.toHaveBeenCalled();
      expect(f.rows()[0].status).toBe(status);
    }
  });

  it("rejects missing draft IDs for all locked operations", async () => {
    fakePool([]);
    await expect(
      saveAcademyAssessmentDraft(4, uuid, 0, [])
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      finalizeAcademyAssessmentDraft(finalArgs())
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(releaseAcademyAssessmentDraft(4, uuid)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("serializes concurrent saves at the same revision and rejects the loser", async () => {
    const f = fakePool();
    const results = await Promise.allSettled([
      saveAcademyAssessmentDraft(4, uuid, 0, [
        { questionId: 1, responseText: "a" },
      ]),
      saveAcademyAssessmentDraft(4, uuid, 0, [
        { questionId: 1, responseText: "b" },
      ]),
    ]);
    expect(
      results.filter(result => result.status === "fulfilled")
    ).toHaveLength(1);
    expect(
      (
        results.find(
          result => result.status === "rejected"
        ) as PromiseRejectedResult
      ).reason.code
    ).toBe("STALE_REVISION");
    expect(f.rows()[0].revision).toBe(1);
  });

  it("finalizes exact saved answers and attempt on the same locked connection with one timestamp", async () => {
    const answers = [{ questionId: 1, responseText: "  exact \n" }];
    const f = fakePool([{ ...base, answers: JSON.stringify(answers) }]);
    const result = await finalizeAcademyAssessmentDraft({
      ...finalArgs(),
      commitAttempt: async (connection, saved) => {
        expect(connection).toBe(f.connections[0]);
        expect(saved).toEqual(answers);
        expect(f.connections[0].commit).not.toHaveBeenCalled();
        await connection.execute("INSERT INTO fake_attempts (id) VALUES (?)", [
          77,
        ]);
        saved[0].responseText = "callback mutation";
        return 77;
      },
    });
    expect(result).toMatchObject({
      attemptId: 77,
      alreadySubmitted: false,
      draft: { answers },
    });
    expect(f.attempts()).toEqual([77]);
    expect(f.rows()[0].status).toBe("submitted");
    expect(result.draft.savedAt.getTime()).toBe(
      f.rows()[0].updatedAt.getTime()
    );
  });

  it("serializes concurrent finalize and invokes attempt work exactly once", async () => {
    const f = fakePool();
    const callback = vi.fn(async () => {
      await Promise.resolve();
      return 77;
    });
    const results = await Promise.all([
      finalizeAcademyAssessmentDraft(finalArgs(callback)),
      finalizeAcademyAssessmentDraft(finalArgs(callback)),
    ]);
    expect(callback).toHaveBeenCalledOnce();
    expect(results.map(result => result.attemptId)).toEqual([77, 77]);
    expect(results.map(result => result.alreadySubmitted).sort()).toEqual([
      false,
      true,
    ]);
    expect(f.rows()[0].submittedAttemptId).toBe(77);
  });

  it("returns the original submitted attempt on retry even with an old valid revision", async () => {
    const f = fakePool([
      { ...base, status: "submitted", revision: 2, submittedAttemptId: 77 },
    ]);
    const callback = vi.fn(async () => 88);
    await expect(
      finalizeAcademyAssessmentDraft(finalArgs(callback))
    ).resolves.toMatchObject({ attemptId: 77, alreadySubmitted: true });
    expect(callback).not.toHaveBeenCalled();
    expect(f.sqlLog).toHaveLength(1);
  });

  it("rolls back callback side effects and retains exact draft so a retry can succeed", async () => {
    const f = fakePool([
      { ...base, answers: '[{"questionId":1,"responseText":"retain"}]' },
    ]);
    await expect(
      finalizeAcademyAssessmentDraft({
        ...finalArgs(),
        commitAttempt: async connection => {
          await connection.execute(
            "INSERT INTO fake_attempts (id) VALUES (?)",
            [77]
          );
          throw new Error("callback failed");
        },
      })
    ).rejects.toThrow("callback failed");
    expect(f.attempts()).toEqual([]);
    expect(f.rows()[0]).toMatchObject({
      status: "active",
      revision: 0,
      submittedAttemptId: null,
    });
    expect(f.rows()[0].answers).toContain("retain");
    expect(f.connections[0].rollback).toHaveBeenCalledOnce();
    await expect(
      finalizeAcademyAssessmentDraft(finalArgs())
    ).resolves.toMatchObject({ attemptId: 77, alreadySubmitted: false });
  });

  it("rejects invalid attempt IDs and rolls back without marking the draft submitted", async () => {
    for (const attemptId of [0, -1, 1.5, NaN, MAX_ACADEMY_DRAFT_REVISION + 1]) {
      const f = fakePool();
      await expect(
        finalizeAcademyAssessmentDraft({
          ...finalArgs(),
          commitAttempt: async () => attemptId,
        })
      ).rejects.toMatchObject({ code: "SETUP_UNAVAILABLE" });
      expect(f.rows()[0].status).toBe("active");
      expect(f.connections[0].rollback).toHaveBeenCalledOnce();
    }
  });

  it("checks affectedRows CAS for save, finalize and release and rolls back attempts", async () => {
    const f = fakePool();
    f.controls.zeroUpdate = true;
    await expect(
      saveAcademyAssessmentDraft(4, uuid, 0, [])
    ).rejects.toMatchObject({ code: "STALE_REVISION" });
    await expect(
      finalizeAcademyAssessmentDraft({
        ...finalArgs(),
        commitAttempt: async c => {
          await c.execute("INSERT INTO fake_attempts (id) VALUES (?)", [77]);
          return 77;
        },
      })
    ).rejects.toMatchObject({ code: "STALE_REVISION" });
    await expect(releaseAcademyAssessmentDraft(4, uuid)).rejects.toMatchObject({
      code: "STALE_REVISION",
    });
    expect(f.attempts()).toEqual([]);
    expect(f.rows()[0]).toMatchObject({ status: "active", revision: 0 });
  });

  it("rejects saves after finalization and does not alter submitted work", async () => {
    const f = fakePool();
    await finalizeAcademyAssessmentDraft(finalArgs());
    await expect(
      saveAcademyAssessmentDraft(4, uuid, 0, [{ questionId: 1 }])
    ).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(f.rows()[0]).toMatchObject({
      status: "submitted",
      submittedAttemptId: 77,
      answers: "[]",
    });
  });

  it("releases an active draft preserving work and revision, with idempotent retries", async () => {
    const f = fakePool([
      {
        ...base,
        revision: 3,
        answers: '[{"questionId":1,"responseText":"keep"}]',
      },
    ]);
    const now = new Date("2026-01-02T00:00:00Z");
    const first = await releaseAcademyAssessmentDraft(4, uuid, now);
    const second = await releaseAcademyAssessmentDraft(
      4,
      uuid,
      new Date("2026-01-03T00:00:00Z")
    );
    expect(second).toEqual(first);
    expect(first).toMatchObject({
      revision: 3,
      savedAt: now,
      answers: [{ questionId: 1, responseText: "keep" }],
    });
    expect(f.rows()[0].status).toBe("released");
    expect(
      f.sqlLog.filter(entry => entry.sql.startsWith("UPDATE"))
    ).toHaveLength(1);
  });

  it("never releases submitted drafts and never saves/finalizes released drafts", async () => {
    const f = fakePool([
      { ...base, status: "submitted", submittedAttemptId: 77 },
    ]);
    await expect(releaseAcademyAssessmentDraft(4, uuid)).rejects.toMatchObject({
      code: "INVALID_STATE",
    });
    expect(f.rows()[0].submittedAttemptId).toBe(77);
    expect(f.rows()[0].status).toBe("submitted");
    fakePool([{ ...base, status: "released" }]);
    await expect(
      saveAcademyAssessmentDraft(4, uuid, 0, [])
    ).rejects.toMatchObject({ code: "INVALID_STATE" });
    await expect(
      finalizeAcademyAssessmentDraft(finalArgs())
    ).rejects.toMatchObject({ code: "INVALID_STATE" });
  });

  it("preserves the original transaction error even if rollback fails, and releases", async () => {
    const f = fakePool();
    f.controls.fail = new Error("original SQL failure");
    f.controls.failures = 1;
    f.controls.rollbackFailure = true;
    await expect(saveAcademyAssessmentDraft(4, uuid, 0, [])).rejects.toThrow(
      "original SQL failure"
    );
    expect(f.connections[0].release).toHaveBeenCalledOnce();
  });

  it("archives the current locked answers and revision on the release connection before updating", async () => {
    const f = fakePool();
    const earlier = await getAcademyAssessmentDraftState(4);
    const answers = [{ questionId: 1, responseText: "  latest work\n " }];
    const savedAt = new Date("2026-01-02T00:00:00Z");
    const releasedAt = new Date("2026-01-03T00:00:00Z");
    await saveAcademyAssessmentDraft(4, uuid, 0, answers, savedAt);
    const archive = vi.fn(async (connection: DraftConnection, row: AcademyAssessmentDraftRow) => {
      expect(connection).toBe(f.connections[1]);
      expect(f.connections[1].beginTransaction).toHaveBeenCalledOnce();
      expect(f.connections[1].commit).not.toHaveBeenCalled();
      expect(f.connections[1].execute.mock.calls).toHaveLength(1);
      expect(f.connections[1].execute.mock.calls[0][0]).toContain("FOR UPDATE");
      expect(row).toEqual({
        draftId: uuid,
        enrollmentId: 4,
        lessonId: 8,
        revision: 1,
        status: "active",
        answers,
        startedAt: instant,
        savedAt,
        submittedAttemptId: null,
      });
      expect(earlier.row!.revision).toBe(0);
      expect(earlier.row!.answers).toEqual([]);
      expect(f.rows()[0].status).toBe("active");
      await connection.execute(
        "INSERT INTO fake_archives (draftId, revision, answers) VALUES (?, ?, ?)",
        [row.draftId, row.revision, JSON.stringify(row.answers)]
      );
      expect(f.archives()).toEqual([]);
    });
    const released = await releaseAcademyAssessmentDraft(
      4,
      uuid,
      releasedAt,
      archive
    );
    expect(archive).toHaveBeenCalledOnce();
    expect(released).toMatchObject({ revision: 1, answers, savedAt: releasedAt });
    expect(f.connections[1].commit).toHaveBeenCalledOnce();
    expect(f.connections[1].release).toHaveBeenCalledOnce();
    expect(f.connections[1].execute.mock.calls[1][0]).toContain("fake_archives");
    expect(f.connections[1].execute.mock.calls[2][0]).toContain(
      "SET status = 'released'"
    );
    await startAcademyAssessmentDraft(4, 9, releasedAt);
    expect(f.rows()[0]).toMatchObject({ status: "active", revision: 0, answers: "[]" });
    expect(f.rows()[0].draftId).not.toBe(uuid);
    expect(f.archives()).toEqual([[uuid, 1, JSON.stringify(answers)]]);
  });

  it("rolls back failed release archival and leaves the active answers and revision unchanged", async () => {
    const original = {
      ...base,
      revision: 3,
      answers: '[{"questionId":1,"responseText":"retain exact work"}]',
    };
    const f = fakePool([original]);
    const error = new Error("archive insert failed");
    const archive = vi.fn(async (connection: DraftConnection, row: AcademyAssessmentDraftRow) => {
      await connection.execute(
        "INSERT INTO fake_archives (draftId, revision, answers) VALUES (?, ?, ?)",
        [row.draftId, row.revision, JSON.stringify(row.answers)]
      );
      throw error;
    });
    await expect(
      releaseAcademyAssessmentDraft(4, uuid, instant, archive)
    ).rejects.toBe(error);
    expect(archive).toHaveBeenCalledOnce();
    expect(f.archives()).toEqual([]);
    expect(f.rows()).toEqual([original]);
    expect(f.sqlLog.some(entry => entry.sql.startsWith("UPDATE"))).toBe(false);
    expect(f.connections[0].rollback).toHaveBeenCalledOnce();
    expect(f.connections[0].commit).not.toHaveBeenCalled();
    expect(f.connections[0].release).toHaveBeenCalledOnce();
    await expect(
      saveAcademyAssessmentDraft(4, uuid, 3, [
        { questionId: 1, responseText: "work after failed archive" },
      ])
    ).resolves.toMatchObject({ revision: 4 });
  });

  it("archives once for concurrent duplicate releases and never again on released retries", async () => {
    const f = fakePool();
    const archive = vi.fn(async (connection: DraftConnection, row: AcademyAssessmentDraftRow) => {
      await Promise.resolve();
      await connection.execute(
        "INSERT INTO fake_archives (draftId, revision, answers) VALUES (?, ?, ?)",
        [row.draftId, row.revision, JSON.stringify(row.answers)]
      );
    });
    const [first, duplicateRelease] = await Promise.all([
      releaseAcademyAssessmentDraft(4, uuid, instant, archive),
      releaseAcademyAssessmentDraft(4, uuid, instant, archive),
    ]);
    const retry = await releaseAcademyAssessmentDraft(
      4,
      uuid,
      new Date("2026-01-04T00:00:00Z"),
      archive
    );
    expect(duplicateRelease).toEqual(first);
    expect(retry).toEqual(first);
    expect(archive).toHaveBeenCalledOnce();
    expect(f.archives()).toEqual([[uuid, 0, "[]"]]);
    expect(f.rows()[0].status).toBe("released");
    expect(f.sqlLog.filter(entry => entry.sql.startsWith("UPDATE"))).toHaveLength(1);
    expect(f.connections).toHaveLength(3);
    expect(f.connections.every(c => c.commit.mock.calls.length === 1)).toBe(true);
  });

  it("holds the release row lock during archival so a concurrent save cannot interleave", async () => {
    const answers = [{ questionId: 1, responseText: "locked work" }];
    const f = fakePool([{ ...base, revision: 2, answers: JSON.stringify(answers) }]);
    let enteredArchive!: () => void;
    let finishArchive!: () => void;
    let requestedSaveLock!: () => void;
    const archiveEntered = new Promise<void>(resolve => { enteredArchive = resolve; });
    const archiveGate = new Promise<void>(resolve => { finishArchive = resolve; });
    const saveLockRequested = new Promise<void>(resolve => { requestedSaveLock = resolve; });
    let saveSettled = false;
    const archive = vi.fn(async (connection: DraftConnection, row: AcademyAssessmentDraftRow) => {
      enteredArchive();
      await archiveGate;
      expect(row).toMatchObject({ status: "active", revision: 2, answers });
      expect(saveSettled).toBe(false);
      await connection.execute(
        "INSERT INTO fake_archives (draftId, revision, answers) VALUES (?, ?, ?)",
        [row.draftId, row.revision, JSON.stringify(row.answers)]
      );
    });
    const releasing = releaseAcademyAssessmentDraft(4, uuid, instant, archive);
    await archiveEntered;
    f.controls.onSelect = requestedSaveLock;
    const saving = saveAcademyAssessmentDraft(4, uuid, 2, [
      { questionId: 1, responseText: "must not interleave" },
    ]).finally(() => { saveSettled = true; });
    const rejectedSave = expect(saving).rejects.toMatchObject({ code: "INVALID_STATE" });
    try {
      await saveLockRequested;
      expect(f.connections).toHaveLength(2);
      expect(f.connections[1].execute.mock.calls[0][0]).toContain("FOR UPDATE");
      expect(saveSettled).toBe(false);
      expect(f.rows()[0]).toMatchObject({ status: "active", revision: 2, answers: JSON.stringify(answers) });
      expect(f.sqlLog.some(entry => entry.sql.startsWith("UPDATE"))).toBe(false);
      expect(f.archives()).toEqual([]);
      expect(f.connections[0].commit).not.toHaveBeenCalled();
    } finally {
      finishArchive();
    }
    await expect(releasing).resolves.toMatchObject({ revision: 2, answers });
    await rejectedSave;
    expect(archive).toHaveBeenCalledOnce();
    expect(f.archives()).toEqual([[uuid, 2, JSON.stringify(answers)]]);
    expect(f.rows()[0]).toMatchObject({ status: "released", revision: 2, answers: JSON.stringify(answers) });
    expect(f.sqlLog.some(entry => entry.sql.includes("SET answers = ?"))).toBe(false);
    expect(f.connections[0].commit).toHaveBeenCalledOnce();
    expect(f.connections[1].rollback).toHaveBeenCalledOnce();
  });
});
