import type { SupplierIncentiveInput } from "@shared/supplier-incentives";
import { benefitDirectoryPresentation } from "@shared/benefits-directory";

export const offerTypeLabels = {
  incentive: "Incentive",
  agent_rate: "Agent rate",
  customer_promotion: "Customer promotion",
} as const;
export const panelClass =
  "min-w-0 rounded-xl border border-teal-200 bg-card p-4 space-y-4";
export const selectClass =
  "h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";

export function supplierPreset(search: string): {
  id: number | null;
  invalid: boolean;
} {
  const values = new URLSearchParams(search).getAll("supplierId");
  if (!values.length) return { id: null, invalid: false };
  const raw = values[0];
  const id = Number(raw);
  return values.length === 1 &&
    /^[1-9]\d*$/.test(raw) &&
    Number.isSafeInteger(id)
    ? { id, invalid: false }
    : { id: null, invalid: true };
}
export function safeAccessUrl(value: string | null): string | null {
  if (
    !value ||
    value !== value.trim() ||
    !/^https?:\/\//i.test(value) ||
    /\s|\\|[\u0000-\u0020\u007f-\u009f]|%(?:0[0-9a-f]|1[0-9a-f]|7f|9[0-9a-f])/i.test(
      value
    )
  )
    return null;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
export function shortDate(value: string | null, fallback = "Ongoing"): string {
  if (!value) return fallback;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/London",
        day: "numeric",
        month: "short",
        year: "numeric",
      }).format(date)
    : "Date unavailable";
}
export function dateWindow(from: string | null, until: string | null): string {
  return `${shortDate(from, "No start restriction")} – ${shortDate(until)}`;
}
export function emptyOffer(
  supplierId: number | null = null,
  supplierName = ""
): SupplierIncentiveInput {
  return {
    supplierId,
    supplierName,
    sourceType: "supplier",
    offerType: "incentive",
    title: "",
    details: "",
    destinations: [],
    bookingFrom: null,
    bookingUntil: null,
    travelFrom: null,
    travelUntil: null,
    eligibility: "",
    accessInstructions: "",
    bookingCode: null,
    accessUrl: null,
    contactName: null,
    contactEmail: null,
    sustainabilityRating: null,
    status: "draft",
  };
}
export function inputFrom(
  offer: SupplierIncentiveInput
): SupplierIncentiveInput {
  // A detached edit projection only: reads never rewrite saved catalogue records.
  // An explicit ordinary save can upgrade this one strictly recognized old offer.
  const presentation = benefitDirectoryPresentation(offer);
  const {
    supplierId,
    supplierName,
    sourceType,
    offerType,
    title,
    details: rawDetails,
    destinations,
    bookingFrom,
    bookingUntil,
    travelFrom,
    travelUntil,
    eligibility: rawEligibility,
    accessInstructions: rawAccessInstructions,
    bookingCode,
    accessUrl,
    contactName,
    contactEmail,
    sustainabilityRating,
    status,
    rateCategory,
    lastChecked: rawLastChecked,
  } = offer;
  const details = presentation?.details ?? rawDetails;
  const eligibility = presentation?.eligibility ?? rawEligibility;
  const accessInstructions =
    presentation?.accessInstructions ?? rawAccessInstructions;
  const lastChecked = presentation?.lastChecked ?? rawLastChecked;
  return {
    supplierId,
    supplierName,
    sourceType,
    offerType,
    title,
    details,
    destinations: [...destinations],
    bookingFrom,
    bookingUntil,
    travelFrom,
    travelUntil,
    eligibility,
    accessInstructions,
    bookingCode,
    accessUrl,
    contactName,
    contactEmail,
    sustainabilityRating,
    status,
    ...(rateCategory !== undefined ? { rateCategory } : {}),
    ...(lastChecked !== undefined ? { lastChecked } : {}),
    ...(presentation ? { directory: { ...presentation.directory } } : {}),
  };
}
export function normalizeOffer(
  offer: SupplierIncentiveInput
): SupplierIncentiveInput {
  const next = inputFrom(offer);
  for (const key of [
    "bookingCode",
    "accessUrl",
    "contactName",
    "contactEmail",
    "sustainabilityRating",
  ] as const)
    next[key] = next[key]?.trim() || null;
  next.title = next.title.trim();
  next.supplierName = next.supplierName.trim();
  next.destinations = next.destinations
    .map(value => value.trim())
    .filter(Boolean);
  if (next.sourceType !== "supplier") next.supplierId = null;
  if (
    next.sourceType !== "hotel_group" &&
    !(next.sourceType === "external_provider" && next.rateCategory === "hotels")
  )
    next.sustainabilityRating = null;
  return next;
}
export function draftError(offer: SupplierIncentiveInput): string | null {
  if (!offer.title.trim()) return "Enter an offer title.";
  if (
    offer.sourceType === "supplier" &&
    (!offer.supplierId || !offer.supplierName.trim())
  )
    return "Choose a current existing supplier.";
  if (
    offer.sourceType === "hotel_group" &&
    (!offer.supplierName.trim() || offer.supplierId !== null)
  )
    return "Enter the hotel or group name without a supplier link.";
  if (offer.sourceType === "hotel_group" && offer.offerType !== "agent_rate")
    return "Standalone hotel/group offers are agent rates, not supplier incentives.";
  if (
    offer.sourceType === "external_provider" &&
    (!offer.supplierName.trim() || offer.supplierId !== null)
  )
    return "Enter the external provider name without a supplier link.";
  if (
    offer.sourceType === "external_provider" &&
    offer.offerType !== "agent_rate" &&
    offer.offerType !== "incentive"
  )
    return "External provider offers are incentives or agent rates only; customer promotions require an existing supplier.";
  if (offer.accessUrl && !safeAccessUrl(offer.accessUrl))
    return "Use an absolute http(s) website without embedded credentials.";
  if (
    offer.contactEmail &&
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(offer.contactEmail)
  )
    return "Enter a valid contact email or leave it blank.";
  for (const [from, until] of [
    [offer.bookingFrom, offer.bookingUntil],
    [offer.travelFrom, offer.travelUntil],
    [offer.lastChecked, null],
  ]) {
    for (const value of [from, until])
      if (
        value &&
        (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
          !Number.isFinite(Date.parse(`${value}T12:00:00Z`)) ||
          new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) !== value)
      )
        return "Enter valid calendar dates.";
    if (from && until && from > until)
      return "Each end date must be on or after its start date.";
  }
  if (
    offer.destinations.length > 20 ||
    offer.destinations.some(value => value.length > 80)
  )
    return "Use up to 20 destinations, each no longer than 80 characters.";
  if (
    offer.status === "published" &&
    (!offer.details.trim() ||
      !offer.eligibility.trim() ||
      !offer.accessInstructions.trim())
  )
    return "Publishing requires details, eligibility/exclusions and access instructions.";
  return null;
}
