/** Suggestions only: existing supplier categories/locations are never rewritten. */
export const SUPPLIER_CATEGORIES = [
  "Tour operators", "Cruise lines", "Accommodation", "Airlines",
  "Ground services", "Car hire", "Rail providers", "Extras",
] as const;

/** Optional editorial labels, not inferred supplier facts or a closed enum. */
export const TRAVEL_TYPES = [
  "Adventure", "Beach", "City breaks", "Cruise", "Family", "Groups",
  "Honeymoon", "Luxury", "Rail", "Safari", "Ski", "Solo", "Touring",
  "Villas", "Weddings",
] as const;

export const SUPPLIER_TRAVEL_TYPES_MAX_LENGTH = 2000;
export const SUPPLIER_TAG_MAX_LENGTH = 80;

/** Read semicolon-delimited labels without changing their case or spelling. */
export function parseSupplierTags(value: string | null | undefined): string[] {
  return Array.from(new Set((value ?? "").split(";").map(tag => tag.trim()).filter(Boolean)));
}

/** Only the new travelTypes field uses this; undefined must remain omitted. */
export function normalizeSupplierTravelTypes(value: undefined): undefined;
export function normalizeSupplierTravelTypes(value: string | null): string | null;
export function normalizeSupplierTravelTypes(value: string | null | undefined): string | null | undefined;
export function normalizeSupplierTravelTypes(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  return parseSupplierTags(value).join(";") || null;
}
