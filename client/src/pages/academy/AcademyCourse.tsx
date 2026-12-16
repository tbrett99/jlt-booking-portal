import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight, BookOpenCheck, CheckCircle2, Circle, ClipboardCheck, Download, ExternalLink, FileText, LockKeyhole, PlayCircle, ShieldCheck, Trophy } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/_core/hooks/useAuth";
import { useViewMode } from "@/contexts/ViewModeContext";
import { formatAcademyQuestionPrompt, splitAcademyQuestionInlineFormatting } from "@shared/academy-question-format";
import { normaliseAcademyLessonContent } from "@shared/academy-lesson-content";
import { loomEmbedUrl } from "@shared/loom-embed";
import { youtubeEmbedUrl } from "@shared/youtube-embed";
import { isActionableAcademyFeedback } from "@shared/academy-feedback-state";
import { AcademyCompletedAssessment } from "@/components/AcademyCompletedAssessment";
import { AcademyLessonResource } from "@/components/AcademyLessonResource";
import { useAcademyAssessmentDraft, type AcademyAssessmentDraft } from "@/hooks/useAcademyAssessmentDraft";
function countWords(value: string) {
  return value.trim() ? value.trim().split(/\s+/).length : 0;
}

function AcademyStructuredQuestion({ text, className = "" }: { text: string; className?: string }) {
  return <div className={`academy-structured-question space-y-3 ${className}`}>{formatAcademyQuestionPrompt(text).map((block, index) => {
    const renderText = (value: string) => splitAcademyQuestionInlineFormatting(value).map((part, partIndex) => {
      const content = part.text.split("\n").map((line, lineIndex) => <span key={lineIndex}>{line}{lineIndex < part.text.split("\n").length - 1 && <br />}</span>);
      return part.bold ? <strong key={partIndex}>{content}</strong> : part.italic ? <em key={partIndex}>{content}</em> : <span key={partIndex}>{content}</span>;
    });
    if (block.type === "heading") return <p key={index} className="font-semibold leading-6">{renderText(block.text)}</p>;
    if (block.type === "bullet_list") return <ul key={index} className="list-disc space-y-1 pl-5 leading-6">{block.items.map((item, itemIndex) => <li key={itemIndex}>{renderText(item)}</li>)}</ul>;
    if (block.type === "numbered_list") return <ol key={index} className="list-decimal space-y-1 pl-5 leading-6">{block.items.map((item, itemIndex) => <li key={itemIndex}>{renderText(item)}</li>)}</ol>;
    return <p key={index} className="whitespace-pre-line leading-6">{renderText(block.text)}</p>;
  })}</div>;
}

export default function AcademyCourse({ enrollmentId, previewCourseId }: { enrollmentId?: string; previewCourseId?: string }) {
  const numericEnrollmentId = Number(enrollmentId);
  const numericPreviewCourseId = Number(previewCourseId);
  const { isAgentView } = useViewMode();
  const isPreview = isAgentView && Number.isInteger(numericPreviewCourseId) && numericPreviewCourseId > 0;
  const { user } = useAuth();
  const owner = `${user?.id ?? "anonymous"}:${numericEnrollmentId}:${isPreview}`;
  const currentOwner = useRef(owner);
  currentOwner.current = owner;
  const utils = trpc.useUtils();
  const agentCourse = trpc.academy.agent.course.useQuery({ enrollmentId: numericEnrollmentId }, {
    enabled: !isPreview && Number.isInteger(numericEnrollmentId) && numericEnrollmentId > 0,
    refetchOnWindowFocus: "always",
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
  const previewCourse = trpc.academy.agent.previewCourse.useQuery({ courseId: numericPreviewCourseId }, { enabled: isPreview });
  const isLoading = isPreview ? previewCourse.isLoading : agentCourse.isLoading;
  type AccessError = { message: string; data?: { code?: string } | null };
  const [accessDenied, setAccessDenied] = useState<AccessError | null>(null);
  // The ref stops timer/visibility callbacks immediately, before React commits
  // the hidden-content render. Ordinary cached-query success cannot clear it.
  const accessDenial = useRef<{ error: AccessError; dataUpdatedAt: number } | null>(null);
  const accessCheckSequence = useRef(0);
  const accessCheckPending = useRef(false);
  const currentAccessTarget = useRef("");
  currentAccessTarget.current = `${isPreview ? "preview" : "learner"}:${numericEnrollmentId}`;
  const revalidateAccess = async () => {
    const denial = accessDenial.current;
    if (isPreview || !denial || accessCheckPending.current) return;
    const sequence = ++accessCheckSequence.current;
    const target = currentAccessTarget.current;
    accessCheckPending.current = true;
    try {
      const fresh = await agentCourse.refetch({ cancelRefetch: true });
      if (sequence === accessCheckSequence.current && accessDenial.current === denial
        && currentAccessTarget.current === target
        && fresh.isSuccess && !fresh.error && fresh.data && fresh.dataUpdatedAt > denial.dataUpdatedAt) {
        accessDenial.current = null;
        setAccessDenied(null);
      }
    } catch {
      // Remain denied on failed revalidation. No automatic retry loop.
    } finally {
      accessCheckPending.current = false;
    }
  };
  const handleMutationAccessError = (mutationError: AccessError) => {
    if (isPreview || !["FORBIDDEN", "UNAUTHORIZED"].includes(mutationError.data?.code ?? "")) return false;
    if (accessDenial.current) return true;
    accessDenial.current = { error: mutationError, dataUpdatedAt: agentCourse.dataUpdatedAt };
    setAccessDenied(mutationError);
    void revalidateAccess();
    return true;
  };
  const error = isPreview ? previewCourse.error : accessDenied ?? agentCourse.error;
  // Query clients retain prior data after a failed refresh. Do not render it,
  // derive a selected lesson from it or keep sending lesson activity after access is lost.
  const data = error ? undefined : isPreview ? previewCourse.data : agentCourse.data;
  type CourseWithAssessmentDraft = typeof data & { assessmentDraft?: AcademyAssessmentDraft | null; assessmentDraftsReady?: boolean };
  const courseWithDraft = data as CourseWithAssessmentDraft;
  const draftOwnerMatches = !data?.enrollment || !("agentId" in data.enrollment) || data.enrollment.agentId === user?.id;
  const isFirstClassRecap = !!data?.course.isFirstClassTraining && ["completed", "waived"].includes(data?.enrollment?.status ?? "");
  const writesAllowed = useRef(false);
  writesAllowed.current = !isPreview && !!data && draftOwnerMatches && !isFirstClassRecap && !accessDenial.current;
  const [failedKnowledgeCheck, setFailedKnowledgeCheck] = useState<{ lessonId: number; score: number; correct: number; total: number } | null>(null);
  const viewLesson = trpc.academy.agent.viewLesson.useMutation({ onError: handleMutationAccessError });
  const recordActivity = trpc.academy.agent.recordActivity.useMutation({ onError: handleMutationAccessError });
  const acknowledgeLesson = trpc.academy.agent.acknowledgeLesson.useMutation({ onSuccess: () => {
    toast.success("Acknowledgement recorded");
    utils.academy.agent.course.invalidate({ enrollmentId: numericEnrollmentId });
    utils.academy.agent.home.invalidate();
  }, onError: (error) => { handleMutationAccessError(error); toast.error(error.message); } });
  const completeLesson = trpc.academy.agent.completeLesson.useMutation({ onSuccess: () => { toast.success("Lesson completed"); utils.academy.agent.course.invalidate({ enrollmentId: numericEnrollmentId }); utils.academy.agent.home.invalidate(); }, onError: handleMutationAccessError });
  const submitAssessment = trpc.academy.agent.submitAssessment.useMutation({ onSuccess: (result, variables) => {
    if (currentOwner.current !== owner) return;
    if (result.status === "awaiting_marking") toast.success("Written response submitted. A JLT team member will mark it and send feedback.");
    else if (result.passed) toast.success(`Passed with ${result.score}%`);
    else {
      setFailedKnowledgeCheck({ lessonId: variables.lessonId, score: result.score ?? 0, correct: result.correct, total: result.total });
      toast.info("Review the result, then choose when you are ready to retry.");
    }
    utils.academy.agent.course.invalidate({ enrollmentId: numericEnrollmentId });
    utils.academy.agent.home.invalidate();
  }, onError: (error) => {
    if (currentOwner.current !== owner) return;
    if (handleMutationAccessError(error)) { toast.error(error.message); return; }
    if (error.message === "Please answer each outstanding question before submitting") {
      // A staff edit or a prior attempt can change targeted-resit state while
      // an agent has the form open. Refresh the source of truth, preserving
      // any typed answers so only a genuinely newly-outstanding question needs attention.
      utils.academy.agent.course.invalidate({ enrollmentId: numericEnrollmentId });
      toast.error("Your question list has been refreshed. Please check the outstanding questions and submit again.");
      return;
    }
    toast.error(error.message);
  } });
  const getDocumentAssessmentTemplate = trpc.academy.agent.getDocumentAssessmentTemplate.useMutation({
    onSuccess: result => { window.location.assign(result.url); },
    onError: error => { handleMutationAccessError(error); toast.error(error.message); },
  });
  const submitDocumentAssessment = trpc.academy.agent.submitDocumentAssessment.useMutation({
    onSuccess: () => {
      toast.success("Document assessment submitted. A JLT team member will mark it and send feedback.");
      setDocumentFile(null);
      utils.academy.agent.course.invalidate({ enrollmentId: numericEnrollmentId });
      utils.academy.agent.home.invalidate();
    },
    onError: error => { handleMutationAccessError(error); toast.error(error.message); },
  });
  const acknowledgeAssessmentFeedback = trpc.academy.agent.acknowledgeAssessmentFeedback.useMutation({ onSuccess: (result) => {
    toast.success(result.passed ? "Feedback acknowledged — this lesson is now complete." : "Feedback acknowledged. Please update your response and submit again when you are ready.");
    utils.academy.agent.course.invalidate({ enrollmentId: numericEnrollmentId });
    utils.academy.agent.home.invalidate();
  }, onError: (error) => { handleMutationAccessError(error); toast.error(error.message); } });
  const [selectedLessonId, setSelectedLessonId] = useState<number | null>(null);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [writtenAnswers, setWrittenAnswers] = useState<Record<number, string>>({});
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [expandedModuleId, setExpandedModuleId] = useState<number | null>(null);
  const [isWorkingOnKnowledgeCheck, setIsWorkingOnKnowledgeCheck] = useState(false);
  const [isSubmittingDraft, setIsSubmittingDraft] = useState(false);
  const [isSavingExit, setIsSavingExit] = useState(false);
  const finalizing = useRef(false);
  const [draftStartError, setDraftStartError] = useState<string | null>(null);
  const scrollToTopAfterNextLesson = useRef(false);

  const submittedLessonIds = useMemo(() => data?.modules.flatMap(module => module.lessons
    .filter(lesson => lesson.attempts.length > 0).map(lesson => lesson.id)) ?? [], [data]);
  const submissionVersionsByLesson = useMemo(() => Object.fromEntries(data?.modules.flatMap(module => module.lessons
    .map(lesson => [lesson.id, lesson.attempts.map(attempt => attempt.id).sort((a, b) => a - b).join(",")])) ?? []), [data]);
  const questionIdsByLesson = useMemo(() => Object.fromEntries(data?.modules.flatMap(module => module.lessons
    .map(lesson => [lesson.id, lesson.questions.map(question => question.id)])) ?? []), [data]);
  const assessmentDraft = useAcademyAssessmentDraft(numericEnrollmentId, draftOwnerMatches ? courseWithDraft?.assessmentDraft : undefined, !isPreview && !!data && draftOwnerMatches && !isFirstClassRecap, !isPreview && !isFirstClassRecap, handleMutationAccessError, {
    dataUpdatedAt: agentCourse.dataUpdatedAt, isSuccess: agentCourse.isSuccess && !error,
    isFetching: agentCourse.isFetching, submissionInFlight: finalizing.current || isSubmittingDraft,
    submittedLessonIds, submissionVersionsByLesson, questionIdsByLesson,
  });
  const activeDraft = assessmentDraft.draft;
  const startAssessment = trpc.academy.agent.startAssessment.useMutation();

  type CourseLesson = NonNullable<typeof data>["modules"][number]["lessons"][number];
  const lessons = useMemo(() => data?.modules.flatMap<CourseLesson>((module) => module.lessons) ?? [], [data]);
  const draftLessonId = activeDraft?.lessonId ?? (assessmentDraft.submittedLessonId ? undefined : courseWithDraft?.assessmentDraft?.lessonId);
  const selectedLesson = lessons.find((lesson) => lesson.id === (draftLessonId ?? selectedLessonId) && (!lesson.locked || lesson.id === draftLessonId)) ?? lessons.find((lesson) => !lesson.locked) ?? null;
  const activeWrittenAssessment = !!activeDraft && selectedLesson?.id === activeDraft.lessonId;
  const feedbackBlockingLessonIndex = isFirstClassRecap ? -1 : lessons.findIndex((lesson) => lesson.attempts.some((attempt) => isActionableAcademyFeedback(attempt, { requiresAssessment: lesson.requiresAssessment, completedAt: lesson.progress?.completedAt })));
  const pendingFeedback = isFirstClassRecap ? null : selectedLesson?.attempts.find((attempt) => isActionableAcademyFeedback(attempt, { requiresAssessment: selectedLesson.requiresAssessment, completedAt: selectedLesson.progress?.completedAt })) ?? null;
  const awaitingMarking = selectedLesson?.attempts.find((attempt) => attempt.status === "awaiting_marking") ?? (assessmentDraft.submittedLessonId === selectedLesson?.id ? { status: "awaiting_marking" } : null);
  const outstandingQuestions = selectedLesson?.questions.filter((question) => !question.resit.passed) ?? [];
  const passedQuestionCount = selectedLesson ? selectedLesson.questions.length - outstandingQuestions.length : 0;
  const supportRequired = outstandingQuestions.some((question) => question.resit.supportRequired);
  const failedCurrentKnowledgeCheck = failedKnowledgeCheck?.lessonId === selectedLesson?.id ? failedKnowledgeCheck : null;
  const isWrittenAssessment = selectedLesson?.assessmentMode !== "document_upload" && !!selectedLesson && ((selectedLesson as typeof selectedLesson & { hasWrittenAssessment?: boolean }).hasWrittenAssessment === true || selectedLesson.questions.some((question) => question.questionType === "free_text"));

  // The hook's live answers are the sole written-draft source of truth.
  const currentAnswers = activeWrittenAssessment ? Object.fromEntries(assessmentDraft.answers.filter(answer => answer.selectedIndex != null).map(answer => [answer.questionId, answer.selectedIndex!])) : answers;
  const currentWrittenAnswers = activeWrittenAssessment ? Object.fromEntries(assessmentDraft.answers.filter(answer => answer.responseText != null).map(answer => [answer.questionId, answer.responseText!])) : writtenAnswers;
  const assessmentFrozen = isSubmittingDraft || isSavingExit || assessmentDraft.frozen;
  const updateDraftAnswer = (questionId: number, patch: { selectedIndex?: number; responseText?: string }) => {
    if (assessmentFrozen || !writesAllowed.current) return;
    assessmentDraft.setAnswers(current => [...current.filter(answer => answer.questionId !== questionId), { ...current.find(answer => answer.questionId === questionId), questionId, ...patch }]);
  };

  useEffect(() => {
    if (!data || selectedLessonId || draftLessonId) return;
    // With one ordered path, the first unfinished required lesson is always
    // the learner's valid resume point, including after they leave mid-lesson.
    const next = lessons.find((lesson) => !lesson.locked && lesson.isRequired && !lesson.progress?.completedAt)
      ?? lessons.find((lesson) => !lesson.locked)
      ?? null;
    if (next) setSelectedLessonId(next.id);
  }, [data, draftLessonId, lessons, selectedLessonId]);

  useEffect(() => {
    if (draftLessonId && selectedLessonId !== draftLessonId) setSelectedLessonId(draftLessonId);
  }, [draftLessonId, selectedLessonId]);

  useEffect(() => {
    if (!selectedLesson) return;
    setFailedKnowledgeCheck(null);
    setAnswers({});
    setWrittenAnswers({});
    setDocumentFile(null);
    setIsWorkingOnKnowledgeCheck(false);
    const containingModule = data?.modules.find((module) => module.lessons.some((lesson) => lesson.id === selectedLesson.id));
    if (containingModule) setExpandedModuleId((current) => current === containingModule.id ? current : containingModule.id);
    if (!writesAllowed.current) return;
    viewLesson.mutate({ enrollmentId: numericEnrollmentId, lessonId: selectedLesson.id });
  // Only record an intentional lesson switch, not every progress refresh.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLesson?.id, isPreview]);

  useEffect(() => {
    if (!selectedLesson || !scrollToTopAfterNextLesson.current) return;
    scrollToTopAfterNextLesson.current = false;
    window.scrollTo({
      top: 0,
      left: 0,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  }, [selectedLesson?.id]);

  useEffect(() => {
    if (!writesAllowed.current || !selectedLesson || selectedLesson.progress?.completedAt) return;
    const recordVisibleActivity = (includeHidden = false) => {
      if (!writesAllowed.current || accessDenial.current) return;
      if (!includeHidden && document.hidden) return;
      recordActivity.mutate({
        enrollmentId: numericEnrollmentId,
        lessonId: selectedLesson.id,
        area: activeWrittenAssessment || isWorkingOnKnowledgeCheck ? "knowledge_check" : "lesson",
      });
    };
    const interval = window.setInterval(() => recordVisibleActivity(), 30_000);
    const onVisibilityChange = () => {
      if (document.hidden) recordVisibleActivity(true);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [isPreview, isFirstClassRecap, activeWrittenAssessment, isWorkingOnKnowledgeCheck, numericEnrollmentId, recordActivity, selectedLesson?.id, selectedLesson?.progress?.completedAt]);

  const chooseLesson = (lessonId: number, options?: { scrollToTop?: boolean }) => {
    if (activeDraft && lessonId !== activeDraft.lessonId) {
      toast.info("Finish or submit your assessment before opening another lesson.");
      setSelectedLessonId(activeDraft.lessonId);
      return;
    }
    const targetIndex = lessons.findIndex((lesson) => lesson.id === lessonId);
    const target = lessons[targetIndex];
    if (target?.locked) {
      if (target.lockedReason) {
        toast.error(target.lockedReason);
        return;
      }
      const blockingLesson = lessons.find((lesson) => !lesson.progress?.completedAt && !lesson.locked && lesson.isRequired);
      toast.error(`Complete ${blockingLesson?.title ?? "the current lesson"} to unlock this lesson.`);
      return;
    }
    if (feedbackBlockingLessonIndex >= 0 && targetIndex > feedbackBlockingLessonIndex) {
      const blockingLesson = lessons[feedbackBlockingLessonIndex];
      toast.error(`Read and acknowledge the feedback for ${blockingLesson?.title ?? "your assessment"} before continuing.`);
      setSelectedLessonId(blockingLesson?.id ?? lessonId);
      return;
    }
    const containingModule = data?.modules.find((module) => module.lessons.some((lesson) => lesson.id === lessonId));
    if (containingModule) setExpandedModuleId(containingModule.id);
    if (options?.scrollToTop) scrollToTopAfterNextLesson.current = true;
    setSelectedLessonId(lessonId);
  };

  const startWrittenAssessment = async () => {
    if (!selectedLesson || !writesAllowed.current || activeDraft || assessmentDraft.submittedLessonId !== null || startAssessment.isPending) return;
    setDraftStartError(null);
    try {
      const created = await startAssessment.mutateAsync({ enrollmentId: numericEnrollmentId, lessonId: selectedLesson.id });
      const nextDraft = created as AcademyAssessmentDraft;
      if (currentOwner.current !== owner || !assessmentDraft.adopt(nextDraft)) return;
      await utils.academy.agent.course.invalidate({ enrollmentId: numericEnrollmentId });
      if (currentOwner.current === owner) setSelectedLessonId(nextDraft.lessonId);
    } catch (caught) {
      if (currentOwner.current !== owner) return;
      const message = caught instanceof Error ? caught.message : "This assessment could not be started";
      setDraftStartError(message);
      toast.error(message);
    }
  };

  const saveAndExit = async () => {
    if (finalizing.current || !writesAllowed.current) return;
    finalizing.current = true; assessmentDraft.setFrozen(true); setIsSavingExit(true);
    try {
      const saved = await assessmentDraft.flush();
      if (currentOwner.current !== owner || !writesAllowed.current) return;
      if (saved) window.location.assign("/academy");
      else toast.error("Your draft was not saved. Stay here and retry before leaving.");
    } finally {
      if (currentOwner.current === owner) { finalizing.current = false; assessmentDraft.setFrozen(false); setIsSavingExit(false); }
    }
  };
  const submitWrittenDraft = async () => {
    if (finalizing.current || !selectedLesson || !writesAllowed.current) return;
    finalizing.current = true; assessmentDraft.setFrozen(true); setIsSubmittingDraft(true);
    try {
      const saved = await assessmentDraft.flush();
      if (!saved || currentOwner.current !== owner || !writesAllowed.current || accessDenial.current) return;
      await submitAssessment.mutateAsync({ enrollmentId: numericEnrollmentId, lessonId: saved.lessonId,
        draftId: saved.draftId, expectedRevision: saved.revision, answers: saved.answers });
      if (currentOwner.current === owner) assessmentDraft.complete();
    } catch { /* The mutation and hook display their errors; retain the local draft until acknowledgement. */ }
    finally {
      if (currentOwner.current === owner) { finalizing.current = false; assessmentDraft.setFrozen(false); setIsSubmittingDraft(false); }
    }
  };
  const reloadDraftFromServer = async () => {
    if (!writesAllowed.current || assessmentFrozen) return;
    try {
      const fresh = await agentCourse.refetch({ cancelRefetch: true });
      if (currentOwner.current === owner && fresh.isSuccess && !fresh.error && fresh.data?.assessmentDraft) assessmentDraft.reloadServer(fresh.data.assessmentDraft);
    } catch { if (currentOwner.current === owner) toast.error("The server draft could not be reloaded. Your local answers are still here."); }
  };
  useEffect(() => { finalizing.current = false; setIsSubmittingDraft(false); setIsSavingExit(false); setSelectedLessonId(null); setAnswers({}); setWrittenAnswers({}); }, [owner]);

  const chooseDocumentFile = (file?: File) => {
    if (!file || !writesAllowed.current || submitDocumentAssessment.isPending) return;
    if (file.size > 10 * 1024 * 1024) {
      toast.error("Assessment documents must be under 10 MB");
      return;
    }
    const permitted = [
      "application/pdf",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ];
    if (!permitted.includes(file.type)) {
      toast.error("Choose a PDF, Word document or Excel workbook");
      return;
    }
    setDocumentFile(file);
    setIsWorkingOnKnowledgeCheck(true);
  };

  const submitSelectedDocument = async () => {
    if (!selectedLesson || !documentFile || !writesAllowed.current || submitDocumentAssessment.isPending) return;
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
      reader.onerror = reject;
      reader.readAsDataURL(documentFile);
    });
    if (!writesAllowed.current || accessDenial.current) return;
    submitDocumentAssessment.mutate({
      enrollmentId: numericEnrollmentId,
      lessonId: selectedLesson.id,
      fileName: documentFile.name,
      fileBase64: base64,
      mimeType: documentFile.type as "application/pdf" | "application/vnd.openxmlformats-officedocument.wordprocessingml.document" | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
  };

  if (!draftOwnerMatches) return <div className="rounded-2xl border p-6"><h1 className="font-semibold">Course access unavailable</h1><p className="mt-2 text-sm">Refresh your course access after switching accounts.</p></div>;
  if (isLoading) return <div className="portal-page mx-auto max-w-7xl space-y-4 animate-pulse"><div className="h-10 w-32 rounded bg-muted" /><div className="h-24 rounded-2xl bg-muted" /><div className="h-[480px] rounded-2xl bg-muted" /></div>;
  if (["FORBIDDEN", "UNAUTHORIZED"].includes(error?.data?.code ?? "")) return <div className="min-w-0 portal-panel rounded-2xl border bg-card p-6 text-card-foreground">
    <LockKeyhole className="text-muted-foreground" size={24} aria-hidden="true" />
    <h1 className="mt-3 font-semibold">Course access unavailable</h1>
    <p className="mt-2 text-sm leading-6 text-muted-foreground">{/First Class/i.test(error?.message ?? "")
      ? "First Class training is included with First Class memberships. Contact support to upgrade."
      : "Your access to this course could not be confirmed. Contact support for help with your membership or enrolment."}</p>
    <a href="mailto:support@thejltgroup.co.uk" className="mt-4 inline-flex text-sm font-semibold text-primary hover:underline">Contact JLT Support</a>
    <Link href="/academy" className="ml-4 inline-flex text-sm font-semibold text-muted-foreground hover:underline">Back to Academy</Link>
    {accessDenied && <Button type="button" variant="outline" className="break-words max-w-full whitespace-normal h-auto min-h-9 ml-4 mt-4" disabled={agentCourse.isFetching} onClick={() => { void revalidateAccess(); }}>Retry access check</Button>}
  </div>;
  if (error || !data) return <div className="rounded-2xl border border-destructive/30 bg-destructive/5 p-6"><h1 className="font-semibold">Course could not be loaded</h1><p className="mt-1 text-sm text-muted-foreground">Return to Academy and try again.</p><Link href="/academy" className="mt-4 inline-flex text-sm font-semibold text-primary hover:underline">Back to Academy</Link></div>;
  if (!selectedLesson) return <div className="min-w-0 portal-panel rounded-2xl border bg-card p-8 text-center"><LockKeyhole className="mx-auto text-muted-foreground" /><h1 className="mt-4 text-xl font-bold">This course is being prepared</h1><p className="mt-2 text-sm text-muted-foreground">Your JLT team will add lessons shortly.</p></div>;

  const canComplete = !selectedLesson.progress?.completedAt && (isPreview || !selectedLesson.requiresAcknowledgement || !!selectedLesson.progress?.acknowledgedAt) && !selectedLesson.requiresAssessment;
  const hasAnsweredAll = assessmentDraft.obsoleteAnswers.length === 0 && outstandingQuestions.length > 0 && outstandingQuestions.every((question) => question.questionType === "free_text" ? !!currentWrittenAnswers[question.id]?.trim() : currentAnswers[question.id] !== undefined);
  const embeddedLoomUrl = loomEmbedUrl(selectedLesson.videoUrl);
  const embeddedYouTubeUrl = youtubeEmbedUrl(selectedLesson.videoUrl);
  const embeddedVideoUrl = embeddedLoomUrl ?? embeddedYouTubeUrl;
  const videoProvider = embeddedLoomUrl ? "Loom" : "YouTube";
  const selectedLessonIndex = lessons.findIndex((lesson) => lesson.id === selectedLesson.id);
  const nextUnlockedLesson = selectedLessonIndex >= 0 ? lessons.slice(selectedLessonIndex + 1).find((lesson) => !lesson.locked) ?? null : null;

  return (
    <div className="portal-page portal-v2-page mx-auto max-w-7xl">
      <a href="/academy" onClick={(event) => { if (!activeDraft && !assessmentDraft.hasUnsaved) return; event.preventDefault(); void saveAndExit(); }} className="mb-5 inline-flex items-center gap-1 text-sm font-semibold text-muted-foreground hover:text-foreground"><ArrowLeft size={16} /> Back to Academy</a>
      {isFirstClassRecap && <div className="mb-5 rounded-2xl border bg-muted/30 px-4 py-3 text-sm"><span className="font-semibold">Read-only course recap:</span> review lessons, resources and recorded assessment history. Your {data.enrollment.status === "waived" ? "waiver" : "completion"} and lesson progress stay unchanged; no new learning activity or submissions are recorded.</div>}
      {isPreview && <div className="mb-5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"><span className="font-semibold">Academy preview:</span> this course is shown exactly as an agent sees it. Quiz answers, acknowledgements and completions are intentionally not recorded in preview mode.</div>}
      <header className="portal-page-header rounded-2xl border bg-card p-5 shadow-sm md:p-6"><div className="min-w-0 flex flex-col gap-4 md:flex-row md:items-end md:justify-between"><div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">JLT Academy</p><h1 className="mt-1 text-2xl font-bold tracking-tight md:text-3xl">{data.course.title}</h1>{data.course.summary && <p className="mt-2 max-w-3xl text-sm text-muted-foreground">{data.course.summary}</p>}</div><div className="min-w-44"><div className="min-w-0 mb-1.5 flex justify-between text-xs font-medium"><span>Course progress</span><span>{data.progress.percentage}%</span></div><div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${data.progress.percentage}%` }} /></div><p className="mt-1.5 text-right text-xs text-muted-foreground">{data.progress.completedRequiredLessons} / {data.progress.requiredLessons} required</p></div></div></header>

      <div className="portal-learning-workspace min-w-0 mt-5 grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">

        <main className="portal-v2-main min-w-0 space-y-5" aria-label="Lesson content and assessment">
          <section className="portal-panel rounded-2xl border bg-card p-5 md:p-6" aria-label="Selected lesson">
          <div className="min-w-0 flex flex-wrap items-center justify-between gap-3"><div><div className="min-w-0 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground"><BookOpenCheck size={14} /> Lesson</div><h2 className="mt-2 text-2xl font-bold tracking-tight">{selectedLesson.title}</h2>{selectedLesson.summary && <p className="mt-2 max-w-3xl text-muted-foreground">{selectedLesson.summary}</p>}</div>{selectedLesson.progress?.completedAt ? <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1.5 text-sm font-semibold text-emerald-800"><CheckCircle2 size={15} /> Completed</span> : <span className="rounded-full bg-muted px-3 py-1.5 text-sm font-medium text-muted-foreground">{isFirstClassRecap ? "Review only" : "In progress"}</span>}</div>

          </section>
          {!activeDraft && (selectedLesson.contentHtml || selectedLesson.videoUrl || selectedLesson.attachmentUrl) && <div className="portal-panel rounded-2xl border bg-card p-5 space-y-6 md:p-6">
            {selectedLesson.contentHtml && <div className="portal-table-scroll academy-lesson-content max-w-none text-[15px] leading-7 text-foreground" dangerouslySetInnerHTML={{ __html: normaliseAcademyLessonContent(selectedLesson.contentHtml) }} />}
            {selectedLesson.videoUrl && (embeddedVideoUrl ? (
              <section className="overflow-hidden rounded-2xl border border-border bg-secondary">
                <div className="min-w-0 flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <span className="flex items-center gap-2 font-semibold"><span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground"><PlayCircle size={17} /></span> Watch within the Portal</span>
                  <a href={selectedLesson.videoUrl} target="_blank" rel="noreferrer" className="text-xs font-semibold text-primary hover:underline">Open in {videoProvider} <ExternalLink className="ml-1 inline" size={13} /></a>
                </div>
                <div className="aspect-video bg-black">
                  <iframe key={embeddedVideoUrl} className="h-full w-full" title={`${videoProvider} video: ${selectedLesson.title}`} src={embeddedVideoUrl} referrerPolicy="strict-origin-when-cross-origin" allowFullScreen allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" />
                </div>
                {embeddedYouTubeUrl && <p className="px-4 py-3 text-xs text-muted-foreground">If YouTube blocks playback here, use Open in YouTube above. Video privacy, age restrictions and embedding permissions are controlled by the video owner.</p>}
              </section>
            ) : <a href={selectedLesson.videoUrl} target="_blank" rel="noreferrer" className="flex items-center justify-between gap-4 rounded-xl border border-border bg-secondary p-4 transition hover:bg-secondary"><span className="flex items-center gap-3"><span className="flex size-10 items-center justify-center rounded-lg bg-primary text-primary-foreground"><PlayCircle size={20} /></span><span><span className="block font-semibold">Watch the lesson video</span><span className="mt-0.5 block text-xs text-muted-foreground">Opens the approved video in a new tab</span></span></span><ExternalLink size={18} className="shrink-0" /></a>)}
            <AcademyLessonResource {...selectedLesson} />
          </div>}

          <section className="portal-panel rounded-2xl border bg-card p-5 md:p-6" aria-label="Lesson actions and assessment">
          <div className={`grid min-w-0 items-start gap-5 ${activeWrittenAssessment ? "xl:grid-cols-[minmax(0,1fr)_230px]" : ""}`}>
          {activeWrittenAssessment && <aside className="min-w-0 xl:order-2" aria-label="Assessment saving and recovery">
          {activeWrittenAssessment && <section className="mt-6 rounded-xl border p-4" aria-label="Assessment draft status">
            <p role="status">{assessmentDraft.status === "saving" ? "Saving draft..." : assessmentDraft.status === "saved" ? "Draft saved" : assessmentDraft.status === "error" ? "Draft not saved" : assessmentDraft.status === "conflict" ? "Draft conflict — your local answers are preserved" : assessmentDraft.status === "recovery" ? "A local copy is available to recover" : "Unsaved draft changes"}</p>
            {assessmentDraft.storageWarning && <p role="alert" className="mt-2 text-sm text-amber-800">{assessmentDraft.storageWarning}</p>}
            {assessmentDraft.error && <p role="alert" className="mt-2 text-sm text-destructive">{assessmentDraft.error}</p>}
            {assessmentDraft.status === "error" && <Button className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-3" variant="outline" disabled={assessmentFrozen} onClick={() => void assessmentDraft.retry()}>Retry draft save</Button>}
            {assessmentDraft.status === "conflict" && <Button className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-3" variant="outline" disabled={assessmentFrozen || agentCourse.isFetching} onClick={() => void reloadDraftFromServer()}>Reload server draft</Button>}
            {assessmentDraft.recovery && assessmentDraft.status === "recovery" && <div className="mt-3 space-x-3"><Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" variant="outline" disabled={assessmentFrozen} onClick={assessmentDraft.applyRecovery}>Restore local answers</Button><Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" variant="outline" disabled={assessmentFrozen} onClick={assessmentDraft.clearRecovery}>Keep server answers</Button></div>}
            {assessmentDraft.obsoleteAnswers.length > 0 && <div className="mt-3 rounded-lg border border-amber-300 p-3" role="note" aria-label="Obsolete question recovery">
              <p className="text-sm">Some saved questions have been removed. Saving is paused. Copy any retained answers you need before explicitly removing these questions from this draft.</p>
              {assessmentDraft.obsoleteAnswers.map(answer => <div key={answer.questionId} className="mt-2 text-sm"><p className="font-semibold">Removed question {answer.questionId}</p><pre className="whitespace-pre-wrap break-words select-text" tabIndex={0} aria-label={`Retained answer for removed question ${answer.questionId}`}>{answer.responseText ?? ""}{answer.selectedIndex != null ? `\nSelected choice: ${answer.selectedIndex + 1}` : ""}</pre></div>)}
              <Button className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-3 h-auto whitespace-normal text-left" variant="outline" disabled={assessmentFrozen || !!assessmentDraft.recovery || assessmentDraft.status === "conflict"} onClick={assessmentDraft.removeObsoleteQuestions}>Keep current answers and remove obsolete questions from this draft</Button>
            </div>}
            <Button className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-4" variant="outline" disabled={assessmentFrozen || assessmentDraft.obsoleteAnswers.length > 0 || assessmentDraft.status === "conflict" || assessmentDraft.status === "recovery"} onClick={() => void saveAndExit()}>{isSavingExit ? "Saving before exit..." : "Save & exit"}</Button>
          </section>}
          </aside>}
          <div className="min-w-0">
          {!isPreview && !isFirstClassRecap && isWrittenAssessment && !activeWrittenAssessment && !selectedLesson.progress?.completedAt && !pendingFeedback && !awaitingMarking && <section className="mt-8 rounded-xl border-2 border-primary/30 bg-primary/5 p-5" aria-label="Written assessment start">
            <h3 className="font-bold">Written assessment</h3>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">Start when you are ready. There is no timer. While this assessment is unfinished, lessons and their materials remain unavailable, including if you pause or save and exit.</p>
            {courseWithDraft?.assessmentDraftsReady === false && <p className="mt-3 text-sm font-semibold text-amber-800">Written assessments are temporarily unavailable while Academy setup is completed.</p>}
            {draftStartError && <p className="mt-3 text-sm text-destructive">{draftStartError}</p>}
            <Button className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-4" disabled={courseWithDraft?.assessmentDraftsReady === false || startAssessment.isPending || !writesAllowed.current} onClick={() => void startWrittenAssessment()}>{startAssessment.isPending ? "Starting..." : "Start written assessment"}</Button>
          </section>}


          {!isPreview && !isFirstClassRecap && assessmentDraft.closedDraft && <section className="mt-4 rounded-lg border p-3 text-sm" role="note" aria-label="Preserved closed draft">
            <p>{assessmentDraft.closure === "submitted" ? "This draft was submitted elsewhere." : "This draft was released by the JLT team. Lessons are available again."} No further saves will be sent for it. Your previous answers are retained below for copying.</p>
            {assessmentDraft.closedDraft.answers.map(answer => <pre key={answer.questionId} className="mt-2 whitespace-pre-wrap break-words select-text" tabIndex={0} aria-label={`Preserved answer for question ${answer.questionId}`}>{`Question ${answer.questionId}\n`}{answer.responseText ?? ""}{answer.selectedIndex != null ? `\nSelected choice: ${answer.selectedIndex + 1}` : ""}</pre>)}
          </section>}

          {selectedLesson.requiresAssessment && selectedLesson.progress?.completedAt && <AcademyCompletedAssessment
            mode={selectedLesson.assessmentMode}
            questions={selectedLesson.questions}
            attempts={selectedLesson.attempts}
            templateName={selectedLesson.assessmentTemplateName}
            templateAvailable={selectedLesson.hasAssessmentTemplate}
            downloadPending={getDocumentAssessmentTemplate.isPending}
            downloadDisabled={isPreview}
            onDownload={() => { if (isPreview || accessDenial.current) return; getDocumentAssessmentTemplate.mutate({ enrollmentId: numericEnrollmentId, lessonId: selectedLesson.id, origin: window.location.origin }); }}
            renderQuestion={prompt => <AcademyStructuredQuestion text={prompt} className="text-sm font-medium" />}
          />}

          {isFirstClassRecap && selectedLesson.requiresAssessment && !selectedLesson.progress?.completedAt && <section className="mt-8 rounded-xl border bg-muted/20 p-4 md:p-5" aria-label="Recap assessment review">
            <h3 className="font-bold">{selectedLesson.assessmentMode === "document_upload" ? "Document assessment — review" : "Knowledge check — review"}</h3>
            <p className="mt-2 text-sm text-muted-foreground">Assessment material and any recorded history are available for reference. No new answers, uploads or feedback acknowledgements are required in this course recap.</p>
            {selectedLesson.assessmentMode === "document_upload" && selectedLesson.hasAssessmentTemplate && <div className="min-w-0 portal-action-row mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-background p-4 flex-col items-stretch sm:flex-row sm:items-center">
              <p className="text-sm font-semibold">{selectedLesson.assessmentTemplateName || "Assessment template"}</p>
              <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" type="button" variant="outline" disabled={isPreview || getDocumentAssessmentTemplate.isPending} onClick={() => { if (isPreview || accessDenial.current) return; getDocumentAssessmentTemplate.mutate({ enrollmentId: numericEnrollmentId, lessonId: selectedLesson.id, origin: window.location.origin }); }}><Download className="mr-2" size={16} />{getDocumentAssessmentTemplate.isPending ? "Preparing..." : "Download template"}</Button>
            </div>}
            {selectedLesson.questions.length > 0 && <div className="mt-4 space-y-4">{selectedLesson.questions.map((question, index) => <article key={question.id} className="rounded-xl border bg-background p-4">
              <p className="mb-2 text-xs font-semibold uppercase text-muted-foreground">Question {index + 1} · Review only</p>
              <AcademyStructuredQuestion text={question.prompt} className="text-sm font-medium" />
              {question.questionType === "multiple_choice" && <ul className="mt-3 list-disc space-y-2 pl-5 text-sm">{question.answerOptions.map((option, optionIndex) => <li key={optionIndex}>{option}</li>)}</ul>}
            </article>)}</div>}
            {selectedLesson.attempts.length > 0 ? <div className="mt-5 space-y-4">{selectedLesson.attempts.map((attempt) => <article key={attempt.id} className="rounded-lg border bg-background p-4">
              <h4 className="font-semibold">Recorded assessment history{attempt.score != null ? ` · ${attempt.score}%` : ""}</h4>
              {attempt.graderFeedback && <p className="mt-2 whitespace-pre-wrap text-sm leading-6">{attempt.graderFeedback}</p>}
              {attempt.responses.map((response) => <div key={response.questionId} className="mt-3 border-t pt-3 text-sm">
                {response.responseText && <><p className="font-semibold">Your recorded answer</p><p className="mt-1 whitespace-pre-wrap">{response.responseText}</p></>}
                {response.score != null && <p className="mt-1">Recorded score: {response.score}%</p>}
                {response.feedback && <p className="mt-1 whitespace-pre-wrap text-muted-foreground">Feedback: {response.feedback}</p>}
              </div>)}
            </article>)}</div> : <p className="mt-4 text-sm text-muted-foreground">No assessment attempts are recorded for this lesson.</p>}
          </section>}

          {!isFirstClassRecap && selectedLesson.requiresAcknowledgement && !selectedLesson.progress?.completedAt && <div className="mt-8 rounded-xl border border-amber-200 bg-amber-50/70 p-4"><div className="min-w-0 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-semibold">Confirm you have read and understood this lesson</p><p className="mt-1 text-sm leading-6 text-muted-foreground">This is saved to your Academy learning record and must be completed before the lesson can be marked complete.</p></div>{selectedLesson.progress?.acknowledgedAt ? <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1.5 text-sm font-semibold text-emerald-800"><CheckCircle2 size={15} /> Acknowledged</span> : <Button className="break-words max-w-full whitespace-normal h-auto min-h-9 shrink-0" disabled={isPreview || acknowledgeLesson.isPending} onClick={() => { if (isPreview) { toast.info("Preview only — no acknowledgement was recorded."); return; } if (!writesAllowed.current || accessDenial.current) return; acknowledgeLesson.mutate({ enrollmentId: numericEnrollmentId, lessonId: selectedLesson.id }); }}><ShieldCheck className="mr-2" size={17} />{acknowledgeLesson.isPending ? "Recording..." : "I acknowledge this lesson"}</Button>}</div></div>}

          {!isFirstClassRecap && selectedLesson.requiresAssessment && selectedLesson.assessmentMode === "document_upload" && !selectedLesson.progress?.completedAt && <section className="mt-8 rounded-xl border bg-muted/20 p-4 md:p-5">
            <div className="min-w-0 flex items-center gap-2"><ClipboardCheck className="text-primary" size={20} /><div>
              <h3 className="font-bold">{selectedLesson.hasAssessmentTemplate ? "Document assessment" : "Document assessment — upload your document"}</h3>
              <p className="text-sm text-muted-foreground">{selectedLesson.hasAssessmentTemplate
                ? "Download the template, complete it offline and upload your finished document for a JLT team member to mark."
                : "Upload your document for staff marking. Follow the instructions in this lesson."} The pass mark is {selectedLesson.assessmentPassMark}%.</p>
            </div></div>
            {pendingFeedback ? <div className="mt-5 rounded-xl border-2 border-amber-300 bg-amber-50 p-4 text-amber-950"><p className="font-bold">Your feedback needs acknowledgement</p><p className="mt-1 text-sm leading-6">Read the feedback below. You must acknowledge it before you can continue.</p><div className="mt-4 rounded-lg border border-amber-200 bg-background p-3"><p className="text-sm font-semibold">Assessment outcome: {pendingFeedback.score}% — {pendingFeedback.passed ? `passed the ${selectedLesson.assessmentPassMark}% standard` : `below the ${selectedLesson.assessmentPassMark}% standard`}</p><p className="mt-2 whitespace-pre-wrap text-sm leading-6">{pendingFeedback.graderFeedback}</p></div><Button className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-5" disabled={acknowledgeAssessmentFeedback.isPending} onClick={() => { if (!writesAllowed.current || accessDenial.current) return; acknowledgeAssessmentFeedback.mutate({ attemptId: pendingFeedback.id }); }}>{acknowledgeAssessmentFeedback.isPending ? "Recording acknowledgement..." : "I have read and acknowledge this feedback"}</Button></div> : awaitingMarking ? <div className="mt-5 rounded-xl border border-blue-200 bg-blue-50 p-4 text-blue-950"><p className="font-bold">Document submitted for marking</p><p className="mt-1 text-sm leading-6">A JLT team member will review your document and send feedback here. You cannot continue to the next lesson until you have read and acknowledged that feedback.</p></div> : <div className="mt-5 rounded-xl border bg-background p-4">
              {selectedLesson.hasAssessmentTemplate && <div className="min-w-0 portal-action-row flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div><p className="font-semibold">1. Download the template</p><p className="mt-1 text-sm text-muted-foreground">{selectedLesson.assessmentTemplateName || "Assessment template"}</p></div>
                <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" type="button" variant="outline" disabled={isPreview || getDocumentAssessmentTemplate.isPending} onClick={() => { if (isPreview) { toast.info("Preview only — no template download was recorded."); return; } if (accessDenial.current) return; getDocumentAssessmentTemplate.mutate({ enrollmentId: numericEnrollmentId, lessonId: selectedLesson.id, origin: window.location.origin }); }}><Download className="mr-2" size={16} />{getDocumentAssessmentTemplate.isPending ? "Preparing..." : "Download template"}</Button>
              </div>}
              <div className={selectedLesson.hasAssessmentTemplate ? "mt-5 border-t pt-5" : ""}>
                <p className="font-semibold">{selectedLesson.hasAssessmentTemplate ? "2. Upload your completed document" : "Upload your document"}</p>
                <p className="mt-1 text-sm text-muted-foreground">PDF, Word or Excel · maximum 10 MB. Submit one completed version for staff marking.</p>
                <label className="min-w-0 mt-3 flex cursor-pointer items-center justify-between rounded-xl border border-dashed p-4 text-sm transition hover:bg-muted/50"><span className="min-w-0 truncate">{documentFile?.name || "Choose your completed document"}</span><span className="ml-4 inline-flex shrink-0 items-center gap-1 font-semibold text-primary"><FileText size={15} /> Choose file</span><input className="hidden" type="file" accept=".pdf,.docx,.xlsx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={isPreview || submitDocumentAssessment.isPending} onChange={event => chooseDocumentFile(event.target.files?.[0])} /></label>
                <div className="min-w-0 portal-action-row mt-4 flex flex-wrap justify-end flex-col items-stretch sm:flex-row sm:items-center"><Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" disabled={!documentFile || isPreview || submitDocumentAssessment.isPending} onClick={() => { if (isPreview) { toast.info("Preview only — no assessment document was submitted."); return; } void submitSelectedDocument(); }}><ClipboardCheck className="mr-2" size={16} />{submitDocumentAssessment.isPending ? "Submitting..." : "Submit document for marking"}</Button></div>
              </div>
            </div>}
          </section>}

          {!isFirstClassRecap && selectedLesson.requiresAssessment && selectedLesson.assessmentMode !== "document_upload" && !selectedLesson.progress?.completedAt && (!isWrittenAssessment || activeWrittenAssessment || !!pendingFeedback || !!awaitingMarking || isPreview) && <section className="mt-8 rounded-xl border bg-muted/20 p-4 md:p-5">
            <div className="min-w-0 flex items-center gap-2"><ClipboardCheck className="text-primary" size={20} /><div><h3 className="font-bold">Knowledge check</h3><p className="text-sm text-muted-foreground">{selectedLesson.questions.some((question) => question.questionType === "free_text") ? `Written assessments pass at ${selectedLesson.assessmentPassMark}% overall. Multiple-choice answers remain 100% mastery checks.` : "100% is required before you can move to the next lesson. Multiple-choice answers are checked immediately."}</p></div></div>

            {pendingFeedback ? <div className="mt-5 rounded-xl border-2 border-amber-300 bg-amber-50 p-4 text-amber-950"><p className="font-bold">Your feedback needs acknowledgement</p><p className="mt-1 text-sm leading-6">Read the feedback below. You must acknowledge it before you can move on in this course.</p><div className="mt-4 rounded-lg border border-amber-200 bg-background p-3"><p className="text-sm font-semibold">Assessment outcome: {pendingFeedback.score}% — {pendingFeedback.passed ? `passed the ${selectedLesson.assessmentPassMark}% overall standard` : `below the ${selectedLesson.assessmentPassMark}% overall standard`}</p><p className="mt-2 whitespace-pre-wrap text-sm leading-6">{pendingFeedback.graderFeedback}</p></div><div className="mt-4 space-y-3">{selectedLesson.questions.filter((question) => question.questionType === "free_text").map((question, index) => { const response = pendingFeedback.responses.find((item) => item.questionId === question.id); const needsResit = !pendingFeedback.passed && (response?.score ?? 0) < selectedLesson.assessmentPassMark; return <div key={question.id} className={`rounded-lg border p-3 ${needsResit ? "border-amber-300 bg-amber-50/45" : "border-emerald-200 bg-emerald-50/35"}`}><div><p className="font-semibold">Written question {index + 1}</p><AcademyStructuredQuestion text={question.prompt} className="mt-2 text-sm" /></div><p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">Your answer: {response?.responseText || "—"}</p><div className="min-w-0 mt-3 flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-semibold">Score: {response?.score ?? 0}%</p><span className={`rounded-full px-2.5 py-1 text-xs font-bold ${needsResit ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-800"}`}>{needsResit ? "Needs attention — resubmit this answer" : "Passed — no resubmission"}</span></div><p className="mt-1 whitespace-pre-wrap text-sm leading-6">{response?.feedback || "No question-level feedback was recorded."}</p></div>; })}</div><Button className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-5" disabled={acknowledgeAssessmentFeedback.isPending} onClick={() => { if (!writesAllowed.current || accessDenial.current) return; acknowledgeAssessmentFeedback.mutate({ attemptId: pendingFeedback.id }); }}>{acknowledgeAssessmentFeedback.isPending ? "Recording acknowledgement..." : "I have read and acknowledge this feedback"}</Button></div> : awaitingMarking ? <div className="mt-5 rounded-xl border border-blue-200 bg-blue-50 p-4 text-blue-950"><p className="font-bold">Written response submitted for marking</p><p className="mt-1 text-sm leading-6">A JLT team member will review your response and send feedback here. You cannot continue to the next lesson until you have read and acknowledged that feedback.</p></div> : failedCurrentKnowledgeCheck ? <div className="mt-5 rounded-xl border-2 border-amber-300 bg-amber-50 p-5 text-amber-950"><p className="font-bold">Knowledge check not passed yet</p><p className="mt-2 text-sm leading-6">You scored <strong>{failedCurrentKnowledgeCheck.score}%</strong> ({failedCurrentKnowledgeCheck.correct} of {failedCurrentKnowledgeCheck.total} correct). Every outstanding answer must be correct: <strong>100% is required</strong> before this lesson and the next section unlock.</p><p className="mt-2 text-sm leading-6">Please review the lesson material above, then retry when you are ready.</p><Button className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-5" onClick={() => { setFailedKnowledgeCheck(null); setAnswers({}); setWrittenAnswers({}); }}>Retry knowledge check</Button></div> : supportRequired ? <div className="mt-5 rounded-xl border border-rose-200 bg-rose-50 p-4 text-rose-950"><p className="font-bold">JLT team support required</p><p className="mt-1 text-sm leading-6">You have used the three available attempts for an outstanding question. A JLT team member will review your progress and reopen the question after support.</p></div> : <>
              {passedQuestionCount > 0 && <div className="mt-5 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"><span className="font-semibold">{passedQuestionCount} {passedQuestionCount === 1 ? "question is" : "questions are"} already complete.</span> Only the outstanding {outstandingQuestions.length === 1 ? "question is" : "questions are"} shown below.</div>}
              <div className="mt-5 space-y-5">{outstandingQuestions.map((question, index) => <fieldset key={question.id} className="rounded-xl border bg-background p-4"><div className="min-w-0 flex flex-wrap items-start justify-between gap-2"><div className="min-w-0 flex-1"><div className="min-w-0 flex items-start gap-2"><span className="mt-0.5 shrink-0 text-sm font-semibold text-muted-foreground">{index + 1}.</span><AcademyStructuredQuestion text={question.prompt} className="text-sm font-medium" /></div></div><span className="shrink-0 rounded-full bg-muted px-2 py-1 text-xs font-medium text-muted-foreground">Attempt {question.resit.attemptCount + 1} of 3</span></div>{question.questionType === "free_text" ? <div className="mt-2"><Textarea aria-label={`Answer for question ${index + 1}`} aria-describedby={`academy-answer-${question.id}-hint`} disabled={assessmentFrozen} value={currentWrittenAnswers[question.id] ?? ""} rows={6} placeholder={question.allowPaste === true ? "Type or paste your answer here. Pasting allowed." : "Type your answer here. Pasting is disabled for written questions."} onFocus={() => setIsWorkingOnKnowledgeCheck(true)} onPaste={(event) => { if (question.allowPaste !== true) { event.preventDefault(); toast.error("Pasting is disabled for written Academy answers."); } }} onDrop={(event) => { event.preventDefault(); toast.error("Dropping text is disabled for written Academy answers."); }} onChange={(event) => { setIsWorkingOnKnowledgeCheck(true); const next = event.target.value; if (countWords(next) > question.maxWords) { toast.error(`This answer is limited to ${question.maxWords} words.`); return; } if (activeWrittenAssessment) updateDraftAnswer(question.id, { responseText: next }); else setWrittenAnswers((current) => ({ ...current, [question.id]: next })); }} /><p id={`academy-answer-${question.id}-hint`} className="mt-1 text-right text-xs text-muted-foreground">{countWords(currentWrittenAnswers[question.id] ?? "")} / {question.maxWords} words · {question.allowPaste === true ? "Pasting allowed" : "Paste disabled"}</p></div> : <div className="mt-2 space-y-2">{question.answerOptions.map((option, optionIndex) => <label key={`${question.id}-${optionIndex}`} className={`flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm transition ${currentAnswers[question.id] === optionIndex ? "border-primary bg-primary/5" : "bg-background hover:bg-muted/50"}`}><input type="radio" disabled={assessmentFrozen} className="mt-0.5" name={`question-${question.id}`} checked={currentAnswers[question.id] === optionIndex} onChange={() => { setIsWorkingOnKnowledgeCheck(true); if (activeWrittenAssessment) updateDraftAnswer(question.id, { selectedIndex: optionIndex }); else setAnswers((current) => ({ ...current, [question.id]: optionIndex })); }} /><span>{option}</span></label>)}</div>}</fieldset>)}</div>{outstandingQuestions.length ? <Button className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-6" disabled={!hasAnsweredAll || assessmentFrozen || assessmentDraft.status === "conflict" || assessmentDraft.status === "recovery" || (!isPreview && submitAssessment.isPending)} onClick={() => { setIsWorkingOnKnowledgeCheck(true); if (isPreview) { toast.info("Preview only — no assessment answer or learning record was created."); return; } if (!writesAllowed.current || accessDenial.current) return; if (activeWrittenAssessment) { void submitWrittenDraft(); return; } submitAssessment.mutate({ enrollmentId: numericEnrollmentId, lessonId: selectedLesson.id, answers: outstandingQuestions.map((question) => question.questionType === "free_text" ? ({ questionId: question.id, responseText: writtenAnswers[question.id] }) : ({ questionId: question.id, selectedIndex: answers[question.id] })) }); }}>{isPreview ? "Preview submission (not recorded)" : (submitAssessment.isPending || isSubmittingDraft) ? "Submitting..." : outstandingQuestions.some((question) => question.questionType === "free_text") ? "Submit outstanding answers for marking" : "Submit outstanding questions"}</Button> : <div className="mt-5 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">All questions in this knowledge check have been passed.</div>}</>}
          </section>}

          {!isFirstClassRecap && !selectedLesson.progress?.completedAt && !selectedLesson.requiresAssessment && <div className="min-w-0 portal-action-row mt-8 flex flex-wrap items-center justify-between gap-3 border-t pt-6 flex-col items-stretch sm:flex-row sm:items-center"><p className="text-sm text-muted-foreground">{selectedLesson.requiresAcknowledgement && !selectedLesson.progress?.acknowledgedAt ? "Acknowledge this lesson above before marking it complete." : "When you are ready, save this lesson as complete."}</p><Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" disabled={!canComplete || (!isPreview && completeLesson.isPending)} onClick={() => { if (isPreview) { toast.info("Preview only — no lesson completion or Academy progress was recorded."); return; } if (!writesAllowed.current || accessDenial.current) return; completeLesson.mutate({ enrollmentId: numericEnrollmentId, lessonId: selectedLesson.id }); }}><ShieldCheck className="mr-2" size={17} />{isPreview ? "Preview completion (not recorded)" : completeLesson.isPending ? "Saving..." : "Complete lesson"}</Button></div>}
          {(isFirstClassRecap || selectedLesson.progress?.completedAt) && nextUnlockedLesson && <div className="min-w-0 portal-action-row mt-8 flex flex-wrap items-center justify-between gap-4 border-t pt-6 flex-col items-stretch sm:flex-row sm:items-center"><div><p className="font-semibold">Ready to continue?</p><p className="mt-1 text-sm text-muted-foreground">Next: {nextUnlockedLesson.title}</p></div><Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" onClick={() => chooseLesson(nextUnlockedLesson.id, { scrollToTop: true })}>Next lesson <ArrowRight className="ml-2" size={17} /></Button></div>}
          {data.progress.isComplete && <div className="min-w-0 mt-8 flex items-center gap-3 rounded-xl bg-emerald-50 p-4 text-emerald-900"><Trophy size={22} className="text-emerald-600" /><div><p className="font-bold">Course complete</p><p className="text-sm text-emerald-800">Your completion has been recorded in your Academy learning history.</p></div></div>}
          </div>
          </div>
          </section>
        </main>
        <aside className="min-w-0 portal-panel h-fit rounded-2xl border bg-card p-3 shadow-sm lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:overflow-y-auto">
          <div className="min-w-0 flex items-center justify-between gap-2 px-2 pb-3"><p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">Course map</p><span className="text-xs text-muted-foreground">{data.progress.completedRequiredLessons}/{data.progress.requiredLessons}</span></div>
          <p className="px-2 pb-3 text-xs leading-5 text-muted-foreground">Open one section at a time, then choose a lesson.</p>
          <div className="space-y-2">{data.modules.map((module, index) => {
            const isOpen = expandedModuleId === module.id || (expandedModuleId === null && module.lessons.some((lesson) => lesson.id === selectedLesson.id));
            const completed = module.lessons.filter((lesson) => !!lesson.progress?.completedAt).length;
            return <section key={module.id} className="overflow-hidden rounded-xl border bg-background/60">
              <button type="button" className="flex w-full items-center justify-between gap-3 px-3 py-3 text-left transition hover:bg-muted/60" aria-expanded={isOpen} aria-controls={`academy-course-module-${module.id}`} onClick={() => setExpandedModuleId((current) => current === module.id ? null : module.id)}>
                <span className="min-w-0"><span className="block text-xs font-semibold text-primary">{data.course.isFirstClassTraining ? `Week ${index + 1}` : data.course.isAcceleratorJourney ? (module.releaseWeek ? `Week ${module.releaseWeek}` : "Introduction") : `Module ${index + 1}`}</span><span className="mt-0.5 block line-clamp-2 text-sm font-semibold leading-5">{module.title}</span>{(data.course.isFirstClassTraining || data.course.isAcceleratorJourney) && <span className={`mt-1 block text-[10px] font-medium ${module.releaseLocked ? "text-amber-700" : "text-emerald-700"}`}>{module.releaseLocked ? (module.releaseLabel ? `Available ${module.releaseLabel}` : "Scheduled release") : data.course.isFirstClassTraining ? "Available now" : module.releaseWeek ? "Weekly section unlocked" : "Available now"}</span>}</span>
                <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground"><span>{completed}/{module.lessons.length}</span><span className={`text-base transition-transform ${isOpen ? "rotate-180" : ""}`}>⌄</span></span>
              </button>
              {isOpen && <div id={`academy-course-module-${module.id}`} className="space-y-1 border-t p-2">{module.lessons.map((lesson) => {
                const complete = !!lesson.progress?.completedAt;
                const current = lesson.id === selectedLesson.id;
                const blockedByFeedback = feedbackBlockingLessonIndex >= 0 && lessons.findIndex((item) => item.id === lesson.id) > feedbackBlockingLessonIndex;
                const locked = lesson.locked || blockedByFeedback || (!!activeDraft && lesson.id !== activeDraft.lessonId);
                const lockedReason = blockedByFeedback
                  ? "Read and acknowledge your assessment feedback first"
                  : lesson.lockedReason || "Complete the current lesson to unlock this section";
                return <button type="button" key={lesson.id} disabled={locked} aria-disabled={locked} onClick={() => chooseLesson(lesson.id)} title={locked ? lockedReason : undefined} className={`flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left text-sm transition ${current ? "bg-secondary text-foreground" : locked ? "cursor-not-allowed opacity-45" : "hover:bg-muted/70 text-muted-foreground"}`}><span className="mt-0.5 shrink-0">{complete ? <CheckCircle2 size={16} className="text-emerald-600" /> : locked ? <LockKeyhole size={15} /> : current ? <PlayCircle size={16} className="text-primary" /> : <Circle size={16} />}</span><span className="min-w-0 flex-1 leading-5">{lesson.title}{lesson.isRequired && <span className="ml-1 text-[10px] font-semibold uppercase text-muted-foreground">Required</span>}{locked && <span className="mt-0.5 block text-[10px] font-medium text-muted-foreground">{lockedReason}</span>}</span></button>;
              })}</div>}
            </section>;
          })}</div>
        </aside>

      </div>
    </div>
  );
}
