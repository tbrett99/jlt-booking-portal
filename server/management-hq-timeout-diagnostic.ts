import { HqContractError } from "./management-hq-contract";

/** Server-internal observation only: never a result, DTO, or persisted control field. */
export type HqTimeoutDiagnostic = {
  version: 1;
  origin: "provider_request" | "pre_get_budget" | "unclassified";
  endpoint:
    | "status"
    | "capabilities"
    | "bookings"
    | "business-mappings"
    | "catalogue"
    | "changes"
    | null;
  requestPhase: "headers" | "body" | null;
  elapsedMs: number;
  requestElapsedMs: number | null;
  sourceMethodsStarted: number;
  pagesBefore: number | null;
  pagesAfter: number | null;
};
export type HqTimeoutEndpoint = NonNullable<HqTimeoutDiagnostic["endpoint"]>;
type TimeoutProof = Readonly<
  | {
      origin: "provider_request";
      endpoint: HqTimeoutEndpoint;
      requestPhase: "headers" | "body";
      requestElapsedMs: number;
    }
  | {
      origin: "pre_get_budget";
      endpoint: HqTimeoutEndpoint;
      requestPhase: null;
      requestElapsedMs: null;
    }
>;

// Keys are owned errors, not clients or invocations. No raw error properties are
// read, retained in records, or trusted as evidence of this client's own timer.
const timeoutProofs = new WeakMap<object, TimeoutProof>();
const endpoints = new Set<unknown>([
  "status",
  "capabilities",
  "bookings",
  "business-mappings",
  "catalogue",
  "changes",
]);
export function hqTimeoutDiagnosticInteger(value: number): number {
  return Number.isFinite(value)
    ? Math.min(2147483647, Math.max(0, Math.floor(value)))
    : 0;
}

/** Called only by the Orbit client's own timer-expiry catch, after sanitization. */
export function createHqProviderTimeout(
  endpoint: HqTimeoutEndpoint,
  requestPhase: "headers" | "body",
  requestElapsedMs: number
): HqContractError {
  const error = new HqContractError("TIMEOUT");
  if (
    endpoints.has(endpoint) &&
    (requestPhase === "headers" || requestPhase === "body")
  )
    timeoutProofs.set(
      error,
      Object.freeze({
        origin: "provider_request",
        endpoint,
        requestPhase,
        requestElapsedMs: hqTimeoutDiagnosticInteger(requestElapsedMs),
      })
    );
  return error;
}

/** Brand precisely the existing pre-GET throw, without changing its error shape. */
export function markHqPreGetBudgetTimeout<T extends object>(
  error: T,
  endpoint: HqTimeoutEndpoint
): T {
  if (endpoints.has(endpoint))
    timeoutProofs.set(
      error,
      Object.freeze({
        origin: "pre_get_budget",
        endpoint,
        requestPhase: null,
        requestElapsedMs: null,
      })
    );
  return error;
}

/** A lookup never examines codes, getters, causes, messages, or proxy traps. */
export function getHqTimeoutProof(error: unknown): TimeoutProof | null {
  return timeoutProofs.get(error as object) ?? null;
}
