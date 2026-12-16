import { useEffect, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import type {
  StaffCalendarSettingsDto,
  StaffCalendarSettingsHost,
  StaffCalendarMode,
  StaffCalendarSaveInput,
} from "@shared/staff-calendar-settings";
import {
  staffCallAppointmentCatalogue,
  legacyAppointmentDuration,
  type StaffCallTypeKey,
} from "@shared/staff-call-appointment-types";
import { control, Field, Notice, panel } from "./CallUI";
import { useOwnedCallQuery } from "./useOwnedCallQuery";

const modes: Record<StaffCalendarMode, string> = {
  public: "Public · listed for eligible agents",
  link_only: "Link only · unlisted",
  staff_only: "Staff only · no agent self-booking",
};
const positiveId = (value: string) =>
  /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));

/** Accept only server-issued, signed-in Portal booking paths, never provider URLs. */
function portalBookingPath(
  path: string,
  hostUserId: number,
  mode: StaffCalendarMode
) {
  if (!path.startsWith("/my-calls?") || mode === "staff_only") return null;
  const url = new URL(path, window.location.origin);
  if (
    url.origin !== window.location.origin ||
    url.pathname !== "/my-calls" ||
    url.hash ||
    url.searchParams.get("hostId") !== String(hostUserId) ||
    url.searchParams.get("book") !== "1" ||
    Array.from(url.searchParams.keys()).some(
      key => !["hostId", "book", "token"].includes(key)
    ) ||
    Array.from(url.searchParams.keys()).some(
      key => url.searchParams.getAll(key).length !== 1
    )
  )
    return null;
  if (
    mode === "link_only" &&
    !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get("token") ?? "")
  )
    return null;
  return url.pathname + url.search;
}

export function SecureBookingLink({
  actorId,
  hostUserId,
}: {
  actorId: number;
  hostUserId: number;
}) {
  const { user, loading } = useAuth();
  const lock = usePortalSessionLock();
  const [route] = useLocation();
  const search = useSearch();
  const enabled =
    !loading &&
    !lock.locked &&
    user?.id === actorId &&
    user.isActive &&
    !user.mustChangePassword &&
    !user.readOnly;
  const client = trpc.useUtils().client;
  const link = useOwnedCallQuery(
    `calendar-share:${actorId}:${hostUserId}:${route}:${search}`,
    () => client.staffCalendarSettings.shareLink.query({ hostUserId }),
    enabled
  );
  const [copied, setCopied] = useState<{
    path: string;
    message: string;
  } | null>(null);
  const data =
    !link.error &&
    !link.isFetching &&
    link.data?.actorId === actorId &&
    link.data.hostUserId === hostUserId
      ? link.data
      : undefined;
  const path = data
    ? portalBookingPath(data.bookingPath, hostUserId, data.mode)
    : null;
  if (!enabled) return null;
  return (
    <div className="min-w-0 space-y-2 text-sm" aria-label="Share host booking link">
      <p>
        This link can be forwarded. Booking requires an active agent to sign in
        to the Portal.
      </p>
      {path && (
        <a className="block break-all underline" href={path}>
          {new URL(path, window.location.origin).href}
        </a>
      )}
      {link.isFetching ? (
        <p role="status">Checking booking link…</p>
      ) : link.error || !path ? (
        <p role="status">
          Booking link unavailable. The host must allow agent booking and have a
          configured calendar.
        </p>
      ) : null}
      <Button
        variant="outline"
        disabled={!path || link.isFetching}
        onClick={async () => {
          if (!path) return;
          try {
            await navigator.clipboard.writeText(
              new URL(path, window.location.origin).href
            );
            setCopied({ path, message: "Booking link copied." });
          } catch {
            setCopied({
              path,
              message: "Could not copy automatically. Copy the link above.",
            });
          }
        }} className="max-w-full h-auto min-h-9 whitespace-normal"
      >
        Copy booking link
      </Button>
      {copied?.path === path && <p role="status">{copied.message}</p>}
      {link.error && (
        <Button variant="ghost" onClick={() => void link.refetch()} className="max-w-full h-auto min-h-9 whitespace-normal">
          Retry booking link
        </Button>
      )}
    </div>
  );
}

export default function StaffCalendarSettings({
  onChanged,
}: { onChanged?: () => void } = {}) {
  const { user, loading } = useAuth();
  const lock = usePortalSessionLock();
  const [route] = useLocation();
  const search = useSearch();
  if (
    loading ||
    lock.locked ||
    !user ||
    user.role !== "super_admin" ||
    !user.isActive ||
    user.mustChangePassword ||
    user.readOnly
  )
    return (
      <Notice title="Calendar settings unavailable">
        An active, unlocked Super Admin account with edit access is required.
      </Notice>
    );
  return (
    <CalendarSettingsWorkspace
      key={`${user.id}:${route}:${search}`}
      actorId={user.id}
      onChanged={onChanged}
    />
  );
}

function CalendarSettingsWorkspace({
  actorId,
  onChanged,
}: {
  actorId: number;
  onChanged?: () => void;
}) {
  const client = trpc.useUtils().client;
  const settings = useOwnedCallQuery(`calendar-settings:${actorId}`, () =>
    client.staffCalendarSettings.list.query()
  );
  const staff = useOwnedCallQuery(`calendar-settings-staff:${actorId}`, () =>
    client.staffCalls.hosts.query()
  );
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const alive = useRef(true);
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const data =
    !settings.error &&
    !settings.isFetching &&
    settings.data?.actorId === actorId
      ? settings.data
      : undefined;
  const host = data?.hosts.find(item => item.hostUserId === Number(selected));
  async function write(action: () => Promise<unknown>, success: string) {
    if (busyRef.current || conflict || !data) return;
    busyRef.current = true;
    setBusy(true);
    setMessage("");
    try {
      await action();
      onChanged?.();
      if (!alive.current) return;
      setMessage(success);
      await settings.refetch();
    } catch (error) {
      if (!alive.current) return;
      const code = (error as { data?: { code?: string } })?.data?.code;
      // Never render a provider error: it might contain a submitted credential.
      setConflict(true);
      setMessage(
        code === "CONFLICT"
          ? "Settings changed in another session. Reload settings before saving again."
          : "Settings could not be saved. Reload settings and re-enter the key if needed. No email settings were changed."
      );
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const choices = new Map<number, string>();
  for (const item of data?.hosts ?? []) choices.set(item.hostUserId, item.name);
  for (const item of staff.data ?? [])
    choices.set(item.id, item.name || `Host #${item.id}`);
  return (
    <section className={panel} aria-label="Calendar settings">
      <header className="min-w-0 space-y-2">
        <h2 className="text-xl font-semibold">Calendar settings</h2>
        <p className="text-sm text-muted-foreground">
          Choose a staff host, connect their Cal.com account and decide how
          agents find them. Nothing is saved automatically. Email settings and
          discovery workflows are not changed by host saves.
        </p>
      </header>
      {message && (
        <p role={conflict ? "alert" : "status"} className="text-sm">
          {message}
        </p>
      )}
      <Button
        variant="outline"
        disabled={busy || settings.isFetching}
        onClick={async () => {
          setSelected("");
          setMessage("");
          setConflict(false);
          await settings.refetch();
          void staff.refetch();
        }} className="max-w-full h-auto min-h-9 whitespace-normal"
      >
        Reload settings
      </Button>
      {settings.isFetching && <p role="status">Loading calendar settings…</p>}
      {settings.error && (
        <p role="alert">
          Calendar settings could not be loaded. Previously loaded settings are
          not shown.
        </p>
      )}
      {data && (
        <div className="portal-v2-workspace grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="portal-v2-main min-w-0 space-y-4" aria-label="Host configuration workspace">
          <Field label="Staff host · new or edit">
            <select
              className={`${control} max-w-lg`}
              value={selected}
              disabled={busy || conflict}
              onChange={event => setSelected(event.target.value)}
            >
              <option value="">Select a staff host</option>
              {Array.from(choices).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                  {data.hosts.some(item => item.hostUserId === id)
                    ? " · edit"
                    : " · new"}
                </option>
              ))}
            </select>
          </Field>
          {staff.error && (
            <p role="alert" className="text-sm">
              Additional staff choices could not be loaded. Reload settings to
              retry.
            </p>
          )}
          {selected && choices.has(Number(selected)) && (
            <HostEditor
              key={`${selected}:${data.revision}`}
              actorId={actorId}
              hostUserId={Number(selected)}
              host={host}
              revision={data.revision}
              disabled={busy || conflict}
              save={input =>
                write(
                  () => client.staffCalendarSettings.save.mutate(input),
                  "Host calendar settings saved."
                )
              }
              rotate={() =>
                write(
                  () =>
                    client.staffCalendarSettings.rotateLink.mutate({
                      hostUserId: Number(selected),
                      expectedRevision: data.revision,
                    }),
                  "Booking link rotated. Previous links can no longer be used for new bookings."
                )
              }
            />
          )}
          <p className="text-xs text-muted-foreground">
            Settings revision {data.revision}. New hosts default to link only;
            choose Public deliberately to list a host.
          </p>
          </div>
          <aside className="portal-v2-rail min-w-0 space-y-4" aria-label="Calendar configuration context">
            <section className="min-w-0 space-y-3" aria-label="Configured staff hosts"><h3 className="font-semibold">Configured staff hosts</h3>
          <div className="portal-table-scroll overflow-x-auto" role="region" aria-label="Scrollable staff calendar settings" tabIndex={0}>
            <table className="w-full text-left text-sm">
              <caption className="mb-2 text-left text-xs text-muted-foreground">
                Configured does not mean a live calendar connection has been
                verified. Availability is checked when booking.
              </caption>
              <thead>
                <tr className="border-b">
                  <th className="p-2">Host</th>
                  <th className="p-2">Mode</th>
                  <th className="p-2">Calendar status / missing settings</th>
                </tr>
              </thead>
              <tbody>
                {data.hosts.map(item => (
                  <tr key={item.hostUserId} className="border-b">
                    <td className="p-2">
                      {item.name}
                      <span className="block text-xs text-muted-foreground">
                        {item.source === "environment"
                          ? "Environment settings"
                          : "Portal settings"}
                      </span>
                    </td>
                    <td className="p-2">{modes[item.mode]}</td>
                    <td className="p-2">
                      {item.configured
                        ? "Configured · checked at booking"
                        : `Not connected / missing: ${[!item.hasApiKey && "API key", !item.expectedCalUserId && "Cal.com user ID", item.appointmentTypes === undefined ? !item.oneToOneEventTypeId && "15-minute support event" : !item.appointmentTypes.length && "call types"].filter(Boolean).join(", ") || "valid host configuration"}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
            </section>
          <DiscoveryEditor
            key={`discovery:${data.revision}`}
            data={data}
            disabled={busy || conflict}
            save={input =>
              write(
                () => client.staffCalendarSettings.saveDiscovery.mutate(input),
                "Discovery allowlist saved."
              )
            }
          />
          </aside>
        </div>
      )}
    </section>
  );
}

type CallTypeDraft = {
  key: StaffCallTypeKey;
  label: string;
  durationMinutes: string;
  eventTypeId: string;
  description: string;
};
function newCallType(label = "", minutes = 15): CallTypeDraft {
  return {
    key: `custom_${crypto.randomUUID().toLowerCase()}`,
    label,
    durationMinutes: String(minutes),
    eventTypeId: "",
    description: "",
  };
}
const KIRSTY_CALL_TYPES = [
  ["SEN support Chat 1:1", 15],
  ["Confidential Wellness Support Call 1:1", 30],
  ["Support quick questions 1:1", 15],
  ["Training Academy - Mandatory Sign Off Face to Face Meeting 1:1", 30],
] as const;

function HostEditor({
  actorId,
  hostUserId,
  host,
  revision,
  disabled,
  save,
  rotate,
}: {
  actorId: number;
  hostUserId: number;
  host?: StaffCalendarSettingsHost;
  revision: number;
  disabled: boolean;
  save: (input: StaffCalendarSaveInput) => Promise<void>;
  rotate: () => Promise<void>;
}) {
  const secret = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<StaffCalendarMode>(
    host?.configured ? host.mode : "link_only"
  );
  const [calId, setCalId] = useState(String(host?.expectedCalUserId ?? ""));
  const [support, setSupport] = useState(
    String(host?.oneToOneEventTypeId ?? "")
  );
  const [development, setDevelopment] = useState(
    String(host?.developmentEventTypeId ?? "")
  );
  const [accountability, setAccountability] = useState(
    String(host?.accountabilityEventTypeId ?? "")
  );
  const [orbit, setOrbit] = useState(
    String(host?.orbitSupportEventTypeId ?? "")
  );
  const [types, setTypes] = useState<CallTypeDraft[] | null>(() =>
    host?.appointmentTypes !== undefined
      ? host.appointmentTypes.map(type => ({
          ...type,
          durationMinutes: String(type.durationMinutes),
          eventTypeId: String(type.eventTypeId),
          description: type.description ?? "",
        }))
      : host?.configured
        ? null
        : [newCallType()]
  );
  function updateType(index: number, patch: Partial<CallTypeDraft>) {
    setTypes(current =>
      current!.map((type, at) => (at === index ? { ...type, ...patch } : type))
    );
  }
  function customise() {
    const configured: CallTypeDraft[] = [];
    for (const [key, label, minutes, eventTypeId] of [
      ["support", "Support quick questions 1:1", 15, support],
      [
        "accountability",
        "Accountability & motivational support",
        15,
        accountability,
      ],
      ["orbit_support", "Orbit support & enquiry/booking help", 30, orbit],
      ["development", "Development / coaching", 30, development],
    ] as const) {
      if (eventTypeId)
        configured.push({
          key,
          label,
          durationMinutes: String(minutes),
          eventTypeId,
          description: "",
        });
    }
    setTypes(configured.length ? configured : [newCallType()]);
  }
  const definitions = types?.map(type => ({
    key: type.key,
    label: type.label.trim(),
    durationMinutes: Number(type.durationMinutes),
    eventTypeId: Number(type.eventTypeId),
    ...(type.description.trim()
      ? { description: type.description.trim() }
      : {}),
  }));
  const checkedTypes = staffCallAppointmentCatalogue.safeParse(definitions);
  const uniqueNames =
    !types ||
    new Set(types.map(type => type.label.trim().toLowerCase())).size ===
      types.length;
  const [confirmRotate, setConfirmRotate] = useState(false);
  useEffect(() => {
    const input = secret.current;
    return () => {
      if (input) input.value = "";
    };
  }, []);
  useEffect(() => {
    if (disabled && secret.current) secret.current.value = "";
  }, [disabled]);
  const valid =
    positiveId(calId) &&
    (types !== null
      ? checkedTypes.success && uniqueNames
      : positiveId(support) &&
        [development, accountability, orbit].every(
          value => !value || positiveId(value)
        ));
  return (
    <div
      className="min-w-0 space-y-4 rounded-xl border bg-muted/20 p-4"
      aria-label="Edit host calendar"
    >
      <h3 className="font-semibold">
        {host?.configured
          ? "Edit host calendar"
          : "Configure new host calendar"}
      </h3>
      <p className="text-xs text-muted-foreground">
        Find the user ID and numeric event type IDs in the host’s Cal.com
        account and event settings. Each event type must belong to this host and
        use the stated duration.
      </p>
      <form
        autoComplete="off"
        onSubmit={event => {
          event.preventDefault();
          if (!valid || disabled) return;
          const apiKey = secret.current?.value.trim();
          if (secret.current) secret.current.value = "";
          void save({
            hostUserId,
            expectedRevision: revision,
            expectedCalUserId: Number(calId),
            mode,
            ...(types !== null && checkedTypes.success
              ? { appointmentTypes: checkedTypes.data }
              : {
                  oneToOneEventTypeId: Number(support),
                  oneToOneDurationMinutes: 15 as const,
                  developmentEventTypeId: development
                    ? Number(development)
                    : null,
                  accountabilityEventTypeId: accountability
                    ? Number(accountability)
                    : null,
                  orbitSupportEventTypeId: orbit ? Number(orbit) : null,
                }),
            ...(apiKey ? { apiKey } : {}),
          });
        }}
      >
        <fieldset disabled={disabled} className="min-w-0 space-y-4">
          <legend className="sr-only">Host calendar configuration</legend>
          <div className="portal-form-grid min-w-0 grid gap-4 sm:grid-cols-2">
            <Field label="Agent booking visibility">
              <select
                className={control}
                value={mode}
                onChange={event =>
                  setMode(event.target.value as StaffCalendarMode)
                }
              >
                {Object.entries(modes).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Expected Cal.com user ID">
              <input
                className={control}
                inputMode="numeric"
                required
                value={calId}
                onChange={event => setCalId(event.target.value)}
              />
            </Field>
            <Field label="Cal.com API key">
              <input
                ref={secret}
                className={control}
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                required={!host?.hasApiKey}
                placeholder={
                  host?.hasApiKey
                    ? "Key saved · leave blank to keep"
                    : "Enter host API key"
                }
              />
            </Field>
            {types === null && (
              <>
                <Field label="Support event type ID · 15 minutes (required)">
                  <input
                    className={control}
                    inputMode="numeric"
                    required
                    value={support}
                    onChange={event => setSupport(event.target.value)}
                  />
                </Field>
                <Field label="Development event type ID · 30 minutes (optional)">
                  <input
                    className={control}
                    inputMode="numeric"
                    value={development}
                    onChange={event => setDevelopment(event.target.value)}
                  />
                </Field>
                <Field label="Accountability event type ID · 15 minutes (optional)">
                  <input
                    className={control}
                    inputMode="numeric"
                    value={accountability}
                    onChange={event => setAccountability(event.target.value)}
                  />
                </Field>
                <Field label="Orbit support event type ID · 30 minutes (optional)">
                  <input
                    className={control}
                    inputMode="numeric"
                    value={orbit}
                    onChange={event => setOrbit(event.target.value)}
                  />
                </Field>
              </>
            )}
          </div>
          {types === null ? (
            <div className="min-w-0 space-y-2 text-sm">
              <p>
                Existing call profiles are retained unless you explicitly
                customise them.
              </p>
              <Button type="button" variant="outline" onClick={customise} className="max-w-full h-auto min-h-9 whitespace-normal">
                Customise call types
              </Button>
            </div>
          ) : (
            <section aria-label="Host call types" className="min-w-0 space-y-4">
              <div className="min-w-0 space-y-2">
                <h4 className="text-sm font-semibold">
                  Call types · {types.length} of 12
                </h4>
                <p className="text-xs text-muted-foreground">
                  Use the exact duration shown in Cal.com, not a duration in the
                  event URL. Saving verifies every event’s owner and duration.
                  Retained calls keep their original names and durations.
                </p>
                {!host?.configured && hostUserId === 660 && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      setTypes(
                        KIRSTY_CALL_TYPES.map(([label, minutes]) =>
                          newCallType(label, minutes)
                        )
                      )
                    } className="max-w-full h-auto min-h-9 whitespace-normal"
                  >
                    Use Kirsty’s call types
                  </Button>
                )}
              </div>
              {types.map((type, index) => (
                <fieldset
                  key={type.key}
                  aria-label={`Call type ${index + 1}`}
                  className="min-w-0 space-y-3 rounded-lg border bg-background p-3"
                >
                  <legend className="px-1 text-sm font-medium">
                    Call type {index + 1}
                  </legend>
                  <div className="portal-form-grid min-w-0 grid gap-3 sm:grid-cols-2">
                    <Field label={`Call type ${index + 1} name`}>
                      <input
                        className={control}
                        required
                        maxLength={120}
                        value={type.label}
                        onChange={event =>
                          updateType(index, { label: event.target.value })
                        }
                      />
                    </Field>
                    <Field label={`Call type ${index + 1} duration (minutes)`}>
                      <input
                        className={control}
                        type="number"
                        min={1}
                        max={480}
                        step={1}
                        required
                        disabled={
                          legacyAppointmentDuration(type.key) !== undefined
                        }
                        value={type.durationMinutes}
                        onChange={event =>
                          updateType(index, {
                            durationMinutes: event.target.value,
                          })
                        }
                      />
                    </Field>
                    <Field label={`Call type ${index + 1} Cal.com event ID`}>
                      <input
                        className={control}
                        inputMode="numeric"
                        required
                        value={type.eventTypeId}
                        onChange={event =>
                          updateType(index, { eventTypeId: event.target.value })
                        }
                      />
                    </Field>
                    <Field
                      label={`Call type ${index + 1} description (optional)`}
                    >
                      <input
                        className={control}
                        maxLength={400}
                        value={type.description}
                        onChange={event =>
                          updateType(index, { description: event.target.value })
                        }
                      />
                    </Field>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() =>
                      setTypes(current =>
                        current!.filter((_, at) => at !== index)
                      )
                    } className="max-w-full h-auto min-h-9 whitespace-normal"
                  >
                    Remove call type {index + 1}
                  </Button>
                </fieldset>
              ))}
              <Button
                type="button"
                variant="outline"
                disabled={types.length >= 12}
                onClick={() =>
                  setTypes(current => [...current!, newCallType()])
                } className="max-w-full h-auto min-h-9 whitespace-normal"
              >
                Add call type
              </Button>
              {(!checkedTypes.success || !uniqueNames) && (
                <p role="status" className="text-sm text-amber-800">
                  Add 1–12 named call types with valid durations and distinct
                  numeric event IDs and names before saving.
                </p>
              )}
            </section>
          )}
          <p className="text-xs text-muted-foreground">
            API keys are never read back or saved in browser storage. Blank
            keeps an existing key. A host is not connected until real
            credentials and event types are configured and verified.
          </p>
          <Button type="submit" disabled={!valid || disabled} className="max-w-full h-auto min-h-9 whitespace-normal">
            Save host calendar
          </Button>
        </fieldset>
      </form>
      {host?.configured && host.mode !== "staff_only" && (
        <SecureBookingLink
          key={revision}
          actorId={actorId}
          hostUserId={hostUserId}
        />
      )}
      {host?.mode === "link_only" && (
        <div className="min-w-0 space-y-2 border-t pt-4 text-sm">
          <Button
            variant="outline"
            disabled={disabled}
            onClick={() => setConfirmRotate(value => !value)} className="max-w-full h-auto min-h-9 whitespace-normal"
          >
            Rotate old booking link…
          </Button>
          {confirmRotate && (
            <>
              <p>
                Previous links will stop allowing new bookings. Existing
                appointments remain manageable. Forward the replacement link to
                anyone who still needs access.
              </p>
              <Button
                variant="outline"
                disabled={disabled}
                onClick={() => {
                  setConfirmRotate(false);
                  if (secret.current) secret.current.value = "";
                  void rotate();
                }} className="max-w-full h-auto min-h-9 whitespace-normal"
              >
                Confirm rotate booking link
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function DiscoveryEditor({
  data,
  disabled,
  save,
}: {
  data: StaffCalendarSettingsDto;
  disabled: boolean;
  save: (input: {
    expectedRevision: number;
    eventTypeIds: number[];
    eventSlugs: string[];
  }) => Promise<void>;
}) {
  const [ids, setIds] = useState(data.discovery.eventTypeIds.join(", "));
  const [slugs, setSlugs] = useState(data.discovery.eventSlugs.join(", "));
  const split = (value: string) => value.split(/[\s,]+/).filter(Boolean);
  const eventIds = split(ids),
    eventSlugs = split(slugs);
  const valid =
    eventIds.every(positiveId) &&
    eventSlugs.every(value => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) &&
    new Set(eventIds).size === eventIds.length &&
    new Set(eventSlugs).size === eventSlugs.length &&
    eventIds.length <= 100 &&
    eventSlugs.length <= 100;
  return (
    <details className="min-w-0 rounded-xl border p-4">
      <summary className="cursor-pointer text-sm font-semibold">
        Advanced · exact discovery allowlist
      </summary>
      <p className="my-3 text-sm text-muted-foreground">
        Only these exact IDs and slugs identify discovery calls. The default
        slug is jlt-discovery. Use separate event types for support calls; do
        not enable global discovery workflows for support. Email settings are
        not changed here.
      </p>
      <form
        onSubmit={event => {
          event.preventDefault();
          if (valid && !disabled)
            void save({
              expectedRevision: data.revision,
              eventTypeIds: eventIds.map(Number),
              eventSlugs,
            });
        }}
      >
        <fieldset disabled={disabled} className="min-w-0 space-y-3">
          <legend className="sr-only">Discovery allowlist</legend>
          <Field label="Discovery event type IDs · comma-separated">
            <input
              className={control}
              value={ids}
              onChange={event => setIds(event.target.value)}
            />
          </Field>
          <Field label="Discovery event slugs · comma-separated">
            <input
              className={control}
              value={slugs}
              onChange={event => setSlugs(event.target.value)}
            />
          </Field>
          <Button type="submit" variant="outline" disabled={!valid || disabled} className="max-w-full h-auto min-h-9 whitespace-normal">
            Save discovery allowlist
          </Button>
        </fieldset>
      </form>
    </details>
  );
}
