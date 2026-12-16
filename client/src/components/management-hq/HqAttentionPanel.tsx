import { Link } from "wouter";
import type { HqPortalSectionData } from "@shared/management-hq-portal-overview";
import type { HqPortalStates } from "./HqBusinessOverview";

export interface HqAttentionPanelProps {
  portal: HqPortalStates;
  /** Optional extra guard; the HQ page already withholds mismatched periods. */
  year?: number;
  month?: number;
}

type AttentionSection = "workload" | "academy" | "membership";
type AttentionItem = {
  key: string;
  label: string;
  count: number;
  reason: string;
  href: string;
  queue: string;
  severity:
    | "Deadline risk"
    | "Follow-up"
    | "Unassigned"
    | "Learning"
    | "Payment";
};
const validCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const number = (value: number) => value.toLocaleString("en-GB");

/** Aggregate queue signals only. No queries, financial sources or mutations. */
export function HqAttentionPanel({
  portal,
  year,
  month,
}: HqAttentionPanelProps) {
  const notices: string[] = [];
  function section<S extends AttentionSection>(
    name: S
  ): HqPortalSectionData[S] | null {
    const state = portal[name];
    const label =
      name === "academy"
        ? "Academy"
        : name === "membership"
          ? "Membership"
          : "Workload";
    if (state?.isLoading) {
      notices.push(`${label} checks loading…`);
      return null;
    }
    if (
      state?.error ||
      state?.data?.section !== name ||
      (year !== undefined &&
        (state.data.period.year !== year ||
          state.data.period.month !== (month ?? null)))
    ) {
      notices.push(`${label} checks unavailable. Refresh overview to retry.`);
      return null;
    }
    if (state.data.status !== "available") {
      notices.push(
        name === "workload" && state.data.reason === "PERIOD_NOT_STARTED"
          ? "Workload checks unavailable: the selected period has not started yet."
          : `${label} checks unavailable. Refresh overview to retry.`
      );
      return null;
    }
    // The section discriminator was checked above; never use a different section's payload.
    return state.data.data as HqPortalSectionData[S];
  }
  const workload = section("workload");
  const academy = section("academy");
  const membership = section("membership");
  const items: AttentionItem[] = [];
  function add(item: Omit<AttentionItem, "count">, value: unknown) {
    if (!validCount(value)) {
      notices.push(
        `${item.label}: count unavailable. Refresh overview to retry.`
      );
    } else if (value > 0) {
      items.push({ ...item, count: value });
    }
  }
  if (workload) {
    const amendment = workload.summaries.find(
      row => row.domain === "amendment"
    );
    const flight = workload.summaries.find(row => row.domain === "flight");
    const reimbursement = workload.summaries.find(
      row => row.domain === "reimbursement"
    );
    // Fixed risk order, independent of incoming summary order or magnitude.
    add(
      {
        key: "flight-deadline",
        label:
          "Flight requests with ticketing deadlines overdue or within 24 hours",
        reason:
          "Outstanding requests; either deadline for a combined request. Includes overdue deadlines.",
        href: "/flights",
        queue: "flight",
        severity: "Deadline risk",
      },
      flight?.urgent
    );
    add(
      {
        key: "amendment-departure",
        label: "Urgent amendments",
        reason:
          "Outstanding amendments departing today through the next 7 London calendar days, inclusive.",
        href: "/amendments",
        queue: "amendments",
        severity: "Deadline risk",
      },
      amendment?.urgent
    );
    // Reimbursement urgent is the same signal as overdueFollowUps; do not list it twice.
    add(
      {
        key: "reimbursement-followup",
        label: "Overdue reimbursement follow-ups",
        reason:
          "Outstanding pending or awaiting-agent items with a follow-up earlier than the workload snapshot.",
        href: "/admin/reimbursements",
        queue: "reimbursements",
        severity: "Follow-up",
      },
      reimbursement?.overdueFollowUps
    );
    add(
      {
        key: "amendment-unassigned",
        label: "Unassigned amendments",
        reason: "Outstanding amendments with no recorded assignee.",
        href: "/amendments",
        queue: "amendments",
        severity: "Unassigned",
      },
      amendment?.unassigned
    );
    add(
      {
        key: "reimbursement-unassigned",
        label: "Unassigned reimbursements",
        reason: "Outstanding reimbursements with no recorded assignee.",
        href: "/admin/reimbursements",
        queue: "reimbursements",
        severity: "Unassigned",
      },
      reimbursement?.unassigned
    );
  }
  if (academy) {
    add(
      {
        key: "academy-overdue",
        label: "Overdue Academy enrolments",
        reason: "Current overdue enrolments, not unique learners.",
        href: "/admin/academy/actions",
        queue: "Academy actions",
        severity: "Learning",
      },
      academy.due.overdue
    );
    add(
      {
        key: "academy-marking",
        label: "Academy assessments awaiting marking",
        reason: "Current assessment marking queue.",
        href: "/admin/academy/insights",
        queue: "Academy insights",
        severity: "Learning",
      },
      academy.assessments.awaitingMarking
    );
  }
  if (membership) {
    add(
      {
        key: "membership-failure",
        label: "Membership accounts with payment failures",
        reason: "Accounts, not the number or value of failed payments.",
        href: "/crm/memberships",
        queue: "memberships",
        severity: "Payment",
      },
      membership.accountsWithPaymentFailures
    );
  }
  const incomplete = notices.length > 0;
  const card = (item: AttentionItem) => (
    <li
      key={item.key}
      className="min-w-0 rounded-lg border border-slate-200 p-3 dark:border-slate-700"
      data-attention={item.key}
    >
      <p
        className={`text-xs font-medium ${item.severity === "Deadline risk" ? "text-amber-800 dark:text-amber-300" : "text-muted-foreground"}`}
      >
        {item.severity}
      </p>
      <Link
        href={item.href}
        className="mt-1 block rounded text-emerald-700 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25736F] dark:text-emerald-400"
      >
        <span className="block text-2xl font-semibold tabular-nums">
          {number(item.count)}
        </span>
        <span className="block text-sm font-medium">{item.label}</span>
        <span className="mt-2 block text-xs underline">
          Open full {item.queue} queue
        </span>
      </Link>
      <p className="mt-2 text-xs text-muted-foreground">{item.reason}</p>
    </li>
  );
  return (
    <section
      aria-label="Needs attention"
      className="portal-panel min-w-0 rounded-xl border border-border bg-card p-5"
    >
      <h2 className="text-lg font-semibold">Needs attention</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Current queues, not selected-period counts. Categories can overlap; do
        not add them together. Links open existing queues, not filtered records.
      </p>
      {items.length > 0 ? (
        <>
          <ol
            className="min-w-0 mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3"
            aria-label="Prioritised attention checks"
          >
            {items.slice(0, 6).map(card)}
          </ol>
          {items.length > 6 && (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer font-medium">
                More checks ({items.length - 6} categories)
              </summary>
              <ol
                start={7}
                className="min-w-0 mt-3 grid gap-3 sm:grid-cols-2"
                aria-label="Further attention checks"
              >
                {items.slice(6).map(card)}
              </ol>
            </details>
          )}
        </>
      ) : (
        <p className="mt-4 text-sm">
          {incomplete
            ? "No flagged items in the available checks. Some checks are unknown; this is not an all-clear."
            : "No flagged items in these checks."}
        </p>
      )}
      {workload && (
        <p className="mt-3 text-xs text-muted-foreground">
          Flight assignment is not tracked; unassigned flights are unknown, not
          zero.
        </p>
      )}
      {incomplete && (
        <div
          className="mt-3 space-y-1 text-xs text-muted-foreground"
          aria-label="Attention check availability"
          role={
            portal.workload?.isLoading ||
            portal.academy?.isLoading ||
            portal.membership?.isLoading
              ? "status"
              : undefined
          }
        >
          {notices.map(notice => (
            <p key={notice}>{notice}</p>
          ))}
        </div>
      )}
    </section>
  );
}
export default HqAttentionPanel;
