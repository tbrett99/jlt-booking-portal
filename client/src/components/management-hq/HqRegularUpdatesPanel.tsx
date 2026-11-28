import type {
  HqRegularUpdatesOutcome,
  HqRegularUpdatesStatusDto,
} from "@shared/management-hq-regular-updates";
import { Button } from "@/components/ui/button";
const OUTCOME: Record<Exclude<HqRegularUpdatesOutcome, null>, string> = {
  applied: "Saved reporting updates applied",
  progress: "A reporting batch made progress",
  notdue: "Not yet due",
  busy: "Another reporting operation held the worker lock",
  needs_attention: "Reporting needs attention",
  full_backfill_required: "Full backfill required; automatic catch-up stopped",
  disabled: "Worker updates disabled",
  config_invalid: "Worker configuration needs attention",
  initial_import_active: "Initial import still active",
  noop: "No changes required",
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
        <p role="status">Checking saved regular-update status…</p>
      ) : !verified ? (
        <p role="alert">
          Regular-update status could not be verified. No action is available;
          refresh status to retry.
        </p>
      ) : (
        <>
          <p className="text-sm font-medium">
            {!data.enabled
              ? "Regular updates are off"
              : data.enabledByConfiguration && data.configured
                ? "Waiting for next worker run"
                : "Saved update intent is enabled; worker configuration is off or incomplete"}
          </p>
          <p className="text-xs text-muted-foreground">
            Configuration switch: {data.enabledByConfiguration ? "on" : "off"} ·
            settings: {data.configured ? "ready" : "not ready"} · saved
            revision: {data.revision ?? "not saved"}. Last run:{" "}
            {data.lastRunAt && Number.isFinite(Date.parse(data.lastRunAt))
              ? new Date(data.lastRunAt).toLocaleString()
              : "not recorded"}
            . Outcome:{" "}
            {data.lastOutcome &&
            Object.prototype.hasOwnProperty.call(OUTCOME, data.lastOutcome)
              ? OUTCOME[data.lastOutcome]
              : "not recorded"}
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
        Default OFF. Owner Railway configuration: set{" "}
        <code>HQ_REGULAR_BACKGROUND_SYNC_ENABLED=true</code> on both web and
        worker, plus <code>HQ_LIVE_SYNC_ENABLED=true</code> and{" "}
        <code>HQ_LIVE_READ_ENABLED=true</code>. Preserve the existing
        first-import worker configuration and schedule.
      </p>
      <p className="text-xs text-muted-foreground">
        Start saves intent for a future scheduled worker run. It does not start
        an import, invoke a worker, or refresh reporting immediately. Refresh
        status is read-only. Pause saves paused intent; a batch already in
        flight may finish.
      </p>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </section>
  );
}
