import { useEffect, useRef, useState } from "react";
import type { SupplierIncentive } from "@shared/supplier-incentives";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { useOfferActor } from "./useOwnedQuery";
import { MAX_OFFER_FILE_BYTES, OFFER_FILE_ACCEPT } from "./offerFiles";

export function OfferAttachments({
  offer,
  enabled = true,
}: {
  offer: SupplierIncentive;
  enabled?: boolean;
}) {
  const actor = useOfferActor();
  const utils = trpc.useUtils();
  const metadata = offer.attachments ?? [];
  const owner = `${actor.key}:${enabled}:${offer.id}:${offer.status}:${offer.updatedAt}:${JSON.stringify(metadata)}`;
  const live = useRef(owner);
  live.current = owner;
  const sequence = useRef(0);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const activeUrl = useRef<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [preview, setPreview] = useState<{
    owner: string;
    url: string;
    fileName: string;
    mimeType: string;
  }>();
  const revoke = () => {
    if (activeUrl.current) URL.revokeObjectURL(activeUrl.current);
    activeUrl.current = undefined;
  };
  useEffect(() => {
    mounted.current = true;
    inFlight.current = false;
    setPreview(undefined);
    setPending(false);
    setError(undefined);
    return () => {
      mounted.current = false;
      sequence.current++;
      revoke();
    };
  }, [owner]);
  const read = async (attachmentId: string) => {
    if (!actor.ready || !enabled || pending || inFlight.current) return;
    inFlight.current = true;
    const request = ++sequence.current;
    const mine = owner;
    const owns = () =>
      mounted.current && live.current === mine && sequence.current === request;
    revoke();
    setPreview(undefined);
    setError(undefined);
    setPending(true);
    try {
      const result = await utils.client.supplierIncentives.attachment.query({
        offerId: offer.id,
        attachmentId,
      });
      if (!owns()) return;
      if (
        !OFFER_FILE_ACCEPT.split(",").includes(result.mimeType) ||
        result.base64.length > Math.ceil(MAX_OFFER_FILE_BYTES / 3) * 4
      )
        throw new Error("Invalid attachment");
      const decoded = atob(result.base64);
      if (!decoded.length || decoded.length > MAX_OFFER_FILE_BYTES)
        throw new Error("Invalid attachment");
      const bytes = Uint8Array.from(decoded, char => char.charCodeAt(0));
      const url = URL.createObjectURL(
        new Blob([bytes], { type: result.mimeType })
      );
      activeUrl.current = url;
      setPreview({
        owner: mine,
        url,
        fileName: result.fileName,
        mimeType: result.mimeType,
      });
    } catch {
      if (owns()) {
        revoke();
        setPreview(undefined);
        setError(
          "Attachment could not be opened. It may no longer be available to this account. Try explicitly again."
        );
      }
    } finally {
      if (owns()) {
        inFlight.current = false;
        setPending(false);
      }
    }
  };
  if (!actor.ready || !enabled || !metadata.length) return null;
  const current = preview?.owner === owner ? preview : undefined;
  return (
    <section className="space-y-3" aria-label="Offer attachments">
      <h3 className="font-semibold">Offer attachments</h3>
      <ul className="space-y-2">
        {metadata.map(file => (
          <li
            key={file.id}
            className="flex min-w-0 flex-wrap items-center gap-2"
          >
            <span className="break-words">{file.fileName}</span>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => void read(file.id)}
            >
              Open attachment<span className="sr-only">: {file.fileName}</span>
            </Button>
          </li>
        ))}
      </ul>
      {pending && <p role="status">Loading private attachment…</p>}
      {error && <p role="alert">{error}</p>}
      {current && (
        <div className="space-y-2">
          {current.mimeType.startsWith("image/") ? (
            <img
              className="max-h-96 max-w-full object-contain"
              src={current.url}
              alt={current.fileName}
              onError={() => {
                revoke();
                setPreview(undefined);
                setError(
                  "Attachment preview failed. Open it explicitly again."
                );
              }}
            />
          ) : (
            <a
              className="block text-teal-800 underline"
              href={current.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open PDF (new tab)
            </a>
          )}
          <a
            className="text-teal-800 underline"
            href={current.url}
            download={current.fileName}
          >
            Download {current.fileName}
          </a>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              sequence.current++;
              revoke();
              setPreview(undefined);
            }}
          >
            Close attachment
          </Button>
        </div>
      )}
    </section>
  );
}
