import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  BookOpenCheck,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Eye,
  GraduationCap,
  MailCheck,
  RefreshCw,
  Search,
  ShieldAlert,
  UserPlus,
  UsersRound,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import {
  markingDraftBindings,
  useAcademyMarkingDrafts,
} from "@/hooks/useAcademyMarkingDrafts";
import { AcademyWorkspaceNav } from "@/components/AcademyWorkspaceNav";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSearch } from "wouter";
import { HQ_ACADEMY_ATTENTION, hqAttentionParam } from "@shared/management-hq-attention-links";
import {
  AssessmentSupportQueue,
  DocumentAssessmentQueue,
  LearnerManager,
  WrittenAssessmentQueue,
} from "./AdminAcademy";

const formatDate = (value: Date | string | null | undefined) =>
  value
    ? new Date(value).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "—";
const formatDateTime = (value: Date | string | null | undefined) =>
  value
    ? new Date(value).toLocaleString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "No activity recorded";
const formatDuration = (value: number | null | undefined) => {
  const seconds = Math.max(0, Number(value || 0));
  if (!seconds) return "Not recorded";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours ? `${hours}h ${minutes}m` : `${Math.max(1, minutes)}m`;
};

type Tab = "overview" | "learners" | "assessments" | "curriculum";

type LearnerQueueItem = {
  enrollment: { status: string };
  completion: { percentage: number };
  lastActivityAt: Date | string | null;
  inactiveDays: number | null;
  learner: { name: string | null };
};

/**
 * The default Academy work queue is an operational view, rather than a
 * historical register. Keep people visibly working through incomplete
 * learning at the top, then retain every completed or waived record below.
 */
function learnerWorkQueuePriority(item: LearnerQueueItem) {
  const incomplete = item.completion.percentage < 100;
  if (item.enrollment.status === "in_progress" && incomplete) {
    return item.inactiveDays !== null && item.inactiveDays < 7 ? 0 : 1;
  }
  if (item.enrollment.status === "assigned" && incomplete) return 2;
  if (item.enrollment.status === "completed") return 3;
  if (item.enrollment.status === "waived") return 4;
  return 5;
}

function learnerActivityTimestamp(value: Date | string | null) {
  if (!value) return 0;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function MetricCard({
  label,
  value,
  detail,
  tone = "default",
  icon,
}: {
  label: string;
  value: string | number;
  detail: string;
  tone?: "default" | "amber" | "rose" | "mint";
  icon: React.ReactNode;
}) {
  const styles =
    tone === "rose"
      ? "border-rose-200 bg-rose-50/70"
      : tone === "amber"
        ? "border-amber-200 bg-amber-50/70"
        : tone === "mint"
          ? "border-border bg-secondary"
          : "bg-card";
  return (
    <section className={`rounded-2xl border p-4 shadow-sm ${styles}`}>
      <div className="min-w-0 flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[.13em] text-muted-foreground">
            {label}
          </p>
          <p className="mt-2 text-3xl font-bold tracking-tight">{value}</p>
          <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
            {detail}
          </p>
        </div>
        <span className="rounded-xl bg-background/80 p-2 text-primary shadow-sm">
          {icon}
        </span>
      </div>
    </section>
  );
}

function TabButton({
  active,
  children,
  onClick,
  count,
}: {
  active: boolean;
  children: React.ReactNode;
  onClick: () => void;
  count?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold transition ${active ? "bg-primary text-white shadow-sm" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}
    >
      {children}
      {count !== undefined && (
        <span
          className={`rounded-full px-1.5 py-0.5 text-xs ${active ? "bg-white/15 text-white" : "bg-muted"}`}
        >
          {count}
        </span>
      )}
    </button>
  );
}

export default function AdminAcademyProgressInsights() {
  const utils = trpc.useUtils();
  const [tab, setTab] = useState<Tab>("overview");
  const [courseId, setCourseId] = useState<number | null>(null);
  const [learnerSearch, setLearnerSearch] = useState("");
  const [learnerPage, setLearnerPage] = useState(1);
  const [riskFilter, setRiskFilter] = useState<
    "all" | "attention" | "overdue" | "inactive" | "marking"
  >("all");
  const routeSearch = useSearch();
  useEffect(() => {
    const preset = hqAttentionParam(routeSearch, HQ_ACADEMY_ATTENTION);
    const rawCourseId = new URLSearchParams(routeSearch).get("enrolCourseId");
    const parsedCourseId = rawCourseId && /^[1-9]\d*$/.test(rawCourseId) ? Number(rawCourseId) : null;
    const enrolCourseId = parsedCourseId !== null && Number.isSafeInteger(parsedCourseId) ? parsedCourseId : null;
    setTab(enrolCourseId ? "learners" : preset === "marking" ? "assessments" : preset ? "learners" : "overview");
    setEnrolmentCourseId(enrolCourseId);
    setRiskFilter(preset === "inactive" || preset === "overdue" ? preset : "all");
    setCourseId(null); setLearnerSearch(""); setLearnerPage(1);
  }, [routeSearch]);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [enrolmentCourseId, setEnrolmentCourseId] = useState<number | null>(null);
  const enrolmentInFlight = useRef(false);
  const [dueDate, setDueDate] = useState("");
  const [reviewEnrollmentId, setReviewEnrollmentId] = useState<number | null>(
    null
  );
  const [aiReviewingAttemptId, setAiReviewingAttemptId] = useState<
    number | null
  >(null);
  const [migrationStageSearch, setMigrationStageSearch] = useState("");
  const [migrationStageFilter, setMigrationStageFilter] = useState<
    "all" | "training" | "missing" | "legacy"
  >("all");
  const [migrationStagePage, setMigrationStagePage] = useState(1);
  const [classifyingMigrationAgentId, setClassifyingMigrationAgentId] =
    useState<number | null>(null);
  const [selectedMigrationAgentIds, setSelectedMigrationAgentIds] = useState<
    number[]
  >([]);

  const coursesQuery = trpc.academy.admin.courses.useQuery();
  const courses = coursesQuery.data ?? [];
  const coursesError = coursesQuery.isError || !!coursesQuery.error;
  const coursesReady = !coursesQuery.isLoading && !coursesError && coursesQuery.data !== undefined;
  const insights = trpc.academy.admin.insights.useQuery(
    courseId ? { courseId } : undefined
  );
  const sessionLock = usePortalSessionLock();
  const markingIdentity = trpc.auth.me.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  const markingActorId = markingIdentity.data?.id ?? null;
  const canSaveMarkingDrafts =
    !sessionLock.locked && !markingIdentity.isLoading &&
    !markingIdentity.isError && !!markingIdentity.data?.isActive &&
    !markingIdentity.data.mustChangePassword &&
    ["admin", "super_admin"].includes(markingIdentity.data.role);
  const writtenQueueQuery = trpc.academy.admin.markingQueue.useQuery();
  const documentQueueQuery = trpc.academy.admin.documentMarkingQueue.useQuery();
  const markingQueue = writtenQueueQuery.data ?? [];
  const documentMarkingQueue = documentQueueQuery.data ?? [];
  const {
    drafts: gradingDrafts, setDrafts: setGradingDrafts,
    status: writtenDraftStatus, captureDraft: captureWrittenDraft,
  } = useAcademyMarkingDrafts<{
    feedback: string;
    responses: Record<number, { score: number; feedback: string }>;
  }>({
    actorId: markingActorId, kind: "admin-written", format: "admin-written",
    enabled: canSaveMarkingDrafts && !writtenQueueQuery.isLoading && !writtenQueueQuery.isError && writtenQueueQuery.data !== undefined,
    bindings: markingDraftBindings(markingQueue),
  });
  const {
    drafts: documentGradingDrafts, setDrafts: setDocumentGradingDrafts,
    status: documentDraftStatus, captureDraft: captureDocumentDraft,
  } = useAcademyMarkingDrafts<{ score: number; feedback: string }>({
    actorId: markingActorId, kind: "admin-documents", format: "admin-documents",
    enabled: canSaveMarkingDrafts && !documentQueueQuery.isLoading && !documentQueueQuery.isError && documentQueueQuery.data !== undefined,
    bindings: markingDraftBindings(documentMarkingQueue),
  });
  const { data: supportQueue = [] } =
    trpc.academy.admin.supportQueue.useQuery();
  const agentsQuery = trpc.academy.admin.enrolmentAgents.useQuery();
  const agents = agentsQuery.data ?? [];
  const agentsError = agentsQuery.isError || !!agentsQuery.error;
  const agentsReady = !agentsQuery.isLoading && !agentsError && agentsQuery.data !== undefined;
  const selectedCourse = courses.find(course => course.id === courseId) ?? null;
  const bulkMigrationPreview = trpc.academy.admin.bulkMigrationPreview.useQuery(
    { courseId: selectedCourse?.id ?? 0 },
    { enabled: !!selectedCourse }
  );
  const migrationStageReview =
    trpc.academy.admin.migrationStageReviewQueue.useQuery(
      {
        courseId: selectedCourse?.id ?? 0,
        query: migrationStageSearch || undefined,
        filter: migrationStageFilter,
        page: migrationStagePage,
        pageSize: 25,
      },
      { enabled: !!selectedCourse }
    );
  const metrics = insights.data?.metrics;

  const invalidate = () => {
    utils.academy.admin.insights.invalidate();
    utils.academy.admin.markingQueue.invalidate();
    utils.academy.admin.documentMarkingQueue.invalidate();
    utils.academy.admin.supportQueue.invalidate();
    utils.academy.admin.learnerReview.invalidate();
    utils.academy.admin.courses.invalidate();
    utils.academy.admin.bulkMigrationPreview.invalidate();
    utils.academy.admin.migrationStageReviewQueue.invalidate();
    utils.academy.agent.home.invalidate();
    utils.academy.agent.course.invalidate();
  };
  const enroll = trpc.academy.admin.enroll.useMutation({
    onSuccess: result => {
      toast.success(
        result.created ? "Agent enrolled" : "Agent is already enrolled"
      );
      invalidate();
    },
    onError: error => toast.error(error.message),
    onSettled: () => { enrolmentInFlight.current = false; },
  });
  const bulkMigrateOriginalTraining =
    trpc.academy.admin.bulkMigrateOriginalTraining.useMutation({
      onSuccess: result => {
        toast.success(
          `${result.eligibleAgents} agent${result.eligibleAgents === 1 ? "" : "s"} processed: ${result.automaticallyCompleted} completed from original training and ${result.manualProgress} left for manual progress updates.`
        );
        invalidate();
      },
      onError: error => toast.error(error.message),
    });
  const classifyMigrationTrainingStage =
    trpc.academy.admin.classifyMigrationTrainingStage.useMutation({
      onMutate: variables => setClassifyingMigrationAgentId(variables.agentId),
      onSuccess: result => {
        toast.success(
          result.changed
            ? `${result.trainingStage} recorded in the Academy migration audit`
            : "This agent already has that training stage"
        );
        invalidate();
      },
      onError: error => toast.error(error.message),
      onSettled: () => setClassifyingMigrationAgentId(null),
    });
  const bulkClassifyMigrationTrainingStage =
    trpc.academy.admin.bulkClassifyMigrationTrainingStage.useMutation({
      onSuccess: result => {
        toast.success(
          `${result.classified} agent${result.classified === 1 ? "" : "s"} classified as Training`
        );
        invalidate();
      },
      onError: error => toast.error(error.message),
    });
  const bulkUpdateMigrationTrainingStages =
    trpc.academy.admin.bulkUpdateMigrationTrainingStages.useMutation({
      onSuccess: result => {
        const completionNote = result.automaticallyCompleted
          ? ` ${result.automaticallyCompleted} selected learner${result.automaticallyCompleted === 1 ? "" : "s"} had ${result.course.title} recorded as complete from original training.`
          : " Selected Training agents keep their Academy progress for manual review.";
        toast.success(
          `${result.changed} stage${result.changed === 1 ? "" : "s"} updated to ${result.trainingStage}.${completionNote}`
        );
        setSelectedMigrationAgentIds([]);
        invalidate();
      },
      onError: error => toast.error(error.message),
    });
  const overrideCompletion = trpc.academy.admin.overrideCompletion.useMutation({
    onSuccess: () => {
      toast.success("Completion record updated");
      invalidate();
    },
    onError: error => toast.error(error.message),
  });
  const recordMigrationCompletion = trpc.academy.admin.recordMigrationCompletion.useMutation({
    onSuccess: result => {
      toast.success(
        result.courseCompleted
          ? `${result.recordedLessonIds.length} lesson${result.recordedLessonIds.length === 1 ? "" : "s"} recorded — ${result.courseTitle} is now complete`
          : `${result.recordedLessonIds.length} original-training lesson${result.recordedLessonIds.length === 1 ? "" : "s"} recorded as complete`
      );
      invalidate();
    },
    onError: error => toast.error(error.message),
  });
  const resetModuleOriginalTrainingCompletion =
    trpc.academy.admin.resetModuleOriginalTrainingCompletion.useMutation({
      onSuccess: result => {
        const skipped = result.skippedLessonIdsWithAssessmentHistory.length;
        toast.success(
          `${result.resetLessonIds.length} original-training completion${result.resetLessonIds.length === 1 ? "" : "s"} reset${result.courseReopened ? "; course reopened" : ""}${skipped ? `. ${skipped} lesson${skipped === 1 ? "" : "s"} with genuine assessment history retained` : ""}`
        );
        invalidate();
      },
      onError: error => toast.error(error.message),
    });
  const approveAccreditation =
    trpc.academy.admin.approveAccreditation.useMutation({
      onSuccess: () => {
        toast.success("Agent is now Accredited");
        invalidate();
      },
      onError: error => toast.error(error.message),
    });
  const markWrittenAssessment =
    trpc.academy.admin.markWrittenAssessment.useMutation({
      onMutate: variables => ({
        draftActorId: markingActorId,
        releaseDraft: captureWrittenDraft(variables.attemptId, draft =>
          draft.feedback === variables.feedback &&
          Object.keys(draft.responses).length === variables.responses.length &&
          variables.responses.every(response =>
            draft.responses[response.questionId]?.score === response.score &&
            draft.responses[response.questionId]?.feedback === response.feedback
          )
        ),
      }),
      onSuccess: (_result, _variables, context) => {
        if (context?.draftActorId !== markingActorId) return;
        context.releaseDraft();
        toast.success("Assessment marked and feedback sent to the agent");
        invalidate();
      },
      onError: error => toast.error(error.message),
    });
  const markDocumentAssessment =
    trpc.academy.admin.markDocumentAssessment.useMutation({
      onMutate: variables => ({
        draftActorId: markingActorId,
        releaseDraft: captureDocumentDraft(variables.attemptId, draft =>
          draft.score === variables.score && draft.feedback === variables.feedback
        ),
      }),
      onSuccess: (_result, _variables, context) => {
        if (context?.draftActorId !== markingActorId) return;
        context.releaseDraft();
        toast.success("Document assessment marked and feedback sent to the agent");
        invalidate();
      },
      onError: error => toast.error(error.message),
    });
  const generateAiMarkingReview =
    trpc.academy.admin.generateAiMarkingReview.useMutation({
      onMutate: variables => setAiReviewingAttemptId(variables.attemptId),
      onSuccess: result => {
        toast.success(
          `AI review prepared for ${result.reviewedResponses} written ${result.reviewedResponses === 1 ? "answer" : "answers"}. Staff approval is still required.`
        );
        invalidate();
      },
      onError: error => toast.error(error.message),
      onSettled: () => setAiReviewingAttemptId(null),
    });
  const resetQuestionAttempts =
    trpc.academy.admin.resetQuestionAttempts.useMutation({
      onSuccess: () => {
        toast.success("Question reopened after staff support");
        invalidate();
      },
      onError: error => toast.error(error.message),
    });
  const sendDueReminders = trpc.academy.admin.sendDueReminders.useMutation({
    onSuccess: ({ sent }) =>
      toast.success(
        sent
          ? `Sent ${sent} due reminder${sent === 1 ? "" : "s"}`
          : "No due Academy reminders to send"
      ),
    onError: error => toast.error(error.message),
  });

  const learners = useMemo(
    () => {
      const matchingLearners = (insights.data?.learners ?? []).filter(item => {
        const query = learnerSearch.trim().toLowerCase();
        const matchingQuery =
          !query ||
          `${item.learner.name || ""} ${item.learner.email || ""} ${item.course.title}`
            .toLowerCase()
            .includes(query);
        const needsAttention =
          item.due.overdue ||
          (item.inactiveDays !== null && item.inactiveDays >= 7) ||
          item.assessment.awaitingMarking > 0 ||
          item.assessment.feedbackPending > 0 ||
          item.assessment.supportLocks > 0;
        const matchingRisk =
          riskFilter === "all" ||
          (riskFilter === "attention" && needsAttention) ||
          (riskFilter === "overdue" && item.due.overdue) ||
          (riskFilter === "inactive" &&
            (item.inactiveDays === null || item.inactiveDays >= 7)) ||
          (riskFilter === "marking" &&
            (item.assessment.awaitingMarking > 0 ||
              item.assessment.feedbackPending > 0 ||
              item.assessment.supportLocks > 0));
        return matchingQuery && matchingRisk;
      });

      // Other focused views already narrow the list to a staff concern. The
      // default all-records view should start with people genuinely learning,
      // not hundreds of historic 100% migration completions.
      if (riskFilter !== "all") return matchingLearners;

      return [...matchingLearners].sort((left, right) => {
        const priorityDifference =
          learnerWorkQueuePriority(left) - learnerWorkQueuePriority(right);
        if (priorityDifference) return priorityDifference;

        const activityDifference =
          learnerActivityTimestamp(right.lastActivityAt) -
          learnerActivityTimestamp(left.lastActivityAt);
        if (activityDifference) return activityDifference;

        const progressDifference =
          right.completion.percentage - left.completion.percentage;
        if (progressDifference) return progressDifference;

        return (left.learner.name ?? "").localeCompare(
          right.learner.name ?? ""
        );
      });
    },
    [insights.data?.learners, learnerSearch, riskFilter]
  );
  const learnersPerPage = 25;
  const learnerPageCount = Math.max(
    1,
    Math.ceil(learners.length / learnersPerPage)
  );
  const safeLearnerPage = Math.min(learnerPage, learnerPageCount);
  const visibleLearners = useMemo(
    () =>
      learners.slice(
        (safeLearnerPage - 1) * learnersPerPage,
        safeLearnerPage * learnersPerPage
      ),
    [learners, safeLearnerPage]
  );

  useEffect(() => {
    setLearnerPage(1);
  }, [courseId, learnerSearch, riskFilter]);
  useEffect(() => {
    setMigrationStagePage(1);
    setSelectedMigrationAgentIds([]);
  }, [courseId, migrationStageSearch, migrationStageFilter]);
  const agentOptions = useMemo(
    () =>
      agents
        .filter(agent => agent.role === "agent")
        .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "")),
    [agents]
  );
  const publishedCourses = useMemo(
    () => courses.filter(course => course.status === "published"),
    [courses]
  );
  const selectedEnrolmentCourse = publishedCourses.find(course =>
    course.id === enrolmentCourseId && Number.isSafeInteger(course.id) && course.id > 0
  ) ?? null;
  const selectedEnrolmentAgent = agentOptions.find(agent =>
    selectedAgentId !== "" && agent.id === Number(selectedAgentId) &&
    Number.isSafeInteger(agent.id) && agent.id > 0
  ) ?? null;
  const canEnrol = coursesReady && agentsReady && !!selectedEnrolmentCourse &&
    !!selectedEnrolmentAgent && !enroll.isPending;

  function enrolSelectedAgent() {
    if (!canEnrol || !selectedEnrolmentCourse || !selectedEnrolmentAgent || enrolmentInFlight.current) return;
    enrolmentInFlight.current = true;
    enroll.mutate({
      agentId: selectedEnrolmentAgent.id,
      courseId: selectedEnrolmentCourse.id,
      dueDate: dueDate ? new Date(`${dueDate}T12:00:00`) : null,
    });
  }

  function override(
    enrollmentId: number,
    action: "complete" | "reopen" | "waive"
  ) {
    const reason = window.prompt(
      action === "reopen"
        ? "Why is this course being reopened?"
        : `Reason for this staff ${action} override:`
    );
    if (reason?.trim())
      overrideCompletion.mutate({ enrollmentId, action, reason });
  }
  function recordOriginalTrainingCompletion(input: {
    enrollmentId: number;
    scope: "lesson" | "module";
    lessonId?: number;
    moduleId?: number;
    label: string;
  }) {
    const reason = window.prompt(
      `Why can ${input.label} be recorded as complete from the original training? This will be kept in the Academy audit history.`
    );
    if (reason?.trim())
      recordMigrationCompletion.mutate({
        enrollmentId: input.enrollmentId,
        scope: input.scope,
        lessonId: input.lessonId,
        moduleId: input.moduleId,
        reason,
      });
  }
  function resetOriginalTrainingModuleCompletion(input: {
    enrollmentId: number;
    moduleId: number;
    label: string;
  }) {
    const reason = window.prompt(
      `Reset staff-recorded original-training completion in ${input.label}? This reopens only lessons completed by staff migration, preserves genuine learner attempts and answers, and is kept in the Academy audit history.\n\nWhy is this module being reset?`
    );
    if (reason?.trim()) {
      resetModuleOriginalTrainingCompletion.mutate({
        enrollmentId: input.enrollmentId,
        moduleId: input.moduleId,
        reason,
      });
    }
  }
  function accredit(agentId: number) {
    const reason = window.prompt(
      "Why is this agent ready to become Accredited?"
    );
    if (reason?.trim()) approveAccreditation.mutate({ agentId, reason });
  }
  function confirmBulkMigration() {
    if (!selectedCourse || !bulkMigrationPreview.data) return;
    const preview = bulkMigrationPreview.data;
    const confirmation = window.prompt(
      `Bulk enrol ${preview.eligibleAgents} eligible agent${preview.eligibleAgents === 1 ? "" : "s"} into ${preview.course.title}?\n\n` +
        `${preview.progress.automaticallyComplete} Agent Accelerator / Accredited agent${preview.progress.automaticallyComplete === 1 ? "" : "s"} will have every lesson recorded as complete from original training.\n` +
        `${preview.progress.manualProgress} Training agent${preview.progress.manualProgress === 1 ? "" : "s"} will be enrolled with progress left untouched for staff to update manually.\n\n` +
        `${preview.excluded.inNotice} in notice and ${preview.excluded.cancelled} cancelled agent${preview.excluded.inNotice + preview.excluded.cancelled === 1 ? " is" : "s are"} excluded. Existing learner history is preserved; no agent emails are sent.\n\nType BULK ENROL to continue.`
    );
    if (confirmation === "BULK ENROL") {
      bulkMigrateOriginalTraining.mutate({
        courseId: selectedCourse.id,
        confirmation: "BULK ENROL",
      });
    } else if (confirmation !== null) {
      toast.error('No changes made. Type "BULK ENROL" exactly to confirm.');
    }
  }
  function classifyMigrationAgent(
    agent: { id: number; name: string | null; email: string | null }
  ) {
    classifyMigrationTrainingStage.mutate({ agentId: agent.id, trainingStage: "Training" });
  }
  function confirmBulkTrainingClassification(sourceCategory: "missing" | "legacy") {
    if (!selectedCourse || !migrationStageReview.data) return;
    const count = migrationStageReview.data.counts[sourceCategory];
    if (!count) return;
    const description = sourceCategory === "missing" ? "missing" : "legacy/unrecognised";
    const confirmation = window.prompt(
      `Classify all ${count} current agent${count === 1 ? "" : "s"} with a ${description} Academy stage as Training?\n\nThis does not enrol anyone, mark lessons complete, create assessment attempts or send emails. Every change is recorded in the Academy audit history.\n\nType CLASSIFY AS TRAINING to continue.`
    );
    if (confirmation === "CLASSIFY AS TRAINING") {
      bulkClassifyMigrationTrainingStage.mutate({
        courseId: selectedCourse.id,
        sourceCategory,
        confirmation: "CLASSIFY AS TRAINING",
      });
    } else if (confirmation !== null) {
      toast.error('No changes made. Type "CLASSIFY AS TRAINING" exactly to continue.');
    }
  }
  function toggleMigrationAgentSelection(agentId: number, checked: boolean) {
    setSelectedMigrationAgentIds(current =>
      checked
        ? current.includes(agentId)
          ? current
          : [...current, agentId]
        : current.filter(id => id !== agentId)
    );
  }
  function confirmSelectedMigrationStage(
    trainingStage: "Training" | "Agent Accelerator" | "Accredited"
  ) {
    if (!selectedCourse || !selectedMigrationAgentIds.length) return;
    const count = selectedMigrationAgentIds.length;
    const outcome = trainingStage === "Training"
      ? "Their Academy progress will remain unchanged for manual review."
      : `Every lesson in ${selectedCourse.title} will be recorded as complete from original training. No assessment attempts are created.`;
    const acceleratorNote = trainingStage === "Agent Accelerator"
      ? " Their Accelerator journey and eligible entry Action will also start."
      : "";
    const confirmation = window.prompt(
      `Set ${count} selected current agent${count === 1 ? "" : "s"} to ${trainingStage}?\n\n${outcome}${acceleratorNote}\n\nThis records an Academy audit event for each agent. In Notice and cancelled agents are blocked.\n\nType UPDATE SELECTED STAGES to continue.`
    );
    if (confirmation === "UPDATE SELECTED STAGES") {
      bulkUpdateMigrationTrainingStages.mutate({
        courseId: selectedCourse.id,
        agentIds: selectedMigrationAgentIds,
        trainingStage,
        confirmation: "UPDATE SELECTED STAGES",
      });
    } else if (confirmation !== null) {
      toast.error('No changes made. Type "UPDATE SELECTED STAGES" exactly to continue.');
    }
  }
  function resetQuestion(item: any) {
    const reason = window.prompt(
      `What support has been provided to ${item.agent.name || item.agent.email} before reopening this question?`
    );
    if (reason?.trim())
      resetQuestionAttempts.mutate({
        enrollmentId: item.enrollment.id,
        lessonId: item.lesson.id,
        questionId: item.question.id,
        reason,
      });
  }
  function openLearner(item: any) {
    setCourseId(item.course.id);
    setReviewEnrollmentId(item.enrollment.id);
    setTab("learners");
  }

  if (insights.isLoading)
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-48 rounded-3xl bg-muted" />
        <div className="min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, index) => (
            <div key={index} className="h-36 rounded-2xl bg-muted" />
          ))}
        </div>
      </div>
    );
  if (!insights.data || !metrics)
    return (
      <section className="rounded-2xl border border-destructive/30 bg-destructive/5 p-6">
        <h1 className="text-xl font-bold">
          Academy Progress &amp; Insights could not be loaded
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          No Academy records have been changed. Refresh the page or try again.
        </p>
        <Button
          className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-4"
          variant="outline"
          onClick={() => insights.refetch()}
        >
          <RefreshCw className="mr-2" size={16} />
          Retry
        </Button>
      </section>
    );

  const activeCourseLabel = selectedCourse?.title || "All Academy courses";
  const courseMarking = courseId
    ? markingQueue.filter(item => item.course.id === courseId)
    : markingQueue;
  const courseDocumentMarking = courseId
    ? documentMarkingQueue.filter(item => item.course.id === courseId)
    : documentMarkingQueue;
  const courseSupport = courseId
    ? supportQueue.filter(item => item.course.id === courseId)
    : supportQueue;
  const curriculumLessons = insights.data.curriculum.lessons.filter(
    item => !courseId || item.courseId === courseId
  );
  const curriculumQuestions = insights.data.curriculum.questions.filter(
    item => !courseId || item.courseId === courseId
  );

  return (
    <div className="portal-page mx-auto max-w-7xl space-y-6">
      <header className="min-w-0 portal-page-header portal-panel rounded-2xl border border-border bg-card   p-6 text-foreground shadow-sm md:p-8">
        <div className="min-w-0 flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="min-w-0 flex items-center gap-2 text-sm font-semibold text-primary">
              <BarChart3 size={18} /> Academy Progress &amp; Insights
            </div>
            <h1 className="mt-2 text-3xl font-bold tracking-tight">
              See learning, act early.
            </h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">
              A dedicated LMS operations space for enrolment, progress, marking,
              support locks, active study time and curriculum friction. All
              activity timestamps display in local time.
            </p>
          </div>
          <div className="rounded-2xl border border-border bg-secondary p-3 text-sm">
            <p className="font-semibold">Recorded active time</p>
            <p className="mt-1 text-muted-foreground">
              Visible-session pulses only — useful for support, not a timesheet.
            </p>
          </div>
        </div>
      </header>

      <AcademyWorkspaceNav active="learners" />

      <section className="min-w-0 portal-panel rounded-2xl border bg-card p-4 shadow-sm">
        <div className="min-w-0 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 flex flex-wrap gap-1">
            <TabButton
              active={tab === "overview"}
              onClick={() => setTab("overview")}
            >
              Overview
            </TabButton>
            <TabButton
              active={tab === "learners"}
              onClick={() => setTab("learners")}
              count={metrics.enrolments.total}
            >
              Learners
            </TabButton>
            <TabButton
              active={tab === "assessments"}
              onClick={() => setTab("assessments")}
              count={
                metrics.assessments.awaitingMarking +
                metrics.assessments.supportLocks
              }
            >
              Assessments &amp; support
            </TabButton>
            <TabButton
              active={tab === "curriculum"}
              onClick={() => setTab("curriculum")}
            >
              Curriculum insights
            </TabButton>
          </div>
          <div className="min-w-0 portal-action-row flex flex-wrap items-center gap-2 flex-col items-stretch sm:flex-row sm:items-center">
            <Label htmlFor="academy-insights-course" className="sr-only">
              Course filter
            </Label>
            <select
              id="academy-insights-course"
              className="h-10 max-w-[270px] rounded-md border bg-background px-3 text-sm"
              value={courseId ?? ""}
              disabled={!coursesReady}
              onChange={event => {
                setCourseId(
                  event.target.value ? Number(event.target.value) : null
                );
                setReviewEnrollmentId(null);
              }}
            >
              <option value="">All Academy courses</option>
              {courses.map(course => (
                <option key={course.id} value={course.id}>
                  {course.title} · {course.status}
                </option>
              ))}
            </select>
            <Button
              size="icon"
              variant="outline"
              title="Refresh Academy insights"
              onClick={() => insights.refetch()}
            >
              <RefreshCw size={16} />
            </Button>
          </div>
        </div>
        {coursesError ? (
          <div role="alert" className="mt-3 text-sm text-destructive">
            <p>Academy courses could not be loaded. No enrolment can be submitted until courses are available.</p>
            <Button className="mt-2" variant="outline" onClick={() => coursesQuery.refetch()}>
              Retry courses
            </Button>
          </div>
        ) : !coursesReady ? (
          <p role="status" className="mt-3 text-sm text-muted-foreground">Loading Academy courses…</p>
        ) : null}
      </section>

      {tab === "overview" && (
        <div className="space-y-6">
          <section className="min-w-0 grid gap-5 lg:grid-cols-[1.25fr_.75fr]">
            <article className="min-w-0 portal-panel rounded-2xl border bg-card p-5 shadow-sm">
              <p className="text-xs font-semibold uppercase tracking-[.15em] text-muted-foreground">
                Priorities
              </p>
              <h2 className="mt-1 text-xl font-bold">
                Where staff attention is needed
              </h2>
              <div className="min-w-0 mt-5 grid gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => {
                    setTab("learners");
                    setRiskFilter("overdue");
                  }}
                  className="rounded-xl border border-rose-200 bg-rose-50/60 p-4 text-left transition hover:bg-rose-100/70"
                >
                  <p className="font-semibold">Chase overdue learners</p>
                  <p className="mt-1 text-2xl font-bold text-rose-700">
                    {metrics.due.overdue}
                  </p>
                  <p className="mt-1 text-xs text-rose-800">
                    Open filtered learner records
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTab("learners");
                    setRiskFilter("inactive");
                  }}
                  className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 text-left transition hover:bg-amber-100/70"
                >
                  <p className="font-semibold">Re-engage inactive learners</p>
                  <p className="mt-1 text-2xl font-bold text-amber-700">
                    {metrics.inactivity.inactive7Plus}
                  </p>
                  <p className="mt-1 text-xs text-amber-800">
                    7+ days since visible Academy activity
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setTab("assessments")}
                  className="rounded-xl border border-sky-200 bg-sky-50/60 p-4 text-left transition hover:bg-sky-100/70"
                >
                  <p className="font-semibold">Mark written work</p>
                  <p className="mt-1 text-2xl font-bold text-sky-700">
                    {metrics.assessments.awaitingMarking}
                  </p>
                  <p className="mt-1 text-xs text-sky-800">
                    Each marked response sends feedback to the learner
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setTab("assessments")}
                  className="rounded-xl border border-violet-200 bg-violet-50/60 p-4 text-left transition hover:bg-violet-100/70"
                >
                  <p className="font-semibold">Resolve support locks</p>
                  <p className="mt-1 text-2xl font-bold text-violet-700">
                    {metrics.assessments.supportLocks}
                  </p>
                  <p className="mt-1 text-xs text-violet-800">
                    Provide support, then reopen only the locked question
                  </p>
                </button>
              </div>
            </article>
            <aside className="min-w-0 portal-panel rounded-2xl border bg-card p-5 shadow-sm">
              <p className="text-xs font-semibold uppercase tracking-[.15em] text-muted-foreground">
                Quick actions
              </p>
              <h2 className="mt-1 text-xl font-bold">Academy operations</h2>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                Apply reminders only to the selected course. Use the Learners
                view to enrol and review individual agents.
              </p>
              <Button
                className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-5 w-full"
                variant="outline"
                disabled={!courseId || sendDueReminders.isPending}
                onClick={() =>
                  courseId && sendDueReminders.mutate({ courseId })
                }
              >
                {sendDueReminders.isPending ? "Sending…" : "Send due reminders"}
              </Button>
              {!courseId && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Select an individual course above before sending reminders.
                </p>
              )}
              <Button
                className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-3 w-full"
                onClick={() => setTab("learners")}
              >
                Open learner records <ChevronRight className="ml-1" size={16} />
              </Button>
            </aside>
          </section>

          <section className="min-w-0 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              label="Enrolments"
              value={metrics.enrolments.total}
              detail={`${metrics.enrolments.uniqueLearners} unique learner${metrics.enrolments.uniqueLearners === 1 ? "" : "s"} · ${metrics.enrolments.assigned} not started`}
              icon={<UsersRound size={20} />}
            />
            <MetricCard
              label="In progress"
              value={metrics.enrolments.inProgress}
              detail={`${metrics.enrolments.completed} completed · ${metrics.enrolments.waived} waived`}
              tone="mint"
              icon={<BookOpenCheck size={20} />}
            />
            <MetricCard
              label="Overdue"
              value={metrics.due.overdue}
              detail={`${metrics.due.dueSoon} due within ${metrics.due.dueSoonDays} days`}
              tone={metrics.due.overdue ? "rose" : "default"}
              icon={<AlertTriangle size={20} />}
            />
            <MetricCard
              label="7+ days inactive"
              value={metrics.inactivity.inactive7Plus}
              detail={`${metrics.inactivity.inactive14Plus} at 14+ · ${metrics.inactivity.inactive30Plus} at 30+`}
              tone={metrics.inactivity.inactive7Plus ? "amber" : "default"}
              icon={<Activity size={20} />}
            />
            <MetricCard
              label="Awaiting marking"
              value={metrics.assessments.awaitingMarking}
              detail={`${metrics.assessments.feedbackPending} feedback acknowledgement${metrics.assessments.feedbackPending === 1 ? "" : "s"} pending`}
              tone={metrics.assessments.awaitingMarking ? "amber" : "default"}
              icon={<MailCheck size={20} />}
            />
            <MetricCard
              label="Support locks"
              value={metrics.assessments.supportLocks}
              detail="Current questions at the three-attempt threshold"
              tone={metrics.assessments.supportLocks ? "rose" : "default"}
              icon={<ShieldAlert size={20} />}
            />
            <MetricCard
              label="Recorded active time"
              value={formatDuration(metrics.activeTime.totalSeconds)}
              detail={`Average ${formatDuration(metrics.activeTime.averageSecondsPerRecordedLearner)} across ${metrics.activeTime.recordedLearners} active learner${metrics.activeTime.recordedLearners === 1 ? "" : "s"}`}
              icon={<Clock3 size={20} />}
            />
            <MetricCard
              label="No activity recorded"
              value={metrics.inactivity.noRecordedActivity}
              detail="In-progress learners with no visible Academy activity yet"
              icon={<Eye size={20} />}
            />
          </section>
        </div>
      )}

      {tab === "learners" && (
        <div className="space-y-6">
          <section className="min-w-0 portal-panel rounded-2xl border bg-card p-5 shadow-sm">
            <div className="min-w-0 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[.15em] text-muted-foreground">
                  Learner records
                </p>
                <h2 className="mt-1 text-xl font-bold">Academy work queue</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Search, filter and open an agent’s Academy record here. The
                  full learning history stays inside Academy; CRM has a separate
                  Academy summary for wider relationship management.
                </p>
                <p className="mt-2 text-xs font-medium text-primary">
                  Default order: active, incomplete learning first; completed
                  records remain available below.
                </p>
              </div>
              <div className="min-w-0 flex flex-wrap gap-2">
                <div className="relative">
                  <Search
                    className="absolute left-3 top-3 text-muted-foreground"
                    size={15}
                  />
                  <Input
                    className="w-full min-w-0 sm:w-[250px] pl-9"
                    value={learnerSearch}
                    placeholder="Search learner or course"
                    onChange={event => setLearnerSearch(event.target.value)}
                  />
                </div>
                <select
                  className="h-10 rounded-md border bg-background px-3 text-sm"
                  value={riskFilter}
                  onChange={event =>
                    setRiskFilter(event.target.value as typeof riskFilter)
                  }
                >
                  <option value="all">All records — active learning first</option>
                  <option value="attention">Needs attention</option>
                  <option value="overdue">Overdue only</option>
                  <option value="inactive">Inactive / no activity</option>
                  <option value="marking">Assessment action</option>
                </select>
              </div>
            </div>
            <div className="min-w-0 mt-4 flex flex-col gap-2 border-y py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
              <p className="font-medium">
                {learners.length} matching enrolment{learners.length === 1 ? "" : "s"}
              </p>
              <p className="text-xs text-muted-foreground">
                Showing {learners.length ? (safeLearnerPage - 1) * learnersPerPage + 1 : 0}–{Math.min(safeLearnerPage * learnersPerPage, learners.length)} of {learners.length}
              </p>
            </div>
            <div className="portal-table-scroll mt-2 overflow-x-auto">
              <table className="w-full min-w-[1080px] text-left text-sm">
                <thead className="border-b text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-2 py-3">Learner</th>
                    <th className="px-2 py-3">Course & progress</th>
                    <th className="px-2 py-3">Current section</th>
                    <th className="px-2 py-3">Activity</th>
                    <th className="px-2 py-3">Risk / assessment</th>
                    <th className="px-2 py-3 text-right">Record</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {visibleLearners.map(item => (
                    <tr key={item.enrollment.id}>
                      <td className="px-2 py-4">
                        <button
                          type="button"
                          className="font-semibold text-primary underline-offset-4 hover:underline"
                          onClick={() => openLearner(item)}
                          title="Open this agent's Academy record"
                        >
                          {item.learner.name || "Unnamed agent"}
                        </button>
                        <p className="text-xs text-muted-foreground">
                          {item.learner.email}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {item.learner.trainingStage || "Training"}
                        </p>
                      </td>
                      <td className="px-2 py-4">
                        <p className="font-medium">{item.course.title}</p>
                        <div className="min-w-0 mt-2 flex items-center gap-2">
                          <div className="h-2 w-24 overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full bg-primary"
                              style={{
                                width: `${item.completion.percentage}%`,
                              }}
                            />
                          </div>
                          <span className="font-semibold">
                            {item.completion.percentage}%
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {item.completion.completedRequiredLessons}/
                          {item.completion.requiredLessons} required
                        </p>
                      </td>
                      <td className="px-2 py-4">
                        <p className="max-w-52 font-medium leading-5">
                          {item.currentRequiredLesson?.title ||
                            "All required lessons complete"}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {item.due.date
                            ? `${item.due.overdue ? "Overdue" : "Due"} ${formatDate(item.due.date)}`
                            : "No deadline"}
                        </p>
                      </td>
                      <td className="px-2 py-4">
                        <p className="font-medium">
                          {formatDuration(item.activeTimeSeconds)}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {formatDateTime(item.lastActivityAt)}
                        </p>
                        {item.inactiveDays !== null && (
                          <p className="mt-1 text-xs text-muted-foreground">
                            {item.inactiveDays} day
                            {item.inactiveDays === 1 ? "" : "s"} inactive
                          </p>
                        )}
                      </td>
                      <td className="px-2 py-4">
                        <div className="min-w-0 flex flex-wrap gap-1.5">
                          {item.due.overdue && (
                            <span className="rounded-full bg-rose-100 px-2 py-1 text-xs font-semibold text-rose-800">
                              Overdue
                            </span>
                          )}
                          {(item.inactiveDays === null ||
                            item.inactiveDays >= 7) &&
                            item.enrollment.status === "in_progress" && (
                              <span className="rounded-full bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-800">
                                Inactive
                              </span>
                            )}
                          {item.assessment.awaitingMarking > 0 && (
                            <span className="rounded-full bg-sky-100 px-2 py-1 text-xs font-semibold text-sky-800">
                              {item.assessment.awaitingMarking} to mark
                            </span>
                          )}
                          {item.assessment.feedbackPending > 0 && (
                            <span className="rounded-full bg-violet-100 px-2 py-1 text-xs font-semibold text-violet-800">
                              Feedback pending
                            </span>
                          )}
                          {item.assessment.supportLocks > 0 && (
                            <span className="rounded-full bg-rose-100 px-2 py-1 text-xs font-semibold text-rose-800">
                              {item.assessment.supportLocks} lock
                              {item.assessment.supportLocks === 1 ? "" : "s"}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-2 py-4 text-right">
                        <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                          size="sm"
                          variant="outline"
                          onClick={() => openLearner(item)}
                        >
                          <Eye className="mr-1" size={14} />
                          Open Academy record
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {!learners.length && (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-2 py-10 text-center text-muted-foreground"
                      >
                        No learner records match this view.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {learners.length > learnersPerPage && (
              <div className="min-w-0 mt-4 flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">
                  Page {safeLearnerPage} of {learnerPageCount}
                </p>
                <div className="min-w-0 portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                  <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                    size="sm"
                    variant="outline"
                    disabled={safeLearnerPage === 1}
                    onClick={() => setLearnerPage(page => Math.max(1, page - 1))}
                  >
                    Previous
                  </Button>
                  <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                    size="sm"
                    variant="outline"
                    disabled={safeLearnerPage === learnerPageCount}
                    onClick={() => setLearnerPage(page => Math.min(learnerPageCount, page + 1))}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </section>

          <section className="rounded-2xl border-2 border-border bg-secondary p-5 shadow-sm md:p-6">
            <div className="min-w-0 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <div className="min-w-0 flex items-center gap-2 text-sm font-semibold text-primary">
                  <UserPlus size={18} /> Academy enrolment
                </div>
                <h2 className="mt-1 text-2xl font-bold tracking-tight">
                  Enrol an agent
                </h2>
                <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">
                  Choose a published course and an active agent, then set an
                  optional completion date. This creates the learner record used
                  for progress, assessments and staff review.
                </p>
              </div>
              <div className="rounded-xl border border-border bg-background/80 px-3 py-2 text-sm font-semibold">
                {coursesError ? "Courses unavailable" : !coursesReady ? "Loading courses…" : (
                  <>{publishedCourses.length} published course{publishedCourses.length === 1 ? "" : "s"} available</>
                )}
              </div>
            </div>
            {coursesError ? (
              <div role="alert" className="mt-5 rounded-xl border border-destructive/30 bg-background/80 p-4">
                <p className="font-semibold">Academy courses could not be loaded.</p>
                <p className="mt-1 text-sm text-muted-foreground">No enrolment has been submitted. Retry to choose a published course.</p>
                <Button className="mt-3" variant="outline" onClick={() => coursesQuery.refetch()}>
                  Retry courses
                </Button>
              </div>
            ) : !coursesReady ? (
              <p role="status" className="mt-5 text-sm text-muted-foreground">Loading published Academy courses…</p>
            ) : publishedCourses.length ? (
              <div className="min-w-0 mt-5 grid gap-3 lg:grid-cols-[minmax(240px,1fr)_minmax(260px,1fr)_180px_auto] lg:items-end">
                <div>
                  <Label htmlFor="academy-enrol-course">1. Course</Label>
                  <select
                    id="academy-enrol-course"
                    className="mt-1.5 h-10 w-full rounded-md border bg-background px-3 text-sm"
                    value={selectedEnrolmentCourse?.id ?? ""}
                    disabled={enroll.isPending}
                    onChange={event => {
                      setEnrolmentCourseId(
                        event.target.value ? Number(event.target.value) : null
                      );
                    }}
                  >
                    <option value="">Select a published course…</option>
                    {publishedCourses.map(course => (
                      <option key={course.id} value={course.id}>
                        {course.title}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label htmlFor="academy-enrol-agent">2. Agent</Label>
                  <select
                    id="academy-enrol-agent"
                    className="mt-1.5 h-10 w-full rounded-md border bg-background px-3 text-sm"
                    value={selectedEnrolmentAgent ? selectedAgentId : ""}
                    disabled={!agentsReady || enroll.isPending}
                    onChange={event => setSelectedAgentId(event.target.value)}
                  >
                    <option value="">{agentsError ? "Agents unavailable" : !agentsReady ? "Loading agents…" : "Select an active agent…"}</option>
                    {agentsReady && agentOptions.map(agent => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name || agent.email} · {agent.email}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label htmlFor="academy-enrol-due-date">
                    3. Due date{" "}
                    <span className="font-normal text-muted-foreground">
                      (optional)
                    </span>
                  </Label>
                  <Input
                    id="academy-enrol-due-date"
                    className="mt-1.5"
                    type="date"
                    value={dueDate}
                    onChange={event => setDueDate(event.target.value)}
                    disabled={enroll.isPending}
                  />
                </div>
                <Button
                  className="break-words max-w-full whitespace-normal h-auto min-h-9 "
                  disabled={!canEnrol}
                  onClick={enrolSelectedAgent}
                >
                  <UserPlus className="mr-1.5" size={16} />
                  {enroll.isPending ? "Enrolling…" : "Enrol agent"}
                </Button>
              </div>
            ) : (
              <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50/70 p-4">
                <p className="font-semibold text-amber-950">
                  No published Academy courses are ready for enrolment.
                </p>
                <p className="mt-1 text-sm leading-6 text-amber-900">
                  Open Academy Manager, publish the finished course, then return
                  here to enrol agents. Draft courses remain private and cannot
                  be assigned.
                </p>
              </div>
            )}
            {agentsError ? (
              <div role="alert" className="mt-4 rounded-xl border border-destructive/30 bg-background/80 p-4">
                <p className="font-semibold">Agents could not be loaded.</p>
                <p className="mt-1 text-sm text-muted-foreground">No enrolment has been submitted. Retry to choose an agent.</p>
                <Button className="mt-3" variant="outline" onClick={() => agentsQuery.refetch()}>
                  Retry agents
                </Button>
              </div>
            ) : !agentsReady ? (
              <p role="status" className="mt-4 text-sm text-muted-foreground">Loading agents for enrolment…</p>
            ) : !agentOptions.length ? (
              <p className="mt-4 text-sm text-muted-foreground">No agents are available for enrolment.</p>
            ) : null}
            {coursesReady && selectedEnrolmentCourse && (
              <p className="mt-3 text-xs text-muted-foreground">
                Selected: {" "}
                <span className="font-semibold text-foreground">
                  {selectedEnrolmentCourse.title}
                </span>
                . The due date is a completion target only; it does not prevent
                agents from continuing to learn after that date.
              </p>
            )}
            {selectedCourse && (
              <article className="mt-5 rounded-2xl border border-violet-200 bg-violet-50/55 p-4 shadow-sm">
                <div className="min-w-0 portal-action-row flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
                  <div>
                    <div className="min-w-0 flex items-center gap-2 text-sm font-semibold text-violet-900">
                      <UsersRound size={18} /> Original-training migration
                    </div>
                    <h3 className="mt-1 text-lg font-bold text-violet-950">
                      Enrol all eligible agents safely
                    </h3>
                    <p className="mt-1 max-w-3xl text-sm leading-6 text-violet-950/75">
                      This is a one-time migration for this selected course. Agent
                      Accelerator and Accredited agents have every lesson recorded
                      as completed from original training. Training agents are
                      enrolled, but their progress is left for staff to update
                      individually. In Notice and cancelled agents are excluded.
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    className="break-words max-w-full whitespace-normal h-auto min-h-9 border-violet-300 bg-white text-violet-950 hover:bg-violet-100"
                    disabled={
                      bulkMigrationPreview.isLoading ||
                      !bulkMigrationPreview.data ||
                      bulkMigrateOriginalTraining.isPending
                    }
                    onClick={confirmBulkMigration}
                  >
                    <UsersRound className="mr-1.5" size={16} />
                    {bulkMigrateOriginalTraining.isPending
                      ? "Migrating…"
                      : "Review and enrol all"}
                  </Button>
                </div>
                {bulkMigrationPreview.isLoading && (
                  <p className="mt-4 text-sm text-violet-900/75">
                    Preparing a current eligibility preview…
                  </p>
                )}
                {bulkMigrationPreview.data && (
                  <div className="min-w-0 mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <div className="rounded-xl border border-violet-200 bg-white/85 p-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-violet-900/70">Eligible</p>
                      <p className="mt-1 text-2xl font-bold text-violet-950">{bulkMigrationPreview.data.eligibleAgents}</p>
                      <p className="mt-1 text-xs text-violet-900/70">{bulkMigrationPreview.data.enrolment.new} new · {bulkMigrationPreview.data.enrolment.existing} already enrolled</p>
                    </div>
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 p-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">Auto-complete</p>
                      <p className="mt-1 text-2xl font-bold text-emerald-950">{bulkMigrationPreview.data.progress.automaticallyComplete}</p>
                      <p className="mt-1 text-xs text-emerald-800/75">Accelerator / Accredited</p>
                    </div>
                    <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-amber-800">Manual progress</p>
                      <p className="mt-1 text-2xl font-bold text-amber-950">{bulkMigrationPreview.data.progress.manualProgress}</p>
                      <p className="mt-1 text-xs text-amber-800/75">Training or no stage recorded</p>
                    </div>
                    <div className="rounded-xl border border-rose-200 bg-rose-50/80 p-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-rose-800">Excluded</p>
                      <p className="mt-1 text-2xl font-bold text-rose-950">{bulkMigrationPreview.data.excluded.inNotice + bulkMigrationPreview.data.excluded.cancelled}</p>
                      <p className="mt-1 text-xs text-rose-800/75">{bulkMigrationPreview.data.excluded.inNotice} In Notice · {bulkMigrationPreview.data.excluded.cancelled} cancelled</p>
                    </div>
                  </div>
                )}
                <div className="mt-5 rounded-xl border border-violet-200 bg-white/80 p-4">
                  <div className="min-w-0 flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-[.13em] text-violet-900/70">
                        Stage review queue
                      </p>
                      <h4 className="mt-1 font-bold text-violet-950">
                        Find Training agents, fix missing tags and classify completed legacy learning
                      </h4>
                      <p className="mt-1 max-w-3xl text-xs leading-5 text-violet-950/75">
                        Select agents below to update them together. Training retains manual Academy progress; selected Accelerator or Accredited agents have this course recorded as completed from original training. Every change is audited.
                      </p>
                    </div>
                    <div className="min-w-0 flex flex-wrap gap-2">
                      {migrationStageReview.data?.counts.missing ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="break-words max-w-full whitespace-normal h-auto min-h-9 border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100"
                          disabled={bulkClassifyMigrationTrainingStage.isPending}
                          onClick={() => confirmBulkTrainingClassification("missing")}
                        >
                          Set {migrationStageReview.data.counts.missing} missing to Training
                        </Button>
                      ) : null}
                      {migrationStageReview.data?.counts.legacy ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="break-words max-w-full whitespace-normal h-auto min-h-9 border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100"
                          disabled={bulkClassifyMigrationTrainingStage.isPending}
                          onClick={() => confirmBulkTrainingClassification("legacy")}
                        >
                          Set {migrationStageReview.data.counts.legacy} legacy to Training
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  <div className="min-w-0 mt-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                    <div className="relative w-full lg:max-w-md">
                      <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" size={16} />
                      <Input
                        className="pl-9"
                        value={migrationStageSearch}
                        onChange={event => setMigrationStageSearch(event.target.value)}
                        placeholder="Search name, email or recorded stage…"
                      />
                    </div>
                    <div className="min-w-0 flex flex-wrap gap-2">
                      {([
                        ["all", "All manual-progress"],
                        ["training", "Training"],
                        ["missing", "Missing tag"],
                        ["legacy", "Legacy tag"],
                      ] as const).map(([value, label]) => (
                        <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                          key={value}
                          type="button"
                          size="sm"
                          variant={migrationStageFilter === value ? "default" : "outline"}
                          onClick={() => setMigrationStageFilter(value)}
                        >
                          {label}
                          {value !== "all" && migrationStageReview.data ? ` · ${migrationStageReview.data.counts[value]}` : ""}
                        </Button>
                      ))}
                    </div>
                  </div>
                  {selectedMigrationAgentIds.length ? (
                    <div className="min-w-0 mt-4 flex flex-col gap-3 rounded-xl border border-border bg-secondary p-3 lg:flex-row lg:items-center lg:justify-between">
                      <div>
                        <p className="text-sm font-bold text-violet-950">
                          {selectedMigrationAgentIds.length} selected agent{selectedMigrationAgentIds.length === 1 ? "" : "s"}
                        </p>
                        <p className="mt-0.5 text-xs text-violet-950/75">
                          Training preserves progress. Accelerator or Accredited completes the selected course from original training.
                        </p>
                      </div>
                      <div className="min-w-0 portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                        <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                          size="sm"
                          variant="outline"
                          disabled={bulkUpdateMigrationTrainingStages.isPending}
                          onClick={() => confirmSelectedMigrationStage("Training")}
                        >
                          Set Training
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="break-words max-w-full whitespace-normal h-auto min-h-9 border-violet-300 bg-white text-violet-950 hover:bg-violet-100"
                          disabled={bulkUpdateMigrationTrainingStages.isPending}
                          onClick={() => confirmSelectedMigrationStage("Agent Accelerator")}
                        >
                          Set Accelerator + complete
                        </Button>
                        <Button
                          size="sm"
                          className="break-words max-w-full whitespace-normal h-auto min-h-9 bg-emerald-700 text-white hover:bg-emerald-800"
                          disabled={bulkUpdateMigrationTrainingStages.isPending}
                          onClick={() => confirmSelectedMigrationStage("Accredited")}
                        >
                          {bulkUpdateMigrationTrainingStages.isPending ? "Updating…" : "Set Accredited + complete"}
                        </Button>
                        <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" size="sm" variant="ghost" onClick={() => setSelectedMigrationAgentIds([])}>
                          Clear selection
                        </Button>
                      </div>
                    </div>
                  ) : null}
                  {migrationStageReview.isLoading ? (
                    <p className="mt-4 text-sm text-violet-950/70">Loading the current stage review queue…</p>
                  ) : migrationStageReview.data?.items.length ? (
                    <>
                      <div className="min-w-0 mt-4 flex items-center justify-between gap-3 text-xs text-violet-950/75">
                        <label className="min-w-0 flex cursor-pointer items-center gap-2 font-semibold">
                          <Checkbox
                            checked={migrationStageReview.data.items.every(item => selectedMigrationAgentIds.includes(item.agent.id))}
                            onCheckedChange={checked => {
                              const visibleIds = migrationStageReview.data!.items.map(item => item.agent.id);
                              setSelectedMigrationAgentIds(current =>
                                checked === true
                                  ? Array.from(new Set([...current, ...visibleIds]))
                                  : current.filter(id => !visibleIds.includes(id))
                              );
                            }}
                          />
                          Select all on this page
                        </label>
                        <span>Changes apply only to selected current agents.</span>
                      </div>
                      <div className="mt-4 overflow-hidden rounded-lg border border-violet-100">
                        {migrationStageReview.data.items.map(item => {
                          const isBusy = classifyingMigrationAgentId === item.agent.id;
                          const enrollment = item.enrollment;
                          const stageLabel = item.reviewCategory === "missing"
                            ? "Missing stage"
                            : item.reviewCategory === "legacy"
                              ? `Legacy: ${item.trainingStage}`
                              : "Training — manual progress";
                          return (
                            <div key={item.agent.id} className="min-w-0 flex flex-col gap-3 border-b border-violet-100 p-3 last:border-b-0 xl:flex-row xl:items-center xl:justify-between">
                              <div className="flex min-w-0 items-center gap-3">
                                <Checkbox
                                  aria-label={`Select ${item.agent.name || item.agent.email || "agent"}`}
                                  checked={selectedMigrationAgentIds.includes(item.agent.id)}
                                  onCheckedChange={checked => toggleMigrationAgentSelection(item.agent.id, checked === true)}
                                />
                                <div className="min-w-0">
                                  <p className="font-semibold text-violet-950">{item.agent.name || "Unnamed agent"}</p>
                                  <p className="truncate text-xs text-muted-foreground">{item.agent.email || "No login email recorded"}</p>
                                </div>
                              </div>
                              <div className="flex min-w-0 flex-wrap items-center gap-2 xl:justify-end">
                                <span className={`rounded-full px-2 py-1 text-xs font-semibold ${item.reviewCategory === "training" ? "bg-sky-100 text-sky-900" : "bg-amber-100 text-amber-950"}`}>
                                  {stageLabel}
                                </span>
                                {enrollment ? (
                                  <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                      setReviewEnrollmentId(enrollment.id);
                                      setTab("learners");
                                    }}
                                  >
                                    Open Academy record
                                  </Button>
                                ) : null}
                                {item.reviewCategory !== "training" ? (
                                  <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                                    size="sm"
                                    variant="outline"
                                    disabled={isBusy}
                                    onClick={() => classifyMigrationAgent(item.agent)}
                                  >
                                    Set Training
                                  </Button>
                                ) : null}
                                <span className="text-xs text-violet-950/65">
                                  Select to set Accelerator or Accredited with completion
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      <div className="min-w-0 mt-3 flex items-center justify-between gap-3 text-xs text-violet-950/75">
                        <span>{migrationStageReview.data.total} matching agent{migrationStageReview.data.total === 1 ? "" : "s"} · page {migrationStageReview.data.page} of {migrationStageReview.data.pageCount}</span>
                        <div className="min-w-0 portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                          <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" size="sm" variant="outline" disabled={migrationStageReview.data.page <= 1} onClick={() => setMigrationStagePage(page => Math.max(1, page - 1))}>Previous</Button>
                          <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" size="sm" variant="outline" disabled={migrationStageReview.data.page >= migrationStageReview.data.pageCount} onClick={() => setMigrationStagePage(page => page + 1)}>Next</Button>
                        </div>
                      </div>
                    </>
                  ) : (
                    <p className="mt-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">No current agents match this stage-review filter.</p>
                  )}
                </div>
                <p className="mt-4 text-xs leading-5 text-violet-950/70">
                  Existing lesson completion, assessment attempts, feedback and waivers are retained. Original bulk enrolment does not change CRM stages. The selected stage actions above do, with a typed confirmation and audit event; neither workflow creates assessment attempts or sends agent emails.
                </p>
              </article>
            )}
          </section>

          <LearnerManager
            onAccredit={accredit}
            onOverride={override}
            onRecordMigrationCompletion={recordOriginalTrainingCompletion}
            onResetModuleOriginalTrainingCompletion={resetOriginalTrainingModuleCompletion}
            reviewEnrollmentId={reviewEnrollmentId}
            setReviewEnrollmentId={setReviewEnrollmentId}
          />
        </div>
      )}

      {tab === "assessments" && (
        <div className="space-y-6">
          <section className="min-w-0 grid gap-4 md:grid-cols-3">
            <MetricCard
              label="Marking queue"
              value={metrics.assessments.awaitingMarking}
              detail="Written and document submissions waiting for staff grading"
              tone={metrics.assessments.awaitingMarking ? "amber" : "default"}
              icon={<MailCheck size={20} />}
            />
            <MetricCard
              label="Feedback acknowledgement"
              value={metrics.assessments.feedbackPending}
              detail="Feedback due on incomplete lessons only; completed lesson history is preserved"
              tone={metrics.assessments.feedbackPending ? "amber" : "default"}
              icon={<CheckCircle2 size={20} />}
            />
            <MetricCard
              label="Three-attempt locks"
              value={metrics.assessments.supportLocks}
              detail="Support then a specific-question reset is required"
              tone={metrics.assessments.supportLocks ? "rose" : "default"}
              icon={<ShieldAlert size={20} />}
            />
          </section>
          <div className="portal-learning-workspace grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
          <div className="portal-v2-main min-w-0 space-y-5" aria-label="Assessment marking queues">
          <div className="rounded-xl border border-border bg-secondary p-3 text-sm" aria-label="Written marking autosave">
            <p role="status">{writtenDraftStatus}</p>
            <p className="mt-1 text-xs text-muted-foreground">Resume after signing back in with the same staff account in this browser. Feedback is only released when you click Save grade and send feedback.</p>
          </div>
          <WrittenAssessmentQueue
            submissions={courseMarking}
            drafts={gradingDrafts}
            setDrafts={setGradingDrafts}
            onMark={(
              attemptId: number,
              feedback: string,
              responses: Array<{
                questionId: number;
                score: number;
                feedback: string;
              }>
            ) =>
              markWrittenAssessment.mutate({ attemptId, feedback, responses })
            }
            marking={markWrittenAssessment.isPending}
            onGenerateAiReview={(attemptId: number) =>
              generateAiMarkingReview.mutate({ attemptId })
            }
            aiReviewingAttemptId={aiReviewingAttemptId}
          />
          <div className="rounded-xl border border-border bg-secondary p-3 text-sm" aria-label="Document marking autosave">
            <p role="status">{documentDraftStatus}</p>
            <p className="mt-1 text-xs text-muted-foreground">Draft marks and feedback stay in this browser until you submit them. They are not saved across devices or browsers.</p>
          </div>
          <DocumentAssessmentQueue
            submissions={courseDocumentMarking}
            drafts={documentGradingDrafts}
            setDrafts={setDocumentGradingDrafts}
            onMark={(attemptId: number, score: number, feedback: string) =>
              markDocumentAssessment.mutate({ attemptId, score, feedback })
            }
            marking={markDocumentAssessment.isPending}
          />
          </div>
          <aside className="portal-v2-rail min-w-0" aria-label="Assessment support locks">
          <AssessmentSupportQueue
            items={courseSupport}
            onReset={resetQuestion}
            resetting={resetQuestionAttempts.isPending}
          />
          </aside>
          </div>
        </div>
      )}

      {tab === "curriculum" && (
        <div className="space-y-6">
          <section className="min-w-0 portal-panel rounded-2xl border bg-card p-5 shadow-sm">
            <p className="text-xs font-semibold uppercase tracking-[.15em] text-muted-foreground">
              Current curriculum
            </p>
            <h2 className="mt-1 text-xl font-bold">
              Lesson friction and learning signals
            </h2>
            <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
              Use this to spot lessons that take materially longer than
              expected, generate support locks or have a low completion rate.
              Active time is approximate visible Portal time; it is never used
              to judge an agent in isolation.
            </p>
            <div className="portal-table-scroll mt-5 overflow-x-auto">
              <table className="w-full min-w-[1050px] text-left text-sm">
                <thead className="border-b text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-2 py-3">Module / lesson</th>
                    <th className="px-2 py-3">Reach</th>
                    <th className="px-2 py-3">Completion</th>
                    <th className="px-2 py-3">Recorded time</th>
                    <th className="px-2 py-3">Assessment signals</th>
                    <th className="px-2 py-3">Staff reading</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {curriculumLessons.map(lesson => {
                    const friction =
                      lesson.supportLocks > 0 ||
                      (lesson.completionRate !== null &&
                        lesson.started >= 5 &&
                        lesson.completionRate < 60);
                    return (
                      <tr key={lesson.id}>
                        <td className="px-2 py-4">
                          <p className="font-semibold">{lesson.title}</p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {lesson.moduleTitle} · {lesson.estimatedMinutes} min
                            estimated ·{" "}
                            {lesson.isRequired ? "Required" : "Optional"}
                          </p>
                        </td>
                        <td className="px-2 py-4">
                          <p className="font-medium">
                            {lesson.started}/{lesson.enrolled} started
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {lesson.requiresAcknowledgement
                              ? "Acknowledgement"
                              : "No acknowledgement"}
                            {lesson.requiresAssessment
                              ? " · Knowledge check"
                              : ""}
                          </p>
                        </td>
                        <td className="px-2 py-4">
                          <p className="font-semibold">
                            {lesson.completionRate === null
                              ? "—"
                              : `${lesson.completionRate}%`}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {lesson.completed} completed
                          </p>
                        </td>
                        <td className="px-2 py-4">
                          <p className="font-medium">
                            Lesson {formatDuration(lesson.averageActiveSeconds)}
                          </p>
                          {lesson.requiresAssessment && (
                            <p className="mt-1 text-xs text-muted-foreground">
                              Check{" "}
                              {formatDuration(lesson.averageAssessmentSeconds)}
                            </p>
                          )}
                        </td>
                        <td className="px-2 py-4">
                          <div className="min-w-0 flex flex-wrap gap-1.5">
                            {lesson.awaitingMarking > 0 && (
                              <span className="rounded-full bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-800">
                                {lesson.awaitingMarking} to mark
                              </span>
                            )}
                            {lesson.feedbackPending > 0 && (
                              <span className="rounded-full bg-violet-100 px-2 py-1 text-xs font-semibold text-violet-800">
                                {lesson.feedbackPending} feedback
                              </span>
                            )}
                            {lesson.supportLocks > 0 && (
                              <span className="rounded-full bg-rose-100 px-2 py-1 text-xs font-semibold text-rose-800">
                                {lesson.supportLocks} locks
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-4">
                          <span
                            className={`rounded-full px-2 py-1 text-xs font-semibold ${friction ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"}`}
                          >
                            {friction ? "Review friction" : "On track"}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                  {!curriculumLessons.length && (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-2 py-10 text-center text-muted-foreground"
                      >
                        No lessons in this view.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
          <section className="min-w-0 portal-panel rounded-2xl border bg-card p-5 shadow-sm">
            <p className="text-xs font-semibold uppercase tracking-[.15em] text-muted-foreground">
              Knowledge-check signals
            </p>
            <h2 className="mt-1 text-xl font-bold">
              Question-level difficulty
            </h2>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              Difficulty uses each learner’s first scored response in the
              current question cycle. Labels are suppressed until at least five
              learners have a score; written responses remain outside automatic
              scoring until marked.
            </p>
            <div className="portal-table-scroll mt-5 overflow-x-auto">
              <table className="w-full min-w-[900px] text-left text-sm">
                <thead className="border-b text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-2 py-3">Lesson / question</th>
                    <th className="px-2 py-3">Type</th>
                    <th className="px-2 py-3">First-score sample</th>
                    <th className="px-2 py-3">Correct at first attempt</th>
                    <th className="px-2 py-3">Support</th>
                    <th className="px-2 py-3">Difficulty</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {curriculumQuestions.map(question => (
                    <tr key={question.id}>
                      <td className="px-2 py-4">
                        <p className="font-medium">{question.lessonTitle}</p>
                        <p className="mt-1 line-clamp-2 max-w-xl text-xs text-muted-foreground">
                          {question.prompt.replace(/<[^>]+>/g, "")}
                        </p>
                      </td>
                      <td className="px-2 py-4 capitalize">
                        {question.questionType.replace("_", " ")}
                      </td>
                      <td className="px-2 py-4">
                        {question.scoredLearners} learner
                        {question.scoredLearners === 1 ? "" : "s"}
                      </td>
                      <td className="px-2 py-4">
                        <p className="font-semibold">
                          {question.firstAttemptCorrectRate === null
                            ? "—"
                            : `${question.firstAttemptCorrectRate}%`}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Avg. {question.firstAttemptAverageScore ?? "—"}%
                        </p>
                      </td>
                      <td className="px-2 py-4">
                        <span
                          className={
                            question.supportLocks
                              ? "font-semibold text-rose-700"
                              : "text-muted-foreground"
                          }
                        >
                          {question.supportLocks || "No"} lock
                          {question.supportLocks === 1 ? "" : "s"}
                        </span>
                      </td>
                      <td className="px-2 py-4">
                        <span
                          className={`rounded-full px-2 py-1 text-xs font-semibold ${question.difficulty === "high" ? "bg-rose-100 text-rose-800" : question.difficulty === "medium" ? "bg-amber-100 text-amber-800" : question.difficulty === "low" ? "bg-emerald-100 text-emerald-800" : "bg-muted text-muted-foreground"}`}
                        >
                          {question.difficulty === "insufficient_data"
                            ? "Need 5 scores"
                            : `${question.difficulty} friction`}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {!curriculumQuestions.length && (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-2 py-10 text-center text-muted-foreground"
                      >
                        No knowledge-check questions in this view.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
