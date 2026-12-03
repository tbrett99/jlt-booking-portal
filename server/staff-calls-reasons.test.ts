import { describe, expect, it } from "vitest";
import {
  STAFF_CALL_REASONS,
  staffCallBookInput,
  staffCallReason,
  staffCallSelfBookInput,
} from "../shared/staff-calls";

const historicalReasons = [
  { key: "onboarding", label: "Onboarding" },
  { key: "accelerator_support", label: "Accelerator support" },
  { key: "business_review", label: "Business review" },
  { key: "welfare_check_in", label: "Welfare check-in" },
  { key: "training_follow_up", label: "Training follow-up" },
  { key: "other", label: "Other" },
] as const;
const additionalReasons = [
  { key: "booking_support", label: "Booking or supplier help" },
  { key: "orbit_help", label: "Orbit help" },
  { key: "academy_help", label: "Academy or training help" },
  { key: "membership_support", label: "Membership or account query" },
  { key: "sales_marketing", label: "Sales & marketing" },
  { key: "technical_support", label: "Portal or technical help" },
] as const;
const expectedReasons = [
  ...historicalReasons.slice(0, -1),
  ...additionalReasons,
  historicalReasons[historicalReasons.length - 1],
];
const commonInput = {
  requestId: "11111111-1111-4111-8111-111111111111",
  hostUserId: 7,
  appointmentType: "support" as const,
  reasonKey: "booking_support" as const,
  startAt: new Date("2090-01-02T12:00:00Z"),
  endAt: new Date("2090-01-02T12:15:00Z"),
};

describe("staff-call reason catalogue compatibility", () => {
  it("preserves every historical key/label, adds the requested categories and keeps Other last", () => {
    expect(STAFF_CALL_REASONS).toEqual(expectedReasons);
    for (const reason of historicalReasons)
      expect(STAFF_CALL_REASONS).toContainEqual(reason);
    expect(staffCallReason.options).toEqual(expectedReasons.map(r => r.key));
    expect(new Set(staffCallReason.options).size).toBe(expectedReasons.length);
    expect(expectedReasons.every(r => r.key.length <= 64)).toBe(true);
  });
});

describe.each([
  {
    mode: "staff",
    schema: staffCallBookInput,
    input: { ...commonInput, format: "one_to_one", agentIds: [12] },
  },
  { mode: "self", schema: staffCallSelfBookInput, input: commonInput },
])("$mode booking reason schema", ({ schema, input }) => {
  it.each(expectedReasons)(
    "accepts $key with trimmed optional free text",
    ({ key }) => {
      const parsed = schema.parse({
        ...input,
        reasonKey: key,
        reasonExplanation: " \t A private agenda alongside the category. \n ",
      });
      expect(parsed.reasonKey).toBe(key);
      expect(parsed.reasonExplanation).toBe(
        "A private agenda alongside the category."
      );
    }
  );

  it.each(expectedReasons.filter(r => r.key !== "other"))(
    "$key does not require an explanation and permits blank optional input",
    ({ key }) => {
      expect(schema.parse({ ...input, reasonKey: key })).not.toHaveProperty(
        "reasonExplanation"
      );
      expect(
        schema.parse({
          ...input,
          reasonKey: key,
          reasonExplanation: " \n\t ",
        }).reasonExplanation
      ).toBe("");
    }
  );

  it.each([undefined, "", " \t\n "])(
    "Other still rejects missing or blank explanation %j",
    reasonExplanation => {
      const result = schema.safeParse({
        ...input,
        reasonKey: "other",
        reasonExplanation,
      });
      expect(result.success).toBe(false);
      if (!result.success)
        expect(result.error.issues).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ message: "Explain the Other reason" }),
          ])
        );
    }
  );

  it.each(["technical_support", "other"])(
    "%s accepts the exact 1000-character explanation boundary after trimming",
    reasonKey => {
      const explanation = "x".repeat(1000);
      expect(
        schema.parse({
          ...input,
          reasonKey,
          reasonExplanation: ` \t${explanation}\n `,
        }).reasonExplanation
      ).toBe(explanation);
    }
  );

  it.each([
    { label: "unknown category", fields: { reasonKey: "custom_reason" } },
    { label: "free text as category", fields: { reasonKey: "Please call me" } },
    { label: "wrong category case", fields: { reasonKey: "Booking_Support" } },
    { label: "blank category", fields: { reasonKey: "" } },
    { label: "overlong category", fields: { reasonKey: "x".repeat(65) } },
    { label: "null category", fields: { reasonKey: null } },
    {
      label: "1001-character explanation",
      fields: { reasonExplanation: "x".repeat(1001) },
    },
    {
      label: "padded 1001-character Other explanation",
      fields: {
        reasonKey: "other",
        reasonExplanation: ` ${"x".repeat(1001)} `,
      },
    },
    { label: "non-string explanation", fields: { reasonExplanation: 123 } },
    { label: "null explanation", fields: { reasonExplanation: null } },
    { label: "unrecognised note field", fields: { providerNotes: "Private" } },
  ])("rejects $label", ({ fields }) => {
    expect(schema.safeParse({ ...input, ...fields }).success).toBe(false);
  });
});
