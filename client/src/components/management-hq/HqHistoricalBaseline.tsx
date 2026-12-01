import { useEffect, useRef, useState } from "react";
import {
  HQ_HISTORY_METRICS,
  HQ_HISTORY_DEFINITIONS,
  HQ_HISTORY_DEFINITION_LABELS,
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
/** UI normalization is exact string manipulation. Scientific notation, rounding, and floating money are never accepted. */
export function parseHqHistoryDraft(
  months: HqHistoryDraftMonth[],
  baseline: Baseline
): HqHistoricalBaselineSave["months"] | null {
  try {
    return months.map((month, index) => ({
      month: month.month,
      ...Object.fromEntries(
        HQ_HISTORY_METRICS.map(metric => {
          const cell = month[metric],
            text = cell.value.trim();
          if (text === "") {
            const withdrawn =
              baseline.months[index][metric].value !== null ||
              cell.status === "withdrawn";
            return [
              metric,
              withdrawn
                ? {
                    ...cell,
                    value: null,
                    status: "withdrawn",
                    coverage: "missing",
                    coveredFrom: null,
                    coveredToExclusive: null,
                  }
                : editableHqHistoryMonths(baseline.months)[index][metric],
            ];
          }
          let value: string | number;
          if (metric === "bookingCount") {
            if (
              !/^(0|[1-9]\d*)$/.test(text) ||
              !Number.isSafeInteger(Number(text))
            )
              throw new Error();
            value = Number(text);
          } else {
            if (
              !(
                metric === "grossProfit"
                  ? /^-?(0|[1-9]\d*)(?:\.\d{1,2})?$/
                  : /^(0|[1-9]\d*)(?:\.\d{1,2})?$/
              ).test(text)
            )
              throw new Error();
            const [whole, fraction = ""] = text.split(".");
            value = `${whole}.${fraction.padEnd(2, "0")}`;
            if (value === "-0.00") value = "0.00";
          }
          return [metric, { ...cell, value }];
        })
      ),
    })) as HqHistoricalBaselineSave["months"];
  } catch {
    return null;
  }
}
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
  const [reason, setReason] = useState("");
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
  // Incoming refetches (including comparison fetches) never reset an in-progress draft.
  // Explicit reload is the only way to discard it; persisted saves survive unmount via the parent query.
  const parsedMonths = parseHqHistoryDraft(months, baseline);
  const parsed = parsedMonths
    ? hqHistoryClientSaveSchema.safeParse({
        year: 2026,
        expectedRevision: baseline.revision,
        months: parsedMonths,
        reason,
      })
    : null;
  const dirty =
    JSON.stringify(months) !== JSON.stringify(hqHistoryDraft(baseline));
  const disabled = saving || busy;
  const selected = months[monthIndex];
  const setCell = (
    metric: HqHistoryMetric,
    patch: Partial<HqHistoryCellDraft>
  ) => {
    setMonths(previous =>
      previous.map((month, index) =>
        index === monthIndex
          ? { ...month, [metric]: { ...month[metric], ...patch } }
          : month
      )
    );
    setMessage(null);
  };
  const setShared = (
    patch: (
      metric: HqHistoryMetric,
      cell: HqHistoryCellDraft
    ) => Partial<HqHistoryCellDraft>
  ) => {
    setMonths(previous =>
      previous.map((month, index) =>
        index === monthIndex
          ? {
              ...month,
              ...Object.fromEntries(
                HQ_HISTORY_METRICS.map(metric => [
                  metric,
                  { ...month[metric], ...patch(metric, month[metric]) },
                ])
              ),
            }
          : month
      )
    );
    setMessage(null);
  };
  const active = HQ_HISTORY_METRICS.filter(
    metric => selected[metric].value.trim() !== ""
  );
  const common = <K extends keyof HqHistoryCellDraft>(
    key: K,
    fallback: HqHistoryCellDraft[K]
  ): HqHistoryCellDraft[K] => {
    const keys = active.length ? active : [...HQ_HISTORY_METRICS];
    const value = selected[keys[0]][key];
    return keys.every(metric => selected[metric][key] === value)
      ? value
      : fallback;
  };
  const reset = (next: Baseline) => {
    setBaseline(next);
    setMonths(hqHistoryDraft(next));
    setReason("");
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
        setMessage(`Manual baseline saved as revision ${next.revision}.`);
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
          "The saved baseline changed. Your draft is retained and has not overwritten it. Reload saved baseline before saving again."
        );
      } else
        setMessage(
          "Baseline could not be saved. Your draft is retained. Check access or connection and try again."
        );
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
        setMessage("Saved baseline loaded. The previous draft was discarded.");
      }
    } catch {
      if (alive.current)
        setMessage(
          "Saved baseline could not be reloaded. Your draft is retained."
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
      className="space-y-4"
      aria-label="2026 manual historical baseline"
      onSubmit={event => {
        event.preventDefault();
        void save();
      }}
    >
      <header className="space-y-1">
        <h3 className="font-semibold">
          2026 historical baseline · manual · company · GBP
        </h3>
        <p className="text-sm text-muted-foreground">
          {baseline.revision === null
            ? "No saved baseline"
            : `Saved revision ${baseline.revision}`}{" "}
          · Blank means missing, not zero. User confirmed means user-attested,
          not Orbit verified or independently audited.
        </p>
        <p className="text-xs text-muted-foreground">
          Kept separate from Orbit actuals and targets. Never added to
          overlapping months, used as an automatic fallback, or turned into
          weekly bookings. Booking gross profit is not company income.
        </p>
      </header>
      <label className="block text-sm">
        Edit month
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
      <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-3">
        <legend className="sr-only">
          {HQ_HISTORY_MONTH_NAMES[monthIndex]} baseline values
        </legend>
        {HQ_HISTORY_METRICS.map(metric => (
          <label key={metric} className="space-y-1 text-sm">
            <span className="block">{HQ_HISTORY_LABELS[metric]}</span>
            <input
              className={control}
              aria-label={HQ_HISTORY_LABELS[metric]}
              type="text"
              inputMode={metric === "bookingCount" ? "numeric" : "decimal"}
              placeholder="Missing"
              value={selected[metric].value}
              onChange={event => {
                const cell = selected[metric],
                  entered = event.target.value.trim() !== "";
                setCell(metric, {
                  value: event.target.value,
                  ...(entered &&
                  (cell.status === "missing" || cell.status === "withdrawn")
                    ? {
                        status: "provisional",
                        coverage:
                          cell.coverage === "missing"
                            ? "unknown"
                            : cell.coverage,
                      }
                    : {}),
                });
              }}
            />
            <span className="block text-xs text-muted-foreground">
              {selected[metric].value.trim()
                ? `${selected[metric].status.replaceAll("_", " ")} · ${selected[metric].coverage.replaceAll("_", " ")} · ${selected[metric].definitionVersion === "basis_unknown" ? "basis unknown" : "matching definition attested"}`
                : baseline.months[monthIndex][metric].value !== null
                  ? "Will be withdrawn on save"
                  : "Missing"}
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-medium">
          Settings for this month’s entered values
        </legend>
        <label className="text-sm sm:col-span-2">
          Source reference
          <input
            aria-label="Month source reference"
            className={control}
            value={common("sourceReference", "")}
            maxLength={200}
            placeholder="Legacy report, sheet and month (no secrets)"
            onChange={event =>
              setShared(() => ({ sourceReference: event.target.value }))
            }
          />
        </label>
        <label className="text-sm">
          Confirmation
          <select
            aria-label="Month confirmation"
            className={control}
            value={common("status", "missing")}
            onChange={event =>
              setShared(() => ({
                status: event.target.value as HqHistoryCellDraft["status"],
              }))
            }
          >
            <option value="missing" disabled>
              Choose / mixed
            </option>
            <option value="provisional">Provisional</option>
            <option value="user_confirmed">
              User confirmed (not Orbit verified)
            </option>
          </select>
        </label>
        <label className="text-sm">
          Monthly coverage
          <select
            aria-label="Month coverage"
            className={control}
            value={common("coverage", "missing")}
            onChange={event =>
              setShared(() => ({
                coverage: event.target.value as HqHistoryCellDraft["coverage"],
                coveredFrom: null,
                coveredToExclusive: null,
              }))
            }
          >
            <option value="missing" disabled>
              Choose / mixed
            </option>
            <option value="unknown">Unknown</option>
            <option value="partial_month">Partial month</option>
            <option value="full_month">Full month attested</option>
          </select>
        </label>
        <label className="text-sm sm:col-span-2">
          Definition basis
          <select
            aria-label="Month definition basis"
            className={control}
            value={
              active.every(
                metric =>
                  selected[metric].definitionVersion ===
                  HQ_HISTORY_DEFINITIONS[metric]
              ) && active.length > 0
                ? "match"
                : "basis_unknown"
            }
            onChange={event =>
              setShared(metric => ({
                definitionVersion:
                  event.target.value === "match"
                    ? HQ_HISTORY_DEFINITIONS[metric]
                    : "basis_unknown",
              }))
            }
          >
            <option value="basis_unknown">
              Unknown / legacy basis — not comparable
            </option>
            <option value="match">
              I attest these match the reporting definitions below
            </option>
          </select>
        </label>
      </fieldset>
      <details className="rounded border p-3 text-sm">
        <summary className="cursor-pointer">
          Definitions and per-metric exceptions
        </summary>
        <div className="mt-3 space-y-4">
          {HQ_HISTORY_METRICS.map(metric => (
            <fieldset
              disabled={disabled}
              key={metric}
              className="space-y-2 border-t pt-2"
            >
              <legend className="font-medium">
                {HQ_HISTORY_LABELS[metric]}
              </legend>
              <p className="text-xs text-muted-foreground">
                {HQ_HISTORY_DEFINITION_LABELS[metric]}. A legacy business-wide
                total is not automatically a matching Orbit reporting-date
                cohort.
              </p>
              <label className="block">
                Source reference
                <input
                  aria-label={`${metric} source reference`}
                  className={control}
                  maxLength={200}
                  value={selected[metric].sourceReference}
                  onChange={event =>
                    setCell(metric, { sourceReference: event.target.value })
                  }
                />
              </label>
              <div className="grid gap-2 sm:grid-cols-3">
                <label>
                  Status
                  <select
                    aria-label={`${metric} status`}
                    className={control}
                    value={selected[metric].status}
                    onChange={event =>
                      setCell(metric, {
                        status: event.target
                          .value as HqHistoryCellDraft["status"],
                      })
                    }
                  >
                    <option value="missing">Missing</option>
                    <option value="provisional">Provisional</option>
                    <option value="user_confirmed">User confirmed</option>
                    <option value="withdrawn">Withdrawn (clear value)</option>
                  </select>
                </label>
                <label>
                  Coverage
                  <select
                    aria-label={`${metric} coverage`}
                    className={control}
                    value={selected[metric].coverage}
                    onChange={event =>
                      setCell(metric, {
                        coverage: event.target
                          .value as HqHistoryCellDraft["coverage"],
                        coveredFrom: null,
                        coveredToExclusive: null,
                      })
                    }
                  >
                    <option value="missing">Missing</option>
                    <option value="unknown">Unknown</option>
                    <option value="partial_month">Partial month</option>
                    <option value="full_month">Full month</option>
                  </select>
                </label>
                <label>
                  Basis
                  <select
                    aria-label={`${metric} basis`}
                    className={control}
                    value={selected[metric].definitionVersion}
                    onChange={event =>
                      setCell(metric, {
                        definitionVersion: event.target
                          .value as HqHistoryCellDraft["definitionVersion"],
                      })
                    }
                  >
                    <option value="basis_unknown">Unknown</option>
                    <option value={HQ_HISTORY_DEFINITIONS[metric]}>
                      Matching definition attested
                    </option>
                  </select>
                </label>
              </div>
              <label className="block">
                Note
                <input
                  aria-label={`${metric} note`}
                  className={control}
                  maxLength={500}
                  value={selected[metric].note}
                  onChange={event =>
                    setCell(metric, { note: event.target.value })
                  }
                />
              </label>
              <div className="grid gap-2 sm:grid-cols-2">
                <label>
                  Covered from (optional)
                  <input
                    type="date"
                    className={control}
                    aria-label={`${metric} covered from`}
                    value={selected[metric].coveredFrom ?? ""}
                    onChange={event =>
                      setCell(metric, {
                        coveredFrom: event.target.value || null,
                      })
                    }
                  />
                </label>
                <label>
                  Covered to, exclusive (optional)
                  <input
                    type="date"
                    className={control}
                    aria-label={`${metric} covered to exclusive`}
                    value={selected[metric].coveredToExclusive ?? ""}
                    onChange={event =>
                      setCell(metric, {
                        coveredToExclusive: event.target.value || null,
                      })
                    }
                  />
                </label>
              </div>
              <p className="text-xs">
                Coverage dates describe this monthly total only; they never
                allocate it to days or weeks. Last cell change:{" "}
                {baseline.months[monthIndex][metric].changedRevision === null
                  ? "not saved"
                  : `revision ${baseline.months[monthIndex][metric].changedRevision}, actor ${baseline.months[monthIndex][metric].updatedBy}, ${baseline.months[monthIndex][metric].updatedAt}`}
              </p>
            </fieldset>
          ))}
        </div>
      </details>
      <label className="block text-sm">
        Reason for change
        <textarea
          aria-label="Baseline reason for change"
          className={control}
          maxLength={500}
          rows={2}
          value={reason}
          disabled={disabled}
          onChange={event => setReason(event.target.value)}
        />
      </label>
      {dirty && !parsed?.success && (
        <div role="status" className="text-sm">
          <p>
            Enter whole non-negative booking counts and sales, or signed booking
            gross profit (up to two decimals). Every entered value needs a
            source reference, status, coverage and a save reason.
          </p>
          {parsed && !parsed.success && (
            <ul>
              {parsed.error.issues.slice(0, 3).map((issue, i) => (
                <li key={i}>
                  {issue.path.join(" · ")}: {issue.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {message && (
        <p
          role={conflict || message.includes("could not") ? "alert" : "status"}
          className="text-sm"
        >
          {message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={disabled || !dirty || !parsed?.success || conflict}
        >
          {disabled ? "Saving / loading…" : "Save manual baseline"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={() => void reload()}
        >
          Reload saved baseline (discard draft)
        </Button>
      </div>
      <section
        aria-label="Saved manual subtotals"
        className="rounded border p-3 text-sm"
      >
        <h4 className="font-medium">
          Saved manual amounts only (not Orbit actuals)
        </h4>
        {HQ_HISTORY_METRICS.map(metric => (
          <p key={metric}>
            {HQ_HISTORY_LABELS[metric]}: {subtotal[metric].total ?? "Missing"} ·{" "}
            {subtotal[metric].fullYearAttested
              ? "Full-year user-attested baseline: 12 of 12 matching confirmed full months"
              : `Entered-month subtotal: ${subtotal[metric].enteredMonths} of 12 months`}{" "}
            · {subtotal[metric].comparableMonths} confirmed full matching months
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
        Show baseline revision history
      </Button>
      {showHistory && (
        <section
          aria-label="Manual baseline revision history"
          className="space-y-2 text-sm"
        >
          {historyLoading ? (
            <p role="status">Loading baseline history…</p>
          ) : historyError ? (
            <p role="alert">
              Baseline history is unavailable. Your draft is retained.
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
                              `${HQ_HISTORY_LABELS[metric]} ${month[metric].value ?? "missing"} (${month[metric].status.replaceAll("_", " ")}, ${month[metric].coverage.replaceAll("_", " ")}; ${month[metric].sourceReference || "no reference"})`
                          ).join(" · ")}
                        </p>
                      ))}
                    </details>
                  </li>
                ))}
              </ol>
              {history.entries.length === 0 && <p>No saved revisions.</p>}
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={history.page <= 1}
                  onClick={() => onHistory?.(history.page - 1)}
                >
                  Newer baseline revisions
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!history.hasMore}
                  onClick={() => onHistory?.(history.page + 1)}
                >
                  Older baseline revisions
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
