import { z } from "zod";

const money = z.number().int().nonnegative().max(99_999_999);
const price = <T extends "solo" | "duo" | "trio">(type: T) =>
  z
    .object({
      membershipType: z.literal(type),
      joiningFeePence: money,
      businessClassMonthlyPence: money,
      firstClassMonthlyPence: money,
    })
    .strict();

/** Optional on historical evidence; no defaults may inject today's prices. */
export const agreementFeeScheduleSchema = z
  .object({
    version: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9._-]+$/),
    currency: z.literal("GBP"),
    vatIncluded: z.literal(true),
    prices: z.tuple([price("solo"), price("duo"), price("trio")]),
  })
  .strict();
export type AgreementFeeSchedule = z.infer<typeof agreementFeeScheduleSchema>;

export const CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION =
  "membership-fees-2026-12-22-v1";
export const AGREEMENT_FEE_SCHEDULE_VAT_NOTICE = "All fees shown include VAT.";
export const AGREEMENT_FEE_SCHEDULE_SCOPE_NOTICE =
  "Standard membership fees. Any individually agreed discount or legacy rate remains separate and is not replaced by this schedule.";

export function snapshotAgreementFeeSchedule(
  value: unknown
): AgreementFeeSchedule {
  const result = agreementFeeScheduleSchema.parse(value);
  result.prices.forEach(row => Object.freeze(row));
  Object.freeze(result.prices);
  return Object.freeze(result);
}

/** User-approved contract rates, independent of payment controls or historic records. */
export function getCurrentAgreementFeeSchedule(): AgreementFeeSchedule {
  return snapshotAgreementFeeSchedule({
    version: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
    currency: "GBP",
    vatIncluded: true,
    prices: [
      {
        membershipType: "solo",
        joiningFeePence: 69_700,
        businessClassMonthlyPence: 8_700,
        firstClassMonthlyPence: 12_700,
      },
      {
        membershipType: "duo",
        joiningFeePence: 99_700,
        businessClassMonthlyPence: 12_700,
        firstClassMonthlyPence: 16_700,
      },
      {
        membershipType: "trio",
        joiningFeePence: 134_700,
        businessClassMonthlyPence: 16_700,
        firstClassMonthlyPence: 20_700,
      },
    ],
  });
}

export function formatAgreementFee(pence: number): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(pence / 100);
}

export function agreementFeeScheduleEqual(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  const left = agreementFeeScheduleSchema.safeParse(a);
  const right = agreementFeeScheduleSchema.safeParse(b);
  return (
    left.success &&
    right.success &&
    JSON.stringify(left.data) === JSON.stringify(right.data)
  );
}
