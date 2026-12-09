import { describe, expect, it } from "vitest";
import { TRPCClientError } from "@trpc/client";
import {
  passwordSignInError,
  passwordSignInErrorText,
} from "./passwordSignInError";

const error = (code: string, message = "untrusted server detail") => ({
  data: { code },
  message,
});

describe("privacy-safe password sign-in errors", () => {
  it.each([
    ["UNAUTHORIZED", "Invalid email or password", "SIGN_IN_CREDENTIALS"],
    ["UNAUTHORIZED", "Invalid credentials", "SIGN_IN_CREDENTIALS"],
    [
      "TOO_MANY_REQUESTS",
      "Too many verification attempts. Try again later.",
      "SIGN_IN_LIMITED",
    ],
    ["FORBIDDEN", "Open Security in the Portal to continue.", "SIGN_IN_ORIGIN"],
    [
      "INTERNAL_SERVER_ERROR",
      "MFA is temporarily unavailable. Try again later.",
      "SIGN_IN_MFA_UNAVAILABLE",
    ],
    [
      "BAD_REQUEST",
      "Verification failed or expired. Try again.",
      "SIGN_IN_RESTART",
    ],
    [
      "FORBIDDEN",
      "This account cannot manage or verify MFA.",
      "SIGN_IN_ACCOUNT_UNAVAILABLE",
    ],
    ["BAD_REQUEST", "unsafe input validation detail", "SIGN_IN_INPUT"],
    [
      "INTERNAL_SERVER_ERROR",
      "unsafe database detail",
      "SIGN_IN_SERVICE_UNAVAILABLE",
    ],
    ["UNKNOWN", "unsafe unknown detail", "SIGN_IN_UNCONFIRMED"],
  ])("classifies %s / %s as %s", (code, message, supportCode) => {
    expect(passwordSignInError(error(code, message)).supportCode).toBe(
      supportCode
    );
    expect(passwordSignInErrorText(error(code, message))).toContain(
      `Support code: ${supportCode}`
    );
  });

  it("handles the real tRPC client's error shape", () => {
    const value = TRPCClientError.from({
      error: {
        message: "MFA is temporarily unavailable. Try again later.",
        code: -32603,
        data: {
          code: "INTERNAL_SERVER_ERROR",
          httpStatus: 500,
          path: "auth.loginWithPassword",
        },
      },
    });
    expect(passwordSignInError(value).supportCode).toBe(
      "SIGN_IN_MFA_UNAVAILABLE"
    );
  });

  it.each([
    undefined,
    null,
    0,
    "password=private-fixture",
    new Error("password=private-fixture"),
    { data: "password=private-fixture" },
  ])(
    "keeps unknown or transport failures generic without echoing them (%s)",
    value => {
      const text = passwordSignInErrorText(value);
      expect(text).toContain("SIGN_IN_UNCONFIRMED");
      expect(text).not.toContain("private-fixture");
      expect(text).not.toContain("Your email or password was not accepted");
    }
  );

  it.each([
    "UNAUTHORIZED",
    "TOO_MANY_REQUESTS",
    "FORBIDDEN",
    "BAD_REQUEST",
    "INTERNAL_SERVER_ERROR",
    "UNKNOWN",
  ])(
    "never echoes raw messages, credentials, cookies or nested response values for %s",
    code => {
      const secret = "password-cookie-seed-recovery-private-fixture";
      const text = passwordSignInErrorText({
        message: secret,
        data: { code, password: secret },
        cause: { token: secret },
      });
      expect(text).not.toContain(secret);
      expect(text).not.toContain("private-fixture");
    }
  );

  it("distinguishes unavailable MFA from a rejected password", () => {
    const text = passwordSignInErrorText(
      error(
        "INTERNAL_SERVER_ERROR",
        "MFA is temporarily unavailable. Try again later."
      )
    );
    expect(text).toContain("two-factor");
    expect(text).toContain("resetting your password will not fix");
    expect(text).not.toContain("email or password was not accepted");
  });

  it("gives a bounded wait without recommending a password reset for throttling", () => {
    const text = passwordSignInErrorText(error("TOO_MANY_REQUESTS"));
    expect(text).toContain("Wait 15 minutes");
    expect(text).toContain("password reset will not clear");
  });
});
