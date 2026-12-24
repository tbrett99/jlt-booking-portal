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
  (
    [
      ["G Adventures (Sherpa)", ["G Adventures"]],
      ["Virgin Voyages (Aviate)", ["Virgin Voyages"]],
      ["Grecotel", ["Grecotel Hotels & Resorts"]],
      ["Domes", ["Domes Hotels", "Domes Resorts"]],
      ["Iberostar Pro", ["Iberostar Hotels & Resorts"]],
      ["H10 Pro", ["H10 Hotels", "H10 Hotels / Ocean Signature Resorts"]],
      ["Intrepid", ["Intrepid Travel"]],
      ["Explore", ["Explore Worldwide"]],
      ["Exodus", ["Exodus Adventure Travels"]],
      ["Scenic Cruises", ["Scenic Luxury Cruises & Tours"]],
      ["Ambassador Cruises", ["Ambassador Cruise Line"]],
      ["Fred Olsen Cruise Line", ["Fred. Olsen Cruise Lines"]],
      ["Travelsphere / Just You", ["Travelsphere", "Just You"]],
      ["P&O , Cunard & Princess Cruises", ["P&O Cruises", "Cunard"]],
      ["TTC Tour Brand", ["TTC Tour Brands / Trafalgar"]],
      [
        "Gold Medal",
        ["Gold Medal / Pure Luxury / Cruise Plus / Incredible Journeys"],
      ],
      ["If Only.. Luxury Travel", ["If Only"]],
      [
        "ITC (International Travel Connections Limited)",
        ["Inspiring Travel (ITC Travel Group)"],
      ],
      [
        "Ikos & Sani Resorts Preferred Partnership",
        ["Sani Resort / Ikos Resorts"],
      ],
      ["Sandals", ["Sandals & Beaches Resorts"]],
      [
        "PortAventura World (Info Only)",
        ["PortAventura World Parks & Resorts", "PortAventura World Park"],
      ],
      ["BedsOnline/Hotel Beds", ["Bedsonline"]],
    ] satisfies [string, string[]][]
  ).map(([canonical, providers]) => [
    fullName(canonical),
    providers.map(fullName),
  ])
);

/** Input must be the complete fresh active safe projection, never a suggestion shortlist. */
export function createSupplierOfferMatcher(
  suppliers: AgentRateMatchingSupplier[]
) {
  const names = new Map<string, AgentRateMatchingSupplier | null>();
  for (const supplier of suppliers) {
    const canonical = fullName(supplier.name);
    const keys = new Set([
      canonical,
      ...(verifiedProviderNames.get(canonical) ?? []),
    ]);
    // Exact and verified keys share collision handling; neither wins by order.
    for (const key of Array.from(keys)) {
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
