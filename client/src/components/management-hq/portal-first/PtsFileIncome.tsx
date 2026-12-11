import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { useOwnedCallQuery } from "@/components/staff-calls/useOwnedCallQuery";
import type { PtsFileIncomeReport } from "@shared/pts-file-income";
import { PtsFileIncomePanel } from "./PtsFileIncomePanel";
import { londonMonth, validPeriod } from "./contracts";

type Props = {
  year?: number;
  month?: number;
  reportingFrom?: string | null;
  recordedIncomeMinor?: number | null;
  recordedYearToDateMinor?: number | null;
  weekly?: boolean;
  compact?: boolean;
};

/** Convert an already-computed server decimal, without reconstructing income or VAT. */
export function recordedIncomePence(value: unknown): number | null {
  if (typeof value !== "string" || !/^-?(0|[1-9]\d{0,14})\.\d{2}$/.test(value))
    return null;
  const minor = BigInt(value.replace(".", ""));
  return minor >= BigInt(Number.MIN_SAFE_INTEGER) &&
    minor <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(minor)
    : null;
}

export function PtsFileIncome(props: Props) {
  const auth = useAuth();
  return <PtsFileIncomeForActor {...props} auth={auth} />;
}

/** Reuse an already-mounted parent's auth observer; mounting another stale
 * auth query would repeatedly unmount a page that withholds reports during reads. */
export function PtsFileIncomeForActor(
  props: Props & {
    auth: Pick<ReturnType<typeof useAuth>, "user" | "loading" | "error">;
  }
) {
  const auth = props.auth;
  const session = usePortalSessionLock();
  const client = trpc.useUtils().client;
  const anchor =
    typeof props.reportingFrom === "string"
      ? new Date(props.reportingFrom)
      : undefined;
  const period =
    props.year !== undefined && props.month !== undefined
      ? { year: props.year, month: props.month }
      : anchor && Number.isFinite(anchor.getTime())
        ? londonMonth(anchor)
        : londonMonth();
  const actor = auth.user;
  const enabled =
    !session.locked &&
    !auth.loading &&
    !auth.error &&
    !!actor &&
    actor.role === "super_admin" &&
    actor.isActive &&
    !actor.mustChangePassword &&
    validPeriod(period);
  const report = useOwnedCallQuery<{
    actorId: number;
    report: PtsFileIncomeReport;
  }>(
    `pts-income:${actor?.id}:${actor?.role}:${period.year}:${period.month}`,
    () =>
      new Promise((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error("PTS income read timed out")),
          20_000
        );
        Promise.resolve()
          .then(() =>
            client.managementHq.ptsFileIncome.query({ year: period.year })
          )
          .then(resolve, reject)
          .finally(() => clearTimeout(timeout));
      }),
    enabled
  );
  const visible =
    enabled &&
    !report.isFetching &&
    !report.error &&
    report.data?.actorId === actor?.id &&
    report.data.report?.year === period.year
      ? report.data
      : undefined;
  const unverified = enabled && !report.isFetching && !report.error && !visible;
  return (
    <>
      <PtsFileIncomePanel
        year={period.year}
        month={period.month}
        data={visible}
        loading={enabled && report.isFetching}
        error={!enabled || report.error || unverified ? true : undefined}
        onRetry={() => {
          void report.refetch();
        }}
        compact={props.compact}
        recordedIncomeMinor={
          props.weekly ? undefined : props.recordedIncomeMinor
        }
        recordedYearToDateMinor={
          props.weekly ? undefined : props.recordedYearToDateMinor
        }
      />
      {props.weekly && (
        <p className="text-xs text-slate-500">
          PTS file income is shown for the selected calendar month, not added to
          the weekly income figure.
        </p>
      )}
    </>
  );
}
