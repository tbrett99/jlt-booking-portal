import { useEffect, useId, useState } from "react";
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  ExternalLink,
} from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  CRM_MEMBERSHIP_OPTIONS,
  CRM_STATUS_OPTIONS,
} from "@shared/crm-list-filters";
import type {
  HqAgentGrowth,
  HqAgentGrowthFilters,
  HqAgentGrowthSegment,
  HqAgentGrowthRow,
} from "@shared/management-hq-agent-growth";

export interface HqAgentGrowthProps {
  data?: HqAgentGrowth | null;
  input: HqAgentGrowthFilters;
  onInputChange: (next: HqAgentGrowthFilters) => void;
  isLoading?: boolean;
  isRefreshing?: boolean;
  error?: unknown;
  onRetry: () => void;
}
const SEGMENTS: Record<HqAgentGrowthSegment, string> = {
  booking_regularly: "Booking regularly",
  growing: "Growing",
  slowing: "Slowing",
  first_booking: "First observed booking",
  repeat_booking: "Repeat observed bookings",
  no_observed_bookings: "No linked bookings",
  review_link: "Review ownership link",
};
const count = (value: number | null | undefined) =>
  Number.isSafeInteger(value) && value! >= 0
    ? value!.toLocaleString("en-GB")
    : "Unknown";
function money(value: string | null | undefined) {
  if (!value || !/^-?\d+(?:\.\d+)?$/.test(value)) return "Unavailable";
  const [whole, fraction] = value.split(".");
  return `£${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${fraction === undefined ? "" : `.${fraction}`}`;
}
function date(value: string | null | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "Unknown";
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
    ? parsed.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      })
    : "Unknown";
}
function stamp(value: string | null | undefined) {
  return value && Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleString("en-GB", { timeZone: "Europe/London" }) +
        " (London)"
    : "Unknown";
}
function membershipLabel(
  options: readonly { value: string; label: string }[],
  value: string | null
) {
  return (
    options.find(option => option.value === value)?.label ??
    value?.trim() ??
    "Unknown"
  );
}
function Trend({ row }: { row: HqAgentGrowthRow }) {
  const current = row.counts.current30,
    prior = row.counts.previous30;
  if (
    !Number.isSafeInteger(current) ||
    !Number.isSafeInteger(prior) ||
    current < 0 ||
    prior < 0
  )
    return <span className="text-xs text-muted-foreground">Trend unknown</span>;
  const delta = current - prior;
  const Icon =
    delta > 0 ? ArrowUpRight : delta < 0 ? ArrowDownRight : ArrowRight;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Icon aria-hidden="true" className="size-3" />
      {delta > 0 ? "+" : ""}
      {delta.toLocaleString("en-GB")} bookings vs prior 30 days
    </span>
  );
}
function Academy({ row }: { row: HqAgentGrowthRow }) {
  const a = row.academy;
  if (!a || !Number.isSafeInteger(a.enrollmentCount)) return <>Unavailable</>;
  return (
    <>
      <span>
        {a.enrollmentCount === 0
          ? "No recorded enrolment"
          : a.inProgressCount > 0
            ? "In progress"
            : a.assignedCount > 0
              ? "Assigned"
              : a.completedCount > 0
                ? "Completed enrolments recorded"
                : "Current enrolments"}
      </span>
      {a.enrollmentCount > 0 && (
        <span className="mt-1 block text-xs text-muted-foreground">
          {count(a.completedCount)} / {count(a.enrollmentCount)} enrolments
          completed
        </span>
      )}
      {a.enrollmentCount > 0 && a.trackedLessonCount > 0 && (
        <span className="mt-1 block text-xs text-muted-foreground">
          {count(a.completedLessonCount)} / {count(a.trackedLessonCount)}{" "}
          tracked lessons completed
        </span>
      )}
    </>
  );
}

/** Presentation only: the parent owns queries, validation, caching and view state. */
export function HqAgentGrowth({
  data,
  input,
  onInputChange,
  isLoading,
  isRefreshing,
  error,
  onRetry,
}: HqAgentGrowthProps) {
  const id = useId();
  const inputKey = JSON.stringify(input);
  const [draft, setDraft] = useState(input);
  useEffect(() => {
    setDraft(input);
  }, [inputKey]);
  const change = (patch: Partial<HqAgentGrowthFilters>) =>
    setDraft(previous => ({ ...previous, ...patch, page: 0 }));
  const dirty =
    JSON.stringify({ ...draft, page: 0 }) !==
    JSON.stringify({ ...input, page: 0 });
  const invalidDates = !!(
    draft.joinedFrom &&
    draft.joinedTo &&
    draft.joinedFrom > draft.joinedTo
  );
  const apply = () => {
    if (!invalidDates && dirty) onInputChange({ ...draft, page: 0 });
  };
  const available =
    !isLoading && !isRefreshing && !error && data?.page === input.page
      ? data
      : null;
  const filtered = !!(
    input.search ||
    input.segment ||
    input.membershipTiers?.length ||
    input.membershipStatuses?.length ||
    input.joinedFrom ||
    input.joinedTo
  );
  const pages = available
    ? Math.max(1, Math.ceil(available.filteredTotal / 25))
    : 1;
  const tierOptions = Array.from(
    new Set([
      ...CRM_MEMBERSHIP_OPTIONS.filter(
        option => option.value !== "unknown" && option.value !== "unset"
      ).map(option => option.label),
      ...(data?.rows
        .map(row => row.currentMembership.tier)
        .filter((value): value is string => !!value) ?? []),
      ...(draft.membershipTiers ?? []),
    ])
  );
  const fieldClass =
    "mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600";
  return (
    <section aria-label="Agent growth" className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-emerald-600">Management HQ</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">
            Agent growth
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            A practical follow-up list, based on available linked booking
            observations.
          </p>
        </div>
        <Button
          variant="outline"
          onClick={onRetry}
          disabled={isLoading || isRefreshing}
        >
          {isRefreshing ? "Refreshing agent growth…" : "Refresh agent growth"}
        </Button>
      </header>
      <div
        className="rounded-xl border border-border bg-card p-4 text-sm"
        aria-label="Booking attribution limitations"
      >
        <p className="font-medium">Provisional current-owner attribution</p>
        <p className="mt-1 text-muted-foreground">
          Bookings are linked to the currently mapped owner, not a verified
          original seller. First observed means first in the available reporting
          history, not first ever. No linked bookings does not mean no sales.
        </p>
      </div>
      <form
        className="grid gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-4"
        aria-label="Agent growth filters"
        onSubmit={event => {
          event.preventDefault();
          apply();
        }}
      >
        <div className="sm:col-span-2">
          <label className="text-xs font-medium" htmlFor={`${id}-search`}>
            Search agents
          </label>
          <input
            id={`${id}-search`}
            aria-label="Search agents"
            type="search"
            autoComplete="off"
            maxLength={100}
            className={fieldClass}
            value={draft.search ?? ""}
            onChange={event =>
              change({ search: event.target.value || undefined })
            }
            placeholder="Name or JLT ID"
          />
        </div>
        <div>
          <label className="text-xs font-medium" htmlFor={`${id}-segment`}>
            Segment / reason
          </label>
          <select
            id={`${id}-segment`}
            aria-label="Segment / reason"
            className={fieldClass}
            value={draft.segment ?? "all"}
            onChange={event =>
              change({
                segment:
                  event.target.value === "all"
                    ? undefined
                    : (event.target.value as HqAgentGrowthSegment),
              })
            }
          >
            <option value="all">All segments</option>
            {Object.entries(SEGMENTS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-xs font-medium" htmlFor={`${id}-tier`}>
            Membership type
          </label>
          <select
            id={`${id}-tier`}
            aria-label="Membership type"
            className={fieldClass}
            multiple
            size={3}
            value={draft.membershipTiers ?? []}
            onChange={event =>
              change({
                membershipTiers: Array.from(
                  event.target.selectedOptions,
                  option => option.value
                ),
              })
            }
          >
            {tierOptions.map(value => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-xs font-medium" htmlFor={`${id}-status`}>
            Membership status
          </label>
          <select
            id={`${id}-status`}
            aria-label="Membership status"
            className={fieldClass}
            multiple
            size={3}
            value={draft.membershipStatuses ?? []}
            onChange={event =>
              change({
                membershipStatuses: Array.from(
                  event.target.selectedOptions,
                  option => option.value
                ),
              })
            }
          >
            {CRM_STATUS_OPTIONS.map(option => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-xs font-medium" htmlFor={`${id}-from`}>
            Joined from
          </label>
          <input
            id={`${id}-from`}
            aria-label="Joined from"
            className={fieldClass}
            type="date"
            value={draft.joinedFrom ?? ""}
            onChange={event =>
              change({ joinedFrom: event.target.value || undefined })
            }
          />
        </div>
        <div>
          <label className="text-xs font-medium" htmlFor={`${id}-to`}>
            Joined to
          </label>
          <input
            id={`${id}-to`}
            aria-label="Joined to"
            className={fieldClass}
            type="date"
            value={draft.joinedTo ?? ""}
            onChange={event =>
              change({ joinedTo: event.target.value || undefined })
            }
          />
        </div>
        <div className="flex items-end">
          <Button
            type="submit"
            disabled={!dirty || invalidDates || isLoading || isRefreshing}
          >
            Apply filters
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={!filtered && !dirty}
            onClick={() => {
              setDraft({ page: 0 });
              onInputChange({ page: 0 });
            }}
          >
            Clear filters
          </Button>
        </div>
        {invalidDates && (
          <p
            role="alert"
            className="text-sm text-destructive sm:col-span-2 lg:col-span-4"
          >
            Joined from must be on or before Joined to.
          </p>
        )}
        {dirty && (
          <p
            role="status"
            className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-4"
          >
            Filters have not been applied. Results below use the last applied
            filters.
          </p>
        )}
        <p className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-4">
          Membership and status allow multiple choices: hold Command on Mac or
          Ctrl on Windows. No selection means all. Choices match within each
          group; groups combine together.
        </p>
        <p className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-4">
          Joining dates use explicit CRM joining dates only. Unknown joining
          dates are not inferred from account creation or booking activity.
        </p>
      </form>
      {isLoading || isRefreshing ? (
        <p role="status" className="rounded-xl border p-5">
          {isRefreshing
            ? "Refreshing agent growth. Previous values are hidden until this check completes."
            : "Loading agent growth…"}
        </p>
      ) : !available ? (
        <div
          role="alert"
          className="rounded-xl border border-border bg-card p-5"
        >
          <p>
            Agent growth is unavailable. Missing data has not been treated as
            zero.
          </p>
          <Button className="mt-3" variant="outline" onClick={onRetry}>
            Retry agent growth
          </Button>
        </div>
      ) : (
        <>
          <div
            className="space-y-2 rounded-xl border border-border bg-card p-4 text-sm"
            aria-label="Agent growth source and coverage"
          >
            <p className="font-medium">
              Source data as of:{" "}
              {stamp(available.source.sourceObservationWindow?.to)}
            </p>
            <p className="text-xs text-muted-foreground">
              Orbit publication: {stamp(available.source.publishedAt)} · current
              membership and Academy context:{" "}
              {stamp(available.currentContextAsOf)}. Saved publication metadata,
              not a live source check.
            </p>
            <p
              className={
                available.source.stale !== false
                  ? "text-amber-800 dark:text-amber-300"
                  : "text-muted-foreground"
              }
            >
              {available.source.stale === true
                ? "Source data is out of date. These observations are not a current sales assessment."
                : available.source.stale === false
                  ? "Source data is within its expected update window."
                  : "Source freshness is unknown."}
            </p>
            <p className="text-xs text-muted-foreground">
              Current 30 days from {date(available.windows.current30From)};
              prior 30 days from {date(available.windows.previous30From)} to{" "}
              {date(available.windows.previous30To)}. London reporting dates.
            </p>
            <details>
              <summary className="cursor-pointer font-medium">
                Unresolved booking coverage
              </summary>
              <dl className="mt-2 grid gap-2 sm:grid-cols-3">
                <div>
                  <dt className="text-xs text-muted-foreground">
                    Resolved current owners
                  </dt>
                  <dd>{count(available.mapping.resolvedOwnerCount)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">
                    Distinct unresolved owners
                  </dt>
                  <dd>Unknown</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">
                    Bookings with unresolved ownership
                  </dt>
                  <dd>{count(available.mapping.unresolvedBookingCount)}</dd>
                </div>
              </dl>
              <p className="mt-2 text-xs text-muted-foreground">
                Ownership-link coverage is incomplete and separate from the
                filtered agent list. Unresolved ownership cannot be assigned to
                an agent or counted as zero activity.
              </p>
            </details>
          </div>
          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full min-w-[1000px] text-left text-sm">
              <caption className="p-4 text-left font-medium">
                Agent follow-up priorities · {count(available.filteredTotal)}{" "}
                {filtered ? "matching agents" : "agents"} · 25 per page
              </caption>
              <thead className="border-y bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  {[
                    "Agent / CRM",
                    "Membership",
                    "Explicit joining date",
                    "Academy",
                    "Linked active bookings · provisional",
                    "Latest observed active reporting date",
                    "Reason",
                  ].map(label => (
                    <th
                      key={label}
                      scope="col"
                      className="px-4 py-3 font-medium"
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {available.rows.map(row => (
                  <tr
                    className="border-b align-top last:border-0"
                    key={row.userId}
                  >
                    <th scope="row" className="px-4 py-4 font-medium">
                      <span className="block">
                        {row.name?.trim() || "Name unknown"}
                      </span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {row.uniqueAgentId || "JLT ID unknown"}
                      </span>
                      {Number.isSafeInteger(row.userId) && row.userId > 0 ? (
                        <Link
                          href={`/crm/agents?agent=${row.userId}`}
                          aria-label={`Open CRM for ${row.name?.trim() || row.uniqueAgentId || "agent"}`}
                          className="mt-2 inline-flex items-center gap-1 rounded text-xs text-emerald-700 underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400"
                        >
                          Open CRM
                          <ExternalLink aria-hidden="true" className="size-3" />
                        </Link>
                      ) : (
                        <span className="mt-2 block text-xs text-muted-foreground">
                          CRM link unavailable
                        </span>
                      )}
                    </th>
                    <td className="px-4 py-4">
                      <span className="block">
                        {membershipLabel(
                          CRM_MEMBERSHIP_OPTIONS,
                          row.currentMembership.tier
                        )}
                      </span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {membershipLabel(
                          CRM_STATUS_OPTIONS,
                          row.currentMembership.status
                        )}
                      </span>
                    </td>
                    <td className="px-4 py-4">
                      {row.joinedDateBasis === "crm_date_joined"
                        ? date(row.joinedDate)
                        : "Unknown"}
                    </td>
                    <td className="px-4 py-4">
                      <Academy row={row} />
                    </td>
                    <td className="px-4 py-4">
                      <span className="block tabular-nums">
                        Current 30 days: {count(row.counts.current30)}
                      </span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        Prior 30 days: {count(row.counts.previous30)}
                      </span>
                      <span className="mt-1 block">
                        <Trend row={row} />
                      </span>
                      <p className="mt-2 text-xs">
                        Current 30-day known sales:{" "}
                        {money(row.grossSales.current30.knownSum)}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {count(row.grossSales.current30.coveredCount)} /{" "}
                        {count(row.grossSales.current30.eligibleCount)} amounts
                        covered · {count(row.grossSales.current30.missingCount)}{" "}
                        missing. Available amounts only; missing is not £0.
                      </p>
                      <details className="mt-2 text-xs text-muted-foreground">
                        <summary className="cursor-pointer">
                          More booking context
                        </summary>
                        <p className="mt-1">
                          Trailing 60 days: {count(row.counts.trailing60)} ·
                          trailing 90 days: {count(row.counts.trailing90)} ·
                          available history:{" "}
                          {count(row.counts.availableHistory)}
                        </p>
                        <p>
                          Repeat observations in available history:{" "}
                          {count(row.counts.repeatInAvailableHistory)}
                        </p>
                      </details>
                    </td>
                    <td className="px-4 py-4">{date(row.lastBookingDate)}</td>
                    <td className="space-y-1 px-4 py-4">
                      <Badge variant="outline" className="whitespace-normal">
                        {Object.prototype.hasOwnProperty.call(
                          SEGMENTS,
                          row.segment
                        )
                          ? SEGMENTS[row.segment]
                          : "Unknown reason"}
                      </Badge>
                      <p className="max-w-[240px] text-xs text-muted-foreground">
                        {row.reason}
                      </p>
                      {row.firstBookingDate && (
                        <span className="block text-xs text-muted-foreground">
                          First observed: {date(row.firstBookingDate)}
                        </span>
                      )}
                      {row.flags.includes(
                        "ownership_link_coverage_incomplete"
                      ) && (
                        <span className="block text-xs text-muted-foreground">
                          Company ownership-link coverage is incomplete
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {available.rows.length === 0 && (
              <p role="status" className="p-5 text-sm text-muted-foreground">
                {filtered
                  ? "No agents match these filters. Change or clear the filters to see other agents."
                  : "No agents are available in this reporting view yet."}
              </p>
            )}
          </div>
          <nav
            aria-label="Agent growth pagination"
            className="flex flex-wrap items-center justify-between gap-3 text-sm"
          >
            <p>
              Page {input.page + 1} of {pages} · 25 per page
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                disabled={dirty || input.page <= 0}
                onClick={() =>
                  onInputChange({ ...input, page: input.page - 1 })
                }
              >
                Previous agents
              </Button>
              <Button
                variant="outline"
                disabled={dirty || input.page + 1 >= pages || input.page >= 199}
                onClick={() =>
                  onInputChange({ ...input, page: input.page + 1 })
                }
              >
                Next agents
              </Button>
            </div>
          </nav>
        </>
      )}
    </section>
  );
}
export default HqAgentGrowth;
