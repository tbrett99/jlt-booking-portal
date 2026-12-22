import { z } from "zod";

const unsupportedControls = /[\x00-\x1f\x7f]/;
const unsupportedAddressControls = /[\x00-\x09\x0b-\x1f\x7f]/;
const text = (min: number, max: number, address = false) =>
  z
    .string()
    .refine(
      value =>
        !(address ? unsupportedAddressControls : unsupportedControls).test(
          value
        ),
      "Contains unsupported control characters."
    )
    .trim()
    .min(min)
    .max(max);
const optionalText = (max: number) =>
  text(0, max)
    .transform(value => value || undefined)
    .optional();

/** Supplied contracting identity; no external legal-status or jurisdiction checks. */
export const businessIdentitySchema = z
  .object({
    businessType: z.enum(["sole_trader", "company", "other"]),
    legalName: text(2, 200),
    tradingName: optionalText(200),
    businessAddress: text(5, 1000, true),
    companyNumber: optionalText(50),
    signerRole: text(2, 100),
    authorityConfirmed: z.literal(true),
  })
  .strict()
  .superRefine((identity, ctx) => {
    if (identity.businessType === "company" && !identity.companyNumber) {
      ctx.addIssue({
        code: "custom",
        path: ["companyNumber"],
        message: "Enter the company registration number.",
      });
    }
    if (identity.businessType !== "company" && identity.companyNumber) {
      ctx.addIssue({
        code: "custom",
        path: ["companyNumber"],
        message:
          "A company registration number is only applicable to a company.",
      });
    }
  })
  .transform(({ tradingName, companyNumber, ...identity }) => ({
    ...identity,
    ...(tradingName === undefined ? {} : { tradingName }),
    ...(companyNumber === undefined ? {} : { companyNumber }),
  }));

export type AgreementBusinessIdentity = z.infer<typeof businessIdentitySchema>;

/** Compare normalized supplied snapshots, without inventing identity for older evidence. */
export function businessIdentityEqual(
  a?: AgreementBusinessIdentity,
  b?: AgreementBusinessIdentity
): boolean {
  if (a === undefined || b === undefined) return a === b;
  const left = businessIdentitySchema.safeParse(a);
  const right = businessIdentitySchema.safeParse(b);
  if (!left.success || !right.success) return false;
  const fields: (keyof AgreementBusinessIdentity)[] = [
    "businessType",
    "legalName",
    "tradingName",
    "businessAddress",
    "companyNumber",
    "signerRole",
    "authorityConfirmed",
  ];
  return fields.every(key => left.data[key] === right.data[key]);
}
