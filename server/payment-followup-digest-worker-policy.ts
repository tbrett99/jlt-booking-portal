/** Private execution binding, not an HTTP secret or authentication token. */
export const PAYMENT_FOLLOWUP_DIGEST_WORKER_UID =
  "railway:membership-payment-followup-digest:v1";

export function paymentFollowupDigestWorkerEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env.PAYMENT_FOLLOWUP_DIGEST_WORKER_ENABLED === "true";
}

/** Readiness is configuration only, never evidence of execution or delivery. */
export function paymentFollowupDigestWorkerReady(
  env: Record<string, string | undefined> = process.env
): boolean {
  return (
    paymentFollowupDigestWorkerEnabled(env) &&
    !!env.DATABASE_URL?.trim() &&
    !!env.RESEND_API_KEY?.trim()
  );
}
