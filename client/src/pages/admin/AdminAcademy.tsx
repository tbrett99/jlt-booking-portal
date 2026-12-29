import { AcademyDraftSupport } from "@/components/AcademyDraftSupport";
import { AcademyTrainingUnlock } from "@/components/AcademyTrainingUnlock";
import { ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";
import {
  Archive,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BookOpenCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CirclePlus,
  Clock3,
  Download,
  Eye,
  FileText,
  GraduationCap,
  LayoutList,
  LockKeyhole,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Trophy,
  Upload,
  UsersRound,
  Video,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useViewMode } from "@/contexts/ViewModeContext";
import {
  lessonHtmlToPlainText,
  plainTextToLessonHtml,
  RichEmailEditor,
} from "@/components/RichEmailEditor";
import { academyQuizCsvTemplate, MAX_ACADEMY_ASSESSMENT_QUESTIONS } from "@shared/academy-quiz-csv";
import { isAcademyPdfResource } from "@shared/academy-pdf";
import {
  formatAcademyQuestionPrompt,
  splitAcademyQuestionInlineFormatting,
} from "@shared/academy-question-format";
import { AcademyQuestionRichTextEditor } from "@/components/AcademyQuestionRichTextEditor";
import { AcademyWorkspaceNav } from "@/components/AcademyWorkspaceNav";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

const emptyCourse = {
  title: "",
  summary: "",
  estimatedMinutes: 0,
  isCoreAcademy: false,
  isAcceleratorJourney: false,
  isFirstClassTraining: false,
};
type DraftQuestion = {
  id?: number;
  prompt: string;
  questionType: "multiple_choice" | "free_text";
  answerOptions: string[];
  correctAnswerIndex: number;
  maxWords: number;
  allowPaste: boolean;
  explanation: string;
};
const emptyLesson = {
  title: "",
  summary: "",
  contentHtml: "",
  videoUrl: "",
  videoTranscript: "",
  attachmentUrl: "",
  attachmentKey: "",
  attachmentName: "",
  embedPdf: false,
  estimatedMinutes: 5,
  isRequired: true,
  requiresAcknowledgement: false,
  requiresAssessment: false,
  assessmentMode: "quiz" as "quiz" | "document_upload",
  assessmentTemplateKey: "",
  assessmentTemplateName: "",
  assessmentTemplateMimeType: "" as "" | "application/pdf" | "application/vnd.openxmlformats-officedocument.wordprocessingml.document" | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  assessmentTemplateSize: 0,
  assessmentPassMark: 90,
  questions: [] as DraftQuestion[],
};

type LessonResourceRefresh = {
  courseId: number;
  moduleId: number;
  lessonId: number;
  session: number;
  attachmentKey: string;
  attachmentUrl: string;
};

// Recognition only, not authorization: the authoritative editor supplies the
// owning course/module/lesson. Private identifiers are uploader-scoped, not course IDs.
function isPrivateTeachingResource(key: string, url: string) {
  return key.length <= 600 && !key.includes("..") &&
    /^academy\/[1-9]\d*\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}-[a-z0-9._-]+$/i.test(key) &&
    url === `https://portal.thejltgroup.co.uk/api/academy/course-attachment/${encodeURIComponent(key)}`;
}

function academyQuestionDraftSignature(questions: DraftQuestion[]) {
  return JSON.stringify(questions.map((question) => ({
    id: question.id ?? null,
    prompt: question.prompt,
    questionType: question.questionType,
    answerOptions: question.answerOptions,
    correctAnswerIndex: question.correctAnswerIndex,
    maxWords: question.maxWords,
    allowPaste: question.questionType === "free_text" && question.allowPaste === true,
    explanation: question.explanation ?? "",
  })));
}

function dateForInput(value: Date | string | null | undefined) {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}
function formatDate(value: Date | string | null | undefined) {
  return value
    ? new Date(value).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "—";
}
function formatDateTime(value: Date | string | null | undefined) {
  return value
    ? new Date(value).toLocaleString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
}
function formatActiveDuration(value: number | null | undefined) {
  const total = Math.max(0, Math.round(Number(value ?? 0)));
  if (!total) return "Not recorded yet";
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function downloadQuizCsvTemplate() {
  const blob = new Blob([academyQuizCsvTemplate], {
    type: "text/csv;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "jlt-academy-multiple-choice-quiz-template.csv";
  link.click();
  URL.revokeObjectURL(url);
}

function AcademyStructuredText({
  text,
  className = "",
}: {
  text: string;
  className?: string;
}) {
  return (
    <div className={`academy-structured-question space-y-3 ${className}`}>
      {formatAcademyQuestionPrompt(text).map((block, index) => {
        const renderText = (value: string) =>
          splitAcademyQuestionInlineFormatting(value).map((part, partIndex) => {
            const content = part.text.split("\n").map((line, lineIndex) => (
              <span key={lineIndex}>
                {line}
                {lineIndex < part.text.split("\n").length - 1 && <br />}
              </span>
            ));
            return part.bold ? (
              <strong key={partIndex}>{content}</strong>
            ) : part.italic ? (
              <em key={partIndex}>{content}</em>
            ) : (
              <span key={partIndex}>{content}</span>
            );
          });
        if (block.type === "heading")
          return (
            <p key={index} className="font-semibold leading-6">
              {renderText(block.text)}
            </p>
          );
        if (block.type === "bullet_list")
          return (
            <ul key={index} className="list-disc space-y-1 pl-5 leading-6">
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>{renderText(item)}</li>
              ))}
            </ul>
          );
        if (block.type === "numbered_list")
          return (
            <ol key={index} className="list-decimal space-y-1 pl-5 leading-6">
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>{renderText(item)}</li>
              ))}
            </ol>
          );
        return (
          <p key={index} className="whitespace-pre-line leading-6">
            {renderText(block.text)}
          </p>
        );
      })}
    </div>
  );
}

export default function AdminAcademy() {
  const utils = trpc.useUtils();
  const [, navigate] = useLocation();
  const { setViewMode } = useViewMode();
  const { data: courses = [], isLoading: coursesLoading } =
    trpc.academy.admin.courses.useQuery();
  const [courseId, setCourseId] = useState<number | null>(null);
  const [isCreatingCourse, setIsCreatingCourse] = useState(false);
  const {
    data: editor,
    error: editorError,
    isLoading: editorLoading,
    isRefetching: editorRefetching,
    dataUpdatedAt: editorDataUpdatedAt,
    refetch: refetchEditor,
  } = trpc.academy.admin.editor.useQuery(
    { courseId: courseId ?? 0 },
    { enabled: !!courseId }
  );
  const [courseDraft, setCourseDraft] = useState(emptyCourse);
  const courseSaveBusy = useRef(false);
  const [courseSavePending, setCourseSavePending] = useState(false);
  const [securingResources, setSecuringResources] = useState(false);
  const hydratedCourseVersion = useRef("");
  const [moduleTitle, setModuleTitle] = useState("");
  const [moduleSummary, setModuleSummary] = useState("");
  const [moduleReleaseWeek, setModuleReleaseWeek] = useState(0);
  const [openModuleId, setOpenModuleId] = useState<number | null>(null);
  const [showArchivedLessons, setShowArchivedLessons] = useState(false);
  const [lessonArchiveOverrides, setLessonArchiveOverrides] = useState<Record<number, Date | null>>({});
  const [lessonArchivePending, setLessonArchivePending] = useState(false);
  const lessonArchiveBusy = useRef(false);
  // A successful fresh read is authoritative, including another admin's edit.
  // A failed refetch does not advance dataUpdatedAt, so saved overlays remain.
  useEffect(() => {
    setLessonArchiveOverrides({});
  }, [editor, editorDataUpdatedAt]);
  const [editingModuleId, setEditingModuleId] = useState<number | null>(null);
  const [editingModuleDraft, setEditingModuleDraft] = useState({
    title: "",
    summary: "",
    releaseWeek: 0,
  });
  const [editingLessonId, setEditingLessonId] = useState<number | null>(null);
  const [lessonModuleId, setLessonModuleId] = useState<number | null>(null);
  const [lessonDraft, setLessonDraft] = useState(emptyLesson);
  const [originalQuestionSignature, setOriginalQuestionSignature] = useState("");
  const lessonDraftSession = useRef(0);
  const lessonOperationBusy = useRef(false);
  const [lessonOperationPending, setLessonOperationPending] = useState(false);
  const [readingAttachment, setReadingAttachment] = useState(false);
  const lessonEditorRef = useRef<HTMLDivElement | null>(null);
  const moduleLessonListRefs = useRef(new Map<number, HTMLDivElement>());
  const resourceRefreshTarget = useRef<LessonResourceRefresh | null>(null);
  // Verification belongs to the saved course, not the lifetime of an open draft.
  const unverifiedCourseResources = useRef(new Map<number, Omit<LessonResourceRefresh, "session">[]>());
  const verifiedCourseEditors = useRef(new Map<number, {
    editor: NonNullable<typeof editor>;
    staleResources: Omit<LessonResourceRefresh, "session">[];
  }>());
  const [resourceRefreshNeeded, setResourceRefreshNeeded] = useState(false);
  const resourceRefreshBusy = useRef(false);
  const [resourceRefreshPending, setResourceRefreshPending] = useState(false);
  const currentLessonIdentity = useRef({ courseId, lessonModuleId, editingLessonId });
  currentLessonIdentity.current = { courseId, lessonModuleId, editingLessonId };
  function isCurrentResourceDraft(target: LessonResourceRefresh) {
    const current = currentLessonIdentity.current;
    return target.session === lessonDraftSession.current && target.courseId === current.courseId &&
      target.moduleId === current.lessonModuleId && target.lessonId === current.editingLessonId;
  }
  function hasUncheckedResource() {
    const target = resourceRefreshTarget.current;
    return !!target && isCurrentResourceDraft(target) &&
      lessonDraft.attachmentKey === target.attachmentKey && lessonDraft.attachmentUrl === target.attachmentUrl;
  }
  async function refreshSavedLessonResource(target: LessonResourceRefresh | null, owningCourseId = target!.courseId) {
    // staleTime: 0 forces a server read even when invalidate failed or a query
    // previously cached this course. Never reconcile from render-time cached data.
    const fresh = await utils.academy.admin.editor.fetch({ courseId: owningCourseId }, { staleTime: 0 });
    if (target && !isCurrentResourceDraft(target)) return;
    const resources = unverifiedCourseResources.current.get(owningCourseId) ?? (target ? [target] : []);
    if (!fresh || fresh.course.id !== owningCourseId || fresh.course.isFirstClassTraining !== true ||
      resources.some(resource => {
        const module = fresh.modules.find(module => module.id === resource.moduleId && module.courseId === owningCourseId);
        const lesson = module?.lessons.find(lesson => lesson.id === resource.lessonId && lesson.moduleId === resource.moduleId);
        const key = lesson?.attachmentKey ?? "";
        const url = lesson?.attachmentUrl ?? "";
        // A later confirmed removal is authoritative too, but a missing lesson isn't.
        if (lesson && !key && !url) return false;
        return !isPrivateTeachingResource(key, url) || (key === resource.attachmentKey && url === resource.attachmentUrl);
      })) {
      throw new Error("The saved private lesson resource could not be verified.");
    }
    verifiedCourseEditors.current.set(owningCourseId, { editor: fresh, staleResources: resources });
    unverifiedCourseResources.current.delete(owningCourseId);
    if (target) {
      const lesson = fresh.modules.find(module => module.id === target.moduleId)!
        .lessons.find(lesson => lesson.id === target.lessonId)!;
      setLessonDraft(current => isCurrentResourceDraft(target) &&
        current.attachmentKey === target.attachmentKey && current.attachmentUrl === target.attachmentUrl
        ? { ...current, attachmentKey: lesson.attachmentKey ?? "", attachmentUrl: lesson.attachmentUrl ?? "" }
        : current);
    }
    if (!target || resourceRefreshTarget.current === target) {
      resourceRefreshTarget.current = null;
      setResourceRefreshNeeded(false);
    }
  }
  const [lessonNavigationRequest, setLessonNavigationRequest] = useState<{
    moduleId: number;
    target: "editor" | "lessons";
  } | null>(null);
  useEffect(() => {
    if (!lessonNavigationRequest) return;
    const element = lessonNavigationRequest.target === "editor"
      ? lessonEditorRef.current
      : moduleLessonListRefs.current.get(lessonNavigationRequest.moduleId);
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ behavior: "auto", block: lessonNavigationRequest.target === "editor" ? "start" : "nearest" });
  }, [lessonNavigationRequest]);
  const [alertDraft, setAlertDraft] = useState({
    moduleId: "",
    eventType: "week_released" as "week_released" | "module_started" | "module_completed" | "action_submitted_for_review" | "action_overdue" | "course_completed" | "written_assessment_ready" | "three_attempt_lock" | "knowledge_check_passed",
    lessonId: "",
    recipientType: "support" as "support" | "custom",
    recipientEmail: "",
    recipientName: "",
    subjectTemplate: "Academy alert: {{event_label}} — {{agent_name}}",
    bodyHtmlTemplate: "<p><strong>{{agent_name}}</strong> has triggered an Academy alert.</p><p><strong>Course:</strong> {{course_title}}<br /><strong>Module:</strong> {{module_title}}<br /><strong>Event:</strong> {{event_label}}</p><p><a href=\"{{course_url}}\">Open the learner course</a></p>",
  });
  const { data: emailAlerts = [] } = trpc.academy.admin.emailAlerts.useQuery({ courseId: courseId ?? 0 }, { enabled: !!courseId });
  const { data: emailAlertActivity = [] } = trpc.academy.admin.emailAlertActivity.useQuery({ courseId: courseId ?? 0 }, { enabled: !!courseId });

  const invalidateAcademy = () => {
    utils.academy.admin.courses.invalidate();
    if (courseId) utils.academy.admin.editor.invalidate({ courseId });
    utils.academy.agent.home.invalidate();
  };
  const saveCourse = trpc.academy.admin.saveCourse.useMutation({
    onSuccess: async (result, variables) => {
      const savedMessage = variables.isFirstClassTraining ? "First Class training saved" : "Course saved";
      toast.success(savedMessage);
      setIsCreatingCourse(false);
      setCourseId(result.id);
      const refreshes = await Promise.allSettled([
        () => utils.academy.admin.courses.invalidate(undefined, undefined, { throwOnError: true }),
        async () => {
          const target = resourceRefreshTarget.current;
          // Try a forced fresh read even if ordinary invalidation rejects.
          try {
            await utils.academy.admin.editor.invalidate({ courseId: result.id }, undefined, { throwOnError: true });
          } finally {
            if (target?.courseId === result.id && isCurrentResourceDraft(target)) await refreshSavedLessonResource(target);
            else if (unverifiedCourseResources.current.has(result.id)) await refreshSavedLessonResource(null, result.id);
          }
        },
        () => utils.academy.agent.home.invalidate(undefined, undefined, { throwOnError: true }),
      ].map(refresh => refresh()));
      if (refreshes.some(refresh => refresh.status === "rejected")) {
        toast.warning(`${savedMessage}, but this view could not refresh. Refresh the page to check the saved course before making further changes.`);
      }
    },
    onError: (error, variables) => {
      toast.error(variables.id && variables.isFirstClassTraining
        ? `${error.message} Your draft has been kept. If the save timed out or you are unsure whether it finished, refresh and check the course before trying again.`
        : error.message);
    },
  });
  const courseEditorPending = courseSavePending || saveCourse.isPending || resourceRefreshPending;
  const setStatus = trpc.academy.admin.setCourseStatus.useMutation({
    onSuccess: () => {
      toast.success("Course status updated");
      invalidateAcademy();
    },
    onError: e => toast.error(e.message),
  });
  const saveModule = trpc.academy.admin.saveModule.useMutation({
    onSuccess: (result, variables) => {
      toast.success(variables.id ? "Module updated" : "Module added");
      if (!variables.id) {
        setModuleTitle("");
        setModuleSummary("");
        setModuleReleaseWeek(0);
        setOpenModuleId(result.id);
      }
      setEditingModuleId(null);
      invalidateAcademy();
    },
    onError: e => toast.error(e.message),
  });
  const deleteModule = trpc.academy.admin.deleteModule.useMutation({
    onSuccess: () => {
      toast.success("Module removed");
      invalidateAcademy();
    },
    onError: e => toast.error(e.message),
  });
  const saveLesson = trpc.academy.admin.saveLesson.useMutation({
    onError: e => toast.error(e.message),
  });
  const deleteLesson = trpc.academy.admin.deleteLesson.useMutation({
    onSuccess: () => {
      toast.success("Lesson removed");
      invalidateAcademy();
    },
    onError: e => toast.error(e.message),
  });
  const setLessonArchived = trpc.academy.admin.setLessonArchived.useMutation();
  function lessonArchivedAt(lesson: { id: number; archivedAt?: Date | null }) {
    return Object.prototype.hasOwnProperty.call(lessonArchiveOverrides, lesson.id)
      ? lessonArchiveOverrides[lesson.id]
      : lesson.archivedAt;
  }
  function isLessonArchived(lesson: { id: number; archivedAt?: Date | null }) {
    return Boolean(lessonArchivedAt(lesson));
  }
  async function changeLessonArchived(lesson: { id: number; title: string; archivedAt?: Date | null }) {
    if (lessonArchiveBusy.current || setLessonArchived.isPending) return;
    const archived = !isLessonArchived(lesson);
    const message = archived
      ? `Hide ${lesson.title} from agents? Prior answers, grades and progress remain in staff history. This lesson will no longer be required in the current course.`
      : `Restore ${lesson.title} for agents? This lesson may become required again in the current course. Prior answers, grades and progress remain in staff history; historic evidence will not be reset.`;
    if (!window.confirm(message)) return;
    lessonArchiveBusy.current = true;
    setLessonArchivePending(true);
    try {
      let result;
      try {
        result = await setLessonArchived.mutateAsync({ lessonId: lesson.id, archived });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Lesson visibility could not be saved. Please try again.");
        return;
      }
      // Only confirmed server state overrides the editor, including when refetch fails.
      setLessonArchiveOverrides(current => ({ ...current, [result.lessonId]: result.archivedAt }));
      const savedMessage = result.archivedAt ? "Lesson hidden from agents" : "Lesson restored for agents";
      const refreshes = await Promise.allSettled([
        async () => utils.academy.invalidate(undefined, undefined, { throwOnError: true }),
        async () => utils.crm.agentCrm.getOverview.invalidate(undefined, undefined, { throwOnError: true }),
        async () => utils.crm.agentCrm.getCallSnapshot.invalidate(undefined, undefined, { throwOnError: true }),
        async () => utils.crm.agentCrm.list.invalidate(undefined, undefined, { throwOnError: true }),
      ].map(refresh => refresh()));
      if (refreshes[0].status === "fulfilled") {
        setLessonArchiveOverrides(current => {
          const next = { ...current };
          delete next[result.lessonId];
          return next;
        });
      }
      if (refreshes.some(refresh => refresh.status === "rejected")) {
        toast.warning(`${savedMessage} — saved, but some views could not refresh. Refresh the page to update them; do not repeat the change. Prior answers, grades and progress remain in staff history.`);
      } else {
        toast.success(`${savedMessage}. Prior answers, grades and progress remain in staff history.`);
      }
    } finally {
      lessonArchiveBusy.current = false;
      setLessonArchivePending(false);
    }
  }
  const saveEmailAlert = trpc.academy.admin.saveEmailAlert.useMutation({
    onSuccess: () => {
      toast.success("Academy email alert saved");
      if (courseId) utils.academy.admin.emailAlerts.invalidate({ courseId });
    },
    onError: error => toast.error(error.message),
  });
  const archiveEmailAlert = trpc.academy.admin.archiveEmailAlert.useMutation({
    onSuccess: () => {
      toast.success("Academy email alert switched off");
      if (courseId) utils.academy.admin.emailAlerts.invalidate({ courseId });
    },
    onError: error => toast.error(error.message),
  });
  const replaceQuestions = trpc.academy.admin.replaceQuestions.useMutation({
    onError: e => toast.error(e.message),
  });
  const importMultipleChoiceQuestions =
    trpc.academy.admin.importMultipleChoiceQuestions.useMutation({
      onError: e => toast.error(e.message),
    });
  const uploadAttachment = trpc.academy.admin.uploadAttachment.useMutation({
    onError: e => toast.error(e.message),
  });
  const uploadDocumentAssessmentTemplate =
    trpc.academy.admin.uploadDocumentAssessmentTemplate.useMutation({
      onError: e => toast.error(e.message),
    });
  const reorderModules = trpc.academy.admin.reorderModules.useMutation({
    onSuccess: invalidateAcademy,
    onError: e => toast.error(e.message),
  });
  const reorderLessons = trpc.academy.admin.reorderLessons.useMutation({
    onSuccess: invalidateAcademy,
    onError: e => toast.error(e.message),
  });
  const lessonEditorPending = lessonOperationPending || saveLesson.isPending ||
    replaceQuestions.isPending || readingAttachment || uploadAttachment.isPending ||
    uploadDocumentAssessmentTemplate.isPending || importMultipleChoiceQuestions.isPending;

  useEffect(() => {
    if (!courseId && !isCreatingCourse && courses.length) {
      setCourseId(courses[0].id);
    }
  }, [courses, courseId, isCreatingCourse]);
  useEffect(() => {
    if (!editor) return;
    // A background read must not replace the draft while its save is in flight.
    const version = JSON.stringify([editor.course.id, editor.course.updatedAt]);
    if (courseSaveBusy.current || hydratedCourseVersion.current === version) return;
    hydratedCourseVersion.current = version;
    setCourseDraft({
      title: editor.course.title,
      summary: editor.course.summary ?? "",
      estimatedMinutes: editor.course.estimatedMinutes ?? 0,
      isCoreAcademy: editor.course.isCoreAcademy,
      isAcceleratorJourney: editor.course.isAcceleratorJourney,
      isFirstClassTraining: editor.course.isFirstClassTraining === true,
    });
    setOpenModuleId(current =>
      current && editor.modules.some(module => module.id === current)
        ? current
        : (editor.modules[0]?.id ?? null)
    );
  }, [editor?.course.id, editor?.course.updatedAt, courseEditorPending]);

  const selectedCourse = courses.find(course => course.id === courseId) ?? null;
  const alertAllowsModuleScope = ["week_released", "module_started", "module_completed", "written_assessment_ready", "three_attempt_lock"].includes(alertDraft.eventType);
  const alertRequiresKnowledgeCheckScope = alertDraft.eventType === "knowledge_check_passed";
  const courseHasUnsavedChanges = !!editor && (
    courseDraft.title !== editor.course.title ||
    courseDraft.summary !== (editor.course.summary ?? "") ||
    Number(courseDraft.estimatedMinutes) !== Number(editor.course.estimatedMinutes ?? 0) ||
    courseDraft.isCoreAcademy !== editor.course.isCoreAcademy ||
    courseDraft.isAcceleratorJourney !== editor.course.isAcceleratorJourney ||
    courseDraft.isFirstClassTraining !== (editor.course.isFirstClassTraining === true)
  );
  const hasOpenDraft = Boolean(lessonModuleId || editingModuleId) || (!courseId && Boolean(courseDraft.title || courseDraft.summary)) || courseHasUnsavedChanges;
  // Never offer Accelerator scheduling while a First Class designation is saved or being drafted.
  const isFirstClassCourse = courseDraft.isFirstClassTraining || editor?.course.isFirstClassTraining === true;
  const isAcceleratorCourse = editor?.course.isAcceleratorJourney && !isFirstClassCourse;
  const orderedModules = useMemo(() => {
    const modules = editor?.modules ?? [];
    return isFirstClassCourse
      ? [...modules].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id)
      : modules;
  }, [editor?.modules, isFirstClassCourse]);

  useEffect(() => {
    if (!hasOpenDraft) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [hasOpenDraft]);

  function confirmDiscardOpenDraft() {
    if (courseSaveBusy.current || resourceRefreshBusy.current || courseEditorPending || lessonOperationBusy.current || lessonEditorPending) return false;
    return !hasOpenDraft || window.confirm("You have an unsaved Academy draft open. Leave this area and discard those unsaved changes?");
  }

  function createCourse() {
    if (!confirmDiscardOpenDraft()) return;
    lessonDraftSession.current += 1;
    hydratedCourseVersion.current = "";
    setIsCreatingCourse(true);
    setCourseId(null);
    setCourseDraft(emptyCourse);
    setOpenModuleId(null);
    setEditingModuleId(null);
    setEditingLessonId(null);
    setLessonModuleId(null);
  }
  async function saveCourseDraft() {
    if (courseSaveBusy.current || resourceRefreshBusy.current || courseEditorPending || lessonOperationBusy.current || lessonEditorPending || setStatus.isPending) return;
    const snapshot = {
      id: courseId ?? undefined,
      title: courseDraft.title,
      summary: courseDraft.summary || null,
      estimatedMinutes: Number(courseDraft.estimatedMinutes) || 0,
      isCoreAcademy: courseDraft.isCoreAcademy,
      isAcceleratorJourney: courseDraft.isAcceleratorJourney,
      isFirstClassTraining: courseDraft.isFirstClassTraining,
    };
    const activating = Boolean(snapshot.id && snapshot.isFirstClassTraining && editor?.course.isFirstClassTraining !== true);
    const storedLesson = activating && editor && editor.course.id === snapshot.id
      ? editor.modules.find(module => module.id === lessonModuleId && module.courseId === snapshot.id)
          ?.lessons.find(lesson => lesson.id === editingLessonId && lesson.moduleId === lessonModuleId)
      : undefined;
    // Freeze the actual saved tuple, not potentially edited/uploaded draft fields.
    const target = snapshot.id && lessonModuleId && editingLessonId && storedLesson?.attachmentKey && storedLesson.attachmentUrl &&
      !isPrivateTeachingResource(storedLesson.attachmentKey, storedLesson.attachmentUrl)
      ? { courseId: snapshot.id, moduleId: lessonModuleId, lessonId: editingLessonId, session: lessonDraftSession.current,
          attachmentKey: storedLesson.attachmentKey, attachmentUrl: storedLesson.attachmentUrl }
      : null;
    const previousTarget = resourceRefreshTarget.current;
    const previousObligation = snapshot.id ? unverifiedCourseResources.current.get(snapshot.id) : undefined;
    if (activating && snapshot.id && editor) {
      unverifiedCourseResources.current.set(snapshot.id, editor.modules.flatMap(module =>
        module.courseId === snapshot.id ? module.lessons.flatMap(lesson =>
          lesson.moduleId === module.id && lesson.attachmentKey && lesson.attachmentUrl &&
          !isPrivateTeachingResource(lesson.attachmentKey, lesson.attachmentUrl)
            ? [{ courseId: snapshot.id!, moduleId: module.id, lessonId: lesson.id,
                attachmentKey: lesson.attachmentKey, attachmentUrl: lesson.attachmentUrl }]
            : []) : []));
    }
    if (target) {
      resourceRefreshTarget.current = target;
      setResourceRefreshNeeded(true);
    }
    courseSaveBusy.current = true;
    setCourseSavePending(true);
    setSecuringResources(activating);
    try {
      await saveCourse.mutateAsync(snapshot);
    } catch {
      // The mutation reports the failure; keep every draft field for review.
      if (activating && snapshot.id) {
        if (previousObligation) unverifiedCourseResources.current.set(snapshot.id, previousObligation);
        else unverifiedCourseResources.current.delete(snapshot.id);
      }
      if (target && resourceRefreshTarget.current === target) {
        resourceRefreshTarget.current = previousTarget;
        setResourceRefreshNeeded(!!previousTarget);
      }
    } finally {
      courseSaveBusy.current = false;
      setCourseSavePending(false);
      setSecuringResources(false);
    }
  }
  async function retryLessonResourceRefresh() {
    const target = resourceRefreshTarget.current;
    if (!target || !isCurrentResourceDraft(target) || resourceRefreshBusy.current || courseSaveBusy.current ||
      courseEditorPending || lessonOperationBusy.current || lessonEditorPending) return;
    resourceRefreshBusy.current = true;
    setResourceRefreshPending(true);
    try {
      await refreshSavedLessonResource(target);
    } catch {
      toast.warning("The saved lesson resource could not refresh. Your draft has been kept. Try refreshing the saved resource again before saving this lesson.");
    } finally {
      resourceRefreshBusy.current = false;
      setResourceRefreshPending(false);
    }
  }
  function editModule(module: {
    id: number;
    title: string;
    summary?: string | null;
    releaseWeek?: number | null;
  }) {
    if (lessonOperationBusy.current || lessonEditorPending) return;
    setOpenModuleId(module.id);
    setEditingModuleId(module.id);
    setEditingModuleDraft({
      title: module.title,
      summary: module.summary ?? "",
      releaseWeek: module.releaseWeek ?? 0,
    });
  }
  function saveModuleEdit() {
    if (!editor || !editingModuleId || !editingModuleDraft.title.trim()) return;
    saveModule.mutate({
      id: editingModuleId,
      courseId: editor.course.id,
      title: editingModuleDraft.title,
      summary: editingModuleDraft.summary || null,
      releaseWeek: isAcceleratorCourse ? editingModuleDraft.releaseWeek : 0,
    });
  }
  function startNewLesson(moduleId: number) {
    if (lessonOperationBusy.current || lessonEditorPending) return;
    if (lessonModuleId === moduleId && editingLessonId === null) {
      setLessonNavigationRequest({ moduleId, target: "editor" });
      return;
    }
    if ((lessonModuleId !== null || editingModuleId !== null) && !confirmDiscardOpenDraft()) return;
    lessonDraftSession.current += 1;
    setOpenModuleId(moduleId);
    setEditingModuleId(null);
    setEditingLessonId(null);
    setLessonModuleId(moduleId);
    setLessonDraft(emptyLesson);
    setOriginalQuestionSignature("");
    setLessonNavigationRequest({ moduleId, target: "editor" });
  }
  function editLesson(moduleId: number, lesson: any) {
    if (lessonOperationBusy.current || lessonEditorPending) return;
    if (lessonModuleId === moduleId && editingLessonId === lesson.id) {
      setLessonNavigationRequest({ moduleId, target: "editor" });
      return;
    }
    if ((lessonModuleId !== null || editingModuleId !== null) && !confirmDiscardOpenDraft()) return;
    lessonDraftSession.current += 1;
    const obligation = courseId ? unverifiedCourseResources.current.get(courseId)
      ?.find(resource => resource.moduleId === moduleId && resource.lessonId === lesson.id) : undefined;
    const verified = courseId ? verifiedCourseEditors.current.get(courseId) : undefined;
    const staleResource = verified?.staleResources.find(resource => resource.moduleId === moduleId && resource.lessonId === lesson.id &&
      resource.attachmentKey === lesson.attachmentKey && resource.attachmentUrl === lesson.attachmentUrl);
    const freshLesson = staleResource ? verified?.editor.modules
      .find(module => module.id === moduleId && module.courseId === courseId)
      ?.lessons.find(saved => saved.id === lesson.id && saved.moduleId === moduleId) : undefined;
    // Only a forced, verified full editor result can supersede stale query metadata.
    if (!obligation && freshLesson) lesson = freshLesson;
    resourceRefreshTarget.current = obligation ? Object.freeze({ ...obligation, session: lessonDraftSession.current }) : null;
    setResourceRefreshNeeded(!!obligation);
    setOpenModuleId(moduleId);
    setEditingModuleId(null);
    setLessonModuleId(moduleId);
    setEditingLessonId(lesson.id);
    const questions = lesson.questions.map((q: any) => ({
      id: q.id,
      prompt: q.prompt,
      questionType: q.questionType ?? "multiple_choice",
      answerOptions: Array.isArray(q.answerOptions) ? q.answerOptions : [],
      correctAnswerIndex: q.correctAnswerIndex ?? 0,
      maxWords: q.maxWords ?? 250,
      allowPaste: q.allowPaste === true,
      explanation: q.explanation ?? "",
    }));
    setLessonDraft({
      title: lesson.title,
      summary: lesson.summary ?? "",
      contentHtml: lesson.contentHtml ?? "",
      videoUrl: lesson.videoUrl ?? "",
      videoTranscript: lesson.videoTranscript ?? "",
      attachmentUrl: lesson.attachmentUrl ?? "",
      attachmentKey: lesson.attachmentKey ?? "",
      attachmentName: lesson.attachmentName ?? "",
      embedPdf: lesson.embedPdf === true,
      estimatedMinutes: lesson.estimatedMinutes ?? 5,
      isRequired: lesson.isRequired,
      requiresAcknowledgement: lesson.requiresAcknowledgement,
      requiresAssessment: lesson.requiresAssessment,
      assessmentMode: lesson.assessmentMode ?? "quiz",
      assessmentTemplateKey: lesson.assessmentTemplateKey ?? "",
      assessmentTemplateName: lesson.assessmentTemplateName ?? "",
      assessmentTemplateMimeType: lesson.assessmentTemplateMimeType ?? "",
      assessmentTemplateSize: lesson.assessmentTemplateSize ?? 0,
      assessmentPassMark: lesson.assessmentPassMark ?? 90,
      questions,
    });
    setOriginalQuestionSignature(academyQuestionDraftSignature(questions));
    setLessonNavigationRequest({ moduleId, target: "editor" });
  }
  function returnToModuleLessons(moduleId: number) {
    lessonDraftSession.current += 1;
    setOpenModuleId(moduleId);
    setEditingLessonId(null);
    setLessonModuleId(null);
    setLessonDraft(emptyLesson);
    setOriginalQuestionSignature("");
    setLessonNavigationRequest({ moduleId, target: "lessons" });
  }
  function cancelLessonEdit() {
    if (lessonModuleId === null || !confirmDiscardOpenDraft()) return;
    returnToModuleLessons(lessonModuleId);
  }
  async function submitLesson() {
    if (!lessonModuleId || courseSaveBusy.current || courseEditorPending || resourceRefreshBusy.current ||
      lessonOperationBusy.current || lessonEditorPending || hasUncheckedResource()) return;
    const moduleId = lessonModuleId;
    const session = lessonDraftSession.current;
    const lessonIdBeforeSave = editingLessonId;
    // Keep this operation's data independent of subsequent renders or drafts.
    const snapshot = {
      ...lessonDraft,
      questions: lessonDraft.questions.map(question => ({
        ...question,
        answerOptions: [...question.answerOptions],
      })),
    };
    const shouldReplaceQuestions = snapshot.requiresAssessment && snapshot.assessmentMode === "quiz" && (
      lessonIdBeforeSave === null
      || originalQuestionSignature !== academyQuestionDraftSignature(snapshot.questions)
    );
    lessonOperationBusy.current = true;
    setLessonOperationPending(true);
    try {
      const result = await saveLesson.mutateAsync({
        id: lessonIdBeforeSave ?? undefined,
        moduleId,
        ...snapshot,
        summary: snapshot.summary || null,
        contentHtml: snapshot.contentHtml || null,
        videoUrl: snapshot.videoUrl || null,
        videoTranscript: snapshot.videoTranscript || null,
        attachmentUrl: snapshot.attachmentUrl || null,
        attachmentKey: snapshot.attachmentKey || null,
        attachmentName: snapshot.attachmentName || null,
        assessmentTemplateKey: snapshot.assessmentMode === "document_upload" ? snapshot.assessmentTemplateKey || null : null,
        assessmentTemplateName: snapshot.assessmentMode === "document_upload" ? snapshot.assessmentTemplateName || null : null,
        assessmentTemplateMimeType: snapshot.assessmentMode === "document_upload" ? snapshot.assessmentTemplateMimeType || null : null,
        assessmentTemplateSize: snapshot.assessmentMode === "document_upload" ? snapshot.assessmentTemplateSize || null : null,
      });
      const lessonId = Number(result.id);
      if (!Number.isSafeInteger(lessonId) || lessonId < 1) {
        toast.error("The lesson was not assigned a valid ID. Please refresh before trying again.");
        return;
      }
      // A question-save failure must leave a new lesson retryable, not create it twice.
      if (session === lessonDraftSession.current) setEditingLessonId(lessonId);
      if (shouldReplaceQuestions)
        await replaceQuestions.mutateAsync({
          lessonId,
          questions: snapshot.questions.map(question => ({
            ...question,
            allowPaste: question.questionType === "free_text" && question.allowPaste === true,
          })),
        });
      toast.success("Lesson saved");
      if (session === lessonDraftSession.current) returnToModuleLessons(moduleId);
      invalidateAcademy();
    } catch {
      // Mutation onError reports the error; retain the draft for a retry.
    } finally {
      lessonOperationBusy.current = false;
      setLessonOperationPending(false);
    }
  }
  async function handleAttachment(file: File | undefined) {
    if (!file || lessonModuleId === null || courseSaveBusy.current || courseEditorPending || resourceRefreshBusy.current || lessonOperationBusy.current || lessonEditorPending) return;
    const owningCourseId = editor?.course.id;
    if (typeof owningCourseId !== "number" || !Number.isSafeInteger(owningCourseId) || owningCourseId <= 0 || owningCourseId !== courseId) {
      toast.error("Save and select the owning course before uploading a lesson resource.");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast.error("Attachments must be under 10 MB");
      return;
    }
    const extensionMimes = {
      pdf: "application/pdf",
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      txt: "text/plain",
      csv: "text/csv",
    } as const;
    const extension = file.name.toLowerCase().split(".").pop() as keyof typeof extensionMimes;
    const mimeType = file.type || extensionMimes[extension] || "";
    if (!(Object.values(extensionMimes) as readonly string[]).includes(mimeType)) {
      toast.error("Choose PDF, DOCX, XLSX, TXT or CSV.");
      return;
    }
    const session = lessonDraftSession.current;
    // Lock synchronously: FileReader begins before mutation pending state exists.
    lessonOperationBusy.current = true;
    setReadingAttachment(true);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
        reader.onerror = () => reject(new Error("The file could not be read."));
        reader.onabort = () => reject(new Error("The file read was cancelled."));
        reader.readAsDataURL(file);
      });
      if (session !== lessonDraftSession.current) return;
      const stored = await uploadAttachment.mutateAsync({
        courseId: owningCourseId,
        fileName: file.name,
        fileBase64: base64,
        mimeType: mimeType as (typeof extensionMimes)[keyof typeof extensionMimes],
      });
      if (session !== lessonDraftSession.current) return;
      setLessonDraft(current => session === lessonDraftSession.current ? {
        ...current,
        attachmentUrl: stored.url,
        attachmentKey: stored.key,
        attachmentName: stored.name,
        embedPdf: false,
      } : current);
      toast.success("Resource uploaded");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Resource upload failed. The existing resource is unchanged.");
    } finally {
      lessonOperationBusy.current = false;
      setReadingAttachment(false);
    }
  }
  async function handleDocumentAssessmentTemplate(file: File | undefined) {
    if (!file || lessonModuleId === null || lessonOperationBusy.current || lessonEditorPending) return;
    if (file.size > 10 * 1024 * 1024) {
      toast.error("Assessment templates must be under 10 MB");
      return;
    }
    const allowed = [
      "application/pdf",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ];
    if (!allowed.includes(file.type)) {
      toast.error("Assessment templates must be a PDF, Word document or Excel workbook");
      return;
    }
    const session = lessonDraftSession.current;
    lessonOperationBusy.current = true;
    setReadingAttachment(true);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
        reader.onerror = () => reject(new Error("The file could not be read."));
        reader.onabort = () => reject(new Error("The file read was cancelled."));
        reader.readAsDataURL(file);
      });
      if (session !== lessonDraftSession.current) return;
      const stored = await uploadDocumentAssessmentTemplate.mutateAsync({
        fileName: file.name,
        fileBase64: base64,
        mimeType: file.type as "application/pdf" | "application/vnd.openxmlformats-officedocument.wordprocessingml.document" | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      if (session !== lessonDraftSession.current) return;
      setLessonDraft(current => ({
        ...current,
        assessmentTemplateKey: stored.key,
        assessmentTemplateName: stored.name,
        assessmentTemplateMimeType: stored.mimeType,
        assessmentTemplateSize: stored.size,
      }));
      toast.success("Private assessment template uploaded. Save the lesson to attach it.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Template upload failed. The existing template is unchanged.");
    } finally {
      lessonOperationBusy.current = false;
      setReadingAttachment(false);
    }
  }
  async function handleQuizCsvImport(file: File | undefined) {
    if (!file || !editingLessonId) return;
    if (file.size > 500_000) {
      toast.error("Quiz CSV files must be under 500 KB");
      return;
    }
    const csvText = await file.text();
    const result = await importMultipleChoiceQuestions.mutateAsync({
      lessonId: editingLessonId,
      csvText,
    });
    toast.success(
      `${result.imported} quiz ${result.imported === 1 ? "question" : "questions"} imported`
    );
    setEditingLessonId(null);
    setLessonModuleId(null);
    setLessonDraft(emptyLesson);
    invalidateAcademy();
  }
  function moveModule(moduleId: number, direction: -1 | 1) {
    if (!editor) return;
    const ids = orderedModules.map(module => module.id);
    const index = ids.indexOf(moduleId);
    const next = index + direction;
    if (next < 0 || next >= ids.length) return;
    [ids[index], ids[next]] = [ids[next], ids[index]];
    reorderModules.mutate({ courseId: editor.course.id, moduleIds: ids });
  }
  function moveLesson(module: any, lessonId: number, direction: -1 | 1) {
    const ids = module.lessons.map((lesson: any) => lesson.id);
    const index = ids.indexOf(lessonId);
    const next = index + direction;
    if (next < 0 || next >= ids.length) return;
    [ids[index], ids[next]] = [ids[next], ids[index]];
    reorderLessons.mutate({ moduleId: module.id, lessonIds: ids });
  }
  if (coursesLoading)
    return (
      <div className="space-y-5 animate-pulse">
        <div className="h-24 rounded-2xl bg-muted" />
        <div className="h-[500px] rounded-2xl bg-muted" />
      </div>
    );

  return (
    <fieldset
      className="portal-page mx-auto min-w-0 max-w-7xl space-y-6"
      disabled={courseEditorPending}
      aria-busy={courseEditorPending}
      onClickCapture={event => {
        if (courseSaveBusy.current || resourceRefreshBusy.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onChangeCapture={event => {
        if (courseSaveBusy.current || resourceRefreshBusy.current) event.stopPropagation();
      }}
    >
      <header className="min-w-0 portal-page-header portal-panel rounded-2xl border border-border bg-card   p-6 text-foreground shadow-sm md:p-8">
        <div className="min-w-0 flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="min-w-0 flex items-center gap-2 text-sm font-semibold text-primary">
              <GraduationCap size={18} /> Academy Manager
            </div>
            <h1 className="mt-2 text-3xl font-bold tracking-tight">
              Build learning your way.
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
              Create, order, publish and maintain Academy courses, modules,
              lessons, resources, videos and knowledge checks.
            </p>
          </div>
          <div className="min-w-0 portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
            <Button
              variant="outline"
              disabled={!courses.some(course => course.id === courseId && course.status === "published")}
              onClick={() => {
                if (!courses.some(course => course.id === courseId && course.status === "published")) return;
                if (!confirmDiscardOpenDraft()) return;
                navigate(`/admin/academy/insights?enrolCourseId=${courseId}`);
              }}
            >
              <UsersRound className="mr-2" size={17} /> Enrol agent
            </Button>
            <Button
              variant="outline"
              className="break-words max-w-full whitespace-normal h-auto min-h-9 border-border bg-secondary text-foreground hover:bg-secondary hover:text-foreground"
              onClick={() => {
                if (!confirmDiscardOpenDraft()) return;
                setViewMode("agent");
                navigate("/academy");
              }}
            >
              <Eye className="mr-2" size={17} /> Preview as agent
            </Button>
            <Button
              onClick={createCourse}
              className="break-words max-w-full whitespace-normal h-auto min-h-9 bg-primary text-primary-foreground hover:bg-primary/90"
            >
              <CirclePlus className="mr-2" size={17} /> Create course
            </Button>
          </div>
        </div>
        <p className="mt-4 text-xs text-muted-foreground">
          Select a published course and use Enrol agent, or open Learners &amp; Support.
          Learner enrolment, progress, assessment review and support locks now
          live in Academy Progress &amp; Insights.
        </p>
      </header>

      <AcademyWorkspaceNav active="courses" />

      <div className="min-w-0 grid gap-6 xl:grid-cols-[260px_minmax(0,1fr)]">
        <aside className="min-w-0 portal-panel h-fit rounded-2xl border bg-card p-3 shadow-sm xl:sticky xl:top-6">
          <div className="min-w-0 flex items-center justify-between px-2 pb-3">
            <span className="text-xs font-semibold uppercase tracking-[.16em] text-muted-foreground">
              Courses
            </span>
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-bold">
              {courses.length}
            </span>
          </div>
          <div className="space-y-1">
            {courses.map(course => (
              <button
                type="button"
                key={course.id}
                onClick={() => {
                  if (course.id === courseId) return;
                  if (!confirmDiscardOpenDraft()) return;
                  lessonDraftSession.current += 1;
                  setIsCreatingCourse(false);
                  setCourseId(course.id);
                  setOpenModuleId(null);
                  setEditingModuleId(null);
                  setEditingLessonId(null);
                  setLessonModuleId(null);
                }}
                className={`w-full rounded-xl px-3 py-3 text-left transition ${course.id === courseId ? "bg-secondary" : "hover:bg-muted"}`}
              >
                <div className="min-w-0 flex items-start justify-between gap-2">
                  <span className="font-semibold leading-5">
                    {course.title}
                  </span>
                  {course.isCoreAcademy && (
                    <ShieldCheck className="shrink-0 text-primary" size={15} />
                  )}
                </div>
                <div className="min-w-0 mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-semibold ${course.status === "published" ? "bg-emerald-100 text-emerald-700" : course.status === "archived" ? "bg-muted text-muted-foreground" : "bg-amber-100 text-amber-700"}`}
                  >
                    {course.status}
                  </span>
                  <span>
                    {course.completionCount}/{course.enrolmentCount} complete
                  </span>
                </div>
              </button>
            ))}
          </div>
          {!courses.length && (
            <div className="p-3 text-sm text-muted-foreground">
              Create your first course to start building a content-ready
              Academy.
            </div>
          )}
        </aside>

        <main className="min-w-0 space-y-6">
          {!courseId ? (
            <CourseSetup
              draft={courseDraft}
              setDraft={next => { if (!courseSaveBusy.current) setCourseDraft(next); }}
              onSave={saveCourseDraft}
              isSaving={courseEditorPending}
            />
          ) : editorLoading ? (
            <div className="h-96 rounded-2xl bg-muted animate-pulse" />
          ) : !editor ? (
            <section className="rounded-2xl border border-amber-200 bg-amber-50/60 p-6 shadow-sm">
              <div className="min-w-0 portal-action-row flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[.16em] text-amber-800">
                    Course editor unavailable
                  </p>
                  <h2 className="mt-1 text-xl font-bold text-foreground">
                    We could not load this course’s lessons.
                  </h2>
                  <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
                    No Academy content has been changed. Try again; if the
                    problem continues, the technical detail below will help the
                    support team resolve it.
                  </p>
                  {editorError?.message && (
                    <p className="mt-3 rounded-lg border border-amber-200 bg-background/80 px-3 py-2 font-mono text-xs leading-5 text-muted-foreground">
                      {editorError.message}
                    </p>
                  )}
                </div>
                <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                  variant="outline"
                  onClick={() => void refetchEditor()}
                  disabled={editorRefetching}
                >
                  <RefreshCw
                    className={`mr-2 size-4 ${editorRefetching ? "animate-spin" : ""}`}
                  />
                  {editorRefetching ? "Retrying…" : "Retry"}
                </Button>
              </div>
            </section>
          ) : (
            <>
              <section className="min-w-0 portal-panel rounded-2xl border bg-card p-5 shadow-sm">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[.16em] text-muted-foreground">
                    Curriculum
                  </p>
                  <h2 className="mt-1 text-xl font-bold">
                    Modules and lessons
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Use the arrows to set the learning order. Nothing appears to
                    agents until the course is published.
                  </p>
                  {isFirstClassCourse && <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-sm text-amber-950">
                    Reordering modules changes their weekly release order for enrolled learners. Week 1 is available at enrolment, then one module every seven days.
                  </p>}
                </div>
                <label className="min-w-0 mt-3 inline-flex items-center gap-2 text-sm text-muted-foreground">
                  <Checkbox checked={showArchivedLessons} onCheckedChange={checked => setShowArchivedLessons(checked === true)} />
                  Show archived lessons
                </label>
                <div className="mt-5 rounded-xl border bg-muted/20 p-4">
                  <p className="text-sm font-semibold">Add module</p>
                  <div className="min-w-0 mt-3 grid gap-2 md:grid-cols-[1fr_1.4fr_180px_auto]">
                    <Input
                      placeholder="e.g. Welcome to JLT"
                      value={moduleTitle}
                      onChange={e => setModuleTitle(e.target.value)}
                    />
                    <Input
                      placeholder="Optional summary"
                      value={moduleSummary}
                      onChange={e => setModuleSummary(e.target.value)}
                    />
                    {isAcceleratorCourse && (
                      <select
                        aria-label="Accelerator release week"
                        className="h-10 rounded-md border bg-background px-3 text-sm"
                        value={moduleReleaseWeek}
                        onChange={event => setModuleReleaseWeek(Number(event.target.value))}
                      >
                        <option value={0}>Introduction — immediate</option>
                        {Array.from({ length: 8 }, (_, index) => <option key={index + 1} value={index + 1}>Week {index + 1} — Friday</option>)}
                      </select>
                    )}
                    <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                      disabled={!moduleTitle.trim() || saveModule.isPending}
                      onClick={() =>
                        saveModule.mutate({
                          courseId: editor.course.id,
                          title: moduleTitle,
                          summary: moduleSummary || null,
                          releaseWeek: isAcceleratorCourse ? moduleReleaseWeek : 0,
                        })
                      }
                    >
                      <Plus className="mr-1" size={16} />
                      Add
                    </Button>
                  </div>
                </div>
                <div className="mt-5 space-y-4">
                  {orderedModules.map((module, index) => {
                    // Keep the current draft visible while browsing another module.
                    const isOpen = openModuleId === module.id || lessonModuleId === module.id;
                    const activeLessons = module.lessons.filter(lesson => !isLessonArchived(lesson));
                    const lessonCountLabel = `${activeLessons.length} lesson${activeLessons.length === 1 ? "" : "s"}`;
                    const videoLessonCount = module.lessons.filter(
                      (lesson: any) => !isLessonArchived(lesson) && Boolean(lesson.videoUrl?.trim())
                    ).length;
                    return (
                      <section
                        key={module.id}
                        className="overflow-hidden rounded-xl border"
                      >
                        <div className="min-w-0 flex flex-wrap items-center justify-between gap-3 bg-muted/35 px-4 py-3">
                          <button
                            type="button"
                            className="flex min-w-0 flex-1 items-center gap-3 text-left"
                            aria-expanded={isOpen}
                            aria-controls={`academy-module-${module.id}`}
                            onClick={() => {
                              if (lessonModuleId === module.id) {
                                setLessonNavigationRequest({ moduleId: module.id, target: "editor" });
                                return;
                              }
                              setOpenModuleId(current =>
                                current === module.id ? null : module.id
                              );
                            }}
                          >
                            <ChevronRight
                              className={`shrink-0 text-muted-foreground transition-transform duration-200 ${isOpen ? "rotate-90" : ""}`}
                              size={18}
                            />
                            <div className="min-w-0">
                              <p className="font-semibold">
                                {index + 1}. {module.title}
                              </p>
                              <div className="min-w-0 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                                {isFirstClassCourse && <span className="font-semibold text-primary">Week {index + 1}{index === 0 ? " · available at enrolment" : " · weekly release"}</span>}
                                {isAcceleratorCourse && <span className="font-semibold text-violet-700">{module.releaseWeek ? `Week ${module.releaseWeek} · Friday release` : "Introduction · immediate"}</span>}
                                <span>
                                  {module.summary || lessonCountLabel}
                                  {module.summary
                                    ? ` · ${lessonCountLabel}`
                                    : ""}
                                </span>
                                {videoLessonCount > 0 && (
                                  <span className="inline-flex items-center gap-1 font-medium text-violet-700">
                                    <Video size={13} aria-hidden="true" />
                                    {videoLessonCount} video
                                    {videoLessonCount === 1 ? "" : "s"}
                                  </span>
                                )}
                              </div>
                            </div>
                          </button>
                          <div className="min-w-0 portal-action-row flex flex-wrap items-center gap-1 flex-col items-stretch sm:flex-row sm:items-center">
                            <Button
                              variant="ghost"
                              size="icon"
                              title="Edit module name or summary"
                              onClick={() => editModule(module)}
                            >
                              <Pencil size={16} />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              title="Move module up"
                              disabled={!index}
                              onClick={() => moveModule(module.id, -1)}
                            >
                              <ArrowUp size={16} />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              title="Move module down"
                              disabled={index === orderedModules.length - 1}
                              onClick={() => moveModule(module.id, 1)}
                            >
                              <ArrowDown size={16} />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="text-destructive"
                              title="Delete module"
                              disabled={lessonEditorPending || lessonModuleId === module.id}
                              onClick={() =>
                                window.confirm(
                                  `Delete ${module.title} and all its lessons?`
                                ) &&
                                deleteModule.mutate({ moduleId: module.id })
                              }
                            >
                              <Trash2 size={16} />
                            </Button>
                          </div>
                        </div>
                        {isOpen && (
                          <div
                            id={`academy-module-${module.id}`}
                            className="border-t"
                          >
                            {editingModuleId === module.id && (
                              <div className="border-b bg-muted/15 p-4">
                                <div className="min-w-0 grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_180px_auto_auto]">
                                  <Input
                                    aria-label="Module name"
                                    value={editingModuleDraft.title}
                                    onChange={event =>
                                      setEditingModuleDraft({
                                        ...editingModuleDraft,
                                        title: event.target.value,
                                      })
                                    }
                                  />
                                  <Input
                                    aria-label="Module summary"
                                    value={editingModuleDraft.summary}
                                    placeholder="Optional summary"
                                    onChange={event =>
                                      setEditingModuleDraft({
                                        ...editingModuleDraft,
                                        summary: event.target.value,
                                      })
                                    }
                                  />
                                  {isAcceleratorCourse && <select
                                    aria-label="Module release week"
                                    className="h-10 rounded-md border bg-background px-3 text-sm"
                                    value={editingModuleDraft.releaseWeek}
                                    onChange={event => setEditingModuleDraft({ ...editingModuleDraft, releaseWeek: Number(event.target.value) })}
                                  >
                                    <option value={0}>Introduction — immediate</option>
                                    {Array.from({ length: 8 }, (_, index) => <option key={index + 1} value={index + 1}>Week {index + 1}</option>)}
                                  </select>}
                                  <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                                    size="sm"
                                    disabled={
                                      !editingModuleDraft.title.trim() ||
                                      saveModule.isPending
                                    }
                                    onClick={saveModuleEdit}
                                  >
                                    Save
                                  </Button>
                                  <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setEditingModuleId(null)}
                                  >
                                    Cancel
                                  </Button>
                                </div>
                                <p className="mt-2 text-xs text-muted-foreground">
                                  Update the module name or optional summary,
                                  then save.
                                </p>
                              </div>
                            )}
                            <div
                              className="divide-y scroll-mt-6 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              id={`academy-module-${module.id}-lessons`}
                              aria-label={`${module.title} lessons`}
                              tabIndex={-1}
                              ref={element => {
                                if (element) moduleLessonListRefs.current.set(module.id, element);
                                else moduleLessonListRefs.current.delete(module.id);
                              }}
                            >
                              {module.lessons.map((lesson, lessonIndex) => (showArchivedLessons || !isLessonArchived(lesson)) && (
                                <div
                                  key={lesson.id}
                                  className="min-w-0 flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center"
                                >
                                  <div className="flex min-w-0 flex-1 gap-3">
                                    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-card text-xs font-bold shadow-sm">
                                      {isLessonArchived(lesson) ? "—" : activeLessons.findIndex(active => active.id === lesson.id) + 1}
                                    </span>
                                    <div className="min-w-0">
                                      <div className="min-w-0 flex flex-wrap items-center gap-2">
                                        <p className="font-medium">
                                          {lesson.title}
                                        </p>
                                        {isLessonArchived(lesson) && (
                                          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground" title={`Archived ${formatDate(lessonArchivedAt(lesson))}`}>
                                            Archived · Hidden from agents
                                          </span>
                                        )}
                                        {lesson.videoUrl?.trim() && (
                                          <span
                                            className="inline-flex items-center gap-1 rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-xs font-semibold text-violet-800"
                                            title="An approved lesson video has been added"
                                          >
                                            <Video
                                              size={13}
                                              aria-hidden="true"
                                            />
                                            Video
                                          </span>
                                        )}
                                      </div>
                                      <p className="mt-0.5 text-xs text-muted-foreground">
                                        {lesson.estimatedMinutes} min ·{" "}
                                        {isLessonArchived(lesson)
                                          ? "Not required while archived"
                                          : lesson.isRequired
                                          ? "Required"
                                          : "Optional"}
                                        {lesson.requiresAcknowledgement
                                          ? " · Acknowledgement"
                                          : ""}
                                        {lesson.requiresAssessment
                                          ? ` · Quiz (${lesson.questions.length})`
                                          : ""}
                                      </p>
                                    </div>
                                  </div>
                                  <div className="min-w-0 portal-action-row flex flex-wrap items-center gap-1 flex-col items-stretch sm:flex-row sm:items-center">
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      title={`Move ${lesson.title} up`}
                                      disabled={!lessonIndex}
                                      onClick={() =>
                                        moveLesson(module, lesson.id, -1)
                                      }
                                    >
                                      <ArrowUp size={15} />
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      title={`Move ${lesson.title} down`}
                                      disabled={
                                        lessonIndex ===
                                        module.lessons.length - 1
                                      }
                                      onClick={() =>
                                        moveLesson(module, lesson.id, 1)
                                      }
                                    >
                                      <ArrowDown size={15} />
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      title="Edit lesson name and content"
                                      disabled={lessonEditorPending}
                                      onClick={() =>
                                        editLesson(module.id, lesson)
                                      }
                                    >
                                      <Pencil size={15} />
                                    </Button>
                                    <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                                      variant="ghost"
                                      size="sm"
                                      title={isLessonArchived(lesson) ? `Restore ${lesson.title} for agents` : `Archive ${lesson.title} — hide from agents, retain staff history`}
                                      disabled={lessonArchivePending || setLessonArchived.isPending || deleteLesson.isPending}
                                      onClick={() => void changeLessonArchived(lesson)}
                                    >
                                      {isLessonArchived(lesson) ? <RefreshCw className="mr-1" size={15} aria-hidden="true" /> : <Archive className="mr-1" size={15} aria-hidden="true" />}
                                      {isLessonArchived(lesson) ? "Restore" : "Archive"}
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      className="text-destructive"
                                      title={`Delete ${lesson.title} permanently`}
                                      disabled={lessonArchivePending || deleteLesson.isPending || lessonEditorPending || editingLessonId === lesson.id}
                                      onClick={() =>
                                        window.confirm(
                                          `Delete ${lesson.title}?`
                                        ) &&
                                        deleteLesson.mutate({
                                          lessonId: lesson.id,
                                        })
                                      }
                                    >
                                      <Trash2 size={15} />
                                    </Button>
                                  </div>
                                </div>
                              ))}
                              {!(showArchivedLessons ? module.lessons.length : activeLessons.length) && (
                                <div className="px-4 py-4 text-sm text-muted-foreground">
                                  {module.lessons.length ? 'No active lessons. Turn on “Show archived lessons” to manage hidden lessons.' : "No lessons added yet."}
                                </div>
                              )}
                            </div>
                            <div className="border-t bg-muted/15 px-4 py-3">
                              <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                                variant="outline"
                                size="sm"
                                disabled={lessonEditorPending}
                                onClick={() => startNewLesson(module.id)}
                              >
                                <Plus className="mr-1" size={15} /> Add lesson
                              </Button>
                            </div>
                            {lessonModuleId === module.id && (
                              <div
                                ref={lessonEditorRef}
                                id={`academy-module-${module.id}-lesson-editor`}
                                role="region"
                                aria-label={`Lesson editor for ${module.title}`}
                                tabIndex={-1}
                                className="scroll-mt-6 border-t p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-4"
                              >
                                {resourceRefreshNeeded && hasUncheckedResource() && !courseSavePending && (
                                  <div role="status" className="mb-3 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-sm">
                                    <p>Your lesson draft has been kept. Refresh the saved resource before saving this lesson.</p>
                                    <Button variant="outline" size="sm" className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-2"
                                      disabled={courseEditorPending || lessonEditorPending}
                                      onClick={() => void retryLessonResourceRefresh()}>
                                      <RefreshCw className="mr-1 size-4" />
                                      {resourceRefreshPending ? "Refreshing saved resource…" : "Refresh saved resource"}
                                    </Button>
                                  </div>
                                )}
                                <LessonEditor
                                  draft={lessonDraft}
                                  setDraft={next => { if (!courseSaveBusy.current && !resourceRefreshBusy.current && !lessonEditorPending && !lessonOperationBusy.current) setLessonDraft(next); }}
                                  courseTitle={editor.course.title}
                                  firstClass={isFirstClassCourse}
                                  editing={editingLessonId !== null}
                                  lessonId={editingLessonId}
                                  onCancel={cancelLessonEdit}
                                  onSave={submitLesson}
                                  isSaving={courseEditorPending || lessonEditorPending}
                                  saveDisabled={hasUncheckedResource()}
                                  onUpload={handleAttachment}
                                  uploading={readingAttachment || uploadAttachment.isPending}
                                  resourceBusy={() => courseSaveBusy.current || resourceRefreshBusy.current || lessonOperationBusy.current || lessonEditorPending}
                                  onUploadAssessmentTemplate={handleDocumentAssessmentTemplate}
                                  uploadingAssessmentTemplate={uploadDocumentAssessmentTemplate.isPending}
                                  onImportQuizCsv={handleQuizCsvImport}
                                  importingQuizCsv={importMultipleChoiceQuestions.isPending}
                                />
                              </div>
                            )}
                          </div>
                        )}
                      </section>
                    );
                  })}
                </div>
              </section>
              <div className="space-y-5" aria-label="Course settings and milestone governance">
              <CourseSetup
                draft={courseDraft}
                setDraft={next => { if (!courseSaveBusy.current) setCourseDraft(next); }}
                onSave={saveCourseDraft}
                isSaving={courseEditorPending}
                securingResources={securingResources}
                saveDisabled={lessonEditorPending || setStatus.isPending}
                existing
                course={editor.course}
                onStatus={status =>
                  setStatus.mutate({ courseId: editor.course.id, status })
                }
                statusPending={setStatus.isPending}
              />
              <section id="notifications" className="rounded-2xl border border-violet-200 bg-violet-50/35 p-5 shadow-sm">
                <div className="min-w-0 flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-[.16em] text-violet-800">Notifications &amp; governance</p>
                    <h2 className="mt-1 text-xl font-bold">Course milestone alerts</h2>
                    <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">Create one clear route for each operational milestone. Support rules replace the built-in Support fallback for written work and three-attempt locks, so the same event is never emailed twice.</p>
                  </div>
                  <div className="rounded-xl border border-violet-200 bg-background/80 px-3 py-2 text-xs font-semibold text-violet-950">
                    {emailAlerts.filter(alert => alert.isActive).length} active rule{emailAlerts.filter(alert => alert.isActive).length === 1 ? "" : "s"}
                  </div>
                </div>
                <div className="portal-form-grid min-w-0 mt-5 grid gap-3 rounded-xl border bg-background/80 p-4 md:grid-cols-2">
                  <div>
                    <Label>Milestone</Label>
                    <select className="mt-1.5 h-10 w-full rounded-md border bg-background px-3 text-sm" value={alertDraft.eventType} onChange={event => {
                      const eventType = event.target.value as typeof alertDraft.eventType;
                      const moduleScoped = ["week_released", "module_started", "module_completed", "written_assessment_ready", "three_attempt_lock"].includes(eventType);
                      const lessonScoped = eventType === "knowledge_check_passed";
                      setAlertDraft(current => ({ ...current, eventType, moduleId: moduleScoped ? current.moduleId : "", lessonId: lessonScoped ? current.lessonId : "" }));
                    }}>
                      <option value="week_released">A weekly section is released</option>
                      <option value="module_started">A module is started</option>
                      <option value="module_completed">A module is completed</option>
                      <option value="action_submitted_for_review">A course Action needs review</option>
                      <option value="action_overdue">A course Action becomes overdue</option>
                      <option value="course_completed">The course is completed</option>
                      <option value="written_assessment_ready">Written assessment is ready to mark</option>
                      <option value="three_attempt_lock">A learner reaches the three-attempt support lock</option>
                      <option value="knowledge_check_passed">A specific knowledge check is passed</option>
                    </select>
                  </div>
                  <div>
                    <Label>{alertRequiresKnowledgeCheckScope ? "Specific knowledge check" : "Scope"}</Label>
                    {alertRequiresKnowledgeCheckScope ? <select className="mt-1.5 h-10 w-full rounded-md border bg-background px-3 text-sm" value={alertDraft.lessonId} onChange={event => setAlertDraft(current => ({ ...current, lessonId: event.target.value }))}>
                      <option value="">Choose a knowledge check…</option>
                      {editor.modules.flatMap(module => module.lessons.filter(lesson => !isLessonArchived(lesson) && lesson.requiresAssessment && (lesson.assessmentMode ?? "quiz") === "quiz").map(lesson => <option key={lesson.id} value={lesson.id}>{module.title} — {lesson.title}</option>))}
                    </select> : <select className="mt-1.5 h-10 w-full rounded-md border bg-background px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60" value={alertAllowsModuleScope ? alertDraft.moduleId : ""} disabled={!alertAllowsModuleScope} onChange={event => setAlertDraft(current => ({ ...current, moduleId: event.target.value }))}>
                      <option value="">Whole course</option>
                      {editor.modules.map(module => <option key={module.id} value={module.id}>{module.title}</option>)}
                    </select>}
                    <p className="mt-1 text-xs text-muted-foreground">{alertRequiresKnowledgeCheckScope ? "This rule sends only after every question in the selected automatic knowledge check is passed." : alertAllowsModuleScope ? "Choose a module only when the milestone needs a narrower alert." : "This milestone is course-wide, so module scope is not available."}</p>
                  </div>
                  <div>
                    <Label>Recipient</Label>
                    <select className="mt-1.5 h-10 w-full rounded-md border bg-background px-3 text-sm" value={alertDraft.recipientType} onChange={event => setAlertDraft(current => ({ ...current, recipientType: event.target.value as "support" | "custom" }))}>
                      <option value="support">JLT Support</option>
                      <option value="custom">Custom recipient</option>
                    </select>
                  </div>
                  {alertDraft.recipientType === "custom" && <div className="min-w-0 grid gap-2 sm:grid-cols-2">
                    <Input placeholder="Recipient name (optional)" value={alertDraft.recipientName} onChange={event => setAlertDraft(current => ({ ...current, recipientName: event.target.value }))} />
                    <Input placeholder="recipient@example.com" value={alertDraft.recipientEmail} onChange={event => setAlertDraft(current => ({ ...current, recipientEmail: event.target.value }))} />
                  </div>}
                </div>
                <div className="mt-4">
                  <Label>Email subject</Label>
                  <Input className="mt-1.5" value={alertDraft.subjectTemplate} onChange={event => setAlertDraft(current => ({ ...current, subjectTemplate: event.target.value }))} />
                </div>
                <div className="mt-4">
                  <Label>Email content</Label>
                  <RichEmailEditor disabled={courseEditorPending} value={alertDraft.bodyHtmlTemplate} onChange={bodyHtmlTemplate => setAlertDraft(current => ({ ...current, bodyHtmlTemplate }))} placeholder="Write the alert email…" />
                  <p className="mt-2 text-xs text-muted-foreground">Use the Academy merge fields in the template guidance for the learner, course, milestone and direct course link.</p>
                </div>
                <div className="min-w-0 portal-action-row mt-4 flex flex-wrap justify-end flex-col items-stretch sm:flex-row sm:items-center">
                  <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" disabled={saveEmailAlert.isPending || !alertDraft.subjectTemplate.trim() || !alertDraft.bodyHtmlTemplate.trim() || (alertRequiresKnowledgeCheckScope && !alertDraft.lessonId) || (alertDraft.recipientType === "custom" && !alertDraft.recipientEmail.trim())} onClick={() => saveEmailAlert.mutate({ courseId: editor.course.id, moduleId: alertAllowsModuleScope && alertDraft.moduleId ? Number(alertDraft.moduleId) : null, lessonId: alertRequiresKnowledgeCheckScope && alertDraft.lessonId ? Number(alertDraft.lessonId) : null, eventType: alertDraft.eventType, recipientType: alertDraft.recipientType, recipientEmail: alertDraft.recipientType === "custom" ? alertDraft.recipientEmail || null : null, recipientName: alertDraft.recipientType === "custom" ? alertDraft.recipientName || null : null, subjectTemplate: alertDraft.subjectTemplate, bodyHtmlTemplate: alertDraft.bodyHtmlTemplate, isActive: true })}>
                    {saveEmailAlert.isPending ? "Saving…" : "Add email alert"}
                  </Button>
                </div>
                {emailAlerts.length > 0 && <div className="mt-5 divide-y rounded-xl border bg-background/80 px-4">
                  {emailAlerts.map(alert => <div key={alert.id} className="min-w-0 flex flex-col gap-2 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="font-semibold">{alert.eventType.replaceAll("_", " ")} · {alert.recipientType === "support" ? "JLT Support" : alert.recipientEmail}</p>
                      <p className="text-xs text-muted-foreground">{alert.lessonId ? `Knowledge check #${alert.lessonId}` : alert.moduleId ? `Module #${alert.moduleId}` : "Whole course"} · {alert.isActive ? "Active" : "Switched off"}</p>
                    </div>
                    {alert.isActive && <Button size="sm" variant="outline" className="break-words max-w-full whitespace-normal h-auto min-h-9 text-destructive" onClick={() => archiveEmailAlert.mutate({ id: alert.id })}>Switch off</Button>}
                  </div>)}
                </div>}
                <div className="mt-5 rounded-xl border bg-background/70 p-4">
                  <div className="min-w-0 flex items-center justify-between gap-3">
                    <div><p className="font-semibold">Recent alert delivery</p><p className="text-xs text-muted-foreground">The most recent 100 configured-alert deliveries are retained here for operational traceability.</p></div>
                    <span className="rounded-full bg-muted px-2 py-1 text-xs font-bold">{emailAlertActivity.length}</span>
                  </div>
                  {emailAlertActivity.length ? <div className="mt-3 max-h-56 divide-y overflow-y-auto">
                    {emailAlertActivity.slice(0, 12).map(delivery => <div key={delivery.id} className="min-w-0 flex flex-col gap-1 py-2 text-xs sm:flex-row sm:items-center sm:justify-between">
                      <span className="font-semibold">{delivery.alert?.eventType?.replaceAll("_", " ") ?? "Academy alert"}</span>
                      <span className="text-muted-foreground">{delivery.recipientEmail} · {formatDateTime(delivery.sentAt)}</span>
                    </div>)}
                  </div> : <p className="mt-3 text-sm text-muted-foreground">No configured Academy alert has been delivered for this course yet.</p>}
                </div>
              </section>
              </div>
            </>
          )}
        </main>
      </div>
    </fieldset>
  );
}

function CourseSetup({
  draft,
  setDraft,
  onSave,
  isSaving,
  securingResources = false,
  saveDisabled = false,
  existing,
  course,
  onStatus,
  statusPending,
}: {
  draft: typeof emptyCourse;
  setDraft: (draft: typeof emptyCourse) => void;
  onSave: () => void;
  isSaving: boolean;
  securingResources?: boolean;
  saveDisabled?: boolean;
  existing?: boolean;
  course?: any;
  onStatus?: (status: "draft" | "published" | "archived") => void;
  statusPending?: boolean;
}) {
  return (
    <section className="min-w-0 portal-panel rounded-2xl border bg-card p-5 shadow-sm">
      <div className="min-w-0 flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[.16em] text-muted-foreground">
            {existing ? "Course settings" : "New course"}
          </p>
          <h2 className="mt-1 text-xl font-bold">
            {existing ? "Course information" : "Start with a blank course"}
          </h2>
        </div>
        {existing && (
          <div className="min-w-0 portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
            <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
              variant="outline"
              size="sm"
              disabled={isSaving || statusPending || course.status === "draft"}
              onClick={() => onStatus?.("draft")}
            >
              Draft
            </Button>
            <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
              size="sm"
              disabled={isSaving || statusPending || course.status === "published"}
              onClick={() => onStatus?.("published")}
            >
              Publish
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="break-words max-w-full whitespace-normal h-auto min-h-9 text-destructive"
              disabled={isSaving || statusPending || course.status === "archived"}
              onClick={() => onStatus?.("archived")}
            >
              <Archive className="mr-1" size={14} /> Archive
            </Button>
          </div>
        )}
      </div>
      <div className="min-w-0 mt-5 grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(260px,.8fr)]">
        <div className="min-w-0 space-y-4" aria-label="Course identity">
        <div>
          <Label>Course name</Label>
          <Input
            className="mt-1.5"
            placeholder="e.g. JLT Academy"
            disabled={isSaving}
            value={draft.title}
            onChange={e => setDraft({ ...draft, title: e.target.value })}
          />
        </div>
        <div>
          <Label>Short description</Label>
          <Textarea
            className="mt-1.5"
            placeholder="Explain the course outcome in clear practical language."
            disabled={isSaving}
            value={draft.summary}
            onChange={e => setDraft({ ...draft, summary: e.target.value })}
          />
        </div>
        </div>
        <div className="portal-form-grid min-w-0 grid gap-4 rounded-xl border bg-muted/15 p-4" aria-label="Course pathway and release rules">
          <div>
            <Label>Estimated total minutes</Label>
            <Input
              className="mt-1.5"
              type="number"
              min="0"
              disabled={isSaving}
              value={draft.estimatedMinutes}
              onChange={e =>
                setDraft({
                  ...draft,
                  estimatedMinutes: Number(e.target.value) || 0,
                })
              }
            />
          </div>
          <label className="min-w-0 mt-6 flex cursor-pointer items-start gap-2 rounded-lg border bg-muted/20 p-3 text-sm">
            <Checkbox
              checked={draft.isCoreAcademy}
              aria-label="Core JLT Academy pathway"
              disabled={isSaving}
              onCheckedChange={checked => {
                if (isSaving) return;
                setDraft({ ...draft, isCoreAcademy: checked === true, ...(checked === true ? { isAcceleratorJourney: false, isFirstClassTraining: false } : {}) });
              }}
            />
            <span>
              <span className="font-semibold">
                This is the core JLT Academy pathway
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                When an approved agent completes it, their CRM training stage
                moves to Agent Accelerator.
              </span>
            </span>
          </label>
          <label className="min-w-0 flex cursor-pointer items-start gap-2 rounded-lg border border-violet-200 bg-violet-50/60 p-3 text-sm">
            <Checkbox
              checked={draft.isAcceleratorJourney}
              aria-label="Agent Accelerator journey"
              disabled={isSaving}
              onCheckedChange={checked => {
                if (isSaving) return;
                setDraft({ ...draft, isAcceleratorJourney: checked === true, ...(checked === true ? { isCoreAcademy: false, isFirstClassTraining: false } : {}) });
              }}
            />
            <span>
              <span className="font-semibold">Agent Accelerator: eight-week Friday journey</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Introduction modules are immediate. Modules tagged Week 1–8 unlock at 9am UK time on each learner&apos;s own Friday schedule after they enter Accelerator.
              </span>
            </span>
          </label>
          <div className="min-w-0 flex items-start justify-between gap-4 rounded-lg border bg-muted/20 p-3 text-sm">
            <div>
              <Label htmlFor="academy-first-class-training" className="font-semibold">First Class training</Label>
              <p id="academy-first-class-training-description" className="mt-0.5 text-xs leading-5 text-muted-foreground">
                First Class members only. First module available at enrolment, then one module every seven days.
                {existing && " Existing uploaded teaching resources are secured automatically when you save."}
              </p>
            </div>
            <Switch
              id="academy-first-class-training"
              aria-label="First Class training"
              aria-describedby="academy-first-class-training-description"
              checked={draft.isFirstClassTraining}
              disabled={isSaving}
              onCheckedChange={checked => {
                if (isSaving) return;
                setDraft({ ...draft, isFirstClassTraining: checked, ...(checked ? { isCoreAcademy: false, isAcceleratorJourney: false } : {}) });
              }}
            />
          </div>
        </div>
      </div>
      <div className="min-w-0 portal-action-row mt-5 flex flex-wrap justify-end flex-col items-stretch sm:flex-row sm:items-center">
        <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" disabled={!draft.title.trim() || isSaving || saveDisabled} onClick={onSave}>
          {isSaving
            ? securingResources ? "Securing resources…" : "Saving..."
            : existing ? "Save course" : "Create course"}
        </Button>
      </div>
    </section>
  );
}

function LessonEditor({
  draft,
  setDraft,
  firstClass,
  editing,
  lessonId,
  onCancel,
  onSave,
  isSaving,
  saveDisabled = false,
  onUpload,
  uploading,
  resourceBusy,
  onUploadAssessmentTemplate,
  uploadingAssessmentTemplate,
  onImportQuizCsv,
  importingQuizCsv,
}: {
  draft: typeof emptyLesson;
  setDraft: (next: typeof emptyLesson) => void;
  courseTitle: string;
  firstClass: boolean;
  editing: boolean;
  lessonId: number | null;
  onCancel: () => void;
  onSave: () => void;
  isSaving: boolean;
  saveDisabled?: boolean;
  onUpload: (file: File | undefined) => void;
  uploading: boolean;
  resourceBusy: () => boolean;
  onUploadAssessmentTemplate: (file: File | undefined) => void;
  uploadingAssessmentTemplate: boolean;
  onImportQuizCsv: (file: File | undefined) => void;
  importingQuizCsv: boolean;
}) {
  const [formatSummary, setFormatSummary] = useState<string | null>(null);
  const updateQuestion = (index: number, patch: Partial<DraftQuestion>) =>
    setDraft({
      ...draft,
      questions: draft.questions.map((question, questionIndex) =>
        questionIndex === index ? { ...question, ...patch } : question
      ),
    });
  const smartFormatCurrentContent = () => {
    if (!draft.contentHtml.trim()) return;
    const formatted = plainTextToLessonHtml(
      lessonHtmlToPlainText(draft.contentHtml)
    );
    const headings = (formatted.match(/<h2>/g) ?? []).length;
    const bullets = (formatted.match(/<li>/g) ?? []).length;
    const summary = `Formatted ${headings} heading${headings === 1 ? "" : "s"} and ${bullets} bullet point${bullets === 1 ? "" : "s"}.`;
    setDraft({ ...draft, contentHtml: formatted });
    setFormatSummary(summary);
    toast.success(summary);
  };
  return (
    <section className="min-w-0 portal-panel rounded-2xl border-2 border-border bg-card p-5 shadow-sm">
      <div className="min-w-0 portal-action-row flex flex-wrap items-center justify-between gap-3 flex-col items-stretch sm:flex-row sm:items-center">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[.16em] text-muted-foreground">
            {editing ? "Edit lesson" : "New lesson"}
          </p>
          <h2 className="mt-1 text-xl font-bold">
            {editing ? draft.title : "Build a lesson"}
          </h2>
        </div>
        <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" variant="ghost" disabled={isSaving} onClick={onCancel}>
          <ArrowLeft className="mr-1" size={16} /> Back to lessons
        </Button>
      </div>
      <fieldset disabled={isSaving} className="mt-5 min-w-0 space-y-5">
        <div className="min-w-0 grid gap-4 md:grid-cols-[1fr_150px]">
          <div>
            <Label>Lesson title</Label>
            <Input
              className="mt-1.5"
              value={draft.title}
              placeholder="e.g. How the JLT booking workflow works"
              onChange={e => setDraft({ ...draft, title: e.target.value })}
            />
          </div>
          <div>
            <Label>Estimated minutes</Label>
            <Input
              className="mt-1.5"
              type="number"
              min="1"
              value={draft.estimatedMinutes}
              onChange={e =>
                setDraft({
                  ...draft,
                  estimatedMinutes: Number(e.target.value) || 1,
                })
              }
            />
          </div>
        </div>
        <div>
          <Label>Lesson summary</Label>
          <Input
            className="mt-1.5"
            value={draft.summary}
            placeholder="A short introduction shown before the lesson."
            onChange={e => setDraft({ ...draft, summary: e.target.value })}
          />
        </div>
        <div>
          <div className="min-w-0 portal-action-row flex flex-wrap items-center justify-between gap-2 flex-col items-stretch sm:flex-row sm:items-center">
            <div>
              <Label>Lesson content</Label>
              <p className="mt-1 text-xs text-muted-foreground">
                Paste directly from your source to keep headings, bold, italics,
                underline, bullets, numbered lists, links and tables. Unsafe or
                email-only styling is cleaned automatically. Video and downloads
                stay separate.
              </p>
            </div>
            <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
              type="button"
              size="sm"
              variant="outline"
              disabled={!draft.contentHtml.trim()}
              onClick={smartFormatCurrentContent}
            >
              Smart format pasted text
            </Button>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Use this once for text already pasted as plain lines; it turns
            recognisable headings and lists into structured lesson content.
          </p>
          {formatSummary && (
            <p
              className="mt-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800"
              role="status"
            >
              {formatSummary} The preview below has been updated; save the
              lesson when you are happy with it.
            </p>
          )}
          <RichEmailEditor
            className="mt-2"
            disabled={isSaving}
            restrictedAcademy={firstClass}
            value={draft.contentHtml}
            onChange={contentHtml => {
              setDraft({ ...draft, contentHtml });
              setFormatSummary(null);
            }}
            placeholder="Write the practical guidance for this lesson…"
            preserveClipboardFormatting
          />
        </div>
        <div className="portal-form-grid min-w-0 grid gap-4 md:grid-cols-2">
          <div>
            <Label>Approved video link</Label>
            <Input
              className="mt-1.5"
              value={draft.videoUrl}
              placeholder="Paste a Loom or YouTube HTTPS video link"
              onChange={e => setDraft({ ...draft, videoUrl: e.target.value })}
            />
            <p className="mt-2 text-xs leading-5 text-muted-foreground">Loom and YouTube videos play inside the lesson. Paste a normal YouTube watch or youtu.be share link—no embed code needed. For YouTube, use Public or Unlisted visibility and allow embedding. Unlisted links are shareable, not private to the Portal.</p>
          </div>
          <div>
            <Label>Downloadable resource</Label>
            <div className="min-w-0 mt-1.5 flex gap-2">
              <Input
                value={draft.attachmentName}
                readOnly
                placeholder="No resource uploaded"
              />
              <label className="min-w-0 inline-flex shrink-0 cursor-pointer items-center rounded-md border px-3 text-sm font-medium hover:bg-muted">
                <Upload className="mr-1" size={15} />
                {uploading ? "Uploading" : "Upload"}
                <input
                  className="hidden"
                  type="file"
                  accept=".pdf,.docx,.xlsx,.txt,.csv,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/plain,text/csv"
                  disabled={isSaving}
                  aria-label="Upload lesson resource"
                  onChange={(e: ChangeEvent<HTMLInputElement>) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    onUpload(file);
                  }}
                />
              </label>
            </div>
            {draft.attachmentUrl && (
              <div className="min-w-0 portal-action-row mt-2 flex flex-wrap items-center gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                <a
                  className="inline-flex text-xs font-semibold text-primary hover:underline"
                  href={draft.attachmentUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open uploaded resource
                </a>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="break-words max-w-full whitespace-normal h-auto min-h-9  border-destructive/30 text-xs text-destructive hover:bg-destructive/5 hover:text-destructive"
                  disabled={isSaving}
                  onClick={() => {
                    if (resourceBusy()) return;
                    if (
                      !window.confirm(
                        `Remove ${draft.attachmentName || "this uploaded resource"} from this lesson?`
                      )
                    )
                      return;
                    setDraft({
                      ...draft,
                      attachmentUrl: "",
                      attachmentKey: "",
                      attachmentName: "",
                      embedPdf: false,
                    });
                    toast.info(
                      "Resource removed from this lesson draft. Save the lesson to apply the change."
                    );
                  }}
                >
                  <Trash2 className="mr-1" size={13} />
                  Remove resource
                </Button>
              </div>
            )}
            {isAcademyPdfResource(draft) && (
              <div className="mt-3 space-y-1.5">
                <label className="min-w-0 flex items-center gap-2 text-sm">
                  <Switch
                    aria-label="Display PDF inside lesson"
                    checked={draft.embedPdf}
                    disabled={isSaving}
                    onCheckedChange={embedPdf => setDraft({ ...draft, embedPdf })}
                  />
                  Display PDF inside lesson
                </label>
                <p className="text-xs text-muted-foreground">
                  Learners can read this PDF inside the lesson. Open and download remain available.
                </p>
              </div>
            )}
          </div>
        </div>
        <section className="rounded-xl border border-violet-200 bg-violet-50/45 p-4">
          <div className="min-w-0 flex flex-wrap items-start justify-between gap-2">
            <div>
              <Label htmlFor="academy-video-transcript">
                Loom transcript for JLT knowledge
              </Label>
              <p className="mt-1 max-w-3xl text-xs leading-5 text-muted-foreground">
                Private to Admin and Super Admin. Paste the Loom transcript
                exactly as provided, including timestamp lines. It is not
                visible to agents and will let the future chatbot direct them to
                precise moments in this video.
              </p>
            </div>
            <span className="rounded-full bg-violet-100 px-2 py-1 text-xs font-semibold text-violet-800">
              Private · timestamps preserved
            </span>
          </div>
          <Textarea
            id="academy-video-transcript"
            className="mt-3 min-h-56 font-mono text-xs leading-5"
            value={draft.videoTranscript}
            placeholder={"00:00 Introduction\n00:42 How to find a booking\n…"}
            onChange={event =>
              setDraft({ ...draft, videoTranscript: event.target.value })
            }
          />
          <div className="min-w-0 mt-2 flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
            <span>
              Use the transcript as a faithful searchable reference, not
              agent-facing lesson content.
            </span>
            <span>
              {draft.videoTranscript.length.toLocaleString()} characters
            </span>
          </div>
        </section>
        <div className="portal-form-grid min-w-0 grid gap-3 rounded-xl border bg-muted/15 p-4 md:grid-cols-2">
          <label className="min-w-0 flex cursor-pointer items-start gap-2 text-sm">
            <Checkbox
              checked={draft.isRequired}
              onCheckedChange={checked =>
                setDraft({ ...draft, isRequired: checked === true })
              }
            />
            <span>
              <b>Required lesson</b>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Only required lessons count towards completing the course.
              </span>
            </span>
          </label>
          <label className="min-w-0 flex cursor-pointer items-start gap-2 text-sm">
            <Checkbox
              checked={draft.requiresAcknowledgement}
              onCheckedChange={checked =>
                setDraft({
                  ...draft,
                  requiresAcknowledgement: checked === true,
                })
              }
            />
            <span>
              <b>Record acknowledgement</b>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                The agent must confirm they have read and understood it.
              </span>
            </span>
          </label>
          <label className="min-w-0 flex cursor-pointer items-start gap-2 text-sm">
            <Checkbox
              checked={draft.requiresAssessment}
              onCheckedChange={checked =>
                setDraft({ ...draft, requiresAssessment: checked === true })
              }
            />
            <span>
              <b>Add an assessment</b>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                The agent must pass the assessment before completion.
              </span>
            </span>
          </label>
          {draft.requiresAssessment && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2">
              <Label htmlFor="academy-assessment-mode">Assessment format</Label>
              <select
                id="academy-assessment-mode"
                className="mt-1.5 h-10 w-full rounded-md border bg-background px-3 text-sm"
                value={draft.assessmentMode}
                onChange={event => setDraft({
                  ...draft,
                  assessmentMode: event.target.value as "quiz" | "document_upload",
                })}
              >
                <option value="quiz">Portal quiz or written responses</option>
                <option value="document_upload">Document upload (optional template)</option>
              </select>
              <p className="mt-2 text-xs leading-5 text-emerald-800">
                {draft.assessmentMode === "document_upload"
                  ? "Learners upload their own document for staff marking. Optionally attach a private template for them to download and complete first."
                  : "Use multiple-choice and/or written questions inside the Portal."}
              </p>
              {draft.assessmentMode === "document_upload" && (
                <div className="mt-3 rounded-lg border border-emerald-300 bg-background/80 p-3">
                  <Label>Private assessment template (optional)</Label>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    PDF, Word or Excel · maximum 10 MB. The stored template and each learner submission are encrypted, and only authorised Portal users can download them.
                  </p>
                  <div className="min-w-0 mt-2 flex gap-2">
                    <Input value={draft.assessmentTemplateName} readOnly placeholder="No template — learners upload their own document" />
                    <label className="min-w-0 inline-flex shrink-0 cursor-pointer items-center rounded-md border px-3 text-sm font-medium hover:bg-muted">
                      <Upload className="mr-1" size={15} />
                      {uploadingAssessmentTemplate ? "Uploading" : "Upload"}
                      <input
                        className="hidden"
                        type="file"
                        accept=".pdf,.docx,.xlsx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                        aria-label="Upload private assessment template (optional)"
                        disabled={isSaving}
                        onChange={(event: ChangeEvent<HTMLInputElement>) => {
                          onUploadAssessmentTemplate(event.target.files?.[0]);
                          event.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                  {draft.assessmentTemplateName && <p className="mt-2 text-xs font-medium text-emerald-800">Template ready: {draft.assessmentTemplateName} · {Math.max(1, Math.round(draft.assessmentTemplateSize / 1024)).toLocaleString()} KB</p>}
                  {!draft.assessmentTemplateKey && <p className="mt-2 text-xs text-muted-foreground">No template is attached. Learners upload their own document; no download is needed.</p>}
                  {draft.assessmentTemplateKey && <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-2"
                    disabled={isSaving}
                    onClick={() => {
                      if (resourceBusy()) return;
                      if (!window.confirm("Remove the assessment template? Learners will upload their own document without downloading a template. Save the lesson to apply this change. Existing submissions and their original template snapshots are kept.")) return;
                      setDraft({ ...draft, assessmentTemplateKey: "", assessmentTemplateName: "", assessmentTemplateMimeType: "", assessmentTemplateSize: 0 });
                    }}
                  >Remove template</Button>}
                  {editing && <p className="mt-2 text-xs text-amber-800">After learner activity, you can remove the template while keeping document-upload mode. Existing submissions retain their original template snapshots. Adding or replacing a template after learner activity is blocked; use a new lesson for a revised template.</p>}
                </div>
              )}
            </div>
          )}
          {draft.requiresAssessment && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2">
              <Label htmlFor="academy-written-pass-mark">Written assessment overall pass mark</Label>
              <div className="min-w-0 mt-1.5 flex items-center gap-2">
                <Input
                  id="academy-written-pass-mark"
                  className="w-24 bg-background"
                  type="number"
                  min="1"
                  max="100"
                  value={draft.assessmentPassMark}
                  onChange={event => setDraft({
                    ...draft,
                    assessmentPassMark: Math.max(1, Math.min(100, Number(event.target.value) || 90)),
                  })}
                />
                <span className="text-sm font-semibold text-emerald-900">%</span>
              </div>
              <p className="mt-2 text-xs leading-5 text-emerald-800">
                Written assessments pass on the overall average. The default is 90%. Answers below 70% always return for a targeted resit; otherwise, if the overall result falls short, only answers below this chosen mark return. Multiple-choice questions always remain 100% mastery checks.
              </p>
            </div>
          )}
        </div>
        {draft.requiresAssessment && draft.assessmentMode === "quiz" && (
          <div className="rounded-xl border p-4">
            <div className="min-w-0 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h3 className="font-bold">Knowledge-check questions</h3>
                <p className="text-sm text-muted-foreground">
                  Multiple-choice answers score automatically. Written answers
                  are sent to the staff marking queue with feedback and
                  acknowledgement required.
                </p>
                <p className="mt-1 text-xs font-medium text-muted-foreground">
                  Up to {MAX_ACADEMY_ASSESSMENT_QUESTIONS} questions per knowledge check or final exam. CSV import is recommended for longer exams.
                </p>
                <p className="mt-2 text-xs leading-5 text-muted-foreground">
                  Saving lesson wording, resources or layout does not update these questions. Live questions can be edited: you can revise question wording and private marking guides, edit answer-option wording, and change whether agents can paste written answers. Existing results are kept. The number of questions and answer options, marked correct answers, question types, question order and word limits stay protected.
                </p>
              </div>
              <div className="min-w-0 portal-action-row flex flex-wrap items-center gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={downloadQuizCsvTemplate}
                >
                  <Download className="mr-1" size={15} /> Download CSV template
                </Button>
                {editing && lessonId ? (
                  <label className="min-w-0 inline-flex cursor-pointer items-center rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted">
                    <Upload className="mr-1" size={15} />
                    {importingQuizCsv ? "Importing..." : "Import CSV"}
                    <input
                      className="hidden"
                      type="file"
                      accept=".csv,text/csv"
                      disabled={importingQuizCsv}
                      onChange={(event: ChangeEvent<HTMLInputElement>) => {
                        onImportQuizCsv(event.target.files?.[0]);
                        event.currentTarget.value = "";
                      }}
                    />
                  </label>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    Save this lesson first to import a CSV.
                  </span>
                )}
                <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={draft.questions.length >= MAX_ACADEMY_ASSESSMENT_QUESTIONS}
                  title={draft.questions.length >= MAX_ACADEMY_ASSESSMENT_QUESTIONS ? `A knowledge check can contain up to ${MAX_ACADEMY_ASSESSMENT_QUESTIONS} questions.` : "Add a question"}
                  onClick={() =>
                    setDraft({
                      ...draft,
                      questions: [
                        ...draft.questions,
                        {
                          prompt: "",
                          questionType: "multiple_choice",
                          answerOptions: ["", ""],
                          correctAnswerIndex: 0,
                          maxWords: 250,
                          allowPaste: false,
                          explanation: "",
                        },
                      ],
                    })
                  }
                >
                  <Plus className="mr-1" size={15} /> Question
                </Button>
              </div>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              Use the template exactly as downloaded. Import adds
              multiple-choice questions to this lesson; it never overwrites
              questions already shown here. {draft.questions.length}/{MAX_ACADEMY_ASSESSMENT_QUESTIONS} questions currently in this knowledge check.
            </p>
            <div className="mt-4 space-y-4">
              {draft.questions.map((question, index) => (
                <div key={index} className="rounded-lg border bg-muted/10 p-3">
                  <div className="min-w-0 portal-action-row flex flex-wrap items-center justify-between gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                    <p className="text-sm font-semibold">
                      Question {index + 1}
                    </p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="text-destructive"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          questions: draft.questions.filter(
                            (_, questionIndex) => questionIndex !== index
                          ),
                        })
                      }
                    >
                      <Trash2 size={15} />
                    </Button>
                  </div>
                  <div className="min-w-0 mt-2 grid gap-3 md:grid-cols-[180px_minmax(0,1fr)]">
                    <div>
                      <Label>Question type</Label>
                      <select
                        aria-label={`Question ${index + 1} type`}
                        className="mt-1.5 h-10 w-full rounded-md border bg-background px-3 text-sm"
                        value={question.questionType}
                        onChange={event =>
                          updateQuestion(index, {
                            questionType: event.target
                              .value as DraftQuestion["questionType"],
                          })
                        }
                      >
                        <option value="multiple_choice">Multiple choice</option>
                        <option value="free_text">Written response</option>
                      </select>
                    </div>
                    <div>
                      <Label>Question</Label>
                      {question.questionType === "free_text" ? (
                        <>
                          <AcademyQuestionRichTextEditor
                            className="mt-1.5"
                            label={`Written question ${index + 1}`}
                            disabled={isSaving}
                            value={question.prompt}
                            placeholder="Explain the task clearly, then use headings, bold text, bullet points or numbered steps to make it easy to follow."
                            onChange={prompt =>
                              updateQuestion(index, { prompt })
                            }
                          />
                        </>
                      ) : (
                        <Input
                          className="mt-1.5"
                          value={question.prompt}
                          placeholder="Ask a clear, single-answer question"
                          onChange={event =>
                            updateQuestion(index, {
                              prompt: event.target.value,
                            })
                          }
                        />
                      )}
                    </div>
                  </div>
                  {question.questionType === "free_text" ? (
                    <div className="min-w-0 mt-3 grid gap-3 rounded-lg border border-amber-200 bg-amber-50/40 p-3 md:grid-cols-[180px_minmax(0,1fr)]">
                      <div>
                        <Label htmlFor={`academy-question-${index}-max-words`}>Maximum words</Label>
                        <Input
                          id={`academy-question-${index}-max-words`}
                          aria-label={`Question ${index + 1} maximum words`}
                          className="mt-1.5"
                          type="number"
                          min="10"
                          max="2000"
                          value={question.maxWords}
                          onChange={event =>
                            updateQuestion(index, {
                              maxWords: Math.max(
                                10,
                                Math.min(
                                  2000,
                                  Number(event.target.value) || 250
                                )
                              ),
                            })
                          }
                        />
                        <div className="min-w-0 mt-3 flex items-center gap-2">
                          <Switch
                            id={`academy-question-${index}-allow-paste`}
                            aria-label={`Allow pasting for question ${index + 1}`}
                            aria-describedby={`academy-question-${index}-paste-hint`}
                            checked={question.allowPaste === true}
                            disabled={isSaving || importingQuizCsv}
                            onCheckedChange={allowPaste => updateQuestion(index, { allowPaste })}
                          />
                          <Label htmlFor={`academy-question-${index}-allow-paste`}>Allow pasting</Label>
                        </div>
                        <p id={`academy-question-${index}-paste-hint`} className="mt-1 text-xs text-muted-foreground">
                          {question.allowPaste === true
                            ? "Agents can paste links or text into this answer."
                            : "Agents must type this answer themselves."}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Drag/drop remains disabled.
                        </p>
                      </div>
                      <div>
                        <Label>Private marking guide (optional)</Label>
                        <AcademyQuestionRichTextEditor
                          className="mt-1.5"
                          label={`Private marking guide for question ${index + 1}`}
                          disabled={isSaving}
                          value={question.explanation ?? ""}
                          placeholder="Set out assessment criteria with headings, bold or italic emphasis, bullet points, numbered steps and paragraph breaks. This is never shown to the agent."
                          onChange={explanation =>
                            updateQuestion(index, { explanation })
                          }
                        />
                        <p className="mt-1.5 text-xs text-muted-foreground">Only staff can see this marking guide. It is never shown to agents.</p>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="mt-3 space-y-2">
                        {question.answerOptions.map((option, optionIndex) => (
                          <div
                            key={optionIndex}
                            className="min-w-0 flex items-center gap-2"
                          >
                            <input
                              type="radio"
                              checked={
                                question.correctAnswerIndex === optionIndex
                              }
                              onChange={() =>
                                updateQuestion(index, {
                                  correctAnswerIndex: optionIndex,
                                })
                              }
                              title="Mark as correct answer"
                            />
                            <Input
                              value={option}
                              placeholder={`Answer option ${optionIndex + 1}`}
                              onChange={e =>
                                updateQuestion(index, {
                                  answerOptions: question.answerOptions.map(
                                    (old, i) =>
                                      i === optionIndex ? e.target.value : old
                                  ),
                                })
                              }
                            />
                            {question.answerOptions.length > 2 && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                onClick={() => {
                                  const nextOptions =
                                    question.answerOptions.filter(
                                      (_, i) => i !== optionIndex
                                    );
                                  updateQuestion(index, {
                                    answerOptions: nextOptions,
                                    correctAnswerIndex: Math.min(
                                      question.correctAnswerIndex,
                                      nextOptions.length - 1
                                    ),
                                  });
                                }}
                              >
                                <Trash2 size={14} />
                              </Button>
                            )}
                          </div>
                        ))}
                        <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            updateQuestion(index, {
                              answerOptions: [...question.answerOptions, ""],
                            })
                          }
                        >
                          <Plus className="mr-1" size={14} />
                          Answer option
                        </Button>
                      </div>
                      <Input
                        className="mt-3"
                        value={question.explanation}
                        placeholder="Optional private staff note"
                        onChange={e =>
                          updateQuestion(index, { explanation: e.target.value })
                        }
                      />
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="min-w-0 portal-action-row flex flex-wrap justify-end gap-2 border-t pt-5 flex-col items-stretch sm:flex-row sm:items-center">
          <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
            disabled={
              !draft.title.trim() ||
              isSaving ||
              saveDisabled ||
              (draft.requiresAssessment &&
                draft.assessmentMode === "quiz" &&
                draft.questions.some(
                  question =>
                    !question.prompt.trim() ||
                    (question.questionType === "multiple_choice" &&
                      (question.answerOptions.length < 2 ||
                        question.answerOptions.some(option => !option.trim())))
                ))
            }
            onClick={onSave}
          >
            {isSaving ? "Saving..." : "Save lesson"}
          </Button>
        </div>
      </fieldset>
    </section>
  );
}

export function WrittenAssessmentQueue({
  submissions,
  drafts,
  setDrafts,
  onMark,
  marking,
  onGenerateAiReview,
  aiReviewingAttemptId,
}: any) {
  const [expandedAttemptIds, setExpandedAttemptIds] = useState<Set<number>>(
    () => new Set()
  );
  const [expandedQuestionKeys, setExpandedQuestionKeys] = useState<Set<string>>(
    () => new Set()
  );
  const orderedSubmissions = useMemo(
    () =>
      [...submissions].sort(
        (left, right) =>
          new Date(left.attempt.takenAt).getTime() -
          new Date(right.attempt.takenAt).getTime()
      ),
    [submissions]
  );
  const draftFor = (submission: any) =>
    drafts[submission.attempt.id] ?? {
      feedback: "",
      responses: Object.fromEntries(
        submission.responses.map((response: any) => [
          response.questionId,
          { score: -1, feedback: "" },
        ])
      ),
    };
  const updateDraft = (
    attemptId: number,
    update: (current: any) => any,
    fallback: any
  ) =>
    setDrafts((current: any) => ({
      ...current,
      [attemptId]: update(current[attemptId] ?? fallback),
    }));
  const toggleAttempt = (attemptId: number) =>
    setExpandedAttemptIds(current => {
      const next = new Set(current);
      next.has(attemptId) ? next.delete(attemptId) : next.add(attemptId);
      return next;
    });
  const toggleQuestion = (key: string) =>
    setExpandedQuestionKeys(current => {
      const next = new Set(current);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  const allAssessmentsExpanded =
    orderedSubmissions.length > 0 &&
    orderedSubmissions.every((submission: any) =>
      expandedAttemptIds.has(submission.attempt.id)
    );
  const toggleAllAssessments = () => {
    if (allAssessmentsExpanded) {
      setExpandedAttemptIds(new Set());
      setExpandedQuestionKeys(new Set());
      return;
    }
    setExpandedAttemptIds(
      new Set(orderedSubmissions.map((submission: any) => submission.attempt.id))
    );
  };
  const useAiReviewAsDraft = (submission: any, fallback: any) => {
    const suggestions = submission.aiReview?.suggestions ?? [];
    if (!suggestions.length) return;
    updateDraft(
      submission.attempt.id,
      (current: any) => ({
        ...current,
        feedback:
          current.feedback.trim() ||
          "Please review the question-level feedback below. The suggestions have been checked by a member of the JLT Academy team before release.",
        responses: {
          ...current.responses,
          ...Object.fromEntries(
            suggestions.map((suggestion: any) => [
              suggestion.questionId,
              {
                score: suggestion.suggestedScore,
                feedback: suggestion.suggestedFeedback,
              },
            ])
          ),
        },
      }),
      fallback
    );
  };

  return (
    <section className="min-w-0 portal-panel rounded-2xl border bg-card p-5 shadow-sm">
      <div className="min-w-0 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[.16em] text-muted-foreground">
            Staff marking queue
          </p>
          <h2 className="mt-1 text-xl font-bold">Written assessment reviews</h2>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
            Oldest submissions appear first. Open one assessment, then only the
            individual answers you are marking, so the queue stays easy to scan.
          </p>
          <p className="mt-2 max-w-3xl text-xs leading-5 text-amber-900">
            <strong>Written assessment rule:</strong> the overall average must meet this assessment&apos;s pass mark. Answers below 70% always need attention; otherwise, a resit returns only answers below the pass mark when the overall result falls short.
          </p>
        </div>
        <div className="min-w-0 flex flex-wrap items-center gap-2">
          <div className="rounded-full bg-amber-100 px-3 py-1.5 text-sm font-bold text-amber-800">
            {orderedSubmissions.length} awaiting review
          </div>
          {orderedSubmissions.length > 1 && (
            <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" type="button" size="sm" variant="outline" onClick={toggleAllAssessments}>
              {allAssessmentsExpanded ? "Collapse all assessments" : "Expand all assessments"}
            </Button>
          )}
        </div>
      </div>
      {orderedSubmissions.length ? (
        <div className="mt-5 space-y-3">
          {orderedSubmissions.map((submission: any, assessmentIndex: number) => {
            const draft = draftFor(submission);
            const fallback = draftFor(submission);
            const assessmentExpanded = expandedAttemptIds.has(submission.attempt.id);
            const passMark = submission.lesson.assessmentPassMark;
            const gradedResponses = submission.responses.filter((response: any) => {
              const score = draft.responses[response.questionId]?.score;
              return Number.isInteger(score) && score >= 0;
            });
            const draftOverallScore = gradedResponses.length
              ? Math.round(gradedResponses.reduce((total: number, response: any) => total + draft.responses[response.questionId].score, 0) / gradedResponses.length)
              : null;
            const resitDraftCount = gradedResponses.filter((response: any) => draft.responses[response.questionId]?.score < passMark).length;
            const criticalDraftCount = gradedResponses.filter((response: any) => draft.responses[response.questionId]?.score < 70).length;
            const allAnswersGraded = gradedResponses.length === submission.responses.length;
            const draftWouldPass = allAnswersGraded && criticalDraftCount === 0 && (draftOverallScore ?? 0) >= passMark;
            const readyToMark =
              draft.feedback.trim().length >= 3 &&
              submission.responses.every((response: any) => {
                const grade = draft.responses[response.questionId];
                return (
                  grade &&
                  Number.isInteger(grade.score) &&
                  grade.score >= 0 &&
                  grade.score <= 100 &&
                  grade.feedback.trim().length >= 3
                );
              });
            return (
              <article
                key={submission.attempt.id}
                className={`portal-panel overflow-hidden rounded-xl border transition-colors ${assessmentExpanded ? "border-amber-300 bg-amber-50/30 shadow-sm" : "bg-card hover:border-amber-200"}`}
              >
                <button
                  type="button"
                  className="flex w-full items-start gap-3 p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  aria-expanded={assessmentExpanded}
                  onClick={() => toggleAttempt(submission.attempt.id)}
                >
                  <span className="mt-0.5 rounded-md bg-amber-100 p-1.5 text-amber-900">
                    {assessmentExpanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-bold">
                        {submission.agent.name || submission.agent.email}
                      </span>
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                        Assessment {assessmentIndex + 1}
                      </span>
                    </span>
                    <span className="mt-1 block text-sm text-muted-foreground">
                      {submission.course.title} · {submission.lesson.title}
                    </span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {submission.responses.length} written {submission.responses.length === 1 ? "answer" : "answers"} · Submitted {formatDate(submission.attempt.takenAt)} · Pass mark {submission.lesson.assessmentPassMark}%
                    </span>
                  </span>
                  <span className="shrink-0 text-xs font-semibold text-amber-800">
                    {assessmentExpanded ? "Collapse" : "Review"}
                  </span>
                </button>

                {assessmentExpanded && (
                  <div className="border-t border-amber-200/80 p-4">
                    <div className="rounded-xl border border-violet-200 bg-violet-50/60 p-3">
                      <div className="min-w-0 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div>
                          <div className="min-w-0 flex items-center gap-2 text-violet-950">
                            <Sparkles size={17} />
                            <p className="text-sm font-bold">AI-assisted staff review</p>
                          </div>
                          <p className="mt-1 max-w-3xl text-xs leading-5 text-violet-950/80">
                            This compares submitted answers with the private marking guide to create editable suggestions. Nothing is sent to the agent and no result changes until staff review and release the grade below.
                          </p>
                          {submission.aiReview && (
                            <p className="mt-2 text-xs font-medium text-violet-900">
                              Latest internal review generated {formatDate(submission.aiReview.generatedAt)} using {submission.aiReview.model}.
                            </p>
                          )}
                        </div>
                        <div className="min-w-0 portal-action-row flex shrink-0 flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="break-words max-w-full whitespace-normal h-auto min-h-9 border-violet-300 bg-white text-violet-950 hover:bg-violet-100"
                            disabled={Boolean(aiReviewingAttemptId)}
                            onClick={() => onGenerateAiReview(submission.attempt.id)}
                          >
                            <Sparkles className="mr-1.5" size={15} />
                            {aiReviewingAttemptId === submission.attempt.id
                              ? "Preparing review..."
                              : submission.aiReview
                                ? "Generate fresh AI review"
                                : "Generate AI review"}
                          </Button>
                          {submission.aiReview && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="break-words max-w-full whitespace-normal h-auto min-h-9 border-violet-300 bg-white text-violet-950 hover:bg-violet-100"
                              onClick={() => useAiReviewAsDraft(submission, fallback)}
                            >
                              Use suggestions as editable draft
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="mt-4 space-y-3">
                      {submission.responses.map((response: any, index: number) => {
                        const grade = draft.responses[response.questionId] ?? {
                          score: -1,
                          feedback: "",
                        };
                        const questionKey = `${submission.attempt.id}:${response.questionId}`;
                        const questionExpanded = expandedQuestionKeys.has(questionKey);
                        const aiSuggestion = submission.aiReview?.suggestions?.find(
                          (suggestion: any) => suggestion.questionId === response.questionId
                        );
                        const questionComplete =
                          Number.isInteger(grade.score) &&
                          grade.score >= 0 &&
                          grade.feedback.trim().length >= 3;
                        const hasScore = Number.isInteger(grade.score) && grade.score >= 0;
                        const meetsPassMark = hasScore && grade.score >= passMark;
                        const needsIntervention = hasScore && grade.score < 70;
                        return (
                          <div key={response.questionId} className={`portal-panel overflow-hidden rounded-lg border ${needsIntervention ? "border-rose-300 bg-rose-50/45" : hasScore ? meetsPassMark ? "border-emerald-200 bg-emerald-50/35" : "border-amber-300 bg-amber-50/45" : "bg-card"}`}>
                            <button
                              type="button"
                              className="flex w-full items-center gap-3 p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                              aria-expanded={questionExpanded}
                              onClick={() => toggleQuestion(questionKey)}
                            >
                              {questionExpanded ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
                              <span className="min-w-0 flex-1 font-semibold">Written question {index + 1}</span>
                              {questionComplete ? (
                                needsIntervention ? (
                                  <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-900">Below 70% — targeted resit</span>
                                ) : meetsPassMark ? (
                                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">At or above pass mark</span>
                                ) : (
                                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">Below pass mark</span>
                                )
                              ) : hasScore ? (
                                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${needsIntervention ? "bg-rose-100 text-rose-900" : meetsPassMark ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-900"}`}>{needsIntervention ? "Below 70% — add feedback" : meetsPassMark ? "Add feedback to complete" : "Below pass mark — add feedback"}</span>
                              ) : (
                                <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Needs marking</span>
                              )}
                              <span className="text-xs text-muted-foreground">{questionExpanded ? "Collapse" : "Open"}</span>
                            </button>

                            {questionExpanded && (
                              <div className="border-t bg-muted/10 p-3">
                                <AcademyStructuredText text={response.prompt} className="text-sm" />
                                {response.explanation && (
                                  <div className="mt-3 rounded-md border border-amber-200 bg-amber-50/60 p-3">
                                    <p className="text-xs font-semibold uppercase tracking-[.12em] text-amber-900">Private marking guide</p>
                                    <AcademyStructuredText text={response.explanation} className="mt-2 text-sm text-amber-950" />
                                  </div>
                                )}
                                <div className="mt-3 rounded-md bg-muted/50 p-3 text-sm leading-6 whitespace-pre-wrap">
                                  {response.responseText}
                                </div>
                                {aiSuggestion && (
                                  <div className="mt-3 rounded-md border border-violet-200 bg-violet-50/70 p-3 text-sm text-violet-950">
                                    <div className="min-w-0 portal-action-row flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                                      <div>
                                        <p className="font-semibold">Internal AI suggestion · {aiSuggestion.suggestedScore}% · {aiSuggestion.confidence} confidence</p>
                                        <p className="mt-1 text-xs leading-5">Staff attention: <strong>{aiSuggestion.staffAttention}</strong>{aiSuggestion.attentionReason ? ` — ${aiSuggestion.attentionReason}` : ""}</p>
                                      </div>
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        className="break-words max-w-full whitespace-normal h-auto min-h-9 shrink-0 border-violet-300 bg-white text-violet-950 hover:bg-violet-100"
                                        onClick={() => updateDraft(submission.attempt.id, (current: any) => ({
                                          ...current,
                                          responses: {
                                            ...current.responses,
                                            [response.questionId]: {
                                              score: aiSuggestion.suggestedScore,
                                              feedback: aiSuggestion.suggestedFeedback,
                                            },
                                          },
                                        }), fallback)}
                                      >
                                        Use this suggestion
                                      </Button>
                                    </div>
                                    {aiSuggestion.staffSummary && (
                                      <div className="mt-3 rounded-md border border-violet-200 bg-white/80 px-3 py-2">
                                        <p className="text-xs font-semibold uppercase tracking-[.12em] text-violet-800">At a glance</p>
                                        <p className="mt-1 font-medium leading-5">{aiSuggestion.staffSummary}</p>
                                      </div>
                                    )}
                                    <div className="min-w-0 mt-3 grid gap-2 lg:grid-cols-3">
                                      <div className="rounded-md border border-emerald-200 bg-emerald-50/80 p-2.5">
                                        <p className="text-xs font-bold uppercase tracking-[.1em] text-emerald-800">Covered in the answer</p>
                                        {aiSuggestion.strengths.length ? (
                                          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs leading-5 text-emerald-950">
                                            {aiSuggestion.strengths.slice(0, 3).map((strength: string, strengthIndex: number) => <li key={`${strengthIndex}-${strength}`}>{strength}</li>)}
                                          </ul>
                                        ) : <p className="mt-1.5 text-xs leading-5 text-emerald-950">No clear requirement was evidenced.</p>}
                                      </div>
                                      <div className="rounded-md border border-amber-200 bg-amber-50/80 p-2.5">
                                        <p className="text-xs font-bold uppercase tracking-[.1em] text-amber-900">Missing or unclear</p>
                                        {aiSuggestion.missingOrIncorrect.length ? (
                                          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs leading-5 text-amber-950">
                                            {aiSuggestion.missingOrIncorrect.slice(0, 3).map((missing: string, missingIndex: number) => <li key={`${missingIndex}-${missing}`}>{missing}</li>)}
                                          </ul>
                                        ) : <p className="mt-1.5 text-xs leading-5 text-amber-950">No material gap identified.</p>}
                                      </div>
                                      <div className="rounded-md border border-sky-200 bg-sky-50/80 p-2.5">
                                        <p className="text-xs font-bold uppercase tracking-[.1em] text-sky-900">Suggested improvement</p>
                                        <p className="mt-1.5 whitespace-pre-wrap text-xs leading-5 text-sky-950">{aiSuggestion.suggestedFeedback}</p>
                                      </div>
                                    </div>
                                  </div>
                                )}
                                <div className="min-w-0 mt-3 grid gap-3 md:grid-cols-[150px_minmax(0,1fr)]">
                                  <div>
                                    <Label>Score (%) · overall pass mark {passMark}%</Label>
                                    <Input
                                      className="mt-1.5"
                                      aria-label={`Score for written question ${index + 1}`}
                                      type="number"
                                      min="0"
                                      max="100"
                                      value={grade.score < 0 ? "" : grade.score}
                                      onChange={event => updateDraft(submission.attempt.id, (current: any) => ({
                                        ...current,
                                        responses: {
                                          ...current.responses,
                                          [response.questionId]: {
                                            ...current.responses[response.questionId],
                                            score: event.target.value === "" ? -1 : Math.max(0, Math.min(100, Number(event.target.value))),
                                          },
                                        },
                                      }), fallback)}
                                    />
                                    {needsIntervention && <p className="mt-1.5 text-xs leading-5 text-rose-900">This answer is below 70%, so it will be returned for a targeted resit even if the overall mark is high.</p>}
                                    {hasScore && !needsIntervention && !meetsPassMark && <p className="mt-1.5 text-xs leading-5 text-amber-900">If the final overall result is below {passMark}%, this answer will be returned for resubmission.</p>}
                                    {hasScore && meetsPassMark && <p className="mt-1.5 text-xs leading-5 text-emerald-800">This answer meets the pass mark.</p>}
                                  </div>
                                  <div>
                                    <Label>Feedback for this answer</Label>
                                    <Textarea
                                      className="mt-1.5"
                                      rows={3}
                                      value={grade.feedback}
                                      placeholder="Explain what was done well and what the agent should improve."
                                      onChange={event => updateDraft(submission.attempt.id, (current: any) => ({
                                        ...current,
                                        responses: {
                                          ...current.responses,
                                          [response.questionId]: {
                                            ...current.responses[response.questionId],
                                            feedback: event.target.value,
                                          },
                                        },
                                      }), fallback)}
                                    />
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div className="min-w-0 portal-panel mt-4 rounded-xl border bg-card p-3">
                      <Label>Overall feedback for the agent</Label>
                      <Textarea
                        className="mt-1.5"
                        rows={4}
                        value={draft.feedback}
                        placeholder="Summarise the assessment result and the practical next step."
                        onChange={event => updateDraft(submission.attempt.id, (current: any) => ({ ...current, feedback: event.target.value }), fallback)}
                      />
                      <p className="mt-1 text-xs text-muted-foreground">
                        This message is shown alongside question-level feedback and must be acknowledged before the agent can continue.
                      </p>
                    </div>
                    <div className="min-w-0 portal-action-row mt-4 flex flex-wrap items-center justify-between gap-3 flex-col items-stretch sm:flex-row sm:items-center">
                      <p className="text-xs text-muted-foreground">
                        {readyToMark
                          ? draftWouldPass
                            ? `Overall draft: ${draftOverallScore}% — passes the ${passMark}% standard. No answers will be returned.`
                            : criticalDraftCount
                              ? `Overall draft: ${draftOverallScore}% — ${criticalDraftCount} ${criticalDraftCount === 1 ? "answer is" : "answers are"} below 70%, so a targeted resit is required.`
                              : `Overall draft: ${draftOverallScore}% — below the ${passMark}% standard. ${resitDraftCount} ${resitDraftCount === 1 ? "answer is" : "answers are"} below ${passMark}% and will be returned.`
                          : "Open each question to add a score and at least three characters of feedback."}
                      </p>
                      <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                        disabled={!readyToMark || marking}
                        onClick={() => onMark(
                          submission.attempt.id,
                          draft.feedback,
                          submission.responses.map((response: any) => ({
                            questionId: response.questionId,
                            score: draft.responses[response.questionId].score,
                            feedback: draft.responses[response.questionId].feedback,
                          }))
                        )}
                      >
                        {marking ? "Saving feedback..." : "Save grade and send feedback"}
                      </Button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      ) : (
        <div className="mt-5 rounded-xl border border-dashed bg-muted/15 p-6 text-center text-sm text-muted-foreground">
          No written assessments are waiting for review. Multiple-choice checks continue to score automatically.
        </div>
      )}
    </section>
  );
}

export function DocumentAssessmentQueue({
  submissions,
  drafts,
  setDrafts,
  onMark,
  marking,
}: {
  submissions: Array<any>;
  drafts: Record<number, { score: number; feedback: string }>;
  setDrafts: React.Dispatch<React.SetStateAction<Record<number, { score: number; feedback: string }>>>;
  onMark: (attemptId: number, score: number, feedback: string) => void;
  marking: boolean;
}) {
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const draftFor = (submission: any) => drafts[submission.attempt.id] ?? { score: -1, feedback: "" };
  const updateDraft = (attemptId: number, patch: Partial<{ score: number; feedback: string }>) => setDrafts(current => ({
    ...current,
    [attemptId]: { ...(current[attemptId] ?? { score: -1, feedback: "" }), ...patch },
  }));
  return <section className="min-w-0 portal-panel rounded-2xl border bg-card p-5 shadow-sm">
    <div className="min-w-0 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[.16em] text-muted-foreground">Staff marking queue</p>
        <h2 className="mt-1 text-xl font-bold">Document assessment reviews</h2>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">Open the submitted work and its original template, then record one staff score and practical feedback. The agent must acknowledge feedback before moving on.</p>
      </div>
      <div className="rounded-full bg-sky-100 px-3 py-1.5 text-sm font-bold text-sky-800">{submissions.length} awaiting review</div>
    </div>
    {submissions.length ? <div className="mt-5 space-y-3">{submissions.map((submission: any) => {
      const open = expanded.has(submission.attempt.id);
      const draft = draftFor(submission);
      const scoreValid = Number.isInteger(draft.score) && draft.score >= 0 && draft.score <= 100;
      const ready = scoreValid && draft.feedback.trim().length >= 3;
      const passed = scoreValid && draft.score >= submission.lesson.assessmentPassMark;
      return <article key={submission.attempt.id} className={`portal-panel overflow-hidden rounded-xl border ${open ? "border-sky-300 bg-sky-50/30" : "bg-card hover:border-sky-200"}`}>
        <button type="button" className="flex w-full items-start gap-3 p-4 text-left" aria-expanded={open} onClick={() => setExpanded(current => { const next = new Set(current); next.has(submission.attempt.id) ? next.delete(submission.attempt.id) : next.add(submission.attempt.id); return next; })}>
          <span className="mt-0.5 rounded-md bg-sky-100 p-1.5 text-sky-900">{open ? <ChevronDown size={18} /> : <ChevronRight size={18} />}</span>
          <span className="min-w-0 flex-1"><span className="font-bold">{submission.agent.name || submission.agent.email}</span><span className="mt-1 block text-sm text-muted-foreground">{submission.course.title} · {submission.lesson.title}</span><span className="mt-1 block text-xs text-muted-foreground">{submission.attempt.submissionFileName || "Submitted document"} · Submitted {formatDate(submission.attempt.takenAt)} · Pass mark {submission.lesson.assessmentPassMark}%</span></span>
          <span className="shrink-0 text-xs font-semibold text-sky-800">{open ? "Collapse" : "Review"}</span>
        </button>
        {open && <div className="border-t border-sky-200/80 p-4">
          <div className="min-w-0 grid gap-3 sm:grid-cols-2"><a className="flex items-center justify-between gap-3 rounded-xl border bg-background p-3 text-sm font-semibold text-primary hover:bg-muted" href={submission.submissionDownloadUrl} target="_blank" rel="noreferrer"><span className="flex min-w-0 items-center gap-2"><FileText size={17} /><span className="truncate">Open submitted document</span></span><Download size={16} /></a>{submission.templateDownloadUrl ? <a className="flex items-center justify-between gap-3 rounded-xl border bg-background p-3 text-sm font-semibold text-primary hover:bg-muted" href={submission.templateDownloadUrl} target="_blank" rel="noreferrer"><span className="flex min-w-0 items-center gap-2"><FileText size={17} /><span className="truncate">Open original template</span></span><Download size={16} /></a> : <div className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">Original template was not available.</div>}</div>
          <div className="min-w-0 mt-4 grid gap-3 md:grid-cols-[150px_minmax(0,1fr)]"><div><Label>Score (%) · pass mark {submission.lesson.assessmentPassMark}%</Label><Input className="mt-1.5" type="number" min="0" max="100" value={draft.score < 0 ? "" : draft.score} onChange={event => updateDraft(submission.attempt.id, { score: event.target.value === "" ? -1 : Math.max(0, Math.min(100, Number(event.target.value))) })} />{scoreValid && <p className={`mt-2 text-xs ${passed ? "text-emerald-800" : "text-amber-900"}`}>{passed ? "This score passes the document assessment." : "This score returns the assessment for an updated document submission."}</p>}</div><div><Label>Feedback for the agent</Label><Textarea className="mt-1.5" rows={4} value={draft.feedback} placeholder="Explain what was done well and what the agent should improve." onChange={event => updateDraft(submission.attempt.id, { feedback: event.target.value })} /></div></div>
          <div className="min-w-0 portal-action-row mt-4 flex flex-wrap items-center justify-between gap-3 flex-col items-stretch sm:flex-row sm:items-center"><p className="text-xs text-muted-foreground">Feedback is sent to the agent and must be acknowledged before progression.</p><Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" disabled={!ready || marking} onClick={() => onMark(submission.attempt.id, draft.score, draft.feedback)}>{marking ? "Saving feedback..." : "Save grade and send feedback"}</Button></div>
        </div>}
      </article>;
    })}</div> : <div className="mt-5 rounded-xl border border-dashed bg-muted/15 p-6 text-center text-sm text-muted-foreground">No document assessments are waiting for review.</div>}
  </section>;
}

export function AssessmentSupportQueue({
  items,
  onReset,
  resetting,
}: {
  items: Array<any>;
  onReset: (item: any) => void;
  resetting: boolean;
}) {
  return (
    <section className="rounded-2xl border border-rose-200 bg-rose-50/35 p-5 shadow-sm">
      <div className="min-w-0 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[.16em] text-rose-700">
            Staff support required
          </p>
          <h2 className="mt-1 text-xl font-bold">Three-attempt escalation</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            These individual questions have not passed after three attempts.
            Provide coaching first, then reopen only that question; every prior
            attempt remains in the Academy history.
          </p>
        </div>
        <div className="rounded-full bg-rose-100 px-3 py-1.5 text-sm font-bold text-rose-800">
          {items.length} awaiting support
        </div>
      </div>
      {items.length ? (
        <div className="mt-5 space-y-3">
          {items.map(item => (
            <article
              key={`${item.enrollment.id}-${item.question.id}`}
              className="min-w-0 portal-panel rounded-xl border border-rose-200 bg-card p-4"
            >
              <div className="min-w-0 portal-action-row flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="min-w-0">
                  <p className="font-bold">
                    {item.agent.name || item.agent.email}
                  </p>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {item.course.title} · {item.lesson.title}
                  </p>
                  <AcademyStructuredText
                    text={item.question.prompt}
                    className="mt-3 text-sm"
                  />
                  {item.question.explanation && (
                    <div className="mt-3 rounded-md border border-rose-200 bg-rose-50/65 p-3">
                      <p className="text-xs font-semibold uppercase tracking-[.12em] text-rose-900">
                        Private marking guide
                      </p>
                      <AcademyStructuredText
                        text={item.question.explanation}
                        className="mt-2 text-sm text-rose-950"
                      />
                    </div>
                  )}
                  <p className="mt-1 text-xs text-muted-foreground">
                    {item.attemptCount} attempts used · Latest score{" "}
                    {item.lastScore ?? 0}% ·{" "}
                    {item.question.questionType === "free_text"
                      ? "Written response"
                      : "Multiple choice"}
                  </p>
                </div>
                <Button
                  className="break-words max-w-full whitespace-normal h-auto min-h-9 shrink-0"
                  variant="outline"
                  disabled={resetting}
                  onClick={() => onReset(item)}
                >
                  {resetting
                    ? "Reopening..."
                    : "Record support & reopen question"}
                </Button>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="mt-5 rounded-xl border border-dashed border-rose-200 bg-background/70 p-6 text-center text-sm text-muted-foreground">
          No questions have reached the three-attempt support threshold.
        </div>
      )}
    </section>
  );
}

export function LearnerManager({
  onAccredit,
  onOverride,
  onRecordMigrationCompletion,
  onResetModuleOriginalTrainingCompletion,
  reviewEnrollmentId,
  setReviewEnrollmentId,
}: any) {
  const [lessonSearch, setLessonSearch] = useState("");
  const [expandedModuleIds, setExpandedModuleIds] = useState<Set<number>>(
    () => new Set()
  );
  const learnerReview = trpc.academy.admin.learnerReview.useQuery(
    { enrollmentId: reviewEnrollmentId ?? 0 },
    { enabled: !!reviewEnrollmentId }
  );
  const review = learnerReview.data;
  const normalisedLessonSearch = lessonSearch.trim().toLocaleLowerCase();

  useEffect(() => {
    setLessonSearch("");
    setExpandedModuleIds(new Set());
  }, [reviewEnrollmentId]);

  const toggleModule = (moduleId: number) => {
    setExpandedModuleIds(current => {
      const next = new Set(current);
      if (next.has(moduleId)) next.delete(moduleId);
      else next.add(moduleId);
      return next;
    });
  };

  if (!reviewEnrollmentId) return null;

  return (
    <section className="rounded-2xl border-2 border-border bg-muted/10 p-4 shadow-sm md:p-5">

      <div>
          {learnerReview.isLoading ? (
            <div className="min-w-0 flex items-center gap-2 py-8 text-sm text-muted-foreground">
              <RefreshCw className="animate-spin" size={16} /> Loading the
              learner’s Academy record…
            </div>
          ) : learnerReview.error || !review ? (
            <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
              <p className="font-semibold">
                Learner review could not be loaded
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {learnerReview.error?.message ||
                  "Try opening the learner review again."}
              </p>
              <Button
                className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-3"
                size="sm"
                variant="outline"
                onClick={() => learnerReview.refetch()}
              >
                <RefreshCw className="mr-1" size={14} />
                Retry
              </Button>
            </div>
          ) : (
            <>
              <div className="min-w-0 flex flex-col gap-3 border-b pb-4 md:flex-row md:items-start md:justify-between">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[.16em] text-primary">
                    Learner review
                  </p>
                  <h2 className="mt-1 text-xl font-bold">
                    {review.agent.name || review.agent.email}
                  </h2>
                  <AcademyDraftSupport key={review.enrollment.id} enrollmentId={review.enrollment.id} />
                  <p className="mt-1 text-sm text-muted-foreground">
                    {review.course.title} ·{" "}
                    {review.agent.trainingStage || "Training"}
                  </p>
                  {review.enrollment.id === reviewEnrollmentId && review.trainingUnlock && (
                    <AcademyTrainingUnlock
                      key={review.enrollment.id}
                      enrollmentId={review.enrollment.id}
                      status={review.enrollment.status}
                      trainingUnlock={review.trainingUnlock}
                    />
                  )}
                </div>
                <div className="min-w-0 portal-action-row flex flex-wrap items-center gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                  <span className="rounded-full bg-card px-3 py-1.5 text-sm font-semibold shadow-sm">
                    {review.completion.percentage}% complete
                  </span>
                  {review.accreditation?.eligible && review.agent.trainingStage !== "Accredited" && (
                    <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                      size="sm"
                      onClick={() => onAccredit(review.agent.id)}
                    >
                      <Trophy className="mr-1" size={13} />
                      Accredit
                    </Button>
                  )}
                  {["completed", "waived"].includes(review.enrollment.status) ? (
                    <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                      size="sm"
                      variant="outline"
                      onClick={() => onOverride(review.enrollment.id, "reopen")}
                    >
                      Reopen course
                    </Button>
                  ) : (
                    <>
                      <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                        size="sm"
                        variant="outline"
                        onClick={() => onOverride(review.enrollment.id, "complete")}
                      >
                        Mark course complete
                      </Button>
                      <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                        size="sm"
                        variant="outline"
                        onClick={() => onOverride(review.enrollment.id, "waive")}
                      >
                        Waive course
                      </Button>
                    </>
                  )}
                  <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                    size="sm"
                    variant="outline"
                    onClick={() => setReviewEnrollmentId(null)}
                  >
                    Close review
                  </Button>
                </div>
              </div>
              <div className="min-w-0 mt-4 grid gap-3 sm:grid-cols-3">
                <div className="min-w-0 portal-panel rounded-xl border bg-card p-3">
                  <p className="text-xs font-semibold uppercase tracking-[.12em] text-muted-foreground">
                    Required lessons
                  </p>
                  <p className="mt-1 text-lg font-bold">
                    {review.completion.completedRequiredLessons} /{" "}
                    {review.completion.requiredLessons}
                  </p>
                </div>
                <div className="min-w-0 portal-panel rounded-xl border bg-card p-3">
                  <p className="text-xs font-semibold uppercase tracking-[.12em] text-muted-foreground">
                    Current required lesson
                  </p>
                  <p className="mt-1 text-sm font-semibold leading-5">
                    {review.currentRequiredLesson?.title ||
                      "All required lessons complete"}
                  </p>
                </div>
                <div className="min-w-0 portal-panel rounded-xl border bg-card p-3">
                  <p className="text-xs font-semibold uppercase tracking-[.12em] text-muted-foreground">
                    Course status
                  </p>
                  <p className="mt-1 text-sm font-semibold capitalize">
                    {review.enrollment.status.replace("_", " ")}
                  </p>
                </div>
              </div>
              <div className="min-w-0 mt-5 grid gap-5 xl:grid-cols-[minmax(0,1fr)_330px]">
                <div>
                  <div className="min-w-0 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                    <div>
                      <p className="text-sm font-semibold">
                        Lesson progress and assessment history
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Modules are collapsed by default. Search opens relevant results only.
                      </p>
                    </div>
                    <label className="relative block sm:w-80">
                      <span className="sr-only">Search modules and lessons</span>
                      <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" size={15} />
                      <Input
                        value={lessonSearch}
                        onChange={event => setLessonSearch(event.target.value)}
                        placeholder="Search a module or lesson…"
                        className="h-9 pl-9 text-sm"
                      />
                    </label>
                  </div>
                  <div className="mt-3 space-y-3">
                    {review.modules.filter((module: any) => {
                      if (!normalisedLessonSearch) return true;
                      return module.title.toLocaleLowerCase().includes(normalisedLessonSearch)
                        || module.lessons.some((lesson: any) => lesson.title.toLocaleLowerCase().includes(normalisedLessonSearch));
                    }).map((module: any, moduleIndex: number) => {
                      const moduleTitleMatches = module.title.toLocaleLowerCase().includes(normalisedLessonSearch);
                      const visibleLessons = normalisedLessonSearch && !moduleTitleMatches
                        ? module.lessons.filter((lesson: any) => lesson.title.toLocaleLowerCase().includes(normalisedLessonSearch))
                        : module.lessons;
                      const expanded = normalisedLessonSearch.length > 0 || expandedModuleIds.has(module.id);
                      return (
                      <section
                        key={module.id}
                        className="min-w-0 portal-panel overflow-hidden rounded-xl border bg-card"
                      >
                        <div className="min-w-0 portal-action-row flex flex-col gap-3 border-b bg-muted/35 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                          <button
                            type="button"
                            className="min-w-0 flex-1 text-left"
                            onClick={() => toggleModule(module.id)}
                            aria-expanded={expanded}
                            aria-controls={`academy-module-${module.id}`}
                          >
                            <p className="text-xs font-semibold uppercase tracking-[.12em] text-primary">
                              <span className="mr-1.5 inline-flex align-text-bottom">
                                {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              </span>
                              Module {moduleIndex + 1}
                            </p>
                            <h4 className="mt-0.5 font-semibold">
                              {module.title}
                            </h4>
                            <p className="mt-1 text-xs text-muted-foreground">
                              {module.completion.completedRequiredLessons}/{module.completion.requiredLessons} required lessons complete
                            </p>
                          </button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="break-words max-w-full whitespace-normal h-auto min-h-9 self-start text-xs sm:self-auto"
                            disabled={!module.completion.requiredLessons || module.completion.completedRequiredLessons === module.completion.requiredLessons}
                            onClick={() => onRecordMigrationCompletion({
                              enrollmentId: review.enrollment.id,
                              scope: "module",
                              moduleId: module.id,
                              label: `the required lessons in ${module.title}`,
                            })}
                          >
                            <CheckCircle2 className="mr-1" size={13} />
                            Record module complete
                          </Button>
                          {module.lessons.some((lesson: any) => lesson.staffRecordedCompletion) && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="break-words max-w-full whitespace-normal h-auto min-h-9 self-start text-xs text-rose-700 hover:text-rose-800 sm:self-auto"
                              onClick={() => onResetModuleOriginalTrainingCompletion({
                                enrollmentId: review.enrollment.id,
                                moduleId: module.id,
                                label: module.title,
                              })}
                            >
                              <RefreshCw className="mr-1" size={13} />
                              Reset module completion
                            </Button>
                          )}
                        </div>
                        {expanded && (
                        <div id={`academy-module-${module.id}`} className="divide-y">
                          {visibleLessons.map((lesson: any) => (
                            <article key={lesson.id} className="p-4">
                              <div className="min-w-0 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                                <div>
                                  <p className="font-semibold">
                                    {lesson.title}
                                  </p>
                                  <p className="mt-0.5 text-xs text-muted-foreground">
                                    {lesson.isRequired
                                      ? "Required"
                                      : "Optional"}
                                    {lesson.requiresAcknowledgement
                                      ? " · Acknowledgement required"
                                      : ""}
                                    {lesson.requiresAssessment
                                      ? " · Knowledge check"
                                      : ""}
                                  </p>
                                </div>
                                <div className="min-w-0 flex flex-wrap items-center justify-end gap-1.5 text-xs font-semibold">
                                  {lesson.progress?.completedAt ? (
                                    <span className="rounded-full bg-emerald-100 px-2 py-1 text-emerald-800">
                                      Completed
                                    </span>
                                  ) : lesson.progress?.startedAt ? (
                                    <span className="rounded-full bg-amber-100 px-2 py-1 text-amber-800">
                                      In progress
                                    </span>
                                  ) : (
                                    <span className="rounded-full bg-muted px-2 py-1 text-muted-foreground">
                                      Not started
                                    </span>
                                  )}
                                  {lesson.requiresAcknowledgement && (
                                    <span
                                      className={`rounded-full px-2 py-1 ${lesson.progress?.acknowledgedAt ? "bg-sky-100 text-sky-800" : "bg-muted text-muted-foreground"}`}
                                    >
                                      {lesson.progress?.acknowledgedAt
                                        ? "Acknowledged"
                                        : "Not acknowledged"}
                                    </span>
                                  )}
                                  {lesson.staffRecordedCompletion && (
                                    <span className="rounded-full bg-violet-100 px-2 py-1 text-violet-800">
                                      Staff-recorded
                                    </span>
                                  )}
                                  {!lesson.progress?.completedAt && (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      className="break-words max-w-full whitespace-normal h-auto min-h-9  text-xs"
                                      onClick={() => onRecordMigrationCompletion({
                                        enrollmentId: review.enrollment.id,
                                        scope: "lesson",
                                        lessonId: lesson.id,
                                        label: lesson.title,
                                      })}
                                    >
                                      Record complete
                                    </Button>
                                  )}
                                </div>
                              </div>
                              <div className="min-w-0 mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                                {lesson.progress && (
                                  <>
                                    <span>
                                      Lesson active{" "}
                                      {formatActiveDuration(
                                        lesson.progress.lessonActiveSeconds
                                      )}
                                    </span>
                                    {lesson.requiresAssessment && (
                                      <span>
                                        Knowledge check active{" "}
                                        {formatActiveDuration(
                                          lesson.progress
                                            .assessmentActiveSeconds
                                        )}
                                      </span>
                                    )}
                                  </>
                                )}
                                {lesson.progress?.lastViewedAt && (
                                  <span>
                                    Last viewed{" "}
                                    {formatDateTime(
                                      lesson.progress.lastViewedAt
                                    )}
                                  </span>
                                )}
                                {lesson.progress?.acknowledgedAt && (
                                  <span>
                                    Acknowledged{" "}
                                    {formatDateTime(
                                      lesson.progress.acknowledgedAt
                                    )}
                                  </span>
                                )}
                                {lesson.progress?.completedAt && (
                                  <span>
                                    Completed{" "}
                                    {formatDateTime(
                                      lesson.progress.completedAt
                                    )}
                                  </span>
                                )}
                                {lesson.staffRecordedCompletion && (
                                  <span title={lesson.staffRecordedCompletion.reason}>
                                    Recorded from original training {formatDateTime(lesson.staffRecordedCompletion.recordedAt)}
                                  </span>
                                )}
                              </div>
                              {lesson.attempts.length > 0 && (
                                <div className="mt-4 space-y-3">
                                  {lesson.attempts.map(
                                    (attempt: any, attemptIndex: number) => (
                                      <div
                                        key={attempt.id}
                                        className="rounded-lg border bg-muted/15 p-3"
                                      >
                                        <div className="min-w-0 flex flex-wrap items-center justify-between gap-2">
                                          <p className="text-sm font-semibold">
                                            Attempt{" "}
                                            {lesson.attempts.length -
                                              attemptIndex}{" "}
                                            · {formatDateTime(attempt.takenAt)}
                                          </p>
                                          <span
                                            className={`rounded-full px-2 py-1 text-xs font-semibold ${attempt.status === "awaiting_marking" ? "bg-amber-100 text-amber-800" : attempt.passed ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"}`}
                                          >
                                            {attempt.status.replaceAll(
                                              "_",
                                              " "
                                            )}
                                            {attempt.score !== null
                                              ? ` · ${attempt.score}%`
                                              : ""}
                                          </span>
                                        </div>
                                        {(attempt.submissionDownloadUrl || attempt.templateDownloadUrl) && (
                                          <div className="min-w-0 mt-3 flex flex-wrap gap-2">
                                            {attempt.submissionDownloadUrl && (
                                              <a href={attempt.submissionDownloadUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm font-medium hover:bg-muted">
                                                <Download size={14} aria-hidden="true" />
                                                Submitted document{attempt.submissionFileName ? `: ${attempt.submissionFileName}` : ""}
                                              </a>
                                            )}
                                            {attempt.templateDownloadUrl && (
                                              <a href={attempt.templateDownloadUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm font-medium hover:bg-muted">
                                                <Download size={14} aria-hidden="true" />
                                                Original template{attempt.assessmentTemplateName ? `: ${attempt.assessmentTemplateName}` : ""}
                                              </a>
                                            )}
                                          </div>
                                        )}
                                        {attempt.graderFeedback && (
                                          <div className="mt-3 rounded-md border border-blue-200 bg-blue-50/60 p-3 text-sm">
                                            <p className="font-semibold text-blue-950">
                                              Staff feedback
                                            </p>
                                            <p className="mt-1 whitespace-pre-wrap leading-6 text-blue-950">
                                              {attempt.graderFeedback}
                                            </p>
                                            {attempt.feedbackAcknowledgedAt && (
                                              <p className="mt-2 text-xs font-semibold text-blue-800">
                                                Acknowledged by agent{" "}
                                                {formatDateTime(
                                                  attempt.feedbackAcknowledgedAt
                                                )}
                                              </p>
                                            )}
                                          </div>
                                        )}
                                        <div className="mt-3 space-y-2">
                                          {attempt.responses.map(
                                            (
                                              response: any,
                                              responseIndex: number
                                            ) => (
                                              <div
                                                key={response.questionId}
                                                className="rounded-md border bg-background p-3 text-sm"
                                              >
                                                <p className="font-semibold">
                                                  Question {responseIndex + 1}
                                                </p>
                                                <AcademyStructuredText
                                                  text={response.prompt}
                                                  className="mt-2 text-sm"
                                                />
                                                {response.questionType ===
                                                "free_text" ? (
                                                  <p className="mt-2 whitespace-pre-wrap rounded-md bg-muted/60 p-2 leading-6">
                                                    {response.responseText ||
                                                      "No written answer saved"}
                                                  </p>
                                                ) : (
                                                  <p className="mt-2 text-muted-foreground">
                                                    Selected:{" "}
                                                    <strong
                                                      className={
                                                        response.selectedAnswer ===
                                                        response.correctAnswer
                                                          ? "text-emerald-700"
                                                          : "text-rose-700"
                                                      }
                                                    >
                                                      {response.selectedAnswer ||
                                                        "No answer"}
                                                    </strong>
                                                    {response.correctAnswer && (
                                                      <>
                                                        {" "}
                                                        · Correct:{" "}
                                                        <strong>
                                                          {
                                                            response.correctAnswer
                                                          }
                                                        </strong>
                                                      </>
                                                    )}
                                                  </p>
                                                )}
                                                <p className="mt-2 text-xs text-muted-foreground">
                                                  Score:{" "}
                                                  {response.score ??
                                                    "Awaiting marking"}
                                                  {response.feedback
                                                    ? ` · Feedback: ${response.feedback}`
                                                    : ""}
                                                </p>
                                              </div>
                                            )
                                          )}
                                        </div>
                                      </div>
                                    )
                                  )}
                                </div>
                              )}
                            </article>
                          ))}
                        </div>
                        )}
                      </section>
                      );
                    })}
                    {normalisedLessonSearch && !review.modules.some((module: any) => module.title.toLocaleLowerCase().includes(normalisedLessonSearch) || module.lessons.some((lesson: any) => lesson.title.toLocaleLowerCase().includes(normalisedLessonSearch))) && (
                      <div className="rounded-xl border border-dashed bg-muted/15 p-6 text-center text-sm text-muted-foreground">
                        No module or lesson matches “{lessonSearch.trim()}”.
                      </div>
                    )}
                  </div>
                </div>
                <aside className="space-y-4">
                  <div className="min-w-0 portal-panel rounded-xl border bg-card p-4">
                    <p className="text-sm font-semibold">Review guidance</p>
                    <ul className="mt-2 list-disc space-y-2 pl-5 text-sm leading-6 text-muted-foreground">
                      <li>
                        Use the written assessment queue above to grade
                        submissions awaiting marking.
                      </li>
                      <li>
                        Each selected answer and written response remains
                        visible here for audit.
                      </li>
                      <li>
                        Saved acknowledgements show that the learner explicitly
                        confirmed a lesson or feedback.
                      </li>
                    </ul>
                  </div>
                  <div className="min-w-0 portal-panel rounded-xl border bg-card p-4">
                    <p className="text-sm font-semibold">Academy activity</p>
                    {review.audit.length ? (
                      <div className="mt-3 space-y-3">
                        {review.audit.map((event: any) => (
                          <div
                            key={event.id}
                            className="border-l-2 border-border pl-3"
                          >
                            <p className="text-sm leading-5">{event.summary}</p>
                            <p className="mt-1 text-xs text-muted-foreground">
                              {formatDateTime(event.createdAt)}
                            </p>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-2 text-sm text-muted-foreground">
                        No recorded Academy activity yet.
                      </p>
                    )}
                  </div>
                </aside>
              </div>
            </>
          )}
      </div>
    </section>
  );
}
