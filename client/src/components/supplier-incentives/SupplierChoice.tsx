import { useEffect, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { useOwnedQuery } from "./useOwnedQuery";

export function SupplierChoice({
  actorKey,
  selectedId,
  selectedName,
  disabled,
  onSelect,
  onVerified,
  searchId = "linked-supplier-search",
}: {
  actorKey: string;
  selectedId: number | null;
  selectedName: string;
  disabled: boolean;
  onSelect: (id: number, name: string) => void;
  onVerified: (id: number | null) => void;
  searchId?: string;
}) {
  const utils = trpc.useUtils();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const list = useOwnedQuery(
    `${actorKey}:supplier-search:${search}:${page}`,
    true,
    () =>
      utils.client.suppliers.list.query({
        search: search || undefined,
        page,
        pageSize: 12,
      }),
    "Supplier choices could not be loaded. Try again; this is not an empty directory."
  );
  const current = useOwnedQuery(
    `${actorKey}:supplier-record:${selectedId}`,
    selectedId !== null,
    () => utils.client.suppliers.get.query({ id: selectedId! }),
    "The selected supplier could not be verified. It may be inactive or removed. Choose a current supplier before saving."
  );
  const verified =
    !current.loading &&
    !current.error &&
    current.data?.id === selectedId &&
    current.data?.isActive === 1;
  useEffect(() => {
    onVerified(verified ? selectedId : null);
  }, [verified, selectedId, onVerified]);
  return (
    <section
      className="min-w-0 space-y-3 rounded-lg border border-teal-200 bg-teal-50/30 p-3"
      aria-label="Choose an existing supplier"
    >
      <div className="space-y-1">
        <Label htmlFor={searchId}>Search existing suppliers</Label>
        <Input
          id={searchId}
          value={search}
          maxLength={160}
          disabled={disabled}
          onChange={event => {
            setSearch(event.target.value);
            setPage(1);
          }}
          placeholder="Search the full supplier directory"
        />
      </div>
      <p className="break-words text-sm">
        Selected:{" "}
        {selectedId
          ? verified
            ? current.data!.name
            : selectedName || `Supplier ${selectedId}`
          : "None"}
      </p>
      {selectedId &&
        (current.loading ? (
          <p role="status" className="text-xs">
            Verifying selected supplier…
          </p>
        ) : current.error ? (
          <p role="alert" className="text-sm">
            {current.error}
          </p>
        ) : !verified ? (
          <p role="alert">Choose a current active supplier.</p>
        ) : null)}
      {list.loading ? (
        <p role="status">Loading supplier choices…</p>
      ) : list.error ? (
        <>
          <p role="alert">{list.error}</p>
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={() => void list.refresh()}
          >
            Retry supplier search
          </Button>
        </>
      ) : list.data?.suppliers.length ? (
        <ul className="grid min-w-0 gap-2 sm:grid-cols-2">
          {list.data.suppliers.map(supplier => (
            <li key={supplier.id} className="min-w-0">
              <Button
                type="button"
                variant="outline"
                className="h-auto min-h-10 w-full justify-start whitespace-normal break-words text-left"
                disabled={disabled}
                aria-pressed={supplier.id === selectedId}
                onClick={() => onSelect(supplier.id, supplier.name)}
              >
                {supplier.name}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p>No suppliers match this search.</p>
      )}
      {list.data && list.data.totalPages > 1 && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={disabled || list.loading || page <= 1}
            onClick={() => setPage(value => value - 1)}
          >
            Previous suppliers
          </Button>
          <span className="text-xs">
            Supplier page {list.data.page} of {list.data.totalPages}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={disabled || list.loading || page >= list.data.totalPages}
            onClick={() => setPage(value => value + 1)}
          >
            Next suppliers
          </Button>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        This selects an existing active record only. It never creates or updates
        a supplier.
      </p>
    </section>
  );
}
