export type PasswordSignInError = { message: string; supportCode: string };

/** Static, allowlisted messages only: never echo an error, credential or response body. */
export function passwordSignInError(error: unknown): PasswordSignInError {
  const value =
    error && typeof error === "object"
      ? (error as Record<string, unknown>)
      : null;
  const data =
    value?.data && typeof value.data === "object"
      ? (value.data as Record<string, unknown>)
      : null;
  const code = data?.code;
  const message = value?.message;
  if (code === "UNAUTHORIZED")
    return {
      message:
        "Your email or password was not accepted. Enter your latest password and check your email address.",
      supportCode: "SIGN_IN_CREDENTIALS",
    };
  if (code === "TOO_MANY_REQUESTS")
    return {
      message:
        "Too many sign-in or verification attempts. Wait 15 minutes before trying again; another password reset will not clear this limit.",
      supportCode: "SIGN_IN_LIMITED",
    };
  if (
    code === "FORBIDDEN" &&
    message === "Open Security in the Portal to continue."
  )
    return {
      message:
        "Open https://portal.thejltgroup.co.uk/login directly to continue signing in.",
      supportCode: "SIGN_IN_ORIGIN",
    };
  if (
    code === "INTERNAL_SERVER_ERROR" &&
    message === "MFA is temporarily unavailable. Try again later."
  )
    return {
      message:
        "Portal could not start or confirm two-factor sign-in. Contact support; resetting your password will not fix this error.",
      supportCode: "SIGN_IN_MFA_UNAVAILABLE",
    };
  if (
    code === "BAD_REQUEST" &&
    message === "Verification failed or expired. Try again."
  )
    return {
      message:
        "Your sign-in attempt expired or the account's security state changed. Start sign-in again with your latest password.",
      supportCode: "SIGN_IN_RESTART",
    };
  if (code === "FORBIDDEN")
    return {
      message:
        "Portal could not authorise sign-in for this account. Contact support with the code below.",
      supportCode: "SIGN_IN_ACCOUNT_UNAVAILABLE",
    };
  if (code === "BAD_REQUEST")
    return {
      message:
        "Portal could not accept the sign-in details. Check your email address and try again.",
      supportCode: "SIGN_IN_INPUT",
    };
  if (code === "INTERNAL_SERVER_ERROR")
    return {
      message:
        "Portal's sign-in service could not complete the request. Contact support with the code below.",
      supportCode: "SIGN_IN_SERVICE_UNAVAILABLE",
    };
  return {
    message:
      "Sign-in could not be completed. Please try again; if it continues, contact support with the code below.",
    supportCode: "SIGN_IN_UNCONFIRMED",
  };
}

export function passwordSignInErrorText(error: unknown): string {
  const result = passwordSignInError(error);
  return `${result.message} Support code: ${result.supportCode}`;
}
