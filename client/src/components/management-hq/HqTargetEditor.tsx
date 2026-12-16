import { useEffect, useRef, useState } from "react";
import {
  HQ_TARGET_ADDITIVE_METRICS,
  HQ_TARGET_METRICS,
  hqTargetSaveSchema,
  hqTargetMonthlyStatus,
  suggestedHqTargets2027,
  type HqTargetMetric,
  type HqTargetValues,
  type HqTargetPlan,
  type HqTargetHistoryPage,
} from "@shared/management-hq-targets";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";

export const HQ_TARGET_LABELS: Record<HqTargetMetric, string> = {
  grossSales: "Gross sales (£)",
  bookingCount: "Bookings",
  grossProfit: "Gross profit (£)",
  grossMarginPct: "Gross margin (%)",
  averageBookingValue: "Average booking value (£)",
  bookingAgents: "Booking participants — provisional current-owner mapping",
  activeAgents: "Quoting or booking agents — actual not yet available",
  jltIncome: "JLT income after GoCardless VAT (£)",
};
export const HQ_TARGET_MONTH_NAMES = [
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
export type HqTargetEditorSave = Pick<
  import("@shared/management-hq-targets").HqTargetSaveInput,
  "year" | "expectedRevision" | "annual" | "months" | "reason"
>;
export type HqTargetSaveFailure = "REVISION_CONFLICT" | "SAVE_UNAVAILABLE";
type Fields = Record<HqTargetMetric, string>;
const fields = (values: HqTargetValues): Fields =>
  Object.fromEntries(
    HQ_TARGET_METRICS.map(metric => [
      metric,
      values[metric] == null ? "" : String(values[metric]),
    ])
  ) as Fields;
const isCount = (metric: HqTargetMetric) =>
  ["bookingCount", "bookingAgents", "activeAgents"].includes(metric);
/** Blank is null. Explicit 0 remains zero. Never divide an annual target into months. */
export function parseHqTargetFields(input: Fields): HqTargetValues | null {
  const output: Record<string, unknown> = {};
  for (const metric of HQ_TARGET_METRICS) {
    const value = input[metric].trim();
    if (!value) {
      output[metric] = null;
      continue;
    }
    if (isCount(metric)) {
      if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value)))
        return null;
      output[metric] = Number(value);
    } else {
      if (!/^(0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value)) return null;
      const [whole, fraction = ""] = value.split(".");
      output[metric] = `${whole}.${fraction.padEnd(2, "0")}`;
    }
  }
  return output as unknown as HqTargetValues;
}

export interface HqTargetEditorProps {
  plan: HqTargetPlan;
  actorId: number;
  /** Initial selection only; callers key the editor when changing scope. */
  initialMonth?: number;
  saving?: boolean;
  onSave: (input: HqTargetEditorSave) => Promise<HqTargetPlan>;
  onReload: () => Promise<HqTargetPlan>;
  history?: HqTargetHistoryPage | null;
  historyLoading?: boolean;
  historyError?: boolean;
  onHistory?: (page: number) => void;
}

export function HqTargetEditor({
  plan,
  actorId,
  initialMonth,
  saving = false,
  onSave,
  onReload,
  history,
  historyLoading,
  historyError,
  onHistory,
}: HqTargetEditorProps) {
  const [baseline, setBaseline] = useState(plan);
  const [annual, setAnnual] = useState(() => fields(plan.annual));
  const [months, setMonths] = useState(() => plan.months.map(fields));
  const [period, setPeriod] = useState(() =>
    Number.isInteger(initialMonth) && initialMonth! >= 1 && initialMonth! <= 12
      ? String(initialMonth! - 1)
      : "annual"
  );
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const lock = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const values = parseHqTargetFields(annual);
  const monthly = months.map(parseHqTargetFields);
  const parsed =
    values && monthly.every((item): item is HqTargetValues => item !== null)
      ? hqTargetSaveSchema.safeParse({
          year: baseline.year,
          expectedRevision: baseline.revision,
          annual: values,
          months: monthly,
          reason,
          actorId,
        })
      : null;
  const changed =
    !!values &&
    monthly.every((item): item is HqTargetValues => item !== null) &&
    JSON.stringify({ annual: fields(values), months: monthly.map(fields) }) !==
      JSON.stringify({
        annual: fields(baseline.annual),
        months: baseline.months.map(fields),
      });
  const validReason =
    reason.trim().length > 0 &&
    reason.trim().length <= 280 &&
    !/[\u0000-\u001f\u007f]/.test(reason);
  const valid = parsed?.success === true && validReason;
  let reconciliation: ReturnType<typeof hqTargetMonthlyStatus> | null = null;
  try {
    if (
      values &&
      monthly.every((item): item is HqTargetValues => item !== null)
    )
      reconciliation = hqTargetMonthlyStatus(values, monthly);
  } catch {
    /* Invalid additive totals are explained below, never guessed. */
  }
  const reset = (next: HqTargetPlan) => {
    setBaseline(next);
    setAnnual(fields(next.annual));
    setMonths(next.months.map(fields));
    setReason("");
    setConflict(false);
  };
  async function save() {
    if (
      lock.current ||
      saving ||
      !changed ||
      !valid ||
      conflict ||
      !parsed?.success
    )
      return;
    lock.current = true;
    setBusy(true);
    setMessage(null);
    const { actorId: _actor, ...input } = parsed.data;
    try {
      const saved = await onSave(input);
      if (!alive.current) return;
      reset(saved);
      setMessage(`Targets saved as revision ${saved.revision}.`);
    } catch (error) {
      if (!alive.current) return;
      const code = (error as { code?: string })?.code;
      if (code === "REVISION_CONFLICT") {
        setConflict(true);
        setMessage(
          "Targets changed since you opened this draft. Reload saved targets to review the latest revision. Your draft has not overwritten it."
        );
      } else
        setMessage(
          "Targets could not be saved. Your draft is retained. Check your connection and try again."
        );
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function reload() {
    if (lock.current || saving) return;
    lock.current = true;
    setBusy(true);
    try {
      const saved = await onReload();
      if (alive.current) {
        reset(saved);
        setMessage(
          "Latest saved targets loaded. The previous draft was discarded."
        );
      }
    } catch {
      if (alive.current)
        setMessage(
          "Saved targets could not be reloaded. Your draft is retained."
        );
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const disabled = saving || busy;
  const selected = period === "annual" ? annual : months[Number(period)];
  return (
    <form
      className="portal-page space-y-4"
      aria-label="Target editor"
      onSubmit={event => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="text-sm text-muted-foreground">
        {baseline.year} ·{" "}
        {baseline.revision === null
          ? "No saved targets"
          : `Saved revision ${baseline.revision}`}
        . Targets are manually entered. Blank means unset, not zero. Saving
        requires a changed draft and a reason.
      </p>
      <label className="portal-filters flex flex-col items-stretch gap-3 text-sm sm:flex-row sm:items-center">
        Edit target period
        <select
          aria-label="Edit target period"
          className="max-w-full rounded border border-border bg-white p-2"
          value={period}
          disabled={disabled}
          onChange={event => setPeriod(event.target.value)}
        >
          <option value="annual">Annual</option>
          {HQ_TARGET_MONTH_NAMES.map((name, index) => (
            <option key={name} value={index}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <fieldset disabled={disabled} className="portal-form-grid grid-cols-1 min-w-0 grid gap-3 sm:grid-cols-2">
        <legend className="sr-only">
          {period === "annual"
            ? "Annual"
            : HQ_TARGET_MONTH_NAMES[Number(period)]}{" "}
          targets
        </legend>
        {HQ_TARGET_METRICS.map(metric => (
          <label className="space-y-1 text-sm" key={metric}>
            <span className="block">{HQ_TARGET_LABELS[metric]}</span>
            <input
              aria-label={HQ_TARGET_LABELS[metric]}
              className="w-full min-w-0 rounded border border-border bg-white p-2 tabular-nums"
              type="text"
              inputMode={isCount(metric) ? "numeric" : "decimal"}
              value={selected[metric]}
              placeholder="Unset"
              onChange={event => {
                const value = event.target.value;
                if (period === "annual")
                  setAnnual(previous => ({ ...previous, [metric]: value }));
                else
                  setMonths(previous =>
                    previous.map((item, index) =>
                      index === Number(period)
                        ? { ...item, [metric]: value }
                        : item
                    )
                  );
                setMessage(null);
              }}
            />
            {metric === "grossMarginPct" && (
              <span className="block text-xs text-muted-foreground">
                0–100%, up to two decimal places.
              </span>
            )}
            {metric === "jltIncome" && (
              <span className="block text-xs text-muted-foreground">
                GoCardless net of VAT + JLT retained 20% share. Income, not
                profit.
              </span>
            )}
          </label>
        ))}
      </fieldset>
      <div className="rounded border p-3 text-xs text-muted-foreground">
        <p>
          Monthly sales, bookings, gross profit and JLT income must not exceed
          annual targets; all 12 specified months must reconcile exactly. Rates,
          average values and agent counts are not additive.
        </p>
        {reconciliation && (
          <ul className="mt-2 space-y-1">
            {HQ_TARGET_ADDITIVE_METRICS.map(metric => (
              <li key={metric}>
                {HQ_TARGET_LABELS[metric]}:{" "}
                {reconciliation[metric].specifiedMonths}/12 months specified ·{" "}
                {reconciliation[metric].total ?? "no monthly total"} ·{" "}
                {reconciliation[metric].reconciliation}
              </li>
            ))}
          </ul>
        )}
      </div>
      {baseline.year === 2027 && (
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            const suggestion = suggestedHqTargets2027().plan;
            setAnnual(previous => ({
              ...fields(suggestion.annual),
              jltIncome: previous.jltIncome,
            }));
            setMonths(previous =>
              suggestion.months.map((month, index) => ({
                ...fields(month),
                jltIncome: previous[index].jltIncome,
              }))
            );
            setMessage(
              "Approximate 2027 planning suggestions loaded into this unsaved draft. Suggested monthly targets remain unset; JLT income targets are retained. Owner review and explicit save required."
            );
          }}
        >
          Use unsaved 2027 planning suggestions
        </Button>
      )}
      <label className="block space-y-1 text-sm">
        <span>Reason for change</span>
        <textarea
          aria-label="Reason for change"
          maxLength={280}
          rows={2}
          className="w-full rounded border bg-background p-2"
          value={reason}
          disabled={disabled}
          onChange={event => setReason(event.target.value)}
        />
        <span className="block text-xs text-muted-foreground">
          {reason.length}/280 characters. No personal information.
        </span>
      </label>
      {changed && !valid && (
        <p className="text-sm text-muted-foreground">
          Enter non-negative amounts with at most two decimals, whole counts, a
          rate of 0–100%, reconciled monthly totals, and a reason of 1–280 safe
          characters.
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
          disabled={disabled || !changed || !valid || conflict}
        >
          {disabled ? "Saving / loading…" : "Save targets"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={() => void reload()}
        >
          Reload saved targets (discard draft)
        </Button>
      </div>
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
        Show saved revision history
      </Button>
      {showHistory && (
        <section
          aria-label="Saved target history"
          className="space-y-2 text-sm"
        >
          {historyLoading ? (
            <p role="status">Loading revision history…</p>
          ) : historyError ? (
            <p role="alert">
              Revision history is unavailable. No personal details are shown.
            </p>
          ) : history ? (
            <>
              <ol className="space-y-2">
                {history.entries.map(entry => (
                  <li key={entry.revision} className="rounded border p-3">
                    <p>
                      Revision {entry.revision} · Actor ID {entry.updatedBy} ·{" "}
                      {new Date(entry.updatedAt).toLocaleString()}
                    </p>
                    <p>{entry.reason}</p>
                  </li>
                ))}
              </ol>
              {history.entries.length === 0 && <p>No saved revisions.</p>}
              <div className="portal-action-row flex gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                <Button
                  type="button"
                  variant="outline"
                  disabled={history.page <= 1}
                  onClick={() => onHistory?.(history.page - 1)}
                >
                  Previous revisions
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
            <p>Revision history has not been loaded.</p>
          )}
        </section>
      )}
    </form>
  );
}

export function HqTargetEditorDialog({
  open,
  onOpenChange,
  ...props
}: HqTargetEditorProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100%-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-3xl">
        <DialogTitle>Edit targets</DialogTitle>
        <DialogDescription>
          Manually plan annual and monthly targets. Nothing is saved until you
          select Save targets.
        </DialogDescription>
        <HqTargetEditor {...props} />
      </DialogContent>
    </Dialog>
  );
}
