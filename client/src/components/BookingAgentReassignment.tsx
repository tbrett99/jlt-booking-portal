import React, { useEffect, useId, useRef, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";

export type BookingAgentReassignmentProps = {
  bookingId: number;
  currentAgentId: number;
  currentAgentName: string;
  isAdmin: boolean;
};

type Agent = { id: number; name: string | null; email: string | null };

const REASSIGNMENT_ERROR =
  "This booking could not be reassigned. Refresh the booking to check its current agent and financial records, then review your selection and reason before trying again.";

const SAFE_REASSIGNMENT_ERRORS = new Set([
  "This booking cannot be reassigned because it has commission, reimbursement, remittance or Friends & Family voucher history. Continue the existing financial workflow; reassignment has no override.",
  "The booking agent has changed. Refresh the booking before trying again.",
  "Choose an active independent agent with an active CRM profile.",
  "This booking has inconsistent request ownership. Resolve it before reassignment.",
  "An active administrator is required to reassign bookings.",
  "Booking not found.",
  "Choose a different agent.",
]);

/** Keep the role gate outside the component that mounts hooks and RPCs. */
export function BookingAgentReassignment(props: BookingAgentReassignmentProps) {
  if (!props.isAdmin) return null;
  return <AdminBookingAgentReassignment {...props} />;
}

function AdminBookingAgentReassignment({
  bookingId,
  currentAgentId,
  currentAgentName,
}: BookingAgentReassignmentProps) {
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Agent | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Includes cache refresh time; a ref also blocks two clicks in the same render.
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  const contextKey = `${bookingId}:${currentAgentId}:${user?.id ?? "unknown"}:${user?.role ?? "unknown"}`;
  const context = useRef({ key: contextKey, generation: 0 });
  if (context.current.key !== contextKey) {
    context.current = {
      key: contextKey,
      generation: context.current.generation + 1,
    };
  }
  const [draftContext, setDraftContext] = useState(contextKey);
  const dialogOpen = open && draftContext === contextKey;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function resetDraft() {
    setOpen(false);
    setSearch("");
    setSelected(null);
    setReason("");
    setError(null);
  }

  useEffect(() => {
    resetDraft();
    setDraftContext(contextKey);
    // Do not release the pending lock: an earlier mutation may still be running.
  }, [contextKey]);

  const query = search.trim();
  const canSearch = query.length >= 2 && query.length <= 100;
  const agentsQuery = trpc.bookings.reassignmentAgents.useQuery(
    { query },
    {
      enabled: dialogOpen && canSearch,
      retry: false,
      refetchOnWindowFocus: false,
      placeholderData: undefined,
    }
  );
  const mutation = trpc.bookings.reassignAgent.useMutation({ retry: false });
  const locked = busy || mutation.isPending;
  const results = (agentsQuery.data?.agents ?? []).filter(
    agent =>
      Number.isSafeInteger(agent.id) &&
      agent.id > 0 &&
      agent.id !== currentAgentId
  );
  const trimmedReason = reason.trim();
  const valid = Boolean(
    dialogOpen &&
      selected &&
      Number.isSafeInteger(selected.id) &&
      selected.id > 0 &&
      selected.id !== currentAgentId &&
      trimmedReason.length >= 3 &&
      trimmedReason.length <= 500 &&
      !error &&
      !agentsQuery.isError &&
      !locked
  );

  async function reassign() {
    if (!valid || pending.current || !selected) return;
    pending.current = true;
    setBusy(true);
    const generation = context.current.generation;
    const isCurrent = () =>
      mounted.current && context.current.generation === generation;
    const input = {
      bookingId,
      newAgentId: selected.id,
      expectedAgentId: currentAgentId,
      reason: trimmedReason,
    };

    try {
      // No optimistic cache writes: the server rechecks ownership and eligibility.
      await mutation.mutateAsync(input);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "";
      if (isCurrent())
        setError(
          SAFE_REASSIGNMENT_ERRORS.has(message) ? message : REASSIGNMENT_ERROR
        );
      pending.current = false;
      if (mounted.current) setBusy(false);
      return;
    }

    // A completion for an old route, owner, actor or unmounted role has no UI effects.
    if (isCurrent()) {
      const refreshed = await Promise.allSettled([
        Promise.resolve().then(() =>
          isCurrent()
            ? utils.bookings.byId.invalidate({ id: input.bookingId })
            : undefined
        ),
        Promise.resolve().then(() =>
          isCurrent() ? utils.bookings.all.invalidate() : undefined
        ),
        Promise.resolve().then(() =>
          isCurrent() ? utils.bookings.myBookings.invalidate() : undefined
        ),
        Promise.resolve().then(() =>
          isCurrent()
            ? utils.notes.list.invalidate({ bookingId: input.bookingId })
            : undefined
        ),
      ]);
      if (isCurrent()) {
        resetDraft();
        toast.success("Booking agent reassigned.");
        if (refreshed.some(result => result.status === "rejected")) {
          toast.warning(
            "Reassignment completed, but some views could not refresh. Reload the booking before making further changes."
          );
        }
      }
    }
    pending.current = false;
    if (mounted.current) setBusy(false);
  }

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-7 px-2 text-xs"
        disabled={locked}
        onClick={() => {
          if (pending.current) return;
          setDraftContext(contextKey);
          setOpen(true);
        }}
      >
        Change agent
      </Button>
      <Dialog
        open={dialogOpen}
        onOpenChange={nextOpen => {
          if (pending.current || locked) return;
          if (!nextOpen) resetDraft();
        }}
      >
        <DialogContent
          className="max-h-[90vh] overflow-y-auto"
          showCloseButton={!locked}
          onEscapeKeyDown={event => {
            if (pending.current || locked) event.preventDefault();
          }}
          onInteractOutside={event => {
            if (pending.current || locked) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>Change booking agent</DialogTitle>
            <DialogDescription>
              Current agent:{" "}
              <strong>
                {currentAgentName} (#{currentAgentId})
              </strong>
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <div className="space-y-2 rounded-md border bg-muted/40 p-3">
              <p>
                The new agent will see this booking’s details, documents and
                shared messages. The previous agent will lose access. Internal
                notes remain staff-only.
              </p>
              <p>
                Bookings with commission, reimbursement, remittance or Friends &
                Family voucher history cannot be reassigned here. Existing
                commission pre-authorisation will be cleared.
              </p>
              <p className="font-medium">
                This changes the booking in Portal only—not Orbit or PTS.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor={`${fieldId}-search`}>
                Find a new agent by name or email
              </Label>
              <Input
                id={`${fieldId}-search`}
                value={search}
                disabled={locked}
                maxLength={100}
                autoComplete="off"
                placeholder="Enter at least 2 characters"
                onChange={event => {
                  setSearch(event.target.value);
                  setError(null);
                }}
              />
              {!canSearch ? (
                <p className="text-muted-foreground">
                  Enter 2–100 characters to search for an agent.
                </p>
              ) : agentsQuery.isError ? (
                <div role="alert" className="space-y-2 text-destructive">
                  <p>
                    Unable to search agents. Try again before reassigning this
                    booking.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={locked || agentsQuery.isFetching}
                    onClick={() => void agentsQuery.refetch()}
                  >
                    Retry agent search
                  </Button>
                </div>
              ) : agentsQuery.isFetching || agentsQuery.isLoading ? (
                <p role="status" className="text-muted-foreground">
                  Searching agents…
                </p>
              ) : results.length === 0 ? (
                <p className="text-muted-foreground">
                  No other matching agents. Try a different name or email.
                </p>
              ) : (
                <div
                  className="max-h-44 space-y-2 overflow-y-auto rounded-md border p-2"
                  aria-label="Matching agents"
                >
                  {results.map(agent => (
                    <Button
                      key={agent.id}
                      type="button"
                      variant={
                        selected?.id === agent.id ? "secondary" : "outline"
                      }
                      className="h-auto w-full justify-start whitespace-normal text-left"
                      aria-pressed={selected?.id === agent.id}
                      disabled={locked}
                      onClick={() => {
                        setSelected(agent);
                        setError(null);
                      }}
                    >
                      <span className="min-w-0">
                        <span className="block">
                          {agent.name ?? "Unnamed agent"} · #{agent.id}
                        </span>
                        <span className="block break-words text-xs text-muted-foreground">
                          {agent.email ?? "No email recorded"}
                        </span>
                      </span>
                    </Button>
                  ))}
                </div>
              )}
              {canSearch &&
                !agentsQuery.isError &&
                !agentsQuery.isFetching &&
                agentsQuery.data?.hasMore && (
                  <p className="text-xs text-muted-foreground">
                    More agents match. Narrow your search to find the right
                    agent.
                  </p>
                )}
            </div>
            {selected ? (
              <div
                className="space-y-1 rounded-md border border-primary/30 p-3"
                aria-label="Selected new agent"
              >
                <p className="font-medium">
                  Selected new agent: {selected.name ?? "Unnamed agent"} · #
                  {selected.id}
                </p>
                <p className="break-words text-muted-foreground">
                  {selected.email ?? "No email recorded"}
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={locked}
                  onClick={() => {
                    setSelected(null);
                    setError(null);
                  }}
                >
                  Clear selection
                </Button>
              </div>
            ) : (
              <p className="text-muted-foreground">
                Select a matching agent record. Typing a name does not select an
                agent.
              </p>
            )}
            <div className="space-y-2">
              <Label htmlFor={`${fieldId}-reason`}>
                Reason for change (required)
              </Label>
              <Textarea
                id={`${fieldId}-reason`}
                value={reason}
                disabled={locked}
                maxLength={500}
                required
                aria-describedby={`${fieldId}-reason-help`}
                onChange={event => {
                  setReason(event.target.value);
                  setError(null);
                }}
              />
              <p
                id={`${fieldId}-reason-help`}
                className="text-xs text-muted-foreground"
              >
                Use 3–500 characters. The reason is recorded in staff-only
                internal notes.
              </p>
            </div>
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            {locked && (
              <p role="status">
                Reassigning and refreshing the booking. Please wait.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={locked}
              onClick={() => {
                if (!pending.current) resetDraft();
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!valid}
              onClick={() => void reassign()}
            >
              Reassign booking
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
