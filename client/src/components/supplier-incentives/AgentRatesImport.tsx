import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import type {
  AgentRateImportPreparation,
  AgentRateImportRow,
  PrepareAgentRatesImportInput,
} from "@shared/agent-rates-import";
import {
  AGENT_RATES_MAX_FILE_BYTES,
  importAgentRatesInputSchema,
} from "@shared/agent-rates-import";
import type { SupplierIncentiveInput } from "@shared/supplier-incentives";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OfferForm } from "./OfferForm";
import { panelClass, selectClass } from "./model";
import { sameAdmin, type useOfferActor } from "./useOwnedQuery";

type Proposal = AgentRateImportRow & {
  selected: boolean;
  reviewed: boolean;
  providerName: string;
};
type Review = Omit<AgentRateImportPreparation, "rows"> & { rows: Proposal[] };
type State = {
  opened: boolean;
  expanded: boolean;
  file: File | null;
  review?: Review;
  active?: string;
  page: number;
  uncertain: boolean;
  error?: string;
  notice?: string;
};
type Actor = ReturnType<typeof useOfferActor>;
type Lock = { current: boolean };
const PAGE_SIZE = 8;
const initialState = (): State => ({
  opened: false,
  expanded: false,
  file: null,
  page: 1,
  uncertain: false,
});

// The hook belongs to the account workspace. Controls may unmount on a session
// lock, but private proposals stay in memory and never enter browser storage.
export function useAgentRatesImport(
  actor: Actor,
  disabled: boolean,
  actionLock: Lock,
  onImported: () => void,
  pending: boolean,
  setPending: Dispatch<SetStateAction<boolean>>
) {
  const [state, setState] = useState<State>(initialState);
  const live = useRef({
    actor: actor.key,
    allowed: actor.fullAdmin,
    epoch: 0,
    mounted: false,
  });
  if (
    live.current.actor !== actor.key ||
    live.current.allowed !== actor.fullAdmin
  )
    live.current.epoch++;
  live.current.actor = actor.key;
  live.current.allowed = actor.fullAdmin;
  useEffect(() => {
    live.current.mounted = true;
    return () => {
      live.current.mounted = false;
      live.current.epoch++;
    };
  }, []);
  const dirty =
    !!state.file || !!state.review?.rows.some(row => !row.duplicateOfferId);
  useEffect(() => {
    if (!dirty && !pending) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, pending]);
  return {
    pending,
    dirty,
    view: actor.fullAdmin ? (
      <section className={panelClass} aria-label="Import agent rates">
        <h2 className="text-lg font-semibold">Import agent rates</h2>
        <p className="text-sm text-muted-foreground">
          Review a supplied list or XLSX / CSV without saving. Suggested matches
          are not contracts; external providers remain Not directly contracted
          with JLT unless you explicitly choose an existing supplier.
        </p>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || pending}
          aria-expanded={state.expanded}
          onClick={() => {
            if (!actionLock.current)
              setState(previous => ({
                ...previous,
                opened: true,
                expanded: !previous.expanded,
              }));
          }}
        >
          {state.expanded
            ? "Hide import (keep proposals)"
            : "Import agent rates"}
        </Button>
        {state.opened && (
          <div hidden={!state.expanded}>
            <AgentRatesImport
              actor={actor}
              state={state}
              setState={setState}
              pending={pending}
              setPending={setPending}
              disabled={disabled}
              actionLock={actionLock}
              live={live}
              onImported={onImported}
            />
          </div>
        )}
      </section>
    ) : null,
  };
}

function fileProblem(file: File): string | null {
  if (
    !/\.(xlsx|csv)$/i.test(file.name) ||
    file.name.length > 120 ||
    /[/\\\u0000-\u001f]/.test(file.name)
  )
    return "Choose an XLSX or CSV file with a safe filename (up to 120 characters).";
  if (!file.size || file.size > AGENT_RATES_MAX_FILE_BYTES)
    return "Choose a non-empty spreadsheet of at most 2 MiB.";
  return null;
}
function encode(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reader.onabort = () =>
      reject(new Error("File could not be read."));
    reader.onload = () => {
      if (typeof reader.result !== "string" || !reader.result.includes(","))
        reject(new Error("File could not be read."));
      else resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}
function errorCode(error: unknown) {
  return error && typeof error === "object" && "data" in error
    ? (error as { data?: { code?: string } }).data?.code
    : undefined;
}

function preparationError(error: unknown): string {
  const retained =
    "Your existing file, proposals and edits are kept. Nothing was saved or published.";
  switch (errorCode(error)) {
    case "BAD_REQUEST":
      return `Check the supported spreadsheet format: original four-column XLSX / CSV or the exact 15-column benefits directory CSV, at most 2 MiB and 100 data rows. ${retained}`;
    case "PRECONDITION_FAILED":
      return `The complete active supplier directory and catalogue could not be verified. Ask an administrator to check directory/catalogue availability before explicitly trying again. ${retained}`;
    case "UNAUTHORIZED":
    case "FORBIDDEN":
      return `Your full administrator session could not be verified. Check your administrator session before explicitly trying again. ${retained}`;
    case "NOT_FOUND":
    case "METHOD_NOT_SUPPORTED":
      return `The import action may be unavailable in this Portal version. Protect your local work before refreshing to the current version. ${retained}`;
    case "INTERNAL_SERVER_ERROR":
      return `The import preparation service could not complete the request. Ask an administrator to check the preparation service before explicitly trying again. ${retained}`;
    default:
      return "Import preparation could not be completed. Your existing file, proposals and edits are kept. Nothing was saved or published.";
  }
}

// Mounted only after an explicit open. Old workspace transports need no import
// endpoints until this independent workflow is requested.
export function AgentRatesImport({
  actor,
  state,
  setState,
  pending,
  setPending,
  disabled,
  actionLock,
  live,
  onImported,
}: {
  actor: Actor;
  state: State;
  setState: Dispatch<SetStateAction<State>>;
  pending: boolean;
  setPending: Dispatch<SetStateAction<boolean>>;
  disabled: boolean;
  actionLock: Lock;
  live: RefObject<{
    actor: string;
    allowed: boolean;
    epoch: number;
    mounted: boolean;
  }>;
  onImported: () => void;
}) {
  const utils = trpc.useUtils();
  const prepare = trpc.supplierIncentives.prepareAgentRatesImport.useMutation({
    retry: false,
  });
  const save = trpc.supplierIncentives.importAgentRates.useMutation({
    retry: false,
  });
  const busy = disabled || pending || prepare.isPending || save.isPending;
  const patch = (value: Partial<State>) =>
    setState(previous => ({ ...previous, ...value }));
  const review = state.review;
  const active = review?.rows.find(row => row.sourceKey === state.active);
  const selected =
    review?.rows.filter(row => row.selected && !row.duplicateOfferId) ?? [];
  const updateRow = (
    sourceKey: string,
    update: (row: Proposal) => Proposal
  ) => {
    if (actionLock.current || busy || !actor.fullAdmin) return;
    setState(previous =>
      previous.review
        ? {
            ...previous,
            review: {
              ...previous.review,
              rows: previous.review.rows.map(row =>
                row.sourceKey === sourceKey ? update(row) : row
              ),
            },
          }
        : previous
    );
  };
  const begin = () => {
    if (busy || actionLock.current || !actor.fullAdmin) return null;
    actionLock.current = true;
    setPending(true);
    patch({ error: undefined, notice: undefined });
    const mine = { ...live.current };
    return () =>
      live.current.mounted &&
      live.current.allowed &&
      live.current.actor === mine.actor &&
      live.current.epoch === mine.epoch;
  };
  const finish = () => {
    actionLock.current = false;
    if (live.current.mounted) setPending(false);
  };
  const authorize = async (owns: () => boolean) => {
    const fresh = await utils.client.auth.me.query();
    if (!owns()) return false;
    if (!sameAdmin(fresh, actor.user)) {
      patch({
        error:
          "Your full administrator session could not be verified. Nothing was submitted; local proposals are kept.",
      });
      return false;
    }
    return true;
  };
  const load = async (source: "supplied" | "benefits" | "upload") => {
    if (state.uncertain) return;
    if (source === "upload" && !state.file) {
      patch({ error: "Select an XLSX or CSV file first." });
      return;
    }
    const problem =
      state.file && source === "upload" ? fileProblem(state.file) : null;
    if (problem) {
      patch({ error: problem });
      return;
    }
    if (
      review &&
      !window.confirm(
        "Replace the current import proposals and their edits? The separate offer editor and AI proposals will be kept."
      )
    )
      return;
    const owns = begin();
    if (!owns) return;
    try {
      // File processing is local; authority is rechecked immediately before RPC.
      const input: PrepareAgentRatesImportInput =
        source !== "upload"
          ? { source }
          : {
              source,
              file: {
                fileName: state.file!.name,
                base64: await encode(state.file!),
              },
            };
      if (!owns() || !(await authorize(owns))) return;
      const result = await prepare.mutateAsync(input);
      if (!owns()) return;
      const seen = new Set<string>();
      const rows = result.rows.filter(row => {
        if (seen.has(row.sourceKey)) return false;
        seen.add(row.sourceKey);
        return true;
      });
      patch({
        review: {
          ...result,
          omitted: result.omitted + result.rows.length - rows.length,
          rows: rows.map(row => ({
            ...row,
            providerName: row.offer.supplierName,
            offer: {
              ...row.offer,
              destinations: [...row.offer.destinations],
              status: "draft",
            },
            selected: false,
            reviewed: false,
          })),
        },
        active: undefined,
        page: 1,
        uncertain: false,
        notice:
          "Proposals loaded. Nothing has been saved or published. Repeated source rows are excluded. Select rows and review each before publication.",
      });
    } catch (error) {
      if (owns())
        patch({
          error: preparationError(error),
        });
    } finally {
      finish();
    }
  };
  const submit = async (status: "draft" | "published") => {
    if (!review || state.uncertain || !selected.length) return;
    if (status === "published" && selected.some(row => !row.reviewed)) {
      patch({
        error: "Individually review every selected row before publishing.",
      });
      return;
    }
    const parsed = importAgentRatesInputSchema.safeParse({
      expectedRevision: review.revision,
      entries: selected.map(row => ({
        sourceKey: row.sourceKey,
        reviewed: row.reviewed,
        offer: { ...row.offer, status },
      })),
    });
    if (!parsed.success) {
      patch({
        error:
          "Check every selected row: import only incentives or agent rates, with valid source, dates and website. Publishing requires details, eligibility and access instructions.",
      });
      return;
    }
    if (
      status === "published" &&
      !window.confirm(
        `Publish ${selected.length} individually reviewed ${selected.every(row => row.offer.offerType === "agent_rate") ? "agent rate" : "offer"}${selected.length === 1 ? "" : "s"}? Published upcoming entries are already visible to eligible agents.`
      )
    )
      return;
    const owns = begin();
    if (!owns) return;
    let submitted = false;
    const uncertain = () => {
      if (live.current.mounted)
        patch({
          uncertain: true,
          error:
            "The import outcome is unconfirmed. Local proposals are kept. Reconcile saved imports before another write; do not repeat the import yet.",
        });
    };
    try {
      if (!(await authorize(owns))) return;
      submitted = true;
      const result = await save.mutateAsync(parsed.data);
      if (!owns()) {
        uncertain();
        return;
      }
      const saved = new Map(
        result.offers.map(offer => [offer.importSourceKey, offer.id])
      );
      // Successful writes are never offered for resubmission, even if a response
      // unexpectedly lacks source-key metadata. A fresh read can reconcile it.
      patch({
        review: {
          ...review,
          revision: result.revision,
          rows: review.rows.map(row =>
            selected.some(item => item.sourceKey === row.sourceKey)
              ? {
                  ...row,
                  selected: false,
                  duplicateOfferId: saved.get(row.sourceKey) ?? "saved",
                }
              : row
          ),
        },
        notice: `${result.offers.length} ${selected.every(row => row.offer.offerType === "agent_rate") ? "agent rate" : "offer"}${result.offers.length === 1 ? "" : "s"} saved as ${status === "draft" ? "private drafts" : "published offers"}. No attachments or Community posts were created.`,
      });
      onImported();
    } catch (error) {
      if (!owns()) {
        if (submitted) uncertain();
        return;
      }
      const code = errorCode(error);
      if (
        submitted &&
        (!code ||
          ["CONFLICT", "INTERNAL_SERVER_ERROR", "TIMEOUT"].includes(code))
      ) {
        uncertain();
      } else
        patch({
          error: submitted
            ? "The import was rejected. Local proposals are kept; check every selected row and your current authority before explicitly trying again."
            : "The current session could not be checked. Nothing was submitted; local proposals are kept.",
        });
    } finally {
      finish();
    }
  };
  const reconcile = async () => {
    if (!review) return;
    const owns = begin();
    if (!owns) return;
    try {
      if (!(await authorize(owns))) return;
      const current =
        await utils.client.supplierIncentives.adminOverview.query(undefined);
      if (!owns()) return;
      const saved = new Map(
        current.offers
          .filter(offer => offer.importSourceKey)
          .map(offer => [offer.importSourceKey, offer.id])
      );
      if (
        !window.confirm(
          "The saved catalogue has been freshly read. Retain your local edits, exclude rows already saved by this import, and use its current revision? No write will be submitted."
        )
      )
        return;
      patch({
        review: {
          ...review,
          revision: current.revision,
          rows: review.rows.map(row =>
            saved.has(row.sourceKey)
              ? {
                  ...row,
                  selected: false,
                  duplicateOfferId: saved.get(row.sourceKey),
                }
              : row
          ),
        },
        uncertain: false,
        error: undefined,
        notice:
          "Fresh saved catalogue reconciled. Local edits are retained; already imported rows are excluded. Inspect saved offers and history before any explicit further import.",
      });
      onImported();
    } catch {
      if (owns())
        patch({
          error:
            "The saved catalogue could not be read. Local proposals are kept. Reconciliation is still required before another import.",
        });
    } finally {
      finish();
    }
  };
  return (
    <div className="mt-4 min-w-0 space-y-4">
      <fieldset
        disabled={busy || state.uncertain}
        className="space-y-3 border-0 p-0"
      >
        <legend className="sr-only">Spreadsheet source</legend>
        <Button type="button" onClick={() => void load("supplied")}>
          Load supplied list (58 entries)
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => void load("benefits")}
        >
          Load benefits directory (63 entries)
        </Button>
        <div className="space-y-1">
          <Label htmlFor="agent-rates-file">
            XLSX / CSV source (not an offer attachment)
          </Label>
          <Input
            id="agent-rates-file"
            type="file"
            accept=".xlsx,.csv"
            onChange={event => {
              if (actionLock.current) return;
              const file = event.target.files?.[0] ?? null;
              const problem = file ? fileProblem(file) : null;
              if (problem) {
                patch({ error: problem });
                event.target.value = "";
                return;
              }
              patch({ file, error: undefined });
            }}
          />
          {state.file && (
            <p className="text-sm">Selected source: {state.file.name}</p>
          )}
          <p className="text-xs text-muted-foreground">
            One file, at most 2 MiB and 100 data rows. Approved headers: Hotel
            Group / Company | Website | Action | Agent Rates. Parsing is
            server-side; source files are not stored or attached.
          </p>
          <p className="text-xs text-muted-foreground">
            Benefits directory CSV also accepts these exact 15 headers in this
            order: Category | Supplier | Programme_or_Benefit | Programme_Status
            | Benefit_Type | What_Agents_Get | How_to_Qualify |
            How_to_Claim_or_Use | Accreditation_or_Eligibility |
            UK_Agency_Relevance | Expiry_or_Review_Point | Source_URL |
            Source_Quality | Last_Checked | Notes. This directory format is CSV
            only; the original four-column format supports XLSX and CSV.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={!state.file}
          onClick={() => void load("upload")}
        >
          Prepare spreadsheet proposals
        </Button>
      </fieldset>
      {pending && <p role="status">Import action in progress… Please wait.</p>}
      {state.error && (
        <p
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm"
        >
          {state.error}
        </p>
      )}
      {state.notice && (
        <p role="status" className="text-sm">
          {state.notice}
        </p>
      )}
      {review && (
        <>
          <div className="space-y-2">
            <h3 className="font-semibold">
              {review.sourceLabel} — {review.rows.length} proposals
            </h3>
            <p className="text-sm">
              {selected.length} selected ·{" "}
              {
                review.rows.filter(row => row.reviewed && !row.duplicateOfferId)
                  .length
              }{" "}
              reviewed ·{" "}
              {review.rows.filter(row => row.duplicateOfferId).length} already
              saved / duplicate · {review.omitted} omitted · revision{" "}
              {review.revision}
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void reconcile()}
            >
              Reconcile saved imports (keep edits)
            </Button>
            {state.uncertain && (
              <p className="text-sm">
                Saving and source replacement are blocked until a fresh
                reconciliation succeeds.
              </p>
            )}
          </div>
          <ul aria-label="Agent rate proposals" className="space-y-2">
            {review.rows
              .slice((state.page - 1) * PAGE_SIZE, state.page * PAGE_SIZE)
              .map(row => (
                <li
                  key={row.sourceKey}
                  className="flex min-w-0 flex-wrap items-center gap-3 rounded-lg border p-3"
                >
                  <label className="flex min-w-0 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      disabled={busy || !!row.duplicateOfferId}
                      checked={row.selected}
                      aria-label={`Select row ${row.rowNumber}: ${row.company}`}
                      onChange={event =>
                        updateRow(row.sourceKey, previous => ({
                          ...previous,
                          selected: event.target.checked,
                        }))
                      }
                    />
                    <span className="break-words">
                      Row {row.rowNumber}: {row.company} — {row.offer.title}
                    </span>
                  </label>
                  <span className="text-xs">
                    {row.duplicateOfferId
                      ? "Already saved / duplicate — excluded"
                      : row.reviewed
                        ? "Reviewed"
                        : "Review required"}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    aria-pressed={state.active === row.sourceKey}
                    onClick={() => {
                      if (!actionLock.current) patch({ active: row.sourceKey });
                    }}
                  >
                    Review row {row.rowNumber}
                  </Button>
                </li>
              ))}
          </ul>
          <nav
            aria-label="Import proposal pages"
            className="flex flex-wrap items-center gap-3"
          >
            <Button
              type="button"
              variant="outline"
              disabled={busy || state.page <= 1}
              onClick={() => patch({ page: state.page - 1 })}
            >
              Previous import rows
            </Button>
            <span className="text-sm">
              Page {state.page} of{" "}
              {Math.max(1, Math.ceil(review.rows.length / PAGE_SIZE))}
            </span>
            <Button
              type="button"
              variant="outline"
              disabled={busy || state.page * PAGE_SIZE >= review.rows.length}
              onClick={() => patch({ page: state.page + 1 })}
            >
              Next import rows
            </Button>
          </nav>
          {active && (
            <section
              aria-label="Review selected import row"
              className="min-w-0 space-y-3 rounded-xl border p-4"
            >
              <h3 className="font-semibold">
                Review row {active.rowNumber}: {active.company}
              </h3>
              {active.warnings.length > 0 && (
                <ul
                  aria-label="Import row warnings"
                  className="list-inside list-disc text-sm"
                >
                  {active.warnings.map((warning, index) => (
                    <li key={index}>{warning}</li>
                  ))}
                </ul>
              )}
              <p className="text-sm">
                Suggestions never link automatically. Keep an external provider
                or explicitly choose an active supplier. Review category,
                eligibility, access and dates; source claims are not
                independently verified.
              </p>
              <Label htmlFor="agent-rates-match">
                Supplier match for this row
              </Label>
              <select
                id="agent-rates-match"
                className={selectClass}
                disabled={busy || !!active.duplicateOfferId}
                value={
                  active.offer.sourceType === "supplier"
                    ? String(active.offer.supplierId ?? "")
                    : "external"
                }
                onChange={event => {
                  const supplier = review.suppliers.find(
                    item => item.id === Number(event.target.value)
                  );
                  updateRow(active.sourceKey, row => ({
                    ...row,
                    reviewed: false,
                    offer: supplier
                      ? {
                          ...row.offer,
                          sourceType: "supplier",
                          supplierId: supplier.id,
                          supplierName: supplier.name,
                          sustainabilityRating: null,
                        }
                      : {
                          ...row.offer,
                          sourceType: "external_provider",
                          supplierId: null,
                          supplierName: row.providerName,
                          sustainabilityRating: null,
                        },
                  }));
                }}
              >
                <option value="external">
                  External provider — Not directly contracted with JLT
                </option>
                {review.suppliers.map(supplier => (
                  <option key={supplier.id} value={supplier.id}>
                    {supplier.name}
                    {active.suggestions.some(
                      suggestion => suggestion.id === supplier.id
                    )
                      ? " (suggested)"
                      : ""}
                  </option>
                ))}
              </select>
              {!!active.suggestions.length && (
                <ul aria-label="Suggested supplier matches" className="text-sm">
                  {active.suggestions.map(suggestion => (
                    <li key={suggestion.id}>
                      {suggestion.name}:{" "}
                      {suggestion.reason === "exact_name"
                        ? "exact name"
                        : suggestion.reason === "same_domain"
                          ? "same website domain"
                          : "similar name"}{" "}
                      — explicit choice required
                    </li>
                  ))}
                </ul>
              )}
              <OfferForm
                key={active.sourceKey}
                offer={active.offer}
                actorKey={actor.key}
                idPrefix="agent-rates-import"
                supplierChoices={review.suppliers}
                pending={busy || !!active.duplicateOfferId}
                onSupplierVerified={() => {}}
                onChange={(offer: SupplierIncentiveInput) =>
                  updateRow(active.sourceKey, row => ({
                    ...row,
                    offer,
                    reviewed: false,
                  }))
                }
              />
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  disabled={busy || !!active.duplicateOfferId}
                  checked={active.reviewed}
                  onChange={event =>
                    updateRow(active.sourceKey, row => ({
                      ...row,
                      reviewed: event.target.checked,
                    }))
                  }
                />
                I have individually reviewed this row’s provider choice,
                category, eligibility, access and dates. Any edit clears this
                confirmation.
              </label>
            </section>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              disabled={busy || state.uncertain || !selected.length}
              onClick={() => void submit("draft")}
            >
              Save selected as drafts ({selected.length})
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={
                busy ||
                state.uncertain ||
                !selected.length ||
                selected.some(row => !row.reviewed)
              }
              onClick={() => void submit("published")}
            >
              Publish selected reviewed rows ({selected.length})
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Draft saves remain private, regardless of the row status selector.
            Publication uses a separate explicit action and requires each
            selected row’s review confirmation. No automatic retry, supplier
            creation, attachment or Community share.
          </p>
        </>
      )}
    </div>
  );
}
