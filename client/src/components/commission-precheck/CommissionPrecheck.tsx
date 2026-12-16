import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { useOwnedCallQuery } from "@/components/staff-calls/useOwnedCallQuery";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  PRECHECK_FRESH_MS,
  PRECHECK_LABELS,
  PRECHECK_MAX_READ,
  PRECHECK_STATUSES,
  precheckDisplay,
  precheckMatchesFilter,
  precheckReadSchema,
  precheckWriteSchema,
  type PrecheckReadResult,
  type PrecheckView,
  type PrecheckWrite,
} from "@shared/commission-precheck";

export type PrecheckFilter = "all" | (typeof PRECHECK_STATUSES)[number];
export { precheckMatchesFilter };
type Actor = {
  id: number;
  role: string;
  isActive: boolean;
  mustChangePassword: boolean;
  readOnly?: boolean;
};
type Owner = { key: string; alive: boolean };
const control =
  "h-10 min-w-0 max-w-full rounded-md border border-input bg-background px-2 text-sm text-foreground";
const pillColours = {
  ready: "border-emerald-200 bg-emerald-50 text-emerald-800",
  top_up_required: "border-amber-300 bg-amber-50 text-amber-900",
  hold: "border-rose-200 bg-rose-50 text-rose-800",
  unchecked: "border-slate-200 bg-slate-50 text-slate-600",
};

function timed<T>(load: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Precheck unavailable")),
      20_000
    );
    Promise.resolve()
      .then(load)
      .then(resolve, reject)
      .finally(() => clearTimeout(timeout));
  });
}

export function precheckLondonTime(value: string | null | undefined): string {
  if (!value || !Number.isFinite(Date.parse(value))) return "Unknown time";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(value));
}

/** Fail closed for missing, duplicate or foreign rows; a missing *record* is valid. */
function validRow(row: PrecheckView): boolean {
  if (
    !row ||
    !Number.isSafeInteger(row.bookingId) ||
    !Number.isInteger(row.revision) ||
    row.revision < 0 ||
    !/^[a-f0-9]{64}$/.test(row.sourceFingerprint) ||
    ![...PRECHECK_STATUSES, "stale"].includes(row.displayStatus)
  )
    return false;
  const record = row.record;
  return (
    record === null ||
    (!!record &&
      record.bookingId === row.bookingId &&
      record.revision === row.revision &&
      PRECHECK_STATUSES.includes(record.status) &&
      typeof record.note === "string" &&
      record.note.length <= 240 &&
      (record.ptsSummary === null ||
        (typeof record.ptsSummary === "string" &&
          record.ptsSummary.length <= 240)) &&
      typeof record.checkedBy === "string" &&
      ["staff", "bot"].includes(record.actorKind) &&
      typeof record.checkedAt === "string" &&
      (record.ptsObservedAt === null ||
        typeof record.ptsObservedAt === "string"))
  );
}

/** One metadata read per mounted queue, never a shared private React Query cache. */
export function useCommissionPrechecks(bookingIds: number[]) {
  const auth = useAuth();
  const session = usePortalSessionLock();
  const client = trpc.useUtils().client;
  const actor: Actor | null = auth.user ?? null;
  const ids = Array.from(new Set(bookingIds)).sort((a, b) => a - b);
  const overLimit = ids.length > PRECHECK_MAX_READ;
  const validIds =
    ids.length === 0 ||
    precheckReadSchema.safeParse({ bookingIds: ids }).success;
  const allowed =
    !session.locked &&
    !auth.loading &&
    !auth.error &&
    !!actor &&
    ["admin", "super_admin"].includes(actor.role) &&
    actor.isActive &&
    !actor.mustChangePassword;
  const scopeKey = `${actor?.id}:${actor?.role}:${actor?.readOnly === true}:${allowed}:${ids.join(",")}`;
  const scope = useRef<Owner>({ key: scopeKey, alive: true });
  if (scope.current.key !== scopeKey) {
    scope.current.alive = false;
    scope.current = { key: scopeKey, alive: true };
  }
  const owner = scope.current;
  useEffect(() => {
    owner.alive = true;
    return () => {
      owner.alive = false;
    };
  }, [owner]);
  const query = useOwnedCallQuery<PrecheckReadResult>(
    `commission-prechecks:${scopeKey}`,
    () =>
      timed(() => client.commissionDue.prechecks.query({ bookingIds: ids })),
    allowed && validIds && !overLimit && ids.length > 0
  );
  const verified =
    allowed &&
    validIds &&
    !overLimit &&
    !query.isFetching &&
    !query.error &&
    query.data?.actorId === actor?.id &&
    Number.isFinite(Date.parse(query.data.asOf)) &&
    Array.isArray(query.data.rows) &&
    query.data.rows.length === ids.length &&
    new Set(query.data.rows.map(row => row.bookingId)).size === ids.length &&
    query.data.rows.every(row => ids.includes(row.bookingId) && validRow(row))
      ? query.data
      : undefined;
  const [patches, setPatches] = useState<{
    owner: Owner;
    data: PrecheckReadResult;
    rows: Map<number, PrecheckView>;
  }>();
  const [tick, setTick] = useState(0);
  const sample = useRef({ data: verified, receivedAt: Date.now() });
  if (sample.current.data !== verified)
    sample.current = { data: verified, receivedAt: Date.now() };
  // Advance server time as well as local time, so a slow client clock cannot keep Ready green.
  const now = Math.max(
    Date.now(),
    verified
      ? Date.parse(verified.asOf) + Date.now() - sample.current.receivedAt
      : 0
  );
  const rows =
    verified?.rows.map(row =>
      patches?.owner === owner && patches.data === verified
        ? (patches.rows.get(row.bookingId) ?? row)
        : row
    ) ?? [];
  const byId = new Map<number, PrecheckView>();
  rows.forEach(row => {
    const current = precheckDisplay(
      row.record,
      row.sourceFingerprint,
      new Date(now)
    );
    byId.set(
      row.bookingId,
      row.displayStatus === "stale" ? row : { ...row, ...current }
    );
  });
  const expiries = rows.flatMap(row =>
    row.record && row.record.status !== "unchecked"
      ? [row.record.checkedAt, row.record.ptsObservedAt]
          .filter((date): date is string => !!date)
          .map(date => Date.parse(date) + PRECHECK_FRESH_MS + 1)
          .filter(expiry => expiry > now)
      : []
  );
  const nextExpiry = expiries.length ? Math.min(...expiries) : null;
  useEffect(() => {
    if (nextExpiry === null) return;
    const timer = setTimeout(
      () => setTick(value => value + 1),
      Math.max(1, nextExpiry - now)
    );
    return () => clearTimeout(timer);
  }, [nextExpiry, verified, tick]);
  useEffect(() => {
    setPatches(undefined);
  }, [owner, query.data, query.isFetching]);
  const latest = useRef({ owner, byId, allowed, actor });
  latest.current = { owner, byId, allowed, actor };
  function acceptSaved(
    result: { actorId: number; row: PrecheckView },
    before: PrecheckView,
    write: PrecheckWrite
  ) {
    const current = latest.current;
    const row = result?.row;
    if (
      !owner.alive ||
      current.owner !== owner ||
      !current.allowed ||
      current.actor?.readOnly === true ||
      result?.actorId !== current.actor?.id ||
      !verified ||
      !validRow(row) ||
      row.bookingId !== before.bookingId ||
      row.sourceFingerprint !== before.sourceFingerprint ||
      row.revision !== before.revision + 1 ||
      current.byId.get(before.bookingId)?.revision !== before.revision ||
      current.byId.get(before.bookingId)?.sourceFingerprint !==
        before.sourceFingerprint ||
      (row.record
        ? row.record.actorKind !== "staff" ||
          row.record.status !== write.precheck_status ||
          row.record.note !== write.precheck_note ||
          row.record.ptsSummary !== (write.precheck_pts_summary ?? null)
        : write.precheck_status !== "unchecked")
    )
      return false;
    setPatches(previous => {
      const updated = new Map(
        previous?.owner === owner && previous.data === verified
          ? previous.rows
          : []
      );
      updated.set(row.bookingId, row);
      return { owner, data: verified, rows: updated };
    });
    return true;
  }
  const loading =
    allowed && validIds && !overLimit && ids.length > 0 && query.isFetching;
  return {
    actor,
    owner,
    scopeKey,
    byId,
    loading,
    overLimit,
    unavailable:
      !allowed ||
      !validIds ||
      overLimit ||
      (ids.length > 0 && !loading && !verified),
    canEdit: allowed && actor?.readOnly !== true,
    canManageKey:
      allowed && actor?.readOnly !== true && actor?.role === "super_admin",
    refresh: query.refetch,
    acceptSaved,
  };
}
export type CommissionPrechecks = ReturnType<typeof useCommissionPrechecks>;

export function CommissionPrecheckFilters({
  checks,
  bookingIds,
  value,
  onChange,
}: {
  checks: CommissionPrechecks;
  bookingIds: number[];
  value: PrecheckFilter;
  onChange: (value: PrecheckFilter) => void;
}) {
  return (
    <section aria-label="Commission precheck filters" className="min-w-0 space-y-2">
      <div className="portal-filters flex-col items-stretch sm:flex-row sm:items-center">
        {(["all", ...PRECHECK_STATUSES] as const).map(status => (
          <Button
            key={status}
            size="sm"
            variant={value === status ? "default" : "outline"}
            aria-pressed={value === status}
            onClick={() => onChange(status)}
          >
            {status === "all" ? "All" : PRECHECK_LABELS[status]}{" "}
            <span className="ml-1">
              {
                bookingIds.filter(id =>
                  precheckMatchesFilter(checks.byId.get(id), status)
                ).length
              }
            </span>
          </Button>
        ))}
        <CommissionPrecheckBotConnection checks={checks} />
      </div>
      <p className="text-xs text-muted-foreground">
        Prechecks are advice only. Review PTS before claiming.
      </p>
      <p className="text-xs text-muted-foreground">
        Checks expire after 24 hours. PTS-only changes not yet received by
        Portal cannot be detected.
      </p>
      {checks.loading && (
        <p role="status" className="text-xs text-muted-foreground">
          Loading prechecks…
        </p>
      )}
      {checks.unavailable && (
        <p role="alert" className="text-xs text-amber-900">
          {checks.overLimit
            ? `Prechecks unavailable: queue exceeds the ${PRECHECK_MAX_READ.toLocaleString("en-GB")}-booking limit. No IDs were truncated.`
            : "Prechecks unavailable. Bookings remain visible; no Ready checks are shown."}
          {!checks.overLimit && (
            <button
              type="button"
              className="ml-2 underline"
              onClick={() => void checks.refresh()}
            >
              Reload prechecks
            </button>
          )}
        </p>
      )}
    </section>
  );
}

type PrecheckDraft = {
  status: PrecheckWrite["precheck_status"];
  note: string;
  summary: string;
};

export function CommissionPrecheck({
  checks,
  bookingId,
}: {
  checks: CommissionPrechecks;
  bookingId: number;
}) {
  const [reloadDraft, setReloadDraft] = useState<{
    owner: Owner;
    bookingId: number;
    value: PrecheckDraft;
  }>();
  useEffect(() => {
    setReloadDraft(undefined);
  }, [checks.owner, bookingId]);
  const row = checks.byId.get(bookingId);
  const initialDraft =
    reloadDraft?.owner === checks.owner && reloadDraft.bookingId === bookingId
      ? reloadDraft.value
      : undefined;
  if (!row)
    return (
      <span
        className={`inline-flex rounded-full border px-2 py-0.5 text-xs ${pillColours.unchecked}`}
      >
        Unchecked
      </span>
    );
  return (
    <PrecheckRow
      key={`${checks.scopeKey}:${bookingId}:${row.sourceFingerprint}:${row.revision}`}
      checks={checks}
      row={row}
      initialDraft={initialDraft}
      consumeDraft={() => setReloadDraft(undefined)}
      reload={draft => {
        setReloadDraft({ owner: checks.owner, bookingId, value: draft });
        void checks.refresh();
      }}
    />
  );
}

function isConflict(error: unknown) {
  const failure = error as {
    data?: { code?: string; precheckCode?: string };
    message?: string;
  } | null;
  return (
    failure?.data?.code === "CONFLICT" ||
    ["SOURCE_CHANGED", "REVISION_CONFLICT", "STAFF_OWNED", "NOT_DUE"].includes(
      failure?.data?.precheckCode ?? failure?.message ?? ""
    )
  );
}

function PrecheckRow({
  checks,
  row,
  initialDraft,
  consumeDraft,
  reload,
}: {
  checks: CommissionPrechecks;
  row: PrecheckView;
  initialDraft?: PrecheckDraft;
  consumeDraft: () => void;
  reload: (draft: PrecheckDraft) => void;
}) {
  const client = trpc.useUtils().client;
  const [editing, setEditing] = useState(!!initialDraft);
  const [status, setStatus] = useState<PrecheckWrite["precheck_status"]>(
    initialDraft?.status ?? row.record?.status ?? "unchecked"
  );
  const [note, setNote] = useState(
    initialDraft?.note ?? row.record?.note ?? ""
  );
  const [summary, setSummary] = useState(
    initialDraft?.summary ?? row.record?.ptsSummary ?? ""
  );
  const [observed, setObserved] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"conflict" | "error" | "invalid" | null>(
    null
  );
  const active = useRef({ alive: true, sequence: 0 });
  const latest = useRef(checks);
  latest.current = checks;
  useEffect(() => {
    active.current.alive = true;
    return () => {
      active.current.alive = false;
      active.current.sequence++;
    };
  }, []);
  useEffect(() => {
    if (initialDraft) consumeDraft();
  }, []);
  function cancel() {
    active.current.sequence++;
    setEditing(false);
    setPending(false);
    setError(null);
    setObserved(false);
    setStatus(row.record?.status ?? "unchecked");
    setNote(row.record?.note ?? "");
    setSummary(row.record?.ptsSummary ?? "");
  }
  async function save(reset = false) {
    if (!latest.current.canEdit || !checks.owner.alive || pending) return;
    const timestamp = new Date().toISOString();
    const parsed = precheckWriteSchema.safeParse({
      booking_id: row.bookingId,
      precheck_status: reset ? "unchecked" : status,
      precheck_note: reset ? "" : note,
      precheck_pts_summary: reset ? null : summary.trim() || null,
      precheck_checked_at: timestamp,
      precheck_pts_observed_at:
        !reset && status === "ready" && observed ? timestamp : null,
      source_token: row.sourceFingerprint,
      expected_revision: row.revision,
    });
    if (!parsed.success || (!reset && status === "ready" && !observed)) {
      setError("invalid");
      return;
    }
    const sequence = ++active.current.sequence;
    setPending(true);
    setError(null);
    const stillOwned = () =>
      active.current.alive &&
      active.current.sequence === sequence &&
      checks.owner.alive &&
      latest.current.owner === checks.owner &&
      latest.current.canEdit &&
      latest.current.byId.get(row.bookingId)?.sourceFingerprint ===
        row.sourceFingerprint &&
      latest.current.byId.get(row.bookingId)?.revision === row.revision;
    try {
      const result = await timed(() =>
        client.commissionDue.savePrecheck.mutate(parsed.data)
      );
      if (!stillOwned()) return;
      if (!latest.current.acceptSaved(result, row, parsed.data)) {
        setError("error");
        return;
      }
      cancel();
    } catch (failure) {
      if (stillOwned()) setError(isConflict(failure) ? "conflict" : "error");
    } finally {
      if (stillOwned()) setPending(false);
    }
  }
  const stale = row.displayStatus === "stale";
  const displayed =
    row.displayStatus === "stale" ? "unchecked" : row.displayStatus;
  return (
    <div
      aria-label={`Commission precheck for booking ${row.bookingId}`}
      className="portal-panel space-y-1.5 px-3 py-3 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`inline-flex rounded-full border px-2 py-0.5 font-medium ${pillColours[displayed]}`}
        >
          {PRECHECK_LABELS[displayed]}
        </span>
        {displayed === "ready" && (
          <span className="text-emerald-800">Ready for review</span>
        )}
        {stale && (
          <span className="text-slate-600">Stale — recheck required</span>
        )}
        {checks.canEdit && !editing && (
          <button
            type="button"
            className="ml-auto underline"
            onClick={() => setEditing(true)}
          >
            Edit precheck
          </button>
        )}
      </div>
      {row.record && (
        <>
          {row.record.note && <p className="break-words">{row.record.note}</p>}
          {row.record.ptsSummary && (
            <p className="break-words text-muted-foreground">
              PTS: {row.record.ptsSummary}
            </p>
          )}
          <p className="text-muted-foreground">
            {row.record.actorKind === "staff" &&
            row.record.status !== "unchecked"
              ? "Staff-owned"
              : row.record.actorKind === "bot"
                ? "Bot check"
                : "Staff check"}{" "}
            · {row.record.checkedBy} ·{" "}
            {precheckLondonTime(row.record.checkedAt)}
          </p>
        </>
      )}
      {editing && checks.canEdit && (
        <div className="portal-form-grid grid-cols-1 border-t pt-3">
          <label className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
            Status{" "}
            <select
              className={control}
              value={status}
              disabled={pending}
              onChange={event => {
                setStatus(event.target.value as typeof status);
                setObserved(false);
                setError(null);
              }}
            >
              {PRECHECK_STATUSES.map(value => (
                <option key={value} value={value}>
                  {PRECHECK_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            Note (optional, 240 characters)
            <input
              className={`${control} mt-1 w-full`}
              maxLength={240}
              value={note}
              disabled={pending}
              onChange={event => setNote(event.target.value)}
            />
          </label>
          <label className="block">
            PTS summary (optional, 240 characters)
            <input
              className={`${control} mt-1 w-full`}
              maxLength={240}
              value={summary}
              disabled={pending}
              onChange={event => setSummary(event.target.value)}
            />
          </label>
          {status === "ready" && (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={observed}
                disabled={pending}
                onChange={event => setObserved(event.target.checked)}
              />
              I checked current PTS details
            </label>
          )}
          {error && (
            <p role="alert" className="text-amber-900">
              {error === "conflict"
                ? "This precheck changed. Reload the current check or retry explicitly."
                : error === "invalid"
                  ? "Use single-line notes up to 240 characters and confirm current PTS details for Ready."
                  : "Precheck could not be saved. Reload or try again."}
            </p>
          )}
          <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center">
            <Button
              size="sm"
              disabled={pending || (status === "ready" && !observed)}
              onClick={() => void save()}
            >
              {pending
                ? "Saving…"
                : error === "conflict"
                  ? "Retry precheck"
                  : "Save precheck"}
            </Button>
            <Button size="sm" variant="ghost" onClick={cancel}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => void save(true)}
            >
              Reset to Unchecked
            </Button>
            {error && (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => {
                  setObserved(false);
                  reload({ status, note, summary });
                }}
              >
                Reload current check
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function CommissionPrecheckBotConnection({
  checks,
}: {
  checks: CommissionPrechecks;
}) {
  if (!checks.canManageKey) return null;
  return <BotConnection key={checks.scopeKey} checks={checks} />;
}

function BotConnection({ checks }: { checks: CommissionPrechecks }) {
  const client = trpc.useUtils().client;
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [secret, setSecret] = useState<{
    apiKey: string;
    createdAt: string;
    prefix: string;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState(false);
  const identity = `${checks.scopeKey}:${open}`;
  const scope = useRef<Owner>({ key: identity, alive: true });
  if (scope.current.key !== identity) {
    scope.current.alive = false;
    scope.current = { key: identity, alive: true };
  }
  const owner = scope.current;
  useEffect(() => {
    owner.alive = true;
    setSecret(null);
    setConfirm(false);
    setPending(false);
    setError(false);
    setCopied(false);
    return () => {
      owner.alive = false;
    };
  }, [owner]);
  const status = useOwnedCallQuery(
    `precheck-key:${identity}`,
    () => timed(() => client.commissionDue.precheckKeyStatus.query(undefined)),
    open && checks.canManageKey
  );
  const visible =
    open &&
    !status.isFetching &&
    !status.error &&
    typeof status.data?.configured === "boolean"
      ? status.data
      : undefined;
  function close() {
    owner.alive = false;
    setSecret(null);
    setConfirm(false);
    setOpen(false);
  }
  async function rotate() {
    if (
      !open ||
      !confirm ||
      pending ||
      !visible ||
      !checks.canManageKey ||
      !checks.owner.alive ||
      !owner.alive
    )
      return;
    setPending(true);
    setError(false);
    setSecret(null);
    setCopied(false);
    try {
      const result = await timed(() =>
        client.commissionDue.rotatePrecheckKey.mutate(undefined)
      );
      if (!owner.alive || scope.current !== owner || !checks.owner.alive)
        return;
      if (
        !result ||
        typeof result.apiKey !== "string" ||
        !result.apiKey ||
        typeof result.prefix !== "string" ||
        !Number.isFinite(Date.parse(result.createdAt))
      ) {
        setError(true);
        return;
      }
      setSecret(result);
      setConfirm(false);
    } catch {
      if (owner.alive && scope.current === owner && checks.owner.alive)
        setError(true);
    } finally {
      if (owner.alive && scope.current === owner && checks.owner.alive)
        setPending(false);
    }
  }
  async function copy() {
    if (
      !secret ||
      !open ||
      !owner.alive ||
      !checks.owner.alive ||
      !checks.canManageKey
    )
      return;
    try {
      await navigator.clipboard.writeText(secret.apiKey);
      if (owner.alive && scope.current === owner && checks.owner.alive)
        setCopied(true);
    } catch {
      if (owner.alive && scope.current === owner) setError(true);
    }
  }
  return (
    <div className="text-xs">
      <Button
        size="sm"
        variant="outline"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        Bot connection
      </Button>
      {open && (
        <div
          aria-label="Private bot connection"
          className="portal-panel mt-2 space-y-2 p-3"
        >
          {status.isFetching && <p role="status">Checking bot connection…</p>}
          {!status.isFetching && !visible && (
            <p role="alert">
              Bot connection unavailable.{" "}
              <button
                className="underline"
                onClick={() => void status.refetch()}
              >
                Reload connection
              </button>
            </p>
          )}
          {visible && (
            <>
              <p>
                {visible.configured
                  ? `Configured · ${visible.prefix ?? ""} · ${precheckLondonTime(visible.createdAt)}`
                  : "No bot key configured."}
              </p>
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => setConfirm(true)}
              >
                {secret || visible.configured
                  ? "Rotate bot key"
                  : "Create bot key"}
              </Button>
            </>
          )}
          {secret && owner.alive && checks.owner.alive && (
            <div className="min-w-0 space-y-2">
              <p>Copy this key now. It is only shown in this open panel.</p>
              <code
                className="block select-all break-all"
                aria-label="New bot API key"
              >
                {secret.apiKey}
              </code>
              <Button size="sm" variant="outline" onClick={() => void copy()}>
                {copied ? "Copied" : "Copy key"}
              </Button>
            </div>
          )}
          {error && (
            <p role="alert">
              Bot connection could not be updated or copied. Try again.
            </p>
          )}
          <Button size="sm" variant="ghost" onClick={close}>
            Close connection
          </Button>
          <Dialog
            open={confirm}
            onOpenChange={value => {
              if (!pending) setConfirm(value);
            }}
          >
            <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-sm">
              <DialogHeader>
                <DialogTitle>
                  {secret || visible?.configured
                    ? "Rotate bot key?"
                    : "Create bot key?"}
                </DialogTitle>
                <DialogDescription>
                  Creating a new key immediately invalidates any old key. Update
                  the bot connection before using it again.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter className="portal-action-row flex-col items-stretch sm:flex-row sm:justify-end">
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() => setConfirm(false)}
                >
                  Cancel rotation
                </Button>
                <Button
                  disabled={pending || !checks.canManageKey || !visible}
                  onClick={() => void rotate()}
                >
                  {pending ? "Creating…" : "Confirm new key"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      )}
    </div>
  );
}
