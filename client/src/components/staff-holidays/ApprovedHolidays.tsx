import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { useOwnedCallQuery } from "@/components/staff-calls/useOwnedCallQuery";
import {
  holidayDates,
  useHolidayAuthority,
  validHolidayDate,
  type HolidayProjection,
} from "./HolidayUI";

/** Only date/name identifiers are copied, even if a malformed response contains private fields. */
export function approvedHolidayEvent(item: HolidayProjection) {
  return {
    id: -item.id,
    title: "Approved holiday",
    description: null,
    type: "holiday" as const,
    assigneeId: item.staffId,
    assigneeName: item.staffName,
    startDate: new Date(`${item.startDate}T00:00:00`),
    endDate: new Date(`${item.endDate}T23:59:59`),
    allDay: true,
    recurrenceRule: "none" as const,
    agentFacing: false,
    createdById: 0,
    createdAt: new Date(0),
    recurrenceEndDate: null,
    dueDate: null,
    reminderSentAt: null,
    eventUrl: null,
    eventCategory: null,
    duration: null,
    registrationEnabled: false,
  };
}

export function useApprovedHolidays({
  from,
  to,
  staffIds,
  expectedActorId,
  enabled = true,
}: {
  from: string;
  to: string;
  staffIds?: number[];
  expectedActorId?: number;
  enabled?: boolean;
}) {
  const { user } = useAuth();
  const authority = useHolidayAuthority();
  const utils = trpc.useUtils();
  const actorId = authority.context?.actorId;
  const ids = staffIds
    ? Array.from(new Set(staffIds)).sort((a, b) => a - b)
    : undefined;
  const validRange =
    validHolidayDate(from) &&
    validHolidayDate(to) &&
    from <= to &&
    (+new Date(`${to}T00:00:00Z`) - +new Date(`${from}T00:00:00Z`)) /
      86_400_000 <
      93;
  const verified =
    enabled &&
    validRange &&
    !!actorId &&
    (!expectedActorId || actorId === expectedActorId);
  const query = useOwnedCallQuery(
    `approved-holidays:${actorId}:${authority.revision}:${from}:${to}:${ids?.join(",") ?? "all"}:${expectedActorId ?? "self"}`,
    () =>
      utils.client.staffHolidays.calendar.query({
        from,
        to,
        ...(ids ? { staffIds: ids } : {}),
      }),
    verified
  );
  const data =
    verified &&
    !query.error &&
    !query.isFetching &&
    query.data?.actorId === actorId
      ? query.data
      : undefined;
  const team =
    !!user &&
    user.id === actorId &&
    ["admin", "super_admin"].includes(user.role);
  // Keep the public projection narrow; never pass through extra server properties.
  const items: HolidayProjection[] = (data?.items ?? [])
    .filter(
      item =>
        item.id > 0 &&
        item.staffId > 0 &&
        (team || item.staffId === actorId) &&
        (!ids || ids.includes(item.staffId)) &&
        validHolidayDate(item.startDate) &&
        validHolidayDate(item.endDate) &&
        item.startDate <= item.endDate &&
        item.startDate <= to &&
        item.endDate >= from
    )
    .map(item => ({
      id: item.id,
      staffId: item.staffId,
      staffName: item.staffName,
      startDate: item.startDate,
      endDate: item.endDate,
    }));
  return {
    items,
    // Only the freshly verified, actor-owned context can reveal approval actions.
    canApprove: authority.context?.canApprove === true,
    truncated: data?.truncated ?? false,
    loading:
      enabled &&
      (authority.authLoading ||
        authority.isFetching ||
        (verified && query.isFetching)),
    unavailable:
      enabled &&
      (!validRange ||
        !!authority.error ||
        !authority.eligible ||
        !!query.error ||
        (!authority.isFetching &&
          !authority.authLoading &&
          !authority.context) ||
        (!!authority.context &&
          expectedActorId !== undefined &&
          actorId !== expectedActorId) ||
        (verified && !query.isFetching && !data)),
    refetch: () => {
      if (authority.context) void query.refetch();
      else void authority.refetch();
    },
  };
}

export function HolidayProjectionState({
  query,
}: {
  query: ReturnType<typeof useApprovedHolidays>;
}) {
  if (query.loading)
    return (
      <p role="status" className="text-xs text-muted-foreground">
        Checking approved leave…
      </p>
    );
  if (query.unavailable)
    return (
      <p
        role="alert"
        className="min-w-0 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
      >
        Approved leave could not be checked. This is not confirmation that
        nobody is away. Existing calendar and call records are unchanged.{" "}
        <button
          type="button"
          className="font-semibold underline"
          onClick={query.refetch}
        >
          Retry approved leave check
        </button>
      </p>
    );
  if (query.truncated)
    return (
      <p role="alert" className="text-sm text-amber-900">
        Only the first 200 approved leave requests are shown. Narrow the dates
        or staff selection.
      </p>
    );
  return null;
}

export function ApprovedLeaveBanner({
  from,
  to,
  staffIds,
  actorId,
}: {
  from: string;
  to: string;
  staffIds?: number[];
  actorId: number;
}) {
  const query = useApprovedHolidays({
    from,
    to,
    staffIds,
    expectedActorId: actorId,
  });
  return (
    <section
      aria-label="Approved leave for selected diary"
      className="portal-panel min-w-0 space-y-2 rounded-xl border bg-card p-4 text-sm"
    >
      <h2 className="font-semibold">
        Approved leave · selected dates and hosts
      </h2>
      <HolidayProjectionState query={query} />
      {!query.loading &&
        !query.unavailable &&
        (query.items.length ? (
          <ul className="min-w-0 space-y-1">
            {query.items.map(item => (
              <li key={item.id}>
                {item.staffName || `Staff #${item.staffId}`} ·{" "}
                {holidayDates(item.startDate, item.endDate)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">
            No approved leave requests found for this selection. This does not
            verify booking availability.
          </p>
        ))}
    </section>
  );
}

export function ApprovedHolidayLink({ requestId }: { requestId: number }) {
  return (
    <div className="min-w-0 space-y-2 text-sm">
      <Link
        className="font-semibold text-emerald-800 underline"
        href={`/admin/staff-holidays?requestId=${requestId}`}
      >
        Approved holiday request
      </Link>
      <p className="text-xs text-muted-foreground">
        Approved leave on the calendar is read-only. Manage this request in
        Holidays.
      </p>
    </div>
  );
}
