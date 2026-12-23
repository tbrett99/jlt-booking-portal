import {
  RATE_CATEGORY_LABELS,
  type SupplierIncentive,
} from "@shared/supplier-incentives";
import { ArrowRight, CalendarDays, ExternalLink, MapPin } from "lucide-react";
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
import { offerTypeLabels, safeAccessUrl, shortDate } from "./model";
import { useOwnedQuery } from "./useOwnedQuery";
import { OfferAttachments } from "./OfferAttachments";
import { OfferImage } from "./OfferImage";
import { OfferTiming } from "./OfferTiming";
import { benefitDirectoryPresentation } from "@shared/benefits-directory";
import {
  DirectoryBadges,
  DirectoryCaution,
  DirectoryProgramme,
  DirectorySourceNotes,
} from "./BenefitDirectory";

export function OfferBadges({
  offer,
  admin = false,
}: {
  offer: SupplierIncentive;
  admin?: boolean;
}) {
  const directory = benefitDirectoryPresentation(offer)?.directory;
  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      <Badge variant="secondary" className="bg-teal-50 text-teal-900">
        {offerTypeLabels[offer.offerType]}
      </Badge>
      {admin && <Badge variant="outline">{offer.status}</Badge>}
      {offer.rateCategory && (
        <Badge variant="outline">
          {RATE_CATEGORY_LABELS[offer.rateCategory]}
        </Badge>
      )}
      {directory && <DirectoryBadges directory={directory} />}
      {offer.sourceType !== "supplier" && (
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

function savedDateWindow(from: string | null, until: string | null) {
  if (from && until) return `${shortDate(from)} – ${shortDate(until)}`;
  if (from) return `From ${shortDate(from)}`;
  if (until) return `Until ${shortDate(until)}`;
  return null;
}

/** Only saved facts: absent dates and destinations do not become filler chips. */
export function OfferKeyFacts({ offer }: { offer: SupplierIncentive }) {
  const booking = savedDateWindow(offer.bookingFrom, offer.bookingUntil);
  const travel = savedDateWindow(offer.travelFrom, offer.travelUntil);
  if (!booking && !travel && !offer.destinations.length) return null;
  return (
    <dl className="flex min-w-0 flex-wrap gap-2 text-xs leading-relaxed">
      {[
        { label: "Book / register", value: booking, Icon: CalendarDays },
        { label: "Travel / stay", value: travel, Icon: CalendarDays },
        {
          label: "Destinations",
          value: offer.destinations.join(" · "),
          Icon: MapPin,
        },
      ].map(({ label, value, Icon }) =>
        value ? (
          <div
            key={label}
            className="flex min-w-0 max-w-full items-start gap-2 rounded-lg bg-teal-50/80 px-3 py-2 text-teal-950"
          >
            <Icon
              aria-hidden="true"
              className="mt-0.5 size-3.5 shrink-0 text-teal-700"
            />
            <div className="min-w-0">
              <dt className="font-semibold">{label}</dt>
              <dd className="break-words [overflow-wrap:anywhere]">{value}</dd>
            </div>
          </div>
        ) : null
      )}
    </dl>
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
  const presentation = benefitDirectoryPresentation(offer);
  return (
    <article className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-teal-200 bg-card shadow-sm">
      <OfferImage offer={offer} />
      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4 sm:p-5">
        <OfferBadges offer={offer} />
        <div className="min-w-0 space-y-1">
          <p className="break-words text-xs font-semibold tracking-wide text-teal-800">
            {offer.supplierName}
          </p>
          <h2 className="break-words text-xl font-semibold leading-snug [overflow-wrap:anywhere]">
            {offer.title}
          </h2>
        </div>
        <OfferTiming offer={offer} asOf={asOf} />
        {presentation && (
          <DirectoryProgramme directory={presentation.directory} />
        )}
        <p className="line-clamp-2 break-words text-sm leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
          {presentation?.details ?? offer.details}
        </p>
        {presentation && (
          <DirectoryCaution directory={presentation.directory} compact />
        )}
        <OfferKeyFacts offer={offer} />
        <Button
          type="button"
          variant="outline"
          className="mt-auto h-auto min-h-11 justify-between gap-3 whitespace-normal border-teal-200 text-teal-900 hover:bg-teal-50"
          onClick={onSelect}
        >
          <span>
            View details &amp; access
            <span className="sr-only">: {offer.title}</span>
          </span>
          <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
        </Button>
      </div>
    </article>
  );
}
export function SafeOfferLink({ url }: { url: string | null }) {
  const safe = safeAccessUrl(url);
  if (!url) return null;
  return safe ? (
    <a
      className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg bg-teal-800 px-4 py-3 text-sm font-semibold text-white hover:bg-teal-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800"
      href={safe}
      target="_blank"
      rel="noopener noreferrer"
    >
      <span className="min-w-0 break-words">Open offer website (new tab)</span>
      <ExternalLink aria-hidden="true" className="size-4 shrink-0" />
    </a>
  ) : (
    <p className="break-words text-sm">
      Website unavailable: only safe http(s) links are supported.
    </p>
  );
}
export function OfferAccess({ offer }: { offer: SupplierIncentive }) {
  const presentation = benefitDirectoryPresentation(offer);
  const directory = presentation?.directory;
  return (
    <div className="min-w-0 space-y-5 text-sm [overflow-wrap:anywhere]">
      <div className="overflow-hidden rounded-xl border border-teal-100 bg-teal-50/40">
        <OfferImage offer={offer} variant="detail" />
        <div className="min-w-0 space-y-3 p-4 sm:p-5">
          <p className="break-words text-base font-semibold text-teal-900">
            {offer.supplierName}
          </p>
          <OfferBadges offer={offer} />
          {directory && <DirectoryProgramme directory={directory} />}
          <OfferTiming offer={offer} />
          {offer.offerType === "customer_promotion" && (
            <p className="text-xs text-muted-foreground">
              Customer-facing promotion, not an agent incentive.
            </p>
          )}
          <OfferKeyFacts offer={offer} />
          {(offer.sourceType === "hotel_group" ||
            (offer.sourceType === "external_provider" &&
              offer.rateCategory === "hotels")) &&
            offer.sustainabilityRating && (
              <dl>
                <dt className="text-xs font-semibold text-teal-900">
                  Sustainability rating
                </dt>
                <dd className="mt-1 break-words">
                  {offer.sustainabilityRating}
                </dd>
              </dl>
            )}
          {directory && <DirectoryCaution directory={directory} />}
          {!directory && offer.lastChecked && (
            <div className="space-y-1">
              <dl>
                <dt className="text-xs font-semibold text-teal-900">
                  Last checked
                </dt>
                <dd>
                  <time dateTime={offer.lastChecked}>
                    {shortDate(offer.lastChecked)}
                  </time>
                </dd>
              </dl>
              <p className="text-xs text-muted-foreground">
                Recorded check date, not a guarantee of current eligibility,
                rates or availability. Confirm the provider’s current
                conditions.
              </p>
            </div>
          )}
        </div>
      </div>
      <section className="min-w-0 space-y-2">
        <h3 className="text-base font-semibold">
          {directory ? "What you get" : "Offer details"}
        </h3>
        <p className="whitespace-pre-wrap break-words leading-7">
          {presentation?.details ?? offer.details}
        </p>
      </section>
      <section className="min-w-0 space-y-2 rounded-xl border bg-card p-4 sm:p-5">
        <h3 className="text-base font-semibold">
          {directory ? "Who qualifies" : "Eligibility & exclusions"}
        </h3>
        {directory?.qualification && (
          <div className="space-y-1">
            <h4 className="text-xs font-semibold text-teal-900">
              Qualification requirements
            </h4>
            <p className="whitespace-pre-wrap break-words leading-7">
              {directory.qualification}
            </p>
          </div>
        )}
        {directory && (
          <h4 className="text-xs font-semibold text-teal-900">
            Accreditation / eligibility
          </h4>
        )}
        <p className="whitespace-pre-wrap break-words leading-7">
          {presentation?.eligibility ?? offer.eligibility}
        </p>
        {directory?.ukRelevance && (
          <div className="space-y-1">
            <h4 className="text-xs font-semibold text-teal-900">
              UK agency relevance
            </h4>
            <p className="whitespace-pre-wrap break-words leading-7">
              {directory.ukRelevance}
            </p>
          </div>
        )}
      </section>
      <section className="min-w-0 space-y-4 rounded-xl border border-teal-200 bg-teal-50/60 p-4 sm:p-5">
        <h3 className="text-base font-semibold text-teal-950">
          {directory ? "How to claim" : "How to access / register / book"}
        </h3>
        <p className="whitespace-pre-wrap break-words leading-7">
          {presentation?.accessInstructions ?? offer.accessInstructions}
        </p>
        <div className="rounded-lg border border-teal-100 bg-background p-3">
          <h4 className="text-xs font-semibold text-teal-900">Booking code</h4>
          {offer.bookingCode ? (
            <p className="mt-1 break-all font-mono text-base font-semibold">
              {offer.bookingCode}
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">
              No booking code is available to this account. Existing supplier
              access permissions still apply.
            </p>
          )}
        </div>
        <SafeOfferLink url={offer.accessUrl} />
        {offer.supplierId !== null && (
          <a
            className="block font-medium text-teal-800 underline underline-offset-4"
            href="/suppliers"
          >
            Open Supplier Directory for existing supplier access
          </a>
        )}
        <p className="text-xs leading-relaxed text-muted-foreground">
          Follow the eligibility and supplier instructions. This offer does not
          guarantee a booking or availability, or grant a new supplier login.
          {offer.sourceType === "hotel_group"
            ? " This hotel/group is not directly contracted with JLT and is not an ordinary JLT booking supplier."
            : offer.sourceType === "external_provider"
              ? " This external provider is not directly contracted with JLT and is not an ordinary JLT booking supplier."
              : ""}
        </p>
      </section>
      {(offer.contactName || offer.contactEmail) && (
        <section className="min-w-0 space-y-1 rounded-xl border p-4">
          <h3 className="font-semibold">Offer contact</h3>
          {offer.contactName && (
            <p className="break-words">{offer.contactName}</p>
          )}
          {offer.contactEmail && (
            <p className="break-all">{offer.contactEmail}</p>
          )}
        </section>
      )}
      {directory && (
        <DirectorySourceNotes
          directory={directory}
          lastChecked={presentation?.lastChecked}
        />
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
        className="min-w-0 max-h-[calc(100dvh-2rem)] translate-x-0 translate-y-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6"
        style={{
          top: "1rem",
          left: "1rem",
          right: "1rem",
          marginInline: "auto",
          transform: "none",
          translate: "none",
          width: "calc(100vw - 2rem)",
          maxWidth: "900px",
        }}
      >
        <DialogHeader className="min-w-0 text-left">
          <DialogTitle className="break-words pr-6 text-2xl leading-snug [overflow-wrap:anywhere]">
            {!result.error && !result.loading
              ? result.data?.title || "Offer details"
              : "Offer details"}
          </DialogTitle>
          <DialogDescription>
            Check the booking window, eligibility and access instructions below.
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
