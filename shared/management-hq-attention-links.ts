import { amendmentStage, type AmendmentListRow } from "./amendment-list";
import { staffWorkLondonDate } from "./staff-workload-periods";

/** Only these display-only HQ presets are accepted. Duplicate/unknown values preserve ordinary defaults. */
export function hqAttentionParam<T extends string>(
  search: string,
  allowed: readonly T[]
): T | null {
  const params = new URLSearchParams(search);
  const values = params.getAll("attention");
  return values.length === 1 && allowed.includes(values[0] as T)
    ? (values[0] as T)
    : null;
}
export const HQ_AMENDMENT_ATTENTION = ["urgent", "unassigned"] as const;
export const HQ_FLIGHT_ATTENTION = ["urgent"] as const;
export const HQ_REIMBURSEMENT_ATTENTION = [
  "followup",
  "unassigned",
  "aged",
] as const;
export const HQ_ACADEMY_ATTENTION = ["marking", "inactive", "overdue"] as const;
export const HQ_MEMBERSHIP_ATTENTION = ["payment-failures"] as const;
function time(value: unknown): number | null {
  if (
    !(value instanceof Date) &&
    typeof value !== "string" &&
    typeof value !== "number"
  )
    return null;
  if (value === "") return null;
  const result = new Date(value).getTime();
  return Number.isFinite(result) ? result : null;
}
function londonDay(timestamp: number): number {
  return Date.parse(
    `${staffWorkLondonDate(new Date(timestamp))}T00:00:00.000Z`
  );
}
/** Matches workload urgent semantics, not the ordinary viewer-local next_7 UI filter. */
export function hqUrgentAmendment(row: AmendmentListRow, now: Date): boolean {
  if (
    row.isReimbursementDoc ||
    ["Actioned", "rejected"].includes(amendmentStage(row))
  )
    return false;
  const departure = time(row.departureDate),
    at = now.getTime();
  if (departure === null || !Number.isFinite(at)) return false;
  const days = (londonDay(departure) - londonDay(at)) / 86_400_000;
  return days >= 0 && days <= 7;
}
export function hqUrgentFlight(
  row: {
    status: string;
    requestType?: string | null;
    ticketingDeadline?: unknown;
    cancellationTicketingDeadline?: unknown;
  },
  now: Date
): boolean {
  if (row.status === "completed" || !Number.isFinite(now.getTime()))
    return false;
  return [
    row.ticketingDeadline,
    ...(row.requestType === "both" ? [row.cancellationTicketingDeadline] : []),
  ].some(value => {
    const deadline = time(value);
    return deadline !== null && deadline <= now.getTime() + 86_400_000;
  });
}
/** Exact workload current queue semantics; deliberately separate from normal follow_up_overdue. */
export function hqReimbursementMatches(
  row: {
    status: string;
    assignedToId?: unknown;
    nextFollowUpAt?: unknown;
    createdAt?: unknown;
  },
  preset: (typeof HQ_REIMBURSEMENT_ATTENTION)[number] | null,
  now: Date
): boolean {
  if (!preset) return true;
  if (!["pending", "awaiting_agent"].includes(row.status)) return false;
  if (preset === "unassigned") return row.assignedToId == null;
  const at = now.getTime();
  if (!Number.isFinite(at)) return false;
  if (preset === "followup") {
    const due = time(row.nextFollowUpAt);
    return due !== null && due < at;
  }
  const created = time(row.createdAt);
  return created !== null && at - created >= 7 * 86_400_000;
}
