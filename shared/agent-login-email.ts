import { z } from "zod";

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const agentLoginEmailAddress = z.string().trim().toLowerCase().max(320).email();
export const agentLoginEmailStatusInput = z.object({ targetId: id }).strict();
export const agentLoginEmailChangeInput = z.object({
  targetId: id,
  expectedEmail: z.string().max(320).email(),
  newEmail: agentLoginEmailAddress,
  requestId: z.string().uuid(),
  reason: z.string().trim().min(10).max(500).refine(value => !/[\u0000-\u001f\u007f]/.test(value), "Use a single-line reason"),
  identityConfirmed: z.literal(true),
}).strict().refine(value => value.expectedEmail.trim().toLowerCase() !== value.newEmail, "Choose a different login email");
export const agentLoginEmailStatusSchema = z.object({
  actorId: id,
  targetId: id,
  name: z.string().nullable(),
  email: z.string().max(320).email(),
}).strict();
export const agentLoginEmailChangeResultSchema = agentLoginEmailStatusSchema.extend({
  requestId: z.string().uuid(),
  previousEmail: z.string().max(320).email(),
  changedAt: z.string().datetime(),
}).strict();
export type AgentLoginEmailStatus = z.infer<typeof agentLoginEmailStatusSchema>;
export type AgentLoginEmailChangeInput = z.infer<typeof agentLoginEmailChangeInput>;
export type AgentLoginEmailChangeResult = z.infer<typeof agentLoginEmailChangeResultSchema>;
