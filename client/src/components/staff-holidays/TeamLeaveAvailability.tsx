import { useEffect } from "react";
import { useLocation, useSearch } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { useOwnedCallQuery } from "@/components/staff-calls/useOwnedCallQuery";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { trpc } from "@/lib/trpc";
import type { HolidayTeamAvailabilityDto } from "@shared/staff-holidays";
import { holidayDates, holidayValidation, validHolidayDate } from "./HolidayUI";

const FRESH_MS = 60_000;
const positiveId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** Validate the entire response, then retain only public name/date fields. */
function verifiedAvailability(
  value: unknown,
  actorId: number,
  from: string,
  to: string
): HolidayTeamAvailabilityDto {
  const dto = value as HolidayTeamAvailabilityDto | undefined;
  if (
    !dto ||
    dto.actorId !== actorId ||
    dto.from !== from ||
    dto.to !== to ||
    !(dto.checkedAt instanceof Date) ||
    !Number.isFinite(dto.checkedAt.getTime()) ||
    !fresh(dto.checkedAt) ||
    typeof dto.truncated !== "boolean" ||
    !Array.isArray(dto.items) ||
    dto.items.length > 200 ||
    !Array.isArray(dto.legacyItems) ||
    dto.legacyItems.length > 200 ||
    !dto.legacyItems.every(
      item =>
        item &&
        positiveId(item.eventId) &&
        (item.staffId === null || positiveId(item.staffId)) &&
        (item.staffName === null || typeof item.staffName === "string") &&
        typeof item.title === "string" &&
        item.title.length <= 255 &&
        typeof item.startDate === "string" &&
        typeof item.endDate === "string" &&
        validHolidayDate(item.startDate) &&
        validHolidayDate(item.endDate) &&
        item.startDate <= item.endDate &&
        item.startDate <= to &&
        item.endDate >= from
    ) ||
    !dto.items.every(
      item =>
        item &&
        positiveId(item.staffId) &&
        (item.staffName === null || typeof item.staffName === "string") &&
        typeof item.startDate === "string" &&
        typeof item.endDate === "string" &&
        validHolidayDate(item.startDate) &&
        validHolidayDate(item.endDate) &&
        item.startDate <= item.endDate &&
        item.startDate <= to &&
        item.endDate >= from
    )
  )
    throw new Error("Approved leave could not be verified for these dates.");
  return {
    actorId,
    from,
    to,
    checkedAt: new Date(dto.checkedAt.getTime()),
    truncated: dto.truncated,
    items: dto.items.map(item => ({
      staffId: item.staffId,
      staffName: item.staffName,
      startDate: item.startDate,
      endDate: item.endDate,
    })),
    legacyItems: dto.legacyItems.map(item => ({
      eventId: item.eventId,
      staffId: item.staffId,
      staffName: item.staffName,
      title: item.title,
      startDate: item.startDate,
      endDate: item.endDate,
    })),
  };
}

function fresh(checkedAt: Date) {
  const age = Date.now() - checkedAt.getTime();
  return age >= -5_000 && age < FRESH_MS;
}

async function boundedRead<T>(read: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(read),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Approved leave check timed out.")),
          20_000
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function TeamLeaveAvailability({
  actorId,
  from,
  to,
  selectionKey,
  revision = 0,
}: {
  actorId: number;
  from: string;
  to: string;
  selectionKey: string;
  revision?: number;
}) {
  const auth = useAuth();
  const session = usePortalSessionLock();
  const [location] = useLocation();
  const search = useSearch();
  const client = trpc.useUtils().client;
  const validation = holidayValidation(from, to, "");
  const actor = auth.user;
  const authorized =
    !session.locked &&
    !auth.loading &&
    !auth.error &&
    !!actor &&
    actor.id === actorId &&
    actor.isActive &&
    !actor.mustChangePassword &&
    (["admin", "super_admin"].includes(actor.role) ||
      (actor.role === "agent" && actor.portalStatus === "active"));
  const enabled = authorized && !validation;
  const query = useOwnedCallQuery(
    `holiday-team:${actorId}:${actor?.id}:${actor?.role}:${session.locked}:${location}:${search}:${window.location.pathname}:${window.location.search}:${from}:${to}:${selectionKey}:${revision}`,
    async () =>
      verifiedAvailability(
        await boundedRead(() =>
          client.staffHolidays.teamAvailability.query({ from, to })
        ),
        actorId,
        from,
        to
      ),
    enabled
  );
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => void query.refetch();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [enabled, query.refetch]);
  useEffect(() => {
    if (!enabled || !query.data || query.error || query.isFetching) return;
    // One refresh after expiry, only while open. Failed reads never auto-retry.
    const timer = setTimeout(
      () => void query.refetch(),
      Math.max(1, FRESH_MS - (Date.now() - +query.data.checkedAt))
    );
    return () => clearTimeout(timer);
  }, [enabled, query.data, query.error, query.isFetching, query.refetch]);
  const visible =
    enabled &&
    !query.error &&
    !query.isFetching &&
    query.data &&
    fresh(query.data.checkedAt)
      ? query.data
      : undefined;
  const count = visible
    ? new Set(visible.items.map(item => item.staffId)).size
    : 0;
  return (
    <section
      aria-label="Who’s off"
      className="min-w-0 space-y-3 portal-panel rounded-lg border border-[#B6DDD8] bg-[#E6F4F1] p-4 text-sm text-foreground"
    >
      <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap justify-between gap-2 items-stretch">
        <h3 className="font-semibold text-emerald-950">Who’s off</h3>
        {enabled && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={query.isFetching}
            onClick={() => void query.refetch()} className="max-w-full h-auto min-h-9 whitespace-normal"
          >
            Refresh who’s off
          </Button>
        )}
      </div>
      <p className="text-xs text-slate-600">
        Approved leave and existing legacy calendar holidays. Pending requests
        are not confirmed. This is advisory context, not a staffing calculation
        or an approval rule.
      </p>
      {validation ? (
        <p>
          {!from || !to
            ? "Choose both dates to see leave and calendar holidays during your selected days."
            : validation}
        </p>
      ) : !authorized ? (
        <p role="alert">
          Leave visibility is unavailable until access is verified and the
          session is unlocked. This is not confirmation that nobody is off.
        </p>
      ) : query.isFetching ? (
        <p role="status">
          Checking approved leave and calendar holidays for these dates…
        </p>
      ) : !visible ? (
        <p role="alert">
          Leave and calendar holidays could not be checked or are out of date.
          This is not confirmation that nobody is off. Refresh to try again.
        </p>
      ) : (
        <>
          {visible.truncated && (
            <p role="alert" className="font-medium text-amber-900">
              Partial results only: more leave or calendar holidays may overlap,
              including older recurring entries beyond the calendar’s expansion
              limit. This is not a complete team view; check the calendar or
              with Max before deciding.
            </p>
          )}
          {visible.items.length ? (
            <>
              <p className="font-medium">
                {visible.truncated ? "At least " : ""}
                {count} {count === 1 ? "colleague has" : "colleagues have"}{" "}
                approved leave overlapping the selected dates.
              </p>
              <ul className="min-w-0 max-h-64 space-y-3 overflow-y-auto">
                {visible.items.map((item, index) => (
                  <li
                    key={`${item.staffId}:${item.startDate}:${item.endDate}:${index}`}
                  >
                    <p className="font-medium">
                      {item.staffName || "Staff member"}
                    </p>
                    <p>
                      Approved: {holidayDates(item.startDate, item.endDate)}
                    </p>
                    <p className="text-xs text-slate-600">
                      Overlap:{" "}
                      {holidayDates(
                        item.startDate > from ? item.startDate : from,
                        item.endDate < to ? item.endDate : to
                      )}
                    </p>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {visible.legacyItems.length > 0 && (
            <>
              <p className="font-medium">
                {visible.truncated ? "At least " : ""}
                {visible.legacyItems.length} legacy calendar{" "}
                {visible.legacyItems.length === 1
                  ? "entry overlaps"
                  : "entries overlap"}{" "}
                the selected dates.
              </p>
              <ul
                className="min-w-0 max-h-64 space-y-3 overflow-y-auto"
                aria-label="Legacy calendar holidays"
              >
                {visible.legacyItems.map((item, index) => (
                  <li key={`legacy:${item.eventId}:${item.startDate}:${index}`}>
                    <p className="font-medium">
                      {item.staffName ||
                        item.title.trim() ||
                        "Unassigned holiday"}
                    </p>
                    <p className="text-xs font-medium text-amber-900">
                      Legacy calendar holiday · not an approved request
                    </p>
                    {!item.staffId && (
                      <p className="text-xs text-slate-600">
                        No staff account linked; calendar title shown.
                      </p>
                    )}
                    <p>
                      Calendar dates:{" "}
                      {holidayDates(item.startDate, item.endDate)}
                    </p>
                    <p className="text-xs text-slate-600">
                      Overlap:{" "}
                      {holidayDates(
                        item.startDate > from ? item.startDate : from,
                        item.endDate < to ? item.endDate : to
                      )}
                    </p>
                  </li>
                ))}
              </ul>
            </>
          )}
          {!visible.items.length &&
            !visible.legacyItems.length &&
            (visible.truncated ? (
              <p>
                No entries are shown in this partial result. Absences may be
                missing.
              </p>
            ) : (
              <p className="font-medium">
                No approved leave or legacy calendar holidays overlap these
                selected dates.
              </p>
            ))}
          <p className="text-xs text-slate-500">
            Checked{" "}
            {visible.checkedAt.toLocaleTimeString("en-GB", {
              hour: "2-digit",
              minute: "2-digit",
              timeZone: "Europe/London",
            })}{" "}
            UK time · refreshes after one minute while open.
          </p>
        </>
      )}
    </section>
  );
}
