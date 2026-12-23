import { z } from "zod";
import {
  agreementFeeScheduleSchema,
  getCurrentAgreementFeeSchedule,
  snapshotAgreementFeeSchedule,
  type AgreementFeeSchedule,
} from "./agreement-fee-schedule";

export const MEMBERSHIP_FEE_MAX_PUBLICATIONS = 200;
export const MEMBERSHIP_FEE_SCOPE_NOTICE =
  "Published fees apply only to future contracts and new-joiner charges from their effective date. Existing contracts, subscriptions, discounts and signups already underway are unchanged. Collection dates are unchanged. Publishing does not activate terms or send emails.";

const londonFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
function validDate(at: Date): void {
  if (!(at instanceof Date) || !Number.isFinite(at.getTime()))
    throw new Error("A valid fee schedule date is required.");
}
function londonParts(at: Date): Record<string, string> {
  validDate(at);
  return Object.fromEntries(
    londonFormatter.formatToParts(at).map(part => [part.type, part.value])
  );
}
export function londonCalendarDate(at: Date): string {
  const parts = londonParts(at);
  return `${parts.year}-${parts.month}-${parts.day}`;
}
/** A chosen London calendar day, not a UTC day or a rolling 24-hour delay. */
export function londonMidnightIso(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < "1000-01-01")
    throw new Error("Choose a valid London calendar date.");
  const target = Date.parse(`${day}T00:00:00.000Z`);
  if (
    !Number.isFinite(target) ||
    new Date(target).toISOString().slice(0, 10) !== day
  )
    throw new Error("Choose a valid London calendar date.");
  let instant = target;
  for (let attempt = 0; attempt < 3; attempt++) {
    const p = londonParts(new Date(instant));
    const local = Date.parse(
      `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}.000Z`
    );
    instant += target - local;
  }
  const p = londonParts(new Date(instant));
  if (
    londonCalendarDate(new Date(instant)) !== day ||
    p.hour !== "00" ||
    p.minute !== "00" ||
    p.second !== "00"
  )
    throw new Error("Choose a valid London calendar date.");
  return new Date(instant).toISOString();
}
export const membershipFeeEffectiveDateSchema = z.string().refine(day => {
  try {
    londonMidnightIso(day);
    return true;
  } catch {
    return false;
  }
}, "Choose a valid London calendar date.");

function sensiblePrices(
  value: { prices: AgreementFeeSchedule["prices"] },
  ctx: z.RefinementCtx
): void {
  const [solo, duo, trio] = value.prices;
  value.prices.forEach((price, index) => {
    for (const field of [
      "joiningFeePence",
      "businessClassMonthlyPence",
      "firstClassMonthlyPence",
    ] as const) {
      if (price[field] <= 0)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["prices", index, field],
          message: "Fees must be positive amounts in pence.",
        });
    }
  });
  for (const [index, price] of [
    [1, duo],
    [2, trio],
  ] as const) {
    if (
      price.joiningFeePence < solo.joiningFeePence ||
      price.businessClassMonthlyPence < solo.businessClassMonthlyPence ||
      price.firstClassMonthlyPence < solo.firstClassMonthlyPence
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["prices", index],
        message: "Duo and Trio totals cannot be lower than Solo.",
      });
  }
}
/** The server supplies version; currency, VAT and exact tuple retain the agreement schema. */
export const membershipFeeDraftSchema = agreementFeeScheduleSchema
  .omit({ version: true })
  .superRefine(sensiblePrices);
export type MembershipFeeDraft = z.infer<typeof membershipFeeDraftSchema>;
export const managedAgreementFeeScheduleSchema =
  agreementFeeScheduleSchema.superRefine(sensiblePrices);
const canonicalIso = z
  .string()
  .datetime()
  .refine(value => {
    const at = new Date(value);
    return Number.isFinite(at.getTime()) && at.toISOString() === value;
  });
export const feePublicationSchema = z
  .object({
    schedule: managedAgreementFeeScheduleSchema,
    effectiveFrom: canonicalIso.refine(value => {
      try {
        return londonMidnightIso(londonCalendarDate(new Date(value))) === value;
      } catch {
        return false;
      }
    }, "Effective time must be midnight in London."),
    publishedAt: canonicalIso,
    publishedById: z.number().int().positive().safe(),
    reason: z.string().trim().min(1).max(1000),
  })
  .strict()
  .refine(
    value =>
      londonCalendarDate(new Date(value.effectiveFrom)) >
      londonCalendarDate(new Date(value.publishedAt)),
    "Publication must be for a future London day."
  );
export type FeePublication = z.infer<typeof feePublicationSchema>;
export const membershipFeeRegistrySchema = z
  .object({
    revision: z.number().int().min(0).max(MEMBERSHIP_FEE_MAX_PUBLICATIONS),
    publications: z
      .array(feePublicationSchema)
      .max(MEMBERSHIP_FEE_MAX_PUBLICATIONS),
  })
  .strict()
  .superRefine((registry, ctx) => {
    if (registry.revision !== registry.publications.length)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Fee registry revision does not match its append-only history.",
      });
    const versions = new Set<string>();
    let previous = "";
    for (const publication of registry.publications) {
      if (
        versions.has(publication.schedule.version) ||
        publication.schedule.version ===
          getCurrentAgreementFeeSchedule().version ||
        (previous && publication.effectiveFrom <= previous)
      )
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "Fee publications must have unique versions and strictly increasing effective dates.",
        });
      versions.add(publication.schedule.version);
      previous = publication.effectiveFrom;
    }
  });
export type MembershipFeeRegistry = z.infer<typeof membershipFeeRegistrySchema>;
export type FeeRegistryOverview = {
  revision: number;
  current: AgreementFeeSchedule;
  publications: FeePublication[];
};
export const publishMembershipFeesInputSchema = z
  .object({
    expectedRevision: z
      .number()
      .int()
      .min(0)
      .max(MEMBERSHIP_FEE_MAX_PUBLICATIONS),
    effectiveDate: membershipFeeEffectiveDateSchema,
    confirmed: z.literal(true),
    reason: z.string().trim().min(1).max(1000),
    prices: agreementFeeScheduleSchema.shape.prices,
  })
  .strict()
  .superRefine(sensiblePrices);
export type PublishMembershipFeesInput = z.infer<
  typeof publishMembershipFeesInputSchema
>;

/** Pure preview/read helper. Always detached and frozen, including historical default v2. */
export function buildFeeRegistryOverview(
  value: MembershipFeeRegistry,
  at: Date = new Date()
): FeeRegistryOverview {
  validDate(at);
  const parsed = membershipFeeRegistrySchema.parse(value);
  let current = getCurrentAgreementFeeSchedule();
  const publications = parsed.publications.map(publication => {
    const schedule = snapshotAgreementFeeSchedule(publication.schedule);
    if (Date.parse(publication.effectiveFrom) <= at.getTime())
      current = schedule;
    return Object.freeze({ ...publication, schedule });
  });
  Object.freeze(publications);
  return Object.freeze({ revision: parsed.revision, current, publications });
}
