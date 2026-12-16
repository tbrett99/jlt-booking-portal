import { describe, expect, it } from "vitest";
import {
  normalizeSupplierTravelTypes, parseSupplierTags,
  SUPPLIER_CATEGORIES, TRAVEL_TYPES,
} from "./supplier-taxonomy";

describe("supplier taxonomy suggestions and tag parsing", () => {
  it("suggests business categories separately from optional travel labels without converting old tags", () => {
    expect(SUPPLIER_CATEGORIES).toEqual([
      "Tour operators", "Cruise lines", "Accommodation", "Airlines",
      "Ground services", "Car hire", "Rail providers", "Extras",
    ]);
    expect(TRAVEL_TYPES).toContain("City breaks");
    expect(TRAVEL_TYPES).toContain("Villas");
    expect(TRAVEL_TYPES).toContain("Safari");
    expect(new Set(TRAVEL_TYPES).size).toBe(TRAVEL_TYPES.length);
  });
  it.each([null, undefined, "", " ; ; "])("parses empty %j as no tags", value => {
    expect(parseSupplierTags(value)).toEqual([]);
  });
  it("trims, drops empty tokens and deduplicates without changing case, punctuation or unknown facts", () => {
    expect(parseSupplierTags(" Tours ;  Custom  label ;Tours;;tours;100%;under_score;A,B "))
      .toEqual(["Tours", "Custom  label", "tours", "100%", "under_score", "A,B"]);
  });
  it("leaves commas within a label; only semicolons delimit tokens", () => {
    expect(parseSupplierTags("France, UK;New Zealand")).toEqual(["France, UK", "New Zealand"]);
  });
  it("preserves omission, supports explicit clearing and canonicalizes only opt-in travel types", () => {
    expect(normalizeSupplierTravelTypes(undefined)).toBeUndefined();
    for (const value of [null, "", " ; ; "]) expect(normalizeSupplierTravelTypes(value)).toBeNull();
    expect(normalizeSupplierTravelTypes(" Beach ; Family ; Beach;; Custom label ")).toBe("Beach;Family;Custom label");
    expect(normalizeSupplierTravelTypes("100%;under_score")).toBe("100%;under_score");
  });
});
