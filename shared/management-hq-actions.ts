import { z } from "zod";

export const HQ_ACTIONS_NAMESPACE = "hq-management-actions-v1" as const;
export const HQ_ACTIONS_MAX_ACTIONS = 200;
export const HQ_ACTIONS_MAX_RECORD_BYTES = 512 * 1024;
export const HQ_ACTIONS_MAX_REVISION = 2_147_483_646;
export const HQ_ACTION_STATUSES = [
  "open",
  "in_progress",
  "waiting",
  "completed",
  "cancelled",
] as const;
export type HqActionStatus = (typeof HQ_ACTION_STATUSES)[number];
export const hqActionStatusSchema = z.enum(HQ_ACTION_STATUSES);
export const hqActionUserIdSchema = z.number().int().min(1).max(2_147_483_647);
const revisionSchema = z.number().int().min(0).max(HQ_ACTIONS_MAX_REVISION);
export const hqActionIdSchema = z
  .string()
  .uuid()
  .transform(v => v.toLowerCase());
/** A London business calendar date, not an instant. Never convert this through local time. */
export const hqActionDueDateSchema = z
  .string()
  .regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/)
  .refine(v => {
    const ms = Date.parse(`${v}T00:00:00.000Z`);
    return (
      v.slice(0, 4) !== "0000" &&
      Number.isFinite(ms) &&
      new Date(ms).toISOString().slice(0, 10) === v
    );
  });
export const hqActionUtcTimestampSchema = z
  .string()
  .regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/)
  .refine(v => {
    const ms = Date.parse(v);
    return Number.isFinite(ms) && new Date(ms).toISOString() === v;
  });
const plainText = (max: number) =>
  z
    .string()
    .max(max)
    .refine(v => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f<>]/.test(v));
export const hqActionEditableFields = {
  title: plainText(200).refine(v => v.trim().length > 0),
  description: plainText(1000),
  ownerUserId: hqActionUserIdSchema,
  dueDate: hqActionDueDateSchema,
  status: hqActionStatusSchema,
  outcome: plainText(1000),
  agentUserId: hqActionUserIdSchema.nullable().optional(),
};
/** Client schema excludes all server provenance, namespace, and actor fields. */
export const hqActionClientSaveSchema = z
  .object({
    expectedRevision: revisionSchema,
    id: hqActionIdSchema.optional(),
    ...hqActionEditableFields,
  })
  .strict();
export const hqActionSaveSchema = hqActionClientSaveSchema
  .extend({
    actorId: hqActionUserIdSchema,
  })
  .strict();
export type HqActionSaveInput = z.infer<typeof hqActionClientSaveSchema>;
export type HqActionStoreSaveInput = HqActionSaveInput & { actorId: number };
export const hqActionSchema = z
  .object({
    ...hqActionEditableFields,
    id: hqActionIdSchema,
    ownerName: plainText(200).refine(
      v => v.trim().length > 0 && !v.includes("@")
    ),
    agentUserId: hqActionUserIdSchema.nullable(),
    createdAt: hqActionUtcTimestampSchema,
    createdBy: hqActionUserIdSchema,
    updatedAt: hqActionUtcTimestampSchema,
    updatedBy: hqActionUserIdSchema,
  })
  .strict()
  .refine(v => Date.parse(v.createdAt) <= Date.parse(v.updatedAt));
export type HqAction = z.infer<typeof hqActionSchema>;
export const hqActionBoardSchema = z
  .object({
    revision: revisionSchema,
    updatedAt: hqActionUtcTimestampSchema.nullable(),
    actions: z.array(hqActionSchema).max(HQ_ACTIONS_MAX_ACTIONS),
  })
  .strict()
  .superRefine((board, ctx) => {
    if (
      (board.revision === 0
        ? board.updatedAt !== null || board.actions.length !== 0
        : board.updatedAt === null || board.actions.length === 0) ||
      new Set(board.actions.map(action => action.id)).size !==
        board.actions.length ||
      (board.updatedAt !== null &&
        board.actions.some(
          action => Date.parse(action.updatedAt) > Date.parse(board.updatedAt!)
        ))
    )
      ctx.addIssue({
        code: "custom",
        message: "Invalid action board provenance",
      });
  });
export type HqActionBoard = z.infer<typeof hqActionBoardSchema>;
export function emptyHqActionBoard(): HqActionBoard {
  return { revision: 0, updatedAt: null, actions: [] };
}
export const HQ_ACTIONS_ERROR_CODES = [
  "INPUT_INVALID",
  "REVISION_CONFLICT",
  "STORE_UNAVAILABLE",
  "INVALID_PERSISTED_STATE",
  "ASSIGNEE_UNAVAILABLE",
  "AUTH_DENIED",
] as const;
export type HqActionsErrorCode = (typeof HQ_ACTIONS_ERROR_CODES)[number];
export class HqActionsError extends Error {
  readonly code: HqActionsErrorCode;
  constructor(code: HqActionsErrorCode) {
    const safe = (HQ_ACTIONS_ERROR_CODES as readonly string[]).includes(code)
      ? code
      : "STORE_UNAVAILABLE";
    super(safe);
    this.name = "HqActionsError";
    this.code = safe;
  }
}
/** Own a strict copy synchronously, before the first asynchronous authority check. */
export function validateHqActionSave(value: unknown): HqActionStoreSaveInput {
  const parsed = hqActionSaveSchema.safeParse(value);
  if (
    !parsed.success ||
    new TextEncoder().encode(JSON.stringify(parsed.data)).length >
      HQ_ACTIONS_MAX_RECORD_BYTES
  )
    throw new HqActionsError("INPUT_INVALID");
  return parsed.data;
}
