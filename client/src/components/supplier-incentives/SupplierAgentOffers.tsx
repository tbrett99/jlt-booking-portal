import { supplierIncentiveSupplierIdSchema } from "@shared/supplier-incentives";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { dateWindow, offerTypeLabels, panelClass } from "./model";
import { useOfferActor, useOwnedQuery } from "./useOwnedQuery";

/** Read-only synopsis of the same current catalogue used by the agent offer page.
 * Mount only inside the fetched, selected supplier detail, never directory cards.
 */
export function SupplierAgentOffers({
  supplierId,
  supplierName,
}: {
  supplierId: number;
  supplierName: string;
}) {
  const actor = useOfferActor();
  const utils = trpc.useUtils();
  const validSupplier =
    supplierIncentiveSupplierIdSchema.safeParse(supplierId).success;
  const input = { supplierId, page: 1, pageSize: 3 };
  const result = useOwnedQuery(
    `${actor.key}:supplier-agent-offers:${JSON.stringify(input)}`,
    actor.ready && validSupplier,
    () => utils.client.supplierIncentives.list.query(input),
    "Current offers could not be loaded for this supplier. This is a read error, not confirmation that there are no offers."
  );
  const data = !result.loading && !result.error ? result.data : undefined;
  return (
    <section
      aria-label={`Current offers for ${supplierName}`}
      aria-busy={result.loading}
      className={`${panelClass} bg-teal-50/40`}
    >
      <div className="space-y-1">
        <h3 className="text-base font-semibold">Current offers</h3>
        <p className="text-sm text-muted-foreground">
          Published incentives, agent rates and customer promotions in a current
          booking window. Check eligibility and existing access controls in the
          full offer before booking.
        </p>
      </div>
      {!actor.ready ? (
        <p role="status" className="text-sm">
          {actor.loading
            ? "Checking your account before loading current offers…"
            : "Sign in with an available Portal session to view current offers. Locked or unavailable sessions cannot show offer access details."}
        </p>
      ) : !validSupplier ? (
        <p role="alert">Current offers require a valid supplier.</p>
      ) : (
        <>
          {result.loading ? (
            <p role="status">Loading this supplier’s current offers…</p>
          ) : result.error ? (
            <div className="space-y-3">
              <p role="alert">{result.error}</p>
              <Button
                type="button"
                variant="outline"
                onClick={() => void result.refresh()}
              >
                Retry supplier offers
              </Button>
            </div>
          ) : data ? (
            data.total === 0 ? (
              <p role="status" className="text-sm">
                No current offers for this supplier. Only published offers in an
                active booking window appear here; check back for new offers.
              </p>
            ) : (
              <>
                <p role="status" className="text-xs text-muted-foreground">
                  {data.total} current {data.total === 1 ? "offer" : "offers"} ·
                  UK booking date {data.asOf}
                  {data.total > data.items.length
                    ? ` · Showing the first ${data.items.length}`
                    : ""}
                </p>
                <ul className="grid min-w-0 gap-3 lg:grid-cols-3">
                  {data.items.map(offer => (
                    <li
                      key={offer.id}
                      className="min-w-0 space-y-2 rounded-lg border border-teal-200 bg-card p-3"
                    >
                      <p className="text-xs font-medium text-teal-900">
                        {offerTypeLabels[offer.offerType]}
                      </p>
                      <h4 className="break-words font-semibold">
                        {offer.title}
                      </h4>
                      <dl className="text-xs">
                        <dt className="font-medium">Book / register</dt>
                        <dd className="mt-1">
                          {dateWindow(offer.bookingFrom, offer.bookingUntil)}
                        </dd>
                      </dl>
                      <a
                        className="inline-block break-words text-sm font-medium text-teal-800 underline"
                        href={`/incentives?offerId=${offer.id}`}
                      >
                        View offer details &amp; access
                        <span className="sr-only">: {offer.title}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </>
            )
          ) : (
            <p role="alert">Current supplier offers are unavailable.</p>
          )}
          <a
            className="inline-block break-words text-sm font-semibold text-teal-800 underline"
            href={`/incentives?supplierId=${supplierId}`}
          >
            View all current offers for {supplierName}
          </a>
        </>
      )}
    </section>
  );
}
