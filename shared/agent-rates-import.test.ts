import { describe, expect, it } from "vitest";
import { importAgentRatesInputSchema } from "./agent-rates-import";
import { supplierIncentiveInputSchema } from "./supplier-incentives";

const offer = (status: "draft" | "published" = "published") =>
  supplierIncentiveInputSchema.parse({
    supplierId: null,
    supplierName: "Synthetic provider",
    sourceType: "external_provider",
    offerType: "incentive",
    title: "Synthetic programme",
    details: "Supplied benefit",
    eligibility: "Supplied accreditation conditions",
    accessInstructions: "Register with provider",
    destinations: [],
    bookingFrom: null,
    bookingUntil: null,
    travelFrom: null,
    travelUntil: null,
    bookingCode: null,
    accessUrl: null,
    contactName: null,
    contactEmail: null,
    sustainabilityRating: null,
    status,
  });
const entry = (
  n: number,
  reviewed?: boolean,
  status: "draft" | "published" = "published"
) => ({
  sourceKey: String(n).padStart(64, "0"),
  offer: offer(status),
  ...(reviewed !== undefined ? { reviewed } : {}),
});

describe("explicit batch publication and legacy per-entry compatibility", () => {
  it.each([
    [undefined, undefined, false],
    [undefined, false, false],
    [undefined, true, true],
    [false, undefined, false],
    [false, false, false],
    [false, true, true],
    [true, undefined, true],
    [true, false, true],
    [true, true, true],
  ])(
    "requires exact boolean consent: batch %s reviewed %s",
    (batch, reviewed, accepted) => {
      const input = {
        expectedRevision: 0,
        entries: [entry(1, reviewed)],
        ...(batch !== undefined ? { batchPublicationConfirmed: batch } : {}),
      };
      expect(importAgentRatesInputSchema.safeParse(input).success).toBe(
        accepted
      );
    }
  );
  it("allows drafts with neither flag and never fabricates legacy reviewed=true", () => {
    const input = {
      expectedRevision: 0,
      entries: [entry(1, undefined, "draft")],
    };
    expect(importAgentRatesInputSchema.parse(input)).toEqual(input);
    const batch = {
      expectedRevision: 0,
      batchPublicationConfirmed: true,
      entries: [entry(1), entry(2, false)],
    };
    const parsed = importAgentRatesInputSchema.parse(batch);
    expect(parsed).toEqual(batch);
    expect(parsed.entries[0]).not.toHaveProperty("reviewed");
    expect(parsed.entries[1].reviewed).toBe(false);
  });
  it("checks each publication independently while allowing mixed drafts and old/new clients", () => {
    const entries = [entry(1, true), entry(2, false, "draft"), entry(3)];
    expect(
      importAgentRatesInputSchema.safeParse({ expectedRevision: 0, entries })
        .success
    ).toBe(false);
    expect(
      importAgentRatesInputSchema.safeParse({
        expectedRevision: 0,
        entries,
        batchPublicationConfirmed: true,
      }).success
    ).toBe(true);
    expect(
      importAgentRatesInputSchema.safeParse({
        expectedRevision: 0,
        entries: entries.slice(0, 2),
      }).success
    ).toBe(true);
  });
  it.each(["true", 1, null, {}, []])(
    "rejects coercive or malformed consent %j",
    value => {
      expect(
        importAgentRatesInputSchema.safeParse({
          expectedRevision: 0,
          entries: [entry(1)],
          batchPublicationConfirmed: value,
        }).success
      ).toBe(false);
      expect(
        importAgentRatesInputSchema.safeParse({
          expectedRevision: 0,
          entries: [{ ...entry(1), reviewed: value }],
        }).success
      ).toBe(false);
    }
  );
  it("retains strict unknown-key, duplicate, date, publication completeness and type protections", () => {
    const base = {
      expectedRevision: 0,
      batchPublicationConfirmed: true,
      entries: [entry(1)],
    };
    for (const change of [
      { ...base, entries: [entry(1), entry(1)] },
      { ...base, arbitraryAuthority: true },
      { ...base, entries: [{ ...entry(1), reviewedBy: 99 }] },
      {
        ...base,
        entries: [{ ...entry(1), offer: { ...offer(), eligibility: "" } }],
      },
      {
        ...base,
        entries: [
          { ...entry(1), offer: { ...offer(), bookingUntil: "2026-02-30" } },
        ],
      },
      {
        ...base,
        entries: [{ ...entry(1), offer: { ...offer(), status: "archived" } }],
      },
      {
        ...base,
        entries: [
          {
            ...entry(1),
            offer: {
              ...offer(),
              sourceType: "supplier",
              supplierId: 7,
              offerType: "customer_promotion",
            },
          },
        ],
      },
    ])
      expect(importAgentRatesInputSchema.safeParse(change).success).toBe(false);
  });
});
