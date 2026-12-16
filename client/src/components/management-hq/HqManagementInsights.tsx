import { useEffect, useMemo, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { HqComparisons, hqComparisonMoney } from "./HqComparisons";
import { HqHistoricalBaseline } from "./HqHistoricalBaseline";
import {
  hqComparisonPercentText,
  type HqComparisons as Comparisons,
} from "@shared/management-hq-comparisons";
import {
  HQ_HISTORY_DEFINITIONS,
  HQ_HISTORY_METRICS,
  compareHq2027ToManual2026,
  editableHqHistoryMonths,
  hqHistoricalBaselineSchema,
  hqHistoryClientSaveSchema,
  type HqHistoricalBaseline as Baseline,
  type HqHistoricalBaselineSave,
  type HqHistoryPage,
  type HqHistoryManualComparison,
} from "@shared/management-hq-history";

type Read<T> = {
  data?: T;
  error?: unknown;
  isLoading: boolean;
  isFetching: boolean;
  isFetchedAfterMount: boolean;
  refetch: () => Promise<{ data?: T; error?: unknown }>;
};
type Rpc = {
  comparisons: {
    useQuery: (
      input: { year: number; month?: number },
      options: Record<string, unknown>
    ) => Read<Comparisons>;
  };
  historicalBaseline: {
    useQuery: (
      input: { year: 2026 },
      options: Record<string, unknown>
    ) => Read<Baseline>;
  };
  historicalBaselineHistory: {
    useQuery: (
      input: { year: 2026; page: number },
      options: Record<string, unknown>
    ) => Read<HqHistoryPage>;
  };
  saveHistoricalBaseline: {
    useMutation: () => {
      isPending: boolean;
      mutateAsync: (input: HqHistoricalBaselineSave) => Promise<Baseline>;
    };
  };
};
const rpc = trpc.managementHq as unknown as Rpc;
const options = {
  retry: false,
  staleTime: 0,
  gcTime: 0,
  refetchOnMount: "always" as const,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  trpc: { abortOnUnmount: true },
};
const fresh = <T,>(query: Read<T>) =>
  query.isFetchedAfterMount &&
  !query.isLoading &&
  !query.isFetching &&
  !query.error
    ? query.data
    : undefined;
const year2026 = { year: 2026 as const };
const labels = {
  grossSales: "Gross sales",
  bookingCount: "Active bookings",
  grossProfit: "Booking gross profit",
};
const reasonText: Record<string, string> = {
  source_unavailable: "Verified Orbit figures unavailable.",
  current_month_not_completed:
    "The selected month is not complete; no full-month change is assessed.",
  source_does_not_reach_period_end:
    "Orbit's observed data does not yet establish the end of this month.",
  manual_baseline_not_saved: "No saved manual baseline.",
  manual_value_missing: "No historical value entered for this metric.",
  manual_value_not_user_confirmed:
    "The historical value is not yet confirmed by you.",
  manual_month_not_full: "The historical value does not cover the full month.",
  basis_or_scope_not_compatible:
    "The metric definitions or reporting scope are not confirmed to match.",
  source_metric_coverage_incomplete:
    "Some Orbit financial values are missing or estimated.",
  source_value_unavailable: "The Orbit value is unavailable, not zero.",
  no_percentage_for_zero_baseline:
    "No percentage is calculated against a zero baseline.",
  no_percentage_for_negative_baseline:
    "No percentage is calculated against a negative baseline.",
};

/** Both values remain separate; an explicit source selection is required. The source
 * gates below come only from the same strongly validated comparison publication. */
export function manualHqComparison(
  data: Comparisons | undefined,
  baseline: Baseline | undefined,
  year: number,
  month?: number
): HqHistoryManualComparison | null {
  if (
    year !== 2027 ||
    !month ||
    !baseline ||
    !data ||
    data.status !== "available" ||
    data.input.year !== year ||
    data.input.month !== month
  )
    return null;
  const selected = data.comparisons.find(pair => pair.id === "preceding_month");
  const period = data.periods.find(item => item.id === selected?.currentId);
  if (!period || !data.source) return null;
  const diagnostics = period.diagnostics;
  const currencyScope =
    !!diagnostics && diagnostics.unsupportedCurrencyCount === 0;
  return compareHq2027ToManual2026({
    baselineSelection: "manual_legacy",
    baseline,
    actual: {
      year,
      month,
      scope: "company",
      currency: "GBP",
      calendarState: period.calendarState,
      source: {
        status: period.status,
        publishedVersion: data.source.publishedVersion,
        generationId: data.source.generationId,
        observedThroughPeriodEnd: period.observation === "reaches_period_end",
        stale: data.source.stale,
      },
      totals: period.totals,
      definitionVersions: { ...HQ_HISTORY_DEFINITIONS },
      scopeCompatible: {
        bookingCount: period.status === "available",
        grossSales:
          currencyScope && diagnostics?.grossSalesExclusionCount === 0,
        grossProfit: currencyScope,
      },
    },
  });
}
function ManualComparison({
  result,
  month,
}: {
  result: HqHistoryManualComparison | null;
  month: number;
}) {
  return (
    <section
      className="portal-panel min-w-0 space-y-3 rounded-lg border border-border bg-card p-4"
      aria-label="Manual 2026 baseline comparison"
    >
      <h3 className="font-semibold">
        2027 versus your manually entered 2026 baseline
      </h3>
      <p className="text-sm">
        Same full calendar month:{" "}
        {new Date(Date.UTC(2026, month - 1, 1)).toLocaleString("en-GB", {
          month: "long",
          timeZone: "UTC",
        })}
        . Manual values are never added to Orbit figures.
      </p>
      {!result ? (
        <p role="status" className="text-sm">
          Load the selected month's verified comparisons and saved 2026 baseline
          to compare. Missing figures are not zero.
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Manual revision {result.baselineRevision ?? "not saved"}; Orbit
            publication {result.source.publishedVersion ?? "unavailable"}. This
            is a comparison with your attested history, not proof of complete
            business growth.
          </p>
          <div className="portal-table-scroll overflow-x-auto">
            <div className="portal-table-scroll min-w-0"><table className="w-full text-left text-sm">
              <thead>
                <tr>
                  <th className="p-2">Metric</th>
                  <th className="p-2">2027 Orbit</th>
                  <th className="p-2">2026 manual</th>
                  <th className="p-2">Difference</th>
                </tr>
              </thead>
              <tbody>
                {HQ_HISTORY_METRICS.map(metric => {
                  const cell = result.metrics[metric];
                  const value = (v: string | number | null) =>
                    v === null
                      ? "Unavailable"
                      : metric === "bookingCount"
                        ? String(v)
                        : hqComparisonMoney(String(v));
                  return (
                    <tr key={metric} className="border-t align-top">
                      <th scope="row" className="p-2 font-medium">
                        {labels[metric]}
                      </th>
                      <td className="p-2">{value(cell.current)}</td>
                      <td className="p-2">
                        {value(cell.baseline)}
                        <span className="block text-xs text-muted-foreground">
                          {cell.sourceReference ||
                            "No source reference entered"}
                        </span>
                      </td>
                      <td className="p-2">
                        {cell.delta === null
                          ? "Difference withheld"
                          : value(cell.delta)}
                        {cell.percent && (
                          <span className="block">
                            {hqComparisonPercentText(cell.percent)}
                          </span>
                        )}
                        {cell.reasons.map(reason => (
                          <span
                            key={reason}
                            className="block text-xs text-muted-foreground"
                          >
                            {reasonText[reason] ??
                              "Comparison could not be verified."}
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
            <summary className="cursor-pointer">
              Baseline comparison definitions
            </summary>
            {result.warnings.map(warning => (
              <p key={warning} className="mt-2">
                {warning}
              </p>
            ))}
          </details>
        </>
      )}
    </section>
  );
}

export interface HqManagementInsightsProps {
  actorId: number;
  authorityKey: string;
  isCurrent: (id: number) => boolean;
  year: number;
  month?: number;
  published: boolean;
  onAccessError: (error: unknown) => void;
}
/** Mounted only inside the freshly verified HQ boundary. No read starts until an
 * explicit section request; manual history is independent of Orbit availability. */
export function HqManagementInsights(props: HqManagementInsightsProps) {
  return (
    <InsightsDiscovery
      key={`${props.actorId}:${props.authorityKey}`}
      {...props}
    />
  );
}
type RequestKind = "comparisons" | "history" | "manual";
function EntryPanel({
  year,
  month,
  comparisonsOpen = false,
  historyOpen = false,
  manualSelected = false,
  choose,
}: {
  year: number;
  month?: number;
  comparisonsOpen?: boolean;
  historyOpen?: boolean;
  manualSelected?: boolean;
  choose: (kind: RequestKind) => void;
}) {
  return (
    <section className="portal-panel min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5">
      <h2 className="text-lg font-semibold">Compare performance</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Compare completed weeks and calendar months, or enter your missing 2026
        monthly history. Saved entries replace the matching 2026 overview
        figures; Orbit booking records and targets stay unchanged.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          variant="outline"
          aria-expanded={comparisonsOpen}
          onClick={() => choose("comparisons")}
        >
          Compare weeks and months
        </Button>
        <Button
          variant="outline"
          aria-expanded={historyOpen}
          onClick={() => choose("history")}
        >
          Enter or review 2026 figures
        </Button>
        {year === 2027 && month && (
          <Button
            variant="outline"
            aria-pressed={manualSelected}
            onClick={() => choose("manual")}
          >
            Compare with manual 2026 baseline
          </Button>
        )}
      </div>
    </section>
  );
}
function InsightsDiscovery(props: HqManagementInsightsProps) {
  const [request, setRequest] = useState<RequestKind | null>(null);
  return request ? (
    <Insights {...props} initialRequest={request} />
  ) : (
    <EntryPanel
      year={props.year}
      month={props.month}
      choose={kind => {
        if (props.isCurrent(props.actorId)) setRequest(kind);
      }}
    />
  );
}
function Insights({
  actorId,
  authorityKey,
  isCurrent,
  year,
  month,
  published,
  onAccessError,
  initialRequest,
}: HqManagementInsightsProps & { initialRequest: RequestKind }) {
  const [comparisonsOpen, setComparisonsOpen] = useState(
    initialRequest !== "history"
  );
  const [historyOpen, setHistoryOpen] = useState(initialRequest === "history");
  const [manualSelected, setManualSelected] = useState(
    initialRequest === "manual"
  );
  const [historyPage, setHistoryPage] = useState<number | null>(null);
  const [loadedBaseline, setLoadedBaseline] = useState<Baseline | null>(null);
  const period = useMemo(
    () => ({ year, ...(month ? { month } : {}) }),
    [year, month]
  );
  const historyInput = useMemo(
    () => ({ year: 2026 as const, page: historyPage ?? 1 }),
    [historyPage]
  );
  const comparisonQuery = rpc.comparisons.useQuery(period, {
    ...options,
    enabled: comparisonsOpen && published,
  });
  const baselineQuery = rpc.historicalBaseline.useQuery(year2026, {
    ...options,
    enabled: historyOpen || manualSelected,
  });
  const auditQuery = rpc.historicalBaselineHistory.useQuery(historyInput, {
    ...options,
    enabled: (historyOpen || manualSelected) && historyPage !== null,
  });
  const mutation = rpc.saveHistoricalBaseline.useMutation();
  const historyUtils = trpc.useUtils().managementHq.historicalBaseline;
  const identity = useRef(isCurrent);
  identity.current = isCurrent;
  const alive = useRef(true),
    lock = useRef(false),
    boundary = useRef(authorityKey);
  boundary.current = authorityKey;
  const previousPeriod = useRef(`${year}:${month ?? "annual"}`);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    const current = `${year}:${month ?? "annual"}`;
    if (previousPeriod.current !== current) setManualSelected(false);
    previousPeriod.current = current;
  }, [year, month]);
  useEffect(() => {
    for (const query of [comparisonQuery, baselineQuery, auditQuery])
      if (query.error) onAccessError(query.error);
  }, [
    comparisonQuery.error,
    baselineQuery.error,
    auditQuery.error,
    onAccessError,
  ]);
  const baselineResult = fresh(baselineQuery);
  useEffect(() => {
    if (!baselineResult) return;
    const parsed = hqHistoricalBaselineSchema.safeParse(baselineResult);
    if (parsed.success && identity.current(actorId))
      setLoadedBaseline(parsed.data as Baseline);
  }, [baselineResult, actorId]);
  const comparisonData = published ? fresh(comparisonQuery) : undefined;
  const matchingData =
    comparisonData?.input.year === year && comparisonData.input.month === month
      ? comparisonData
      : undefined;
  const valid = (captured: string, href: string) =>
    alive.current &&
    identity.current(actorId) &&
    boundary.current === captured &&
    window.location.href === href;
  async function save(input: HqHistoricalBaselineSave) {
    const captured = boundary.current,
      href = window.location.href;
    if (lock.current || !valid(captured, href))
      throw { code: "SAVE_UNAVAILABLE" };
    const owned = hqHistoryClientSaveSchema.parse(input);
    lock.current = true;
    try {
      const result = await mutation.mutateAsync(owned);
      if (!valid(captured, href)) throw { code: "SAVE_UNAVAILABLE" };
      const checked = hqHistoricalBaselineSchema.safeParse(result);
      if (
        !checked.success ||
        result.revision !== (owned.expectedRevision ?? 0) + 1 ||
        result.updatedBy !== actorId ||
        result.reason !== owned.reason ||
        JSON.stringify(
          hqHistoryClientSaveSchema.parse({
            year: 2026,
            expectedRevision: owned.expectedRevision,
            months: editableHqHistoryMonths(result.months),
            reason: owned.reason,
          }).months
        ) !== JSON.stringify(owned.months)
      )
        throw { code: "SAVE_UNAVAILABLE" };
      // A prior read must not replace a later canonical save. Publish only after
      // validating the returned revision, actor and every editable value above.
      await historyUtils.cancel(year2026);
      if (!valid(captured, href)) throw { code: "SAVE_UNAVAILABLE" };
      historyUtils.setData(year2026, result);
      setLoadedBaseline(result);
      setHistoryPage(null);
      return result;
    } catch (error) {
      if (!valid(captured, href)) throw { code: "SAVE_UNAVAILABLE" };
      onAccessError(error);
      throw error;
    } finally {
      lock.current = false;
    }
  }
  async function reload() {
    const captured = boundary.current,
      href = window.location.href;
    if (!valid(captured, href)) throw { code: "SAVE_UNAVAILABLE" };
    const result = await baselineQuery.refetch();
    const checked = hqHistoricalBaselineSchema.safeParse(result.data);
    if (result.error || !checked.success || !valid(captured, href))
      throw { code: "SAVE_UNAVAILABLE" };
    const baseline = checked.data as Baseline;
    setLoadedBaseline(baseline);
    return baseline;
  }
  const busy =
    baselineQuery.isLoading ||
    baselineQuery.isFetching ||
    !baselineQuery.isFetchedAfterMount;
  const manual = manualSelected
    ? manualHqComparison(
        matchingData,
        !baselineQuery.error && !busy
          ? (loadedBaseline ?? undefined)
          : undefined,
        year,
        month
      )
    : null;
  return (
    <div className="space-y-4" aria-label="Commercial comparisons and history">
      <EntryPanel
        year={year}
        month={month}
        comparisonsOpen={comparisonsOpen}
        historyOpen={historyOpen}
        manualSelected={manualSelected}
        choose={kind => {
          if (!identity.current(actorId)) return;
          if (kind === "history") setHistoryOpen(true);
          else {
            setComparisonsOpen(true);
            if (kind === "manual") setManualSelected(true);
          }
        }}
      />
      {comparisonsOpen && (
        <HqComparisons
          year={year}
          month={month}
          data={matchingData}
          loading={
            published &&
            (comparisonQuery.isLoading ||
              comparisonQuery.isFetching ||
              !comparisonQuery.isFetchedAfterMount)
          }
          error={
            !published
              ? "A readable Orbit publication is required. Your manual history is separate."
              : comparisonQuery.error
                ? "The verified source read could not be completed. Use Load comparisons to retry."
                : null
          }
          onLoad={() => {
            if (published && identity.current(actorId))
              void comparisonQuery.refetch();
          }}
        />
      )}
      {manualSelected && month && (
        <ManualComparison result={manual} month={month} />
      )}
      {(historyOpen || manualSelected) && (
        <>
          {!loadedBaseline ? (
            <section
              role={baselineQuery.error ? "alert" : "status"}
              className="portal-panel min-w-0 rounded-lg border p-4 text-sm"
            >
              <h2 className="font-semibold">Your 2026 historical figures</h2>
              <p>
                {baselineQuery.error
                  ? "Saved historical figures could not be loaded. No empty replacement has been substituted."
                  : busy
                    ? "Loading saved 2026 history…"
                    : "Saved historical figures unavailable."}
              </p>
              <Button
                variant="outline"
                onClick={() => void baselineQuery.refetch()}
              >
                Retry historical figures
              </Button>
            </section>
          ) : (
            <>
              {baselineQuery.error && (
                <p role="alert" className="text-sm">
                  Historical refresh failed. The editor retains your draft and
                  last loaded revision; reload saved history before relying on a
                  fresh comparison.
                </p>
              )}
              <HqHistoricalBaseline
                baseline={loadedBaseline}
                actorId={actorId}
                authorityKey={authorityKey}
                saving={mutation.isPending}
                onSave={save}
                onReload={reload}
                history={fresh(auditQuery)}
                historyLoading={
                  historyPage !== null &&
                  (auditQuery.isLoading ||
                    auditQuery.isFetching ||
                    !auditQuery.isFetchedAfterMount)
                }
                historyError={!!auditQuery.error}
                onHistory={page => {
                  if (identity.current(actorId)) setHistoryPage(page);
                }}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}
