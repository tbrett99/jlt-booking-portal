import { Link } from "wouter";
import type {
  StaffWorkDay,
  StaffWorkStaffRow,
  StaffWorkSummary,
} from "@shared/staff-workload";
import type {
  HqPortalPeriod,
  HqPortalSectionData,
} from "@shared/management-hq-portal-overview";
import type { HqPortalStates } from "./HqBusinessOverview";

export interface HqOperationalTrendsProps {
  state: HqPortalStates["workload"];
  year?: number;
  month?: number;
}
// Optional additions keep older saved payloads usable without inventing trend zeros.
type Workload = HqPortalSectionData["workload"] & {
  daily?: StaffWorkDay[];
  staff?: StaffWorkStaffRow[];
  staffTotal?: number;
};
const DOMAINS = ["amendment", "flight", "reimbursement"] as const;
const LABELS = {
  amendment: "Amendments",
  flight: "Flights",
  reimbursement: "Reimbursements",
};
const validCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const count = (value: number | null | undefined) =>
  validCount(value) ? value.toLocaleString("en-GB") : "Unavailable";
const dayMs = 86_400_000;
function dateNumber(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) &&
    new Date(time).toISOString().slice(0, 10) === value
    ? time
    : null;
}
function pretty(
  value: number,
  options: Intl.DateTimeFormatOptions = {}
): string {
  // These are already London calendar dates, not UTC instants to reconvert to BST.
  return new Date(value).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    ...options,
    timeZone: "UTC",
  });
}
type Bucket = {
  key: string;
  label: string;
  shortLabel: string;
  received: number;
  completed: number;
  reprocessed: number;
};
function trendData(
  daily: StaffWorkDay[] | undefined,
  period: HqPortalPeriod
): { buckets: Bucket[]; monthly: boolean; start: number; end: number } | null {
  const start = dateNumber(period.rangeStart),
    end = dateNumber(period.rangeEnd);
  if (start === null || end === null || end <= start) return null;
  const days = (end - start) / dayMs;
  if (days > 366 || !Array.isArray(daily) || daily.length !== days) return null;
  const seen = new Set<string>();
  for (const row of daily) {
    const at = dateNumber(row.date);
    if (
      at === null ||
      at < start ||
      at >= end ||
      seen.has(row.date) ||
      !validCount(row.received) ||
      !validCount(row.completed) ||
      !validCount(row.reprocessed)
    )
      return null;
    seen.add(row.date);
  }
  const sorted = [...daily].sort((a, b) => a.date.localeCompare(b.date));
  const monthly = period.month === null || days > 31;
  const buckets = new Map<string, Bucket>();
  for (const row of sorted) {
    const at = dateNumber(row.date)!;
    const key = monthly ? row.date.slice(0, 7) : row.date;
    if (!buckets.has(key)) {
      const monthStart = dateNumber(`${row.date.slice(0, 7)}-01`)!;
      const nextMonth = new Date(monthStart);
      nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
      const partial =
        monthly && (start > monthStart || end < nextMonth.getTime());
      buckets.set(key, {
        key,
        label: monthly
          ? `${pretty(at, { day: undefined, month: "short" })}${partial ? " (partial month)" : ""}`
          : pretty(at),
        shortLabel: monthly
          ? `${pretty(at, { day: undefined, month: "short", year: undefined })}${partial ? "*" : ""}`
          : String(new Date(at).getUTCDate()),
        received: 0,
        completed: 0,
        reprocessed: 0,
      });
    }
    const bucket = buckets.get(key)!;
    bucket.received += row.received;
    bucket.completed += row.completed;
    bucket.reprocessed += row.reprocessed;
  }
  return { buckets: Array.from(buckets.values()), monthly, start, end };
}
function activityGap(row: StaffWorkSummary): string {
  if (!validCount(row.received) || !validCount(row.completed))
    return "Activity gap unavailable";
  const gap = row.received - row.completed;
  return gap > 0
    ? `More received than completed: ${count(gap)}`
    : gap < 0
      ? `More completed than received: ${count(-gap)}`
      : "Received and completed are equal";
}
const staffName = (row: StaffWorkStaffRow) =>
  row.actorId === null
    ? "Unknown actor (attribution unknown)"
    : row.actorName?.trim() || "Name unavailable";
const tableClass = "w-full min-w-[600px] text-left text-xs";
const cell = "p-2 align-top";

/** Read-only selected-period activity; does not create tasks or call providers. */
export function HqOperationalTrends({
  state,
  year,
  month,
}: HqOperationalTrendsProps) {
  let message: string | null = null;
  if (state?.isLoading) message = "Loading operational trends…";
  else if (
    state?.error ||
    state?.data?.section !== "workload" ||
    (year !== undefined &&
      (state.data.period.year !== year ||
        state.data.period.month !== (month ?? null)))
  ) {
    message = "Operational trends unavailable. Refresh overview to retry.";
  } else if (state.data.status !== "available") {
    message =
      state.data.reason === "PERIOD_NOT_STARTED"
        ? "Operational activity for this period has not started yet. Current queue data is unavailable for this selection."
        : "Operational trends unavailable. Refresh overview to retry.";
  }
  const result =
    !message &&
    state?.data?.status === "available" &&
    state.data.section === "workload"
      ? state.data
      : null;
  const work: Workload | null = result?.data ?? null;
  const trend = work && result ? trendData(work.daily, result.period) : null;
  const max = trend
    ? Math.max(
        0,
        ...trend.buckets.flatMap(row => [row.received, row.completed])
      )
    : 0;
  const staff = Array.isArray(work?.staff)
    ? [...work.staff]
        .sort(
          (a, b) =>
            staffName(a).localeCompare(staffName(b), "en-GB") ||
            (a.actorId ?? -1) - (b.actorId ?? -1)
        )
        .slice(0, 20)
    : null;
  const staffTotal =
    validCount(work?.staffTotal) && work.staffTotal >= (work.staff?.length ?? 0)
      ? work.staffTotal
      : null;
  return (
    <section
      aria-label="Operational trends"
      className="portal-panel min-w-0 mt-5 space-y-4 border-t border-border pt-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 max-sm:flex-col max-sm:items-start">
        <h3 className="text-base font-semibold">Operational trends</h3>
        <Link
          href="/super-admin?view=workload"
          className="rounded text-xs font-medium text-emerald-700 underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-[#25736F] dark:text-emerald-400"
        >
          Open full workload report
        </Link>
      </div>
      <p className="text-xs text-muted-foreground">
        Full report opens “Workload &amp; Productivity” on the Super Admin
        dashboard with its own date selection, initially this week; choose the
        dates there.
      </p>
      {message ? (
        <p
          className="text-sm text-muted-foreground"
          role={state?.isLoading ? "status" : undefined}
        >
          {message}
        </p>
      ) : work && result ? (
        <>
          {trend ? (
            <>
              <p className="text-xs font-medium">
                Activity: {pretty(trend.start)} to {pretty(trend.end - dayMs)}{" "}
                (London dates, inclusive)
              </p>
              <figure
                className="min-w-0 rounded-lg border border-border p-3"
                aria-label="Received versus completed activity"
              >
                <figcaption className="text-sm font-medium">
                  {trend.monthly ? "Monthly" : "Daily"} received vs completed ·
                  all work types
                </figcaption>
                <p className="mt-1 text-xs text-muted-foreground">
                  <span className="font-medium text-emerald-700 dark:text-emerald-400">
                    Received
                  </span>{" "}
                  ·{" "}
                  <span className="font-medium text-slate-600 dark:text-slate-300">
                    Completed / processed
                  </span>{" "}
                  · scale: 0 to {count(max)} requests
                </p>
                <div className="portal-table-scroll mt-3 overflow-x-auto">
                  <div
                    role="img"
                    aria-label={`Received and completed requests by ${trend.monthly ? "calendar month" : "London day"}; zero baseline, maximum ${max}. Exact counts in the table below.`}
                    className="flex h-40 items-end gap-2 border-b border-slate-400"
                    style={{
                      minWidth: `${Math.max(240, trend.buckets.length * 26)}px`,
                    }}
                  >
                    {trend.buckets.map(row => (
                      <div
                        key={row.key}
                        className="relative flex h-full min-w-0 flex-1 items-end justify-center gap-0.5"
                        data-bucket={row.key}
                      >
                        <div
                          className="w-2/5 max-w-5 rounded-t bg-emerald-600"
                          style={{
                            height: `${(row.received / (max || 1)) * 100}%`,
                          }}
                          data-series="received"
                          data-count={row.received}
                        />
                        <div
                          className="w-2/5 max-w-5 rounded-t bg-slate-500"
                          style={{
                            height: `${(row.completed / (max || 1)) * 100}%`,
                          }}
                          data-series="completed"
                          data-count={row.completed}
                        />
                      </div>
                    ))}
                  </div>
                  <div
                    className="mt-1 flex gap-2 text-center text-[10px] text-muted-foreground"
                    aria-hidden="true"
                    style={{
                      minWidth: `${Math.max(240, trend.buckets.length * 26)}px`,
                    }}
                  >
                    {trend.buckets.map(row => (
                      <span key={row.key} className="min-w-0 flex-1">
                        {row.shortLabel}
                      </span>
                    ))}
                  </div>
                </div>
                {trend.buckets.some(row =>
                  row.label.includes("partial month")
                ) && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    * Partial month: only the returned activity dates are
                    included.
                  </p>
                )}
                <details className="mt-3 text-xs">
                  <summary className="cursor-pointer font-medium">
                    View exact {trend.monthly ? "monthly" : "daily"} counts
                  </summary>
                  <div className="portal-table-scroll mt-2 max-h-64 overflow-auto">
                    <table className="w-full min-w-[390px] text-left text-xs">
                      <caption className="py-2 text-left">
                        {trend.monthly ? "Calendar-month" : "Daily"} activity
                        counts · London dates
                      </caption>
                      <thead>
                        <tr>
                          <th scope="col" className={cell}>
                            Period
                          </th>
                          <th scope="col" className={cell}>
                            Received
                          </th>
                          <th scope="col" className={cell}>
                            Completed / processed
                          </th>
                          <th scope="col" className={cell}>
                            Reprocessed (subset)
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {trend.buckets.map(row => (
                          <tr key={row.key} className="border-t">
                            <th scope="row" className={`${cell} font-normal`}>
                              {row.label}
                            </th>
                            <td className={cell}>{count(row.received)}</td>
                            <td className={cell}>{count(row.completed)}</td>
                            <td className={cell}>{count(row.reprocessed)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </figure>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Trend unavailable. Daily activity was not supplied completely for
              this period; current summaries remain below. Refresh overview to
              retry.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Received uses intake dates. Completed counts distinct requests per
            work type in the selected period, including older intake; daily
            counts use the recorded completion day. Reprocessed is a subset of
            completed, not additional work. Flights count requests, not tickets.
            Reimbursement completion means processed in PTS (scheduled), not
            payment or bank settlement.
          </p>
          <div className="portal-table-scroll overflow-x-auto rounded-lg border border-border">
            <table className={tableClass}>
              <caption className="p-3 text-left font-medium">
                Activity and queue age by work type
              </caption>
              <thead>
                <tr>
                  <th scope="col" className={cell}>
                    Work type
                  </th>
                  <th scope="col" className={cell}>
                    Received / completed in period
                  </th>
                  <th scope="col" className={cell}>
                    Activity gap
                  </th>
                  <th scope="col" className={cell}>
                    Oldest outstanding now
                  </th>
                  <th scope="col" className={cell}>
                    Median elapsed turnaround
                  </th>
                  <th scope="col" className={cell}>
                    Unassigned now
                  </th>
                </tr>
              </thead>
              <tbody>
                {DOMAINS.map(domain => {
                  const row = work.summaries.find(
                    item => item.domain === domain
                  );
                  return (
                    <tr key={domain} className="border-t">
                      <th scope="row" className={`${cell} font-medium`}>
                        {LABELS[domain]}
                      </th>
                      {row ? (
                        <>
                          <td className={cell}>
                            {count(row.received)} / {count(row.completed)}
                            <span className="mt-1 block text-muted-foreground">
                              Reprocessed: {count(row.reprocessed)} (included)
                            </span>
                          </td>
                          <td className={cell}>{activityGap(row)}</td>
                          <td className={cell}>
                            {validCount(row.oldestDays)
                              ? `${count(row.oldestDays)} ${row.oldestDays === 1 ? "day" : "days"}`
                              : "Unavailable"}
                          </td>
                          <td className={cell}>
                            {typeof row.medianTurnaroundHours === "number" &&
                            Number.isFinite(row.medianTurnaroundHours) &&
                            row.medianTurnaroundHours >= 0
                              ? `${row.medianTurnaroundHours.toLocaleString("en-GB", { maximumFractionDigits: 1 })} hours`
                              : "Unavailable"}
                            <span className="mt-1 block text-muted-foreground">
                              {count(row.turnaroundSampleCount)} dated
                              completion samples
                            </span>
                          </td>
                          <td className={cell}>
                            {domain === "flight"
                              ? "Unknown — not tracked"
                              : count(row.unassigned)}
                          </td>
                        </>
                      ) : (
                        <td colSpan={5} className={cell}>
                          Summary unavailable
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            Activity gaps compare intake and completions, not backlog change:
            reopened requests, rejections and incomplete history prevent that
            inference. Queue ages and unassigned counts describe current queues
            across all intake dates, not historical period-end queues. Oldest
            age is floored to whole days; unavailable ages are not zero. Median
            is elapsed intake-to-first-observed-reliable-completion time for
            dated samples, not staff hours or an SLA.
          </p>
          {!work.historyTrackingReady && (
            <p className="text-xs text-muted-foreground">
              Action history coverage is incomplete. Recorded activity is not a
              complete measure of work performed.
            </p>
          )}
          <details className="portal-panel min-w-0 rounded-lg border border-border p-3 text-xs">
            <summary className="cursor-pointer font-medium">
              Staff recorded activity ·{" "}
              {staff
                ? `${count(staff.length)} shown${staffTotal === null ? " · total unavailable" : ` of ${count(staffTotal)}`}`
                : "unavailable"}
            </summary>
            <p className="mt-2 text-muted-foreground">
              Alphabetical, at most 20 actors; not a productivity ranking or
              score. Completion actors do not show current assigned workload.
              Unknown attribution is retained. Reprocessed is a subset, and its
              actor can differ from the completion actor.
            </p>
            {staff ? (
              staff.length ? (
                <div className="portal-table-scroll mt-3 overflow-x-auto">
                  <table className={tableClass}>
                    <caption className="py-2 text-left">
                      Named recorded completions · selected activity period
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col" className={cell}>
                          Staff member
                        </th>
                        <th scope="col" className={cell}>
                          Amendments completed
                        </th>
                        <th scope="col" className={cell}>
                          Flights completed (requests)
                        </th>
                        <th scope="col" className={cell}>
                          Reimbursements processed in PTS (scheduled)
                        </th>
                        <th scope="col" className={cell}>
                          Reprocessed (subset)
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {staff.map((row, index) => (
                        <tr
                          key={`${row.actorId ?? "unknown"}-${index}`}
                          className="border-t"
                        >
                          <th scope="row" className={`${cell} font-medium`}>
                            {staffName(row)}
                          </th>
                          <td className={cell}>
                            {count(row.amendmentsCompleted)}
                          </td>
                          <td className={cell}>
                            {count(row.flightsCompleted)}
                          </td>
                          <td className={cell}>
                            {count(row.reimbursementsProcessed)}
                          </td>
                          <td className={cell}>{count(row.reprocessed)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="mt-2">
                  No recorded staff activity in the returned rows. This does not
                  establish that no work occurred.
                </p>
              )
            ) : (
              <p className="mt-2">
                Staff activity unavailable in this payload. Refresh overview to
                retry.
              </p>
            )}
            {staffTotal !== null && staff && staffTotal > staff.length && (
              <p className="mt-2 text-muted-foreground">
                Partial staff list: {count(staff.length)} of {count(staffTotal)}{" "}
                actors shown. Remaining actors are available in the full report.
              </p>
            )}
            <Link
              href="/super-admin?view=workload"
              className="mt-2 inline-block text-emerald-700 underline underline-offset-4 dark:text-emerald-400"
            >
              Open full workload report — Workload &amp; Productivity
            </Link>
          </details>
        </>
      ) : null}
    </section>
  );
}
export default HqOperationalTrends;
