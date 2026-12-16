import React, { useEffect, useId, useState, useSyncExternalStore } from "react";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  PAYMENT_FOLLOWUP_STATUS_LABELS,
  PAYMENT_FOLLOWUP_STATUSES,
  isFollowupDate,
  paymentFollowupSaveSchema,
  suggestedFollowupDate,
  type PaymentFollowupChannel,
  type PaymentFollowupDetailResult,
  type PaymentFollowupItem,
  type PaymentFollowupKind,
  type PaymentFollowupSaveInput,
  type PaymentFollowupStatus,
  type PaymentFollowupSummary,
  type PaymentFollowupView,
} from "@shared/payment-followups";

const READ_OPTIONS = {
  retry: false,
  staleTime: 0,
  refetchOnWindowFocus: true,
} as const;
const selectClass =
  "h-10 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-50";
const VIEWS: { value: PaymentFollowupView; label: string }[] = [
  { value: "all", label: "All open" },
  { value: "mine", label: "Mine" },
  { value: "today", label: "Due today" },
  { value: "overdue", label: "Overdue" },
  { value: "never_contacted", label: "Never contacted" },
  { value: "escalated", label: "Escalated" },
  { value: "closed", label: "Closed" },
];

function stamp(value: Date | string | null | undefined) {
  if (!value) return "Never contacted";
  const date = new Date(value);
  return Number.isFinite(+date)
    ? new Intl.DateTimeFormat("en-GB", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Europe/London",
      }).format(date) + " (London)"
    : "Not available";
}
function dateLabel(value: string | null) {
  if (!value || !isFollowupDate(value)) return "Not set";
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(value + "T12:00:00Z"));
}
function localTimeNow() {
  const date = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function balance(item: PaymentFollowupItem) {
  return item.outstandingPence == null
    ? "Balance unknown"
    : new Intl.NumberFormat("en-GB", {
        style: "currency",
        currency: "GBP",
      }).format(item.outstandingPence / 100);
}
function Priority({ item }: { item: PaymentFollowupItem }) {
  return (
    <div className="flex flex-wrap gap-1">
      <Badge variant={item.status === "closed" ? "secondary" : "outline"}>
        {PAYMENT_FOLLOWUP_STATUS_LABELS[item.status]}
      </Badge>
      {!item.isVirtual && item.nextFollowUpDate && item.isOverdue && (
        <Badge variant="destructive">Overdue</Badge>
      )}
      {!item.isVirtual &&
        item.nextFollowUpDate &&
        item.isDueToday &&
        !item.isOverdue && <Badge>Due today</Badge>}
      {!item.isVirtual && item.isEscalated && item.status !== "escalated" && (
        <Badge variant="destructive">Escalation needed</Badge>
      )}
      {item.needsReopen && <Badge variant="destructive">Reopen required</Badge>}
    </div>
  );
}
function FinancialSummary({ item }: { item: PaymentFollowupItem }) {
  return (
    <div className="space-y-1">
      <p className="font-semibold">
        {balance(item)} · {item.outstandingCount} outstanding
      </p>
      {item.ddIssue && <p>Direct Debit issue</p>}
      {item.onboardingDd && <p>Onboarding Direct Debit needs attention</p>}
      {item.reviewIssue && <p>Payment records need review</p>}
    </div>
  );
}

/** Metadata only: never substitute this for the original financial issue row. */
export function PaymentFollowupSummaryCell({
  summary,
  loading,
}: {
  summary?: PaymentFollowupSummary;
  loading: boolean;
}) {
  if (loading)
    return <p className="text-muted-foreground">Loading follow-up…</p>;
  if (!summary)
    return <p className="text-muted-foreground">Follow-up unavailable</p>;
  // Only a saved case and an explicit saved date can carry a due warning.
  const saved = summary.hasFollowup;
  const dated =
    saved &&
    !!summary.nextFollowUpDate &&
    isFollowupDate(summary.nextFollowUpDate);
  return (
    <div className="max-w-xs space-y-1">
      <p>
        <span className="text-muted-foreground">Owner: </span>
        {summary.ownerName || "Unassigned"}
      </p>
      <div className="flex flex-wrap gap-1">
        <Badge variant="outline">
          {saved && summary.status
            ? PAYMENT_FOLLOWUP_STATUS_LABELS[summary.status]
            : "Not started"}
        </Badge>
        {dated && summary.isOverdue && (
          <Badge variant="destructive">Overdue</Badge>
        )}
        {dated && summary.isDueToday && !summary.isOverdue && (
          <Badge>Due today</Badge>
        )}
        {saved && summary.isEscalated && summary.status !== "escalated" && (
          <Badge variant="destructive">Escalation needed</Badge>
        )}
      </div>
      <p>
        <span className="text-muted-foreground">Last chased: </span>
        {saved ? stamp(summary.lastContactAt) : "Never contacted"}
      </p>
      <p className="line-clamp-2 whitespace-pre-wrap break-words">
        <span className="text-muted-foreground">Last internal note: </span>
        {saved ? summary.lastSummary || "Not recorded" : "Not recorded"}
      </p>
      <p className="whitespace-pre-wrap break-words">
        <span className="text-muted-foreground">Next action: </span>
        {saved ? summary.nextAction || "Not recorded" : "Not recorded"}
      </p>
      <p>
        <span className="text-muted-foreground">Follow-up date: </span>
        {dateLabel(saved ? summary.nextFollowUpDate : null)}
      </p>
    </div>
  );
}

/** Reuses the actor/role/account-bound editor used by CRM, without queue reads. */
export function PaymentFollowupRowAction({
  userId,
  name,
}: {
  userId: number;
  name: string | null;
}) {
  const { user } = useAuth();
  if (user?.role !== "admin" && user?.role !== "super_admin") return null;
  const retentionKey = `${user.id}:${user.role}:${userId}`;
  return (
    <StaffPaymentFollowupRowAction
      key={retentionKey}
      userId={userId}
      name={name}
      retentionKey={retentionKey}
    />
  );
}
function StaffPaymentFollowupRowAction({
  userId,
  name,
  retentionKey,
}: {
  userId: number;
  name: string | null;
  retentionKey: string;
}) {
  const [open, setOpen] = useState(false);
  const [locked, setLocked] = useState(false);
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-label={`Log chase for ${name || `Agent ${userId}`}`}
        onClick={() => setOpen(true)}
      >
        Log chase
      </Button>
      <Dialog
        open={open}
        onOpenChange={value => {
          if (!locked) setOpen(value);
        }}
      >
        <DialogContent
          className="overflow-y-auto sm:max-w-5xl max-h-[calc(100dvh-2rem)] min-w-0"
          showCloseButton={false}
          onEscapeKeyDown={event => {
            if (locked) event.preventDefault();
          }}
          onInteractOutside={event => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>
              Payment follow-up · {name || `Agent ${userId}`}
            </DialogTitle>
            <DialogDescription>
              Internal case history and next steps. No message will be sent.
            </DialogDescription>
          </DialogHeader>
          {open && (
            <FollowupEditor
              key={retentionKey}
              userId={userId}
              retentionKey={retentionKey}
              onLockChange={setLocked}
              hideFinancialSummary
            />
          )}
          <Button
            type="button"
            variant="outline"
            disabled={locked}
            onClick={() => setOpen(false)}
          >
            Close panel
          </Button>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Stored case reads only. Saving a case does not send mail or change payment access. */
export function PaymentFollowupsQueue() {
  const { user } = useAuth();
  if (user?.role !== "admin" && user?.role !== "super_admin") return null;
  const actorKey = `${user.id}:${user.role}`;
  return <StaffPaymentFollowupsQueue key={actorKey} actorKey={actorKey} />;
}
function StaffPaymentFollowupsQueue({ actorKey }: { actorKey: string }) {
  const fieldId = useId();
  const [view, setView] = useState<PaymentFollowupView>("all");
  const [searchDraft, setSearchDraft] = useState("");
  const [search, setSearch] = useState("");
  const [ownerId, setOwnerId] = useState<number | undefined>();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<PaymentFollowupItem | null>(null);
  const [panelLocked, setPanelLocked] = useState(false);
  const query = trpc.membershipPayments.followupQueue.useQuery(
    { view, search, ownerId, page, pageSize: 25 },
    READ_OPTIONS
  );
  const ownersQuery = trpc.membershipPayments.followupOwners.useQuery(
    undefined,
    READ_OPTIONS
  );
  const data =
    Array.isArray(query.data?.items) && query.data?.counts
      ? query.data
      : undefined;
  const pages = Math.max(1, data?.totalPages ?? 1);
  const supportCode = query.error?.message?.match(
    /\bPF_QUEUE_(?:COLLATION|SCHEMA|QUERY_SYNTAX|CONNECTION|UNKNOWN)\b/
  )?.[0];
  return (
    <section aria-label="Payment follow-up queue" className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold">Payment follow-ups</h2>
        <p className="text-sm text-muted-foreground">
          Staff-only chase queue. Notes stay internal; logging a follow-up does
          not send a message or change payments, fees or access.
        </p>
      </div>
      <div className="portal-v2-section p-4 space-y-4">
      <nav aria-label="Follow-up views" className="flex flex-wrap gap-2 portal-filters">
        {VIEWS.map(tab => (
          <Button
            key={tab.value}
            type="button"
            size="sm"
            variant={view === tab.value ? "default" : "outline"}
            aria-pressed={view === tab.value}
            onClick={() => {
              setView(tab.value);
              setPage(1);
            }}
          >
            {tab.label}{" "}
            <span className="ml-1">({data?.counts[tab.value] ?? "—"})</span>
          </Button>
        ))}
      </nav>
      <div className="flex flex-wrap items-end gap-3 portal-filters">
        <form
          className="flex items-end gap-2"
          onSubmit={event => {
            event.preventDefault();
            setSearch(searchDraft.trim());
            setPage(1);
          }}
        >
          <div className="space-y-1">
            <Label htmlFor={`${fieldId}-search`}>Find an agent</Label>
            <Input
              id={`${fieldId}-search`}
              type="search"
              maxLength={200}
              placeholder="Name, email or agent reference"
              value={searchDraft}
              onChange={event => setSearchDraft(event.target.value)}
            />
          </div>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        <div className="min-w-48 space-y-1">
          <Label htmlFor={`${fieldId}-owner`}>Filter by owner</Label>
          <select
            id={`${fieldId}-owner`}
            className={selectClass}
            value={ownerId ?? ""}
            onChange={event => {
              setOwnerId(
                event.target.value ? Number(event.target.value) : undefined
              );
              setPage(1);
            }}
          >
            <option value="">All owners</option>
            {(Array.isArray(ownersQuery.data?.owners)
              ? ownersQuery.data.owners
              : []
            ).map(owner => (
              <option key={owner.id} value={owner.id}>
                {owner.name}
              </option>
            ))}
          </select>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Refresh queue
        </Button>
      </div>
      {ownersQuery.isError && (
        <p role="alert">
          Owners could not be loaded. Refresh the page to try again; the queue
          is still available.
        </p>
      )}
      {query.isError && (
        <p role="alert" className="rounded-md border border-destructive p-3">
          The follow-up queue could not refresh. Any displayed results may be
          out of date. Try Refresh queue.
          {supportCode && (
            <span className="mt-1 block font-medium">
              Support code: {supportCode}
            </span>
          )}
        </p>
      )}
      {!query.isLoading && !query.isError && !data && (
        <p role="alert">
          The follow-up queue is unavailable. Try Refresh queue.
        </p>
      )}
      {query.isLoading ? (
        <p role="status">Loading follow-ups…</p>
      ) : (
        data && (
          <>
            <div
              className="overflow-x-auto rounded-md border portal-table-scroll"
              aria-busy={query.isFetching}
            >
              <div className="portal-table-scroll"><table className="w-full text-left text-sm min-w-[640px]">
                <caption className="sr-only">
                  Payment follow-ups with status, owner, last chase and next
                  action
                </caption>
                <thead className="bg-muted/50">
                  <tr>
                    {[
                      "Agent / concern",
                      "Status",
                      "Owner",
                      "Last chased",
                      "Next action / due",
                      "Actions",
                    ].map(title => (
                      <th className="p-3" key={title} scope="col">
                        {title}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.items.map(item => (
                    <tr key={item.userId} className="border-t align-top">
                      <td className="p-3">
                        <p className="font-medium">
                          {item.name || "Unnamed agent"}
                        </p>
                        <p className="text-muted-foreground">{item.email}</p>
                        <FinancialSummary item={item} />
                      </td>
                      <td className="p-3">
                        <Priority item={item} />
                      </td>
                      <td className="p-3">{item.ownerName || "Unassigned"}</td>
                      <td className="p-3">
                        {stamp(item.lastContactAt)}
                        <p className="text-muted-foreground">
                          {item.contactCount} contact(s)
                        </p>
                      </td>
                      <td className="p-3">
                        <p
                          className={
                            item.isOverdue
                              ? "font-semibold text-destructive"
                              : "font-medium"
                          }
                        >
                          {dateLabel(item.nextFollowUpDate)}
                        </p>
                        <p className="max-w-xs whitespace-pre-wrap break-words">
                          {item.nextAction || "No next action recorded"}
                        </p>
                      </td>
                      <td className="space-y-2 p-3">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setPanelLocked(false);
                            setSelected(item);
                          }}
                        >
                          {item.status === "closed" || item.needsReopen
                            ? "View follow-up"
                            : "Log contact"}
                        </Button>
                        <a
                          className="block text-primary underline"
                          href={item.crmHref}
                        >
                          Open CRM
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
              {data.items.length === 0 && (
                <p className="p-6 text-center text-muted-foreground">
                  No follow-ups match this view.
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm portal-action-row max-sm:flex-col max-sm:items-stretch">
              <p>
                {data.total} follow-up(s) · Page {data.page} of {pages}
              </p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={page <= 1 || query.isFetching}
                  onClick={() => setPage(value => Math.max(1, value - 1))}
                >
                  Previous page
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={page >= pages || query.isFetching}
                  onClick={() => setPage(value => value + 1)}
                >
                  Next page
                </Button>
              </div>
            </div>
          </>
        )
      )}
      </div>
      <Dialog
        open={selected !== null}
        onOpenChange={open => {
          if (!open && !panelLocked) setSelected(null);
        }}
      >
        <DialogContent
          className="overflow-y-auto sm:max-w-5xl max-h-[calc(100dvh-2rem)] min-w-0"
          showCloseButton={false}
          onEscapeKeyDown={event => {
            if (panelLocked) event.preventDefault();
          }}
          onInteractOutside={event => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>
              Payment follow-up · {selected?.name || "Agent"}
            </DialogTitle>
            <DialogDescription>
              Internal case history and next steps. No message will be sent.
            </DialogDescription>
          </DialogHeader>
          {selected && (
            <FollowupEditor
              key={selected.userId}
              userId={selected.userId}
              retentionKey={`${actorKey}:${selected.userId}`}
              onLockChange={setPanelLocked}
            />
          )}
          <Button
            type="button"
            variant="outline"
            disabled={panelLocked}
            onClick={() => setSelected(null)}
          >
            Close panel
          </Button>
        </DialogContent>
      </Dialog>
    </section>
  );
}

type Draft = {
  ownerId: string;
  status: Exclude<PaymentFollowupStatus, "closed">;
  nextAction: string;
  nextFollowUpDate: string;
  promisedDate: string;
  note: string;
  closeReason: string;
  channel: PaymentFollowupChannel;
  occurredAt: string;
};
type EditorState = {
  draft: Draft | null;
  version: number;
  kind: PaymentFollowupKind;
  reopening: boolean;
  busy: boolean;
  frozen: PaymentFollowupSaveInput | null;
  conflict: boolean;
  needsRefresh: boolean;
  error: string;
  success: string;
};
type RetainedEditor = {
  state: EditorState;
  // Owned by the request, not by any particular mounted panel.
  pending: boolean;
  listeners: Set<() => void>;
  view?: {
    refresh: () => Promise<{
      data?: PaymentFollowupDetailResult;
      isError?: boolean;
    }>;
    invalidate: () => Promise<unknown>;
  };
};
// Memory only: never persist notes/UUIDs to browser storage or log them. Ordinary
// unsaved drafts are not retained; save attempts survive CRM section navigation.
// Keys include staff id, role and case id, so another actor cannot adopt a save.
const retainedEditors = new Map<string, RetainedEditor>();
function newEditor(): RetainedEditor {
  return {
    state: {
      draft: null,
      version: 0,
      kind: "contact",
      reopening: false,
      busy: false,
      frozen: null,
      conflict: false,
      needsRefresh: false,
      error: "",
      success: "",
    },
    pending: false,
    listeners: new Set(),
  };
}
function updateEditor(editor: RetainedEditor, patch: Partial<EditorState>) {
  editor.state = { ...editor.state, ...patch };
  for (const listener of Array.from(editor.listeners)) listener();
}
function defaultDraft(data: PaymentFollowupDetailResult): Draft {
  // Never guess a name-containing account or use the first owner in the list.
  const chelsea = data.owners.filter(
    owner =>
      owner.name.trim().replace(/\s+/g, " ").toLowerCase() === "chelsea crosby"
  );
  const defaultOwner =
    chelsea.length === 1 && chelsea[0].id === data.defaultOwnerId
      ? data.defaultOwnerId
      : null;
  const owner = data.item.isVirtual ? defaultOwner : data.item.ownerId;
  const status =
    data.item.status === "closed" ? "needs_contact" : data.item.status;
  return {
    ownerId: owner == null ? "" : String(owner),
    status,
    nextAction: data.item.nextAction ?? "",
    nextFollowUpDate:
      (!data.item.isVirtual ? data.item.nextFollowUpDate : null) ??
      suggestedFollowupDate(status, data.today, data.item.promisedDate),
    promisedDate: data.item.promisedDate ?? "",
    note: "",
    closeReason: "",
    channel: "phone",
    occurredAt: localTimeNow(),
  };
}
function isConflict(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "data" in error &&
    (error as { data?: { code?: string } }).data?.code === "CONFLICT"
  );
}
function isDefinitiveRejection(error: unknown) {
  const code = (error as { data?: { code?: string } } | null)?.data?.code;
  return [
    "BAD_REQUEST",
    "UNAUTHORIZED",
    "FORBIDDEN",
    "NOT_FOUND",
    "PRECONDITION_FAILED",
  ].includes(code ?? "");
}
function validDetail(
  data: PaymentFollowupDetailResult | undefined,
  userId: number
): data is PaymentFollowupDetailResult {
  return (
    !!data?.item &&
    data.item.userId === userId &&
    Array.isArray(data.owners) &&
    Array.isArray(data.history) &&
    isFollowupDate(data.today ?? "")
  );
}

/** Key the editor so navigation cannot leak one agent's notes into another case. */
export function PaymentFollowupPanel({ userId }: { userId: number }) {
  const { user } = useAuth();
  if (user?.role !== "admin" && user?.role !== "super_admin") return null;
  const retentionKey = `${user.id}:${user.role}:${userId}`;
  return (
    <FollowupEditor
      key={retentionKey}
      userId={userId}
      retentionKey={retentionKey}
    />
  );
}
function FollowupEditor({
  userId,
  retentionKey,
  onLockChange,
  hideFinancialSummary = false,
}: {
  userId: number;
  retentionKey: string;
  onLockChange?: (locked: boolean) => void;
  hideFinancialSummary?: boolean;
}) {
  const fieldId = useId();
  const utils = trpc.useUtils();
  const query = trpc.membershipPayments.followupDetail.useQuery(
    { userId },
    READ_OPTIONS
  );
  const mutation = trpc.membershipPayments.saveFollowup.useMutation({
    retry: false,
  });
  const [editor] = useState(
    () => retainedEditors.get(retentionKey) ?? newEditor()
  );
  const state = useSyncExternalStore(
    React.useCallback(
      (listener: () => void) => {
        editor.listeners.add(listener);
        return () => {
          editor.listeners.delete(listener);
        };
      },
      [editor]
    ),
    () => editor.state
  );
  const {
    draft,
    version,
    kind,
    reopening,
    busy,
    frozen,
    conflict,
    needsRefresh,
    error,
    success,
  } = state;
  const setDraft = (value: React.SetStateAction<Draft | null>) =>
    updateEditor(editor, {
      draft: typeof value === "function" ? value(editor.state.draft) : value,
    });
  const setKind = (kind: PaymentFollowupKind) => updateEditor(editor, { kind });
  const setReopening = (reopening: boolean) =>
    updateEditor(editor, { reopening });
  const setError = (error: string) => updateEditor(editor, { error });
  const invalidateFollowups = () =>
    Promise.all([
      utils.membershipPayments.followupSummaries.invalidate(
        undefined,
        undefined,
        { throwOnError: true }
      ),
      utils.membershipPayments.followupQueue.invalidate(undefined, undefined, {
        throwOnError: true,
      }),
    ]);
  useEffect(() => {
    const view = {
      refresh: query.refetch,
      invalidate: invalidateFollowups,
    };
    editor.view = view;
    return () => {
      if (editor.view === view) editor.view = undefined;
    };
  }, [editor, query.refetch, utils]);
  useEffect(() => {
    if (validDetail(query.data, userId) && !editor.state.draft) {
      updateEditor(editor, {
        draft: defaultDraft(query.data),
        version: query.data.item.version,
      });
    }
    // Background refreshes must never replace a staff member's draft.
  }, [query.data, editor]);
  const locked = busy || mutation.isPending || !!frozen;
  useEffect(() => {
    onLockChange?.(locked);
  }, [locked, onLockChange]);

  async function refreshKeepingDraft() {
    if (editor.pending || editor.state.frozen) return;
    editor.pending = true;
    updateEditor(editor, { busy: true });
    try {
      const result = await query.refetch();
      if (!validDetail(result.data, userId) || result.isError)
        throw new Error("refresh failed");
      updateEditor(editor, {
        version: result.data.item.version,
        conflict: false,
        needsRefresh: false,
        error: "",
        success:
          "Latest case loaded. Your draft has been kept; review it against the current case before saving.",
      });
      retainedEditors.delete(retentionKey);
    } catch {
      setError(
        "The latest case could not be loaded. Your draft is kept. Refresh the latest case before saving."
      );
    } finally {
      editor.pending = false;
      updateEditor(editor, { busy: false });
    }
  }

  async function save(retryPayload?: PaymentFollowupSaveInput) {
    if (
      editor.pending ||
      mutation.isPending ||
      !draft ||
      !validDetail(query.data, userId)
    )
      return;
    if (
      !retryPayload &&
      (editor.state.frozen ||
        editor.state.conflict ||
        editor.state.needsRefresh ||
        query.isError)
    )
      return;
    const item = query.data.item;
    if (
      !retryPayload &&
      (item.needsReopen || item.status === "closed") &&
      kind !== "reopen"
    )
      return;
    if (!retryPayload && kind === "close" && !item.canClose) return;
    let payload = retryPayload;
    if (!payload) {
      let occurredAt: string | undefined;
      if (kind === "contact") {
        const time = new Date(draft.occurredAt);
        if (
          !draft.occurredAt ||
          !Number.isFinite(+time) ||
          +time > Date.now()
        ) {
          setError("Choose a valid contact time that is not in the future.");
          return;
        }
        occurredAt = time.toISOString();
      }
      const parsed = paymentFollowupSaveSchema.safeParse({
        userId,
        expectedVersion: version,
        requestId: crypto.randomUUID(),
        kind,
        status: kind === "close" ? "closed" : draft.status,
        ownerId: draft.ownerId ? Number(draft.ownerId) : null,
        nextAction: kind === "close" ? "" : draft.nextAction.trim(),
        nextFollowUpDate:
          kind === "close" ? null : draft.nextFollowUpDate || null,
        promisedDate:
          kind !== "close" && draft.status === "payment_promised"
            ? draft.promisedDate || null
            : null,
        note: kind === "close" ? draft.closeReason.trim() : draft.note.trim(),
        ...(kind === "contact" ? { channel: draft.channel, occurredAt } : {}),
      });
      if (!parsed.success) {
        setError(
          parsed.error.issues[0]?.message ?? "Review the follow-up fields."
        );
        return;
      }
      payload = parsed.data;
    }
    // The synchronous lock covers even two submit events before React rerenders.
    const owner = retainedEditors.get(retentionKey);
    if (owner && owner !== editor) return;
    retainedEditors.set(retentionKey, editor);
    editor.pending = true;
    updateEditor(editor, {
      busy: true,
      frozen: payload,
      error: "",
      success: "",
    });
    try {
      await mutation.mutateAsync(payload);
    } catch (failure) {
      if (isConflict(failure)) {
        updateEditor(editor, {
          frozen: null,
          conflict: true,
          error:
            "This case changed while you were editing. Your draft is kept. Load the latest case; review it before using the latest version.",
        });
        const view = editor.view;
        if (view) {
          try {
            const refreshed = await view.refresh();
            if (!validDetail(refreshed.data, userId) || refreshed.isError)
              throw new Error("refresh failed");
            setError(
              "This case changed while you were editing. Latest case refreshed; your draft is kept. Review it, then use the latest version to save."
            );
          } catch {
            setError(
              "This case changed and the latest case could not refresh. Your draft is kept. Load the latest case before saving."
            );
          }
        }
      } else if (isDefinitiveRejection(failure)) {
        updateEditor(editor, {
          frozen: null,
          error:
            "The server rejected this change. Your draft is kept. Check the owner, dates, required note and current financial concerns before trying again.",
        });
        retainedEditors.delete(retentionKey);
      } else {
        // A transport failure may follow a committed save. Only replay the exact payload.
        setError(
          "The save could not be confirmed. Your draft is kept and locked. Retry the same save safely; do not log it again in another panel."
        );
      }
      editor.pending = false;
      updateEditor(editor, { busy: false });
      return;
    }
    // A confirmed save is never treated as failed merely because a cache read failed.
    updateEditor(editor, {
      frozen: null,
      conflict: false,
      needsRefresh: true,
      success: "Follow-up saved. Notes remain internal; no message was sent.",
      draft: editor.state.draft
        ? {
            ...editor.state.draft,
            note: "",
            closeReason: "",
            occurredAt: localTimeNow(),
          }
        : null,
    });
    retainedEditors.delete(retentionKey);
    const view = editor.view;
    if (view) {
      try {
        const result = await view.refresh();
        if (!validDetail(result.data, userId) || result.isError)
          throw new Error("refresh failed");
        updateEditor(editor, {
          draft: defaultDraft(result.data),
          version: result.data.item.version,
          kind: "contact",
          reopening: false,
          needsRefresh: false,
        });
      } catch {
        setError(
          "Saved, but the case could not refresh. Load the latest case before making another change. Do not repeat the saved entry."
        );
      }
    }
    try {
      await (view ? view.invalidate() : invalidateFollowups());
    } catch {
      if (!editor.state.error)
        setError(
          "Saved, but follow-up summaries or queue could not refresh. Retry the metadata refresh; do not repeat the saved entry."
        );
    }
    editor.pending = false;
    updateEditor(editor, { busy: false });
  }

  if (query.isLoading && !query.data)
    return <p role="status">Loading payment follow-up…</p>;
  if (
    !hideFinancialSummary &&
    !query.data &&
    query.isError &&
    query.error?.data?.code === "NOT_FOUND"
  )
    return (
      <p className="text-muted-foreground">
        No current payment follow-up or previous chase history is recorded for
        this agent.
      </p>
    );
  if (!validDetail(query.data, userId) || !draft)
    return (
      <div role="alert">
        <p>Payment follow-up could not be loaded.</p>
        <Button
          type="button"
          variant="outline"
          onClick={() => void query.refetch()}
        >
          Retry loading case
        </Button>
      </div>
    );
  const data = query.data;
  const item = data.item;
  const mustReopen = item.needsReopen || item.status === "closed";
  const showForm = !mustReopen || reopening;
  const editingDisabled = locked || conflict || needsRefresh || query.isError;
  const changeDraft = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft(current => (current ? { ...current, [key]: value } : current));
  const field = (suffix: string) => `${fieldId}-${suffix}`;
  const currentOwnerAvailable =
    !draft.ownerId ||
    data.owners.some(owner => String(owner.id) === draft.ownerId);
  return (
    <section aria-label="Payment follow-up case" className="space-y-5 text-sm">
      <div className="space-y-3 rounded-md border bg-muted/30 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 portal-action-row max-sm:flex-col max-sm:items-stretch">
          <h3 className="text-lg font-semibold">
            {item.name || "Unnamed agent"}
          </h3>
          <Priority item={item} />
        </div>
        <p className="text-muted-foreground">{item.email}</p>
        {!hideFinancialSummary && <FinancialSummary item={item} />}
        <dl className="grid gap-2 sm:grid-cols-2 min-w-0 portal-form-grid">
          <div>
            <dt className="text-muted-foreground">Current owner</dt>
            <dd>{item.ownerName || "Unassigned"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Last chased</dt>
            <dd>{stamp(item.lastContactAt)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Next follow-up</dt>
            <dd
              className={
                item.isOverdue
                  ? "font-semibold text-destructive"
                  : "font-medium"
              }
            >
              {dateLabel(item.isVirtual ? null : item.nextFollowUpDate)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Next action</dt>
            <dd className="whitespace-pre-wrap break-words">
              {item.nextAction || "Not recorded"}
            </dd>
          </div>
          {item.promisedDate && (
            <div>
              <dt className="text-muted-foreground">Payment promised</dt>
              <dd>{dateLabel(item.promisedDate)}</dd>
            </div>
          )}
        </dl>
        <p className="text-xs text-muted-foreground">
          Ledger last synced:{" "}
          {item.lastSyncedAt ? stamp(item.lastSyncedAt) : "Unknown"}. Closing is
          only available when the server confirms financial concerns are clear.
        </p>
        {item.lastSummary && (
          <p className="whitespace-pre-wrap break-words">
            <strong>Last internal summary: </strong>
            {item.lastSummary}
          </p>
        )}
      </div>
      <div className="portal-v2-workspace grid gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(15rem,1fr)]">
      <div className="portal-v2-main min-w-0 space-y-4">
      {query.isError && (
        <p role="alert">
          The latest case could not refresh. Displayed details may be stale;
          your draft is kept.
        </p>
      )}
      {success && (
        <p
          role="status"
          className="rounded-md border border-green-600 bg-green-50 p-3 text-green-950"
        >
          {success}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-md border border-destructive p-3">
          {error}
        </p>
      )}
      {frozen && !busy && (
        <Button
          type="button"
          disabled={mutation.isPending}
          onClick={() => void save(frozen)}
        >
          Retry same save
        </Button>
      )}
      {(conflict || needsRefresh || query.isError) && !frozen && (
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => void refreshKeepingDraft()}
        >
          {conflict
            ? "Use latest version and keep draft"
            : "Load latest case and keep draft"}
        </Button>
      )}
      {item.needsReopen && (
        <p className="rounded-md border border-destructive p-3 font-medium">
          New payment concerns were found on a closed case. Reopen this
          follow-up before logging more work. Previous history is retained.
        </p>
      )}
      {mustReopen && !reopening && (
        <Button
          type="button"
          disabled={locked || query.isError || conflict || needsRefresh}
          onClick={() => {
            setReopening(true);
            setKind("reopen");
            changeDraft("status", "needs_contact");
            changeDraft(
              "nextFollowUpDate",
              suggestedFollowupDate("needs_contact", data.today)
            );
          }}
        >
          Reopen follow-up
        </Button>
      )}
      {showForm && (
        <form
          className="space-y-4"
          onSubmit={event => {
            event.preventDefault();
            void save();
          }}
        >
          <h4 className="font-semibold">
            {kind === "close"
              ? "Close follow-up"
              : kind === "reopen"
                ? "Reopen follow-up"
                : "Record follow-up"}
          </h4>
          <p className="text-muted-foreground">
            Notes are internal staff records, never agent emails or messages.
            Past entries cannot be edited or deleted.
          </p>
          <fieldset disabled={editingDisabled} className="space-y-4">
            <legend className="sr-only">Follow-up details</legend>
            {kind !== "reopen" && (
              <div className="flex flex-wrap gap-2 portal-filters" aria-label="Entry type">
                <Button
                  type="button"
                  size="sm"
                  variant={kind === "contact" ? "default" : "outline"}
                  aria-pressed={kind === "contact"}
                  onClick={() => setKind("contact")}
                >
                  Log contact
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={kind === "update" ? "default" : "outline"}
                  aria-pressed={kind === "update"}
                  onClick={() => setKind("update")}
                >
                  Update plan only
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={kind === "close" ? "default" : "outline"}
                  disabled={!item.canClose || item.needsReopen}
                  aria-pressed={kind === "close"}
                  onClick={() => setKind("close")}
                >
                  Close follow-up
                </Button>
              </div>
            )}
            {!item.canClose && !mustReopen && (
              <p className="text-muted-foreground">
                Cannot close yet: outstanding payments, Direct Debit/onboarding
                concerns or an unknown, stale or unavailable ledger must be
                cleared first.
              </p>
            )}
            {kind === "contact" && (
              <div className="grid gap-3 sm:grid-cols-2 min-w-0 portal-form-grid">
                <div className="space-y-1">
                  <Label htmlFor={field("channel")}>Contact method</Label>
                  <select
                    id={field("channel")}
                    className={selectClass}
                    value={draft.channel}
                    onChange={event =>
                      changeDraft(
                        "channel",
                        event.target.value as PaymentFollowupChannel
                      )
                    }
                  >
                    <option value="phone">Phone</option>
                    <option value="email">Email</option>
                    <option value="whatsapp">WhatsApp</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor={field("occurred")}>
                    Contact time (your local time)
                  </Label>
                  <Input
                    id={field("occurred")}
                    type="datetime-local"
                    value={draft.occurredAt}
                    onChange={event =>
                      changeDraft("occurredAt", event.target.value)
                    }
                  />
                </div>
              </div>
            )}
            {kind === "close" ? (
              <div className="space-y-1">
                <Label htmlFor={field("reason")}>
                  Close reason (internal, required)
                </Label>
                <Textarea
                  id={field("reason")}
                  maxLength={3000}
                  value={draft.closeReason}
                  onChange={event =>
                    changeDraft("closeReason", event.target.value)
                  }
                />
                <p className="text-muted-foreground">
                  This closes the staff follow-up only, not the payment account.
                  The server checks current financial concerns again when you
                  save.
                </p>
              </div>
            ) : (
              <>
                <div className="space-y-1">
                  <Label htmlFor={field("note")}>
                    {kind === "reopen"
                      ? "Reopening note (internal, required)"
                      : "Note (internal, required)"}
                  </Label>
                  <Textarea
                    id={field("note")}
                    maxLength={3000}
                    value={draft.note}
                    onChange={event => changeDraft("note", event.target.value)}
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2 min-w-0 portal-form-grid">
                  <div className="space-y-1">
                    <Label htmlFor={field("status")}>Outcome / status</Label>
                    <select
                      id={field("status")}
                      className={selectClass}
                      value={draft.status}
                      onChange={event => {
                        const status = event.target.value as Draft["status"];
                        setDraft(current =>
                          current
                            ? {
                                ...current,
                                status,
                                nextFollowUpDate: suggestedFollowupDate(
                                  status,
                                  data.today,
                                  current.promisedDate
                                ),
                              }
                            : current
                        );
                      }}
                    >
                      {PAYMENT_FOLLOWUP_STATUSES.filter(
                        status => status !== "closed"
                      ).map(status => (
                        <option key={status} value={status}>
                          {PAYMENT_FOLLOWUP_STATUS_LABELS[status]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={field("owner")}>Follow-up owner</Label>
                    <select
                      id={field("owner")}
                      className={selectClass}
                      value={draft.ownerId}
                      onChange={event =>
                        changeDraft("ownerId", event.target.value)
                      }
                    >
                      <option value="">Unassigned</option>
                      {!currentOwnerAvailable && (
                        <option value={draft.ownerId} disabled>
                          Previous owner unavailable — choose an active owner
                        </option>
                      )}
                      {data.owners.map(owner => (
                        <option key={owner.id} value={owner.id}>
                          {owner.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {item.isVirtual && !draft.ownerId && (
                  <p className="rounded-md border p-3">
                    This new follow-up is unassigned. Chelsea Crosby is selected
                    by default only when a unique active account is confirmed;
                    no other owner is guessed. Choose an owner or leave this
                    case explicitly unassigned.
                  </p>
                )}
                {!currentOwnerAvailable && (
                  <p role="alert">
                    The saved owner is no longer available. Choose an active
                    owner or Unassigned before saving.
                  </p>
                )}
                {draft.status === "payment_promised" && (
                  <div className="space-y-1">
                    <Label htmlFor={field("promise")}>
                      Promised payment date (required)
                    </Label>
                    <Input
                      id={field("promise")}
                      type="date"
                      value={draft.promisedDate}
                      onChange={event => {
                        const promisedDate = event.target.value;
                        setDraft(current =>
                          current
                            ? {
                                ...current,
                                promisedDate,
                                nextFollowUpDate: isFollowupDate(promisedDate)
                                  ? suggestedFollowupDate(
                                      "payment_promised",
                                      data.today,
                                      promisedDate
                                    )
                                  : current.nextFollowUpDate,
                              }
                            : current
                        );
                      }}
                    />
                  </div>
                )}
                <div className="space-y-1">
                  <Label htmlFor={field("next-action")}>
                    Next action (required)
                  </Label>
                  <Textarea
                    id={field("next-action")}
                    maxLength={500}
                    value={draft.nextAction}
                    onChange={event =>
                      changeDraft("nextAction", event.target.value)
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={field("next-date")}>
                    Next follow-up date (London, required)
                  </Label>
                  <Input
                    id={field("next-date")}
                    type="date"
                    value={draft.nextFollowUpDate}
                    onChange={event =>
                      changeDraft("nextFollowUpDate", event.target.value)
                    }
                  />
                  <p className="text-xs text-muted-foreground">
                    Status changes suggest a Monday–Friday working date; bank
                    holidays are not excluded. Review the date before saving.
                  </p>
                </div>
                <p className="text-xs text-muted-foreground">
                  Two consecutive no-response contact outcomes are escalated by
                  the server. Missed payment promises are flagged for escalation
                  in the queue.
                </p>
              </>
            )}
            <Button
              type="submit"
              disabled={
                editingDisabled ||
                !currentOwnerAvailable ||
                (kind === "close" && !item.canClose)
              }
            >
              {busy
                ? "Saving…"
                : kind === "close"
                  ? "Confirm close follow-up"
                  : kind === "reopen"
                    ? "Save reopened follow-up"
                    : kind === "update"
                      ? "Save plan update"
                      : "Save contact"}
            </Button>
          </fieldset>
        </form>
      )}
      </div>
      <section
        aria-label="Internal follow-up timeline"
        className="portal-v2-rail min-w-0 space-y-3 rounded-lg border p-4"
      >
        <h4 className="font-semibold">Internal timeline</h4>
        {data.historyTruncated && (
          <p role="status" className="rounded-md border p-3">
            Showing the latest 100 entries only. Older history is retained but
            is not shown here.
          </p>
        )}
        {data.history.length === 0 ? (
          <p className="text-muted-foreground">No follow-up history yet.</p>
        ) : (
          <ol className="space-y-3">
            {data.history.map(entry => (
              <li key={entry.id} className="rounded-md border p-3">
                <p className="font-medium">
                  {entry.actorName} ·{" "}
                  {entry.kind === "contact"
                    ? "Contact logged"
                    : entry.kind === "close"
                      ? "Follow-up closed"
                      : entry.kind === "reopen"
                        ? "Follow-up reopened"
                        : "Plan updated"}
                  {entry.channel
                    ? ` · ${entry.channel === "whatsapp" ? "WhatsApp" : entry.channel}`
                    : ""}
                </p>
                <p className="text-xs text-muted-foreground">
                  Recorded {stamp(entry.createdAt)}
                  {entry.occurredAt
                    ? ` · Contact ${stamp(entry.occurredAt)}`
                    : ""}
                </p>
                <p className="mt-2 whitespace-pre-wrap break-words">
                  {entry.note}
                </p>
                <p className="mt-2 text-muted-foreground">
                  {PAYMENT_FOLLOWUP_STATUS_LABELS[entry.status]} · Owner:{" "}
                  {entry.ownerId == null
                    ? "Unassigned"
                    : (data.owners.find(owner => owner.id === entry.ownerId)
                        ?.name ?? "Previous staff owner")}
                </p>
                {entry.nextAction && (
                  <p className="whitespace-pre-wrap break-words">
                    Next: {entry.nextAction} ·{" "}
                    {dateLabel(entry.nextFollowUpDate)}
                  </p>
                )}
                {entry.promisedDate && (
                  <p>Payment promised: {dateLabel(entry.promisedDate)}</p>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
      </div>
    </section>
  );
}
