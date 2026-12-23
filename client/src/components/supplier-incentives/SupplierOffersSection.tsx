import { trpc } from "@/lib/trpc";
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
      className="col-span-full flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-teal-200 bg-teal-50/30 px-4 py-2 text-sm"
      aria-label="Supplier incentives and agent rates"
    >
      <h3 className="font-semibold">Incentives &amp; Agent Rates</h3>
      {supplierId ? (
        <SavedSupplierOffers key={supplierId} supplierId={supplierId} />
      ) : (
        <span className="text-muted-foreground">
          Save supplier first to link offers.
        </span>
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
  const count = result.data?.offers.filter(
    offer => offer.supplierId === supplierId
  ).length;
  return (
    <>
      {!actor.fullAdmin ? (
        <span role="status">
          An available full human administrator session is required.
        </span>
      ) : result.loading ? (
        <span role="status">Loading linked offers…</span>
      ) : result.error ? (
        <span role="alert">{result.error}</span>
      ) : (
        <span>
          {count ?? 0} {count === 1 ? "offer" : "offers"}
        </span>
      )}
      {actor.fullAdmin && (
        <a
          className="ml-auto text-teal-800 underline"
          href={`/admin/supplier-incentives?supplierId=${supplierId}`}
          target="_blank"
          rel="noopener noreferrer"
          title="Manage saved offers in a new tab; unsaved supplier changes stay here and are not saved."
        >
          Manage offers (new tab)
        </a>
      )}
    </>
  );
}
