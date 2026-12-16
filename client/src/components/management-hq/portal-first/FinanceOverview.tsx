import { useMemo, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ArrowDownRight,
  ArrowUpRight,
  CircleDashed,
  Table2,
} from "lucide-react";
import {
  hqHistoricalBaselineSchema,
  hqHistoryCellComparable,
  type HqHistoricalBaseline,
  type HqHistoryMetric,
} from "@shared/management-hq-history";
import type { PortalFirstViewProps } from "./contracts";
import { MONTHS, money, numeric } from "./contracts";
import { IncomeSummary } from "./IncomeSummary";
import { CostsSummary } from "./Costs";
import { BookingPerformance } from "./BookingPerformance";
import {
  control,
  panel,
  PanelHeader,
  ReadNotice,
  SourceBadge,
} from "./Primitives";

type Props = Pick<
  PortalFirstViewProps,
  | "period"
  | "finance"
  | "manual"
  | "targets"
  | "onEditIncomeTarget"
  | "costs"
  | "onEditCosts"
  | "additionalIncome"
  | "commercial"
  | "commercialBreakdown"
  | "onLoadCommercialBreakdown"
  | "now"
>;
const metrics: Record<HqHistoryMetric, string> = {
  grossSales: "Gross sales",
  grossProfit: "Booking gross profit",
  bookingCount: "Bookings",
};
const compact = (value: number) =>
  new Intl.NumberFormat("en-GB", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
function display(value: unknown, count = false) {
  return count &&
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
    ? value.toLocaleString("en-GB")
    : count
      ? "Unavailable"
      : money(value);
}
function nativeAmounts(values?: Array<{ currency: string; amount: string }>) {
  return values?.length
    ? values
        .map(
          value => `${value.currency} ${money(value.amount).replace("£", "")}`
        )
        .join(" · ")
    : undefined;
}
export function FinanceOverview({
  period,
  finance,
  manual,
  targets,
  onEditIncomeTarget,
  costs,
  onEditCosts,
  additionalIncome,
  commercial,
  commercialBreakdown,
  onLoadCommercialBreakdown,
  now,
}: Props) {
  const [basis, setBasis] = useState<"cash" | "commercial">("cash");
  const [table, setTable] = useState(false);
  const [metric, setMetric] = useState<HqHistoryMetric>("grossSales");
  const [visible, setVisible] = useState({
    goCardless: true,
    remittance: true,
  });
  const parsed = useMemo(
    () => hqHistoricalBaselineSchema.safeParse(manual.data),
    [manual.data]
  );
  const baseline =
    period.year === 2026 && !manual.error && parsed.success
      ? (parsed.data as HqHistoricalBaseline)
      : undefined;
  const financeData =
    !finance.error && finance.data?.year === period.year
      ? finance.data
      : undefined;
  const monthRows = financeData?.months ?? [];
  const uniqueMonths =
    monthRows.length === 12 &&
    new Set(monthRows.map(row => row.month)).size === 12 &&
    monthRows.every(
      row => Number.isInteger(row.month) && row.month >= 1 && row.month <= 12
    );
  const data = Array.from({ length: 12 }, (_, index) => {
    const month = index + 1;
    const cash = uniqueMonths
      ? monthRows.find(row => row.month === month)
      : undefined;
    const cell = baseline?.months.find(row => row.month === month)?.[metric];
    const entered =
      cell &&
      cell.value !== null &&
      !["missing", "withdrawn"].includes(cell.status);
    const value = entered ? cell.value : null;
    return {
      month,
      name: MONTHS[index].slice(0, 3),
      goCardless: numeric(cash?.goCardless),
      remittance: numeric(cash?.remittance),
      manual:
        metric === "bookingCount"
          ? typeof value === "number"
            ? value
            : null
          : numeric(value),
      rawGoCardless: cash?.goCardless ?? null,
      rawRemittance: cash?.remittance ?? null,
      rawManual: value,
      nativeRemittance: nativeAmounts(cash?.remittanceByCurrency),
      goCardlessNote: cash?.goCardlessNote,
      remittanceNote: cash?.remittanceNote,
      coverage: cash?.coverage.replaceAll("_", " ") ?? "unavailable",
      goCardlessCoverage:
        (cash?.goCardlessCoverage ?? cash?.coverage)?.replaceAll("_", " ") ??
        "unavailable",
      sourceCoverage:
        cash?.goCardlessCoverage && cash?.remittanceCoverage
          ? `Payouts: ${cash.goCardlessCoverage.replaceAll("_", " ")} · Remittance: ${cash.remittanceByCurrency?.length ? "original currencies; no combined GBP value" : cash.remittanceCoverage.replaceAll("_", " ")}`
          : (cash?.coverage.replaceAll("_", " ") ?? "unavailable"),
      manualCoverage: entered
        ? `${cell.status.replaceAll("_", " ")} · ${cell.coverage.replaceAll("_", " ")}`
        : "Not entered",
    };
  });
  const selected = data[period.month - 1];
  const weekly = period.mode === "week";
  const selectedManual = baseline?.months.find(
    row => row.month === period.month
  );
  const manualProfit =
    !weekly &&
    selectedManual?.grossProfit.value !== null &&
    selectedManual?.grossProfit.status !== "withdrawn"
      ? selectedManual?.grossProfit.value
      : null;
  const orbitProfit =
    !weekly &&
    !commercial?.error &&
    !commercial?.loading &&
    commercial?.data?.status === "available" &&
    commercial.data.selected.calendar !== "future" &&
    commercial.data.year === period.year &&
    commercial.data.month === period.month
      ? commercial.data.selected.totals.grossProfit
      : undefined;
  const hasManualProfit = manualProfit !== null && manualProfit !== undefined;
  const comparison =
    !weekly && financeData?.comparison?.month === period.month
      ? financeData.comparison
      : undefined;
  const hasCash = data.some(
    row => row.goCardless !== null || row.remittance !== null
  );
  const hasManual = data.some(row => row.manual !== null);
  const targetValue =
    targets.data?.year === period.year
      ? targets.data.months[period.month - 1]?.[metric]
      : null;
  const targetNumber =
    metric === "bookingCount"
      ? typeof targetValue === "number"
        ? targetValue
        : null
      : numeric(targetValue);
  return (
    <section aria-label="Financial understanding" className="space-y-5">
      <IncomeSummary
        period={period}
        finance={finance}
        targets={targets}
        onEditIncomeTarget={onEditIncomeTarget}
      />
      {additionalIncome}
      {costs && (
        <CostsSummary
          period={period}
          finance={finance}
          costs={costs}
          onEdit={onEditCosts}
        />
      )}
      <div className="min-w-0 grid gap-4 lg:grid-cols-3">
        <Headline
          label="GoCardless recorded payouts"
          value={
            weekly
              ? "Monthly view only"
              : finance.loading
                ? "Loading…"
                : display(selected.rawGoCardless)
          }
          source={financeData?.goCardlessSource ?? "Portal · payout records"}
          note={
            weekly
              ? "Weekly finance is not derived from monthly totals."
              : `${MONTHS[period.month - 1]} · ${selected.goCardlessNote ?? selected.goCardlessCoverage}`
          }
          change={comparison?.goCardlessChange}
          comparison={comparison?.label}
        />
        <Headline
          label="Remittance retained amount"
          value={
            weekly
              ? "Monthly view only"
              : finance.loading
                ? "Loading…"
                : (selected.nativeRemittance ?? display(selected.rawRemittance))
          }
          source="Portal · remittance"
          note={
            selected.nativeRemittance
              ? "Original currencies · not converted or combined"
              : (selected.remittanceNote ??
                "Dated by batch creation · separate from payouts")
          }
          change={comparison?.remittanceChange}
          comparison={comparison?.label}
        />
        <Headline
          label="Booking gross profit"
          value={display(
            hasManualProfit ? manualProfit : orbitProfit?.knownSum
          )}
          source={
            hasManualProfit
              ? "Manual 2026"
              : orbitProfit
                ? `Orbit · saved ${commercial?.data?.source?.stale ? "stale " : ""}values`
                : "Orbit · unavailable"
          }
          note={
            hasManualProfit
              ? `${selectedManual?.grossProfit.status.replaceAll("_", " ")} · ${selectedManual?.grossProfit.coverage.replaceAll("_", " ")}`
              : orbitProfit
                ? `Known profit on ${orbitProfit.coveredCount}/${orbitProfit.eligibleCount} confirmed source-eligible bookings · not JLT income`
                : "No saved manual profit or available Orbit profit for this month."
          }
          dark
        />
      </div>
      {period.year === 2026 && !weekly && (
        <section
          aria-label="Saved manual commercial results"
          className={`${panel} p-5 sm:p-6`}
        >
          <PanelHeader
            eyebrow="Manual 2026 · saved commercial results"
            title={`${MONTHS[period.month - 1]} performance`}
          >
            <SourceBadge>Not cash · not business profit</SourceBadge>
          </PanelHeader>
          <div className="min-w-0 mt-5 grid gap-5 md:grid-cols-3">
            {(["grossSales", "bookingCount", "grossProfit"] as const).map(
              key => {
                const cell = selectedManual?.[key];
                const previous = baseline?.months.find(
                  row => row.month === period.month - 1
                )?.[key];
                const target =
                  !targets.error && targets.data?.year === period.year
                    ? targets.data.months[period.month - 1]?.[key]
                    : null;
                const entered =
                  cell?.value !== null &&
                  cell?.value !== undefined &&
                  !["missing", "withdrawn"].includes(cell.status);
                const comparable =
                  entered && cell && hqHistoryCellComparable(key, cell);
                const targetGap =
                  comparable && target !== null && target !== undefined
                    ? exactGap(cell.value!, target, key === "bookingCount")
                    : null;
                const movement =
                  comparable &&
                  previous &&
                  hqHistoryCellComparable(key, previous)
                    ? exactGap(
                        cell.value!,
                        previous.value!,
                        key === "bookingCount"
                      )
                    : null;
                return (
                  <article
                    key={key}
                    className="portal-panel min-w-0 rounded-xl border border-slate-200 bg-stone-50/60 p-4"
                  >
                    <h3 className="text-xs font-medium text-slate-500">
                      {metrics[key]}
                    </h3>
                    <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">
                      {entered
                        ? display(cell!.value, key === "bookingCount")
                        : "Not entered"}
                    </p>
                    <p className="mt-2 text-[10px] text-slate-500">
                      {entered
                        ? `${cell!.status.replaceAll("_", " ")} · ${cell!.coverage.replaceAll("_", " ")}`
                        : manual.error
                          ? "Manual figures unavailable · retry independently"
                          : "Saved manual cell is blank"}
                    </p>
                    <div className="mt-4 space-y-2 border-t border-slate-200 pt-3 text-[11px]">
                      <p className="flex flex-wrap justify-between gap-1 text-slate-500 max-sm:flex-col max-sm:items-start">
                        <span>Monthly target</span>
                        <span className="font-medium tabular-nums text-slate-700">
                          {target === null || target === undefined
                            ? "Not set"
                            : display(target, key === "bookingCount")}
                        </span>
                      </p>
                      <p
                        className={
                          targetGap
                            ? targetGap.negative
                              ? "text-amber-800"
                              : "text-teal-800"
                            : "text-slate-400"
                        }
                      >
                        {targetGap
                          ? `${targetGap.formatted} ${targetGap.negative ? "below" : "above"} target · full month`
                          : entered && !comparable
                            ? "Target gap unavailable · partial or unconfirmed basis"
                            : "Target gap unavailable"}
                      </p>
                      <p
                        className={
                          movement
                            ? movement.negative
                              ? "text-amber-800"
                              : "text-teal-800"
                            : "text-slate-400"
                        }
                      >
                        {movement
                          ? `${movement.formatted} ${movement.negative ? "lower" : "higher"} vs ${MONTHS[period.month - 2]} · full months`
                          : "Previous-month movement unavailable"}
                      </p>
                    </div>
                  </article>
                );
              }
            )}
          </div>
        </section>
      )}
      <section
        className={`${panel} overflow-hidden`}
        aria-label="12 month financial trend"
      >
        <div className="p-5 sm:p-6">
          <PanelHeader
            eyebrow={`${period.year} · monthly view`}
            title="The financial picture"
          >
            <div
              className="flex rounded-lg bg-slate-100 p-1"
              role="group"
              aria-label="Chart source"
            >
              <button
                type="button"
                aria-pressed={basis === "cash"}
                onClick={() => setBasis("cash")}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold ${basis === "cash" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}
              >
                Portal records
              </button>
              <button
                type="button"
                aria-pressed={basis === "commercial"}
                onClick={() => setBasis("commercial")}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold ${basis === "commercial" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}
              >
                Manual 2026
              </button>
            </div>
          </PanelHeader>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 max-sm:flex-col max-sm:items-start">
            {basis === "cash" ? (
              <div
                className="flex flex-wrap gap-4"
                role="group"
                aria-label="Chart legend"
              >
                {(
                  [
                    {
                      key: "goCardless",
                      label: "GoCardless payouts",
                      color: "bg-teal-600",
                    },
                    {
                      key: "remittance",
                      label: "Remittance retained",
                      color: "bg-slate-800",
                    },
                  ] as const
                ).map(item => (
                  <button
                    type="button"
                    key={item.key}
                    aria-pressed={visible[item.key]}
                    onClick={() =>
                      setVisible(previous => ({
                        ...previous,
                        [item.key]: !previous[item.key],
                      }))
                    }
                    className={`inline-flex items-center gap-2 rounded px-1 py-1 text-xs focus-visible:ring-2 focus-visible:ring-teal-600 ${visible[item.key] ? "text-slate-700" : "text-slate-400 line-through"}`}
                  >
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full ${item.color}`}
                    />
                    {item.label}
                  </button>
                ))}
              </div>
            ) : (
              <label className="flex items-center gap-2 text-xs text-slate-600">
                Commercial measure
                <select
                  aria-label="Commercial chart measure"
                  value={metric}
                  onChange={event =>
                    setMetric(event.target.value as HqHistoryMetric)
                  }
                  className={`${control} !py-1.5 !text-xs`}
                >
                  {Object.entries(metrics).map(([key, label]) => (
                    <option value={key} key={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              type="button"
              aria-pressed={table}
              className={`${control} inline-flex items-center gap-1.5 !py-1.5 !text-xs`}
              onClick={() => setTable(!table)}
            >
              <Table2 size={13} aria-hidden="true" />
              {table ? "Show chart" : "View data table"}
            </button>
          </div>
          {basis === "cash" && (
            <ReadNotice
              state={{
                ...finance,
                data: financeData && uniqueMonths ? financeData : undefined,
              }}
              label="Finance"
            />
          )}
          {basis === "commercial" && period.year === 2026 && (
            <ReadNotice
              state={{ ...manual, data: baseline }}
              label="Manual 2026 figures"
            />
          )}
          {basis === "commercial" && period.year !== 2026 && (
            <p className="my-5 text-sm text-slate-500">
              Saved manual commercial history covers 2026 only. No figures are
              carried into {period.year}.
            </p>
          )}
          {table ? (
            <div className="portal-table-scroll mt-4 overflow-x-auto rounded-lg border border-slate-200">
              <div className="portal-table-scroll min-w-0"><table className="w-full min-w-[540px] text-left text-xs">
                <caption className="sr-only">
                  {period.year} monthly{" "}
                  {basis === "cash"
                    ? "payout and batch-dated remittance records"
                    : metrics[metric]}{" "}
                  data. Unavailable means unknown, not zero.
                </caption>
                <thead className="bg-slate-50 text-slate-500">
                  <tr>
                    <th scope="col" className="p-3">
                      Month
                    </th>
                    {basis === "cash" ? (
                      <>
                        <th scope="col" className="p-3">
                          GoCardless payouts
                        </th>
                        <th scope="col" className="p-3">
                          Remittance retained
                        </th>
                      </>
                    ) : (
                      <th scope="col" className="p-3">
                        {metrics[metric]} · Manual 2026
                      </th>
                    )}
                    <th scope="col" className="p-3">
                      Period coverage
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.map(row => (
                    <tr
                      key={row.month}
                      className={`border-t border-slate-100 ${row.month === period.month ? "bg-teal-50/50" : ""}`}
                    >
                      <th scope="row" className="p-3 font-medium">
                        {MONTHS[row.month - 1]}
                      </th>
                      {basis === "cash" ? (
                        <>
                          <td className="p-3 tabular-nums">
                            {display(row.rawGoCardless)}
                          </td>
                          <td className="p-3 tabular-nums">
                            {row.nativeRemittance ?? display(row.rawRemittance)}
                          </td>
                        </>
                      ) : (
                        <td className="p-3 tabular-nums">
                          {display(row.rawManual, metric === "bookingCount")}
                        </td>
                      )}
                      <td className="p-3 text-slate-500">
                        {basis === "cash"
                          ? row.sourceCoverage
                          : row.manualCoverage}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            </div>
          ) : (
            <figure
              className="mt-4"
              aria-label={`${period.year} twelve-month ${basis === "cash" ? "payout and remittance records" : "manual commercial"} chart. Use View data table for exact values.`}
            >
              <div
                className="relative h-[260px] w-full sm:h-[300px]"
                data-testid="finance-chart"
              >
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <ComposedChart
                    data={data}
                    margin={{ top: 20, right: 12, left: 0, bottom: 0 }}
                    accessibilityLayer
                  >
                    <defs>
                      <linearGradient
                        id="portal-cash-fill"
                        x1="0"
                        y1="0"
                        x2="0"
                        y2="1"
                      >
                        <stop
                          offset="0%"
                          stopColor="#0d9488"
                          stopOpacity={0.14}
                        />
                        <stop
                          offset="100%"
                          stopColor="#0d9488"
                          stopOpacity={0}
                        />
                      </linearGradient>
                    </defs>
                    <CartesianGrid
                      stroke="#e2e8f0"
                      strokeDasharray="3 5"
                      vertical={false}
                    />
                    <XAxis
                      dataKey="name"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fontSize: 11, fill: "#64748b" }}
                      interval="preserveStartEnd"
                    />
                    <YAxis
                      axisLine={false}
                      tickLine={false}
                      tick={{ fontSize: 10, fill: "#94a3b8" }}
                      tickFormatter={value =>
                        `${basis === "commercial" && metric === "bookingCount" ? "" : "£"}${compact(Number(value))}`
                      }
                      width={58}
                    />
                    <Tooltip
                      formatter={(value: number, name: string) => [
                        basis === "commercial" && metric === "bookingCount"
                          ? value.toLocaleString("en-GB")
                          : money(String(value)),
                        name,
                      ]}
                      contentStyle={{
                        borderRadius: 12,
                        border: "1px solid #e2e8f0",
                        fontSize: 12,
                      }}
                    />
                    {basis === "cash" && visible.goCardless && (
                      <Area
                        type="linear"
                        dataKey="goCardless"
                        name="GoCardless payouts"
                        stroke="#0d9488"
                        strokeWidth={3}
                        fill="url(#portal-cash-fill)"
                        connectNulls={false}
                        dot={{ r: 3, fill: "#0d9488", strokeWidth: 0 }}
                        isAnimationActive={false}
                      />
                    )}
                    {basis === "cash" && visible.remittance && (
                      <Line
                        type="linear"
                        dataKey="remittance"
                        name="Remittance retained"
                        stroke="#334155"
                        strokeWidth={2.5}
                        connectNulls={false}
                        dot={{ r: 3, fill: "#334155", strokeWidth: 0 }}
                        isAnimationActive={false}
                      />
                    )}
                    {basis === "commercial" && (
                      <Line
                        type="linear"
                        dataKey="manual"
                        name={`Manual 2026 · ${metrics[metric]}`}
                        stroke="#0d9488"
                        strokeWidth={3}
                        connectNulls={false}
                        dot={{ r: 4, fill: "#0d9488", strokeWidth: 0 }}
                        isAnimationActive={false}
                      />
                    )}
                  </ComposedChart>
                </ResponsiveContainer>
                {!(basis === "cash" ? hasCash : hasManual) && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <span className="rounded-lg border border-slate-200 bg-white/95 px-4 py-2 text-sm text-slate-500">
                      No verified monthly values to plot
                    </span>
                  </div>
                )}
              </div>
              <figcaption className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 max-sm:flex-col max-sm:items-start">
                <span>
                  Gaps are missing data, not zero. Lines never bridge missing
                  months.
                </span>
                <SourceBadge>
                  {basis === "cash"
                    ? (financeData?.sourceLabel ??
                      "Portal · payout & remittance records")
                    : "Manual 2026 · separate commercial series"}
                </SourceBadge>
              </figcaption>
            </figure>
          )}
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-slate-100 bg-slate-50/70 px-5 py-3 text-[11px] text-slate-500">
          {basis === "cash" && financeData?.recordedHistoryUnverified && (
            <span>
              Saved GBP history may be incomplete · shared with Super Admin.
            </span>
          )}
          <span>
            Payout records are not bank reconciliation. Remittance batch dates
            are not receipt dates.
          </span>
          <span>Manual costs are separate — this is not a P&L.</span>
          {basis === "cash" && financeData?.recordedHistoryUnverified && (
            <a
              href="/super-admin"
              className="font-medium text-teal-700 underline underline-offset-2"
            >
              Open Super Admin reports
            </a>
          )}
          {basis === "commercial" && targetNumber !== null && (
            <span>
              Selected month target:{" "}
              {display(targetValue, metric === "bookingCount")} · not an actual
            </span>
          )}
        </div>
      </section>
      {commercial && (
        <BookingPerformance
          period={period}
          commercial={commercial}
          targets={targets}
          breakdown={commercialBreakdown}
          onLoadBreakdown={onLoadCommercialBreakdown}
          now={now}
        />
      )}
      {financeData?.warnings.length ? (
        <details className="text-xs text-slate-500">
          <summary className="cursor-pointer">
            Record coverage notes ({financeData.warnings.length})
          </summary>
          <ul className="mt-2 list-disc space-y-1 pl-4">
            {financeData.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
function Headline({
  label,
  value,
  source,
  note,
  dark = false,
  change,
  comparison,
}: {
  label: string;
  value: string;
  source: string;
  note: string;
  dark?: boolean;
  change?: string | null;
  comparison?: string;
}) {
  const amount = numeric(change);
  return (
    <article
      className={`portal-panel min-w-0 rounded-2xl border p-5 sm:p-6 ${dark ? "border-[#B6DDD8] bg-white text-[#24343D]" : "border-[#DCE5E8] bg-white shadow-sm"}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2 max-sm:flex-col max-sm:items-start">
        <h2
          className={`text-xs font-medium ${dark ? "text-[#25736F]" : "text-[#52636D]"}`}
        >
          {label}
        </h2>
        <SourceBadge>{source}</SourceBadge>
      </div>
      <p className="mt-5 break-words text-[clamp(1.5rem,2.6vw,2.25rem)] font-semibold leading-tight tracking-tight tabular-nums">
        {value}
      </p>
      <p
        className={`mt-2 text-[11px] leading-relaxed ${dark ? "text-[#52636D]" : "text-[#52636D]"}`}
      >
        {note}
      </p>
      <div
        className={`mt-4 border-t pt-3 text-[11px] ${dark ? "border-[#DCE5E8] text-[#52636D]" : "border-[#DCE5E8] text-[#52636D]"}`}
      >
        {amount !== null && comparison ? (
          <span
            className={`inline-flex items-center gap-1 ${amount >= 0 ? "text-teal-700" : "text-amber-700"}`}
          >
            {amount >= 0 ? (
              <ArrowUpRight size={13} aria-hidden="true" />
            ) : (
              <ArrowDownRight size={13} aria-hidden="true" />
            )}
            {money(change)} · {comparison}
          </span>
        ) : (
          "Matched-period comparison unavailable"
        )}
      </div>
    </article>
  );
}

function exactGap(
  actual: string | number,
  target: string | number,
  isCount: boolean
): { negative: boolean; formatted: string } | null {
  try {
    const units = (value: string | number) => {
      if (isCount) {
        if (
          typeof value !== "number" ||
          !Number.isSafeInteger(value) ||
          value < 0
        )
          throw new Error();
        return BigInt(value);
      }
      if (
        typeof value !== "string" ||
        !/^-?(0|[1-9]\d{0,14})\.\d{2}$/.test(value)
      )
        throw new Error();
      return BigInt(value.replace(".", ""));
    };
    const delta = units(actual) - units(target),
      negative = delta < BigInt(0),
      absolute = negative ? -delta : delta;
    const whole = isCount ? absolute : absolute / BigInt(100);
    const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return {
      negative,
      formatted: isCount
        ? grouped
        : `£${grouped}.${String(absolute % BigInt(100)).padStart(2, "0")}`,
    };
  } catch {
    return null;
  }
}
