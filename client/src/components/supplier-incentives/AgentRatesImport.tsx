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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { OfferForm } from "./OfferForm";
import { selectClass } from "./model";
import { sameAdmin, type useOfferActor } from "./useOwnedQuery";

type Proposal = AgentRateImportRow & {
  selected: boolean;
  providerName: string;
};
type Review = Omit<AgentRateImportPreparation, "rows"> & { rows: Proposal[] };
type State = {
  opened: boolean;
  expanded: boolean;
  choosing: boolean;
  completion?: { count: number; status: "draft" | "published" };
  file: File | null;
  review?: Review;
  active?: string;
  page: number;
  filter: "all" | "matches" | "uncertain";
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
  choosing: true,
  file: null,
  page: 1,
  filter: "all",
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
  setPending: Dispatch<SetStateAction<boolean>>,
  onDone?: () => void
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
    (!state.completion && !!state.file) ||
    !!state.review?.rows.some(row => !row.duplicateOfferId);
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
      <Dialog
        open={state.expanded}
        onOpenChange={expanded => {
          if (!actionLock.current && !disabled && !pending)
            setState(previous => ({ ...previous, opened: true, expanded }));
        }}
      >
        <DialogTrigger asChild>
          <Button type="button" disabled={disabled || pending}>
            Import spreadsheet
          </Button>
        </DialogTrigger>
        <DialogContent
          className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"
          showCloseButton={false}
          onInteractOutside={event => event.preventDefault()}
        >
          <DialogHeader className="pr-2">
            <DialogTitle>Import spreadsheet</DialogTitle>
            <DialogDescription>
              Choose a spreadsheet, then publish the new offers together or save
              them privately. Opening or preparing a spreadsheet saves nothing.
            </DialogDescription>
          </DialogHeader>
          {state.opened && (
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
              onDone={() => {
                if (actionLock.current || disabled || pending) return;
                setState(previous => ({ ...previous, expanded: false }));
                onDone?.();
              }}
            />
          )}
          {!state.completion && (
            <Button
              type="button"
              variant="ghost"
              disabled={disabled || pending}
              onClick={() => {
                if (!actionLock.current)
                  setState(previous => ({ ...previous, expanded: false }));
              }}
            >
              Close — keep proposals
            </Button>
          )}
        </DialogContent>
      </Dialog>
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
  onDone,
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
  onDone: () => void;
}) {
  const utils = trpc.useUtils();
  const prepare = trpc.supplierIncentives.prepareAgentRatesImport.useMutation({
    retry: false,
  });
  const save = trpc.supplierIncentives.importAgentRates.useMutation({
    retry: false,
  });
  const entriesDisclosure = useRef<HTMLDetailsElement>(null);
  const busy = disabled || pending || prepare.isPending || save.isPending;
  const editBlocked = busy || state.uncertain;
  const patch = (value: Partial<State>) =>
    setState(previous => ({ ...previous, ...value }));
  const review = state.review;
  const active = review?.rows.find(row => row.sourceKey === state.active);
  const selected =
    review?.rows.filter(row => row.selected && !row.duplicateOfferId) ?? [];
  const matches =
    review?.rows.filter(
      row => !row.duplicateOfferId && row.offer.sourceType === "supplier"
    ) ?? [];
  const uncertainMatches =
    review?.rows.filter(
      row =>
        !row.duplicateOfferId &&
        row.offer.sourceType !== "supplier" &&
        row.suggestions.length > 0
    ) ?? [];
  const visibleRows =
    review?.rows.filter(row =>
      state.filter === "all"
        ? true
        : state.filter === "matches"
          ? matches.includes(row)
          : uncertainMatches.includes(row)
    ) ?? [];
  const updateRow = (
    sourceKey: string,
    update: (row: Proposal) => Proposal
  ) => {
    if (actionLock.current || editBlocked || !actor.fullAdmin) return;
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
            },
            selected: !row.duplicateOfferId,
          })),
        },
        active: undefined,
        page: 1,
        filter: "all",
        uncertain: false,
        choosing: false,
        completion: undefined,
        notice: undefined,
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
    if (
      !review ||
      state.uncertain ||
      !selected.length ||
      busy ||
      actionLock.current ||
      !actor.fullAdmin
    )
      return;
    const parsed = importAgentRatesInputSchema.safeParse({
      expectedRevision: review.revision,
      ...(status === "published" ? { batchPublicationConfirmed: true } : {}),
      entries: selected.map(row => ({
        sourceKey: row.sourceKey,
        offer: { ...row.offer, status },
      })),
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const row =
        issue.path[0] === "entries" && typeof issue.path[1] === "number"
          ? selected[issue.path[1]]
          : undefined;
      const fields: Record<string, string> = {
        title: "title",
        supplierName: "provider name",
        supplierId: "supplier match",
        sourceType: "provider type",
        offerType: "offer type",
        details: "benefit details",
        eligibility: "eligibility",
        accessInstructions: "access instructions",
        accessUrl: "website",
        bookingFrom: "booking start",
        bookingUntil: "booking end",
        travelFrom: "travel start",
        travelUntil: "travel end",
        lastChecked: "last checked date",
        directory: "directory information",
        destinations: "destinations",
        bookingCode: "protected booking code",
        contactEmail: "contact email",
      };
      const field = fields[String(issue.path[3])] ?? "entry information";
      patch({
        ...(row
          ? {
              active: row.sourceKey,
              filter: "all" as const,
              page: Math.floor(review.rows.indexOf(row) / PAGE_SIZE) + 1,
            }
          : {}),
        error: `${row ? `Row ${row.rowNumber}: ${row.company} — check ${field}.` : "Check the selected batch information."} Import only incentives or agent rates, with valid source, dates and website. Publishing requires details, eligibility and access instructions. Nothing was submitted.`,
      });
      // This opens only on the administrator's deliberate submit, never on an
      // asynchronous read/save result, and does not move focus or scroll.
      if (row && entriesDisclosure.current)
        entriesDisclosure.current.open = true;
      return;
    }
    if (
      status === "published" &&
      !window.confirm(
        `Publish this batch of ${selected.length} ${selected.length === 1 ? "entry" : "entries"}? Supplied eligibility and current conditions have not been independently verified. Published entries, including upcoming offers, become visible to eligible agents. This does not grant new supplier booking access. Private drafts are not published by any other action.`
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
      // Never describe an empty or incomplete response as a successful batch.
      // Keep the write barrier until a fresh protected catalogue read resolves it.
      if (result.offers.length !== selected.length) {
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
                  offer: { ...row.offer, status },
                }
              : row
          ),
        },
        completion: { count: result.offers.length, status },
        notice: undefined,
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
          "Saved results refreshed. Your edits are kept and already-saved offers are excluded. Nothing else was imported.",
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
  if (state.completion)
    return (
      <section aria-label="Import complete" className="space-y-4 py-4">
        <h3 className="text-xl font-semibold">
          {state.completion.count}{" "}
          {state.completion.count === 1 ? "offer" : "offers"}{" "}
          {state.completion.status === "published"
            ? "published"
            : "saved as private drafts"}
        </h3>
        <p className="text-sm text-muted-foreground">
          {state.completion.status === "published"
            ? "The offers are saved in your catalogue. Eligible agents can see published offers, including upcoming offers; booking dates and supplier access still apply."
            : "The offers are saved in your catalogue and remain private until you publish them."}{" "}
          No attachments or Community posts were created.
        </p>
        <Button type="button" disabled={busy} onClick={onDone}>
          Done
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            if (!actionLock.current)
              patch({
                completion: undefined,
                choosing: true,
                error: undefined,
                notice: undefined,
              });
          }}
        >
          Import another spreadsheet
        </Button>
      </section>
    );
  return (
    <div className="min-w-0 space-y-4">
      <fieldset
        disabled={busy || state.uncertain}
        hidden={!state.choosing}
        className="space-y-4 border-0 p-0"
      >
        <legend className="sr-only">Spreadsheet source</legend>
        <h3 className="font-semibold">Choose your spreadsheet</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <Button
            type="button"
            variant="outline"
            className="h-auto whitespace-normal py-4"
            onClick={() => void load("supplied")}
          >
            Original agent rate spreadsheet (58 entries)
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-auto whitespace-normal py-4"
            onClick={() => void load("benefits")}
          >
            Supplier benefits spreadsheet (63 entries)
          </Button>
        </div>
        <div className="space-y-1">
          <Label htmlFor="agent-rates-file">
            Or upload a spreadsheet (XLSX / CSV)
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
            One file, at most 2 MiB and 100 data rows. Source files are not
            stored or attached.
          </p>
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">
              Spreadsheet format help
            </summary>
            <p className="mt-2">
              Original XLSX / CSV headers: Hotel Group / Company | Website |
              Action | Agent Rates. Parsing is server-side.
            </p>
            <p className="mt-2">
              Benefits directory CSV accepts these exact 15 headers in this
              order: Category | Supplier | Programme_or_Benefit |
              Programme_Status | Benefit_Type | What_Agents_Get | How_to_Qualify
              | How_to_Claim_or_Use | Accreditation_or_Eligibility |
              UK_Agency_Relevance | Expiry_or_Review_Point | Source_URL |
              Source_Quality | Last_Checked | Notes. This directory format is
              CSV only; the original four-column format supports XLSX and CSV.
            </p>
          </details>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={!state.file}
          onClick={() => void load("upload")}
        >
          Prepare uploaded spreadsheet
        </Button>
        {review && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              if (!actionLock.current) patch({ choosing: false });
            }}
          >
            Back to import summary
          </Button>
        )}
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
        <div hidden={state.choosing} className="space-y-4">
          <section
            aria-label="Import batch summary"
            className="space-y-3 rounded-xl border bg-teal-50/40 p-4"
          >
            <h3 className="font-semibold">{review.sourceLabel}</h3>
            <dl
              aria-label="Import counts"
              className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4"
            >
              <div>
                <dt>New selected</dt>
                <dd className="text-2xl font-semibold">{selected.length}</dd>
              </div>
              <div>
                <dt>Matched to Supplier Directory</dt>
                <dd className="text-2xl font-semibold">
                  {
                    selected.filter(row => row.offer.sourceType === "supplier")
                      .length
                  }
                </dd>
              </div>
              <div>
                <dt>Standalone programmes</dt>
                <dd className="text-2xl font-semibold">
                  {
                    selected.filter(row => row.offer.sourceType !== "supplier")
                      .length
                  }
                </dd>
              </div>
              <div>
                <dt>Already saved — excluded</dt>
                <dd className="text-2xl font-semibold">
                  {review.rows.filter(row => row.duplicateOfferId).length}
                </dd>
              </div>
            </dl>
            {!review.rows.some(row => !row.duplicateOfferId) ? (
              <p role="status" className="font-medium">
                Nothing new to import.{" "}
                {review.rows.length
                  ? "All offers in this spreadsheet are already saved in your catalogue. Their saved status has not changed."
                  : "This spreadsheet has no importable offers."}
              </p>
            ) : (
              <p className="text-sm">
                New offers are selected together. You do not need to open or
                review every row.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                disabled={busy || state.uncertain || !selected.length}
                onClick={() => void submit("published")}
              >
                Publish {selected.length} offers
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy || state.uncertain || !selected.length}
                onClick={() => void submit("draft")}
              >
                Save {selected.length} as drafts
              </Button>
              {!review.rows.some(row => !row.duplicateOfferId) && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={onDone}
                >
                  Done
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Publishing uses one confirmation. Source eligibility and current
              conditions are not independently verified. Standalone programmes
              are not linked to a Supplier Directory record; matching does not
              grant booking access.
            </p>
            <Button
              type="button"
              variant="ghost"
              disabled={busy || state.uncertain}
              onClick={() => {
                if (!actionLock.current) patch({ choosing: true });
              }}
            >
              Change spreadsheet
            </Button>
            {state.uncertain && (
              <div className="space-y-2">
                <p className="text-sm">
                  Saving and source replacement are blocked until saved results
                  are checked.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void reconcile()}
                >
                  Refresh saved results (keep edits)
                </Button>
              </div>
            )}
          </section>
          {!!uncertainMatches.length && (
            <details className="rounded-lg border p-3">
              <summary className="cursor-pointer text-sm font-medium">
                Optional supplier suggestions ({uncertainMatches.length})
              </summary>
              <p className="my-2 text-sm">
                These programmes have no reliable unique match. You may leave
                them standalone or choose an existing supplier in the optional
                entries editor. This does not block publishing the batch.
              </p>
              <ul className="list-inside list-disc text-sm">
                {uncertainMatches.map(row => (
                  <li key={row.sourceKey}>{row.company}</li>
                ))}
              </ul>
            </details>
          )}
          <details
            ref={entriesDisclosure}
            className="space-y-3 rounded-lg border p-3"
          >
            <summary className="cursor-pointer text-sm font-medium">
              View / edit entries ({review.rows.length})
            </summary>
            <div className="mt-3 space-y-3">
              <Label htmlFor="agent-rates-filter">Entries to show</Label>
              <select
                id="agent-rates-filter"
                className={selectClass}
                value={state.filter}
                disabled={busy}
                onChange={event => {
                  if (!actionLock.current)
                    patch({
                      filter: event.target.value as State["filter"],
                      page: 1,
                    });
                }}
              >
                <option value="all">All entries ({review.rows.length})</option>
                <option value="matches">
                  Matched to Supplier Directory ({matches.length})
                </option>
                <option value="uncertain">
                  Optional supplier suggestions ({uncertainMatches.length})
                </option>
              </select>
              {!visibleRows.length && (
                <p className="text-sm">No entries in this filter.</p>
              )}
              <ul aria-label="Agent rate proposals" className="space-y-2">
                {visibleRows
                  .slice((state.page - 1) * PAGE_SIZE, state.page * PAGE_SIZE)
                  .map(row => (
                    <li
                      key={row.sourceKey}
                      className="flex min-w-0 flex-wrap items-center gap-3 rounded-lg border p-3"
                    >
                      <label className="flex min-w-0 items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          disabled={editBlocked || !!row.duplicateOfferId}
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
                          ? "Already saved — excluded"
                          : `${row.selected ? "Included" : "Excluded"} · ${row.offer.sourceType === "supplier" ? "Supplier Directory" : "Standalone programme"}`}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        aria-pressed={state.active === row.sourceKey}
                        onClick={() => {
                          if (!actionLock.current)
                            patch({ active: row.sourceKey });
                        }}
                      >
                        Edit row {row.rowNumber}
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
                  {Math.max(1, Math.ceil(visibleRows.length / PAGE_SIZE))}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  disabled={
                    busy || state.page * PAGE_SIZE >= visibleRows.length
                  }
                  onClick={() => patch({ page: state.page + 1 })}
                >
                  Next import rows
                </Button>
              </nav>
              {active && (
                <section
                  aria-label="Edit selected import row"
                  className="min-w-0 space-y-3 rounded-xl border p-4"
                >
                  <h3 className="font-semibold">
                    Edit row {active.rowNumber}: {active.company}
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
                    Reliable unique supplier matches are already applied. Other
                    suggestions are optional; you may keep a standalone
                    programme. Source claims are not independently verified.
                  </p>
                  <Label htmlFor="agent-rates-match">
                    Supplier match for this row
                  </Label>
                  <select
                    id="agent-rates-match"
                    className={selectClass}
                    disabled={editBlocked || !!active.duplicateOfferId}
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
                      Standalone programme — no Supplier Directory link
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
                    <ul
                      aria-label="Suggested supplier matches"
                      className="text-sm"
                    >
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
                    pending={editBlocked || !!active.duplicateOfferId}
                    onSupplierVerified={() => {}}
                    onChange={(offer: SupplierIncentiveInput) =>
                      updateRow(active.sourceKey, row => ({
                        ...row,
                        offer,
                      }))
                    }
                  />
                </section>
              )}
            </div>
          </details>
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">
              Import technical details
            </summary>
            <p>
              {review.rows.length} proposals · {review.omitted} omitted ·
              catalogue revision {review.revision}
            </p>
          </details>
        </div>
      )}
    </div>
  );
}
