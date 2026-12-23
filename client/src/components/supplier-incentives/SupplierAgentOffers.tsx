import { useState } from "react";
import { supplierIncentiveSupplierIdSchema } from "@shared/supplier-incentives";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { dateWindow, offerTypeLabels, panelClass } from "./model";
import { OfferTiming } from "./OfferTiming";
import { useOfferActor, useOwnedQuery } from "./useOwnedQuery";

/** Read-only synopsis of the same published catalogue used by the agent offer page.
 * Mount only inside the selected supplier's Offers & incentives tab, never cards.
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
  const owner = `${actor.key}:supplier-agent-offers:${supplierId}`;
  const [pagination, setPagination] = useState({ owner, page: 1 });
  const page = pagination.owner === owner ? pagination.page : 1;
  const input = { supplierId, page, pageSize: 12 };
  const result = useOwnedQuery(
    `${owner}:${JSON.stringify(input)}`,
    actor.ready && validSupplier,
    () => utils.client.supplierIncentives.list.query(input),
    "Offers could not be loaded for this supplier. This is a read error, not confirmation that there are no offers."
  );
  const data = !result.loading && !result.error ? result.data : undefined;
  return (
    <section
      aria-label={`Offers & incentives for ${supplierName}`}
      aria-busy={result.loading}
      className={`${panelClass} bg-teal-50/40`}
    >
      <div className="space-y-1">
        <h3 className="text-base font-semibold">Offers &amp; incentives</h3>
        <p className="text-sm text-muted-foreground">
          Live and upcoming published offers. Check the full offer’s eligibility
          and access instructions; upcoming booking windows have not yet
          started.
        </p>
      </div>
      {!actor.ready ? (
        <p role="status" className="text-sm">
          {actor.loading
            ? "Checking your account before loading offers…"
            : "Sign in with an available Portal session to view offers. Locked or unavailable sessions cannot show offer access details."}
        </p>
      ) : !validSupplier ? (
        <p role="alert">Offers require a valid supplier.</p>
      ) : (
        <>
          {result.loading ? (
            <p role="status">Loading this supplier’s offers…</p>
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
                No live or upcoming offers for this supplier. Check back for new
                published offers.
              </p>
            ) : (
              <>
                <p role="status" className="text-xs text-muted-foreground">
                  {data.total} published {data.total === 1 ? "offer" : "offers"}{" "}
                  · Live &amp; upcoming · UK booking date {data.asOf}
                </p>
                <ul className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {data.items.map(offer => (
                    <li
                      key={offer.id}
                      className="min-w-0 space-y-2 rounded-lg border border-teal-200 bg-card p-3"
                    >
                      <p className="text-xs font-medium text-teal-900">
                        {offerTypeLabels[offer.offerType]}
                      </p>
                      <OfferTiming offer={offer} asOf={data.asOf} />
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
                {data.totalPages > 1 && (
                  <nav
                    aria-label="Supplier offer pages"
                    className="flex flex-wrap items-center justify-center gap-3"
                  >
                    <Button
                      type="button"
                      variant="outline"
                      disabled={data.page <= 1}
                      onClick={() =>
                        setPagination({ owner, page: data.page - 1 })
                      }
                    >
                      Previous offers
                    </Button>
                    <p className="text-sm">
                      Page {data.page} of {data.totalPages}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={data.page >= data.totalPages}
                      onClick={() =>
                        setPagination({ owner, page: data.page + 1 })
                      }
                    >
                      Next offers
                    </Button>
                  </nav>
                )}
              </>
            )
          ) : (
            <p role="alert">Supplier offers are unavailable.</p>
          )}
          <a
            className="inline-block break-words text-sm font-semibold text-teal-800 underline"
            href={`/incentives?supplierId=${supplierId}`}
          >
            View all offers for {supplierName}
          </a>
        </>
      )}
    </section>
  );
}
