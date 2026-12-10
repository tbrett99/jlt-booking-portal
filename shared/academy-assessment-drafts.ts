export type AcademyAssessmentDraftStatus = "active" | "submitted" | "released";

export type AcademyAssessmentDraftAnswer = {
  questionId: number;
  selectedIndex?: number | null;
  responseText?: string | null;
};

export type AcademyAssessmentDraft = {
  draftId: string;
  lessonId: number;
  revision: number;
  answers: AcademyAssessmentDraftAnswer[];
  startedAt: Date;
  savedAt: Date;
};

export type AcademyAssessmentDraftRow = AcademyAssessmentDraft & {
  enrollmentId: number;
  status: AcademyAssessmentDraftStatus;
  submittedAttemptId: number | null;
};

export const MAX_DRAFT_WRITTEN_CHARS = 20_000;

export class AcademyDraftValidationError extends Error {
  readonly code = "INVALID_DRAFT_ANSWERS" as const;
  constructor(message = "Draft answers are invalid") {
    super(message);
    this.name = "AcademyDraftValidationError";
  }
}

function validNullableNumber(
  value: unknown
): value is number | null | undefined {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      value <= 2_147_483_647)
  );
}

export function normalizeAcademyDraftAnswers(
  value: unknown
): AcademyAssessmentDraftAnswer[] {
  if (!Array.isArray(value))
    throw new AcademyDraftValidationError("Answers must be an array");
  const seen = new Set<number>();
  const answers = Array.from(value, item => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new AcademyDraftValidationError("Each answer must be an object");
    const answer = item as Record<string, unknown>;
    const questionId = answer.questionId;
    if (
      typeof questionId !== "number" ||
      !Number.isSafeInteger(questionId) ||
      questionId <= 0 ||
      questionId > 2_147_483_647 ||
      seen.has(questionId)
    ) {
      throw new AcademyDraftValidationError(
        "Question IDs must be unique positive integers"
      );
    }
    seen.add(questionId);
    const selectedIndex = answer.selectedIndex;
    const responseText = answer.responseText;
    if (!validNullableNumber(selectedIndex))
      throw new AcademyDraftValidationError(
        "Selected indexes must be nonnegative integers or null"
      );
    if (
      responseText !== undefined &&
      responseText !== null &&
      typeof responseText !== "string"
    ) {
      throw new AcademyDraftValidationError(
        "Written responses must be strings or null"
      );
    }
    if (
      typeof responseText === "string" &&
      responseText.length > MAX_DRAFT_WRITTEN_CHARS
    ) {
      throw new AcademyDraftValidationError(
        "Written responses exceed the maximum size"
      );
    }
    const normalized: AcademyAssessmentDraftAnswer = { questionId };
    if (selectedIndex !== undefined) normalized.selectedIndex = selectedIndex;
    if (responseText !== undefined) normalized.responseText = responseText;
    return normalized;
  });
  return answers.sort((a, b) => a.questionId - b.questionId);
}

export function sameAcademyDraftAnswers(a: unknown, b: unknown): boolean {
  try {
    return (
      JSON.stringify(normalizeAcademyDraftAnswers(a)) ===
      JSON.stringify(normalizeAcademyDraftAnswers(b))
    );
  } catch {
    return false;
  }
}

export function academyDraftDto(
  row: Pick<
    AcademyAssessmentDraftRow,
    "draftId" | "lessonId" | "revision" | "answers" | "startedAt" | "savedAt"
  >
): AcademyAssessmentDraft {
  return {
    draftId: row.draftId,
    lessonId: row.lessonId,
    revision: row.revision,
    answers: normalizeAcademyDraftAnswers(row.answers),
    startedAt: new Date(row.startedAt),
    savedAt: new Date(row.savedAt),
  };
}

/** Safe pending-state projection: callers may use this without exposing answer content. */
export function redactPendingAcademyDraft(
  row: Pick<
    AcademyAssessmentDraftRow,
    "draftId" | "lessonId" | "revision" | "startedAt" | "savedAt" | "status"
  >
) {
  return {
    draftId: row.draftId,
    lessonId: row.lessonId,
    revision: row.revision,
    startedAt: new Date(row.startedAt),
    savedAt: new Date(row.savedAt),
    status: row.status,
  };
}
