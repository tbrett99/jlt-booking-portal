import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { STAFF_CALL_REASONS } from "@shared/staff-calls";
import { staffCallActionLabel, staffCallAttendanceLabels, type StaffCallOutcomeRow, type StaffCallOutcomeDetail } from "@shared/staff-call-outcomes";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetClose } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { reasonLabel } from "../CallUI";
import { useOwnedCallQuery } from "../useOwnedCallQuery";
import { bookingLabel, londonTime, outcomeLabel } from "./OutcomeTable";

type Props = { actorId: number; actorRole: string; row: StaffCallOutcomeRow; asOf: Date; returnFocus: HTMLElement; close: () => void };
export default function OutcomeDetail(props: Props) {
  const { user, loading } = useAuth();
  if (loading || !user || user.id !== props.actorId || user.role !== props.actorRole || !["admin", "super_admin"].includes(user.role) || !user.isActive || user.mustChangePassword) return null;
  return <OwnedDetail key={`${props.actorId}:${props.actorRole}:${props.row.callId}:${props.row.participantId}:${props.row.agentId}`} {...props} />;
}
function OwnedDetail({ actorId, actorRole, row, asOf, returnFocus, close }: Props) {
  const client = trpc.useUtils().client;
  const scope = `${actorId}:${actorRole}:${row.callId}:${row.participantId}:${row.agentId}`;
  const query = useOwnedCallQuery<StaffCallOutcomeDetail>(`outcome:${scope}`, () => client.staffCalls.outcomeDetail.query({ callId: row.callId, participantId: row.participantId, agentId: row.agentId }));
  const detail = !query.isLoading && !query.isFetching && !query.error && query.data?.actorId === actorId
    && query.data.call.id === row.callId && query.data.participant.id === row.participantId
    && query.data.participant.agentId === row.agentId ? query.data : undefined;
  const participant = detail?.participant;
  const verified = detail && participant;
  // Never show raw before/after snapshots: a call-level revision may contain another participant's private record.
  const history = verified ? detail.history.filter(item => item.callId === row.callId && (item.participantId === null || item.participantId === row.participantId)) : [];
  return (
    <Sheet open onOpenChange={open => { if (!open) close(); }}>
      <SheetContent className="w-full max-w-full max-h-[100dvh] overflow-y-auto overscroll-contain break-words bg-white sm:max-w-xl" onCloseAutoFocus={event => { event.preventDefault(); if (returnFocus.isConnected) returnFocus.focus(); }}>
        <SheetHeader className="border-b pr-12">
          <SheetTitle>Call report</SheetTitle>
          <SheetDescription>Read-only participant record. Changes are made in the existing call diary.</SheetDescription>
        </SheetHeader>
        <div className="min-w-0 space-y-6 px-5 pb-6 text-sm">
          {query.error ? <div><p role="alert">This call report could not be loaded. No previous private details are shown.</p><Button className="mt-3 max-w-full h-auto min-h-9 whitespace-normal" variant="outline" onClick={() => void query.refetch()}>Retry call report</Button></div>
            : query.isLoading || query.isFetching ? <p role="status">Loading the selected call report…</p>
            : !verified ? <div><p role="alert">This call report does not match the selected account, call and agent. No private details are shown.</p><Button className="mt-3 max-w-full h-auto min-h-9 whitespace-normal" variant="outline" onClick={() => void query.refetch()}>Retry call report</Button></div>
            : <>
              <section aria-label="Selected participant" className="min-w-0 space-y-2">
                <h2 className="text-xl font-semibold">{participant.name || row.agentName || `Agent #${row.agentId}`}</h2>
                <p className="text-xs text-slate-500">{row.format === "group" ? `Group call #${row.callId} · this participant only` : `1:1 call #${row.callId}`}</p>
                <p>{detail.call.hostName || row.hostName} · {londonTime(detail.call.startAt)} – {londonTime(detail.call.endAt)} <span className="text-xs text-slate-500">Europe/London</span></p>
                <p>{reasonLabel(detail.call.reasonKey, STAFF_CALL_REASONS)}</p>
                {detail.call.reasonExplanation && <p className="whitespace-pre-wrap break-words text-slate-600">{detail.call.reasonExplanation}</p>}
                <p className="text-xs text-slate-600">{bookingLabel({ ...row, callStatus: detail.call.status })}{participant.status === "cancelled" ? " · Invitation cancelled" : ""}</p>
                <dl className="min-w-0 portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3">
                  <div><dt className="text-xs text-slate-500">Attendance</dt><dd className="mt-1 font-medium">{staffCallAttendanceLabels[participant.attendance]}</dd></div>
                  <div><dt className="text-xs text-slate-500">Recorded outcome</dt><dd className="mt-1 font-medium">{outcomeLabel({ outcome: participant.outcome ?? null })}</dd></div>
                </dl>
              </section>
              <section aria-label="Private internal notes" className="min-w-0 space-y-2">
                <h3 className="font-semibold">Internal notes {participant.privateNotes && <span className="min-w-0 ml-1 rounded bg-slate-100 px-2 py-1 text-xs font-medium text-slate-600">Private · administrators only</span>}</h3>
                <p className="whitespace-pre-wrap break-words leading-6 text-slate-700">{participant.privateNotes || "No internal notes recorded"}</p>
              </section>
              <section aria-label="Shared recap" className="min-w-0 space-y-2 border-t pt-4">
                <h3 className="font-semibold">Shared recap</h3>
                <p className="text-xs text-slate-500">{participant.sharedAt ? `Shared with this agent on ${londonTime(participant.sharedAt)} · Europe/London` : "Not shared with this agent"}</p>
                <p className="whitespace-pre-wrap break-words leading-6 text-slate-700">{participant.sharedSummary || "No recap recorded"}</p>
                {!participant.sharedAt && participant.sharedSummary && <p className="text-xs text-slate-500">Unshared draft recap; not an agent-visible message.</p>}
              </section>
              <section aria-label="Linked follow-up details" className="min-w-0 space-y-3 border-t pt-4">
                <h3 className="font-semibold">Linked next steps</h3>
                <p className="text-xs text-slate-500">Plan and assignment status as of {londonTime(asOf)} · Europe/London. These are the report’s retained action details, not a live progress check.</p>
                {row.actions.length ? row.actions.map(action => <article key={action.planId} className="min-w-0 space-y-2 rounded-lg border p-3">
                  <h4 className="font-medium">{action.title}</h4>
                  <p className="text-xs font-medium text-emerald-800">{staffCallActionLabel(action)}</p>
                  <p className="text-xs text-slate-500">{action.dueAt ? `Deadline ${londonTime(action.dueAt)} · Europe/London` : "No deadline"}{action.overdue ? " · Overdue" : ""}</p>
                  <p className="whitespace-pre-wrap break-words leading-6 text-slate-700">{action.instructions || "No instructions recorded"}</p>
                  <p className="text-xs text-slate-500">Action plan #{action.planId}</p>
                </article>) : <p className="text-slate-500">No linked follow-up</p>}
              </section>
              <section aria-label="Retained report history" className="min-w-0 space-y-3 border-t pt-4">
                <h3 className="font-semibold">Latest retained history</h3>
                <p className="text-xs text-slate-500">Call-level events and this participant’s events only. Other participants’ private revisions are not displayed.</p>
                {detail.historyTruncated && <p className="text-xs text-amber-800">Only the latest 100 matching retained events are shown. Earlier matching history is not included.</p>}
                {history.length ? <ol className="min-w-0 space-y-2">{history.map(item => <li key={item.id} className="text-xs leading-5 text-slate-600">
                  {londonTime(item.createdAt)} · {item.action.replaceAll(/[_.]/g, " ")} · {item.participantId === null ? "Call" : "This participant"}
                </li>)}</ol> : <p className="text-slate-500">No retained history is available for this participant.</p>}
              </section>
              <Link className="inline-block font-semibold text-emerald-800 underline" href={`/admin/staff-calls?callId=${row.callId}`}>Open call diary to edit →</Link>
            </>}
          <SheetClose asChild><Button variant="outline" className="max-w-full h-auto min-h-9 whitespace-normal">Close report</Button></SheetClose>
        </div>
      </SheetContent>
    </Sheet>
  );
}
