import { z } from "zod";

export const ptsFileIncomeReadSchema = z
  .object({ year: z.number().int().min(2000).max(2100) })
  .strict();
export const PTS_FILE_INCOME_ERROR_CODES = [
  "INPUT_INVALID",
  "AUTH_DENIED",
  "REVISION_CONFLICT",
  "STORE_UNAVAILABLE",
  "INVALID_PERSISTED_STATE",
  "CONFIG_INVALID",
] as const;
export type PtsFileIncomeErrorCode =
  (typeof PTS_FILE_INCOME_ERROR_CODES)[number];
export class PtsFileIncomeError extends Error {
  readonly code: PtsFileIncomeErrorCode;
  constructor(code: PtsFileIncomeErrorCode) {
    const safe = (PTS_FILE_INCOME_ERROR_CODES as readonly string[]).includes(
      code
    )
      ? code
      : "STORE_UNAVAILABLE";
    super(safe);
    this.name = "PtsFileIncomeError";
    this.code = safe;
  }
}
export interface PtsFileIncomeAmounts {
  eligibleFileCount: number | null;
  grossMinor: number | null;
  netMinor: number | null;
}
export interface PtsFileIncomeMonth extends PtsFileIncomeAmounts {
  month: number;
  status: "before_start" | "not_started" | "unavailable" | "available";
  invoiceYear: number;
  invoiceMonth: number;
  yearToDate: PtsFileIncomeAmounts;
}
export interface PtsFileIncomeReport {
  year: number;
  asOf: string;
  source: "portal_confirmed_pts_claims";
  effectiveFrom: "2026-12-01";
  grossRateMinor: 500;
  netRateMinor: 417;
  months: PtsFileIncomeMonth[];
}
/** Internal aggregate-only calculation input, not an editable plan or save contract. */
export interface PtsFileIncomeCounts {
  year: number;
  counts: (number | null)[];
}
const londonCalendar = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "numeric",
});
export function ptsFileIncomeLondonMonth(at: Date): {
  year: number;
  month: number;
} {
  if (!(at instanceof Date) || !Number.isFinite(at.getTime()))
    throw new PtsFileIncomeError("INPUT_INVALID");
  const parts = londonCalendar.formatToParts(at);
  return {
    year: Number(parts.find(part => part.type === "year")!.value),
    month: Number(parts.find(part => part.type === "month")!.value),
  };
}
const londonOffset = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  timeZoneName: "shortOffset",
});
function midnight(year: number, zeroBasedMonth: number): Date {
  const utc = new Date(Date.UTC(year, zeroBasedMonth, 1));
  const offset = londonOffset
    .formatToParts(utc)
    .find(part => part.type === "timeZoneName")!.value;
  // London has only GMT and GMT+1 at month starts in the supported modern-year range.
  if (offset !== "GMT" && offset !== "GMT+0" && offset !== "GMT+1")
    throw new PtsFileIncomeError("INPUT_INVALID");
  return new Date(utc.getTime() - (offset === "GMT+1" ? 3_600_000 : 0));
}
/** Half-open UTC instants for a London calendar month: start <= confirmation < end. */
export function ptsFileIncomeMonthBounds(
  year: number,
  month: number
): { start: Date; end: Date } {
  if (
    !ptsFileIncomeReadSchema.safeParse({ year }).success ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  )
    throw new PtsFileIncomeError("INPUT_INVALID");
  return { start: midnight(year, month - 1), end: midnight(year, month) };
}
const amounts = (count: number | null): PtsFileIncomeAmounts => ({
  eligibleFileCount: count,
  grossMinor: count === null ? null : count * 500,
  // Explicit user rate PER FILE, not aggregate gross divided by VAT.
  netMinor: count === null ? null : count * 417,
});
/** Read-only confirmed-event counts. Current month is MTD; no forecasts or status/payment
 * inference. Missing elapsed source data makes YTD unavailable, never an invented zero.
 * Future slots are ignored even if malformed; the server supplies only verified counts. */
export function buildPtsFileIncomeReport(
  input: PtsFileIncomeCounts,
  asOf: Date
): PtsFileIncomeReport {
  const calendar = ptsFileIncomeLondonMonth(asOf);
  const parsed = z
    .object({
      year: ptsFileIncomeReadSchema.shape.year,
      counts: z.array(z.unknown()).length(12),
    })
    .strict()
    .safeParse(input);
  if (!parsed.success) throw new PtsFileIncomeError("INPUT_INVALID");
  const value = parsed.data;
  let total: number | null = 0;
  const months = Array.from({ length: 12 }, (_, index): PtsFileIncomeMonth => {
    const month = index + 1;
    const firstInvoice = value.year === 2026 && month === 12;
    const base = {
      month,
      invoiceYear: firstInvoice ? 2026 : value.year + (month === 12 ? 1 : 0),
      invoiceMonth: firstInvoice ? 12 : month === 12 ? 1 : month + 1,
    };
    if (value.year < 2026 || (value.year === 2026 && month < 12))
      return {
        ...base,
        status: "before_start",
        ...amounts(0),
        yearToDate: amounts(0),
      };
    if (
      value.year > calendar.year ||
      (value.year === calendar.year && month > calendar.month)
    )
      return {
        ...base,
        status: "not_started",
        ...amounts(null),
        yearToDate: amounts(null),
      };
    const count = z
      .number()
      .int()
      .min(0)
      .max(1_000_000)
      .nullable()
      .safeParse(value.counts[index]);
    if (!count.success) throw new PtsFileIncomeError("INPUT_INVALID");
    total = total === null || count.data === null ? null : total + count.data;
    return {
      ...base,
      status: count.data === null ? "unavailable" : "available",
      ...amounts(count.data),
      yearToDate: amounts(total),
    };
  });
  return {
    year: value.year,
    asOf: asOf.toISOString(),
    source: "portal_confirmed_pts_claims",
    effectiveFrom: "2026-12-01",
    grossRateMinor: 500,
    netRateMinor: 417,
    months,
  };
}
/** Independent components must both be available safe integer pence. Signed recorded
 * income is supported; BigInt avoids rounded additions before the final safe-range check. */
export function combinePtsFileIncome(
  recordedMinor: unknown,
  ptsNetMinor: unknown
): number | null {
  if (
    typeof recordedMinor !== "number" ||
    !Number.isSafeInteger(recordedMinor) ||
    typeof ptsNetMinor !== "number" ||
    !Number.isSafeInteger(ptsNetMinor)
  )
    return null;
  const sum = BigInt(recordedMinor) + BigInt(ptsNetMinor);
  return sum < BigInt(Number.MIN_SAFE_INTEGER) ||
    sum > BigInt(Number.MAX_SAFE_INTEGER)
    ? null
    : Number(sum);
}
