import { useCallback, useEffect, useRef, useState } from "react";
import type { SupplierIncentiveInput } from "@shared/supplier-incentives";
import type {
  SupplierOfferImportInput,
  SupplierOfferImportResult,
} from "@shared/supplier-offer-import";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SupplierChoice } from "./SupplierChoice";
import { dateWindow, offerTypeLabels, panelClass, selectClass } from "./model";
import {
  fileSelectionError,
  OFFER_FILE_ACCEPT,
  readOfferFile,
} from "./offerFiles";
import { sameAdmin, type useOfferActor } from "./useOwnedQuery";

// State belongs to the mounted account workspace, not to its temporarily locked UI.
export function useOfferPreparation(
  actor: ReturnType<typeof useOfferActor>,
  disabled: boolean,
  onReview: (offer: SupplierIncentiveInput, index: number) => void,
  actionLock: { current: boolean }
) {
  const utils = trpc.useUtils();
  const mutation = trpc.supplierIncentives.prepareDrafts.useMutation({
    retry: false,
  });
  // AI preparation retains its original two source kinds. Spreadsheet/manual
  // external-provider support does not grant the model new identity authority.
  const [source, setSource] = useState<SupplierOfferImportInput["source"]>({
    supplierId: null,
    supplierName: "",
    sourceType: "supplier",
  });
  const [verified, setVerified] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [result, setResult] = useState<SupplierOfferImportResult>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [opened, setOpened] = useState(false);
  const lock = actionLock;
  const mounted = useRef(false);
  const live = useRef({ actor: actor.key, allowed: actor.fullAdmin, epoch: 0 });
  if (
    live.current.actor !== actor.key ||
    live.current.allowed !== actor.fullAdmin
  )
    live.current.epoch++;
  live.current.actor = actor.key;
  live.current.allowed = actor.fullAdmin;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      live.current.epoch++;
    };
  }, []);
  const onVerified = useCallback((id: number | null) => setVerified(id), []);
  const busy = pending || mutation.isPending || disabled;
  const prepare = async () => {
    if (!actor.fullAdmin || busy || lock.current) return;
    if (
      source.sourceType === "supplier"
        ? !source.supplierId || verified !== source.supplierId
        : !source.supplierName.trim()
    ) {
      setError(
        "Choose and verify a current supplier, or enter a standalone hotel/group name."
      );
      return;
    }
    if (!text.trim() && !files.length) {
      setError("Paste source text or select source files first.");
      return;
    }
    const fileError = fileSelectionError(files, 2, 8 * 1024 * 1024);
    if (fileError || text.length > 30000) {
      setError(fileError ?? "Source text must be at most 30,000 characters.");
      return;
    }
    lock.current = true;
    setPending(true);
    setError(undefined);
    const mine = { ...live.current };
    const owns = () =>
      mounted.current &&
      live.current.allowed &&
      live.current.actor === mine.actor &&
      live.current.epoch === mine.epoch;
    try {
      const fresh = await utils.client.auth.me.query();
      if (!owns()) return;
      if (!sameAdmin(fresh, actor.user)) {
        setError(
          "Your full administrator session could not be verified. Nothing was submitted; source material and proposals are kept."
        );
        return;
      }
      const encoded = await Promise.all(files.map(readOfferFile));
      if (!owns()) return;
      const proposals = await mutation.mutateAsync({
        source: { ...source, supplierName: source.supplierName.trim() },
        text,
        files: encoded,
      });
      if (!owns()) return;
      setResult(proposals);
    } catch {
      if (owns())
        setError(
          "Draft preparation could not be completed. Source material, existing proposals and editor changes are kept. Nothing was saved or published. Try again only with an explicit Prepare drafts action."
        );
    } finally {
      lock.current = false;
      if (mounted.current) setPending(false);
    }
  };
  return {
    pending,
    dirty: !!text || files.length > 0 || !!result,
    proposalCount: result?.drafts.length ?? 0,
    expand: () => {
      setOpened(true);
      setExpanded(true);
    },
    reviewProposal: (index: number) => {
      const draft = result?.drafts[index];
      if (draft && !busy && !lock.current && actor.fullAdmin)
        onReview({ ...draft.offer, status: "draft" }, index);
    },
    view: (
      <section
        className={panelClass}
        aria-label="Prepare offers from supplier material"
      >
        <h2 className="text-lg font-semibold">
          1. Choose a source — prepare offers from email or files
        </h2>
        <p className="text-sm text-muted-foreground">
          Choose the source explicitly, then paste an email or select images /
          PDF. Preparation makes local proposals only. Review every proposal;
          Save draft and Publish remain separate. Source files are never
          automatically attached to offers.
        </p>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          aria-expanded={expanded}
          onClick={() => {
            setOpened(true);
            setExpanded(value => !value);
          }}
        >
          {expanded
            ? "Hide preparation (keep material)"
            : "Prepare from supplier material"}
        </Button>
        {opened && (
          <div hidden={!expanded}>
            <fieldset
              disabled={busy}
              className="min-w-0 space-y-3 border-0 p-0"
            >
              <legend className="sr-only">Offer preparation source</legend>
              <Label htmlFor="prepare-offer-source">Source type</Label>
              <select
                id="prepare-offer-source"
                className={selectClass}
                value={source.sourceType}
                onChange={event => {
                  setVerified(null);
                  setSource({
                    sourceType:
                      event.target.value === "hotel_group"
                        ? "hotel_group"
                        : "supplier",
                    supplierId: null,
                    supplierName: "",
                  });
                }}
              >
                <option value="supplier">Existing supplier</option>
                <option value="hotel_group">
                  Standalone hotel / group (agent rates only)
                </option>
              </select>
              {source.sourceType === "supplier" ? (
                <SupplierChoice
                  searchId="prepare-supplier-search"
                  actorKey={actor.key}
                  selectedId={source.supplierId}
                  selectedName={source.supplierName}
                  disabled={busy}
                  onVerified={onVerified}
                  onSelect={(supplierId, supplierName) => {
                    setVerified(null);
                    setSource({
                      sourceType: "supplier",
                      supplierId,
                      supplierName,
                    });
                  }}
                />
              ) : (
                <div className="space-y-1">
                  <Label htmlFor="prepare-offer-group">
                    Hotel / group name
                  </Label>
                  <Input
                    id="prepare-offer-group"
                    maxLength={160}
                    value={source.supplierName}
                    onChange={event =>
                      setSource({ ...source, supplierName: event.target.value })
                    }
                  />
                </div>
              )}
              <div className="space-y-1">
                <Label htmlFor="prepare-offer-text">Email / source text</Label>
                <Textarea
                  id="prepare-offer-text"
                  rows={5}
                  maxLength={30000}
                  value={text}
                  onChange={event => setText(event.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  {text.length.toLocaleString()} / 30,000 characters
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="prepare-offer-files">
                  Source images / PDF (not offer attachments)
                </Label>
                <Input
                  id="prepare-offer-files"
                  type="file"
                  multiple
                  accept={OFFER_FILE_ACCEPT}
                  onChange={event => {
                    const selection = Array.from(event.target.files ?? []);
                    const problem = fileSelectionError(
                      selection,
                      2,
                      8 * 1024 * 1024
                    );
                    if (problem) {
                      setError(problem);
                      event.target.value = "";
                      return;
                    }
                    setFiles(selection);
                    setError(undefined);
                  }}
                />
                <p className="text-xs text-muted-foreground">
                  Up to 2 files, 5 MiB each, 8 MiB total; JPEG, PNG, WebP or PDF
                  (up to 8 pages).
                </p>
              </div>
              {files.length > 0 && (
                <ul className="text-sm">
                  {files.map((file, index) => (
                    <li key={`${file.name}:${index}`}>
                      {file.name}{" "}
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() =>
                          setFiles(previous =>
                            previous.filter((_, at) => at !== index)
                          )
                        }
                      >
                        Remove source file
                        <span className="sr-only">: {file.name}</span>
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <Button
                type="button"
                onClick={() => void prepare()}
                disabled={
                  busy ||
                  (source.sourceType === "supplier" &&
                    (!source.supplierId || verified !== source.supplierId))
                }
              >
                {pending ? "Preparing drafts…" : "Prepare drafts"}
              </Button>
            </fieldset>
            {error && <p role="alert">{error}</p>}
            {result && (
              <section
                className="space-y-3"
                aria-label="Prepared offer proposals"
              >
                <h3 className="font-semibold">
                  {result.drafts.length} proposals — review required
                </h3>
                {result.warnings.length > 0 && (
                  <ul
                    aria-label="Preparation warnings"
                    className="list-inside list-disc text-sm"
                  >
                    {result.warnings.map((warning, index) => (
                      <li key={index}>{warning}</li>
                    ))}
                  </ul>
                )}
                {result.drafts.map((draft, index) => (
                  <article
                    key={index}
                    className="space-y-2 rounded-lg border p-3"
                  >
                    <h4 className="break-words font-semibold">
                      {index + 1}. {draft.offer.title}
                    </h4>
                    <p className="text-sm">
                      {offerTypeLabels[draft.offer.offerType]} ·{" "}
                      {draft.offer.supplierName} · Draft only
                    </p>
                    <p className="whitespace-pre-wrap break-words text-sm">
                      {draft.offer.details}
                    </p>
                    <p className="text-xs">
                      Book:{" "}
                      {dateWindow(
                        draft.offer.bookingFrom,
                        draft.offer.bookingUntil
                      )}
                    </p>
                    <p className="text-xs">
                      Travel:{" "}
                      {dateWindow(
                        draft.offer.travelFrom,
                        draft.offer.travelUntil
                      )}
                    </p>
                    {draft.warnings.length > 0 && (
                      <ul
                        className="list-inside list-disc text-sm"
                        aria-label={`Warnings for proposal ${index + 1}`}
                      >
                        {draft.warnings.map((warning, at) => (
                          <li key={at}>{warning}</li>
                        ))}
                      </ul>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        if (!lock.current && actor.fullAdmin)
                          onReview({ ...draft.offer, status: "draft" }, index);
                      }}
                    >
                      Review proposal {index + 1}
                    </Button>
                  </article>
                ))}
                <p className="text-xs text-muted-foreground">
                  No proposals or edits are saved implicitly. Opening Review
                  does not save or publish anything.
                </p>
              </section>
            )}
          </div>
        )}
      </section>
    ),
  };
}
