import { useState } from "react";
import { supplierIncentiveSupplierIdSchema } from "@shared/supplier-incentives";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { ArrowRight } from "lucide-react";
import { panelClass } from "./model";
import { OfferImage } from "./OfferImage";
import { OfferBadges, OfferKeyFacts } from "./OfferUi";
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
                      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-teal-200 bg-card shadow-sm"
                    >
                      <OfferImage offer={offer} />
                      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
                        <OfferBadges offer={offer} />
                        <div className="min-w-0 space-y-1">
                          <p className="break-words text-xs font-semibold text-teal-800">
                            {offer.supplierName}
                          </p>
                          <h4 className="break-words text-lg font-semibold leading-snug [overflow-wrap:anywhere]">
                            {offer.title}
                          </h4>
                        </div>
                        <OfferTiming offer={offer} asOf={data.asOf} />
                        <OfferKeyFacts offer={offer} />
                        <a
                          className="mt-auto flex min-h-11 items-center justify-between gap-2 rounded-lg border border-teal-200 px-3 py-2 text-sm font-semibold text-teal-900 hover:bg-teal-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800"
                          href={`/incentives?offerId=${offer.id}`}
                        >
                          <span className="min-w-0 break-words">
                            View offer details &amp; access
                            <span className="sr-only">: {offer.title}</span>
                          </span>
                          <ArrowRight
                            aria-hidden="true"
                            className="size-4 shrink-0"
                          />
                        </a>
                      </div>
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
