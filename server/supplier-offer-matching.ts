import type { AgentRateMatchingSupplier } from "../shared/agent-rates-import";
import { benefitDirectoryPresentation } from "../shared/benefits-directory";
import type {
  SupplierIncentive,
  SupplierIncentiveInput,
} from "../shared/supplier-incentives";

// Runtime is Node 22; constructors retain Unicode properties without requiring
// a project-wide TypeScript output-target change.
const combiningMarks = new RegExp("\\p{M}", "gu");
const punctuationAndWhitespace = new RegExp("[\\p{P}\\p{Z}\\s]", "gu");

/** Full-name equality only: retain every letter/digit, including legal suffixes. */
function fullName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(combiningMarks, "")
    .toLowerCase()
    .replace(punctuationAndWhitespace, "");
}

// Full directory labels -> programme providers verified in Portal on 24 December 2026.
// No generic qualifier, brand, legal-suffix or website inference is authorized.
const verifiedProviderNames = new Map(
  [
    ["G Adventures (Sherpa)", "G Adventures"],
    ["Virgin Voyages (Aviate)", "Virgin Voyages"],
  ].map(([canonical, provider]) => [fullName(canonical), fullName(provider)])
);

/** Input must be the complete fresh active safe projection, never a suggestion shortlist. */
export function createSupplierOfferMatcher(
  suppliers: AgentRateMatchingSupplier[]
) {
  const names = new Map<string, AgentRateMatchingSupplier | null>();
  for (const supplier of suppliers) {
    const canonical = fullName(supplier.name);
    const keys = Array.from(
      new Set([canonical, verifiedProviderNames.get(canonical)])
    );
    // Exact and verified keys share collision handling; neither wins by order.
    for (const key of keys) {
      if (key) names.set(key, names.has(key) ? null : supplier);
    }
  }
  return (provider: string): AgentRateMatchingSupplier | null =>
    names.get(fullName(provider)) ?? null;
}
export type SupplierOfferMatcher = ReturnType<
  typeof createSupplierOfferMatcher
>;

/** Change identity alone; never replace an explicit link or any content/metadata. */
export function projectSupplierOfferIdentity<T extends SupplierIncentiveInput>(
  offer: T,
  match: SupplierOfferMatcher,
  provider = benefitDirectoryPresentation(offer)?.directory.provider ??
    offer.supplierName
): T {
  if (
    offer.supplierId !== null ||
    !["external_provider", "hotel_group"].includes(offer.sourceType)
  )
    return offer;
  const supplier = match(provider);
  return supplier
    ? {
        ...offer,
        supplierId: supplier.id,
        supplierName: supplier.name,
        sourceType: "supplier",
      }
    : offer;
}

export function isImportedExternalOffer(offer: SupplierIncentive): boolean {
  return (
    !!offer.importSourceKey &&
    offer.supplierId === null &&
    ["external_provider", "hotel_group"].includes(offer.sourceType)
  );
}

/** Saved manual external entries and explicit supplier choices remain authoritative. */
export function projectImportedSupplierOffers(
  offers: SupplierIncentive[],
  match: SupplierOfferMatcher
): SupplierIncentive[] {
  return offers.map(offer =>
    isImportedExternalOffer(offer)
      ? projectSupplierOfferIdentity(offer, match)
      : offer
  );
}
