import { useId, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Table2 } from "lucide-react";
import type { FinanceMonth, PortalFirstViewProps } from "./contracts";
import { londonMonth, money, MONTHS, numeric, validPeriod } from "./contracts";
import { IncomePerformance } from "./IncomePerformance";
import {
  control,
  panel,
  PanelHeader,
  ReadNotice,
  SourceBadge,
} from "./Primitives";

type Props = Pick<PortalFirstViewProps, "period" | "finance"> &
  Partial<Pick<PortalFirstViewProps, "targets" | "onEditIncomeTarget">>;
type IncomeRow = {
  month: number;
  name: string;
  source?: FinanceMonth;
  monthly: number | null;
  running: number | null;
};
const timestamp = (value: unknown) =>
  typeof value === "string" ? Date.parse(value) : NaN;
const calendarDate = (value: number) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
  }).format(new Date(value));

/** Validate only reporting windows here; all financial arithmetic belongs to the server. */
function validCutoff(
  value: unknown,
  year: number,
  month: number,
  asOf: number
) {
  const end = timestamp(value);
  if (!Number.isFinite(end) || end > asOf) return false;
  const lastIncluded = londonMonth(new Date(end - 1));
  return lastIncluded.year === year && lastIncluded.month === month;
}
function validStart(value: unknown, year: number, month: number) {
  const start = timestamp(value);
  if (!Number.isFinite(start)) return false;
  const calendar = londonMonth(new Date(start));
  return (
    calendar.year === year &&
    calendar.month === month &&
    calendarDate(start) === "1"
  );
}
function monthlyWindow(row: FinanceMonth, year: number, asOf: number) {
  const current = londonMonth(new Date(asOf));
  if (
    year > current.year ||
    (year === current.year && row.month > current.month)
  )
    return false;
  // Optional monthly bounds retain compatibility with older normalized fixtures.
  // A supplied null, invalid, or future cutoff is never treated as a valid period.
  if (row.from !== undefined && !validStart(row.from, year, row.month))
    return false;
  if (
    row.toExclusive !== undefined &&
    (!validCutoff(row.toExclusive, year, row.month, asOf) ||
      (row.from !== undefined &&
        timestamp(row.from) >= timestamp(row.toExclusive)))
  )
    return false;
  return true;
}
function runningTotals(
  row: FinanceMonth | undefined,
  year: number,
  asOf: number
) {
  const totals = row?.yearToDate;
  if (
    !row ||
    !totals ||
    !validStart(totals.from, year, 1) ||
    !validCutoff(totals.toExclusive, year, row.month, asOf) ||
    timestamp(totals.from) >= timestamp(totals.toExclusive) ||
    (row.toExclusive !== undefined &&
      timestamp(row.toExclusive) !== timestamp(totals.toExclusive))
  )
    return undefined;
  return totals;
}

export function IncomeSummary({
  period,
  finance,
  targets,
  onEditIncomeTarget,
}: Props) {
  const [measure, setMeasure] = useState<"monthly" | "running">("monthly");
  const [showTable, setShowTable] = useState(false);
  const dataId = useId();
  const weekly = period.mode === "week";
  const pending = !!(finance.loading || finance.refreshing);
  const candidate =
    !pending &&
    !finance.error &&
    validPeriod(period) &&
    finance.data?.year === period.year
      ? finance.data
      : undefined;
  const months = candidate?.months;
  const validMonths =
    Array.isArray(months) &&
    months.length === 12 &&
    months.every(
      row =>
        row &&
        typeof row === "object" &&
        Number.isInteger(row.month) &&
        row.month >= 1 &&
        row.month <= 12
    ) &&
    new Set(months.map(row => row.month)).size === 12;
  const asOf = timestamp(candidate?.asOf);
  const data = validMonths && Number.isFinite(asOf) ? candidate : undefined;
  const rows: IncomeRow[] = MONTHS.map((name, index) => {
    const month = index + 1;
    const raw = !weekly
      ? data?.months.find(row => row.month === month)
      : undefined;
    const source =
      raw && monthlyWindow(raw, period.year, asOf) ? raw : undefined;
    return {
      month,
      name: name.slice(0, 3),
      source,
      monthly: numeric(source?.incomeAfterVat),
      running: numeric(
        runningTotals(source, period.year, asOf)?.incomeAfterVat
      ),
    };
  });
  const selected = rows[period.month - 1]?.source;
  const totals = runningTotals(selected, period.year, asOf);
  const monthName = MONTHS[period.month - 1] ?? "Selected month";
  const amount = (value: unknown) =>
    weekly ? "Monthly view only" : pending ? "Loading…" : money(value);
  const hasChart = rows.some(row => row[measure] !== null);

  return (
    <section
      aria-label="Recorded JLT income"
      className={`${panel} overflow-hidden`}
    >
      <div className="p-5 sm:p-6">
        <PanelHeader
          eyebrow={`${period.year} · recorded income`}
          title="Recorded JLT income"
        >
          <SourceBadge>Income · not profit</SourceBadge>
        </PanelHeader>
        <dl className="min-w-0 mt-4 grid gap-4 sm:grid-cols-[1.3fr_1fr]">
          <div className="min-w-0 rounded-xl border border-teal-100 bg-teal-50/70 p-4">
            <dt className="text-xs font-medium text-teal-900">
              Year to date · through {monthName}
            </dt>
            <dd className="mt-2 break-words text-[clamp(1.5rem,2.6vw,2.25rem)] font-semibold leading-tight tracking-tight tabular-nums text-teal-950">
              {amount(totals?.incomeAfterVat)}
            </dd>
            <p className="mt-2 text-[11px] text-teal-800">
              Running total after GoCardless VAT
            </p>
          </div>
          <div className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <dt className="text-xs font-medium text-slate-600">
              {monthName} income
            </dt>
            <dd className="mt-2 break-words text-[clamp(1.5rem,2.6vw,2.25rem)] font-semibold leading-tight tracking-tight tabular-nums text-slate-900">
              {amount(selected?.incomeAfterVat)}
            </dd>
            <p className="mt-2 text-[11px] text-slate-500">
              Selected month · after GoCardless VAT
            </p>
          </div>
        </dl>
        <dl
          aria-label="Selected-month income breakdown"
          className="min-w-0 mt-4 grid gap-3 sm:grid-cols-2"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs max-sm:flex-col max-sm:items-start">
            <dt className="text-slate-500">{monthName} · GoCardless ex VAT</dt>
            <dd className="font-semibold tabular-nums text-slate-800">
              {amount(selected?.goCardlessExVat)}
            </dd>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs max-sm:flex-col max-sm:items-start">
            <dt className="text-slate-500">
              {monthName} · retained commission
            </dt>
            <dd className="font-semibold tabular-nums text-slate-800">
              {amount(selected?.remittance)}
            </dd>
          </div>
        </dl>
        <p className="mt-4 text-[11px] font-medium text-slate-600">
          Year-to-date breakdown
        </p>
        <dl
          aria-label="Year-to-date income breakdown"
          className="min-w-0 mt-2 grid gap-3 sm:grid-cols-2"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs max-sm:flex-col max-sm:items-start">
            <dt className="text-slate-500">GoCardless income · ex VAT</dt>
            <dd className="font-semibold tabular-nums text-slate-800">
              {amount(totals?.goCardlessExVat)}
            </dd>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs max-sm:flex-col max-sm:items-start">
            <dt className="text-slate-500">JLT retained commission</dt>
            <dd className="font-semibold tabular-nums text-slate-800">
              {amount(totals?.remittance)}
            </dd>
          </div>
        </dl>
        {!weekly &&
          numeric(totals?.goCardlessExVat) === null &&
          totals?.goCardlessNote && (
            <p role="status" className="mt-3 text-[11px] text-slate-600">
              Year-to-date GoCardless: {totals.goCardlessNote}
            </p>
          )}
        <IncomePerformance
          period={period}
          selected={selected}
          targets={targets}
          onEditIncomeTarget={onEditIncomeTarget}
        />
        <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
          Recorded GoCardless payments less VAT + recorded JLT commission share.
          Year-to-date GoCardless VAT removed: {amount(totals?.goCardlessVat)}.{" "}
          Retained commission uses remittance batch dates, not receipt dates.
        </p>
        {weekly ? (
          <p role="status" className="mt-4 text-xs text-slate-600">
            Income is available in monthly view only. Weekly income is not
            derived from monthly totals.
          </p>
        ) : (
          <ReadNotice
            state={{ ...finance, loading: pending, data }}
            label="Income"
          />
        )}
        <div className="mt-4 border-t border-slate-100 pt-4">
          <div className="portal-page-header flex flex-wrap items-center justify-between gap-3 max-sm:flex-col max-sm:items-start">
            <h3 className="text-xs font-semibold text-slate-700">
              Income trend
            </h3>
            <div className="portal-action-row flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Income trend measure"
                className="flex flex-wrap rounded-lg bg-[#E6F4F1] p-1"
              >
                {(
                  [
                    ["monthly", "Monthly income"],
                    ["running", "Running total"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={measure === key}
                    onClick={() => setMeasure(key)}
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${measure === key ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                aria-expanded={showTable}
                aria-controls={dataId}
                className={`${control} inline-flex items-center gap-1.5 !py-1.5 !text-xs`}
                onClick={() => setShowTable(!showTable)}
              >
                <Table2 size={13} aria-hidden="true" />
                View income data
              </button>
            </div>
          </div>
          {!showTable &&
            (hasChart ? (
              <figure
                className="mt-3"
                aria-label={`${period.year} ${measure === "monthly" ? "monthly income" : "running income total"} chart. Use View income data for exact amounts.`}
              >
                <div className="h-[180px] w-full" data-testid="income-chart">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <LineChart
                      data={rows}
                      margin={{ top: 12, right: 12, left: 0, bottom: 0 }}
                      accessibilityLayer
                    >
                      <CartesianGrid
                        stroke="#e2e8f0"
                        strokeDasharray="3 5"
                        vertical={false}
                      />
                      <XAxis
                        dataKey="name"
                        axisLine={false}
                        tickLine={false}
                        tick={{ fontSize: 10, fill: "#64748b" }}
                        interval="preserveStartEnd"
                      />
                      <YAxis
                        axisLine={false}
                        tickLine={false}
                        width={62}
                        tick={{ fontSize: 10, fill: "#94a3b8" }}
                        tickFormatter={value =>
                          `£${new Intl.NumberFormat("en-GB", { notation: "compact", maximumFractionDigits: 1 }).format(value)}`
                        }
                      />
                      <Tooltip
                        content={({ active, payload }) => {
                          const row = payload?.[0]?.payload as
                            | IncomeRow
                            | undefined;
                          if (!active || !row) return null;
                          const exact =
                            measure === "monthly"
                              ? row.source?.incomeAfterVat
                              : runningTotals(row.source, period.year, asOf)
                                  ?.incomeAfterVat;
                          return (
                            <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs shadow-sm">
                              <p className="font-medium text-slate-700">
                                {MONTHS[row.month - 1]}
                              </p>
                              <p className="mt-1 tabular-nums text-teal-800">
                                {measure === "monthly"
                                  ? "Monthly income"
                                  : "Running total"}
                                : {money(exact)}
                              </p>
                            </div>
                          );
                        }}
                      />
                      <Line
                        type="linear"
                        dataKey={measure}
                        name={
                          measure === "monthly"
                            ? "Monthly income"
                            : "Running total"
                        }
                        stroke="#0d9488"
                        strokeWidth={2}
                        connectNulls={false}
                        isAnimationActive={false}
                        dot={{ r: 3, fill: "#0d9488", strokeWidth: 0 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <figcaption className="mt-2 text-[11px] text-slate-500">
                  Gaps are unavailable, not zero. Lines do not bridge missing
                  months.
                </figcaption>
              </figure>
            ) : (
              <p
                role="status"
                className="py-6 text-center text-xs text-slate-500"
              >
                {weekly
                  ? "Monthly view only"
                  : pending
                    ? "Loading income trend…"
                    : measure === "running"
                      ? "No year-to-date total available. Monthly amounts may still be shown."
                      : "No recorded income values available to plot."}
              </p>
            ))}
          <div id={dataId} hidden={!showTable}>
            {showTable && (
              <div className="portal-table-scroll mt-3 overflow-x-auto rounded-lg border border-slate-200">
                <div className="portal-table-scroll min-w-0"><table className="w-full min-w-[620px] text-left text-xs">
                  <caption className="sr-only">
                    {period.year} recorded GBP income. Amounts are
                    server-provided; unavailable means unknown, not zero.
                    Running totals are year to date through each month.
                  </caption>
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      {[
                        "Month",
                        "GoCardless ex VAT",
                        "JLT share",
                        "Monthly income",
                        "Running total",
                      ].map(label => (
                        <th key={label} scope="col" className="p-3">
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(row => (
                      <tr
                        key={row.month}
                        className={`border-t border-slate-100 ${row.month === period.month ? "bg-teal-50/50" : ""}`}
                      >
                        <th scope="row" className="p-3 font-medium">
                          {MONTHS[row.month - 1]}
                        </th>
                        <td className="p-3 tabular-nums">
                          {amount(row.source?.goCardlessExVat)}
                        </td>
                        <td className="p-3 tabular-nums">
                          {amount(row.source?.remittance)}
                        </td>
                        <td className="p-3 tabular-nums">
                          {amount(row.source?.incomeAfterVat)}
                        </td>
                        <td className="p-3 tabular-nums">
                          {amount(
                            runningTotals(row.source, period.year, asOf)
                              ?.incomeAfterVat
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
              </div>
            )}
          </div>
        </div>
      </div>
      <footer className="space-y-1 border-t border-slate-100 bg-slate-50/70 px-5 py-3 text-[11px] leading-relaxed text-slate-500 sm:px-6">
        <p className="font-medium text-slate-600">
          Recorded GBP only · saved history may be incomplete
        </p>
        <p>
          Joining fees and memberships are collected through GoCardless. Saved
          payment history may be incomplete.
        </p>
        <p>
          Older payment dates may be import or delivery dates, not verified
          payout dates.
        </p>
        <p>Income, not profit. Missing values are unavailable, not zero.</p>
      </footer>
    </section>
  );
}
