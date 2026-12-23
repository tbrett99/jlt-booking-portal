import type { AgreementFeeSchedule } from "@shared/agreement-fee-schedule";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";

/** Real RPC contracts; type drift cannot be masked by a transport cast. */
export type TermsFeesOverview =
  inferRouterOutputs<AppRouter>["termsFees"]["getOverview"];
export type FeesOverview = TermsFeesOverview["fees"];
export type FeePublication = FeesOverview["publications"][number];
export type PublishFeesInput =
  inferRouterInputs<AppRouter>["termsFees"]["publishFees"];
export type PublishFeesResult =
  inferRouterOutputs<AppRouter>["termsFees"]["publishFees"];
export const feeColumns = [
  { key: "joiningFeePence", label: "Joining fee" },
  { key: "businessClassMonthlyPence", label: "Business Class monthly" },
  { key: "firstClassMonthlyPence", label: "First Class monthly" },
] as const;
export type FeeKey = (typeof feeColumns)[number]["key"];
export type FeeDraft = Record<"solo" | "duo" | "trio", Record<FeeKey, string>>;
export const membershipLabel = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1);

export function decimalPounds(pence: number): string {
  return `${Math.floor(pence / 100)}.${String(pence % 100).padStart(2, "0")}`;
}
/** Parse digits into integer pence; never multiply a floating-point GBP value. */
export function parsePounds(value: string): number | null {
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(value)) return null;
  const [pounds, fraction = ""] = value.split(".");
  const pence =
    parseInt(pounds, 10) * 100 + parseInt(fraction.padEnd(2, "0"), 10);
  return Number.isSafeInteger(pence) && pence >= 1 && pence <= 99_999_999
    ? pence
    : null;
}
export function draftFrom(schedule: AgreementFeeSchedule): FeeDraft {
  return Object.fromEntries(
    schedule.prices.map(row => [
      row.membershipType,
      Object.fromEntries(
        feeColumns.map(({ key }) => [key, decimalPounds(row[key])])
      ),
    ])
  ) as FeeDraft;
}
export function pricesFrom(
  draft: FeeDraft
): AgreementFeeSchedule["prices"] | null {
  const rows = (["solo", "duo", "trio"] as const).map(membershipType => {
    const joiningFeePence = parsePounds(draft[membershipType].joiningFeePence);
    const businessClassMonthlyPence = parsePounds(
      draft[membershipType].businessClassMonthlyPence
    );
    const firstClassMonthlyPence = parsePounds(
      draft[membershipType].firstClassMonthlyPence
    );
    if (
      joiningFeePence === null ||
      businessClassMonthlyPence === null ||
      firstClassMonthlyPence === null
    )
      return null;
    return {
      membershipType,
      joiningFeePence,
      businessClassMonthlyPence,
      firstClassMonthlyPence,
    };
  });
  return rows.every(row => row !== null)
    ? (rows as AgreementFeeSchedule["prices"])
    : null;
}
export function londonDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) =>
    parts.find(value => value.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
export function nextDate(date: string): string {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}
export function validDate(date: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(`${date}T12:00:00Z`)) &&
    new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) === date
  );
}
export function minimumEffectiveDate(
  fees: FeesOverview,
  now = new Date()
): string {
  const tomorrow = nextDate(londonDate(now));
  const last = fees.publications.reduce((latest, row) => {
    const date = londonDate(new Date(row.effectiveFrom));
    return date > latest ? date : latest;
  }, "");
  return last && nextDate(last) > tomorrow ? nextDate(last) : tomorrow;
}
export function displayDate(value: string | Date | null): string {
  if (value === null) return "Date not supplied";
  const date =
    value instanceof Date
      ? value
      : new Date(value.length === 10 ? `${value}T12:00:00Z` : value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/London",
        day: "numeric",
        month: "long",
        year: "numeric",
      }).format(date)
    : "Date unavailable";
}
/** Never turn an untrusted protocol into a clickable document link. */
export function safeDocumentUrl(
  value: string | null | undefined
): string | null {
  if (!value || value.startsWith("//")) return null;
  if (value.startsWith("/") && !/[\\\u0000-\u001f]/.test(value)) return value;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}
