import { z } from "zod";

export const PTS_REFERENCE_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const PTS_REFERENCE_IMPORT_MAX_ROWS = 500;

export interface PtsReferenceImportPreviewRow {
  line: number;
  paymentReference: string;
  ptsReference: string;
  status: "ready" | "already_set" | "exception";
  bookingId: number | null;
  currentPtsRef: string | null;
  reason: string | null;
}

export interface PtsReferenceImportPreview {
  actorId: number;
  previewHash: string;
  rows: PtsReferenceImportPreviewRow[];
  readyCount: number;
  alreadySetCount: number;
  exceptionCount: number;
  totalRows: number;
}

export interface PtsReferenceImportResult {
  actorId: number;
  appliedCount: number;
  alreadySetCount: number;
  exceptionCount: number;
  totalRows: number;
  rows: PtsReferenceImportPreviewRow[];
}

const csvContentSchema = z
  .string()
  .min(1, "Choose a CSV file.")
  .max(PTS_REFERENCE_IMPORT_MAX_BYTES, "The CSV must be 2 MiB or smaller.")
  .refine(
    value =>
      new TextEncoder().encode(value).byteLength <=
      PTS_REFERENCE_IMPORT_MAX_BYTES,
    "The CSV must be 2 MiB or smaller."
  );

export const ptsReferenceImportPrepareSchema = z
  .object({ csvContent: csvContentSchema })
  .strict();

export const ptsReferenceImportApplySchema = z
  .object({
    csvContent: csvContentSchema,
    expectedPreviewHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/, "Prepare a fresh preview first."),
  })
  .strict();
