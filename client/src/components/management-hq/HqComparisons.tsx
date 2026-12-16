import * as React from "react";
import {
  hqComparisonPercentText,
  type HqComparisonMetric,
  type HqComparisonPeriod,
  type HqComparisons as HqComparisonsDto,
} from "@shared/management-hq-comparisons";
import { addStaffWorkDays } from "@shared/staff-workload-periods";

export interface HqComparisonsProps {
  year: number;
  month?: number;
  data?: HqComparisonsDto | null;
  loading?: boolean;
  error?: string | null;
  onLoad?: () => void;
}
const metrics: { key: HqComparisonMetric; label: string }[] = [
  { key: "bookingCount", label: "Active bookings" },
  { key: "grossSales", label: "Known GBP gross sales" },
  { key: "grossProfit", label: "Confirmed GBP gross profit" },
];
export function hqComparisonMoney(value: string | null): string {
  if (value === null || !/^-?\d+\.\d{2}$/.test(value))
    return "Unavailable, not zero";
  const negative = value.startsWith("-");
  const [whole, fraction] = (negative ? value.slice(1) : value).split(".");
  return `${negative ? "−" : ""}£${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction}`;
}
function dates(period: HqComparisonPeriod) {
  return `${period.from} to ${addStaffWorkDays(period.toExclusive, -1)} (London; end exclusive ${period.toExclusive})`;
}
function displayDates(period: HqComparisonPeriod) {
  const pretty = (day: string) =>
    new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
  return `${pretty(period.from)} – ${pretty(addStaffWorkDays(period.toExclusive, -1))}`;
}
function value(period: HqComparisonPeriod, key: HqComparisonMetric) {
  if (period.status !== "available" || !period.totals)
    return <span>Unavailable, not zero</span>;
  if (key === "bookingCount")
    return (
      <span>
        {period.totals.bookingCount.toLocaleString("en-GB")} imported active
        bookings
      </span>
    );
  const money = period.totals[key];
  const partial =
    money.coveredCount !== money.eligibleCount ||
    money.missingCount > 0 ||
    money.estimatedCount > 0;
  return (
    <>
      <span className="block font-medium">
        {hqComparisonMoney(money.knownSum)}
        {partial ? " known subtotal" : ""}
      </span>
      <span className="block text-xs text-muted-foreground">
        {money.coveredCount} of {money.eligibleCount} eligible bookings covered;{" "}
        {money.missingCount} missing; {money.estimatedCount} estimated
      </span>
    </>
  );
}
/** Presentation only. The parent owns fresh authority, explicit loading and cancellation. */
export function HqComparisons({
  year,
  month,
  data,
  loading,
  error,
  onLoad,
}: HqComparisonsProps) {
  const matches = data?.input.year === year && data?.input.month === month;
  const available =
    !loading && !error && matches && data?.status === "available";
  return (
    <section
      aria-label="Imported cohort comparisons"
      className="portal-panel min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 max-sm:flex-col max-sm:items-start">
        <h2 className="text-lg font-semibold">
          Weekly and monthly comparisons
        </h2>
        {onLoad && (
          <button
            type="button"
            onClick={onLoad}
            disabled={loading}
            className="rounded border px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2"
          >
            {loading
              ? "Loading comparisons…"
              : available
                ? "Refresh comparisons"
                : "Load comparisons"}
          </button>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        Weeks run Monday–Sunday. Monthly comparisons use full calendar months,
        not elapsed-month pace. Figures describe imported bookings, not
        independently verified whole-business growth.
      </p>
      {month === undefined && (
        <p className="text-sm">
          Choose a month for month-to-month comparisons.
        </p>
      )}
      {!available ? (
        <p role="status" className="text-sm">
          {loading
            ? "Loading one verified saved publication. Previous values are hidden."
            : error
              ? `Comparisons unavailable, not zero. ${error}`
              : matches && data?.status === "unavailable"
                ? `Comparisons unavailable, not zero. ${data.reason ?? "Saved source unavailable."}`
                : "Comparisons not loaded for this selection. Values are unavailable, not zero."}
        </p>
      ) : (
        <>
          {data.source?.stale && (
            <p
              role="status"
              className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
            >
              Orbit data is out of date. These comparisons use the last complete
              imported figures; missing financial values are not zero.
            </p>
          )}
          {data.source?.updateState === "updating" && (
            <p className="text-sm">
              A newer Orbit report is still being imported. Partial catch-up
              pages are not included.
            </p>
          )}
          {data.source?.updateState === "attention" && (
            <p role="status" className="text-sm">
              The latest source update needs attention. These are the last
              complete figures, not a confirmed new update.
            </p>
          )}
          <details
            aria-label="Comparison source"
            className="text-xs text-muted-foreground"
          >
            <summary className="cursor-pointer font-medium">
              Source dates and comparison definitions
            </summary>
            <div className="mt-2 space-y-2">
              {data.source && (
                <>
                  <p>
                    Orbit publication {data.source.publishedVersion}; generation{" "}
                    {data.source.generationId}. Published{" "}
                    {data.source.publishedAt}.
                  </p>
                  <p>
                    Source observed {data.source.observedFrom} to{" "}
                    {data.source.observedTo}; age {data.source.sourceAgeSeconds}
                    s; freshness target {
                      data.source.freshnessTargetSeconds
                    }s;{" "}
                    {data.source.stale ? "stale" : "within freshness target"};
                    update state: {data.source.updateState}.
                  </p>
                </>
              )}
              {data.warnings.map((warning, index) => (
                <p key={index}>{warning}</p>
              ))}
            </div>
          </details>
          {data.comparisons.map(pair => {
            const current = data.periods.find(p => p.id === pair.currentId),
              prior = data.periods.find(p => p.id === pair.priorId);
            if (!current || !prior)
              return <p key={pair.id}>Comparison unavailable, not zero.</p>;
            const title =
              pair.id === "last_completed_week"
                ? "Last completed week versus previous week"
                : pair.id === "preceding_month"
                  ? "Selected month versus previous month"
                  : "Selected month versus the same month last year";
            return (
              <section
                key={pair.id}
                className="portal-panel min-w-0 space-y-3 border-t pt-4"
                aria-label={pair.label}
              >
                <h3 className="font-semibold">{title}</h3>
                <p className="text-sm">
                  {displayDates(current)} compared with {displayDates(prior)} ·
                  London dates
                </p>
                {current.calendarState !== "completed" && (
                  <p className="text-sm font-medium">
                    {current.calendarState === "open"
                      ? "The selected month is still open. Full-month differences are withheld."
                      : "The selected month has not started. Differences are withheld."}
                  </p>
                )}
                <div className="portal-table-scroll overflow-x-auto">
                  <div className="portal-table-scroll min-w-0"><table className="w-full min-w-[560px] text-left text-sm">
                    <caption className="sr-only">
                      {pair.label}: exact GBP values and imported-cohort
                      differences
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col" className="p-2">
                          Metric
                        </th>
                        <th scope="col" className="p-2">
                          Current period
                        </th>
                        <th scope="col" className="p-2">
                          Prior period
                        </th>
                        <th scope="col" className="p-2">
                          Change in imported figures
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {metrics.map(({ key, label }) => {
                        const change = pair.metrics[key];
                        return (
                          <tr key={key} className="border-t align-top">
                            <th scope="row" className="p-2 font-medium">
                              {label}
                            </th>
                            <td className="p-2">{value(current, key)}</td>
                            <td className="p-2">{value(prior, key)}</td>
                            <td className="p-2">
                              {change.delta === null ? (
                                "Difference withheld"
                              ) : (
                                <>
                                  <span className="block">
                                    {key === "bookingCount"
                                      ? change.delta
                                      : hqComparisonMoney(change.delta)}
                                  </span>
                                  {change.percent && (
                                    <span className="block">
                                      {hqComparisonPercentText(change.percent)}{" "}
                                      (rounded for display)
                                    </span>
                                  )}
                                </>
                              )}
                              {change.reasons.map((reason, index) => (
                                <span
                                  key={index}
                                  className="block text-xs text-muted-foreground"
                                >
                                  {reason}
                                </span>
                              ))}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table></div>
                </div>
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer font-medium">
                    Coverage and exclusions for these periods
                  </summary>
                  {[current, prior].map((period, index) => (
                    <div
                      className="mt-3 space-y-1"
                      key={`${index}-${period.id}`}
                    >
                      <p>
                        {index === 0 ? "Current" : "Prior"}: {dates(period)}
                      </p>
                      <p>
                        {index === 0 ? "Current" : "Prior"} coverage: calendar{" "}
                        {period.calendarState.replace("_", " ")}; observation{" "}
                        {period.observation.replaceAll("_", " ")};
                        business-history coverage unknown.
                      </p>
                      {period.reason && <p>{period.reason}</p>}
                      {period.diagnostics && (
                        <p>
                          Period: {period.diagnostics.cancelledCount} cancelled,{" "}
                          {period.diagnostics.pendingCount} pending (overlaps
                          active), {period.diagnostics.grossSalesExclusionCount}{" "}
                          gross-sales exclusions,{" "}
                          {period.diagnostics.unsupportedCurrencyCount}{" "}
                          unsupported currency. Whole source, not
                          period-allocated:{" "}
                          {period.diagnostics.undatedSourceCount} undated,{" "}
                          {period.diagnostics.excludedDemoSourceCount} demo
                          excluded, {period.diagnostics.tombstoneSourceCount}{" "}
                          tombstones.
                        </p>
                      )}
                      {period.warnings.map((warning, i) => (
                        <p key={i}>{warning}</p>
                      ))}
                    </div>
                  ))}
                </details>
              </section>
            );
          })}
        </>
      )}
    </section>
  );
}
