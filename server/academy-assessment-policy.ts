import { TRPCError } from "@trpc/server";
import {
  AcademyDraftStoreError,
  getAcademyAssessmentDraftState,
} from "./academy-assessment-drafts";
import {
  normalizeAcademyDraftAnswers,
  type AcademyAssessmentDraftAnswer,
} from "../shared/academy-assessment-drafts";

export const ACTIVE_ASSESSMENT_MESSAGE =
  "Resume and submit your unfinished assessment before returning to this course's lessons.";

export function throwAcademyDraftError(error: unknown): never {
  if (error instanceof AcademyDraftStoreError) {
    const code =
      error.code === "INVALID_INPUT"
        ? "BAD_REQUEST"
        : error.code === "CONFLICT" ||
            error.code === "STALE_REVISION" ||
            error.code === "INVALID_STATE"
          ? "CONFLICT"
          : error.code === "NOT_FOUND"
            ? "NOT_FOUND"
            : "PRECONDITION_FAILED";
    throw new TRPCError({ code, message: error.message });
  }
  if (error instanceof TRPCError) throw error;
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message:
      "Your assessment save could not be confirmed. Your existing saved work has been retained. Please retry.",
  });
}

export async function readAcademyAssessmentDraftState(enrollmentId: number) {
  try {
    return await getAcademyAssessmentDraftState(enrollmentId);
  } catch (error) {
    throwAcademyDraftError(error);
  }
}

export function validateAcademyPartialAnswers(
  value: AcademyAssessmentDraftAnswer[],
  questions: Array<{
    id: number;
    questionType: string;
    answerOptions: unknown;
    maxWords: number;
  }>
) {
  let answers: AcademyAssessmentDraftAnswer[];
  try {
    answers = normalizeAcademyDraftAnswers(value);
  } catch {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Assessment draft answers are invalid.",
    });
  }
  const known = new Map(questions.map(question => [question.id, question]));
  for (const answer of answers) {
    const question = known.get(answer.questionId);
    if (!question)
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "The assessment questions have changed. Reload your assessment; your saved work has been retained.",
      });
    if (question.questionType === "free_text") {
      if (answer.selectedIndex != null)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "A written answer cannot contain a selected option.",
        });
      const text = answer.responseText ?? "";
      const words = text.trim() ? text.trim().split(/\s+/).length : 0;
      if (words > question.maxWords)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Written responses must be ${question.maxWords} words or fewer`,
        });
    } else {
      if (answer.responseText != null && answer.responseText !== "")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "A multiple-choice answer cannot contain written text.",
        });
      const options =
        typeof question.answerOptions === "string"
          ? JSON.parse(question.answerOptions)
          : question.answerOptions;
      if (
        answer.selectedIndex != null &&
        (!Array.isArray(options) || answer.selectedIndex >= options.length)
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Choose a valid assessment answer.",
        });
    }
  }
  return answers;
}

/** Remove material at the source, not merely its links in the learner UI. */
export function restrictAcademyLessonForDraft<
  T extends {
    id: number;
    summary?: unknown;
    contentHtml?: unknown;
    videoUrl?: unknown;
    attachmentUrl?: unknown;
    attachmentKey?: unknown;
    attachmentName?: unknown;
    embedPdf?: unknown;
    assessmentTemplateName?: unknown;
    assessmentTemplateMimeType?: unknown;
    assessmentTemplateSize?: unknown;
    hasAssessmentTemplate?: unknown;
    locked: boolean;
    lockedReason: string;
    questions: unknown[];
    attempts: unknown[];
    progress: unknown;
  },
>(lesson: T, draft: { lessonId: number } | null): T {
  if (!draft) return lesson;
  const active = lesson.id === draft.lessonId;
  return {
    ...lesson,
    summary:
      "Lesson material is unavailable while your assessment is unfinished.",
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
    locked: !active,
    lockedReason: ACTIVE_ASSESSMENT_MESSAGE,
    questions: active ? lesson.questions : [],
    attempts: active ? lesson.attempts : [],
    progress: active ? lesson.progress : null,
  };
}
