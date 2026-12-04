import {
  hqWeeklyScorecardSchema,
  hqWeeklyScorecardMatchesNow,
  type HqWeeklyScorecard,
} from "@shared/management-hq-weekly";
import {
  addStaffWorkDays,
  staffWorkLondonDate,
} from "@shared/staff-workload-periods";
import type { PortalActionsProps, ReadState } from "./contracts";
import {
  control,
  DrillLink,
  panel,
  PanelHeader,
  ReadNotice,
} from "./Primitives";

export interface WeeklyScorecardProps {
  state: ReadState<HqWeeklyScorecard>;
  actions?: PortalActionsProps;
  onOpenActions?: () => void;
  now?: Date;
}
const labels = {
  amendment: {
    title: "Amendments",
    href: "/amendments/pipeline",
    completed: "Completed",
  },
  flight: { title: "Flights", href: "/flights", completed: "Completed" },
  reimbursement: {
    title: "Reimbursements",
    href: "/admin/reimbursements",
    completed: "Processed (scheduled)",
  },
};
const dateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
function dateLabel(value: string) {
  return dateFormatter.format(new Date(`${value}T00:00:00.000Z`));
}
function periodLabel(value: HqWeeklyScorecard["period"]) {
  return `${dateLabel(value.rangeStart)} – ${dateLabel(addStaffWorkDays(value.rangeEnd, -1))}`;
}
function number(value: number) {
  return value.toLocaleString("en-GB");
}
function movement(value: number) {
  return value === 0
    ? "0 · Unchanged"
    : `${value > 0 ? "+" : ""}${number(value)} · ${value > 0 ? "Higher" : "Lower"}`;
}
function validActionDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(at.getTime()) && at.toISOString().slice(0, 10) === value
  );
}

/** Current priorities are a read-only preview of the existing Actions state.
 * They are not a parallel action store, generated recommendations, or a snapshot
 * of historical weekly stock. Selected-month state is neither accepted nor changed.
 */
export function WeeklyScorecard({
  state,
  actions,
  onOpenActions,
  now = new Date(),
}: WeeklyScorecardProps) {
  const parsed = hqWeeklyScorecardSchema.safeParse(state.data);
  const data =
    parsed.success && hqWeeklyScorecardMatchesNow(parsed.data, now)
      ? parsed.data
      : undefined;
  const pending = !!(state.loading || state.refreshing);
  const safeState = {
    ...state,
    loading: pending,
    data: !pending && !state.error ? data : undefined,
  };
  const actionState = actions?.state;
  const actionPending = !!(actionState?.loading || actionState?.refreshing);
  const today = Number.isFinite(now.getTime()) ? staffWorkLondonDate(now) : "";
  const actionRows =
    !actionPending &&
    !actionState?.error &&
    Array.isArray(actionState?.data) &&
    today
      ? [...actionState.data]
          .filter(row =>
            ["open", "in_progress", "waiting"].includes(row.status)
          )
          .sort((a, b) => {
            const ad = validActionDate(a.dueDate) ? a.dueDate : "9999-12-31";
            const bd = validActionDate(b.dueDate) ? b.dueDate : "9999-12-31";
            return (
              Number(bd < today) - Number(ad < today) ||
              ad.localeCompare(bd) ||
              a.id.localeCompare(b.id)
            );
          })
          .slice(0, 3)
      : undefined;
  return (
    <section
      aria-label="Weekly management scorecard"
      className={`${panel} overflow-hidden`}
    >
      <div className="border-b border-teal-100 bg-teal-50/60 px-5 py-4">
        <PanelHeader
          eyebrow="Weekly operations · London"
          title="Last completed week"
        />
        <p className="mt-1 text-xs text-slate-600">
          Fixed completed week, independent of the selected monthly filter.
          Monthly financial views are separate.
        </p>
      </div>
      <div className="p-5">
        <ReadNotice state={safeState} label="Weekly scorecard">
          {safeState.data && (
            <>
              <p className="text-sm font-semibold text-slate-800">
                {periodLabel(safeState.data.period)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Compared with {periodLabel(safeState.data.previous)} · Monday
                00:00 to next Monday 00:00 (exclusive), Europe/London.
              </p>
              <div className="mt-4 grid gap-3 lg:grid-cols-3">
                {safeState.data.domains.map(row => {
                  const label = labels[row.domain];
                  return (
                    <article
                      key={row.domain}
                      aria-label={`${label.title} weekly operations`}
                      className="rounded-xl border border-slate-200 bg-slate-50/40 p-4"
                    >
                      <h3 className="mb-3 text-sm font-semibold text-slate-800">
                        <DrillLink href={label.href}>{label.title}</DrillLink>
                      </h3>
                      <dl className="space-y-3">
                        {(
                          [
                            ["received", "Received"],
                            ["completed", label.completed],
                          ] as const
                        ).map(([metric, title]) => (
                          <div key={metric}>
                            <dt className="text-xs text-slate-500">{title}</dt>
                            <dd className="mt-1 text-xl font-semibold tabular-nums text-slate-900">
                              {number(row.current[metric])}
                            </dd>
                            <dd className="mt-0.5 text-xs tabular-nums text-slate-500">
                              Previous {number(row.previous[metric])} ·{" "}
                              {movement(row.change[metric])}
                            </dd>
                          </div>
                        ))}
                      </dl>
                      <div className="mt-4 border-t border-slate-200 pt-3">
                        <h4 className="text-xs font-semibold text-slate-700">
                          Current queue · NOW
                        </h4>
                        <p className="mt-1 text-xs tabular-nums text-slate-600">
                          Current outstanding{" "}
                          {number(row.currentQueue.outstanding)} · Urgent{" "}
                          {number(row.currentQueue.urgent)}
                        </p>
                        <p className="mt-1 text-xs text-slate-500">
                          Oldest{" "}
                          {row.currentQueue.oldestDays === null
                            ? "unavailable"
                            : `${number(row.currentQueue.oldestDays)} days`}
                        </p>
                      </div>
                    </article>
                  );
                })}
              </div>
              <p className="mt-3 text-xs leading-relaxed text-slate-500">
                Movement is a neutral count comparison, not a productivity or
                quality score. Processed reimbursements are scheduled, not paid.
                Current queues are not historical weekly backlog; received minus
                completed is not backlog change.
              </p>
              <p className="mt-2 text-[11px] text-slate-500">
                Snapshot as of{" "}
                {new Intl.DateTimeFormat("en-GB", {
                  timeZone: "Europe/London",
                  dateStyle: "medium",
                  timeStyle: "short",
                }).format(new Date(safeState.data.asOf))}{" "}
                London.
              </p>
              <details className="mt-3 text-xs text-slate-500">
                <summary className="cursor-pointer font-medium text-slate-600">
                  Recorded coverage and unknown dates
                </summary>
                <ul className="mt-2 list-disc space-y-1 pl-4">
                  {safeState.data.warnings.map((warning, index) => (
                    <li key={index}>{warning}</li>
                  ))}
                </ul>
              </details>
            </>
          )}
        </ReadNotice>
        <section
          aria-label="Current action priorities"
          className="mt-5 border-t border-slate-200 pt-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-800">
              Current priorities
            </h3>
            <button
              type="button"
              className={`${control} !py-1.5 !text-xs`}
              onClick={onOpenActions}
              disabled={!onOpenActions}
            >
              Open Actions
            </button>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Current saved actions, not historical weekly stock. Up to three
            active actions, overdue first, then due date.
          </p>
          <ReadNotice
            state={{ ...actionState, loading: actionPending, data: actionRows }}
            label="Current priorities"
          >
            {actionRows?.length ? (
              <ol className="mt-3 divide-y divide-slate-100">
                {actionRows.map(row => (
                  <li key={row.id} className="py-2">
                    <p className="text-sm font-medium text-slate-700">
                      {row.title}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Owner: {row.ownerName || "Unavailable"} · Due{" "}
                      {validActionDate(row.dueDate)
                        ? row.dueDate
                        : "unavailable"}
                      {validActionDate(row.dueDate) && row.dueDate < today
                        ? " · Overdue"
                        : ""}{" "}
                      · {row.status.replace("_", " ")}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Outcome: {row.outcome.trim() || "Not recorded"}
                    </p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-3 text-xs text-slate-500">
                No current active actions.
              </p>
            )}
          </ReadNotice>
        </section>
      </div>
    </section>
  );
}
