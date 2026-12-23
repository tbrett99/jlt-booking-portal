import { describe, expect, it } from "vitest";
import {
  benefitDirectorySchema,
  buildSupplierIncentiveList,
  supplierIncentiveInputSchema,
  supplierIncentiveSchema,
  type SupplierIncentiveInput,
} from "./supplier-incentives";
import { benefitDirectoryPresentation } from "./benefits-directory";

const directory = () => ({
  provider: "Original source provider",
  programme: "Distinct programme",
  category: "Cruise",
  programmeStatus: "Ongoing; campaigns vary",
  benefitType: "Rewards and personal rates",
  qualification: "Make qualifying bookings",
  ukRelevance: "Confirm UK eligibility",
  reviewPoint: "Review quarterly, not booking validity",
  sourceUrl: "https://example.test/reference",
  sourceQuality: "Source-supplied official reference",
  notes: "No independently verified current benefit",
});
const input = (): SupplierIncentiveInput =>
  supplierIncentiveInputSchema.parse({
    supplierId: null,
    supplierName: "Original source provider",
    sourceType: "external_provider",
    offerType: "incentive",
    title: "Distinct programme — Original source provider",
    details: "Actual rewards\nwith full conditions",
    eligibility: "Accreditation not yet confirmed",
    accessInstructions: "Register with the provider",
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
    status: "draft",
    lastChecked: "2026-12-23",
  });

// Independent exact fixture copied from the released legacy writer, deliberately
// not built from the parser's own labels/constants.
function legacy(): SupplierIncentiveInput {
  const core = input();
  const d = directory();
  return {
    ...core,
    details: [
      "SUPPLIED directory evidence only — not independently verified. Benefits, campaign examples and quoted values are not guaranteed current offers; confirm current terms before use.",
      `Supplied provider: ${d.provider}`,
      `Supplied programme: ${d.programme}`,
      `Supplied category: ${d.category}`,
      `Supplied programme status: ${d.programmeStatus}`,
      `Supplied benefit type: ${d.benefitType}`,
      `Supplied benefits / rates: ${core.details}`,
      `Supplied expiry / review point (not booking or travel validity): ${d.reviewPoint}`,
      `Source reference URL (evidence only, not a confirmed booking route): ${d.sourceUrl}`,
      `Supplied source quality (not independently assessed): ${d.sourceQuality}`,
      `SUPPLIED checked date (not independently verified): ${core.lastChecked}`,
      `Supplied notes: ${d.notes}`,
    ].join("\n\n"),
    eligibility: [
      `Supplied qualification requirements: ${d.qualification}`,
      `Supplied accreditation / eligibility: ${core.eligibility}`,
      `Supplied UK agency relevance: ${d.ukRelevance}`,
      "JLT, host-agency and individual eligibility are not verified. Confirm registration, accreditation and current programme conditions before relying on any benefit.",
    ].join("\n\n"),
    accessInstructions: [
      `Supplied how to claim / use: ${core.accessInstructions}`,
      "Confirm the actual booking/access route with the provider before use. Source reference URLs are evidence only, not confirmed booking links; no replacement link has been inferred.",
    ].join("\n\n"),
  };
}

const limits = {
  provider: 160,
  programme: 160,
  category: 80,
  programmeStatus: 200,
  benefitType: 200,
  qualification: 2000,
  ukRelevance: 1000,
  reviewPoint: 1000,
  sourceUrl: 2000,
  sourceQuality: 500,
  notes: 2000,
} as const;

describe("strict optional structured supplier-benefits metadata", () => {
  it("leaves ordinary old offers unchanged, accepts all empty strings, and retains metadata in saved schema", () => {
    expect(input()).not.toHaveProperty("directory");
    const empty = Object.fromEntries(Object.keys(limits).map(key => [key, ""]));
    expect(benefitDirectorySchema.parse(empty)).toEqual(empty);
    const offer = supplierIncentiveInputSchema.parse({
      ...input(),
      directory: directory(),
    });
    expect(offer.directory).toEqual(directory());
    const saved = supplierIncentiveSchema.parse({
      ...offer,
      id: "00000000-0000-4000-8000-000000000001",
      createdAt: "2026-12-23T12:00:00.000Z",
      updatedAt: "2026-12-23T12:00:00.000Z",
    });
    expect(saved.directory).toEqual(directory());
  });
  it.each(Object.entries(limits))(
    "enforces the exact %s bound and existing plain-text rules",
    (key, max) => {
      expect(
        benefitDirectorySchema.safeParse({
          ...directory(),
          [key]: "a".repeat(max),
        }).success
      ).toBe(true);
      expect(
        benefitDirectorySchema.safeParse({
          ...directory(),
          [key]: "a".repeat(max + 1),
        }).success
      ).toBe(false);
      for (const value of [
        null,
        1,
        "<script>",
        "a\u0000b",
        "a\u202eb",
        "a\tb",
      ]) {
        expect(
          benefitDirectorySchema.safeParse({ ...directory(), [key]: value })
            .success
        ).toBe(false);
      }
      const missing: Record<string, unknown> = { ...directory() };
      delete missing[key];
      expect(benefitDirectorySchema.safeParse(missing).success).toBe(false);
    }
  );
  it("rejects unknown metadata keys and null while keeping source URLs inert plain text", () => {
    expect(
      benefitDirectorySchema.safeParse({
        ...directory(),
        accessUrl: "https://example.test/",
      }).success
    ).toBe(false);
    expect(
      supplierIncentiveInputSchema.safeParse({ ...input(), directory: null })
        .success
    ).toBe(false);
    // Presentation, not the text schema, is responsible for making only safe evidence links.
    expect(
      benefitDirectorySchema.parse({
        ...directory(),
        sourceUrl: "Not supplied",
      }).sourceUrl
    ).toBe("Not supplied");
  });
  it("keeps metadata searchable after canonical supplier linking and redacts booking codes", () => {
    const offer = supplierIncentiveSchema.parse({
      ...input(),
      supplierId: 7,
      sourceType: "supplier",
      supplierName: "Canonical linked supplier",
      status: "published",
      directory: directory(),
      bookingCode: "PRIVATE-CODE-ONLY",
      id: "00000000-0000-4000-8000-000000000001",
      createdAt: "2026-12-23T12:00:00.000Z",
      updatedAt: "2026-12-23T12:00:00.000Z",
    });
    for (const value of Object.values(directory())) {
      const result = buildSupplierIncentiveList(
        [offer],
        { search: value },
        new Date("2026-12-23T12:00:00Z")
      );
      expect(result.total).toBe(1);
      expect(result.items[0].directory).toEqual(directory());
      expect(result.items[0].bookingCode).toBeNull();
    }
    expect(
      buildSupplierIncentiveList([offer], { search: "PRIVATE-CODE-ONLY" }).total
    ).toBe(0);
    expect(offer.bookingCode).toBe("PRIVATE-CODE-ONLY");
  });
});

describe("lossless read-only benefits-directory presentation", () => {
  it("prefers explicit metadata and returns independent metadata without rewriting core text", () => {
    const offer = { ...legacy(), directory: directory() };
    const before = structuredClone(offer);
    const result = benefitDirectoryPresentation(offer)!;
    expect(result).toEqual({
      directory: directory(),
      details: offer.details,
      eligibility: offer.eligibility,
      accessInstructions: offer.accessInstructions,
      lastChecked: offer.lastChecked,
    });
    result.directory.provider = "Local edit only";
    expect(offer).toEqual(before);
  });
  it("recognizes only the complete exact released format and preserves every projected value without mutation", () => {
    const offer = legacy(),
      before = structuredClone(offer),
      core = input();
    expect(benefitDirectoryPresentation(offer)).toEqual({
      directory: directory(),
      details: core.details,
      eligibility: core.eligibility,
      accessInstructions: core.accessInstructions,
      lastChecked: core.lastChecked,
    });
    expect(offer).toEqual(before);
    expect(offer).not.toHaveProperty("directory");
  });
  it("retains literal Not supplied values instead of guessing empty source cells", () => {
    const offer = legacy();
    offer.details = offer.details
      .replace(
        `Supplied notes: ${directory().notes}`,
        "Supplied notes: Not supplied"
      )
      .replace(
        "SUPPLIED checked date (not independently verified): 2026-12-23",
        "SUPPLIED checked date (not independently verified): Not supplied"
      );
    delete offer.lastChecked;
    const result = benefitDirectoryPresentation(offer)!;
    expect(result.directory.notes).toBe("Not supplied");
    expect(result).not.toHaveProperty("lastChecked");
  });
  it.each([
    "ordinary",
    "edited-label",
    "edited-caveat",
    "edited-eligibility-caveat",
    "edited-access-caveat",
    "missing-label",
    "reordered-labels",
    "extra-paragraph",
    "duplicate-label",
    "embedded-label",
    "metadata-over-bound",
    "date-mismatch",
    "date-missing",
    "invalid-date",
    "trailing-text",
    "blank-value",
    "value-padding",
  ])("returns null and preserves all raw data for %s text", kind => {
    const offer = legacy();
    if (kind === "ordinary") offer.details = "Ordinary legacy offer";
    if (kind === "edited-label")
      offer.details = offer.details.replace(
        "Supplied category:",
        "Edited category:"
      );
    if (kind === "edited-caveat")
      offer.details = offer.details.replace(
        "not independently verified",
        "independently verified"
      );
    if (kind === "edited-eligibility-caveat") offer.eligibility += " Edited";
    if (kind === "edited-access-caveat")
      offer.accessInstructions = offer.accessInstructions.replace(
        "evidence only",
        "booking links"
      );
    if (kind === "missing-label")
      offer.details = offer.details
        .split("\n\n")
        .filter(p => !p.startsWith("Supplied category:"))
        .join("\n\n");
    if (kind === "reordered-labels") {
      const parts = offer.details.split("\n\n");
      [parts[1], parts[2]] = [parts[2], parts[1]];
      offer.details = parts.join("\n\n");
    }
    if (kind === "extra-paragraph") offer.details += "\n\nAn admin-added note";
    if (kind === "duplicate-label")
      offer.details += "\n\nSupplied notes: Another note";
    if (kind === "embedded-label")
      offer.details += "\nSupplied category: Edited";
    if (kind === "metadata-over-bound")
      offer.details = offer.details.replace(
        "Supplied category: Cruise",
        `Supplied category: ${"x".repeat(81)}`
      );
    if (kind === "date-mismatch") offer.lastChecked = "2026-12-22";
    if (kind === "date-missing") delete offer.lastChecked;
    if (kind === "invalid-date")
      offer.details = offer.details.replace("2026-12-23", "2026-02-30");
    if (kind === "trailing-text")
      offer.accessInstructions += "\nAdditional instruction";
    if (kind === "blank-value")
      offer.details = offer.details.replace(
        "Supplied category: Cruise",
        "Supplied category: "
      );
    if (kind === "value-padding")
      offer.details = offer.details.replace(
        "Supplied category: Cruise",
        "Supplied category:  Cruise"
      );
    const before = structuredClone(offer);
    expect(benefitDirectoryPresentation(offer)).toBeNull();
    expect(offer).toEqual(before);
  });
});
