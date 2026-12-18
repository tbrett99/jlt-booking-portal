import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
vi.mock("./_core/env", () => ({
  ENV: {
    appId: "support-parser-fixture",
    cookieSecret: "synthetic-only-parser-jwt-secret-12345",
    oAuthServerUrl: "https://auth.invalid",
  },
}));
import { sdk } from "./_core/sdk";
import { parsePortalSessionPayload } from "./mfa-session";
const at = 1808132400;
const payload = () => ({
  openId: "fictional-agent",
  appId: "support-parser-fixture",
  name: "Fictional",
  purpose: "portal_session",
  iss: "jlt-portal-session",
  aud: "support-parser-fixture",
  mfaVersion: 5,
  mfaVerified: false,
  impersonatedBy: 1,
  impersonatorMfaVersion: 3,
  sessionId: "C".repeat(43),
  iat: at,
  exp: at + 300,
  supportImpersonation: {
    mode: "staff_support_v1",
    requestId: "67a3f8c4-196c-4c18-8528-3cb132849db2",
    parentSessionId: "P".repeat(43),
    parentMfaVerified: true,
    parentMfaVerifiedAt: at - 600,
    parentExpiresAt: at + 900,
  },
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(at * 1000));
});
afterEach(() => vi.useRealTimers());
const sign = (
  claims: Record<string, unknown>,
  secret = "synthetic-only-parser-jwt-secret-12345"
) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .sign(new TextEncoder().encode(secret));
describe("versioned support impersonation claims via actual parser and signed SDK", () => {
  it("preserves exp/iat and parent original proof while never supplying target MFA assurance", async () => {
    const p = payload();
    const parsed = parsePortalSessionPayload(p);
    expect(parsed).toMatchObject({
      exp: at + 300,
      iat: at,
      mfaVerified: false,
      supportImpersonation: p.supportImpersonation,
    });
    expect(parsed).not.toHaveProperty("mfaVerifiedAt");
    expect(await sdk.verifySession(await sign(p))).toEqual(parsed);
  });
  it.each([
    ["missing owner", { impersonatedBy: undefined }],
    ["missing actor epoch", { impersonatorMfaVersion: undefined }],
    ["negative actor epoch", { impersonatorMfaVersion: -1 }],
    ["missing child", { sessionId: undefined }],
    ["missing exp", { exp: undefined }],
    ["missing iat", { iat: undefined }],
    ["string exp", { exp: String(at + 300) }],
    ["negative exp", { exp: -1 }],
    ["target proof", { mfaVerified: true, mfaVerifiedAt: at }],
    ["false target timestamp", { mfaVerifiedAt: at }],
    ["parent expired first", { exp: at + 901 }],
    ["excess duration", { exp: at + 14401 }],
    ["backwards clocks", { exp: at }],
    ["legacy purpose", { purpose: undefined, iss: undefined, aud: undefined }],
  ])("rejects %s even when correctly signed", async (_label, changes) => {
    const p = { ...payload(), ...changes };
    expect(parsePortalSessionPayload(p)).toBeNull();
    expect(await sdk.verifySession(await sign(p))).toBeNull();
  });
  it.each([
    ["wrong mode", { mode: "staff_support_v2" }],
    ["missing request", { requestId: undefined }],
    ["bad request", { requestId: "not-uuid" }],
    ["missing parent", { parentSessionId: undefined }],
    ["raw short parent", { parentSessionId: "short" }],
    ["same child", { parentSessionId: "C".repeat(43) }],
    ["missing proof", { parentMfaVerified: undefined }],
    ["false proof", { parentMfaVerified: false }],
    ["string proof", { parentMfaVerified: "true" }],
    ["missing proof time", { parentMfaVerifiedAt: undefined }],
    ["future proof", { parentMfaVerifiedAt: at + 1 }],
    ["fractional proof", { parentMfaVerifiedAt: at - 0.5 }],
    ["missing parent exp", { parentExpiresAt: undefined }],
    ["invalid exp", { parentExpiresAt: 0 }],
    ["nested support", { supportImpersonation: { mode: "staff_support_v1" } }],
    ["extra credential", { secret: "injected" }],
  ])(
    "rejects claim %s without partial or nested delegation",
    async (_label, changes) => {
      const p = payload();
      const changed = {
        ...p,
        supportImpersonation: { ...p.supportImpersonation, ...changes },
      };
      expect(parsePortalSessionPayload(changed)).toBeNull();
      expect(await sdk.verifySession(await sign(changed))).toBeNull();
    }
  );
  it("rejects signature tampering, but lifecycle verification preserves exact expired signed bindings", async () => {
    const p = payload();
    expect(
      await sdk.verifySession(await sign(p, "different-synthetic-key"))
    ).toBeNull();
    const token = await sign(p);
    vi.setSystemTime(new Date((at + 400) * 1000));
    expect(await sdk.verifySession(token)).toBeNull();
    expect(
      await sdk.verifySession(token, { allowExpiredForLifecycle: true })
    ).toMatchObject({
      exp: at + 300,
      supportImpersonation: p.supportImpersonation,
    });
  });
});
