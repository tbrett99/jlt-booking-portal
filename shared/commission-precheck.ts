import { z } from "zod";

export const PRECHECK_STATUSES = [
  "ready",
  "top_up_required",
  "hold",
  "unchecked",
] as const;
export const PRECHECK_LABELS = {
  ready: "Ready",
  top_up_required: "Top up required",
  hold: "Hold",
  unchecked: "Unchecked",
  stale: "Stale",
} as const;
export const PRECHECK_MAX_BATCH = 100;
export const PRECHECK_MAX_READ = 2000;
export const PRECHECK_FRESH_MS = 24 * 60 * 60 * 1000;
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const revision = z.number().int().min(0).max(2_000_000_000);
const timestamp = z
  .string()
  .datetime({ offset: false })
  .refine(s => Number.isFinite(Date.parse(s)), "Use a UTC timestamp");
const note = z
  .string()
  .trim()
  .max(240)
  .refine(s => !/[\u0000-\u001f\u007f]/.test(s), "Use plain single-line text");
export const precheckStatusSchema = z.enum(PRECHECK_STATUSES);
export const precheckWriteSchema = z
  .object({
    booking_id: id,
    precheck_status: precheckStatusSchema,
    precheck_note: note,
    precheck_pts_summary: note.nullable().optional(),
    precheck_checked_at: timestamp,
    precheck_pts_observed_at: timestamp.nullable().optional(),
    source_token: z.string().regex(/^[a-f0-9]{64}$/),
    expected_revision: revision,
  })
  .strict();
export const precheckBatchSchema = z
  .object({
    results: z.array(precheckWriteSchema).min(1).max(PRECHECK_MAX_BATCH),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (new Set(v.results.map(r => r.booking_id)).size !== v.results.length)
      ctx.addIssue({ code: "custom", message: "Duplicate booking IDs" });
  });
export const precheckReadSchema = z
  .object({ bookingIds: z.array(id).min(1).max(PRECHECK_MAX_READ) })
  .strict()
  .refine(
    v => new Set(v.bookingIds).size === v.bookingIds.length,
    "Duplicate booking IDs"
  );
export type PrecheckWrite = z.infer<typeof precheckWriteSchema>;
export interface PrecheckRecord {
  bookingId: number;
  revision: number;
  status: (typeof PRECHECK_STATUSES)[number];
  note: string;
  ptsSummary: string | null;
  checkedAt: string;
  ptsObservedAt: string | null;
  receivedAt: string;
  checkedBy: string;
  actorKind: "staff" | "bot";
  sourceFingerprint: string;
}
export interface PrecheckView {
  bookingId: number;
  revision: number;
  sourceFingerprint: string;
  orbitRevision: string | null;
  ptsRef: string | null;
  orbitRef: string | null;
  record: PrecheckRecord | null;
  displayStatus: (typeof PRECHECK_STATUSES)[number] | "stale";
  staleReason: string | null;
}
export interface PrecheckReadResult {
  actorId: number;
  asOf: string;
  rows: PrecheckView[];
}
export type PrecheckErrorCode =
  | "INPUT_INVALID"
  | "AUTH_DENIED"
  | "SOURCE_CHANGED"
  | "REVISION_CONFLICT"
  | "STAFF_OWNED"
  | "NOT_DUE"
  | "UNAVAILABLE";
export class PrecheckError extends Error {
  constructor(public readonly code: PrecheckErrorCode) {
    super(code);
    this.name = "PrecheckError";
  }
}
export function validatePrecheckTime(value: PrecheckWrite, now: Date): void {
  const checked = Date.parse(value.precheck_checked_at),
    observed = value.precheck_pts_observed_at
      ? Date.parse(value.precheck_pts_observed_at)
      : null;
  if (
    !Number.isFinite(now.getTime()) ||
    checked > now.getTime() + 60_000 ||
    checked < now.getTime() - PRECHECK_FRESH_MS ||
    (observed !== null &&
      (observed > checked || observed < now.getTime() - PRECHECK_FRESH_MS))
  )
    throw new PrecheckError("INPUT_INVALID");
  if (value.precheck_status === "ready" && observed === null)
    throw new PrecheckError("INPUT_INVALID");
}
export function precheckDisplay(
  record: PrecheckRecord | null,
  sourceFingerprint: string,
  now: Date
): Pick<PrecheckView, "displayStatus" | "staleReason"> {
  if (!record || record.status === "unchecked")
    return { displayStatus: "unchecked", staleReason: null };
  if (record.sourceFingerprint !== sourceFingerprint)
    return {
      displayStatus: "stale",
      staleReason: "File data changed — recheck required.",
    };
  const checked = Date.parse(record.checkedAt),
    observed = record.ptsObservedAt ? Date.parse(record.ptsObservedAt) : null;
  if (
    !Number.isFinite(checked) ||
    checked > now.getTime() + 60_000 ||
    now.getTime() - checked > PRECHECK_FRESH_MS ||
    (observed !== null &&
      (!Number.isFinite(observed) ||
        observed > checked ||
        now.getTime() - observed > PRECHECK_FRESH_MS))
  )
    return {
      displayStatus: "stale",
      staleReason: "Check is over 24 hours old — recheck required.",
    };
  if (record.status === "ready" && observed === null)
    return {
      displayStatus: "stale",
      staleReason: "Current PTS observation is missing.",
    };
  return { displayStatus: record.status, staleReason: null };
}
export function precheckMatchesFilter(
  row: PrecheckView | undefined,
  filter: "all" | (typeof PRECHECK_STATUSES)[number]
): boolean {
  if (filter === "all") return true;
  const status = row?.displayStatus ?? "unchecked";
  return filter === "unchecked"
    ? status === "unchecked" || status === "stale"
    : status === filter;
}
