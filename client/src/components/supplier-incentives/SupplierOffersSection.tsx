import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { useOfferActor, useOwnedQuery } from "./useOwnedQuery";

export function SupplierOffersSection({
  open,
  supplierId,
}: {
  open: boolean;
  supplierId: number | null;
}) {
  if (!open) return null;
  return (
    <section
      className="portal-v2-form-section min-w-0 space-y-3 rounded-xl border border-teal-200 bg-teal-50/30 p-4"
      aria-label="Supplier incentives and agent rates"
    >
      <h3 className="font-semibold">Incentives &amp; Agent Rates</h3>
      {supplierId ? (
        <SavedSupplierOffers key={supplierId} supplierId={supplierId} />
      ) : (
        <p className="text-sm text-muted-foreground">
          Save supplier first to link offers to its saved record. Offers are
          managed separately; opening this section never saves or creates a
          supplier.
        </p>
      )}
    </section>
  );
}
function SavedSupplierOffers({ supplierId }: { supplierId: number }) {
  const actor = useOfferActor();
  const utils = trpc.useUtils();
  const result = useOwnedQuery(
    `${actor.key}:supplier-offers:${supplierId}`,
    actor.fullAdmin,
    () => utils.client.supplierIncentives.adminOverview.query(undefined),
    "Linked offers could not be loaded. This is a read error, not an empty offer list."
  );
  const items =
    !result.loading && !result.error
      ? result.data?.offers.filter(offer => offer.supplierId === supplierId)
      : undefined;
  return (
    <>
      {!actor.fullAdmin ? (
        <p className="text-sm">
          An available full human administrator session is required to read
          linked offers.
        </p>
      ) : result.loading ? (
        <p role="status" className="text-sm">
          Loading linked offers…
        </p>
      ) : result.error ? (
        <p role="alert" className="text-sm">
          {result.error}
        </p>
      ) : items?.length ? (
        <ul className="space-y-2 text-sm">
          {items.map(offer => (
            <li
              key={offer.id}
              className="flex min-w-0 flex-wrap justify-between gap-2 rounded-md border bg-card p-2"
            >
              <span className="break-words">{offer.title}</span>
              <span className="text-xs text-muted-foreground">
                {offer.status}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          No offers are linked to this saved supplier.
        </p>
      )}
      <Button
        asChild
        type="button"
        variant="outline"
        className="h-auto min-h-10 max-w-full whitespace-normal"
      >
        <a
          href={`/admin/supplier-incentives?supplierId=${supplierId}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Manage offers (new tab)
        </a>
      </Button>
      <p className="text-xs text-muted-foreground">
        Uses the current saved supplier ID, not an unsaved supplier name. Opens
        separately to keep this supplier draft. No supplier save, upload or
        other action is submitted.
      </p>
    </>
  );
}
