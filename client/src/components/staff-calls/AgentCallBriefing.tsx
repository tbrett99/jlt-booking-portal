import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Link } from "wouter";
import { callTime, panel, reasonLabel, type CallOutputs } from "./CallUI";
import { useOwnedCallQuery } from "./useOwnedCallQuery";

type Briefing = CallOutputs["participantBriefing"];
const readable = (value: string | null | undefined) =>
  value ? value.replaceAll("_", " ") : "Not recorded";
const attendanceLabel = (
  value: Briefing["previousCalls"][number]["attendance"]
) =>
  ({
    awaiting: "Not recorded",
    attended: "Attended",
    no_show: "Did not attend / no-show",
    excused: "Excused",
    notheld: "Call not held",
  })[value] ?? readable(value);
const excerpt = (value: string, length = 240) =>
  value.length > length ? `${value.slice(0, length)}…` : value;
const quiet = "text-xs leading-5 text-muted-foreground";
const list =
  "divide-y divide-border/60 text-sm [&>li]:py-3 [&>li:first-child]:pt-0 [&>li:last-child]:pb-0";

/** A single uncached, read-only briefing for the selected participant. */
export default function AgentCallBriefing({
  callId,
  participantId,
  agentId,
  context,
}: {
  callId: number;
  participantId: number;
  agentId: number;
  context: CallOutputs["context"];
}) {
  const client = trpc.useUtils().client;
  const access = context.canViewTeam ? "admin" : "engagement";
  const briefing = useOwnedCallQuery<Briefing>(
    `participant-briefing:${context.actorId}:${context.canManage}:${context.canViewTeam}:${callId}:${participantId}:${agentId}`,
    () =>
      client.staffCalls.participantBriefing.query({ callId, participantId }),
    context.canManage && callId > 0 && participantId > 0
  );
  if (!context.canManage)
    return (
      <p role="alert" className={panel}>
        Agent briefing access is not granted.
      </p>
    );
  // Never render cached, mismatched or partially refreshed private information.
  if (briefing.isLoading)
    return (
      <p role="status" className={panel}>
        Loading agent context…
      </p>
    );
  if (briefing.error)
    return (
      <section className={panel}>
        <h3 className="font-semibold">Agent context unavailable</h3>
        <p role="alert" className={quiet}>
          The briefing could not be loaded or access has changed. Previously
          loaded context is not shown.
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void briefing.refetch()}
        >
          Reload agent context
        </Button>
      </section>
    );
  const data = briefing.data;
  if (
    !data ||
    data.actorId !== context.actorId ||
    data.callId !== callId ||
    data.participantId !== participantId ||
    data.agentId !== agentId ||
    data.access !== access
  )
    return (
      <p role="alert" className={panel}>
        Agent context has not been verified for this account and participant.
      </p>
    );
  const admin = access === "admin";
  return (
    <section aria-label="Agent context" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-lg font-semibold">Agent context</h3>
          <p className={quiet}>
            Read-only · latest five per section ·{" "}
            {admin ? "administrator view" : "permitted engagement view"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void briefing.refetch()}
          >
            Reload agent context
          </Button>
          {admin && (
            <Link
              className="text-sm font-semibold text-emerald-800 underline"
              href={`/crm/agents?agent=${data.agentId}&tab=overview`}
            >
              Open agent relationship →
            </Link>
          )}
        </div>
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <section
          className={`${panel} border-emerald-100 bg-emerald-50/40`}
          aria-label="Membership and status"
        >
          <h4 className="font-semibold">Membership & agent status</h4>
          {admin && data.membership ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <strong className="text-xl text-emerald-900">
                  {data.membership.label}
                </strong>
                <span className="rounded-full border bg-background px-2.5 py-1 text-xs">
                  Lifecycle: {readable(data.membership.status)}
                </span>
              </div>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className={quiet}>Training stage</dt>
                  <dd>{readable(data.membership.trainingStage)}</dd>
                </div>
                <div>
                  <dt className={quiet}>Joined</dt>
                  <dd>
                    {data.membership.dateJoined
                      ? new Date(data.membership.dateJoined).toLocaleDateString(
                          undefined,
                          { dateStyle: "medium" }
                        )
                      : "Not recorded"}
                  </dd>
                </div>
              </dl>
              <p className={quiet}>
                Current membership from{" "}
                {data.membership.source === "crm" ? "CRM" : "team"}. Lifecycle
                status does not establish payment health.
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {admin
                ? "No current membership is recorded."
                : "Membership details are not granted in this engagement view."}
            </p>
          )}
          <div className="border-t pt-3 text-sm">
            {admin && data.agent.businessName && (
              <p>{data.agent.businessName}</p>
            )}
            {admin && data.agent.uniqueAgentId && (
              <p className={quiet}>JLT reference: {data.agent.uniqueAgentId}</p>
            )}
            <p className={quiet}>
              Last Portal sign-in: {callTime(data.agent.lastSignedIn)}
            </p>
          </div>
        </section>
        <section className={panel} aria-label="Previous calls">
          <h4 className="font-semibold">
            Previous calls{" "}
            <span className="text-xs font-normal text-muted-foreground">
              · before now, excluding this call
            </span>
          </h4>
          {data.previousCalls.length ? (
            <ul className={list}>
              {data.previousCalls.slice(0, 5).map(item => (
                <li key={item.id}>
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="font-medium">
                      {reasonLabel(item.reasonKey, context.reasons)}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {item.status === "cancelled"
                        ? "Not currently booked"
                        : readable(item.status)}
                    </span>
                  </div>
                  <p className={quiet}>
                    {callTime(item.startAt)} · Host:{" "}
                    {item.hostName || "Not recorded"}
                  </p>
                  <p className="mt-1 text-xs">
                    Attendance: {attendanceLabel(item.attendance)} · Outcome:{" "}
                    {readable(item.outcome)}
                  </p>
                  {item.privateNotes && (
                    <p className="mt-1 whitespace-pre-wrap text-sm">
                      <span className="font-medium">Private note: </span>
                      {excerpt(item.privateNotes)}
                    </p>
                  )}
                  <Link
                    className="mt-1 inline-block text-xs font-semibold text-emerald-800 underline"
                    href={`${admin ? "/admin/staff-calls" : "/staff/calls"}?callId=${item.id}`}
                  >
                    Open previous call →
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">
              No previous calls are recorded in your permitted scope.
            </p>
          )}
        </section>
        <section className={panel} aria-label="Recent bookings">
          <h4 className="font-semibold">Recent bookings</h4>
          {admin && data.bookings ? (
            <>
              <p className="text-sm">
                <strong className="text-xl">{data.bookings.total}</strong>{" "}
                registered Portal bookings
              </p>
              <p className={quiet}>
                Includes cancelled bookings; not an active-booking count or
                lifetime sales.
              </p>
              {data.bookings.recent.length ? (
                <ul className={list}>
                  {data.bookings.recent.slice(0, 5).map(item => (
                    <li key={item.id}>
                      <Link
                        className="font-medium text-emerald-800 underline"
                        href={`/bookings/${item.id}`}
                      >
                        {item.destination || "Destination not recorded"}
                        {item.reference ? ` · ${item.reference}` : ""}
                      </Link>
                      <p className={quiet}>
                        Stage: {readable(item.currentStage)} · Registered{" "}
                        {callTime(item.createdAt)}
                      </p>
                      <p className={quiet}>
                        Departure:{" "}
                        {item.departureDate
                          ? new Date(item.departureDate).toLocaleDateString(
                              undefined,
                              { dateStyle: "medium" }
                            )
                          : "Not recorded"}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No registered Portal bookings.
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {admin
                ? "Booking history is unavailable."
                : "Booking history is not granted in this engagement view."}
            </p>
          )}
        </section>
        <section className={panel} aria-label="Recent communication">
          <h4 className="font-semibold">Recent communication</h4>
          <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Logged engagement
          </h5>
          {data.communications.engagement.length ? (
            <ul className={list}>
              {data.communications.engagement.slice(0, 5).map(item => (
                <li key={item.id}>
                  <p className="font-medium">
                    {readable(item.channel)} · {excerpt(item.summary)}
                  </p>
                  <p className={quiet}>
                    {callTime(item.occurredAt)}
                    {item.outcome ? ` · ${readable(item.outcome)}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">
              No engagement interactions are logged.
            </p>
          )}
          <div className="space-y-3 border-t pt-3">
            <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Portal email records
            </h5>
            {admin && data.communications.emails ? (
              data.communications.emails.length ? (
                <ul className={list}>
                  {data.communications.emails.slice(0, 5).map(item => (
                    <li key={item.id}>
                      <p className="font-medium">
                        {item.subject || "No subject"}
                      </p>
                      <p className={quiet}>
                        {item.status === "sent" ? "Sent" : "Failed"} ·{" "}
                        {callTime(item.sentAt)}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No Portal email records.
                </p>
              )
            ) : (
              <p className="text-sm text-muted-foreground">
                {admin
                  ? "Portal email records are unavailable."
                  : "Portal email metadata is not granted in this engagement view."}
              </p>
            )}
            <p className={quiet}>
              Logged contact is not proof a message was sent. Email “sent” is
              not delivery confirmation.
            </p>
          </div>
        </section>
      </div>
      <details className="rounded-xl border bg-card px-5 py-3">
        <summary className="cursor-pointer text-sm font-semibold">
          Academy context · {data.academy.enrollments.length} enrollments ·{" "}
          {data.academy.actions.length} actions
        </summary>
        <div className="mt-3 grid gap-4 text-sm sm:grid-cols-2">
          <div>
            <h4 className="mb-2 font-medium">Enrollments</h4>
            {data.academy.enrollments.length ? (
              <ul className="space-y-2">
                {data.academy.enrollments.slice(0, 5).map(item => (
                  <li key={item.id}>
                    {item.courseTitle} · {readable(item.status)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className={quiet}>No Academy enrollments recorded.</p>
            )}
          </div>
          <div>
            <h4 className="mb-2 font-medium">Actions</h4>
            {data.academy.actions.length ? (
              <ul className="space-y-2">
                {data.academy.actions.slice(0, 5).map(item => (
                  <li key={item.id}>
                    {item.title} · {readable(item.status)} · Due{" "}
                    {callTime(item.dueAt)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className={quiet}>No Academy actions recorded.</p>
            )}
          </div>
        </div>
      </details>
    </section>
  );
}
