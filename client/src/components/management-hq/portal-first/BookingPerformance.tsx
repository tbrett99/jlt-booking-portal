import { useId, useRef, useState, type ReactNode } from "react";
import { validateHqCommercialBreakdown } from "@shared/management-hq-commercial";
import type {
  HqCommercialBreakdown,
  HqCommercialPeriod,
  HqCommercialSource,
  HqCommercialView,
} from "@shared/management-hq-commercial";
import type { HqMoneyCoverage } from "@shared/management-hq-report";
import {
  formatHqTargetRational,
  hqTargetPersistedValuesSchema,
  hqTargetRate,
  hqTargetVariance,
  type HqTargetPlan,
} from "@shared/management-hq-targets";
import {
  MONTHS,
  count,
  londonMonth,
  money,
  numeric,
  validCount,
  validPeriod,
  type PortalPeriod,
  type ReadState,
} from "./contracts";
import {
  control,
  panel,
  PanelHeader,
  ReadNotice,
  SourceBadge,
} from "./Primitives";

type Props = {
  period: PortalPeriod;
  commercial: ReadState<HqCommercialView>;
  targets: ReadState<HqTargetPlan>;
  breakdown?: ReadState<HqCommercialBreakdown>;
  onLoadBreakdown?: () => void;
  now?: Date;
};
type Available = Extract<HqCommercialView, { status: "available" }>;
type Metric =
  | "grossSales"
  | "bookingCount"
  | "averageBookingValue"
  | "grossProfit";
const decimal = /^-?(0|[1-9]\d{0,14})\.\d{2}$/;
const exactAmount = (value: unknown): value is string =>
  typeof value === "string" && decimal.test(value);
const pending = (state: ReadState<unknown>) =>
  !!(state.loading || state.refreshing);
const usable = <T,>(state: ReadState<T>): T | undefined =>
  !pending(state) && !state.error ? state.data : undefined;
function validCoverage(
  value: HqMoneyCoverage | undefined
): value is HqMoneyCoverage {
  return (
    !!value &&
    (value.knownSum === null || exactAmount(value.knownSum)) &&
    [
      value.coveredCount,
      value.eligibleCount,
      value.missingCount,
      value.estimatedCount,
      value.actualRecordedCount,
    ].every(validCount) &&
    value.coveredCount <= value.eligibleCount &&
    value.missingCount <= value.eligibleCount - value.coveredCount &&
    value.estimatedCount <= value.coveredCount &&
    value.actualRecordedCount <= value.coveredCount - value.estimatedCount
  );
}
function fullyCovered(
  value: HqMoneyCoverage | undefined,
  allowEstimate = false
) {
  return (
    validCoverage(value) &&
    exactAmount(value.knownSum) &&
    value.missingCount === 0 &&
    value.coveredCount === value.eligibleCount &&
    (allowEstimate || value.estimatedCount === 0)
  );
}
function coverageNote(value: HqMoneyCoverage, allowEstimate = false) {
  if (value.knownSum === null && value.eligibleCount === 0)
    return "No booking amounts in the saved report";
  const full = fullyCovered(value, allowEstimate);
  return `${full ? "Full financial coverage" : "Known subtotal only · incomplete coverage"} · ${count(value.coveredCount)} covered / ${count(value.eligibleCount)} eligible · ${count(value.missingCount)} missing${value.estimatedCount ? ` · ${count(value.estimatedCount)} estimated` : ""}${value.eligibleCount === 0 ? " · no eligible bookings" : ""}`;
}
function validSource(
  source: HqCommercialSource | null
): source is HqCommercialSource {
  return (
    !!source &&
    validCount(source.publishedVersion) &&
    validCount(source.generationId) &&
    [source.observedFrom, source.observedTo, source.publishedAt].every(
      value => typeof value === "string" && Number.isFinite(Date.parse(value))
    ) &&
    Date.parse(source.observedFrom) <= Date.parse(source.observedTo) &&
    typeof source.sourceAgeSeconds === "number" &&
    Number.isFinite(source.sourceAgeSeconds) &&
    source.sourceAgeSeconds >= 0 &&
    typeof source.stale === "boolean" &&
    ["idle", "updating", "attention"].includes(source.updateState)
  );
}
function validMonth(row: HqCommercialPeriod) {
  return (
    !!row &&
    Number.isInteger(row.month) &&
    row.month >= 1 &&
    row.month <= 12 &&
    ["closed", "open", "future"].includes(row.calendar) &&
    !!row.totals &&
    validCount(row.totals.bookingCount) &&
    [
      row.totals.grossSales,
      row.totals.grossProfit,
      row.totals.baselineJltRetainedCommission,
    ].every(validCoverage) &&
    (row.averageBookingValue === null ||
      exactAmount(row.averageBookingValue)) &&
    typeof row.completeSalesPopulation === "boolean"
  );
}
function validView(
  value: HqCommercialView | undefined,
  period: PortalPeriod
): Available | undefined {
  return value?.status === "available" &&
    value.year === period.year &&
    value.month === period.month &&
    validSource(value.source) &&
    validMonth(value.selected) &&
    value.selected.month === period.month &&
    Array.isArray(value.monthly) &&
    value.monthly.length === 12 &&
    value.monthly.every(validMonth) &&
    new Set(value.monthly.map(row => row.month)).size === 12
    ? value
    : undefined;
}
function targetPlan(state: ReadState<HqTargetPlan>, year: number) {
  const candidate = usable(state);
  return candidate?.year === year &&
    Array.isArray(candidate.months) &&
    candidate.months.length === 12 &&
    (candidate.revision === null ||
      (Number.isSafeInteger(candidate.revision) && candidate.revision > 0)) &&
    hqTargetPersistedValuesSchema.safeParse(candidate.annual).success &&
    candidate.months.every(
      row => hqTargetPersistedValuesSchema.safeParse(row).success
    )
    ? candidate
    : undefined;
}
function timeLabel(value: string) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}
function observationTimeLabel(value: string) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hour12: false,
  }).format(new Date(value));
}
function sourcePredatesMonth(
  source: HqCommercialSource,
  year: number,
  month: number
) {
  const observed = londonMonth(new Date(source.observedTo));
  return (
    observed.year < year || (observed.year === year && observed.month < month)
  );
}
function emptyMonthUnavailable(
  row: HqCommercialPeriod,
  source: HqCommercialSource,
  year: number
) {
  return (
    row.totals.bookingCount === 0 &&
    [
      row.totals.grossSales,
      row.totals.grossProfit,
      row.totals.baselineJltRetainedCommission,
      row.totals.completeJltRetainedCommission,
      row.totals.settledJltIncome,
    ].every(value => value?.knownSum === null) &&
    (source.stale ||
      source.updateState !== "idle" ||
      sourcePredatesMonth(source, year, row.month))
  );
}
function futureMonth(
  row: HqCommercialPeriod,
  period: PortalPeriod,
  now?: Date
) {
  const current = londonMonth(now);
  return (
    row.calendar === "future" ||
    period.year > current.year ||
    (period.year === current.year && period.month > current.month)
  );
}
function averageReason(reason: string | null, bookingCount: number) {
  if (reason === "NO_ACTIVE_BOOKINGS")
    return "No active bookings · ABV is undefined, not zero";
  if (reason === "GROSS_SALES_COVERAGE_INCOMPLETE")
    return "Some booking sales amounts are missing · average booking value is unavailable";
  return (
    reason ||
    (bookingCount === 0
      ? "No active bookings · ABV is undefined, not zero"
      : "Incomplete sales population · ABV unavailable")
  );
}
function SourceWarnings({ source }: { source: HqCommercialSource }) {
  if (!source.stale && source.updateState === "idle") return null;
  return (
    <div
      role={
        source.updateState === "updating" && !source.stale ? "status" : "alert"
      }
      className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
    >
      {source.stale && (
        <p>
          <strong>Saved Orbit source is stale.</strong> Values are retained for
          reference; target outcomes and cohort changes are not assessed.
        </p>
      )}
      {source.updateState === "attention" && (
        <p>
          <strong>Orbit source needs attention.</strong> No target outcome or
          cohort change is assessed until the source is ready.
        </p>
      )}
      {source.updateState === "updating" && (
        <p>
          Orbit publication is updating. Saved values are not a live view;
          target outcomes and cohort changes are not assessed.
        </p>
      )}
    </div>
  );
}

/** Presentation only: uses the saved DTO, never queries Orbit or derives cash, VAT, FX or entitlement. */
export function BookingPerformance(props: Props) {
  const { period } = props;
  const supported = ["month-to-date", "previous-month", "custom"].includes(
    period.mode
  );
  const valid = validPeriod(period);
  const data =
    supported && valid
      ? validView(usable(props.commercial), period)
      : undefined;
  const emptyUnavailable =
    data &&
    !futureMonth(data.selected, period, props.now) &&
    emptyMonthUnavailable(data.selected, data.source, data.year);
  return (
    <section
      aria-label="Orbit booking performance"
      className={`${panel} p-5 sm:p-6`}
    >
      <PanelHeader
        eyebrow="Orbit imported records • separate from Manual 2026"
        title="Booking performance"
      >
        <SourceBadge>Commercial records · not cash or income</SourceBadge>
      </PanelHeader>
      <p className="mt-2 text-xs font-medium text-slate-600">
        Manual 2026 figures remain separate and unchanged.
        {!emptyUnavailable && " Targets are plans, not actuals."}
      </p>
      {!valid ? (
        <p role="alert" className="mt-4 text-sm text-amber-900">
          Invalid reporting period. No saved figures are carried into this
          selection.
        </p>
      ) : !supported ? (
        <p role="status" className="mt-4 text-sm text-slate-600">
          {period.mode === "week"
            ? "Weekly Orbit reporting is not supported. No weekly values are derived from monthly records."
            : "Quarter reporting is not supported. Select a month for saved Orbit records."}
        </p>
      ) : (
        <ReadNotice
          label="Orbit booking performance"
          state={{
            ...props.commercial,
            loading: pending(props.commercial),
            data,
          }}
        >
          {data && (
            <BookingContent
              key={`${period.year}-${period.month}-${period.mode}`}
              {...props}
              data={data}
            />
          )}
        </ReadNotice>
      )}
      {valid &&
        supported &&
        !pending(props.commercial) &&
        !props.commercial.error &&
        props.commercial.data?.status === "unavailable" && (
          <p className="mt-2 text-xs text-slate-500">
            {props.commercial.data.reason}
          </p>
        )}
      {valid &&
        supported &&
        usable(props.commercial)?.status === "available" &&
        !data && (
          <p className="mt-2 text-xs text-amber-900">
            Saved response does not match the selected period or has invalid
            coverage. No stale-period values are shown.
          </p>
        )}
    </section>
  );
}

function BookingContent({
  period,
  data,
  targets,
  breakdown,
  onLoadBreakdown,
  now,
}: Props & { data: Available }) {
  const [sourceDetails, setSourceDetails] = useState(false);
  const [table, setTable] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const requested = useRef(false);
  const sourceId = useId();
  const tableId = useId();
  const historyId = useId();
  const breakdownId = useId();
  const selected = data.selected;
  const current = londonMonth(now);
  const isCurrent =
    current.year === period.year && current.month === period.month;
  const isFuture = futureMonth(selected, period, now);
  const emptyUnavailable =
    !isFuture && emptyMonthUnavailable(selected, data.source, data.year);
  const open = isCurrent || selected.calendar === "open";
  const ready =
    !data.source.stale && data.source.updateState === "idle" && !isFuture;
  const plan = targetPlan(targets, period.year);
  const abv =
    selected.completeSalesPopulation &&
    fullyCovered(selected.totals.grossSales) &&
    selected.totals.grossSales.eligibleCount === selected.totals.bookingCount &&
    selected.totals.bookingCount > 0
      ? selected.averageBookingValue
      : null;
  const totals = selected.totals;
  const comparison =
    ready &&
    !open &&
    selected.calendar === "closed" &&
    data.comparison?.status === "cohort_change" &&
    Number.isInteger(data.comparison.previousMonth) &&
    data.comparison.previousMonth! >= 1 &&
    data.comparison.previousMonth! <= 12
      ? data.comparison
      : undefined;
  const rows = [
    {
      metric: "grossSales" as const,
      label: "Active gross sales",
      value: isFuture ? "Unavailable" : money(totals.grossSales.knownSum),
      note: coverageNote(totals.grossSales),
      actual:
        fullyCovered(totals.grossSales) && selected.completeSalesPopulation
          ? totals.grossSales.knownSum
          : null,
    },
    {
      metric: "bookingCount" as const,
      label: "Active bookings",
      value: isFuture ? "Unavailable" : count(totals.bookingCount),
      note: "Saved active-booking population · not quotes or passenger count",
      actual: totals.bookingCount,
    },
    {
      metric: "averageBookingValue" as const,
      label: "Average booking value (ABV)",
      value: isFuture ? "Unavailable" : money(abv),
      note:
        abv === null
          ? averageReason(selected.averageReason, totals.bookingCount)
          : "Recorded gross sales ÷ active bookings · complete sales coverage",
      actual: abv,
    },
  ];
  return (
    <div className="mt-5 space-y-5">
      {emptyUnavailable ? (
        <div
          role="status"
          aria-label="Saved month figures unavailable"
          className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <h3 className="font-semibold">
            {MONTHS[period.month - 1]} figures are not available yet
          </h3>
          <p>
            This section shows booking sales and booking numbers, not JLT
            income.
          </p>
          <p>
            The saved Orbit report has no active bookings for this month and is
            not current. This is not evidence of zero sales or zero bookings.
            Current {MONTHS[period.month - 1]} performance is unknown.
          </p>
          <p>
            Last source observation:{" "}
            <time dateTime={data.source.observedTo}>
              {observationTimeLabel(data.source.observedTo)} (London)
            </time>
            .
          </p>
          {sourcePredatesMonth(data.source, data.year, period.month) && (
            <p>
              This observation predates {MONTHS[period.month - 1]} {period.year}
              .
            </p>
          )}
          <p className="text-xs">
            {data.source.stale && "The report is marked out of date. "}
            Update status:{" "}
            {data.source.updateState === "updating"
              ? "update in progress"
              : data.source.updateState === "attention"
                ? "needs attention"
                : "no update in progress"}
            .
          </p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 max-sm:flex-col max-sm:items-start">
            <p>
              <strong className="text-slate-800">
                {MONTHS[period.month - 1]} {period.year}
              </strong>{" "}
              · Saved reporting-date cohort
            </p>
            <SourceBadge>
              {isFuture
                ? "Future calendar month"
                : open
                  ? "Open month · partial calendar period"
                  : "Closed calendar month"}
            </SourceBadge>
          </div>
          <p className="text-[11px] leading-relaxed text-slate-500">
            Whole-month saved reporting-date selection, not certified
            month-to-date. Calendar closure does not certify complete imported
            history.
          </p>
          <SourceWarnings source={data.source} />
          {isFuture && (
            <p role="status" className="text-xs text-amber-900">
              Future month · performance and target outcomes are not assessed.
            </p>
          )}
          <div className="min-w-0 grid gap-3 md:grid-cols-3">
            {rows.map(row => (
              <article
                key={row.metric}
                aria-label={row.label}
                className="portal-panel min-w-0 rounded-xl border border-slate-200 bg-white p-4"
              >
                <dl>
                  <dt className="text-xs font-medium text-slate-500">
                    {row.label}
                  </dt>
                  <dd className="mt-3 break-words text-[clamp(1.5rem,2.4vw,2rem)] font-semibold tracking-tight tabular-nums text-slate-900">
                    {row.value}
                  </dd>
                </dl>
                <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
                  {row.note}
                </p>
                <TargetLine
                  metric={row.metric}
                  plan={plan}
                  month={period.month}
                  actual={ready ? row.actual : null}
                  open={open}
                  unavailable={!ready}
                />
              </article>
            ))}
          </div>
          <div className="min-w-0 grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-2">
            <article
              aria-label="Source confirmed gross booking profit"
              className="min-w-0 rounded-xl bg-slate-50 p-3"
            >
              <dl>
                <dt className="text-xs font-medium text-slate-600">
                  Source confirmed gross booking profit
                </dt>
                <dd className="mt-1 text-lg font-semibold tabular-nums text-slate-900">
                  {isFuture
                    ? "Unavailable"
                    : money(totals.grossProfit.knownSum)}
                </dd>
              </dl>
              <p className="mt-2 text-[11px] text-slate-500">
                {coverageNote(totals.grossProfit)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Booking gross profit · not business profit, income or cash.
              </p>
              <TargetLine
                metric="grossProfit"
                plan={plan}
                month={period.month}
                actual={
                  ready && fullyCovered(totals.grossProfit)
                    ? totals.grossProfit.knownSum
                    : null
                }
                open={open}
                unavailable={!ready}
              />
            </article>
            <article
              aria-label="Baseline JLT estimate"
              className="portal-panel min-w-0 rounded-xl border border-dashed border-slate-300 bg-slate-50/50 p-3"
            >
              <dl>
                <dt className="text-xs font-semibold text-slate-600">
                  Baseline JLT retained commission · ESTIMATE
                </dt>
                <dd className="mt-1 text-lg font-semibold tabular-nums text-slate-800">
                  {isFuture
                    ? "Unavailable"
                    : money(totals.baselineJltRetainedCommission.knownSum)}
                </dd>
              </dl>
              <p className="mt-2 text-[11px] text-slate-500">
                {coverageNote(totals.baselineJltRetainedCommission, true)}
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
                Source baseline estimate only · not actual JLT income, settled
                cash or complete-policy commission. No income target is applied
                to this estimate.
              </p>
            </article>
          </div>
          <div aria-label="Orbit commercial target read state">
            <ReadNotice
              label="Orbit commercial targets"
              state={{ ...targets, loading: pending(targets), data: plan }}
            />
            {open && (
              <p className="text-xs font-medium text-slate-600">
                Open-month saved cohort vs full-month target · pace not
                assessed. No elapsed-time forecast or on-track status.
              </p>
            )}
          </div>
          <div
            aria-label="Orbit cohort comparison"
            className="rounded-xl border border-slate-200 p-4 text-xs text-slate-600"
          >
            <h3 className="font-semibold text-slate-800">
              Saved cohort changes
            </h3>
            {open ? (
              <p className="mt-2">
                Like-for-like month-to-date comparison is not supplied yet. No
                prior full-month delta is substituted.
              </p>
            ) : comparison ? (
              <>
                <p className="mt-2">
                  Vs {MONTHS[comparison.previousMonth! - 1]} · closed saved
                  cohorts, not certified like-for-like imported history.
                </p>
                <dl className="min-w-0 mt-3 grid gap-3 sm:grid-cols-3">
                  {exactAmount(comparison.grossSalesDelta) && (
                    <Change
                      label="Gross sales change"
                      value={money(comparison.grossSalesDelta)}
                    />
                  )}
                  {typeof comparison.bookingCountDelta === "number" &&
                    Number.isSafeInteger(comparison.bookingCountDelta) && (
                      <Change
                        label="Active bookings change"
                        value={comparison.bookingCountDelta.toLocaleString(
                          "en-GB"
                        )}
                      />
                    )}
                  {exactAmount(comparison.averageBookingValueDelta) && (
                    <Change
                      label="ABV change"
                      value={money(comparison.averageBookingValueDelta)}
                    />
                  )}
                </dl>
                {comparison.grossSalesDelta === null &&
                  comparison.bookingCountDelta === null &&
                  comparison.averageBookingValueDelta === null && (
                    <p className="mt-2">No supplied changes are available.</p>
                  )}
              </>
            ) : (
              <p className="mt-2">
                {!ready
                  ? "Source not ready · cohort changes not assessed."
                  : data.comparison?.reason ||
                    "Closed-cohort comparison is unavailable."}
              </p>
            )}
          </div>
        </>
      )}
      <div>
        <button
          type="button"
          className={`${control} !py-1.5 !text-xs`}
          aria-expanded={sourceDetails}
          aria-controls={sourceId}
          onClick={() => setSourceDetails(!sourceDetails)}
        >
          Source and cohort details
        </button>
        {sourceDetails && (
          <div
            id={sourceId}
            className="mt-3 space-y-2 rounded-xl bg-slate-50 p-4 text-[11px] leading-relaxed text-slate-600"
          >
            <p>
              As of publication: {timeLabel(data.source.publishedAt)} (London).
              Source age: {data.source.sourceAgeSeconds.toLocaleString("en-GB")}{" "}
              seconds.
            </p>
            <p>
              Observed from {timeLabel(data.source.observedFrom)} to{" "}
              {timeLabel(data.source.observedTo)} (London).
            </p>
            <p>
              Published version {data.source.publishedVersion} · generation{" "}
              {data.source.generationId} · imported history coverage unknown.
            </p>
            <p>
              Active bookings are grouped by their saved reporting date across
              the entire selected calendar month. Current-month values may
              include future-dated bookings within that month; this is not an
              elapsed-to-today cutoff.
            </p>
            <p>
              Amounts and coverage are source-supplied GBP records. Missing
              values are not zero. No VAT, commission split, FX or cash
              calculation is performed here.
            </p>
          </div>
        )}
      </div>
      <section
        aria-label="12 month Orbit gross sales"
        className="portal-panel min-w-0 border-t border-slate-100 pt-4"
      >
        {emptyUnavailable && (
          <button
            type="button"
            className={`${control} !py-1.5 !text-xs`}
            aria-expanded={historyOpen}
            aria-controls={historyId}
            onClick={() => setHistoryOpen(!historyOpen)}
          >
            View saved sales history
          </button>
        )}
        {(!emptyUnavailable || historyOpen) && (
          <div id={historyId}>
            <div className="flex flex-wrap items-center justify-between gap-3 max-sm:flex-col max-sm:items-start">
              <h3 className="text-sm font-semibold text-slate-800">
                {period.year} · active gross sales
              </h3>
              <button
                type="button"
                className={`${control} !py-1.5 !text-xs`}
                aria-pressed={table}
                aria-controls={tableId}
                onClick={() => setTable(!table)}
              >
                {table ? "Show sales chart" : "View exact sales table"}
              </button>
            </div>
            <div id={tableId}>
              {table ? (
                <SalesTable data={data} selectedMonth={period.month} />
              ) : (
                <SalesChart data={data} />
              )}
            </div>
          </div>
        )}
      </section>
      {!emptyUnavailable && (
        <section
          aria-label="Orbit owner and supplier details"
          className="portal-panel min-w-0 border-t border-slate-100 pt-4"
        >
          <button
            type="button"
            className={control}
            aria-expanded={expanded}
            aria-controls={breakdownId}
            onClick={() => {
              if (!expanded && !requested.current) {
                requested.current = true;
                onLoadBreakdown?.();
              }
              setExpanded(!expanded);
            }}
          >
            Owner and supplier details
          </button>
          <p className="mt-2 text-[11px] text-slate-500">
            Loads saved detail only when opened. No chart or headline starts a
            source query.
          </p>
          {expanded && (
            <div id={breakdownId} className="mt-4">
              <Breakdown
                state={breakdown ?? {}}
                period={period}
                source={data.source}
              />
            </div>
          )}
        </section>
      )}
    </div>
  );
}
function Change({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-slate-500">{label}</dt>
      <dd className="mt-1 font-semibold tabular-nums text-slate-700">
        {value}
      </dd>
    </div>
  );
}
function TargetLine({
  metric,
  plan,
  month,
  actual,
  open,
  unavailable,
}: {
  metric: Metric;
  plan?: HqTargetPlan;
  month: number;
  actual: string | number | null;
  open: boolean;
  unavailable: boolean;
}) {
  // Exactly the saved selected-month slot; never an annual-to-month inference.
  const target = plan?.months[month - 1]?.[metric];
  let gap: string | null = null;
  let rate: string | null = null;
  try {
    const variance = hqTargetVariance(metric, actual, target);
    if (variance.delta !== null) {
      const formatted =
        metric === "bookingCount"
          ? variance.delta.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
          : money(variance.delta);
      gap = `${formatted} vs target${variance.percent ? ` · ${formatHqTargetRational(variance.percent)}% variance` : " · percentage unavailable for zero target"}`;
    }
    if (actual !== null && target != null) {
      const units = (value: string | number) =>
        typeof value === "number"
          ? String(value)
          : BigInt(value.replace(".", "")).toString();
      const value = hqTargetRate(units(actual), units(target));
      rate = value ? `${formatHqTargetRational(value)}% of target` : null;
    }
  } catch {
    /* Invalid report arithmetic remains unavailable, never zero. */
  }
  return (
    <div className="mt-3 space-y-1 border-t border-slate-200 pt-3 text-[11px] text-slate-500">
      <p>
        Full-month target:{" "}
        <strong className="font-medium tabular-nums text-slate-700">
          {!plan
            ? "Unavailable"
            : target == null
              ? "Not set"
              : metric === "bookingCount"
                ? count(target)
                : money(target)}
        </strong>
      </p>
      <p className="tabular-nums">
        {gap ??
          (unavailable
            ? "Source not ready · target gap not assessed"
            : "Target gap unavailable · requires set target and complete financial coverage")}
      </p>
      {rate && (
        <p className="tabular-nums">
          {rate} ·{" "}
          {open
            ? "partial calendar period; pace not assessed"
            : "saved closed cohort, history unverified"}
        </p>
      )}
    </div>
  );
}
function salesStatus(row?: HqCommercialPeriod) {
  if (!row) return "Unavailable · missing month";
  const coverage =
    fullyCovered(row.totals.grossSales) && row.completeSalesPopulation
      ? "Complete financial coverage"
      : "Partial financial coverage · known subtotal";
  return `${row.calendar === "open" ? "Open month · partial calendar period" : row.calendar === "future" ? "Future calendar month" : "Closed calendar month"} · ${row.totals.grossSales.knownSum === null ? "Unavailable" : coverage}`;
}
function SalesChart({ data }: { data: Available }) {
  const rows = Array.from({ length: 12 }, (_, i) =>
    data.monthly.find(row => row.month === i + 1)
  );
  // Floating-point conversion is confined to decorative geometry; all money labels stay exact strings.
  const values = rows.map(row => numeric(row?.totals.grossSales.knownSum));
  const maximum = Math.max(1, ...values.map(value => Math.abs(value ?? 0)));
  return (
    <figure
      className="mt-4"
      aria-label={`${data.year} twelve-month Orbit gross sales chart. Gaps are unknown, not zero. Exact values available in sales table.`}
    >
      <div
        role="img"
        aria-label="Active gross sales by month; teal indicates complete financial coverage, slate indicates known partial subtotals, dashes indicate missing values"
        className="portal-table-scroll overflow-x-auto rounded-xl bg-slate-50/60 p-3"
        tabIndex={0}
      >
        <div
          className="min-w-0 grid h-32 min-w-[480px] grid-cols-12 gap-2"
          data-testid="orbit-sales-chart"
        >
          {rows.map((row, index) => {
            const value = values[index];
            const full =
              row &&
              fullyCovered(row.totals.grossSales) &&
              row.completeSalesPopulation;
            return (
              <div
                key={index}
                data-month={index + 1}
                data-value={row?.totals.grossSales.knownSum ?? "missing"}
                data-coverage={
                  value === null ? "unavailable" : full ? "complete" : "partial"
                }
                className="flex min-w-0 flex-col justify-end text-center"
                title={`${MONTHS[index]}: ${money(row?.totals.grossSales.knownSum)} · ${salesStatus(row)}`}
              >
                <div className="flex h-24 items-end justify-center border-b border-slate-200">
                  {value === null ? (
                    <span
                      className="pb-2 text-xs text-slate-400"
                      aria-hidden="true"
                    >
                      —
                    </span>
                  ) : (
                    <span
                      aria-hidden="true"
                      className={`w-full max-w-8 rounded-t ${full ? "bg-teal-600" : "bg-slate-400"} ${value < 0 ? "opacity-60" : ""}`}
                      style={{
                        height: `${Math.max(value === 0 ? 0 : 2, (Math.abs(value) / maximum) * 100)}%`,
                        minHeight: value === 0 ? "2px" : undefined,
                      }}
                    />
                  )}
                </div>
                <span className="mt-2 text-[10px] text-slate-500">
                  {MONTHS[index].slice(0, 3)}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      <figcaption className="mt-2 text-[11px] text-slate-500">
        Teal: complete financial coverage · slate: known partial subtotal ·
        gaps: unavailable, not zero. Bars show magnitude; exact signed amounts
        are in the table. Calendar status does not certify history.
      </figcaption>
    </figure>
  );
}
function TableShell({ children }: { children: ReactNode }) {
  return (
    <div
      className="portal-table-scroll mt-3 min-w-0 overflow-x-auto rounded-xl border border-slate-200 focus-visible:ring-2 focus-visible:ring-[#25736F]"
      tabIndex={0}
    >
      {children}
    </div>
  );
}
function SalesTable({
  data,
  selectedMonth,
}: {
  data: Available;
  selectedMonth: number;
}) {
  return (
    <TableShell>
      <table className="w-full min-w-[620px] text-left text-xs">
        <caption className="p-3 text-left text-[11px] text-slate-500">
          {data.year} Orbit active gross sales · saved reporting-date cohorts,
          not Manual 2026. Unavailable is unknown, not zero.
        </caption>
        <thead className="bg-slate-50 text-slate-500">
          <tr>
            {[
              "Month",
              "Active gross sales",
              "Active bookings",
              "Financial coverage",
              "Calendar / status",
            ].map(label => (
              <th scope="col" className="p-3" key={label}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: 12 }, (_, index) => {
            const row = data.monthly.find(value => value.month === index + 1);
            const emptyUnavailable =
              row && emptyMonthUnavailable(row, data.source, data.year);
            return (
              <tr
                key={index}
                className={`border-t border-slate-100 ${selectedMonth === index + 1 ? "bg-teal-50/50" : ""}`}
              >
                <th scope="row" className="p-3 font-medium">
                  {MONTHS[index]}
                </th>
                <td className="p-3 tabular-nums">
                  {money(row?.totals.grossSales.knownSum)}
                </td>
                <td className="p-3 tabular-nums">
                  {emptyUnavailable
                    ? "Unavailable"
                    : count(row?.totals.bookingCount)}
                </td>
                <td className="p-3 text-slate-500">
                  {row ? coverageNote(row.totals.grossSales) : "Unavailable"}
                </td>
                <td className="p-3 text-slate-500">
                  {emptyUnavailable
                    ? `Unavailable · saved report is not current${sourcePredatesMonth(data.source, data.year, row.month) ? "; observation predates this month" : ""}${data.source.stale ? "; report marked out of date" : ""}${data.source.updateState === "updating" ? "; update in progress" : data.source.updateState === "attention" ? "; update needs attention" : ""}`
                    : salesStatus(row)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableShell>
  );
}
function Breakdown({
  state,
  period,
  source,
}: {
  state: ReadState<HqCommercialBreakdown>;
  period: PortalPeriod;
  source: HqCommercialSource;
}) {
  const candidate = usable(state);
  const validated = validateHqCommercialBreakdown(
    candidate,
    period.year,
    period.month
  );
  const data =
    validated?.status === "available" &&
    validated.source?.generationId === source.generationId &&
    validated.source?.publishedVersion === source.publishedVersion
      ? validated
      : undefined;
  return (
    <>
      <ReadNotice
        label="Orbit owner and supplier details"
        state={{ ...state, loading: pending(state), data }}
      >
        {data && (
          <div className="space-y-5">
            <SourceWarnings source={data.source!} />
            <section aria-label="Provisional current owners">
              <h3 className="text-sm font-semibold text-slate-800">
                Top 10 provisional current owners
              </h3>
              <p className="mt-1 text-[11px] text-slate-500">
                Current owner attribution is provisional, not the original
                selling agent. Showing up to 10 of {count(data.ownerGroups)}{" "}
                owner groups; rows are not company totals.
              </p>
              {(data.unresolvedActiveBookings === null ||
                data.unresolvedActiveBookings > 0) && (
                <p role="alert" className="mt-2 text-xs text-amber-900">
                  {data.unresolvedActiveBookings === null
                    ? "Unknown owner grouping coverage."
                    : `${count(data.unresolvedActiveBookings)} active bookings have unresolved owner grouping.`}{" "}
                  Owner rankings are incomplete.
                </p>
              )}
              {data.owners.length ? (
                <TableShell>
                  <table className="w-full min-w-[600px] text-left text-xs">
                    <caption className="sr-only">
                      Provisional current owner active bookings, gross sales
                      coverage and source average booking value.
                    </caption>
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        {[
                          "Current owner (provisional)",
                          "Active bookings",
                          "Active gross sales",
                          "Coverage",
                          "ABV",
                        ].map(label => (
                          <th scope="col" className="p-3" key={label}>
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.owners.slice(0, 10).map((row, index) => (
                        <tr
                          key={`${row.userId}-${index}`}
                          className="border-t border-slate-100"
                        >
                          <th scope="row" className="p-3 font-medium">
                            {row.name || "Unknown current owner"}
                          </th>
                          <td className="p-3 tabular-nums">
                            {count(row.bookingCount)}
                          </td>
                          <td className="p-3 tabular-nums">
                            {money(row.grossSales.knownSum)}
                          </td>
                          <td className="p-3 text-slate-500">
                            {coverageNote(row.grossSales)}
                          </td>
                          <td className="p-3 tabular-nums">
                            {money(
                              fullyCovered(row.grossSales) &&
                                row.grossSales.eligibleCount ===
                                  row.bookingCount &&
                                row.bookingCount > 0
                                ? row.averageBookingValue
                                : null
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableShell>
              ) : (
                <p className="mt-3 text-xs text-slate-500">
                  No resolved current owner rows are available.
                </p>
              )}
            </section>
            <section aria-label="Suppliers listed on active bookings">
              <h3 className="text-sm font-semibold text-slate-800">
                Suppliers listed on active bookings
              </h3>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                Non-additive counts: one booking may list several suppliers.
                Saved child activity is not certified complete or confirmed
                supplier business; this is not a financial table. Showing up to
                10 of {count(data.supplierGroups)} groups.
              </p>
              {data.supplierIdentityWarnings > 0 && (
                <p role="alert" className="mt-2 text-xs text-amber-900">
                  {count(data.supplierIdentityWarnings)} supplier identity
                  warnings · name-only or unknown identities may split or merge
                  groups.
                </p>
              )}
              {data.suppliers.length ? (
                <TableShell>
                  <table className="w-full min-w-[460px] text-left text-xs">
                    <caption className="sr-only">
                      Suppliers listed on active bookings. Counts are
                      non-additive; no supplier financial performance is
                      asserted.
                    </caption>
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        {[
                          "Supplier",
                          "Listed on active bookings",
                          "Identity basis",
                        ].map(label => (
                          <th scope="col" className="p-3" key={label}>
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.suppliers.slice(0, 10).map((row, index) => (
                        <tr
                          key={`${row.key}-${index}`}
                          className="border-t border-slate-100"
                        >
                          <th scope="row" className="p-3 font-medium">
                            {row.name || "Unknown supplier group"}
                          </th>
                          <td className="p-3 tabular-nums">
                            {count(row.listedOnActiveBookings)}
                          </td>
                          <td
                            className={`p-3 ${row.identity === "source_id" ? "text-slate-500" : "text-amber-900"}`}
                          >
                            {row.identity.replaceAll("_", " ")}
                            {row.identity !== "source_id"
                              ? " · identity warning"
                              : ""}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableShell>
              ) : (
                <p className="mt-3 text-xs text-slate-500">
                  No saved supplier groups are available. Missing child activity
                  is not zero supplier business.
                </p>
              )}
            </section>
          </div>
        )}
      </ReadNotice>
      {candidate && !data && (
        <p className="mt-2 text-xs text-amber-900">
          {candidate.status === "unavailable"
            ? candidate.reason || "Saved breakdown unavailable."
            : "Breakdown period or publication does not match this summary. Previous detail rows are not shown."}
        </p>
      )}
    </>
  );
}
