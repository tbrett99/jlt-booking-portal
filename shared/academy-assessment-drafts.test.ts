import { describe, expect, it } from "vitest";
import {
  AcademyDraftValidationError,
  MAX_DRAFT_WRITTEN_CHARS,
  academyDraftDto,
  normalizeAcademyDraftAnswers,
  redactPendingAcademyDraft,
  sameAcademyDraftAnswers,
} from "./academy-assessment-drafts";

describe("academy assessment draft helpers", () => {
  it("canonicalizes by question id without trimming written work or mutating input", () => {
    const input = [
      { questionId: 9, responseText: "  unfinished work\n  " },
      { questionId: 2, selectedIndex: 1, secret: "not a DTO field" },
    ];
    expect(normalizeAcademyDraftAnswers(input)).toEqual([
      { questionId: 2, selectedIndex: 1 },
      { questionId: 9, responseText: "  unfinished work\n  " },
    ]);
    expect(input[0].questionId).toBe(9);
  });

  it("allows empty, absent, null and whitespace-only answers and exact max writing", () => {
    expect(normalizeAcademyDraftAnswers([])).toEqual([]);
    expect(
      normalizeAcademyDraftAnswers([
        { questionId: 1, responseText: "" },
        { questionId: 2, responseText: null, selectedIndex: null },
        { questionId: 3 },
        { questionId: 4, responseText: " \n " },
        { questionId: 5, responseText: "x".repeat(MAX_DRAFT_WRITTEN_CHARS) },
      ])
    ).toHaveLength(5);
  });

  it("rejects non-array, sparse, array-shaped and malformed answer inputs", () => {
    const arrayAnswer = Object.assign([], { questionId: 1 });
    for (const value of [
      null,
      {},
      "[]",
      [null],
      [1],
      [arrayAnswer],
      Array(1),
      [{ questionId: 1, responseText: 5 }],
      [{ questionId: 1 }, { questionId: 1 }],
      [
        {
          questionId: 1,
          responseText: "x".repeat(MAX_DRAFT_WRITTEN_CHARS + 1),
        },
      ],
    ]) {
      expect(() => normalizeAcademyDraftAnswers(value)).toThrow(
        AcademyDraftValidationError
      );
    }
  });

  it("rejects invalid IDs and indexes including unsafe integers independently", () => {
    for (const questionId of [
      undefined,
      "1",
      0,
      -1,
      0.5,
      NaN,
      Infinity,
      2_147_483_648,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() => normalizeAcademyDraftAnswers([{ questionId }])).toThrow(
        AcademyDraftValidationError
      );
    }
    for (const selectedIndex of [
      "1",
      -1,
      0.5,
      NaN,
      Infinity,
      2_147_483_648,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() =>
        normalizeAcademyDraftAnswers([{ questionId: 1, selectedIndex }])
      ).toThrow(AcademyDraftValidationError);
    }
    expect(
      normalizeAcademyDraftAnswers([
        { questionId: 2_147_483_647, selectedIndex: 0 },
      ])
    ).toEqual([{ questionId: 2_147_483_647, selectedIndex: 0 }]);
  });

  it("compares canonical answers while preserving exact text and null/absent distinctions", () => {
    expect(
      sameAcademyDraftAnswers(
        [
          { questionId: 2, responseText: "a" },
          { questionId: 1, selectedIndex: null },
        ],
        [
          { questionId: 1, selectedIndex: null },
          { questionId: 2, responseText: "a" },
        ]
      )
    ).toBe(true);
    expect(
      sameAcademyDraftAnswers(
        [{ questionId: 1, responseText: "a" }],
        [{ questionId: 1, responseText: " a" }]
      )
    ).toBe(false);
    expect(
      sameAcademyDraftAnswers(
        [{ questionId: 1 }],
        [{ questionId: 1, selectedIndex: null }]
      )
    ).toBe(false);
    expect(
      sameAcademyDraftAnswers(
        [{ questionId: 1 }, { questionId: 1 }],
        [{ questionId: 1 }]
      )
    ).toBe(false);
  });

  it("projects DTOs without ownership/status/attempt IDs and redacts all answer content", () => {
    const row = {
      draftId: "uuid",
      enrollmentId: 4,
      lessonId: 8,
      revision: 1,
      status: "active" as const,
      submittedAttemptId: 77,
      startedAt: new Date("2026-01-01"),
      savedAt: new Date("2026-01-02"),
      answers: [{ questionId: 1, responseText: "sensitive", selectedIndex: 0 }],
    };
    const dto = academyDraftDto(row);
    expect(Object.keys(dto).sort()).toEqual(
      [
        "answers",
        "draftId",
        "lessonId",
        "revision",
        "savedAt",
        "startedAt",
      ].sort()
    );
    dto.answers[0].responseText = "changed";
    expect(row.answers[0].responseText).toBe("sensitive");
    expect(dto.startedAt).not.toBe(row.startedAt);
    const pending = redactPendingAcademyDraft(row);
    expect(Object.keys(pending).sort()).toEqual(
      [
        "draftId",
        "lessonId",
        "revision",
        "savedAt",
        "startedAt",
        "status",
      ].sort()
    );
    expect(JSON.stringify(pending)).not.toContain("sensitive");
    expect(JSON.stringify(pending)).not.toContain("questionId");
  });
});
