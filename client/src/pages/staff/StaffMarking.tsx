import { useState } from "react";
import { toast } from "sonner";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { trpc } from "@/lib/trpc";
import {
  markingDraftBindings,
  useAcademyMarkingDrafts,
} from "@/hooks/useAcademyMarkingDrafts";
import { Button } from "@/components/ui/button";
import {
  StaffField,
  StaffMutationError,
  StaffNotice,
  StaffQueryState,
  safeAssessmentDownload,
  staffControl,
  staffDate,
  useStaffAuthority,
} from "./StaffWorkspace";

type Outputs = inferRouterOutputs<AppRouter>["academy"]["admin"];
type Written = Outputs["markingQueue"][number];
type Document = Outputs["documentMarkingQueue"][number];
export default function StaffMarking({
  kind,
  courseId,
}: {
  kind: "written" | "documents";
  courseId: number | null;
}) {
  const access = useStaffAuthority();
  const { user, loading, error: authError } = useAuth();
  const { locked } = usePortalSessionLock();
  const actorId = locked || loading || authError ? null : (user?.id ?? null);
  const allowed = !!(
    !locked &&
    !loading &&
    !authError &&
    user?.role === "agent" &&
    user.isActive &&
    user.portalStatus === "active" &&
    !user.mustChangePassword &&
    access.instructor &&
    access.schemaAvailable
  );
  const written = trpc.academy.admin.markingQueue.useQuery(undefined, {
    enabled: allowed && kind === "written",
    retry: false,
  });
  const documents = trpc.academy.admin.documentMarkingQueue.useQuery(
    undefined,
    { enabled: allowed && kind === "documents", retry: false, staleTime: 0 }
  );
  const [search, setSearch] = useState("");
  const query = kind === "written" ? written : documents;
  const inScope = (row: Written | Document) =>
    access.courseIds.includes(row.course.id) &&
    row.agent.id !== user?.id &&
    (!courseId || row.course.id === courseId) &&
    `${row.agent.name ?? ""} ${row.lesson.title}`
      .toLowerCase()
      .includes(search.toLowerCase());
  const writtenRows =
    allowed && !written.error ? (written.data ?? []).filter(inScope) : [];
  const documentRows =
    allowed && !documents.error ? (documents.data ?? []).filter(inScope) : [];
  return (
    <section className="portal-page space-y-4">
      <header className="portal-page-header">
        <div className="min-w-0">
          <h2 className="text-xl font-semibold">
            {kind === "written"
              ? "Written assessment marking"
              : "Document assessment marking"}
          </h2>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {courseId
              ? `Showing assigned course #${courseId}.`
              : "Showing all explicitly assigned courses."}{" "}
            A recorded mark releases feedback to the learner; completion still
            follows the Academy's genuine acknowledgement and progression rules.
            You cannot mark your own work.
          </p>
        </div>
      </header>
      <div className="portal-filters flex flex-col items-stretch gap-3 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1">
          <StaffField label="Search learner or lesson">
            <input
              className={staffControl}
              value={search}
              onChange={event => setSearch(event.target.value)}
            />
          </StaffField>
        </div>
        <Button
          variant="outline"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Refresh queue / download links
        </Button>
      </div>
      <StaffQueryState
        query={query}
        empty={kind === "written" ? !writtenRows.length : !documentRows.length}
      >
        <div className="space-y-4">
          {kind === "written"
            ? writtenRows.map(row => (
                <WrittenReview
                  key={`${actorId}:${row.attempt.id}`}
                  row={row}
                  actorId={actorId}
                  allowed={allowed && !written.error}
                  refresh={() => void written.refetch()}
                />
              ))
            : documentRows.map(row => (
                <DocumentReview
                  key={`${actorId}:${row.attempt.id}`}
                  row={row}
                  actorId={actorId}
                  allowed={allowed && !documents.error}
                  refresh={() => void documents.refetch()}
                />
              ))}
        </div>
      </StaffQueryState>
    </section>
  );
}
function ReviewHeading({ row }: { row: Written | Document }) {
  return (
    <header>
      <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700">
        {row.course.title}
      </p>
      <h3 className="mt-1 text-lg font-semibold">{row.lesson.title}</h3>
      <p className="mt-2 text-sm text-muted-foreground">
        {row.agent.name || row.agent.email} · submitted{" "}
        {staffDate(row.attempt.takenAt)} · pass mark{" "}
        {row.lesson.assessmentPassMark}%
      </p>
    </header>
  );
}
function DraftStatus({ status }: { status: string }) {
  return (
    <p role="status" className="text-xs leading-5 text-muted-foreground">
      {status} When available, draft recovery works only in this browser for the
      same signed-in account. Draft marks and feedback are not released to the
      learner; use the record button to submit them.
    </p>
  );
}
type WrittenDraft = {
  feedback: string;
  grades: Record<number, { score: string; feedback: string }>;
};
type DocumentDraft = { score: string; feedback: string };
function WrittenReview({
  row,
  actorId,
  allowed,
  refresh,
}: {
  row: Written;
  actorId: number | null;
  allowed: boolean;
  refresh: () => void;
}) {
  const { drafts, setDrafts, status, captureDraft } =
    useAcademyMarkingDrafts<WrittenDraft>({
      actorId,
      enabled: allowed,
      kind: "staff-written",
      format: "staff-written",
      bindings: markingDraftBindings([row]),
    });
  const { feedback, grades } = drafts[row.attempt.id] ?? {
    feedback: "",
    grades: {},
  };
  const [saved, setSaved] = useState(false);
  const mark = trpc.academy.admin.markWrittenAssessment.useMutation({
    onMutate: variables => ({
      draftActorId: actorId,
      releaseDraft: captureDraft(
        variables.attemptId,
        draft =>
          draft.feedback === variables.feedback &&
          Object.keys(draft.grades).length === variables.responses.length &&
          variables.responses.every(
            response =>
              Number(draft.grades[response.questionId]?.score) ===
                response.score &&
              draft.grades[response.questionId]?.feedback === response.feedback
          )
      ),
    }),
    onSuccess: (_result, _variables, context) => {
      if (context?.draftActorId !== actorId) return;
      context.releaseDraft();
      setSaved(true);
      toast.success("Written assessment feedback recorded");
      refresh();
    },
  });
  const valid =
    feedback.trim().length >= 3 &&
    row.responses.length > 0 &&
    row.responses.every(response => {
      const grade = grades[response.questionId];
      return (
        grade &&
        grade.score !== "" &&
        Number.isInteger(Number(grade.score)) &&
        Number(grade.score) >= 0 &&
        Number(grade.score) <= 100 &&
        grade.feedback.trim().length >= 3
      );
    });
  if (saved)
    return (
      <StaffNotice title="Feedback recorded">
        The assessment has left the marking queue. The learner must read and
        acknowledge the feedback.
      </StaffNotice>
    );
  return (
    <form
      className="portal-panel min-w-0 break-words space-y-5 rounded-xl border bg-card p-5 text-card-foreground"
      onSubmit={event => {
        event.preventDefault();
        if (allowed && valid)
          mark.mutate({
            attemptId: row.attempt.id,
            feedback,
            responses: row.responses.map(response => ({
              questionId: response.questionId,
              score: Number(grades[response.questionId].score),
              feedback: grades[response.questionId].feedback,
            })),
          });
      }}
    >
      <ReviewHeading row={row} />
      <DraftStatus status={status} />
      <fieldset disabled={!allowed || mark.isPending} className="space-y-4">
        {row.responses.map((response, index) => {
          const grade = grades[response.questionId] ?? {
            score: "",
            feedback: "",
          };
          const update = (patch: Partial<typeof grade>) =>
            setDrafts(current => {
              const entry = current[row.attempt.id] ?? {
                feedback: "",
                grades: {},
              };
              return {
                ...current,
                [row.attempt.id]: {
                  ...entry,
                  grades: {
                    ...entry.grades,
                    [response.questionId]: {
                      ...(entry.grades[response.questionId] ?? {
                        score: "",
                        feedback: "",
                      }),
                      ...patch,
                    },
                  },
                },
              };
            });
          return (
            <section
              key={response.questionId}
              className="space-y-3 rounded-lg border bg-muted/20 p-4"
            >
              <h4 className="text-sm font-semibold">
                {index + 1}. {response.prompt}
              </h4>
              <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
                <div className="min-w-0 space-y-3">
                  <p className="portal-v2-eyebrow">Learner response</p>
                  <p className="whitespace-pre-wrap rounded-lg border bg-background p-3 text-sm leading-6 break-words">
                    {response.responseText || "No written text recorded."}
                  </p>
                  {response.explanation && (
                    <details className="text-sm">
                      <summary className="cursor-pointer font-medium">
                        Private marking guide
                      </summary>
                      <p className="mt-2 whitespace-pre-wrap text-muted-foreground break-words">
                        {response.explanation}
                      </p>
                    </details>
                  )}
                </div>
                <div className="min-w-0 space-y-3 rounded-lg border bg-card p-3">
                  <p className="text-sm font-semibold">Mark & feedback</p>
                  <StaffField label={`Response ${index + 1} score (%)`}>
                    <input
                      className={staffControl}
                      type="number"
                      min={0}
                      max={100}
                      required
                      value={grade.score}
                      onChange={event => update({ score: event.target.value })}
                    />
                  </StaffField>
                  <StaffField
                    label={`Response ${index + 1} feedback to learner`}
                  >
                    <textarea
                      className={staffControl}
                      rows={3}
                      minLength={3}
                      maxLength={10000}
                      required
                      value={grade.feedback}
                      onChange={event =>
                        update({ feedback: event.target.value })
                      }
                    />
                  </StaffField>
                </div>
              </div>
            </section>
          );
        })}
        <section
          aria-label="Overall feedback and release"
          className="space-y-4 border-t pt-5"
        >
          <StaffField label="Overall feedback to learner">
            <textarea
              className={staffControl}
              rows={4}
              minLength={3}
              maxLength={10000}
              required
              value={feedback}
              onChange={event => {
                const feedback = event.target.value;
                setDrafts(current => ({
                  ...current,
                  [row.attempt.id]: {
                    ...(current[row.attempt.id] ?? { grades: {} }),
                    feedback,
                  },
                }));
              }}
            />
          </StaffField>
          <StaffMutationError error={mark.error} />
          <Button type="submit" disabled={!valid || mark.isPending}>
            {mark.isPending
              ? "Recording feedback…"
              : "Record marks and release feedback"}
          </Button>
        </section>
      </fieldset>
    </form>
  );
}
function DocumentReview({
  row,
  actorId,
  allowed,
  refresh,
}: {
  row: Document;
  actorId: number | null;
  allowed: boolean;
  refresh: () => void;
}) {
  const { drafts, setDrafts, status, captureDraft } =
    useAcademyMarkingDrafts<DocumentDraft>({
      actorId,
      enabled: allowed,
      kind: "staff-documents",
      format: "staff-documents",
      bindings: markingDraftBindings([row]),
    });
  const { score, feedback } = drafts[row.attempt.id] ?? {
    score: "",
    feedback: "",
  };
  const update = (patch: Partial<DocumentDraft>) =>
    setDrafts(current => ({
      ...current,
      [row.attempt.id]: {
        ...(current[row.attempt.id] ?? { score: "", feedback: "" }),
        ...patch,
      },
    }));
  const [saved, setSaved] = useState(false);
  const mark = trpc.academy.admin.markDocumentAssessment.useMutation({
    onMutate: variables => ({
      draftActorId: actorId,
      releaseDraft: captureDraft(
        variables.attemptId,
        draft =>
          Number(draft.score) === variables.score &&
          draft.feedback === variables.feedback
      ),
    }),
    onSuccess: (_result, _variables, context) => {
      if (context?.draftActorId !== actorId) return;
      context.releaseDraft();
      setSaved(true);
      toast.success("Document assessment feedback recorded");
      refresh();
    },
  });
  const valid =
    score !== "" &&
    Number.isInteger(Number(score)) &&
    Number(score) >= 0 &&
    Number(score) <= 100 &&
    feedback.trim().length >= 3;
  const submission = safeAssessmentDownload(row.submissionDownloadUrl);
  const template = safeAssessmentDownload(row.templateDownloadUrl);
  if (saved)
    return (
      <StaffNotice title="Document feedback recorded">
        The assessment has left the marking queue. The learner must read and
        acknowledge the feedback.
      </StaffNotice>
    );
  return (
    <form
      className="portal-panel min-w-0 break-words space-y-4 rounded-xl border bg-card p-5 text-card-foreground"
      onSubmit={event => {
        event.preventDefault();
        if (allowed && valid)
          mark.mutate({
            attemptId: row.attempt.id,
            score: Number(score),
            feedback,
          });
      }}
    >
      <ReviewHeading row={row} />
      <DraftStatus status={status} />
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(280px,1fr)]">
        <section
          aria-label="Assessment documents"
          className="min-w-0 space-y-4 rounded-lg border bg-muted/10 p-4"
        >
          <h4 className="font-semibold">Submission & template</h4>
          <div className="portal-action-row flex flex-wrap gap-3 flex-col items-stretch sm:flex-row sm:items-center">
            {submission && (
              <a
                className="max-w-full break-words rounded-lg border px-3 py-2 text-sm font-medium text-emerald-800 hover:bg-muted"
                href={submission}
                target="_blank"
                rel="noopener noreferrer"
              >
                Download{" "}
                {row.attempt.submissionFileName || "submitted assessment"}
              </a>
            )}
            {template && (
              <a
                className="max-w-full break-words rounded-lg border px-3 py-2 text-sm font-medium text-emerald-800 hover:bg-muted"
                href={template}
                target="_blank"
                rel="noopener noreferrer"
              >
                Download assessment template
              </a>
            )}
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            Downloads use short-lived, authenticated links. Refresh the queue if
            a link expires; access is checked again by the download service.
          </p>
        </section>
        <fieldset
          disabled={!allowed || mark.isPending}
          className="min-w-0 space-y-4"
        >
          <legend className="mb-3 text-sm font-semibold">
            Mark & release feedback
          </legend>
          <StaffField label="Document score (%)">
            <input
              className={staffControl}
              type="number"
              min={0}
              max={100}
              required
              value={score}
              onChange={event => update({ score: event.target.value })}
            />
          </StaffField>
          <StaffField label="Document feedback to learner">
            <textarea
              className={staffControl}
              rows={5}
              required
              minLength={3}
              maxLength={10000}
              value={feedback}
              onChange={event => update({ feedback: event.target.value })}
            />
          </StaffField>
          <StaffMutationError error={mark.error} />
          <Button type="submit" disabled={!valid || mark.isPending}>
            {mark.isPending
              ? "Recording feedback…"
              : "Record mark and release feedback"}
          </Button>
        </fieldset>
      </div>
    </form>
  );
}
