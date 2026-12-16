import { useEffect, useMemo, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { type StaffCallAdHocCheckResult } from "@shared/staff-calls";
import { control, Field, localDay, localZone, type CallInputs } from "./CallUI";
import {
  appointmentDuration,
  catalogueKey,
  type AppointmentOption,
  type AppointmentType,
} from "./appointmentTypes";
import type { Slot } from "./SlotPicker";

const CHECK_FRESH_MS = 60_000;
const CHECK_DEADLINE_MS = 20_000;
export type AdHocVerification = {
  overrideBusy: boolean;
  checkedAt: Date;
};
type CheckInput = CallInputs["checkAdHoc"];
type CheckResult = StaffCallAdHocCheckResult;

function sameLocalMinute(date: Date, day: string, time: string) {
  return (
    Number.isFinite(+date) &&
    localDay(date) === day &&
    `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}` ===
      time
  );
}
/** Date's default gap normalisation and implicit choice of a repeated hour are unsafe here. */
export function manualCallStart(day: string, time: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(time))
    return { error: "Choose a date and time." };
  const startAt = new Date(`${day}T${time}:00`);
  if (!sameLocalMinute(startAt, day, time))
    return {
      error:
        "This local time does not exist. Choose another time (check daylight saving changes).",
    };
  const offsets = new Set<number>();
  for (const hours of [-48, -24, 0, 24, 48])
    offsets.add(new Date(+startAt + hours * 3_600_000).getTimezoneOffset());
  const wall = Date.parse(`${day}T${time}:00Z`);
  const matches = Array.from(offsets).filter(offset =>
    sameLocalMinute(new Date(wall + offset * 60_000), day, time)
  );
  if (matches.length !== 1)
    return {
      error:
        "This local time occurs twice during a daylight saving change. Choose an unambiguous time.",
    };
  if (+startAt <= Date.now())
    return { error: "Choose a future date and time." };
  return { startAt };
}
export function utcOffset(date: Date) {
  const offset = -date.getTimezoneOffset();
  return `UTC${offset < 0 ? "−" : "+"}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0")}:${String(Math.abs(offset) % 60).padStart(2, "0")}`;
}
export function freshAdHocCheck(checkedAt: Date) {
  return (
    checkedAt instanceof Date &&
    Number.isFinite(+checkedAt) &&
    Date.now() - +checkedAt <= CHECK_FRESH_MS &&
    +checkedAt <= Date.now() + 5_000
  );
}
function matchesCheck(value: CheckResult, input: CheckInput, actorId: number) {
  return (
    value?.actorId === actorId &&
    value.hostUserId === input.hostUserId &&
    value.appointmentType === input.appointmentType &&
    value.startAt instanceof Date &&
    value.endAt instanceof Date &&
    +value.startAt === +input.startAt &&
    +value.endAt === +input.endAt &&
    Array.isArray(value.agentIds) &&
    value.agentIds.length === 1 &&
    value.agentIds[0] === input.agentIds[0] &&
    freshAdHocCheck(value.checkedAt) &&
    [
      "available",
      "confirmation_required",
      "leave_blocked",
      "unavailable",
    ].includes(value.status) &&
    typeof value.message === "string"
  );
}

export default function AdHocCallTime({
  actorId,
  ownerKey,
  hostUserId,
  appointmentType,
  options,
  agentIds,
  initialDay,
  enabled,
  disabled,
  onSelect,
}: {
  actorId: number;
  ownerKey: string;
  hostUserId: number;
  appointmentType: AppointmentType;
  options?: readonly AppointmentOption[];
  agentIds: number[];
  initialDay: string;
  enabled: boolean;
  disabled: boolean;
  onSelect: (slot: Slot | null, verification?: AdHocVerification) => void;
}) {
  const client = trpc.useUtils().client;
  const [day, setDay] = useState(initialDay);
  const [time, setTime] = useState("");
  const [consent, setConsent] = useState(false);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const parsed = useMemo(() => manualCallStart(day, time), [day, time]);
  const startAt = parsed.startAt;
  const minutes = appointmentDuration(appointmentType, options);
  const endAt =
    startAt && minutes !== undefined
      ? new Date(+startAt + minutes * 60_000)
      : undefined;
  const identity = JSON.stringify([
    ownerKey,
    hostUserId,
    agentIds,
    appointmentType,
    catalogueKey(options),
    day,
    time,
    enabled,
    disabled,
  ]);
  const scope = useRef({ identity, sequence: 0, alive: true });
  if (scope.current.identity !== identity) {
    scope.current.alive = false;
    scope.current = { identity, sequence: 0, alive: true };
  }
  const owner = scope.current;
  const [resultOwner, setResultOwner] = useState<typeof owner>();
  const checked =
    resultOwner === owner && result && freshAdHocCheck(result.checkedAt)
      ? result
      : null;
  const permitted =
    !!checked &&
    (checked.status === "available" ||
      (checked.status === "confirmation_required" && consent));
  const currentCallback = useRef(onSelect);
  currentCallback.current = onSelect;

  useEffect(() => {
    owner.alive = true;
    setConsent(false);
    setResult(null);
    setPending(false);
    setError("");
    currentCallback.current(null);
    return () => {
      owner.alive = false;
      owner.sequence++;
    };
  }, [owner]);
  useEffect(() => {
    if (!enabled || disabled || !permitted || !checked) {
      onSelect(null);
      return;
    }
    onSelect(
      { startAt: checked.startAt, endAt: checked.endAt, capacity: 1 },
      {
        overrideBusy: checked.status === "confirmation_required",
        checkedAt: checked.checkedAt,
      }
    );
  }, [checked, permitted, enabled, disabled, onSelect]);
  useEffect(() => {
    if (!checked) return;
    const timer = setTimeout(
      () => {
        if (scope.current !== owner || !owner.alive) return;
        setResult(null);
        setConsent(false);
        setError(
          "This check has expired. Check the time again before booking."
        );
        currentCallback.current(null);
      },
      Math.max(0, +checked.checkedAt + CHECK_FRESH_MS - Date.now())
    );
    return () => clearTimeout(timer);
  }, [checked, owner]);

  async function check() {
    if (
      !enabled ||
      disabled ||
      pending ||
      !startAt ||
      !endAt ||
      +startAt <= Date.now() ||
      agentIds.length !== 1
    )
      return;
    const sequence = ++owner.sequence;
    const current = () =>
      owner.alive && scope.current === owner && owner.sequence === sequence;
    const input: CheckInput = {
      hostUserId,
      appointmentType,
      startAt,
      endAt,
      agentIds: [...agentIds],
    };
    setResult(null);
    setResultOwner(undefined);
    setConsent(false);
    setError("");
    setPending(true);
    onSelect(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const response = await Promise.race([
        client.staffCalls.checkAdHoc.query(input),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  "The time check timed out. Check again before booking."
                )
              ),
            CHECK_DEADLINE_MS
          );
        }),
      ]);
      if (!current()) return;
      if (!matchesCheck(response, input, actorId))
        throw new Error(
          "The time check could not be verified for these exact choices. Check again."
        );
      setResult(response);
      setResultOwner(owner);
    } catch (failure) {
      if (current())
        setError(
          failure instanceof Error
            ? failure.message
            : "The time could not be checked. Try again."
        );
    } finally {
      if (timer) clearTimeout(timer);
      if (current()) setPending(false);
    }
  }

  return (
    <section
      aria-label="Ad-hoc call time"
      className="min-w-0 space-y-3 rounded-xl border bg-muted/20 p-3"
    >
      <p className="text-sm text-muted-foreground">
        Manual 1:1 time · {minutes ?? "unavailable"} minutes · {localZone()}.
        Check this exact time before booking.
      </p>
      <div className="portal-form-grid min-w-0 grid gap-3 sm:grid-cols-2">
        <Field label={`Ad-hoc date (${localZone()})`}>
          <input
            type="date"
            className={control}
            value={day}
            min={localDay()}
            disabled={disabled}
            onChange={event => setDay(event.target.value)}
          />
        </Field>
        <Field label={`Ad-hoc time (${localZone()})`}>
          <input
            type="time"
            className={control}
            value={time}
            disabled={disabled}
            onChange={event => setTime(event.target.value)}
          />
        </Field>
      </div>
      {time && parsed.error && (
        <p role="alert" className="text-sm text-red-800">
          {parsed.error}
        </p>
      )}
      {startAt && endAt && (
        <p className="text-xs text-muted-foreground">
          {startAt.toLocaleString()} ({utcOffset(startAt)}) –{" "}
          {endAt.toLocaleString()} ({utcOffset(endAt)}). Timezone: {localZone()}
          .
        </p>
      )}
      {!enabled && (
        <p role="status" className="text-sm text-muted-foreground">
          Choose an authorised host and exactly one agent first.
        </p>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!enabled || disabled || pending || !startAt || !endAt}
        onClick={() => void check()} className="max-w-full h-auto min-h-9 whitespace-normal"
      >
        {pending ? "Checking time…" : "Check time"}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-red-800">
          {error}
        </p>
      )}
      {checked?.status === "available" && (
        <p role="status" className="text-sm text-emerald-800">
          This time is available. Availability and approved leave are checked
          again when booking.
        </p>
      )}
      {checked?.status === "confirmation_required" && (
        <div
          role="alert"
          className="min-w-0 space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"
        >
          <p>
            This time may overlap an existing appointment. Booking anyway
            creates an overlapping call; the existing appointment will not be
            moved or cancelled.
          </p>
          <label className="min-w-0 flex items-start gap-2">
            <input
              type="checkbox"
              checked={consent}
              disabled={disabled}
              onChange={event => setConsent(event.target.checked)}
            />
            <span>I understand this may overlap an existing appointment</span>
          </label>
        </div>
      )}
      {checked?.status === "leave_blocked" && (
        <p role="alert" className="text-sm text-red-800">
          Approved leave blocks this time. It cannot be overridden. Choose
          another time.
        </p>
      )}
      {checked?.status === "unavailable" && (
        <p role="alert" className="text-sm text-red-800">
          This time is unavailable or could not be safely verified. It cannot be
          overridden. Resolve any pending booking or choose another time.
        </p>
      )}
    </section>
  );
}
