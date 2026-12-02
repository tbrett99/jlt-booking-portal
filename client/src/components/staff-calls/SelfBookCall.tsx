import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { STAFF_CALL_REASONS } from "@shared/staff-calls";
import {
  callTime,
  control,
  Field,
  localDay,
  panel,
  reasonLabel,
  type CallInputs,
  type Host,
} from "./CallUI";
import {
  APPOINTMENT_TYPES,
  appointmentLabel,
  fixedDuration,
  type AppointmentType,
} from "./appointmentTypes";
import SelfSlotPicker, { type OwnedSlot } from "./SelfSlotPicker";
import { OperationStatus, useCallOperation } from "./useCallOperation";
export default function SelfBookCall({
  actorId,
  hosts,
  initialHostId,
  hostRevision,
  close,
  onBooked,
}: {
  actorId: number;
  hosts: Host[];
  initialHostId?: number;
  hostRevision: number;
  close: () => void;
  onBooked: () => void;
}) {
  const [hostId, setHostId] = useState(() =>
    initialHostId && hosts.some(host => host.id === initialHostId)
      ? initialHostId
      : 0
  );
  const [appointmentType, setType] = useState<AppointmentType>("support");
  const [day, setDay] = useState(() => localDay());
  const [slot, setSlot] = useState<OwnedSlot | null>(null);
  const [verified, setVerified] = useState(false);
  const [reason, setReason] = useState<
    CallInputs["selfBook"]["reasonKey"] | ""
  >("");
  const [agenda, setAgenda] = useState("");
  const [review, setReview] = useState(false);
  const book = trpc.staffCalls.selfBook.useMutation();
  const reconcile = trpc.staffCalls.selfReconcile.useMutation();
  const operation = useCallOperation<CallInputs["selfBook"]>(
    `jlt-self-call-book:${actorId}`,
    input => book.mutateAsync(input),
    onBooked,
    {
      reconcile: input => reconcile.mutateAsync(input),
      sessionOnly: true,
      recoveryOnly: true,
    }
  );
  const locked = operation.pending || !!operation.frozen;
  const valid =
    hosts.some(host => host.id === hostId) &&
    !!reason &&
    (reason !== "other" || agenda.trim().length >= 3) &&
    !!slot &&
    fixedDuration(slot, appointmentType) &&
    verified;
  function reset() {
    setSlot(null);
    setVerified(false);
    setReview(false);
  }
  return (
    <section className={panel} aria-label="Book my call">
      <div className="flex flex-wrap justify-between gap-3">
        <h2 className="text-xl font-semibold">Book a call for yourself</h2>
        <Button variant="ghost" disabled={operation.pending} onClick={close}>
          Close booking
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Your signed-in Portal account is the attendee. Personal Google Calendar
        events are not displayed here; connected calendar commitments block
        available booking times.
      </p>
      <OperationStatus operation={operation} />
      <form
        onSubmit={event => {
          event.preventDefault();
          if (!valid || locked || !slot || !reason) return;
          if (!review) {
            setReview(true);
            return;
          }
          void operation.run({
            hostUserId: hostId,
            appointmentType,
            reasonKey: reason,
            ...(agenda.trim() ? { reasonExplanation: agenda.trim() } : {}),
            startAt: new Date(slot.startAt),
            endAt: new Date(slot.endAt),
          });
        }}
      >
        <fieldset className="space-y-4" disabled={locked}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Call host">
              <select
                className={control}
                required
                value={hostId || ""}
                onChange={event => {
                  setHostId(Number(event.target.value));
                  reset();
                }}
              >
                <option value="">Select a host</option>
                {hosts.map(host => (
                  <option key={host.id} value={host.id}>
                    {host.name || `Host #${host.id}`}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Call type">
              <select
                className={control}
                value={appointmentType}
                onChange={event => {
                  setType(event.target.value as AppointmentType);
                  reset();
                }}
              >
                {APPOINTMENT_TYPES.map(type => (
                  <option key={type.key} value={type.key}>
                    {type.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <SelfSlotPicker
            actorId={actorId}
            hostUserId={hostId}
            appointmentType={appointmentType}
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
            enabled={hosts.some(host => host.id === hostId)}
            disabled={locked}
            scope={`book:${hostRevision}`}
          />
          <Field label="Call reason">
            <select
              className={control}
              required
              value={reason}
              onChange={event => {
                setReason(event.target.value as typeof reason);
                setReview(false);
              }}
            >
              <option value="">Select a reason</option>
              {STAFF_CALL_REASONS.map(item => (
                <option key={item.key} value={item.key}>
                  {item.label}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label={
              reason === "other"
                ? "Brief agenda (required for Other)"
                : "Brief agenda (optional)"
            }
          >
            <textarea
              className={control}
              maxLength={1000}
              required={reason === "other"}
              value={agenda}
              onChange={event => {
                setAgenda(event.target.value);
                setReview(false);
              }}
            />
          </Field>
          {review && valid && slot && (
            <section
              className="space-y-2 rounded-lg bg-muted p-4"
              aria-label="Review my booking"
            >
              <h3 className="font-semibold">Review your booking</h3>
              <p className="text-sm">
                {appointmentLabel(appointmentType)} with{" "}
                {hosts.find(host => host.id === hostId)?.name ||
                  `Host #${hostId}`}
              </p>
              <p className="text-sm">
                {callTime(slot.startAt)} – {callTime(slot.endAt)}
              </p>
              <p className="text-sm">
                {reasonLabel(reason, STAFF_CALL_REASONS)}
              </p>
              <p className="text-xs">
                The time is only confirmed after the calendar accepts your
                booking.
              </p>
            </section>
          )}
          <Button type="submit" disabled={!valid || locked}>
            {operation.pending
              ? "Sending booking…"
              : review
                ? "Confirm my booking"
                : "Review my booking"}
          </Button>
        </fieldset>
      </form>
    </section>
  );
}
