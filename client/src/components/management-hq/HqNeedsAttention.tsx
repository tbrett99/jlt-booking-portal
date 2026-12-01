import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import {
  buildHqAttention,
  type HqAttentionKey,
  type HqAttentionInput,
  type HqAttentionItem,
} from "@shared/management-hq-attention";

export interface HqNeedsAttentionProps {
  input: HqAttentionInput;
  onRetry?: () => void;
  isRefreshing?: boolean;
}
// Destinations are generated only from a known rule. Never navigate to a DTO href.
const DESTINATIONS: Record<HqAttentionKey, string> = {
  "flight-deadline": "/flights?attention=urgent",
  "amendment-departure": "/amendments?attention=urgent",
  "reimbursement-followup": "/admin/reimbursements?attention=followup",
  "reimbursement-aged": "/admin/reimbursements?attention=aged",
  "amendment-unassigned": "/amendments?attention=unassigned",
  "reimbursement-unassigned": "/admin/reimbursements?attention=unassigned",
  "membership-failure": "/crm/memberships?attention=payment-failures",
  "academy-overdue": "/admin/academy/insights?attention=overdue",
  "academy-marking": "/admin/academy/insights?attention=marking",
  "academy-inactive": "/admin/academy/insights?attention=inactive",
  "academy-no-activity": "/admin/academy/insights?attention=inactive",
  "target-grossSales": "/admin/management-hq#hq-targets",
  "target-bookingCount": "/admin/management-hq#hq-targets",
  "target-grossProfit": "/admin/management-hq#hq-targets",
  "target-grossMarginPct": "/admin/management-hq#hq-targets",
  "target-averageBookingValue": "/admin/management-hq#hq-targets",
  "target-bookingAgents": "/admin/management-hq#hq-targets",
  "target-activeAgents": "/admin/management-hq#hq-targets",
};
const TITLES: Record<HqAttentionKey, string> = {
  "flight-deadline": "Flight ticketing deadlines overdue or within 24 hours",
  "amendment-departure": "Urgent amendments",
  "reimbursement-followup": "Overdue reimbursement follow-ups",
  "reimbursement-aged": "Aged reimbursement queue",
  "amendment-unassigned": "Unassigned amendments",
  "reimbursement-unassigned": "Unassigned reimbursements",
  "membership-failure": "Membership accounts with payment failures",
  "academy-overdue": "Overdue Academy enrolments",
  "academy-marking": "Academy assessments awaiting marking",
  "academy-inactive": "Academy learning inactive for 7+ days",
  "academy-no-activity": "Academy learning with no recorded activity",
  "target-grossSales": "Gross sales below saved target",
  "target-bookingCount": "Bookings below saved target",
  "target-grossProfit": "Booking gross profit below saved target",
  "target-grossMarginPct": "Gross margin below saved target",
  "target-averageBookingValue": "Average booking value below saved target",
  "target-bookingAgents":
    "Agents assigned to active bookings (provisional) below saved target",
  "target-activeAgents": "Agents who quoted or booked below saved target",
};
const known = (item: HqAttentionItem) =>
  Object.prototype.hasOwnProperty.call(DESTINATIONS, item.key);
const validCount = (value: number | null) =>
  value === null || (Number.isSafeInteger(value) && value >= 0);

/** Renders only the pure rule model. No reads, mutations, timers or stored copies. */
export function HqNeedsAttention({
  input,
  onRetry,
  isRefreshing,
}: HqNeedsAttentionProps) {
  const model = buildHqAttention(input);
  const valid = model.items.filter(
    item => known(item) && validCount(item.count)
  );
  const items = valid.filter(item => item.count === null || item.count > 0);
  const unknown =
    model.incomplete ||
    model.notices.length > 0 ||
    valid.length !== model.items.length;
  function card(item: HqAttentionItem) {
    const target = item.key.startsWith("target-");
    const ReviewLink = target ? "a" : Link;
    return (
      <li
        key={item.key}
        data-attention={item.key}
        className="min-w-0 rounded-lg border border-border bg-background/60 p-3"
      >
        <p
          className={`text-xs font-medium ${item.severity === "high" ? "text-amber-800 dark:text-amber-300" : "text-muted-foreground"}`}
        >
          {target
            ? "Saved target comparison"
            : item.severity === "high"
              ? "Deadline risk"
              : item.key.startsWith("academy-")
                ? "Learning"
                : item.key === "membership-failure"
                  ? "Payment"
                  : "Follow-up"}
        </p>
        <ReviewLink
          href={DESTINATIONS[item.key]}
          className="mt-1 block rounded text-emerald-700 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400"
        >
          <span
            className={`block font-semibold tabular-nums ${item.count === null ? "text-base" : "text-2xl"}`}
          >
            {item.count === null
              ? item.detail
              : item.count.toLocaleString("en-GB")}
          </span>
          <span className="mt-1 block text-sm font-medium">
            {TITLES[item.key]}
          </span>
          <span className="mt-2 block text-xs underline">
            {target
              ? "Review saved targets"
              : item.key === "membership-failure"
                ? "Review payment issues"
                : item.key === "academy-inactive" ||
                    item.key === "academy-no-activity"
                  ? "Open wider learner review"
                  : "Open matching review"}
          </span>
        </ReviewLink>
        <p className="mt-2 text-xs text-muted-foreground">{item.basis}</p>
      </li>
    );
  }
  return (
    <section
      aria-label="Needs attention"
      className="min-w-0 rounded-xl border border-border bg-card p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Needs attention</h2>
        {onRetry && (
          <Button
            variant="ghost"
            size="sm"
            disabled={isRefreshing}
            onClick={onRetry}
          >
            {isRefreshing
              ? "Refreshing attention checks…"
              : "Refresh attention checks"}
          </Button>
        )}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Current queues and saved target shortfalls. Categories can overlap; do
        not add them together. Queue checks are current snapshots, not
        selected-period activity. Target checks compare the full selected
        calendar period, not expected pace.
      </p>
      {items.length > 0 ? (
        <>
          <ol
            className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3"
            aria-label="Prioritised attention checks"
          >
            {items.slice(0, 6).map(card)}
          </ol>
          {items.length > 6 && (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer rounded font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
                More checks ({items.length - 6} categories)
              </summary>
              <ol
                start={7}
                className="mt-3 grid gap-3 sm:grid-cols-2"
                aria-label="Further attention checks"
              >
                {items.slice(6).map(card)}
              </ol>
            </details>
          )}
        </>
      ) : (
        <p role="status" className="mt-4 text-sm">
          {unknown
            ? "No flagged items in the available checks. Some checks are unknown; this is not an all-clear."
            : "No flagged items in these checks."}
        </p>
      )}
      {unknown && (
        <div
          aria-label="Attention check availability"
          role="status"
          className="mt-3 space-y-1 text-xs text-muted-foreground"
        >
          {model.notices.map((notice, index) => (
            <p key={index}>{notice}</p>
          ))}
          {valid.length !== model.items.length && (
            <p>
              Some attention checks could not be verified. Refresh attention
              checks to retry.
            </p>
          )}
        </div>
      )}
      <p className="mt-3 text-xs text-muted-foreground">
        Flight assignment is not tracked; unassigned flights are unknown, not
        zero. Missing checks do not imply that their queues are clear.
      </p>
    </section>
  );
}
export default HqNeedsAttention;
