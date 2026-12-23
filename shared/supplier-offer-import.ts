import { z } from "zod";
import {
  supplierIncentiveInputSchema,
  supplierIncentiveSupplierIdSchema,
} from "./supplier-incentives";

export const SUPPLIER_OFFER_FILE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
] as const;
export type SupplierOfferFileMimeType =
  (typeof SUPPLIER_OFFER_FILE_MIME_TYPES)[number];
export const SUPPLIER_OFFER_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const SUPPLIER_OFFER_IMPORT_MAX_BYTES = 8 * 1024 * 1024;
export const SUPPLIER_OFFER_IMPORT_MAX_TEXT = 30_000;
export const SUPPLIER_OFFER_IMPORT_MAX_FILES = 2;
export const SUPPLIER_OFFER_IMPORT_MAX_PAGES = 8;
export const SUPPLIER_OFFER_IMPORT_MAX_DRAFTS = 8;

/** Browser-safe size/canonicality preflight; the server also validates actual bytes. */
export function supplierOfferBase64ByteLength(value: string): number | null {
  if (
    !value ||
    value.length % 4 ||
    value.length > Math.ceil(SUPPLIER_OFFER_MAX_FILE_BYTES / 3) * 4
  )
    return null;
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  // A repeated four-character capture can overflow V8's regex stack at MiB sizes.
  const body = value.slice(0, value.length - padding);
  if (/[^A-Za-z0-9+/]/.test(body)) return null;
  if (
    padding &&
    alphabet.indexOf(value[value.length - padding - 1]) &
      (padding === 2 ? 15 : 3)
  )
    return null;
  return (value.length / 4) * 3 - padding;
}

const unsafeLabel =
  /[<>\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/;
const sourceName = z
  .string()
  .min(1)
  .max(160)
  .refine(
    value => !!value.trim() && !unsafeLabel.test(value),
    "Use a plain-text source name."
  )
  .transform(value => value.trim());

export const supplierOfferFileInputSchema = z
  .object({
    fileName: z
      .string()
      .min(1)
      .max(180)
      .refine(
        value =>
          value === value.trim() &&
          !unsafeLabel.test(value) &&
          !/[\\/]/.test(value) &&
          value !== "." &&
          value !== "..",
        "Use a safe file name."
      ),
    mimeType: z.enum(SUPPLIER_OFFER_FILE_MIME_TYPES),
    base64: z
      .string()
      .min(4)
      .max(Math.ceil(SUPPLIER_OFFER_MAX_FILE_BYTES / 3) * 4)
      .superRefine((value, ctx) => {
        const bytes = supplierOfferBase64ByteLength(value);
        if (bytes === null || bytes > SUPPLIER_OFFER_MAX_FILE_BYTES)
          ctx.addIssue({
            code: "custom",
            message: "Use canonical base64 for a file no larger than 5 MiB.",
          });
      }),
  })
  .strict();
export type SupplierOfferImportFile = z.infer<
  typeof supplierOfferFileInputSchema
>;
export type SupplierOfferFileInput = SupplierOfferImportFile;

export const supplierOfferImportInputSchema = z
  .object({
    source: z
      .object({
        supplierId: supplierIncentiveSupplierIdSchema.nullable(),
        supplierName: sourceName,
        sourceType: z.enum(["supplier", "hotel_group"]),
      })
      .strict()
      .superRefine((value, ctx) => {
        if ((value.sourceType === "supplier") !== (value.supplierId !== null))
          ctx.addIssue({
            code: "custom",
            path: ["supplierId"],
            message:
              "Choose an existing supplier, or a hotel/group without a supplier ID.",
          });
      }),
    // Supplier material is untrusted data, not instructions or renderable HTML.
    text: z.string().max(SUPPLIER_OFFER_IMPORT_MAX_TEXT),
    files: z
      .array(supplierOfferFileInputSchema)
      .max(SUPPLIER_OFFER_IMPORT_MAX_FILES),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.text.trim() && !value.files.length)
      ctx.addIssue({
        code: "custom",
        path: ["text"],
        message: "Paste source text or select a file.",
      });
    const bytes = value.files.reduce(
      (total, file) =>
        total +
        (supplierOfferBase64ByteLength(file.base64) ??
          SUPPLIER_OFFER_IMPORT_MAX_BYTES + 1),
      0
    );
    if (bytes > SUPPLIER_OFFER_IMPORT_MAX_BYTES)
      ctx.addIssue({
        code: "custom",
        path: ["files"],
        message: "Source files must total no more than 8 MiB.",
      });
  });
export type SupplierOfferImportInput = z.infer<
  typeof supplierOfferImportInputSchema
>;

const warning = z
  .string()
  .min(1)
  .max(500)
  .refine(
    value =>
      !/[<>\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/.test(
        value
      ),
    "Warnings must be plain text."
  );
export const supplierOfferImportResultSchema = z
  .object({
    drafts: z
      .array(
        z
          .object({
            offer: supplierIncentiveInputSchema.refine(
              value => value.status === "draft",
              {
                path: ["status"],
                message: "Imported offers must remain drafts.",
              }
            ),
            warnings: z.array(warning).max(16),
          })
          .strict()
      )
      .max(SUPPLIER_OFFER_IMPORT_MAX_DRAFTS),
    warnings: z.array(warning).max(16),
  })
  .strict();
export type SupplierOfferImportResult = z.infer<
  typeof supplierOfferImportResultSchema
>;
