import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { prepareAgentRateRows } from "./agent-rates-import";
import { SUPPLIED_BENEFIT_ROWS } from "./agent-benefits-supplied";
import { benefitDirectoryPresentation } from "../shared/benefits-directory";

describe("structured directory source invariants", () => {
  it("keeps all 63 keys byte-identical to the pre-change legacy importer", () => {
    const rows = prepareAgentRateRows(SUPPLIED_BENEFIT_ROWS, [], []).rows;
    // Computed from HEAD's unchanged original importer before this change.
    expect(
      createHash("sha256")
        .update(rows.map(row => row.sourceKey).join("\n"))
        .digest("hex")
    ).toBe("8485089d590de9fbf6273b322d270e4f2b7adcc64ddaf632b945fcc6b99c0c32");
    expect(rows).toHaveLength(63);
    expect(
      rows.every(
        row => row.offer.directory && benefitDirectoryPresentation(row.offer)
      )
    ).toBe(true);
  });
  it("uses the same whole-token scrub and source cleaning in every new metadata and public core field", () => {
    const row = structuredClone(
      SUPPLIED_BENEFIT_ROWS.find(row => row.company === "Hyatt")!
    );
    const source =
      "TRAVEL TRAVELLED TRAVEL-EXT PRE_TRAVEL InteleTravel Back Office";
    row.company = source;
    row.website = "https://example.test/TRAVEL/reference";
    row.rates = source;
    row.action = "Book the TRAVEL special offer. " + source;
    for (const key of Object.keys(row.directory!) as Array<
      keyof NonNullable<typeof row.directory>
    >) {
      if (key !== "lastChecked") row.directory![key] = source;
    }
    const before = structuredClone(row);
    const prepared = prepareAgentRateRows([row], [], []).rows[0];
    expect(prepared.offer.bookingCode).toBe("TRAVEL");
    const fields = [
      prepared.company,
      prepared.offer.supplierName,
      prepared.offer.title,
      prepared.offer.details,
      prepared.offer.eligibility,
      prepared.offer.accessInstructions,
      ...Object.values(prepared.offer.directory!),
    ];
    for (const value of fields) {
      expect(value).not.toMatch(/(?<![A-Za-z0-9_-])TRAVEL(?![A-Za-z0-9_-])/);
      expect(value).not.toMatch(/inteletravel|back\s*office/i);
      expect(value).toContain("the saved booking code");
      if (!value.startsWith("https://")) {
        expect(value).toContain("TRAVELLED");
        expect(value).toContain("TRAVEL-EXT");
        expect(value).toContain("PRE_TRAVEL");
      }
    }
    expect(row).toEqual(before);
    expect(prepared.offer.lastChecked).toBe("2026-12-23");
    expect(prepared.offer.accessUrl).toBeNull();
  });
  it("removes unsafe agency-specific source URL paths rather than fabricating a replacement reference", () => {
    const row = structuredClone(SUPPLIED_BENEFIT_ROWS[0]);
    row.website = "https://example.test/inteletravel/private";
    row.directory!.notes = "First line\r\nSecond line Back Office";
    const prepared = prepareAgentRateRows([row], [], []).rows[0];
    expect(prepared.offer.directory!.sourceUrl).toBe("");
    expect(prepared.offer.directory!.notes).toBe("First line\nSecond line");
    expect(prepared.offer.accessUrl).toBeNull();
  });
});
