import { useId, useState } from "react";
import {
  incomeTargetProgress,
  hqIncomeComparisonSchema,
  type HqIncomeComparison,
} from "@shared/management-hq-income-performance";
import { hqTargetPersistedValuesSchema } from "@shared/management-hq-targets";
import type { FinanceMonth, PortalFirstViewProps } from "./contracts";
import { MONTHS, money } from "./contracts";
import { control } from "./Primitives";

type Props = Pick<PortalFirstViewProps, "period"> & {
  selected?: FinanceMonth;
  targets?: PortalFirstViewProps["targets"];
  onEditIncomeTarget?: () => void;
};
const decimal = /^-?(0|[1-9]\d{0,19})\.\d{2}$/;
const percent = (value: string | null | undefined) =>
  typeof value === "string" && decimal.test(value)
    ? `${value === "0.00" || value.startsWith("-") ? "" : "+"}${value}%`
    : "Percentage unavailable";
const tone = (value: string | null | undefined) =>
  !value || value === "0.00"
    ? "text-slate-600"
    : value.startsWith("-")
      ? "text-amber-800"
      : "text-teal-800";
const direction = (value: string) =>
  value === "0.00" ? "No change" : value.startsWith("-") ? "Lower" : "Higher";
function windowLabel(from: string, to: string) {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return `${format.format(new Date(from))} → ${format.format(new Date(to))} (exclusive)`;
}
const measures = [
  ["goCardlessExVat", "GoCardless ex VAT"],
  ["retainedCommission", "Retained commission"],
  ["incomeAfterVat", "JLT income"],
] as const;

/** Display exact shared analysis only; this component never derives income, VAT or a forecast. */
export function IncomePerformance({
  period,
  selected,
  targets,
  onEditIncomeTarget,
}: Props) {
  const [details, setDetails] = useState(false);
  const detailsId = useId();
  if (period.mode === "week") return null;
  const parsed = hqIncomeComparisonSchema.safeParse(selected?.incomeComparison);
  const comparison: HqIncomeComparison | undefined =
    parsed.success &&
    parsed.data.current.from === selected?.from &&
    parsed.data.current.toExclusive === selected?.toExclusive
      ? parsed.data
      : undefined;
  const targetPending = !!(targets?.loading || targets?.refreshing);
  const candidate =
    !targetPending && !targets?.error ? targets?.data : undefined;
  const plan =
    candidate?.year === period.year &&
    Array.isArray(candidate.months) &&
    candidate.months?.length === 12 &&
    (candidate.revision === null ||
      (Number.isSafeInteger(candidate.revision) && candidate.revision! > 0)) &&
    hqTargetPersistedValuesSchema.safeParse(candidate.annual).success &&
    candidate.months.every(
      row => hqTargetPersistedValuesSchema.safeParse(row).success
    )
      ? candidate
      : undefined;
  const target = plan?.months[period.month - 1]?.jltIncome;
  const progress = incomeTargetProgress(selected?.incomeAfterVat, target);
  const targetLabel = targetPending
    ? "Loading…"
    : !plan
      ? "Unavailable"
      : progress.target === null
        ? "Not set"
        : money(progress.target);
  // Only bounded numeric conversion for the decorative progress bar, never currency arithmetic.
  const bar =
    progress.achievedPercent === null
      ? null
      : Math.max(0, Math.min(100, Number(progress.achievedPercent)));
  if (!targets && !comparison) return null;
  return (
    <div
      aria-label="Income performance"
      className="min-w-0 mt-5 grid gap-4 border-t border-slate-100 pt-4 lg:grid-cols-2"
    >
      {targets && (
        <div
          className="min-w-0 rounded-xl bg-slate-50/80 p-4"
          aria-label="Monthly income target"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 max-sm:flex-col max-sm:items-start">
            <h3 className="text-xs font-semibold text-slate-700">
              {MONTHS[period.month - 1]} income target
            </h3>
            {onEditIncomeTarget && (
              <button
                type="button"
                className="rounded text-[11px] font-semibold text-teal-800 underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-[#25736F] disabled:text-slate-400"
                disabled={!plan || targetPending}
                onClick={onEditIncomeTarget}
              >
                Edit income target
              </button>
            )}
          </div>
          <dl className="min-w-0 mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <dt className="text-slate-500">Full-month target</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums text-slate-900">
                {targetLabel}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Target achieved</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums text-slate-900">
                {targetPending
                  ? "Loading…"
                  : progress.achievedPercent === null
                    ? "Unavailable"
                    : `${progress.achievedPercent}%`}
              </dd>
            </div>
          </dl>
          {bar !== null && (
            <div
              role="progressbar"
              aria-label="Monthly income target achieved"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={bar}
              aria-valuetext={`${progress.achievedPercent}% achieved`}
              className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-200"
            >
              <div
                className="h-full rounded-full bg-teal-600"
                style={{ width: `${bar}%` }}
              />
            </div>
          )}
          <p className="mt-3 text-xs font-medium text-slate-700">
            {targetPending
              ? "Reading the saved income target…"
              : !plan
                ? "Income target unavailable · gap not calculated."
                : progress.remaining === null
                  ? progress.target === null
                    ? "Set a target to track the gap."
                    : "Income unavailable · gap not calculated."
                  : progress.surplus !== null && progress.surplus !== "0.00"
                    ? `${money(progress.surplus)} above target`
                    : progress.remaining === "0.00"
                      ? "Target reached"
                      : `${money(progress.remaining)} remaining to target`}
          </p>
          <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
            {selected?.coverage === "partial_month"
              ? "Month-to-date actual vs full-month target · not a forecast."
              : "Recorded monthly income · after GoCardless VAT, not profit."}
          </p>
          {!!targets.error && targets.onRetry && (
            <button
              type="button"
              onClick={targets.onRetry}
              className={`${control} mt-2 !py-1 !text-[11px]`}
            >
              Retry income target
            </button>
          )}
        </div>
      )}
      {comparison && (
        <div
          className="min-w-0 rounded-xl border border-slate-200 p-4"
          aria-label="Income change explanation"
        >
          <h3 className="text-xs font-semibold text-slate-700">
            {comparison.basis === "matched_elapsed_time"
              ? "Vs last month · same elapsed time"
              : "Vs previous month · full months"}
          </h3>
          <p
            className={`mt-3 text-lg font-semibold tabular-nums ${tone(comparison.change.incomeAfterVat)}`}
          >
            {comparison.change.incomeAfterVat === null
              ? "Income change unavailable"
              : `${money(comparison.change.incomeAfterVat)} · ${percent(comparison.percent.incomeAfterVat)}`}
          </p>
          <dl className="mt-3 space-y-2 text-[11px]">
            {measures.slice(0, 2).map(([key, label]) => (
              <div key={key} className="flex flex-wrap justify-between gap-2 max-sm:flex-col max-sm:items-start">
                <dt className="text-slate-500">{label} change</dt>
                <dd
                  className={`font-semibold tabular-nums ${tone(comparison.change[key])}`}
                >
                  {comparison.change[key] === null
                    ? "Unavailable"
                    : `${money(comparison.change[key])} · ${percent(comparison.percent[key])}`}
                </dd>
              </div>
            ))}
          </dl>
          <button
            type="button"
            className="mt-3 rounded text-[11px] font-semibold text-teal-800 underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-[#25736F]"
            aria-expanded={details}
            aria-controls={detailsId}
            onClick={() => setDetails(!details)}
          >
            View comparison figures
          </button>
        </div>
      )}
      {comparison && details && (
        <div
          id={detailsId}
          className="portal-table-scroll min-w-0 overflow-x-auto rounded-xl border border-slate-200 lg:col-span-2"
        >
          <div className="portal-table-scroll min-w-0"><table className="w-full min-w-[600px] text-left text-xs">
            <caption className="p-3 text-left text-[11px] leading-relaxed text-slate-500">
              Recorded GBP income ·{" "}
              {comparison.basis === "matched_elapsed_time"
                ? "equal elapsed time"
                : "complete calendar months"}
              .<br />
              Selected:{" "}
              {windowLabel(
                comparison.current.from,
                comparison.current.toExclusive
              )}
              <br />
              Previous:{" "}
              {windowLabel(
                comparison.previous.from,
                comparison.previous.toExclusive
              )}
              . All times London. Percentage unavailable when the previous value
              is zero or negative.
            </caption>
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                {[
                  "Income source",
                  "Selected period",
                  "Previous period",
                  "Change",
                  "% change",
                ].map(label => (
                  <th scope="col" key={label} className="p-3 font-medium">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {measures.map(([key, label]) => (
                <tr key={key} className="border-t border-slate-100">
                  <th scope="row" className="p-3 font-medium">
                    {label}
                  </th>
                  <td className="p-3 tabular-nums">
                    {money(comparison.current.values[key])}
                  </td>
                  <td className="p-3 tabular-nums">
                    {money(comparison.previous.values[key])}
                  </td>
                  <td
                    className={`p-3 tabular-nums ${tone(comparison.change[key])}`}
                  >
                    {comparison.change[key] === null
                      ? "Unavailable"
                      : `${money(comparison.change[key])} · ${direction(comparison.change[key]!)}`}
                  </td>
                  <td className="p-3 tabular-nums">
                    {percent(comparison.percent[key])}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </div>
      )}
    </div>
  );
}
