import { useEffect, useMemo } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/_core/hooks/useAuth";
import { useOwnedCallQuery } from "./useOwnedCallQuery";
import {
  appointmentDuration,
  catalogueKey,
  fixedDuration,
  type AppointmentOption,
  type AppointmentType,
} from "./appointmentTypes";
import { BookingDatePicker, shortTime } from "./BookingUI";
import {
  callTime,
  localRange,
  localZone,
  type CallInputs,
  type CallOutputs,
} from "./CallUI";
export type Slot = CallOutputs["availability"]["slots"][number];
export default function SlotPicker({
  hostUserId,
  format,
  scope = "book",
  appointmentType,
  options,
  agentIds,
  day,
  onDay,
  selected,
  onSelect,
  enabled,
  disabled = false,
  onVerified,
}: {
  hostUserId: number;
  format: CallInputs["book"]["format"];
  appointmentType?: AppointmentType;
  options?: readonly AppointmentOption[];
  scope?: string;
  agentIds: number[];
  day: string;
  onDay: (day: string) => void;
  selected: Slot | null;
  onSelect: (slot: Slot | null) => void;
  enabled: boolean;
  disabled?: boolean;
  onVerified?: (verified: boolean) => void;
}) {
  const { user } = useAuth();
  const client = trpc.useUtils().client;
  const input = useMemo(
    () => ({
      hostUserId,
      format,
      agentIds,
      ...(appointmentType ? { appointmentType } : {}),
      ...localRange(day),
    }),
    [hostUserId, format, agentIds, appointmentType, day]
  );
  const hasType =
    !appointmentType ||
    appointmentDuration(appointmentType, options) !== undefined;
  const selectionKey = `${user?.id}:${hostUserId}:${format}:${appointmentType ?? "legacy"}:${agentIds.join(",")}:${day}:${scope}:${catalogueKey(options)}`;
  const slots = useOwnedCallQuery(
    selectionKey,
    () => client.staffCalls.availability.query(input),
    enabled &&
      hasType &&
      !!hostUserId &&
      !!agentIds.length &&
      !!day &&
      !disabled
  );
  const validSlots =
    !slots.error && !slots.isFetching && slots.data?.connected
      ? slots.data.slots.filter(
          slot =>
            !appointmentType || fixedDuration(slot, appointmentType, options)
        )
      : [];
  const verified =
    enabled &&
    hasType &&
    !disabled &&
    !!day &&
    !!selected &&
    validSlots.some(
      slot =>
        +new Date(slot.startAt) === +new Date(selected.startAt) &&
        +new Date(slot.endAt) === +new Date(selected.endAt) &&
        slot.capacity >= agentIds.length
    );
  useEffect(() => {
    onVerified?.(verified);
  }, [verified, onVerified]);
  useEffect(() => {
    onSelect(null);
    onVerified?.(false);
  }, [selectionKey]);
  useEffect(() => {
    if (slots.error || slots.isFetching || !slots.data?.connected) {
      onSelect(null);
      onVerified?.(false);
    }
  }, [slots.error, slots.isFetching, slots.data?.connected]);
  return (
    <section className="min-w-0 space-y-4" aria-label="Choose an available time">
      <BookingDatePicker
        label={`Slot date (${localZone()})`}
        day={day}
        disabled={disabled}
        onDay={value => {
          onDay(value);
          onSelect(null);
          onVerified?.(false);
        }}
      />
      {!enabled ? (
        <p
          role="status"
          className="min-w-0 rounded-xl bg-muted/50 p-4 text-sm text-muted-foreground"
        >
          Choose a host and the attending agent{format === "group" ? "s" : ""}{" "}
          to see available times.
        </p>
      ) : slots.error ? (
        <p
          role="alert"
          className="min-w-0 rounded-xl bg-red-50 p-4 text-sm text-red-800"
        >
          Availability could not be verified: {slots.error.message}. No stored
          slots are offered.
        </p>
      ) : slots.isFetching || slots.isLoading ? (
        <p role="status" className="min-w-0 rounded-xl bg-muted/50 p-4 text-sm">
          Checking available times…
        </p>
      ) : !slots.data?.connected ? (
        <p
          role="status"
          className="min-w-0 rounded-xl bg-amber-50 p-4 text-sm text-amber-900"
        >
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
            {validSlots
              .filter(slot => slot.capacity >= agentIds.length)
              .map(slot => {
                const active =
                  !!selected &&
                  +new Date(selected.startAt) === +new Date(slot.startAt) &&
                  +new Date(selected.endAt) === +new Date(slot.endAt);
                return (
                  <Button
                    type="button"
                    key={new Date(slot.startAt).toISOString()}
                    variant={active ? "default" : "outline"}
                    disabled={disabled}
                    aria-pressed={active}
                    aria-label={`${callTime(slot.startAt)} – ${callTime(slot.endAt)}${format === "group" ? ` · capacity ${slot.capacity}` : ""}`}
                    className="h-auto min-w-0 flex-col gap-1 whitespace-normal px-2 py-3 max-w-full h-auto min-h-9 whitespace-normal"
                    onClick={() => onSelect(slot)}
                  >
                    <span>
                      {shortTime(slot.startAt)} – {shortTime(slot.endAt)}
                    </span>
                    {format === "group" && (
                      <span className="text-xs font-normal">
                        capacity {slot.capacity}
                      </span>
                    )}
                  </Button>
                );
              })}
          </div>
          {!validSlots.some(slot => slot.capacity >= agentIds.length) && (
            <p className="min-w-0 rounded-xl border border-dashed p-5 text-sm text-muted-foreground">
              No available times for these attendees on this date. Choose
              another day.
            </p>
          )}
        </>
      )}
      {selected &&
        !validSlots.some(
          slot =>
            +new Date(slot.startAt) === +new Date(selected.startAt) &&
            +new Date(slot.endAt) === +new Date(selected.endAt) &&
            slot.capacity >= agentIds.length
        ) && (
          <p role="alert" className="text-sm text-amber-800">
            This time needs checking again before you can book.
          </p>
        )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={!enabled || disabled || slots.isFetching}
        onClick={() => {
          onSelect(null);
          onVerified?.(false);
          void slots.refetch();
        }} className="max-w-full h-auto min-h-9 whitespace-normal"
      >
        Re-check availability
      </Button>
    </section>
  );
}
