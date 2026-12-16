import { useEffect, useState } from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import {
  callTime,
  control,
  Field,
  MutationError,
  panel,
  type CallDetailData,
  type CallInputs,
} from "./CallUI";
type Participant = CallDetailData["participants"][number];
export type ParticipantRecordDraft = {
  version: number;
  attendance: CallInputs["saveNotes"]["attendance"] | "";
  outcome: CallInputs["saveNotes"]["outcome"] | "";
  notes: string;
  recap: string;
  shareConfirm: boolean;
  draft: { title: string; instructions: string; dueAt: string };
  planId: number | null;
  saved: string;
  sharedAt: Participant["sharedAt"];
};
export default function ParticipantRecord({
  participant,
  callId,
  ended,
  staffMode,
  refresh,
  showBriefing,
  draftStore,
}: {
  participant: Participant;
  callId: number;
  ended: boolean;
  staffMode: boolean;
  refresh: () => void;
  showBriefing?: () => void;
  draftStore?: Map<number, ParticipantRecordDraft>;
}) {
  const initial = draftStore?.get(participant.id);
  const [version, setVersion] = useState(
    initial?.version ?? participant.version
  );
  const [attendance, setAttendance] = useState<
    CallInputs["saveNotes"]["attendance"] | ""
  >(
    initial?.attendance ??
      (participant.attendance === "awaiting" ? "" : participant.attendance)
  );
  const [outcome, setOutcome] = useState<
    CallInputs["saveNotes"]["outcome"] | ""
  >(initial?.outcome ?? participant.outcome ?? "");
  const [notes, setNotes] = useState(
    initial?.notes ?? participant.privateNotes ?? ""
  );
  const [recap, setRecap] = useState(
    initial?.recap ?? participant.sharedSummary ?? ""
  );
  const [shareConfirm, setShareConfirm] = useState(
    initial?.shareConfirm ?? false
  );
  const [draft, setDraft] = useState(
    initial?.draft ?? {
      title: "",
      instructions: "",
      dueAt: "",
    }
  );
  const [planId, setPlanId] = useState<number | null>(initial?.planId ?? null);
  const [saved, setSaved] = useState(initial?.saved ?? "");
  const [sharedAt, setSharedAt] = useState(
    initial?.sharedAt ?? participant.sharedAt
  );
  useEffect(() => {
    draftStore?.set(participant.id, {
      version,
      attendance,
      outcome,
      notes,
      recap,
      shareConfirm,
      draft,
      planId,
      saved,
      sharedAt,
    });
  }, [
    draftStore,
    participant.id,
    version,
    attendance,
    outcome,
    notes,
    recap,
    shareConfirm,
    draft,
    planId,
    saved,
    sharedAt,
  ]);
  const notesMutation = trpc.staffCalls.saveNotes.useMutation();
  const share = trpc.staffCalls.shareRecap.useMutation();
  const followUp = trpc.staffCalls.draftFollowUp.useMutation();
  const pending =
    notesMutation.isPending || share.isPending || followUp.isPending;
  const changedElsewhere = participant.version !== version;
  const matchedOutcome =
    attendance === "attended"
      ? outcome === "completed" || outcome === "follow_up_required"
      : attendance === "notheld"
        ? outcome === "not_held"
        : !!attendance && outcome === "no_contact";
  const hasSavedRecord =
    ended &&
    participant.attendance !== "awaiting" &&
    !!participant.privateNotes?.trim();
  async function saveNotes() {
    if (
      !ended ||
      !attendance ||
      !outcome ||
      !notes.trim() ||
      !matchedOutcome ||
      pending ||
      changedElsewhere
    )
      return;
    try {
      const result = await notesMutation.mutateAsync({
        callId,
        participantId: participant.id,
        expectedVersion: version,
        attendance,
        outcome,
        privateNotes: notes.trim(),
      });
      setVersion(result.version);
      setSaved("Private record saved. Nothing was shared.");
      refresh();
    } catch {
      setSaved("");
    }
  }
  function reloadVersion() {
    // Keep authored drafts, but explicitly adopt the newest server version only after review.
    setVersion(participant.version);
    notesMutation.reset();
    share.reset();
    followUp.reset();
    setSaved("");
  }
  return (
    <article className={`${panel} @container`}>
      <header className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap justify-between gap-3 items-stretch">
        <div>
          <h3 className="font-semibold">
            Record for {participant.name || "this agent"}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Invitation {participant.status} · private until explicitly shared
          </p>
        </div>
        {showBriefing && (
          <Button variant="outline" size="sm" onClick={showBriefing} className="max-w-full h-auto min-h-9 whitespace-normal">
            View permitted briefing
          </Button>
        )}
      </header>
      <p className="text-xs text-muted-foreground">
        Manual attendance is never inferred from time elapsed or a meeting link
        being opened.
      </p>
      {changedElsewhere && (
        <section className="min-w-0 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p>
            The server now has version {participant.version}. Your draft is
            unchanged; review the new saved record before adopting its version.
          </p>
          <details>
            <summary>Review current server record</summary>
            <p className="whitespace-pre-wrap">
              Attendance: {participant.attendance}; outcome:{" "}
              {participant.outcome || "unrecorded"}. Private notes:{" "}
              {participant.privateNotes || "none"}. Shared recap:{" "}
              {participant.sharedAt ? participant.sharedSummary : "not shared"}.
            </p>
          </details>
          <Button variant="outline" onClick={reloadVersion} className="max-w-full h-auto min-h-9 whitespace-normal">
            Keep draft and adopt reviewed version
          </Button>
        </section>
      )}
      <fieldset disabled={pending || changedElsewhere} className="min-w-0 space-y-4">
        <legend className="sr-only">Participant outcomes and next steps</legend>
        <section className="min-w-0 space-y-3 rounded-lg border p-4">
          <h4 className="font-semibold">Internal record · private</h4>
          <div className="portal-form-grid min-w-0 grid gap-3 sm:grid-cols-2">
            <Field label={`Attendance for agent #${participant.agentId}`}>
              <select
                className={control}
                value={attendance}
                onChange={event => {
                  setAttendance(event.target.value as typeof attendance);
                  setOutcome("");
                  setSaved("");
                }}
              >
                <option value="">Select manual attendance</option>
                <option value="attended">Attended</option>
                <option value="no_show">Did not attend / no-show</option>
                <option value="excused">Excused</option>
                <option value="notheld">Call not held</option>
              </select>
            </Field>
            <Field label={`Outcome for agent #${participant.agentId}`}>
              <select
                className={control}
                value={outcome}
                onChange={event => {
                  setOutcome(event.target.value as typeof outcome);
                  setSaved("");
                }}
              >
                <option value="">Select outcome</option>
                {attendance === "attended" ? (
                  <>
                    <option value="completed">Completed</option>
                    <option value="follow_up_required">
                      Follow-up required
                    </option>
                  </>
                ) : attendance === "notheld" ? (
                  <option value="not_held">Not held</option>
                ) : (
                  <option value="no_contact">No contact</option>
                )}
              </select>
            </Field>
          </div>
          <Field
            label={`Required private internal notes for agent #${participant.agentId}`}
          >
            <textarea
              className={control}
              required
              maxLength={20000}
              rows={3}
              value={notes}
              onChange={event => {
                setNotes(event.target.value);
                setSaved("");
              }}
            />
          </Field>
          {!ended && (
            <p className="text-sm text-amber-800">
              Outcomes can only be saved after the scheduled session has ended.
            </p>
          )}
          <MutationError error={notesMutation.error} />
          <Button
            disabled={
              !ended ||
              !notes.trim() ||
              !matchedOutcome ||
              !attendance ||
              !outcome
            }
            onClick={() => void saveNotes()} className="max-w-full h-auto min-h-9 whitespace-normal"
          >
            Save private call record
          </Button>
        </section>
        <div className="min-w-0 grid items-start gap-4 @[42rem]:grid-cols-2">
        <details className="min-w-0 space-y-3 rounded-lg border border-emerald-200 bg-emerald-50/40 p-4">
          <summary className="cursor-pointer font-semibold">
            Shared recap · this agent only
          </summary>
          <p className="text-xs leading-5 text-muted-foreground">
            This is a separate field. Saving private notes does not copy them
            here, share them, publish an Action or send email.
          </p>
          <Field label={`Shared recap for agent #${participant.agentId}`}>
            <textarea
              className={control}
              maxLength={10000}
              rows={3}
              value={recap}
              onChange={event => {
                setRecap(event.target.value);
                setShareConfirm(false);
              }}
            />
          </Field>
          <p className="text-xs">
            {sharedAt
              ? `Last explicitly shared ${callTime(sharedAt)}`
              : "Not yet explicitly shared."}
          </p>
          <MutationError error={share.error} />
          {!hasSavedRecord && (
            <p className="text-xs text-amber-800">
              Save manual attendance and required internal notes after the
              session ends before sharing or creating follow-up.
            </p>
          )}
          {shareConfirm ? (
            <div className="min-w-0 space-y-2">
              <p className="text-sm">
                Make only this recap visible to agent #{participant.agentId}?
                Private notes remain private.
              </p>
              <Button
                disabled={!recap.trim() || !hasSavedRecord}
                onClick={async () => {
                  if (
                    !hasSavedRecord ||
                    pending ||
                    changedElsewhere ||
                    !recap.trim()
                  )
                    return;
                  try {
                    const result = await share.mutateAsync({
                      callId,
                      participantId: participant.id,
                      expectedVersion: version,
                      sharedSummary: recap.trim(),
                    });
                    setVersion(result.version);
                    setSharedAt(result.sharedAt);
                    setShareConfirm(false);
                    setSaved("Recap explicitly shared with this agent.");
                    refresh();
                  } catch {
                    setSaved("");
                  }
                }} className="max-w-full h-auto min-h-9 whitespace-normal"
              >
                Confirm share with this agent
              </Button>
              <Button
                className="mt-2 ml-0 h-auto min-h-9 w-full whitespace-normal sm:mt-0 sm:ml-2 sm:w-auto max-w-full h-auto min-h-9 whitespace-normal"
                variant="ghost"
                onClick={() => setShareConfirm(false)}
              >
                Keep recap private
              </Button>
            </div>
          ) : (
            <Button
              variant="outline"
              disabled={!recap.trim() || !hasSavedRecord}
              onClick={() => setShareConfirm(true)} className="max-w-full h-auto min-h-9 whitespace-normal"
            >
              Share recap explicitly
            </Button>
          )}
        </details>
        <details className="min-w-0 rounded-lg border p-4">
          <summary className="cursor-pointer font-semibold">
            Academy next steps · create a draft separately
          </summary>
          <div className="min-w-0 mt-4 space-y-3">
            <p className="text-sm text-muted-foreground">
              Optional and linked to this participant's call. Draft creation
              does not assign work, publish or complete a lesson.
            </p>
            <Field label={`Action title for agent #${participant.agentId}`}>
              <input
                className={control}
                maxLength={255}
                value={draft.title}
                onChange={event =>
                  setDraft({ ...draft, title: event.target.value })
                }
              />
            </Field>
            <Field
              label={`Action instructions for agent #${participant.agentId}`}
            >
              <textarea
                className={control}
                maxLength={20000}
                value={draft.instructions}
                onChange={event =>
                  setDraft({ ...draft, instructions: event.target.value })
                }
              />
            </Field>
            <Field label="Action deadline (your local time)">
              <input
                className={control}
                type="datetime-local"
                value={draft.dueAt}
                onChange={event =>
                  setDraft({ ...draft, dueAt: event.target.value })
                }
              />
            </Field>
            <MutationError error={followUp.error} />
            <Button
              variant="outline"
              disabled={
                !hasSavedRecord ||
                draft.title.trim().length < 3 ||
                draft.instructions.trim().length < 3 ||
                !!planId
              }
              onClick={async () => {
                if (
                  !hasSavedRecord ||
                  pending ||
                  changedElsewhere ||
                  draft.title.trim().length < 3 ||
                  draft.instructions.trim().length < 3 ||
                  planId
                )
                  return;
                try {
                  const result = await followUp.mutateAsync({
                    callId,
                    participantId: participant.id,
                    expectedVersion: version,
                    title: draft.title.trim(),
                    instructions: draft.instructions.trim(),
                    dueAt: draft.dueAt ? new Date(draft.dueAt) : null,
                    requiresNote: true,
                    requiresUrl: false,
                    requiresUpload: false,
                    staffReviewRequired: true,
                  });
                  setPlanId(result.planId);
                  setSaved("Academy draft created; not assigned.");
                  refresh();
                } catch {
                  setSaved("");
                }
              }} className="max-w-full h-auto min-h-9 whitespace-normal"
            >
              Create separate Academy Action draft
            </Button>
            {planId && (
              <p className="text-sm">
                Draft #{planId} created.{" "}
                <Link
                  className="font-semibold underline"
                  href={
                    staffMode ? "/staff/engagement" : "/admin/academy/actions"
                  }
                >
                  Review and explicitly assign using Academy Actions →
                </Link>
              </p>
            )}
          </div>
        </details>
        </div>
      </fieldset>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">
          Participant record identifiers
        </summary>
        <p className="mt-2">
          Agent #{participant.agentId} · participant #{participant.id} · record
          version {version}
        </p>
      </details>
      {saved && (
        <p role="status" className="text-sm font-medium text-emerald-800">
          {saved}
        </p>
      )}
    </article>
  );
}
