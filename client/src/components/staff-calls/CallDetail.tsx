import { useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Link } from "wouter";
import {
  callTime,
  CallStatusBadge,
  localZone,
  MeetingLink,
  panel,
  QueryState,
  reasonLabel,
  type CallDetailData,
  type CallOutputs,
} from "./CallUI";
import ParticipantRecord, {
  type ParticipantRecordDraft,
} from "./ParticipantRecord";
import CallScheduling from "./CallScheduling";
import AgentCallBriefing from "./AgentCallBriefing";
import {
  appointmentLabel,
  callAppointmentOptions,
  isAppointmentType,
} from "./appointmentTypes";
import { useOwnedCallQuery } from "./useOwnedCallQuery";

type Props = {
  callId: number;
  context: CallOutputs["context"];
  close: () => void;
  refresh: () => void;
};

export default function CallDetail(props: Props) {
  // Privacy boundaries also apply when mounted outside the parent workspace.
  const scope = `${props.context.actorId}:${props.context.canManage}:${props.context.canViewTeam}:${props.callId}`;
  return <OwnedCallDetail key={scope} {...props} scope={scope} />;
}

function OwnedCallDetail({
  callId,
  context,
  close,
  refresh,
  scope,
}: Props & { scope: string }) {
  const client = trpc.useUtils().client;
  const detail = useOwnedCallQuery<CallDetailData>(
    `call-detail:${scope}`,
    () => client.staffCalls.get.query({ callId }),
    context.canManage && callId > 0
  );
  const retained = useRef<CallDetailData | undefined>(undefined);
  const drafts = useRef(new Map<number, ParticipantRecordDraft>());
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [participantPage, setParticipantPage] = useState(0);
  const verified =
    !detail.error && !detail.isLoading && detail.data?.call.id === callId;
  if (verified) retained.current = detail.data;
  const record = verified ? detail.data : undefined;
  const formRecord = record ?? retained.current;
  const page =
    formRecord?.participants.slice(
      participantPage * 10,
      (participantPage + 1) * 10
    ) ?? [];
  const selected = page.find(item => item.id === selectedId) ?? page[0];
  const refreshAll = () => {
    void detail.refetch();
    refresh();
  };
  return (
    <section className="min-w-0 space-y-5" aria-label="Call record workspace">
      <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap justify-between gap-2 items-stretch">
        <Button variant="outline" onClick={close} className="max-w-full h-auto min-h-9 whitespace-normal">
          ← Back to diary
        </Button>
        {context.canManage && (
          <Button variant="ghost" onClick={() => void detail.refetch()} className="max-w-full h-auto min-h-9 whitespace-normal">
            Reload current call record
          </Button>
        )}
      </div>
      {!context.canManage ? (
        <p role="alert" className={panel}>
          Call record management access is not granted.
        </p>
      ) : (
        <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="min-w-0 space-y-4 xl:col-span-2">
          {(detail.error || detail.isLoading) && (
            <QueryState query={detail}>{null}</QueryState>
          )}
          {!detail.error && !detail.isLoading && !verified && (
            <p role="alert" className={panel}>
              This call record has not been verified for the current selection.
            </p>
          )}
          {record && (
            <>
              <header className="min-w-0 space-y-4 portal-panel rounded-2xl border border-border bg-white p-5 shadow-sm sm:p-6">
                <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap justify-between gap-3 items-stretch">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
                      Private agent support ·{" "}
                      {record.call.format === "group"
                        ? "group call"
                        : "1:1 call"}
                    </p>
                    <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
                      {record.participants.length
                        ? record.participants
                            .slice(0, 10)
                            .map(item => item.name || "Unnamed agent")
                            .join(", ")
                        : "No participants recorded"}
                      {record.participants.length > 10
                        ? ` + ${record.participants.length - 10} more`
                        : ""}
                    </h1>
                    <p className="mt-2 text-base">
                      <span className="text-muted-foreground">Reason: </span>
                      <span className="font-medium">
                        {reasonLabel(record.call.reasonKey, context.reasons)}
                      </span>
                    </p>
                  </div>
                  <CallStatusBadge call={record.call} />
                </div>
                <dl className="portal-form-grid min-w-0 grid gap-4 border-t border-emerald-100 pt-4 text-sm sm:grid-cols-2 xl:grid-cols-3">
                  <div>
                    <dt className="text-xs text-muted-foreground">Call host</dt>
                    <dd className="mt-1 font-medium">
                      {record.call.hostName || "Host name not recorded"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      Local date & time · {localZone()}
                    </dt>
                    <dd className="mt-1 font-medium">
                      {callTime(record.call.startAt)} –{" "}
                      {callTime(record.call.endAt)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      Appointment type
                    </dt>
                    <dd className="mt-1 font-medium">
                      {isAppointmentType(record.call.appointmentType)
                        ? appointmentLabel(
                            record.call.appointmentType,
                            callAppointmentOptions(record.call)
                          )
                        : "Not recorded · legacy appointment"}
                    </dd>
                  </div>
                </dl>
                {record.call.reasonExplanation && (
                  <div className="min-w-0 rounded-lg border border-emerald-100 bg-background/70 p-3 text-sm">
                    <p className="mb-1 text-xs font-semibold text-emerald-800">
                      Agenda
                    </p>
                    <p className="whitespace-pre-wrap">
                      {record.call.reasonExplanation}
                    </p>
                  </div>
                )}
                <MeetingLink url={record.call.meetingUrl} />
                {record.call.bookingIssue === "creation_failed" ? (
                  <p
                    role="alert"
                    className="min-w-0 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
                  >
                    The original booking request failed in Portal. This is not
                    proof that no meeting exists with the provider. This record
                    does not confirm a cancellation.
                  </p>
                ) : (
                  ["pending", "needs_recovery"].includes(
                    record.call.status
                  ) && (
                    <p
                      role="alert"
                      className="min-w-0 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
                    >
                      This booking is not yet confirmed. Keep the original
                      booking request for review; do not submit a replacement
                      while its status is uncertain.
                    </p>
                  )
                )}
              </header>
              {record.participants.length > 1 && (
                <section
                  className="min-w-0 space-y-3 rounded-xl border bg-muted/20 p-4"
                  aria-label="Choose participant"
                >
                  <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap justify-between gap-2 items-stretch">
                    <h3 className="text-sm font-semibold">
                      Focus on one agent
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      {record.participants.length} invitations · private records
                      stay separate
                    </p>
                  </div>
                  <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap gap-2 items-stretch">
                    {page.map(item => (
                      <Button
                        key={item.id}
                        size="sm"
                        variant={
                          selected?.id === item.id ? "default" : "outline"
                        }
                        aria-pressed={selected?.id === item.id}
                        onClick={() => setSelectedId(item.id)} className="max-w-full h-auto min-h-9 whitespace-normal"
                      >
                        {item.name || "Unnamed agent"}
                      </Button>
                    ))}
                  </div>
                  {record.participants.length > 10 && (
                    <div className="min-w-0 flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={participantPage === 0}
                        onClick={() => {
                          setParticipantPage(value => value - 1);
                          setSelectedId(null);
                        }} className="max-w-full h-auto min-h-9 whitespace-normal"
                      >
                        Previous participants
                      </Button>
                      <span className="text-xs text-muted-foreground">
                        Page {participantPage + 1}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={
                          (participantPage + 1) * 10 >=
                          record.participants.length
                        }
                        onClick={() => {
                          setParticipantPage(value => value + 1);
                          setSelectedId(null);
                        }} className="max-w-full h-auto min-h-9 whitespace-normal"
                      >
                        Next participants
                      </Button>
                    </div>
                  )}
                </section>
              )}

            </>
          )}
          </div>
          {/* Same-scope editors retain drafts on reload; briefing/header/history are removed. */}
          {formRecord && (
            <div hidden={!verified} inert={!verified} className="min-w-0 space-y-4">
              {page.map(participant => (
                <div
                  key={participant.id}
                  hidden={participant.id !== selected?.id}
                  inert={participant.id !== selected?.id}
                >
                  <ParticipantRecord
                    participant={participant}
                    callId={callId}
                    ended={+new Date(formRecord.call.endAt) <= Date.now()}
                    staffMode={!context.canViewTeam}
                    refresh={refreshAll}
                    draftStore={drafts.current}
                  />
                </div>
              ))}
              <details className="portal-panel min-w-0 rounded-xl border bg-card px-5 py-4">
                <summary className="cursor-pointer text-sm font-semibold">
                  Manage booking
                </summary>
                <div className="mt-4">
                  <CallScheduling
                    detail={formRecord}
                    actorId={context.actorId}
                    refresh={refreshAll}
                  />
                </div>
              </details>
            </div>
          )}
          {record && (
            <aside className="portal-v2-rail min-w-0 space-y-4" aria-label="Selected agent context">
              {selected && (
                <AgentCallBriefing
                  callId={callId}
                  participantId={selected.id}
                  agentId={selected.agentId}
                  context={context}
                />
              )}
            </aside>
          )}
          {record && (
            <div className="min-w-0 space-y-4 xl:col-span-2">
              {!!record.followUps.length && (
                <details className={panel}>
                  <summary className="cursor-pointer text-sm font-semibold">
                    Linked Academy draft follow-ups · {record.followUps.length}
                  </summary>
                  {record.followUps.map(item => (
                    <p key={item.planId} className="text-sm">
                      Action #{item.planId} · participant #{item.participantId}
                    </p>
                  ))}
                  <Link
                    className="text-sm font-semibold text-emerald-800 underline"
                    href={
                      context.canViewTeam
                        ? "/admin/academy/actions"
                        : "/staff/engagement"
                    }
                  >
                    Open existing Academy assignment lifecycle →
                  </Link>
                </details>
              )}
              <details className={panel}>
                <summary className="cursor-pointer text-sm font-semibold">
                  Scheduling and record history
                </summary>
                <p className="text-xs text-muted-foreground">
                  Call #{callId} · host #{record.call.hostUserId} · scheduling
                  version {record.call.version} · raw status:{" "}
                  {record.call.status}
                </p>
                {record.history.length ? (
                  <ol className="min-w-0 space-y-2 text-sm">
                    {record.history.map(item => (
                      <li key={item.id}>
                        {callTime(item.createdAt)} ·{" "}
                        {item.action.replaceAll("_", " ")}
                        <details>
                          <summary className="cursor-pointer text-xs">
                            Before / after audit state
                          </summary>
                          <pre className="overflow-auto whitespace-pre-wrap text-xs">
                            {JSON.stringify(
                              {
                                before: item.beforeState,
                                after: item.afterState,
                              },
                              null,
                              2
                            )}
                          </pre>
                        </details>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No record history is available.
                  </p>
                )}
              </details>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
