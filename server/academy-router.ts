import { TRPCError } from "@trpc/server";
import { getAcademyAssessmentDraftState, startAcademyAssessmentDraft, saveAcademyAssessmentDraft, finalizeAcademyAssessmentDraft, releaseAcademyAssessmentDraft, type DraftConnection } from "./academy-assessment-drafts";
import { academyDraftDto, redactPendingAcademyDraft, sameAcademyDraftAnswers } from "../shared/academy-assessment-drafts";
import { readAcademyAssessmentDraftState, ACTIVE_ASSESSMENT_MESSAGE, restrictAcademyLessonForDraft, throwAcademyDraftError, validateAcademyPartialAnswers } from "./academy-assessment-policy";
import { and, asc, desc, eq, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { router, protectedProcedure } from "./_core/trpc";
import { getDb, getRawDbPool, createInAppNotification, getUpcomingAgentEvents } from "./db";
import { isReadOnlyPortalAccount } from "./read-only-account";
import { sendDirectEmail, sendSupportEmail } from "./email";
import { sdk } from "./_core/sdk";
import { assertBusinessStaffRouteAllowed, getBusinessStaffAuthority } from "./business-staff-access";
import { storagePut, storagePutEncrypted } from "./storage";
import { randomUUID } from "node:crypto";
import { assertNotSelfReview, getInstructorCourseIds, isFullAdmin, recordStaffOperation, requireInstructorCourse } from "./staff-access";
import { academyPrivateAttachmentUrl, assertAcademyImageUrls, assertAcademyLessonFiles, assertInstructorModuleReleaseWeek, rememberAcademyUpload, requireAcademyAttempt, requireAcademyLesson, requireAcademyModule, requireAcademyUploadCourse, teachingAttempt } from "./academy-staff-access";
import { instructorHtmlImageSources, sanitiseInstructorLessonHtml } from "./academy-staff-html";
import { setAcademyLessonArchived } from "./academy-lesson-archive";
import {
  academyDocumentObjectKey,
  academyDocumentMimeTypes,
  isAcademyDocumentMimeType,
  MAX_ACADEMY_DOCUMENT_BYTES,
  validateAcademyDocument,
} from "./academy-document-assessment";
import { createAcademyDocumentDownloadUrl, isCanonicalAcademyPdfAttachment, isMissingAcademyPdfColumn } from "./academy-document-download-routes";
import {
  academyAccess,
  academyAssessmentAttempts,
  academyAssessmentResponses,
  academyAssessmentQuestionResets,
  academyAuditLog,
  academyCourses,
  academyEmailAlertDeliveries,
  academyEmailAlerts,
  academyEnrollments,
  academyLessonProgress,
  academyLessons,
  academyModules,
  academyQuestions,
  adminOnboardingChecklist,
  agentCrmProfiles,
  staffAcademyUploads,
  staffAccessAudit,
  users,
} from "../drizzle/schema";
import { getAccreditationEligibility, safeHttpsUrl, summariseAcademyProgress } from "../shared/academy-utils";
import { MAX_ACADEMY_ASSESSMENT_QUESTIONS, parseMultipleChoiceQuizCsv, QuizCsvImportError } from "../shared/academy-quiz-csv";
import { buildAcademyLearningPath } from "../shared/academy-learning-path";
import { getActionableAcademyFeedbackAttempts } from "../shared/academy-feedback-state";
import { assignAcceleratorEntryActions, releaseAvailableJourneyActions } from "./agent-development-router";
import { ACCELERATOR_JOURNEY_WEEKS, acceleratorWeekReleaseLabel, isAcceleratorWeekAvailable } from "./academy-journey";
import { assertExclusiveAcademyCourseDesignation, firstClassModuleRelease, isFirstClassRecap } from "../shared/academy-first-class";
import { hasCurrentFirstClassMembership, requireFirstClassCourseMembership } from "./academy-first-class-access";
import { convertFirstClassCourseResources, lockAcademyCourse, type AcademyTransaction } from "./academy-first-class-conversion";
import { isPublishedSocialMediaAcademy, SOCIAL_MEDIA_ACADEMY_COURSE_ID } from "../shared/academy-social-media";
import { readFirstClassTrainingUnlock, resolveFirstClassTrainingEnrollment, unlockFirstClassTraining, unlockTrainingInput } from "./academy-training-unlock";
import { ensureSocialMediaAcademyEnrollment, hasSocialMediaAcademyAccess } from "./academy-social-media";
import {
  getAcademyMigrationStageReviewCategory,
  getBulkAcademyMigrationDisposition,
  normaliseAcademyTrainingStage,
} from "./academy-bulk-migration";
import {
  ACADEMY_ALERT_EVENTS,
  academyAlertAllowsModuleScope,
  academyAlertTemplateHint,
  dispatchAcademyEmailAlerts,
  hasActiveAcademySupportAlert,
} from "./academy-email-alerts";
import {
  ACADEMY_AI_MARKING_MODEL,
  ACADEMY_AI_REVIEW_AUDIT_ACTION,
  buildAcademyAiMarkingPrompt,
  parseAcademyAiMarkingAuditMetadata,
  parseAcademyAiMarkingResponse,
  splitAcademyAiMarkingQuestions,
} from "./academy-ai-marking";

const adminProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (ctx.user.role !== "admin" && ctx.user.role !== "super_admin") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Admin access required" });
  }
  return next({ ctx });
});

// Capability checks stay per procedure. This wrapper only prevents unexpected
// database/provider failures exposing SQL or private parameters to staff.
const instructorProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  const result = await next({ ctx });
  if (!isFullAdmin(ctx.user) && !result.ok && result.error.code === "INTERNAL_SERVER_ERROR") {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The Academy operation is temporarily unavailable. Please retry or contact support." });
  }
  return result;
});

const MAX_QUESTION_ATTEMPTS = 3;
const AUTOMATIC_ASSESSMENT_PASS_MARK = 100;
const DEFAULT_WRITTEN_ASSESSMENT_PASS_MARK = 90;
const WRITTEN_ANSWER_INTERVENTION_MARK = 70;

const courseInput = z.object({
  id: z.number().int().positive().optional(),
  title: z.string().trim().min(2).max(255),
  summary: z.string().trim().max(10_000).nullable().optional(),
  coverImageUrl: z.string().trim().url().max(10_000).nullable().optional(),
  isCoreAcademy: z.boolean().default(false),
  isAcceleratorJourney: z.boolean().default(false),
  // Older editors omit this field: preserve existing designation on updates.
  isFirstClassTraining: z.boolean().optional(),
  estimatedMinutes: z.number().int().min(0).max(10_000).default(0),
});

const lessonInput = z.object({
  id: z.number().int().positive().optional(),
  moduleId: z.number().int().positive(),
  title: z.string().trim().min(2).max(255),
  summary: z.string().trim().max(10_000).nullable().optional(),
  contentHtml: z.string().max(500_000).nullable().optional(),
  videoUrl: z.string().trim().max(1200).nullable().optional(),
  // Preserve Loom's timestamp lines exactly. This private field is never sent
  // to agents; it will form a cited Academy knowledge source for the chatbot.
  videoTranscript: z.string().max(1_000_000).nullable().optional(),
  attachmentUrl: z.string().trim().max(10_000).nullable().optional(),
  attachmentKey: z.string().trim().max(600).nullable().optional(),
  attachmentName: z.string().trim().max(255).nullable().optional(),
  // Omission by older clients preserves an existing opt-in, not a reset.
  embedPdf: z.boolean().optional(),
  estimatedMinutes: z.number().int().min(1).max(1_440).default(5),
  isRequired: z.boolean().default(true),
  requiresAcknowledgement: z.boolean().default(false),
  requiresAssessment: z.boolean().default(false),
  assessmentMode: z.enum(["quiz", "document_upload"]).default("quiz"),
  assessmentTemplateKey: z.string().trim().max(600).nullable().optional(),
  assessmentTemplateName: z.string().trim().max(255).nullable().optional(),
  assessmentTemplateMimeType: z.union([z.enum(academyDocumentMimeTypes), z.literal("").transform(() => null)]).nullable().optional(),
  assessmentTemplateSize: z.union([z.number().int().positive().max(MAX_ACADEMY_DOCUMENT_BYTES), z.literal("").transform(() => null)]).nullable().optional(),
  // Written assessments use this overall pass mark. Automatic multiple-choice
  // checks deliberately remain 100% mastery-based.
  assessmentPassMark: z.number().int().min(1).max(100).default(DEFAULT_WRITTEN_ASSESSMENT_PASS_MARK),
});

function normaliseOptionalText(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Validate configured teaching files without fetching, rewriting or deleting
 * storage objects. A course flag cannot make a historical public URL private.
 * External video embeds and public catalog/content images are not attachments. */
async function assertFirstClassTeachingAttachment(courseId: number, resource: {
  attachmentUrl?: string | null; attachmentKey?: string | null;
}, connection?: Pick<AcademyTransaction, "select">) {
  const key = normaliseOptionalText(resource.attachmentKey);
  const url = normaliseOptionalText(resource.attachmentUrl);
  if (!key && !url) return; // Removing old resources permits designation first.
  const invalid = () => new TRPCError({
    code: "BAD_REQUEST",
    message: "First Class teaching resources must use a private Academy upload for this course. Remove the old teaching resource and save the lesson, save the First Class designation, then re-upload and attach it through the private First Class upload path. Historical public URLs are not revoked or deleted by removing their lesson references.",
  });
  if (!key || url !== academyPrivateAttachmentUrl(key)
    || !/^academy\/[1-9]\d*\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}-[a-z0-9._-]+$/i.test(key)) throw invalid();
  const db = connection ?? await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const query = db.select({ objectKey: staffAcademyUploads.objectKey, courseId: staffAcademyUploads.courseId, kind: staffAcademyUploads.kind })
    .from(staffAcademyUploads).where(and(
      eq(staffAcademyUploads.objectKey, key), eq(staffAcademyUploads.courseId, courseId), eq(staffAcademyUploads.kind, "attachment"),
    )).limit(1);
  const [upload] = await (connection ? query.for("update") : query);
  if (!upload || upload.objectKey !== key || upload.courseId !== courseId || upload.kind !== "attachment") throw invalid();
}

/** Repeat instructor file authority against the locked current lesson, using
 * only the transaction connection. An early editor read cannot grant authority
 * over a file that was replaced while this request was awaiting other work. */
async function assertLockedInstructorLessonFiles(tx: AcademyTransaction, user: typeof users.$inferSelect, courseId: number,
  input: { attachmentKey?: string | null; attachmentUrl?: string | null; assessmentTemplateKey?: string | null; contentHtml?: string | null },
  existing?: { attachmentKey?: string | null; attachmentUrl?: string | null; assessmentTemplateKey?: string | null; contentHtml?: string | null }) {
  if (isFullAdmin(user)) return;
  const forbidden = (message: string) => new TRPCError({ code: "FORBIDDEN", message });
  for (const [kind, key, old] of [
    ["attachment", input.attachmentKey, existing?.attachmentKey],
    ["document_template", input.assessmentTemplateKey, existing?.assessmentTemplateKey],
  ] as const) {
    if (!key || key === old) continue;
    const [upload] = await tx.select().from(staffAcademyUploads).where(and(
      eq(staffAcademyUploads.userId, user.id), eq(staffAcademyUploads.courseId, courseId),
      eq(staffAcademyUploads.kind, kind), eq(staffAcademyUploads.objectKey, key),
    )).limit(1).for("update");
    if (!upload) throw forbidden("Use this lesson's current file or your own upload for this course");
  }
  if (input.attachmentUrl) {
    if (!(input.attachmentKey === existing?.attachmentKey && input.attachmentUrl === existing?.attachmentUrl)
      && !(input.attachmentKey && input.attachmentUrl === academyPrivateAttachmentUrl(input.attachmentKey))) throw forbidden("Attachment URL must match this lesson's file or its scoped upload");
  } else if (input.attachmentKey) throw forbidden("Attachment key requires its matching authorized download URL");
  const oldUrls = instructorHtmlImageSources(existing?.contentHtml);
  const newUrls = instructorHtmlImageSources(input.contentHtml).filter(url => !oldUrls.includes(url));
  const base = process.env.S3_PUBLIC_URL?.replace(/\/+$/, "");
  if (newUrls.length) {
    if (!base || newUrls.some(url => !url.startsWith(`${base}/`))) throw forbidden("Use an image uploaded for this course");
    const keys = newUrls.map(url => url.slice(base.length + 1));
    const uploads = await tx.select().from(staffAcademyUploads).where(and(
      eq(staffAcademyUploads.userId, user.id), eq(staffAcademyUploads.courseId, courseId),
      eq(staffAcademyUploads.kind, "image"), inArray(staffAcademyUploads.objectKey, keys),
    )).for("update");
    if (keys.some(key => !uploads.some(upload => upload.objectKey === key))) throw forbidden("Use an image uploaded for this course");
  }
}

/** Keep instructor audit failure fail-closed, on the same transaction as content.
 * Global staff auditing remains unchanged for unrelated routes. */
async function recordLockedAcademyStaffOperation(tx: AcademyTransaction, user: typeof users.$inferSelect, action: string, metadata: Record<string, unknown>) {
  if (isFullAdmin(user)) return;
  try {
    await tx.insert(staffAccessAudit).values({ actorId: user.id, targetUserId: user.id, action, metadata });
  } catch {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Staff audit storage unavailable" });
  }
}

/** mysql2 native prepared execution on Drizzle's *transaction* connection.
 * Keep TiDB's explicit-column INSERT and transcript fallback without obtaining
 * the global pool (which would silently escape the course-row lock). Fail closed
 * if the adapter is not the configured mysql2 transactional adapter. */
function academyTransactionPreparedConnection(tx: AcademyTransaction) {
  const connection = (tx as unknown as { session: { client: Pick<import("mysql2/promise").PoolConnection, "execute"> } }).session?.client;
  if (!connection || typeof connection.execute !== "function") throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Academy transactional storage is unavailable" });
  return connection;
}

/** No template is a valid upload-only assessment, not an incomplete template.
 * Validate the entire tuple before saving, publishing or snapshotting it. */
function optionalDocumentAssessmentTemplate(input: {
  assessmentTemplateKey?: string | null;
  assessmentTemplateName?: string | null;
  assessmentTemplateMimeType?: string | null;
  assessmentTemplateSize?: number | null;
}) {
  const template = {
    assessmentTemplateKey: normaliseOptionalText(input.assessmentTemplateKey),
    assessmentTemplateName: normaliseOptionalText(input.assessmentTemplateName),
    assessmentTemplateMimeType: normaliseOptionalText(input.assessmentTemplateMimeType),
    assessmentTemplateSize: input.assessmentTemplateSize ?? null,
  };
  if (Object.values(template).every((value) => value === null)) return template;
  const { assessmentTemplateKey: key, assessmentTemplateName: name, assessmentTemplateMimeType: mime, assessmentTemplateSize: size } = template;
  const extension = mime === "application/pdf" ? ".pdf"
    : mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ? ".docx" : ".xlsx";
  if (!key || !name || !mime || !isAcademyDocumentMimeType(mime)
    || !Number.isSafeInteger(size) || size === null || size <= 0 || size > MAX_ACADEMY_DOCUMENT_BYTES
    || !key.toLowerCase().endsWith(extension) || !name.toLowerCase().endsWith(extension)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Assessment template metadata must be either entirely empty for an upload-only assessment, or include a matching file key, name, document type and positive size (up to 10 MB).",
    });
  }
  return template;
}

function preserveOptionalTranscript(value: string | null | undefined) {
  return value?.trim() ? value : null;
}

function effectiveQuestionAllowPaste(question: { questionType: string; allowPaste?: boolean | null }) {
  return question.questionType === "free_text" && question.allowPaste === true;
}

const ACADEMY_PORTAL_URL = "https://portal.thejltgroup.co.uk";

function escapeAcademyEmailHtml(value: string | null | undefined) {
  return (value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

async function sendAcademySupportAlert(params: {
  subject: string;
  agentName: string | null;
  agentEmail: string | null;
  courseTitle: string;
  lessonTitle: string;
  detail: string;
}) {
  const agentName = escapeAcademyEmailHtml(params.agentName || "Agent");
  const agentEmail = escapeAcademyEmailHtml(params.agentEmail || "No email recorded");
  const courseTitle = escapeAcademyEmailHtml(params.courseTitle);
  const lessonTitle = escapeAcademyEmailHtml(params.lessonTitle);
  const detail = escapeAcademyEmailHtml(params.detail);
  await sendSupportEmail({
    subject: params.subject,
    html: `<h2>Academy support review needed</h2><p><strong>Agent:</strong> ${agentName} (${agentEmail})</p><p><strong>Course:</strong> ${courseTitle}<br/><strong>Lesson:</strong> ${lessonTitle}</p><p>${detail}</p><p><a href="${ACADEMY_PORTAL_URL}/admin/academy">Open Academy Manager</a></p>`,
  });
}

async function sendAcademyAgentEmail(params: {
  userId: number;
  email: string | null;
  name: string | null;
  subject: string;
  html: string;
  triggerKey: string;
}) {
  if (!params.email) return;
  await sendDirectEmail({
    toEmail: params.email,
    toName: params.name ?? "JLT Agent",
    userId: params.userId,
    subject: params.subject,
    html: params.html,
    triggerKey: params.triggerKey,
  });
}

/**
 * Migration 0157 adds private Loom transcripts. A Railway deployment can be
 * serving newer code while its additive column is still awaiting application;
 * the Academy itself must remain readable in that state. Keep the fallback
 * narrow so an unrelated database fault is never hidden.
 */
export function isMissingAcademyTranscriptColumn(error: unknown) {
  const pending: unknown[] = [error];
  const visited = new Set<unknown>();
  let sawMissingColumn = false;
  let sawTranscript = false;
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== "object" || visited.has(current)) continue;
    visited.add(current);
    const candidate = current as { code?: string; message?: string; cause?: unknown; errors?: unknown[] };
    const detail = `${candidate.code ?? ""}\n${candidate.message ?? ""}`;
    sawMissingColumn ||= candidate.code === "ER_BAD_FIELD_ERROR" || candidate.code === "ER_NO_SUCH_COLUMN" || /unknown column/i.test(detail);
    sawTranscript ||= /videoTranscript/i.test(detail);
    if (candidate.cause) pending.push(candidate.cause);
    if (Array.isArray(candidate.errors)) pending.push(...candidate.errors);
  }
  return sawMissingColumn && sawTranscript;
}

function isMissingAcademyDocumentAssessmentColumn(error: unknown) {
  const pending: unknown[] = [error];
  const visited = new Set<unknown>();
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== "object" || visited.has(current)) continue;
    visited.add(current);
    const candidate = current as { code?: string; message?: string; cause?: unknown; errors?: unknown[] };
    const detail = `${candidate.code ?? ""}\n${candidate.message ?? ""}`;
    if ((candidate.code === "ER_BAD_FIELD_ERROR" || candidate.code === "ER_NO_SUCH_COLUMN" || /unknown column/i.test(detail))
      && /assessmentMode|assessmentTemplate|submissionFile|submissionMimeType/i.test(detail)) return true;
    if (candidate.cause) pending.push(candidate.cause);
    if (Array.isArray(candidate.errors)) pending.push(...candidate.errors);
  }
  return false;
}

const legacyAcademyLessonColumns = {
  id: academyLessons.id,
  moduleId: academyLessons.moduleId,
  title: academyLessons.title,
  summary: academyLessons.summary,
  contentHtml: academyLessons.contentHtml,
  videoUrl: academyLessons.videoUrl,
  attachmentUrl: academyLessons.attachmentUrl,
  attachmentKey: academyLessons.attachmentKey,
  attachmentName: academyLessons.attachmentName,
  embedPdf: academyLessons.embedPdf,
  estimatedMinutes: academyLessons.estimatedMinutes,
  isRequired: academyLessons.isRequired,
  requiresAcknowledgement: academyLessons.requiresAcknowledgement,
  requiresAssessment: academyLessons.requiresAssessment,
  assessmentPassMark: academyLessons.assessmentPassMark,
  sortOrder: academyLessons.sortOrder,
  archivedAt: academyLessons.archivedAt,
  createdAt: academyLessons.createdAt,
  updatedAt: academyLessons.updatedAt,
};

type AcademyLesson = typeof academyLessons.$inferSelect;

function academyPdfStorageNotReady(): never {
  throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Academy PDF lesson storage is not ready. Apply the Academy PDF lesson database update, then retry." });
}

async function getAcademyLessonsForModules(moduleIds: number[], opts: { includeArchived?: boolean } = {}): Promise<AcademyLesson[]> {
  if (!moduleIds.length) return [];
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const lessonFilter = and(inArray(academyLessons.moduleId, moduleIds), opts.includeArchived ? undefined : isNull(academyLessons.archivedAt));
  try {
    return await db.select().from(academyLessons).where(lessonFilter)
      .orderBy(asc(academyLessons.sortOrder), asc(academyLessons.id));
  } catch (error) {
    if (isMissingAcademyPdfColumn(error)) academyPdfStorageNotReady();
    if (!isMissingAcademyTranscriptColumn(error) && !isMissingAcademyDocumentAssessmentColumn(error)) throw error;
    const legacyLessons = await db.select(legacyAcademyLessonColumns).from(academyLessons)
      .where(lessonFilter)
      .orderBy(asc(academyLessons.sortOrder), asc(academyLessons.id));
    // Preserve every pre-existing lesson field. Only the optional private
    // transcript is absent while the additive Railway migration catches up.
    return legacyLessons.map((lesson) => ({
      ...lesson,
      videoTranscript: null,
      assessmentMode: "quiz",
      assessmentTemplateKey: null,
      assessmentTemplateName: null,
      assessmentTemplateMimeType: null,
      assessmentTemplateSize: null,
    } as AcademyLesson));
  }
}

/** Staff-created lesson HTML is stored separately from external content. */
function sanitiseLessonHtml(value: string | null | undefined) {
  if (!value?.trim()) return null;
  return value
    .replace(/<\/?(script|style|iframe|object|embed|form|input|button|svg|math)[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(?:href|src)\s*=\s*(?:javascript:|data:)[^\s>]*/gi, "")
    .trim();
}

function asOptions(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function wordCount(value: string) {
  return value.trim() ? value.trim().split(/\s+/).length : 0;
}

function asResponses(value: unknown): Array<{ questionId: number; selectedIndex: number | null; responseText: string | null }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    const questionId = Number(record.questionId);
    if (!Number.isSafeInteger(questionId) || questionId < 1) return [];
    const selectedIndex = record.selectedIndex === undefined || record.selectedIndex === null ? null : Number(record.selectedIndex);
    return [{
      questionId,
      selectedIndex: Number.isSafeInteger(selectedIndex) ? selectedIndex : null,
      responseText: typeof record.responseText === "string" ? record.responseText : null,
    }];
  });
}

type QuestionResitState = {
  questionId: number;
  attemptCount: number;
  passed: boolean;
  awaitingMarking: boolean;
  feedbackPending: boolean;
  supportRequired: boolean;
  lastScore: number | null;
};

/**
 * Passed questions stay complete; only unsuccessful questions return in a resit.
 * An admin reset opens a fresh three-attempt cycle without deleting history.
 */
function deriveQuestionResitStates(params: {
  questions: Array<{ id: number; questionType: "multiple_choice" | "free_text" }>;
  attempts: Array<{ id: number; status: string; takenAt: Date | string; passed?: boolean | null }>;
  responses: Array<{ attemptId: number; questionId: number; score: number | null }>;
  resets: Array<{ questionId: number; createdAt: Date | string }>;
  passMark: number;
}): QuestionResitState[] {
  const attemptById = new Map(params.attempts.map((attempt) => [attempt.id, attempt]));
  return params.questions.map((question) => {
    const resetAt = params.resets
      .filter((reset) => reset.questionId === question.id)
      .map((reset) => new Date(reset.createdAt).getTime())
      .reduce((latest, value) => Math.max(latest, value), -Infinity);
    const questionAttempts = params.responses
      .filter((response) => response.questionId === question.id)
      .map((response) => ({ response, attempt: attemptById.get(response.attemptId) }))
      .filter((item): item is { response: typeof item.response; attempt: NonNullable<typeof item.attempt> } => !!item.attempt && new Date(item.attempt.takenAt).getTime() > resetAt)
      .sort((a, b) => new Date(b.attempt.takenAt).getTime() - new Date(a.attempt.takenAt).getTime());
    const latest = questionAttempts[0] ?? null;
    const attemptCount = new Set(questionAttempts.map((item) => item.attempt.id)).size;
    const lastScore = latest?.response.score ?? null;
    // Automatic multiple-choice checks remain mastery based. A written answer
    // counts towards its lesson's overall mark when it meets the saved written
    // threshold, or when the staff-approved overall assessment result passed.
    // A strong overall written assessment therefore passes without returning a
    // minor omission, but an answer below the intervention threshold remains
    // a targeted resit even when the overall average is high.
    const passed = question.questionType === "multiple_choice"
      ? lastScore !== null && lastScore >= AUTOMATIC_ASSESSMENT_PASS_MARK
      : lastScore !== null
        && lastScore >= WRITTEN_ANSWER_INTERVENTION_MARK
        && (latest?.attempt.passed === true || lastScore >= params.passMark);
    const awaitingMarking = questionAttempts.some((item) => item.attempt.status === "awaiting_marking");
    const feedbackPending = questionAttempts.some((item) => item.attempt.status === "feedback_pending");
    return {
      questionId: question.id,
      attemptCount,
      passed,
      awaitingMarking,
      feedbackPending,
      supportRequired: !passed && !awaitingMarking && !feedbackPending && attemptCount >= MAX_QUESTION_ATTEMPTS,
      lastScore,
    };
  });
}

async function addAudit(input: {
  agentId?: number | null;
  courseId?: number | null;
  enrollmentId?: number | null;
  actorId?: number | null;
  action: string;
  summary: string;
  metadata?: unknown;
}, connection?: Pick<AcademyTransaction, "insert">) {
  const db = connection ?? await getDb();
  if (!db) return;
  await db.insert(academyAuditLog).values({
    agentId: input.agentId ?? null,
    courseId: input.courseId ?? null,
    enrollmentId: input.enrollmentId ?? null,
    actorId: input.actorId ?? null,
    action: input.action,
    summary: input.summary,
    metadata: input.metadata ?? null,
  } as any);
}

async function courseStructure(courseId: number, opts: { includeArchived?: boolean } = {}) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const modules = await db.select().from(academyModules)
    .where(eq(academyModules.courseId, courseId)).orderBy(asc(academyModules.sortOrder), asc(academyModules.id));
  const moduleIds = modules.map((module) => module.id);
  const rawLessons = await getAcademyLessonsForModules(moduleIds, opts);
  // The database lesson query is necessarily cross-module. Rebuild the flat
  // course path module first, then lesson order, so every learner and server
  // prerequisite gate shares one deterministic sequence.
  const lessons = modules.flatMap((module) => rawLessons.filter((lesson) => lesson.moduleId === module.id));
  const lessonIds = lessons.map((lesson) => lesson.id);
  const questions = lessonIds.length
    ? await db.select().from(academyQuestions).where(inArray(academyQuestions.lessonId, lessonIds))
      .orderBy(asc(academyQuestions.sortOrder), asc(academyQuestions.id))
    : [];

  return {
    modules: modules.map((module) => ({
      ...module,
      lessons: lessons.filter((lesson) => lesson.moduleId === module.id).map((lesson) => ({
        ...lesson,
        questions: questions.filter((question) => question.lessonId === lesson.id),
      })),
    })),
    lessons,
  };
}

/**
 * Course content is evidence once a learner has opened it or submitted an
 * assessment. We keep the original records intact rather than hard-deleting
 * them underneath a learner's progress, feedback or staff audit trail.
 */
async function hasAcademyLearnerEvidence(lessonIds: number[], connection?: Pick<AcademyTransaction, "select">) {
  if (!lessonIds.length) return false;
  const db = connection ?? await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const [progress] = await db.select({ id: academyLessonProgress.id })
    .from(academyLessonProgress).where(inArray(academyLessonProgress.lessonId, lessonIds)).limit(1);
  if (progress) return true;
  const [attempt] = await db.select({ id: academyAssessmentAttempts.id })
    .from(academyAssessmentAttempts).where(inArray(academyAssessmentAttempts.lessonId, lessonIds)).limit(1);
  return !!attempt;
}

function sameStringArray(left: unknown, right: unknown) {
  return Array.isArray(left) && Array.isArray(right)
    && left.length === right.length
    && left.every((value, index) => value === right[index]);
}

function isAssessmentQuestionNarrativeRevision(existingQuestions: Array<typeof academyQuestions.$inferSelect>, submittedQuestions: Array<{
  id?: number;
  prompt: string;
  questionType: "multiple_choice" | "free_text";
  answerOptions: string[];
  correctAnswerIndex: number;
  maxWords: number;
  explanation?: string | null;
}>) {
  return existingQuestions.length === submittedQuestions.length
    && existingQuestions.every((existing, index) => {
      const submitted = submittedQuestions[index];
      return submitted?.id === existing.id
        && submitted.questionType === existing.questionType
        // Options have index slots, not semantic IDs. Wording may change at
        // each slot; count and the unchanged key preserve positional grading,
        // not the semantic meaning of arbitrary text substitutions.
        && (existing.questionType === "multiple_choice"
          ? Array.isArray(existing.answerOptions) && existing.answerOptions.length === submitted.answerOptions.length
          : sameStringArray(existing.answerOptions, []) && sameStringArray(submitted.answerOptions, []))
        && submitted.correctAnswerIndex === existing.correctAnswerIndex
        && submitted.maxWords === existing.maxWords;
    });
}

async function enrolAgentInCourse(params: {
  agentId: number;
  courseId: number;
  enrolledById: number;
  dueDate?: Date | null;
  journeyStartedAt?: Date | null;
  notify?: boolean;
}) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const [course] = await db.select().from(academyCourses).where(eq(academyCourses.id, params.courseId)).limit(1);
  if (!course) throw new TRPCError({ code: "NOT_FOUND", message: "Course not found" });
  if (course.status !== "published") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Publish the course before enrolling agents" });
  }
  const [agent] = await db.select({ id: users.id, name: users.name, email: users.email, role: users.role, isActive: users.isActive, portalStatus: users.portalStatus })
    .from(users).where(eq(users.id, params.agentId)).limit(1);
  if (!agent || agent.role !== "agent" || !agent.isActive || !["onboarding", "active"].includes(agent.portalStatus)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Academy courses can only be assigned to current agent accounts" });
  }

  const [existing] = await db.select().from(academyEnrollments)
    .where(and(eq(academyEnrollments.agentId, params.agentId), eq(academyEnrollments.courseId, params.courseId))).limit(1);
  if (existing) {
    if (params.dueDate && existing.status !== "completed" && existing.status !== "waived") {
      await db.update(academyEnrollments).set({ dueDate: params.dueDate }).where(eq(academyEnrollments.id, existing.id));
    }
    return { enrollment: existing, created: false };
  }

  // Drizzle's TiDB insert result does not reliably expose insertId here. A
  // valid enrolment ID is required immediately for the learner record and its
  // audit event, so use the provider-compatible prepared insert instead.
  const pool = await getRawDbPool();
  if (!pool) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const [insertResult] = await pool.execute(
    `INSERT INTO academy_enrollments
      (agentId, courseId, enrolledById, journeyStartedAt, dueDate)
     VALUES (?, ?, ?, ?, ?)`,
    [
      params.agentId,
      params.courseId,
      params.enrolledById,
      course.isAcceleratorJourney ? (params.journeyStartedAt ?? new Date()) : null,
      params.dueDate ?? null,
    ],
  );
  const enrollmentId = Number((insertResult as any).insertId);
  if (!Number.isSafeInteger(enrollmentId) || enrollmentId < 1) {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Academy enrolment insert did not return an ID" });
  }
  const [enrollment] = await db.select().from(academyEnrollments).where(eq(academyEnrollments.id, enrollmentId)).limit(1);
  if (!enrollment) {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Academy enrolment could not be reloaded after creation" });
  }
  await addAudit({
    agentId: params.agentId,
    courseId: params.courseId,
    enrollmentId,
    actorId: params.enrolledById,
    action: "enrolled",
    summary: `Assigned ${course.title} to ${agent.name ?? "agent"}`,
    metadata: { dueDate: params.dueDate?.toISOString() ?? null, journeyStartedAt: course.isAcceleratorJourney ? (params.journeyStartedAt ?? new Date()).toISOString() : null },
  });

  if (params.notify !== false) {
    const portalUrl = "https://portal.thejltgroup.co.uk/academy";
    await createInAppNotification({
      userId: params.agentId,
      message: `You have been enrolled in ${course.title}. Open the Academy to begin.`,
      linkUrl: "/academy",
      isUrgent: true,
    });
    if (agent.email) {
      void sendDirectEmail({
        toEmail: agent.email,
        toName: agent.name ?? "JLT Agent",
        userId: params.agentId,
        subject: `Your JLT Academy access is ready — ${course.title}`,
        html: `<p>Hi ${(agent.name ?? "there").split(" ")[0]},</p><p>You have been enrolled in <strong>${course.title}</strong>.</p>${params.dueDate ? `<p>Please complete it by <strong>${params.dueDate.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}</strong>.</p>` : ""}<p><a href="${portalUrl}">Open JLT Academy</a></p>`,
      });
    }
  }
  return { enrollment, created: true };
}

/**
 * Starts every published Agent Accelerator journey for one agent. The unique
 * enrolment key makes stage-save retries and repeated CRM edits harmless.
 */
export async function enrolAgentInAcceleratorJourneys(params: { agentId: number; actorId: number; startedAt?: Date; notify?: boolean }) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const startedAt = params.startedAt ?? new Date();
  const journeys = await db.select().from(academyCourses).where(and(
    eq(academyCourses.status, "published"),
    eq(academyCourses.isAcceleratorJourney, true),
  ));
  let enrolled = 0;
  for (const course of journeys) {
    const result = await enrolAgentInCourse({
      agentId: params.agentId,
      courseId: course.id,
      enrolledById: params.actorId,
      journeyStartedAt: startedAt,
      notify: params.notify,
    });
    if (result.created) enrolled++;
  }
  return { enrolled };
}

/** Used by onboarding approval and the Academy Manager; keeps access and course assignment in sync. */
export async function grantAcademyAccess(params: { agentId: number; actorId: number; note?: string | null }) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const [agent] = await db.select({ id: users.id, name: users.name, role: users.role })
    .from(users).where(eq(users.id, params.agentId)).limit(1);
  if (!agent || agent.role !== "agent") throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found" });

  const [existing] = await db.select().from(academyAccess).where(eq(academyAccess.agentId, params.agentId)).limit(1);
  if (existing) {
    await db.update(academyAccess).set({ status: "active", grantedById: params.actorId, grantedAt: new Date(), revokedAt: null, revokedById: null, note: normaliseOptionalText(params.note) })
      .where(eq(academyAccess.id, existing.id));
  } else {
    await db.insert(academyAccess).values({ agentId: params.agentId, grantedById: params.actorId, note: normaliseOptionalText(params.note) } as any);
  }
  const [checklist] = await db.select({ id: adminOnboardingChecklist.id }).from(adminOnboardingChecklist)
    .where(eq(adminOnboardingChecklist.userId, params.agentId)).limit(1);
  if (checklist) {
    await db.update(adminOnboardingChecklist).set({ academyAccessApproved: true, updatedById: params.actorId }).where(eq(adminOnboardingChecklist.id, checklist.id));
  } else {
    await db.insert(adminOnboardingChecklist).values({ userId: params.agentId, academyAccessApproved: true, updatedById: params.actorId } as any);
  }

  const coreCourses = await db.select().from(academyCourses)
    .where(and(eq(academyCourses.status, "published"), eq(academyCourses.isCoreAcademy, true)));
  const enrolments = [];
  for (const course of coreCourses) {
    enrolments.push(await enrolAgentInCourse({ agentId: params.agentId, courseId: course.id, enrolledById: params.actorId }));
  }
  await addAudit({ agentId: params.agentId, actorId: params.actorId, action: "access_granted", summary: `Academy access approved for ${agent.name ?? "agent"}`, metadata: { note: normaliseOptionalText(params.note) } });
  return { enrolled: enrolments.filter((item) => item.created).length };
}

type BulkAcademyCandidate = {
  id: number;
  name: string | null;
  email: string | null;
  portalStatus: "onboarding" | "active" | "paused" | "suspended" | "in_notice" | "cancelled";
  agentStatus: string | null;
  trainingStage: string | null;
};

async function getBulkAcademyMigrationCandidates() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const agentRows = await db.select({
    id: users.id,
    name: users.name,
    email: users.email,
    portalStatus: users.portalStatus,
    agentStatus: agentCrmProfiles.agentStatus,
    trainingStage: agentCrmProfiles.trainingStage,
  }).from(users)
    .leftJoin(agentCrmProfiles, eq(agentCrmProfiles.userId, users.id))
    .where(eq(users.role, "agent"));

  // The CRM status is authoritative for membership. An in-notice agent retains
  // portal access, so users.portalStatus alone would incorrectly enrol them.
  const isInNotice = (agent: typeof agentRows[number]) => agent.agentStatus === "in_notice" || agent.portalStatus === "in_notice";
  const isCancelled = (agent: typeof agentRows[number]) => agent.agentStatus === "cancelled" || agent.portalStatus === "cancelled";
  const excluded = agentRows.filter((agent) => isInNotice(agent) || isCancelled(agent));
  const candidates = agentRows.filter((agent) => !isInNotice(agent) && !isCancelled(agent)) as BulkAcademyCandidate[];
  return { candidates, excluded };
}

async function getBulkAcademyMigrationPreview(courseId: number) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const [course] = await db.select().from(academyCourses).where(eq(academyCourses.id, courseId)).limit(1);
  if (!course) throw new TRPCError({ code: "NOT_FOUND", message: "Academy course not found" });
  if (course.status !== "published") throw new TRPCError({ code: "BAD_REQUEST", message: "Publish the course before using bulk enrolment" });

  const { candidates, excluded } = await getBulkAcademyMigrationCandidates();
  const existing = candidates.length
    ? await db.select({ agentId: academyEnrollments.agentId, status: academyEnrollments.status })
      .from(academyEnrollments)
      .where(and(eq(academyEnrollments.courseId, courseId), inArray(academyEnrollments.agentId, candidates.map((agent) => agent.id))))
    : [];
  const existingByAgentId = new Map(existing.map((enrollment) => [enrollment.agentId, enrollment]));
  const automaticallyCompleted = candidates.filter((agent) => getBulkAcademyMigrationDisposition(agent.trainingStage) === "complete");
  const manualProgress = candidates.filter((agent) => getBulkAcademyMigrationDisposition(agent.trainingStage) === "manual_progress");

  return {
    course: { id: course.id, title: course.title },
    eligibleAgents: candidates.length,
    excluded: {
      inNotice: excluded.filter((agent) => agent.agentStatus === "in_notice" || agent.portalStatus === "in_notice").length,
      cancelled: excluded.filter((agent) => agent.agentStatus !== "in_notice" && agent.portalStatus !== "in_notice" && (agent.agentStatus === "cancelled" || agent.portalStatus === "cancelled")).length,
    },
    enrolment: {
      new: candidates.filter((agent) => !existingByAgentId.has(agent.id)).length,
      existing: existingByAgentId.size,
      existingCompleted: existing.filter((enrollment) => enrollment.status === "completed").length,
      existingWaived: existing.filter((enrollment) => enrollment.status === "waived").length,
    },
    progress: {
      automaticallyComplete: automaticallyCompleted.length,
      manualProgress: manualProgress.length,
      noTrainingStageRecorded: manualProgress.filter((agent) => !agent.trainingStage?.trim()).length,
    },
  };
}

const academyMigrationStageOptions = [
  "Training",
  "Agent Accelerator",
  "Accredited",
] as const;

async function getAcademyMigrationStageReviewQueue(params: {
  courseId: number;
  query?: string;
  filter: "all" | "training" | "missing" | "legacy";
  page: number;
  pageSize: number;
}) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const [course] = await db.select({ id: academyCourses.id, title: academyCourses.title })
    .from(academyCourses).where(eq(academyCourses.id, params.courseId)).limit(1);
  if (!course) throw new TRPCError({ code: "NOT_FOUND", message: "Academy course not found" });

  const { candidates } = await getBulkAcademyMigrationCandidates();
  const existingEnrollments = candidates.length
    ? await db.select({
      id: academyEnrollments.id,
      agentId: academyEnrollments.agentId,
      status: academyEnrollments.status,
    }).from(academyEnrollments).where(and(
      eq(academyEnrollments.courseId, course.id),
      inArray(academyEnrollments.agentId, candidates.map((agent) => agent.id)),
    ))
    : [];
  const enrollmentByAgentId = new Map(existingEnrollments.map((enrollment) => [enrollment.agentId, enrollment]));
  const query = params.query?.trim().toLocaleLowerCase() ?? "";
  const queue = candidates.map((agent) => {
    const trainingStage = normaliseAcademyTrainingStage(agent.trainingStage);
    const reviewCategory = getAcademyMigrationStageReviewCategory(trainingStage);
    const enrollment = enrollmentByAgentId.get(agent.id) ?? null;
    return {
      agent: { id: agent.id, name: agent.name, email: agent.email },
      trainingStage,
      reviewCategory,
      autoCompletionEligible: getBulkAcademyMigrationDisposition(trainingStage) === "complete",
      enrollment,
    };
  }).filter((item) => item.reviewCategory !== "automatic").filter((item) => {
    const matchesQuery = !query || `${item.agent.name ?? ""} ${item.agent.email ?? ""} ${item.trainingStage ?? ""}`
      .toLocaleLowerCase().includes(query);
    return matchesQuery && (params.filter === "all" || item.reviewCategory === params.filter);
  }).sort((left, right) => (left.agent.name ?? left.agent.email ?? "").localeCompare(right.agent.name ?? right.agent.email ?? ""));
  const counts = {
    training: candidates.filter((agent) => getAcademyMigrationStageReviewCategory(agent.trainingStage) === "training").length,
    missing: candidates.filter((agent) => getAcademyMigrationStageReviewCategory(agent.trainingStage) === "missing").length,
    legacy: candidates.filter((agent) => getAcademyMigrationStageReviewCategory(agent.trainingStage) === "legacy").length,
  };
  const total = queue.length;
  const pageCount = Math.max(1, Math.ceil(total / params.pageSize));
  const page = Math.min(params.page, pageCount);
  return {
    course,
    total,
    counts,
    page,
    pageCount,
    items: queue.slice((page - 1) * params.pageSize, page * params.pageSize),
  };
}

async function classifyAcademyMigrationTrainingStage(params: {
  agentId: number;
  trainingStage: (typeof academyMigrationStageOptions)[number];
  actorId: number;
}) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const { candidates } = await getBulkAcademyMigrationCandidates();
  const agent = candidates.find((candidate) => candidate.id === params.agentId);
  if (!agent) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Only current agents can be classified here. In Notice and cancelled agents are deliberately excluded.",
    });
  }
  const previousStage = normaliseAcademyTrainingStage(agent.trainingStage);
  if (previousStage === params.trainingStage) {
    return { changed: false, previousStage, trainingStage: params.trainingStage, journeyStarted: false };
  }

  const now = new Date();
  const existingProfile = await db.select({
    id: agentCrmProfiles.id,
    academyAcceleratorStartedAt: agentCrmProfiles.academyAcceleratorStartedAt,
  })
    .from(agentCrmProfiles).where(eq(agentCrmProfiles.userId, params.agentId)).limit(1);
  if (existingProfile[0]) {
    await db.update(agentCrmProfiles).set({
      trainingStage: params.trainingStage,
      ...(params.trainingStage === "Agent Accelerator" && !existingProfile[0].academyAcceleratorStartedAt
        ? { academyAcceleratorStartedAt: now }
        : {}),
    })
      .where(eq(agentCrmProfiles.userId, params.agentId));
  } else {
    await db.insert(agentCrmProfiles).values({
      userId: params.agentId,
      trainingStage: params.trainingStage,
      ...(params.trainingStage === "Agent Accelerator" ? { academyAcceleratorStartedAt: now } : {}),
    });
  }

  let journeyStarted = false;
  if (params.trainingStage === "Agent Accelerator") {
    await enrolAgentInAcceleratorJourneys({ agentId: params.agentId, actorId: params.actorId, startedAt: now, notify: false });
    await assignAcceleratorEntryActions(params.agentId, params.actorId);
    journeyStarted = true;
  }
  await addAudit({
    agentId: params.agentId,
    actorId: params.actorId,
    action: "migration_training_stage_classified",
    summary: `Classified Academy migration stage as ${params.trainingStage}`,
    metadata: {
      source: "academy_migration_stage_queue",
      previousStage,
      trainingStage: params.trainingStage,
      journeyStarted,
    },
  });
  return { changed: true, previousStage, trainingStage: params.trainingStage, journeyStarted };
}

async function bulkClassifyAcademyMigrationTrainingStage(params: {
  courseId: number;
  sourceCategory: "missing" | "legacy";
  actorId: number;
}) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const [course] = await db.select({ id: academyCourses.id, title: academyCourses.title })
    .from(academyCourses).where(eq(academyCourses.id, params.courseId)).limit(1);
  if (!course) throw new TRPCError({ code: "NOT_FOUND", message: "Academy course not found" });
  const { candidates } = await getBulkAcademyMigrationCandidates();
  const toClassify = candidates.filter((agent) =>
    getAcademyMigrationStageReviewCategory(agent.trainingStage) === params.sourceCategory
  );
  if (!toClassify.length) return { classified: 0, sourceCategory: params.sourceCategory };

  const pool = await getRawDbPool();
  const connection = await pool.getConnection();
  const now = new Date();
  try {
    await connection.beginTransaction();
    for (const agent of toClassify) {
      const previousStage = normaliseAcademyTrainingStage(agent.trainingStage);
      await connection.execute(
        `INSERT INTO agent_crm_profiles (userId, trainingStage)
         VALUES (?, 'Training')
         ON DUPLICATE KEY UPDATE trainingStage = 'Training'`,
        [agent.id],
      );
      await connection.execute(
        `INSERT INTO academy_audit_log (agentId, courseId, actorId, action, summary, metadata)
         VALUES (?, ?, ?, 'migration_training_stage_bulk_classified', ?, ?)`,
        [
          agent.id,
          course.id,
          params.actorId,
          "Classified Academy migration stage as Training",
          JSON.stringify({
            source: "academy_migration_stage_queue_bulk",
            previousStage,
            trainingStage: "Training",
            sourceCategory: params.sourceCategory,
            recordedAt: now.toISOString(),
          }),
        ],
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  return { classified: toClassify.length, sourceCategory: params.sourceCategory };
}

async function bulkUpdateAcademyMigrationStages(params: {
  courseId: number;
  agentIds: number[];
  trainingStage: (typeof academyMigrationStageOptions)[number];
  actorId: number;
}) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const [course] = await db.select().from(academyCourses).where(eq(academyCourses.id, params.courseId)).limit(1);
  if (!course) throw new TRPCError({ code: "NOT_FOUND", message: "Academy course not found" });
  if (course.status !== "published") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Publish the course before updating selected Academy migration records" });
  }

  const distinctAgentIds = Array.from(new Set(params.agentIds));
  const { candidates } = await getBulkAcademyMigrationCandidates();
  const candidatesById = new Map(candidates.map((agent) => [agent.id, agent]));
  const selectedAgents = distinctAgentIds.map((agentId) => candidatesById.get(agentId)).filter(Boolean) as BulkAcademyCandidate[];
  if (selectedAgents.length !== distinctAgentIds.length) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "One or more selected agents are no longer current. In Notice and cancelled agents cannot be changed here.",
    });
  }

  const structure = await courseStructure(course.id);
  const lessonIds = structure.lessons.map((lesson) => lesson.id);
  const existingEnrollments = selectedAgents.length
    ? await db.select().from(academyEnrollments).where(and(
      eq(academyEnrollments.courseId, course.id),
      inArray(academyEnrollments.agentId, selectedAgents.map((agent) => agent.id)),
    ))
    : [];
  const enrollmentByAgentId = new Map(existingEnrollments.map((enrollment) => [enrollment.agentId, enrollment]));
  const profileRows = selectedAgents.length
    ? await db.select({
      userId: agentCrmProfiles.userId,
      academyAcceleratorStartedAt: agentCrmProfiles.academyAcceleratorStartedAt,
    }).from(agentCrmProfiles).where(inArray(agentCrmProfiles.userId, selectedAgents.map((agent) => agent.id)))
    : [];
  const profileByAgentId = new Map(profileRows.map((profile) => [profile.userId, profile]));
  const now = new Date();
  const pool = await getRawDbPool();
  const connection = await pool.getConnection();
  const summary = {
    selected: selectedAgents.length,
    changed: 0,
    alreadyAtStage: 0,
    enrolled: 0,
    automaticallyCompleted: 0,
    waivedPreserved: 0,
    acceleratorJourneysStarted: 0,
  };

  try {
    await connection.beginTransaction();
    for (const agent of selectedAgents) {
      const previousStage = normaliseAcademyTrainingStage(agent.trainingStage);
      const profile = profileByAgentId.get(agent.id);
      const shouldSetJourneyStart = params.trainingStage === "Agent Accelerator" && !profile?.academyAcceleratorStartedAt;
      await connection.execute(
        `INSERT INTO agent_crm_profiles (userId, trainingStage, academyAcceleratorStartedAt)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE
           trainingStage = VALUES(trainingStage),
           academyAcceleratorStartedAt = IF(VALUES(academyAcceleratorStartedAt) IS NULL, academyAcceleratorStartedAt, COALESCE(academyAcceleratorStartedAt, VALUES(academyAcceleratorStartedAt)))`,
        [agent.id, params.trainingStage, shouldSetJourneyStart ? now : null],
      );
      if (previousStage === params.trainingStage) summary.alreadyAtStage++;
      else summary.changed++;

      let enrollment = enrollmentByAgentId.get(agent.id);
      if (params.trainingStage === "Agent Accelerator" || params.trainingStage === "Accredited") {
        await connection.execute(
          `INSERT INTO academy_access (agentId, status, grantedById, grantedAt, revokedById, revokedAt, note)
           VALUES (?, 'active', ?, ?, NULL, NULL, ?)
           ON DUPLICATE KEY UPDATE
             grantedById = IF(status = 'revoked', VALUES(grantedById), grantedById),
             grantedAt = IF(status = 'revoked', VALUES(grantedAt), grantedAt),
             note = IF(status = 'revoked', VALUES(note), note),
             status = 'active',
             revokedById = NULL,
             revokedAt = NULL`,
          [agent.id, params.actorId, now, "Selected Academy migration stage update"],
        );
        if (!enrollment) {
          const [result] = await connection.execute(
            "INSERT INTO academy_enrollments (agentId, courseId, enrolledById) VALUES (?, ?, ?)",
            [agent.id, course.id, params.actorId],
          );
          const enrollmentId = Number((result as { insertId?: number }).insertId);
          if (!Number.isSafeInteger(enrollmentId) || enrollmentId < 1) {
            throw new Error("Selected Academy migration enrolment insert did not return an ID");
          }
          enrollment = { id: enrollmentId, status: "assigned" } as typeof academyEnrollments.$inferSelect;
          enrollmentByAgentId.set(agent.id, enrollment);
          summary.enrolled++;
        }
      }

      if ((params.trainingStage === "Agent Accelerator" || params.trainingStage === "Accredited") && enrollment) {
        if (lessonIds.length) {
          const placeholders = lessonIds.map(() => "(?, ?, ?, ?, ?)").join(", ");
          const values = lessonIds.flatMap((lessonId) => [enrollment!.id, lessonId, now, now, now]);
          await connection.execute(
            `INSERT INTO academy_lesson_progress (enrollmentId, lessonId, startedAt, lastViewedAt, completedAt)
             VALUES ${placeholders}
             ON DUPLICATE KEY UPDATE
               startedAt = COALESCE(startedAt, VALUES(startedAt)),
               lastViewedAt = COALESCE(lastViewedAt, VALUES(lastViewedAt)),
               completedAt = COALESCE(completedAt, VALUES(completedAt))`,
            values,
          );
        }
        if (enrollment.status === "waived") {
          summary.waivedPreserved++;
        } else {
          await connection.execute(
            `UPDATE academy_enrollments
             SET status = 'completed',
                 completedAt = COALESCE(completedAt, ?),
                 completionOutcomeAppliedAt = COALESCE(completionOutcomeAppliedAt, ?)
             WHERE id = ?`,
            [now, now, enrollment.id],
          );
        }
        summary.automaticallyCompleted++;
      }

      await connection.execute(
        `INSERT INTO academy_audit_log (agentId, courseId, enrollmentId, actorId, action, summary, metadata)
         VALUES (?, ?, ?, ?, 'migration_training_stage_selected_update', ?, ?)`,
        [
          agent.id,
          course.id,
          enrollment?.id ?? null,
          params.actorId,
          `Set Academy migration stage to ${params.trainingStage}${params.trainingStage === "Training" ? "; course progress remains manual" : "; recorded original-training course completion"}`,
          JSON.stringify({
            source: "academy_migration_stage_queue_selected",
            previousStage,
            trainingStage: params.trainingStage,
            completedLessonIds: params.trainingStage === "Training" ? [] : lessonIds,
            recordedAt: now.toISOString(),
          }),
        ],
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  if (params.trainingStage === "Agent Accelerator") {
    for (const agent of selectedAgents) {
      const profile = profileByAgentId.get(agent.id);
      if (!profile?.academyAcceleratorStartedAt) {
        await enrolAgentInAcceleratorJourneys({ agentId: agent.id, actorId: params.actorId, startedAt: now, notify: false });
        await assignAcceleratorEntryActions(agent.id, params.actorId);
        summary.acceleratorJourneysStarted++;
      }
    }
  }
  return { course: { id: course.id, title: course.title }, trainingStage: params.trainingStage, ...summary };
}

async function applyBulkAcademyMigration(params: { courseId: number; actorId: number }) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const [course] = await db.select().from(academyCourses).where(eq(academyCourses.id, params.courseId)).limit(1);
  if (!course) throw new TRPCError({ code: "NOT_FOUND", message: "Academy course not found" });
  if (course.status !== "published") throw new TRPCError({ code: "BAD_REQUEST", message: "Publish the course before using bulk enrolment" });

  const { candidates, excluded } = await getBulkAcademyMigrationCandidates();
  const structure = await courseStructure(course.id);
  const lessonIds = structure.lessons.map((lesson) => lesson.id);
  const candidateIds = candidates.map((agent) => agent.id);
  const existingEnrollments = candidateIds.length
    ? await db.select().from(academyEnrollments)
      .where(and(eq(academyEnrollments.courseId, course.id), inArray(academyEnrollments.agentId, candidateIds)))
    : [];
  const enrollmentByAgentId = new Map(existingEnrollments.map((enrollment) => [enrollment.agentId, enrollment]));
  const existingAccess = candidateIds.length
    ? await db.select().from(academyAccess).where(inArray(academyAccess.agentId, candidateIds))
    : [];
  const accessByAgentId = new Map(existingAccess.map((access) => [access.agentId, access]));
  const existingChecklists = candidateIds.length
    ? await db.select({ id: adminOnboardingChecklist.id, userId: adminOnboardingChecklist.userId })
      .from(adminOnboardingChecklist).where(inArray(adminOnboardingChecklist.userId, candidateIds))
    : [];
  const checklistByAgentId = new Map(existingChecklists.map((checklist) => [checklist.userId, checklist]));
  const now = new Date();
  const pool = await getRawDbPool();
  const connection = await pool.getConnection();
  const summary = {
    enrolled: 0,
    alreadyEnrolled: 0,
    accessGranted: 0,
    accessRestored: 0,
    automaticallyCompleted: 0,
    manualProgress: 0,
    waivedPreserved: 0,
    excludedInNotice: excluded.filter((agent) => agent.agentStatus === "in_notice" || agent.portalStatus === "in_notice").length,
    excludedCancelled: excluded.filter((agent) => agent.agentStatus !== "in_notice" && agent.portalStatus !== "in_notice" && (agent.agentStatus === "cancelled" || agent.portalStatus === "cancelled")).length,
  };

  try {
    await connection.beginTransaction();
    for (const agent of candidates) {
      const priorAccess = accessByAgentId.get(agent.id);
      if (!priorAccess) summary.accessGranted++;
      else if (priorAccess.status === "revoked") summary.accessRestored++;
      await connection.execute(
        `INSERT INTO academy_access (agentId, status, grantedById, grantedAt, revokedById, revokedAt, note)
         VALUES (?, 'active', ?, ?, NULL, NULL, ?)
         ON DUPLICATE KEY UPDATE
           grantedById = IF(status = 'revoked', VALUES(grantedById), grantedById),
           grantedAt = IF(status = 'revoked', VALUES(grantedAt), grantedAt),
           note = IF(status = 'revoked', VALUES(note), note),
           status = 'active',
           revokedById = NULL,
           revokedAt = NULL`,
        [agent.id, params.actorId, now, "Bulk Academy migration"],
      );
      const checklist = checklistByAgentId.get(agent.id);
      if (checklist) {
        await connection.execute(
          "UPDATE admin_onboarding_checklist SET academyAccessApproved = 1, updatedById = ? WHERE id = ?",
          [params.actorId, checklist.id],
        );
      } else {
        await connection.execute(
          "INSERT INTO admin_onboarding_checklist (userId, academyAccessApproved, updatedById) VALUES (?, 1, ?)",
          [agent.id, params.actorId],
        );
      }

      let enrollment = enrollmentByAgentId.get(agent.id);
      if (!enrollment) {
        const [result] = await connection.execute(
          "INSERT INTO academy_enrollments (agentId, courseId, enrolledById) VALUES (?, ?, ?)",
          [agent.id, course.id, params.actorId],
        );
        const enrollmentId = Number((result as { insertId?: number }).insertId);
        if (!Number.isSafeInteger(enrollmentId) || enrollmentId < 1) {
          throw new Error("Bulk Academy enrolment insert did not return an ID");
        }
        enrollment = { id: enrollmentId, status: "assigned" } as typeof academyEnrollments.$inferSelect;
        summary.enrolled++;
      } else {
        summary.alreadyEnrolled++;
      }

      const disposition = getBulkAcademyMigrationDisposition(agent.trainingStage);
      if (disposition === "manual_progress") {
        summary.manualProgress++;
        await connection.execute(
          `INSERT INTO academy_audit_log (agentId, courseId, enrollmentId, actorId, action, summary, metadata)
           VALUES (?, ?, ?, ?, 'bulk_enrolled_for_manual_progress', ?, ?)`,
          [
            agent.id,
            course.id,
            enrollment.id,
            params.actorId,
            `Bulk-enrolled in ${course.title}; progress remains for staff to record manually`,
            JSON.stringify({ source: "original_training_migration", trainingStage: agent.trainingStage ?? null, recordedAt: now.toISOString() }),
          ],
        );
        continue;
      }

      if (lessonIds.length) {
        const placeholders = lessonIds.map(() => "(?, ?, ?, ?, ?)").join(", ");
        const values = lessonIds.flatMap((lessonId) => [enrollment!.id, lessonId, now, now, now]);
        await connection.execute(
          `INSERT INTO academy_lesson_progress (enrollmentId, lessonId, startedAt, lastViewedAt, completedAt)
           VALUES ${placeholders}
           ON DUPLICATE KEY UPDATE
             startedAt = COALESCE(startedAt, VALUES(startedAt)),
             lastViewedAt = COALESCE(lastViewedAt, VALUES(lastViewedAt)),
             completedAt = COALESCE(completedAt, VALUES(completedAt))`,
          values,
        );
      }
      if (enrollment.status === "waived") {
        summary.waivedPreserved++;
      } else {
        await connection.execute(
          `UPDATE academy_enrollments
           SET status = 'completed',
               completedAt = COALESCE(completedAt, ?),
               completionOutcomeAppliedAt = COALESCE(completionOutcomeAppliedAt, ?)
           WHERE id = ?`,
          [now, now, enrollment.id],
        );
      }
      await connection.execute(
        `INSERT INTO academy_audit_log (agentId, courseId, enrollmentId, actorId, action, summary, metadata)
         VALUES (?, ?, ?, ?, 'bulk_original_training_completion', ?, ?)`,
        [
          agent.id,
          course.id,
          enrollment.id,
          params.actorId,
          `Recorded all ${lessonIds.length} Academy lesson${lessonIds.length === 1 ? "" : "s"} as completed from original training${enrollment.status === "waived" ? "; retained existing waived status" : ""}`,
          JSON.stringify({
            source: "original_training_migration",
            trainingStage: agent.trainingStage ?? null,
            completedLessonIds: lessonIds,
            reason: "Bulk migration: established Agent Accelerator or Accredited agent",
            recordedAt: now.toISOString(),
          }),
        ],
      );
      summary.automaticallyCompleted++;
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  return { course: { id: course.id, title: course.title }, eligibleAgents: candidates.length, ...summary };
}

async function resolveEnrollmentForAgent(enrollmentId: number, agentId: number) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const [access] = await db.select({ status: academyAccess.status }).from(academyAccess)
    .where(eq(academyAccess.agentId, agentId)).limit(1);
  const [enrollment] = await db.select().from(academyEnrollments)
    .where(and(eq(academyEnrollments.id, enrollmentId), eq(academyEnrollments.agentId, agentId))).limit(1);
  if (!enrollment) throw new TRPCError({ code: "NOT_FOUND", message: "Academy enrolment not found" });
  const [course] = await db.select().from(academyCourses).where(eq(academyCourses.id, enrollment.courseId)).limit(1);
  if (!course || course.status !== "published") throw new TRPCError({ code: "NOT_FOUND", message: "Course not available" });
  const socialMediaAccess = await hasSocialMediaAcademyAccess(agentId, course);
  if ((isPublishedSocialMediaAcademy(course) && !socialMediaAccess) || (access?.status !== "active" && !socialMediaAccess)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Academy access is not active" });
  }
  await requireFirstClassCourseMembership(course, agentId);
  if (!["assigned", "in_progress", "completed", "waived"].includes(enrollment.status)) throw new TRPCError({ code: "NOT_FOUND", message: "Academy enrolment not found" });
  return resolveFirstClassTrainingEnrollment(enrollment, course, db);
}

/** A reviewed written assessment must be read and acknowledged before later lessons can be completed. */
async function ensureFeedbackAcknowledgedBeforeLesson(enrollment: { id: number; courseId: number }, lessonId: number) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const { lessons } = await courseStructure(enrollment.courseId);
  const targetIndex = lessons.findIndex((lesson) => lesson.id === lessonId);
  if (targetIndex < 0) throw new TRPCError({ code: "NOT_FOUND", message: "Lesson not found" });
  const earlierLessonIds = lessons.slice(0, targetIndex).map((lesson) => lesson.id);
  if (!earlierLessonIds.length) return;
  const attempts = await db.select().from(academyAssessmentAttempts)
    .where(and(
      eq(academyAssessmentAttempts.enrollmentId, enrollment.id),
      eq(academyAssessmentAttempts.status, "feedback_pending"),
      inArray(academyAssessmentAttempts.lessonId, earlierLessonIds),
    ));
  const progress = await db.select({ enrollmentId: academyLessonProgress.enrollmentId, lessonId: academyLessonProgress.lessonId, completedAt: academyLessonProgress.completedAt })
    .from(academyLessonProgress).where(eq(academyLessonProgress.enrollmentId, enrollment.id));
  if (getActionableAcademyFeedbackAttempts({ attempts, lessons, progress }).length) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Read and acknowledge your assessment feedback before moving on to the next lesson",
    });
  }
}

/**
 * The learner UI labels locked material, but this server-side guard is the
 * authority. It prevents direct tRPC calls from opening, completing or
 * submitting work for any unfinished material after the current required step.
 */
async function ensureSequentialAcademyLessonAccess(enrollment: { id: number; courseId: number; agentId: number }, lessonId: number, allowActiveAssessment = false) {
  const draftState = await readAcademyAssessmentDraftState(enrollment.id);
  if (draftState.row?.status === "active" && (!allowActiveAssessment || draftState.row.lessonId !== lessonId)) {
    throw new TRPCError({ code: "FORBIDDEN", message: ACTIVE_ASSESSMENT_MESSAGE });
  }
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  const [course] = await db.select().from(academyCourses).where(eq(academyCourses.id, enrollment.courseId)).limit(1);
  const [fullEnrollment] = await db.select().from(academyEnrollments).where(eq(academyEnrollments.id, enrollment.id)).limit(1);
  const { lessons, modules } = await courseStructure(enrollment.courseId);
  const target = lessons.find((lesson) => lesson.id === lessonId);
  if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "Lesson not found" });
  const targetModule = modules.find((module) => module.id === target.moduleId);
  if (course?.isAcceleratorJourney && targetModule && !isAcceleratorWeekAvailable(fullEnrollment?.journeyStartedAt, targetModule.releaseWeek)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `This section is scheduled for ${acceleratorWeekReleaseLabel(fullEnrollment?.journeyStartedAt, targetModule.releaseWeek)}.`,
    });
  }
  const progress = await db.select({ enrollmentId: academyLessonProgress.enrollmentId, lessonId: academyLessonProgress.lessonId, completedAt: academyLessonProgress.completedAt })
    .from(academyLessonProgress).where(eq(academyLessonProgress.enrollmentId, enrollment.id));
  if (course?.isFirstClassTraining) {
    if (!fullEnrollment || !targetModule || fullEnrollment.agentId !== enrollment.agentId
      || fullEnrollment.courseId !== enrollment.courseId || course.status !== "published"
      || !["assigned", "in_progress", "completed", "waived"].includes(fullEnrollment.status)) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Lesson not found" });
    }
    await requireFirstClassCourseMembership(course, fullEnrollment.agentId);
    const releasedEnrollment = await resolveFirstClassTrainingEnrollment(fullEnrollment, course, db);
    const release = firstClassModuleRelease(releasedEnrollment, modules, targetModule.id, new Date(), { enrollmentId: enrollment.id, lessons, progress });
    if (release.releaseLocked) throw new TRPCError({ code: "FORBIDDEN", message: `This section is scheduled for ${release.releaseLabel}.` });
  }

  const completedLessonIds = new Set(progress.filter((item) => !!item.completedAt).map((item) => item.lessonId));
  const path = buildAcademyLearningPath(lessons.map((lesson) => ({
    id: lesson.id,
    isRequired: lesson.isRequired,
    completed: completedLessonIds.has(lesson.id),
  })));
  if (!isFirstClassRecap(course ?? {}, fullEnrollment ?? {}) && path.lockedLessonIds.has(lessonId)) {
    const blockingLesson = lessons.find((lesson) => lesson.id === path.currentRequiredLessonId);
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Complete ${blockingLesson?.title ?? "the current lesson"} before continuing.`,
    });
  }
  return { lessons, target, progress, path, recap: isFirstClassRecap(course ?? {}, fullEnrollment ?? {}) };
}

async function recalculateCompletion(enrollmentId: number, actorId: number) {
  const db = await getDb();
  if (!db) return null;
  const [enrollment] = await db.select().from(academyEnrollments).where(eq(academyEnrollments.id, enrollmentId)).limit(1);
  if (!enrollment || enrollment.status === "completed" || enrollment.status === "waived") return enrollment ?? null;
  const { lessons } = await courseStructure(enrollment.courseId);
  const requiredLessonIds = lessons.filter((lesson) => lesson.isRequired).map((lesson) => lesson.id);
  const progress = await db.select().from(academyLessonProgress).where(eq(academyLessonProgress.enrollmentId, enrollmentId));
  const summary = summariseAcademyProgress(requiredLessonIds, progress.filter((item) => item.completedAt).map((item) => item.lessonId));
  if (!summary.isComplete) return enrollment;

  const { businessStaffMemberships } = await import("../drizzle/schema");
  const employeeLinks = await db.select({ id: businessStaffMemberships.id }).from(businessStaffMemberships).where(eq(businessStaffMemberships.staffUserId, enrollment.agentId)).limit(1);
  const now = new Date();
  await db.update(academyEnrollments).set({ status: "completed", completedAt: now, completionOutcomeAppliedAt: now })
    .where(eq(academyEnrollments.id, enrollmentId));
  const [course] = await db.select().from(academyCourses).where(eq(academyCourses.id, enrollment.courseId)).limit(1);
  const [profile] = await db.select({ trainingStage: agentCrmProfiles.trainingStage, academyAcceleratorStartedAt: agentCrmProfiles.academyAcceleratorStartedAt })
    .from(agentCrmProfiles).where(eq(agentCrmProfiles.userId, enrollment.agentId)).limit(1);
  // Only a Training (or legacy unset) profile crosses into Accelerator on core
  // completion. A staff-migrated or returning Accredited/Accelerator agent must
  // retain their stage and existing personalised journey start date.
  const entersAccelerator = !employeeLinks.length && course?.isCoreAcademy && (!profile?.trainingStage || profile.trainingStage === "Training");
  if (entersAccelerator) {
    await db.update(agentCrmProfiles).set({ trainingStage: "Agent Accelerator", academyAcceleratorStartedAt: now })
      .where(eq(agentCrmProfiles.userId, enrollment.agentId));
    await enrolAgentInAcceleratorJourneys({ agentId: enrollment.agentId, actorId, startedAt: now });
    // A new Accelerator agent receives only the designated entry action. Weekly
    // plans are intentionally not backfilled, so the first week is manageable.
    await assignAcceleratorEntryActions(enrollment.agentId, actorId);
  }
  await createInAppNotification({
    userId: enrollment.agentId,
    message: entersAccelerator
      ? "You have completed JLT Academy and have moved to Agent Accelerator."
      : `You have completed ${course?.title ?? "your Academy course"}.`,
    linkUrl: "/academy",
    isUrgent: false,
  });
  await addAudit({
    agentId: enrollment.agentId,
    courseId: enrollment.courseId,
    enrollmentId,
    actorId,
    action: "completed",
    summary: entersAccelerator ? "Completed JLT Academy and moved to Agent Accelerator" : `Completed ${course?.title ?? "Academy course"}`,
  });
  const [agent] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, enrollment.agentId)).limit(1);
  if (course) void dispatchAcademyEmailAlerts({
    eventType: "course_completed",
    eventKey: "course-completed",
    enrollmentId,
    courseId: course.id,
    courseTitle: course.title,
    agentId: enrollment.agentId,
    agentName: agent?.name ?? null,
    agentEmail: agent?.email ?? null,
  }).catch((error) => console.error("[Academy] Course-completion alert dispatch failed:", error));
  return { ...enrollment, status: "completed" as const, completedAt: now };
}

export const academyRouter = router({
  agent: router({
    prepareSocialMediaAccess: protectedProcedure.mutation(async ({ ctx }) => {
      if (ctx.user.role !== "agent") throw new TRPCError({ code: "FORBIDDEN", message: "Current agent access required" });
      return ensureSocialMediaAcademyEnrollment(ctx.user.id);
    }),

    home: protectedProcedure.query(async ({ ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [access] = await db.select().from(academyAccess).where(eq(academyAccess.agentId, ctx.user.id)).limit(1);
      const hasAccess = access?.status === "active";
      const [socialMediaCourse] = await db.select().from(academyCourses).where(eq(academyCourses.id, SOCIAL_MEDIA_ACADEMY_COURSE_ID)).limit(1);
      const socialMediaAccess = socialMediaCourse ? await hasSocialMediaAcademyAccess(ctx.user.id, socialMediaCourse) : false;
      if (!hasAccess && !socialMediaAccess) return { learnerId: ctx.user.id, hasAccess: false, hasSocialMediaAccess: false, needsSocialMediaEnrollment: false, access, enrolments: [], upcomingSessions: [], firstClassCourses: [] };

      const allEnrollments = await db.select({ enrollment: academyEnrollments, course: academyCourses })
        .from(academyEnrollments).innerJoin(academyCourses, eq(academyCourses.id, academyEnrollments.courseId))
        .where(and(eq(academyEnrollments.agentId, ctx.user.id), eq(academyCourses.status, "published"))).orderBy(asc(academyEnrollments.dueDate), desc(academyEnrollments.enrolledAt));
      const publishedFirstClassCourses = hasAccess ? await db.select({ id: academyCourses.id, title: academyCourses.title, summary: academyCourses.summary, coverImageUrl: academyCourses.coverImageUrl }).from(academyCourses)
        .where(and(eq(academyCourses.status, "published"), eq(academyCourses.isFirstClassTraining, true))).orderBy(asc(academyCourses.title), asc(academyCourses.id)) : [];
      const firstClassMember = hasAccess && (publishedFirstClassCourses.length || allEnrollments.some(row => row.course.isFirstClassTraining)) ? await hasCurrentFirstClassMembership(ctx.user.id) : false;
      const visibleEnrollments = allEnrollments.filter(row => (hasAccess || (socialMediaAccess && isPublishedSocialMediaAcademy(row.course))) && (!isPublishedSocialMediaAcademy(row.course) || socialMediaAccess) && (!row.course.isFirstClassTraining || firstClassMember));
      const enrollments = [];
      for (const row of visibleEnrollments) {
        enrollments.push({ ...row, enrollment: await resolveFirstClassTrainingEnrollment(row.enrollment, row.course, db) });
      }
      const hasSocialMediaAccess = socialMediaAccess && enrollments.some(row => isPublishedSocialMediaAcademy(row.course));
      const needsSocialMediaEnrollment = socialMediaAccess && !allEnrollments.some(row => isPublishedSocialMediaAcademy(row.course));
      const firstClassCourses = publishedFirstClassCourses.filter(course => !firstClassMember || !allEnrollments.some(row => row.course.id === course.id)).map(course => ({
        ...course, accessState: firstClassMember ? "not_enrolled" as const : "upgrade_required" as const,
      }));
      const enrollmentIds = enrollments.map((row) => row.enrollment.id);
      const courseIds = enrollments.map((row) => row.course.id);
      const modules = courseIds.length ? await db.select().from(academyModules).where(inArray(academyModules.courseId, courseIds)).orderBy(asc(academyModules.sortOrder), asc(academyModules.id)) : [];
      const moduleIds = modules.map((module) => module.id);
      const lessons = await getAcademyLessonsForModules(moduleIds);
      const progress = enrollmentIds.length ? await db.select().from(academyLessonProgress).where(inArray(academyLessonProgress.enrollmentId, enrollmentIds)) : [];
      const upcomingSessions = hasAccess ? (await getUpcomingAgentEvents(30)).filter((event) => event.eventCategory === "training" || event.eventCategory === "webinar" || event.eventCategory === "supplier_event") : [];
      const now = new Date();

      return {
        learnerId: ctx.user.id,
        hasAccess,
        hasSocialMediaAccess,
        needsSocialMediaEnrollment,
        access,
        upcomingSessions,
        firstClassCourses,
        enrolments: enrollments.map(({ enrollment, course }) => {
          const courseModules = modules.filter((module) => module.courseId === course.id);
          const courseLessons = courseModules.flatMap(module => lessons.filter(lesson => lesson.moduleId === module.id));
          const courseProgress = progress.filter((item) => item.enrollmentId === enrollment.id);
          const progressSummary = summariseAcademyProgress(courseLessons.filter((lesson) => lesson.isRequired).map((lesson) => lesson.id), courseProgress.filter((item) => item.completedAt).map((item) => item.lessonId));
          const nextLesson = courseLessons.find((lesson) => lesson.isRequired && !courseProgress.some((item) => item.lessonId === lesson.id && item.completedAt)) ?? null;
          const nextRelease = course.isFirstClassTraining && nextLesson ? firstClassModuleRelease(enrollment, courseModules, nextLesson.moduleId, now, { enrollmentId: enrollment.id, lessons: courseLessons, progress: courseProgress }) : null;
          return {
            ...enrollment,
            course,
            progress: progressSummary,
            nextLesson: nextLesson && !nextRelease?.releaseLocked ? { id: nextLesson.id, title: nextLesson.title } : null,
            nextReleaseLabel: nextRelease?.releaseLocked ? nextRelease.releaseLabel : null,
            isOverdue: !!enrollment.dueDate && enrollment.status !== "completed" && enrollment.status !== "waived" && enrollment.dueDate < now,
          };
        }),
      };
    }),

    /**
     * Read-only Academy home for staff using My Agent View. This mirrors a current
     * agent, while also allowing staff to inspect unpublished draft material,
     * without creating Academy access, enrolments, progress, attempts, notices
     * or CRM-stage changes for the staff account.
     */
    previewHome: adminProcedure.query(async () => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });

      const courses = await db.select().from(academyCourses)
        .where(inArray(academyCourses.status, ["draft", "published"]))
        .orderBy(asc(academyCourses.title));
      const courseIds = courses.map((course) => course.id);
      const modules = courseIds.length
        ? await db.select().from(academyModules).where(inArray(academyModules.courseId, courseIds)).orderBy(asc(academyModules.sortOrder))
        : [];
      const moduleIds = modules.map((module) => module.id);
      const lessons = await getAcademyLessonsForModules(moduleIds);
      const upcomingSessions = (await getUpcomingAgentEvents(30)).filter((event) => event.eventCategory === "training" || event.eventCategory === "webinar" || event.eventCategory === "supplier_event");

      return {
        hasAccess: true,
        isPreview: true,
        access: null,
        upcomingSessions,
        firstClassCourses: [],
        enrolments: courses.map((course) => {
          const courseModules = modules.filter((module) => module.courseId === course.id);
          const courseLessons = lessons.filter((lesson) => courseModules.some((module) => module.id === lesson.moduleId));
          const requiredLessonIds = courseLessons.filter((lesson) => lesson.isRequired).map((lesson) => lesson.id);
          const nextLesson = courseLessons.find((lesson) => lesson.isRequired) ?? courseLessons[0] ?? null;
          return {
            id: course.id,
            agentId: null,
            courseId: course.id,
            status: "assigned" as const,
            dueDate: null,
            completedAt: null,
            course,
            progress: summariseAcademyProgress(requiredLessonIds, []),
            nextLesson: nextLesson ? { id: nextLesson.id, title: nextLesson.title } : null,
            isOverdue: false,
          };
        }),
      };
    }),

    getAssessmentDraft: protectedProcedure.input(z.object({ enrollmentId: z.number().int().positive() })).query(async ({ ctx, input }) => {
      const enrollment = await resolveEnrollmentForAgent(input.enrollmentId, ctx.user.id);
      const state = await readAcademyAssessmentDraftState(enrollment.id);
      return { ready: state.ready, draft: state.row?.status === "active" ? academyDraftDto(state.row) : null };
    }),

    startAssessment: protectedProcedure.input(z.object({ enrollmentId: z.number().int().positive(), lessonId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      const enrollment = await resolveEnrollmentForAgent(input.enrollmentId, ctx.user.id);
      const { target: lesson, recap } = await ensureSequentialAcademyLessonAccess(enrollment, input.lessonId, true);
      if (recap || ["completed", "waived"].includes(enrollment.status)) throw new TRPCError({ code: "BAD_REQUEST", message: "A completed course is read-only." });
      await ensureFeedbackAcknowledgedBeforeLesson(enrollment, lesson.id);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      if (!lesson.requiresAssessment || lesson.assessmentMode === "document_upload") throw new TRPCError({ code: "BAD_REQUEST", message: "This lesson does not have a written assessment." });
      const questions = await db.select().from(academyQuestions).where(eq(academyQuestions.lessonId, lesson.id)).orderBy(asc(academyQuestions.sortOrder));
      if (!questions.some(question => question.questionType === "free_text")) throw new TRPCError({ code: "BAD_REQUEST", message: "This lesson does not have a written assessment." });
      const priorAttempts = await db.select().from(academyAssessmentAttempts).where(and(eq(academyAssessmentAttempts.enrollmentId, enrollment.id), eq(academyAssessmentAttempts.lessonId, lesson.id)));
      const ids = priorAttempts.map(attempt => attempt.id);
      const responses = ids.length ? await db.select().from(academyAssessmentResponses).where(inArray(academyAssessmentResponses.attemptId, ids)) : [];
      const resets = await db.select().from(academyAssessmentQuestionResets).where(and(eq(academyAssessmentQuestionResets.enrollmentId, enrollment.id), eq(academyAssessmentQuestionResets.lessonId, lesson.id)));
      const states = deriveQuestionResitStates({ questions, attempts: priorAttempts, responses, resets, passMark: lesson.assessmentPassMark });
      if (states.some(state => state.awaitingMarking || state.feedbackPending)) throw new TRPCError({ code: "BAD_REQUEST", message: "Wait for assessment feedback and acknowledge it before starting a resit." });
      if (states.some(state => state.supportRequired)) throw new TRPCError({ code: "BAD_REQUEST", message: "This assessment needs JLT team support before another attempt can be made" });
      if (!states.some(state => !state.passed)) throw new TRPCError({ code: "BAD_REQUEST", message: "All questions in this assessment have already been passed" });
      if (lesson.requiresAcknowledgement) {
        const [progress] = await db.select().from(academyLessonProgress).where(and(eq(academyLessonProgress.enrollmentId, enrollment.id), eq(academyLessonProgress.lessonId, lesson.id))).limit(1);
        if (!progress?.acknowledgedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Please acknowledge this lesson before starting the assessment." });
      }
      try { return await startAcademyAssessmentDraft(enrollment.id, lesson.id); } catch (error) { throwAcademyDraftError(error); }
    }),

    saveAssessmentDraft: protectedProcedure.input(z.object({
      enrollmentId: z.number().int().positive(), lessonId: z.number().int().positive(), draftId: z.string().uuid(), expectedRevision: z.number().int().min(0).max(2_147_483_646),
      answers: z.array(z.object({ questionId: z.number().int().positive(), selectedIndex: z.number().int().min(0).max(20).nullable().optional(), responseText: z.string().max(20_000).nullable().optional() })).max(MAX_ACADEMY_ASSESSMENT_QUESTIONS),
    })).mutation(async ({ ctx, input }) => {
      const enrollment = await resolveEnrollmentForAgent(input.enrollmentId, ctx.user.id);
      const state = await readAcademyAssessmentDraftState(enrollment.id);
      if (!state.ready) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Assessment draft storage is not ready." });
      if (!state.row || state.row.status !== "active" || state.row.draftId !== input.draftId || state.row.lessonId !== input.lessonId) throw new TRPCError({ code: "CONFLICT", message: "This assessment draft is no longer active. Reload the saved assessment." });
      const { recap } = await ensureSequentialAcademyLessonAccess(enrollment, input.lessonId, true);
      if (recap || ["completed", "waived"].includes(enrollment.status)) throw new TRPCError({ code: "BAD_REQUEST", message: "A completed course is read-only." });
      const db = await getDb(); if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const questions = await db.select().from(academyQuestions).where(eq(academyQuestions.lessonId, input.lessonId));
      const answers = validateAcademyPartialAnswers(input.answers, questions);
      try { return await saveAcademyAssessmentDraft(enrollment.id, input.draftId, input.expectedRevision, answers); } catch (error) { throwAcademyDraftError(error); }
    }),

    course: protectedProcedure.input(z.object({ enrollmentId: z.number().int().positive() })).query(async ({ ctx, input }) => {
      const enrollment = await resolveEnrollmentForAgent(input.enrollmentId, ctx.user.id);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [course] = await db.select().from(academyCourses).where(eq(academyCourses.id, enrollment.courseId)).limit(1);
      if (!course) throw new TRPCError({ code: "NOT_FOUND", message: "Course not found" });
      if (course.status !== "published") throw new TRPCError({ code: "NOT_FOUND", message: "Course not available" });
      await requireFirstClassCourseMembership(course, ctx.user.id);
      if (course.isAcceleratorJourney && !isReadOnlyPortalAccount(ctx.user)) await releaseAvailableJourneyActions();
      const structure = await courseStructure(course.id);
      const draftState = await readAcademyAssessmentDraftState(enrollment.id);
      const assessmentDraft = draftState.row?.status === "active" ? academyDraftDto(draftState.row) : null;
      const progress = await db.select().from(academyLessonProgress).where(eq(academyLessonProgress.enrollmentId, enrollment.id));
      const attempts = await db.select().from(academyAssessmentAttempts).where(eq(academyAssessmentAttempts.enrollmentId, enrollment.id)).orderBy(desc(academyAssessmentAttempts.takenAt));
      const attemptIds = attempts.map((attempt) => attempt.id);
      const responses = attemptIds.length
        ? await db.select().from(academyAssessmentResponses).where(inArray(academyAssessmentResponses.attemptId, attemptIds))
        : [];
      const questionResets = await db.select().from(academyAssessmentQuestionResets)
        .where(eq(academyAssessmentQuestionResets.enrollmentId, enrollment.id));
      const progressByLesson = new Map(progress.map((item) => [item.lessonId, item]));
      const attemptsByLesson = new Map<number, typeof attempts>();
      for (const attempt of attempts) attemptsByLesson.set(attempt.lessonId, [...(attemptsByLesson.get(attempt.lessonId) ?? []), attempt]);
      const learningPath = buildAcademyLearningPath(structure.lessons.map((lesson) => ({
        id: lesson.id,
        isRequired: lesson.isRequired,
        completed: !!progressByLesson.get(lesson.id)?.completedAt,
      })));
      const requiredLessons = structure.lessons.filter((lesson) => lesson.isRequired).map((lesson) => lesson.id);
      const summary = summariseAcademyProgress(requiredLessons, progress.filter((item) => item.completedAt).map((item) => item.lessonId));
      return {
        enrollment,
        course,
        assessmentDraft,
        assessmentDraftsReady: draftState.ready,
        progress: summary,
        modules: structure.modules.map((module) => {
          const firstClassRelease = course.isFirstClassTraining ? firstClassModuleRelease(enrollment, structure.modules, module.id, new Date(), { enrollmentId: enrollment.id, lessons: structure.lessons, progress }) : null;
          const releaseLocked = firstClassRelease ? firstClassRelease.releaseLocked : course.isAcceleratorJourney && !isAcceleratorWeekAvailable(enrollment.journeyStartedAt, module.releaseWeek);
          const releaseLabel = firstClassRelease ? firstClassRelease.releaseLabel : course.isAcceleratorJourney ? acceleratorWeekReleaseLabel(enrollment.journeyStartedAt, module.releaseWeek) : null;
          return {
          ...module,
          releaseLocked,
          releaseLabel,
          releaseAt: firstClassRelease?.releaseAt ?? null,
          lessons: module.lessons.map((lesson) => {
            // The transcript is private staff source material. Do not leak it
            // to agent browsers before chatbot knowledge controls are added.
            const {
              videoTranscript: _videoTranscript,
              assessmentTemplateKey: _assessmentTemplateKey,
              ...agentLesson
            } = lesson;
            const locked = releaseLocked || (!isFirstClassRecap(course, enrollment) && learningPath.lockedLessonIds.has(lesson.id));
            const hasWrittenAssessment = lesson.assessmentMode !== "document_upload" && lesson.requiresAssessment && lesson.questions.some(question => question.questionType === "free_text");
            const hasReview = (attemptsByLesson.get(lesson.id) ?? []).length > 0;
            const discloseQuestions = !hasWrittenAssessment || assessmentDraft?.lessonId === lesson.id || hasReview || !!progressByLesson.get(lesson.id)?.completedAt || ["completed", "waived"].includes(enrollment.status);
            return restrictAcademyLessonForDraft({
              ...agentLesson,
              hasWrittenAssessment,
              writtenAssessmentQuestionCount: lesson.questions.filter(question => question.questionType === "free_text").length,
              summary: locked ? (releaseLocked ? `Available ${releaseLabel}.` : "Complete the current lesson to unlock this section.") : agentLesson.summary,
              contentHtml: locked ? null : agentLesson.contentHtml,
              videoUrl: locked ? null : agentLesson.videoUrl,
              attachmentUrl: locked ? null : agentLesson.attachmentUrl,
              attachmentKey: locked ? null : agentLesson.attachmentKey,
              attachmentName: locked ? null : agentLesson.attachmentName,
              embedPdf: !locked && agentLesson.embedPdf === true,
              assessmentTemplateName: locked ? null : agentLesson.assessmentTemplateName,
              assessmentTemplateMimeType: locked ? null : agentLesson.assessmentTemplateMimeType,
              assessmentTemplateSize: locked ? null : agentLesson.assessmentTemplateSize,
              hasAssessmentTemplate: !locked && !!lesson.assessmentTemplateKey,
              locked,
              lockedReason: releaseLocked ? `Available ${releaseLabel}` : "Complete the current lesson to unlock this section",
              // Correct answer keys and staff-only question explanation stay server-side.
              questions: locked || !discloseQuestions ? [] : lesson.questions.map((question) => {
                const resit = deriveQuestionResitStates({
                  questions: lesson.questions,
                  attempts: attempts.filter((attempt) => attempt.lessonId === lesson.id),
                  responses: responses.filter((response) => response.attemptId && attempts.some((attempt) => attempt.id === response.attemptId && attempt.lessonId === lesson.id)),
                  resets: questionResets.filter((reset) => reset.lessonId === lesson.id),
                  passMark: lesson.assessmentPassMark,
                }).find((state) => state.questionId === question.id)!;
                return { id: question.id, prompt: question.prompt, questionType: question.questionType, answerOptions: asOptions(question.answerOptions), maxWords: question.maxWords, allowPaste: effectiveQuestionAllowPaste(question), sortOrder: question.sortOrder, resit };
              }),
              progress: locked ? null : progressByLesson.get(lesson.id) ?? null,
              attempts: locked ? [] : (attemptsByLesson.get(lesson.id) ?? []).map((attempt) => ({
                id: attempt.id,
                status: attempt.status,
                score: attempt.score,
                passed: attempt.passed,
                graderFeedback: attempt.graderFeedback,
                feedbackAcknowledgedAt: attempt.feedbackAcknowledgedAt,
                takenAt: attempt.takenAt,
                responses: responses.filter((response) => response.attemptId === attempt.id).map((response) => ({ questionId: response.questionId, responseText: response.responseText, score: response.score, feedback: response.feedback })),
              })),
            }, assessmentDraft);
          }),
          };
        }),
      };
    }),

    /** Read-only draft or published-course preview for My Agent View. Correct answers and staff-only notes remain private. */
    previewCourse: adminProcedure.input(z.object({ courseId: z.number().int().positive() })).query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [course] = await db.select().from(academyCourses).where(eq(academyCourses.id, input.courseId)).limit(1);
      if (!course || !["draft", "published"].includes(course.status)) throw new TRPCError({ code: "NOT_FOUND", message: "Course not available" });

      const structure = await courseStructure(course.id);
      const requiredLessonIds = structure.lessons.filter((lesson) => lesson.isRequired).map((lesson) => lesson.id);
      return {
        isPreview: true,
        enrollment: { id: 0, agentId: null, courseId: course.id, status: "assigned" as const, dueDate: null, completedAt: null },
        course,
        progress: summariseAcademyProgress(requiredLessonIds, []),
        modules: structure.modules.map((module) => ({
          ...module,
          releaseLocked: false,
          releaseLabel: null,
          releaseAt: null,
          lessons: module.lessons.map((lesson) => {
            const {
              videoTranscript: _videoTranscript,
              assessmentTemplateKey: _assessmentTemplateKey,
              ...previewLesson
            } = lesson;
            return {
            ...previewLesson,
            hasWrittenAssessment: lesson.assessmentMode !== "document_upload" && lesson.requiresAssessment && lesson.questions.some(question => question.questionType === "free_text"),
            writtenAssessmentQuestionCount: lesson.questions.filter(question => question.questionType === "free_text").length,
            embedPdf: previewLesson.embedPdf === true,
            hasAssessmentTemplate: !!lesson.assessmentTemplateKey,
            locked: false,
            lockedReason: "",
            // Keep the preview safe: answer keys and private marking guides are never sent to the browser.
            questions: lesson.questions.map((question) => ({
              id: question.id,
              prompt: question.prompt,
              questionType: question.questionType,
              answerOptions: asOptions(question.answerOptions),
              maxWords: question.maxWords,
              allowPaste: effectiveQuestionAllowPaste(question),
              sortOrder: question.sortOrder,
              resit: { questionId: question.id, attemptCount: 0, passed: false, awaitingMarking: false, feedbackPending: false, supportRequired: false, lastScore: null },
            })),
            progress: null,
            attempts: [],
          };
          }),
        })),
      };
    }),

    viewLesson: protectedProcedure.input(z.object({ enrollmentId: z.number().int().positive(), lessonId: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        const enrollment = await resolveEnrollmentForAgent(input.enrollmentId, ctx.user.id);
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
        const { target: lesson, recap } = await ensureSequentialAcademyLessonAccess(enrollment, input.lessonId, true);
        if (recap) return { success: true };
        await ensureFeedbackAcknowledgedBeforeLesson(enrollment, input.lessonId);
        const [existing] = await db.select().from(academyLessonProgress)
          .where(and(eq(academyLessonProgress.enrollmentId, enrollment.id), eq(academyLessonProgress.lessonId, input.lessonId))).limit(1);
        const now = new Date();
        if (existing) await db.update(academyLessonProgress).set({ lastViewedAt: now, lastActivityAt: now, startedAt: existing.startedAt ?? now }).where(eq(academyLessonProgress.id, existing.id));
        else await db.insert(academyLessonProgress).values({ enrollmentId: enrollment.id, lessonId: input.lessonId, startedAt: now, lastViewedAt: now, lastActivityAt: now } as any);
        if (enrollment.status === "assigned") await db.update(academyEnrollments).set({ status: "in_progress", startedAt: enrollment.startedAt ?? now }).where(eq(academyEnrollments.id, enrollment.id));
        const [course] = await db.select({ title: academyCourses.title }).from(academyCourses).where(eq(academyCourses.id, enrollment.courseId)).limit(1);
        const [module] = await db.select({ id: academyModules.id, title: academyModules.title }).from(academyModules).where(eq(academyModules.id, lesson.moduleId)).limit(1);
        if (course && module) void dispatchAcademyEmailAlerts({ eventType: "module_started", eventKey: `module-started-${module.id}`, enrollmentId: enrollment.id, courseId: enrollment.courseId, courseTitle: course.title, moduleId: module.id, moduleTitle: module.title, agentId: ctx.user.id, agentName: ctx.user.name, agentEmail: ctx.user.email }).catch((error) => console.error("[Academy] Module-start alert dispatch failed:", error));
        return { success: true };
      }),

    recordActivity: protectedProcedure.input(z.object({
      enrollmentId: z.number().int().positive(),
      lessonId: z.number().int().positive(),
      area: z.enum(["lesson", "knowledge_check"]),
    })).mutation(async ({ ctx, input }) => {
      const enrollment = await resolveEnrollmentForAgent(input.enrollmentId, ctx.user.id);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const { recap } = await ensureSequentialAcademyLessonAccess(enrollment, input.lessonId, input.area === "knowledge_check");
      if (recap) return { creditedSeconds: 0 };
      await ensureFeedbackAcknowledgedBeforeLesson(enrollment, input.lessonId);
      const [existing] = await db.select().from(academyLessonProgress)
        .where(and(eq(academyLessonProgress.enrollmentId, enrollment.id), eq(academyLessonProgress.lessonId, input.lessonId))).limit(1);
      const now = new Date();
      if (existing?.completedAt) return { creditedSeconds: 0 };
      // Credit only elapsed visible-session time since the preceding heartbeat,
      // capped at one minute so backgrounded/stale tabs cannot inflate totals.
      const elapsedSeconds = existing?.lastActivityAt
        ? Math.max(0, Math.min(60, Math.floor((now.getTime() - existing.lastActivityAt.getTime()) / 1000)))
        : 0;
      if (existing) {
        await db.update(academyLessonProgress).set({
          lastActivityAt: now,
          lastViewedAt: now,
          startedAt: existing.startedAt ?? now,
          ...(input.area === "lesson"
            ? { lessonActiveSeconds: sql`COALESCE(${academyLessonProgress.lessonActiveSeconds}, 0) + ${elapsedSeconds}` }
            : { assessmentActiveSeconds: sql`COALESCE(${academyLessonProgress.assessmentActiveSeconds}, 0) + ${elapsedSeconds}` }),
        }).where(eq(academyLessonProgress.id, existing.id));
      } else {
        await db.insert(academyLessonProgress).values({
          enrollmentId: enrollment.id,
          lessonId: input.lessonId,
          startedAt: now,
          lastViewedAt: now,
          lastActivityAt: now,
          lessonActiveSeconds: 0,
          assessmentActiveSeconds: 0,
        } as any);
      }
      return { creditedSeconds: elapsedSeconds };
    }),

    acknowledgeLesson: protectedProcedure.input(z.object({ enrollmentId: z.number().int().positive(), lessonId: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        const enrollment = await resolveEnrollmentForAgent(input.enrollmentId, ctx.user.id);
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
        const { target: lesson, recap } = await ensureSequentialAcademyLessonAccess(enrollment, input.lessonId);
        if (recap) throw new TRPCError({ code: "BAD_REQUEST", message: "Your completed course is available as a read-only recap" });
        await ensureFeedbackAcknowledgedBeforeLesson(enrollment, lesson.id);
        if (!lesson.requiresAcknowledgement) throw new TRPCError({ code: "BAD_REQUEST", message: "This lesson does not require acknowledgement" });
        const [existing] = await db.select().from(academyLessonProgress)
          .where(and(eq(academyLessonProgress.enrollmentId, enrollment.id), eq(academyLessonProgress.lessonId, lesson.id))).limit(1);
        const now = new Date();
        if (existing?.acknowledgedAt) return { success: true, acknowledgedAt: existing.acknowledgedAt };
        if (existing) await db.update(academyLessonProgress).set({ acknowledgedAt: now, lastViewedAt: now, startedAt: existing.startedAt ?? now }).where(eq(academyLessonProgress.id, existing.id));
        else await db.insert(academyLessonProgress).values({ enrollmentId: enrollment.id, lessonId: lesson.id, startedAt: now, lastViewedAt: now, acknowledgedAt: now } as any);
        if (enrollment.status === "assigned") await db.update(academyEnrollments).set({ status: "in_progress", startedAt: enrollment.startedAt ?? now }).where(eq(academyEnrollments.id, enrollment.id));
        await addAudit({ agentId: ctx.user.id, courseId: enrollment.courseId, enrollmentId: enrollment.id, actorId: ctx.user.id, action: "lesson_acknowledged", summary: `Acknowledged lesson: ${lesson.title}`, metadata: { lessonId: lesson.id } });
        return { success: true, acknowledgedAt: now };
      }),

    completeLesson: protectedProcedure.input(z.object({ enrollmentId: z.number().int().positive(), lessonId: z.number().int().positive() }))
      .mutation(async ({ ctx, input }) => {
        const enrollment = await resolveEnrollmentForAgent(input.enrollmentId, ctx.user.id);
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
        const { target: lesson, recap } = await ensureSequentialAcademyLessonAccess(enrollment, input.lessonId);
        if (recap) return { success: true };
        await ensureFeedbackAcknowledgedBeforeLesson(enrollment, lesson.id);
        if (lesson.requiresAssessment) throw new TRPCError({ code: "BAD_REQUEST", message: "Pass the knowledge check before completing this lesson" });
        const [existing] = await db.select().from(academyLessonProgress)
          .where(and(eq(academyLessonProgress.enrollmentId, enrollment.id), eq(academyLessonProgress.lessonId, lesson.id))).limit(1);
        if (lesson.requiresAcknowledgement && !existing?.acknowledgedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Please acknowledge this lesson before continuing" });
        const now = new Date();
        if (existing) await db.update(academyLessonProgress).set({ completedAt: now, lastViewedAt: now, startedAt: existing.startedAt ?? now }).where(eq(academyLessonProgress.id, existing.id));
        else await db.insert(academyLessonProgress).values({ enrollmentId: enrollment.id, lessonId: lesson.id, startedAt: now, lastViewedAt: now, acknowledgedAt: null, completedAt: now } as any);
        if (enrollment.status === "assigned") await db.update(academyEnrollments).set({ status: "in_progress", startedAt: enrollment.startedAt ?? now }).where(eq(academyEnrollments.id, enrollment.id));
        const structure = await courseStructure(enrollment.courseId);
        const module = structure.modules.find((item) => item.id === lesson.moduleId);
        const moduleProgress = await db.select().from(academyLessonProgress).where(eq(academyLessonProgress.enrollmentId, enrollment.id));
        const moduleRequiredLessons = module?.lessons.filter((item) => item.isRequired) ?? [];
        const moduleComplete = moduleRequiredLessons.length > 0 && moduleRequiredLessons.every((item) => moduleProgress.some((progress) => progress.lessonId === item.id && !!progress.completedAt));
        if (module && moduleComplete) {
          const [course] = await db.select({ title: academyCourses.title }).from(academyCourses).where(eq(academyCourses.id, enrollment.courseId)).limit(1);
          if (course) void dispatchAcademyEmailAlerts({ eventType: "module_completed", eventKey: `module-completed-${module.id}`, enrollmentId: enrollment.id, courseId: enrollment.courseId, courseTitle: course.title, moduleId: module.id, moduleTitle: module.title, agentId: ctx.user.id, agentName: ctx.user.name, agentEmail: ctx.user.email }).catch((error) => console.error("[Academy] Module-completion alert dispatch failed:", error));
        }
        await recalculateCompletion(enrollment.id, ctx.user.id);
        return { success: true };
      }),

    getDocumentAssessmentTemplate: protectedProcedure.input(z.object({
      enrollmentId: z.number().int().positive(),
      lessonId: z.number().int().positive(),
      origin: z.string().url().max(2_000),
    })).mutation(async ({ ctx, input }) => {
      const enrollment = await resolveEnrollmentForAgent(input.enrollmentId, ctx.user.id);
      const { target: lesson, recap } = await ensureSequentialAcademyLessonAccess(enrollment, input.lessonId);
      if (!recap) await ensureFeedbackAcknowledgedBeforeLesson(enrollment, lesson.id);
      if (!lesson.requiresAssessment || lesson.assessmentMode !== "document_upload" || !lesson.assessmentTemplateKey) {
        throw new TRPCError({ code: "NOT_FOUND", message: "This lesson does not have a document assessment template" });
      }
      const origin = new URL(input.origin).origin;
      return {
        url: createAcademyDocumentDownloadUrl({
          kind: "template",
          scope: "agent",
          userId: ctx.user.id,
          enrollmentId: enrollment.id,
          lessonId: lesson.id,
        }, origin),
        name: lesson.assessmentTemplateName ?? "assessment-template",
      };
    }),

    submitDocumentAssessment: protectedProcedure.input(z.object({
      enrollmentId: z.number().int().positive(),
      lessonId: z.number().int().positive(),
      fileName: z.string().trim().min(1).max(255),
      fileBase64: z.string().min(1).max(20_000_000),
      mimeType: z.enum(academyDocumentMimeTypes),
    })).mutation(async ({ ctx, input }) => {
      const enrollment = await resolveEnrollmentForAgent(input.enrollmentId, ctx.user.id);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const { target: lesson, recap } = await ensureSequentialAcademyLessonAccess(enrollment, input.lessonId);
      if (recap) throw new TRPCError({ code: "BAD_REQUEST", message: "Your completed course is available as a read-only recap" });
      await ensureFeedbackAcknowledgedBeforeLesson(enrollment, lesson.id);
      if (!lesson.requiresAssessment || lesson.assessmentMode !== "document_upload") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This lesson is not ready for a document assessment submission" });
      }
      const template = optionalDocumentAssessmentTemplate(lesson);
      if (lesson.requiresAcknowledgement) {
        const [lessonProgress] = await db.select().from(academyLessonProgress)
          .where(and(eq(academyLessonProgress.enrollmentId, enrollment.id), eq(academyLessonProgress.lessonId, lesson.id))).limit(1);
        if (!lessonProgress?.acknowledgedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Please acknowledge this lesson before submitting the assessment document" });
      }
      const [pendingAttempt] = await db.select({ id: academyAssessmentAttempts.id }).from(academyAssessmentAttempts)
        .where(and(
          eq(academyAssessmentAttempts.enrollmentId, enrollment.id),
          eq(academyAssessmentAttempts.lessonId, lesson.id),
          inArray(academyAssessmentAttempts.status, ["awaiting_marking", "feedback_pending"]),
        )).limit(1);
      if (pendingAttempt) throw new TRPCError({ code: "BAD_REQUEST", message: "Wait for the current document assessment feedback before submitting another version" });
      const bytes = Buffer.from(input.fileBase64, "base64");
      let document;
      try {
        document = validateAcademyDocument({ fileName: input.fileName, mimeType: input.mimeType, bytes });
      } catch (error) {
        throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "This assessment document could not be validated" });
      }
      const stored = await storagePutEncrypted(
        academyDocumentObjectKey("submissions", [enrollment.id, lesson.id], document.name),
        bytes,
      );
      // Storage is an await boundary: reauthenticate the same author/session
      // and current employee grant before any attempt, audit or alert writes.
      const freshUser = await sdk.authenticateRequest(ctx.req).catch(() => null);
      if (!freshUser || freshUser.id !== ctx.user.id || freshUser.role !== ctx.user.role
        || freshUser.isActive !== true || ["cancelled", "paused", "suspended"].includes(String(freshUser.portalStatus))) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Your account or session is no longer authorized. Sign in again before submitting the assessment." });
      }
      const freshAuthority = await getBusinessStaffAuthority(freshUser);
      await assertBusinessStaffRouteAllowed(freshUser, "academy.agent.submitDocumentAssessment", freshAuthority);
      // A downgrade or unpublish during upload must not create a new attempt.
      await resolveEnrollmentForAgent(enrollment.id, ctx.user.id);
      const refreshedAccess = await ensureSequentialAcademyLessonAccess(enrollment, lesson.id);
      if (refreshedAccess.recap) throw new TRPCError({ code: "BAD_REQUEST", message: "Your completed course is available as a read-only recap" });
      const now = new Date();
      const pool = await getRawDbPool();
      if (!pool) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [attemptInsert] = await pool.execute(
        `INSERT INTO academy_assessment_attempts
          (enrollmentId, lessonId, status, score, passed, answers, assessmentTemplateKey, assessmentTemplateName, assessmentTemplateMimeType, submissionFileKey, submissionFileName, submissionMimeType, submissionFileSize, takenAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          enrollment.id,
          lesson.id,
          "awaiting_marking",
          null,
          null,
          JSON.stringify([{ documentSubmission: true }]),
          template.assessmentTemplateKey,
          template.assessmentTemplateName,
          template.assessmentTemplateMimeType,
          stored.key,
          document.name,
          document.mimeType,
          document.size,
          now,
        ],
      );
      const attemptId = Number((attemptInsert as any).insertId);
      if (!Number.isSafeInteger(attemptId) || attemptId < 1) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Academy document assessment submission was not assigned an ID" });
      }
      const [course] = await db.select({ title: academyCourses.title }).from(academyCourses).where(eq(academyCourses.id, enrollment.courseId)).limit(1);
      const [agent] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, ctx.user.id)).limit(1);
      const [module] = await db.select({ id: academyModules.id, title: academyModules.title }).from(academyModules).where(eq(academyModules.id, lesson.moduleId)).limit(1);
      await addAudit({
        agentId: ctx.user.id,
        courseId: enrollment.courseId,
        enrollmentId: enrollment.id,
        actorId: ctx.user.id,
        action: "document_assessment_submitted_for_marking",
        summary: `Submitted a document assessment for ${lesson.title}`,
        metadata: { lessonId: lesson.id, attemptId, submittedFileName: document.name, submittedFileSize: document.size, templateName: lesson.assessmentTemplateName },
      });
      const configuredSupportAlert = await hasActiveAcademySupportAlert({ courseId: enrollment.courseId, eventType: "written_assessment_ready", moduleId: module?.id });
      if (!configuredSupportAlert) {
        await sendAcademySupportAlert({
          subject: `Academy document assessment ready to mark — ${agent?.name ?? "agent"}`,
          agentName: agent?.name ?? null,
          agentEmail: agent?.email ?? null,
          courseTitle: course?.title ?? "JLT Academy",
          lessonTitle: lesson.title,
          detail: `A completed ${document.name} document assessment has been submitted and is waiting in Academy Progress & Insights.`,
        });
      }
      void dispatchAcademyEmailAlerts({ eventType: "written_assessment_ready", eventKey: `document-assessment-${attemptId}`, enrollmentId: enrollment.id, courseId: enrollment.courseId, courseTitle: course?.title ?? "JLT Academy", moduleId: module?.id, moduleTitle: module?.title, agentId: ctx.user.id, agentName: agent?.name ?? null, agentEmail: agent?.email ?? null }).catch((error) => console.error("[Academy] Document-assessment alert dispatch failed:", error));
      return { attemptId, status: "awaiting_marking" as const };
    }),

    submitAssessment: protectedProcedure.input(z.object({
      enrollmentId: z.number().int().positive(),
      lessonId: z.number().int().positive(),
      draftId: z.string().uuid().optional(),
      expectedRevision: z.number().int().min(0).max(2_147_483_646).optional(),
      answers: z.array(z.object({
        questionId: z.number().int().positive(),
        selectedIndex: z.number().int().min(0).max(20).nullable().optional(),
        responseText: z.string().min(1).max(20_000).nullable().optional(),
      })).min(1).max(MAX_ACADEMY_ASSESSMENT_QUESTIONS),
    }))
      .mutation(async ({ ctx, input }) => {
        const enrollment = await resolveEnrollmentForAgent(input.enrollmentId, ctx.user.id);
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
        const { target: lesson, recap } = await ensureSequentialAcademyLessonAccess(enrollment, input.lessonId, true);
        const draftState = await readAcademyAssessmentDraftState(enrollment.id);
        const submittedDraftResult = async (attemptId: number) => {
          const [prior] = await db.select().from(academyAssessmentAttempts).where(and(eq(academyAssessmentAttempts.id, attemptId), eq(academyAssessmentAttempts.enrollmentId, enrollment.id), eq(academyAssessmentAttempts.lessonId, lesson.id))).limit(1);
          if (!prior) throw new TRPCError({ code: "CONFLICT", message: "The saved assessment submission could not be confirmed." });
          const submittedResponses = await db.select().from(academyAssessmentResponses).where(eq(academyAssessmentResponses.attemptId, prior.id));
          const correct = submittedResponses.filter(response => response.selectedIndex != null && response.score === 100).length;
          const total = submittedResponses.length;
          return prior.status === "auto_graded"
            ? { attemptId: prior.id, status: "auto_graded" as const, score: prior.score, passed: prior.passed === true, passMark: AUTOMATIC_ASSESSMENT_PASS_MARK, correct, total }
            : { attemptId: prior.id, status: "awaiting_marking" as const, passMark: lesson.assessmentPassMark, correct, total };
        };
        if (input.draftId && draftState.row?.draftId === input.draftId && draftState.row.lessonId === lesson.id && draftState.row.status === "submitted" && draftState.row.submittedAttemptId) return submittedDraftResult(draftState.row.submittedAttemptId);
        if (recap) throw new TRPCError({ code: "BAD_REQUEST", message: "Your completed course is available as a read-only recap" });
        if (!lesson.requiresAssessment) throw new TRPCError({ code: "BAD_REQUEST", message: "This lesson does not have an assessment" });
        if (lesson.assessmentMode === "document_upload") throw new TRPCError({ code: "BAD_REQUEST", message: "Upload the completed document for this assessment instead" });
        await ensureFeedbackAcknowledgedBeforeLesson(enrollment, lesson.id);
        if (lesson.requiresAcknowledgement) {
          const [lessonProgress] = await db.select().from(academyLessonProgress)
            .where(and(eq(academyLessonProgress.enrollmentId, enrollment.id), eq(academyLessonProgress.lessonId, lesson.id))).limit(1);
          if (!lessonProgress?.acknowledgedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Please acknowledge this lesson before submitting the knowledge check" });
        }
        const questions = await db.select().from(academyQuestions).where(eq(academyQuestions.lessonId, lesson.id)).orderBy(asc(academyQuestions.sortOrder));
        if (!questions.length) throw new TRPCError({ code: "BAD_REQUEST", message: "No knowledge-check questions have been added yet" });
        const requiresDraft = questions.some(question => question.questionType === "free_text");
        if (requiresDraft && (!input.draftId || input.expectedRevision === undefined || draftState.row?.status !== "active" || draftState.row.draftId !== input.draftId || draftState.row.lessonId !== lesson.id)) throw new TRPCError({ code: "CONFLICT", message: "Start or resume this assessment and save your answers before submitting." });
        if (input.draftId && !requiresDraft) throw new TRPCError({ code: "BAD_REQUEST", message: "This assessment does not use a written draft." });
        const priorAttempts = await db.select().from(academyAssessmentAttempts)
          .where(and(eq(academyAssessmentAttempts.enrollmentId, enrollment.id), eq(academyAssessmentAttempts.lessonId, lesson.id)));
        const priorAttemptIds = priorAttempts.map((attempt) => attempt.id);
        const priorResponses = priorAttemptIds.length
          ? await db.select().from(academyAssessmentResponses).where(inArray(academyAssessmentResponses.attemptId, priorAttemptIds))
          : [];
        const questionResets = await db.select().from(academyAssessmentQuestionResets)
          .where(and(eq(academyAssessmentQuestionResets.enrollmentId, enrollment.id), eq(academyAssessmentQuestionResets.lessonId, lesson.id)));
        const resitStates = deriveQuestionResitStates({
          questions,
          attempts: priorAttempts,
          responses: priorResponses,
          resets: questionResets,
          passMark: lesson.assessmentPassMark,
        });
        const outstandingQuestions = questions.filter((question) => {
          const state = resitStates.find((item) => item.questionId === question.id)!;
          return !state.passed;
        });
        if (input.draftId && (resitStates.some(state => state.awaitingMarking || state.feedbackPending || state.supportRequired) || !outstandingQuestions.length)) {
          const freshDraft = await readAcademyAssessmentDraftState(enrollment.id);
          if (freshDraft.row?.draftId === input.draftId && freshDraft.row.lessonId === lesson.id && freshDraft.row.status === "submitted" && freshDraft.row.submittedAttemptId) return submittedDraftResult(freshDraft.row.submittedAttemptId);
        }
        if (resitStates.some((state) => state.awaitingMarking || state.feedbackPending)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Wait for assessment feedback and acknowledge it before submitting a resit" });
        }
        if (resitStates.some((state) => state.supportRequired)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "This assessment needs JLT team support before another attempt can be made" });
        }
        if (!outstandingQuestions.length) throw new TRPCError({ code: "BAD_REQUEST", message: "All questions in this assessment have already been passed" });
        // A learner can hold an older page that sends every question, including
        // ones already passed. Accept those harmless extra values, but retain
        // only the outstanding answers and reject duplicate or unknown IDs.
        const submittedAnswers = new Map(input.answers.map((answer) => [answer.questionId, answer]));
        const knownQuestionIds = new Set(questions.map((question) => question.id));
        if (submittedAnswers.size !== input.answers.length) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Each outstanding question can only be submitted once" });
        }
        if (Array.from(submittedAnswers.keys()).some((questionId) => !knownQuestionIds.has(questionId))) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "This assessment contains an unknown question" });
        }
        if (outstandingQuestions.some((question) => !submittedAnswers.has(question.id))) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Please answer each outstanding question before submitting" });
        }
        const answers = new Map(outstandingQuestions.map((question) => [question.id, submittedAnswers.get(question.id)!]));
        for (const question of outstandingQuestions) {
          const answer = answers.get(question.id)!;
          if (question.questionType === "free_text") {
            if (!answer.responseText?.trim()) throw new TRPCError({ code: "BAD_REQUEST", message: "Please complete every written response before submitting" });
            if (wordCount(answer.responseText) > question.maxWords) throw new TRPCError({ code: "BAD_REQUEST", message: `Written responses must be ${question.maxWords} words or fewer` });
          } else if (answer.selectedIndex === null || answer.selectedIndex === undefined || answer.selectedIndex >= asOptions(question.answerOptions).length) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "Please choose an answer for every multiple-choice question" });
          }
        }
        const writtenQuestions = outstandingQuestions.filter((question) => question.questionType === "free_text");
        const correct = outstandingQuestions.filter((question) => question.questionType === "multiple_choice" && answers.get(question.id)?.selectedIndex === question.correctAnswerIndex).length;
        const score = writtenQuestions.length ? null : Math.round((correct / outstandingQuestions.length) * 100);
        const passed = score === null ? null : correct === outstandingQuestions.length;
        const now = new Date();
        // Drizzle's TiDB insert result does not reliably expose insertId. The
        // response rows must reference this exact attempt, so use the native
        // parameterised path that is already used for Academy lesson inserts.
        const pool = await getRawDbPool();
        if (!pool) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
        const insertDraftAttempt = async (connection: DraftConnection, exactSavedAnswers: typeof input.answers) => {
          if (!sameAcademyDraftAnswers(exactSavedAnswers, input.answers)) throw new TRPCError({ code: "CONFLICT", message: "Your answers changed before submission. Save them and submit again." });
          const [result] = await connection.execute(
            `INSERT INTO academy_assessment_attempts (enrollmentId, lessonId, status, score, passed, answers, takenAt) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [enrollment.id, lesson.id, writtenQuestions.length ? "awaiting_marking" : "auto_graded", score, passed, JSON.stringify(exactSavedAnswers), now],
          );
          const id = Number((result as any).insertId);
          if (!Number.isSafeInteger(id) || id < 1) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Academy assessment attempt insert did not return an ID" });
          for (const question of outstandingQuestions) {
            const answer = answers.get(question.id)!;
            await connection.execute(`INSERT INTO academy_assessment_responses (attemptId, questionId, selectedIndex, responseText, score) VALUES (?, ?, ?, ?, ?)`, [id, question.id, question.questionType === "multiple_choice" ? answer.selectedIndex ?? null : null, question.questionType === "free_text" ? answer.responseText?.trim() ?? null : null, question.questionType === "multiple_choice" ? (answer.selectedIndex === question.correctAnswerIndex ? 100 : 0) : null]);
          }
          return id;
        };
        let attemptId: number;
        if (input.draftId && input.expectedRevision !== undefined) {
          try {
            const committed = await finalizeAcademyAssessmentDraft({ enrollmentId: enrollment.id, draftId: input.draftId, expectedRevision: input.expectedRevision, commitAttempt: insertDraftAttempt });
            attemptId = committed.attemptId;
            if (committed.alreadySubmitted) return submittedDraftResult(attemptId);
          } catch (error) { throwAcademyDraftError(error); }
        } else {
        const [attemptInsert] = await pool.execute(
          `INSERT INTO academy_assessment_attempts
            (enrollmentId, lessonId, status, score, passed, answers, takenAt)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            enrollment.id,
            lesson.id,
            writtenQuestions.length ? "awaiting_marking" : "auto_graded",
            score,
            passed,
            JSON.stringify(input.answers),
            now,
          ],
        );
        attemptId = Number((attemptInsert as any).insertId);
        if (!Number.isSafeInteger(attemptId) || attemptId < 1) {
          throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Academy assessment attempt insert did not return an ID" });
        }
        await db.insert(academyAssessmentResponses).values(outstandingQuestions.map((question) => {
          const answer = answers.get(question.id)!;
          return {
            attemptId,
            questionId: question.id,
            selectedIndex: question.questionType === "multiple_choice" ? answer.selectedIndex ?? null : null,
            responseText: question.questionType === "free_text" ? answer.responseText?.trim() ?? null : null,
            score: question.questionType === "multiple_choice" ? (answer.selectedIndex === question.correctAnswerIndex ? 100 : 0) : null,
          };
        }) as any);
        }
        const allAttempts = [...priorAttempts, { id: attemptId, enrollmentId: enrollment.id, lessonId: lesson.id, status: writtenQuestions.length ? "awaiting_marking" : "auto_graded", score, passed, answers: input.answers, takenAt: now }];
        const allResponses = [...priorResponses, ...outstandingQuestions.map((question) => ({
          attemptId,
          questionId: question.id,
          score: question.questionType === "multiple_choice" ? (answers.get(question.id)?.selectedIndex === question.correctAnswerIndex ? 100 : 0) : null,
        }))];
        const allQuestionStates = deriveQuestionResitStates({ questions, attempts: allAttempts, responses: allResponses, resets: questionResets, passMark: lesson.assessmentPassMark });
        const assessmentPassed = allQuestionStates.every((state) => state.passed);
        const newlyEscalatedQuestions = allQuestionStates.filter((state) => state.supportRequired && !resitStates.find((previous) => previous.questionId === state.questionId)?.supportRequired);
        if (assessmentPassed) {
          const [existing] = await db.select().from(academyLessonProgress).where(and(eq(academyLessonProgress.enrollmentId, enrollment.id), eq(academyLessonProgress.lessonId, lesson.id))).limit(1);
          if (existing) await db.update(academyLessonProgress).set({ completedAt: now, lastViewedAt: now, startedAt: existing.startedAt ?? now }).where(eq(academyLessonProgress.id, existing.id));
          else await db.insert(academyLessonProgress).values({ enrollmentId: enrollment.id, lessonId: lesson.id, startedAt: now, lastViewedAt: now, completedAt: now } as any);
          if (enrollment.status === "assigned") await db.update(academyEnrollments).set({ status: "in_progress", startedAt: enrollment.startedAt ?? now }).where(eq(academyEnrollments.id, enrollment.id));
          await recalculateCompletion(enrollment.id, ctx.user.id);
        }
        if (writtenQuestions.length) {
          await addAudit({ agentId: ctx.user.id, courseId: enrollment.courseId, enrollmentId: enrollment.id, actorId: ctx.user.id, action: "assessment_submitted_for_marking", summary: `Submitted ${writtenQuestions.length} outstanding written ${writtenQuestions.length === 1 ? "question" : "questions"} for ${lesson.title}`, metadata: { lessonId: lesson.id, attemptId, writtenQuestions: writtenQuestions.length } });
          const [course] = await db.select({ title: academyCourses.title }).from(academyCourses).where(eq(academyCourses.id, enrollment.courseId)).limit(1);
          const [agent] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, ctx.user.id)).limit(1);
          const [module] = await db.select({ id: academyModules.id, title: academyModules.title }).from(academyModules).where(eq(academyModules.id, lesson.moduleId)).limit(1);
          const configuredSupportAlert = await hasActiveAcademySupportAlert({ courseId: enrollment.courseId, eventType: "written_assessment_ready", moduleId: module?.id });
          if (!configuredSupportAlert) {
            await sendAcademySupportAlert({
              subject: `Academy written assessment ready to mark — ${agent?.name ?? "agent"}`,
              agentName: agent?.name ?? null,
              agentEmail: agent?.email ?? null,
              courseTitle: course?.title ?? "JLT Academy",
              lessonTitle: lesson.title,
              detail: `${writtenQuestions.length} written ${writtenQuestions.length === 1 ? "response has" : "responses have"} been submitted and are waiting in the Academy marking queue.`,
            });
          }
          void dispatchAcademyEmailAlerts({ eventType: "written_assessment_ready", eventKey: `written-assessment-${attemptId}`, enrollmentId: enrollment.id, courseId: enrollment.courseId, courseTitle: course?.title ?? "JLT Academy", moduleId: module?.id, moduleTitle: module?.title, agentId: ctx.user.id, agentName: agent?.name ?? null, agentEmail: agent?.email ?? null }).catch((error) => console.error("[Academy] Written-assessment alert dispatch failed:", error));
          return { attemptId, status: "awaiting_marking" as const, passMark: lesson.assessmentPassMark, correct, total: outstandingQuestions.length };
        }
        await addAudit({ agentId: ctx.user.id, courseId: enrollment.courseId, enrollmentId: enrollment.id, actorId: ctx.user.id, action: assessmentPassed ? "assessment_passed" : "assessment_resit_required", summary: `${assessmentPassed ? "Completed" : "Submitted"} ${outstandingQuestions.length === 1 ? "an outstanding question" : `${outstandingQuestions.length} outstanding questions`} for ${lesson.title}`, metadata: { lessonId: lesson.id, score, passed: assessmentPassed, outstandingQuestionIds: allQuestionStates.filter((state) => !state.passed).map((state) => state.questionId) } });
        if (assessmentPassed) {
          const [course] = await db.select({ title: academyCourses.title }).from(academyCourses).where(eq(academyCourses.id, enrollment.courseId)).limit(1);
          const [module] = await db.select({ id: academyModules.id, title: academyModules.title }).from(academyModules).where(eq(academyModules.id, lesson.moduleId)).limit(1);
          if (course && module) {
            void dispatchAcademyEmailAlerts({
              eventType: "knowledge_check_passed",
              eventKey: `knowledge-check-passed-${lesson.id}-${attemptId}`,
              enrollmentId: enrollment.id,
              courseId: enrollment.courseId,
              courseTitle: course.title,
              moduleId: module.id,
              moduleTitle: module.title,
              lessonId: lesson.id,
              lessonTitle: lesson.title,
              agentId: ctx.user.id,
              agentName: ctx.user.name,
              agentEmail: ctx.user.email,
            }).catch((error) => console.error("[Academy] Knowledge-check pass alert dispatch failed:", error));
          }
        }
        if (newlyEscalatedQuestions.length) {
          const [course] = await db.select({ title: academyCourses.title }).from(academyCourses).where(eq(academyCourses.id, enrollment.courseId)).limit(1);
          const [agent] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, ctx.user.id)).limit(1);
          const [module] = await db.select({ id: academyModules.id, title: academyModules.title }).from(academyModules).where(eq(academyModules.id, lesson.moduleId)).limit(1);
          const configuredSupportAlert = await hasActiveAcademySupportAlert({ courseId: enrollment.courseId, eventType: "three_attempt_lock", moduleId: module?.id });
          if (!configuredSupportAlert) {
            await sendAcademySupportAlert({
              subject: `Academy support needed: three-attempt lock — ${agent?.name ?? "agent"}`,
              agentName: agent?.name ?? null,
              agentEmail: agent?.email ?? null,
              courseTitle: course?.title ?? "JLT Academy",
              lessonTitle: lesson.title,
              detail: `${newlyEscalatedQuestions.length} knowledge-check ${newlyEscalatedQuestions.length === 1 ? "question has" : "questions have"} reached the three-attempt limit. Please provide support, then reopen the specific question from Academy Manager.`,
            });
          }
          void dispatchAcademyEmailAlerts({ eventType: "three_attempt_lock", eventKey: `three-attempt-lock-${attemptId}`, enrollmentId: enrollment.id, courseId: enrollment.courseId, courseTitle: course?.title ?? "JLT Academy", moduleId: module?.id, moduleTitle: module?.title, agentId: ctx.user.id, agentName: agent?.name ?? null, agentEmail: agent?.email ?? null }).catch((error) => console.error("[Academy] Three-attempt alert dispatch failed:", error));
        }
        return { attemptId, status: "auto_graded" as const, score, passed: assessmentPassed, passMark: AUTOMATIC_ASSESSMENT_PASS_MARK, correct, total: outstandingQuestions.length };
      }),

    acknowledgeAssessmentFeedback: protectedProcedure.input(z.object({ attemptId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [row] = await db.select({ attempt: academyAssessmentAttempts, enrollment: academyEnrollments, lesson: academyLessons })
        .from(academyAssessmentAttempts)
        .innerJoin(academyEnrollments, eq(academyEnrollments.id, academyAssessmentAttempts.enrollmentId))
        .innerJoin(academyLessons, eq(academyLessons.id, academyAssessmentAttempts.lessonId))
        .innerJoin(academyModules, and(eq(academyModules.id, academyLessons.moduleId), eq(academyModules.courseId, academyEnrollments.courseId)))
        .where(and(eq(academyAssessmentAttempts.id, input.attemptId), eq(academyEnrollments.agentId, ctx.user.id), isNull(academyLessons.archivedAt))).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Assessment feedback not found" });
      await resolveEnrollmentForAgent(row.enrollment.id, ctx.user.id);
      const { recap } = await ensureSequentialAcademyLessonAccess(row.enrollment, row.lesson.id);
      if (recap) throw new TRPCError({ code: "BAD_REQUEST", message: "Your completed course is available as a read-only recap" });
      if (row.attempt.status !== "feedback_pending") throw new TRPCError({ code: "BAD_REQUEST", message: "This feedback has already been acknowledged or is not ready yet" });
      if (row.attempt.passed) await ensureSequentialAcademyLessonAccess(row.enrollment, row.lesson.id);
      const now = new Date();
      await db.update(academyAssessmentAttempts).set({ status: "feedback_acknowledged", feedbackAcknowledgedAt: now }).where(eq(academyAssessmentAttempts.id, row.attempt.id));
      if (row.attempt.passed) {
        const [existing] = await db.select().from(academyLessonProgress).where(and(eq(academyLessonProgress.enrollmentId, row.enrollment.id), eq(academyLessonProgress.lessonId, row.lesson.id))).limit(1);
        if (existing) await db.update(academyLessonProgress).set({ completedAt: now, lastViewedAt: now, startedAt: existing.startedAt ?? now }).where(eq(academyLessonProgress.id, existing.id));
        else await db.insert(academyLessonProgress).values({ enrollmentId: row.enrollment.id, lessonId: row.lesson.id, startedAt: now, lastViewedAt: now, completedAt: now } as any);
        if (row.enrollment.status === "assigned") await db.update(academyEnrollments).set({ status: "in_progress", startedAt: row.enrollment.startedAt ?? now }).where(eq(academyEnrollments.id, row.enrollment.id));
        await recalculateCompletion(row.enrollment.id, ctx.user.id);
      }
      await addAudit({ agentId: ctx.user.id, courseId: row.enrollment.courseId, enrollmentId: row.enrollment.id, actorId: ctx.user.id, action: "assessment_feedback_acknowledged", summary: `Acknowledged feedback for ${row.lesson.title}`, metadata: { attemptId: row.attempt.id, passed: row.attempt.passed, score: row.attempt.score } });
      return { success: true, passed: row.attempt.passed, score: row.attempt.score };
    }),
  }),

  admin: router({
    courses: instructorProcedure.query(async ({ ctx }) => {
      const courseIds = await getInstructorCourseIds(ctx.user);
      if (courseIds?.length === 0) return [];
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const courses = await db.select().from(academyCourses)
        .where(courseIds === null ? undefined : inArray(academyCourses.id, courseIds))
        .orderBy(asc(academyCourses.status), asc(academyCourses.title));
      const enrollments = await db.select({ courseId: academyEnrollments.courseId, status: academyEnrollments.status }).from(academyEnrollments)
        .where(courseIds === null ? undefined : and(inArray(academyEnrollments.courseId, courseIds), ne(academyEnrollments.agentId, ctx.user.id)));
      return courses.map((course) => ({
        ...course,
        enrolmentCount: enrollments.filter((enrollment) => enrollment.courseId === course.id).length,
        completionCount: enrollments.filter((enrollment) => enrollment.courseId === course.id && enrollment.status === "completed").length,
      }));
    }),

    emailAlerts: adminProcedure.input(z.object({ courseId: z.number().int().positive() })).query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      return db.select().from(academyEmailAlerts)
        .where(eq(academyEmailAlerts.courseId, input.courseId))
        .orderBy(desc(academyEmailAlerts.createdAt));
    }),

    emailAlertActivity: adminProcedure.input(z.object({ courseId: z.number().int().positive() })).query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const alerts = await db.select({
        id: academyEmailAlerts.id,
        eventType: academyEmailAlerts.eventType,
        recipientType: academyEmailAlerts.recipientType,
        recipientEmail: academyEmailAlerts.recipientEmail,
      }).from(academyEmailAlerts).where(eq(academyEmailAlerts.courseId, input.courseId));
      if (!alerts.length) return [];
      const alertById = new Map(alerts.map((alert) => [alert.id, alert]));
      const deliveries = await db.select().from(academyEmailAlertDeliveries)
        .where(inArray(academyEmailAlertDeliveries.alertId, alerts.map((alert) => alert.id)))
        .orderBy(desc(academyEmailAlertDeliveries.sentAt), desc(academyEmailAlertDeliveries.id))
        .limit(100);
      return deliveries.map((delivery) => ({
        ...delivery,
        alert: alertById.get(delivery.alertId) ?? null,
      }));
    }),

    saveEmailAlert: adminProcedure.input(z.object({
      id: z.number().int().positive().optional(),
      courseId: z.number().int().positive(),
      moduleId: z.number().int().positive().nullable().optional(),
      lessonId: z.number().int().positive().nullable().optional(),
      eventType: z.enum(ACADEMY_ALERT_EVENTS),
      recipientType: z.enum(["support", "custom"]),
      recipientEmail: z.string().trim().email().max(320).nullable().optional(),
      recipientName: z.string().trim().max(255).nullable().optional(),
      subjectTemplate: z.string().trim().min(3).max(500),
      bodyHtmlTemplate: z.string().trim().min(3).max(100_000),
      isActive: z.boolean().default(true),
    })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      if (input.recipientType === "custom" && !input.recipientEmail) throw new TRPCError({ code: "BAD_REQUEST", message: "Enter the custom recipient email address" });
      const isKnowledgeCheckPassAlert = input.eventType === "knowledge_check_passed";
      if (isKnowledgeCheckPassAlert && !input.lessonId) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Choose the specific knowledge-check lesson that must be passed" });
      }
      if (!isKnowledgeCheckPassAlert && input.lessonId) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Only a knowledge-check pass alert can be limited to an individual lesson" });
      }
      if (input.moduleId && !academyAlertAllowsModuleScope(input.eventType)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This milestone is course-wide, so it cannot be limited to an individual module.",
        });
      }
      if (input.moduleId) {
        const [module] = await db.select().from(academyModules).where(and(eq(academyModules.id, input.moduleId), eq(academyModules.courseId, input.courseId))).limit(1);
        if (!module) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a module in this course" });
      }
      if (input.lessonId) {
        const [lesson] = await db.select({ lesson: academyLessons, module: academyModules }).from(academyLessons)
          .innerJoin(academyModules, eq(academyModules.id, academyLessons.moduleId))
          .where(and(eq(academyLessons.id, input.lessonId), eq(academyModules.courseId, input.courseId))).limit(1);
        if (!lesson?.lesson.requiresAssessment || lesson.lesson.assessmentMode !== "quiz") {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a quiz/knowledge-check lesson in this course" });
        }
      }
      const payload = {
        courseId: input.courseId,
        moduleId: isKnowledgeCheckPassAlert ? null : input.moduleId ?? null,
        lessonId: isKnowledgeCheckPassAlert ? input.lessonId! : null,
        eventType: input.eventType,
        recipientType: input.recipientType,
        recipientEmail: input.recipientType === "custom" ? input.recipientEmail ?? null : null,
        recipientName: input.recipientType === "custom" ? input.recipientName ?? null : null,
        subjectTemplate: input.subjectTemplate,
        bodyHtmlTemplate: input.bodyHtmlTemplate,
        isActive: input.isActive,
        updatedById: ctx.user.id,
      };
      if (input.id) {
        const [existing] = await db.select().from(academyEmailAlerts).where(and(eq(academyEmailAlerts.id, input.id), eq(academyEmailAlerts.courseId, input.courseId))).limit(1);
        if (!existing) throw new TRPCError({ code: "NOT_FOUND", message: "Academy email alert not found" });
        await db.update(academyEmailAlerts).set(payload).where(eq(academyEmailAlerts.id, input.id));
        return { id: input.id };
      }
      const result = await db.insert(academyEmailAlerts).values({ ...payload, createdById: ctx.user.id } as any);
      return { id: Number((result as any).insertId) };
    }),

    archiveEmailAlert: adminProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      await db.update(academyEmailAlerts).set({ isActive: false, updatedById: ctx.user.id }).where(eq(academyEmailAlerts.id, input.id));
      return { success: true };
    }),

    emailAlertTemplateHelp: adminProcedure.query(() => ({ events: ACADEMY_ALERT_EVENTS, templateHint: academyAlertTemplateHint() })),

    /**
     * One staff-only source for operational Academy metrics. The result is
     * deliberately aggregated server-side: the browser receives exactly the
     * current learner / curriculum signals it needs, rather than raw audit and
     * assessment tables that would be expensive and easy to misinterpret.
     */
    insights: adminProcedure.input(z.object({
      courseId: z.number().int().positive().optional(),
      dueSoonDays: z.number().int().min(1).max(60).default(7),
    }).optional()).query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const asOf = new Date();
      const dueSoonDays = input?.dueSoonDays ?? 7;
      const courses = await db.select().from(academyCourses).orderBy(asc(academyCourses.status), asc(academyCourses.title));
      const courseScope = input?.courseId ? courses.filter((course) => course.id === input.courseId) : courses;
      const scopedCourseIds = courseScope.map((course) => course.id);
      const allRows = await db.select({ enrollment: academyEnrollments, course: academyCourses, agent: users, profile: agentCrmProfiles })
        .from(academyEnrollments)
        .innerJoin(academyCourses, eq(academyCourses.id, academyEnrollments.courseId))
        .innerJoin(users, eq(users.id, academyEnrollments.agentId))
        .leftJoin(agentCrmProfiles, eq(agentCrmProfiles.userId, academyEnrollments.agentId));
      const rows = allRows.filter((row) => scopedCourseIds.includes(row.course.id));
      const enrollmentIds = rows.map((row) => row.enrollment.id);
      const modules = scopedCourseIds.length ? await db.select().from(academyModules).where(inArray(academyModules.courseId, scopedCourseIds)) : [];
      const lessons = await getAcademyLessonsForModules(modules.map((module) => module.id));
      const lessonIds = lessons.map((lesson) => lesson.id);
      const progress = enrollmentIds.length ? await db.select().from(academyLessonProgress).where(inArray(academyLessonProgress.enrollmentId, enrollmentIds)) : [];
      const attempts = enrollmentIds.length ? await db.select().from(academyAssessmentAttempts).where(inArray(academyAssessmentAttempts.enrollmentId, enrollmentIds)) : [];
      const activeLessonIds = new Set(lessonIds);
      const attemptIds = attempts.map((attempt) => attempt.id);
      const responses = attemptIds.length ? await db.select().from(academyAssessmentResponses).where(inArray(academyAssessmentResponses.attemptId, attemptIds)) : [];
      const questions = lessonIds.length ? await db.select().from(academyQuestions).where(inArray(academyQuestions.lessonId, lessonIds)).orderBy(asc(academyQuestions.sortOrder), asc(academyQuestions.id)) : [];
      const resets = enrollmentIds.length ? await db.select().from(academyAssessmentQuestionResets).where(inArray(academyAssessmentQuestionResets.enrollmentId, enrollmentIds)) : [];
      const terminal = new Set(["completed", "waived"]);
      const dueSoonAt = new Date(asOf.getTime() + dueSoonDays * 24 * 60 * 60 * 1000);
      const assessmentSupportLocks: Array<{ enrollmentId: number; lessonId: number; questionId: number }> = [];
      // Completed lessons retain their original feedback/grade history, but
      // their learner assessment panel is closed and no acknowledgement is due.
      const actionableFeedback = getActionableAcademyFeedbackAttempts({ attempts, lessons, progress });

      for (const row of rows) {
        const courseLessonIds = new Set(lessons.filter((lesson) => modules.some((module) => module.id === lesson.moduleId && module.courseId === row.course.id)).map((lesson) => lesson.id));
        const enrollmentAttempts = attempts.filter((attempt) => attempt.enrollmentId === row.enrollment.id && courseLessonIds.has(attempt.lessonId));
        const enrollmentAttemptIds = new Set(enrollmentAttempts.map((attempt) => attempt.id));
        for (const lessonId of Array.from(courseLessonIds)) {
          const lesson = lessons.find((item) => item.id === lessonId)!;
          const lessonQuestions = questions.filter((question) => question.lessonId === lessonId);
          if (!lessonQuestions.length) continue;
          const states = deriveQuestionResitStates({
            questions: lessonQuestions,
            attempts: enrollmentAttempts.filter((attempt) => attempt.lessonId === lessonId),
            responses: responses.filter((response) => enrollmentAttemptIds.has(response.attemptId) && lessonQuestions.some((question) => question.id === response.questionId)),
            resets: resets.filter((reset) => reset.enrollmentId === row.enrollment.id && reset.lessonId === lessonId),
            passMark: lesson.assessmentPassMark,
          });
          states.filter((state) => state.supportRequired).forEach((state) => assessmentSupportLocks.push({ enrollmentId: row.enrollment.id, lessonId, questionId: state.questionId }));
        }
      }

      const learners = rows.map((row) => {
        const courseLessonIds = new Set(lessons.filter((lesson) => modules.some((module) => module.id === lesson.moduleId && module.courseId === row.course.id)).map((lesson) => lesson.id));
        const courseLessons = lessons.filter((lesson) => courseLessonIds.has(lesson.id));
        const enrollmentProgress = progress.filter((item) => item.enrollmentId === row.enrollment.id);
        const enrollmentAttempts = attempts.filter((attempt) => attempt.enrollmentId === row.enrollment.id && courseLessonIds.has(attempt.lessonId));
        const completion = summariseAcademyProgress(courseLessons.filter((lesson) => lesson.isRequired).map((lesson) => lesson.id), enrollmentProgress.filter((item) => item.completedAt).map((item) => item.lessonId));
        const activityDates = [
          ...enrollmentProgress.flatMap((item) => [item.lastActivityAt, item.lastViewedAt, item.startedAt]),
          ...attempts.filter((attempt) => attempt.enrollmentId === row.enrollment.id).map((attempt) => attempt.takenAt),
        ].filter((value): value is Date => value instanceof Date);
        const lastActivityAt = activityDates.length ? new Date(Math.max(...activityDates.map((value) => value.getTime()))) : null;
        const inactiveDays = lastActivityAt ? Math.floor((asOf.getTime() - lastActivityAt.getTime()) / 86_400_000) : null;
        const activeTimeSeconds = enrollmentProgress.reduce((total, item) => total + Number(item.lessonActiveSeconds ?? 0) + Number(item.assessmentActiveSeconds ?? 0), 0);
        const overdue = !!row.enrollment.dueDate && !terminal.has(row.enrollment.status) && row.enrollment.dueDate < asOf;
        const dueSoon = !!row.enrollment.dueDate && !terminal.has(row.enrollment.status) && row.enrollment.dueDate >= asOf && row.enrollment.dueDate <= dueSoonAt;
        const currentRequiredLesson = courseLessons.find((lesson) => lesson.isRequired && !enrollmentProgress.some((item) => item.lessonId === lesson.id && item.completedAt)) ?? null;
        return {
          enrollment: row.enrollment,
          learner: { id: row.agent.id, name: row.agent.name, email: row.agent.email, trainingStage: row.profile?.trainingStage ?? null },
          course: { id: row.course.id, title: row.course.title, status: row.course.status },
          completion,
          due: { date: row.enrollment.dueDate, overdue, dueSoon },
          lastActivityAt,
          inactiveDays,
          activeTimeSeconds,
          currentRequiredLesson: currentRequiredLesson ? { id: currentRequiredLesson.id, title: currentRequiredLesson.title } : null,
          assessment: {
            awaitingMarking: enrollmentAttempts.filter((attempt) => attempt.status === "awaiting_marking").length,
            feedbackPending: actionableFeedback.filter((attempt) => attempt.enrollmentId === row.enrollment.id && courseLessonIds.has(attempt.lessonId)).length,
            supportLocks: assessmentSupportLocks.filter((item) => item.enrollmentId === row.enrollment.id).length,
          },
          accreditation: getAccreditationEligibility(row.profile?.academyAcceleratorStartedAt, asOf),
        };
      });

      const nonTerminal = learners.filter((item) => !terminal.has(item.enrollment.status));
      const inProgress = learners.filter((item) => item.enrollment.status === "in_progress");
      const recordedActiveLearners = learners.filter((item) => item.activeTimeSeconds > 0);
      const metrics = {
        enrolments: {
          total: learners.length,
          uniqueLearners: new Set(learners.map((item) => item.learner.id)).size,
          assigned: learners.filter((item) => item.enrollment.status === "assigned").length,
          inProgress: inProgress.length,
          completed: learners.filter((item) => item.enrollment.status === "completed").length,
          waived: learners.filter((item) => item.enrollment.status === "waived").length,
        },
        due: { overdue: nonTerminal.filter((item) => item.due.overdue).length, dueSoon: nonTerminal.filter((item) => item.due.dueSoon).length, dueSoonDays },
        inactivity: {
          inactive7Plus: inProgress.filter((item) => item.inactiveDays !== null && item.inactiveDays >= 7).length,
          inactive14Plus: inProgress.filter((item) => item.inactiveDays !== null && item.inactiveDays >= 14).length,
          inactive30Plus: inProgress.filter((item) => item.inactiveDays !== null && item.inactiveDays >= 30).length,
          noRecordedActivity: inProgress.filter((item) => item.inactiveDays === null).length,
        },
        assessments: {
          awaitingMarking: attempts.filter((attempt) => attempt.status === "awaiting_marking" && activeLessonIds.has(attempt.lessonId)).length,
          feedbackPending: actionableFeedback.length,
          feedbackAcknowledged: attempts.filter((attempt) => attempt.status === "feedback_acknowledged").length,
          supportLocks: assessmentSupportLocks.length,
        },
        activeTime: {
          totalSeconds: learners.reduce((total, item) => total + item.activeTimeSeconds, 0),
          recordedLearners: recordedActiveLearners.length,
          averageSecondsPerRecordedLearner: recordedActiveLearners.length ? Math.round(recordedActiveLearners.reduce((total, item) => total + item.activeTimeSeconds, 0) / recordedActiveLearners.length) : 0,
        },
      };

      const curriculumLessons = lessons.map((lesson) => {
        const module = modules.find((item) => item.id === lesson.moduleId)!;
        const courseLearners = learners.filter((item) => item.course.id === module.courseId);
        const relevantProgress = progress.filter((item) => item.lessonId === lesson.id && courseLearners.some((learner) => learner.enrollment.id === item.enrollmentId));
        const relevantAttempts = attempts.filter((attempt) => attempt.lessonId === lesson.id && courseLearners.some((learner) => learner.enrollment.id === attempt.enrollmentId));
        const started = relevantProgress.filter((item) => item.startedAt || item.lastViewedAt || item.lastActivityAt).length;
        const completed = relevantProgress.filter((item) => item.completedAt).length;
        const activeRecords = relevantProgress.filter((item) => Number(item.lessonActiveSeconds ?? 0) + Number(item.assessmentActiveSeconds ?? 0) > 0);
        return {
          courseId: module.courseId,
          moduleId: module.id,
          moduleTitle: module.title,
          id: lesson.id,
          title: lesson.title,
          sortOrder: lesson.sortOrder,
          isRequired: lesson.isRequired,
          estimatedMinutes: lesson.estimatedMinutes,
          requiresAcknowledgement: lesson.requiresAcknowledgement,
          requiresAssessment: lesson.requiresAssessment,
          enrolled: courseLearners.length,
          started,
          completed,
          completionRate: started ? Math.round((completed / started) * 100) : null,
          averageActiveSeconds: activeRecords.length ? Math.round(activeRecords.reduce((total, item) => total + Number(item.lessonActiveSeconds ?? 0), 0) / activeRecords.length) : 0,
          averageAssessmentSeconds: activeRecords.length ? Math.round(activeRecords.reduce((total, item) => total + Number(item.assessmentActiveSeconds ?? 0), 0) / activeRecords.length) : 0,
          awaitingMarking: relevantAttempts.filter((attempt) => attempt.status === "awaiting_marking").length,
          feedbackPending: actionableFeedback.filter((attempt) => attempt.lessonId === lesson.id && courseLearners.some((learner) => learner.enrollment.id === attempt.enrollmentId)).length,
          supportLocks: assessmentSupportLocks.filter((item) => item.lessonId === lesson.id).length,
        };
      });

      const curriculumQuestions = questions.map((question) => {
        const lesson = lessons.find((item) => item.id === question.lessonId)!;
        const module = modules.find((item) => item.id === lesson.moduleId)!;
        const courseEnrollmentIds = new Set(learners.filter((item) => item.course.id === module.courseId).map((item) => item.enrollment.id));
        const relevantAttempts = attempts.filter((attempt) => courseEnrollmentIds.has(attempt.enrollmentId) && attempt.lessonId === lesson.id);
        const attemptById = new Map(relevantAttempts.map((attempt) => [attempt.id, attempt]));
        const firstScoredByEnrollment = new Map<number, { score: number; takenAt: Date }>();
        responses.filter((response) => response.questionId === question.id && response.score !== null).forEach((response) => {
          const attempt = attemptById.get(response.attemptId);
          if (!attempt) return;
          const existing = firstScoredByEnrollment.get(attempt.enrollmentId);
          if (!existing || attempt.takenAt < existing.takenAt) firstScoredByEnrollment.set(attempt.enrollmentId, { score: response.score!, takenAt: attempt.takenAt });
        });
        const scores = Array.from(firstScoredByEnrollment.values()).map((item) => item.score);
        const questionPassMark = question.questionType === "multiple_choice"
          ? AUTOMATIC_ASSESSMENT_PASS_MARK
          : lesson.assessmentPassMark;
        const correctRate = scores.length ? Math.round((scores.filter((score) => score >= questionPassMark).length / scores.length) * 100) : null;
        return {
          courseId: module.courseId,
          lessonId: lesson.id,
          lessonTitle: lesson.title,
          id: question.id,
          questionType: question.questionType,
          prompt: question.prompt,
          scoredLearners: scores.length,
          firstAttemptCorrectRate: correctRate,
          firstAttemptAverageScore: scores.length ? Math.round(scores.reduce((total, score) => total + score, 0) / scores.length) : null,
          difficulty: scores.length < 5 ? "insufficient_data" as const : correctRate! < 50 ? "high" as const : correctRate! < 75 ? "medium" as const : "low" as const,
          awaitingMarking: relevantAttempts.filter((attempt) => attempt.status === "awaiting_marking").length,
          supportLocks: assessmentSupportLocks.filter((item) => item.questionId === question.id).length,
        };
      });

      return { asOf, courses: courseScope.map((course) => ({ id: course.id, title: course.title, status: course.status, estimatedMinutes: course.estimatedMinutes })), metrics, learners, curriculum: { lessons: curriculumLessons, questions: curriculumQuestions } };
    }),

    markingQueue: instructorProcedure.query(async ({ ctx }) => {
      const courseIds = await getInstructorCourseIds(ctx.user);
      if (courseIds?.length === 0) return [];
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const rows = await db.select({ attempt: academyAssessmentAttempts, enrollment: academyEnrollments, lesson: academyLessons, course: academyCourses, agent: { id: users.id, name: users.name, email: users.email } })
        .from(academyAssessmentAttempts)
        .innerJoin(academyEnrollments, eq(academyEnrollments.id, academyAssessmentAttempts.enrollmentId))
        .innerJoin(academyLessons, eq(academyLessons.id, academyAssessmentAttempts.lessonId))
        .innerJoin(academyModules, and(eq(academyModules.id, academyLessons.moduleId), eq(academyModules.courseId, academyEnrollments.courseId)))
        .innerJoin(academyCourses, eq(academyCourses.id, academyModules.courseId))
        .innerJoin(users, eq(users.id, academyEnrollments.agentId))
        // Document-upload assessments have their own secure review queue below.
        // They have no in-Portal question responses and must never be sent to
        // the written-marking or AI-review workflow.
        .where(and(
          eq(academyAssessmentAttempts.status, "awaiting_marking"),
          eq(academyLessons.assessmentMode, "quiz"),
          isNull(academyLessons.archivedAt),
          courseIds === null ? undefined : inArray(academyEnrollments.courseId, courseIds),
          courseIds === null ? undefined : ne(academyEnrollments.agentId, ctx.user.id),
        ))
        .orderBy(asc(academyAssessmentAttempts.takenAt));
      const attemptIds = rows.map((row) => row.attempt.id);
      const lessonIds = Array.from(new Set(rows.map((row) => row.lesson.id)));
      const responses = attemptIds.length ? await db.select().from(academyAssessmentResponses).where(inArray(academyAssessmentResponses.attemptId, attemptIds)) : [];
      const questions = lessonIds.length ? await db.select().from(academyQuestions).where(inArray(academyQuestions.lessonId, lessonIds)).orderBy(asc(academyQuestions.sortOrder)) : [];
      const enrollmentIds = Array.from(new Set(rows.map((row) => row.enrollment.id)));
      // AI suggestions are an append-only internal audit record. Only the
      // newest recorded review for an awaiting-marking attempt is displayed;
      // previous runs remain preserved in the Academy audit history.
      const aiReviewEvents = enrollmentIds.length
        ? await db.select().from(academyAuditLog)
          .where(and(
            inArray(academyAuditLog.enrollmentId, enrollmentIds),
            eq(academyAuditLog.action, ACADEMY_AI_REVIEW_AUDIT_ACTION),
          ))
          .orderBy(desc(academyAuditLog.createdAt), desc(academyAuditLog.id))
        : [];
      const aiReviewByAttemptId = new Map<number, {
        generatedAt: Date;
        model: string;
        suggestions: NonNullable<ReturnType<typeof parseAcademyAiMarkingAuditMetadata>>["suggestions"];
      }>();
      for (const event of aiReviewEvents) {
        const metadata = parseAcademyAiMarkingAuditMetadata(event.metadata);
        if (!metadata || !attemptIds.includes(metadata.attemptId) || aiReviewByAttemptId.has(metadata.attemptId)) continue;
        aiReviewByAttemptId.set(metadata.attemptId, {
          generatedAt: event.createdAt,
          model: metadata.model,
          suggestions: metadata.suggestions,
        });
      }
      return rows.map((row) => ({
        attempt: isFullAdmin(ctx.user) ? row.attempt : teachingAttempt(row.attempt),
        enrollment: { id: row.enrollment.id, agentId: row.enrollment.agentId, courseId: row.enrollment.courseId },
        course: { id: row.course.id, title: row.course.title },
        lesson: { id: row.lesson.id, title: row.lesson.title, assessmentPassMark: row.lesson.assessmentPassMark },
        agent: { id: row.agent.id, name: row.agent.name, email: row.agent.email },
        aiReview: aiReviewByAttemptId.get(row.attempt.id) ?? null,
        responses: questions.filter((question) => question.lessonId === row.lesson.id && question.questionType === "free_text" && responses.some((item) => item.attemptId === row.attempt.id && item.questionId === question.id)).map((question) => {
          const response = responses.find((item) => item.attemptId === row.attempt.id && item.questionId === question.id);
          // The marking guide is deliberately available only in this admin-only queue.
          return { questionId: question.id, prompt: question.prompt, explanation: question.explanation, responseText: response?.responseText ?? "", maxWords: question.maxWords };
        }),
      }));
    }),

    documentMarkingQueue: instructorProcedure.query(async ({ ctx }) => {
      const courseIds = await getInstructorCourseIds(ctx.user);
      if (courseIds?.length === 0) return [];
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const rows = await db.select({ attempt: academyAssessmentAttempts, enrollment: academyEnrollments, lesson: academyLessons, course: academyCourses, agent: { id: users.id, name: users.name, email: users.email } })
        .from(academyAssessmentAttempts)
        .innerJoin(academyEnrollments, eq(academyEnrollments.id, academyAssessmentAttempts.enrollmentId))
        .innerJoin(academyLessons, eq(academyLessons.id, academyAssessmentAttempts.lessonId))
        .innerJoin(academyModules, and(eq(academyModules.id, academyLessons.moduleId), eq(academyModules.courseId, academyEnrollments.courseId)))
        .innerJoin(academyCourses, eq(academyCourses.id, academyModules.courseId))
        .innerJoin(users, eq(users.id, academyEnrollments.agentId))
        .where(and(eq(academyAssessmentAttempts.status, "awaiting_marking"), eq(academyLessons.assessmentMode, "document_upload"),
          isNull(academyLessons.archivedAt),
          courseIds === null ? undefined : inArray(academyEnrollments.courseId, courseIds),
          courseIds === null ? undefined : ne(academyEnrollments.agentId, ctx.user.id)))
        .orderBy(asc(academyAssessmentAttempts.takenAt));
      return rows.filter((row) => !!row.attempt.submissionFileKey).map((row) => ({
        attempt: {
          id: row.attempt.id,
          takenAt: row.attempt.takenAt,
          submissionFileName: row.attempt.submissionFileName,
          submissionMimeType: row.attempt.submissionMimeType,
          submissionFileSize: row.attempt.submissionFileSize,
          assessmentTemplateName: row.attempt.assessmentTemplateName,
          assessmentTemplateMimeType: row.attempt.assessmentTemplateMimeType,
        },
        enrollment: { id: row.enrollment.id, agentId: row.enrollment.agentId, courseId: row.enrollment.courseId },
        course: { id: row.course.id, title: row.course.title },
        lesson: { id: row.lesson.id, title: row.lesson.title, assessmentPassMark: row.lesson.assessmentPassMark },
        agent: { id: row.agent.id, name: row.agent.name, email: row.agent.email },
        submissionDownloadUrl: createAcademyDocumentDownloadUrl({ kind: "submission", scope: "staff", userId: ctx.user.id, enrollmentId: row.enrollment.id, lessonId: row.lesson.id, attemptId: row.attempt.id }, ACADEMY_PORTAL_URL),
        templateDownloadUrl: row.attempt.assessmentTemplateKey
          ? createAcademyDocumentDownloadUrl({ kind: "template", scope: "staff", userId: ctx.user.id, enrollmentId: row.enrollment.id, lessonId: row.lesson.id, attemptId: row.attempt.id }, ACADEMY_PORTAL_URL)
          : null,
      }));
    }),

    generateAiMarkingReview: adminProcedure.input(z.object({
      attemptId: z.number().int().positive(),
    })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [row] = await db.select({ attempt: academyAssessmentAttempts, enrollment: academyEnrollments, lesson: academyLessons, course: academyCourses, agent: users })
        .from(academyAssessmentAttempts)
        .innerJoin(academyEnrollments, eq(academyEnrollments.id, academyAssessmentAttempts.enrollmentId))
        .innerJoin(academyLessons, eq(academyLessons.id, academyAssessmentAttempts.lessonId))
        .innerJoin(academyModules, eq(academyModules.id, academyLessons.moduleId))
        .innerJoin(academyCourses, eq(academyCourses.id, academyModules.courseId))
        .innerJoin(users, eq(users.id, academyEnrollments.agentId))
        .where(and(eq(academyAssessmentAttempts.id, input.attemptId), isNull(academyLessons.archivedAt))).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Assessment submission not found" });
      if (row.lesson.assessmentMode !== "quiz") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Document uploads must be reviewed in the document assessment queue" });
      }
      if (row.attempt.status !== "awaiting_marking") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "AI review is available only while this written assessment awaits staff marking" });
      }

      const questions = await db.select().from(academyQuestions)
        .where(eq(academyQuestions.lessonId, row.lesson.id)).orderBy(asc(academyQuestions.sortOrder));
      const savedResponses = await db.select().from(academyAssessmentResponses)
        .where(eq(academyAssessmentResponses.attemptId, row.attempt.id));
      const writtenQuestions = questions.flatMap((question) => {
        if (question.questionType !== "free_text") return [];
        const response = savedResponses.find((item) => item.questionId === question.id);
        return response ? [{
          questionId: question.id,
          prompt: question.prompt,
          markingGuide: question.explanation,
          responseText: response.responseText,
        }] : [];
      });
      if (!writtenQuestions.length) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This assessment has no written answers to review" });
      }

      const { invokeLLM } = await import("./_core/llm");
      const suggestions = [] as ReturnType<typeof parseAcademyAiMarkingResponse>;
      try {
        for (const questionBatch of splitAcademyAiMarkingQuestions(writtenQuestions)) {
          const result = await invokeLLM({
            model: ACADEMY_AI_MARKING_MODEL,
            // gpt-5.5 uses OpenAI's reasoning and completion-token fields.
            // Do not send generic Gemini/Claude thinking controls here.
            reasoning: { effort: "low" },
            max_completion_tokens: 4_000,
            messages: [
              {
                role: "system",
                content: "You provide structured internal review suggestions for trained staff. You never make final learner decisions.",
              },
              {
                role: "user",
                content: buildAcademyAiMarkingPrompt({
                  courseTitle: row.course.title,
                  lessonTitle: row.lesson.title,
                  questions: questionBatch,
                }),
              },
            ],
          });
          const content = result.choices[0]?.message?.content;
          if (typeof content !== "string") throw new Error("The AI review did not return text");
          suggestions.push(...parseAcademyAiMarkingResponse(content, questionBatch.map((question) => question.questionId)));
        }
      } catch (error) {
        console.error("[AcademyAIReview] Review generation failed", {
          model: ACADEMY_AI_MARKING_MODEL,
          reason: error instanceof Error ? error.message : "Unknown AI review error",
        });
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "The AI review is temporarily unavailable. No grade or feedback has been changed; please try again.",
        });
      }

      // This AI review is for staff guidance only. It never writes a score,
      // changes assessment status, contacts the learner or grants progression.
      await addAudit({
        agentId: row.agent.id,
        courseId: row.course.id,
        enrollmentId: row.enrollment.id,
        actorId: ctx.user.id,
        action: ACADEMY_AI_REVIEW_AUDIT_ACTION,
        summary: `AI review generated for ${writtenQuestions.length} written ${writtenQuestions.length === 1 ? "response" : "responses"} in ${row.lesson.title}; staff review and release remain required`,
        metadata: {
          version: 1,
          attemptId: row.attempt.id,
          model: ACADEMY_AI_MARKING_MODEL,
          sourceQuestions: writtenQuestions,
          suggestions,
        },
      });
      return { success: true, reviewedResponses: suggestions.length };
    }),

    markWrittenAssessment: instructorProcedure.input(z.object({
      attemptId: z.number().int().positive(),
      feedback: z.string().trim().min(3).max(10_000),
      responses: z.array(z.object({ questionId: z.number().int().positive(), score: z.number().int().min(0).max(100), feedback: z.string().trim().min(3).max(10_000) })).min(1).max(MAX_ACADEMY_ASSESSMENT_QUESTIONS),
    })).mutation(async ({ ctx, input }) => {
      const scope = await requireAcademyAttempt(ctx.user, input.attemptId);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [row] = await db.select({ attempt: academyAssessmentAttempts, enrollment: academyEnrollments, lesson: academyLessons, course: academyCourses, agent: { id: users.id, name: users.name, email: users.email } })
        .from(academyAssessmentAttempts)
        .innerJoin(academyEnrollments, eq(academyEnrollments.id, academyAssessmentAttempts.enrollmentId))
        .innerJoin(academyLessons, eq(academyLessons.id, academyAssessmentAttempts.lessonId))
        .innerJoin(academyModules, and(eq(academyModules.id, academyLessons.moduleId), eq(academyModules.courseId, academyEnrollments.courseId)))
        .innerJoin(academyCourses, eq(academyCourses.id, academyModules.courseId))
        .innerJoin(users, eq(users.id, academyEnrollments.agentId))
        .where(and(eq(academyAssessmentAttempts.id, input.attemptId), eq(academyEnrollments.id, scope.enrollmentId), eq(academyLessons.id, scope.lessonId), eq(academyEnrollments.courseId, scope.courseId), eq(academyEnrollments.agentId, scope.learnerId), isNull(academyLessons.archivedAt))).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Assessment submission not found" });
      if (row.lesson.assessmentMode !== "quiz") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Document uploads must be reviewed in the document assessment queue" });
      }
      if (row.attempt.status !== "awaiting_marking") throw new TRPCError({ code: "BAD_REQUEST", message: "This written assessment has already been marked" });
      const questions = await db.select().from(academyQuestions).where(eq(academyQuestions.lessonId, row.lesson.id)).orderBy(asc(academyQuestions.sortOrder));
      const currentResponses = await db.select().from(academyAssessmentResponses).where(eq(academyAssessmentResponses.attemptId, row.attempt.id));
      const writtenQuestions = questions.filter((question) => question.questionType === "free_text" && currentResponses.some((response) => response.questionId === question.id));
      const grades = new Map(input.responses.map((response) => [response.questionId, response]));
      if (grades.size !== input.responses.length || currentResponses.some((response) => !questions.some((question) => question.id === response.questionId))) throw new TRPCError({ code: "BAD_REQUEST", message: "Assessment response question relationships are inconsistent" });
      if (grades.size !== writtenQuestions.length || writtenQuestions.some((question) => !grades.has(question.id))) throw new TRPCError({ code: "BAD_REQUEST", message: "Score and feedback are required for every written response" });
      if (writtenQuestions.some((question) => !currentResponses.some((response) => response.questionId === question.id))) throw new TRPCError({ code: "BAD_REQUEST", message: "One or more written responses could not be found" });
      const now = new Date();
      await recordStaffOperation(ctx.user, "academy.written_assessment_mark", { courseId: scope.courseId, targetUserId: scope.learnerId, attemptId: input.attemptId, phase: "authorized_write", scores: input.responses.map(({ questionId, score }) => ({ questionId, score })) });
      for (const question of writtenQuestions) {
        const grade = grades.get(question.id)!;
        await db.update(academyAssessmentResponses).set({ score: grade.score, feedback: grade.feedback, gradedById: ctx.user.id, gradedAt: now })
          .where(and(eq(academyAssessmentResponses.attemptId, row.attempt.id), eq(academyAssessmentResponses.questionId, question.id)));
      }
      const attempts = await db.select().from(academyAssessmentAttempts)
        .where(and(eq(academyAssessmentAttempts.enrollmentId, row.enrollment.id), eq(academyAssessmentAttempts.lessonId, row.lesson.id)));
      const attemptIds = attempts.map((attempt) => attempt.id);
      const responses = attemptIds.length ? await db.select().from(academyAssessmentResponses).where(inArray(academyAssessmentResponses.attemptId, attemptIds)) : [];
      const resets = await db.select().from(academyAssessmentQuestionResets)
        .where(and(eq(academyAssessmentQuestionResets.enrollmentId, row.enrollment.id), eq(academyAssessmentQuestionResets.lessonId, row.lesson.id)));
      const currentAttempt = attempts.find((attempt) => attempt.id === row.attempt.id)!;
      const allAttempts = attempts.map((attempt) => attempt.id === row.attempt.id ? { ...attempt, status: "feedback_pending" } : attempt);
      const states = deriveQuestionResitStates({ questions, attempts: allAttempts, responses, resets, passMark: row.lesson.assessmentPassMark });
      const writtenStates = states.filter((state) => questions.find((question) => question.id === state.questionId)?.questionType === "free_text");
      const score = Math.round(writtenStates.reduce((total, state) => total + (state.lastScore ?? 0), 0) / Math.max(writtenStates.length, 1));
      const automaticQuestionsPassed = questions
        .filter((question) => question.questionType === "multiple_choice")
        .every((question) => states.find((state) => state.questionId === question.id)?.passed);
      const lowWrittenAnswer = writtenStates
        .some((state) => (state.lastScore ?? 0) < WRITTEN_ANSWER_INTERVENTION_MARK);
      const passed = automaticQuestionsPassed && !lowWrittenAnswer && score >= row.lesson.assessmentPassMark;
      const finalStates = deriveQuestionResitStates({
        questions,
        attempts: allAttempts.map((attempt) => attempt.id === currentAttempt.id ? { ...attempt, passed } : attempt),
        responses,
        resets,
        passMark: row.lesson.assessmentPassMark,
      });
      await db.update(academyAssessmentAttempts).set({ status: "feedback_pending", score, passed, graderFeedback: input.feedback, gradedById: ctx.user.id, gradedAt: now }).where(eq(academyAssessmentAttempts.id, currentAttempt.id));
      await addAudit({ agentId: row.agent.id, courseId: row.course.id, enrollmentId: row.enrollment.id, actorId: ctx.user.id, action: "assessment_marked", summary: `Marked ${writtenQuestions.length} written ${writtenQuestions.length === 1 ? "response" : "responses"} for ${row.lesson.title} (${score}% — ${passed ? "passed" : "targeted resit needed"})`, metadata: { attemptId: row.attempt.id, score, passed, passMark: row.lesson.assessmentPassMark, staffApprovedScores: input.responses.map(({ questionId, score: responseScore }) => ({ questionId, score: responseScore })), finalFeedbackReleased: true, outstandingQuestionIds: finalStates.filter((state) => !state.passed).map((state) => state.questionId) } });
      await createInAppNotification({ userId: row.agent.id, message: `Your ${row.course.title} assessment feedback is ready. Please read and acknowledge it before continuing.`, linkUrl: `/academy/course/${row.enrollment.id}`, isUrgent: true });
      await sendAcademyAgentEmail({
        userId: row.agent.id,
        email: row.agent.email,
        name: row.agent.name,
        subject: `Your JLT Academy feedback is ready — ${row.lesson.title}`,
        triggerKey: "academy_assessment_feedback_ready",
        html: `<p>Hi ${escapeAcademyEmailHtml((row.agent.name ?? "there").split(" ")[0])},</p><p>Your written assessment feedback for <strong>${escapeAcademyEmailHtml(row.lesson.title)}</strong> is ready in the JLT Academy.</p><p>${passed ? `You achieved the required ${row.lesson.assessmentPassMark}% overall standard. Please read and acknowledge the feedback to record this lesson as complete.` : `Please read the feedback, acknowledge it, then revisit only the answers marked for resubmission when you are ready.`}</p><p><a href="${ACADEMY_PORTAL_URL}/academy/course/${row.enrollment.id}">Open your Academy feedback</a></p>`,
      });
      return { score, passed, passMark: row.lesson.assessmentPassMark };
    }),

    markDocumentAssessment: instructorProcedure.input(z.object({
      attemptId: z.number().int().positive(),
      score: z.number().int().min(0).max(100),
      feedback: z.string().trim().min(3).max(10_000),
    })).mutation(async ({ ctx, input }) => {
      const scope = await requireAcademyAttempt(ctx.user, input.attemptId);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [row] = await db.select({ attempt: academyAssessmentAttempts, enrollment: academyEnrollments, lesson: academyLessons, course: academyCourses, agent: { id: users.id, name: users.name, email: users.email } })
        .from(academyAssessmentAttempts)
        .innerJoin(academyEnrollments, eq(academyEnrollments.id, academyAssessmentAttempts.enrollmentId))
        .innerJoin(academyLessons, eq(academyLessons.id, academyAssessmentAttempts.lessonId))
        .innerJoin(academyModules, and(eq(academyModules.id, academyLessons.moduleId), eq(academyModules.courseId, academyEnrollments.courseId)))
        .innerJoin(academyCourses, eq(academyCourses.id, academyModules.courseId))
        .innerJoin(users, eq(users.id, academyEnrollments.agentId))
        .where(and(eq(academyAssessmentAttempts.id, input.attemptId), eq(academyEnrollments.id, scope.enrollmentId), eq(academyLessons.id, scope.lessonId), eq(academyEnrollments.courseId, scope.courseId), eq(academyEnrollments.agentId, scope.learnerId), isNull(academyLessons.archivedAt))).limit(1);
      if (!row || row.lesson.assessmentMode !== "document_upload" || !row.attempt.submissionFileKey) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Document assessment submission not found" });
      }
      if (row.attempt.status !== "awaiting_marking") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This document assessment has already been marked" });
      }
      const now = new Date();
      const passed = input.score >= row.lesson.assessmentPassMark;
      await recordStaffOperation(ctx.user, "academy.document_assessment_mark", { courseId: scope.courseId, targetUserId: scope.learnerId, attemptId: input.attemptId, score: input.score, passed, phase: "authorized_write" });
      await db.update(academyAssessmentAttempts).set({
        status: "feedback_pending",
        score: input.score,
        passed,
        graderFeedback: input.feedback,
        gradedById: ctx.user.id,
        gradedAt: now,
      }).where(eq(academyAssessmentAttempts.id, row.attempt.id));
      await addAudit({
        agentId: row.agent.id,
        courseId: row.course.id,
        enrollmentId: row.enrollment.id,
        actorId: ctx.user.id,
        action: "document_assessment_marked",
        summary: `Marked document assessment for ${row.lesson.title} (${input.score}% — ${passed ? "passed" : "resubmission needed"})`,
        metadata: { attemptId: row.attempt.id, score: input.score, passed, passMark: row.lesson.assessmentPassMark, submittedFileName: row.attempt.submissionFileName },
      });
      await createInAppNotification({
        userId: row.agent.id,
        message: `Your ${row.course.title} document assessment feedback is ready. Please read and acknowledge it before continuing.`,
        linkUrl: `/academy/course/${row.enrollment.id}`,
        isUrgent: true,
      });
      await sendAcademyAgentEmail({
        userId: row.agent.id,
        email: row.agent.email,
        name: row.agent.name,
        subject: `Your JLT Academy feedback is ready — ${row.lesson.title}`,
        triggerKey: "academy_document_assessment_feedback_ready",
        html: `<p>Hi ${escapeAcademyEmailHtml((row.agent.name ?? "there").split(" ")[0])},</p><p>Your document assessment feedback for <strong>${escapeAcademyEmailHtml(row.lesson.title)}</strong> is ready in the JLT Academy.</p><p>${passed ? `You achieved the required ${row.lesson.assessmentPassMark}% standard. Please read and acknowledge the feedback to record this lesson as complete.` : "Please read the feedback, acknowledge it, then update and upload a new document version when you are ready."}</p><p><a href="${ACADEMY_PORTAL_URL}/academy/course/${row.enrollment.id}">Open your Academy feedback</a></p>`,
      });
      return { score: input.score, passed, passMark: row.lesson.assessmentPassMark };
    }),

    supportQueue: adminProcedure.query(async () => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const rows = await db.select({ attempt: academyAssessmentAttempts, enrollment: academyEnrollments, lesson: academyLessons, course: academyCourses, agent: users })
        .from(academyAssessmentAttempts)
        .innerJoin(academyEnrollments, eq(academyEnrollments.id, academyAssessmentAttempts.enrollmentId))
        .innerJoin(academyLessons, eq(academyLessons.id, academyAssessmentAttempts.lessonId))
        .innerJoin(academyModules, eq(academyModules.id, academyLessons.moduleId))
        .innerJoin(academyCourses, eq(academyCourses.id, academyModules.courseId))
        .innerJoin(users, eq(users.id, academyEnrollments.agentId))
        .where(isNull(academyLessons.archivedAt));
      const enrollmentIds = Array.from(new Set(rows.map((row) => row.enrollment.id)));
      const lessonIds = Array.from(new Set(rows.map((row) => row.lesson.id)));
      const attemptIds = rows.map((row) => row.attempt.id);
      const responses = attemptIds.length ? await db.select().from(academyAssessmentResponses).where(inArray(academyAssessmentResponses.attemptId, attemptIds)) : [];
      const questions = lessonIds.length ? await db.select().from(academyQuestions).where(inArray(academyQuestions.lessonId, lessonIds)).orderBy(asc(academyQuestions.sortOrder)) : [];
      const resets = enrollmentIds.length ? await db.select().from(academyAssessmentQuestionResets).where(inArray(academyAssessmentQuestionResets.enrollmentId, enrollmentIds)) : [];
      const grouped = new Map<string, typeof rows>();
      for (const row of rows) {
        const key = `${row.enrollment.id}:${row.lesson.id}`;
        grouped.set(key, [...(grouped.get(key) ?? []), row]);
      }
      return Array.from(grouped.values()).flatMap((group) => {
        const first = group[0]!;
        const lessonQuestions = questions.filter((question) => question.lessonId === first.lesson.id);
        const states = deriveQuestionResitStates({
          questions: lessonQuestions,
          attempts: group.map((item) => item.attempt),
          responses: responses.filter((response) => group.some((item) => item.attempt.id === response.attemptId)),
          resets: resets.filter((reset) => reset.enrollmentId === first.enrollment.id && reset.lessonId === first.lesson.id),
          passMark: first.lesson.assessmentPassMark,
        });
        return states.filter((state) => state.supportRequired).map((state) => {
          const question = lessonQuestions.find((item) => item.id === state.questionId)!;
          return {
            enrollment: { id: first.enrollment.id, agentId: first.enrollment.agentId, courseId: first.enrollment.courseId },
            agent: { id: first.agent.id, name: first.agent.name, email: first.agent.email },
            course: { id: first.course.id, title: first.course.title },
            lesson: { id: first.lesson.id, title: first.lesson.title, assessmentPassMark: first.lesson.assessmentPassMark },
            // Include the private guide so staff can give focused coaching before reopening.
            question: { id: question.id, prompt: question.prompt, explanation: question.explanation, questionType: question.questionType },
            attemptCount: state.attemptCount,
            lastScore: state.lastScore,
          };
        });
      });
    }),

    resetQuestionAttempts: adminProcedure.input(z.object({
      enrollmentId: z.number().int().positive(),
      lessonId: z.number().int().positive(),
      questionId: z.number().int().positive(),
      reason: z.string().trim().min(3).max(10_000),
    })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [enrollment] = await db.select().from(academyEnrollments).where(eq(academyEnrollments.id, input.enrollmentId)).limit(1);
      const [lesson] = await db.select(legacyAcademyLessonColumns).from(academyLessons).where(and(eq(academyLessons.id, input.lessonId), isNull(academyLessons.archivedAt))).limit(1);
      const [question] = await db.select().from(academyQuestions).where(and(eq(academyQuestions.id, input.questionId), eq(academyQuestions.lessonId, input.lessonId))).limit(1);
      if (!enrollment || !lesson || !question) throw new TRPCError({ code: "NOT_FOUND", message: "Assessment question not found" });
      const [module] = await db.select().from(academyModules).where(and(eq(academyModules.id, lesson.moduleId), eq(academyModules.courseId, enrollment.courseId))).limit(1);
      if (!module) throw new TRPCError({ code: "FORBIDDEN", message: "Question does not belong to this enrolment" });
      const attempts = await db.select().from(academyAssessmentAttempts)
        .where(and(eq(academyAssessmentAttempts.enrollmentId, enrollment.id), eq(academyAssessmentAttempts.lessonId, lesson.id)));
      const attemptIds = attempts.map((attempt) => attempt.id);
      const responses = attemptIds.length ? await db.select().from(academyAssessmentResponses).where(inArray(academyAssessmentResponses.attemptId, attemptIds)) : [];
      const resets = await db.select().from(academyAssessmentQuestionResets)
        .where(and(eq(academyAssessmentQuestionResets.enrollmentId, enrollment.id), eq(academyAssessmentQuestionResets.lessonId, lesson.id)));
      const state = deriveQuestionResitStates({ questions: [question], attempts, responses, resets, passMark: lesson.assessmentPassMark })[0]!;
      if (!state.supportRequired) throw new TRPCError({ code: "BAD_REQUEST", message: "Only questions that have reached three unsuccessful attempts can be reset for support" });
      const now = new Date();
      await db.insert(academyAssessmentQuestionResets).values({ enrollmentId: enrollment.id, lessonId: lesson.id, questionId: question.id, resetById: ctx.user.id, reason: input.reason } as any);
      await db.update(academyLessonProgress).set({ completedAt: null, lastViewedAt: now }).where(and(eq(academyLessonProgress.enrollmentId, enrollment.id), eq(academyLessonProgress.lessonId, lesson.id)));
      await db.update(academyEnrollments).set({ status: "in_progress", completedAt: null, completionOutcomeAppliedAt: null }).where(eq(academyEnrollments.id, enrollment.id));
      await createInAppNotification({ userId: enrollment.agentId, message: `Your JLT Academy question in ${lesson.title} has been reopened following support. Please try it again when you are ready.`, linkUrl: `/academy/course/${enrollment.id}`, isUrgent: true });
      const [agent] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, enrollment.agentId)).limit(1);
      await sendAcademyAgentEmail({
        userId: enrollment.agentId,
        email: agent?.email ?? null,
        name: agent?.name ?? null,
        subject: `Your JLT Academy question has been reopened — ${lesson.title}`,
        triggerKey: "academy_question_reopened",
        html: `<p>Hi ${escapeAcademyEmailHtml((agent?.name ?? "there").split(" ")[0])},</p><p>Following support from the JLT team, your knowledge-check question in <strong>${escapeAcademyEmailHtml(lesson.title)}</strong> has been reopened.</p><p>You can now return to the lesson and try it again when you are ready.</p><p><a href="${ACADEMY_PORTAL_URL}/academy/course/${enrollment.id}">Continue in JLT Academy</a></p>`,
      });
      await addAudit({ agentId: enrollment.agentId, courseId: enrollment.courseId, enrollmentId: enrollment.id, actorId: ctx.user.id, action: "assessment_question_reset", summary: `Reset question after three unsuccessful attempts: ${question.prompt}`, metadata: { lessonId: lesson.id, questionId: question.id, reason: input.reason, previousAttempts: state.attemptCount } });
      return { success: true };
    }),

    editor: instructorProcedure.input(z.object({ courseId: z.number().int().positive() })).query(async ({ ctx, input }) => {
      await requireInstructorCourse(ctx.user, input.courseId);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [course] = await db.select().from(academyCourses).where(eq(academyCourses.id, input.courseId)).limit(1);
      if (!course) throw new TRPCError({ code: "NOT_FOUND", message: "Course not found" });
      return { course, ...(await courseStructure(course.id, { includeArchived: true })) };
    }),

    saveCourse: instructorProcedure.input(courseInput).mutation(async ({ ctx, input }) => {
      if (!isFullAdmin(ctx.user) && !input.id) throw new TRPCError({ code: "FORBIDDEN", message: "Instructors can only edit assigned existing courses" });
      if (input.id) await requireInstructorCourse(ctx.user, input.id);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [existingDesignation] = input.id ? await db.select().from(academyCourses).where(eq(academyCourses.id, input.id)).limit(1) : [];
      if (input.id && !existingDesignation) throw new TRPCError({ code: "NOT_FOUND", message: "Course not found" });
      const isFirstClassTraining = input.isFirstClassTraining ?? existingDesignation?.isFirstClassTraining ?? false;
      if (!isFullAdmin(ctx.user) && isFirstClassTraining !== (existingDesignation?.isFirstClassTraining ?? false)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "First Class course designation is administrator-only" });
      }
      if (!assertExclusiveAcademyCourseDesignation({ ...input, isFirstClassTraining })) throw new TRPCError({ code: "BAD_REQUEST", message: "Core Academy, Accelerator and First Class designations are mutually exclusive" });
      if (!isFullAdmin(ctx.user)) {
        const [existingCourse] = await db.select().from(academyCourses).where(eq(academyCourses.id, input.id!)).limit(1);
        if (!existingCourse) throw new TRPCError({ code: "NOT_FOUND", message: "Course not found" });
        if (input.isCoreAcademy !== existingCourse.isCoreAcademy || input.isAcceleratorJourney !== existingCourse.isAcceleratorJourney) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Course-wide Academy and Accelerator flags are administrator-only" });
        }
        await assertAcademyImageUrls(ctx.user, input.id!, input.coverImageUrl ? [input.coverImageUrl] : [], existingCourse.coverImageUrl ? [existingCourse.coverImageUrl] : []);
      }
      const coverImageUrl = normaliseOptionalText(input.coverImageUrl);
      if (coverImageUrl && !safeHttpsUrl(coverImageUrl)) throw new TRPCError({ code: "BAD_REQUEST", message: "Course cover image must use HTTPS" });
      const payload = { title: input.title, summary: normaliseOptionalText(input.summary), coverImageUrl, isCoreAcademy: input.isCoreAcademy, isAcceleratorJourney: input.isAcceleratorJourney, isFirstClassTraining, estimatedMinutes: input.estimatedMinutes, updatedById: ctx.user.id };
      if (input.id && isFirstClassTraining) {
        if (isFullAdmin(ctx.user)) {
          return convertFirstClassCourseResources({ db, actor: ctx.user, req: ctx.req, courseId: input.id, expectedCourse: existingDesignation!, payload });
        }
        const { lessons } = await courseStructure(input.id, { includeArchived: true });
        for (const lesson of lessons) await assertFirstClassTeachingAttachment(input.id, lesson);
      }
      if (input.id) {
        await recordStaffOperation(ctx.user, "academy.course_update", { courseId: input.id, phase: "authorized_write", title: input.title });
        if (isFullAdmin(ctx.user) && input.isCoreAcademy) await db.update(academyCourses).set({ isCoreAcademy: false }).where(and(eq(academyCourses.isCoreAcademy, true), eq(academyCourses.status, "published")));
        const { isCoreAcademy, isAcceleratorJourney, isFirstClassTraining: _firstClassDesignation, ...teachingPayload } = payload;
        await db.update(academyCourses).set((isFullAdmin(ctx.user) ? payload : teachingPayload) as any).where(eq(academyCourses.id, input.id));
        await addAudit({ courseId: input.id, actorId: ctx.user.id, action: "course_updated", summary: `Updated Academy course: ${input.title}` });
        return { id: input.id };
      }
      // TiDB accepts this exact prepared statement, while Drizzle's all-column
      // DEFAULT projection has failed on production for newly-created records.
      const pool = await getRawDbPool();
      if (!pool) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [result] = await pool.execute(
        `INSERT INTO academy_courses
          (title, summary, coverImageUrl, isCoreAcademy, isAcceleratorJourney, isFirstClassTraining, estimatedMinutes, createdById, updatedById)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [payload.title, payload.summary, payload.coverImageUrl, payload.isCoreAcademy, payload.isAcceleratorJourney, payload.isFirstClassTraining, payload.estimatedMinutes, ctx.user.id, ctx.user.id],
      );
      const id = Number((result as any).insertId);
      if (!Number.isSafeInteger(id) || id < 1) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Academy course insert did not return an ID" });
      }
      await addAudit({ courseId: id, actorId: ctx.user.id, action: "course_created", summary: `Created Academy course: ${input.title}` });
      return { id };
    }),

    setCourseStatus: adminProcedure.input(z.object({ courseId: z.number().int().positive(), status: z.enum(["draft", "published", "archived"]) })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [course] = await db.select().from(academyCourses).where(eq(academyCourses.id, input.courseId)).limit(1);
      if (!course) throw new TRPCError({ code: "NOT_FOUND", message: "Course not found" });
      if (input.status === "published") {
        if (!assertExclusiveAcademyCourseDesignation(course)) throw new TRPCError({ code: "BAD_REQUEST", message: "Core Academy, Accelerator and First Class designations are mutually exclusive" });
        const structure = await courseStructure(course.id);
        if (!structure.lessons.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Add at least one lesson before publishing a course" });
        if (course.isFirstClassTraining) {
          const lessons = await getAcademyLessonsForModules(structure.modules.map((module) => module.id), { includeArchived: true });
          for (const lesson of lessons) await assertFirstClassTeachingAttachment(course.id, lesson);
        }
        const incompleteKnowledgeChecks = structure.modules.flatMap((module) => module.lessons)
          .filter((lesson) => lesson.requiresAssessment && lesson.assessmentMode !== "document_upload" && lesson.questions.length === 0);
        if (incompleteKnowledgeChecks.length) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Add at least one question before publishing: ${incompleteKnowledgeChecks.map((lesson) => lesson.title).join(", ")}`,
          });
        }
        for (const lesson of structure.modules.flatMap((module) => module.lessons)) {
          // Validate supplied metadata even on other modes; never silently
          // publish a partial template. An all-null tuple needs no template.
          optionalDocumentAssessmentTemplate(lesson);
        }
        if (course.isCoreAcademy) await db.update(academyCourses).set({ isCoreAcademy: false }).where(and(eq(academyCourses.isCoreAcademy, true), eq(academyCourses.status, "published"), ne(academyCourses.id, input.courseId)));
      }
      const now = new Date();
      await db.update(academyCourses).set({ status: input.status, updatedById: ctx.user.id, publishedAt: input.status === "published" ? (course.publishedAt ?? now) : course.publishedAt, archivedAt: input.status === "archived" ? now : null }).where(eq(academyCourses.id, input.courseId));
      await addAudit({ courseId: input.courseId, actorId: ctx.user.id, action: `course_${input.status}`, summary: `${input.status === "published" ? "Published" : input.status === "archived" ? "Archived" : "Moved"} ${course.title} ${input.status === "draft" ? "to draft" : ""}` });
      return { success: true };
    }),

    saveModule: instructorProcedure.input(z.object({ id: z.number().int().positive().optional(), courseId: z.number().int().positive(), title: z.string().trim().min(2).max(255), summary: z.string().trim().max(10_000).nullable().optional(), releaseWeek: z.number().int().min(0).max(ACCELERATOR_JOURNEY_WEEKS).default(0) })).mutation(async ({ ctx, input }) => {
      await requireInstructorCourse(ctx.user, input.courseId);
      if (!isFullAdmin(ctx.user) && input.id) await requireAcademyModule(ctx.user, input.id, input.courseId);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const saved = await db.transaction(async tx => {
        const course = await lockAcademyCourse(tx, input.courseId);
        if (!course.isAcceleratorJourney && input.releaseWeek !== 0) throw new TRPCError({ code: "BAD_REQUEST", message: "Only Agent Accelerator journeys can use scheduled weekly module release" });
        if (input.id) {
          const [module] = await tx.select().from(academyModules).where(and(eq(academyModules.id, input.id), eq(academyModules.courseId, input.courseId))).limit(1).for("update");
          if (!module) throw new TRPCError({ code: "NOT_FOUND", message: "Module not found" });
          assertInstructorModuleReleaseWeek(ctx.user, input.releaseWeek, module.releaseWeek);
          await recordLockedAcademyStaffOperation(tx, ctx.user, "academy.module_update", { courseId: input.courseId, moduleId: input.id, phase: "authorized_write" });
          await tx.update(academyModules).set({ title: input.title, summary: normaliseOptionalText(input.summary),
            ...(isFullAdmin(ctx.user) ? { releaseWeek: input.releaseWeek } : {}),
          }).where(and(eq(academyModules.id, input.id), eq(academyModules.courseId, input.courseId)));
          await addAudit({ courseId: input.courseId, actorId: ctx.user.id, action: "module_updated", summary: `Updated module: ${input.title}` }, tx);
          return { id: input.id };
        }
        assertInstructorModuleReleaseWeek(ctx.user, input.releaseWeek);
        const existing = await tx.select().from(academyModules).where(eq(academyModules.courseId, input.courseId)).orderBy(desc(academyModules.sortOrder)).limit(1);
        await recordLockedAcademyStaffOperation(tx, ctx.user, "academy.module_create", { courseId: input.courseId, title: input.title, phase: "authorized_write" });
        const result = await tx.insert(academyModules).values({ courseId: input.courseId, title: input.title, summary: normaliseOptionalText(input.summary), releaseWeek: input.releaseWeek, sortOrder: (existing[0]?.sortOrder ?? -1) + 1 } as any);
        const id = Number((Array.isArray(result) ? result[0] : result as any).insertId);
        await addAudit({ courseId: input.courseId, actorId: ctx.user.id, action: "module_created", summary: `Added module: ${input.title}` }, tx);
        return { id };
      }, { isolationLevel: "repeatable read" });
      return saved;
    }),

    deleteModule: adminProcedure.input(z.object({ moduleId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [module] = await db.select().from(academyModules).where(eq(academyModules.id, input.moduleId)).limit(1);
      if (!module) return { success: true };
      const lessons = await db.select({ id: academyLessons.id }).from(academyLessons).where(eq(academyLessons.moduleId, module.id));
      const lessonIds = lessons.map((lesson) => lesson.id);
      if (await hasAcademyLearnerEvidence(lessonIds)) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This module has learner progress or assessment evidence and cannot be deleted. Archive the course or create a replacement module so the learner and audit history remain intact.",
        });
      }
      if (lessonIds.length) await db.delete(academyQuestions).where(inArray(academyQuestions.lessonId, lessonIds));
      if (lessonIds.length) await db.delete(academyLessons).where(inArray(academyLessons.id, lessonIds));
      await db.delete(academyModules).where(eq(academyModules.id, module.id));
      await addAudit({ courseId: module.courseId, actorId: ctx.user.id, action: "module_deleted", summary: `Deleted module: ${module.title}` });
      return { success: true };
    }),

    saveLesson: instructorProcedure.input(lessonInput).mutation(async ({ ctx, input }) => {
      await requireAcademyModule(ctx.user, input.moduleId);
      if (!isFullAdmin(ctx.user) && input.id) await requireAcademyLesson(ctx.user, input.id, input.moduleId);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [module] = await db.select().from(academyModules).where(eq(academyModules.id, input.moduleId)).limit(1);
      if (!module) throw new TRPCError({ code: "NOT_FOUND", message: "Module not found" });
      const safeContentHtml = isFullAdmin(ctx.user) ? sanitiseLessonHtml(input.contentHtml) : sanitiseInstructorLessonHtml(input.contentHtml);
      let currentLesson: AcademyLesson | undefined;
      if (input.id) {
        try {
          [currentLesson] = await db.select().from(academyLessons).where(and(eq(academyLessons.id, input.id), eq(academyLessons.moduleId, input.moduleId))).limit(1);
        } catch (error) {
          if (isMissingAcademyPdfColumn(error)) academyPdfStorageNotReady();
          throw error;
        }
        if (!currentLesson) throw new TRPCError({ code: "NOT_FOUND", message: "Lesson not found" });
      }
      if (!isFullAdmin(ctx.user)) {
        await assertAcademyLessonFiles(ctx.user, module.courseId, { ...input, contentHtml: safeContentHtml }, currentLesson);
      }
      if (input.assessmentMode === "document_upload" && !input.requiresAssessment) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Turn on the assessment for a document-upload lesson" });
      }
      const template = optionalDocumentAssessmentTemplate(input);
      if (input.assessmentMode !== "document_upload" && template.assessmentTemplateKey) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Assessment templates can only be saved on a document-upload assessment" });
      }
      const videoUrl = normaliseOptionalText(input.videoUrl);
      if (videoUrl && !safeHttpsUrl(videoUrl)) throw new TRPCError({ code: "BAD_REQUEST", message: "Video links must use HTTPS" });
      const saved = await db.transaction(async tx => {
        const course = await lockAcademyCourse(tx, module.courseId);
        const [lockedModule] = await tx.select().from(academyModules).where(and(eq(academyModules.id, input.moduleId), eq(academyModules.courseId, course.id))).limit(1).for("update");
        if (!lockedModule || lockedModule.courseId !== module.courseId) throw new TRPCError({ code: "CONFLICT", message: "This lesson's parent course changed. Refresh and try again." });
        if (input.id) {
          const [lockedLesson] = await tx.select().from(academyLessons).where(and(eq(academyLessons.id, input.id), eq(academyLessons.moduleId, lockedModule.id))).limit(1).for("update");
          if (!lockedLesson || !currentLesson || lockedLesson.moduleId !== currentLesson.moduleId) throw new TRPCError({ code: "CONFLICT", message: "This lesson's parent module changed. Refresh and try again." });
          currentLesson = lockedLesson;
        }
        await assertLockedInstructorLessonFiles(tx, ctx.user, course.id, { ...input, contentHtml: safeContentHtml }, currentLesson);
        const attachmentUrl = normaliseOptionalText(input.attachmentUrl);
        const payload = {
          title: input.title,
          summary: normaliseOptionalText(input.summary),
          contentHtml: safeContentHtml,
          videoUrl,
          videoTranscript: preserveOptionalTranscript(input.videoTranscript),
          attachmentUrl,
          attachmentKey: normaliseOptionalText(input.attachmentKey),
          attachmentName: normaliseOptionalText(input.attachmentName),
          embedPdf: input.embedPdf ?? (currentLesson?.embedPdf === true
            && attachmentUrl === currentLesson.attachmentUrl
            && normaliseOptionalText(input.attachmentKey) === currentLesson.attachmentKey),
          estimatedMinutes: input.estimatedMinutes,
          isRequired: input.isRequired,
          requiresAcknowledgement: input.requiresAcknowledgement,
          requiresAssessment: input.requiresAssessment,
          assessmentMode: input.requiresAssessment ? input.assessmentMode : "quiz" as const,
          ...template,
          assessmentPassMark: input.requiresAssessment ? input.assessmentPassMark : AUTOMATIC_ASSESSMENT_PASS_MARK,
        };
        if (course.isFirstClassTraining) await assertFirstClassTeachingAttachment(course.id, payload, tx);
        if (payload.embedPdf) {
          if (!isCanonicalAcademyPdfAttachment(payload)) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "Inline PDF display requires a PDF teaching attachment uploaded to Academy with its matching file URL." });
          }
          const [upload] = await tx.select({ courseId: staffAcademyUploads.courseId, kind: staffAcademyUploads.kind }).from(staffAcademyUploads)
            .where(eq(staffAcademyUploads.objectKey, payload.attachmentKey!)).limit(1).for("update");
          // Historical global-admin public uploads predate the scoped registry.
          // Private files always require attachment-kind registration in this course.
          const privateFile = payload.attachmentUrl === academyPrivateAttachmentUrl(payload.attachmentKey!);
          if ((privateFile && !upload) || (upload && (upload.kind !== "attachment" || upload.courseId !== module.courseId))) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "Choose an ordinary teaching attachment uploaded for this course, not an assessment document." });
          }
        }
        const { videoTranscript, ...legacyPayload } = payload;
        if (input.id) {
          const lesson = currentLesson;
          if (!lesson) throw new TRPCError({ code: "NOT_FOUND", message: "Lesson not found" });
          const hasLearnerEvidence = await hasAcademyLearnerEvidence([lesson.id], tx);
          const documentAssessmentChanged = lesson.assessmentMode !== payload.assessmentMode
            || normaliseOptionalText(lesson.assessmentTemplateKey) !== payload.assessmentTemplateKey
            || normaliseOptionalText(lesson.assessmentTemplateName) !== payload.assessmentTemplateName
            || normaliseOptionalText(lesson.assessmentTemplateMimeType) !== payload.assessmentTemplateMimeType;
          const assessmentTemplateRemoved = lesson.assessmentMode === "document_upload"
            && payload.assessmentMode === "document_upload"
            && Object.values(template).every((value) => value === null)
            && [lesson.assessmentTemplateKey, lesson.assessmentTemplateName, lesson.assessmentTemplateMimeType, lesson.assessmentTemplateSize]
              .some((value) => value != null && value !== "");
          if (hasLearnerEvidence && documentAssessmentChanged) {
            if (!assessmentTemplateRemoved) {
              throw new TRPCError({
                code: "PRECONDITION_FAILED",
                message: "This lesson has learner activity. Its assessment type cannot change and a document assessment template cannot be added or replaced; create a replacement lesson for a revised template. You may remove the template to allow upload-only submissions while preserving historical attempts.",
              });
            }
          }
          await recordLockedAcademyStaffOperation(tx, ctx.user, "academy.lesson_update", { courseId: module.courseId, lessonId: input.id, phase: "authorized_write" });
          try {
            await tx.update(academyLessons).set(payload as any).where(and(eq(academyLessons.id, input.id), eq(academyLessons.moduleId, input.moduleId)));
          } catch (error) {
            if (isMissingAcademyPdfColumn(error)) academyPdfStorageNotReady();
            if (isMissingAcademyDocumentAssessmentColumn(error)) {
              throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Document assessment storage is not ready on Railway yet. Apply the Academy document-assessment database update, then save this lesson." });
            }
            if (!isMissingAcademyTranscriptColumn(error)) throw error;
            if (videoTranscript) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Loom transcript storage is not ready on Railway yet. Apply the Academy transcript database update, then save this transcript." });
            await tx.update(academyLessons).set(legacyPayload as any).where(and(eq(academyLessons.id, input.id), eq(academyLessons.moduleId, input.moduleId)));
          }
          await addAudit({
            courseId: module.courseId,
            actorId: ctx.user.id,
            action: "lesson_updated",
            summary: hasLearnerEvidence ? `Updated lesson after learner activity: ${input.title}` : `Updated lesson: ${input.title}`,
            metadata: hasLearnerEvidence || assessmentTemplateRemoved ? {
              ...(hasLearnerEvidence ? { learnerEvidencePresent: true, contentRevision: true } : {}),
              ...(assessmentTemplateRemoved ? { lessonId: lesson.id, assessmentTemplateRemoved: true } : {}),
            } : undefined,
          }, tx);
          return { id: input.id };
        }
        const existing = await tx.select({ sortOrder: academyLessons.sortOrder }).from(academyLessons).where(eq(academyLessons.moduleId, input.moduleId)).orderBy(desc(academyLessons.sortOrder)).limit(1);
        // TiDB's Drizzle insert result does not reliably expose insertId. Use the
        // native prepared statement so a new lesson can be immediately linked to
        // its knowledge-check questions without sending a NaN lessonId to tRPC.
        const connection = academyTransactionPreparedConnection(tx);
        const insertValues = [
          input.moduleId,
          payload.title,
          payload.summary,
          payload.contentHtml,
          payload.videoUrl,
          payload.videoTranscript,
          payload.attachmentUrl,
          payload.attachmentKey,
          payload.attachmentName,
          payload.embedPdf,
          payload.estimatedMinutes,
          payload.isRequired,
          payload.requiresAcknowledgement,
          payload.requiresAssessment,
          payload.assessmentMode,
          payload.assessmentTemplateKey,
          payload.assessmentTemplateName,
          payload.assessmentTemplateMimeType,
          payload.assessmentTemplateSize,
          payload.assessmentPassMark,
          (existing[0]?.sortOrder ?? -1) + 1,
        ];
        let result: unknown;
        await recordLockedAcademyStaffOperation(tx, ctx.user, "academy.lesson_create", { courseId: module.courseId, moduleId: input.moduleId, title: input.title, phase: "authorized_write" });
        try {
          [result] = await connection.execute(
            `INSERT INTO academy_lessons
              (moduleId, title, summary, contentHtml, videoUrl, videoTranscript, attachmentUrl, attachmentKey, attachmentName, embedPdf, estimatedMinutes, isRequired, requiresAcknowledgement, requiresAssessment, assessmentMode, assessmentTemplateKey, assessmentTemplateName, assessmentTemplateMimeType, assessmentTemplateSize, assessmentPassMark, sortOrder)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            insertValues,
          );
        } catch (error) {
          if (isMissingAcademyPdfColumn(error)) academyPdfStorageNotReady();
          if (isMissingAcademyDocumentAssessmentColumn(error)) {
            throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Document assessment storage is not ready on Railway yet. Apply the Academy document-assessment database update, then save this lesson." });
          }
          if (!isMissingAcademyTranscriptColumn(error)) throw error;
          if (videoTranscript) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Loom transcript storage is not ready on Railway yet. Apply the Academy transcript database update, then save this transcript." });
          const legacyInsertValues = insertValues.filter((_, index) => index !== 5);
          [result] = await connection.execute(
            `INSERT INTO academy_lessons
              (moduleId, title, summary, contentHtml, videoUrl, attachmentUrl, attachmentKey, attachmentName, embedPdf, estimatedMinutes, isRequired, requiresAcknowledgement, requiresAssessment, assessmentMode, assessmentTemplateKey, assessmentTemplateName, assessmentTemplateMimeType, assessmentTemplateSize, assessmentPassMark, sortOrder)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            legacyInsertValues,
          );
        }
        const id = Number((result as any).insertId);
        if (!Number.isSafeInteger(id) || id < 1) {
          throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Academy lesson insert did not return an ID" });
        }
        await addAudit({ courseId: module.courseId, actorId: ctx.user.id, action: "lesson_created", summary: `Added lesson: ${input.title}` }, tx);
        return { id };
      }, { isolationLevel: "repeatable read" });
      return saved;
    }),

    setLessonArchived: adminProcedure.input(z.object({ lessonId: z.number().int().positive(), archived: z.boolean() })).mutation(({ ctx, input }) =>
      setAcademyLessonArchived({ ...input, actorId: ctx.user.id })),

    deleteLesson: adminProcedure.input(z.object({ lessonId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [lesson] = await db.select(legacyAcademyLessonColumns).from(academyLessons).where(eq(academyLessons.id, input.lessonId)).limit(1);
      if (!lesson) return { success: true };
      const [module] = await db.select().from(academyModules).where(eq(academyModules.id, lesson.moduleId)).limit(1);
      if (await hasAcademyLearnerEvidence([lesson.id])) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This lesson has learner progress or assessment evidence and cannot be deleted. Archive it instead to hide it while preserving learning and audit history.",
        });
      }
      await db.delete(academyQuestions).where(eq(academyQuestions.lessonId, lesson.id));
      await db.delete(academyLessons).where(eq(academyLessons.id, lesson.id));
      await addAudit({ courseId: module?.courseId ?? null, actorId: ctx.user.id, action: "lesson_deleted", summary: `Deleted lesson: ${lesson.title}` });
      return { success: true };
    }),

    reorderModules: instructorProcedure.input(z.object({ courseId: z.number().int().positive(), moduleIds: z.array(z.number().int().positive()).min(1).max(200) })).mutation(async ({ ctx, input }) => {
      await requireInstructorCourse(ctx.user, input.courseId);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const modules = await db.select({ id: academyModules.id }).from(academyModules).where(eq(academyModules.courseId, input.courseId));
      if (modules.length !== input.moduleIds.length || new Set(input.moduleIds).size !== input.moduleIds.length || modules.some((module) => !input.moduleIds.includes(module.id))) throw new TRPCError({ code: "BAD_REQUEST", message: "Module ordering does not match this course" });
      await recordStaffOperation(ctx.user, "academy.modules_reorder", { courseId: input.courseId, moduleIds: input.moduleIds, phase: "authorized_write" });
      await Promise.all(input.moduleIds.map((id, sortOrder) => db.update(academyModules).set({ sortOrder }).where(and(eq(academyModules.id, id), eq(academyModules.courseId, input.courseId)))));
      if (!isFullAdmin(ctx.user)) await addAudit({ courseId: input.courseId, actorId: ctx.user.id, action: "modules_reordered", summary: "Reordered assigned course modules", metadata: { moduleIds: input.moduleIds } });
      return { success: true };
    }),

    reorderLessons: instructorProcedure.input(z.object({ moduleId: z.number().int().positive(), lessonIds: z.array(z.number().int().positive()).min(1).max(500) })).mutation(async ({ ctx, input }) => {
      const module = await requireAcademyModule(ctx.user, input.moduleId);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const lessons = await db.select({ id: academyLessons.id }).from(academyLessons).where(eq(academyLessons.moduleId, input.moduleId));
      if (lessons.length !== input.lessonIds.length || new Set(input.lessonIds).size !== input.lessonIds.length || lessons.some((lesson) => !input.lessonIds.includes(lesson.id))) throw new TRPCError({ code: "BAD_REQUEST", message: "Lesson ordering does not match this module" });
      await recordStaffOperation(ctx.user, "academy.lessons_reorder", { courseId: module.courseId, moduleId: input.moduleId, lessonIds: input.lessonIds, phase: "authorized_write" });
      await Promise.all(input.lessonIds.map((id, sortOrder) => db.update(academyLessons).set({ sortOrder }).where(and(eq(academyLessons.id, id), eq(academyLessons.moduleId, input.moduleId)))));
      if (!isFullAdmin(ctx.user)) await addAudit({ courseId: module.courseId, actorId: ctx.user.id, action: "lessons_reordered", summary: "Reordered assigned course lessons", metadata: { moduleId: input.moduleId, lessonIds: input.lessonIds } });
      return { success: true };
    }),

    replaceQuestions: instructorProcedure.input(z.object({
      lessonId: z.number().int().positive(),
      questions: z.array(z.object({
        id: z.number().int().positive().optional(),
        prompt: z.string().trim().min(4).max(10_000),
        questionType: z.enum(["multiple_choice", "free_text"]).default("multiple_choice"),
        // Written responses deliberately carry no answer options. Validation
        // below requires non-empty choices only when the question uses them.
        answerOptions: z.array(z.string().trim().max(500)).max(8).default([]),
        correctAnswerIndex: z.number().int().min(0).max(7).default(0),
        maxWords: z.number().int().min(10).max(2_000).default(250),
        // Omitted by legacy editors: preserve a named question's stored setting.
        allowPaste: z.boolean().optional(),
        explanation: z.string().trim().max(10_000).nullable().optional(),
      })).max(MAX_ACADEMY_ASSESSMENT_QUESTIONS),
    })).mutation(async ({ ctx, input }) => {
      const scope = await requireAcademyLesson(ctx.user, input.lessonId);
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [lesson] = await db.select(legacyAcademyLessonColumns).from(academyLessons).where(eq(academyLessons.id, input.lessonId)).limit(1);
      if (!lesson) throw new TRPCError({ code: "NOT_FOUND", message: "Lesson not found" });
      const [assessmentLesson] = await db.select({ assessmentMode: academyLessons.assessmentMode }).from(academyLessons).where(eq(academyLessons.id, input.lessonId)).limit(1);
      if (assessmentLesson?.assessmentMode === "document_upload") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Document assessments use an uploaded template and do not have quiz questions" });
      }
      if (input.questions.some((question) => question.questionType === "multiple_choice" && (question.answerOptions.length < 2 || question.answerOptions.some((option) => !option.trim()) || question.correctAnswerIndex >= question.answerOptions.length))) throw new TRPCError({ code: "BAD_REQUEST", message: "Each multiple-choice question needs at least two completed answers and one correct answer" });
      const existingQuestions = await db.select().from(academyQuestions).where(eq(academyQuestions.lessonId, lesson.id)).orderBy(asc(academyQuestions.sortOrder), asc(academyQuestions.id));
      const submittedIds = input.questions.flatMap((question) => question.id ? [question.id] : []);
      if (new Set(submittedIds).size !== submittedIds.length || submittedIds.some((id) => !existingQuestions.some((question) => question.id === id))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Question IDs must belong to this lesson and cannot be repeated" });
      }
      const existingById = new Map(existingQuestions.map((question) => [question.id, question]));
      const savedAllowPaste = input.questions.map((question) => effectiveQuestionAllowPaste({
        questionType: question.questionType,
        allowPaste: question.allowPaste ?? (question.id ? existingById.get(question.id)?.allowPaste : false),
      }));
      // Audit policy changes by identity/order and booleans only, never question
      // text, private marking guides or historical learner answers.
      const pastePolicyChanges = input.questions.flatMap((question, sortOrder) => {
        const existing = question.id ? existingById.get(question.id) : undefined;
        const previousAllowPaste = existing ? effectiveQuestionAllowPaste(existing) : false;
        return previousAllowPaste === savedAllowPaste[sortOrder] ? [] : [{
          questionId: question.id ?? null, sortOrder, previousAllowPaste, allowPaste: savedAllowPaste[sortOrder],
        }];
      });
      const hasLearnerEvidence = await hasAcademyLearnerEvidence([lesson.id]);
      if (hasLearnerEvidence) {
        if (isAssessmentQuestionNarrativeRevision(existingQuestions, input.questions)) {
          await recordStaffOperation(ctx.user, pastePolicyChanges.length ? "academy.question_paste_update" : "academy.question_text_update", { courseId: scope.courseId, lessonId: input.lessonId, questionIds: submittedIds, ...(pastePolicyChanges.length ? { pastePolicyChanges } : {}), phase: "authorized_write" });
          await Promise.all(existingQuestions.map((question, index) => db.update(academyQuestions).set({
            prompt: input.questions[index].prompt,
            explanation: normaliseOptionalText(input.questions[index].explanation),
            ...(question.questionType === "multiple_choice" ? { answerOptions: input.questions[index].answerOptions } : {}),
            allowPaste: savedAllowPaste[index],
          }).where(eq(academyQuestions.id, question.id))));
          const [module] = await db.select().from(academyModules).where(eq(academyModules.id, lesson.moduleId)).limit(1);
          await addAudit({
            courseId: module?.courseId ?? null,
            actorId: ctx.user.id,
            ...(pastePolicyChanges.length ? { action: "assessment_question_paste_policy_updated" } : { action: "assessment_question_text_updated" }),
            summary: pastePolicyChanges.length ? `Updated assessment paste permissions: ${lesson.title}` : `Updated assessment question text: ${lesson.title}`,
            metadata: { lessonId: lesson.id, questionCount: existingQuestions.length, learnerEvidencePresent: true, ...(pastePolicyChanges.length ? { pastePolicyChanges } : {}) },
          });
          return { success: true, narrativeRevision: true };
        }
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This knowledge check already has learner activity. You can still edit question text, answer-option wording, private marking guides and written-response paste permissions. To keep existing results intact, the number of questions and answer options, correct answer, question type, word limit and question order must stay the same. Written questions must keep answer options empty.",
        });
      }
      await recordStaffOperation(ctx.user, "academy.questions_replace", { courseId: scope.courseId, lessonId: input.lessonId, questionCount: input.questions.length, ...(pastePolicyChanges.length ? { pastePolicyChanges } : {}), phase: "authorized_write" });
      await db.delete(academyQuestions).where(eq(academyQuestions.lessonId, input.lessonId));
      if (input.questions.length) await db.insert(academyQuestions).values(input.questions.map((question, sortOrder) => ({
        lessonId: input.lessonId,
        prompt: question.prompt,
        questionType: question.questionType,
        answerOptions: question.questionType === "multiple_choice" ? question.answerOptions : [],
        correctAnswerIndex: question.questionType === "multiple_choice" ? question.correctAnswerIndex : 0,
        maxWords: question.maxWords,
        allowPaste: savedAllowPaste[sortOrder],
        explanation: normaliseOptionalText(question.explanation),
        sortOrder,
      })) as any);
      const [module] = await db.select().from(academyModules).where(eq(academyModules.id, lesson.moduleId)).limit(1);
      await addAudit({ courseId: module?.courseId ?? null, actorId: ctx.user.id, action: "assessment_updated", summary: `Updated knowledge check: ${lesson.title}`, metadata: { questionCount: input.questions.length, ...(pastePolicyChanges.length ? { pastePolicyChanges } : {}) } });
      return { success: true };
    }),

    importMultipleChoiceQuestions: adminProcedure.input(z.object({
      lessonId: z.number().int().positive(),
      csvText: z.string().min(1).max(500_000),
    })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [lesson] = await db.select(legacyAcademyLessonColumns).from(academyLessons).where(eq(academyLessons.id, input.lessonId)).limit(1);
      if (!lesson) throw new TRPCError({ code: "NOT_FOUND", message: "Lesson not found" });
      if (!lesson.requiresAssessment) throw new TRPCError({ code: "BAD_REQUEST", message: "Turn on the knowledge check for this lesson before importing questions" });
      if (await hasAcademyLearnerEvidence([lesson.id])) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This knowledge check has learner evidence and cannot be changed by CSV import. Create a replacement lesson for a revised assessment.",
        });
      }

      let questions;
      try {
        questions = parseMultipleChoiceQuizCsv(input.csvText);
      } catch (error) {
        if (error instanceof QuizCsvImportError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: error.message, cause: { rowErrors: error.rowErrors } });
        }
        throw error;
      }

      const existing = await db.select({ id: academyQuestions.id, sortOrder: academyQuestions.sortOrder })
        .from(academyQuestions).where(eq(academyQuestions.lessonId, lesson.id)).orderBy(desc(academyQuestions.sortOrder), desc(academyQuestions.id));
      if (existing.length + questions.length > MAX_ACADEMY_ASSESSMENT_QUESTIONS) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `This import would create ${existing.length + questions.length} questions. A knowledge check can contain up to ${MAX_ACADEMY_ASSESSMENT_QUESTIONS} questions.` });
      }
      await db.insert(academyQuestions).values(questions.map((question, index) => ({
        lessonId: lesson.id,
        prompt: question.prompt,
        questionType: question.questionType,
        answerOptions: question.answerOptions,
        correctAnswerIndex: question.correctAnswerIndex,
        maxWords: question.maxWords,
        explanation: question.explanation,
        sortOrder: (existing[0]?.sortOrder ?? -1) + index + 1,
      })) as any);
      const [module] = await db.select().from(academyModules).where(eq(academyModules.id, lesson.moduleId)).limit(1);
      await addAudit({ courseId: module?.courseId ?? null, actorId: ctx.user.id, action: "assessment_questions_imported", summary: `Imported ${questions.length} multiple-choice ${questions.length === 1 ? "question" : "questions"} into ${lesson.title}`, metadata: { lessonId: lesson.id, importedQuestionCount: questions.length } });
      return { imported: questions.length, questionCount: existing.length + questions.length };
    }),

    uploadAttachment: instructorProcedure.input(z.object({ courseId: z.number().int().positive().optional(), fileName: z.string().trim().min(1).max(255), fileBase64: z.string().min(1).max(20_000_000), mimeType: z.enum(["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/plain", "text/csv"]) })).mutation(async ({ ctx, input }) => {
      await requireAcademyUploadCourse(ctx.user, input.courseId);
      const bytes = Buffer.from(input.fileBase64, "base64");
      if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new TRPCError({ code: "BAD_REQUEST", message: "Attachments must be under 10 MB" });
      if (input.mimeType === "application/pdf" || /\.pdf$/i.test(input.fileName)) {
        try { validateAcademyDocument({ fileName: input.fileName, mimeType: input.mimeType, bytes }); }
        catch (error) { throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "This PDF could not be validated" }); }
      }
      const safeName = input.fileName.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "academy-resource";
      const objectKey = `academy/${ctx.user.id}/${randomUUID()}-${safeName}`;
      await recordStaffOperation(ctx.user, "academy.attachment_upload", { courseId: input.courseId, objectKey, kind: "attachment", phase: "authorized_write" });
      let privateCourse = false;
      if (input.courseId !== undefined) {
        const db = await getDb();
        if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
        const [uploadCourse] = await db.select({ isFirstClassTraining: academyCourses.isFirstClassTraining })
          .from(academyCourses).where(eq(academyCourses.id, input.courseId)).limit(1);
        if (!uploadCourse) throw new TRPCError({ code: "NOT_FOUND", message: "Course not found" });
        privateCourse = uploadCourse.isFirstClassTraining === true;
      }
      if (!isFullAdmin(ctx.user) || privateCourse) {
        const stored = await storagePutEncrypted(objectKey, bytes);
        await rememberAcademyUpload(ctx.user, input.courseId, stored.key, "attachment");
        await addAudit({ courseId: input.courseId, actorId: ctx.user.id, action: "attachment_uploaded", summary: "Uploaded a private teaching attachment", metadata: { objectKey: stored.key, name: input.fileName, mimeType: input.mimeType } });
        return { url: academyPrivateAttachmentUrl(stored.key), key: stored.key, name: input.fileName };
      }
      const stored = await storagePut(objectKey, bytes, input.mimeType);
      await rememberAcademyUpload(ctx.user, input.courseId, stored.key, "attachment");
      return { url: stored.url, key: stored.key, name: input.fileName };
    }),

    uploadDocumentAssessmentTemplate: instructorProcedure.input(z.object({
      courseId: z.number().int().positive().optional(),
      fileName: z.string().trim().min(1).max(255),
      fileBase64: z.string().min(1).max(20_000_000),
      mimeType: z.enum(academyDocumentMimeTypes),
    })).mutation(async ({ ctx, input }) => {
      await requireAcademyUploadCourse(ctx.user, input.courseId);
      const bytes = Buffer.from(input.fileBase64, "base64");
      let document;
      try {
        document = validateAcademyDocument({ fileName: input.fileName, mimeType: input.mimeType, bytes });
      } catch (error) {
        throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "This assessment document could not be validated" });
      }
      const objectKey = academyDocumentObjectKey("templates", [ctx.user.id, ...(input.courseId ? [input.courseId] : [])], document.name);
      await recordStaffOperation(ctx.user, "academy.document_template_upload", { courseId: input.courseId, objectKey, kind: "document_template", phase: "authorized_write" });
      const stored = await storagePutEncrypted(
        objectKey,
        bytes,
      );
      await rememberAcademyUpload(ctx.user, input.courseId, stored.key, "document_template");
      if (!isFullAdmin(ctx.user)) await addAudit({ courseId: input.courseId, actorId: ctx.user.id, action: "document_template_uploaded", summary: "Uploaded a private assessment template", metadata: { objectKey: stored.key, name: document.name } });
      return { key: stored.key, name: document.name, mimeType: document.mimeType, size: document.size };
    }),

    uploadCourseImage: instructorProcedure.input(z.object({
      courseId: z.number().int().positive(),
      fileName: z.string().trim().min(1).max(255),
      fileBase64: z.string().min(1).max(12_000_000),
      mimeType: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]),
    })).mutation(async ({ ctx, input }) => {
      await requireAcademyUploadCourse(ctx.user, input.courseId);
      const bytes = Buffer.from(input.fileBase64, "base64");
      if (!bytes.length || bytes.length > 8 * 1024 * 1024) throw new TRPCError({ code: "BAD_REQUEST", message: "Course images must be under 8 MB" });
      const sharp = (await import("sharp")).default;
      const metadata = await sharp(bytes, { limitInputPixels: 40_000_000 }).metadata().catch(() => null);
      const expectedFormat = { "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" }[input.mimeType];
      if (!metadata || metadata.format !== expectedFormat) throw new TRPCError({ code: "BAD_REQUEST", message: "Image contents must match the supplied image type" });
      const safeName = input.fileName.replace(/[^a-zA-Z0-9._-]+/g, "-") || "course-image";
      const objectKey = `academy/course-images/${input.courseId}/${ctx.user.id}/${randomUUID()}-${safeName}`;
      await recordStaffOperation(ctx.user, "academy.course_image_upload", { courseId: input.courseId, objectKey, kind: "image", phase: "authorized_write" });
      const stored = await storagePut(objectKey, bytes, input.mimeType);
      await rememberAcademyUpload(ctx.user, input.courseId, stored.key, "image");
      if (!isFullAdmin(ctx.user)) await addAudit({ courseId: input.courseId, actorId: ctx.user.id, action: "course_image_uploaded", summary: "Uploaded an assigned course image", metadata: { objectKey: stored.key } });
      return { url: stored.url, key: stored.key, name: input.fileName };
    }),

    setAccess: adminProcedure.input(z.object({ agentId: z.number().int().positive(), enabled: z.boolean(), note: z.string().trim().max(10_000).nullable().optional() })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      if (input.enabled) return grantAcademyAccess({ agentId: input.agentId, actorId: ctx.user.id, note: input.note });
      const [access] = await db.select().from(academyAccess).where(eq(academyAccess.agentId, input.agentId)).limit(1);
      if (access) await db.update(academyAccess).set({ status: "revoked", revokedById: ctx.user.id, revokedAt: new Date(), note: normaliseOptionalText(input.note) }).where(eq(academyAccess.id, access.id));
      const [checklist] = await db.select({ id: adminOnboardingChecklist.id }).from(adminOnboardingChecklist).where(eq(adminOnboardingChecklist.userId, input.agentId)).limit(1);
      if (checklist) await db.update(adminOnboardingChecklist).set({ academyAccessApproved: false, updatedById: ctx.user.id }).where(eq(adminOnboardingChecklist.id, checklist.id));
      await addAudit({ agentId: input.agentId, actorId: ctx.user.id, action: "access_revoked", summary: "Academy access revoked", metadata: { note: normaliseOptionalText(input.note) } });
      return { enrolled: 0 };
    }),

    enroll: adminProcedure.input(z.object({ agentId: z.number().int().positive(), courseId: z.number().int().positive(), dueDate: z.date().nullable().optional() })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [course] = await db.select().from(academyCourses).where(eq(academyCourses.id, input.courseId)).limit(1);
      if (!course) throw new TRPCError({ code: "NOT_FOUND", message: "Course not found" });
      if (course.status !== "published") throw new TRPCError({ code: "BAD_REQUEST", message: "Publish the course before enrolling agents" });
      // Social Media is available independently; assigning it must not approve
      // onboarding or assign Core courses. Other staff assignments stay unchanged.
      if (!isPublishedSocialMediaAcademy(course)) await grantAcademyAccess({ agentId: input.agentId, actorId: ctx.user.id });
      return enrolAgentInCourse({ agentId: input.agentId, courseId: input.courseId, enrolledById: ctx.user.id, dueDate: input.dueDate ?? null });
    }),

    enrolmentAgents: adminProcedure.query(async () => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      return db.select({ id: users.id, name: users.name, email: users.email, role: users.role }).from(users)
        .where(and(eq(users.role, "agent"), eq(users.isActive, true), inArray(users.portalStatus, ["onboarding", "active"])))
        .orderBy(asc(users.name), asc(users.id));
    }),

    bulkMigrationPreview: adminProcedure.input(z.object({ courseId: z.number().int().positive() })).query(async ({ input }) => {
      return getBulkAcademyMigrationPreview(input.courseId);
    }),

    migrationStageReviewQueue: adminProcedure.input(z.object({
      courseId: z.number().int().positive(),
      query: z.string().trim().max(320).optional(),
      filter: z.enum(["all", "training", "missing", "legacy"]).default("all"),
      page: z.number().int().min(1).default(1),
      pageSize: z.number().int().min(1).max(50).default(25),
    })).query(async ({ input }) => {
      return getAcademyMigrationStageReviewQueue(input);
    }),

    classifyMigrationTrainingStage: adminProcedure.input(z.object({
      agentId: z.number().int().positive(),
      trainingStage: z.literal("Training"),
    })).mutation(async ({ ctx, input }) => {
      return classifyAcademyMigrationTrainingStage({ ...input, actorId: ctx.user.id });
    }),

    bulkClassifyMigrationTrainingStage: adminProcedure.input(z.object({
      courseId: z.number().int().positive(),
      sourceCategory: z.enum(["missing", "legacy"]),
      confirmation: z.literal("CLASSIFY AS TRAINING"),
    })).mutation(async ({ ctx, input }) => {
      return bulkClassifyAcademyMigrationTrainingStage({
        courseId: input.courseId,
        sourceCategory: input.sourceCategory,
        actorId: ctx.user.id,
      });
    }),

    bulkUpdateMigrationTrainingStages: adminProcedure.input(z.object({
      courseId: z.number().int().positive(),
      agentIds: z.array(z.number().int().positive()).min(1).max(100),
      trainingStage: z.enum(academyMigrationStageOptions),
      confirmation: z.literal("UPDATE SELECTED STAGES"),
    })).mutation(async ({ ctx, input }) => {
      return bulkUpdateAcademyMigrationStages({
        courseId: input.courseId,
        agentIds: input.agentIds,
        trainingStage: input.trainingStage,
        actorId: ctx.user.id,
      });
    }),

    bulkMigrateOriginalTraining: adminProcedure.input(z.object({
      courseId: z.number().int().positive(),
      confirmation: z.literal("BULK ENROL"),
    })).mutation(async ({ ctx, input }) => {
      return applyBulkAcademyMigration({ courseId: input.courseId, actorId: ctx.user.id });
    }),

    progress: adminProcedure.input(z.object({ courseId: z.number().int().positive().optional(), agentId: z.number().int().positive().optional() }).optional()).query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const rows = await db.select({ enrollment: academyEnrollments, course: academyCourses, agent: users, profile: agentCrmProfiles })
        .from(academyEnrollments)
        .innerJoin(academyCourses, eq(academyCourses.id, academyEnrollments.courseId))
        .innerJoin(users, eq(users.id, academyEnrollments.agentId))
        .leftJoin(agentCrmProfiles, eq(agentCrmProfiles.userId, academyEnrollments.agentId))
        .orderBy(desc(academyEnrollments.updatedAt));
      const filtered = rows.filter((row) => (!input?.courseId || row.course.id === input.courseId) && (!input?.agentId || row.agent.id === input.agentId));
      const enrollmentIds = filtered.map((row) => row.enrollment.id);
      const progress = enrollmentIds.length ? await db.select().from(academyLessonProgress).where(inArray(academyLessonProgress.enrollmentId, enrollmentIds)) : [];
      const courseIds = Array.from(new Set(filtered.map((row) => row.course.id)));
      const modules = courseIds.length ? await db.select().from(academyModules).where(inArray(academyModules.courseId, courseIds)) : [];
      const lessons = await getAcademyLessonsForModules(modules.map((module) => module.id));
      const now = new Date();
      return filtered.map((row) => {
        const courseLessons = lessons.filter((lesson) => modules.some((module) => module.courseId === row.course.id && module.id === lesson.moduleId));
        const enrollmentProgress = progress.filter((item) => item.enrollmentId === row.enrollment.id);
        const completion = summariseAcademyProgress(courseLessons.filter((lesson) => lesson.isRequired).map((lesson) => lesson.id), enrollmentProgress.filter((item) => item.completedAt).map((item) => item.lessonId));
        return {
          ...row,
          completion,
          overdue: !!row.enrollment.dueDate && row.enrollment.status !== "completed" && row.enrollment.status !== "waived" && row.enrollment.dueDate < now,
          accreditation: getAccreditationEligibility(row.profile?.academyAcceleratorStartedAt, now),
        };
      });
    }),

    /** A compact, read-only Academy snapshot for an individual CRM record. */
    agentSummary: adminProcedure.input(z.object({ agentId: z.number().int().positive() })).query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [access] = await db.select().from(academyAccess)
        .where(eq(academyAccess.agentId, input.agentId)).limit(1);
      const enrollments = await db.select({ enrollment: academyEnrollments, course: academyCourses })
        .from(academyEnrollments)
        .innerJoin(academyCourses, eq(academyCourses.id, academyEnrollments.courseId))
        .where(eq(academyEnrollments.agentId, input.agentId))
        .orderBy(desc(academyEnrollments.updatedAt));
      const enrollmentIds = enrollments.map((row) => row.enrollment.id);
      const courseIds = Array.from(new Set(enrollments.map((row) => row.course.id)));
      const modules = courseIds.length
        ? await db.select().from(academyModules).where(inArray(academyModules.courseId, courseIds))
        : [];
      const lessons = await getAcademyLessonsForModules(modules.map((module) => module.id));
      const progress = enrollmentIds.length
        ? await db.select().from(academyLessonProgress).where(inArray(academyLessonProgress.enrollmentId, enrollmentIds))
        : [];
      const attempts = enrollmentIds.length
        ? await db.select().from(academyAssessmentAttempts).where(inArray(academyAssessmentAttempts.enrollmentId, enrollmentIds))
        : [];
      const activity = await db.select().from(academyAuditLog)
        .where(eq(academyAuditLog.agentId, input.agentId))
        .orderBy(desc(academyAuditLog.createdAt), desc(academyAuditLog.id))
        .limit(12);
      const now = new Date();

      return {
        access: access
          ? { status: access.status, grantedAt: access.grantedAt, revokedAt: access.revokedAt }
          : null,
        enrolments: enrollments.map(({ enrollment, course }) => {
          const courseModuleIds = new Set(modules.filter((module) => module.courseId === course.id).map((module) => module.id));
          const courseLessons = lessons.filter((lesson) => courseModuleIds.has(lesson.moduleId));
          const enrollmentProgress = progress.filter((item) => item.enrollmentId === enrollment.id);
          const enrollmentAttempts = attempts.filter((item) => item.enrollmentId === enrollment.id);
          const completion = summariseAcademyProgress(
            courseLessons.filter((lesson) => lesson.isRequired).map((lesson) => lesson.id),
            enrollmentProgress.filter((item) => item.completedAt).map((item) => item.lessonId)
          );
          const nextLesson = courseLessons.find((lesson) => lesson.isRequired && !enrollmentProgress.some((item) => item.lessonId === lesson.id && item.completedAt)) ?? null;
          const activityDates = [
            ...enrollmentProgress.flatMap((item) => [item.lastActivityAt, item.lastViewedAt, item.startedAt]),
            ...enrollmentAttempts.map((item) => item.takenAt),
          ].filter((value): value is Date => value instanceof Date);
          const lastActivityAt = activityDates.length ? new Date(Math.max(...activityDates.map((value) => value.getTime()))) : null;
          const activeTimeSeconds = enrollmentProgress.reduce(
            (total, item) => total + Number(item.lessonActiveSeconds ?? 0) + Number(item.assessmentActiveSeconds ?? 0),
            0
          );
          return {
            enrollment: {
              id: enrollment.id,
              status: enrollment.status,
              enrolledAt: enrollment.enrolledAt,
              dueDate: enrollment.dueDate,
              completedAt: enrollment.completedAt,
            },
            course: { id: course.id, title: course.title, status: course.status },
            completion,
            nextLesson: nextLesson ? { id: nextLesson.id, title: nextLesson.title } : null,
            overdue: !!enrollment.dueDate && !["completed", "waived"].includes(enrollment.status) && enrollment.dueDate < now,
            lastActivityAt,
            activeTimeSeconds,
            assessment: {
              awaitingMarking: enrollmentAttempts.filter((item) => item.status === "awaiting_marking" && courseLessons.some((lesson) => lesson.id === item.lessonId)).length,
              feedbackPending: getActionableAcademyFeedbackAttempts({ attempts: enrollmentAttempts, lessons: courseLessons, progress: enrollmentProgress }).length,
            },
          };
        }),
        recentActivity: activity.map((item) => ({
          id: item.id,
          action: item.action,
          summary: item.summary,
          createdAt: item.createdAt,
        })),
      };
    }),

    assessmentDraftForSupport: adminProcedure.input(z.object({ enrollmentId: z.number().int().positive() })).query(async ({ ctx, input }) => {
      const db = await getDb(); if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [enrollment] = await db.select().from(academyEnrollments).where(eq(academyEnrollments.id, input.enrollmentId)).limit(1);
      if (!enrollment) throw new TRPCError({ code: "NOT_FOUND", message: "Academy enrolment not found" });
      await requireInstructorCourse(ctx.user, enrollment.courseId);
      assertNotSelfReview(ctx.user, enrollment.agentId);
      const state = await readAcademyAssessmentDraftState(enrollment.id);
      return { ready: state.ready, draft: state.row?.status === "active" ? redactPendingAcademyDraft(state.row) : null };
    }),

    releaseAssessmentDraft: adminProcedure.input(z.object({ enrollmentId: z.number().int().positive(), draftId: z.string().uuid(), reason: z.string().trim().min(3).max(2000) })).mutation(async ({ ctx, input }) => {
      const db = await getDb(); if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [enrollment] = await db.select().from(academyEnrollments).where(eq(academyEnrollments.id, input.enrollmentId)).limit(1);
      if (!enrollment) throw new TRPCError({ code: "NOT_FOUND", message: "Academy enrolment not found" });
      await requireInstructorCourse(ctx.user, enrollment.courseId);
      assertNotSelfReview(ctx.user, enrollment.agentId);
      const state = await readAcademyAssessmentDraftState(enrollment.id);
      if (!state.row || state.row.draftId !== input.draftId || state.row.status !== "active") throw new TRPCError({ code: "CONFLICT", message: "This unfinished assessment has changed. Reload the learner record." });
      await recordStaffOperation(ctx.user, "academy.assessment_draft_release", { courseId: enrollment.courseId, targetUserId: enrollment.agentId, phase: "authorized_write", draftId: input.draftId, reason: input.reason });
      // Archive the exact locked work before freeing the reusable draft slot.
      // A concurrent autosave cannot slip between this history copy and release.
      try {
        await releaseAcademyAssessmentDraft(enrollment.id, input.draftId, new Date(), async (connection, locked) => {
          await connection.execute(`INSERT INTO academy_audit_log (agentId, courseId, enrollmentId, actorId, action, summary, metadata) VALUES (?, ?, ?, ?, ?, ?, ?)`, [enrollment.agentId, enrollment.courseId, enrollment.id, ctx.user.id, "assessment_draft_released", "Staff support released an unfinished assessment", JSON.stringify({ draftId: locked.draftId, lessonId: locked.lessonId, revision: locked.revision, answers: locked.answers, reason: input.reason })]);
        });
      } catch (error) { throwAcademyDraftError(error); }
      return { success: true };
    }),

    unlockTraining: adminProcedure.input(unlockTrainingInput).mutation(({ ctx, input }) => unlockFirstClassTraining(ctx, input)),

    learnerReview: adminProcedure.input(z.object({ enrollmentId: z.number().int().positive() })).query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [row] = await db.select({ enrollment: academyEnrollments, course: academyCourses, agent: users, profile: agentCrmProfiles })
        .from(academyEnrollments)
        .innerJoin(academyCourses, eq(academyCourses.id, academyEnrollments.courseId))
        .innerJoin(users, eq(users.id, academyEnrollments.agentId))
        .leftJoin(agentCrmProfiles, eq(agentCrmProfiles.userId, academyEnrollments.agentId))
        .where(eq(academyEnrollments.id, input.enrollmentId)).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Academy enrolment not found" });

      // Archived curriculum remains part of the staff evidence review, never
      // part of the learner's current required pathway or percentage.
      const structure = await courseStructure(row.course.id, { includeArchived: true });
      const activeLessons = structure.lessons.filter((lesson) => lesson.archivedAt === null);
      const lessonIds = structure.lessons.map((lesson) => lesson.id);
      const progress = lessonIds.length ? await db.select().from(academyLessonProgress).where(eq(academyLessonProgress.enrollmentId, row.enrollment.id)) : [];
      const attempts = lessonIds.length ? await db.select().from(academyAssessmentAttempts)
        .where(eq(academyAssessmentAttempts.enrollmentId, row.enrollment.id)).orderBy(desc(academyAssessmentAttempts.takenAt)) : [];
      const attemptIds = attempts.map((attempt) => attempt.id);
      const responses = attemptIds.length ? await db.select().from(academyAssessmentResponses).where(inArray(academyAssessmentResponses.attemptId, attemptIds)) : [];
      const audit = await db.select().from(academyAuditLog)
        .where(eq(academyAuditLog.enrollmentId, row.enrollment.id)).orderBy(desc(academyAuditLog.createdAt)).limit(100);
      const migrationCompletionAudit = await db.select().from(academyAuditLog)
        .where(and(
          eq(academyAuditLog.enrollmentId, row.enrollment.id),
          inArray(academyAuditLog.action, [
            "migration_completion_recorded",
            "bulk_original_training_completion",
            "migration_training_stage_selected_update",
            "migration_completion_reset",
          ]),
        ))
        .orderBy(desc(academyAuditLog.createdAt), desc(academyAuditLog.id));
      // A migration completion uses the same progress record needed by the
      // learner path, but its immutable audit record remains the authority for
      // the staff-recorded badge. A later reset audit event deliberately wins,
      // while genuine learner attempts are never changed.
      const staffRecordedCompletionByLessonId = new Map<number, { recordedAt: Date; reason: string }>();
      const resolvedStaffRecordedLessonIds = new Set<number>();
      for (const event of migrationCompletionAudit) {
        if (!event.metadata || typeof event.metadata !== "object") continue;
        const metadata = event.metadata as {
          completedLessonIds?: unknown;
          resetLessonIds?: unknown;
          reason?: unknown;
        };
        const lessonIds = event.action === "migration_completion_reset"
          ? metadata.resetLessonIds
          : metadata.completedLessonIds;
        if (!Array.isArray(lessonIds)) continue;
        const reason = typeof metadata.reason === "string" ? metadata.reason : "Original training completed";
        for (const value of lessonIds) {
          const lessonId = Number(value);
          if (!Number.isSafeInteger(lessonId) || lessonId <= 0 || resolvedStaffRecordedLessonIds.has(lessonId)) continue;
          resolvedStaffRecordedLessonIds.add(lessonId);
          if (event.action !== "migration_completion_reset") {
            staffRecordedCompletionByLessonId.set(lessonId, { recordedAt: event.createdAt, reason });
          }
        }
      }
      const requiredLessonIds = activeLessons.filter((lesson) => lesson.isRequired).map((lesson) => lesson.id);
      const completion = summariseAcademyProgress(requiredLessonIds, progress.filter((item) => item.completedAt).map((item) => item.lessonId));
      const currentRequiredLesson = activeLessons.find((lesson) => lesson.isRequired && !progress.some((item) => item.lessonId === lesson.id && item.completedAt)) ?? null;

      return {
        enrollment: row.enrollment,
        agent: { id: row.agent.id, name: row.agent.name, email: row.agent.email, trainingStage: row.profile?.trainingStage ?? null },
        course: { id: row.course.id, title: row.course.title },
        trainingUnlock: row.course.isFirstClassTraining === true ? await readFirstClassTrainingUnlock(row.enrollment, db) : null,
        accreditation: getAccreditationEligibility(row.profile?.academyAcceleratorStartedAt, new Date()),
        completion,
        currentRequiredLesson: currentRequiredLesson ? { id: currentRequiredLesson.id, title: currentRequiredLesson.title } : null,
        modules: structure.modules.map((module) => ({
          id: module.id,
          title: module.title,
          completion: {
            requiredLessons: module.lessons.filter((lesson) => lesson.archivedAt === null && lesson.isRequired).length,
            completedRequiredLessons: module.lessons.filter((lesson) => lesson.archivedAt === null && lesson.isRequired && !!progress.find((item) => item.lessonId === lesson.id)?.completedAt).length,
          },
          lessons: module.lessons.map((lesson) => {
            const lessonProgress = progress.find((item) => item.lessonId === lesson.id) ?? null;
            const lessonAttempts = attempts.filter((attempt) => attempt.lessonId === lesson.id);
            return {
              id: lesson.id,
              title: lesson.title,
              archivedAt: lesson.archivedAt,
              isRequired: lesson.isRequired,
              requiresAcknowledgement: lesson.requiresAcknowledgement,
              requiresAssessment: lesson.requiresAssessment,
              progress: lessonProgress,
              staffRecordedCompletion: staffRecordedCompletionByLessonId.get(lesson.id) ?? null,
              attempts: lessonAttempts.map((attempt) => ({
                id: attempt.id,
                status: attempt.status,
                score: attempt.score,
                passed: attempt.passed,
                graderFeedback: attempt.graderFeedback,
                gradedAt: attempt.gradedAt,
                feedbackAcknowledgedAt: attempt.feedbackAcknowledgedAt,
                takenAt: attempt.takenAt,
                submissionFileName: attempt.submissionFileName,
                assessmentTemplateName: attempt.assessmentTemplateName,
                // Historical evidence stays downloadable without returning an
                // archived task to a live marking queue or exposing object keys.
                submissionDownloadUrl: attempt.submissionFileKey && row.enrollment.agentId !== ctx.user.id
                  ? createAcademyDocumentDownloadUrl({ kind: "submission", scope: "staff", userId: ctx.user.id, enrollmentId: row.enrollment.id, lessonId: lesson.id, attemptId: attempt.id }, ACADEMY_PORTAL_URL)
                  : null,
                templateDownloadUrl: attempt.assessmentTemplateKey && row.enrollment.agentId !== ctx.user.id
                  ? createAcademyDocumentDownloadUrl({ kind: "template", scope: "staff", userId: ctx.user.id, enrollmentId: row.enrollment.id, lessonId: lesson.id, attemptId: attempt.id }, ACADEMY_PORTAL_URL)
                  : null,
                responses: responses.filter((response) => response.attemptId === attempt.id).map((response) => {
                  const question = lesson.questions.find((item) => item.id === response.questionId);
                  const options = asOptions(question?.answerOptions);
                  return {
                    questionId: response.questionId,
                    prompt: question?.prompt ?? "Question no longer in this lesson",
                    questionType: question?.questionType ?? "multiple_choice",
                    selectedAnswer: response.selectedIndex === null ? null : options[response.selectedIndex] ?? null,
                    correctAnswer: question?.questionType === "multiple_choice" ? options[question.correctAnswerIndex] ?? null : null,
                    responseText: response.responseText,
                    score: response.score,
                    feedback: response.feedback,
                    gradedAt: response.gradedAt,
                  };
                }),
              })),
            };
          }),
        })),
        audit: audit.map((item) => ({ id: item.id, action: item.action, summary: item.summary, metadata: item.metadata, createdAt: item.createdAt })),
      };
    }),

    recordMigrationCompletion: adminProcedure.input(z.object({
      enrollmentId: z.number().int().positive(),
      scope: z.enum(["lesson", "module"]),
      lessonId: z.number().int().positive().optional(),
      moduleId: z.number().int().positive().optional(),
      reason: z.string().trim().min(3).max(10_000),
    }).superRefine((input, context) => {
      if (input.scope === "lesson" && !input.lessonId) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["lessonId"], message: "Choose a lesson to record as complete" });
      }
      if (input.scope === "module" && !input.moduleId) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ["moduleId"], message: "Choose a module to record as complete" });
      }
    })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [enrollment] = await db.select().from(academyEnrollments).where(eq(academyEnrollments.id, input.enrollmentId)).limit(1);
      if (!enrollment) throw new TRPCError({ code: "NOT_FOUND", message: "Academy enrolment not found" });
      if (["completed", "waived"].includes(enrollment.status)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Reopen this course before changing individual completion records" });
      }

      const structure = await courseStructure(enrollment.courseId);
      const module = input.moduleId ? structure.modules.find((item) => item.id === input.moduleId) : null;
      const lesson = input.lessonId ? structure.lessons.find((item) => item.id === input.lessonId) : null;
      if (input.scope === "lesson" && !lesson) {
        throw new TRPCError({ code: "FORBIDDEN", message: "This lesson does not belong to the selected Academy course" });
      }
      if (input.scope === "module" && !module) {
        throw new TRPCError({ code: "FORBIDDEN", message: "This module does not belong to the selected Academy course" });
      }

      // A module migration record covers its required pathway only. Optional
      // content remains deliberately optional and can be recorded individually
      // if it was completed in the original training programme.
      const targetLessons = input.scope === "lesson"
        ? [lesson!]
        : module!.lessons.filter((item) => item.isRequired);
      if (!targetLessons.length) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This module has no required lessons. Record any completed optional lesson individually." });
      }

      const targetLessonIds = targetLessons.map((item) => item.id);
      const existingProgress = await db.select().from(academyLessonProgress).where(and(
        eq(academyLessonProgress.enrollmentId, enrollment.id),
        inArray(academyLessonProgress.lessonId, targetLessonIds),
      ));
      const completedLessonIds = new Set(existingProgress.filter((item) => !!item.completedAt).map((item) => item.lessonId));
      const lessonIdsToRecord = targetLessonIds.filter((lessonId) => !completedLessonIds.has(lessonId));
      if (!lessonIdsToRecord.length) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Every selected lesson is already recorded as complete" });
      }

      const pool = await getRawDbPool();
      if (!pool) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const now = new Date();
      for (const lessonId of lessonIdsToRecord) {
        await pool.execute(
          `INSERT INTO academy_lesson_progress (enrollmentId, lessonId, startedAt, lastViewedAt, completedAt)
           VALUES (?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             startedAt = COALESCE(startedAt, VALUES(startedAt)),
             lastViewedAt = VALUES(lastViewedAt),
             completedAt = VALUES(completedAt)`,
          [enrollment.id, lessonId, now, now, now],
        );
      }

      const [course] = await db.select({ title: academyCourses.title }).from(academyCourses).where(eq(academyCourses.id, enrollment.courseId)).limit(1);
      await addAudit({
        agentId: enrollment.agentId,
        courseId: enrollment.courseId,
        enrollmentId: enrollment.id,
        actorId: ctx.user.id,
        action: "migration_completion_recorded",
        summary: `Recorded ${lessonIdsToRecord.length} ${lessonIdsToRecord.length === 1 ? "lesson" : "lessons"} as completed in original training${input.scope === "module" ? ` for module: ${module!.title}` : `: ${lesson!.title}`}`,
        metadata: {
          source: "original_training_migration",
          scope: input.scope,
          moduleId: module?.id ?? null,
          lessonId: lesson?.id ?? null,
          completedLessonIds: lessonIdsToRecord,
          skippedAlreadyCompletedLessonIds: targetLessonIds.filter((lessonId) => completedLessonIds.has(lessonId)),
          reason: input.reason,
          recordedAt: now.toISOString(),
        },
      });
      const completion = await recalculateCompletion(enrollment.id, ctx.user.id);
      return {
        success: true,
        recordedLessonIds: lessonIdsToRecord,
        courseCompleted: completion?.status === "completed",
        courseTitle: course?.title ?? "Academy course",
      };
    }),

    resetModuleOriginalTrainingCompletion: adminProcedure.input(z.object({
      enrollmentId: z.number().int().positive(),
      moduleId: z.number().int().positive(),
      reason: z.string().trim().min(3).max(10_000),
    })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      const pool = await getRawDbPool();
      if (!db || !pool) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });

      const [enrollment] = await db.select().from(academyEnrollments).where(eq(academyEnrollments.id, input.enrollmentId)).limit(1);
      if (!enrollment) throw new TRPCError({ code: "NOT_FOUND", message: "Academy enrolment not found" });
      if (enrollment.status === "waived") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Reopen a waived course before resetting individual modules" });
      }

      const structure = await courseStructure(enrollment.courseId);
      const module = structure.modules.find((item) => item.id === input.moduleId);
      if (!module) throw new TRPCError({ code: "FORBIDDEN", message: "This module does not belong to the selected Academy course" });
      const moduleLessonIds = module.lessons.map((lesson) => lesson.id);
      if (!moduleLessonIds.length) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This module has no lessons to reset" });
      }

      const [progress, attempts, migrationAudit] = await Promise.all([
        db.select().from(academyLessonProgress).where(and(
          eq(academyLessonProgress.enrollmentId, enrollment.id),
          inArray(academyLessonProgress.lessonId, moduleLessonIds),
        )),
        db.select({ lessonId: academyAssessmentAttempts.lessonId }).from(academyAssessmentAttempts).where(and(
          eq(academyAssessmentAttempts.enrollmentId, enrollment.id),
          inArray(academyAssessmentAttempts.lessonId, moduleLessonIds),
        )),
        db.select().from(academyAuditLog).where(and(
          eq(academyAuditLog.enrollmentId, enrollment.id),
          inArray(academyAuditLog.action, [
            "migration_completion_recorded",
            "bulk_original_training_completion",
            "migration_training_stage_selected_update",
            "migration_completion_reset",
          ]),
        )).orderBy(desc(academyAuditLog.createdAt), desc(academyAuditLog.id)),
      ]);

      const staffRecordedLessonIds = new Set<number>();
      const resolvedStaffRecordedLessonIds = new Set<number>();
      for (const event of migrationAudit) {
        if (!event.metadata || typeof event.metadata !== "object") continue;
        const metadata = event.metadata as { completedLessonIds?: unknown; resetLessonIds?: unknown };
        const lessonIds = event.action === "migration_completion_reset"
          ? metadata.resetLessonIds
          : metadata.completedLessonIds;
        if (!Array.isArray(lessonIds)) continue;
        for (const value of lessonIds) {
          const lessonId = Number(value);
          if (!moduleLessonIds.includes(lessonId) || resolvedStaffRecordedLessonIds.has(lessonId)) continue;
          resolvedStaffRecordedLessonIds.add(lessonId);
          if (event.action !== "migration_completion_reset") staffRecordedLessonIds.add(lessonId);
        }
      }

      const attemptedLessonIds = new Set(attempts.map((attempt) => attempt.lessonId));
      const progressByLessonId = new Map(progress.map((item) => [item.lessonId, item]));
      const resetLessonIds = moduleLessonIds.filter((lessonId) => (
        staffRecordedLessonIds.has(lessonId)
        && !!progressByLessonId.get(lessonId)?.completedAt
        && !attemptedLessonIds.has(lessonId)
      ));
      const skippedLessonIdsWithAssessmentHistory = moduleLessonIds.filter((lessonId) => (
        staffRecordedLessonIds.has(lessonId) && attemptedLessonIds.has(lessonId)
      ));
      if (!resetLessonIds.length) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: skippedLessonIdsWithAssessmentHistory.length
            ? "This module only has original-training completions with genuine assessment history, so it cannot be reset automatically"
            : "This module has no active original-training completions to reset",
        });
      }

      const now = new Date();
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const placeholders = resetLessonIds.map(() => "?").join(", ");
        await connection.execute(
          `UPDATE academy_lesson_progress
           SET completedAt = NULL
           WHERE enrollmentId = ? AND lessonId IN (${placeholders}) AND completedAt IS NOT NULL`,
          [enrollment.id, ...resetLessonIds],
        );
        if (enrollment.status === "completed") {
          await connection.execute(
            `UPDATE academy_enrollments
             SET status = 'in_progress', completedAt = NULL, completionOutcomeAppliedAt = NULL
             WHERE id = ?`,
            [enrollment.id],
          );
        }
        await connection.execute(
          `INSERT INTO academy_audit_log (agentId, courseId, enrollmentId, actorId, action, summary, metadata)
           VALUES (?, ?, ?, ?, 'migration_completion_reset', ?, ?)`,
          [
            enrollment.agentId,
            enrollment.courseId,
            enrollment.id,
            ctx.user.id,
            `Reset ${resetLessonIds.length} original-training completion${resetLessonIds.length === 1 ? "" : "s"} in module: ${module.title}`,
            JSON.stringify({
              source: "original_training_migration_reset",
              moduleId: module.id,
              resetLessonIds,
              skippedLessonIdsWithAssessmentHistory,
              reason: input.reason,
              resetAt: now.toISOString(),
            }),
          ],
        );
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }

      return {
        success: true,
        resetLessonIds,
        skippedLessonIdsWithAssessmentHistory,
        courseReopened: enrollment.status === "completed",
      };
    }),

    overrideCompletion: adminProcedure.input(z.object({ enrollmentId: z.number().int().positive(), action: z.enum(["complete", "reopen", "waive"]), reason: z.string().trim().min(3).max(10_000) })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [enrollment] = await db.select().from(academyEnrollments).where(eq(academyEnrollments.id, input.enrollmentId)).limit(1);
      if (!enrollment) throw new TRPCError({ code: "NOT_FOUND", message: "Enrolment not found" });
      const now = new Date();
      const nextStatus = input.action === "reopen" ? "in_progress" : input.action === "waive" ? "waived" : "completed";
      await db.update(academyEnrollments).set({ status: nextStatus, completedAt: input.action === "reopen" ? null : now, completionOutcomeAppliedAt: input.action === "reopen" ? null : now }).where(eq(academyEnrollments.id, enrollment.id));
      const [course] = await db.select().from(academyCourses).where(eq(academyCourses.id, enrollment.courseId)).limit(1);
      if (course?.isCoreAcademy && input.action !== "reopen") {
        await db.update(agentCrmProfiles).set({ trainingStage: "Agent Accelerator", academyAcceleratorStartedAt: now }).where(eq(agentCrmProfiles.userId, enrollment.agentId));
        // Staff overrides are a deliberate outcome, not a shortcut around the
        // normal progression hand-off. Both operations are idempotent through
        // their enrolment and assignment keys.
        await enrolAgentInAcceleratorJourneys({ agentId: enrollment.agentId, actorId: ctx.user.id, startedAt: now });
        await assignAcceleratorEntryActions(enrollment.agentId, ctx.user.id);
      }
      await addAudit({ agentId: enrollment.agentId, courseId: enrollment.courseId, enrollmentId: enrollment.id, actorId: ctx.user.id, action: `completion_${input.action}_override`, summary: `Staff ${input.action} override: ${input.reason}` });
      return { success: true };
    }),

    approveAccreditation: adminProcedure.input(z.object({ agentId: z.number().int().positive(), reason: z.string().trim().min(3).max(10_000) })).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const [profile] = await db.select().from(agentCrmProfiles).where(eq(agentCrmProfiles.userId, input.agentId)).limit(1);
      const eligibility = getAccreditationEligibility(profile?.academyAcceleratorStartedAt);
      if (!eligibility.eligible) {
        throw new TRPCError({ code: "BAD_REQUEST", message: eligibility.eligibleAt ? `Accreditation is available from ${eligibility.eligibleAt.toLocaleDateString("en-GB")}` : "The agent must first move to Agent Accelerator" });
      }
      const now = new Date();
      await db.update(agentCrmProfiles).set({ trainingStage: "Accredited", academyAccreditedAt: now }).where(eq(agentCrmProfiles.userId, input.agentId));
      await createInAppNotification({ userId: input.agentId, message: "Congratulations — you are now an Accredited JLT agent.", linkUrl: "/academy", isUrgent: false });
      await addAudit({ agentId: input.agentId, actorId: ctx.user.id, action: "accredited", summary: `Approved Accredited status: ${input.reason}` });
      return { success: true };
    }),

    sendDueReminders: adminProcedure.input(z.object({ courseId: z.number().int().positive().optional() }).optional()).mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
      const rows = await db.select({ enrollment: academyEnrollments, course: academyCourses, agent: users })
        .from(academyEnrollments).innerJoin(academyCourses, eq(academyCourses.id, academyEnrollments.courseId)).innerJoin(users, eq(users.id, academyEnrollments.agentId));
      const now = new Date();
      const actionable = rows.filter((row) => (!input?.courseId || row.course.id === input.courseId) && row.enrollment.dueDate && row.enrollment.dueDate <= now && !["completed", "waived"].includes(row.enrollment.status));
      let sent = 0;
      for (const { enrollment, course, agent } of actionable) {
        await createInAppNotification({ userId: agent.id, message: `${course.title} is now due. Please continue your Academy learning.`, linkUrl: "/academy", isUrgent: true });
        if (agent.email) {
          void sendDirectEmail({ toEmail: agent.email, toName: agent.name ?? "JLT Agent", userId: agent.id, subject: `Academy reminder: ${course.title} is due`, html: `<p>Hi ${(agent.name ?? "there").split(" ")[0]},</p><p><strong>${course.title}</strong> is now due. Please complete your remaining learning in the JLT Academy.</p><p><a href="https://portal.thejltgroup.co.uk/academy">Continue learning</a></p>` });
        }
        await db.update(academyEnrollments).set({ lastReminderAt: now }).where(eq(academyEnrollments.id, enrollment.id));
        await addAudit({ agentId: agent.id, courseId: course.id, enrollmentId: enrollment.id, actorId: ctx.user.id, action: "due_reminder_sent", summary: `Sent Academy due reminder for ${course.title}` });
        sent++;
      }
      return { sent };
    }),
  }),
});
