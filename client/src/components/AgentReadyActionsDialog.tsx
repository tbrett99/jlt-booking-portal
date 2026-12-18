import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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

export type AgentReadyActionTarget = {
  mode: "top_up" | "claim";
  id: number;
  agentId: number;
  agentName: string;
  clientName: string;
  ptsRef?: string | null;
  topdogRef?: string | null;
  expectedCommission: number | string | null;
  commissionVat?: number | string | null;
};

// Parse decimal text as integer pennies, never through a rounded float.
function parsePence(text: string, maximum: number): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const pence = BigInt(match[1]) * BigInt(100) + BigInt((match[2] ?? "").padEnd(2, "0"));
  return pence <= BigInt(maximum) ? Number(pence) : null;
}

function decimalPounds(pence: number): string {
  return `${Math.floor(pence / 100)}.${String(pence % 100).padStart(2, "0")}`;
}

const TOP_UP_MAX_PENCE = 2_147_483_647;
const VAT_MAX_PENCE = 9_999_999_999;
const UNCERTAIN_ERROR =
  "The request could not be confirmed. Refresh the queue before retrying if the request may already have been recorded.";

export function AgentReadyActionsDialog({
  target,
  onClose,
}: {
  target: AgentReadyActionTarget;
  onClose: () => void;
}) {
  const id = useId();
  const isTopUp = target.mode === "top_up";
  const savedVat = target.commissionVat == null
    ? null
    : parsePence(String(target.commissionVat), VAT_MAX_PENCE);
  const malformedSavedVat = target.commissionVat != null && savedVat === null;
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [vat, setVat] = useState(() => savedVat === null ? "" : decimalPounds(savedVat));
  const [bookingComplete, setBookingComplete] = useState(false);
  const [keySupplier, setKeySupplier] = useState<"" | "yes" | "no">("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const utils = trpc.useUtils();
  const topUpMutation = trpc.commissionDue.requestTopUp.useMutation({ retry: false });
  const claimMutation = trpc.commissionDue.adminClaimAgentReady.useMutation({ retry: false });

  // The parent keys this component by mode, booking and agent. Also reject an
  // accidental unkeyed ownership change, and ignore callbacks after unmount.
  const identity = `${target.mode}:${target.id}:${target.agentId}`;
  const owner = useRef(identity);
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const mounted = useRef(false);
  const generation = useRef(0);
  const request = useRef(0);
  const inFlight = useRef(false);
  useEffect(() => {
    mounted.current = true;
    generation.current += 1;
    return () => {
      mounted.current = false;
      generation.current += 1;
    };
  }, []);

  const pending = submitting || topUpMutation.isPending || claimMutation.isPending;
  const amountPence = parsePence(amount, TOP_UP_MAX_PENCE);
  const vatPence = vat.trim() === "" ? null : parsePence(vat, VAT_MAX_PENCE);
  const valid = owner.current === identity && (isTopUp
    ? amountPence !== null && amountPence > 0 && note.length <= 2000
    : !malformedSavedVat && (vat.trim() === "" || vatPence !== null) && bookingComplete && keySupplier !== "");
  const missingGross = target.expectedCommission == null
    || (typeof target.expectedCommission === "string" && target.expectedCommission.trim() === "");
  const grossPence = missingGross
    ? null
    : parsePence(String(target.expectedCommission), Number.MAX_SAFE_INTEGER);
  const gross = missingGross
    ? "Not recorded"
    : grossPence === null ? String(target.expectedCommission) : decimalPounds(grossPence);

  function close() {
    if (!inFlight.current && !pending && owner.current === currentIdentity.current) onClose();
  }

  function reconcile(includeHistory: boolean) {
    // A cache refresh failure must not misreport a committed action as failed.
    void Promise.allSettled([
      utils.commissionClaims.all.invalidate(),
      utils.commissionDue.agentReadyUnclaimed.invalidate(),
      utils.commissionDue.list.invalidate(),
      utils.bookings.byId.invalidate({ id: target.id }),
      ...(includeHistory ? [
        utils.notes.list.invalidate({ bookingId: target.id }),
        utils.bookings.pipelineHistory.invalidate({ bookingId: target.id }),
      ] : []),
    ]);
  }

  function submit() {
    if (!mounted.current || !valid || pending || inFlight.current) return;
    inFlight.current = true; // Synchronous latch protects clicks before React re-renders.
    const thisRequest = ++request.current;
    const thisGeneration = generation.current;
    const isCurrent = () => mounted.current && generation.current === thisGeneration &&
      request.current === thisRequest && owner.current === currentIdentity.current;
    setSubmitting(true);
    setError(null);
    const callbacks = {
      onSuccess: () => {
        if (!isCurrent()) return;
        reconcile(true);
        toast.success(isTopUp
          ? "Top-up request recorded. Check Top-Up Required for email status."
          : "Commission claimed for the agent — moved to Processing.");
        onClose();
      },
      onError: (failure: { message: string }) => {
        if (!isCurrent()) return;
        reconcile(false);
        const message = failure.message.trim();
        const detail = message ? `${message} ${UNCERTAIN_ERROR}` : UNCERTAIN_ERROR;
        setError(detail);
        toast.error(detail);
      },
      onSettled: () => {
        if (!isCurrent()) return;
        inFlight.current = false;
        setSubmitting(false);
      },
    };
    if (isTopUp) {
      topUpMutation.mutate({
        bookingId: target.id,
        expectedAgentId: target.agentId,
        agentReadyUnclaimedOnly: true,
        amountPence: amountPence!,
        note: note.trim() || undefined,
      }, callbacks);
    } else {
      claimMutation.mutate({
        bookingId: target.id,
        expectedAgentId: target.agentId,
        vatAmount: vatPence === null ? null : vatPence / 100,
        bookingCompleteConfirmed: true,
        hasKeyTransferSupplier: keySupplier === "yes",
        confirmOutstandingActions: true,
      }, callbacks);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent
        className="portal-panel w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-lg"
        showCloseButton={!pending}
        onEscapeKeyDown={event => { if (inFlight.current || pending) event.preventDefault(); }}
        onInteractOutside={event => { if (inFlight.current || pending) event.preventDefault(); }}
      >
        <DialogHeader>
          <DialogTitle>{isTopUp ? "Request top-up" : "Claim commission on behalf of agent"}</DialogTitle>
          <DialogDescription>
            {isTopUp
              ? "Use the actual shortfall shown in PTS. Only Send top-up request records the request and notifies the agent in the portal. Email is attempted only where the agent is eligible; delivery is not guaranteed."
              : "This admin action claims for the existing agent and moves the commission to Processing, never Paid. Existing payment holds still apply."}
          </DialogDescription>
        </DialogHeader>
        <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
          <p className="font-medium">{target.clientName} — Booking #{target.id}</p>
          <p>Agent: {target.agentName} (#{target.agentId})</p>
          {target.ptsRef && <p>PTS ref: {target.ptsRef}</p>}
          {target.topdogRef && <p>TopDog ref: {target.topdogRef}</p>}
        </div>
        <div className="space-y-4">
          {isTopUp ? (
            <>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-amount`}>Top-up amount (£)</Label>
                <Input
                  id={`${id}-amount`}
                  type="text"
                  inputMode="decimal"
                  required
                  value={amount}
                  onChange={event => setAmount(event.target.value)}
                  disabled={pending}
                  aria-describedby={`${id}-amount-help`}
                  aria-invalid={amount !== "" && (amountPence === null || amountPence === 0)}
                  autoComplete="off"
                />
                <p id={`${id}-amount-help`} className="text-xs text-muted-foreground">
                  Enter a positive GBP amount, with at most two decimal places, up to £21,474,836.47. No commas or currency symbols.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-note`}>Note to agent</Label>
                <Textarea
                  id={`${id}-note`}
                  value={note}
                  onChange={event => setNote(event.target.value)}
                  maxLength={2000}
                  rows={4}
                  disabled={pending}
                  aria-invalid={note.length > 2000}
                />
                <p className="text-xs text-muted-foreground">Optional, up to 2,000 characters. The request is recorded in Top-Up Required; check that queue for email status.</p>
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-gross`}>Gross commission (£)</Label>
                <Input id={`${id}-gross`} value={gross} readOnly />
                <p className="text-xs text-muted-foreground">Saved expected commission, shown for context only. An amount is not required to move to Processing; a blank amount remains not recorded. Agent ownership is unchanged.</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-vat`}>VAT amount (£)</Label>
                <Input
                  id={`${id}-vat`}
                  type="text"
                  inputMode="decimal"
                  value={vat}
                  onChange={event => setVat(event.target.value)}
                  disabled={pending || malformedSavedVat}
                  aria-invalid={malformedSavedVat || (vat.trim() !== "" && vatPence === null)}
                  aria-describedby={`${id}-vat-help`}
                  autoComplete="off"
                />
                <p id={`${id}-vat-help`} className="text-xs text-muted-foreground">Leave blank for no VAT amount; enter 0 to record zero. At most two decimal places, up to £99,999,999.99.</p>
                {malformedSavedVat && <p role="alert" className="text-sm text-destructive">Saved VAT is invalid. Close this dialog and refresh the queue before claiming; the saved value will not be silently cleared.</p>}
              </div>
              <div className="flex items-start gap-2">
                <Checkbox
                  id={`${id}-complete`}
                  required
                  checked={bookingComplete}
                  onCheckedChange={checked => setBookingComplete(checked === true)}
                  disabled={pending}
                />
                <Label htmlFor={`${id}-complete`} className="text-sm leading-5">I have reviewed this file and confirm it is complete and ready to claim.</Label>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-supplier`}>Key transfer suppliers on this file</Label>
                <p className="text-xs text-muted-foreground">Does this file include Suntransfers / Transferz / HolidayExtras? Answer from your own file review, not on behalf of an agent confirmation.</p>
                <select
                  id={`${id}-supplier`}
                  aria-label="Key transfer suppliers on this file"
                  required
                  value={keySupplier}
                  onChange={event => setKeySupplier(event.target.value as "" | "yes" | "no")}
                  disabled={pending}
                  className="border-input h-9 w-full rounded-md border bg-background px-3 text-sm"
                >
                  <option value="">Select yes or no</option>
                  <option value="yes">Yes — Suntransfers / Transferz / HolidayExtras</option>
                  <option value="no">No — none of these suppliers</option>
                </select>
              </div>
              <p className="text-xs text-muted-foreground">By confirming the admin claim, you acknowledge any outstanding actions. Existing holds are not bypassed and this does not mark the commission Paid or send a claim notification email.</p>
            </>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter className="portal-action-row">
          <Button type="button" variant="outline" onClick={close} disabled={pending}>Cancel</Button>
          <Button type="button" onClick={submit} disabled={!valid || pending}>
            {isTopUp ? "Send top-up request" : "Confirm admin claim"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
