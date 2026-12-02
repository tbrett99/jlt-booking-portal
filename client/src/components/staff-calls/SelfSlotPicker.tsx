import { useEffect, useMemo } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { callTime, control, Field, localRange, localZone } from "./CallUI";
import { fixedDuration, type AppointmentType } from "./appointmentTypes";
import { useOwnedCallQuery } from "./useOwnedCallQuery";
import type { Slot } from "./SlotPicker";
export type OwnedSlot = Slot & { selectionKey: string };
export default function SelfSlotPicker({
  actorId,
  hostUserId,
  appointmentType,
  day,
  onDay,
  selected,
  onSelect,
  onVerified,
  enabled,
  disabled = false,
  scope = "book",
}: {
  actorId: number;
  hostUserId: number;
  appointmentType: AppointmentType;
  day: string;
  onDay: (day: string) => void;
  selected: OwnedSlot | null;
  onSelect: (slot: OwnedSlot | null) => void;
  onVerified: (verified: boolean) => void;
  enabled: boolean;
  disabled?: boolean;
  scope?: string;
}) {
  const client = trpc.useUtils().client;
  const input = useMemo(
    () => ({ hostUserId, appointmentType, ...localRange(day) }),
    [hostUserId, appointmentType, day]
  );
  const key = `${actorId}:${hostUserId}:${appointmentType}:${day}:${scope}`;
  const slots = useOwnedCallQuery(
    key,
    () => client.staffCalls.selfAvailability.query(input),
    enabled && !!day && !!hostUserId && !disabled
  );
  const selectionKey = `${key}:${slots.revision}`;
  const available =
    !slots.error && !slots.isFetching && slots.data?.connected
      ? slots.data.slots.filter(
          slot => fixedDuration(slot, appointmentType) && slot.capacity >= 1
        )
      : [];
  const valid =
    enabled &&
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
    <section className="space-y-3" aria-label="Choose an available time">
      <Field label={`Slot date (${localZone()})`}>
        <input
          type="date"
          className={control}
          value={day}
          disabled={disabled}
          onChange={event => {
            onSelect(null);
            onVerified(false);
            onDay(event.target.value);
          }}
        />
      </Field>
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
          <div className="grid gap-2 sm:grid-cols-2">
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
                disabled={disabled}
                className="h-auto whitespace-normal py-3"
                onClick={() => {
                  onSelect({ ...slot, selectionKey });
                  onVerified(true);
                }}
              >
                {callTime(slot.startAt)} – {callTime(slot.endAt)}
              </Button>
            ))}
          </div>
          {!available.length && (
            <p className="text-sm">
              No available times for this date and call type. Try another date.
            </p>
          )}
        </>
      )}
      <Button
        type="button"
        variant="ghost"
        disabled={!enabled || disabled || slots.isFetching}
        onClick={() => {
          onSelect(null);
          onVerified(false);
          void slots.refetch();
        }}
      >
        Re-check availability
      </Button>
    </section>
  );
}
