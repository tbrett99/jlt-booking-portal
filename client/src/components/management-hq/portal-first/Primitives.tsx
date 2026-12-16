import { useEffect, useState, type ReactNode } from "react";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import type { ReadState } from "./contracts";

export const panel =
  "portal-panel min-w-0 rounded-2xl border border-[#DCE5E8] bg-white shadow-sm";
export const control =
  "max-w-full rounded-lg border border-[#DCE5E8] bg-white px-3 py-2 text-sm font-medium text-[#24343D] transition hover:border-[#25736F] hover:bg-[#E6F4F1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25736F] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";
export function SourceBadge({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-slate-500">
      {children}
    </span>
  );
}
export function PanelHeader({
  eyebrow,
  title,
  children,
}: {
  eyebrow?: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <header className="portal-page-header flex flex-wrap items-start justify-between gap-3 max-sm:flex-col max-sm:items-start">
      <div>
        {eyebrow && (
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500">
            {eyebrow}
          </p>
        )}
        <h2 className="text-lg font-semibold tracking-tight text-slate-900">
          {title}
        </h2>
      </div>
      {children}
    </header>
  );
}
export function DrillLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      className="inline-flex items-center gap-1 rounded text-xs font-semibold text-teal-800 hover:text-teal-950 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25736F]"
    >
      {children}
      <ArrowUpRight size={13} aria-hidden="true" />
    </a>
  );
}
/** A hung request becomes a retryable local state, never an endless spinner. */
export function useReadDeadline(
  pending: boolean,
  identity = "",
  milliseconds = 15_000
) {
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    setTimedOut(false);
    if (!pending) return;
    const timer = setTimeout(() => setTimedOut(true), milliseconds);
    return () => clearTimeout(timer);
  }, [pending, identity, milliseconds]);
  return pending && timedOut;
}
export function ReadNotice({
  state,
  label,
  children,
}: {
  state: ReadState<unknown>;
  label: string;
  children?: ReactNode;
}) {
  const timedOut = useReadDeadline(!!state.loading, label);
  if (state.loading && !timedOut)
    return (
      <div role="status" className="my-5 space-y-3">
        <p className="text-sm text-slate-500">Loading {label.toLowerCase()}…</p>
        <div
          aria-hidden="true"
          className="h-12 rounded-lg bg-slate-100 motion-safe:animate-pulse"
        />
      </div>
    );
  if (state.error || timedOut || !state.data)
    return (
      <div
        role="alert"
        className="my-4 rounded-xl border border-amber-200 bg-amber-50/60 p-4"
      >
        <p className="text-sm font-medium text-slate-800">
          {label} {timedOut ? "is taking too long" : "is unavailable"}.
        </p>
        <p className="mt-1 text-xs text-slate-600">
          Other sections remain available. Missing values are not zero.
        </p>
        {state.onRetry && (
          <button
            type="button"
            className={`${control} mt-3 inline-flex items-center gap-1.5 !py-1.5 !text-xs`}
            onClick={state.onRetry}
          >
            <RefreshCw size={12} aria-hidden="true" />
            Retry {label.toLowerCase()}
          </button>
        )}
      </div>
    );
  return <>{children}</>;
}
export function MiniStat({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note?: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-1 break-words text-2xl font-semibold tabular-nums tracking-tight text-[#24343D]">
        {value}
      </dd>
      {note && (
        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
          {note}
        </p>
      )}
    </div>
  );
}
