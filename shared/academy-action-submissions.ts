import { z } from "zod";

export const academyActionSubmissionsInput = z
  .object({
    query: z.string().max(160).optional(),
    campaignId: z.number().int().positive().nullable().optional(),
    status: z
      .enum(["all", "submitted", "review", "completed", "needs_revision"])
      .optional(),
    cursor: z
      .object({
        submittedAt: z.iso.datetime(),
        id: z.number().int().positive(),
      })
      .strict()
      .nullable()
      .optional(),
    limit: z.number().int().min(1).max(50).default(25),
  })
  .strict();

/** The public request type retains optional defaults for direct service callers. */
export type AcademyActionSubmissionsInput = z.input<
  typeof academyActionSubmissionsInput
>;
export type AcademyActionSubmissionsCursor = {
  submittedAt: string;
  id: number;
};
export type AcademyActionSubmission = {
  assignment: {
    id: number;
    status:
      | "assigned"
      | "submitted"
      | "review"
      | "completed"
      | "needs_revision";
    submittedAt: string;
    completedAt: string | null;
    completionNote: string | null;
    evidenceUrl: string | null;
    evidenceFileUrl: string | null;
    evidenceFileName: string | null;
    reviewerFeedback: string | null;
  };
  plan: {
    id: number;
    title: string;
    instructions: string;
    status: "draft" | "scheduled" | "published" | "archived";
  };
  agent: { id: number; name: string | null };
  campaign: {
    id: number;
    title: string;
    status: "draft" | "published" | "archived";
  } | null;
};
export type AcademyActionSubmissionsOutput = {
  items: AcademyActionSubmission[];
  nextCursor: AcademyActionSubmissionsCursor | null;
};
