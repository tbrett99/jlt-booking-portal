import { useEffect, useState } from "react";
import {
  RATE_CATEGORY_LABELS,
  supplierIncentiveIdSchema,
  supplierIncentiveSupplierIdSchema,
  type SupplierIncentiveInput,
  type SupplierIncentiveList,
} from "@shared/supplier-incentives";
import { trpc } from "@/lib/trpc";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  OfferCard,
  OfferDetail,
} from "@/components/supplier-incentives/OfferUi";
import {
  panelClass,
  selectClass,
  supplierPreset,
} from "@/components/supplier-incentives/model";
import {
  useOfferActor,
  useOwnedQuery,
} from "@/components/supplier-incentives/useOwnedQuery";

type Filters = {
  search: string;
  supplierKey: string;
  offerType: "" | "incentive" | "agent_rate" | "customer_promotion";
  destination: string;
  rateCategory: "" | NonNullable<SupplierIncentiveInput["rateCategory"]>;
  availability: "all" | "live" | "upcoming";
  sortBy: "newest" | "ending_soon" | "supplier";
  page: number;
};
const initialFilters: Filters = {
  search: "",
  supplierKey: "",
  offerType: "",
  destination: "",
  rateCategory: "",
  availability: "all",
  sortBy: "newest",
  page: 1,
};
export default function Incentives() {
  const actor = useOfferActor();
  const utils = trpc.useUtils();
  const [deepLink] = useState(() => {
    const ids = new URLSearchParams(
      typeof window === "undefined" ? "" : window.location.search
    ).getAll("offerId");
    if (!ids.length) return { id: null, invalid: false };
    const parsed = supplierIncentiveIdSchema.safeParse(ids[0]);
    return ids.length === 1 && parsed.success
      ? { id: parsed.data, invalid: false }
      : { id: null, invalid: true };
  });
  const [openedDeepLinkActor, setOpenedDeepLinkActor] = useState<string>();
  const [supplierLink, setSupplierLink] = useState(() => {
    const preset = supplierPreset(
      typeof window === "undefined" ? "" : window.location.search
    );
    return {
      id: preset.id,
      invalid:
        preset.invalid ||
        (preset.id !== null &&
          !supplierIncentiveSupplierIdSchema.safeParse(preset.id).success),
    };
  });
  const [filters, setFilters] = useState<Filters>(() => ({
    ...initialFilters,
    supplierKey:
      supplierLink.id !== null && !supplierLink.invalid
        ? `supplier:${supplierLink.id}`
        : "",
  }));
  const [selected, setSelected] = useState<{
    actor: string;
    id: string;
  } | null>(null);
  const [choices, setChoices] = useState<{
    actor: string;
    suppliers: SupplierIncentiveList["suppliers"];
    destinations: string[];
    categories: SupplierIncentiveList["categories"];
  } | null>(null);
  useEffect(() => {
    if (actor.ready && deepLink.id && openedDeepLinkActor !== actor.key) {
      setSelected({ actor: actor.key, id: deepLink.id });
      setOpenedDeepLinkActor(actor.key);
    }
  }, [actor.ready, actor.key, deepLink.id, openedDeepLinkActor]);
  const input = {
    search: filters.search || undefined,
    supplierKey: filters.supplierKey || undefined,
    offerType: filters.offerType || undefined,
    destination: filters.destination || undefined,
    ...(filters.rateCategory ? { rateCategory: filters.rateCategory } : {}),
    availability: filters.availability,
    sortBy: filters.sortBy,
    page: filters.page,
    pageSize: 12,
  };
  const result = useOwnedQuery(
    `${actor.key}:list:${JSON.stringify(input)}`,
    actor.ready && !supplierLink.invalid,
    () => utils.client.supplierIncentives.list.query(input),
    "Offers could not be loaded. This is a read error, not an empty catalogue."
  );
  useEffect(() => {
    if (actor.ready && result.data && !result.error) {
      setChoices({
        actor: actor.key,
        suppliers: result.data.suppliers,
        destinations: result.data.destinations,
        categories: result.data.categories,
      });
    }
  }, [actor.ready, actor.key, result.data, result.error]);
  const availableChoices = choices?.actor === actor.key ? choices : null;
  const change = (patch: Partial<Filters>) => {
    setFilters(previous => ({ ...previous, ...patch, page: 1 }));
    if (patch.supplierKey !== undefined)
      setSupplierLink(previous => ({ ...previous, invalid: false }));
    setSelected(null);
  };
  const data = !result.error && !result.loading ? result.data : undefined;
  if (!actor.ready)
    return (
      <div className="portal-page p-4 sm:p-6">
        <h1 className="text-2xl font-bold">Incentives &amp; Agent Rates</h1>
        <p role="status" className="mt-4">
          {actor.loading
            ? "Checking your account…"
            : "Sign in with an available Portal session to view offers. Locked or unavailable sessions cannot show offer access details."}
        </p>
      </div>
    );
  return (
    <div className="portal-page min-w-0 space-y-5 p-4 sm:p-6">
      <header className="portal-page-header space-y-3 rounded-2xl border border-teal-100 bg-teal-50/70 p-5 sm:p-6">
        <p className="text-xs font-semibold uppercase tracking-widest text-teal-800">
          Your next opportunity
        </p>
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
          Incentives &amp; Agent Rates
        </h1>
        <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Explore live and upcoming incentives, agent rates and customer
          promotions. Check each offer’s eligibility and access instructions;
          upcoming booking windows have not yet started.
        </p>
      </header>
      <Tabs
        value={
          filters.offerType === "agent_rate" ? "agent_rates" : "all_offers"
        }
        onValueChange={value =>
          change({ offerType: value === "agent_rates" ? "agent_rate" : "" })
        }
        className="min-w-0 space-y-4"
      >
        <TabsList
          aria-label="Offer catalogue"
          className="h-auto w-full justify-start gap-1 bg-teal-50 p-1 sm:w-auto"
        >
          <TabsTrigger value="all_offers" className="min-h-11 px-5 text-base">
            All offers
          </TabsTrigger>
          <TabsTrigger value="agent_rates" className="min-h-11 px-5 text-base">
            Agent Rates
          </TabsTrigger>
        </TabsList>
        <TabsContent
          value={
            filters.offerType === "agent_rate" ? "agent_rates" : "all_offers"
          }
          className="m-0 min-w-0 space-y-5"
        >
          <p className="text-sm text-muted-foreground">
            {filters.offerType === "agent_rate"
              ? "Agent rates from existing suppliers and external travel providers. Check each provider’s conditions."
              : "Browse all offer types, or use the filters for incentives and customer promotions."}
          </p>
          {deepLink.invalid && (
            <p role="alert" className={panelClass}>
              This offer link is invalid. Choose a published offer below.
            </p>
          )}
          {supplierLink.invalid && (
            <p role="alert" className={panelClass}>
              This supplier link is invalid. Use exactly one positive supplierId
              within the supported range. No offers have been loaded from this
              supplier filter; clear the filters to browse live and upcoming
              offers.
            </p>
          )}
          <section
            className={`${panelClass} shadow-sm`}
            aria-label="Find offers"
          >
            <div className="mb-4">
              <h2 className="font-semibold">Filter offers</h2>
              <p className="text-sm text-muted-foreground">
                Newest offers appear first by default. Narrow the list below, or
                choose a different order.
              </p>
            </div>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div className="space-y-1">
                <Label htmlFor="offer-search">Search offers</Label>
                <Input
                  id="offer-search"
                  value={filters.search}
                  maxLength={160}
                  onChange={event => change({ search: event.target.value })}
                  placeholder="Provider, brand, title or destination"
                  aria-describedby="offer-search-help"
                />
                <p
                  id="offer-search-help"
                  className="text-xs text-muted-foreground"
                >
                  Search providers and brands in saved offer details.
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="offer-supplier">Supplier / provider</Label>
                <select
                  id="offer-supplier"
                  className={selectClass}
                  value={filters.supplierKey}
                  onChange={event =>
                    change({ supplierKey: event.target.value })
                  }
                >
                  <option value="">All suppliers / providers</option>
                  {filters.supplierKey &&
                    !availableChoices?.suppliers.some(
                      item => item.key === filters.supplierKey
                    ) && (
                      <option value={filters.supplierKey}>
                        {filters.supplierKey.startsWith("supplier:")
                          ? `Supplier #${filters.supplierKey.slice("supplier:".length)}`
                          : "Selected provider"}
                      </option>
                    )}
                  {availableChoices?.suppliers.map(item => (
                    <option key={item.key} value={item.key}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="offer-type">Offer type</Label>
                <select
                  id="offer-type"
                  className={selectClass}
                  value={filters.offerType}
                  onChange={event =>
                    change({
                      offerType: event.target.value as Filters["offerType"],
                    })
                  }
                >
                  <option value="">All offer types</option>
                  <option value="incentive">Incentive</option>
                  <option value="agent_rate">Agent rate</option>
                  <option value="customer_promotion">Customer promotion</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="offer-destination">Destination</Label>
                <select
                  id="offer-destination"
                  className={selectClass}
                  value={filters.destination}
                  onChange={event =>
                    change({ destination: event.target.value })
                  }
                >
                  <option value="">All destinations</option>
                  {availableChoices?.destinations.map(value => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="offer-category">Rate category</Label>
                <select
                  id="offer-category"
                  className={selectClass}
                  value={filters.rateCategory}
                  onChange={event =>
                    change({
                      rateCategory: event.target
                        .value as Filters["rateCategory"],
                    })
                  }
                >
                  <option value="">All categories</option>
                  {filters.rateCategory &&
                    !availableChoices?.categories?.some(
                      item => item.key === filters.rateCategory
                    ) && (
                      <option value={filters.rateCategory}>
                        {RATE_CATEGORY_LABELS[filters.rateCategory]}
                      </option>
                    )}
                  {availableChoices?.categories?.map(item => (
                    <option key={item.key} value={item.key}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="offer-availability">Availability</Label>
                <select
                  id="offer-availability"
                  className={selectClass}
                  value={filters.availability}
                  onChange={event =>
                    change({
                      availability: event.target
                        .value as Filters["availability"],
                    })
                  }
                >
                  <option value="all">Live &amp; upcoming</option>
                  <option value="live">Live now</option>
                  <option value="upcoming">Upcoming</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="offer-sort">Sort by</Label>
                <select
                  id="offer-sort"
                  className={selectClass}
                  value={filters.sortBy}
                  onChange={event =>
                    change({ sortBy: event.target.value as Filters["sortBy"] })
                  }
                >
                  <option value="newest">Newest added</option>
                  <option value="ending_soon">Ending soon</option>
                  <option value="supplier">Supplier A–Z</option>
                </select>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setFilters(initialFilters);
                setSupplierLink(previous => ({ ...previous, invalid: false }));
                setSelected(null);
              }}
            >
              Clear filters
            </Button>
          </section>
          <section
            aria-label="Live and upcoming published offers"
            className="min-w-0 space-y-4"
            aria-busy={result.loading}
          >
            {supplierLink.invalid ? (
              <p role="status" className={panelClass}>
                Clear the invalid supplier filter to load offers.
              </p>
            ) : result.loading ? (
              <p role="status" className={panelClass}>
                Loading offers…
              </p>
            ) : result.error ? (
              <div className={panelClass}>
                <p role="alert">{result.error}</p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void result.refresh()}
                >
                  Retry offers
                </Button>
              </div>
            ) : data ? (
              <>
                <p className="text-sm text-muted-foreground" role="status">
                  {data.total} published {data.total === 1 ? "offer" : "offers"}{" "}
                  ·{" "}
                  {filters.availability === "live"
                    ? "Live now"
                    : filters.availability === "upcoming"
                      ? "Upcoming"
                      : "Live & upcoming"}
                  {" · "}
                  {filters.sortBy === "newest"
                    ? "Newest added first"
                    : filters.sortBy === "ending_soon"
                      ? "Ending soon first"
                      : "Supplier A–Z"}
                  {" · "}UK booking date {data.asOf}
                </p>
                {data.total === 0 ? (
                  <div className={panelClass}>
                    <h2 className="font-semibold">
                      {filters.availability === "live"
                        ? "No live offers found"
                        : filters.availability === "upcoming"
                          ? "No upcoming offers found"
                          : "No live or upcoming offers found"}
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      {filters.search ||
                      filters.supplierKey ||
                      filters.offerType ||
                      filters.destination ||
                      filters.rateCategory ||
                      filters.availability !== "all"
                        ? "Try clearing or changing the filters."
                        : "There are no live or upcoming published offers. Check back for new offers."}
                    </p>
                  </div>
                ) : (
                  <div className="grid min-w-0 gap-4 md:grid-cols-2 xl:grid-cols-3">
                    {data.items.map(offer => (
                      <OfferCard
                        key={offer.id}
                        offer={offer}
                        asOf={data.asOf}
                        onSelect={() =>
                          setSelected({ actor: actor.key, id: offer.id })
                        }
                      />
                    ))}
                  </div>
                )}
                {data.totalPages > 1 && (
                  <nav
                    className="flex flex-wrap items-center justify-center gap-3"
                    aria-label="Offer pages"
                  >
                    <Button
                      type="button"
                      variant="outline"
                      disabled={data.page <= 1}
                      onClick={() => {
                        setSelected(null);
                        setFilters(previous => ({
                          ...previous,
                          page: data.page - 1,
                        }));
                      }}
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
                      onClick={() => {
                        setSelected(null);
                        setFilters(previous => ({
                          ...previous,
                          page: data.page + 1,
                        }));
                      }}
                    >
                      Next offers
                    </Button>
                  </nav>
                )}
              </>
            ) : (
              <p role="alert" className={panelClass}>
                The offer catalogue is unavailable.
              </p>
            )}
          </section>
          {selected?.actor === actor.key && (
            <OfferDetail
              id={selected.id}
              actorKey={actor.key}
              enabled={actor.ready}
              onClose={() => setSelected(null)}
            />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
