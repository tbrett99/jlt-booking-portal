import { z } from "zod";
import { supplierOfferBase64ByteLength } from "./supplier-offer-import";
import {
  supplierIncentiveInputSchema,
  supplierIncentiveRevisionSchema,
  type SupplierIncentive,
  type SupplierIncentiveInput,
} from "./supplier-incentives";

export const AGENT_RATES_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const AGENT_RATES_MAX_ROWS = 100;
export const agentRateSourceKeySchema = z.string().regex(/^[a-f0-9]{64}$/);
export type AgentRateDirectoryMetadata = {
  category: string;
  programme: string;
  programmeStatus: string;
  benefitType: string;
  qualify: string;
  eligibility: string;
  ukRelevance: string;
  reviewPoint: string;
  sourceQuality: string;
  lastChecked: string;
  notes: string;
};
export type AgentRateSourceRow = {
  rowNumber: number;
  company: string;
  website: string;
  action: string;
  rates: string;
  directory?: AgentRateDirectoryMetadata;
};
export type AgentRateMatchingSupplier = {
  id: number;
  name: string;
  website: string | null;
};
export type AgentRateImportRow = {
  sourceKey: string;
  rowNumber: number;
  company: string;
  offer: SupplierIncentiveInput;
  warnings: string[];
  suggestions: {
    id: number;
    name: string;
    reason: "exact_name" | "same_domain" | "similar_name";
  }[];
  duplicateOfferId?: string;
};
export type AgentRateImportPreparation = {
  revision: number;
  rows: AgentRateImportRow[];
  suppliers: AgentRateMatchingSupplier[];
  omitted: number;
  sourceLabel: string;
};
export const prepareAgentRatesImportInputSchema = z.discriminatedUnion(
  "source",
  [
    z.object({ source: z.literal("supplied") }).strict(),
    z.object({ source: z.literal("benefits") }).strict(),
    z
      .object({
        source: z.literal("upload"),
        file: z
          .object({
            fileName: z
              .string()
              .min(1)
              .max(120)
              .regex(
                /^[^/\\<>\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]+\.(?:xlsx|csv)$/i
              )
              .refine(
                value =>
                  value === value.trim() &&
                  !value.startsWith(".") &&
                  !value.includes("..")
              ),
            base64: z
              .string()
              .min(4)
              .max(4 * Math.ceil(AGENT_RATES_MAX_FILE_BYTES / 3))
              .refine(value => {
                const bytes = supplierOfferBase64ByteLength(value);
                return bytes !== null && bytes <= AGENT_RATES_MAX_FILE_BYTES;
              }, "Use canonical base64 for a file no larger than 2 MiB."),
          })
          .strict(),
      })
      .strict(),
  ]
);
export const importAgentRatesInputSchema = z
  .object({
    expectedRevision: supplierIncentiveRevisionSchema,
    batchPublicationConfirmed: z.boolean().optional(),
    entries: z
      .array(
        z
          .object({
            sourceKey: agentRateSourceKeySchema,
            reviewed: z.boolean().optional(),
            offer: supplierIncentiveInputSchema,
          })
          .strict()
      )
      .min(1)
      .max(AGENT_RATES_MAX_ROWS),
  })
  .strict()
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.entries.forEach((entry, i) => {
      const issue = (message: string) =>
        ctx.addIssue({ code: "custom", path: ["entries", i], message });
      if (seen.has(entry.sourceKey)) issue("Select each source row only once.");
      seen.add(entry.sourceKey);
      if (
        !["agent_rate", "incentive"].includes(entry.offer.offerType) ||
        entry.offer.status === "archived"
      )
        issue("Import only draft or published agent rates or incentives.");
      if (
        entry.offer.status === "published" &&
        value.batchPublicationConfirmed !== true &&
        entry.reviewed !== true
      )
        issue(
          "Explicitly confirm batch publication or review this entry before publishing."
        );
    });
  });
export type PrepareAgentRatesImportInput = z.infer<
  typeof prepareAgentRatesImportInputSchema
>;
export type ImportAgentRatesInput = z.infer<typeof importAgentRatesInputSchema>;
export type AgentRatesImportResult = {
  revision: number;
  offers: SupplierIncentive[];
};
