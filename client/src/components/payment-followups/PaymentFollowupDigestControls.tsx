import React, { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";

const displayDate = (value: Date | string | null | undefined) =>
  value
    ? new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/London",
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(value)) + " London"
    : "Not yet";

export function PaymentFollowupDigestControls() {
  const status = trpc.membershipPayments.followupDigestStatus.useQuery(
    undefined,
    { retry: false, refetchOnWindowFocus: true }
  );
  const [notice, setNotice] = useState<string | null>(null);
  const configure = trpc.membershipPayments.setFollowupDigest.useMutation({
    onSuccess: async result => {
      setNotice(
        result.enabled
          ? "Daily staff reminders enabled. The next scheduled London weekday check will select current work."
          : "Staff reminders paused. Later scheduled checks cannot send while paused."
      );
      await status.refetch();
    },
    onError: async () => {
      setNotice(
        "The reminder setting could not be confirmed. Reload the status before trying again."
      );
      await status.refetch();
    },
  });
  const raw = status.data;
  const data =
    raw &&
    typeof raw.enabled === "boolean" &&
    typeof raw.canConfigure === "boolean" &&
    typeof raw.setupAvailable === "boolean"
      ? raw
      : undefined;
  const label = data?.enabled
    ? "Enabled"
    : data && !data.setupAvailable
      ? "Setup unavailable"
      : "Paused";
  const unresolved = data
    ? (data.deliveryCounts?.review ?? 0) +
      (data.deliveryCounts?.sending ?? 0) +
      (data.deliveryCounts?.failed ?? 0)
    : 0;
  return (
    <section
      aria-label="Payment follow-up staff reminders"
      className="rounded-lg border p-4 space-y-3"
    >
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h3 className="font-semibold">Staff follow-up digest</h3>
          <p className="text-sm text-muted-foreground">
            {status.isLoading
              ? "Loading reminder status…"
              : status.isError || !data
                ? "Status unavailable"
                : label}{" "}
            · Counts only · London weekday mornings
          </p>
        </div>
        {data?.canConfigure && (
          <Button
            type="button"
            size="sm"
            variant={data.enabled ? "outline" : "default"}
            disabled={
              configure.isPending || (!data.enabled && !data.setupAvailable)
            }
            onClick={() => {
              setNotice(null);
              configure.mutate({ enabled: !data.enabled });
            }}
          >
            {configure.isPending
              ? "Updating…"
              : data.enabled
                ? "Pause staff reminders"
                : "Enable staff reminders"}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Assigned active administrators receive due, overdue and never-contacted
        actionable counts. Max receives exceptions. No agent chasers or
        financial changes. At most one summary per recipient each day; provider
        acceptance is not delivery.
      </p>
      {data && (
        <dl className="text-xs grid sm:grid-cols-2 gap-1">
          <div>
            <dt className="inline font-medium">Last check: </dt>
            <dd className="inline">{displayDate(data.lastRunAt)}</dd>
          </div>
          <div>
            <dt className="inline font-medium">Last successful check: </dt>
            <dd className="inline">{displayDate(data.lastSuccessAt)}</dd>
          </div>
        </dl>
      )}
      {data?.lastError && (
        <p role="alert" className="text-sm text-destructive">
          {data.lastError}
        </p>
      )}
      {unresolved > 0 && (
        <p role="alert" className="text-sm text-destructive">
          {unresolved} delivery record(s) require attention. Uncertain or
          interrupted sends are never automatically resent. Contact Max Kelly to
          review.
        </p>
      )}
      {status.isError && (
        <p role="alert" className="text-sm text-destructive">
          Reminder status could not be loaded.{" "}
          <button
            type="button"
            className="underline"
            onClick={() => void status.refetch()}
          >
            Reload status
          </button>
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {data && !data.canConfigure && (
        <p className="text-xs text-muted-foreground">
          Only an active super administrator can enable or pause reminders.
        </p>
      )}
    </section>
  );
}
