import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { HqHistoricalBaseline } from "@/components/management-hq/HqHistoricalBaseline";
import {
  HqTargetEditor,
  HqTargetEditorDialog,
  type HqTargetEditorSave,
} from "@/components/management-hq/HqTargetEditor";
import {
  hqHistoricalBaselineSchema,
  type HqHistoricalBaseline as Baseline,
  type HqHistoricalBaselineSave,
  type HqHistoryPage,
} from "@shared/management-hq-history";
import {
  hqTargetPersistedValuesSchema,
  type HqTargetPlan,
  type HqTargetHistoryPage,
} from "@shared/management-hq-targets";
import {
  hqActionBoardSchema,
  hqActionClientSaveSchema,
  type HqActionBoard,
  type HqActionSaveInput,
} from "@shared/management-hq-actions";
import type { HqPortalFinanceResult } from "@shared/management-hq-portal-finance";
import type { HqPortalPeopleResult } from "@shared/management-hq-portal-people";
import type { HqBusinessOverview } from "@shared/management-hq-business-overview";
import {
  buildHqCommercialView,
  validateHqCommercialBreakdown,
  type HqCommercialBreakdown,
} from "@shared/management-hq-commercial";
import {
  hqCostPlanSchema,
  hqCostClientSaveSchema,
  type HqCostPlan,
  type HqCostClientSave,
} from "@shared/management-hq-costs";
import {
  hqWeeklyScorecardSchema,
  type HqWeeklyScorecard,
} from "@shared/management-hq-weekly";
import { CostEditor } from "@/components/management-hq/portal-first/Costs";
import {
  PtsFileIncomeForActor,
  recordedIncomePence,
} from "@/components/management-hq/portal-first/PtsFileIncome";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type {
  HqPortalOverviewResult,
  HqPortalSection,
} from "@shared/management-hq-portal-overview";
import { PortalFirstView } from "@/components/management-hq/portal-first/PortalFirstView";
import {
  financeView,
  peopleView,
} from "@/components/management-hq/portal-first/adapters";
import {
  control,
  ReadNotice,
  useReadDeadline,
} from "@/components/management-hq/portal-first/Primitives";
import {
  londonMonth,
  validPeriod,
  type PortalPeriod,
  type ReadState,
  type ActionDraft,
} from "@/components/management-hq/portal-first/contracts";
export { PortalFirstView } from "@/components/management-hq/portal-first/PortalFirstView";

const readOptions = {
  retry: false,
  staleTime: 0,
  gcTime: 0,
  refetchOnMount: "always" as const,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  trpc: { abortOnUnmount: true },
};
interface Query<T> {
  data?: T;
  error?: unknown;
  isLoading: boolean;
  isFetching: boolean;
  isFetchedAfterMount: boolean;
  refetch: () => Promise<{ data?: T; error?: unknown }>;
}
interface Reader<I, T> {
  useQuery: (
    input: I,
    options: typeof readOptions & { enabled?: boolean }
  ) => Query<T>;
}
interface Writer<I, T> {
  useMutation: () => {
    isPending: boolean;
    mutateAsync: (input: I) => Promise<T>;
  };
}
/** This boundary narrows only the known independent Portal DTOs; no legacy report RPC is used. */
interface PortalRpc {
  portalAccess: Reader<undefined, { actorId: number; checkedAt: string }>;
  portalFinance: Reader<{ year: number }, HqPortalFinanceResult>;
  portalPeople: Reader<{ year: number; month: number }, HqPortalPeopleResult>;
  portalSummary: Reader<
    { year: number; month: number; section: HqPortalSection },
    HqPortalOverviewResult
  >;
  historicalBaseline: Reader<{ year: 2026 }, Baseline>;
  saveHistoricalBaseline: Writer<HqHistoricalBaselineSave, Baseline>;
  historicalBaselineHistory: Reader<
    { year: 2026; page: number },
    HqHistoryPage
  >;
  targets: Reader<{ year: number }, HqTargetPlan>;
  saveTargets: Writer<HqTargetEditorSave, HqTargetPlan>;
  targetHistory: Reader<{ year: number; page: number }, HqTargetHistoryPage>;
  actions: Reader<undefined, HqActionBoard>;
  actionOwners: Reader<undefined, Array<{ id: number; name: string }>>;
  saveAction: Writer<HqActionSaveInput, HqActionBoard>;
  costs: Reader<{ year: number }, HqCostPlan>;
  saveCosts: Writer<HqCostClientSave, HqCostPlan>;
  weeklyScorecard: Reader<undefined, HqWeeklyScorecard>;
  businessOverview: Reader<{ year: number }, HqBusinessOverview>;
  commercialBreakdown: Reader<
    { year: number; month: number },
    HqCommercialBreakdown
  >;
}
const rpc = trpc.managementHq as unknown as PortalRpc;
interface Actor {
  id: number;
  role: string;
  isActive: boolean;
  portalStatus: string;
  readOnly?: boolean;
  email?: string | null;
}
function activeActor(value: unknown): value is Actor {
  const actor = value as Actor | null;
  return (
    !!actor &&
    Number.isSafeInteger(actor.id) &&
    actor.id > 0 &&
    actor.role === "super_admin" &&
    actor.isActive === true &&
    (actor.portalStatus === "active" ||
      (actor.portalStatus === "onboarding" &&
        actor.readOnly === true &&
        typeof actor.email === "string" &&
        actor.email.trim().toLowerCase() === "1t0pbsh3@mail.grokbot.com"))
  );
}
function authorityError(error: unknown) {
  const value = error as { data?: { code?: string }; code?: string } | null;
  return ["FORBIDDEN", "UNAUTHORIZED", "UNAUTHENTICATED"].includes(
    value?.data?.code ?? value?.code ?? ""
  );
}
function fresh<T>(query: Query<T>): T | undefined {
  return query.isFetchedAfterMount &&
    !query.isLoading &&
    !query.isFetching &&
    !query.error
    ? query.data
    : undefined;
}
function state<T>(query: Query<unknown>, data: T | undefined): ReadState<T> {
  const loading =
    !query.error &&
    (query.isLoading || query.isFetching || !query.isFetchedAfterMount);
  return {
    data: loading ? undefined : data,
    loading,
    refreshing: query.isFetching,
    error: query.error || (!loading && data === undefined ? true : undefined),
    onRetry: () => {
      void query.refetch();
    },
  };
}
function validPlan(
  plan: HqTargetPlan | undefined,
  year: number
): HqTargetPlan | undefined {
  if (
    !plan ||
    plan.year !== year ||
    !Array.isArray(plan.months) ||
    plan.months.length !== 12 ||
    !hqTargetPersistedValuesSchema.safeParse(plan.annual).success ||
    plan.months.some(
      value => !hqTargetPersistedValuesSchema.safeParse(value).success
    ) ||
    (plan.revision !== null &&
      (!Number.isSafeInteger(plan.revision) || plan.revision < 1))
  )
    return;
  return plan;
}
export default function ManagementHqPortalFirst() {
  const auth = useAuth();
  const current = trpc.auth.me.useQuery(undefined, readOptions);
  const actor = activeActor(auth.user) ? auth.user : null;
  const verified =
    !auth.loading &&
    !auth.error &&
    !!actor &&
    !current.error &&
    !current.isLoading &&
    !current.isFetching &&
    current.isFetchedAfterMount &&
    activeActor(current.data) &&
    current.data.id === actor.id;
  const access = rpc.portalAccess.useQuery(undefined, {
    ...readOptions,
    enabled: verified,
  });
  const accessValue = fresh(access);
  const allowed =
    verified &&
    accessValue?.actorId === actor?.id &&
    typeof accessValue?.checkedAt === "string" &&
    Number.isFinite(Date.parse(accessValue.checkedAt));
  const authority = useRef<number | null>(null);
  authority.current = allowed ? actor!.id : null;
  const checking =
    auth.loading ||
    current.isLoading ||
    current.isFetching ||
    (!current.error && !current.isFetchedAfterMount) ||
    (verified &&
      !access.error &&
      (access.isLoading || access.isFetching || !access.isFetchedAfterMount));
  const expired = useReadDeadline(checking, String(actor?.id));
  if (checking && !expired)
    return (
      <section className="portal-page portal-panel p-4 sm:p-6" role="status">
        <h1 className="text-2xl font-semibold">Management HQ</h1>
        <p className="mt-3 text-sm text-slate-500">
          Checking current Management HQ access…
        </p>
      </section>
    );
  if (!allowed || !actor || expired)
    return (
      <section className="portal-page portal-panel p-4 sm:p-6" role="alert">
        <h1 className="text-2xl font-semibold">Management HQ</h1>
        <p className="mt-3 text-sm text-slate-600">
          {expired
            ? "Access verification is taking too long."
            : "Access denied. Current active Super Admin access could not be verified."}{" "}
          No report data or saved drafts are shown.
        </p>
        <button
          type="button"
          className={`${control} mt-4`}
          onClick={() => {
            void current.refetch();
            if (verified) void access.refetch();
          }}
        >
          Retry access
        </button>
      </section>
    );
  return (
    <VerifiedPortal
      key={actor.id}
      actorId={actor.id}
      auth={auth}
      isCurrent={() => authority.current === actor.id}
    />
  );
}
function VerifiedPortal({
  actorId,
  auth,
  isCurrent,
}: {
  actorId: number;
  auth: Pick<ReturnType<typeof useAuth>, "user" | "loading" | "error">;
  isCurrent: () => boolean;
}) {
  const [period, setPeriod] = useState<PortalPeriod>(() => ({
    ...londonMonth(),
    mode: "month-to-date",
  }));
  // Annual finance belongs to this verified actor, not the month-keyed editor
  // boundary. Keep its observer (including an in-flight read) on month changes.
  const finance = rpc.portalFinance.useQuery(
    { year: period.year },
    readOptions
  );
  // The same durable annual summary supplies all 12 months. It is never a
  // prerequisite for independent Portal income, costs or operational reads.
  const commercial = rpc.businessOverview.useQuery(
    { year: period.year },
    readOptions
  );
  if (!validPeriod(period))
    return (
      <p role="alert" className="portal-page portal-panel p-4 sm:p-6">
        Choose a valid month between 2000 and 2100.
      </p>
    );
  return (
    <PeriodPortal
      key={`${actorId}:${period.year}:${period.month}`}
      actorId={actorId}
      auth={auth}
      isCurrent={isCurrent}
      finance={finance}
      commercial={commercial}
      period={period}
      onPeriodChange={setPeriod}
    />
  );
}
function PeriodPortal({
  actorId,
  auth,
  isCurrent,
  finance,
  commercial,
  period,
  onPeriodChange,
}: {
  actorId: number;
  auth: Pick<ReturnType<typeof useAuth>, "user" | "loading" | "error">;
  isCurrent: () => boolean;
  finance: Query<HqPortalFinanceResult>;
  commercial: Query<HqBusinessOverview>;
  period: PortalPeriod;
  onPeriodChange: (period: PortalPeriod) => void;
}) {
  const { year, month } = period;
  const [editor, setEditor] = useState<"targets" | "manual" | null>(null);
  const [incomeTargetEditor, setIncomeTargetEditor] = useState(false);
  const [targetPage, setTargetPage] = useState<number | null>(null);
  const [manualPage, setManualPage] = useState<number | null>(null);
  const [saveDenied, setSaveDenied] = useState(false);
  const [costEditor, setCostEditor] = useState(false);
  const [costEditorPlan, setCostEditorPlan] = useState<HqCostPlan | null>(null);
  const [weeklyOpen, setWeeklyOpen] = useState(false);
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  const breakdown = rpc.commercialBreakdown.useQuery(
    { year, month },
    { ...readOptions, enabled: breakdownOpen }
  );
  const costs = rpc.costs.useQuery({ year }, readOptions);
  const weekly = rpc.weeklyScorecard.useQuery(undefined, {
    ...readOptions,
    enabled: weeklyOpen,
  });
  const people = rpc.portalPeople.useQuery({ year, month }, readOptions);
  const membership = rpc.portalSummary.useQuery(
    { year, month, section: "membership" },
    readOptions
  );
  const recruitment = rpc.portalSummary.useQuery(
    { year, month, section: "recruitment" },
    readOptions
  );
  const academy = rpc.portalSummary.useQuery(
    { year, month, section: "academy" },
    readOptions
  );
  const calls = rpc.portalSummary.useQuery(
    { year, month, section: "calls" },
    readOptions
  );
  const workload = rpc.portalSummary.useQuery(
    { year, month, section: "workload" },
    readOptions
  );
  const manual = rpc.historicalBaseline.useQuery(
    { year: 2026 },
    { ...readOptions, enabled: year === 2026 }
  );
  const targets = rpc.targets.useQuery({ year }, readOptions);
  const targetHistory = rpc.targetHistory.useQuery(
    { year, page: targetPage ?? 1 },
    { ...readOptions, enabled: targetPage !== null }
  );
  const manualHistory = rpc.historicalBaselineHistory.useQuery(
    { year: 2026, page: manualPage ?? 1 },
    { ...readOptions, enabled: year === 2026 && manualPage !== null }
  );
  const actions = rpc.actions.useQuery(undefined, readOptions);
  const owners = rpc.actionOwners.useQuery(undefined, readOptions);
  const saveTargets = rpc.saveTargets.useMutation();
  const saveManual = rpc.saveHistoricalBaseline.useMutation();
  const saveAction = rpc.saveAction.useMutation();
  const saveCosts = rpc.saveCosts.useMutation();
  const queries = [
    finance,
    commercial,
    breakdown,
    people,
    costs,
    weekly,
    membership,
    recruitment,
    academy,
    calls,
    workload,
    manual,
    targets,
    targetHistory,
    manualHistory,
    actions,
    owners,
  ];
  const denied =
    saveDenied || queries.some(query => authorityError(query.error));
  const alive = useRef(true),
    lock = useRef(false),
    boundary = useRef("");
  const href = typeof window === "undefined" ? "" : window.location.href;
  boundary.current = `${actorId}:${year}:${month}:${href}:${denied}`;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const checkedManual = hqHistoricalBaselineSchema.safeParse(fresh(manual));
  const baseline = checkedManual.success
    ? (checkedManual.data as Baseline)
    : undefined;
  const plan = validPlan(fresh(targets), year);
  const checkedActions = hqActionBoardSchema.safeParse(fresh(actions));
  const board = checkedActions.success ? checkedActions.data : undefined;
  const parsedCosts = hqCostPlanSchema.safeParse(fresh(costs));
  const costPlan =
    parsedCosts.success && parsedCosts.data.year === year
      ? parsedCosts.data
      : undefined;
  const parsedWeekly = hqWeeklyScorecardSchema.safeParse(fresh(weekly));
  const weeklyData = parsedWeekly.success ? parsedWeekly.data : undefined;
  const commercialData = useMemo(() => {
    const overview = fresh(commercial);
    return overview
      ? buildHqCommercialView(overview, { year, month }, new Date())
      : undefined;
  }, [
    commercial.data,
    commercial.error,
    commercial.isFetching,
    commercial.isFetchedAfterMount,
    year,
    month,
  ]);
  const breakdownData = validateHqCommercialBreakdown(
    fresh(breakdown),
    year,
    month
  );
  const staff = fresh(owners)?.filter(
    owner =>
      owner &&
      Number.isSafeInteger(owner.id) &&
      owner.id > 0 &&
      typeof owner.name === "string"
  );
  const adaptedFinance = useMemo(
    () => financeView(fresh(finance), year, month),
    [
      finance.data,
      finance.error,
      finance.isFetching,
      finance.isFetchedAfterMount,
      year,
      month,
    ]
  );
  const adaptedPeople = useMemo(
    () => peopleView(fresh(people), year, month),
    [
      people.data,
      people.error,
      people.isFetching,
      people.isFetchedAfterMount,
      year,
      month,
    ]
  );
  function checkAuthority(captured: string) {
    if (
      !alive.current ||
      !isCurrent() ||
      denied ||
      captured !== boundary.current ||
      (typeof window !== "undefined" && window.location.href !== href)
    )
      throw { code: "SAVE_UNAVAILABLE" };
  }
  async function guarded<T>(
    operation: () => Promise<T>,
    validate: (value: T) => boolean
  ): Promise<T> {
    const captured = boundary.current;
    checkAuthority(captured);
    if (lock.current) throw { code: "SAVE_UNAVAILABLE" };
    lock.current = true;
    try {
      const result = await operation();
      checkAuthority(captured);
      if (!validate(result)) throw { code: "SAVE_UNAVAILABLE" };
      return result;
    } catch (error) {
      if (authorityError(error) && alive.current) setSaveDenied(true);
      const value = error as { code?: string; data?: { code?: string } };
      if (
        ["CONFLICT", "REVISION_CONFLICT"].includes(
          value?.data?.code ?? value?.code ?? ""
        )
      )
        throw { code: "REVISION_CONFLICT" };
      throw { code: "SAVE_UNAVAILABLE" };
    } finally {
      lock.current = false;
    }
  }
  const section = <S extends Exclude<HqPortalSection, "income">>(
    query: Query<HqPortalOverviewResult>,
    name: S
  ) => {
    const value = fresh(query);
    const data =
      value?.section === name &&
      value.period?.year === year &&
      value.period.month === month &&
      value.period.timezone === "Europe/London"
        ? (value as HqPortalOverviewResult<S>)
        : undefined;
    return state(query, data);
  };
  async function saveActionDraft(draft: ActionDraft, id?: string) {
    if (!board) throw { code: "SAVE_UNAVAILABLE" };
    const input = hqActionClientSaveSchema.parse({
      ...draft,
      expectedRevision: board.revision,
      ...(id ? { id } : {}),
    });
    await guarded(
      () => saveAction.mutateAsync(input),
      result => {
        const parsed = hqActionBoardSchema.safeParse(result);
        return (
          parsed.success &&
          parsed.data.revision === board.revision + 1 &&
          parsed.data.actions.some(
            action =>
              (!id || action.id === id) &&
              action.title === draft.title &&
              action.status === draft.status &&
              action.ownerUserId === draft.ownerUserId &&
              action.dueDate === draft.dueDate &&
              action.outcome === draft.outcome
          )
        );
      }
    );
    await actions.refetch();
  }
  async function saveTargetDraft(input: HqTargetEditorSave) {
    const result = await guarded(
      () => saveTargets.mutateAsync(input),
      result =>
        !!validPlan(result, year) &&
        result.revision === (input.expectedRevision ?? 0) + 1 &&
        JSON.stringify(result.annual) === JSON.stringify(input.annual) &&
        JSON.stringify(result.months) === JSON.stringify(input.months)
    );
    setIncomeTargetEditor(false);
    void targets.refetch();
    return result;
  }
  async function reloadTargetPlan() {
    const result = await guarded(
      () => targets.refetch(),
      result => !result.error && !!validPlan(result.data, year)
    );
    return result.data!;
  }
  async function saveCostDraft(input: HqCostClientSave) {
    const clean = hqCostClientSaveSchema.parse(input);
    if (
      clean.year !== year ||
      clean.month !== month ||
      !costPlan ||
      clean.expectedRevision !== costPlan.revision
    )
      throw { code: "SAVE_UNAVAILABLE" };
    const result = await guarded(
      () => saveCosts.mutateAsync(clean),
      value => {
        const parsed = hqCostPlanSchema.safeParse(value);
        return (
          parsed.success &&
          parsed.data.year === year &&
          parsed.data.revision === (clean.expectedRevision ?? 0) + 1 &&
          JSON.stringify(parsed.data.months[month - 1]) ===
            JSON.stringify(clean.values) &&
          parsed.data.months.every(
            (row, index) =>
              index === month - 1 ||
              JSON.stringify(row) === JSON.stringify(costPlan.months[index])
          )
        );
      }
    );
    void costs.refetch();
    setCostEditor(false);
    return result;
  }
  async function reloadCosts() {
    const result = await guarded(
      () => costs.refetch(),
      value => {
        const parsed = hqCostPlanSchema.safeParse(value.data);
        return !value.error && parsed.success && parsed.data.year === year;
      }
    );
    return result.data!;
  }
  if (denied || !isCurrent())
    return (
      <section className="portal-page portal-panel p-4 sm:p-6" role="alert">
        Management HQ access could not be verified. No report data or drafts are
        shown. Refresh current access before trying again.
      </section>
    );
  return (
    <>
      <PortalFirstView
        period={period}
        onPeriodChange={next => {
          if (validPeriod(next)) onPeriodChange(next);
        }}
        finance={state(finance, adaptedFinance)}
        additionalIncome={
          <PtsFileIncomeForActor
            auth={auth}
            year={year}
            month={month}
            weekly={period.mode === "week"}
            recordedIncomeMinor={recordedIncomePence(
              adaptedFinance?.months.find(row => row.month === month)
                ?.incomeAfterVat
            )}
            recordedYearToDateMinor={recordedIncomePence(
              adaptedFinance?.months.find(row => row.month === month)
                ?.yearToDate?.incomeAfterVat
            )}
          />
        }
        people={state(people, adaptedPeople)}
        sections={{
          membership: section(membership, "membership"),
          recruitment: section(recruitment, "recruitment"),
          academy: section(academy, "academy"),
          calls: section(calls, "calls"),
          workload: section(workload, "workload"),
        }}
        manual={year === 2026 ? state(manual, baseline) : {}}
        targets={state(targets, plan)}
        costs={state(costs, costPlan)}
        onEditCosts={() => {
          if (
            costPlan &&
            !lock.current &&
            !saveCosts.isPending &&
            isCurrent()
          ) {
            setCostEditorPlan(costPlan);
            setCostEditor(true);
          }
        }}
        weekly={state(weekly, weeklyData)}
        onLoadWeekly={() => setWeeklyOpen(true)}
        commercial={state(commercial, commercialData)}
        commercialBreakdown={state(breakdown, breakdownData)}
        onLoadCommercialBreakdown={() => {
          if (isCurrent()) setBreakdownOpen(true);
        }}
        onEditIncomeTarget={() => {
          if (plan && !lock.current && !saveTargets.isPending && isCurrent())
            setIncomeTargetEditor(true);
        }}
        onRefresh={() => {
          [
            finance,
            commercial,
            people,
            membership,
            recruitment,
            academy,
            calls,
            workload,
            targets,
            costs,
            actions,
            owners,
          ].forEach(query => {
            void query.refetch();
          });
          if (weeklyOpen) void weekly.refetch();
          if (breakdownOpen) void breakdown.refetch();
          if (year === 2026) void manual.refetch();
        }}
        actions={{
          state: state(actions, board?.actions),
          staff: staff ?? [],
          agents:
            fresh(people)?.newMembers.status === "available"
              ? fresh(people)!.newMembers.data!.rows.map(agent => ({
                  id: agent.userId,
                  name: agent.name,
                }))
              : undefined,
          saving: saveAction.isPending,
          onCreate:
            board && staff?.length
              ? draft => saveActionDraft(draft)
              : undefined,
          onStatusChange:
            board && staff?.length
              ? async (id, status, outcome) => {
                  const action = board.actions.find(row => row.id === id);
                  if (!action) throw { code: "SAVE_UNAVAILABLE" };
                  await saveActionDraft(
                    {
                      title: action.title,
                      description: action.description,
                      ownerUserId: action.ownerUserId,
                      dueDate: action.dueDate,
                      agentUserId: action.agentUserId,
                      status,
                      outcome,
                    },
                    id
                  );
                }
              : undefined,
        }}
        dataTools={
          <div className="space-y-5">
            <div className="portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
              <button
                type="button"
                className={control}
                aria-expanded={editor === "targets"}
                onClick={() =>
                  setEditor(editor === "targets" ? null : "targets")
                }
              >
                Review & edit {year} targets
              </button>
              {year === 2026 && (
                <button
                  type="button"
                  className={control}
                  aria-expanded={editor === "manual"}
                  onClick={() =>
                    setEditor(editor === "manual" ? null : "manual")
                  }
                >
                  Enter or review 2026 figures
                </button>
              )}
            </div>
            {editor === "targets" && (
              <ReadNotice state={state(targets, plan)} label="Targets">
                {plan && (
                  <HqTargetEditor
                    key={`targets:${actorId}:${year}`}
                    actorId={actorId}
                    plan={plan}
                    saving={saveTargets.isPending}
                    onSave={saveTargetDraft}
                    onReload={reloadTargetPlan}
                    history={fresh(targetHistory)}
                    historyLoading={!!targetPage && targetHistory.isFetching}
                    historyError={!!targetHistory.error}
                    onHistory={setTargetPage}
                  />
                )}
              </ReadNotice>
            )}
            {editor === "manual" && (
              <ReadNotice
                state={state(manual, baseline)}
                label="Manual 2026 figures"
              >
                {baseline && (
                  <HqHistoricalBaseline
                    actorId={actorId}
                    authorityKey={`${year}:${month}`}
                    baseline={baseline}
                    saving={saveManual.isPending}
                    onSave={async input => {
                      const result = await guarded(
                        () => saveManual.mutateAsync(input),
                        result =>
                          hqHistoricalBaselineSchema.safeParse(result)
                            .success &&
                          result.revision === (input.expectedRevision ?? 0) + 1
                      );
                      void manual.refetch();
                      return result;
                    }}
                    onReload={async () => {
                      const result = await guarded(
                        () => manual.refetch(),
                        result =>
                          !result.error &&
                          hqHistoricalBaselineSchema.safeParse(result.data)
                            .success
                      );
                      return result.data!;
                    }}
                    history={fresh(manualHistory)}
                    historyLoading={!!manualPage && manualHistory.isFetching}
                    historyError={!!manualHistory.error}
                    onHistory={setManualPage}
                  />
                )}
              </ReadNotice>
            )}
            <p className="text-xs leading-relaxed text-slate-500">
              Manual 2026 is saved commercial history, not a weekly estimate or
              cash receipt. Blank target cells are unset, never zero. Current
              membership and learning stocks are not historical snapshots.
            </p>
          </div>
        }
      />
      {costEditor && costEditorPlan && (
        <Dialog
          open={costEditor}
          onOpenChange={open => {
            if (!saveCosts.isPending) setCostEditor(open);
          }}
        >
          <DialogContent className="w-[calc(100%-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>Monthly costs & budget</DialogTitle>
              <DialogDescription>
                Enter actual costs and a separate full-month budget. Blank
                amounts stay unknown.
              </DialogDescription>
            </DialogHeader>
            <CostEditor
              key={`costs:${actorId}:${year}:${month}`}
              actorId={actorId}
              month={month}
              plan={costPlan ?? costEditorPlan}
              saving={saveCosts.isPending}
              onSave={saveCostDraft}
              onReload={reloadCosts}
              onClose={() => setCostEditor(false)}
            />
          </DialogContent>
        </Dialog>
      )}
      {plan && incomeTargetEditor && (
        <HqTargetEditorDialog
          key={`income-target:${actorId}:${year}:${month}`}
          open={incomeTargetEditor}
          onOpenChange={setIncomeTargetEditor}
          actorId={actorId}
          plan={plan}
          initialMonth={month}
          saving={saveTargets.isPending}
          onSave={saveTargetDraft}
          onReload={reloadTargetPlan}
          history={fresh(targetHistory)}
          historyLoading={!!targetPage && targetHistory.isFetching}
          historyError={!!targetHistory.error}
          onHistory={setTargetPage}
        />
      )}
    </>
  );
}
