import {
  browserSupportsWebAuthn,
  WebAuthnAbortService,
} from "@simplewebauthn/browser";

export const PASSKEY_ORIGIN = "https://portal.thejltgroup.co.uk";
export const PASSKEY_FALLBACK =
  "Use your password and authenticator to sign in instead.";

export function passkeyAvailabilityMessage(): string {
  if (window.location.origin !== PASSKEY_ORIGIN) {
    return "Passkeys are available only at portal.thejltgroup.co.uk, not in Preview. Your existing login stays available.";
  }
  if (!browserSupportsWebAuthn()) {
    return "This browser does not support passkeys. Your existing login stays available.";
  }
  return "";
}

export function isPasskeyCancellation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const detail = error as {
    name?: string;
    code?: string;
    cause?: { name?: string };
  };
  return (
    [detail.name, detail.cause?.name].some(
      name => name === "AbortError" || name === "NotAllowedError"
    ) || detail.code === "ERROR_CEREMONY_ABORTED"
  );
}

export function cancelNativePasskey() {
  WebAuthnAbortService.cancelCeremony();
}
