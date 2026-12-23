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
import {
  dateWindow,
  draftError,
  emptyOffer,
  inputFrom,
  normalizeOffer,
  panelClass,
  supplierPreset,
} from "@/components/supplier-incentives/model";
import {
  sameAdmin,
  useOfferActor,
  useOwnedQuery,
} from "@/components/supplier-incentives/useOwnedQuery";

type Editor = {
  id: string | null;
  offer: SupplierIncentiveInput;
  baseline: string;
  revision: number;
  generation: number;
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
  const [editor, setEditor] = useState<Editor | null>(null);
  const [verifiedSupplier, setVerifiedSupplier] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [uncertain, setUncertain] = useState(false);
  const actionLock = useRef(false);
  const mounted = useRef(false);
  const generation = useRef(0);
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
  const transport = useRef({ utils, save, archive });
  transport.current = { utils, save, archive };
  const dirty = !!editor && JSON.stringify(editor.offer) !== editor.baseline;
  const busy = pending || save.isPending || archive.isPending;
  useEffect(() => {
    if (!dirty && !busy) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, busy]);
  const canLeaveDraft = () =>
    !actionLock.current &&
    !busy &&
    (!dirty ||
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
      offer: draft,
      baseline: JSON.stringify(draft),
      revision: overview.data.revision,
      generation: ++generation.current,
    });
    setVerifiedSupplier(null);
    setActionError(undefined);
    setNotice(undefined);
    setUncertain(false);
  };
  const runAction = async (kind: "save" | "archive") => {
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
    } else {
      if (!editor.id || editor.offer.status === "archived") return;
      if (
        !window.confirm(
          "Archive this saved offer? It will leave the agent page. Unsaved edits are not saved by archiving."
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
          offer: saved,
          baseline: JSON.stringify(saved),
          revision: result.revision,
        });
        setNotice(
          result.offer.status === "published"
            ? "Offer published. It is visible only within its active booking window. No email or supplier account change was made."
            : "Offer saved. Draft and archived offers are private to administrators."
        );
      } else {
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
          offer: saved,
          baseline: dirty ? submittedEditor.baseline : JSON.stringify(saved),
          revision: result.revision,
        });
        setNotice("Saved offer archived. No unsaved text was submitted.");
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
    setEditor({ ...editor, revision: overview.data.revision });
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
  const offers =
    overview.data?.offers.filter(
      offer =>
        (!preset.id || offer.supplierId === preset.id) &&
        (!search ||
          `${offer.title} ${offer.supplierName} ${offer.status}`
            .toLowerCase()
            .includes(search.toLowerCase()))
    ) ?? [];
  return (
    <div className="portal-page min-w-0 space-y-5 p-4 sm:p-6">
      <header className="portal-page-header flex min-w-0 flex-col justify-between gap-4 sm:flex-row">
        <div className="space-y-2">
          <h1 className="text-2xl font-bold">Incentives &amp; Agent Rates</h1>
          <p className="text-sm text-muted-foreground">
            One catalogue for current supplier offers and standalone hotel/group
            agent rates. Create, save, publish or archive only with explicit
            actions.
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
        <Button
          type="button"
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
          disabled={busy || overview.loading}
          onClick={() => void overview.refresh()}
        >
          Refresh overview
        </Button>
        <p className="self-center text-xs text-muted-foreground">
          Refreshing never replaces an unsaved draft.
        </p>
      </div>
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
            <div className="space-y-1">
              <Label htmlFor="admin-catalogue-search">Find saved offers</Label>
              <Input
                id="admin-catalogue-search"
                value={search}
                disabled={busy}
                onChange={event => setSearch(event.target.value)}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Global catalogue revision {overview.data.revision} ·{" "}
              {offers.length} matching saved offers
            </p>
            {offers.length ? (
              <div className="grid min-w-0 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {offers.map(offer => (
                  <article
                    key={offer.id}
                    className="min-w-0 space-y-2 rounded-lg border bg-teal-50/20 p-3"
                  >
                    <OfferBadges offer={offer} admin />
                    <h2 className="break-words font-semibold">{offer.title}</h2>
                    <p className="break-words text-sm">{offer.supplierName}</p>
                    <p className="text-xs text-muted-foreground">
                      Book: {dateWindow(offer.bookingFrom, offer.bookingUntil)}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => openEditor(offer)}
                    >
                      Edit offer<span className="sr-only">: {offer.title}</span>
                    </Button>
                  </article>
                ))}
              </div>
            ) : (
              <p>
                No saved offers match this workspace. Create an offer to start a
                private draft.
              </p>
            )}
          </section>
        )
      )}
      {editor && (
        <section className="min-w-0 space-y-4" aria-label="Offer editor">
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
            (overview.data && editor.revision !== overview.data.revision)) && (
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
              pending={busy}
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
                onClick={() => {
                  if (canLeaveDraft()) {
                    setEditor(null);
                    generation.current++;
                    setActionError(undefined);
                    setNotice(undefined);
                    setUncertain(false);
                  }
                }}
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
        </section>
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
