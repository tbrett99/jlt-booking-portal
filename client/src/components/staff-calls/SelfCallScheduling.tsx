import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import {
  callTime,
  control,
  Field,
  localDay,
  panel,
  type CallInputs,
  type CallSummary,
} from "./CallUI";
import {
  appointmentLabel,
  appointmentDuration,
  callAppointmentOptions,
  fixedDuration,
  isAppointmentType,
} from "./appointmentTypes";
import SelfSlotPicker, { type OwnedSlot } from "./SelfSlotPicker";
import { useOwnedCallQuery } from "./useOwnedCallQuery";
import { OperationStatus, useCallOperation } from "./useCallOperation";
export default function SelfCallScheduling({
  actorId,
  call,
  refresh,
}: {
  actorId: number;
  call: CallSummary;
  refresh: () => void;
}) {
  const client = trpc.useUtils().client;
  const hosts = useOwnedCallQuery(
    `own-change-hosts:${actorId}:${call.id}`,
    () => client.staffCalls.selfBookingHosts.query({ callId: call.id })
  );
  const cancel = trpc.staffCalls.selfCancel.useMutation();
  const reschedule = trpc.staffCalls.selfReschedule.useMutation();
  const reconcile = trpc.staffCalls.selfReconcile.useMutation();
  const recovery = {
    reconcile: (input: { requestId: string }) => reconcile.mutateAsync(input),
    sessionOnly: true,
    recoveryOnly: true,
  };
  const cancelOp = useCallOperation<CallInputs["selfCancel"]>(
    `jlt-self-call-cancel:${actorId}:${call.id}`,
    input => cancel.mutateAsync(input),
    refresh,
    recovery
  );
  const moveOp = useCallOperation<CallInputs["selfReschedule"]>(
    `jlt-self-call-move:${actorId}:${call.id}`,
    input => reschedule.mutateAsync(input),
    refresh,
    recovery
  );
  const [version, setVersion] = useState(call.version);
  const [mode, setMode] = useState<"cancel" | "move" | null>(null);
  const [reason, setReason] = useState("");
  const [day, setDay] = useState(() => localDay(new Date(call.startAt)));
  const [slot, setSlot] = useState<OwnedSlot | null>(null);
  const [verified, setVerified] = useState(false);
  const [review, setReview] = useState(false);
  // Only the server's original booking profile identifies the matching slots.
  // A legacy duration must never be treated as evidence of a profile.
  const options = callAppointmentOptions(call);
  const type =
    isAppointmentType(call.appointmentType) &&
    appointmentDuration(call.appointmentType, options) !== undefined
      ? call.appointmentType
      : null;
  const locked =
    cancelOp.pending || moveOp.pending || !!cancelOp.frozen || !!moveOp.frozen;
  const changed = version !== call.version;
  const eligible =
    call.format === "one_to_one" &&
    call.status === "booked" &&
    hosts.data?.some(host => host.id === call.hostUserId) &&
    !hosts.error &&
    !hosts.isFetching;
  const canChange = !!eligible && !locked && !changed;
  return (
    <section className={panel} aria-label="Manage my appointment">
      <h2 className="font-semibold">Manage your appointment</h2>
      <OperationStatus operation={cancelOp} />
      <OperationStatus operation={moveOp} />
      {changed && (
        <div className="min-w-0 space-y-2">
          <p role="alert" className="text-sm">
            This appointment has changed. Review the current details before
            continuing; the old time selection cannot be reused.
          </p>
          <Button
            variant="outline"
            disabled={locked}
            onClick={() => {
              setVersion(call.version);
              setSlot(null);
              setVerified(false);
              setReview(false);
              setMode(null);
            }} className="max-w-full h-auto min-h-9 whitespace-normal"
          >
            Use reviewed appointment
          </Button>
        </div>
      )}
      {!eligible && (
        <p className="text-sm text-muted-foreground">
          Online changes are unavailable for this appointment. Contact your host
          for help. Pending bookings are not confirmed.
        </p>
      )}
      {eligible && !type && (
        <p className="text-sm text-muted-foreground">
          The original appointment type is unavailable. Contact your host to
          change the time. You can still cancel below.
        </p>
      )}
      <fieldset disabled={!canChange} className="min-w-0 space-y-4">
        <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap gap-2 items-stretch">
          <Button
            variant="outline"
            disabled={!type}
            onClick={() => {
              setMode("move");
              setSlot(null);
              setVerified(false);
              setReview(false);
            }} className="max-w-full h-auto min-h-9 whitespace-normal"
          >
            Reschedule my call
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              setMode("cancel");
              setReview(false);
              setSlot(null);
              setVerified(false);
            }} className="max-w-full h-auto min-h-9 whitespace-normal"
          >
            Cancel my call
          </Button>
        </div>
        {mode === "cancel" && (
          <div className="min-w-0 space-y-3">
            <p className="text-sm">
              Cancel your appointment on {callTime(call.startAt)}? Your shared
              recap remains available.
            </p>
            <Field label="Cancellation reason">
              <textarea
                className={control}
                value={reason}
                maxLength={1000}
                onChange={event => setReason(event.target.value)}
              />
            </Field>
            <Button
              variant="destructive"
              disabled={!reason.trim()}
              onClick={() => {
                if (!canChange || !reason.trim()) return;
                void cancelOp.run({
                  callId: call.id,
                  expectedVersion: version,
                  reason: reason.trim(),
                });
              }} className="max-w-full h-auto min-h-9 whitespace-normal"
            >
              Confirm my cancellation
            </Button>
          </div>
        )}
        {mode === "move" && type && (
          <div className="min-w-0 space-y-4">
            <p className="text-sm">
              {appointmentLabel(type, options)}. Your existing time stays booked
              until the change is confirmed.
            </p>
            <SelfSlotPicker
              actorId={actorId}
              hostUserId={call.hostUserId}
              appointmentType={type}
              options={options}
              callId={call.id}
              day={day}
              onDay={value => {
                setDay(value);
                setReview(false);
              }}
              selected={slot}
              onSelect={value => {
                setSlot(value);
                setReview(false);
              }}
              onVerified={setVerified}
              enabled={canChange}
              disabled={locked}
              scope={`move:${call.id}:${call.version}:${call.status}:${hosts.revision}`}
            />
            {review && slot && verified ? (
              <>
                <p className="text-sm">
                  Move your appointment to {callTime(slot.startAt)} –{" "}
                  {callTime(slot.endAt)}?
                </p>
                <Button
                  onClick={() => {
                    if (
                      !canChange ||
                      !slot ||
                      !verified ||
                      !fixedDuration(slot, type, options)
                    )
                      return;
                    void moveOp.run({
                      callId: call.id,
                      expectedVersion: version,
                      startAt: new Date(slot.startAt),
                      endAt: new Date(slot.endAt),
                    });
                  }} className="max-w-full h-auto min-h-9 whitespace-normal"
                >
                  Confirm my new time
                </Button>
              </>
            ) : (
              <Button
                disabled={!slot || !verified || !canChange}
                onClick={() => setReview(true)} className="max-w-full h-auto min-h-9 whitespace-normal"
              >
                Review my new time
              </Button>
            )}
          </div>
        )}
      </fieldset>
    </section>
  );
}
