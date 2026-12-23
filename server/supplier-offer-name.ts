import { z } from "zod";

/**
 * Adapt bounded legacy database names for offer display, never supplier identity.
 * Preserve IDs and source records; do not decode HTML, truncate or invent labels.
 */
export const supplierOfferNameSchema = z
  .string()
  .min(1)
  // A varchar(255) name can occupy two UTF-16 code units per Unicode code point.
  .max(510)
  .pipe(z.string().refine(value => Array.from(value).length <= 255))
  .transform(value =>
    value
      .replace(
        /[<>\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/g,
        " "
      )
      .replace(/\s+/g, " ")
      .trim()
  )
  // Unrepresentable names fail closed rather than losing text or supplier rows.
  .pipe(z.string().min(1).max(160));
