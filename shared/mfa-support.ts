import { z } from "zod";

const id = z.number().int().min(1).max(2147483647);
const version = z.number().int().min(0).max(2147483646);
const password = z
  .string()
  .min(1)
  .max(72)
  .refine(
    value => new TextEncoder().encode(value).length <= 72,
    "Password too long"
  );
const code = z
  .string()
  .min(1)
  .max(64)
  .regex(/^(?:[0-9]{6}|[A-Fa-f0-9 -]{40,64})$/);
export const mfaSupportStatusInput = z.object({ targetId: id }).strict();
export const mfaSupportResetInput = z
  .object({
    targetId: id,
    expectedVersion: version,
    requestId: z.uuid().transform(value => value.toLowerCase()),
    reason: z
      .string()
      .trim()
      .min(10)
      .max(500)
      .refine(value => !/[\x00-\x1f\x7f-\x9f]/.test(value), "Invalid reason"),
    password,
    code,
    identityConfirmed: z.literal(true),
  })
  .strict();
export const mfaRecoveryBeginInput = z.object({}).strict();
export const mfaRecoveryConfirmInput = z
  .object({
    enrolmentId: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    code: z.string().regex(/^[0-9]{6}$/),
  })
  .strict();
export const mfaSupportNotificationStatus = z.enum([
  "pending",
  "accepted",
  "failed",
]);
export const mfaSupportHistorySchema = z
  .object({
    requestId: z.uuid(),
    actorId: id,
    createdAt: z.date(),
    reason: z.string().min(10).max(500),
    notificationStatus: mfaSupportNotificationStatus,
  })
  .strict();
export const mfaSupportStatusSchema = z
  .object({
    target: z
      .object({
        id,
        name: z.string().nullable(),
        email: z.string().nullable(),
        role: z.enum(["agent", "admin", "super_admin"]),
      })
      .strict(),
    enabled: z.boolean(),
    version: z.number().int().min(0).max(2147483647),
    recoveryRequired: z.boolean(),
    canReset: z.boolean(),
    history: z.array(mfaSupportHistorySchema).max(10),
  })
  .strict();
export const mfaSupportResetResultSchema = z
  .object({
    success: z.literal(true),
    version: z.number().int().min(1).max(2147483647),
    recoveryRequired: z.literal(true),
    notificationStatus: mfaSupportNotificationStatus,
  })
  .strict();
export type MfaSupportResetInput = z.infer<typeof mfaSupportResetInput>;
export type MfaSupportStatus = z.infer<typeof mfaSupportStatusSchema>;
export type MfaSupportResetResult = z.infer<typeof mfaSupportResetResultSchema>;
export type MfaSupportNotificationStatus = z.infer<
  typeof mfaSupportNotificationStatus
>;
