export const ACADEMY_CAMPAIGN_CSV_HEADERS = [
  "action_code",
  "action_title",
  "instructions",
  "release_date",
  "due_date",
  "momentum_points",
  "award_on",
  "note_required",
  "link_required",
  "upload_required",
] as const;
export const ACADEMY_CAMPAIGN_MAX_ROWS = 500;
export const ACADEMY_CAMPAIGN_MAX_CSV_BYTES = 2 * 1024 * 1024;
export type CampaignStatus = "draft" | "published" | "archived";
export type CampaignAwardOn = "completion" | "staff_approval";
export type CampaignSummary = {
  id: number;
  title: string;
  description: string;
  startDate: string;
  endDate: string;
  status: CampaignStatus;
  actionCount: number;
  participantCount: number;
  joined: boolean;
  completedCount: number;
  points: number;
};
export type CampaignAction = {
  planId: number;
  actionCode: string;
  title: string;
  instructions: string;
  releaseDate: string;
  dueDate: string;
  momentumPoints: number;
  awardOn: CampaignAwardOn;
  noteRequired: boolean;
  linkRequired: boolean;
  uploadRequired: boolean;
  status: string | null;
  released: boolean;
  assignmentId: number | null;
};
export type CampaignLeaderboardEntry = {
  agentId: number;
  agentName: string;
  points: number;
  completedCount: number;
  rank: number;
};
export type CampaignDetail = CampaignSummary & {
  actions: CampaignAction[];
  leaderboard: CampaignLeaderboardEntry[];
  myRank: number | null;
};
export type CampaignImportRow = {
  actionCode: string;
  title: string;
  instructions: string;
  releaseDate: string;
  dueDate: string;
  momentumPoints: number;
  awardOn: CampaignAwardOn;
  noteRequired: boolean;
  linkRequired: boolean;
  uploadRequired: boolean;
};
export type PreviewRow = CampaignImportRow & {
  rowNumber: number;
  duplicateStatus: "new" | "skipped" | "conflict";
  status: "new" | "skipped";
  errors: string[];
};
export type CampaignImportPreview = {
  rows: PreviewRow[];
  errors: string[];
  canImport: boolean;
  newCount: number;
  skippedCount: number;
};
export type CampaignSaveInput = {
  id?: number;
  title: string;
  description: string;
  startDate: string;
  endDate: string;
};

/** Gregorian date-only input. Never let JS normalise impossible dates. */
export function isCampaignDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value &&
    value >= "1970-01-01" &&
    value <= "2037-12-31"
  );
}
const londonFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function campaignLondonDate(date: Date): string {
  const parts = londonFormatter.formatToParts(date);
  const part = (key: string) => parts.find(p => p.type === key)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
/** Midnight is unambiguous in London, including both DST transition days. */
export function campaignLondonMidnight(value: string): Date {
  if (!isCampaignDate(value))
    throw new Error("Use a valid YYYY-MM-DD date (1970–2037).");
  const utc = new Date(`${value}T00:00:00.000Z`);
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(utc)
  );
  return new Date(utc.getTime() - hour * 60 * 60 * 1000);
}
/** Stored tables use TIMESTAMP seconds: inclusive last second of the London day. */
export function campaignLondonEndOfDay(value: string): Date {
  if (!isCampaignDate(value))
    throw new Error("Use a valid YYYY-MM-DD date (1970–2037).");
  const tomorrow = new Date(`${value}T00:00:00.000Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const next = tomorrow.toISOString().slice(0, 10);
  // 2038-01-01 is needed only as the boundary for the final supported day.
  if (next === "2038-01-01") return new Date("2037-12-31T23:59:59.000Z");
  return new Date(campaignLondonMidnight(next).getTime() - 1000);
}
