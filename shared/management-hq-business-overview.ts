import type { HqReport } from "./management-hq-report";

/** Annual/month company totals only. No individual attribution or booking details. */
export interface HqBusinessOverviewInput {
  year: number;
  month?: number;
}

export interface HqBusinessOverview {
  status: "available" | "unavailable";
  /** Available reports always have detailMode=summary and empty detail/agent arrays. */
  report: HqReport | null;
  summaryBuiltAt: string | null;
  sourceVersion: number | null;
  cache: "saved" | "built";
  reason: string | null;
  /** Update observation only; values still require the same exact validated
   * publication commitment. Not proof that Orbit data is current. */
  updateState?: "idle" | "updating" | "attention";
  /** Distinct resolved Portal identities in selected dated provisional agent rows
   * (all cohorts, including pending/cancelled, exactly the existing engine rows).
   * This is participation attributed to the current owner, NOT a verified seller
   * or a distinct business count. Real Portal directory resolution is mandatory.
   */
  provisionalCurrentOwnerParticipationCount: number | null;
  /** Distinct resolved current-owner agent identities with at least one active
   * headline booking (including eligible registered pending), never sellers. */
  provisionalActiveBookingOwnerCount: number | null;
}
