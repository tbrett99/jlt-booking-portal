import { useEffect, useRef } from "react";
import type { SupplierIncentive } from "@shared/supplier-incentives";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OfferAttachments } from "./OfferAttachments";
import { OFFER_FILE_ACCEPT } from "./offerFiles";
import { panelClass } from "./model";

export function OfferAttachmentManager({
  offer,
  file,
  disabled,
  onSelect,
  onUpload,
  onRemove,
}: {
  offer: SupplierIncentive | null;
  file: File | null;
  disabled: boolean;
  onSelect: (file: File | null) => void;
  onUpload: () => void;
  onRemove: (id: string) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!file && picker.current) picker.current.value = "";
  }, [file]);
  if (!offer)
    return (
      <section
        className={panelClass}
        aria-label="Saved offer attachment manager"
      >
        <h3 className="font-semibold">Offer attachments</h3>
        <p className="text-sm">
          Save this offer first, then explicitly choose and upload any
          agent-facing attachments. The first saved image is used on offer
          cards. Preparation source files are not attached automatically.
        </p>
      </section>
    );
  const files = offer.attachments ?? [];
  const readonly = offer.status === "archived";
  return (
    <section className={panelClass} aria-label="Saved offer attachment manager">
      <h3 className="font-semibold">
        Saved offer attachments · {files.length} / 5
      </h3>
      <p className="text-sm text-muted-foreground">
        The first saved image is used on offer cards. Choose a clear flyer or
        image; PDFs remain available as attachments. Preparation source files
        are not attached automatically.
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Uploads and removals change the saved catalogue revision, not unsaved
        editor text. JPEG, PNG, WebP or PDF only: up to 5 files, 5 MiB each;
        PDFs up to 8 pages.
      </p>
      <OfferAttachments offer={offer} />
      {!readonly && (
        <>
          {files.length > 0 && (
            <ul className="space-y-2">
              {files.map(item => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center gap-2 text-sm"
                >
                  <span className="break-words">{item.fileName}</span>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={disabled}
                    onClick={() => onRemove(item.id)}
                  >
                    Remove attachment
                    <span className="sr-only">: {item.fileName}</span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="space-y-1">
            <Label htmlFor="saved-offer-file">
              Choose an attachment for this saved offer
            </Label>
            <Input
              ref={picker}
              id="saved-offer-file"
              type="file"
              accept={OFFER_FILE_ACCEPT}
              disabled={disabled || files.length >= 5}
              onChange={event => onSelect(event.target.files?.[0] ?? null)}
            />
          </div>
          {file && (
            <p className="break-words text-sm">
              Selected for explicit upload: {file.name}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={disabled || !file || files.length >= 5}
            onClick={onUpload}
          >
            Upload selected attachment
          </Button>
        </>
      )}
      {readonly && (
        <p className="text-sm">Archived offer attachments cannot be changed.</p>
      )}
    </section>
  );
}
