import { describe, expect, it } from "vitest";
import {
  STAFF_CALL_REJECTION_CODES,
  staffCallErrorDiagnostic,
  staffCallErrorMessage,
  staffCallErrorReference,
} from "../shared/staff-call-errors";

const base = { stage: "create", reason: "http_error", httpStatus: 400 };
const generic =
  "Cal.com rejected the booking request. Contact support with the booking reference and support code.";
const secret =
  "PRIVATE cal_sensitive-key person@example.test https://private.invalid";

describe("fixed Cal booking rejection contract", () => {
  it.each(STAFF_CALL_REJECTION_CODES)(
    "reconstructs only allowlisted %s with fixed wording and reference",
    rejectionCode => {
      const value = {
        ...base,
        rejectionCode,
        message: secret,
        error: { email: secret },
        body: secret,
      };
      const actual = staffCallErrorDiagnostic(value);
      expect(actual).toEqual({ ...base, rejectionCode });
      expect(actual).not.toBe(value);
      expect(staffCallErrorReference(value)).toBe(
        `CAL_CREATE_HTTP_ERROR_400_${rejectionCode.toUpperCase()}`
      );
      expect(staffCallErrorMessage(value)).toContain("Cal.com");
      expect(staffCallErrorMessage(value)).toContain(
        "Contact support with the booking reference and support code."
      );
      expect(staffCallErrorMessage(value)).not.toBe(generic);
      expect(
        JSON.stringify(actual) +
          staffCallErrorMessage(value) +
          staffCallErrorReference(value)
      ).not.toContain(secret);
      expect(staffCallErrorMessage(value)).not.toMatch(
        /No booking request|cancelled|does not exist|retry automatically/
      );
    }
  );
  it.each(STAFF_CALL_REJECTION_CODES)(
    "never reuses %s to change preflight or non-400 transport meaning",
    rejectionCode => {
      for (const candidate of [
        { ...base, stage: "account" },
        { ...base, stage: "event_type" },
        { ...base, httpStatus: 401 },
        { ...base, httpStatus: 403 },
        { ...base, httpStatus: 409 },
        { ...base, httpStatus: 422 },
        { ...base, httpStatus: 500 },
        { stage: "create", reason: "timeout" },
        { stage: "local_validation", reason: "invalid_request" },
      ]) {
        const value = { ...candidate, rejectionCode };
        expect(staffCallErrorDiagnostic(value)).toEqual(candidate);
        expect(staffCallErrorMessage(value)).toBe(
          staffCallErrorMessage(candidate)
        );
        expect(staffCallErrorReference(value)).toBe(
          staffCallErrorReference(candidate)
        );
      }
    }
  );
  it.each([
    undefined,
    null,
    "",
    "REQUIRED_TITLE",
    "required_title\n",
    "required_title ",
    400,
    true,
    [],
    {},
    secret,
    "toString",
    "__proto__",
  ])(
    "strips unknown or malformed rejection detail %j without losing the known HTTP 400",
    rejectionCode => {
      const value = { ...base, rejectionCode };
      expect(staffCallErrorDiagnostic(value)).toEqual(base);
      expect(staffCallErrorMessage(value)).toBe(generic);
      expect(staffCallErrorReference(value)).toBe("CAL_CREATE_HTTP_ERROR_400");
    }
  );
  it("preserves exact legacy stage/status diagnostics and never fabricates historical rejection details", () => {
    expect(staffCallErrorDiagnostic(base)).toEqual(base);
    expect(staffCallErrorMessage(base)).toBe(generic);
    expect(staffCallErrorReference(base)).toBe("CAL_CREATE_HTTP_ERROR_400");
    expect(staffCallErrorDiagnostic(undefined)).toBeNull();
    expect(staffCallErrorReference(undefined)).toBeNull();
  });
  it("does not use an otherwise valid rejection code to rescue a malformed base diagnostic", () => {
    for (const candidate of [
      { ...base, stage: secret },
      { ...base, reason: secret },
      { ...base, httpStatus: "400" },
      { ...base, httpStatus: 200 },
      { ...base, httpStatus: 400.5 },
    ])
      expect(
        staffCallErrorDiagnostic({
          ...candidate,
          rejectionCode: "required_title",
        })
      ).toBeNull();
  });
  it("has no dynamic rejection labels or duplicate codes", () => {
    expect(new Set(STAFF_CALL_REJECTION_CODES).size).toBe(
      STAFF_CALL_REJECTION_CODES.length
    );
    expect(STAFF_CALL_REJECTION_CODES).toHaveLength(14);
    for (const rejectionCode of STAFF_CALL_REJECTION_CODES)
      expect(rejectionCode).toMatch(/^[a-z_]+$/);
  });
});
