import type {
  HqRegularUpdatesOutcome,
  HqRegularUpdatesStatusDto,
} from "@shared/management-hq-regular-updates";
import { Button } from "@/components/ui/button";
const OUTCOME: Record<Exclude<HqRegularUpdatesOutcome, null>, string> = {
  applied: "Latest reporting changes saved",
  progress:
    "The last check made progress; the last complete figures remain visible",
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
  if (!data.configured) return "Automatic updates need configuration";
  if (needsAttention(data)) return "Automatic updates need attention";
  if (!data.enabled)
    return data.revision === null
      ? "Ready — automatic updates have not been started"
      : "Automatic updates are paused";
  return data.lastRunAt && Number.isFinite(Date.parse(data.lastRunAt))
    ? "Automatic updates are on"
    : "Automatic updates are on — waiting for the first scheduled run";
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
      className="mb-6 space-y-3 rounded-xl border border-border bg-card p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Regular reporting updates</h2>
        <Button
          variant="outline"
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
          {!data.enabledByConfiguration ? (
            <p className="text-sm text-muted-foreground">
              Portal has not detected the automatic-update switch. Enable it on
              the production Portal web service and the existing HQ worker, then
              deploy both.
            </p>
          ) : !data.configured ? (
            <p className="text-sm text-muted-foreground">
              The automatic-update switch is on, but other reporting settings
              are not ready. Check the existing web service and worker
              configuration.
            </p>
          ) : needsAttention(data) ? (
            <p className="text-sm text-muted-foreground">
              Review the last result below before starting updates again. The
              last complete figures remain available; this panel does not reset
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
              The existing scheduled worker can check for Orbit changes without
              keeping this page open. This status does not mean a job is running
              right now or that Orbit data is fresh.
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
          <div className="flex flex-wrap gap-2">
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
        </>
      )}
      <p className="text-xs text-muted-foreground">
        Start allows future scheduled runs; it does not refresh figures
        immediately. Refresh update status only checks the saved status. Pause
        stops future work; an update already in progress may finish.
      </p>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer font-medium">
          Railway setup details
        </summary>
        <p className="mt-2">
          Set <code>HQ_REGULAR_BACKGROUND_SYNC_ENABLED=true</code> on both web
          and worker, plus <code>HQ_LIVE_SYNC_ENABLED=true</code> and{" "}
          <code>HQ_LIVE_READ_ENABLED=true</code>. Deploy both production
          services. Keep the existing worker, credentials and schedule; do not
          create another worker or repeat the first import. Then refresh this
          status and click Start regular updates.
        </p>
      </details>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </section>
  );
}
