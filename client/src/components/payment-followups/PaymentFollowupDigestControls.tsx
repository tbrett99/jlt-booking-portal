import React, { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";

const isValidStatus = (
  value: unknown
): value is {
  enabled: boolean;
  canConfigure: boolean;
  setupAvailable: boolean;
} =>
  !!value &&
  typeof value === "object" &&
  "enabled" in value &&
  typeof value.enabled === "boolean" &&
  "canConfigure" in value &&
  typeof value.canConfigure === "boolean" &&
  "setupAvailable" in value &&
  typeof value.setupAvailable === "boolean";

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
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const configure = trpc.membershipPayments.setFollowupDigest.useMutation({
    onSuccess: async result => {
      if (!mounted.current) return;
      setNotice(
        result.enabled
          ? "Staff reminders enabled in Portal. The Railway worker must run before a check or email can be confirmed."
          : "Staff reminders paused. Later scheduled checks cannot send while paused."
      );
      await status.refetch();
    },
    onError: async () => {
      if (!mounted.current) return;
      setNotice(
        "The reminder setting could not be confirmed. Reload the status before trying again."
      );
      try {
        const fresh = await status.refetch();
        if (
          mounted.current &&
          fresh?.isSuccess === true &&
          fresh.status === "success" &&
          !fresh.isError &&
          !fresh.isLoading &&
          !fresh.isFetching &&
          isValidStatus(fresh.data)
        ) {
          setNotice(
            `The update returned an error. Current reminder status is confirmed as ${fresh.data.enabled ? "Enabled" : "Paused"}.`
          );
        }
      } catch {
        // Keep the uncertainty notice when the read-only refresh also fails.
      }
    },
  });
  const raw = status.data;
  const data = isValidStatus(raw) ? raw : undefined;
  const railwayWorker =
    data && "executionMode" in data && data.executionMode === "railway_worker";
  const actionDisabled =
    configure.isPending ||
    status.isLoading ||
    status.isFetching ||
    status.isError ||
    (!data?.enabled && !data?.setupAvailable);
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
      <div className="flex items-center justify-between gap-3 flex-wrap portal-action-row max-sm:flex-col max-sm:items-stretch">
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
            disabled={actionDisabled}
            onClick={() => {
              if (!data.canConfigure || actionDisabled) return;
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
      {railwayWorker && (
        <p className="text-xs text-muted-foreground">
          {!data.setupAvailable
            ? "Railway worker setup is required. Configure the separate reminder service and enable its worker setting on both services."
            : data.enabled && !data.lastRunAt
              ? "Enabled in Portal; waiting for the first Railway worker check. You can close this page."
              : "Runs through the separate Railway reminder worker. A saved setting alone does not confirm execution or email delivery."}
        </p>
      )}
      {data && (
        <dl className="text-xs grid sm:grid-cols-2 gap-1 min-w-0 portal-form-grid">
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
            disabled={status.isLoading || status.isFetching}
            onClick={async () => {
              try {
                await status.refetch();
              } catch {
                // Reload is read-only; a failure must never trigger a mutation.
              }
            }}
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
