import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import AgentPicker from "./AgentPicker";
import SlotPicker, { type Slot } from "./SlotPicker";
import AdHocCallTime, {
  freshAdHocCheck,
  utcOffset,
  type AdHocVerification,
} from "./AdHocCallTime";
import {
  control,
  Field,
  localDay,
  type Agent,
  type CallInputs,
  type CallOutputs,
  type Host,
} from "./CallUI";
import {
  AppointmentTypeCards,
  BookingStep,
  BookingSummary,
  bookingGrid,
  bookingSurface,
} from "./BookingUI";
import { OperationStatus, useCallOperation } from "./useCallOperation";
import {
  appointmentOptions,
  catalogueKey,
  fixedDuration,
  type AppointmentType,
} from "./appointmentTypes";

export default function BookCall({
  context,
  hosts,
  configurationEpoch = 0,
  hostsReady = true,
  initialAgentId,
  initialHostId,
  onBooked,
  close,
}: {
  context: CallOutputs["context"];
  hosts: Host[];
  configurationEpoch?: number;
  hostsReady?: boolean;
  initialAgentId?: number;
  initialHostId?: number;
  onBooked: (id: number) => void;
  close: () => void;
}) {
  const { user, loading } = useAuth();
  const sessionLock = usePortalSessionLock();
  const [hostId, setHostId] = useState(
    initialHostId && hosts.some(host => host.id === initialHostId)
      ? initialHostId
      : !context.canViewTeam
        ? context.actorId
        : hosts.length === 1
          ? hosts[0].id
          : 0
  );
  const [reason, setReason] = useState<CallInputs["book"]["reasonKey"] | "">(
    ""
  );
  const [explanation, setExplanation] = useState("");
  const [format, setFormat] =
    useState<CallInputs["book"]["format"]>("one_to_one");
  const [appointmentType, setAppointmentType] =
    useState<AppointmentType>("support");
  const options = hosts.find(host => host.id === hostId)?.appointmentTypes;
  const catalogue = `${configurationEpoch}:${hostId}:${catalogueKey(options)}`;
  const hasType = appointmentOptions(options).some(
    option => option.key === appointmentType
  );
  const [selected, setSelected] = useState<Agent[]>([]);
  const [day, setDay] = useState(() => localDay());
  const [slot, setSlot] = useState<Slot | null>(null);
  const verificationKey = `${catalogue}:${hostsReady}`;
  const [verifiedKey, setVerifiedKey] = useState<string | null>(null);
  const verified = hostsReady && verifiedKey === verificationKey;
  const setVerified = useCallback(
    (value: boolean) => setVerifiedKey(value ? verificationKey : null),
    [verificationKey]
  );
  const [adHocMode, setAdHocMode] = useState(false);
  const [adHocVerification, setAdHocVerification] = useState<
    (AdHocVerification & { ownerKey: string }) | null
  >(null);
  const [reviewedKey, setReviewedKey] = useState<string | null>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const agentIds = useMemo(() => selected.map(agent => agent.id), [selected]);
  const book = trpc.staffCalls.book.useMutation();
  const operation = useCallOperation<CallInputs["book"]>(
    `jlt-call-book:${user?.id ?? context.actorId}`,
    input => book.mutateAsync(input),
    result => onBooked(result.callId)
  );
  const locked = operation.pending || !!operation.frozen || sessionLock.locked;
  const mayUseAdHoc =
    context.canManage &&
    context.canViewTeam &&
    !!user &&
    user.id === context.actorId &&
    ["admin", "super_admin"].includes(user.role) &&
    user.isActive &&
    !user.mustChangePassword &&
    !user.readOnly &&
    !loading &&
    !locked &&
    format === "one_to_one";
  const adHocOwnerKey = JSON.stringify({
    actorId: user?.id,
    role: user?.role,
    configurationEpoch,
    hostsReady,
    readOnly: user?.readOnly,
    mayUseAdHoc,
    locked,
    route: window.location.pathname + window.location.search,
    hostId,
    agentIds,
    appointmentType,
    catalogue,
    format,
    reason,
    explanation,
    adHocMode,
  });
  const verifiedAdHoc =
    mayUseAdHoc &&
    adHocVerification?.ownerKey === adHocOwnerKey &&
    freshAdHocCheck(adHocVerification.checkedAt);
  const selectAdHoc = useCallback(
    (value: Slot | null, verification?: AdHocVerification) => {
      setReviewedKey(null);
      setSlot(value);
      setVerified(!!value && !!verification);
      setAdHocVerification(
        verification ? { ...verification, ownerKey: adHocOwnerKey } : null
      );
    },
    [adHocOwnerKey]
  );
  const mayVerifyHost = context.canViewTeam || context.provider.connected;
  const valid =
    context.canManage &&
    hostsReady &&
    mayVerifyHost &&
    hosts.some(host => host.id === hostId) &&
    !!reason &&
    (reason !== "other" || explanation.trim().length >= 3) &&
    explanation.length <= 1000 &&
    (format === "one_to_one" ? selected.length === 1 : selected.length >= 2) &&
    !!slot &&
    (format === "group" ||
      (hasType && fixedDuration(slot, appointmentType, options))) &&
    verified &&
    (!adHocMode || (verifiedAdHoc && +new Date(slot.startAt) > Date.now()));
  // A review authorises only these exact choices, never a later edit or stale slot.
  const selectionKey = JSON.stringify({
    actorId: user?.id ?? context.actorId,
    configurationEpoch,
    hostsReady,
    hostId,
    agentIds,
    appointmentType,
    catalogue,
    format,
    day,
    startAt: slot?.startAt,
    endAt: slot?.endAt,
    reason,
    explanation,
    adHocMode,
    adHoc: adHocMode ? adHocVerification : undefined,
  });
  const reviewing = valid && reviewedKey === selectionKey;
  const hostName =
    hosts.find(host => host.id === hostId)?.name ||
    (hostId && hosts.some(host => host.id === hostId)
      ? `Host #${hostId}`
      : undefined);
  const attendeeNames = selected
    .map(agent => `${agent.name || "Agent"} · #${agent.id}`)
    .join(", ");
  const reasonName = context.reasons.find(item => item.key === reason)?.label;

  useEffect(() => {
    setAppointmentType(appointmentOptions(options)[0]?.key ?? "");
    setSlot(null);
    setVerified(false);
    setAdHocVerification(null);
    setReviewedKey(null);
  }, [catalogue]);
  useEffect(() => {
    if (adHocMode && !mayUseAdHoc) {
      setAdHocMode(false);
      setAdHocVerification(null);
      setReviewedKey(null);
      setSlot(null);
      setVerified(false);
    }
  }, [adHocMode, mayUseAdHoc]);
  useEffect(() => {
    if (!verified) setReviewedKey(null);
  }, [verified]);
  useEffect(() => {
    if (reviewing) reviewHeading.current?.focus();
  }, [reviewing]);

  function chooseAgents(agents: Agent[]) {
    setReviewedKey(null);
    setSelected(agents);
    setSlot(null);
    setVerified(false);
  }
  return (
    <section className={bookingSurface} aria-label="Book a private call">
      <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap justify-between gap-3 border-b p-5 sm:p-6 items-stretch">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
            New appointment
          </p>
          <h2 className="mt-2 text-xl font-semibold tracking-tight">
            Book a private support call
          </h2>
          <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">
            Choose who’s joining, find a time, then review before sending
            invitations.
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          disabled={operation.pending}
          onClick={close} className="max-w-full h-auto min-h-9 whitespace-normal"
        >
          Close booking
        </Button>
      </div>
      <div className="empty:hidden [&:has(>section)]:border-b [&:has(>section)]:p-5">
        <OperationStatus operation={operation} />
      </div>
      {!hostsReady && (
        <p role="status" className="border-b p-5 text-sm text-muted-foreground">
          Booking configuration needs a fresh read. Review is disabled until the
          host calendars have refreshed successfully.
        </p>
      )}
      <form
        onSubmit={event => {
          event.preventDefault();
          if (!reviewing || !valid || locked || !slot || !reason) return;
          if (
            adHocMode &&
            (!mayUseAdHoc ||
              adHocVerification?.ownerKey !== adHocOwnerKey ||
              !freshAdHocCheck(adHocVerification.checkedAt) ||
              +new Date(slot.startAt) <= Date.now())
          )
            return;
          void operation.run({
            hostUserId: hostId,
            reasonKey: reason,
            ...(explanation.trim()
              ? { reasonExplanation: explanation.trim() }
              : {}),
            format,
            ...(format === "one_to_one" ? { appointmentType } : {}),
            startAt: new Date(slot.startAt),
            endAt: new Date(slot.endAt),
            agentIds,
            ...(adHocMode && adHocVerification
              ? { adHoc: { overrideBusy: adHocVerification.overrideBusy } }
              : {}),
          });
        }}
      >
        <fieldset disabled={locked} className={`${bookingGrid} min-w-0`}>
          <legend className="sr-only">Private call booking details</legend>
          <div className="grid min-w-0 gap-7 p-5 sm:p-6 @[48rem]:grid-cols-2 @[48rem]:[&>section:last-child]:col-span-2">
            <BookingStep
              number={1}
              title="People & call type"
              description="Choose an authorised host and the exact Portal agent records to invite."
            >
              <Field label="Call host">
                <select
                  className={control}
                  value={hostId || ""}
                  required
                  onChange={event => {
                    setReviewedKey(null);
                    setHostId(Number(event.target.value));
                    setSlot(null);
                    setVerified(false);
                  }}
                >
                  <option value="">Select authorised host</option>
                  {hosts.map(host => (
                    <option key={host.id} value={host.id}>
                      {host.name || `Host #${host.id}`}
                    </option>
                  ))}
                </select>
              </Field>
              <AgentPicker
                selected={selected}
                onChange={chooseAgents}
                initialAgentId={initialAgentId}
                disabled={locked}
              />
              <details
                className="min-w-0 rounded-xl border bg-muted/20 p-3"
                open={format === "group" || undefined}
              >
                <summary className="cursor-pointer text-sm font-medium">
                  Group call options
                </summary>
                <div className="min-w-0 mt-3 space-y-2">
                  <Field label="Call format">
                    <select
                      className={control}
                      value={format}
                      onChange={event => {
                        setReviewedKey(null);
                        setFormat(event.target.value as typeof format);
                        setSlot(null);
                        setVerified(false);
                      }}
                    >
                      <option value="one_to_one">
                        1:1 · exactly one agent
                      </option>
                      <option value="group">
                        Private group · two or more agents
                      </option>
                    </select>
                  </Field>
                  <p className="text-xs leading-5 text-muted-foreground">
                    Most support calls are 1:1. For a private group, select at
                    least two agents; available times reflect the whole group.
                  </p>
                </div>
              </details>
              {format === "one_to_one" && (
                <AppointmentTypeCards
                  value={appointmentType}
                  options={options}
                  onChange={type => {
                    setReviewedKey(null);
                    setAppointmentType(type);
                    setSlot(null);
                    setVerified(false);
                  }}
                  disabled={locked}
                />
              )}
              {format === "one_to_one" && selected.length > 1 && (
                <p
                  role="alert"
                  className="min-w-0 rounded-lg bg-amber-50 p-3 text-sm text-amber-900"
                >
                  A 1:1 needs exactly one agent. Remove extra selections or
                  deliberately choose a private group.
                </p>
              )}
            </BookingStep>
            <BookingStep
              number={2}
              title="What’s the call about?"
              description="Record a reason for reporting. This does not change the call type or duration."
            >
              <Field label="Required call reason">
                <select
                  className={control}
                  required
                  value={reason}
                  onChange={event => {
                    setReviewedKey(null);
                    setReason(event.target.value as typeof reason);
                  }}
                >
                  <option value="">Select a reason</option>
                  {context.reasons.map(item => (
                    <option key={item.key} value={item.key}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="What would you like help with?">
                <textarea
                  className={`${control} min-h-24 resize-y`}
                  aria-label={
                    reason === "other" ? "Explain Other reason" : undefined
                  }
                  aria-describedby="staff-call-explanation-help"
                  required={reason === "other"}
                  minLength={reason === "other" ? 3 : undefined}
                  maxLength={1000}
                  value={explanation}
                  onChange={event => {
                    setReviewedKey(null);
                    setExplanation(event.target.value);
                  }}
                />
              </Field>
              <p
                id="staff-call-explanation-help"
                className="text-xs leading-5 text-muted-foreground"
              >
                {reason === "other"
                  ? "Required for Other: at least 3 characters. Maximum 1,000 characters."
                  : "Optional: add anything you’d like your host to know. Maximum 1,000 characters."}
              </p>
            </BookingStep>
            <BookingStep
              number={3}
              title="Find an available time"
              description="Choose a date to see the selected host’s verified availability."
            >
              {mayUseAdHoc && (
                <label className="min-w-0 flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={adHocMode}
                    onChange={event => {
                      setAdHocMode(event.target.checked);
                      setAdHocVerification(null);
                      setReviewedKey(null);
                      setSlot(null);
                      setVerified(false);
                    }}
                  />
                  <span>Book an ad-hoc call</span>
                </label>
              )}
              {adHocMode ? (
                <AdHocCallTime
                  actorId={user?.id ?? context.actorId}
                  ownerKey={adHocOwnerKey}
                  hostUserId={hostId}
                  appointmentType={appointmentType}
                  options={options}
                  agentIds={agentIds}
                  initialDay={day}
                  enabled={
                    hostsReady &&
                    mayUseAdHoc &&
                    hasType &&
                    !!hostId &&
                    selected.length === 1
                  }
                  disabled={locked}
                  onSelect={selectAdHoc}
                />
              ) : (
                <SlotPicker
                  hostUserId={hostId}
                  scope={`book:${configurationEpoch}:${hostsReady}`}
                  format={format}
                  appointmentType={
                    format === "one_to_one" ? appointmentType : undefined
                  }
                  options={options}
                  agentIds={agentIds}
                  day={day}
                  onDay={value => {
                    setReviewedKey(null);
                    setDay(value);
                    setSlot(null);
                    setVerified(false);
                  }}
                  selected={slot}
                  onSelect={value => {
                    setReviewedKey(null);
                    setSlot(value);
                  }}
                  onVerified={setVerified}
                  enabled={
                    hostsReady &&
                    mayVerifyHost &&
                    (format === "group" || hasType) &&
                    !!hostId &&
                    (format === "one_to_one"
                      ? selected.length === 1
                      : selected.length >= 2)
                  }
                  disabled={locked}
                />
              )}
              {!context.provider.connected && !context.canViewTeam && (
                <p
                  role="status"
                  className="min-w-0 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
                >
                  {context.provider.message} Booking remains disabled. An empty
                  diary does not verify availability.
                </p>
              )}
            </BookingStep>
          </div>
          <aside className="min-w-0 border-t bg-muted/30 p-5 @[64rem]:border-l @[64rem]:border-t-0">
            <div className="min-w-0 space-y-5 lg:sticky lg:top-6">
              <BookingSummary
                hostName={hostName}
                appointmentType={appointmentType}
                options={options}
                group={format === "group"}
                slot={verified ? slot : null}
                attendee={attendeeNames || undefined}
              />
              {reviewing ? (
                <section
                  aria-label="Review booking"
                  className="min-w-0 space-y-4 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4"
                >
                  <div>
                    <h3
                      ref={reviewHeading}
                      tabIndex={-1}
                      className="font-semibold text-emerald-950 outline-none"
                    >
                      Ready to confirm?
                    </h3>
                    <p className="mt-1 text-sm leading-6 text-emerald-900">
                      Check the host, invited agents and time above. No
                      invitations have been sent yet.
                    </p>
                    {adHocMode && slot && (
                      <p className="mt-2 text-sm text-emerald-900">
                        Ad-hoc time · {utcOffset(new Date(slot.startAt))}.
                        {adHocVerification?.overrideBusy &&
                          " You confirmed a possible overlap. The existing appointment will not be moved or cancelled."}
                      </p>
                    )}
                  </div>
                  <dl className="text-sm">
                    <dt className="text-emerald-900">Call reason</dt>
                    <dd className="mt-1 font-medium text-emerald-950">
                      {reasonName}
                    </dd>
                    {explanation.trim() && (
                      <dd className="mt-2 whitespace-pre-wrap break-words text-emerald-900">
                        {explanation.trim()}
                      </dd>
                    )}
                  </dl>
                  <Button
                    type="submit"
                    className="w-full max-w-full h-auto min-h-9 whitespace-normal"
                    disabled={!valid || locked}
                  >
                    {adHocMode && adHocVerification?.overrideBusy
                      ? "Book anyway"
                      : "Confirm booking"}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="w-full max-w-full h-auto min-h-9 whitespace-normal"
                    disabled={locked}
                    onClick={() => setReviewedKey(null)}
                  >
                    Edit booking
                  </Button>
                </section>
              ) : (
                <div className="min-w-0 space-y-3 border-t pt-5">
                  <p className="text-sm leading-6 text-muted-foreground">
                    {locked
                      ? "This request is saved. Use the booking status above before continuing."
                      : "Choose your people, time and reason, then check everything before confirming."}
                  </p>
                  <Button
                    type="button"
                    className="w-full max-w-full h-auto min-h-9 whitespace-normal"
                    disabled={!valid || locked}
                    onClick={() => {
                      if (valid && !locked) setReviewedKey(selectionKey);
                    }}
                  >
                    {operation.pending
                      ? "Confirming booking…"
                      : "Review booking"}
                  </Button>
                </div>
              )}
              <p className="text-xs leading-5 text-muted-foreground">
                Calendar invitations are sent only after provider confirmation.
                This booking does not publish Academy Actions or change
                membership stages.
              </p>
            </div>
          </aside>
        </fieldset>
      </form>
    </section>
  );
}
