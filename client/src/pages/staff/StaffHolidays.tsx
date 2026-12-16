import { useEffect, useRef, useState } from "react";
import { useSearch } from "wouter";
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import { useOwnedCallQuery } from "@/components/staff-calls/useOwnedCallQuery";
import { TeamLeaveAvailability } from "@/components/staff-holidays/TeamLeaveAvailability";
import {
  clearHolidayDraftsExcept,
  draftPrefix,
  HolidayField,
  HolidayHelp,
  holidayControl,
  holidayDates,
  holidayPanel,
  holidayValidation,
  notificationText,
  useHolidayAuthority,
  type HolidayContext,
  type HolidayRequest,
} from "@/components/staff-holidays/HolidayUI";

type CreatePayload = {
  clientRequestId: string;
  startDate: string;
  endDate: string;
  note?: string;
};
type Draft = {
  startDate: string;
  endDate: string;
  note: string;
  payload?: CreatePayload;
};
const emptyDraft: Draft = { startDate: "", endDate: "", note: "" };
function readDraft(actorId: number): Draft {
  try {
    const value = JSON.parse(
      sessionStorage.getItem(`${draftPrefix}${actorId}`) || "null"
    );
    if (
      value &&
      typeof value.startDate === "string" &&
      typeof value.endDate === "string" &&
      typeof value.note === "string"
    ) {
      const payload = value.payload;
      if (
        payload &&
        (typeof payload.clientRequestId !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            payload.clientRequestId
          ) ||
          payload.startDate !== value.startDate ||
          payload.endDate !== value.endDate ||
          (payload.note ?? "") !== value.note ||
          holidayValidation(value.startDate, value.endDate, value.note))
      )
        return emptyDraft;
      return {
        startDate: value.startDate,
        endDate: value.endDate,
        note: value.note,
        ...(payload
          ? {
              payload: {
                clientRequestId: payload.clientRequestId,
                startDate: payload.startDate,
                endDate: payload.endDate,
                ...(payload.note ? { note: payload.note } : {}),
              },
            }
          : {}),
      };
    }
  } catch {
    /* Never load malformed or another actor's draft. */
  }
  return emptyDraft;
}

export default function StaffHolidays() {
  const authority = useHolidayAuthority();
  const search = useSearch();
  const requestMode = new URLSearchParams(search).get("request") === "1";
  useEffect(() => {
    if (authority.error) clearHolidayDraftsExcept(null);
  }, [authority.error]);
  if (authority.authLoading || authority.isFetching)
    return <p role="status">Loading holidays…</p>;
  if (!authority.eligible || authority.error)
    return (
      <section className={holidayPanel}>
        <h1 className="text-xl font-semibold">Holiday requests unavailable</h1>
        <p>
          An active staff assignment or administrator account must be verified.
          No private holiday records are shown.
        </p>
        {authority.eligible && (
          <Button variant="outline" onClick={() => void authority.refetch()} className="max-w-full h-auto min-h-9 whitespace-normal">
            Check access again
          </Button>
        )}
      </section>
    );
  if (!authority.context)
    return (
      <p role="status">
        Holiday access has not been verified for this account.
      </p>
    );
  return (
    <HolidayWorkspace
      key={`${authority.context.actorId}:${authority.context.canApprove}:${requestMode}`}
      context={authority.context}
      requestMode={requestMode}
      checkAuthority={() => void authority.refetch()}
    />
  );
}

function HolidayWorkspace({
  context,
  requestMode,
  checkAuthority,
}: {
  context: HolidayContext;
  requestMode: boolean;
  checkAuthority: () => void;
}) {
  const utils = trpc.useUtils();
  const [selection, setSelection] = useState<"mine" | "pending" | "all">(
    context.canApprove && !requestMode ? "pending" : "mine"
  );
  const [selectedApprovalId, setSelectedApprovalId] = useState<number>();
  const [cursor, setCursor] = useState<number | undefined>();
  const listInput = {
    scope: selection === "mine" ? ("mine" as const) : ("approvals" as const),
    ...(selection === "pending" ? { status: "pending" as const } : {}),
    limit: 25,
    cursor,
  };
  const list = useOwnedCallQuery(
    `holiday-list:${context.actorId}:${context.canApprove}:${selection}:${cursor ?? "first"}`,
    () => utils.client.staffHolidays.list.query(listInput)
  );
  const verifiedList =
    !list.error && !list.isFetching && list.data?.actorId === context.actorId
      ? list.data
      : undefined;
  const items = verifiedList?.items.filter(
    item =>
      (selection !== "mine" && context.canApprove) ||
      item.requesterId === context.actorId
  );
  const pendingItems = items?.filter(item => item.status === "pending");
  const activeApprovalId =
    pendingItems?.find(item => item.id === selectedApprovalId)?.id ??
    pendingItems?.[0]?.id;
  const availabilitySelection = `${selection}:${cursor ?? "first"}`;
  return (
    <div className="portal-page portal-v2-page min-w-0 space-y-6">
      <header className="portal-page-header flex-col items-stretch">
        <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
          Staff leave
        </p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">
          {requestMode ? "Request leave" : "Holidays"}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Request full-day leave and track Max Kelly’s decision in the Portal.
        </p>
      </header>
      <section className="portal-v2-summary min-w-0 rounded-xl border bg-white p-4" aria-label="Leave and calendar protection">
        <HolidayHelp />
      </section>
      <div className="portal-v2-workspace grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="portal-v2-main min-w-0 space-y-5">
      {(!context.canApprove || requestMode) && (
        <NewRequest
          actorId={context.actorId}
          focusOnOpen={requestMode}
          saved={() => void list.refetch()}
          checkAuthority={checkAuthority}
          availabilitySelection={availabilitySelection}
          availabilityRevision={list.revision}
        />
      )}
      <section className={holidayPanel}>
        <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap justify-between gap-3 items-stretch">
          <h2 className="text-lg font-semibold">Requests & history</h2>
          <Button variant="outline" onClick={() => void list.refetch()} className="max-w-full h-auto min-h-9 whitespace-normal">
            Refresh requests
          </Button>
        </div>
        {context.canApprove && (
          <nav
            aria-label="Holiday request views"
            className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap gap-2 items-stretch"
          >
            {(
              [
                ["mine", "My requests"],
                ["pending", "Awaiting approval"],
                ["all", "All requests"],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                variant={selection === value ? "default" : "outline"}
                aria-pressed={selection === value}
                onClick={() => {
                  setSelection(value);
                  setCursor(undefined);
                  setSelectedApprovalId(undefined);
                }} className="max-w-full h-auto min-h-9 whitespace-normal"
              >
                {label}
              </Button>
            ))}
          </nav>
        )}
        {list.isFetching ? (
          <p role="status">Loading holiday requests…</p>
        ) : list.error ? (
          <p role="alert">
            Holiday requests could not be loaded. Previously loaded records are
            not shown. Check access or refresh to try again.
          </p>
        ) : !verifiedList ? (
          <p role="alert">
            Holiday records could not be verified for this account. No cached
            records are shown.
          </p>
        ) : !items?.length ? (
          <p className="text-sm text-muted-foreground">
            No matching holiday requests.
          </p>
        ) : (
          <div className="min-w-0 space-y-4">
            {items.map(item => (
              <RequestRow
                key={`${selection}:${item.id}:${item.version}`}
                request={item}
                context={context}
                refresh={() => void list.refetch()}
                checkAuthority={checkAuthority}
                availabilitySelected={activeApprovalId === item.id}
                selectAvailability={() => setSelectedApprovalId(item.id)}
                availabilitySelection={availabilitySelection}
                availabilityRevision={list.revision}
              />
            ))}
          </div>
        )}
        <div className="portal-action-row flex-col sm:flex-row min-w-0 flex gap-3 items-stretch">
          {cursor && (
            <Button variant="outline" onClick={() => setCursor(undefined)} className="max-w-full h-auto min-h-9 whitespace-normal">
              First request page
            </Button>
          )}
          {verifiedList?.nextCursor && (
            <Button
              variant="outline"
              onClick={() => setCursor(verifiedList.nextCursor!)} className="max-w-full h-auto min-h-9 whitespace-normal"
            >
              Next request page
            </Button>
          )}
        </div>
      </section>
      </div>
      <aside className="portal-v2-rail min-w-0 space-y-4" aria-label="Leave request context">
        <section className={holidayPanel}>
          <h2 className="font-semibold">Request & review</h2>
          <p className="text-sm text-muted-foreground">Choose leave dates to check who’s off. The selected request keeps its team context beside the decision controls; pending requests are not approved leave.</p>
        </section>
      {context.canApprove && !requestMode && (
        <NewRequest
          actorId={context.actorId}
          saved={() => void list.refetch()}
          checkAuthority={checkAuthority}
          availabilitySelection={availabilitySelection}
          availabilityRevision={list.revision}
        />
      )}
      </aside>
      </div>
    </div>
  );
}

function NewRequest({
  actorId,
  focusOnOpen = false,
  saved,
  checkAuthority,
  availabilitySelection,
  availabilityRevision,
}: {
  actorId: number;
  focusOnOpen?: boolean;
  saved: () => void;
  checkAuthority: () => void;
  availabilitySelection: string;
  availabilityRevision: number;
}) {
  const [draft, setDraft] = useState(() => readDraft(actorId));
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const create = trpc.staffHolidays.create.useMutation({ retry: false });
  const inFlight = useRef(false);
  const alive = useRef(true);
  const formSection = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focusOnOpen) return;
    const section = formSection.current;
    section?.scrollIntoView?.({ block: "start" });
    const input = section?.querySelector<HTMLInputElement>(
      "input:not(:disabled)"
    );
    if (input && !input.closest("fieldset")?.disabled)
      input.focus({ preventScroll: true });
    else section?.focus({ preventScroll: true });
  }, [focusOnOpen]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  function update(next: Draft) {
    setDraft(next);
    setError(null);
    try {
      sessionStorage.setItem(`${draftPrefix}${actorId}`, JSON.stringify(next));
    } catch {
      /* Submission requires durable storage below. */
    }
  }
  const validation = holidayValidation(
    draft.startDate,
    draft.endDate,
    draft.note
  );
  async function submit() {
    if (inFlight.current || validation) return;
    const payload = draft.payload ?? {
      clientRequestId: crypto.randomUUID(),
      startDate: draft.startDate,
      endDate: draft.endDate,
      ...(draft.note ? { note: draft.note } : {}),
    };
    const frozen = { ...draft, payload };
    try {
      sessionStorage.setItem(
        `${draftPrefix}${actorId}`,
        JSON.stringify(frozen)
      );
    } catch {
      setError(
        "Secure draft storage is unavailable. No request was sent. Enable session storage before trying again."
      );
      return;
    }
    inFlight.current = true;
    setDraft(frozen);
    setError(null);
    setMessage(null);
    try {
      const result = await create.mutateAsync(payload);
      // A known save is final even if the notification failed. Never replay as a new request.
      if (!alive.current) return;
      try {
        sessionStorage.removeItem(`${draftPrefix}${actorId}`);
      } catch {
        /* Known save remains success even if browser storage becomes unavailable. */
      }
      setDraft(emptyDraft);
      setMessage(
        `Dates saved. Awaiting Max’s approval. Once approved, leave appears on the team calendar automatically; do not add it manually. ${notificationText(result.notificationStatus)}`
      );
      saved();
    } catch (failure) {
      if (!alive.current) return;
      const code = (failure as { data?: { code?: string } })?.data?.code;
      if (code && ["BAD_REQUEST", "CONFLICT", "FORBIDDEN"].includes(code)) {
        const editable = {
          startDate: draft.startDate,
          endDate: draft.endDate,
          note: draft.note,
        };
        setDraft(editable);
        try {
          sessionStorage.setItem(
            `${draftPrefix}${actorId}`,
            JSON.stringify(editable)
          );
        } catch {
          /* Existing draft stays in memory. */
        }
        setError(
          code === "CONFLICT"
            ? "These dates may overlap an existing request. Check your requests, amend the dates and try again. Your draft is retained."
            : code === "FORBIDDEN"
              ? "You no longer have access to request leave. Your draft was not submitted."
              : "The dates or note were not accepted. Check the date range and private note, then try again. Your draft is retained."
        );
        if (code === "FORBIDDEN") checkAuthority();
        return;
      }
      setError(
        "The request response could not be confirmed. Your exact draft and request ID are retained. Retry this same request; do not create another one. Check request history or contact Max if it cannot be resolved."
      );
    } finally {
      inFlight.current = false;
    }
  }
  return (
    <section
      id="request-leave"
      ref={formSection}
      tabIndex={-1}
      aria-labelledby="request-leave-title"
      className={`${holidayPanel} @container scroll-mt-6`}
    >
      <h2 id="request-leave-title" className="text-lg font-semibold">
        Request leave
      </h2>
      <form
        noValidate
        onSubmit={event => {
          event.preventDefault();
          void submit();
        }}
        className="min-w-0 space-y-4"
      >
        <fieldset
          disabled={create.isPending || !!draft.payload}
          className="min-w-0 grid items-start gap-4 @[38rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
        >
          <div className="min-w-0 space-y-4">
          <div className="portal-form-grid min-w-0 grid gap-4 sm:grid-cols-2">
            <HolidayField label="Start date">
              <input
                type="date"
                min="2000-01-01"
                max="2100-12-31"
                required
                className={holidayControl}
                value={draft.startDate}
                onChange={event =>
                  update({ ...draft, startDate: event.target.value })
                }
              />
            </HolidayField>
            <HolidayField label="End date (inclusive)">
              <input
                type="date"
                min="2000-01-01"
                max="2100-12-31"
                required
                className={holidayControl}
                value={draft.endDate}
                onChange={event =>
                  update({ ...draft, endDate: event.target.value })
                }
              />
            </HolidayField>
          </div>
          <HolidayField label="Private note (optional)">
            <textarea
              rows={3}
              maxLength={1000}
              className={holidayControl}
              value={draft.note}
              onChange={event => update({ ...draft, note: event.target.value })}
            />
          </HolidayField>
          <p className="text-xs text-muted-foreground">
            Full calendar days, including both dates. Notes are private to you
            and Max, not the team calendar or notification emails.
          </p>
          </div>
          <aside className="min-w-0" aria-label="Selected leave dates context">
          <TeamLeaveAvailability
            actorId={actorId}
            from={draft.startDate}
            to={draft.endDate}
            selectionKey={`request:${availabilitySelection}`}
            revision={availabilityRevision}
          />
          </aside>
        </fieldset>
        {validation && (draft.startDate || draft.endDate || draft.note) && (
          <p role="alert" className="text-sm text-red-800">
            {validation}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-800">
            {error}
          </p>
        )}
        {draft.payload && !error && (
          <p className="text-sm">
            An unresolved submission is retained. Retry uses exactly the same
            request ID and dates.
          </p>
        )}
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
        <Button type="submit" disabled={create.isPending || !!validation} className="max-w-full h-auto min-h-9 whitespace-normal">
          {create.isPending
            ? "Saving request…"
            : draft.payload
              ? "Retry this request"
              : "Request leave"}
        </Button>
      </form>
    </section>
  );
}

function RequestRow({
  request,
  context,
  refresh,
  checkAuthority,
  availabilitySelected,
  selectAvailability,
  availabilitySelection,
  availabilityRevision,
}: {
  request: HolidayRequest;
  context: HolidayContext;
  refresh: () => void;
  checkAuthority: () => void;
  availabilitySelected: boolean;
  selectAvailability: () => void;
  availabilitySelection: string;
  availabilityRevision: number;
}) {
  const [decisionNote, setDecisionNote] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [completed, setCompleted] = useState(false);
  const decide = trpc.staffHolidays.decide.useMutation({ retry: false });
  const cancel = trpc.staffHolidays.cancel.useMutation({ retry: false });
  const retry = trpc.staffHolidays.retryNotification.useMutation({
    retry: false,
  });
  const inFlight = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const busy =
    decide.isPending || cancel.isPending || retry.isPending || completed;
  const own = request.requesterId === context.actorId;
  async function action(kind: "approved" | "declined" | "cancel" | "retry") {
    if (inFlight.current || completed) return;
    if (
      kind === "retry"
        ? !(own || context.canApprove)
        : kind === "cancel"
          ? !(
              (request.status === "pending" && (own || context.canApprove)) ||
              (request.status === "approved" &&
                context.canApprove &&
                confirmCancel)
            )
          : !(
              context.canApprove &&
              request.status === "pending" &&
              decisionNote.length <= 1000
            )
    )
      return;
    inFlight.current = true;
    setError(null);
    setMessage(null);
    try {
      const input = { id: request.id, expectedVersion: request.version };
      const result =
        kind === "retry"
          ? await retry.mutateAsync({ id: request.id })
          : kind === "cancel"
            ? await cancel.mutateAsync(input)
            : await decide.mutateAsync({
                ...input,
                decision: kind,
                ...(decisionNote ? { decisionNote } : {}),
              });
      if (!alive.current) return;
      setMessage(notificationText(result.notificationStatus));
      if (kind !== "retry") setCompleted(true);
      refresh();
    } catch (failure) {
      if (!alive.current) return;
      setError(
        kind === "retry"
          ? "Notification retry was not confirmed. The saved request is unchanged. Refresh its status or contact Max; older or uncertain emails cannot be retried here."
          : "The change was not confirmed. Your decision note is retained. Refresh requests to check the current status before trying again."
      );
      if ((failure as { data?: { code?: string } })?.data?.code === "FORBIDDEN")
        checkAuthority();
    } finally {
      inFlight.current = false;
    }
  }
  return (
    <article
      className="@container min-w-0 space-y-3 rounded-lg border p-4"
      aria-label={`Holiday request #${request.id}`}
    >
      <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap justify-between gap-2 items-stretch">
        <div>
          <h3 className="font-semibold">
            {request.requesterName || `Staff #${request.requesterId}`}
            {own ? " · you" : ""}
          </h3>
          <p className="text-sm">
            {holidayDates(request.startDate, request.endDate)}
          </p>
        </div>
        <span className="min-w-0 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold capitalize text-emerald-900">
          {request.status === "pending"
            ? "Awaiting Max’s approval"
            : request.status}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        Submitted {new Date(request.createdAt).toLocaleString("en-GB")}
      </p>
      {request.note && (
        <p className="whitespace-pre-wrap text-sm">
          <strong>Private note:</strong> {request.note}
        </p>
      )}
      {request.decidedAt && (
        <p className="text-xs text-muted-foreground">
          Decision recorded by {request.decidedByName || "Max Kelly"} ·{" "}
          {new Date(request.decidedAt).toLocaleString("en-GB")}
        </p>
      )}
      {request.decisionNote && (
        <p className="whitespace-pre-wrap text-sm">
          <strong>Decision note:</strong> {request.decisionNote}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {notificationText(request.notificationStatus)}
      </p>
      <div className="min-w-0 grid items-start gap-4 @[38rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      {context.canApprove &&
        request.status === "pending" &&
        (availabilitySelected ? (
          <TeamLeaveAvailability
            actorId={context.actorId}
            from={request.startDate}
            to={request.endDate}
            selectionKey={`approval:${availabilitySelection}:${request.id}:${request.version}`}
            revision={availabilityRevision}
          />
        ) : (
          <Button type="button" variant="outline" onClick={selectAvailability} className="max-w-full h-auto min-h-9 whitespace-normal">
            View who’s off
          </Button>
        ))}
      {context.canApprove && request.status === "pending" && (
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          <HolidayField label="Decision note (optional)">
            <textarea
              className={holidayControl}
              maxLength={1000}
              value={decisionNote}
              onChange={event => setDecisionNote(event.target.value)}
            />
          </HolidayField>
          <div className="portal-action-row flex-col sm:flex-row min-w-0 flex gap-2 items-stretch">
            <Button
              disabled={decisionNote.length > 1000}
              onClick={() => void action("approved")} className="max-w-full h-auto min-h-9 whitespace-normal"
            >
              Approve
            </Button>
            <Button
              variant="outline"
              disabled={decisionNote.length > 1000}
              onClick={() => void action("declined")} className="max-w-full h-auto min-h-9 whitespace-normal"
            >
              Decline
            </Button>
          </div>
        </fieldset>
      )}
      </div>
      <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap gap-2 items-stretch">
        {own && request.status === "pending" && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void action("cancel")} className="max-w-full h-auto min-h-9 whitespace-normal"
          >
            Withdraw request
          </Button>
        )}
        {context.canApprove && !own && request.status === "pending" && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void action("cancel")} className="max-w-full h-auto min-h-9 whitespace-normal"
          >
            Cancel pending request
          </Button>
        )}
        {context.canApprove &&
          request.status === "approved" &&
          (!confirmCancel ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setConfirmCancel(true)} className="max-w-full h-auto min-h-9 whitespace-normal"
            >
              Cancel approved leave
            </Button>
          ) : (
            <>
              <p className="w-full text-sm">
                Cancel this approved leave request? It will be removed from the
                Portal calendar. Existing appointments and external calendar
                blocks are unchanged.
              </p>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() => void action("cancel")} className="max-w-full h-auto min-h-9 whitespace-normal"
              >
                Confirm cancel approved leave
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setConfirmCancel(false)} className="max-w-full h-auto min-h-9 whitespace-normal"
              >
                Keep approved leave
              </Button>
            </>
          ))}
        {(own || context.canApprove) &&
          ["pending", "failed"].includes(request.notificationStatus) && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void action("retry")} className="max-w-full h-auto min-h-9 whitespace-normal"
            >
              Retry notification email
            </Button>
          )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-800">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </article>
  );
}
