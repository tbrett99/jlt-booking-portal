import { useMemo, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { STAFF_CALL_REASONS } from "@shared/staff-calls";
import { useSearch } from "wouter";
import SelfBookCall from "@/components/staff-calls/SelfBookCall";
import SelfCallScheduling from "@/components/staff-calls/SelfCallScheduling";
import { useOwnedCallQuery } from "@/components/staff-calls/useOwnedCallQuery";
import {
  appointmentLabel,
  callAppointmentOptions,
  isAppointmentType,
} from "@/components/staff-calls/appointmentTypes";
import {
  CallCard,
  callTime,
  control,
  Field,
  localDay,
  localRange,
  localZone,
  MeetingLink,
  Notice,
  panel,
  QueryState,
  reasonLabel,
  shiftLocalDay,
} from "@/components/staff-calls/CallUI";
export default function AgentCalls() {
  const { user, loading } = useAuth();
  if (loading) return <p role="status">Checking your appointments…</p>;
  if (user?.role === "admin" || user?.role === "super_admin")
    return (
      <Notice title="Agent booking preview">
        An active agent account is required to book for yourself. Agent View
        does not sign you in as an agent. To book on behalf of an agent, switch
        to admin view and open Staff Call Diaries.
      </Notice>
    );
  if (
    !user ||
    user.role !== "agent" ||
    !user.isActive ||
    user.mustChangePassword ||
    user.portalStatus !== "active"
  )
    return (
      <Notice title="Appointments unavailable">
        An active agent account is required.
      </Notice>
    );
  return <OwnAppointments key={user.id} actorId={user.id} />;
}
function OwnAppointments({ actorId }: { actorId: number }) {
  const search = useSearch();
  const params = new URLSearchParams(search);
  const hostValue = params.get("hostId");
  const queryHost =
    hostValue &&
    /^[1-9]\d*$/.test(hostValue) &&
    Number.isSafeInteger(Number(hostValue))
      ? Number(hostValue)
      : undefined;
  const tokenValue = params.get("token");
  const bookingLinkToken =
    queryHost &&
    params.getAll("token").length === 1 &&
    params.getAll("hostId").length === 1 &&
    /^[A-Za-z0-9_-]{43}$/.test(tokenValue ?? "")
      ? tokenValue!
      : undefined;
  // Public host hints do not grant authority or replace an already-open draft.
  // A real private capability change must own a new query and booking form.
  const linkScope = bookingLinkToken
    ? `${queryHost}:${bookingLinkToken}`
    : "public";
  const [booking, setBooking] = useState(() => params.get("book") === "1");
  const client = trpc.useUtils().client;
  const hosts = useOwnedCallQuery(`self-hosts:${actorId}:${linkScope}`, () =>
    bookingLinkToken
      ? client.staffCalls.selfBookingHosts.query({
          hostUserId: queryHost!,
          bookingLinkToken,
        })
      : client.staffCalls.selfBookingHosts.query()
  );
  const [day, setDay] = useState(() => localDay());
  const [cursor, setCursor] = useState<number | undefined>();
  const [callId, setCallId] = useState<number | null>(null);
  const input = useMemo(
    () => ({ ...localRange(day, 31), limit: 50, cursor }),
    [day, cursor]
  );
  const mine = useOwnedCallQuery(
    `self-mine:${actorId}:${day}:${cursor ?? "first"}`,
    () => client.staffCalls.mine.query(input),
    !!day
  );
  const bound = mine.data?.actorId === actorId;
  if (callId)
    return (
      <OwnCall
        key={callId}
        callId={callId}
        actorId={actorId}
        close={() => setCallId(null)}
      />
    );
  return (
    <div className="portal-page portal-v2-page min-w-0 space-y-6">
      <header className="portal-page-header flex-col items-stretch">
        <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
          Your appointments
        </p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">
          My support calls
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-6 text-muted-foreground">
          {booking
            ? "Book a support call with your host. Choose your call, find a time and review before confirming."
            : "A space for your support calls and shared next steps."}{" "}
          Times are shown in {localZone()}. Only your own appointments and
          explicitly shared recaps appear here.
        </p>
      </header>
      {booking &&
        (hosts.isFetching ? (
          <p role="status">Checking booking hosts…</p>
        ) : hosts.error ? (
          <Notice title="Booking hosts unavailable">
            <p>{hosts.error.message}</p>
            <Button variant="outline" onClick={() => void hosts.refetch()} className="max-w-full h-auto min-h-9 whitespace-normal">
              Retry booking hosts
            </Button>
            <Button variant="ghost" onClick={() => setBooking(false)} className="max-w-full h-auto min-h-9 whitespace-normal">
              Back to my appointments
            </Button>
          </Notice>
        ) : (
          <>
            {hostValue !== null &&
              (!queryHost ||
                !hosts.data?.some(host => host.id === queryHost)) && (
                <Notice title="Linked host unavailable">
                  This link does not identify an available booking host. Choose
                  a host from the list; no booking has been made.
                </Notice>
              )}
            {!hosts.data?.length && (
              <Notice title="Self-booking is not available yet">
                Contact your host for help, or close booking to review your
                existing appointments.
              </Notice>
            )}
            <SelfBookCall
              key={`book:${actorId}:${linkScope}`}
              actorId={actorId}
              hosts={hosts.data ?? []}
              initialHostId={queryHost}
              bookingLinkToken={bookingLinkToken}
              hostRevision={hosts.revision}
              close={() => setBooking(false)}
              onBooked={() => {
                setBooking(false);
                void mine.refetch();
              }}
            />
          </>
        ))}
      {!booking && (
        <div className="portal-v2-workspace grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <section className="portal-v2-main min-w-0 space-y-5" aria-label="Your existing appointments">
          <div>
            <h2 className="text-xl font-semibold">Your appointments</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Open a call to see its details, available scheduling options and
              any recap shared with you.
            </p>
          </div>
          <QueryState
            query={{
              ...mine,
              isLoading: mine.isLoading || (!mine.error && !bound),
            }}
          >
            {bound && !mine.data?.items.length && (
              <Notice title="No matching call records">
                No appointments in this date range. Try another date, or book a
                support call when you need one.
              </Notice>
            )}
            <div className="min-w-0 grid gap-4 md:grid-cols-2">
              {bound &&
                mine.data?.items.map(call => (
                  <CallCard
                    key={call.id}
                    call={call}
                    reasons={[...STAFF_CALL_REASONS]}
                    showCount={false}
                    open={() => setCallId(call.id)}
                  />
                ))}
            </div>
          </QueryState>
          <div className="portal-action-row flex-col sm:flex-row min-w-0 flex gap-3 items-stretch">
            {cursor !== undefined && (
              <Button variant="outline" onClick={() => setCursor(undefined)} className="max-w-full h-auto min-h-9 whitespace-normal">
                First appointments page
              </Button>
            )}
            {bound && !mine.error && mine.data?.nextCursor && (
              <Button
                variant="outline"
                disabled={mine.isFetching}
                onClick={() => setCursor(mine.data!.nextCursor!)} className="max-w-full h-auto min-h-9 whitespace-normal"
              >
                Next appointments page
              </Button>
            )}
          </div>
        </section>
        <aside className="portal-v2-rail min-w-0 space-y-4" aria-label="Appointment planning">
      {!booking && (
        <section className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap justify-between gap-4 rounded-2xl border border-emerald-100 bg-emerald-50/60 p-5 items-stretch">
          <div className="min-w-0 space-y-1">
            <h2 className="font-semibold">Need a little support?</h2>
            <p className="text-sm text-muted-foreground">
              Book a support call at a time that works for you.
            </p>
          </div>
          <Button onClick={() => setBooking(true)} className="max-w-full h-auto min-h-9 whitespace-normal">Book a call</Button>
        </section>
      )}
          <section className={`${panel} portal-filters flex-col items-stretch`}>
            <Field label={`Appointments from (${localZone()})`}>
              <input
                type="date"
                className={`${control} max-w-sm`}
                value={day}
                onChange={event => {
                  setDay(event.target.value);
                  setCursor(undefined);
                }}
              />
            </Field>
            <p className="text-xs text-muted-foreground">
              31 days from the selected date, including retained cancelled
              appointments.
            </p>
            <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap gap-2 items-stretch">
              <Button
                variant="outline"
                disabled={!day}
                onClick={() => {
                  setDay(shiftLocalDay(day, -31));
                  setCursor(undefined);
                }} className="max-w-full h-auto min-h-9 whitespace-normal"
              >
                Earlier appointments
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setDay(localDay());
                  setCursor(undefined);
                }} className="max-w-full h-auto min-h-9 whitespace-normal"
              >
                From today
              </Button>
              <Button
                variant="outline"
                disabled={!day}
                onClick={() => {
                  setDay(shiftLocalDay(day, 31));
                  setCursor(undefined);
                }} className="max-w-full h-auto min-h-9 whitespace-normal"
              >
                Later appointments
              </Button>
            </div>
          </section>
        </aside>
        </div>
      )}
    </div>
  );
}
function OwnCall({
  callId,
  actorId,
  close,
}: {
  callId: number;
  actorId: number;
  close: () => void;
}) {
  const client = trpc.useUtils().client;
  const input = useMemo(() => ({ callId }), [callId]);
  const query = useOwnedCallQuery(`self-get:${actorId}:${callId}`, () =>
    client.staffCalls.get.query(input)
  );
  // Re-check exact recipient even if a cached or regressed DTO includes other records.
  const own = !query.error
    ? query.data?.participants.filter(
        participant => participant.agentId === actorId
      )
    : [];
  const invitation = own?.length === 1 ? own[0] : null;
  return (
    <div className="portal-page min-w-0 space-y-5">
      <Button variant="outline" onClick={close} className="max-w-full h-auto min-h-9 whitespace-normal">
        ← Back to my appointments
      </Button>
      <QueryState query={query}>
        {query.data && invitation ? (
          <>
            <header className={`${panel} portal-page-header flex-col items-stretch`}>
              <h1 className="text-2xl font-semibold">
                {reasonLabel(query.data.call.reasonKey, [
                  ...STAFF_CALL_REASONS,
                ])}
              </h1>
              <p className="text-sm">
                Host: {query.data.call.hostName || "JLT staff"} ·{" "}
                {query.data.call.format === "group"
                  ? "Private group call"
                  : isAppointmentType(query.data.call.appointmentType)
                    ? appointmentLabel(
                        query.data.call.appointmentType,
                        callAppointmentOptions(query.data.call)
                      )
                    : "1:1 call"}
              </p>
              <p className="text-sm">
                {callTime(query.data.call.startAt)} –{" "}
                {callTime(query.data.call.endAt)} ({localZone()})
              </p>
              <p className="text-sm">
                Appointment status:{" "}
                {invitation.status === "cancelled"
                  ? "cancelled"
                  : query.data.call.status.replaceAll("_", " ")}
              </p>
              <MeetingLink
                url={
                  invitation.status === "active" &&
                  query.data.call.status === "booked"
                    ? query.data.call.meetingUrl
                    : null
                }
              />
              <p className="text-xs text-muted-foreground">
                A pending appointment or one awaiting a booking-status check is
                not confirmed. For group appointments or unavailable scheduling
                controls, contact your host.
              </p>
            </header>
            <div className="grid min-w-0 items-start gap-5 xl:[&:has(>aside>section)]:grid-cols-[minmax(0,1fr)_22rem]">
            <section className={panel}>
              <h2 className="font-semibold">Your shared call recap</h2>
              <p className="text-xs text-muted-foreground">
                Your invitation: {invitation.status} · attendance:{" "}
                {invitation.attendance.replaceAll("_", " ")}
              </p>
              {invitation.sharedAt && invitation.sharedSummary ? (
                <>
                  <p className="whitespace-pre-wrap text-sm leading-6">
                    {invitation.sharedSummary}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Explicitly shared {callTime(invitation.sharedAt)}
                  </p>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Your host has not explicitly shared a recap with you.
                </p>
              )}
              <a
                className="text-sm font-semibold text-emerald-800 underline"
                href="/academy/actions"
              >
                My assigned Academy Actions →
              </a>
            </section>
            <aside className="portal-v2-rail min-w-0 empty:hidden" aria-label="Appointment actions">
            {query.data.call.format === "one_to_one" &&
              invitation.status === "active" && (
                <SelfCallScheduling
                  key={`${actorId}:${callId}`}
                  actorId={actorId}
                  call={query.data.call}
                  refresh={() => {
                    void query.refetch();
                  }}
                />
              )}
            </aside>
            </div>
          </>
        ) : (
          <Notice title="Appointment unavailable">
            This record has not been verified for your account.
          </Notice>
        )}
      </QueryState>
    </div>
  );
}
