export const HQ_REGULAR_UPDATES_DATASET_ID =
  "live:company:orbit:v1:regular-updates" as const;
export const HQ_REGULAR_UPDATES_FORMAT = "hq-regular-updates-v1" as const;
export const HQ_REGULAR_UPDATES_MAX_BYTES = 4096;

export const HQ_REGULAR_REQUIRED_SETTINGS = [
  "DATABASE_URL",
  "HQ_ORBIT_REPORTING_BASE_URL",
  "HQ_ORBIT_REPORTING_API_KEY",
  "HQ_PORTAL_SYNC_TOKEN",
  "HQ_LIVE_SYNC_ENABLED",
  "HQ_LIVE_READ_ENABLED",
  "HQ_LIVE_INTERVAL_SECONDS",
  "HQ_LIVE_FRESHNESS_SECONDS",
  "HQ_INITIAL_BACKGROUND_ENABLED",
  "HQ_REGULAR_BACKGROUND_SYNC_ENABLED",
] as const;

export type HqRegularUpdatesStatus = "enabled" | "paused";
export type HqRegularUpdatesOutcome =
  | "applied"
  | "progress"
  | "notdue"
  | "busy"
  | "needs_attention"
  | "full_backfill_required"
  | "disabled"
  | "config_invalid"
  | "initial_import_active"
  | "noop"
  | null;

export type HqRegularUpdatesIntent = {
  format: typeof HQ_REGULAR_UPDATES_FORMAT;
  version: number;
  sourceBinding: string;
  actorId: number;
  status: HqRegularUpdatesStatus;
  createdAtMs: number;
  updatedAtMs: number;
  /** Last completed historical run, retained across explicit paused rebinding. */
  lastRunAtMs: number | null;
  lastOutcome: Exclude<HqRegularUpdatesOutcome, null> | null;
};

export type HqRegularUpdatesStatusDto = {
  enabledByConfiguration: boolean;
  configured: boolean;
  revision: number | null;
  enabled: boolean;
  actorId: number | null;
  /** Historical run/outcome, not evidence that a newly selected binding ran. */
  lastRunAt: string | null;
  lastOutcome: HqRegularUpdatesOutcome;
  requiredSettings: readonly string[];
};

/** Safe native outcome only; no cursor, binding, entity, lease or credential. */
export type HqRegularUpdatesRunResult = {
  status: Exclude<HqRegularUpdatesOutcome, null>;
  errorCode?: string;
};
