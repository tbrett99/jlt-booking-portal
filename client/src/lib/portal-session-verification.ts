const RETRY_DELAYS_MS = [750, 1000] as const;
const TEMPORARY_CODES = new Set([
  "INTERNAL_SERVER_ERROR",
  "TIMEOUT",
  "SERVICE_UNAVAILABLE",
]);
const TEMPORARY_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);
const ISOLATED_AUTH_READ_ERRORS = new Set([
  "This reporting read took too long. Please retry.",
]);
// HQ's non-JSON message hides HTTP status, so it may represent a real 401/403.
// It must remain nonretryable unless another retained field proves availability.
const NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ENETUNREACH",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/** This classifier is only for session verification, never arbitrary mutations. */
export function isTemporaryPortalSessionVerificationError(error: unknown) {
  const chain: Record<string, any>[] = [];
  let item = error;
  for (let depth = 0; item && typeof item === "object" && depth < 4; depth++) {
    chain.push(item as Record<string, any>);
    item = (item as Record<string, any>).cause;
  }
  // Cancellation and origin/auth denials win even over a temporary outer code.
  if (
    chain.some(
      value =>
        /^(AbortError|CanceledError|CancelledError)$/i.test(value.name ?? "") ||
        /^(CanceledError|CancelledError)$/.test(
          value.constructor?.name ?? ""
        ) ||
        value.cancelled === true ||
        value.canceled === true ||
        /^(ABORT_ERR|ERR_CANCELED|CANCELLED|CANCELED)$/i.test(
          value.code ?? ""
        ) ||
        /\b(abort(?:ed)?|cancel(?:led|ed|lation))\b/i.test(
          value.message ?? ""
        ) ||
        [
          value.data?.httpStatus,
          value.shape?.data?.httpStatus,
          value.meta?.response?.status,
          value.response?.status,
          value.status,
        ].some(status => status === 401 || status === 403)
    )
  )
    return false;
  const rpcCodes = chain
    .flatMap(value => [
      value.data?.code,
      value.shape?.data?.code,
      typeof value.code === "string" && !NETWORK_CODES.has(value.code)
        ? value.code
        : undefined,
    ])
    .filter((code): code is string => typeof code === "string");
  if (rpcCodes.length) return rpcCodes.every(code => TEMPORARY_CODES.has(code));
  return chain.some(
    value =>
      [value.meta?.response?.status, value.response?.status].some(status =>
        TEMPORARY_HTTP_STATUSES.has(status)
      ) ||
      ISOLATED_AUTH_READ_ERRORS.has(value.message) ||
      NETWORK_CODES.has(value.code) ||
      value.name === "NetworkError" ||
      /^(failed to fetch|fetch failed|network error|network request failed|load failed|the network connection was lost\.?)(?:\.|$)/i.test(
        value.message ?? ""
      )
  );
}

/** At most three calls; stale/deadline-lapsed work produces no usable result. */
export async function retryPortalSessionVerification<T>(
  operation: () => Promise<T>,
  isCurrent: () => boolean,
  canRetry: () => boolean
): Promise<{ value: T } | undefined> {
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    if (!isCurrent()) return;
    try {
      const value = await operation();
      return isCurrent() ? { value } : undefined;
    } catch (error) {
      if (!isCurrent()) return;
      if (
        attempt === RETRY_DELAYS_MS.length ||
        !isTemporaryPortalSessionVerificationError(error) ||
        !canRetry()
      )
        throw error;
      await new Promise<void>(resolve =>
        setTimeout(resolve, RETRY_DELAYS_MS[attempt])
      );
      if (!isCurrent() || !canRetry()) return;
    }
  }
}
