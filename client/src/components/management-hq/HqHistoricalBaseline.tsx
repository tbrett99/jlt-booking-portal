import { useEffect, useRef, useState } from "react";
import {
  HQ_HISTORY_METRICS,
  HQ_HISTORY_DEFINITIONS,
  editableHqHistoryMonths,
  hqHistoryClientSaveSchema,
  hqHistorySubtotals,
  type HqHistoricalBaseline as Baseline,
  type HqHistoricalBaselineSave,
  type HqHistoryMetric,
  type HqHistoryPage,
} from "@shared/management-hq-history";
import { Button } from "@/components/ui/button";

export const HQ_HISTORY_LABELS: Record<HqHistoryMetric, string> = {
  grossSales: "Gross sales (£)",
  bookingCount: "Active bookings",
  grossProfit: "Booking gross profit (£)",
};
export const HQ_HISTORY_MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
type EditableCell = HqHistoricalBaselineSave["months"][number][HqHistoryMetric];
export type HqHistoryCellDraft = Omit<EditableCell, "value"> & {
  value: string;
};
export type HqHistoryDraftMonth = { month: number } & Record<
  HqHistoryMetric,
  HqHistoryCellDraft
>;
export function hqHistoryDraft(baseline: Baseline): HqHistoryDraftMonth[] {
  return editableHqHistoryMonths(baseline.months).map(month => ({
    month: month.month,
    ...Object.fromEntries(
      HQ_HISTORY_METRICS.map(metric => [
        metric,
        {
          ...month[metric],
          value:
            month[metric].value === null ? "" : String(month[metric].value),
        },
      ])
    ),
  })) as HqHistoryDraftMonth[];
}

/** Exact string normalization: validate comma grouping before removal; never round money. */
function normalizedValue(
  metric: HqHistoryMetric,
  raw: string
): string | number | null {
  const text = raw.trim();
  if (!text) return null;
  const integer = "(?:0|[1-9]\\d*|[1-9]\\d{0,2}(?:,\\d{3})+)";
  if (metric === "bookingCount") {
    if (!new RegExp(`^${integer}$`).test(text)) throw new Error();
    const value = Number(text.replaceAll(",", ""));
    if (!Number.isSafeInteger(value)) throw new Error();
    return value;
  }
  const match = text.match(
    new RegExp(`^(-?)£?(${integer})(?:\\.(\\d{1,2}))?$`)
  );
  if (!match || (metric === "grossSales" && match[1])) throw new Error();
  const whole = match[2].replaceAll(",", "");
  if (whole.length > 15) throw new Error();
  const value = `${match[1]}${whole}.${(match[3] ?? "").padEnd(2, "0")}`;
  return value === "-0.00" ? "0.00" : value;
}

export function parseHqHistoryDraft(
  months: HqHistoryDraftMonth[],
  baseline: Baseline
): HqHistoricalBaselineSave["months"] | null {
  const original = editableHqHistoryMonths(baseline.months);
  try {
    return months.map((month, index) => ({
      month: month.month,
      ...Object.fromEntries(
        HQ_HISTORY_METRICS.map(metric => {
          const cell = original[index][metric];
          const value = normalizedValue(metric, month[metric].value);
          // Formatting-only edits, blank untouched cells, and all other unchanged cells
          // keep their exact editable metadata, including provisional/partial legacy data.
          if (value === cell.value) return [metric, cell];
          if (value === null)
            return [
              metric,
              {
                ...cell,
                value: null,
                status: "withdrawn",
                coverage: "missing",
                coveredFrom: null,
                coveredToExclusive: null,
              },
            ];
          return [
            metric,
            {
              value,
              status: "user_confirmed",
              coverage: "full_month",
              coveredFrom: null,
              coveredToExclusive: null,
              definitionVersion: HQ_HISTORY_DEFINITIONS[metric],
              source: "manual_legacy",
              sourceReference: "Manually entered 2026 figures",
              note: "",
            },
          ];
        })
      ),
    })) as HqHistoricalBaselineSave["months"];
  } catch {
    return null;
  }
}
const numericErrors: Record<HqHistoryMetric, string> = {
  grossSales: "Gross sales: enter a non-negative amount with up to 2 decimals.",
  bookingCount: "Active bookings: enter a whole non-negative number.",
  grossProfit:
    "Booking gross profit: enter an amount with up to 2 decimals (negative is OK).",
};
export interface HqHistoricalBaselineProps {
  baseline: Baseline;
  /** Keyed remount isolates authority changes and abandons in-flight responses. No actor is sent by the editor. */
  actorId: number;
  authorityKey?: string;
  saving?: boolean;
  onSave: (input: HqHistoricalBaselineSave) => Promise<Baseline>;
  onReload: () => Promise<Baseline>;
  history?: HqHistoryPage | null;
  historyLoading?: boolean;
  historyError?: boolean;
  onHistory?: (page: number) => void;
}
export function HqHistoricalBaseline(props: HqHistoricalBaselineProps) {
  return (
    <HistoricalEditor
      key={`${props.actorId}:${props.authorityKey ?? ""}`}
      {...props}
    />
  );
}
function HistoricalEditor({
  baseline: initial,
  saving = false,
  onSave,
  onReload,
  history,
  historyLoading,
  historyError,
  onHistory,
}: HqHistoricalBaselineProps) {
  const [baseline, setBaseline] = useState(initial);
  const [months, setMonths] = useState(() => hqHistoryDraft(initial));
  const [monthIndex, setMonthIndex] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const lock = useRef(false),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // Refetches never replace a draft. Only explicit reload or a successful save does.
  const parsedMonths = parseHqHistoryDraft(months, baseline);
  const parsed = parsedMonths
    ? hqHistoryClientSaveSchema.safeParse({
        year: 2026,
        expectedRevision: baseline.revision,
        months: parsedMonths,
        reason: "Updated manual 2026 monthly figures",
      })
    : null;
  const dirty = parsedMonths
    ? JSON.stringify(parsedMonths) !==
      JSON.stringify(editableHqHistoryMonths(baseline.months))
    : JSON.stringify(months) !== JSON.stringify(hqHistoryDraft(baseline));
  const errors = months.flatMap((month, index) =>
    HQ_HISTORY_METRICS.flatMap(metric => {
      try {
        normalizedValue(metric, month[metric].value);
        return [];
      } catch {
        return [{ index, metric, message: numericErrors[metric] }];
      }
    })
  );
  const disabled = saving || busy;
  const selected = months[monthIndex];
  const reset = (next: Baseline) => {
    setBaseline(next);
    setMonths(hqHistoryDraft(next));
    setConflict(false);
  };
  async function save() {
    if (lock.current || disabled || !dirty || conflict || !parsed?.success)
      return;
    lock.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const next = await onSave(parsed.data);
      if (alive.current) {
        reset(next);
        setMessage("Figures saved.");
      }
    } catch (error) {
      if (!alive.current) return;
      const code = (error as { code?: string; data?: { code?: string } })?.code;
      if (
        code === "REVISION_CONFLICT" ||
        code === "CONFLICT" ||
        (error as { data?: { code?: string } })?.data?.code === "CONFLICT"
      ) {
        setConflict(true);
        setMessage(
          "The saved figures changed. Your draft is retained and has not overwritten it. Reload saved figures before saving again."
        );
      } else {
        setMessage(
          "Figures could not be saved. Your draft is retained. Please try again."
        );
      }
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function reload() {
    if (lock.current || disabled) return;
    lock.current = true;
    setBusy(true);
    try {
      const next = await onReload();
      if (alive.current) {
        reset(next);
        setMessage("Saved figures loaded. The previous draft was discarded.");
      }
    } catch {
      if (alive.current)
        setMessage(
          "Saved figures could not be reloaded. Your draft is retained."
        );
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const subtotal = hqHistorySubtotals(baseline);
  const control =
    "w-full rounded border border-border bg-background p-2 text-sm";
  return (
    <form
      className="portal-page space-y-4"
      aria-label="Your 2026 figures"
      onSubmit={event => {
        event.preventDefault();
        void save();
      }}
    >
      <header className="portal-page-header space-y-1">
        <h3 className="font-semibold">Your 2026 figures</h3>
        <p className="text-sm text-muted-foreground">
          Enter monthly totals. Leave unknown figures blank. These figures stay
          separate from Orbit.
        </p>
      </header>
      <label className="block text-sm">
        Month
        <select
          className={control}
          aria-label="Edit baseline month"
          value={monthIndex}
          disabled={disabled}
          onChange={event => setMonthIndex(Number(event.target.value))}
        >
          {HQ_HISTORY_MONTH_NAMES.map((name, index) => (
            <option key={name} value={index}>
              {name} 2026
            </option>
          ))}
        </select>
      </label>
      <fieldset disabled={disabled} className="portal-form-grid grid-cols-1 min-w-0 grid gap-3 sm:grid-cols-3">
        <legend className="sr-only">
          {HQ_HISTORY_MONTH_NAMES[monthIndex]} figures
        </legend>
        {HQ_HISTORY_METRICS.map(metric => {
          const error = errors.find(
            item => item.index === monthIndex && item.metric === metric
          );
          return (
            <label key={metric} className="space-y-1 text-sm">
              <span className="block">{HQ_HISTORY_LABELS[metric]}</span>
              <input
                className={control}
                aria-label={HQ_HISTORY_LABELS[metric]}
                aria-invalid={!!error}
                aria-describedby={error ? `${metric}-error` : undefined}
                type="text"
                inputMode={metric === "bookingCount" ? "numeric" : "decimal"}
                placeholder="Unknown"
                value={selected[metric].value}
                disabled={disabled}
                onChange={event => {
                  const value = event.target.value;
                  setMonths(previous =>
                    previous.map((month, index) =>
                      index === monthIndex
                        ? { ...month, [metric]: { ...month[metric], value } }
                        : month
                    )
                  );
                  setMessage(null);
                }}
              />
              {error && (
                <span
                  id={`${metric}-error`}
                  role="status"
                  className="block text-xs text-destructive"
                >
                  {error.message}
                </span>
              )}
            </label>
          );
        })}
      </fieldset>
      {errors
        .filter(error => error.index !== monthIndex)
        .map(error => (
          <p
            key={`${error.index}-${error.metric}`}
            role="status"
            className="text-sm text-destructive"
          >
            {HQ_HISTORY_MONTH_NAMES[error.index]}: {error.message}
          </p>
        ))}
      {dirty && parsed && !parsed.success && errors.length === 0 && (
        <p role="status" className="text-sm">
          These figures could not be prepared for saving. Your draft is
          retained. Try reloading the saved figures.
        </p>
      )}
      {message && (
        <p
          role={conflict || message.includes("could not") ? "alert" : "status"}
          className="text-sm"
        >
          {message}
        </p>
      )}
      <div className="portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
        <Button
          type="submit"
          aria-busy={disabled}
          disabled={disabled || !dirty || !parsed?.success || conflict}
        >
          Save figures
        </Button>
        {(dirty || conflict) && (
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={() => void reload()}
          >
            Reload saved figures (discard draft)
          </Button>
        )}
      </div>
      <section
        aria-label="Saved manual subtotals"
        className="portal-panel min-w-0 rounded border p-3 text-sm"
      >
        <h4 className="font-medium">Saved entered-month subtotals</h4>
        {HQ_HISTORY_METRICS.map(metric => (
          <p key={metric}>
            {HQ_HISTORY_LABELS[metric]}:{" "}
            {subtotal[metric].total ?? "Not entered"} ·{" "}
            {subtotal[metric].enteredMonths} of 12 months
          </p>
        ))}
      </section>
      <Button
        type="button"
        variant="ghost"
        aria-expanded={showHistory}
        onClick={() => {
          const next = !showHistory;
          setShowHistory(next);
          if (next) onHistory?.(1);
        }}
      >
        Change history
      </Button>
      {showHistory && (
        <section aria-label="Change history" className="space-y-2 text-sm">
          {historyLoading ? (
            <p role="status">Loading change history…</p>
          ) : historyError ? (
            <p role="alert">
              Change history is unavailable. Your draft is retained.
            </p>
          ) : history ? (
            <>
              <ol>
                {history.entries.map(entry => (
                  <li key={entry.revision} className="rounded border p-3">
                    <p>
                      Revision {entry.revision} · Actor ID {entry.updatedBy} ·{" "}
                      {entry.updatedAt} (UTC)
                    </p>
                    <p>{entry.reason}</p>
                    <details>
                      <summary>View monthly snapshot</summary>
                      {entry.months.map(month => (
                        <p key={month.month}>
                          {HQ_HISTORY_MONTH_NAMES[month.month - 1]}:{" "}
                          {HQ_HISTORY_METRICS.map(
                            metric =>
                              `${HQ_HISTORY_LABELS[metric]} ${month[metric].value ?? "unknown"} (${month[metric].status.replaceAll("_", " ")}, ${month[metric].coverage.replaceAll("_", " ")}; ${month[metric].sourceReference || "no reference"})`
                          ).join(" · ")}
                        </p>
                      ))}
                    </details>
                  </li>
                ))}
              </ol>
              {history.entries.length === 0 && <p>No saved changes.</p>}
              <div className="portal-action-row flex gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                <Button
                  type="button"
                  variant="outline"
                  disabled={history.page <= 1}
                  onClick={() => onHistory?.(history.page - 1)}
                >
                  Newer revisions
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!history.hasMore}
                  onClick={() => onHistory?.(history.page + 1)}
                >
                  Older revisions
                </Button>
              </div>
            </>
          ) : (
            <p>History has not been loaded.</p>
          )}
        </section>
      )}
    </form>
  );
}
