import { useRef, useState } from "react";
import {
  ArrowRight,
  CalendarDays,
  CheckSquare,
  ChevronDown,
  Layers3,
  LayoutDashboard,
  RefreshCw,
  Settings2,
  Users,
} from "lucide-react";
import type {
  PortalFirstViewProps,
  PortalPeriod,
  PortalTab,
} from "./contracts";
import { londonMonth, MONTHS, validPeriod } from "./contracts";
import { control, panel } from "./Primitives";
import { FinanceOverview } from "./FinanceOverview";
import { OperationsOverview, PeopleOverview } from "./PeopleOperations";
import { PortalActions } from "./Actions";
import { WeeklyScorecard } from "./WeeklyScorecard";
const tabs = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "people", label: "People & growth", icon: Users },
  { id: "operations", label: "Operations", icon: Layers3 },
  { id: "actions", label: "Actions", icon: CheckSquare },
] as const;
export function PortalFirstView(props: PortalFirstViewProps) {
  const [tab, setTab] = useState<PortalTab>("overview");
  const [tools, setTools] = useState(false);
  const [weeklyVisible, setWeeklyVisible] = useState(false);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const current = londonMonth(props.now);
  const selected = validPeriod(props.period)
    ? props.period
    : { ...current, mode: "month-to-date" as const };
  const periodLabel = `${MONTHS[selected.month - 1]} ${selected.year}`;
  function change(kind: PortalPeriod["mode"]) {
    if (kind === "previous-month") {
      const previous = new Date(Date.UTC(current.year, current.month - 2, 1));
      props.onPeriodChange({
        year: previous.getUTCFullYear(),
        month: previous.getUTCMonth() + 1,
        mode: kind,
      });
    } else props.onPeriodChange({ ...current, mode: kind });
  }
  function selectTab(index: number) {
    setTab(tabs[index].id);
    tabRefs.current[index]?.focus();
  }
  const refreshing = [
    props.finance,
    props.manual,
    props.people,
    ...Object.values(props.sections),
  ].some(state => state.refreshing);
  return (
    <main
      className="portal-page min-w-0 bg-[#F4F7F9] text-[#24343D]"
      aria-label="Management HQ Portal-first"
    >
      <div className="mx-auto max-w-[1600px] space-y-6 px-4 py-6 sm:px-7 sm:py-8 lg:px-9">
        <header className="portal-page-header flex flex-wrap items-start justify-between gap-4 max-sm:flex-col max-sm:items-start">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-teal-700">
              Business command centre
            </p>
            <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">
              Management HQ<span className="text-teal-600">.</span>
            </h1>
            <p className="mt-2 text-sm text-slate-500">
              A clearer view of the business. A sharper focus for the team.
            </p>
          </div>
          <div className="portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
            <button
              type="button"
              className={`${control} inline-flex items-center gap-2 !border-slate-200 !bg-transparent !text-xs`}
              aria-expanded={tools}
              aria-controls="hq-data-tools"
              onClick={() => setTools(!tools)}
            >
              <Settings2 size={14} aria-hidden="true" />
              Data & targets
            </button>
            <button
              type="button"
              className={`${control} inline-flex items-center gap-2 !border-slate-200 !text-xs`}
              onClick={props.onRefresh}
              aria-label="Refresh HQ sections"
            >
              <RefreshCw size={14} aria-hidden="true" />
              Refresh
            </button>
          </div>
        </header>
        <section
          aria-label="Reporting period"
          className={`${panel} portal-filters flex flex-col items-stretch justify-between gap-4 !rounded-xl px-4 py-3 sm:flex-row sm:items-center`}
        >
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
              <CalendarDays size={15} aria-hidden="true" />
              <span>London calendar</span>
            </div>
            <div
              className="flex flex-wrap gap-1"
              role="group"
              aria-label="Period presets"
            >
              <button
                type="button"
                aria-pressed={selected.mode === "month-to-date"}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold focus-visible:ring-2 focus-visible:ring-teal-600 ${selected.mode === "month-to-date" ? "bg-teal-50 text-teal-800" : "text-slate-500 hover:bg-slate-50"}`}
                onClick={() => change("month-to-date")}
              >
                Month to date
              </button>
              <button
                type="button"
                aria-pressed={selected.mode === "previous-month"}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold focus-visible:ring-2 focus-visible:ring-teal-600 ${selected.mode === "previous-month" ? "bg-teal-50 text-teal-800" : "text-slate-500 hover:bg-slate-50"}`}
                onClick={() => change("previous-month")}
              >
                Previous month
              </button>
            </div>
          </div>
          <div className="portal-filters flex flex-wrap items-center gap-2">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="hq-month">
              Reporting month
            </label>
            <select
              id="hq-month"
              aria-label="Reporting month"
              className={`${control} !border-slate-200 !py-1.5 !text-xs`}
              value={selected.month}
              onChange={event => {
                const month = Number(event.target.value);
                if (validPeriod({ year: selected.year, month }))
                  props.onPeriodChange({ ...selected, month, mode: "custom" });
              }}
            >
              {MONTHS.map((month, index) => (
                <option value={index + 1} key={month}>
                  {month}
                </option>
              ))}
            </select>
            <label className="text-xs font-medium text-muted-foreground" htmlFor="hq-year">
              Reporting year
            </label>
            <select
              id="hq-year"
              aria-label="Reporting year"
              className={`${control} !border-slate-200 !py-1.5 !text-xs`}
              value={selected.year}
              onChange={event => {
                const year = Number(event.target.value);
                if (validPeriod({ year, month: selected.month }))
                  props.onPeriodChange({ ...selected, year, mode: "custom" });
              }}
            >
              {Array.from({ length: 101 }, (_, index) => (
                <option value={2000 + index} key={index}>
                  {2000 + index}
                </option>
              ))}
            </select>
          </div>
        </section>
        <nav
          className="portal-table-scroll flex min-w-0 gap-1 overflow-x-auto border-b border-slate-200"
          aria-label="Management HQ areas"
          role="tablist"
        >
          {tabs.map((item, index) => (
            <button
              key={item.id}
              ref={element => {
                tabRefs.current[index] = element;
              }}
              type="button"
              id={`hq-tab-${item.id}`}
              role="tab"
              aria-selected={tab === item.id}
              aria-controls={`hq-panel-${item.id}`}
              tabIndex={tab === item.id ? 0 : -1}
              onClick={() => setTab(item.id)}
              onKeyDown={event => {
                let next = index;
                if (event.key === "ArrowRight")
                  next = (index + 1) % tabs.length;
                else if (event.key === "ArrowLeft")
                  next = (index - 1 + tabs.length) % tabs.length;
                else if (event.key === "Home") next = 0;
                else if (event.key === "End") next = tabs.length - 1;
                else return;
                event.preventDefault();
                selectTab(next);
              }}
              className={`inline-flex shrink-0 items-center gap-2 border-b-2 px-4 py-3 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600 ${tab === item.id ? "border-teal-700 text-teal-800" : "border-transparent text-slate-500 hover:text-slate-800"}`}
            >
              <item.icon size={15} aria-hidden="true" />
              {item.label}
            </button>
          ))}
        </nav>
        {tools && (
          <section
            id="hq-data-tools"
            aria-label="Data and targets"
            className={`${panel} p-5 sm:p-6`}
          >
            <div className="mb-5 flex items-center justify-between gap-3 max-sm:flex-col max-sm:items-start">
              <div>
                <h2 className="text-lg font-semibold">Data & targets</h2>
                <p className="mt-1 text-xs text-slate-500">
                  Saved history, definitions and planning — separate from
                  recorded actuals.
                </p>
              </div>
              <button
                className={`${control} !text-xs`}
                type="button"
                onClick={() => setTools(false)}
              >
                Close data & targets
              </button>
            </div>
            {props.dataTools ?? (
              <p className="text-sm text-slate-500">
                Saved target and historical editors are not available in this
                view.
              </p>
            )}
          </section>
        )}
        <div className="flex flex-wrap items-end justify-between gap-2 max-sm:flex-col max-sm:items-start">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">
              {tab === "overview"
                ? "Your business at a glance"
                : tabs.find(item => item.id === tab)?.label}
            </p>
            <h2 className="mt-1 text-xl font-semibold tracking-tight">
              {periodLabel}
              {selected.year === current.year &&
              selected.month === current.month ? (
                <span className="ml-2 align-middle text-[10px] font-medium text-slate-400">
                  month to date
                </span>
              ) : null}
            </h2>
          </div>
          <p className="text-[10px] text-slate-400" aria-live="polite">
            {refreshing
              ? "Refreshing sections independently"
              : "Portal evidence · missing values stay unknown"}
          </p>
        </div>
        <section
          id={`hq-panel-${tab}`}
          role="tabpanel"
          aria-labelledby={`hq-tab-${tab}`}
          tabIndex={0}
          className="space-y-7 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25736F]"
        >
          {tab === "overview" && (
            <>
              <FinanceOverview {...props} />
              {props.weekly && (
                <details
                  className={`${panel} p-5 sm:p-6`}
                  open={weeklyVisible}
                  onToggle={event => {
                    const open = event.currentTarget.open;
                    setWeeklyVisible(open);
                    if (open) props.onLoadWeekly?.();
                  }}
                >
                  <summary className="cursor-pointer text-sm font-semibold text-slate-800 focus-visible:ring-2 focus-visible:ring-[#25736F]">
                    Weekly management scorecard
                    <span className="ml-2 text-xs font-normal text-slate-500">
                      Last completed week · operations & actions
                    </span>
                  </summary>
                  {weeklyVisible && (
                    <div className="mt-5">
                      <WeeklyScorecard
                        state={props.weekly}
                        actions={props.actions}
                        onOpenActions={() => selectTab(3)}
                        now={props.now}
                      />
                    </div>
                  )}
                </details>
              )}
              <div className="flex items-center justify-between max-sm:flex-col max-sm:items-start">
                <h2 className="text-lg font-semibold tracking-tight">
                  People & growth
                </h2>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded text-xs font-semibold text-teal-800 focus-visible:ring-2 focus-visible:ring-[#25736F]"
                  onClick={() => selectTab(1)}
                >
                  Explore people
                  <ArrowRight size={13} aria-hidden="true" />
                </button>
              </div>
              <PeopleOverview {...props} compact />
              <OperationsOverview {...props} compact />
            </>
          )}
          {tab === "people" && <PeopleOverview {...props} />}
          {tab === "operations" && <OperationsOverview {...props} />}
          {tab === "actions" &&
            (props.actions ? (
              <PortalActions {...props.actions} />
            ) : (
              <div className={`${panel} p-6`}>
                <h2 className="font-semibold">Management actions</h2>
                <p className="mt-2 text-sm text-slate-500">
                  The saved action board is unavailable. No actions have been
                  created or inferred.
                </p>
              </div>
            ))}
        </section>
        <footer className="border-t border-slate-200 pb-2 pt-4 text-[10px] leading-relaxed text-slate-400">
          Selected-period events and current stock are intentionally separate.
          Financial amounts are GBP. Manual commercial figures, cash records and
          targets are never added together.
        </footer>
      </div>
    </main>
  );
}
