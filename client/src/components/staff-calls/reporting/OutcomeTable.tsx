import { Button } from "@/components/ui/button";
import { STAFF_CALL_REASONS } from "@shared/staff-calls";
import {
  staffCallActionLabel, staffCallAttendanceLabels, staffCallOutcomeLabels,
  type StaffCallOutcomeRow,
} from "@shared/staff-call-outcomes";
import { reasonLabel } from "../CallUI";

export function londonTime(value: Date | string | null | undefined) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" }).format(date);
}
export function bookingLabel(row: StaffCallOutcomeRow) {
  return { pending: "Booking pending", booked: "Booked", needs_recovery: "Booking needs attention", cancelled: "Call cancelled" }[row.callStatus];
}
export function outcomeLabel(row: Pick<StaffCallOutcomeRow, "outcome">) {
  return row.outcome ? staffCallOutcomeLabels[row.outcome] : "Not recorded";
}

export default function OutcomeTable({ rows, open }: { rows: StaffCallOutcomeRow[]; open: (row: StaffCallOutcomeRow, trigger: HTMLButtonElement) => void }) {
  return (
    <div className="portal-table-scroll overflow-x-auto" role="region" aria-label="Scrollable call outcomes" tabIndex={0}>
      <table className="w-full min-w-[1000px] text-left text-sm">
        <caption className="sr-only">Agent call outcomes; one row per participant. All scheduled dates are Europe/London.</caption>
        <thead className="bg-slate-50 text-xs text-slate-600"><tr>
          {["Agent", "Staff member", "Scheduled date / reason", "Attendance", "Recorded outcome", "Internal notes", "Linked next steps", "Report"].map(label => <th key={label} scope="col" className="px-4 py-3 font-semibold">{label}</th>)}
        </tr></thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map(row => <tr key={`${row.callId}:${row.participantId}:${row.agentId}`} className="align-top hover:bg-slate-50/70">
            <th scope="row" className="px-4 py-4 font-medium">
              {row.agentName || `Agent #${row.agentId}`}
              <span className="mt-1 block text-xs font-normal text-slate-500">{row.format === "group" ? `Group call #${row.callId}` : `1:1 call #${row.callId}`}</span>
              {row.participantStatus === "cancelled" && <span className="mt-1 block text-xs font-normal text-slate-600">Invitation cancelled</span>}
            </th>
            <td className="px-4 py-4">{row.hostName || `Staff #${row.hostUserId}`}</td>
            <td className="px-4 py-4">
              <time dateTime={new Date(row.startAt).toISOString()}>{londonTime(row.startAt)}</time>
              <p className="mt-1 text-xs text-slate-600">{reasonLabel(row.reasonKey, STAFF_CALL_REASONS)}</p>
              <p className="mt-1 text-xs text-slate-500">{bookingLabel(row)}</p>
            </td>
            <td className="px-4 py-4">{staffCallAttendanceLabels[row.attendance]}</td>
            <td className="px-4 py-4">
              <span className={row.outcome === "follow_up_required" ? "font-medium text-amber-800" : "font-medium text-slate-800"}>{outcomeLabel(row)}</span>
              {row.missingReport && <p className="mt-1 text-xs text-amber-800">Missing report</p>}
            </td>
            <td className="max-w-64 px-4 py-4">
              {row.notesPreview ? <><span className="min-w-0 mb-1 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">Private notes</span><p className="line-clamp-3 whitespace-pre-wrap break-words text-xs leading-5 text-slate-600">{row.notesPreview}</p></> : <span className="text-xs text-slate-500">No internal notes recorded</span>}
            </td>
            <td className="min-w-48 max-w-72 px-4 py-4">
              {row.actions.length ? <ul className="min-w-0 space-y-3">{row.actions.map(action => <li key={action.planId}>
                <p className="text-xs font-medium">{action.title}</p>
                <p className="mt-0.5 text-xs text-slate-600">{staffCallActionLabel(action)}</p>
                <p className="mt-0.5 text-xs text-slate-500">{action.dueAt ? `Deadline ${londonTime(action.dueAt)}` : "No deadline"}{action.overdue ? " · Overdue" : ""}</p>
              </li>)}</ul> : <span className="text-xs text-slate-500">No linked follow-up</span>}
            </td>
            <td className="px-4 py-4"><Button variant="outline" size="sm" aria-label={`View report for ${row.agentName || `agent #${row.agentId}`} · call #${row.callId}`} onClick={event => open(row, event.currentTarget)} className="max-w-full h-auto min-h-9 whitespace-normal">View report</Button></td>
          </tr>)}
        </tbody>
      </table>
    </div>
  );
}
