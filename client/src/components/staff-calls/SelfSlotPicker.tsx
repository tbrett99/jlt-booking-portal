import { useEffect, useMemo } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { callTime, localRange, localZone } from "./CallUI";
import { BookingDatePicker, shortTime } from "./BookingUI";
import {
  appointmentDuration,
  catalogueKey,
  fixedDuration,
  type AppointmentOption,
  type AppointmentType,
} from "./appointmentTypes";
import { useOwnedCallQuery } from "./useOwnedCallQuery";
import type { Slot } from "./SlotPicker";
export type OwnedSlot = Slot & { selectionKey: string };
export default function SelfSlotPicker({
  actorId,
  hostUserId,
  appointmentType,
  options,
  day,
  onDay,
  selected,
  onSelect,
  onVerified,
  enabled,
  disabled = false,
  scope = "book",
  bookingLinkToken,
  callId,
}: {
  actorId: number;
  hostUserId: number;
  appointmentType: AppointmentType;
  options?: readonly AppointmentOption[];
  day: string;
  onDay: (day: string) => void;
  selected: OwnedSlot | null;
  onSelect: (slot: OwnedSlot | null) => void;
  onVerified: (verified: boolean) => void;
  enabled: boolean;
  disabled?: boolean;
  scope?: string;
  bookingLinkToken?: string;
  callId?: number;
}) {
  const client = trpc.useUtils().client;
  const input = useMemo(
    () => ({
      hostUserId,
      appointmentType,
      ...localRange(day),
      ...(bookingLinkToken ? { bookingLinkToken } : {}),
      ...(callId ? { callId } : {}),
    }),
    [hostUserId, appointmentType, day, bookingLinkToken, callId]
  );
  const hasType = appointmentDuration(appointmentType, options) !== undefined;
  const key = `${actorId}:${hostUserId}:${appointmentType}:${day}:${scope}:${bookingLinkToken ?? "public"}:${callId ?? "new"}:${catalogueKey(options)}`;
  const slots = useOwnedCallQuery(
    key,
    () => client.staffCalls.selfAvailability.query(input),
    enabled && hasType && !!day && !!hostUserId && !disabled
  );
  const selectionKey = `${key}:${slots.revision}`;
  const available =
    !slots.error && !slots.isFetching && slots.data?.connected
      ? slots.data.slots.filter(
          slot =>
            fixedDuration(slot, appointmentType, options) && slot.capacity >= 1
        )
      : [];
  const valid =
    enabled &&
    hasType &&
    !disabled &&
    !!selected &&
    selected.selectionKey === selectionKey &&
    available.some(
      slot =>
        +new Date(slot.startAt) === +new Date(selected.startAt) &&
        +new Date(slot.endAt) === +new Date(selected.endAt)
    );
  useEffect(() => {
    onVerified(valid);
  }, [valid, onVerified]);
  useEffect(() => {
    onSelect(null);
    onVerified(false);
  }, [key]);
  useEffect(() => {
    if (slots.error || slots.isFetching || !slots.data?.connected) {
      onSelect(null);
      onVerified(false);
    }
  }, [slots.error, slots.isFetching, slots.data?.connected]);
  return (
    <section className="min-w-0 space-y-3" aria-label="Choose an available time">
      <BookingDatePicker
        label={`Slot date (${localZone()})`}
        day={day}
        disabled={disabled}
        onDay={value => {
          onSelect(null);
          onVerified(false);
          onDay(value);
        }}
      />
      {!enabled ? (
        <p role="status" className="text-sm">
          Choose a host to see available times.
        </p>
      ) : slots.error ? (
        <p role="alert" className="text-sm text-red-800">
          Availability could not be checked. No stored times are offered.{" "}
          {slots.error.message}
        </p>
      ) : slots.isFetching ? (
        <p role="status" className="text-sm">
          Checking available times…
        </p>
      ) : !slots.data?.connected ? (
        <p role="status" className="text-sm">
          {slots.data?.message || "This calendar is not ready for bookings."}
        </p>
      ) : (
        <>
          <p className="text-sm font-medium">Available times</p>
          <div
            className="portal-form-grid min-w-0 grid grid-cols-1 gap-2 sm:grid-cols-3"
            role="group"
            aria-label="Available appointment times"
          >
            {available.map(slot => (
              <Button
                type="button"
                key={new Date(slot.startAt).toISOString()}
                variant={
                  valid &&
                  +new Date(selected!.startAt) === +new Date(slot.startAt)
                    ? "default"
                    : "outline"
                }
                aria-pressed={
                  valid &&
                  +new Date(selected!.startAt) === +new Date(slot.startAt)
                }
                aria-label={`${callTime(slot.startAt)} – ${callTime(slot.endAt)}`}
                disabled={disabled}
                className="h-auto min-w-0 whitespace-normal px-2 py-3 max-w-full h-auto min-h-9 whitespace-normal"
                onClick={() => {
                  onSelect({ ...slot, selectionKey });
                  onVerified(true);
                }}
              >
                {shortTime(slot.startAt)} – {shortTime(slot.endAt)}
              </Button>
            ))}
          </div>
          {!available.length && (
            <p className="min-w-0 rounded-xl border border-dashed p-5 text-sm text-muted-foreground">
              No available times for this date and call type. Try another date.
            </p>
          )}
        </>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={!enabled || disabled || slots.isFetching}
        onClick={() => {
          onSelect(null);
          onVerified(false);
          void slots.refetch();
        }} className="max-w-full h-auto min-h-9 whitespace-normal"
      >
        Re-check availability
      </Button>
    </section>
  );
}
