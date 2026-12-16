import { ArrowRight, GraduationCap, Users, Phone, Layers3 } from "lucide-react";
import type {
  HqPortalOverviewResult,
  HqPortalSectionData,
} from "@shared/management-hq-portal-overview";
import type {
  PortalFirstViewProps,
  PortalSections,
  ReadState,
} from "./contracts";
import { count, safeHref, validCount } from "./contracts";
import { MembershipGrowth } from "./MembershipGrowth";
import {
  control,
  DrillLink,
  MiniStat,
  panel,
  PanelHeader,
  ReadNotice,
  SourceBadge,
} from "./Primitives";

type Props = Pick<PortalFirstViewProps, "sections" | "people" | "period">;
function available<S extends keyof PortalSections>(
  state: PortalSections[S],
  section: S
): HqPortalSectionData[S] | undefined {
  const value = state.data as HqPortalOverviewResult<S> | undefined;
  return !state.error &&
    !state.loading &&
    value?.section === section &&
    value.status === "available"
    ? value.data
    : undefined;
}
function checkedState<T>(
  state: ReadState<unknown>,
  data: T | undefined
): ReadState<T> {
  return { ...state, data };
}
export function PeopleOverview({
  sections,
  people,
  period,
  compact = false,
}: Props & { compact?: boolean }) {
  const membership = available(sections.membership, "membership");
  const recruitment = available(sections.recruitment, "recruitment");
  const academy = available(sections.academy, "academy");
  const calls = available(sections.calls, "calls");
  const priorities =
    !people.error &&
    people.data?.year === period.year &&
    people.data.month === period.month &&
    Array.isArray(people.data.priorities)
      ? people.data.priorities.filter(
          row =>
            row &&
            typeof row.name === "string" &&
            typeof row.detail === "string" &&
            safeHref(row.href)
        )
      : undefined;
  const periodName =
    period.mode === "week"
      ? "This week · London dates"
      : "Selected month · London dates";
  const safeMembership =
    membership &&
    [
      membership.active,
      membership.paused,
      membership.inNotice,
      membership.cancelled,
    ].every(validCount)
      ? membership
      : undefined;
  const safeRecruitment =
    recruitment &&
    [
      recruitment.enquiries,
      recruitment.applicationSubmissions,
      recruitment.recordedWonProspects,
    ].every(validCount)
      ? recruitment
      : undefined;
  const safeAcademy =
    academy &&
    academy.enrolments &&
    academy.due &&
    academy.assessments &&
    [
      academy.enrolments.inProgress,
      academy.due.overdue,
      academy.assessments.awaitingMarking,
    ].every(validCount)
      ? academy
      : undefined;
  const safeCalls =
    calls?.counts && validCount(calls.counts.sessions) ? calls : undefined;
  return (
    <section aria-label="People and growth" className="space-y-5">
      {!compact && (
        <div>
          <p className="text-sm text-slate-500">
            Develop people. Remove friction. Follow through.
          </p>
        </div>
      )}
      {!compact && (
        <MembershipGrowth
          period={period}
          growth={{ ...people, data: people.data?.growth }}
          paymentIssues={{
            ...sections.membership,
            data: validCount(membership?.accountsWithPaymentFailures)
              ? membership.accountsWithPaymentFailures
              : undefined,
          }}
        />
      )}
      {!compact &&
        people.data &&
        !people.error &&
        (people.data.movements || people.data.groups) && (
          <section
            className={`${panel} p-5`}
            aria-label="Recorded member movement"
          >
            <PanelHeader
              eyebrow="Portal CRM evidence"
              title="Membership movement & context"
            />
            <div className="min-w-0 mt-5 grid gap-6 md:grid-cols-2">
              {people.data.movements && (
                <div>
                  <p className="mb-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Selected month · recorded dates
                  </p>
                  <dl className="min-w-0 grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <MiniStat
                      label="Joined persons"
                      value={count(people.data.movements.joined)}
                    />
                    <MiniStat
                      label="Notice persons"
                      value={count(people.data.movements.notices)}
                    />
                    <MiniStat
                      label="Cancellation persons"
                      value={count(people.data.movements.cancellations)}
                    />
                  </dl>
                  <p className="mt-3 text-[10px] leading-relaxed text-slate-500">
                    Join dates and recorded notice/cancellation events are
                    separate evidence. Not net growth, effective departures or a
                    retention rate.
                  </p>
                </div>
              )}
              {people.data.groups && (
                <div>
                  <p className="mb-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Current CRM position · not selected-period stock
                  </p>
                  <dl className="min-w-0 grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <MiniStat
                      label="Persons"
                      value={count(people.data.groups.persons)}
                    />
                    <MiniStat
                      label="Linked groups"
                      value={count(people.data.groups.linkedGroups)}
                    />
                    <MiniStat
                      label="Ungrouped persons"
                      value={count(people.data.groups.ungrouped)}
                    />
                  </dl>
                  <p className="mt-3 text-[10px] leading-relaxed text-slate-500">
                    People, membership groups and paying accounts are different
                    populations. Exempt secondaries may be included; no MRR is
                    inferred.
                  </p>
                </div>
              )}
            </div>
          </section>
        )}
      <div
        className={`min-w-0 grid gap-4 ${compact ? "xl:grid-cols-2" : "md:grid-cols-2"}`}
      >
        <article className={`${panel} p-5`}>
          <PanelHeader
            eyebrow="Current position · not historical"
            title="Membership"
          >
            <Users size={18} className="text-teal-700" aria-hidden="true" />
          </PanelHeader>
          <ReadNotice
            state={checkedState(sections.membership, safeMembership)}
            label="Membership"
          >
            {safeMembership && (
              <>
                <dl className="min-w-0 mt-5 grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <MiniStat
                    label="Active agents"
                    value={count(safeMembership.active)}
                  />
                  <MiniStat
                    label="Paused"
                    value={count(safeMembership.paused)}
                  />
                  <MiniStat
                    label="In notice"
                    value={count(safeMembership.inNotice)}
                  />
                </dl>
                <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 max-sm:flex-col max-sm:items-start">
                  <SourceBadge>Portal CRM · current stock</SourceBadge>
                  <DrillLink href="/crm/agents">Membership records</DrillLink>
                </div>
              </>
            )}
          </ReadNotice>
        </article>
        <article className={`${panel} p-5`}>
          <PanelHeader eyebrow={periodName} title="Recruitment activity">
            <Users size={18} className="text-teal-700" aria-hidden="true" />
          </PanelHeader>
          <ReadNotice
            state={checkedState(sections.recruitment, safeRecruitment)}
            label="Recruitment"
          >
            {safeRecruitment && (
              <>
                <dl className="min-w-0 mt-5 grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <MiniStat
                    label="New enquiries"
                    value={count(safeRecruitment.enquiries)}
                  />
                  <MiniStat
                    label="Applications submitted"
                    value={count(safeRecruitment.applicationSubmissions)}
                  />
                  <MiniStat
                    label="Recorded wins"
                    value={count(safeRecruitment.recordedWonProspects)}
                  />
                </dl>
                <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 max-sm:flex-col max-sm:items-start">
                  <span className="text-[10px] text-slate-500">
                    Separate event populations · not a conversion funnel
                  </span>
                  <DrillLink href="/crm/recruitment">
                    Recruitment pipeline
                  </DrillLink>
                </div>
              </>
            )}
          </ReadNotice>
        </article>
        {!compact && (
          <>
            <article className={`${panel} p-5`}>
              <PanelHeader
                eyebrow="Current learning position"
                title="Academy & development"
              >
                <GraduationCap
                  size={19}
                  className="text-teal-700"
                  aria-hidden="true"
                />
              </PanelHeader>
              <ReadNotice
                state={checkedState(sections.academy, safeAcademy)}
                label="Academy"
              >
                {safeAcademy && (
                  <>
                    <dl className="min-w-0 mt-5 grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <MiniStat
                        label="In progress"
                        value={count(safeAcademy.enrolments.inProgress)}
                      />
                      <MiniStat
                        label="Overdue learners"
                        value={count(safeAcademy.due.overdue)}
                      />
                      <MiniStat
                        label="Awaiting marking"
                        value={count(safeAcademy.assessments.awaitingMarking)}
                      />
                    </dl>
                    <div className="mt-5 flex flex-wrap justify-between gap-2 border-t border-slate-100 pt-3 max-sm:flex-col max-sm:items-start">
                      <SourceBadge>Portal Academy · current stock</SourceBadge>
                      <DrillLink href="/admin/academy/insights">
                        Learning insights
                      </DrillLink>
                    </div>
                  </>
                )}
              </ReadNotice>
            </article>
            <article className={`${panel} p-5`}>
              <PanelHeader
                eyebrow={`${periodName} · scheduled-date basis`}
                title="Staff calls"
              >
                <Phone size={17} className="text-teal-700" aria-hidden="true" />
              </PanelHeader>
              <ReadNotice
                state={checkedState(sections.calls, safeCalls)}
                label="Staff calls"
              >
                {safeCalls && (
                  <>
                    <dl className="min-w-0 mt-5 grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <MiniStat
                        label="Sessions"
                        value={count(safeCalls.counts.sessions)}
                      />
                      <MiniStat
                        label="Attended"
                        value={count(safeCalls.counts.attended)}
                      />
                      <MiniStat
                        label="No-show"
                        value={count(safeCalls.counts.noShow)}
                      />
                    </dl>
                    <div className="mt-5 flex flex-wrap justify-between gap-2 border-t border-slate-100 pt-3 max-sm:flex-col max-sm:items-start">
                      <span className="text-[10px] text-slate-500">
                        Attendance records · not all business outcomes
                      </span>
                      <DrillLink href="/admin/staff-call-reports">
                        Call activity report
                      </DrillLink>
                    </div>
                  </>
                )}
              </ReadNotice>
            </article>
          </>
        )}
      </div>
      <article className={`${panel} p-5`}>
        <PanelHeader
          eyebrow="Named follow-up · Portal evidence"
          title="People to prioritise"
        >
          <SourceBadge>Current follow-up position</SourceBadge>
        </PanelHeader>
        <ReadNotice
          state={{ ...people, data: priorities ? people.data : undefined }}
          label="People priorities"
        >
          {priorities &&
            (priorities.length ? (
              <ul className="mt-3 divide-y divide-slate-100">
                {priorities.slice(0, compact ? 4 : 20).map(row => (
                  <li key={row.id}>
                    <a
                      href={row.href}
                      className="group flex items-center justify-between gap-4 rounded-lg px-1 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25736F] max-sm:flex-col max-sm:items-start"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-800 group-hover:text-teal-800">
                          {row.name}
                        </p>
                        <p className="mt-1 text-xs leading-relaxed text-slate-500">
                          {row.detail}
                        </p>
                      </div>
                      <ArrowRight
                        size={15}
                        className="shrink-0 text-slate-400 group-hover:text-teal-700"
                        aria-hidden="true"
                      />
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-5 text-sm text-slate-500">
                No named follow-ups were returned for this view. This is not
                evidence of commercial activation.
              </p>
            ))}
        </ReadNotice>
      </article>
      {!compact && (
        <section className={`${panel} overflow-hidden`}>
          <div className="p-5">
            <PanelHeader eyebrow={periodName} title="Activity at a glance" />
          </div>
          <div className="portal-table-scroll overflow-x-auto">
            <div className="portal-table-scroll min-w-0"><table className="w-full min-w-[500px] text-left text-xs">
              <caption className="sr-only">
                Selected-period recruitment and staff-call activity
              </caption>
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th scope="col" className="px-5 py-3">
                    Activity
                  </th>
                  <th scope="col" className="px-5 py-3">
                    Recorded count
                  </th>
                  <th scope="col" className="px-5 py-3">
                    Basis
                  </th>
                </tr>
              </thead>
              <tbody>
                {[
                  [
                    "Enquiries",
                    safeRecruitment?.enquiries,
                    "Created in period",
                  ],
                  [
                    "Applications",
                    safeRecruitment?.applicationSubmissions,
                    "Submitted in period",
                  ],
                  [
                    "Recorded wins",
                    safeRecruitment?.recordedWonProspects,
                    "Distinct recorded won-stage prospects",
                  ],
                  [
                    "Call sessions",
                    safeCalls?.counts.sessions,
                    "Current scheduled date in period",
                  ],
                ].map(([label, value, basis]) => (
                  <tr key={String(label)} className="border-t border-slate-100">
                    <th
                      scope="row"
                      className="px-5 py-3 font-medium text-slate-700"
                    >
                      {label}
                    </th>
                    <td className="px-5 py-3 tabular-nums">{count(value)}</td>
                    <td className="px-5 py-3 text-slate-500">{basis}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </div>
        </section>
      )}
    </section>
  );
}
const domains = [
  {
    key: "amendment",
    label: "Amendments",
    href: "/amendments/pipeline",
    completion: "Actioned requests",
  },
  {
    key: "flight",
    label: "Flights",
    href: "/flights",
    completion: "Completed requests",
  },
  {
    key: "reimbursement",
    label: "Reimbursements",
    href: "/admin/reimbursements",
    completion: "Scheduled · not paid",
  },
] as const;
export function OperationsOverview({
  sections,
  period,
  compact = false,
}: Pick<Props, "sections" | "period"> & { compact?: boolean }) {
  const work = available(sections.workload, "workload");
  const summaries =
    work &&
    Array.isArray(work.summaries) &&
    work.summaries.every(row => row && typeof row.domain === "string")
      ? work.summaries
      : undefined;
  return (
    <section aria-label="Operations" className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3 max-sm:flex-col max-sm:items-start">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-slate-900">
            Work moving. Queues visible.
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Selected-period activity alongside today’s outstanding work.
          </p>
        </div>
        <DrillLink href="/super-admin?view=workload">
          Full workload report
        </DrillLink>
      </div>
      <ReadNotice
        state={{ ...sections.workload, data: summaries ? work : undefined }}
        label="Operational workload"
      >
        {summaries && (
          <div className="min-w-0 grid gap-4 lg:grid-cols-3">
            {domains.map(domain => {
              const row = summaries.find(value => value.domain === domain.key);
              return (
                <article key={domain.key} className={`${panel} p-5`}>
                  <div className="flex items-center justify-between max-sm:flex-col max-sm:items-start">
                    <h3 className="text-sm font-semibold text-slate-800">
                      {domain.label}
                    </h3>
                    <Layers3
                      size={16}
                      className="text-slate-400"
                      aria-hidden="true"
                    />
                  </div>
                  <div className="min-w-0 mt-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <p className="text-[10px] font-medium uppercase tracking-wide text-slate-500">
                        Received
                      </p>
                      <p className="mt-1 text-2xl font-semibold tabular-nums">
                        {count(row?.received)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-medium uppercase tracking-wide text-slate-500">
                        Completed
                      </p>
                      <p className="mt-1 text-2xl font-semibold tabular-nums text-teal-700">
                        {count(row?.completed)}
                      </p>
                    </div>
                  </div>
                  <p className="mt-2 text-[10px] text-slate-500">
                    {period.mode === "week" ? "This week" : "Selected month"} ·{" "}
                    {domain.completion}
                  </p>
                  <div className="mt-5 rounded-xl bg-slate-50 p-3">
                    <p className="flex items-center justify-between text-xs max-sm:flex-col max-sm:items-start">
                      <span className="text-slate-500">
                        Outstanding{" "}
                        <span className="font-medium text-slate-700">now</span>
                      </span>
                      <strong className="text-lg tabular-nums">
                        {count(row?.outstanding)}
                      </strong>
                    </p>
                    <div className="mt-2 flex justify-between gap-3 border-t border-slate-200/70 pt-2 text-[10px] text-slate-500 max-sm:flex-col max-sm:items-start">
                      <span>
                        Oldest:{" "}
                        {typeof row?.oldestDays === "number" &&
                        Number.isFinite(row.oldestDays) &&
                        row.oldestDays >= 0
                          ? `${row.oldestDays}d`
                          : "Unknown"}
                      </span>
                      <span>Urgent: {count(row?.urgent)}</span>
                    </div>
                  </div>
                  {!compact && (
                    <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
                      Median elapsed cycle:{" "}
                      {typeof row?.medianTurnaroundHours === "number" &&
                      Number.isFinite(row.medianTurnaroundHours) &&
                      row.medianTurnaroundHours >= 0
                        ? `${row.medianTurnaroundHours.toFixed(1)}h`
                        : "Unavailable"}{" "}
                      · {count(row?.turnaroundSampleCount)} dated samples
                    </p>
                  )}
                  <div className="mt-4">
                    <DrillLink href={domain.href}>Open full queue</DrillLink>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </ReadNotice>
      <p className="text-[11px] leading-relaxed text-slate-500">
        Current queues include all intake dates, regardless of the selected
        period. Received minus completed is not backlog movement. Cycle time is
        elapsed intake-to-observed completion, not staff effort.
      </p>
      {!compact && work?.warnings?.length ? (
        <details className="text-xs text-slate-500">
          <summary className="cursor-pointer">
            Operational coverage notes
          </summary>
          <ul className="mt-2 list-disc space-y-1 pl-4">
            {work.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {!compact && (
        <div className="flex flex-wrap gap-3 rounded-xl border border-slate-200 bg-stone-50 p-4 text-xs text-slate-600">
          <span className="mr-auto">
            Other operational queues · no unverified completion totals
          </span>
          <DrillLink href="/refunds/pipeline">Refunds</DrillLink>
          <DrillLink href="/commission-forecast">
            Commission processing
          </DrillLink>
          <DrillLink href="/admin/staff-calls">Staff calls</DrillLink>
        </div>
      )}
    </section>
  );
}
