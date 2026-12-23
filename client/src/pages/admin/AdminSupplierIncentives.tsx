import { useEffect, useRef, useState } from "react";
import type {
  SupplierIncentive,
  SupplierIncentiveInput,
} from "@shared/supplier-incentives";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OfferBadges } from "@/components/supplier-incentives/OfferUi";
import { OfferForm } from "@/components/supplier-incentives/OfferForm";
import { useOfferPreparation } from "@/components/supplier-incentives/PrepareOffers";
import { useAgentRatesImport } from "@/components/supplier-incentives/AgentRatesImport";
import { OfferAttachmentManager } from "@/components/supplier-incentives/OfferAttachmentManager";
import { ShareOffer } from "@/components/supplier-incentives/ShareOffer";
import {
  adminOfferSaveNotice,
  adminOfferState,
  adminOfferStateLabels,
  type AdminOfferState,
} from "@/components/supplier-incentives/adminOfferVisibility";
import { supplierIncentiveLondonDate } from "@shared/supplier-incentives";
import {
  fileSelectionError,
  readOfferFile,
} from "@/components/supplier-incentives/offerFiles";
import {
  dateWindow,
  draftError,
  emptyOffer,
  inputFrom,
  normalizeOffer,
  panelClass,
  selectClass,
  offerTypeLabels,
  supplierPreset,
} from "@/components/supplier-incentives/model";
import {
  sameAdmin,
  useOfferActor,
  useOwnedQuery,
} from "@/components/supplier-incentives/useOwnedQuery";

type Editor = {
  id: string | null;
  savedOffer: SupplierIncentive | null;
  offer: SupplierIncentiveInput;
  baseline: string;
  revision: number;
  generation: number;
  proposalIndex?: number;
};
export default function AdminSupplierIncentives() {
  const actor = useOfferActor();
  // Identity changes unmount private drafts; session locks keep the same draft mounted.
  return (
    <AdminOffersWorkspace
      key={`${actor.user?.id ?? "none"}:${actor.user?.openId ?? ""}:${actor.user?.role ?? ""}`}
      actor={actor}
    />
  );
}
function AdminOffersWorkspace({
  actor,
}: {
  actor: ReturnType<typeof useOfferActor>;
}) {
  const utils = trpc.useUtils();
  const preset = supplierPreset(
    typeof window !== "undefined" ? window.location.search : ""
  );
  const [search, setSearch] = useState("");
  const [offerType, setOfferType] = useState<
    "" | SupplierIncentiveInput["offerType"]
  >("");
  const [dateState, setDateState] = useState<"" | AdminOfferState>("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [showPreparation, setShowPreparation] = useState(false);
  const [workspaceVisible, setWorkspaceVisible] = useState(false);
  const [catalogueOpen, setCatalogueOpen] = useState(true);
  const workspace = useRef<HTMLElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const [verifiedSupplier, setVerifiedSupplier] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [importPending, setImportPending] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [uncertain, setUncertain] = useState(false);
  const [attachmentFile, setAttachmentFile] = useState<File | null>(null);
  const actionLock = useRef(false);
  const mounted = useRef(false);
  const generation = useRef(0);
  // Only deliberate navigation requests focus. Saves, preparation and refreshes never do.
  useEffect(() => {
    if (!focusRequest) return;
    workspace.current?.focus({ preventScroll: true });
    workspace.current?.scrollIntoView({ block: "start" });
  }, [focusRequest]);
  const focusWorkspace = () => setFocusRequest(value => value + 1);
  const live = useRef({
    actor: actor.key,
    allowed: actor.fullAdmin,
    epoch: 0,
    generation: 0,
  });
  if (live.current.actor !== actor.key) live.current.epoch++;
  live.current.actor = actor.key;
  live.current.allowed = actor.fullAdmin;
  live.current.generation = editor?.generation ?? 0;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      live.current.epoch++;
    };
  }, []);
  const overview = useOwnedQuery(
    `${actor.key}:admin-overview`,
    actor.fullAdmin,
    () => utils.client.supplierIncentives.adminOverview.query(undefined),
    "Offer administration could not be loaded. This is not an empty catalogue. Refresh before making changes."
  );
  const currentSupplier = useOwnedQuery(
    `${actor.key}:preset:${preset.id}`,
    actor.fullAdmin && !!preset.id,
    () => utils.client.suppliers.get.query({ id: preset.id! }),
    "The supplier preset could not be verified. It may be inactive or removed; no new linked offer can be created until it is verified."
  );
  const save = trpc.supplierIncentives.save.useMutation({ retry: false });
  const archive = trpc.supplierIncentives.archive.useMutation({ retry: false });
  const upload = trpc.supplierIncentives.uploadAttachment.useMutation({
    retry: false,
  });
  const remove = trpc.supplierIncentives.removeAttachment.useMutation({
    retry: false,
  });
  const transport = useRef({ utils, save, archive, upload, remove });
  transport.current = { utils, save, archive, upload, remove };
  const preparation = useOfferPreparation(
    actor,
    pending ||
      importPending ||
      save.isPending ||
      archive.isPending ||
      upload.isPending ||
      remove.isPending,
    openProposal,
    actionLock
  );
  const agentRatesImport = useAgentRatesImport(
    actor,
    pending ||
      save.isPending ||
      archive.isPending ||
      upload.isPending ||
      remove.isPending ||
      preparation.pending,
    actionLock,
    () => {
      void overview.refresh();
    },
    importPending,
    setImportPending,
    () => {
      setCatalogueOpen(true);
      setWorkspaceVisible(false);
    }
  );
  const dirty = !!editor && JSON.stringify(editor.offer) !== editor.baseline;
  const busy =
    pending ||
    importPending ||
    save.isPending ||
    archive.isPending ||
    upload.isPending ||
    remove.isPending ||
    preparation.pending;
  useEffect(() => {
    if (!dirty && !busy && !preparation.dirty && !attachmentFile) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, busy, preparation.dirty, attachmentFile]);
  const canLeaveDraft = () =>
    !actionLock.current &&
    !busy &&
    ((!dirty && !attachmentFile) ||
      window.confirm(
        "Discard unsaved offer changes? Your draft will be lost."
      ));
  const openEditor = (offer?: SupplierIncentive) => {
    if (
      !actor.fullAdmin ||
      !overview.data ||
      overview.loading ||
      overview.error ||
      !canLeaveDraft()
    )
      return;
    if (
      !offer &&
      (preset.invalid ||
        (preset.id &&
          (!currentSupplier.data ||
            currentSupplier.loading ||
            currentSupplier.error)))
    )
      return;
    const draft = offer
      ? inputFrom(offer)
      : emptyOffer(preset.id, currentSupplier.data?.name ?? "");
    setEditor({
      id: offer?.id ?? null,
      savedOffer: offer ?? null,
      offer: draft,
      baseline: JSON.stringify(draft),
      revision: overview.data.revision,
      generation: ++generation.current,
    });
    setVerifiedSupplier(null);
    setActionError(undefined);
    setNotice(undefined);
    setUncertain(false);
    setAttachmentFile(null);
    setShowPreparation(false);
    setCatalogueOpen(false);
    setWorkspaceVisible(true);
    focusWorkspace();
  };
  function openProposal(offer: SupplierIncentiveInput, proposalIndex: number) {
    if (
      !actor.fullAdmin ||
      !overview.data ||
      overview.loading ||
      overview.error ||
      !canLeaveDraft()
    )
      return;
    const draft = inputFrom({ ...offer, status: "draft" });
    setEditor({
      id: null,
      savedOffer: null,
      offer: draft,
      baseline: "",
      revision: overview.data.revision,
      generation: ++generation.current,
      proposalIndex,
    });
    setVerifiedSupplier(null);
    setAttachmentFile(null);
    setActionError(undefined);
    setUncertain(false);
    setNotice(
      "Prepared proposal opened for review. It has not been saved or published. Edits are not saved implicitly."
    );
    setShowPreparation(false);
    setCatalogueOpen(false);
    setWorkspaceVisible(true);
    focusWorkspace();
  }
  const closeEditor = () => {
    if (!canLeaveDraft()) return;
    setEditor(null);
    generation.current++;
    setActionError(undefined);
    setNotice(undefined);
    setUncertain(false);
    setAttachmentFile(null);
    setShowPreparation(false);
    setCatalogueOpen(true);
    setWorkspaceVisible(false);
    focusWorkspace();
  };
  const runAction = async (
    kind: "save" | "archive" | "upload" | "remove",
    attachmentId?: string
  ) => {
    if (
      !actor.fullAdmin ||
      !editor ||
      actionLock.current ||
      busy ||
      uncertain ||
      overview.loading ||
      overview.error ||
      !overview.data
    )
      return;
    if (editor.savedOffer?.status === "archived") return;
    const offer = normalizeOffer(editor.offer);
    if (kind === "save") {
      const error = draftError(offer);
      if (error) {
        setActionError(error);
        return;
      }
      if (
        offer.sourceType === "supplier" &&
        verifiedSupplier !== offer.supplierId
      ) {
        setActionError("Verify a current active supplier before saving.");
        return;
      }
    } else if (kind === "archive") {
      if (!editor.id || editor.offer.status === "archived") return;
      if (
        !window.confirm(
          "Archive this saved offer? It will leave the agent page. Unsaved edits are not saved by archiving."
        )
      )
        return;
    } else {
      if (!editor.id || !editor.savedOffer) return;
      if (kind === "upload") {
        if (!attachmentFile) return;
        const problem = fileSelectionError([attachmentFile], 1);
        if (problem) {
          setActionError(problem);
          return;
        }
        if ((editor.savedOffer.attachments?.length ?? 0) >= 5) {
          setActionError("This saved offer already has 5 attachments.");
          return;
        }
      } else if (
        !attachmentId ||
        !editor.savedOffer.attachments?.some(
          file => file.id === attachmentId
        ) ||
        !window.confirm(
          "Remove this saved offer attachment? This detaches it from the offer and does not save your unsaved text."
        )
      )
        return;
    }
    actionLock.current = true;
    setPending(true);
    setActionError(undefined);
    setNotice(undefined);
    const mine = { ...live.current };
    const submittedEditor = editor;
    const owns = () =>
      mounted.current &&
      live.current.allowed &&
      live.current.actor === mine.actor &&
      live.current.epoch === mine.epoch &&
      live.current.generation === mine.generation;
    const rejectLateSubmittedResult = () => {
      // The same mounted account may have locked during an already submitted write.
      // Do not adopt its result or silently make a duplicate retry available.
      if (mounted.current && live.current.generation === mine.generation) {
        setUncertain(true);
        setActionError(
          "The session changed while an action was submitted. Its result was not adopted. Your draft is kept; refresh and reconcile the saved offer before another action."
        );
      }
    };
    let submitted = false;
    try {
      const fresh = await transport.current.utils.client.auth.me.query();
      if (!owns()) return;
      if (!sameAdmin(fresh, actor.user)) {
        setActionError(
          "Your full administrator session could not be verified. Nothing was submitted; your draft is kept."
        );
        return;
      }
      submitted = true;
      if (kind === "save") {
        const result = await transport.current.save.mutateAsync({
          expectedRevision: submittedEditor.revision,
          offerId: submittedEditor.id,
          offer,
        });
        if (!owns()) {
          rejectLateSubmittedResult();
          return;
        }
        const saved = inputFrom(result.offer);
        setEditor({
          ...submittedEditor,
          id: result.offer.id,
          savedOffer: result.offer,
          offer: saved,
          baseline: JSON.stringify(saved),
          revision: result.revision,
        });
        setNotice(adminOfferSaveNotice(result.offer));
      } else if (kind === "archive") {
        const result = await transport.current.archive.mutateAsync({
          id: submittedEditor.id!,
          expectedRevision: submittedEditor.revision,
        });
        if (!owns()) {
          rejectLateSubmittedResult();
          return;
        }
        // Do not overwrite unsaved text with an archive result.
        const saved = { ...submittedEditor.offer, status: "archived" as const };
        setEditor({
          ...submittedEditor,
          savedOffer: submittedEditor.savedOffer
            ? { ...submittedEditor.savedOffer, status: "archived" }
            : null,
          offer: saved,
          baseline: dirty ? submittedEditor.baseline : JSON.stringify(saved),
          revision: result.revision,
        });
        setNotice("Saved offer archived. No unsaved text was submitted.");
      } else {
        // Reading a local file is not a submitted write; recheck ownership before storage mutation.
        submitted = false;
        const file =
          kind === "upload" ? await readOfferFile(attachmentFile!) : undefined;
        if (!owns()) return;
        submitted = true;
        const result =
          kind === "upload"
            ? await transport.current.upload.mutateAsync({
                offerId: submittedEditor.id!,
                expectedRevision: submittedEditor.revision,
                file: file!,
              })
            : await transport.current.remove.mutateAsync({
                offerId: submittedEditor.id!,
                attachmentId: attachmentId!,
                expectedRevision: submittedEditor.revision,
              });
        if (!owns()) {
          rejectLateSubmittedResult();
          return;
        }
        // Adopt metadata and revision only. Never overwrite or implicitly save local text.
        setEditor({
          ...submittedEditor,
          savedOffer: result.offer,
          revision: result.revision,
        });
        if (kind === "upload") setAttachmentFile(null);
        setNotice(
          kind === "upload"
            ? "Attachment uploaded to the saved offer. Your unsaved text is unchanged and has not been saved."
            : "Attachment removed from the saved offer. Your unsaved text is unchanged and has not been saved."
        );
      }
      void overview.refresh();
    } catch (error) {
      if (!owns()) {
        if (submitted) rejectLateSubmittedResult();
        return;
      }
      const code =
        error && typeof error === "object" && "data" in error
          ? (error as { data?: { code?: string } }).data?.code
          : undefined;
      if (code === "CONFLICT") {
        setActionError(
          "The catalogue changed before this action could be saved. Your draft is kept. Refresh the overview, compare the saved offer, then explicitly use the current revision if you want to save your draft."
        );
        setUncertain(true);
      } else if (
        submitted &&
        (!code || ["INTERNAL_SERVER_ERROR", "TIMEOUT"].includes(code))
      ) {
        setActionError(
          "The outcome could not be confirmed. Your draft is kept. Do not repeat this action yet: refresh the overview and check the saved offer and history before reconciling."
        );
        setUncertain(true);
      } else
        setActionError(
          submitted
            ? "This action was rejected. Your draft is kept. Check the fields and current authority, then refresh the overview before trying explicitly again."
            : "The current session could not be checked. Nothing was submitted; your draft is kept."
        );
    } finally {
      actionLock.current = false;
      if (mounted.current) setPending(false);
    }
  };
  const reconcile = () => {
    if (
      !editor ||
      busy ||
      actionLock.current ||
      !overview.data ||
      overview.error ||
      overview.loading
    )
      return;
    if (
      !window.confirm(
        "Have you checked the refreshed saved offer and action history? Keep your local draft and use the current catalogue revision? No action will be submitted."
      )
    )
      return;
    const current = editor.id
      ? overview.data.offers.find(offer => offer.id === editor.id)
      : null;
    if (editor.id && !current) {
      setActionError(
        "The saved offer is no longer available. Your local draft is kept; no action was submitted."
      );
      return;
    }
    setEditor({
      ...editor,
      savedOffer: current ?? null,
      revision: overview.data.revision,
    });
    setUncertain(false);
    setActionError(undefined);
    setNotice(
      "Local draft retained with the current revision. Save or publish only if you intend to submit these values."
    );
  };
  if (!actor.fullAdmin)
    return (
      <div className="portal-page p-4 sm:p-6">
        <h1 className="text-2xl font-bold">
          Incentives &amp; Agent Rates administration
        </h1>
        <p role="status" className="mt-4">
          {actor.loading
            ? "Checking administrator access…"
            : "Only an available full human administrator session can manage offers. Any same-account draft is retained while the session is locked. The server independently enforces authority."}
        </p>
      </div>
    );
  const today = supplierIncentiveLondonDate();
  const workspaceOffers =
    overview.data?.offers.filter(
      offer =>
        (!preset.id || offer.supplierId === preset.id) &&
        (!offerType || offer.offerType === offerType) &&
        (!search ||
          `${offer.title} ${offer.supplierName} ${offer.status} ${adminOfferState(offer, today).label}`
            .toLowerCase()
            .includes(search.toLowerCase()))
    ) ?? [];
  const offers = workspaceOffers.filter(
    offer => !dateState || adminOfferState(offer, today).key === dateState
  );
  const stateCounts = (
    Object.keys(adminOfferStateLabels) as AdminOfferState[]
  ).map(key => ({
    key,
    label: adminOfferStateLabels[key],
    count: workspaceOffers.filter(
      offer => adminOfferState(offer, today).key === key
    ).length,
  }));
  return (
    <div className="portal-page min-w-0 space-y-5 p-4 sm:p-6">
      <header className="portal-page-header flex min-w-0 flex-col justify-between gap-4 sm:flex-row">
        <div className="space-y-2">
          <h1 className="text-2xl font-bold">Incentives &amp; Agent Rates</h1>
          <p className="text-sm text-muted-foreground">
            Your saved supplier offers and standalone programmes. Import a
            spreadsheet to add new offers together.
          </p>
        </div>
        <a
          href="/admin/suppliers"
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 text-sm text-teal-800 underline"
        >
          Supplier Management (new tab)
        </a>
      </header>
      {preset.invalid && (
        <p role="alert" className={panelClass}>
          Invalid supplierId preset. Use one positive whole-number supplier ID.
          Existing offers are shown, but preset creation is disabled.
        </p>
      )}
      {preset.id && (
        <div className={panelClass}>
          {currentSupplier.loading ? (
            <p role="status">Verifying supplier preset…</p>
          ) : currentSupplier.error ? (
            <p role="alert">{currentSupplier.error}</p>
          ) : (
            <p>
              Supplier workspace: <strong>{currentSupplier.data?.name}</strong>{" "}
              (ID {preset.id})
            </p>
          )}
          <a
            className="text-sm text-teal-800 underline"
            href="/admin/supplier-incentives"
            target="_blank"
            rel="noopener noreferrer"
          >
            Open all offers in a new tab
          </a>
        </div>
      )}
      <div className="flex min-w-0 flex-wrap gap-3">
        {agentRatesImport.view}
        <Button
          type="button"
          variant="outline"
          onClick={() => openEditor()}
          disabled={
            busy ||
            overview.loading ||
            !!overview.error ||
            !overview.data ||
            preset.invalid ||
            (!!preset.id &&
              (currentSupplier.loading ||
                !!currentSupplier.error ||
                !currentSupplier.data))
          }
        >
          Create offer
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => {
            if (actionLock.current) return;
            setShowPreparation(true);
            setWorkspaceVisible(true);
            preparation.expand();
            focusWorkspace();
          }}
        >
          Prepare from email / PDF
        </Button>
        {editor && !workspaceVisible && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (actionLock.current) return;
              setShowPreparation(false);
              setWorkspaceVisible(true);
              focusWorkspace();
            }}
          >
            Continue editing offer
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          disabled={busy || overview.loading}
          onClick={() => void overview.refresh()}
        >
          Refresh overview
        </Button>
        <p className="self-center text-xs text-muted-foreground">
          Refreshing never replaces an unsaved draft.
        </p>
      </div>
      <section
        ref={workspace}
        tabIndex={-1}
        aria-label="Offer workspace"
        hidden={!workspaceVisible}
        className="min-w-0 space-y-4 scroll-mt-6 focus:outline-none"
      >
        {editor && (
          <nav
            aria-label="Offer review navigation"
            className="flex flex-wrap gap-3"
          >
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setShowPreparation(value => !value);
                preparation.expand();
                focusWorkspace();
              }}
            >
              {showPreparation
                ? "Continue reviewing offer"
                : preparation.proposalCount
                  ? "Back to prepared proposals"
                  : "Show source material"}
            </Button>
            {editor.proposalIndex !== undefined &&
              editor.proposalIndex + 1 < preparation.proposalCount && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    preparation.reviewProposal(editor.proposalIndex! + 1)
                  }
                >
                  Review next proposal
                </Button>
              )}
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={closeEditor}
            >
              Return to saved list
            </Button>
          </nav>
        )}
        <div hidden={!showPreparation}>
          {!editor && (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                if (!actionLock.current) {
                  setShowPreparation(false);
                  setWorkspaceVisible(false);
                }
              }}
            >
              Close preparation — keep material
            </Button>
          )}
          {preparation.view}
        </div>
        {editor && (
          <section
            className="min-w-0 space-y-4"
            aria-label="Offer editor"
            hidden={showPreparation}
          >
            <header className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-xl font-semibold">
                {editor.id ? "Edit offer" : "New offer"}
              </h2>
              <p className="text-xs text-muted-foreground">
                Draft revision {editor.revision}
              </p>
            </header>
            {actionError && (
              <p
                role="alert"
                className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm"
              >
                {actionError}
              </p>
            )}
            {notice && (
              <p
                role="status"
                className="rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm"
              >
                {notice}
              </p>
            )}
            {overview.data && editor.revision !== overview.data.revision && (
              <p role="status" className="text-sm">
                The overview is at a different revision. Your draft has not been
                changed. Compare before explicitly updating its revision.
              </p>
            )}
            {(uncertain ||
              (overview.data &&
                editor.revision !== overview.data.revision)) && (
              <Button
                type="button"
                variant="outline"
                disabled={busy || overview.loading || !!overview.error}
                onClick={reconcile}
              >
                Keep draft &amp; use current revision
              </Button>
            )}
            <form
              onSubmit={event => {
                event.preventDefault();
                void runAction("save");
              }}
            >
              <OfferForm
                key={editor.generation}
                offer={editor.offer}
                actorKey={actor.key}
                pending={busy || editor.savedOffer?.status === "archived"}
                onSupplierVerified={setVerifiedSupplier}
                onChange={offer => {
                  if (!actionLock.current)
                    setEditor(previous =>
                      previous ? { ...previous, offer } : previous
                    );
                }}
              />
              <div className="sticky bottom-0 mt-4 flex min-w-0 flex-wrap items-center gap-3 rounded-xl border bg-card p-4">
                <p
                  role="status"
                  className="mr-auto text-sm text-muted-foreground"
                >
                  {busy
                    ? "Action in progress… Please wait."
                    : dirty
                      ? "Unsaved offer changes"
                      : "No unsaved offer changes"}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={closeEditor}
                >
                  Cancel editing
                </Button>
                {editor.id && editor.offer.status !== "archived" && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={
                      busy || uncertain || overview.loading || !!overview.error
                    }
                    onClick={() => void runAction("archive")}
                  >
                    Archive saved offer
                  </Button>
                )}
                <Button
                  type="submit"
                  disabled={
                    busy ||
                    uncertain ||
                    editor.savedOffer?.status === "archived" ||
                    overview.loading ||
                    !!overview.error ||
                    (editor.offer.sourceType === "supplier" &&
                      verifiedSupplier !== editor.offer.supplierId)
                  }
                >
                  {busy
                    ? "Saving…"
                    : editor.offer.status === "published"
                      ? "Publish offer"
                      : editor.offer.status === "draft"
                        ? "Save draft"
                        : "Save offer"}
                </Button>
              </div>
            </form>
            <div className="space-y-1">
              <h3 className="font-semibold">
                Optional — files &amp; community share
              </h3>
              <p className="text-sm text-muted-foreground">
                Save this offer first. Attachments and sharing use the saved
                offer only; neither saves local edits. You can also review the
                next proposal or return to the list.
              </p>
            </div>
            <OfferAttachmentManager
              key={editor.generation}
              offer={editor.savedOffer}
              file={attachmentFile}
              disabled={
                busy || uncertain || overview.loading || !!overview.error
              }
              onSelect={file => {
                if (actionLock.current) return;
                const problem = file ? fileSelectionError([file], 1) : null;
                if (problem) {
                  setActionError(problem);
                  return;
                }
                setAttachmentFile(file);
              }}
              onUpload={() => void runAction("upload")}
              onRemove={id => void runAction("remove", id)}
            />
            {editor.savedOffer?.status === "published" && (
              <ShareOffer
                key={`${actor.key}:${editor.generation}:${editor.savedOffer.updatedAt}`}
                offer={editor.savedOffer}
                disabled={
                  busy || uncertain || overview.loading || !!overview.error
                }
              />
            )}
          </section>
        )}
      </section>
      {overview.loading ? (
        <p role="status" className={panelClass}>
          Loading offer administration…
        </p>
      ) : overview.error ? (
        <p role="alert" className={panelClass}>
          {overview.error}
        </p>
      ) : (
        overview.data && (
          <section className={panelClass} aria-label="Saved offer catalogue">
            <h2 className="text-lg font-semibold">Saved offer catalogue</h2>
            <p className="text-sm text-muted-foreground">
              Published offers, including upcoming offers, are visible to
              eligible agents. Drafts stay private. Booking dates and supplier
              access still apply.
            </p>
            <p className="text-sm">
              {
                workspaceOffers.filter(offer => offer.status === "published")
                  .length
              }{" "}
              published
              {" · "}
              {stateCounts.find(state => state.key === "live")!.count} in a live
              booking window
              {" · "}
              {stateCounts.find(state => state.key === "scheduled")!.count}{" "}
              scheduled for later
            </p>
            <dl
              aria-label="Booking-date status counts"
              className="flex flex-wrap gap-4 text-sm"
            >
              {stateCounts.map(state => (
                <div key={state.key}>
                  <dt>{state.label}</dt>
                  <dd className="font-semibold">{state.count}</dd>
                </div>
              ))}
            </dl>
            <details
              open={catalogueOpen}
              onToggle={event => setCatalogueOpen(event.currentTarget.open)}
            >
              <summary className="cursor-pointer font-semibold">
                Browse / filter saved offers
              </summary>
              <div className="mt-4 space-y-4">
                <div className="space-y-1">
                  <Label htmlFor="admin-catalogue-search">
                    Find saved offers
                  </Label>
                  <Input
                    id="admin-catalogue-search"
                    value={search}
                    disabled={busy}
                    onChange={event => setSearch(event.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="admin-catalogue-type">Saved offer type</Label>
                  <select
                    id="admin-catalogue-type"
                    className={selectClass}
                    value={offerType}
                    disabled={busy}
                    onChange={event =>
                      setOfferType(event.target.value as typeof offerType)
                    }
                  >
                    <option value="">All offer types</option>
                    {Object.entries(offerTypeLabels).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="admin-catalogue-status">
                    Booking-date status
                  </Label>
                  <select
                    id="admin-catalogue-status"
                    className={selectClass}
                    value={dateState}
                    disabled={busy}
                    onChange={event =>
                      setDateState(event.target.value as typeof dateState)
                    }
                  >
                    <option value="">All booking-date statuses</option>
                    {stateCounts.map(state => (
                      <option key={state.key} value={state.key}>
                        {state.label} ({state.count})
                      </option>
                    ))}
                  </select>
                </div>
                <p className="text-xs text-muted-foreground">
                  {offers.length} matching saved offers
                </p>
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer">
                    Catalogue details
                  </summary>
                  <p>
                    Global catalogue revision {overview.data.revision}. Date
                    labels use the booking window as of {today} (Europe/London),
                    not travel dates. Published does not always mean the booking
                    window has started.
                  </p>
                </details>
                {offers.length ? (
                  <div className="grid min-w-0 gap-3 md:grid-cols-2 xl:grid-cols-3">
                    {offers.map(offer => (
                      <article
                        key={offer.id}
                        className="min-w-0 space-y-2 rounded-lg border bg-teal-50/20 p-3"
                      >
                        <OfferBadges offer={offer} />
                        <p className="text-sm font-medium text-teal-900">
                          {adminOfferState(offer, today).label}
                        </p>
                        <h2 className="break-words font-semibold">
                          {offer.title}
                        </h2>
                        <p className="break-words text-sm">
                          {offer.supplierName}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Book:{" "}
                          {dateWindow(offer.bookingFrom, offer.bookingUntil)}
                        </p>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={busy}
                          onClick={() => openEditor(offer)}
                        >
                          Edit offer
                          <span className="sr-only">: {offer.title}</span>
                        </Button>
                      </article>
                    ))}
                  </div>
                ) : (
                  <p>
                    No saved offers match this workspace. Create an offer to
                    start a private draft.
                  </p>
                )}
              </div>
            </details>
          </section>
        )
      )}
      {overview.data && (
        <details className={panelClass}>
          <summary className="cursor-pointer font-semibold">
            Recent offer action history
          </summary>
          <p className="text-xs text-muted-foreground">
            Most recent 100 actions; server audit remains authoritative.
          </p>
          {overview.data.history.length ? (
            <ul className="space-y-2 text-xs">
              {overview.data.history
                .slice(-100)
                .reverse()
                .map(item => (
                  <li key={item.id} className="break-words">
                    {item.action} · offer{" "}
                    {overview.data!.offers.find(
                      offer => offer.id === item.offerId
                    )?.title ?? item.offerId}{" "}
                    · administrator {item.actorId} ·{" "}
                    {new Date(item.at).toLocaleString("en-GB", {
                      timeZone: "Europe/London",
                    })}
                  </li>
                ))}
            </ul>
          ) : (
            <p className="text-sm">No offer actions recorded.</p>
          )}
        </details>
      )}
    </div>
  );
}
