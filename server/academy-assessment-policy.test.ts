import { describe, expect, it } from "vitest";
import { TRPCError } from "@trpc/server";
import { AcademyDraftStoreError } from "./academy-assessment-drafts";
import {
  ACTIVE_ASSESSMENT_MESSAGE,
  restrictAcademyLessonForDraft,
  throwAcademyDraftError,
  validateAcademyPartialAnswers,
} from "./academy-assessment-policy";

const written = {
  id: 1,
  questionType: "free_text",
  answerOptions: [],
  maxWords: 3,
};
const automatic = {
  id: 2,
  questionType: "multiple_choice",
  answerOptions: ["a", "b"],
  maxWords: 3,
};
const lesson = {
  id: 1,
  title: "Lesson",
  summary: "private summary",
  contentHtml: "private content",
  videoUrl: "https://private.video",
  attachmentUrl: "https://private.file",
  attachmentKey: "private/key",
  attachmentName: "private.pdf",
  embedPdf: true,
  assessmentTemplateName: "private template",
  assessmentTemplateMimeType: "application/pdf",
  assessmentTemplateSize: 20,
  hasAssessmentTemplate: true,
  locked: false,
  lockedReason: "",
  questions: [{ prompt: "question" }],
  attempts: [{ answers: "prior work" }],
  progress: { completedAt: null },
};

describe("Academy draft policy", () => {
  it("leaves normal lessons unchanged before an assessment starts", () => {
    expect(restrictAcademyLessonForDraft(lesson, null)).toBe(lesson);
  });
  it("removes all material even from the active assessment lesson", () => {
    const result = restrictAcademyLessonForDraft(lesson, { lessonId: 1 });
    expect(result).toMatchObject({
      contentHtml: null,
      videoUrl: null,
      attachmentUrl: null,
      attachmentKey: null,
      attachmentName: null,
      embedPdf: false,
      assessmentTemplateName: null,
      assessmentTemplateMimeType: null,
      assessmentTemplateSize: null,
      hasAssessmentTemplate: false,
      locked: false,
    });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(result.questions).toEqual(lesson.questions);
    expect(result.progress).toEqual(lesson.progress);
  });
  it("conceals question, answer and progress history on other lessons while locked", () => {
    const result = restrictAcademyLessonForDraft(lesson, { lessonId: 2 });
    expect(result).toMatchObject({
      locked: true,
      lockedReason: ACTIVE_ASSESSMENT_MESSAGE,
      questions: [],
      attempts: [],
      progress: null,
    });
  });
  it.each(["", "   ", "  two words \n"])(
    "retains incomplete written work exactly: %j",
    responseText => {
      const answer = { questionId: 1, responseText };
      expect(validateAcademyPartialAnswers([answer], [written])).toEqual([
        answer,
      ]);
    }
  );
  it("rejects excessive words without trimming or silently truncating them", () => {
    expect(() =>
      validateAcademyPartialAnswers(
        [{ questionId: 1, responseText: "one two three four" }],
        [written]
      )
    ).toThrow("3 words or fewer");
  });
  it("rejects duplicate questions", () => {
    expect(() =>
      validateAcademyPartialAnswers(
        [{ questionId: 1 }, { questionId: 1 }],
        [written]
      )
    ).toThrow("invalid");
  });
  it("reports changed question IDs as a recoverable conflict", () => {
    try {
      validateAcademyPartialAnswers([{ questionId: 9 }], [written]);
      throw Error("expected failure");
    } catch (error) {
      expect(error).toMatchObject({ code: "CONFLICT" });
    }
  });
  it.each([0, 1, null, undefined])(
    "accepts partial valid multiple-choice values %j",
    selectedIndex => {
      expect(
        validateAcademyPartialAnswers(
          [{ questionId: 2, selectedIndex }],
          [automatic]
        )
      ).toEqual([{ questionId: 2, selectedIndex }]);
    }
  );
  it("rejects an option outside the current question", () => {
    expect(() =>
      validateAcademyPartialAnswers(
        [{ questionId: 2, selectedIndex: 2 }],
        [automatic]
      )
    ).toThrow("valid assessment answer");
  });
  it("rejects a selected option on a written question", () => {
    expect(() =>
      validateAcademyPartialAnswers(
        [{ questionId: 1, selectedIndex: 0 }],
        [written]
      )
    ).toThrow("written answer");
  });
  it("rejects written text on a multiple-choice question", () => {
    expect(() =>
      validateAcademyPartialAnswers(
        [{ questionId: 2, responseText: "wrong type" }],
        [automatic]
      )
    ).toThrow("multiple-choice answer");
  });
  it.each(["STALE_REVISION", "CONFLICT", "INVALID_STATE"] as const)(
    "maps %s to an explicit conflict",
    code => {
      try {
        throwAcademyDraftError(
          new AcademyDraftStoreError(code, "Safe message")
        );
      } catch (error) {
        expect(error).toMatchObject({
          code: "CONFLICT",
          message: "Safe message",
        });
      }
    }
  );
  it("keeps callback validation errors intact", () => {
    const error = new TRPCError({
      code: "BAD_REQUEST",
      message: "Missing answer",
    });
    expect(() => throwAcademyDraftError(error)).toThrow(error);
  });
  it("does not expose raw SQL or secrets in unexpected draft errors", () => {
    try {
      throwAcademyDraftError(
        new Error("SQL password=synthetic-secret SELECT private")
      );
    } catch (error) {
      expect(error).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
      expect(String(error)).not.toContain("synthetic-secret");
      expect(String(error)).not.toContain("SELECT");
    }
  });
});
