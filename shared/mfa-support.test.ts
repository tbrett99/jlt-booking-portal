import { describe, expect, it } from "vitest";
import {
  mfaSupportStatusInput,
  mfaSupportResetInput,
  mfaSupportStatusSchema,
  mfaSupportResetResultSchema,
  mfaRecoveryBeginInput,
  mfaRecoveryConfirmInput,
} from "./mfa-support";
const valid = {
  targetId: 2,
  expectedVersion: 4,
  requestId: "840a660f-d127-4f8d-8d35-c4b7a7510bee",
  reason: "Identity checked by approved support process",
  password: "password",
  code: "123456",
  identityConfirmed: true,
};
describe("MFA support strict browser-safe DTOs", () => {
  it("requires positive bounded integer ids and security epochs", () => {
    for (const value of [0, -1, 1.5, 2147483648, NaN, Infinity, "2"])
      expect(mfaSupportStatusInput.safeParse({ targetId: value }).success).toBe(
        false
      );
    expect(mfaSupportStatusInput.parse({ targetId: 2 })).toEqual({
      targetId: 2,
    });
    expect(
      mfaSupportResetInput.safeParse({ ...valid, expectedVersion: 2147483647 })
        .success
    ).toBe(false);
  });
  it("rejects unknown nested keys, malformed reason/UUID, missing identity and oversized UTF-8 passwords", () => {
    expect(mfaSupportResetInput.safeParse(valid).success).toBe(true);
    for (const patch of [
      { unknown: true },
      { identityConfirmed: false },
      { identityConfirmed: undefined },
      { reason: "short" },
      { reason: "x".repeat(501) },
      { reason: "Identity check\u0000 reason" },
      { requestId: "not-uuid" },
      { password: "£".repeat(40) },
    ])
      expect(
        mfaSupportResetInput.safeParse({ ...valid, ...patch }).success
      ).toBe(false);
  });
  it("never permits challenge tokens or other secret input on recovery setup procedures", () => {
    expect(mfaRecoveryBeginInput.safeParse({}).success).toBe(true);
    expect(
      mfaRecoveryBeginInput.safeParse({ token: "a".repeat(43) }).success
    ).toBe(false);
    expect(
      mfaRecoveryConfirmInput.safeParse({
        enrolmentId: "a".repeat(43),
        code: "123456",
      }).success
    ).toBe(true);
    for (const patch of [
      { token: "b".repeat(43) },
      { enrolmentId: "bad" },
      { code: "1234567" },
      { code: "ABCDEF" },
    ])
      expect(
        mfaRecoveryConfirmInput.safeParse({
          enrolmentId: "a".repeat(43),
          code: "123456",
          ...patch,
        }).success
      ).toBe(false);
  });
  it("enforces minimal bounded result DTOs without credential material", () => {
    const status = {
      target: {
        id: 2,
        name: "Agent",
        email: "agent@example.test",
        role: "agent",
      },
      enabled: true,
      version: 5,
      recoveryRequired: true,
      canReset: false,
      history: [],
    };
    expect(mfaSupportStatusSchema.safeParse(status).success).toBe(true);
    expect(
      mfaSupportStatusSchema.safeParse({
        ...status,
        target: { ...status.target, passwordHash: "secret" },
      }).success
    ).toBe(false);
    expect(
      mfaSupportResetResultSchema.safeParse({
        success: true,
        version: 5,
        recoveryRequired: true,
        notificationStatus: "failed",
      }).success
    ).toBe(true);
    expect(
      mfaSupportResetResultSchema.safeParse({
        success: true,
        version: 5,
        recoveryRequired: true,
        notificationStatus: "failed",
        seed: "secret",
      }).success
    ).toBe(false);
  });
});
