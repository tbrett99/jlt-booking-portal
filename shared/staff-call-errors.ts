export const STAFF_CALL_ERROR_STAGES = [
  "local_validation",
  "participant",
  "account",
  "event_type",
  "create",
] as const;
export const STAFF_CALL_ERROR_REASONS = [
  "invalid_request",
  "invalid_title",
  "participant_unverified",
  "configuration_unverified",
  "authorization_missing",
  "group_unverified",
  "http_error",
  "timeout",
  "network_error",
  "response_unverified",
] as const;
export type StaffCallErrorDiagnostic = {
  stage: (typeof STAFF_CALL_ERROR_STAGES)[number];
  reason: (typeof STAFF_CALL_ERROR_REASONS)[number];
  httpStatus?: number;
};
const stagesByReason: Record<
  StaffCallErrorDiagnostic["reason"],
  readonly StaffCallErrorDiagnostic["stage"][]
> = {
  invalid_request: ["local_validation"],
  invalid_title: ["local_validation"],
  participant_unverified: ["participant"],
  configuration_unverified: ["local_validation", "account", "event_type"],
  authorization_missing: ["local_validation"],
  group_unverified: ["local_validation", "create"],
  http_error: ["account", "event_type", "create"],
  timeout: ["account", "event_type", "create"],
  network_error: ["account", "event_type", "create"],
  response_unverified: ["account", "event_type", "create"],
};
/** Reconstruct allowlisted facts only. Never copy provider text or surplus keys. */
export function staffCallErrorDiagnostic(
  value: unknown
): StaffCallErrorDiagnostic | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (
    !STAFF_CALL_ERROR_STAGES.includes(
      v.stage as StaffCallErrorDiagnostic["stage"]
    ) ||
    !STAFF_CALL_ERROR_REASONS.includes(
      v.reason as StaffCallErrorDiagnostic["reason"]
    )
  )
    return null;
  const stage = v.stage as StaffCallErrorDiagnostic["stage"];
  const reason = v.reason as StaffCallErrorDiagnostic["reason"];
  if (!stagesByReason[reason].includes(stage)) return null;
  if (reason === "http_error") {
    if (
      typeof v.httpStatus !== "number" ||
      !Number.isInteger(v.httpStatus) ||
      v.httpStatus < 100 ||
      v.httpStatus > 599 ||
      (v.httpStatus >= 200 && v.httpStatus < 300)
    )
      return null;
  } else if (v.httpStatus !== undefined) return null;
  return {
    stage,
    reason,
    ...(v.httpStatus !== undefined
      ? { httpStatus: v.httpStatus as number }
      : {}),
  };
}
export function staffCallErrorMessage(value: unknown): string | null {
  const d = staffCallErrorDiagnostic(value);
  if (!d) return null;
  if (d.reason === "invalid_title")
    return "Portal could not prepare the call reason. No booking request was sent.";
  if (d.reason === "invalid_request")
    return "Portal could not validate the booking details. No booking request was sent.";
  if (d.reason === "participant_unverified")
    return "Portal could not verify the agent’s booking details. No booking request was sent.";
  if (d.reason === "authorization_missing")
    return "Booking permission could not be verified. No booking request was sent.";
  if (d.reason === "configuration_unverified")
    return "The staff calendar settings could not be verified. No booking request was sent.";
  if (d.stage === "account")
    return "The Cal.com account check failed. No booking request was sent.";
  if (d.stage === "event_type")
    return "The Cal.com appointment-type check failed. No booking request was sent.";
  if (d.stage === "create" && d.reason === "http_error") {
    if (d.httpStatus === 401 || d.httpStatus === 403)
      return "Cal.com did not permit this booking request. Contact support before trying again.";
    if (d.httpStatus === 409)
      return "Cal.com reported a booking conflict. Check this request before choosing another time.";
    if (d.httpStatus === 429)
      return "Cal.com’s request limit was reached. Check this request before trying again.";
    if (
      d.httpStatus === 408 ||
      (d.httpStatus ?? 0) >= 500 ||
      (d.httpStatus ?? 0) < 400
    )
      return "Cal.com did not confirm the booking result. Check this request before trying again.";
    return "Cal.com rejected the booking request. Contact support with the booking reference and support code.";
  }
  if (d.stage === "create")
    return "The booking result could not be confirmed. Check this request before trying again.";
  return "The booking checks could not be completed. Contact support with the booking reference.";
}
export function staffCallErrorReference(value: unknown): string | null {
  const d = staffCallErrorDiagnostic(value);
  return d
    ? `CAL_${d.stage.toUpperCase()}_${d.reason.toUpperCase()}${d.httpStatus === undefined ? "" : `_${d.httpStatus}`}`
    : null;
}
