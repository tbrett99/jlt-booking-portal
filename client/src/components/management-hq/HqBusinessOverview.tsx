import type { ReactNode } from "react";
import type { HqBusinessOverview as OverviewData } from "@shared/management-hq-business-overview";
import type {
  HqMoneyCoverage,
  HqReportTotals,
} from "@shared/management-hq-report";
import { HQ_PORTAL_SECTIONS } from "@shared/management-hq-portal-overview";
import type {
  HqPortalOverviewResult,
  HqPortalSection,
  HqPortalSectionData,
} from "@shared/management-hq-portal-overview";
import {
  formatHqTargetRational,
  hqTargetRate,
  hqTargetVariance,
  type HqTargetPlan,
  type HqTargetMetric,
  type HqTargetRational,
} from "@shared/management-hq-targets";
import { staffWorkLondonDate } from "@shared/staff-workload-periods";
import { Button } from "@/components/ui/button";
import { Link } from "wouter";
import { HqNeedsAttention } from "./HqNeedsAttention";
import { HqOperationalTrends } from "./HqOperationalTrends";

export type HqPortalSectionState<S extends HqPortalSection = HqPortalSection> =
  {
    data?: HqPortalOverviewResult<S> | null;
    isLoading?: boolean;
    error?: unknown;
  };
export type HqPortalStates = {
  [S in HqPortalSection]?: HqPortalSectionState<S>;
};
export interface HqBusinessOverviewProps {
  data: OverviewData | null | undefined;
  year: number;
  month?: number;
  isLoading?: boolean;
  isRefreshing?: boolean;
  error?: unknown;
  plan?: HqTargetPlan | null;
  targetsLoading?: boolean;
  targetsError?: unknown;
  portal?: HqPortalStates;
  onRefresh?: () => void;
  onOpenReports?: () => void;
  onEditTargets?: () => void;
  prior?: OverviewData | null;
  priorLoading?: boolean;
  priorError?: unknown;
  compare?: boolean;
  onCompare?: () => void;
  /** Optional explicit clock for deterministic London-calendar period labels. */
  now?: Date | string;
  /** Parent-owned, independently verified comparisons and separate history entry. */
  commercialInsights?: ReactNode;
}
export const HQ_PORTAL_UNAVAILABLE: Record<HqPortalSection, string> = {
  workload:
    "We could not load the workload summary. Refresh overview to retry.",
  membership:
    "We could not load the membership summary. Refresh overview to retry.",
  income: "We could not load the income summary. Refresh overview to retry.",
  recruitment:
    "We could not load the recruitment summary. Refresh overview to retry.",
  academy: "We could not load the academy summary. Refresh overview to retry.",
  calls: "We could not load the calls summary. Refresh overview to retry.",
};
export const HQ_WORKLOAD_NOT_STARTED =
  "Workload activity for this period has not started yet.";
function portalUnavailable(
  section: HqPortalSection,
  state?: HqPortalSectionState
) {
  return section === "workload" &&
    !state?.error &&
    state?.data?.section === "workload" &&
    state.data.status === "unavailable" &&
    state.data.reason === "PERIOD_NOT_STARTED"
    ? HQ_WORKLOAD_NOT_STARTED
    : HQ_PORTAL_UNAVAILABLE[section];
}
const stamp = (value: string | null | undefined) =>
  value && Number.isFinite(Date.parse(value))
    ? `${new Date(value).toLocaleString("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Europe/London",
      })} (London)`
    : "unavailable";
export function hqOverviewSourceAge(
  seconds: number | null | undefined
): string {
  if (seconds == null || !Number.isSafeInteger(seconds) || seconds < 0)
    return "Age unavailable";
  const hours = Math.floor(seconds / 3600);
  if (hours === 0) return "Less than 1 hour ago";
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}
export function hqOverviewWorkloadDates(
  start: string,
  endExclusive: string
): string {
  const parse = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
      ? date
      : null;
  };
  const from = parse(start),
    end = parse(endExclusive);
  if (!from || !end || end <= from) return "Activity dates unavailable";
  const to = new Date(end);
  to.setUTCDate(to.getUTCDate() - 1);
  const pretty = (date: Date) =>
    date.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  return `Activity: ${pretty(from)} to ${pretty(to)} (London dates)`;
}
const count = (value: number | null | undefined) =>
  value == null ? "Unavailable" : value.toLocaleString("en-GB");
export const hqOverviewMoney = (value: string | null | undefined) => {
  if (value == null || !/^-?\d+(?:\.\d+)?$/.test(value)) return "Unavailable";
  const [whole, fraction] = value.split(".");
  return `£${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${fraction === undefined ? "" : `.${fraction}`}`;
};
const minorMoney = (value: number | null | undefined) => {
  if (value == null || !Number.isSafeInteger(value)) return "Unavailable";
  const p = BigInt(value),
    abs = p < BigInt(0) ? -p : p;
  return hqOverviewMoney(
    `${p < BigInt(0) ? "-" : ""}${abs / BigInt(100)}.${String(abs % BigInt(100)).padStart(2, "0")}`
  );
};
const covered = (value?: HqMoneyCoverage) => hqOverviewMoney(value?.knownSum);
const complete = (value?: HqMoneyCoverage) =>
  !!value &&
  value.knownSum !== null &&
  value.missingCount === 0 &&
  value.coveredCount === value.eligibleCount &&
  value.estimatedCount === 0;
const coverageNote = (value?: HqMoneyCoverage) =>
  value
    ? value.eligibleCount === 0
      ? "No eligible bookings in this period."
      : `Financial data available for ${count(value.coveredCount)} of ${count(value.eligibleCount)} eligible bookings · ${count(value.missingCount)} missing · ${count(value.estimatedCount)} estimated.${complete(value) ? "" : " Incomplete coverage; exact target comparison unavailable."}`
    : "Financial coverage unavailable";
const financialLabel = (label: string, value?: HqMoneyCoverage) =>
  value?.knownSum != null && !complete(value)
    ? `${label} · partial total`
    : label;
const incompleteFinancials = (value?: HqMoneyCoverage) =>
  !!value && value.eligibleCount > 0 && !complete(value);
function Metric({
  label,
  value,
  note,
  children,
  compact,
  detailsNote,
}: {
  label: string;
  value: ReactNode;
  note?: string;
  detailsNote?: string;
  compact?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      className={
        compact
          ? "min-w-0"
          : "min-w-0 rounded-lg border border-border bg-background/60 p-4"
      }
    >
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-2 text-xl font-semibold tabular-nums">{value}</dd>
      {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
      {detailsNote && (
        <details className="mt-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
            Definition and coverage
          </summary>
          <p className="mt-1">{detailsNote}</p>
        </details>
      )}
      {children}
    </div>
  );
}
function Section({
  title,
  children,
  action,
  disclosure = false,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
  disclosure?: boolean;
}) {
  if (disclosure)
    return (
      <details
        className="min-w-0 rounded-xl border border-border bg-card p-5"
        data-overview-detail={title}
      >
        <summary className="cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
          <h2 className="inline text-lg font-semibold">{title}</h2>
        </summary>
        <div className="mt-4">
          {action && <div className="mb-4">{action}</div>}
          {children}
        </div>
      </details>
    );
  return (
    <section className="min-w-0 rounded-xl border border-border bg-card p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
function PortalSection<S extends HqPortalSection>({
  section,
  state,
  children,
}: {
  section: S;
  state?: HqPortalSectionState<S>;
  children: (data: HqPortalSectionData[S]) => ReactNode;
}) {
  if (state?.isLoading)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading {section} summary…
      </p>
    );
  if (
    state?.error ||
    state?.data?.status !== "available" ||
    state.data.section !== section
  )
    return (
      <p className="text-sm text-muted-foreground">
        {portalUnavailable(section, state)}
      </p>
    );
  return <>{children(state.data.data)}</>;
}
function Target({
  metric,
  plan,
  month,
  actual,
}: {
  metric: HqTargetMetric;
  plan?: HqTargetPlan | null;
  month?: number;
  actual?: string | number | HqTargetRational | null;
}) {
  const target = (month ? plan?.months[month - 1] : plan?.annual)?.[metric];
  let delta: string | null = null;
  try {
    const variance = hqTargetVariance(metric, actual, target);
    if (variance.percentagePoints)
      delta = `${formatHqTargetRational(variance.percentagePoints)} percentage points vs target`;
    else if (variance.delta !== null)
      delta = `${variance.delta} vs target${variance.percent ? ` (${formatHqTargetRational(variance.percent)}%)` : " · percentage unavailable for zero target"}`;
  } catch {
    /* A malformed or partial actual is unavailable, never zero. */
  }
  const isMoney = ["grossSales", "grossProfit", "averageBookingValue"].includes(
    metric
  );
  return (
    <p className="mt-2 border-t pt-2 text-xs text-muted-foreground">
      {month ? "Monthly" : "Annual"} target:{" "}
      {!plan
        ? "Unavailable"
        : target == null
          ? "Target not set"
          : isMoney
            ? hqOverviewMoney(String(target))
            : metric === "grossMarginPct"
              ? `${target}%`
              : count(Number(target))}
      {delta && <span className="mt-1 block">{delta}</span>}
      {target != null && actual == null && (
        <span className="mt-1 block">Exact target comparison unavailable.</span>
      )}
    </p>
  );
}
function units(value: string): string {
  return BigInt(value.replace(".", "")).toString();
}
function margin(totals?: HqReportTotals): HqTargetRational | null {
  const weighted = totals?.weightedMargin;
  if (
    !weighted ||
    weighted.fraction === null ||
    weighted.coveredGross === null ||
    weighted.coveredProfit === null
  )
    return null;
  try {
    return hqTargetRate(
      units(weighted.coveredProfit),
      units(weighted.coveredGross)
    );
  } catch {
    return null;
  }
}
function completeMargin(totals?: HqReportTotals) {
  return (
    !!totals &&
    complete(totals.grossProfit) &&
    totals.weightedMargin.coveredCount === totals.grossProfit.eligibleCount
  );
}
function average(
  sales: HqMoneyCoverage | undefined,
  bookings: number | undefined
): string | null {
  if (
    !complete(sales) ||
    !sales?.knownSum ||
    !bookings ||
    sales.eligibleCount !== bookings ||
    !Number.isSafeInteger(bookings)
  )
    return null;
  try {
    const n = BigInt(units(sales.knownSum)),
      d = BigInt(bookings);
    const p = (n * BigInt(2) + d) / (d * BigInt(2));
    return `${p / BigInt(100)}.${String(p % BigInt(100)).padStart(2, "0")}`;
  } catch {
    return null;
  }
}

export function HqBusinessOverview({
  data,
  year,
  month,
  isLoading,
  isRefreshing,
  error,
  plan,
  targetsLoading,
  targetsError,
  portal = {},
  onRefresh,
  onOpenReports,
  onEditTargets,
  prior,
  priorLoading,
  priorError,
  compare,
  onCompare,
  now = new Date(),
  commercialInsights,
}: HqBusinessOverviewProps) {
  const report =
    !isLoading &&
    !error &&
    data?.status === "available" &&
    data.report?.status === "available" &&
    data.report.filters.year === year &&
    data.report.filters.month === (month ?? null)
      ? data.report
      : null;
  const totals = report?.totals;
  const selectedPlan =
    plan?.year === year && !targetsError && !targetsLoading ? plan : null;
  const rate = margin(totals);
  const abv = average(totals?.grossSales, totals?.bookingCount);
  const abvNote = !totals
    ? "The booking summary is unavailable. Refresh overview to retry."
    : totals.bookingCount === 0
      ? "No qualifying bookings in this period."
      : abv !== null
        ? "Total sales divided by qualifying bookings; rounded for display."
        : totals.grossSales.eligibleCount !== totals.bookingCount
          ? "Sales coverage and the active booking population differ. An average for a smaller sales population cannot be presented as the average of all active bookings."
          : totals.grossSales.estimatedCount > 0
            ? `${count(totals.grossSales.estimatedCount)} estimated sales value${totals.grossSales.estimatedCount === 1 ? "" : "s"}; ${count(totals.grossSales.missingCount)} missing. Verified full-period average withheld. Missing amounts are not treated as zero.`
            : `Unavailable because sales data is incomplete for the qualifying bookings. Sales values available for ${count(totals.grossSales.coveredCount)} of ${count(totals.bookingCount)} qualifying bookings; ${count(totals.grossSales.missingCount)} missing. A partial sales total divided by every booking would understate the average. Missing amounts are not treated as zero.`;
  const orbitObservedAt = report?.sourceObservationWindow?.to;
  const hasOrbitObservation =
    !!orbitObservedAt && Number.isFinite(Date.parse(orbitObservedAt));
  const lastOrbitUpdate = hasOrbitObservation
    ? orbitObservedAt
    : report?.publishedAt;
  const calls =
    !portal.calls?.isLoading &&
    !portal.calls?.error &&
    portal.calls?.data?.status === "available"
      ? portal.calls.data.data.counts
      : null;
  const priorReport =
    !priorLoading &&
    !priorError &&
    prior?.status === "available" &&
    prior.report?.filters.year === year - 1 &&
    prior.report.filters.month === (month ?? null)
      ? prior.report
      : null;
  const link = (href: string, label: string) => (
    <Link
      href={href}
      className="text-sm font-medium text-emerald-700 underline underline-offset-4 dark:text-emerald-400"
    >
      {label}
    </Link>
  );
  const targets = (
    metric: HqTargetMetric,
    actual?: string | number | HqTargetRational | null
  ) => (
    <Target metric={metric} actual={actual} plan={selectedPlan} month={month} />
  );
  const period = month
    ? new Date(Date.UTC(year, month - 1, 1)).toLocaleString("en-GB", {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      })
    : `${year} annual view`;
  const unavailableSupporting = HQ_PORTAL_SECTIONS.filter(section => {
    const state = portal[section];
    return (
      state?.isLoading ||
      state?.error ||
      state?.data?.status !== "available" ||
      state.data.section !== section ||
      (state.data.section === "income" && !state.data.data.available)
    );
  });
  const clock = new Date(now);
  const londonDate = Number.isFinite(clock.getTime())
    ? staffWorkLondonDate(clock)
    : null;
  const periodStart = `${year}-${String(month ?? 1).padStart(2, "0")}-01`;
  const periodEnd =
    month === 12 || !month
      ? `${year + 1}-01-01`
      : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  const periodStatus = !londonDate
    ? "unknown"
    : periodStart > londonDate
      ? "future"
      : periodEnd <= londonDate
        ? "completed"
        : "open";
  const targetProgress =
    periodStatus === "future"
      ? "Selected calendar period has not started · pace not assessed."
      : periodStatus === "completed"
        ? `Completed calendar ${month ? "month" : "year"} · actuals against full-period targets.`
        : `Progress toward full-${month ? "month" : "year"} goal — pace not assessed.`;
  return (
    <div className="space-y-6" aria-label="HQ business overview">
      <header className="flex flex-col justify-between gap-4 sm:flex-row">
        <div>
          <p className="text-sm font-medium text-emerald-600">Management HQ</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">
            Business overview
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {period} · company summary · GBP
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <Button
            variant="outline"
            onClick={onRefresh}
            disabled={isLoading || isRefreshing}
          >
            {isRefreshing ? "Refreshing…" : "Refresh overview"}
          </Button>
          <Button onClick={onEditTargets} disabled={!selectedPlan}>
            Edit targets
          </Button>
          <Button variant="outline" onClick={onOpenReports}>
            Open detailed reports
          </Button>
        </div>
      </header>
      {isLoading && (
        <p role="status">
          Loading commercial summary… Other sections load independently.
        </p>
      )}
      {!!error && (
        <p role="alert" className="rounded border border-destructive/40 p-4">
          We could not load the commercial summary. Refresh overview to retry.
        </p>
      )}
      <Section
        title="Commercial performance"
        action={
          <span className="text-xs text-muted-foreground">
            Full selected calendar period · reporting dates
          </span>
        }
      >
        {!report ? (
          <p className="text-sm text-muted-foreground">
            Commercial data unavailable. Refresh overview to retry.
          </p>
        ) : (
          <>
            <div
              className="mb-4 space-y-2 rounded border p-3 text-sm"
              aria-label="Commercial source freshness"
            >
              <p className="font-medium">
                {hasOrbitObservation
                  ? "Source observed as of"
                  : "Source observation cutoff unavailable · publication"}
                : {stamp(lastOrbitUpdate)}
                <span className="font-normal text-muted-foreground">
                  {" "}
                  · {hqOverviewSourceAge(report.sourceAgeSeconds)}
                </span>
              </p>
              {data?.updateState === "updating" && (
                <p role="status" className="text-muted-foreground">
                  An update is being prepared. These figures are from the last
                  complete, verified publication.
                </p>
              )}
              {data?.updateState === "attention" && (
                <p
                  role="status"
                  className="font-medium text-amber-700 dark:text-amber-300"
                >
                  The latest update needs attention. These figures are from the
                  last complete, verified publication, not a successful new
                  update.
                </p>
              )}
              <p
                className={
                  report.stale || data?.updateState === "attention"
                    ? "font-medium text-amber-700 dark:text-amber-300"
                    : "text-muted-foreground"
                }
              >
                {report.stale === true
                  ? "Orbit data is out of date. Figures reflect the last source update, not when this overview was prepared."
                  : data?.updateState === "attention"
                    ? "The latest update needs attention; current source freshness has not been verified."
                    : report.stale === false
                      ? "Orbit data is within its expected update window."
                      : "We cannot confirm how current the Orbit data is."}
              </p>
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
                  Source details and booking scope
                </summary>
                <p className="mt-2">
                  Last Orbit update: {stamp(lastOrbitUpdate)} ·{" "}
                  {hqOverviewSourceAge(report.sourceAgeSeconds)} ·{" "}
                  {hasOrbitObservation
                    ? "Latest source observation"
                    : "Source publication"}
                </p>
                <p className="text-xs text-muted-foreground">
                  Orbit publication: {stamp(report.publishedAt)} · source
                  observations: {stamp(report.sourceObservationWindow?.from)} to{" "}
                  {stamp(report.sourceObservationWindow?.to)}. Portal sections
                  update separately.
                </p>
                <p>
                  Selected-period pending: {count(report.cohorts.pendingCount)}{" "}
                  · cancelled: {count(report.cohorts.cancelledCount)} ·
                  exceptions: {count(report.cohorts.exceptionCount)}. Eligible
                  registered pending bookings are also included in the active
                  booking count; do not add them again.
                </p>
              </details>
            </div>
            {(incompleteFinancials(totals?.grossSales) ||
              incompleteFinancials(totals?.grossProfit)) && (
              <div
                className="mb-4 rounded border border-amber-400/50 bg-amber-50 p-3 text-sm dark:bg-amber-950/20"
                aria-label="Partial financial totals"
              >
                <p className="font-semibold">
                  Partial financial totals — not full sales or profit
                </p>
                <p>
                  Incomplete coverage — cannot assess target progress reliably.
                  Missing amounts are not zero.
                </p>
                <details className="mt-1 text-xs">
                  <summary className="cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
                    Financial coverage details
                  </summary>
                  <p className="mt-2">
                    Some bookings have missing or estimated financial data in
                    the Orbit feed. Sales amounts or complete cost and profit
                    data may be unavailable. Totals include only available
                    amounts; missing amounts are not treated as £0. Sales cover
                    eligible active bookings; profit covers eligible confirmed
                    bookings only.
                  </p>
                </details>
              </div>
            )}
            <p
              className="mb-3 text-sm font-medium"
              aria-label="Target progress basis"
            >
              {targetProgress}
            </p>
            <p className="mb-3 text-xs text-muted-foreground">
              Recorded results for the full selected calendar period at the
              source cutoff above — not an elapsed-to-date report or forecast.
            </p>
            <dl
              className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
              aria-label="Commercial headline"
            >
              <Metric
                label={financialLabel("Gross sales", totals?.grossSales)}
                value={covered(totals?.grossSales)}
                note="Travel booking value · eligible active registered bookings"
                detailsNote={coverageNote(totals?.grossSales)}
              >
                {targets(
                  "grossSales",
                  complete(totals?.grossSales)
                    ? totals?.grossSales.knownSum
                    : null
                )}
              </Metric>
              <Metric
                label="Bookings"
                value={count(totals?.bookingCount)}
                note="Active registered bookings, including eligible pending; cancelled excluded"
              >
                {targets("bookingCount", totals?.bookingCount)}
              </Metric>
              <Metric
                label={financialLabel(
                  "Booking gross profit",
                  totals?.grossProfit
                )}
                value={covered(totals?.grossProfit)}
                note="Confirmed bookings only · not JLT income or business profit"
                detailsNote={`${coverageNote(totals?.grossProfit)} Booking gross profit is not JLT retained income or business profit.`}
              >
                {targets(
                  "grossProfit",
                  complete(totals?.grossProfit)
                    ? totals?.grossProfit.knownSum
                    : null
                )}
                <dl className="mt-3 border-t pt-3">
                  <Metric
                    compact
                    label="Gross margin"
                    value={
                      rate ? `${formatHqTargetRational(rate)}%` : "Unavailable"
                    }
                    note={
                      completeMargin(totals)
                        ? "Matching confirmed-booking margin"
                        : "Matching confirmed-booking margin · incomplete coverage"
                    }
                    detailsNote={`Weighted by booking value: profit divided by sales for confirmed bookings with both figures available · ${count(totals?.weightedMargin.coveredCount)} bookings covered, not all active sales.${completeMargin(totals) ? "" : " Incomplete margin coverage; exact target comparison unavailable."}`}
                  >
                    {targets(
                      "grossMarginPct",
                      completeMargin(totals) ? rate : null
                    )}
                  </Metric>
                </dl>
              </Metric>
              <Metric
                label="Agents assigned to active bookings"
                value={count(data?.provisionalActiveBookingOwnerCount)}
                note="Provisional current owners · not verified sellers"
                detailsNote="Provisional count of current booking owners, not verified original sellers. Each agent is counted once."
              >
                {targets(
                  "bookingAgents",
                  data?.provisionalActiveBookingOwnerCount
                )}
              </Metric>
            </dl>
            <dl
              className="mt-4 border-t pt-3"
              aria-label="Commercial supporting driver"
            >
              <Metric
                compact
                label="Average booking value"
                value={hqOverviewMoney(abv)}
                note={abvNote}
              >
                {targets("averageBookingValue", abv)}
              </Metric>
            </dl>
            <details
              className="mt-5"
              data-overview-detail="Monthly commercial trend"
            >
              <summary className="cursor-pointer rounded text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
                Monthly commercial detail
              </summary>
              <div className="mt-5 overflow-x-auto">
                <table className="w-full min-w-[520px] text-left text-sm">
                  <caption className="mb-3 text-left font-medium">
                    Monthly commercial trend · available amounts only;
                    incomplete coverage means partial totals
                  </caption>
                  <thead className="border-b text-xs text-muted-foreground">
                    <tr>
                      <th className="p-2" scope="col">
                        Month
                      </th>
                      <th className="p-2" scope="col">
                        Gross sales
                      </th>
                      <th className="p-2" scope="col">
                        Booking gross profit
                      </th>
                      <th className="p-2" scope="col">
                        Bookings
                      </th>
                      <th className="p-2" scope="col">
                        Sales target
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.monthly.map(row => (
                      <tr className="border-b last:border-0" key={row.month}>
                        <th scope="row" className="p-2 font-normal">
                          {new Date(
                            Date.UTC(year, row.month - 1, 1)
                          ).toLocaleString("en-GB", {
                            month: "short",
                            timeZone: "UTC",
                          })}
                        </th>
                        <td className="p-2 tabular-nums">
                          {covered(row.totals.grossSales)}
                          <span className="block text-xs text-muted-foreground">
                            {coverageNote(row.totals.grossSales)}
                          </span>
                        </td>
                        <td className="p-2 tabular-nums">
                          {covered(row.totals.grossProfit)}
                          <span className="block text-xs text-muted-foreground">
                            {coverageNote(row.totals.grossProfit)}
                          </span>
                        </td>
                        <td className="p-2 tabular-nums">
                          {count(row.totals.bookingCount)}
                        </td>
                        <td className="p-2 tabular-nums">
                          {selectedPlan?.months[row.month - 1]?.grossSales ==
                          null
                            ? "Unset"
                            : hqOverviewMoney(
                                selectedPlan.months[row.month - 1].grossSales
                              )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        )}
        <div
          id="hq-targets"
          className="mt-5 scroll-mt-6 flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-sm"
        >
          {(targetsLoading ||
            targetsError ||
            !selectedPlan ||
            selectedPlan.revision === null) && (
            <p role="status" className="w-full text-xs text-muted-foreground">
              {targetsLoading
                ? "Loading saved targets…"
                : targetsError || !selectedPlan
                  ? "Saved targets unavailable — target progress cannot be assessed."
                  : "No saved targets — target progress cannot be assessed."}
            </p>
          )}
          <details>
            <summary className="cursor-pointer rounded font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
              Saved targets and definitions
            </summary>
            <p className="mt-2 text-xs text-muted-foreground">
              {targetsLoading
                ? "Loading saved targets…"
                : targetsError
                  ? "Saved targets unavailable. No suggested targets have been substituted."
                  : selectedPlan
                    ? selectedPlan.revision === null
                      ? "No saved targets. Manually enter a plan using Edit targets."
                      : `Saved targets · revision ${selectedPlan.revision} · ${selectedPlan.updatedAt ? new Date(selectedPlan.updatedAt).toLocaleString() : "date unavailable"}`
                    : "Saved targets unavailable."}
            </p>
            <p className="mt-2 max-w-3xl text-xs text-muted-foreground">
              Targets are for the full selected calendar month or year, never
              prorated. Sales and booking counts include eligible active
              registered pending bookings; profit and its matching margin use
              the narrower confirmed-booking population. Agents assigned to
              active bookings are provisional current owners, not verified
              original sellers.
            </p>
            <p className="mt-2 max-w-3xl text-xs text-muted-foreground">
              Agents who quoted or booked: unavailable because the Orbit feed
              does not include quote activity. The active-agent target has no
              supported comparable actual. Its quoted-or-booked /
              monthly-average basis is not an annual distinct count of
              provisional owners or memberships. No replacement count is
              inferred.
            </p>
            {targets("activeAgents")}
          </details>
          {onCompare && (
            <Button variant="ghost" onClick={onCompare} disabled={compare}>
              Show full {year - 1} calendar period
            </Button>
          )}
        </div>
        {compare && (
          <div
            className="mt-4 rounded border p-3 text-sm"
            aria-label="Prior year comparison"
          >
            <p className="mb-3 font-medium">
              Full same calendar {month ? "month" : "year"} in {year - 1} — not
              an elapsed-to-date comparison. No percentage change is assessed.
            </p>
            {priorLoading ? (
              <p role="status">Loading full {year - 1} calendar period…</p>
            ) : !priorReport || !report ? (
              <p>
                Full prior-year calendar-period summary unavailable. No
                difference has been invented.
              </p>
            ) : (
              <dl className="grid gap-3 sm:grid-cols-3">
                <Metric
                  label={financialLabel(
                    `${year - 1} gross sales`,
                    priorReport.totals.grossSales
                  )}
                  value={covered(priorReport.totals.grossSales)}
                  note={coverageNote(priorReport.totals.grossSales)}
                />
                <Metric
                  label={financialLabel(
                    `${year - 1} booking gross profit`,
                    priorReport.totals.grossProfit
                  )}
                  value={covered(priorReport.totals.grossProfit)}
                  note={coverageNote(priorReport.totals.grossProfit)}
                />
                <Metric
                  label={`${year - 1} bookings`}
                  value={count(priorReport.totals.bookingCount)}
                />
              </dl>
            )}
          </div>
        )}
      </Section>
      {commercialInsights}
      <HqNeedsAttention
        input={{
          year,
          month,
          now,
          data,
          isLoading,
          error,
          plan,
          targetsLoading,
          targetsError,
          portal,
        }}
        onRetry={onRefresh}
        isRefreshing={isRefreshing}
      />
      <h2 className="text-xl font-semibold">Explore the detail</h2>
      {unavailableSupporting.length > 0 && (
        <p role="status" className="text-sm text-amber-800 dark:text-amber-300">
          Supporting summaries have loading or unavailable sections:{" "}
          {unavailableSupporting.join(", ")}. Open the sections for details;
          missing values are not zero.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        Period results and current positions are labelled separately. Open a
        section to review all supporting figures.
      </p>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Section
          title="Money and membership"
          disclosure
          action={link("/crm/memberships", "Memberships")}
        >
          <h3 className="mb-3 text-sm font-medium">
            Recorded income · selected period
          </h3>
          <PortalSection section="income" state={portal.income}>
            {income =>
              income.available ? (
                <>
                  <dl className="grid gap-3 sm:grid-cols-2">
                    <Metric
                      label="Recorded gross income"
                      value={minorMoney(income.grossIncomeMinor)}
                    />
                    <Metric
                      label="Recorded income after VAT"
                      value={minorMoney(income.incomeAfterVatMinor)}
                    />
                    <Metric
                      label="GoCardless gross payments"
                      value={minorMoney(income.gcGrossMinor)}
                    />
                    <Metric
                      label="Recorded commission share"
                      value={minorMoney(income.commissionMinor)}
                    />
                  </dl>
                  <p className="mt-3 text-xs text-muted-foreground">
                    Recorded payout/payment evidence, not bank reconciliation,
                    cash forecast or profit. VAT is extracted only from
                    GoCardless payments.
                  </p>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {HQ_PORTAL_UNAVAILABLE.income}
                </p>
              )
            }
          </PortalSection>
          <h3 className="mb-3 mt-5 text-sm font-medium">
            Membership · current position, not period flows
          </h3>
          <PortalSection section="membership" state={portal.membership}>
            {members => (
              <>
                <dl className="grid gap-3 sm:grid-cols-2">
                  <Metric
                    label="Active memberships"
                    value={count(members.active)}
                  />
                  <Metric
                    label="Paused / in notice"
                    value={`${count(members.paused)} / ${count(members.inNotice)}`}
                  />
                  <Metric
                    label="Active subscriptions"
                    value={count(members.activeSubscriptions)}
                  />
                  <Metric
                    label="Recorded active GBP subscription amounts"
                    value={minorMoney(members.activeGbpSubscriptionMinor)}
                    note="Current recorded amounts; not verified MRR or collected revenue"
                  />
                </dl>
                <p className="mt-3 text-xs text-muted-foreground">
                  Cancelled: {count(members.cancelled)} · other active
                  subscriptions: {count(members.otherActiveSubscriptions)} ·
                  payment failures: {count(members.accountsWithPaymentFailures)}
                  . Memberships are not active seller counts.
                </p>
              </>
            )}
          </PortalSection>
        </Section>
        <Section title="People and growth" disclosure>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-medium">
              Recruitment · selected-period recorded events
            </h3>
            {link("/crm/recruitment/dashboard", "Recruitment dashboard")}
          </div>
          <PortalSection section="recruitment" state={portal.recruitment}>
            {recruit => (
              <>
                <dl className="grid gap-3 sm:grid-cols-3">
                  <Metric label="Enquiries" value={count(recruit.enquiries)} />
                  <Metric
                    label="Application submissions"
                    value={count(recruit.applicationSubmissions)}
                  />
                  <Metric
                    label="Recorded won prospects"
                    value={count(recruit.recordedWonProspects)}
                    note="Not inferred enquiry conversion"
                  />
                </dl>
                <p className="mt-3 text-xs text-muted-foreground">
                  Current pipeline is a snapshot:{" "}
                  {recruit.currentPipeline
                    .map(item => `${item.stage}: ${count(item.count)}`)
                    .join(" · ") || "no recorded prospects"}
                  .
                </p>
              </>
            )}
          </PortalSection>
          <div className="mb-3 mt-5 flex items-center justify-between">
            <h3 className="text-sm font-medium">
              Academy · current learner position
            </h3>
            {link("/admin/academy/insights", "Academy insights")}
          </div>
          <PortalSection section="academy" state={portal.academy}>
            {learning => (
              <>
                <dl className="grid gap-3 sm:grid-cols-2">
                  <Metric
                    label="Enrolments / unique learners"
                    value={`${count(learning.enrolments.total)} / ${count(learning.enrolments.uniqueLearners)}`}
                  />
                  <Metric
                    label="Completed enrolments"
                    value={count(learning.enrolments.completed)}
                  />
                  <Metric
                    label="Overdue / due soon"
                    value={`${count(learning.due.overdue)} / ${count(learning.due.dueSoon)}`}
                    note={`Due soon: ${learning.due.dueSoonDays} days`}
                  />
                  <Metric
                    label="Awaiting marking"
                    value={count(learning.assessments.awaitingMarking)}
                  />
                </dl>
                <p className="mt-3 text-xs text-muted-foreground">
                  No recorded activity:{" "}
                  {count(learning.inactivity.noRecordedActivity)} · support
                  locks: {count(learning.assessments.supportLocks)}. Enrolments
                  are not period recruitment or sales.
                </p>
              </>
            )}
          </PortalSection>
        </Section>
      </div>
      <Section title="Operational pressure now" disclosure>
        <div className="grid gap-6 lg:grid-cols-2">
          <div>
            <h3 className="mb-3 text-sm font-medium">
              Workload · current queues and selected-period activity
            </h3>
            <PortalSection section="workload" state={portal.workload}>
              {work => (
                <>
                  <p className="mb-3 text-xs text-muted-foreground">
                    Queues show what is outstanding now, regardless of the
                    selected period. Received and completed counts show activity
                    in the dates below.
                  </p>
                  <p
                    className="mb-3 text-sm font-medium"
                    aria-label="Workload activity dates"
                  >
                    {portal.workload?.data &&
                      hqOverviewWorkloadDates(
                        portal.workload.data.period.rangeStart,
                        portal.workload.data.period.rangeEnd
                      )}
                  </p>
                  <div className="space-y-3">
                    {work.summaries.map(row => (
                      <div
                        key={row.domain}
                        data-workload-domain={row.domain}
                        className="rounded-lg border p-4 text-sm"
                      >
                        <h4 className="mb-3 font-semibold">
                          {row.domain === "amendment"
                            ? "Amendments"
                            : row.domain === "flight"
                              ? "Flights"
                              : "Reimbursements"}
                        </h4>
                        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                          Work waiting now
                        </p>
                        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2">
                          <dt>Outstanding now</dt>
                          <dd className="text-right font-semibold tabular-nums">
                            {count(row.outstanding)}
                          </dd>
                          <dt>Waiting now</dt>
                          <dd className="text-right tabular-nums">
                            {count(row.waiting)}
                          </dd>
                          <dt>
                            {row.domain === "amendment"
                              ? "Urgent departures"
                              : row.domain === "flight"
                                ? "Ticketing deadlines due"
                                : "Overdue follow-ups"}
                          </dt>
                          <dd className="text-right tabular-nums">
                            {count(
                              row.domain === "reimbursement"
                                ? row.overdueFollowUps
                                : row.urgent
                            )}
                          </dd>
                          <dt>Unassigned now</dt>
                          <dd className="text-right tabular-nums">
                            {count(row.unassigned)}
                          </dd>
                        </dl>
                        <p className="mt-2 text-xs text-muted-foreground">
                          Waiting is included in outstanding. Urgent and
                          unassigned items can overlap; do not add these counts.
                        </p>
                        {row.domain === "flight" && row.unassigned === null && (
                          <p className="mt-1 text-xs text-muted-foreground">
                            Current flight assignment is not recorded in this
                            report.
                          </p>
                        )}
                        <p className="mt-1 text-xs text-muted-foreground">
                          {row.domain === "amendment"
                            ? "Urgent: departure today through 7 days ahead (London)."
                            : row.domain === "flight"
                              ? "Due: ticketing deadline overdue or within the next 24 hours."
                              : "Overdue: follow-up time has passed for a pending or awaiting-agent item."}
                        </p>
                        <div className="mt-4 border-t pt-3">
                          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                            Work recorded in the activity period
                          </p>
                          <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2">
                            <dt>Received</dt>
                            <dd className="text-right font-semibold tabular-nums">
                              {count(row.received)}
                            </dd>
                            <dt>
                              {row.domain === "reimbursement"
                                ? "Processed for payment"
                                : "Completed"}
                            </dt>
                            <dd className="text-right font-semibold tabular-nums">
                              {count(row.completed)}
                            </dd>
                          </dl>
                          {row.domain === "reimbursement" && (
                            <p className="mt-2 text-xs text-muted-foreground">
                              Scheduled for payment; not confirmation that money
                              has been paid.
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                  <p className="mt-3 text-xs text-muted-foreground">
                    Received and completed may refer to different requests.
                    Their difference is not a measured change in backlog.
                  </p>
                  {!work.historyTrackingReady && (
                    <p className="mt-3 text-xs text-muted-foreground">
                      Action history coverage is incomplete; activity is not a
                      complete productivity measure.
                    </p>
                  )}
                </>
              )}
            </PortalSection>
            <div className="mt-3 flex flex-wrap gap-4">
              {link("/admin/tasks", "Staff tasks")}
              {link("/amendments", "Amendments")}
              {link("/admin/reimbursements", "Reimbursements")}
            </div>
          </div>
          <div>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-medium">
                Calls · full selected calendar period, scheduled basis
              </h3>
              {link("/admin/staff-call-reports", "Call reports")}
            </div>
            <PortalSection section="calls" state={portal.calls}>
              {call => (
                <>
                  <dl className="grid gap-3 sm:grid-cols-2">
                    <Metric
                      label="Scheduled sessions"
                      value={count(call.counts.sessions)}
                    />
                    <Metric
                      label="Booked participants"
                      value={count(call.counts.bookedParticipants)}
                    />
                    <Metric
                      label="Awaiting outcome"
                      value={count(call.counts.awaitingOutcome)}
                    />
                    <Metric
                      label="Attendance rate"
                      value={
                        call.counts.attendanceRate == null
                          ? "Unavailable"
                          : `${call.counts.attendanceRate}%`
                      }
                      note={`Recorded denominator: ${count(call.counts.attendanceDenominator)}; not all invitations`}
                    />
                  </dl>
                  <p className="mt-3 text-xs text-muted-foreground">
                    Pending / recovery sessions:{" "}
                    {count(call.counts.pendingSessions)} /{" "}
                    {count(call.counts.recoverySessions)} · no-shows:{" "}
                    {count(call.counts.noShow)}. Recorded manual attendance, not
                    all-channel coverage. Calls are not bookings or unique
                    sellers.
                  </p>
                </>
              )}
            </PortalSection>
          </div>
        </div>
        <div className="mt-6 border-t border-border pt-6">
          <HqOperationalTrends state={portal.workload} />
        </div>
      </Section>
      <Section title="Data checks and call follow-up" disclosure>
        <ul className="space-y-3 text-sm">
          {report && (
            <>
              {report.cohorts.undatedCount > 0 && (
                <li>
                  Undated booking records: {count(report.cohorts.undatedCount)}.{" "}
                  <button className="underline" onClick={onOpenReports}>
                    Review detailed reports
                  </button>
                </li>
              )}
              {report.cohorts.unmatchedBusinessCount > 0 && (
                <li>
                  Business-link verification not provided:{" "}
                  {count(report.cohorts.unmatchedBusinessCount)} booking
                  records. Not a count of separate businesses or failed agent
                  matches; eligible bookings remain in company totals.
                </li>
              )}
              {report.cohorts.unattributedCount > 0 && (
                <li>
                  Unattributed booking records:{" "}
                  {count(report.cohorts.unattributedCount)}. Not included as
                  verified sellers.
                </li>
              )}
              {(incompleteFinancials(totals?.grossSales) ||
                incompleteFinancials(totals?.grossProfit)) && (
                <li>
                  Financial data is missing or estimated for some bookings.
                  Review detailed reports before comparing partial totals with
                  targets.
                </li>
              )}
            </>
          )}
          {calls &&
            (calls.recoverySessions > 0 || calls.awaitingOutcome > 0) && (
              <li>
                Calls needing recovery: {count(calls.recoverySessions)} ·
                awaiting outcome: {count(calls.awaitingOutcome)}.{" "}
                {link("/admin/staff-calls", "Review calls")}
              </li>
            )}
          {Object.entries(portal)
            .filter(
              ([, state]) =>
                !state?.isLoading &&
                (state?.error || state?.data?.status === "unavailable")
            )
            .map(([section]) => (
              <li key={section}>
                {portalUnavailable(
                  section as HqPortalSection,
                  portal[section as HqPortalSection]
                )}
              </li>
            ))}
          {!report && (
            <li>
              Booking attention items cannot be verified until a commercial
              summary is available.
            </li>
          )}
        </ul>
      </Section>
      <p className="text-xs text-muted-foreground">
        Portal sections update separately. Current positions and selected-period
        activity are shown separately.
      </p>
    </div>
  );
}
export default HqBusinessOverview;
