import type { StaffCallRejectionCode } from "../shared/staff-call-errors";

const ERROR_BYTES = 8_192;
const MAX_MESSAGE = 2_048;
const MAX_MESSAGES = 16;
const INVALID = Symbol("invalid diagnostic property");
type RecordValue = Record<string, unknown>;

function record(value: unknown): value is RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
// Only own data properties: do not execute getters or consult inherited values.
function own(value: RecordValue, key: string): unknown {
  const property = Object.getOwnPropertyDescriptor(value, key);
  return !property ? undefined : "value" in property ? property.value : INVALID;
}
function fieldCode(field: string, required: boolean): StaffCallRejectionCode {
  if (required && field === "title") return "required_title";
  if (field === "name") return required ? "required_name" : "invalid_name";
  if (field === "email") return required ? "required_email" : "invalid_email";
  if (field === "attendeePhoneNumber" || field === "smsReminderNumber")
    return required ? "required_phone" : "invalid_phone";
  if (field === "location")
    return required ? "required_location" : "invalid_location";
  return required ? "required_custom_field" : "invalid_custom_field";
}

function messageCode(message: string): StaffCallRejectionCode | null {
  // Exact public Cal domain messages; never substring-search echoed input.
  switch (message) {
    case "no_available_users_found_error":
    case "booking_conflict_error":
    case "booking_seats_full_error":
    case "not_enough_available_seats_error":
    case "User either already has booking at this time or is not available":
    case "One of the hosts either already has booking at this time or is not available":
      return "slot_unavailable";
    case "booking_limit_reached":
    case "duration_limit_reached":
    case "booker_limit_exceeded_error":
    case "booker_limit_exceeded_error_reschedule":
    case "Attendee with this email can't book because the maximum number of active bookings has been reached.":
      return "booking_limit";
    case "email_verification_required":
    case "invalid_verification_code":
      return "verification_required";
    case 'Missing attendee phone number - it is required by the event type. Pass it as "attendee.phoneNumber" string in the request.':
      return "required_phone";
  }
  // Complete templates from Cal's API booking service. Slugs/IDs are discarded.
  const required =
    /^Missing required booking field response: ([A-Za-z0-9_-]{1,128}) - it is required by the event type booking fields, but missing in the bookingFieldsResponses\. You can fetch the event type with ID [1-9][0-9]{0,15} to see the required fields\.$/.exec(
      message
    );
  if (required) return fieldCode(required[1], true);
  const invalid =
    /^Invalid type for booking field '([A-Za-z0-9_-]{1,128})'\. Expected type (string|number|array|boolean|string or number) \(compatible with field type '(phone|address|text|number|textarea|multiemail|boolean|select|multiselect|checkbox|radio)'\), but received (undefined|object|boolean|number|bigint|string|symbol|function)\.$/.exec(
      message
    );
  if (invalid) {
    const [, field, expected, type, received] = invalid;
    const expectedType =
      type === "select"
        ? "string or number"
        : type === "number"
          ? "number"
          : type === "boolean"
            ? "boolean"
            : ["multiemail", "multiselect", "checkbox"].includes(type)
              ? "array"
              : "string";
    if (expected !== expectedType || expected.split(" or ").includes(received))
      return null;
    if (
      (field === "attendeePhoneNumber" || field === "smsReminderNumber") &&
      type !== "phone"
    )
      return null;
    if (field === "title" && type !== "text") return null;
    if (["name", "email", "location"].includes(field)) return null;
    return fieldCode(field, false);
  }

  // ZodExceptionFilter emits `${issue.path.join(".")} - ${issue.message}, `.
  // Accept only complete, recognized response issues, not arbitrary Zod data.
  const issues = message.endsWith(", ")
    ? message.slice(0, -2).split(", ")
    : [message];
  if (issues.length > MAX_MESSAGES) return null;
  let result: StaffCallRejectionCode | null = null;
  for (const issue of issues) {
    const match =
      /^responses - \{([A-Za-z0-9_-]{1,128})\}(error_required_field|email_validation_error|exclude_emails_match_found_error_message|require_emails_no_match_found_error_message|invalid_number|Invalid string|Invalid Boolean|Invalid array of strings|url_validation_error|max_characters_allowed|min_characters_required)$/.exec(
        issue
      );
    if (!match) return null;
    const [, field, token] = match;
    const required = token === "error_required_field";
    if (!required) {
      if (field === "name" && token !== "Invalid string") return null;
      if (
        field === "email" &&
        ![
          "email_validation_error",
          "exclude_emails_match_found_error_message",
          "require_emails_no_match_found_error_message",
        ].includes(token)
      )
        return null;
      if (
        ["attendeePhoneNumber", "smsReminderNumber", "location"].includes(
          field
        ) &&
        token !== "invalid_number"
      )
        return null;
      if (field === "title" && token !== "Invalid string") return null;
    }
    const code = fieldCode(field, required);
    if (result && result !== code) return null;
    result = code;
  }
  return result;
}

/** Cal's fixed error envelope only. Extras are never traversed or returned. */
export function staffCallRejectionCode(
  value: unknown
): StaffCallRejectionCode | null {
  try {
    if (!record(value) || own(value, "status") !== "error") return null;
    const error = own(value, "error");
    if (!record(error)) return null;
    const code = own(error, "code");
    if (
      code !== "BAD_REQUEST" &&
      code !== "BadRequestException" &&
      code !== "TRPCError" &&
      code !== "HttpError"
    )
      return null;
    const messages: unknown[] = [];
    const message = own(error, "message");
    if (message !== undefined) messages.push(message);
    const details = own(error, "details");
    if (details !== undefined) {
      if (!record(details)) return null;
      const status = own(details, "statusCode");
      if (status !== undefined && status !== 400) return null;
      const nested = own(details, "message");
      if (nested !== undefined) messages.push(nested);
    }
    if (!messages.length) return null;
    let result: StaffCallRejectionCode | null = null;
    for (const item of messages) {
      const list = Array.isArray(item) ? item : [item];
      if (!list.length || list.length > MAX_MESSAGES) return null;
      for (let index = 0; index < list.length; index++) {
        // Read array entries as own data properties as well.
        const entry = own(list as unknown as RecordValue, String(index));
        if (
          typeof entry !== "string" ||
          !entry.length ||
          entry.length > MAX_MESSAGE
        )
          return null;
        const next = messageCode(entry);
        if (!next || (result && result !== next)) return null;
        result = next;
      }
    }
    return result;
  } catch {
    // Includes hostile proxies passed to the pure classifier; never expose them.
    return null;
  }
}

// Before JSON.parse, bound structural depth and reject duplicate object keys,
// including escaped duplicates. Braces inside JSON strings do not count.
function boundedJson(source: string): unknown {
  const stack: (Set<string> | null)[] = [];
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (character === '"') {
      const start = index++;
      for (; index < source.length; index++) {
        if (source[index] === "\\") index++;
        else if (source[index] === '"') break;
      }
      let next = index + 1;
      while (/\s/.test(source[next] ?? "") && next < source.length) next++;
      if (source[next] === ":") {
        const keys = stack.at(-1);
        const key: unknown = JSON.parse(source.slice(start, index + 1));
        if (!keys || typeof key !== "string" || keys.has(key)) return null;
        keys.add(key);
      }
    } else if (character === "{" || character === "[") {
      stack.push(character === "{" ? new Set() : null);
      if (stack.length > 16) return null;
    } else if (character === "}" || character === "]") {
      stack.pop();
    }
  }
  return JSON.parse(source);
}

/** Best effort only, under the caller's original deadline. No response metadata. */
export async function inspectStaffCallRejection(
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal
): Promise<StaffCallRejectionCode | null> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let finished = false;
  let cancelled = false;
  const cancel = () => {
    if (finished || cancelled) return;
    cancelled = true;
    try {
      // Cancellation must never extend the deadline, even if it throws/hangs.
      void Promise.resolve(reader ? reader.cancel() : body?.cancel()).catch(
        () => {}
      );
    } catch {}
  };
  let onAbort: (() => void) | undefined;
  try {
    if (!body || signal.aborted) {
      cancel();
      return null;
    }
    reader = body.getReader();
    const aborted = new Promise<null>(resolve => {
      onAbort = () => {
        cancel();
        resolve(null);
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
    if (signal.aborted) onAbort!();
    let size = 0;
    const chunks: Uint8Array[] = [];
    // Empty chunks cannot create unbounded microtask work that starves timers.
    for (let reads = 0; reads <= ERROR_BYTES && !signal.aborted; reads++) {
      const next = await Promise.race([reader.read(), aborted]);
      if (next === null || signal.aborted) return null;
      if (next.done) {
        finished = true;
        const source = new TextDecoder("utf-8", { fatal: true }).decode(
          Buffer.concat(chunks, size)
        );
        return staffCallRejectionCode(boundedJson(source));
      }
      if (
        !(next.value instanceof Uint8Array) ||
        next.value.byteLength > ERROR_BYTES - size
      )
        return null;
      size += next.value.byteLength;
      // Copy bounded bytes, avoiding retention of a larger backing buffer.
      chunks.push(Uint8Array.from(next.value));
    }
    return null;
  } catch {
    return null;
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    cancel();
    try {
      reader?.releaseLock();
    } catch {}
  }
}
