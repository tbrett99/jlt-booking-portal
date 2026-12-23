import {
  supplierIncentiveLondonDate,
  type SupplierIncentiveInput,
} from "@shared/supplier-incentives";
import { shortDate } from "./model";

export const adminOfferStateLabels = {
  live: "Live booking window",
  scheduled: "Scheduled",
  draft: "Draft",
  expired: "Expired",
  archived: "Archived",
} as const;
export type AdminOfferState = keyof typeof adminOfferStateLabels;

// Presentation only: these date labels do not establish supplier or account access.
export function adminOfferState(
  offer: Pick<
    SupplierIncentiveInput,
    "status" | "bookingFrom" | "bookingUntil"
  >,
  today = supplierIncentiveLondonDate()
): { key: AdminOfferState; label: string } {
  if (offer.status === "draft") return { key: "draft", label: "Draft" };
  if (offer.status === "archived")
    return { key: "archived", label: "Archived" };
  if (offer.bookingFrom && offer.bookingFrom > today)
    return {
      key: "scheduled",
      label: `Scheduled · starts ${shortDate(offer.bookingFrom)}`,
    };
  if (offer.bookingUntil && offer.bookingUntil < today)
    return {
      key: "expired",
      label: `Expired · ended ${shortDate(offer.bookingUntil)}`,
    };
  return { key: "live", label: "Live booking window" };
}

export function adminOfferSaveNotice(offer: SupplierIncentiveInput): string {
  const state = adminOfferState(offer);
  const message =
    state.key === "scheduled"
      ? `Offer published. ${state.label}; visible to eligible agents as Upcoming, but booking / registration has not yet started.`
      : state.key === "expired"
        ? `Offer published. ${state.label}; outside the current booking window and not shown to agents.`
        : state.key === "live"
          ? "Offer published. Live booking window; agent visibility still depends on current supplier availability and account access."
          : state.key === "draft"
            ? "Offer saved as Draft; private to administrators, not published to agents."
            : "Offer saved as Archived; not shown to agents.";
  return `${message} No email or supplier account change was made.`;
}
