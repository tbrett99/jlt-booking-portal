import type { SupplierIncentive } from "@shared/supplier-incentives";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { dateWindow, offerTypeLabels, safeAccessUrl } from "./model";
import { useOwnedQuery } from "./useOwnedQuery";
import { OfferAttachments } from "./OfferAttachments";
import { OfferTiming } from "./OfferTiming";

export function OfferBadges({
  offer,
  admin = false,
}: {
  offer: SupplierIncentive;
  admin?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      <Badge variant="secondary" className="bg-teal-50 text-teal-900">
        {offerTypeLabels[offer.offerType]}
      </Badge>
      {admin && <Badge variant="outline">{offer.status}</Badge>}
      {offer.sourceType === "hotel_group" && (
        <Badge
          variant="outline"
          className="whitespace-normal border-amber-200 bg-amber-50 text-amber-900"
        >
          Not directly contracted with JLT
        </Badge>
      )}
    </div>
  );
}
export function OfferCard({
  offer,
  asOf,
  onSelect,
}: {
  offer: SupplierIncentive;
  asOf?: string;
  onSelect: () => void;
}) {
  return (
    <article className="flex min-w-0 flex-col gap-3 rounded-xl border border-teal-200 bg-card p-4">
      <OfferBadges offer={offer} />
      <OfferTiming offer={offer} asOf={asOf} />
      <div className="min-w-0">
        <p className="break-words text-sm text-muted-foreground">
          {offer.supplierName}
        </p>
        <h2 className="mt-1 break-words text-lg font-semibold">
          {offer.title}
        </h2>
      </div>
      <p className="line-clamp-3 break-words text-sm leading-relaxed text-muted-foreground">
        {offer.details}
      </p>
      <dl className="space-y-2 text-xs">
        <div>
          <dt className="font-semibold">Book / register</dt>
          <dd className="mt-1">
            {dateWindow(offer.bookingFrom, offer.bookingUntil)}
          </dd>
        </div>
        <div>
          <dt className="font-semibold">Travel / stay</dt>
          <dd className="mt-1">
            {dateWindow(offer.travelFrom, offer.travelUntil)}
          </dd>
        </div>
      </dl>
      <p className="break-words text-xs text-muted-foreground">
        {offer.destinations.join(" · ") || "Destinations not specified"}
      </p>
      <Button
        type="button"
        variant="outline"
        className="mt-auto h-auto min-h-10 whitespace-normal"
        onClick={onSelect}
      >
        View details &amp; access
        <span className="sr-only">: {offer.title}</span>
      </Button>
    </article>
  );
}
export function SafeOfferLink({ url }: { url: string | null }) {
  const safe = safeAccessUrl(url);
  if (!url) return null;
  return safe ? (
    <a
      className="break-words text-sm font-medium text-teal-800 underline [overflow-wrap:anywhere]"
      href={safe}
      target="_blank"
      rel="noopener noreferrer"
    >
      Open offer website (new tab)
    </a>
  ) : (
    <p className="break-words text-sm">
      Website unavailable: only safe http(s) links are supported.
    </p>
  );
}
export function OfferAccess({ offer }: { offer: SupplierIncentive }) {
  return (
    <div className="min-w-0 space-y-5 text-sm">
      <OfferBadges offer={offer} />
      <OfferTiming offer={offer} />
      <p className="break-words font-medium">{offer.supplierName}</p>
      <section className="space-y-2">
        <h3 className="font-semibold">Offer details</h3>
        <p className="whitespace-pre-wrap break-words leading-relaxed">
          {offer.details}
        </p>
      </section>
      <dl className="grid gap-3 rounded-lg border bg-teal-50/40 p-3 sm:grid-cols-2">
        <div>
          <dt className="font-semibold">Book / register</dt>
          <dd>{dateWindow(offer.bookingFrom, offer.bookingUntil)}</dd>
        </div>
        <div>
          <dt className="font-semibold">Travel / stay</dt>
          <dd>{dateWindow(offer.travelFrom, offer.travelUntil)}</dd>
        </div>
        <div>
          <dt className="font-semibold">Destinations</dt>
          <dd className="break-words">
            {offer.destinations.join(" · ") || "Not specified"}
          </dd>
        </div>
        {offer.sourceType === "hotel_group" && (
          <div>
            <dt className="font-semibold">Sustainability rating</dt>
            <dd className="break-words">
              {offer.sustainabilityRating || "Not provided"}
            </dd>
          </div>
        )}
      </dl>
      <section className="space-y-2">
        <h3 className="font-semibold">Eligibility &amp; exclusions</h3>
        <p className="whitespace-pre-wrap break-words leading-relaxed">
          {offer.eligibility}
        </p>
      </section>
      <section className="space-y-3 rounded-lg border border-teal-200 bg-teal-50/40 p-4">
        <h3 className="font-semibold">How to access / register / book</h3>
        <p className="whitespace-pre-wrap break-words leading-relaxed">
          {offer.accessInstructions}
        </p>
        <div>
          <h4 className="font-medium">Booking code</h4>
          {offer.bookingCode ? (
            <p className="mt-1 break-all font-mono">{offer.bookingCode}</p>
          ) : (
            <p className="mt-1 text-muted-foreground">
              No booking code is available to this account. For linked
              suppliers, codes follow existing credential-stage and
              resource-access controls; this offer does not grant new access.
            </p>
          )}
        </div>
        <SafeOfferLink url={offer.accessUrl} />
        {offer.supplierId !== null && (
          <a className="block text-teal-800 underline" href="/suppliers">
            Use existing Supplier Directory access controls
          </a>
        )}
        <p className="text-xs text-muted-foreground">
          Follow the stated eligibility and supplier instructions. An offer is
          not a booking, an availability guarantee or a new supplier login
          grant.
          {offer.sourceType === "hotel_group"
            ? " This hotel/group is not directly contracted with JLT and is not added to ordinary booking suppliers."
            : ""}
        </p>
      </section>
      {(offer.contactName || offer.contactEmail) && (
        <section className="space-y-1">
          <h3 className="font-semibold">Offer contact</h3>
          {offer.contactName && (
            <p className="break-words">{offer.contactName}</p>
          )}
          {offer.contactEmail && (
            <p className="break-all">{offer.contactEmail}</p>
          )}
        </section>
      )}
    </div>
  );
}
export function OfferDetail({
  id,
  actorKey,
  enabled,
  onClose,
}: {
  id: string;
  actorKey: string;
  enabled: boolean;
  onClose: () => void;
}) {
  const utils = trpc.useUtils();
  const result = useOwnedQuery(
    `${actorKey}:detail:${id}`,
    enabled,
    () => utils.client.supplierIncentives.get.query({ id }),
    "This offer could not be loaded. It may be unavailable, expired or no longer published; no access details are shown."
  );
  return (
    <Dialog
      open={enabled}
      onOpenChange={open => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="min-w-0 max-h-[calc(100dvh-2rem)] overflow-y-auto"
        style={{
          width: "min(900px, calc(100vw - 2rem))",
          maxWidth: "min(900px, calc(100vw - 2rem))",
        }}
      >
        <DialogHeader>
          <DialogTitle className="break-words pr-6">
            {!result.error && !result.loading
              ? result.data?.title || "Offer details"
              : "Offer details"}
          </DialogTitle>
          <DialogDescription>
            Published offer and access instructions. Check whether its booking
            window is live or upcoming.
          </DialogDescription>
        </DialogHeader>
        {result.loading ? (
          <p role="status">Loading offer details…</p>
        ) : result.error ? (
          <div className="space-y-3">
            <p role="alert">{result.error}</p>
            <Button
              type="button"
              variant="outline"
              onClick={() => void result.refresh()}
            >
              Retry offer details
            </Button>
          </div>
        ) : result.data ? (
          <>
            <OfferAccess offer={result.data} />
            <OfferAttachments
              key={`${actorKey}:${id}`}
              offer={result.data}
              enabled={enabled}
            />
          </>
        ) : (
          <p role="alert">Offer details are unavailable.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
