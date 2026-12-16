import { type ReactNode } from "react";
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  UserRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  appointmentOptions,
  appointmentLabel,
  type AppointmentOption,
  type AppointmentType,
} from "./appointmentTypes";
import {
  callTime,
  control,
  Field,
  localDay,
  localZone,
  shiftLocalDay,
} from "./CallUI";

export const bookingSurface =
  "portal-panel @container min-w-0 overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-sm";
export const bookingGrid =
  "min-w-0 grid grid-cols-1 gap-0 @[64rem]:grid-cols-[minmax(0,1fr)_18rem]";

const descriptions = {
  support: "A quick question, a little guidance or help getting unstuck.",
  accountability: "Talk through your progress, priorities and next steps.",
  orbit_support: "Get help with an Orbit enquiry, quote or booking.",
} as const;

export function AppointmentTypeCards({
  value,
  onChange,
  options,
  disabled = false,
}: {
  value: AppointmentType;
  onChange: (value: AppointmentType) => void;
  options?: readonly AppointmentOption[];
  disabled?: boolean;
}) {
  return (
    <fieldset
      className="min-w-0 space-y-2"
      disabled={disabled}
      aria-label="Call type"
    >
      <legend className="mb-2 text-sm font-medium">Call type</legend>
      {!appointmentOptions(options).length && (
        <p role="status" className="text-sm text-muted-foreground">
          No call types are available for this host.
        </p>
      )}
      {appointmentOptions(options).map(type => (
        <label key={type.key} className="group relative block cursor-pointer">
          <input
            type="radio"
            name="appointmentType"
            value={type.key}
            aria-label={appointmentLabel(type.key, options)}
            checked={value === type.key}
            onChange={() => onChange(type.key)}
            className="peer sr-only"
          />
          <span className="min-w-0 flex items-start gap-3 rounded-xl border bg-white p-4 transition-colors peer-checked:border-primary peer-checked:bg-[#E6F4F1] peer-focus-visible:ring-2 peer-focus-visible:ring-primary peer-focus-visible:ring-offset-2 peer-disabled:cursor-not-allowed peer-disabled:opacity-60">
            <span
              className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border ${value === type.key ? "border-primary bg-primary text-white" : "border-muted-foreground/40"}`}
              aria-hidden="true"
            >
              {value === type.key && <Check size={13} />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold leading-5">
                {appointmentLabel(type.key, options)}
              </span>
              <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                {type.description ??
                  (options === undefined
                    ? descriptions[type.key as keyof typeof descriptions]
                    : undefined)}
              </span>
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export function BookingStep({
  number,
  title,
  description,
  children,
}: {
  number: number;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 space-y-4" aria-label={`${number}. ${title}`}>
      <div className="min-w-0 flex items-start gap-3">
        <span
          className="min-w-0 flex size-7 shrink-0 items-center justify-center rounded-full bg-[#E6F4F1] text-xs font-bold text-primary"
          aria-hidden="true"
        >
          {number}
        </span>
        <div className="min-w-0 pt-0.5">
          <h3 className="text-base font-semibold tracking-tight">{title}</h3>
          {description && (
            <p className="mt-1 text-sm leading-5 text-muted-foreground">
              {description}
            </p>
          )}
        </div>
      </div>
      <div className="min-w-0 space-y-4 sm:pl-10">{children}</div>
    </section>
  );
}

export function BookingSummary({
  hostName,
  appointmentType,
  options,
  slot,
  attendee,
  children,
  group = false,
}: {
  hostName?: string;
  appointmentType: AppointmentType;
  options?: readonly AppointmentOption[];
  slot: { startAt: Date | string; endAt: Date | string } | null;
  attendee?: string;
  children?: ReactNode;
  group?: boolean;
}) {
  return (
    <aside
      className="min-w-0 space-y-5 break-words lg:sticky lg:top-5"
      aria-label="Booking summary"
    >
      <div>
        <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
          Your booking
        </p>
        <h3 className="mt-2 text-xl font-semibold tracking-tight">
          {hostName || "Choose a call host"}
        </h3>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {group
            ? "Private group call"
            : appointmentLabel(appointmentType, options)}
        </p>
      </div>
      <dl className="min-w-0 space-y-4 border-y py-5 text-sm">
        <div className="portal-action-row flex-col sm:flex-row min-w-0 flex gap-3 items-stretch">
          <CalendarDays
            size={17}
            className="mt-0.5 shrink-0 text-emerald-700"
            aria-hidden="true"
          />
          <div>
            <dt className="font-medium">Date & time</dt>
            <dd className="mt-1 leading-6 text-muted-foreground">
              {slot ? (
                <>
                  {callTime(slot.startAt)}
                  <br />
                  Ends {shortTime(slot.endAt)}
                </>
              ) : (
                "Choose an available time"
              )}
            </dd>
          </div>
        </div>
        <div className="portal-action-row flex-col sm:flex-row min-w-0 flex gap-3 items-stretch">
          <Clock3
            size={17}
            className="mt-0.5 shrink-0 text-emerald-700"
            aria-hidden="true"
          />
          <div>
            <dt className="font-medium">Time zone</dt>
            <dd className="mt-1 break-words text-muted-foreground">
              {localZone()}
            </dd>
          </div>
        </div>
        {attendee && (
          <div className="portal-action-row flex-col sm:flex-row min-w-0 flex gap-3 items-stretch">
            <UserRound
              size={17}
              className="mt-0.5 shrink-0 text-emerald-700"
              aria-hidden="true"
            />
            <div>
              <dt className="font-medium">Attending</dt>
              <dd className="mt-1 break-words leading-6 text-muted-foreground">
                {attendee}
              </dd>
            </div>
          </div>
        )}
      </dl>
      {children}
      <p className="text-xs leading-5 text-muted-foreground">
        Your time is confirmed only after the calendar accepts the booking.
      </p>
    </aside>
  );
}

export function shortTime(value: Date | string) {
  return new Date(value).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function BookingDatePicker({
  day,
  onDay,
  disabled = false,
  label,
}: {
  day: string;
  onDay: (day: string) => void;
  disabled?: boolean;
  label: string;
}) {
  const date = new Date(`${day}T12:00:00`);
  const valid = Number.isFinite(date.getTime());
  const weekStart = valid
    ? shiftLocalDay(day, -((date.getDay() + 6) % 7))
    : localDay();
  return (
    <div className="min-w-0 space-y-3">
      <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap justify-between gap-3 items-stretch">
        <div className="min-w-0 flex-1">
          <Field label={label}>
            <input
              type="date"
              className={control}
              value={day}
              disabled={disabled}
              onInput={event => {
                if (event.currentTarget.value === day) onDay(day);
              }}
              onChange={event => onDay(event.target.value)}
            />
          </Field>
        </div>
        <div className="min-w-0 flex shrink-0 gap-1 pb-0.5">
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label="Previous week"
            disabled={disabled || !valid}
            onClick={() => onDay(shiftLocalDay(day, -7))}
          >
            <ChevronLeft size={16} />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label="Next week"
            disabled={disabled || !valid}
            onClick={() => onDay(shiftLocalDay(day, 7))}
          >
            <ChevronRight size={16} />
          </Button>
        </div>
      </div>
      <div
        className="min-w-0 grid grid-cols-7 gap-1"
        role="group"
        aria-label="Choose a day"
      >
        {Array.from({ length: 7 }, (_, index) => {
          const value = shiftLocalDay(weekStart, index);
          const item = new Date(`${value}T12:00:00`);
          return (
            <Button
              key={value}
              type="button"
              variant={value === day ? "default" : "outline"}
              className="h-auto min-w-0 flex-col gap-1 px-0 py-2.5 max-w-full h-auto min-h-9 whitespace-normal"
              disabled={disabled}
              aria-pressed={value === day}
              aria-label={item.toLocaleDateString(undefined, {
                weekday: "long",
                day: "numeric",
                month: "long",
                year: "numeric",
              })}
              onClick={() => onDay(value)}
            >
              <span className="text-[10px] font-normal uppercase">
                {item.toLocaleDateString(undefined, { weekday: "short" })}
              </span>
              <span className="text-sm font-semibold">{item.getDate()}</span>
            </Button>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        Times shown in {localZone()}.
      </p>
    </div>
  );
}
