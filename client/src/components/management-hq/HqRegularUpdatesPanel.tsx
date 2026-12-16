import type {
  HqRegularUpdatesOutcome,
  HqRegularUpdatesStatusDto,
} from "@shared/management-hq-regular-updates";
import { Button } from "@/components/ui/button";
const OUTCOME: Record<Exclude<HqRegularUpdatesOutcome, null>, string> = {
  applied:
    "Last recorded check completed successfully (including no-change checks)",
  progress:
    "The last check made progress or deferred for retry; the last complete figures remain visible",
  notdue: "Waiting until the next update is due",
  busy: "Another reporting job was already working; this check did not update the figures",
  needs_attention: "An update could not complete; reporting needs attention",
  full_backfill_required:
    "Orbit requires a new full import; automatic updates have paused",
  disabled: "Automatic updates are switched off",
  config_invalid:
    "Reporting settings need checking on the web service and worker",
  initial_import_active: "The first import has not finished yet",
  noop: "No reporting changes were applied in this check",
};
export interface HqRegularUpdatesPanelProps {
  data?: HqRegularUpdatesStatusDto;
  loading?: boolean;
  busy?: boolean;
  error?: unknown;
  message?: string | null;
  onRefresh: () => void;
  onStart: () => void;
  onPause: () => void;
}
function needsAttention(data: HqRegularUpdatesStatusDto): boolean {
  return (
    data.lastOutcome === "needs_attention" ||
    data.lastOutcome === "full_backfill_required"
  );
}
function updateState(data: HqRegularUpdatesStatusDto): string {
  if (!data.enabledByConfiguration)
    return "Automatic updates are switched off in Railway";
  if (data.currentBindingMatches === false)
    return "Automatic-update settings have changed";
  if (!data.configured) return "Automatic updates need configuration";
  if (needsAttention(data)) return "Automatic updates need attention";
  if (!data.enabled)
    return data.revision === null
      ? "Ready — automatic updates have not been started"
      : "Automatic updates are paused";
  if (!data.lastRunAt || !Number.isFinite(Date.parse(data.lastRunAt)))
    return "Automatic updates are on — waiting for the first scheduled run";
  if (data.lastCheck?.recency === "recent")
    return "Automatic updates are on — recent completed check recorded";
  if (data.lastCheck?.recency === "overdue")
    return "Automatic updates are on — last recorded check is overdue";
  return "Automatic updates are on — last check is unproven";
}
export function HqRegularUpdatesPanel({
  data,
  loading,
  busy,
  error,
  message,
  onRefresh,
  onStart,
  onPause,
}: HqRegularUpdatesPanelProps) {
  const verified = !loading && !error && !!data;
  return (
    <section
      aria-label="Regular reporting updates"
      className="portal-panel min-w-0 mb-6 space-y-2 rounded-lg border border-border/60 bg-muted/20 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 max-sm:flex-col max-sm:items-start">
        <h2 className="text-sm font-semibold">Regular reporting updates</h2>
        <Button
          variant="outline"
          size="sm"
          disabled={loading || busy}
          onClick={onRefresh}
        >
          Refresh update status
        </Button>
      </div>
      {loading ? (
        <p role="status">Checking automatic-update status…</p>
      ) : !verified ? (
        <p role="alert">
          Automatic-update status could not be verified. Use Refresh update
          status to try again.
        </p>
      ) : (
        <>
          <p className="text-sm font-medium">{updateState(data)}</p>
          {needsAttention(data) && (
            <p
              role="alert"
              className="text-sm text-amber-800 dark:text-amber-300"
            >
              Updates could not finish. The last verified complete figures
              remain available; this failed update does not replace them.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Last recorded check:{" "}
            {data.lastRunAt && Number.isFinite(Date.parse(data.lastRunAt))
              ? new Date(data.lastRunAt).toLocaleString()
              : "No run recorded"}
          </p>
          <details className="text-sm" data-update-details>
            <summary className="cursor-pointer rounded font-medium text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25736F]">
              Update settings and details
            </summary>
            <div className="mt-3 space-y-3 border-t pt-3">
              {!data.enabledByConfiguration ? (
                <p className="text-sm text-muted-foreground">
                  Portal has not detected the automatic-update switch. Enable it
                  on the production Portal web service and the existing HQ
                  worker, then deploy both.
                </p>
              ) : data.currentBindingMatches === false ? (
                <p role="alert" className="text-sm text-muted-foreground">
                  The saved request does not match the current reporting
                  settings.
                  {data.enabled
                    ? " Pause regular updates, then"
                    : " When settings are ready,"}{" "}
                  explicitly Start regular updates to use the current settings.
                  Historical results below do not verify these settings. The
                  last complete figures remain available.
                </p>
              ) : !data.configured ? (
                <p className="text-sm text-muted-foreground">
                  The automatic-update switch is on, but other reporting
                  settings are not ready. Check the existing web service and
                  worker configuration.
                </p>
              ) : needsAttention(data) ? (
                <p role="alert" className="text-sm text-muted-foreground">
                  Review the last result below before starting updates again.
                  The last verified complete figures remain available; this
                  failed update does not replace them. This panel does not reset
                  or repair a stopped import.
                </p>
              ) : !data.enabled ? (
                <p className="text-sm text-muted-foreground">
                  {data.revision === null
                    ? "The settings are ready. Click Start regular updates once to allow the existing scheduled worker to keep reporting up to date."
                    : "Scheduled checks are paused. Start regular updates resumes future checks; it does not refresh figures immediately."}
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  The existing scheduled worker can check for Orbit changes
                  without keeping this page open. This status does not mean a
                  job is running right now or that Orbit data is fresh.
                </p>
              )}
              <p className="text-sm text-muted-foreground">
                Last worker check:{" "}
                {data.lastRunAt && Number.isFinite(Date.parse(data.lastRunAt))
                  ? new Date(data.lastRunAt).toLocaleString()
                  : "No run recorded"}
                . Result:{" "}
                {data.lastOutcome &&
                Object.prototype.hasOwnProperty.call(OUTCOME, data.lastOutcome)
                  ? OUTCOME[data.lastOutcome]
                  : "No result recorded"}
                .
              </p>
              {data.lastRunAt &&
                Number.isFinite(Date.parse(data.lastRunAt)) && (
                  <p className="text-sm text-muted-foreground">
                    Historical record only: this saved check is not proven to
                    have used the current settings. Matching the saved request
                    to current settings does not prove which settings produced
                    this result.
                  </p>
                )}
              {data.enabled &&
                data.lastRunAt &&
                Number.isFinite(Date.parse(data.lastRunAt)) &&
                data.lastCheck?.recency !== "recent" &&
                data.lastCheck?.recency !== "overdue" && (
                  <p role="alert" className="text-sm text-muted-foreground">
                    A recent completed check for the current request has not
                    been verified. Wait for a scheduled run, then refresh this
                    saved status.
                  </p>
                )}
              {data.enabled && data.lastCheck?.recency === "overdue" && (
                <p role="alert" className="text-sm text-muted-foreground">
                  The last recorded completed check is older than the configured
                  interval. A later successful scheduled check has not been
                  verified. The worker may be waiting or retrying; check the
                  existing worker before relying on automatic updates.
                </p>
              )}
              {data.lastOutcome === "progress" && (
                <p role="alert" className="text-sm text-muted-foreground">
                  This result does not verify a completed update. The last
                  verified complete figures remain visible while changes are
                  incomplete or waiting for retry.
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                Not-due and busy worker visits do not advance this timestamp; it
                is not a worker heartbeat. A completed check is separate from
                source freshness and does not prove that Orbit data is current.
              </p>
              <div className="portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                <Button
                  onClick={onStart}
                  disabled={
                    busy ||
                    data.enabled ||
                    !data.enabledByConfiguration ||
                    !data.configured
                  }
                >
                  Start regular updates
                </Button>
                <Button
                  variant="outline"
                  onClick={onPause}
                  disabled={busy || !data.enabled}
                >
                  Pause regular updates
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Start allows future scheduled runs; it does not refresh figures
                immediately. Refresh update status only checks the saved status.
                Pause stops future work; an update already in progress may
                finish.
              </p>
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer font-medium">
                  Railway setup details
                </summary>
                <p className="mt-2">
                  Set <code>HQ_REGULAR_BACKGROUND_SYNC_ENABLED=true</code> on
                  both web and worker, plus{" "}
                  <code>HQ_LIVE_SYNC_ENABLED=true</code> and{" "}
                  <code>HQ_LIVE_READ_ENABLED=true</code>. Deploy both production
                  services. Keep the existing worker, credentials and schedule;
                  do not create another worker or repeat the first import. Then
                  refresh this status and click Start regular updates.
                </p>
              </details>
            </div>
          </details>
        </>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </section>
  );
}
