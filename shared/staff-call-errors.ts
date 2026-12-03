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
export const STAFF_CALL_REJECTION_CODES = [
  "required_title",
  "required_name",
  "required_email",
  "required_phone",
  "required_location",
  "required_custom_field",
  "invalid_name",
  "invalid_email",
  "invalid_phone",
  "invalid_location",
  "invalid_custom_field",
  "slot_unavailable",
  "booking_limit",
  "verification_required",
] as const;
export type StaffCallRejectionCode =
  (typeof STAFF_CALL_REJECTION_CODES)[number];
export type StaffCallErrorDiagnostic = {
  stage: (typeof STAFF_CALL_ERROR_STAGES)[number];
  reason: (typeof STAFF_CALL_ERROR_REASONS)[number];
  httpStatus?: number;
  rejectionCode?: StaffCallRejectionCode;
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
const rejectionMessages: Record<StaffCallRejectionCode, string> = {
  required_title:
    "Cal.com requires a meeting topic that was not accepted in this request.",
  required_name:
    "Cal.com requires an attendee name that was not accepted in this request.",
  required_email:
    "Cal.com requires an attendee email address that was not accepted in this request.",
  required_phone:
    "Cal.com requires an attendee phone number for this appointment type.",
  required_location:
    "Cal.com requires a meeting location for this appointment type.",
  required_custom_field:
    "Cal.com requires an additional answer for this appointment type.",
  invalid_name: "Cal.com did not accept the attendee name in this request.",
  invalid_email:
    "Cal.com did not accept the attendee email address in this request.",
  invalid_phone:
    "Cal.com did not accept the attendee phone number in this request.",
  invalid_location:
    "Cal.com did not accept the meeting location in this request.",
  invalid_custom_field:
    "Cal.com did not accept an answer for this appointment type.",
  slot_unavailable:
    "Cal.com reported that the selected time is no longer available.",
  booking_limit:
    "Cal.com reported that an appointment booking limit was reached.",
  verification_required:
    "Cal.com requires attendee verification before accepting this booking.",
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
  const rejectionCode =
    stage === "create" &&
    reason === "http_error" &&
    v.httpStatus === 400 &&
    STAFF_CALL_REJECTION_CODES.includes(
      v.rejectionCode as StaffCallRejectionCode
    )
      ? (v.rejectionCode as StaffCallRejectionCode)
      : undefined;
  return {
    stage,
    reason,
    ...(v.httpStatus !== undefined
      ? { httpStatus: v.httpStatus as number }
      : {}),
    ...(rejectionCode ? { rejectionCode } : {}),
  };
}
export function staffCallErrorMessage(value: unknown): string | null {
  const d = staffCallErrorDiagnostic(value);
  if (!d) return null;
  if (d.rejectionCode)
    return `${rejectionMessages[d.rejectionCode]} Contact support with the booking reference and support code.`;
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
    ? `CAL_${d.stage.toUpperCase()}_${d.reason.toUpperCase()}${d.httpStatus === undefined ? "" : `_${d.httpStatus}`}${d.rejectionCode ? `_${d.rejectionCode.toUpperCase()}` : ""}`
    : null;
}
