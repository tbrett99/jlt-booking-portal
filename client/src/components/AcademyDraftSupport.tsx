import { useEffect, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

export function AcademyDraftSupport({
  enrollmentId,
}: {
  enrollmentId: number;
}) {
  const utils = trpc.useUtils();
  const query = trpc.academy.admin.assessmentDraftForSupport.useQuery(
    { enrollmentId },
    { enabled: enrollmentId > 0 }
  );
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const release = trpc.academy.admin.releaseAssessmentDraft.useMutation({
    onSuccess: () => {
      setReason("");
      setConfirmed(false);
      void query.refetch();
      void utils.academy.admin.learnerReview.invalidate({ enrollmentId });
    },
  });
  const draft = query.data?.draft;
  useEffect(() => {
    setReason("");
    setConfirmed(false);
  }, [enrollmentId, draft?.draftId]);
  if (!draft) return null;
  return (
    <details className="mt-4 rounded-xl border bg-background p-4">
      <summary className="cursor-pointer text-sm font-semibold">
        Unfinished assessment · saved {new Date(draft.savedAt).toLocaleString()}
      </summary>
      <p className="mt-3 text-sm text-muted-foreground">
        The agent must resume this assessment before opening this course’s
        lessons. If they need staff help, you can release the lesson
        restriction. Their saved answers and your reason will be kept in the
        Academy support history. This does not change grades or reset assessment
        attempts.
      </p>
      <label
        className="mt-3 block text-sm font-medium"
        htmlFor={`academy-draft-release-${enrollmentId}`}
      >
        Reason for releasing the assessment
      </label>
      <Textarea
        id={`academy-draft-release-${enrollmentId}`}
        value={reason}
        onChange={event => setReason(event.target.value)}
        maxLength={2000}
        disabled={release.isPending}
        className="mt-1"
      />
      <label className="mt-3 flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={event => setConfirmed(event.target.checked)}
          disabled={release.isPending}
        />
        <span>
          I have reviewed this with the agent and want to let them revisit the
          lessons.
        </span>
      </label>
      {release.error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          The restriction was not released. Try again or contact support.
        </p>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-3"
        disabled={!confirmed || reason.trim().length < 3 || release.isPending}
        onClick={() =>
          release.mutate({ enrollmentId, draftId: draft.draftId, reason })
        }
      >
        {release.isPending ? "Releasing…" : "Release unfinished assessment"}
      </Button>
    </details>
  );
}
