import { describe, expect, it } from "vitest";
import {
  addWorkingDays,
  isFollowupDate,
  londonDate,
  paymentFollowupQueueSchema,
  paymentFollowupSaveSchema,
  suggestedFollowupDate,
} from "../shared/payment-followups";

const input = () => ({
  userId: 901,
  expectedVersion: 0,
  requestId: "f1b22222-2222-4222-8222-222222222222",
  kind: "contact" as const,
  status: "awaiting_response" as const,
  ownerId: 902,
  nextAction: "Call agent",
  nextFollowUpDate: "2026-12-08",
  promisedDate: null,
  note: "Left a voicemail",
  channel: "phone" as const,
  occurredAt: "2026-12-04T10:00:00Z",
});
describe("payment follow-up UK working dates", () => {
  it.each(["2026-12-04", "2028-02-29", "2027-01-01"])(
    "accepts actual calendar date %s",
    value => expect(isFollowupDate(value)).toBe(true)
  );
  it.each([
    "2026-02-29",
    "2026-04-31",
    "2026-13-01",
    "2026-12-00",
    "2026-2-01",
    "2026-12-04T00:00:00Z",
    "",
  ])("rejects impossible or nondate %s", value =>
    expect(isFollowupDate(value)).toBe(false)
  );
  it("skips weekends and year boundaries without a browser timezone dependency", () => {
    expect(addWorkingDays("2026-12-04", 1)).toBe("2026-12-07");
    expect(addWorkingDays("2026-12-04", 2)).toBe("2026-12-08");
    expect(addWorkingDays("2026-12-05", 0)).toBe("2026-12-07");
    expect(addWorkingDays("2026-12-31", 2)).toBe("2027-01-04");
  });
  it("uses London calendar date including British summer time", () => {
    expect(londonDate(new Date("2026-07-01T23:30:00Z"))).toBe("2026-07-02");
    expect(londonDate(new Date("2026-12-04T23:30:00Z"))).toBe("2026-12-04");
    expect(londonDate(new Date("2026-10-25T00:30:00Z"))).toBe("2026-10-25");
  });
  it("suggests one working day for new contact and two for unanswered contact", () => {
    expect(suggestedFollowupDate("needs_contact", "2026-12-04")).toBe(
      "2026-12-07"
    );
    expect(suggestedFollowupDate("awaiting_response", "2026-12-04")).toBe(
      "2026-12-08"
    );
    expect(
      suggestedFollowupDate("payment_promised", "2026-12-04", "2026-12-05")
    ).toBe("2026-12-07");
  });
  it("rejects unbounded date increments", () => {
    expect(() => addWorkingDays("2026-04-31", 1)).toThrow();
    expect(() => addWorkingDays("2026-12-04", -1)).toThrow();
    expect(() => addWorkingDays("2026-12-04", 366)).toThrow();
  });
});
describe("payment follow-up request validation", () => {
  it("requires no raw operator-supplied audit IDs or financial fields", () => {
    const parsed = paymentFollowupSaveSchema.parse({
      ...input(),
      actorId: 77,
      outstandingPence: 0,
    });
    expect(parsed).not.toHaveProperty("actorId");
    expect(parsed).not.toHaveProperty("outstandingPence");
    expect(parsed.note).toBe("Left a voicemail");
  });
  it.each([
    { nextAction: " " },
    { nextFollowUpDate: null },
    { note: " " },
    { channel: undefined },
    { occurredAt: undefined },
    { nextFollowUpDate: "2026-02-30" },
    { requestId: "not-uuid" },
    { expectedVersion: -1 },
    { ownerId: 0 },
  ])("rejects incomplete contact %o", override =>
    expect(
      paymentFollowupSaveSchema.safeParse({ ...input(), ...override }).success
    ).toBe(false)
  );
  it("requires a real promised date for promised payment", () => {
    expect(
      paymentFollowupSaveSchema.safeParse({
        ...input(),
        status: "payment_promised",
      }).success
    ).toBe(false);
    expect(
      paymentFollowupSaveSchema.safeParse({
        ...input(),
        status: "payment_promised",
        promisedDate: "2026-12-07",
      }).success
    ).toBe(true);
  });
  it("keeps operational close separate and requires its recorded reason", () => {
    expect(
      paymentFollowupSaveSchema.safeParse({ ...input(), status: "closed" })
        .success
    ).toBe(false);
    expect(
      paymentFollowupSaveSchema.safeParse({
        ...input(),
        kind: "close",
        status: "closed",
        nextAction: "",
        nextFollowUpDate: null,
        note: "Current payment and DD checks clear",
      }).success
    ).toBe(true);
    expect(
      paymentFollowupSaveSchema.safeParse({
        ...input(),
        kind: "close",
        status: "closed",
        note: "",
      }).success
    ).toBe(false);
  });
  it("accepts an explicit unassigned case so oversight can surface it", () =>
    expect(
      paymentFollowupSaveSchema.parse({ ...input(), ownerId: null }).ownerId
    ).toBeNull());
  it("bounds list pagination/search and supports the agreed quick views", () => {
    expect(paymentFollowupQueueSchema.parse({})).toMatchObject({
      view: "all",
      page: 1,
      pageSize: 25,
      search: "",
    });
    expect(
      paymentFollowupQueueSchema.safeParse({ pageSize: 101 }).success
    ).toBe(false);
    expect(
      paymentFollowupQueueSchema.safeParse({ search: "a".repeat(201) }).success
    ).toBe(false);
    expect(
      paymentFollowupQueueSchema.parse({ view: "never_contacted" }).view
    ).toBe("never_contacted");
  });
});
