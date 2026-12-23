import {
  isSupplierIncentiveActive,
  isSupplierIncentiveVisible,
  supplierIncentiveLondonDate,
  type SupplierIncentive,
} from "@shared/supplier-incentives";
import { Badge } from "@/components/ui/badge";
import { shortDate } from "./model";

/** Presentation only; visibility never grants booking or supplier access. */
export function OfferTiming({
  offer,
  asOf = supplierIncentiveLondonDate(),
}: {
  offer: SupplierIncentive;
  asOf?: string;
}) {
  if (!isSupplierIncentiveVisible(offer, asOf)) return null;
  const live = isSupplierIncentiveActive(offer, asOf);
  return (
    <div className="min-w-0 space-y-1">
      <Badge
        variant="outline"
        className={`whitespace-normal ${live ? "border-teal-200 bg-teal-50 text-teal-900" : "border-amber-200 bg-amber-50 text-amber-900"}`}
      >
        {live
          ? "Live booking window"
          : `Upcoming — starts ${shortDate(offer.bookingFrom)}`}
      </Badge>
      {!live && (
        <p className="text-xs text-muted-foreground">
          Booking / registration has not yet started.
        </p>
      )}
    </div>
  );
}
