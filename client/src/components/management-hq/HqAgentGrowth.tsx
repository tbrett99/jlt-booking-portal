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
  canonicalCrmMembership,
  currentCrmStatus,
  CRM_MEMBERSHIP_OPTIONS,
  CRM_STATUS_OPTIONS,
} from "@shared/crm-list-filters";
import type {
  HqAgentGrowth,
  HqAgentGrowthFilters,
  HqAgentGrowthSegment,
  HqAgentGrowthRow,
  HqAgentGrowthMoney,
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
const SEGMENTS: Partial<Record<HqAgentGrowthSegment, string>> = {
  booking_regularly: "Same positive count",
  growing: "More recent bookings",
  slowing: "Fewer recent bookings",
  first_booking: "First observed booking",
  repeat_booking: "Repeat observed bookings",
  no_observed_bookings: "No linked bookings",
};
const OBSERVATIONS: Partial<Record<HqAgentGrowthSegment, string>> = {
  booking_regularly:
    "Equal positive counts in the two 30-day windows; not a sustained-frequency assessment.",
  growing:
    "More linked active bookings in the current 30-day window than the prior window.",
  slowing:
    "Fewer linked active bookings in the current 30-day window than the prior window.",
  first_booking:
    "One booking in the available active reporting history; not necessarily a recent first booking.",
  repeat_booking:
    "More than one booking in available active reporting history, with none in either 30-day window.",
  no_observed_bookings:
    "No linked active bookings found in available reporting history.",
};
const fieldClass =
  "mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600";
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
function optionLabel(
  options: readonly { value: string; label: string }[],
  value: string
) {
  return options.find(option => option.value === value)?.label ?? value;
}
function tierKey(value: string) {
  return value === "unknown" || value === "unset"
    ? value
    : canonicalCrmMembership(value);
}
function statusKey(value: string) {
  return currentCrmStatus({ crmProfile: { agentStatus: value } });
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
    return (
      <span className="text-xs text-muted-foreground">Comparison unknown</span>
    );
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
          {" · "}
          {count(a.assignedCount)} assigned · {count(a.inProgressCount)} in
          progress · {count(a.waivedCount)} waived
        </span>
      )}
      {a.enrollmentCount > 0 && a.trackedLessonCount > 0 && (
        <span className="mt-1 block text-xs text-muted-foreground">
          {count(a.completedLessonCount)} / {count(a.trackedLessonCount)}{" "}
          tracked lessons completed
        </span>
      )}
      {a.lastActivityAt && (
        <span className="mt-1 block text-xs text-muted-foreground">
          Last Academy activity: {stamp(a.lastActivityAt)}
        </span>
      )}
    </>
  );
}
function Sales({ value, label }: { value: HqAgentGrowthMoney; label: string }) {
  return (
    <div className="mt-2 text-xs">
      <p>
        {label} known sales: {money(value.knownSum)}
      </p>
      <p className="mt-1 text-muted-foreground">
        {count(value.coveredCount)} / {count(value.eligibleCount)} amounts
        covered · {count(value.missingCount)} missing
      </p>
    </div>
  );
}
function CheckboxChoices({
  label,
  options,
  selected,
  normalize,
  onChange,
}: {
  label: string;
  options: readonly { value: string; label: string }[];
  selected: readonly string[];
  normalize: (value: string) => string;
  onChange: (values: string[]) => void;
}) {
  const id = useId();
  const [search, setSearch] = useState("");
  const visible = options.filter(option =>
    option.label.toLowerCase().includes(search.trim().toLowerCase())
  );
  return (
    <fieldset className="min-w-0 rounded-lg border p-3">
      <legend className="px-1 text-xs font-medium">{label}</legend>
      <label htmlFor={`${id}-search`} className="text-xs text-muted-foreground">
        Search {label.toLowerCase()}
      </label>
      <input
        id={`${id}-search`}
        aria-label={`Search ${label.toLowerCase()}`}
        type="search"
        maxLength={100}
        autoComplete="off"
        className={fieldClass}
        value={search}
        onChange={event => setSearch(event.target.value)}
      />
      <div className="mt-2 max-h-44 space-y-1 overflow-y-auto">
        {visible.map(option => {
          const checked = selected.some(
            value => normalize(value) === option.value
          );
          return (
            <label
              key={option.value}
              htmlFor={`${id}-${option.value}`}
              className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm"
            >
              <input
                id={`${id}-${option.value}`}
                type="checkbox"
                value={option.value}
                checked={checked}
                disabled={!checked && selected.length >= 20}
                onChange={() =>
                  onChange(
                    checked
                      ? selected.filter(
                          value => normalize(value) !== option.value
                        )
                      : [...selected, option.value]
                  )
                }
              />
              {option.label}
            </label>
          );
        })}
        {!visible.length && (
          <p className="text-xs text-muted-foreground">No matching choices.</p>
        )}
      </div>
    </fieldset>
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
  const chips = [
    ...(draft.search
      ? [
          {
            key: "search",
            label: `Search: ${draft.search}`,
            remove: () => change({ search: undefined }),
          },
        ]
      : []),
    ...(draft.segment
      ? [
          {
            key: "segment",
            label: `Observation: ${Object.prototype.hasOwnProperty.call(SEGMENTS, draft.segment) ? SEGMENTS[draft.segment] : "Company ownership review (not a person filter)"}`,
            remove: () => change({ segment: undefined }),
          },
        ]
      : []),
    ...(draft.membershipTiers ?? []).map(value => ({
      key: `tier-${value}`,
      label: `Membership: ${optionLabel(CRM_MEMBERSHIP_OPTIONS, tierKey(value))}`,
      remove: () =>
        change({
          membershipTiers: draft.membershipTiers?.filter(
            item => item !== value
          ),
        }),
    })),
    ...(draft.membershipStatuses ?? []).map(value => ({
      key: `status-${value}`,
      label: `Status: ${optionLabel(CRM_STATUS_OPTIONS, statusKey(value))}`,
      remove: () =>
        change({
          membershipStatuses: draft.membershipStatuses?.filter(
            item => item !== value
          ),
        }),
    })),
    ...(draft.joinedFrom
      ? [
          {
            key: "from",
            label: `Joined from: ${date(draft.joinedFrom)}`,
            remove: () => change({ joinedFrom: undefined }),
          },
        ]
      : []),
    ...(draft.joinedTo
      ? [
          {
            key: "to",
            label: `Joined to: ${date(draft.joinedTo)}`,
            remove: () => change({ joinedTo: undefined }),
          },
        ]
      : []),
  ];
  return (
    <section aria-label="Agent growth" className="space-y-4">
      <header className="portal-page-header flex flex-wrap items-start justify-between gap-3 max-sm:flex-col max-sm:items-start">
        <div>
          <p className="text-sm font-medium text-emerald-600">Management HQ</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">
            Agent growth
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Review linked booking observations alongside current membership and
            CRM context.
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
        className="rounded-xl border border-border bg-card px-4 py-3 text-sm"
        aria-label="Booking attribution limitations"
      >
        <p>
          <strong>Provisional current-owner attribution.</strong> Not verified
          original sellers. No linked bookings does not mean no sales.
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          First observed means first in available reporting history, not first
          ever. CRM is relationship context, not reconciliation of HQ booking
          totals.
        </p>
      </div>
      <form
        className="portal-panel min-w-0 space-y-3 rounded-xl border border-border bg-card p-4"
        aria-label="Agent growth filters"
        onSubmit={event => {
          event.preventDefault();
          apply();
        }}
      >
        <div className="min-w-0 grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_2fr_auto]">
          <div>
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
              Observation segment
            </label>
            <select
              id={`${id}-segment`}
              aria-label="Observation segment"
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
              <option value="all">All observations</option>
              {Object.entries(SEGMENTS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap gap-1">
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
        </div>
        <details>
          <summary className="w-fit cursor-pointer rounded text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25736F]">
            More filters
          </summary>
          <div className="min-w-0 mt-3 grid gap-3 sm:grid-cols-2">
            <CheckboxChoices
              label="Membership type"
              options={CRM_MEMBERSHIP_OPTIONS}
              selected={draft.membershipTiers ?? []}
              normalize={tierKey}
              onChange={membershipTiers => change({ membershipTiers })}
            />
            <CheckboxChoices
              label="Membership status"
              options={CRM_STATUS_OPTIONS}
              selected={draft.membershipStatuses ?? []}
              normalize={statusKey}
              onChange={membershipStatuses => change({ membershipStatuses })}
            />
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
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            No selection means all. Choices match within each group; groups
            combine together. Joining dates use explicit CRM joining dates only,
            not inferred from account creation or booking activity.
          </p>
        </details>
        {chips.length > 0 && (
          <div
            aria-label="Selected filters"
            className="flex flex-wrap items-center gap-2"
          >
            <p className="w-full text-xs text-muted-foreground">
              {dirty
                ? "Pending selections — Apply filters to update results."
                : "Applied filters"}
            </p>
            {chips.map(chip => (
              <Button
                key={chip.key}
                type="button"
                variant="outline"
                size="sm"
                aria-label={`Remove ${chip.label}`}
                onClick={chip.remove}
                className="h-auto whitespace-normal py-1 text-xs"
              >
                {chip.label}
                <span aria-hidden="true" className="ml-2">
                  ×
                </span>
              </Button>
            ))}
          </div>
        )}
        {invalidDates && (
          <p role="alert" className="text-sm text-destructive">
            Joined from must be on or before Joined to.
          </p>
        )}
        {dirty && (
          <p role="status" className="text-xs text-muted-foreground">
            Filters have not been applied. Results below use the last applied
            filters.
          </p>
        )}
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
            className="space-y-2 rounded-xl border border-border bg-card px-4 py-3 text-sm"
            aria-label="Agent growth source and coverage"
          >
            <p className="font-medium">
              Source data as of:{" "}
              {stamp(available.source.sourceObservationWindow?.to)}
            </p>
            <p className="text-xs text-muted-foreground">
              Current 30 days: {date(available.windows.current30From)} to{" "}
              {date(available.windows.endDate)} · Prior 30 days:{" "}
              {date(available.windows.previous30From)} to{" "}
              {date(available.windows.previous30To)}. London reporting dates,
              inclusive.
            </p>
            {available.source.stale !== false && (
              <p role="status" className="text-amber-800 dark:text-amber-300">
                {available.source.stale === true
                  ? "Source data is out of date. These observations are not a current sales assessment."
                  : "Source freshness is unknown."}
              </p>
            )}
            <p className="text-xs text-amber-800 dark:text-amber-300">
              Company ownership-link coverage is incomplete;{" "}
              {count(available.mapping.unresolvedBookingCount)} bookings have
              unresolved ownership. This is separate from the filtered agent
              list, not evidence of an agent's activity.
            </p>
            <p className="text-xs text-muted-foreground">
              Known sales use available amounts only; missing is not £0.
            </p>
            <details>
              <summary className="cursor-pointer text-xs font-medium">
                Source and company coverage details
              </summary>
              <div className="mt-2 space-y-2 text-xs text-muted-foreground">
                <p>
                  Source observation:{" "}
                  {stamp(available.source.sourceObservationWindow?.from)} to{" "}
                  {stamp(available.source.sourceObservationWindow?.to)}.
                </p>
                <p>
                  Orbit publication: {stamp(available.source.publishedAt)} ·
                  current membership and Academy context:{" "}
                  {stamp(available.currentContextAsOf)}. Saved publication
                  metadata, not a live source check.
                </p>
                {available.source.stale === false && (
                  <p>Source data is within its expected update window.</p>
                )}
                <p>
                  Publication generation: {count(available.source.generationId)}{" "}
                  · state version: {count(available.source.stateVersion)} ·
                  source age: {count(available.source.sourceAgeSeconds)} seconds
                  · expected update window:{" "}
                  {count(available.source.freshnessTargetSeconds)} seconds.
                </p>
                <dl className="min-w-0 grid gap-2 sm:grid-cols-3">
                  <div>
                    <dt>Resolved current owners</dt>
                    <dd>{count(available.mapping.resolvedOwnerCount)}</dd>
                  </div>
                  <div>
                    <dt>Distinct unresolved owners</dt>
                    <dd>Unknown</dd>
                  </div>
                  <div>
                    <dt>Bookings with unresolved ownership</dt>
                    <dd>{count(available.mapping.unresolvedBookingCount)}</dd>
                  </div>
                  <div>
                    <dt>Eligible bookings</dt>
                    <dd>{count(available.mapping.eligibleBookingCount)}</dd>
                  </div>
                  <div>
                    <dt>Linked bookings</dt>
                    <dd>{count(available.mapping.linkedBookingCount)}</dd>
                  </div>
                  <div>
                    <dt>Owner lookups</dt>
                    <dd>{count(available.mapping.ownerLookupCount)}</dd>
                  </div>
                </dl>
                <p>
                  Unresolved ownership cannot be assigned to an agent or counted
                  as zero activity. Counts use dated active bookings, including
                  registered pending; cancelled, unregistered pending, deleted
                  and undated bookings are excluded. Gross sales are known GBP
                  amounts, not earned income or commission.
                </p>
                <p>
                  Current CRM membership and Academy evidence are current
                  context, not historical membership at booking. Academy counts
                  are recorded enrolments and tracked lessons, not curriculum
                  completion percentages. Each source page has its own
                  observation time; this is not a run-wide snapshot.
                </p>
              </div>
            </details>
          </div>
          <div className="portal-table-scroll overflow-x-auto rounded-xl border border-border bg-card">
            <div className="portal-table-scroll min-w-0"><table className="w-full min-w-[800px] text-left text-sm">
              <caption className="p-4 text-left font-medium">
                Agent observation review · {count(available.filteredTotal)}{" "}
                {filtered ? "matching agents" : "agents"} · 25 per page
              </caption>
              <thead className="border-y bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  {[
                    "Agent / current membership",
                    "Linked active bookings · provisional",
                    "Latest observed active date",
                    "Observation / CRM context",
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
                {available.rows.map(row => {
                  const membership = row.currentMembership;
                  const status = currentCrmStatus({
                    portalStatus: membership.portalStatus,
                    crmProfile: { agentStatus: membership.status },
                  });
                  const basis = membership.status?.trim()
                    ? "Recorded CRM status"
                    : membership.portalStatus?.trim()
                      ? "Portal status fallback"
                      : "Legacy active fallback";
                  return (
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
                        <span className="mt-2 block text-xs font-normal">
                          {optionLabel(
                            CRM_MEMBERSHIP_OPTIONS,
                            canonicalCrmMembership(membership.tier)
                          )}{" "}
                          · {optionLabel(CRM_STATUS_OPTIONS, status)}
                        </span>
                      </th>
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
                        <Sales
                          value={row.grossSales.current30}
                          label="Current 30-day"
                        />
                      </td>
                      <td className="px-4 py-4">{date(row.lastBookingDate)}</td>
                      <td className="space-y-2 px-4 py-4">
                        <Badge variant="outline" className="whitespace-normal">
                          {Object.prototype.hasOwnProperty.call(
                            SEGMENTS,
                            row.segment
                          )
                            ? SEGMENTS[row.segment]
                            : "Unknown observation"}
                        </Badge>
                        {row.firstBookingDate && (
                          <span className="block text-xs text-muted-foreground">
                            First observed: {date(row.firstBookingDate)}
                          </span>
                        )}
                        {Number.isSafeInteger(row.userId) && row.userId > 0 ? (
                          <Link
                            href={`/crm/agents?agent=${row.userId}&tab=relationship`}
                            aria-label={`CRM context for ${row.name?.trim() || row.uniqueAgentId || "agent"}`}
                            className="inline-flex items-center gap-1 rounded text-xs text-emerald-700 underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25736F] dark:text-emerald-400"
                          >
                            CRM context
                            <ExternalLink
                              aria-hidden="true"
                              className="size-3"
                            />
                          </Link>
                        ) : (
                          <span className="block text-xs text-muted-foreground">
                            CRM link unavailable
                          </span>
                        )}
                        <details className="max-w-sm text-xs text-muted-foreground">
                          <summary className="cursor-pointer font-medium">
                            Joining, Academy and history
                          </summary>
                          <div className="mt-2 space-y-2">
                            <p>
                              {Object.prototype.hasOwnProperty.call(
                                OBSERVATIONS,
                                row.segment
                              )
                                ? OBSERVATIONS[row.segment]
                                : "Observation unavailable."}
                            </p>
                            <dl className="space-y-2">
                              <div>
                                <dt className="font-medium">
                                  Explicit CRM joining date
                                </dt>
                                <dd>
                                  {row.joinedDateBasis === "crm_date_joined"
                                    ? date(row.joinedDate)
                                    : "Unknown"}
                                </dd>
                              </div>
                              <div>
                                <dt className="font-medium">Academy</dt>
                                <dd>
                                  <Academy row={row} />
                                </dd>
                              </div>
                              <div>
                                <dt className="font-medium">
                                  Current relationship context
                                </dt>
                                <dd>
                                  {basis}. Recorded CRM status:{" "}
                                  {membership.status?.trim() || "Not set"};
                                  portal status:{" "}
                                  {membership.portalStatus?.trim() || "Not set"}
                                  . Recorded membership:{" "}
                                  {membership.tier?.trim() || "Not set"}. Portal
                                  account active:{" "}
                                  {typeof membership.isActive === "boolean"
                                    ? membership.isActive
                                      ? "Yes"
                                      : "No"
                                    : "Unknown"}
                                  . Training stage:{" "}
                                  {membership.trainingStage?.trim() ||
                                    "Unknown"}
                                  .
                                </dd>
                              </div>
                            </dl>
                            <p>
                              Trailing 60 days: {count(row.counts.trailing60)} ·
                              trailing 90 days: {count(row.counts.trailing90)} ·
                              available history:{" "}
                              {count(row.counts.availableHistory)}
                            </p>
                            <p>
                              Repeat observations in available history:{" "}
                              {count(row.counts.repeatInAvailableHistory)} ·
                              current 30 days:{" "}
                              {count(row.counts.repeatCurrent30)}. Repeat means
                              bookings after the first observed booking, not
                              proof of repeat customers.
                            </p>
                            <p>
                              60-day window:{" "}
                              {date(available.windows.trailing60From)} to{" "}
                              {date(available.windows.endDate)} · 90-day window:{" "}
                              {date(available.windows.trailing90From)} to{" "}
                              {date(available.windows.endDate)}.
                            </p>
                            <Sales
                              value={row.grossSales.previous30}
                              label="Prior 30-day"
                            />
                            <Sales
                              value={row.grossSales.trailing60}
                              label="Trailing 60-day"
                            />
                            <Sales
                              value={row.grossSales.trailing90}
                              label="Trailing 90-day"
                            />
                          </div>
                        </details>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>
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
            className="flex flex-wrap items-center justify-between gap-3 text-sm max-sm:flex-col max-sm:items-start"
          >
            <p>
              Page {input.page + 1} of {pages} · 25 per page
            </p>
            <div className="portal-action-row flex gap-2 flex-col items-stretch sm:flex-row sm:items-center">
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
