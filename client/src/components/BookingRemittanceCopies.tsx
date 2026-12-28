import { useEffect, useId, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { trpc } from "@/lib/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Download, FileText, Loader2 } from "lucide-react";

export type BookingRemittanceCopiesProps = { bookingId: number };

const MAX_PDF_BYTES = 20 * 1024 * 1024;
const DOWNLOAD_ERROR =
  "This remittance PDF could not be downloaded. Please try Download PDF again.";

function savedDate(value: Date | null) {
  if (!value || !Number.isFinite(new Date(value).getTime()))
    return "Not recorded";
  return new Date(value).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Europe/London",
  });
}

/** The parent also gates on a real, loaded admin booking. Remount private state
 * when its actor, booking or route changes, including changes without unmount. */
export function BookingRemittanceCopies({
  bookingId,
}: BookingRemittanceCopiesProps) {
  const { user, loading, error } = useAuth();
  const lock = usePortalSessionLock();
  const [location] = useLocation();
  if (
    loading ||
    error ||
    lock.locked ||
    !user ||
    !Number.isSafeInteger(user.id) ||
    user.id <= 0 ||
    (user.role !== "admin" && user.role !== "super_admin") ||
    !Number.isSafeInteger(bookingId) ||
    bookingId <= 0
  )
    return null;

  return (
    <OwnedBookingRemittanceCopies
      key={`${user.id}:${user.role}:${bookingId}:${location}`}
      bookingId={bookingId}
    />
  );
}

function OwnedBookingRemittanceCopies({
  bookingId,
}: BookingRemittanceCopiesProps) {
  const utils = trpc.useUtils();
  const titleId = useId();
  const [cursor, setCursor] = useState<number | undefined>();
  const [pendingLine, setPendingLine] = useState<number | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const pending = useRef(false);
  const mounted = useRef(false);
  const privateUrl = useRef<string | null>(null);
  const revokeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copies = trpc.remittance.getBookingCopies.useQuery(
    { bookingId, ...(cursor === undefined ? {} : { cursor }) },
    {
      retry: false,
      staleTime: 0,
      gcTime: 0,
      refetchOnMount: "always",
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      placeholderData: undefined,
    }
  );
  // A cached result alone is not an owned fresh read. In particular, the query
  // key deliberately contains no client-authored authority or actor identity.
  const ready = Boolean(
    !copies.isError &&
      !copies.isFetching &&
      !copies.isLoading &&
      !copies.isPlaceholderData &&
      copies.isFetchedAfterMount !== false &&
      copies.data
  );
  const viewKey = `${cursor ?? "newest"}:${ready}`;
  const view = useRef({ key: viewKey, generation: 0 });
  if (view.current.key !== viewKey) {
    view.current = { key: viewKey, generation: view.current.generation + 1 };
  }

  function revoke() {
    if (revokeTimer.current !== null) clearTimeout(revokeTimer.current);
    revokeTimer.current = null;
    if (privateUrl.current !== null) URL.revokeObjectURL(privateUrl.current);
    privateUrl.current = null;
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      revoke();
    };
  }, []);

  async function download(lineId: number) {
    if (
      !ready ||
      pending.current ||
      !copies.data?.items?.some(item => item.id === lineId)
    )
      return;
    pending.current = true; // Blocks same-render double clicks, not just disabled DOM.
    setPendingLine(lineId);
    setDownloadError(null);
    const generation = view.current.generation;
    const route = window.location.href;
    const owns = () =>
      mounted.current &&
      view.current.generation === generation &&
      window.location.href === route;
    try {
      // Direct protected read, not a mutation or a globally cached PDF query.
      const result = await utils.client.remittance.downloadBookingCopy.query({
        bookingId,
        lineId,
      });
      if (!owns()) return;
      if (
        !result.pdfBase64 ||
        result.pdfBase64.length > Math.ceil(MAX_PDF_BYTES / 3) * 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(result.pdfBase64)
      )
        throw new Error("Invalid PDF copy");
      const decoded = atob(result.pdfBase64);
      if (!decoded.startsWith("%PDF-") || decoded.length > MAX_PDF_BYTES)
        throw new Error("Invalid PDF copy");
      const bytes = Uint8Array.from(decoded, char => char.charCodeAt(0));
      if (!owns()) return;
      revoke();
      const url = URL.createObjectURL(
        new Blob([bytes], { type: "application/pdf" })
      );
      privateUrl.current = url;
      const anchor = document.createElement("a");
      // The name is metadata, never a destination, script or external URL.
      const name = result.fileName
        .replace(/[\\/\u0000-\u001f\u007f]/g, "_")
        .slice(0, 180);
      anchor.href = url;
      anchor.download = name.toLowerCase().endsWith(".pdf")
        ? name
        : `booking-${bookingId}-remittance-${lineId}.pdf`;
      document.body.append(anchor);
      try {
        if (owns()) anchor.click();
      } finally {
        anchor.remove();
        // Give the browser's download task a turn; unmount revokes immediately.
        revokeTimer.current = setTimeout(revoke, 0);
      }
    } catch {
      if (owns()) {
        revoke();
        setDownloadError(DOWNLOAD_ERROR);
      }
    } finally {
      pending.current = false;
      if (mounted.current) setPendingLine(null);
    }
  }

  function changePage(next: number | undefined) {
    if (pending.current || copies.isFetching) return;
    // Invalidate request ownership synchronously before the next render.
    view.current = {
      key: "changing-page",
      generation: view.current.generation + 1,
    };
    setDownloadError(null);
    setCursor(next);
  }

  const items = ready ? (copies.data?.items ?? []).slice(0, 10) : [];
  const next = ready ? copies.data!.nextCursor : null;
  const canGoOlder =
    next !== null &&
    Number.isSafeInteger(next) &&
    next > 0 &&
    (cursor === undefined || next < cursor);
  const busy = pendingLine !== null;

  return (
    <Card
      id="booking-remittances"
      aria-label="Booking remittance copies"
      aria-labelledby={titleId}
      className="gap-3 border-primary/15 bg-primary/[0.025] py-4 shadow-none"
    >
      <CardHeader className="px-4">
        <CardTitle className="flex items-center gap-2 text-sm">
          <FileText className="h-4 w-4 text-primary" aria-hidden="true" />
          <h2 id={titleId}>Remittance</h2>
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          Generated from this booking's saved remittance details.
        </p>
      </CardHeader>
      <CardContent className="space-y-3 px-4 text-xs">
        {copies.isError ? (
          <div role="alert" className="space-y-2">
            <p>
              Unable to load remittances for this booking. Please try again.
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 text-xs"
              disabled={copies.isFetching || busy}
              onClick={() => void copies.refetch().catch(() => {})}
            >
              Retry remittances
            </Button>
          </div>
        ) : !ready ? (
          <p
            role="status"
            className="flex items-center gap-2 text-muted-foreground"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            Loading remittances…
          </p>
        ) : items.length === 0 ? (
          <p className="text-muted-foreground">
            No remittance available for this booking.
          </p>
        ) : (
          <ul aria-label="Saved booking remittances" className="space-y-3">
            {items.map(item => (
              <li
                key={item.id}
                className="min-w-0 space-y-2 rounded-lg border border-primary/10 bg-background p-3"
              >
                <p className="break-words font-semibold">{item.batchName}</p>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 [&>dt]:text-muted-foreground [&>dd]:break-words">
                  <dt>Week of</dt>
                  <dd>{savedDate(item.weekOf)}</dd>
                  <dt>PTS reference</dt>
                  <dd className="font-medium">
                    {item.ptsRef || "Not recorded"}
                  </dd>
                  <dt>Client</dt>
                  <dd>{item.clientName || "Not recorded"}</dd>
                  <dt>Agent</dt>
                  <dd>{item.agentName ?? "Not recorded"}</dd>
                  <dt>Recorded agent share</dt>
                  <dd className="font-semibold tabular-nums">
                    {item.remit80 === null
                      ? "Not recorded"
                      : item.currency === "GBP"
                        ? `£${item.remit80}`
                        : item.remit80}
                  </dd>
                  <dt>Source currency</dt>
                  <dd>{item.currency ?? "Not recorded"}</dd>
                </dl>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={item.pushedToAgent ? "secondary" : "outline"}
                    className="whitespace-normal text-[11px]"
                  >
                    {item.pushedToAgent ? "Pushed to agents" : "Not yet pushed"}
                  </Badge>
                  {item.pushedToAgent && item.pushedAt && (
                    <span className="text-muted-foreground">
                      {savedDate(item.pushedAt)}
                    </span>
                  )}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 w-full gap-2 text-xs"
                  disabled={busy}
                  onClick={() => void download(item.id)}
                >
                  {pendingLine === item.id ? (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {pendingLine === item.id
                    ? "Downloading PDF…"
                    : "Download PDF"}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {ready && downloadError && (
          <p role="alert" className="text-destructive">
            {downloadError}
          </p>
        )}
        {ready && (cursor !== undefined || canGoOlder) && (
          <div className="flex flex-wrap gap-2">
            {cursor !== undefined && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 text-xs"
                disabled={busy}
                onClick={() => changePage(undefined)}
              >
                Newest remittances
              </Button>
            )}
            {canGoOlder && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 text-xs"
                disabled={busy}
                onClick={() => changePage(next!)}
              >
                Older remittances
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
