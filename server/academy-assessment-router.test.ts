import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import { academyMockDb } from "./academy-staff-test-db";

const state = vi.hoisted(() => ({
  db: null as any,
  draftState: { ready: true, row: null as any },
  start: vi.fn(),
  save: vi.fn(),
  finalize: vi.fn(),
  getState: vi.fn(),
  raw: vi.fn(),
  emails: vi.fn(),
  alerts: vi.fn(),
  notify: vi.fn(),
  authenticate: vi.fn(),
  storage: vi.fn(),
  requireCourse: vi.fn(),
}));
vi.mock("./db", () => ({
  getDb: async () => state.db,
  getRawDbPool: async () => ({ execute: state.raw }),
  createInAppNotification: state.notify,
  getUpcomingAgentEvents: async () => [],
}));
vi.mock("./academy-assessment-drafts", async importOriginal => ({
  ...(await importOriginal<typeof import("./academy-assessment-drafts")>()),
  getAcademyAssessmentDraftState: state.getState,
  startAcademyAssessmentDraft: state.start,
  saveAcademyAssessmentDraft: state.save,
  finalizeAcademyAssessmentDraft: state.finalize,
  releaseAcademyAssessmentDraft: vi.fn(),
}));
vi.mock("./storage", () => ({
  storagePut: vi.fn(),
  storagePutEncrypted: vi.fn(),
  storageGetDecrypted: state.storage,
}));
vi.mock("./email", () => ({
  sendDirectEmail: state.emails,
  sendSupportEmail: state.emails,
}));
vi.mock("./academy-email-alerts", () => ({
  ACADEMY_ALERT_EVENTS: [],
  academyAlertAllowsModuleScope: vi.fn(),
  academyAlertTemplateHint: vi.fn(),
  dispatchAcademyEmailAlerts: state.alerts,
  hasActiveAcademySupportAlert: vi.fn().mockResolvedValue(false),
}));
vi.mock("./agent-development-router", () => ({
  assignAcceleratorEntryActions: vi.fn(),
  releaseAvailableJourneyActions: vi.fn(),
}));
vi.mock("./business-staff-access", () => ({
  getBusinessStaffAuthority: async () => ({ managed: false }),
  assertBusinessStaffRouteAllowed: vi.fn(),
}));
vi.mock("./staff-access", () => ({
  isFullAdmin: (user: any) => user.role === "admin",
  getInstructorCourseIds: async () => [],
  requireInstructorCourse: state.requireCourse,
  assertNotSelfReview: vi.fn(),
  recordStaffOperation: vi.fn(),
}));
vi.mock("./_core/sdk", () => ({
  sdk: { authenticateRequest: state.authenticate },
}));

import { academyRouter } from "./academy-router";
import { AcademyDraftStoreError } from "./academy-assessment-drafts";
import { requireAcademyLearnerResourceAccess } from "./academy-first-class-access";
import {
  createAcademyDocumentDownloadUrl,
  registerAcademyDocumentDownloadRoutes,
} from "./academy-document-download-routes";

const learner = {
  id: 10,
  role: "agent",
  name: "Learner",
  email: "learner@example.test",
  isActive: true,
  portalStatus: "active",
};
const otherLearner = { ...learner, id: 20, email: "other@example.test" };
const uuid = "00000000-0000-4000-8000-000000000001";
const now = new Date("2026-12-10T12:00:00Z");
let mock: ReturnType<typeof academyMockDb>;
const caller = (user: any = learner) =>
  academyRouter.createCaller({ user, req: {}, res: {} } as any);
const activeDraft = (extra: Record<string, any> = {}) => ({
  draftId: uuid,
  enrollmentId: 44,
  lessonId: 11,
  revision: 0,
  status: "active",
  answers: [],
  startedAt: now,
  savedAt: now,
  submittedAttemptId: null,
  ...extra,
});
const dto = (extra: Record<string, any> = {}) => ({
  draftId: uuid,
  lessonId: 11,
  revision: 0,
  answers: [],
  startedAt: now,
  savedAt: now,
  ...extra,
});

function connection() {
  return {
    execute: vi.fn(async (_sql: string, _params: unknown[]) => [
      { insertId: 901 },
      [],
    ]),
    beginTransaction: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(),
  };
}
function history() {
  return structuredClone(
    Object.fromEntries(
      [
        "academy_enrollments",
        "academy_lesson_progress",
        "academy_assessment_attempts",
        "academy_assessment_responses",
        "academy_audit_log",
      ].map(name => [name, mock.tables[name]])
    )
  );
}

function addEarlierLesson() {
  mock.tables.academy_lessons.unshift({
    ...mock.tables.academy_lessons[0],
    id: 12,
    title: "Earlier completed lesson",
    sortOrder: -1,
    contentHtml: "EARLIER PRIVATE CONTENT",
    videoUrl: "https://video.test/earlier",
    attachmentKey: "private/earlier.pdf",
  });
  mock.tables.academy_questions.push({
    ...mock.tables.academy_questions[0],
    id: 9,
    lessonId: 12,
    prompt: "EARLIER PRIVATE QUESTION",
  });
  mock.tables.academy_lesson_progress.push({
    id: 2,
    enrollmentId: 44,
    lessonId: 12,
    completedAt: now,
    acknowledgedAt: now,
  });
}
function expectMarkingPrivacy(value: unknown) {
  for (const privateValue of [
    "correctAnswerIndex",
    "explanation",
    "PRIVATE EXPLANATION",
    "SECRET TRANSCRIPT",
    "videoTranscript",
    "assessmentTemplateKey",
    "private/template.pdf",
  ])
    expect(JSON.stringify(value)).not.toContain(privateValue);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv("JWT_SECRET", "synthetic-router-test-secret");
  state.storage
    .mockReset()
    .mockResolvedValue(Buffer.from("%PDF-1.7 SYNTHETIC PRIVATE BYTES"));
  state.requireCourse
    .mockReset()
    .mockRejectedValue(
      new TRPCError({ code: "FORBIDDEN", message: "No learner staff grant" })
    );
  state.emails.mockReset().mockResolvedValue(undefined);
  state.start.mockReset();
  state.save.mockReset();
  state.finalize.mockReset();
  state.getState.mockReset();
  state.authenticate.mockReset();
  state.authenticate.mockResolvedValue(learner);
  state.raw.mockResolvedValue([{ insertId: 901 }, []]);
  state.draftState = { ready: true, row: null };
  state.getState.mockImplementation(async () => state.draftState);
  state.alerts.mockResolvedValue(undefined);
  state.start.mockResolvedValue(dto());
  state.save.mockResolvedValue(
    dto({
      revision: 1,
      answers: [{ questionId: 8, responseText: "  preserved  " }],
    })
  );
  state.finalize.mockResolvedValue({
    attemptId: 901,
    draft: dto({
      revision: 1,
      answers: [{ questionId: 8, responseText: "exact" }],
    }),
    alreadySubmitted: false,
  });
  mock = academyMockDb({
    agent_crm_profiles: [
      { id: 1, userId: 10, membershipTier: "First Class" },
      { id: 2, userId: 20, membershipTier: "First Class" },
    ],
    academy_courses: [
      {
        id: 33,
        title: "Private course",
        summary: "Catalog",
        status: "published",
        isCoreAcademy: false,
        isAcceleratorJourney: false,
        isFirstClassTraining: false,
      },
    ],
    academy_modules: [
      { id: 22, courseId: 33, title: "Module", sortOrder: 0, releaseWeek: 0 },
    ],
    academy_lessons: [
      {
        id: 11,
        moduleId: 22,
        title: "Written lesson",
        summary: "Private summary",
        contentHtml: "<p>SECRET CONTENT</p>",
        videoUrl: "https://video.test/private",
        videoTranscript: "SECRET TRANSCRIPT",
        attachmentKey: "private/key.pdf",
        attachmentUrl: "https://private.test/key",
        attachmentName: "Key.pdf",
        embedPdf: true,
        assessmentMode: "quiz",
        requiresAssessment: true,
        requiresAcknowledgement: true,
        assessmentPassMark: 90,
        assessmentTemplateKey: "private/template.pdf",
        assessmentTemplateName: "Template.pdf",
        assessmentTemplateMimeType: "application/pdf",
        assessmentTemplateSize: 10,
        isRequired: true,
        sortOrder: 0,
        archivedAt: null,
      },
    ],
    academy_enrollments: [
      {
        id: 44,
        agentId: 10,
        courseId: 33,
        status: "assigned",
        enrolledAt: new Date("2026-12-01T00:00:00Z"),
        completedAt: null,
      },
    ],
    academy_access: [
      { id: 55, agentId: 10, status: "active" },
      { id: 56, agentId: 20, status: "active" },
    ],
    academy_lesson_progress: [
      {
        id: 1,
        enrollmentId: 44,
        lessonId: 11,
        acknowledgedAt: now,
        completedAt: null,
        startedAt: now,
      },
    ],
    academy_questions: [
      {
        id: 8,
        lessonId: 11,
        prompt: "Private written question",
        questionType: "free_text",
        answerOptions: [],
        sortOrder: 0,
        maxWords: 10,
        correctAnswerIndex: 0,
        explanation: "PRIVATE EXPLANATION",
        allowPaste: false,
      },
    ],
    academy_assessment_attempts: [],
    academy_assessment_responses: [],
    academy_assessment_question_resets: [],
    academy_audit_log: [],
    users: [learner, otherLearner],
    staff_academy_uploads: [
      {
        id: 77,
        userId: 90,
        courseId: 33,
        kind: "attachment",
        objectKey: "private/key.pdf",
      },
    ],
  });
  state.db = mock.db;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("assessment router ownership and draft contract", () => {
  it("returns only the active learner-owned draft and never exposes service row internals", async () => {
    state.draftState = {
      ready: true,
      row: activeDraft({ enrollmentId: 44, submittedAttemptId: 77 }),
    };
    const result = await caller().agent.getAssessmentDraft({
      enrollmentId: 44,
    });
    expect(result).toEqual({ ready: true, draft: dto() });
    expect(JSON.stringify(result)).not.toContain("enrollmentId");
    expect(JSON.stringify(result)).not.toContain("submittedAttemptId");
    await expect(
      caller(otherLearner).agent.getAssessmentDraft({ enrollmentId: 44 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(state.getState).toHaveBeenCalledOnce();
  });

  it("reports unavailable draft storage without calling start or save", async () => {
    state.draftState = { ready: false, row: null };
    await expect(
      caller().agent.getAssessmentDraft({ enrollmentId: 44 })
    ).resolves.toEqual({ ready: false, draft: null });
    await expect(
      caller().agent.saveAssessmentDraft({
        enrollmentId: 44,
        lessonId: 11,
        draftId: uuid,
        expectedRevision: 0,
        answers: [],
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(state.save).not.toHaveBeenCalled();
  });

  it.each([20, 999])(
    "denies foreign or unknown enrollment %s before draft service access",
    async enrollmentId => {
      await expect(
        caller().agent.getAssessmentDraft({ enrollmentId })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        caller().agent.startAssessment({ enrollmentId, lessonId: 11 })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(state.getState).not.toHaveBeenCalled();
      expect(state.start).not.toHaveBeenCalled();
    }
  );

  it("starts an acknowledged published written lesson and passes the owned enrollment ID to the service", async () => {
    await expect(
      caller().agent.startAssessment({ enrollmentId: 44, lessonId: 11 })
    ).resolves.toEqual(dto());
    expect(state.start).toHaveBeenCalledWith(44, 11);
  });

  it.each([
    [
      "unpublished",
      () => {
        mock.tables.academy_courses[0].status = "draft";
      },
    ],
    [
      "unacknowledged",
      () => {
        mock.tables.academy_lesson_progress[0].acknowledgedAt = null;
      },
    ],
    [
      "document upload",
      () => {
        mock.tables.academy_lessons[0].assessmentMode = "document_upload";
      },
    ],
    [
      "not required",
      () => {
        mock.tables.academy_lessons[0].requiresAssessment = false;
      },
    ],
    [
      "no written question",
      () => {
        mock.tables.academy_questions[0].questionType = "multiple_choice";
      },
    ],
  ] as const)(
    "rejects start for %s without invoking the draft service",
    async (_name, change) => {
      change();
      await expect(
        caller().agent.startAssessment({ enrollmentId: 44, lessonId: 11 })
      ).rejects.toBeInstanceOf(TRPCError);
      expect(state.start).not.toHaveBeenCalled();
    }
  );

  it.each(["awaiting_marking", "feedback_pending"])(
    "rejects start while prior feedback is %s",
    async status => {
      mock.tables.academy_assessment_attempts = [
        {
          id: 70,
          enrollmentId: 44,
          lessonId: 11,
          status,
          passed: false,
          score: null,
          takenAt: now,
        },
      ];
      mock.tables.academy_assessment_responses = [
        {
          id: 71,
          attemptId: 70,
          questionId: 8,
          responseText: "prior written answer",
          score: status === "feedback_pending" ? 50 : null,
        },
      ];
      await expect(
        caller().agent.startAssessment({ enrollmentId: 44, lessonId: 11 })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(state.start).not.toHaveBeenCalled();
    }
  );

  it("is idempotent for the same active lesson and refuses a different active lesson", async () => {
    state.draftState = { ready: true, row: activeDraft() };
    await expect(
      caller().agent.startAssessment({ enrollmentId: 44, lessonId: 11 })
    ).resolves.toEqual(dto());
    await expect(
      caller().agent.startAssessment({ enrollmentId: 44, lessonId: 12 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.start).toHaveBeenCalledOnce();
  });

  it("keeps lesson material available before Start, hides written prompts and never exposes private marking source", async () => {
    const course = await caller().agent.course({ enrollmentId: 44 });
    const lesson = course.modules[0].lessons[0];
    expect(lesson).toMatchObject({
      contentHtml: "<p>SECRET CONTENT</p>",
      videoUrl: "https://video.test/private",
      attachmentKey: "private/key.pdf",
      attachmentUrl: "https://private.test/key",
      attachmentName: "Key.pdf",
      assessmentTemplateName: "Template.pdf",
      hasAssessmentTemplate: true,
      questions: [],
      attempts: [],
      progress: { acknowledgedAt: now },
    });
    expect(JSON.stringify(course)).not.toContain("Private written question");
    expectMarkingPrivacy(course);
  });

  it("redacts all active and earlier lesson material and exposes only safe active written questions", async () => {
    addEarlierLesson();
    state.draftState = { ready: true, row: activeDraft() };
    const course = await caller().agent.course({ enrollmentId: 44 });
    const lessons = course.modules.flatMap(module => module.lessons);
    expect(lessons).toHaveLength(2);
    for (const lesson of lessons)
      expect(lesson).toMatchObject({
        contentHtml: null,
        videoUrl: null,
        attachmentKey: null,
        attachmentUrl: null,
        attachmentName: null,
        embedPdf: false,
        assessmentTemplateName: null,
        assessmentTemplateMimeType: null,
        assessmentTemplateSize: null,
        hasAssessmentTemplate: false,
      });
    const active = lessons.find(lesson => lesson.id === 11)!;
    expect(active.questions).toHaveLength(1);
    expect(active.questions[0]).toMatchObject({
      id: 8,
      prompt: "Private written question",
    });
    expect(lessons.find(lesson => lesson.id === 12)).toMatchObject({
      locked: true,
      questions: [],
      attempts: [],
      progress: null,
    });
    for (const material of [
      "SECRET CONTENT",
      "EARLIER PRIVATE CONTENT",
      "EARLIER PRIVATE QUESTION",
      "https://video.test",
      "private/key.pdf",
      "private/earlier.pdf",
      "https://private.test/key",
    ])
      expect(JSON.stringify(course)).not.toContain(material);
    expectMarkingPrivacy(course);
  });

  it("rejects save for unknown/stale draft before calling the store", async () => {
    state.draftState = {
      ready: true,
      row: activeDraft({ draftId: "00000000-0000-4000-8000-000000000002" }),
    };
    await expect(
      caller().agent.saveAssessmentDraft({
        enrollmentId: 44,
        lessonId: 11,
        draftId: uuid,
        expectedRevision: 0,
        answers: [],
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(state.save).not.toHaveBeenCalled();
  });

  it("validates partial draft answers, preserves whitespace, and delegates the canonical payload", async () => {
    state.draftState = { ready: true, row: activeDraft() };
    const answers = [{ questionId: 8, responseText: "  answer\n " }];
    await caller().agent.saveAssessmentDraft({
      enrollmentId: 44,
      lessonId: 11,
      draftId: uuid,
      expectedRevision: 0,
      answers,
    });
    expect(state.save).toHaveBeenCalledWith(44, uuid, 0, answers);
    await expect(
      caller().agent.saveAssessmentDraft({
        enrollmentId: 44,
        lessonId: 11,
        draftId: uuid,
        expectedRevision: 0,
        answers: [
          { questionId: 8, responseText: "x" },
          { questionId: 8, responseText: "y" },
        ],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(state.save).toHaveBeenCalledOnce();
  });

  it("rejects unknown IDs and word-limit violations without store writes", async () => {
    state.draftState = { ready: true, row: activeDraft() };
    await expect(
      caller().agent.saveAssessmentDraft({
        enrollmentId: 44,
        lessonId: 11,
        draftId: uuid,
        expectedRevision: 0,
        answers: [{ questionId: 99, responseText: "x" }],
      })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("saved work has been retained"),
    });
    await expect(
      caller().agent.saveAssessmentDraft({
        enrollmentId: 44,
        lessonId: 11,
        draftId: uuid,
        expectedRevision: 0,
        answers: [
          {
            questionId: 8,
            responseText:
              "one two three four five six seven eight nine ten eleven",
          },
        ],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(state.save).not.toHaveBeenCalled();
  });

  it("submits the exact saved snapshot through one connection and preserves audit and submission notifications", async () => {
    const c = connection();
    const exact = [{ questionId: 8, responseText: "  exact  " }];
    state.draftState = {
      ready: true,
      row: activeDraft({ answers: exact, revision: 1 }),
    };
    state.finalize.mockImplementationOnce(async (args: any) => {
      const result = await args.commitAttempt(c, exact);
      return {
        attemptId: result,
        draft: dto({ revision: 1, answers: exact }),
        alreadySubmitted: false,
      };
    });
    const before = history();
    const result = await caller().agent.submitAssessment({
      enrollmentId: 44,
      lessonId: 11,
      draftId: uuid,
      expectedRevision: 1,
      answers: exact,
    });
    expect(result).toMatchObject({
      attemptId: 901,
      status: "awaiting_marking",
    });
    expect(state.finalize).toHaveBeenCalledOnce();
    expect(c.execute).toHaveBeenCalledTimes(2);
    expect(c.execute.mock.calls[0]).toEqual([
      expect.stringMatching(/^INSERT INTO academy_assessment_attempts /),
      [44, 11, "awaiting_marking", null, null, JSON.stringify(exact), now],
    ]);
    expect(c.execute.mock.calls[1]).toEqual([
      expect.stringMatching(/^INSERT INTO academy_assessment_responses /),
      [901, 8, null, "exact", null],
    ]);
    expect(state.raw).not.toHaveBeenCalled();
    expect(
      mock.writes.filter(write =>
        [
          "academy_assessment_attempts",
          "academy_assessment_responses",
        ].includes(write.table)
      )
    ).toEqual([]);
    expect(mock.tables.academy_assessment_attempts).toEqual(
      before.academy_assessment_attempts
    );
    expect(mock.tables.academy_assessment_responses).toEqual(
      before.academy_assessment_responses
    );
    expect(mock.tables.academy_enrollments).toEqual(before.academy_enrollments);
    expect(mock.tables.academy_lesson_progress).toEqual(
      before.academy_lesson_progress
    );
    expect(mock.tables.academy_audit_log).toHaveLength(1);
    expect(mock.tables.academy_audit_log[0]).toMatchObject({
      agentId: 10,
      courseId: 33,
      enrollmentId: 44,
      actorId: 10,
      action: "assessment_submitted_for_marking",
      metadata: { lessonId: 11, attemptId: 901, writtenQuestions: 1 },
    });
    expect(state.emails).toHaveBeenCalledOnce();
    expect(state.emails).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: "Academy written assessment ready to mark — Learner",
        html: expect.stringContaining("Academy marking queue"),
      })
    );
    expect(state.alerts).toHaveBeenCalledOnce();
    expect(state.alerts).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "written_assessment_ready",
        eventKey: "written-assessment-901",
        enrollmentId: 44,
        courseId: 33,
        moduleId: 22,
        agentId: 10,
      })
    );
    const args = state.finalize.mock.calls[0][0];
    expect(args.enrollmentId).toBe(44);
    expect(args.draftId).toBe(uuid);
    expect(args.expectedRevision).toBe(1);
  });

  it("requires a draft for written submission and never attempts finalize when absent", async () => {
    await expect(
      caller().agent.submitAssessment({
        enrollmentId: 44,
        lessonId: 11,
        answers: [{ questionId: 8, responseText: "answer" }],
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(state.finalize).not.toHaveBeenCalled();
  });

  it("rejects submit when the client snapshot differs from the saved draft", async () => {
    state.draftState = {
      ready: true,
      row: activeDraft({
        answers: [{ questionId: 8, responseText: "saved" }],
        revision: 1,
      }),
    };
    state.finalize.mockImplementationOnce(async (args: any) => ({
      attemptId: await args.commitAttempt(connection(), [
        { questionId: 8, responseText: "saved" },
      ]),
      draft: dto({ revision: 1 }),
      alreadySubmitted: false,
    }));
    await expect(
      caller().agent.submitAssessment({
        enrollmentId: 44,
        lessonId: 11,
        draftId: uuid,
        expectedRevision: 1,
        answers: [{ questionId: 8, responseText: "changed" }],
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(state.finalize).toHaveBeenCalledOnce();
  });

  it("returns the original submitted attempt on duplicate submit without callback or reinsertion", async () => {
    state.draftState = {
      ready: true,
      row: activeDraft({
        status: "submitted",
        submittedAttemptId: 777,
        answers: [{ questionId: 8, responseText: "exact" }],
        revision: 1,
      }),
    };
    mock.tables.academy_assessment_attempts = [
      {
        id: 777,
        enrollmentId: 44,
        lessonId: 11,
        status: "awaiting_marking",
        passed: null,
        score: null,
        takenAt: now,
      },
    ];
    const before = history();
    const result = await caller().agent.submitAssessment({
      enrollmentId: 44,
      lessonId: 11,
      draftId: uuid,
      expectedRevision: 1,
      answers: [{ questionId: 8, responseText: "exact" }],
    });
    expect(result.attemptId).toBe(777);
    expect(state.finalize).not.toHaveBeenCalled();
    expect(state.raw).not.toHaveBeenCalled();
    expect(state.emails).not.toHaveBeenCalled();
    expect(state.alerts).not.toHaveBeenCalled();
    expect(history()).toEqual(before);
  });

  it.each([
    "viewLesson",
    "recordActivity",
    "acknowledgeLesson",
    "completeLesson",
  ])(
    "denies %s for earlier lesson 12 while lesson 11 is active",
    async operation => {
      addEarlierLesson();
      state.draftState = { ready: true, row: activeDraft() };
      const api: any = caller().agent;
      const args: any =
        operation === "recordActivity"
          ? { enrollmentId: 44, lessonId: 12, area: "lesson" }
          : { enrollmentId: 44, lessonId: 12 };
      await expect(api[operation](args)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(mock.writes).toEqual([]);
    }
  );
});

describe("draft side effects and private-resource authorization", () => {
  it("START and SAVE never create attempts, responses, grading, progress, audit or notification effects", async () => {
    const before = history();
    await caller().agent.startAssessment({ enrollmentId: 44, lessonId: 11 });
    state.draftState = { ready: true, row: activeDraft() };
    await caller().agent.saveAssessmentDraft({
      enrollmentId: 44,
      lessonId: 11,
      draftId: uuid,
      expectedRevision: 0,
      answers: [{ questionId: 8, responseText: "  draft answer  " }],
    });
    expect(history()).toEqual(before);
    expect(mock.writes).toEqual([]);
    expect(state.finalize).not.toHaveBeenCalled();
    expect(state.raw).not.toHaveBeenCalled();
    expect(state.emails).not.toHaveBeenCalled();
    expect(state.alerts).not.toHaveBeenCalled();
    expect(state.notify).not.toHaveBeenCalled();
  });

  it("allows same-active viewLesson as harmless activity metadata", async () => {
    state.draftState = { ready: true, row: activeDraft() };
    await expect(
      caller().agent.viewLesson({ enrollmentId: 44, lessonId: 11 })
    ).resolves.toEqual({ success: true });
    expect(mock.tables.academy_lesson_progress[0]).toMatchObject({
      lastViewedAt: now,
      lastActivityAt: now,
      completedAt: null,
    });
    expect(state.finalize).not.toHaveBeenCalled();
    expect(mock.tables.academy_assessment_attempts).toEqual([]);
  });

  it("denies active-lesson material heartbeat, acknowledgement and completion but permits knowledge-check heartbeat", async () => {
    state.draftState = { ready: true, row: activeDraft() };
    await expect(
      caller().agent.recordActivity({
        enrollmentId: 44,
        lessonId: 11,
        area: "lesson",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller().agent.acknowledgeLesson({ enrollmentId: 44, lessonId: 11 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller().agent.completeLesson({ enrollmentId: 44, lessonId: 11 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mock.writes).toEqual([]);
    await expect(
      caller().agent.recordActivity({
        enrollmentId: 44,
        lessonId: 11,
        area: "knowledge_check",
      })
    ).resolves.toEqual({ creditedSeconds: 0 });
  });

  it.each([
    ["STALE_REVISION", "CONFLICT"],
    ["SETUP_UNAVAILABLE", "PRECONDITION_FAILED"],
  ] as const)(
    "translates actual store %s errors into %s",
    async (storeCode, code) => {
      state.draftState = { ready: true, row: activeDraft() };
      state.save.mockRejectedValueOnce(
        new AcademyDraftStoreError(storeCode, "synthetic store failure")
      );
      await expect(
        caller().agent.saveAssessmentDraft({
          enrollmentId: 44,
          lessonId: 11,
          draftId: uuid,
          expectedRevision: 0,
          answers: [],
        })
      ).rejects.toMatchObject({ code, message: "synthetic store failure" });
    }
  );

  it.each([11, 12])(
    "denies the resource helper for lesson %s, including an earlier completed lesson",
    async lessonId => {
      addEarlierLesson();
      state.draftState = { ready: true, row: activeDraft() };
      await expect(
        requireAcademyLearnerResourceAccess(10, 44, lessonId)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(state.storage).not.toHaveBeenCalled();
    }
  );

  it("keeps another owned course accessible without leaking or applying the first course's active draft", async () => {
    mock.tables.academy_courses.push({
      ...mock.tables.academy_courses[0],
      id: 34,
      title: "Other course",
    });
    mock.tables.academy_modules.push({
      ...mock.tables.academy_modules[0],
      id: 23,
      courseId: 34,
    });
    mock.tables.academy_lessons.push({
      ...mock.tables.academy_lessons[0],
      id: 13,
      moduleId: 23,
      attachmentKey: "private/other.pdf",
    });
    mock.tables.academy_enrollments.push({
      ...mock.tables.academy_enrollments[0],
      id: 45,
      courseId: 34,
    });
    state.getState.mockImplementation(async enrollmentId => ({
      ready: true,
      row: enrollmentId === 44 ? activeDraft() : null,
    }));
    await expect(
      requireAcademyLearnerResourceAccess(10, 45, 13)
    ).resolves.toMatchObject({
      enrollment: { id: 45 },
      course: { id: 34 },
      target: { id: 13 },
    });
    const course = await caller().agent.course({ enrollmentId: 45 });
    expect(course.assessmentDraft).toBeNull();
    expect(course.modules[0].lessons[0].contentHtml).toBe(
      "<p>SECRET CONTENT</p>"
    );
    expect(JSON.stringify(course)).not.toContain(uuid);
    expectMarkingPrivacy(course);
  });

  function responseFixture() {
    return {
      headersSent: false,
      statusCode: 0,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      end: vi.fn(),
      send: vi.fn(),
      set: vi.fn(),
    };
  }
  async function download(kind: "template" | "attachment" | "inline") {
    const routes: Record<string, any> = {};
    registerAcademyDocumentDownloadRoutes({
      get(path: string, handler: any) {
        routes[path] = handler;
      },
    } as any);
    const res = responseFixture();
    const lesson = mock.tables.academy_lessons[0];
    if (kind === "inline") {
      lesson.attachmentKey = `academy/33/${uuid}-resource.pdf`;
      mock.tables.staff_academy_uploads[0].objectKey = lesson.attachmentKey;
    }
    lesson.assessmentMode = "document_upload";
    lesson.attachmentUrl = `https://portal.thejltgroup.co.uk/api/academy/course-attachment/${encodeURIComponent(lesson.attachmentKey)}`;
    if (kind === "template") {
      const url = createAcademyDocumentDownloadUrl(
        {
          scope: "agent",
          userId: 10,
          enrollmentId: 44,
          lessonId: 11,
          kind: "template",
        },
        "https://synthetic.test"
      );
      await routes["/api/academy/assessment-document/:token"](
        { params: { token: url.slice(url.lastIndexOf("/") + 1) } },
        res
      );
    } else {
      await routes["/api/academy/course-attachment/:objectKey"](
        {
          params: { objectKey: lesson.attachmentKey },
          query: kind === "inline" ? { view: "inline", lessonId: "11" } : {},
        },
        res
      );
    }
    return res;
  }
  function expectNoBody(res: ReturnType<typeof responseFixture>) {
    expect(res.statusCode).toBe(404);
    expect(res.end).toHaveBeenCalledOnce();
    expect(res.send).not.toHaveBeenCalled();
  }

  it.each(["template", "attachment", "inline"] as const)(
    "denies %s download before storage when a draft is already active",
    async kind => {
      state.draftState = { ready: true, row: activeDraft() };
      expectNoBody(await download(kind));
      expect(state.storage).not.toHaveBeenCalled();
    }
  );

  it.each(["template", "attachment", "inline"] as const)(
    "rechecks %s authorization after storage and never releases bytes when a draft starts during the read",
    async kind => {
      state.storage.mockImplementationOnce(async () => {
        state.draftState = { ready: true, row: activeDraft() };
        return Buffer.from("%PDF-1.7 SYNTHETIC PRIVATE BYTES");
      });
      const res = await download(kind);
      expectNoBody(res);
      expect(state.storage).toHaveBeenCalledOnce();
      expect(state.getState).toHaveBeenCalledTimes(2);
    }
  );

  it("delivers a private template before Start with no-store headers and fresh checks on both sides of storage", async () => {
    const res = await download("template");
    expect(res.statusCode).toBe(200);
    expect(res.send).toHaveBeenCalledWith(
      Buffer.from("%PDF-1.7 SYNTHETIC PRIVATE BYTES")
    );
    expect(res.set).toHaveBeenCalledWith(
      expect.objectContaining({
        "Cache-Control": "private, no-store, max-age=0",
        "X-Content-Type-Options": "nosniff",
      })
    );
    expect(state.getState).toHaveBeenCalledTimes(2);
    expect(state.storage).toHaveBeenCalledWith("private/template.pdf");
  });
});

describe("persisted draft submission recovery", () => {
  it.each([true, false])(
    "returns the saved automatic outcome for an MCQ-only mixed resit (%s)",
    async passed => {
      state.draftState = {
        ready: true,
        row: activeDraft({
          status: "submitted",
          submittedAttemptId: 777,
          revision: 1,
        }),
      };
      mock.tables.academy_assessment_attempts = [
        {
          id: 777,
          enrollmentId: 44,
          lessonId: 11,
          status: "auto_graded",
          score: passed ? 100 : 0,
          passed,
          takenAt: now,
        },
      ];
      mock.tables.academy_assessment_responses = [
        {
          attemptId: 777,
          questionId: 9,
          selectedIndex: passed ? 0 : 1,
          responseText: null,
          score: passed ? 100 : 0,
        },
      ];
      const result = await caller().agent.submitAssessment({
        enrollmentId: 44,
        lessonId: 11,
        draftId: uuid,
        expectedRevision: 1,
        answers: [{ questionId: 9, selectedIndex: passed ? 0 : 1 }],
      });
      expect(result).toMatchObject({
        attemptId: 777,
        status: "auto_graded",
        score: passed ? 100 : 0,
        passed,
        passMark: 100,
        correct: passed ? 1 : 0,
        total: 1,
      });
      expect(state.finalize).not.toHaveBeenCalled();
      expect(state.raw).not.toHaveBeenCalled();
      expect(state.emails).not.toHaveBeenCalled();
      expect(state.alerts).not.toHaveBeenCalled();
    }
  );
  it("uses persisted outcome when finalization discovers a concurrent duplicate", async () => {
    mock.tables.academy_questions.push({
      ...mock.tables.academy_questions[0],
      id: 9,
      questionType: "multiple_choice",
      answerOptions: ["correct", "incorrect"],
      correctAnswerIndex: 0,
    });
    mock.tables.academy_assessment_attempts = [
      {
        id: 70,
        enrollmentId: 44,
        lessonId: 11,
        status: "feedback_acknowledged",
        score: 90,
        passed: true,
        takenAt: now,
      },
    ];
    mock.tables.academy_assessment_responses = [
      {
        attemptId: 70,
        questionId: 8,
        responseText: "Previously passed written response",
        score: 90,
      },
    ];
    state.draftState = {
      ready: true,
      row: activeDraft({
        revision: 1,
        answers: [{ questionId: 9, selectedIndex: 0 }],
      }),
    };
    state.finalize.mockImplementationOnce(async () => {
      mock.tables.academy_assessment_attempts.push({
        id: 901,
        enrollmentId: 44,
        lessonId: 11,
        status: "auto_graded",
        score: 100,
        passed: true,
        takenAt: now,
      });
      mock.tables.academy_assessment_responses.push({
        attemptId: 901,
        questionId: 9,
        selectedIndex: 0,
        score: 100,
      });
      return {
        attemptId: 901,
        draft: dto({ revision: 1 }),
        alreadySubmitted: true,
      };
    });
    await expect(
      caller().agent.submitAssessment({
        enrollmentId: 44,
        lessonId: 11,
        draftId: uuid,
        expectedRevision: 1,
        answers: [{ questionId: 9, selectedIndex: 0 }],
      })
    ).resolves.toMatchObject({
      attemptId: 901,
      status: "auto_graded",
      score: 100,
      passed: true,
    });
    expect(state.finalize).toHaveBeenCalledOnce();
    expect(state.raw).not.toHaveBeenCalled();
    expect(state.emails).not.toHaveBeenCalled();
    expect(state.alerts).not.toHaveBeenCalled();
  });
  it.each(["completed", "waived"])(
    "preserves written questions in a %s First Class recap without attempt rows",
    async status => {
      mock.tables.academy_courses[0].isFirstClassTraining = true;
      mock.tables.academy_enrollments[0].status = status;
      const result = await caller().agent.course({ enrollmentId: 44 });
      expect(result.modules[0].lessons[0].questions).toHaveLength(1);
      expectMarkingPrivacy(result);
      expect(result.assessmentDraft).toBeNull();
      expect(mock.writes).toEqual([]);
    }
  );
});

import { releaseAcademyAssessmentDraft } from "./academy-assessment-drafts";

describe("staff assessment draft recovery", () => {
  const administrator = {
    ...learner,
    id: 99,
    role: "admin",
    email: "admin@example.test",
  };
  beforeEach(() => {
    vi.mocked(releaseAcademyAssessmentDraft).mockReset();
    state.requireCourse.mockResolvedValue(undefined);
  });
  it("does not let learners inspect or release staff recovery records", async () => {
    await expect(
      caller().admin.assessmentDraftForSupport({ enrollmentId: 44 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller().admin.releaseAssessmentDraft({
        enrollmentId: 44,
        draftId: uuid,
        reason: "Review needed",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(releaseAcademyAssessmentDraft).not.toHaveBeenCalled();
  });
  it("returns support metadata without exposing answer text", async () => {
    state.draftState = {
      ready: true,
      row: activeDraft({
        answers: [{ questionId: 8, responseText: "private saved response" }],
      }),
    };
    const result = await caller(administrator).admin.assessmentDraftForSupport({
      enrollmentId: 44,
    });
    expect(result.draft).toMatchObject({
      draftId: uuid,
      lessonId: 11,
      status: "active",
      revision: 0,
    });
    expect(JSON.stringify(result)).not.toContain("private saved response");
    expect(result.draft).not.toHaveProperty("answers");
    expect(state.requireCourse).toHaveBeenCalledWith(administrator, 33);
  });
  it("requires a reason and the currently active draft identifier", async () => {
    state.draftState = {
      ready: true,
      row: activeDraft({ draftId: "00000000-0000-4000-8000-000000000002" }),
    };
    await expect(
      caller(administrator).admin.releaseAssessmentDraft({
        enrollmentId: 44,
        draftId: uuid,
        reason: "Staff review completed",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      caller(administrator).admin.releaseAssessmentDraft({
        enrollmentId: 44,
        draftId: uuid,
        reason: " ",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(releaseAcademyAssessmentDraft).not.toHaveBeenCalled();
  });
  it("archives the exact locked answers with the release callback connection", async () => {
    const c = connection();
    const exact = activeDraft({
      revision: 4,
      answers: [{ questionId: 8, responseText: "latest locked work" }],
    });
    state.draftState = {
      ready: true,
      row: activeDraft({
        revision: 3,
        answers: [{ questionId: 8, responseText: "older read" }],
      }),
    };
    vi.mocked(releaseAcademyAssessmentDraft).mockImplementationOnce(
      async (_enrollment, _draftId, _now, archive) => {
        await archive!(c as any, exact);
        return dto({ revision: 4 });
      }
    );
    await expect(
      caller(administrator).admin.releaseAssessmentDraft({
        enrollmentId: 44,
        draftId: uuid,
        reason: "Supported revision",
      })
    ).resolves.toEqual({ success: true });
    expect(c.execute).toHaveBeenCalledOnce();
    const [sql, values] = c.execute.mock.calls[0];
    expect(sql).toContain("INSERT INTO academy_audit_log");
    expect(values[0]).toBe(10);
    expect(values[1]).toBe(33);
    expect(values[2]).toBe(44);
    expect(values[3]).toBe(99);
    const snapshot = JSON.parse(String(values[6]));
    expect(snapshot).toMatchObject({
      revision: 4,
      answers: exact.answers,
      reason: "Supported revision",
    });
    expect(JSON.stringify(snapshot)).not.toContain("older read");
    expect(
      mock.writes.filter(
        write =>
          write.table === "academy_assessment_attempts" ||
          write.table === "academy_assessment_responses"
      )
    ).toEqual([]);
    expect(state.emails).not.toHaveBeenCalled();
  });
  it("reports a failed release without fabricating success or changing grades", async () => {
    state.draftState = { ready: true, row: activeDraft() };
    vi.mocked(releaseAcademyAssessmentDraft).mockRejectedValueOnce(
      new AcademyDraftStoreError("CONFLICT", "Draft changed")
    );
    await expect(
      caller(administrator).admin.releaseAssessmentDraft({
        enrollmentId: 44,
        draftId: uuid,
        reason: "Supported revision",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      mock.writes.filter(
        write =>
          write.table === "academy_assessment_attempts" ||
          write.table === "academy_assessment_responses"
      )
    ).toEqual([]);
  });
});
