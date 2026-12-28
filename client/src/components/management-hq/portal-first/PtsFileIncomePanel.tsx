import { z } from "zod";
import {
  combinePtsFileIncome,
  type PtsFileIncomeReport,
} from "@shared/pts-file-income";
import { control, panel, PanelHeader, SourceBadge } from "./Primitives";

export interface PtsFileIncomePanelData {
  report: PtsFileIncomeReport;
  actorId: number;
}
export interface PtsFileIncomePanelProps {
  year: number;
  month: number;
  data?: PtsFileIncomePanelData;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  recordedIncomeMinor?: number | null;
  recordedYearToDateMinor?: number | null;
  compact?: boolean;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const yearSchema = z.number().int().min(2000).max(2100);
const countSchema = z.number().int().nonnegative().max(1_000_000).nullable();
const minorSchema = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER)
  .nullable();
const amountsShape = {
  eligibleFileCount: z.number().int().nonnegative().max(12_000_000).nullable(),
  grossMinor: minorSchema,
  netMinor: minorSchema,
};
const timestampSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine(
    value =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value
  );
const reportSchema = z
  .object({
    year: yearSchema,
    asOf: timestampSchema,
    effectiveFrom: z.literal("2026-12-01"),
    source: z.literal("portal_confirmed_pts_claims"),
    grossRateMinor: z.literal(500),
    netRateMinor: z.literal(417),
    months: z
      .array(
        z
          .object({
            month: z.number().int().min(1).max(12),
            status: z.enum([
              "before_start",
              "not_started",
              "unavailable",
              "available",
            ]),
            ...amountsShape,
            eligibleFileCount: countSchema,
            invoiceYear: z.number().int().min(2000).max(2101),
            invoiceMonth: z.number().int().min(1).max(12),
            yearToDate: z.object(amountsShape).strict(),
          })
          .strict()
      )
      .length(12),
  })
  .strict();
const dataSchema = z
  .object({
    report: reportSchema,
    actorId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  })
  .strict();
const londonCalendar = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "numeric",
});
function calendarMonth(at: string) {
  const parts = londonCalendar.formatToParts(new Date(at));
  return {
    year: Number(parts.find(part => part.type === "year")!.value),
    month: Number(parts.find(part => part.type === "month")!.value),
  };
}

/** Only aggregate DTOs cross this boundary. Never render raw notes or source error text.
 * Validate ownership, calendar statuses, per-file amounts and complete running totals. */
function validatedData(value: unknown, year: number, month: number) {
  if (
    !yearSchema.safeParse(year).success ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  )
    return null;
  const parsed = dataSchema.safeParse(value);
  if (!parsed.success || parsed.data.report.year !== year) return null;
  const { report } = parsed.data;
  const current = calendarMonth(report.asOf);
  let total: number | null = 0;
  const correctAmounts = (
    amounts: (typeof report.months)[number]["yearToDate"],
    count: number | null
  ) =>
    amounts.eligibleFileCount === count &&
    amounts.grossMinor === (count === null ? null : count * 500) &&
    amounts.netMinor === (count === null ? null : count * 417);
  for (let index = 0; index < 12; index += 1) {
    const row = report.months[index];
    const rowMonth = index + 1;
    const firstInvoice = year === 2026 && rowMonth === 12;
    if (
      row.month !== rowMonth ||
      row.invoiceYear !==
        (firstInvoice ? 2026 : year + (rowMonth === 12 ? 1 : 0)) ||
      row.invoiceMonth !==
        (firstInvoice ? 12 : rowMonth === 12 ? 1 : rowMonth + 1)
    )
      return null;
    if (year < 2026 || (year === 2026 && rowMonth < 12)) {
      if (
        row.status !== "before_start" ||
        !correctAmounts(row, 0) ||
        !correctAmounts(row.yearToDate, 0)
      )
        return null;
    } else if (
      year > current.year ||
      (year === current.year && rowMonth > current.month)
    ) {
      if (
        row.status !== "not_started" ||
        !correctAmounts(row, null) ||
        !correctAmounts(row.yearToDate, null)
      )
        return null;
    } else {
      if (row.status !== "available" && row.status !== "unavailable")
        return null;
      const count = row.status === "available" ? row.eligibleFileCount : null;
      if (row.status === "available" && count === null) return null;
      total = total === null || count === null ? null : total + count;
      if (!correctAmounts(row, count) || !correctAmounts(row.yearToDate, total))
        return null;
    }
  }
  return parsed.data;
}
const money = (minor: number | null) =>
  minor === null
    ? "Unavailable"
    : new Intl.NumberFormat("en-GB", {
        style: "currency",
        currency: "GBP",
      }).format(minor / 100);

/** Read-only earned income from the portal's recorded PTS claim confirmation date. */
export function PtsFileIncomePanel({
  year,
  month,
  data: rawData,
  loading = false,
  error,
  onRetry,
  recordedIncomeMinor,
  recordedYearToDateMinor,
  compact = false,
}: PtsFileIncomePanelProps) {
  const data = !loading && !error ? validatedData(rawData, year, month) : null;
  const row = data?.report.months[month - 1];
  const monthName = MONTHS[month - 1] ?? "Selected month";
  const currentCalendar = data ? calendarMonth(data.report.asOf) : null;
  const current =
    currentCalendar?.year === year && currentCalendar.month === month;
  const monthlyCombined =
    row?.status === "available"
      ? combinePtsFileIncome(recordedIncomeMinor, row.netMinor)
      : null;
  const ytdCombined =
    row?.status === "available"
      ? combinePtsFileIncome(recordedYearToDateMinor, row.yearToDate.netMinor)
      : null;
  const retry = onRetry && (
    <button
      type="button"
      className={`${control} mt-2 !py-1.5 !text-xs`}
      onClick={onRetry}
    >
      Reload PTS file income
    </button>
  );
  return (
    <section
      aria-label="PTS file income"
      className={`${panel} ${compact ? "p-4" : "p-5 sm:p-6"}`}
    >
      <PanelHeader eyebrow={`${year} · ${monthName}`} title="PTS file income">
        <SourceBadge>Portal PTS confirmation date</SourceBadge>
      </PanelHeader>
      <p className="mt-2 text-xs font-medium text-emerald-800">
        £5 gross / £4.17 net per eligible file · Scheme starts 1 December 2026.
      </p>
      {loading ? (
        <p role="status" className="mt-4 text-sm text-slate-600">
          Loading PTS file income…
        </p>
      ) : !data || !row ? (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-slate-700"
        >
          <p>
            PTS file income is unavailable. No file counts or amounts have been
            assumed.
          </p>
          {retry}
        </div>
      ) : row.status === "before_start" ? (
        <p role="status" className="mt-4 text-sm text-slate-600">
          The scheme starts 1 December 2026. PTS file income does not apply to{" "}
          {monthName} {year}.
        </p>
      ) : row.status === "not_started" ? (
        <p role="status" className="mt-4 text-sm text-slate-600">
          {monthName} {year} has not started. No future file counts or income
          are assumed.
        </p>
      ) : (
        <>
          {current && (
            <p className="mt-3 text-xs font-medium text-slate-600">
              Current-month file count and income are month-to-date, as of{" "}
              {new Intl.DateTimeFormat("en-GB", {
                timeZone: "Europe/London",
                day: "numeric",
                month: "long",
                year: "numeric",
              }).format(new Date(data.report.asOf))}
              ; not a completed-month total.
            </p>
          )}
          <dl
            className={`mt-4 grid gap-3 ${compact ? "sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-4"}`}
          >
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <dt className="text-xs text-slate-600">
                Files marked claimed in PTS
              </dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums text-slate-900">
                {row.eligibleFileCount === null
                  ? "Unavailable"
                  : row.eligibleFileCount.toLocaleString("en-GB")}
              </dd>
              <p className="mt-1 text-[11px] text-slate-500">
                {monthName} {year}
                {current ? " · month-to-date" : ""}
              </p>
            </div>
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/70 p-3">
              <dt className="text-xs text-emerald-900">
                {monthName} net income
              </dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums text-emerald-950">
                {money(row.netMinor)}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <dt className="text-xs text-slate-600">
                To invoice · {MONTHS[row.invoiceMonth - 1]} {row.invoiceYear}{" "}
                (gross)
              </dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums text-slate-900">
                {money(row.grossMinor)}
              </dd>
              {year === 2026 && month === 12 && (
                <p className="mt-1 text-[11px] text-slate-500">
                  First invoice: end of December 2026
                </p>
              )}
            </div>
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/70 p-3">
              <dt className="text-xs text-emerald-900">
                Year-to-date net income · through {monthName}
              </dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums text-emerald-950">
                {money(row.yearToDate.netMinor)}
              </dd>
              {row.yearToDate.netMinor === null && (
                <p className="mt-1 text-[11px] text-slate-600">
                  Incomplete PTS claim evidence makes year-to-date income
                  unavailable.
                </p>
              )}
            </div>
          </dl>
          {row.status === "unavailable" && (
            <div role="alert" className="mt-3 text-xs text-slate-600">
              <p>
                Recorded PTS claim evidence is unavailable for {monthName}{" "}
                {year}. Unavailable counts are unknown, not zero.
              </p>
              {retry}
            </div>
          )}
          {(monthlyCombined !== null || ytdCombined !== null) && (
            <dl
              aria-label="Recorded JLT income plus PTS"
              className="mt-3 grid gap-3 border-t border-slate-100 pt-3 sm:grid-cols-2"
            >
              {monthlyCombined !== null && (
                <div>
                  <dt className="text-xs text-slate-600">
                    JLT income including PTS
                  </dt>
                  <dd className="mt-1 font-semibold tabular-nums text-slate-900">
                    {money(monthlyCombined)}
                  </dd>
                </div>
              )}
              {ytdCombined !== null && (
                <div>
                  <dt className="text-xs text-slate-600">
                    Year-to-date including PTS
                  </dt>
                  <dd className="mt-1 font-semibold tabular-nums text-slate-900">
                    {money(ytdCombined)}
                  </dd>
                </div>
              )}
            </dl>
          )}
        </>
      )}
      <p className="mt-4 border-t border-slate-100 pt-3 text-[11px] leading-relaxed text-slate-500">
        Source: the portal’s recorded PTS claim confirmation date, using the
        earliest confirmation per booking file. Counts are files marked claimed
        in PTS, not batches or CSV rows. £4.17 net per file is the agreed ex-VAT
        income rate. Earned income is not received cash. The first invoice for
        December 2026 files can be sent at the end of December 2026; later
        earning months use the following-calendar-month schedule. “To invoice”
        is the gross amount to invoice, not evidence of an invoice issued or
        payment received.
      </p>
    </section>
  );
}
