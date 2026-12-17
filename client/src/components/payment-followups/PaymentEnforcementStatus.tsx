import { useState } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { useOwnedCallQuery } from "@/components/staff-calls/useOwnedCallQuery";
import { Button } from "@/components/ui/button";

type Outputs = inferRouterOutputs<AppRouter>["membershipPayments"];
type Evidence = {
  status: Outputs["enforcementStatus"];
  review: Outputs["catchupReview"];
};
const states: Record<string, string> = {
  not_started: "Not started / not configured",
  unknown: "Unknown — evidence unavailable",
  stale: "Stale — review required",
  running: "Running — not a completed check",
  completed: "Completed worker check",
  review_required: "Review required",
  failed: "Failed",
  stopped: "Stopped",
};
const stamp = (value: string | null | undefined) =>
  value && Number.isFinite(Date.parse(value))
    ? new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/London",
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(value)) + " London"
    : "Not recorded";
const amount = (pence: number | null) =>
  pence === null
    ? "Debt amount unknown"
    : new Intl.NumberFormat("en-GB", {
        style: "currency",
        currency: "GBP",
      }).format(pence / 100);
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
function validate(value: Evidence, actorId: number): Evidence {
  const { status, review } = value;
  if (
    !status ||
    !review ||
    status.actorId !== actorId ||
    review.actorId !== actorId ||
    !Number.isFinite(Date.parse(status.readAt)) ||
    !Number.isFinite(Date.parse(review.readAt)) ||
    status.catchupApprovalRequired !== true ||
    review.approvalRequired !== true ||
    typeof status.enabled !== "boolean" ||
    typeof status.controlPresent !== "boolean" ||
    typeof status.providerVerified !== "boolean" ||
    !count(status.pendingEvents) ||
    !count(status.failedEvents) ||
    !status.worker ||
    !states[status.worker.state] ||
    !status.decisions ||
    !count(status.decisions.total) ||
    !count(status.decisions.shown) ||
    status.decisions.limit !== 100 ||
    typeof status.decisions.truncated !== "boolean" ||
    !status.decisions.counts ||
    !Object.values(status.decisions.counts).every(count) ||
    !count(review.total) ||
    review.limit !== 100 ||
    typeof review.truncated !== "boolean" ||
    !Array.isArray(review.items) ||
    review.items.length > 100 ||
    review.items.length > review.total ||
    review.truncated !== review.total > review.items.length
  )
    throw new Error("Unverified enforcement response");
  const ids = new Set<number>();
  for (const row of review.items) {
    if (
      !row ||
      !count(row.userId) ||
      row.userId === 0 ||
      ids.has(row.userId) ||
      !(row.name === null || typeof row.name === "string") ||
      !(row.uniqueAgentId === null || typeof row.uniqueAgentId === "string") ||
      !count(row.failedAttempts) ||
      row.failedAttempts < 3 ||
      !count(row.outstandingCount) ||
      row.outstandingCount < 1 ||
      !(row.outstandingPence === null || count(row.outstandingPence)) ||
      typeof row.reasonFlag !== "boolean" ||
      typeof row.manualReason !== "boolean" ||
      typeof row.historyReviewRequired !== "boolean" ||
      typeof row.processingBlocked !== "boolean" ||
      row.approvalRequired !== true ||
      !Array.isArray(row.blockers) ||
      !row.blockers.every(v => typeof v === "string") ||
      !row.decision ||
      !["recorded", "missing", "unknown", "stale"].includes(row.decision.state)
    )
      throw new Error("Unverified enforcement review");
    ids.add(row.userId);
  }
  return value;
}
/** Private reads are owned by this mounted actor, not the shared query cache. No mutation or setup calls. */
export function PaymentEnforcementStatus({
  refreshKey = "",
  unavailable = false,
}: {
  refreshKey?: string | number;
  unavailable?: boolean;
}) {
  const auth = useAuth();
  const session = usePortalSessionLock();
  const client = trpc.useUtils().client;
  const actor = auth.user;
  const enabled =
    !session.locked &&
    !unavailable &&
    !auth.loading &&
    !auth.error &&
    !!actor &&
    actor.isActive === true &&
    !actor.mustChangePassword &&
    ["admin", "super_admin"].includes(actor.role);
  const identity = `${actor?.id}:${actor?.role}:${refreshKey}:${enabled}`;
  const read = useOwnedCallQuery<Evidence>(
    `payment-enforcement:${identity}`,
    async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          Promise.all([
            client.membershipPayments.enforcementStatus.query(),
            client.membershipPayments.catchupReview.query(),
          ]).then(([status, review]) =>
            validate({ status, review }, actor!.id)
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("Enforcement read timed out")),
              20_000
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    enabled
  );
  const data =
    enabled &&
    !read.isFetching &&
    !read.error &&
    read.data?.status.actorId === actor?.id &&
    read.data?.review.actorId === actor?.id
      ? read.data
      : undefined;
  const [disclosure, setDisclosure] = useState<{
    owner: string;
    revision: number;
    open: boolean;
    userId: number | null;
  }>();
  const current =
    disclosure?.owner === identity &&
    disclosure.revision === read.revision &&
    data
      ? disclosure
      : undefined;
  const open = current?.open ?? false;
  const selected =
    data && current?.userId
      ? data.review.items.find(row => row.userId === current.userId)
      : undefined;
  const refresh = () => {
    setDisclosure(undefined);
    void read.refetch();
  };
  return (
    <section
      aria-label="Membership payment enforcement evidence"
      className="rounded-lg border bg-white p-4 space-y-3 min-w-0"
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h3 className="font-semibold">Payment enforcement evidence</h3>
          <p className="text-xs text-muted-foreground">
            Stored read-only evidence, separate from reminders and email
            processing.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!enabled || read.isFetching}
          onClick={refresh}
        >
          {read.error
            ? "Retry enforcement evidence"
            : "Refresh enforcement evidence"}
        </Button>
      </div>
      <p className="text-sm font-medium text-amber-800">
        Separately approved catch-up required. This review does not enable
        rules, suspend accounts, collect payments or clear retained reasons.
      </p>
      {!enabled ? (
        <p role="status" className="text-sm">
          Enforcement evidence unavailable while the account, session or current
          view is unverified.
        </p>
      ) : read.isFetching ? (
        <p role="status" className="text-sm">
          Loading enforcement evidence… Previous private results are hidden.
        </p>
      ) : !data ? (
        <p role="alert" className="text-sm text-destructive">
          Enforcement evidence could not be verified. No successful refresh is
          implied. Retry the read-only check.
        </p>
      ) : (
        <>
          <dl className="text-sm grid sm:grid-cols-2 gap-2">
            <div>
              <dt className="font-medium">Future rules</dt>
              <dd>
                {!data.status.controlPresent
                  ? "Control unavailable — no activation inferred"
                  : data.status.enabled
                    ? "Enabled by existing control"
                    : "Disabled / paused"}
              </dd>
            </div>
            <div>
              <dt className="font-medium">Worker</dt>
              <dd>{states[data.status.worker.state]}</dd>
            </div>
            <div>
              <dt className="font-medium">Last worker start / finish</dt>
              <dd>
                {stamp(data.status.worker.record?.lastStartedAt)} /{" "}
                {stamp(data.status.worker.record?.lastFinishedAt)}
              </dd>
            </div>
            <div>
              <dt className="font-medium">Last successful worker check</dt>
              <dd>{stamp(data.status.worker.record?.lastSuccessfulAt)}</dd>
            </div>
            <div>
              <dt className="font-medium">
                Current provider / recovery evidence
              </dt>
              <dd>
                {data.status.providerVerified
                  ? "Current complete stored reconciliation"
                  : "Unverified, stale or blocked"}{" "}
                · {data.status.pendingEvents} pending /{" "}
                {data.status.failedEvents} failed events
              </dd>
            </div>
            <div>
              <dt className="font-medium">View read</dt>
              <dd>{stamp(data.status.readAt)} — not provider success</dd>
            </div>
          </dl>
          {data.status.worker.record && (
            <p className="text-xs">
              Worker run {data.status.worker.record.runId}:{" "}
              {data.status.worker.record.processedEvents} processed,{" "}
              {data.status.worker.record.failedEvents} failed,{" "}
              {data.status.worker.record.pendingEvents} pending.{" "}
              {data.status.worker.record.errorCode
                ? `Recorded error: ${data.status.worker.record.errorCode}.`
                : "No recorded worker error."}
            </p>
          )}
          <p className="text-xs">
            {data.status.decisions.total} retained decision records.{" "}
            {data.status.decisions.shown} checked in this bounded read
            {data.status.decisions.truncated
              ? "; remaining records were not inspected"
              : ""}
            . These records are independent of completed emails and do not
            approve historical execution.
          </p>
          <p className="text-xs break-words">
            Checked decision records only:{" "}
            {Object.entries(data.status.decisions.counts)
              .map(([key, n]) => `${key.replaceAll("_", " ")}: ${n}`)
              .join(" · ")}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={open}
            aria-controls="payment-enforcement-catchup"
            onClick={() =>
              setDisclosure({
                owner: identity,
                revision: read.revision,
                open: !open,
                userId: null,
              })
            }
          >
            {open ? "Hide catch-up review" : "Show read-only catch-up review"}
          </Button>
          {open && (
            <div id="payment-enforcement-catchup" className="space-y-3">
              <h4 className="font-semibold">
                Current active, nonexempt threshold accounts
              </h4>
              <p className="text-xs">
                Three or more failed attempts with unresolved debt. CRM-active
                accounts with inconsistent Portal status remain visible as
                blockers. Exempt and non-active CRM memberships are excluded;
                absence here is not an all-clear.
              </p>
              <p className="text-sm">
                {data.review.total} accounts in the whole selection; showing{" "}
                {data.review.items.length} (limit {data.review.limit}).{" "}
                {data.review.truncated
                  ? "Truncated: additional accounts are not displayed."
                  : "Complete bounded selection."}
              </p>
              {data.review.items.length === 0 && (
                <p className="text-sm">
                  No matching accounts were returned by this successful stored
                  read. No catch-up approval or worker health is implied.
                </p>
              )}
              <ul className="space-y-2">
                {data.review.items.map(row => (
                  <li
                    key={row.userId}
                    className="rounded border p-3 space-y-1 text-sm break-words"
                  >
                    <p className="font-medium">
                      {row.name ?? "Name not recorded"} · Agent {row.userId}
                      {row.uniqueAgentId ? ` · ${row.uniqueAgentId}` : ""}
                    </p>
                    <p>
                      {row.failedAttempts} failed attempts ·{" "}
                      {row.outstandingCount} unresolved payments ·{" "}
                      {amount(row.outstandingPence)}
                    </p>
                    <p className="text-xs">
                      Reason flag:{" "}
                      {row.reasonFlag ? "Retained" : "Absent (both SQL NULL)"} ·
                      Manual/other:{" "}
                      {row.manualReason
                        ? "Yes — protected"
                        : "No recorded manual reason"}{" "}
                      · History review:{" "}
                      {row.historyReviewRequired ? "Required" : "Not flagged"}
                    </p>
                    <p className="text-xs">
                      Processing:{" "}
                      {row.processingBlocked
                        ? "Blocked / unverified"
                        : "No listed blocker in this snapshot — not execution approval"}{" "}
                      · Decision evidence: {row.decision.state}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-expanded={selected?.userId === row.userId}
                      onClick={() =>
                        setDisclosure({
                          owner: identity,
                          revision: read.revision,
                          open: true,
                          userId:
                            selected?.userId === row.userId ? null : row.userId,
                        })
                      }
                    >
                      Review evidence for agent {row.userId}
                    </Button>
                  </li>
                ))}
              </ul>
              {selected && (
                <section
                  aria-label={`Selected enforcement evidence for agent ${selected.userId}`}
                  className="rounded border p-3 text-sm space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h5 className="font-semibold">
                      {selected.name ?? "Name not recorded"} · Agent{" "}
                      {selected.userId}
                    </h5>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setDisclosure({
                          owner: identity,
                          revision: read.revision,
                          open: true,
                          userId: null,
                        })
                      }
                    >
                      Close selected evidence
                    </Button>
                  </div>
                  <p>
                    Portal status: {selected.portalStatus}. Last account
                    reconciliation: {stamp(selected.lastSyncedAt)}.
                  </p>
                  <p>
                    User reason:{" "}
                    {selected.userReason === null
                      ? "SQL NULL (absent)"
                      : selected.userReason === ""
                        ? "Empty string retained — not absent"
                        : selected.userReason}
                    . CRM reason:{" "}
                    {selected.crmReason === null
                      ? "SQL NULL (absent)"
                      : selected.crmReason === ""
                        ? "Empty string retained — not absent"
                        : selected.crmReason}
                    .
                  </p>
                  <p>
                    Recorded decision:{" "}
                    {selected.decision.record
                      ? `${selected.decision.record.status.replaceAll("_", " ")} / ${selected.decision.record.reasonCode} at ${stamp(selected.decision.record.evaluatedAt)}`
                      : "Missing or invalid; no prior deferred authorization inferred"}
                    .
                  </p>
                  {selected.blockers.length > 0 ? (
                    <ul className="list-disc pl-5">
                      {selected.blockers.map((text, i) => (
                        <li key={i}>{text}</li>
                      ))}
                    </ul>
                  ) : (
                    <p>
                      No listed blocker in this snapshot. Missing unreceived
                      provider changes cannot be detected; this does not assert
                      readiness to execute.
                    </p>
                  )}
                  <p className="font-medium text-amber-800">
                    Separate human catch-up approval is still required. Retained
                    non_payment and manual reasons are unchanged.
                  </p>
                </section>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
