import { useEffect } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { useOwnedCallQuery } from "@/components/staff-calls/useOwnedCallQuery";
import type {
  HolidayCalendarDto,
  HolidayContextDto,
  HolidayRequestDto,
} from "@shared/staff-holidays";

export type HolidayContext = HolidayContextDto;
export type HolidayRequest = HolidayRequestDto;
export type HolidayProjection = HolidayCalendarDto["items"][number];
export const holidayControl =
  "min-w-0 w-full max-w-full rounded-lg border border-border bg-white px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary";
export const holidayPanel =
  "portal-panel min-w-0 space-y-4 break-words rounded-xl border bg-card p-4 text-card-foreground sm:p-5";
export const draftPrefix = "jlt-staff-holiday-draft:";
export const leaveHelp =
  "Once approved, leave appears on the team calendar automatically. Do not add leave through New event. Cal.com / Google Calendar still needs a separate out-of-office block; existing appointments are unchanged.";

export function clearHolidayDraftsExcept(actorId: number | null) {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(draftPrefix) && key !== `${draftPrefix}${actorId}`)
        sessionStorage.removeItem(key);
    }
  } catch {
    /* Storage may be disabled; creating a request then fails closed. */
  }
}

/** Context is never read from the shared tRPC cache or trusted from session roles. */
export function useHolidayAuthority() {
  const { user, loading } = useAuth();
  const utils = trpc.useUtils();
  const eligible =
    !loading &&
    !!user &&
    user.isActive &&
    !user.mustChangePassword &&
    (["admin", "super_admin"].includes(user.role) ||
      (user.role === "agent" && user.portalStatus === "active"));
  const actorId = eligible ? user!.id : null;
  const query = useOwnedCallQuery(
    `holiday-authority:${actorId}:${user?.role}:${loading}`,
    () => utils.client.staffHolidays.context.query(),
    !!eligible
  );
  useEffect(() => {
    clearHolidayDraftsExcept(actorId);
  }, [actorId]);
  useEffect(() => {
    const check = () => {
      void query.refetch();
    };
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [query.refetch]);
  const context =
    !loading &&
    !query.error &&
    !query.isFetching &&
    query.data?.actorId === actorId &&
    query.data.canRequest === true
      ? query.data
      : undefined;
  return { ...query, context, actorId, eligible, authLoading: loading };
}

export function HolidayField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="min-w-0 block space-y-1.5 text-sm font-medium">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function HolidayHelp() {
  return <p className="text-xs leading-5 text-muted-foreground">{leaveHelp}</p>;
}

export function notificationText(status: HolidayRequest["notificationStatus"]) {
  switch (status) {
    case "sent":
      return "Email accepted by the email provider; delivery is not confirmed.";
    case "failed":
      return "Saved, but the notification email failed or could not be confirmed. Contact Max or retry the notification manually.";
    case "unavailable":
      return "Saved, but notification email is unavailable. Contact Max in the Portal.";
    case "sending":
      return "Saved. Notification email is being processed; delivery is not confirmed.";
    default:
      return "Saved. Notification email is pending; it has not been confirmed sent.";
  }
}

export function validHolidayDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    value >= "2000-01-01" &&
    value <= "2100-12-31" &&
    Number.isFinite(+date) &&
    date.toISOString().slice(0, 10) === value
  );
}

export function holidayValidation(start: string, end: string, note: string) {
  if (!validHolidayDate(start) || !validHolidayDate(end))
    return "Enter valid start and end dates between 2000 and 2100.";
  if (end < start) return "End date must be on or after start date.";
  if (
    (+new Date(`${end}T00:00:00Z`) - +new Date(`${start}T00:00:00Z`)) /
      86_400_000 >=
    366
  )
    return "A request can cover at most 366 calendar days.";
  if (note.length > 1000)
    return "Private note must be 1,000 characters or fewer.";
  return null;
}

export function holidayDates(start: string, end: string) {
  const display = (value: string) =>
    new Date(`${value}T12:00:00`).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  return `${display(start)} – ${display(end)} (inclusive)`;
}
