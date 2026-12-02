import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { STAFF_CALL_REASONS } from "@shared/staff-calls";
import {
  callTime,
  control,
  Field,
  localDay,
  localZone,
  reasonLabel,
  type CallInputs,
  type Host,
} from "./CallUI";
import {
  appointmentLabel,
  fixedDuration,
  type AppointmentType,
} from "./appointmentTypes";
import {
  AppointmentTypeCards,
  BookingStep,
  BookingSummary,
  bookingGrid,
  bookingSurface,
} from "./BookingUI";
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
      : hosts.length === 1
        ? hosts[0].id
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
  const hostName =
    hosts.find(host => host.id === hostId)?.name ||
    (hosts.some(host => host.id === hostId) ? `Host #${hostId}` : undefined);
  function reset() {
    setSlot(null);
    setVerified(false);
    setReview(false);
  }
  return (
    <section className={bookingSurface} aria-label="Book my call">
      <header className="space-y-3 border-b p-5 sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
              A little support, at a time that suits you
            </p>
            <h2 className="mt-2 text-xl font-semibold">
              Book a call for yourself
            </h2>
          </div>
          <Button variant="ghost" disabled={operation.pending} onClick={close}>
            Close booking
          </Button>
        </div>
        <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
          Choose your host and call type, then find a time. Your signed-in
          Portal account is the attendee — no extra details needed.
        </p>
        <OperationStatus operation={operation} />
      </header>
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
        <fieldset className={bookingGrid} disabled={locked}>
          <legend className="sr-only">Your support call booking</legend>
          <div className="grid min-w-0 gap-7 p-5 sm:p-6 @[48rem]:grid-cols-2 @[48rem]:[&>section:first-child]:row-span-2">
            <BookingStep
              number={1}
              title="Choose your call"
              description="Who would you like to speak with, and what kind of support do you need?"
            >
              <div className="space-y-5">
                <div className="max-w-sm">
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
                </div>
                <AppointmentTypeCards
                  value={appointmentType}
                  disabled={locked}
                  onChange={value => {
                    setType(value);
                    reset();
                  }}
                />
              </div>
            </BookingStep>
            <BookingStep
              number={2}
              title="Find a time"
              description={`Available times are shown in ${localZone()}. Your call length is set by the call type.`}
            >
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
            </BookingStep>
            <BookingStep
              number={3}
              title="Help your host prepare"
              description="Choose a reason for your call. Add a short agenda if there’s anything you’d like to cover."
            >
              <div className="space-y-4">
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
                    className={`${control} min-h-24 resize-y`}
                    maxLength={1000}
                    required={reason === "other"}
                    placeholder="What would you like to talk through?"
                    value={agenda}
                    onChange={event => {
                      setAgenda(event.target.value);
                      setReview(false);
                    }}
                  />
                </Field>
              </div>
            </BookingStep>
          </div>
          <aside
            className="border-t bg-muted/30 p-5 @[64rem]:border-l @[64rem]:border-t-0"
            aria-label="Your booking summary"
          >
            <div className="space-y-5 lg:sticky lg:top-5">
              <BookingSummary
                hostName={hostName}
                appointmentType={appointmentType}
                slot={verified ? slot : null}
                attendee="You · signed-in Portal account"
              />
              <BookingStep number={4} title="Review & confirm">
                <div className="space-y-4">
                  {review && valid && slot ? (
                    <section
                      className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-950"
                      aria-label="Review my booking"
                      aria-live="polite"
                    >
                      <h3 className="font-semibold">Review your booking</h3>
                      <p className="text-sm">
                        {appointmentLabel(appointmentType)} with {hostName}
                      </p>
                      <p className="text-sm">
                        {callTime(slot.startAt)} – {callTime(slot.endAt)} (
                        {localZone()})
                      </p>
                      <p className="text-sm">
                        {reasonLabel(reason, STAFF_CALL_REASONS)}
                      </p>
                      {agenda.trim() && (
                        <p className="whitespace-pre-wrap break-words text-sm">
                          {agenda.trim()}
                        </p>
                      )}
                      <p className="text-xs leading-5">
                        The time is only confirmed after the calendar accepts
                        your booking.
                      </p>
                    </section>
                  ) : (
                    <p className="text-sm leading-6 text-muted-foreground">
                      Choose a time and call reason, then review the details
                      before confirming.
                    </p>
                  )}
                  <Button
                    type="submit"
                    className="h-auto min-h-11 w-full whitespace-normal"
                    disabled={!valid || locked}
                  >
                    {operation.pending
                      ? "Sending booking…"
                      : review
                        ? "Confirm my booking"
                        : "Review my booking"}
                  </Button>
                  <p className="text-xs leading-5 text-muted-foreground">
                    Personal Google Calendar events are not displayed here.
                    Connected calendar commitments block unavailable times.
                  </p>
                </div>
              </BookingStep>
            </div>
          </aside>
        </fieldset>
      </form>
    </section>
  );
}
