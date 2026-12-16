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
  // Only safe, known labels are surfaced; raw provider errors never reach the UI.
  const missingSections = ["Workload", "Membership", "Academy"].filter(label =>
    model.notices.some(notice => notice.startsWith(`${label} checks`))
  );
  function card(item: HqAttentionItem) {
    return (
      <li
        key={item.key}
        data-attention={item.key}
        className="min-w-0 rounded-lg border border-border bg-background/60 p-3"
      >
        <p
          className={`text-xs font-medium ${item.severity === "high" ? "text-amber-800 dark:text-amber-300" : "text-muted-foreground"}`}
        >
          {item.severity === "high"
            ? "Deadline risk"
            : item.key.startsWith("academy-")
              ? "Learning"
              : item.key === "membership-failure"
                ? "Payment"
                : "Follow-up"}
        </p>
        <Link
          href={DESTINATIONS[item.key]}
          className="mt-1 block rounded text-emerald-700 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25736F] dark:text-emerald-400"
        >
          <span className="font-semibold tabular-nums">
            {item.count === null
              ? item.detail
              : item.count.toLocaleString("en-GB")}
          </span>{" "}
          <span className="text-sm font-medium">{TITLES[item.key]}</span>
          <span className="mt-1 block text-xs underline">
            {item.key === "membership-failure"
              ? "Review payment issues (wider account review)"
              : item.key === "academy-marking"
                ? "Open wider assessment review"
                : item.key === "academy-inactive" ||
                    item.key === "academy-no-activity"
                  ? "Open wider learner review"
                  : "Open matching review"}
          </span>
        </Link>
        <details className="mt-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25736F]">
            Check scope
          </summary>
          <p className="mt-1">{item.basis}</p>
        </details>
      </li>
    );
  }
  return (
    <section
      aria-label="Needs attention"
      className="portal-panel min-w-0 rounded-xl border border-border bg-card p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 max-sm:flex-col max-sm:items-start">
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
        Now · current snapshots, not selected-period activity. Categories can
        overlap; do not add them together. Deadline checks first, then follow-up
        checks — not a calculated priority score.
      </p>
      {unknown && (
        <div
          aria-label="Attention check availability"
          role="status"
          className="mt-3 text-sm text-amber-800 dark:text-amber-300"
        >
          <p>
            Some checks unavailable or loading — not an all-clear.
            {missingSections.length > 0
              ? ` Affected: ${missingSections.join(", ")}.`
              : " A queue count or age could not be verified."}
          </p>
          <details className="mt-1 text-xs">
            <summary className="cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25736F]">
              Missing check details
            </summary>
            {model.notices.map((notice, index) => (
              <p className="mt-1" key={index}>
                {notice}
              </p>
            ))}
            {valid.length !== model.items.length && (
              <p>
                Some attention checks could not be verified. Refresh attention
                checks to retry.
              </p>
            )}
          </details>
        </div>
      )}
      {items.length > 0 ? (
        <>
          <ol
            className="min-w-0 mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3"
            aria-label="Current risk shortlist"
          >
            {items.slice(0, 3).map(card)}
          </ol>
          {items.length > 3 && (
            <details className="mt-3 text-sm" data-attention-more>
              <summary className="cursor-pointer rounded font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25736F]">
                More checks ({items.length - 3} categories)
              </summary>
              <ol
                start={4}
                className="min-w-0 mt-3 grid gap-3 sm:grid-cols-2"
                aria-label="Further attention checks"
              >
                {items.slice(3).map(card)}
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
      <p className="mt-3 text-xs text-muted-foreground">
        Flight assignment is not tracked; unassigned flights are unknown, not
        zero. Missing checks do not imply that their queues are clear.
      </p>
    </section>
  );
}
export default HqNeedsAttention;
