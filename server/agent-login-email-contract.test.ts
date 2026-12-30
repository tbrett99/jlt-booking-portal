import { describe, expect, it } from "vitest";
import { agentLoginEmailChangeInput, agentLoginEmailChangeResultSchema, agentLoginEmailStatusInput, agentLoginEmailStatusSchema } from "../shared/agent-login-email";

const input = { targetId: 42, expectedEmail: "old@example.test", newEmail: "new@example.test", requestId: "12345678-1234-4123-8123-123456789abc", reason: "Agent identity verified", identityConfirmed: true };
const status = { actorId: 7, targetId: 42, name: "Synthetic Agent", email: "new@example.test" };
const result = { ...status, requestId: input.requestId, previousEmail: input.expectedEmail, changedAt: "2026-12-30T15:40:00.000Z" };
describe("administrator login-email wire contracts", () => {
  it("normalizes only the proposed address and preserves exact expected identity", () => {
    const parsed = agentLoginEmailChangeInput.parse({ ...input, expectedEmail: "Old@Example.test", newEmail: "  NEW@EXAMPLE.TEST  " });
    expect(parsed.expectedEmail).toBe("Old@Example.test"); expect(parsed.newEmail).toBe("new@example.test");
  });
  it.each([
    { targetId: 0 }, { targetId: -1 }, { targetId: 1.5 }, { targetId: "42" },
    { expectedEmail: "invalid" }, { newEmail: "invalid" }, { newEmail: "OLD@EXAMPLE.TEST" },
    { newEmail: "" }, { newEmail: "a".repeat(321) + "@example.test" },
    { identityConfirmed: false }, { identityConfirmed: "true" }, { identityConfirmed: undefined },
    { requestId: "not-an-id" }, { reason: "short" }, { reason: "x".repeat(501) },
    { reason: "verified\nidentity" }, { reason: "verified\tidentity" },
    { actorId: 7 }, { password: "never accepted" }, { crmEmail: "contact@example.test" },
  ])("rejects malformed or extra mutation fields %j", patch => {
    expect(agentLoginEmailChangeInput.safeParse({ ...input, ...patch }).success).toBe(false);
  });
  it("accepts a bounded reason and an explicitly confirmed change", () => {
    expect(agentLoginEmailChangeInput.parse({ ...input, reason: "  Agent identity verified  " }).reason).toBe(input.reason);
  });
  it("status accepts only the requested target ID", () => {
    expect(agentLoginEmailStatusInput.parse({ targetId: 42 })).toEqual({ targetId: 42 });
    expect(agentLoginEmailStatusInput.safeParse({ targetId: 42, actorId: 7 }).success).toBe(false);
  });
  it("accepts only complete explicit status and committed result DTOs", () => {
    expect(agentLoginEmailStatusSchema.parse(status)).toEqual(status);
    expect(agentLoginEmailChangeResultSchema.parse(result)).toEqual(result);
  });
  it.each([{ actorId: undefined }, { targetId: undefined }, { email: null }, { name: undefined }, { tempPassword: "not public" }])("rejects missing or private status fields %j", patch => {
    expect(agentLoginEmailStatusSchema.safeParse({ ...status, ...patch }).success).toBe(false);
  });
  it.each([{ requestId: undefined }, { changedAt: "not a timestamp" }, { previousEmail: undefined }, { password: "not public" }])("rejects incomplete or private save results %j", patch => {
    expect(agentLoginEmailChangeResultSchema.safeParse({ ...result, ...patch }).success).toBe(false);
  });
});
