import {
  hqMembershipGrowthSchema,
  type HqMembershipGrowth,
} from "@shared/management-hq-membership-growth";
import { staffWorkLondonDate } from "@shared/staff-workload-periods";
import {
  count,
  MONTHS,
  validCount,
  type PortalPeriod,
  type ReadState,
} from "./contracts";
import {
  DrillLink,
  MiniStat,
  panel,
  PanelHeader,
  ReadNotice,
  SourceBadge,
} from "./Primitives";

type Props = {
  period: PortalPeriod;
  growth: ReadState<HqMembershipGrowth>;
  /** Independently read current count from the existing membership summary. */
  paymentIssues?: ReadState<number>;
};
function checkedGrowth(
  period: PortalPeriod,
  state: ReadState<HqMembershipGrowth>
) {
  if (state.loading || state.refreshing || state.error) return undefined;
  const parsed = hqMembershipGrowthSchema.safeParse(state.data);
  if (!parsed.success) return undefined;
  const value = parsed.data;
  const expectedMode = period.mode === "week" ? "week" : "month";
  const month =
    value.period.month ??
    (expectedMode === "week"
      ? Number(staffWorkLondonDate(new Date(value.period.cutoffAt)).slice(5, 7))
      : null);
  return value.period.year === period.year &&
    month === period.month &&
    value.period.mode === expectedMode
    ? value
    : undefined;
}
function dateLabel(value: string) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${value}T00:00:00.000Z`));
}
function dateRange(from: string, toExclusive: string) {
  return `${dateLabel(from)} – ${dateLabel(toExclusive)} (end exclusive)`;
}
export function MembershipGrowth({ period, growth, paymentIssues }: Props) {
  const value = checkedGrowth(period, growth);
  const joined = value?.joined;
  const future =
    value &&
    value.period.rangeStart >
      staffWorkLondonDate(new Date(value.period.cutoffAt));
  const pending = !!(growth.loading || growth.refreshing);
  const paymentCount =
    paymentIssues &&
    !paymentIssues.loading &&
    !paymentIssues.refreshing &&
    !paymentIssues.error &&
    validCount(paymentIssues.data)
      ? paymentIssues.data
      : undefined;
  const total = value?.mix.reduce((sum, row) => sum + row.count, 0) ?? 0;
  const change = joined?.change;
  const changeLabel =
    typeof change !== "number"
      ? "Unavailable"
      : change === 0
        ? "0 · Unchanged"
        : `${change > 0 ? "+" : "−"}${count(Math.abs(change))} · ${change > 0 ? "More recorded joins" : "Fewer recorded joins"}`;
  return (
    <section aria-label="Membership growth context" className={`${panel} p-5`}>
      <PanelHeader
        eyebrow="Portal CRM evidence"
        title="Membership growth & context"
      >
        <SourceBadge>Recorded dates · current mix</SourceBadge>
      </PanelHeader>
      <ReadNotice
        state={{ ...growth, loading: pending, data: value }}
        label="Membership growth"
      >
        {value && joined && (
          <div className="mt-5 grid gap-6 md:grid-cols-2">
            <div>
              <h3 className="text-xs font-semibold text-slate-700">
                Recorded joins ·{" "}
                {period.mode === "week"
                  ? "this London week"
                  : `${MONTHS[period.month - 1]} ${period.year}`}
              </h3>
              <dl className="mt-3 grid grid-cols-2 gap-3">
                <MiniStat
                  label="Joined persons"
                  value={future ? "Unavailable" : count(joined.current)}
                />
                <MiniStat
                  label="Prior comparison"
                  value={count(joined.previous)}
                />
              </dl>
              <p
                aria-label="Recorded join change"
                className="mt-3 text-sm font-semibold tabular-nums text-slate-700"
              >
                {changeLabel}
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                {joined.basis === "complete_calendar_months"
                  ? "Vs prior full calendar month · recorded join dates."
                  : joined.basis === "matched_london_dates"
                    ? "Vs prior month · same inclusive London calendar dates, not elapsed event time."
                    : "Join comparison unavailable for this selection or matching prior date."}
              </p>
              <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
                London dates:{" "}
                {dateRange(value.period.rangeStart, value.period.rangeEnd)}.
                {joined.previousFrom && joined.previousToExclusive && (
                  <>
                    {" "}
                    Prior:{" "}
                    {dateRange(joined.previousFrom, joined.previousToExclusive)}
                    .
                  </>
                )}
              </p>
              <p className="mt-2 text-[11px] text-slate-500">
                Missing/invalid join dates: {count(value.missingJoinDates)}{" "}
                excluded. Editable CRM dates; not certified first joins or
                complete historical recruitment.
              </p>
            </div>
            <div>
              <h3 className="text-xs font-semibold text-slate-700">
                Current membership mix
              </h3>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                Active, paused & in-notice CRM persons, including exempt
                secondaries. Not selected-month historical stock or paying
                accounts.
              </p>
              {value.mix.length ? (
                <ul
                  aria-label="Current membership tier counts"
                  className="mt-3 max-h-52 space-y-3 overflow-y-auto pr-1"
                >
                  {value.mix.map(row => (
                    <li key={row.tier}>
                      <div className="flex justify-between gap-3 text-xs">
                        <span className="break-words text-slate-600">
                          {row.tier}
                        </span>
                        <strong className="tabular-nums text-slate-800">
                          {count(row.count)}
                        </strong>
                      </div>
                      <div
                        aria-hidden="true"
                        className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100"
                      >
                        <div
                          className="h-full rounded-full bg-teal-600/70"
                          style={{
                            width: `${total > 0 ? (row.count / total) * 100 : 0}%`,
                          }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-sm text-slate-500">
                  0 current active, paused or in-notice CRM persons.
                </p>
              )}
            </div>
          </div>
        )}
      </ReadNotice>
      <div className="mt-4 rounded-xl bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
        <p className="font-semibold text-slate-700">
          Net growth & retention: not yet measurable
        </p>
        <p className="mt-1">
          Effective departure history and opening member stock are unverified.
          Recorded cancellations are not effective leavers.
        </p>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
        <DrillLink href="/crm/agents">Review membership records</DrillLink>
        {paymentCount !== undefined && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span>
              Current payment issues:{" "}
              <strong className="tabular-nums">{count(paymentCount)}</strong>
            </span>
            <DrillLink href="/crm/memberships?attention=payment-failures">
              Review payment issues
            </DrillLink>
          </div>
        )}
      </div>
      {value && (
        <details className="mt-3 text-[11px] leading-relaxed text-slate-500">
          <summary className="cursor-pointer">Coverage notes</summary>
          <ul className="mt-2 list-disc space-y-1 pl-4">
            {value.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
