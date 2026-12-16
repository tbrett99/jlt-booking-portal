import { useEffect, useId, useRef, useState } from "react";
import {
  HQ_COST_CATEGORIES,
  costMonthTotals,
  emptyHqCostMonth,
  hqCostClientSaveSchema,
  hqCostMonthSchema,
  hqCostPlanSchema,
  incomeLessEnteredCosts,
  type HqCostClientSave,
  type HqCostMonth,
  type HqCostPlan,
} from "@shared/management-hq-costs";
import { staffWorkLondonMidnight } from "@shared/staff-workload-periods";
import {
  londonMonth,
  money,
  MONTHS,
  validPeriod,
  type PortalFinanceView,
  type PortalPeriod,
  type ReadState,
} from "./contracts";
import { control, panel, PanelHeader, ReadNotice } from "./Primitives";

type SummaryProps = {
  period: PortalPeriod;
  finance: ReadState<PortalFinanceView>;
  costs: ReadState<HqCostPlan>;
  onEdit?: () => void;
};

const instant = (value: unknown): number | null => {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  )
    return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value
    ? parsed
    : null;
};

/** Validate the saved monthly reporting context, never reconstruct income or VAT. */
function selectedIncome(
  period: PortalPeriod,
  state: ReadState<PortalFinanceView>
) {
  const data = state.data;
  if (
    state.loading ||
    state.refreshing ||
    state.error ||
    !data ||
    !validPeriod(period) ||
    period.mode === "week" ||
    data.year !== period.year
  )
    return null;
  const asOf = instant(data.asOf);
  if (
    asOf === null ||
    !Array.isArray(data.months) ||
    data.months.length !== 12 ||
    !data.months.every(
      row =>
        row && Number.isInteger(row.month) && row.month >= 1 && row.month <= 12
    ) ||
    new Set(data.months.map(row => row.month)).size !== 12
  )
    return null;
  const row = data.months.find(item => item.month === period.month);
  if (!row) return null;
  const next =
    period.month === 12
      ? { year: period.year + 1, month: 1 }
      : { year: period.year, month: period.month + 1 };
  const start = staffWorkLondonMidnight(
    `${period.year}-${String(period.month).padStart(2, "0")}-01`
  ).getTime();
  const end = staffWorkLondonMidnight(
    `${next.year}-${String(next.month).padStart(2, "0")}-01`
  ).getTime();
  const cutoff = Math.min(asOf, end);
  if (
    asOf <= start ||
    instant(row.from) !== start ||
    instant(row.toExclusive) !== cutoff ||
    row.coverage !== (asOf < end ? "partial_month" : "full_month")
  )
    return null;
  const income = row.incomeAfterVat;
  return typeof income === "string" &&
    /^-?(0|[1-9]\d{0,14})\.\d{2}$/.test(income) &&
    income !== "-0.00"
    ? income
    : null;
}

export function CostsSummary({ period, finance, costs, onEdit }: SummaryProps) {
  const [expanded, setExpanded] = useState(false);
  const tableId = useId();
  const pending = !!(costs.loading || costs.refreshing);
  const parsed = hqCostPlanSchema.safeParse(
    !pending && !costs.error ? costs.data : undefined
  );
  const plan =
    parsed.success && validPeriod(period) && parsed.data.year === period.year
      ? parsed.data
      : undefined;
  const values = plan?.months[period.month - 1];
  const totals = values ? costMonthTotals(values) : null;
  const income = selectedIncome(period, finance);
  const net =
    totals?.actual != null && income !== null
      ? incomeLessEnteredCosts(income, totals.actual)
      : null;
  const budgetDifference =
    totals?.budget != null && totals.enteredActual != null
      ? incomeLessEnteredCosts(totals.budget, totals.enteredActual)
      : null;
  const savedAt = plan?.updatedAt
    ? new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/London",
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(new Date(plan.updatedAt))
    : null;
  const asOf = instant(finance.data?.asOf);
  const current = londonMonth(asOf === null ? new Date() : new Date(asOf));
  const isCurrent =
    period.year === current.year && period.month === current.month;
  const entered = pending
    ? "Loading…"
    : !plan
      ? "Unavailable"
      : totals?.enteredActual == null
        ? "Not entered"
        : money(totals.enteredActual);
  const budget = pending
    ? "Loading…"
    : !plan
      ? "Unavailable"
      : totals?.budget != null
        ? money(totals.budget)
        : "Not entered / incomplete";
  return (
    <section
      aria-label="Monthly costs"
      className={`${panel} overflow-hidden p-5 sm:p-6`}
    >
      <PanelHeader
        eyebrow={`${MONTHS[period.month - 1] ?? "Selected month"} ${period.year} · manual entries`}
        title="Costs"
      >
        {onEdit && (
          <button
            type="button"
            className={`${control} !py-1.5 !text-xs`}
            disabled={!plan || pending || period.mode === "week"}
            onClick={onEdit}
          >
            Edit costs
          </button>
        )}
      </PanelHeader>
      <p className="mt-2 text-[11px] text-slate-600">
        {period.mode === "week"
          ? "Monthly saved costs · income less costs is not available for a weekly view"
          : isCurrent
            ? "Income month to date · costs entered to latest save · full-month budget"
            : "Calendar-month income · costs entered to latest save · full-month budget"}
      </p>
      <dl
        aria-label="Selected-month costs summary"
        className="min-w-0 mt-4 grid gap-3 sm:grid-cols-3"
      >
        {[
          [
            "Entered costs",
            entered,
            !values
              ? "Manual entries only"
              : totals?.actual != null
                ? "All known actual costs entered"
                : "Partial entry · not total costs",
          ],
          [
            "Full-month cost budget",
            budget,
            totals?.budget != null
              ? "Full-month budget entered"
              : "Budget completeness is confirmed separately",
          ],
          [
            "Income less entered costs",
            net === null ? "Unavailable" : money(net),
            net === null
              ? "Requires confirmed actual entries and matching monthly income"
              : "Indicative difference only",
          ],
        ].map(([label, value, note]) => (
          <div
            key={label}
            className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/70 p-3"
          >
            <dt className="text-xs font-medium text-slate-600">{label}</dt>
            <dd className="mt-2 break-words text-xl font-semibold tabular-nums tracking-tight text-slate-900">
              {value}
            </dd>
            <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
              {note}
            </p>
          </div>
        ))}
      </dl>
      {budgetDifference !== null && (
        <p
          aria-label="Cost budget comparison"
          className="mt-3 text-xs text-slate-700"
        >
          {budgetDifference.startsWith("-")
            ? `Entered costs exceed full-month budget by ${money(budgetDifference.slice(1))}`
            : `Full-month budget less entered costs ${money(budgetDifference)}`}
          . Comparison of saved entries only; not remaining spend, a forecast or
          an under-budget conclusion.
        </p>
      )}
      {savedAt && (
        <p className="mt-2 text-[11px] text-slate-500">
          Latest cost save: <time dateTime={plan!.updatedAt!}>{savedAt}</time> ·
          London time
        </p>
      )}
      <ReadNotice
        state={{ ...costs, loading: pending, data: plan }}
        label="Costs"
      />
      <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
        Not accounting profit or bank cash. Income uses saved payment and
        remittance dates; costs are manual entries.
      </p>
      <button
        type="button"
        className={`${control} mt-4 !py-1.5 !text-xs`}
        aria-expanded={expanded}
        aria-controls={tableId}
        onClick={() => setExpanded(value => !value)}
      >
        View cost categories
      </button>
      <div id={tableId} hidden={!expanded}>
        {expanded && (
          <div className="portal-table-scroll mt-3 min-w-0 overflow-x-auto rounded-lg border border-slate-200">
            <div className="portal-table-scroll min-w-0"><table className="w-full min-w-[420px] text-left text-xs">
              <caption className="p-3 text-left text-[11px] text-slate-500">
                {MONTHS[period.month - 1]} {period.year} · saved manual GBP
                entries. Blank is unknown, not zero. Budgets cover the full
                month.
              </caption>
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th scope="col" className="p-3">
                    Category
                  </th>
                  <th scope="col" className="p-3">
                    Entered actual
                  </th>
                  <th scope="col" className="p-3">
                    Full-month budget
                  </th>
                </tr>
              </thead>
              <tbody>
                {HQ_COST_CATEGORIES.map(({ key, label }) => (
                  <tr key={key} className="border-t border-slate-100">
                    <th scope="row" className="p-3 font-medium">
                      {label}
                    </th>
                    {(["actual", "budget"] as const).map(kind => (
                      <td key={kind} className="p-3 tabular-nums">
                        {pending
                          ? "Loading…"
                          : !values
                            ? "Unavailable"
                            : values[kind][key] === null
                              ? "Not entered"
                              : money(values[kind][key])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table></div>
          </div>
        )}
      </div>
    </section>
  );
}

type EditorProps = {
  actorId: number;
  month: number;
  plan: HqCostPlan;
  saving?: boolean;
  onSave: (input: HqCostClientSave) => Promise<HqCostPlan>;
  onReload: () => Promise<HqCostPlan>;
  onClose?: () => void;
};
type Fields = Record<(typeof HQ_COST_CATEGORIES)[number]["key"], string>;
type Draft = {
  actual: Fields;
  budget: Fields;
  actualComplete: boolean;
  budgetComplete: boolean;
};
const fields = (values: HqCostMonth): Draft => ({
  actual: Object.fromEntries(
    HQ_COST_CATEGORIES.map(({ key }) => [key, values.actual[key] ?? ""])
  ) as Fields,
  budget: Object.fromEntries(
    HQ_COST_CATEGORIES.map(({ key }) => [key, values.budget[key] ?? ""])
  ) as Fields,
  actualComplete: values.actualComplete,
  budgetComplete: values.budgetComplete,
});
const parseDraft = (draft: Draft) =>
  hqCostMonthSchema.safeParse({
    ...draft,
    actual: Object.fromEntries(
      HQ_COST_CATEGORIES.map(({ key }) => [
        key,
        draft.actual[key].trim() || null,
      ])
    ),
    budget: Object.fromEntries(
      HQ_COST_CATEGORIES.map(({ key }) => [
        key,
        draft.budget[key].trim() || null,
      ])
    ),
  });
const sameMonth = (left: HqCostMonth, right: HqCostMonth) =>
  JSON.stringify(fields(left)) === JSON.stringify(fields(right));
const scopeKey = (actorId: number, month: number, year: number) =>
  `${actorId}:${year}:${month}`;

export function CostEditor({
  actorId,
  month,
  plan,
  saving = false,
  onSave,
  onReload,
  onClose,
}: EditorProps) {
  const initial = hqCostPlanSchema.safeParse(plan);
  const [baseline, setBaseline] = useState<HqCostPlan | null>(() =>
    initial.success ? initial.data : null
  );
  const [draft, setDraft] = useState(() =>
    fields(
      initial.success && initial.data.months[month - 1]
        ? initial.data.months[month - 1]
        : emptyHqCostMonth()
    )
  );
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const alive = useRef(true);
  const initialScope = useRef(scopeKey(actorId, month, plan.year));
  const owner = useRef({ key: initialScope.current });
  const key = scopeKey(actorId, month, plan.year);
  if (owner.current.key !== key) owner.current = { key };
  const latest = useRef({
    revision: plan.revision,
    saving,
    valid: initial.success,
  });
  latest.current = { revision: plan.revision, saving, valid: initial.success };
  const observedRevision = useRef(plan.revision);
  const externalChange =
    observedRevision.current !== plan.revision &&
    plan.revision !== baseline?.revision;
  const needsReload = conflict || externalChange;
  const owned =
    initialScope.current === key &&
    validPeriod({ year: plan.year, month }) &&
    Number.isSafeInteger(actorId) &&
    actorId > 0;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (observedRevision.current !== plan.revision) {
      observedRevision.current = plan.revision;
      if (plan.revision !== baseline?.revision) {
        setConflict(true);
        setFailure(true);
        setMessage(
          "Saved costs changed. Your draft is retained. Reload saved costs to review the latest revision before saving."
        );
      }
    }
  }, [plan.revision, baseline?.revision]);

  const parsed = parseDraft(draft);
  const changed =
    !!baseline &&
    (parsed.success
      ? !sameMonth(
          parsed.data,
          baseline.months[month - 1] ?? emptyHqCostMonth()
        )
      : JSON.stringify(draft) !==
        JSON.stringify(
          fields(baseline.months[month - 1] ?? emptyHqCostMonth())
        ));
  const input = hqCostClientSaveSchema.safeParse({
    year: baseline?.year,
    month,
    expectedRevision: baseline?.revision,
    values: parsed.success ? parsed.data : undefined,
    reason,
  });
  const valid =
    input.success &&
    reason.trim().length >= 1 &&
    reason.trim().length <= 500 &&
    !/[\u0000-\u001f\u007f]/.test(reason);
  const disabled = saving || busy || !owned || !initial.success;
  const stillOwned = (token: { key: string }) =>
    alive.current &&
    owner.current === token &&
    initialScope.current === token.key;
  const reset = (next: HqCostPlan) => {
    setBaseline(next);
    setDraft(fields(next.months[month - 1]));
    setReason("");
    setConflict(false);
    setFailure(false);
  };

  async function save() {
    if (
      !alive.current ||
      lock.current ||
      disabled ||
      needsReload ||
      !changed ||
      !valid ||
      !input.success ||
      !baseline ||
      latest.current.revision !== observedRevision.current
    )
      return;
    const token = owner.current;
    const submitted = input.data;
    const suppliedRevision = latest.current.revision;
    lock.current = true;
    setBusy(true);
    setMessage(null);
    setFailure(false);
    try {
      const response = await onSave(submitted);
      if (!stillOwned(token)) return;
      const result = hqCostPlanSchema.safeParse(response);
      const revision = (submitted.expectedRevision ?? 0) + 1;
      if (
        !result.success ||
        result.data.year !== submitted.year ||
        result.data.revision !== revision ||
        !sameMonth(result.data.months[submitted.month - 1], submitted.values) ||
        !latest.current.valid ||
        (latest.current.revision !== suppliedRevision &&
          latest.current.revision !== revision)
      ) {
        setConflict(true);
        setFailure(true);
        setMessage(
          "The saved result could not be verified. Your draft is retained. Reload saved costs before saving again."
        );
        return;
      }
      reset(result.data);
      setMessage(`Costs saved as revision ${result.data.revision}.`);
      onClose?.();
    } catch (error) {
      if (!stillOwned(token)) return;
      setFailure(true);
      if (
        (error as { code?: unknown } | null)?.code === "REVISION_CONFLICT" ||
        latest.current.revision !== suppliedRevision
      ) {
        setConflict(true);
        setMessage(
          "Saved costs changed. Your draft has not overwritten them. Reload saved costs to review the latest revision before saving."
        );
      } else {
        setMessage(
          "Costs could not be saved. Your draft is retained. Try again when saving is available."
        );
      }
    } finally {
      lock.current = false;
      if (stillOwned(token)) setBusy(false);
    }
  }

  async function reload() {
    if (!alive.current || lock.current || disabled) return;
    const token = owner.current;
    const year = baseline?.year ?? plan.year;
    lock.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const response = await onReload();
      if (!stillOwned(token)) return;
      const result = hqCostPlanSchema.safeParse(response);
      if (!result.success || result.data.year !== year)
        throw new Error("Invalid saved costs");
      reset(result.data);
      setMessage(
        "Latest saved costs loaded. The previous draft was discarded."
      );
    } catch {
      if (stillOwned(token)) {
        setFailure(true);
        setMessage(
          "Saved costs could not be reloaded. Your draft is retained."
        );
      }
    } finally {
      lock.current = false;
      if (stillOwned(token)) setBusy(false);
    }
  }

  return (
    <form
      aria-label="Cost editor"
      className={`${panel} space-y-4 p-5 sm:p-6`}
      onSubmit={event => {
        event.preventDefault();
        void save();
      }}
    >
      <PanelHeader
        title={`Edit ${MONTHS[month - 1] ?? "monthly"} costs`}
        eyebrow={`${plan.year} · ${baseline?.revision == null ? "No saved revision" : `Saved revision ${baseline.revision}`}`}
      />
      <p className="text-xs leading-relaxed text-slate-600">
        Manual GBP entries. Blank means not entered; enter 0 explicitly for no
        cost. Exclude recoverable VAT consistently. No VAT is calculated here.
        Nothing is saved until you select Save costs.
      </p>
      {!owned && (
        <p role="alert" className="text-sm text-amber-800">
          The editor context changed. Close and reopen costs for the selected
          person and month.
        </p>
      )}
      {!initial.success && (
        <p role="alert" className="text-sm text-amber-800">
          Saved costs are unavailable. Close and reopen the editor after
          refreshing costs.
        </p>
      )}
      <fieldset disabled={disabled} className="min-w-0 space-y-3">
        <legend className="sr-only">Monthly cost entries in GBP</legend>
        <div className="portal-table-scroll min-w-0 overflow-x-auto rounded-lg border border-slate-200">
          <div className="portal-table-scroll min-w-0"><table className="w-full min-w-[480px] text-left text-xs">
            <caption className="sr-only">
              {MONTHS[month - 1]} {plan.year} actual costs and full-month
              budgets, GBP
            </caption>
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th scope="col" className="p-3">
                  Category
                </th>
                <th scope="col" className="p-3">
                  Entered actual (£)
                </th>
                <th scope="col" className="p-3">
                  Full-month budget (£)
                </th>
              </tr>
            </thead>
            <tbody>
              {HQ_COST_CATEGORIES.map(({ key: category, label }) => (
                <tr key={category} className="border-t border-slate-100">
                  <th scope="row" className="p-3 font-medium text-slate-700">
                    {label}
                  </th>
                  {(["actual", "budget"] as const).map(kind => (
                    <td key={kind} className="p-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={`${label} ${kind === "actual" ? "actual" : "full-month budget"} (£)`}
                        className={`${control} w-full min-w-24 max-w-48 !font-normal tabular-nums`}
                        placeholder="Not entered"
                        value={draft[kind][category]}
                        onChange={event => {
                          const value = event.target.value;
                          setDraft(previous => ({
                            ...previous,
                            [kind]: { ...previous[kind], [category]: value },
                            ...(!value.trim()
                              ? { [`${kind}Complete`]: false }
                              : {}),
                          }));
                          setMessage(null);
                        }}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table></div>
        </div>
        {(
          [
            ["actual", "All known actual costs entered"],
            ["budget", "Full-month budget entered"],
          ] as const
        ).map(([kind, label]) => {
          const flag = kind === "actual" ? "actualComplete" : "budgetComplete";
          const allFilled = HQ_COST_CATEGORIES.every(({ key: category }) =>
            /^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(draft[kind][category].trim())
          );
          return (
            <label
              key={kind}
              className="flex items-start gap-2 text-xs text-slate-700"
            >
              <input
                type="checkbox"
                className="mt-0.5 accent-teal-700"
                aria-label={label}
                checked={draft[flag]}
                disabled={disabled || (!draft[flag] && !allFilled)}
                onChange={event => {
                  setDraft(previous => ({
                    ...previous,
                    [flag]: event.target.checked,
                  }));
                  setMessage(null);
                }}
              />
              <span>{label}</span>
            </label>
          );
        })}
        <p className="text-[11px] leading-relaxed text-slate-500">
          Each confirmation requires all five entries in its column, including
          explicit zeros. Actual and budget completeness are separate.
        </p>
      </fieldset>
      <label className="block space-y-1 text-xs text-slate-700">
        <span>Reason for change</span>
        <textarea
          aria-label="Reason for change"
          rows={2}
          maxLength={500}
          disabled={disabled}
          className={`${control} w-full !font-normal`}
          value={reason}
          onChange={event => {
            setReason(event.target.value);
            setMessage(null);
          }}
        />
        <span className="block text-[11px] text-slate-500">
          1–500 characters for the audit record. No personal information.
        </span>
      </label>
      {changed && !valid && (
        <p className="text-xs text-slate-600">
          Enter non-negative GBP amounts with at most 12 whole digits and two
          decimals, complete any confirmed columns, and provide a reason.
        </p>
      )}
      {needsReload && !message && (
        <p role="alert" className="text-xs text-amber-800">
          Reload saved costs before saving again. Your draft is retained until
          you choose to discard it.
        </p>
      )}
      {message && (
        <p
          role={failure ? "alert" : "status"}
          className="text-xs text-slate-700"
        >
          {message}
        </p>
      )}
      <div className="portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
        <button
          type="submit"
          className={`${control} !border-[#25736F] !bg-[#25736F] !text-white`}
          disabled={disabled || needsReload || !changed || !valid}
        >
          {busy ? "Saving / loading…" : "Save costs"}
        </button>
        <button
          type="button"
          className={control}
          disabled={disabled}
          onClick={() => void reload()}
        >
          Reload saved costs (discard draft)
        </button>
        {onClose && (
          <button
            type="button"
            className={control}
            disabled={saving || busy}
            onClick={onClose}
          >
            Close
          </button>
        )}
      </div>
    </form>
  );
}
