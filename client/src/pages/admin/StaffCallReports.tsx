import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { STAFF_CALL_REASONS } from "@shared/staff-calls";
import { addStaffWorkDays, createStaffWorkPeriod } from "@shared/staff-workload-periods";
import {
  staffCallOutcomesInput, staffCallOutcomeLabels, staffCallAttendanceLabels,
  type StaffCallOutcomesInput, type StaffCallOutcomesResult, type StaffCallOutcomeRow,
} from "@shared/staff-call-outcomes";
import { control, Field, Notice, panel } from "@/components/staff-calls/CallUI";
import OutcomeTable, { londonTime } from "@/components/staff-calls/reporting/OutcomeTable";
import OutcomeDetail from "@/components/staff-calls/reporting/OutcomeDetail";
import { useOwnedCallQuery } from "@/components/staff-calls/useOwnedCallQuery";

export default function StaffCallReports() {
  const { user, loading } = useAuth();
  if (loading) return <p role="status">Checking reporting access…</p>;
  if (!user || !["admin", "super_admin"].includes(user.role) || !user.isActive || user.mustChangePassword)
    return <Notice title="Administrator reporting access required">Engagement or instructor assignments do not grant team reporting.</Notice>;
  return <AdminCallReports key={`${user.id}:${user.role}`} actorId={user.id} actorRole={user.role} />;
}

/** Compare normalized schema keys, including optional filters and defaulted pagination. */
function sameSelection(expected: StaffCallOutcomesInput, received: unknown) {
  const parsed = staffCallOutcomesInput.safeParse(received);
  if (!parsed.success) return false;
  const keys = new Set([...Object.keys(expected), ...Object.keys(parsed.data)]);
  return Array.from(keys).every(key => expected[key as keyof StaffCallOutcomesInput] === parsed.data[key as keyof StaffCallOutcomesInput]);
}

function AdminCallReports({ actorId, actorRole }: { actorId: number; actorRole: string }) {
  const [initial] = useState(() => createStaffWorkPeriod("week"));
  const [from, setFrom] = useState(initial.rangeStart);
  const [through, setThrough] = useState(() => addStaffWorkDays(initial.rangeEnd, -1));
  const [period, setPeriod] = useState<"week" | "month" | "custom">("week");
  const [host, setHost] = useState("");
  const [search, setSearch] = useState("");
  const [outcome, setOutcome] = useState("");
  const [attendance, setAttendance] = useState("");
  const [reason, setReason] = useState("");
  const [focus, setFocus] = useState<StaffCallOutcomesInput["focus"]>("all");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<{ row: StaffCallOutcomeRow; snapshot: StaffCallOutcomesResult; trigger: HTMLButtonElement } | null>(null);
  let input: StaffCallOutcomesInput;
  let invalid = false;
  try {
    input = staffCallOutcomesInput.parse({
      rangeStart: from, rangeEnd: addStaffWorkDays(through, 1), basis: "scheduled", focus, page, limit: 25,
      ...(host ? { hostUserId: Number(host) } : {}), ...(search.trim() ? { search } : {}),
      ...(outcome ? { outcome } : {}), ...(attendance ? { attendance } : {}), ...(reason ? { reasonKey: reason } : {}),
    });
  } catch {
    invalid = true;
    input = staffCallOutcomesInput.parse({ ...initial, basis: "scheduled" });
  }
  const client = trpc.useUtils().client;
  const report = useOwnedCallQuery<StaffCallOutcomesResult>(
    `report:${actorId}:${actorRole}:${JSON.stringify(input)}`,
    () => client.staffCalls.outcomes.query(input), !invalid,
  );
  const visible = !invalid && !report.error && !report.isLoading && !report.isFetching
    && report.data?.actorId === actorId && sameSelection(input, report.data.selection) ? report.data : undefined;
  const unverified = !invalid && !report.error && !report.isLoading && !report.isFetching && !visible;
  const selectedRow = visible && selected?.snapshot === visible
    ? visible.items.find(row => row.callId === selected.row.callId && row.participantId === selected.row.participantId && row.agentId === selected.row.agentId)
    : undefined;
  useEffect(() => {
    if (selected && !selectedRow) setSelected(null);
  }, [selected, selectedRow]);
  function reset() { setPage(0); setSelected(null); }
  function preset(kind: "week" | "month") {
    const range = createStaffWorkPeriod(kind);
    setFrom(range.rangeStart); setThrough(addStaffWorkDays(range.rangeEnd, -1)); setPeriod(kind); reset();
  }
  const hostItems = visible?.staffChoices;
  return (
    <div className="space-y-5 text-slate-900">
      <header>
        <Link href="/admin/staff-calls" className="text-sm font-semibold text-emerald-800 underline">← Staff call diaries</Link>
        <h1 className="mt-4 text-3xl font-semibold tracking-tight">Call outcomes</h1>
        <p className="mt-2 text-sm text-slate-600">See what happened, what was discussed and what needs attention.</p>
      </header>
      <section aria-label="Report filters" className={panel}>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" aria-pressed={period === "week"} onClick={() => preset("week")}>This week</Button>
          <Button size="sm" variant="outline" aria-pressed={period === "month"} onClick={() => preset("month")}>This month</Button>
          <Button size="sm" variant="outline" aria-pressed={period === "custom"} onClick={() => { setPeriod("custom"); reset(); }}>Custom dates</Button>
          <span className="text-xs text-slate-500">Scheduled dates · Europe/London</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="From (London)"><input type="date" className={control} value={from} onChange={e => { setFrom(e.target.value); setPeriod("custom"); reset(); }} /></Field>
          <Field label="Through (London)"><input type="date" className={control} value={through} onChange={e => { setThrough(e.target.value); setPeriod("custom"); reset(); }} /></Field>
          <Field label="Staff member"><select className={control} value={host} onChange={e => { setHost(e.target.value); reset(); }}>
            <option value="">All staff</option>{hostItems?.map(item => <option key={item.id} value={item.id}>{item.name || `Staff #${item.id}`}</option>)}
            {host && !hostItems?.some(item => String(item.id) === host) && <option value={host}>Selected staff #{host}</option>}
          </select></Field>
          <Field label="Agent name"><input type="search" maxLength={100} className={control} value={search} placeholder="Search agent names" onChange={e => { setSearch(e.target.value); reset(); }} /></Field>
          <Field label="Recorded outcome"><select className={control} value={outcome} onChange={e => { setOutcome(e.target.value); reset(); }}>
            <option value="">All outcomes</option>{Object.entries(staffCallOutcomeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></Field>
          <Field label="Attendance"><select className={control} value={attendance} onChange={e => { setAttendance(e.target.value); reset(); }}>
            <option value="">All attendance</option>{Object.entries(staffCallAttendanceLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></Field>
          <details className="sm:col-span-2"><summary className="cursor-pointer py-2 text-sm font-medium">More filters</summary>
            <Field label="Call reason"><select className={control} value={reason} onChange={e => { setReason(e.target.value); reset(); }}>
              <option value="">All reasons</option>{STAFF_CALL_REASONS.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
            </select></Field>
          </details>
        </div>
        <p className="text-xs text-slate-500">Both dates are included. This week and this month run through today.</p>
        {invalid && <p role="alert" className="text-sm text-red-800">Choose valid From and Through dates spanning 1–366 days.</p>}
      </section>
      <div aria-label="Report views" className="flex flex-wrap gap-2">
        {([ ["all", "All"], ["follow_up", "Follow-up required"], ["missing", "Missing reports"], ["no_show", "No-shows"] ] as const).map(([value, label]) => (
          <Button key={value} size="sm" variant={focus === value ? "default" : "outline"} aria-pressed={focus === value} onClick={() => { setFocus(value); reset(); }}>{label}</Button>
        ))}
      </div>
      {!invalid && (report.error || unverified ? (
        <Notice title={unverified ? "Call outcomes could not be verified" : "Call outcomes unavailable"}><p role="alert">{unverified ? "This report could not be verified for this account and selection. No private records are shown." : "We couldn’t load this report. Previously loaded data is not shown."}</p><Button className="mt-3" variant="outline" onClick={() => { setSelected(null); void report.refetch(); }}>Retry report</Button></Notice>
      ) : !visible ? (
        <p role="status" className="py-5 text-sm text-slate-600">Refreshing report… Previous records are hidden.</p>
      ) : (
        <>
          <section aria-label="Whole-selection totals" className="space-y-2">
            <h2 className="text-sm font-semibold">Selection totals</h2>
            <p className="text-xs text-slate-500">All matching participant records across every page, before the quick-view filter. Participants are not sessions or unique agents.</p>
            <dl className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              {([ ["Participants", visible.counts.participants], ["Completed", visible.counts.completed], ["Follow-up required", visible.counts.followUpRequired], ["Missing reports", visible.counts.missingReports], ["No-shows", visible.counts.noShows] ] as const).map(([label, value]) => (
                <div key={label} className="rounded-xl border border-slate-200 bg-white px-4 py-3"><dt className="text-xs text-slate-600">{label}</dt><dd className="mt-1 text-2xl font-semibold text-emerald-900">{value}</dd></div>
              ))}
            </dl>
          </section>
          <section className="overflow-hidden rounded-xl border bg-white" aria-label="Participant call outcomes">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
              <p className="text-sm font-medium">{visible.total} selected participant records</p>
              <Button size="sm" variant="ghost" onClick={() => { setSelected(null); void report.refetch(); }}>Refresh report</Button>
            </div>
            {visible.items.length ? <OutcomeTable rows={visible.items} open={(row, trigger) => setSelected({ row, snapshot: visible, trigger })} /> : <p className="px-4 py-8 text-sm text-slate-600">No call outcomes match this selection. Try another date range or fewer filters.</p>}
            <nav aria-label="Report pages" className="flex items-center justify-between gap-3 border-t px-4 py-3">
              <Button size="sm" variant="outline" disabled={page === 0} onClick={() => { setPage(value => value - 1); setSelected(null); }}>Previous page</Button>
              <span className="text-sm">Page {page + 1} · up to 25 records per page</span>
              <Button size="sm" variant="outline" disabled={visible.nextPage === null} onClick={() => { if (visible.nextPage !== null) setPage(visible.nextPage); setSelected(null); }}>Next page</Button>
            </nav>
          </section>
          <p className="text-xs text-slate-500">Report as of {londonTime(visible.asOf)} · Europe/London</p>
        </>
      ))}
      <details className="rounded-xl border bg-white px-4 py-3 text-sm">
        <summary className="cursor-pointer font-semibold">How to read this report</summary>
        <div className="mt-3 space-y-2 text-slate-600">
          <p>Each row is one participant’s call record. Group-call participants have separate attendance, outcomes, internal notes and follow-ups.</p>
          <p>Outcomes and attendance are recorded manually, never inferred from scheduled time or a booking confirmation. Pending or cancelled bookings are shown separately from the recorded outcome.</p>
          <p>Missing reports highlight records still needing a report; “Not recorded” is not evidence that a call took place. Draft plans are not assignments or completed work.</p>
        </div>
      </details>
      {selectedRow && visible && selected && <OutcomeDetail key={`${actorId}:${actorRole}:${selectedRow.callId}:${selectedRow.participantId}:${selectedRow.agentId}`} actorId={actorId} actorRole={actorRole} row={selectedRow} asOf={visible.asOf} returnFocus={selected.trigger} close={() => setSelected(null)} />}
    </div>
  );
}
