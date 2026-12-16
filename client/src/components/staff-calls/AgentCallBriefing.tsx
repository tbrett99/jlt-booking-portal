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
const card =
  "portal-panel min-w-0 space-y-3 rounded-xl border bg-card p-4 text-card-foreground";
const list =
  "divide-y divide-border/60 text-sm [&>li]:py-2.5 [&>li:first-child]:pt-0 [&>li:last-child]:pb-0";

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
          onClick={() => void briefing.refetch()} className="max-w-full h-auto min-h-9 whitespace-normal"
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
  const lastLesson = data.academy.lastCompletedLesson;
  return (
    <section
      aria-label="Agent context"
      className="min-w-0 space-y-3 break-words [overflow-wrap:anywhere]"
    >
      <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap justify-between gap-2 items-stretch">
        <div>
          <h3 className="text-lg font-semibold">Agent context</h3>
          <p className={quiet}>
            Read-only · latest five per section ·{" "}
            {admin ? "administrator view" : "permitted engagement view"}
          </p>
        </div>
        <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap gap-3 items-stretch">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void briefing.refetch()} className="max-w-full h-auto min-h-9 whitespace-normal"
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
      <section
        className="min-w-0 space-y-2 rounded-xl border border-emerald-100 bg-emerald-50/40 px-4 py-3 text-sm"
        aria-label="Membership and status"
      >
        <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap justify-between gap-x-4 gap-y-1 items-stretch">
          <h4 className="font-semibold">Membership & agent status</h4>
          <p className={quiet}>
            Last Portal sign-in: {callTime(data.agent.lastSignedIn)}
          </p>
        </div>
        {admin && data.membership ? (
          <>
            <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap gap-x-4 gap-y-2 items-stretch">
              <strong className="text-base text-emerald-900">
                {data.membership.label}
              </strong>
              <span className="min-w-0 rounded-full border bg-background px-2 py-0.5 text-xs">
                Lifecycle: {readable(data.membership.status)}
              </span>
              <dl className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap gap-x-4 gap-y-1 items-stretch">
                <div>
                  <dt className="inline text-muted-foreground">Training: </dt>
                  <dd className="inline">
                    {readable(data.membership.trainingStage)}
                  </dd>
                </div>
                <div>
                  <dt className="inline text-muted-foreground">Joined: </dt>
                  <dd className="inline">
                    {data.membership.dateJoined
                      ? new Date(data.membership.dateJoined).toLocaleDateString(
                          undefined,
                          { dateStyle: "medium" }
                        )
                      : "Not recorded"}
                  </dd>
                </div>
              </dl>
            </div>
            <p className={quiet}>
              Current membership from{" "}
              {data.membership.source === "crm" ? "CRM" : "team"}. Lifecycle
              status does not establish payment health.
            </p>
          </>
        ) : (
          <p className="text-muted-foreground">
            {admin
              ? "No current membership is recorded."
              : "Membership details are not granted in this engagement view."}
          </p>
        )}
        {admin && (data.agent.businessName || data.agent.uniqueAgentId) && (
          <p className={quiet}>
            {data.agent.businessName}
            {data.agent.businessName && data.agent.uniqueAgentId ? " · " : ""}
            {data.agent.uniqueAgentId &&
              `JLT reference: ${data.agent.uniqueAgentId}`}
          </p>
        )}
      </section>
      <div className="min-w-0 space-y-3">
        <div className="min-w-0 space-y-3">
          <section className={card} aria-label="Previous calls">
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
                    <div className="portal-action-row flex-col sm:flex-row sm:items-center min-w-0 flex flex-wrap justify-between gap-2 items-stretch">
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
          <section
            className={`${card} border-emerald-100`}
            aria-label="Academy learning"
          >
            <div className="min-w-0 space-y-1">
              <h4 className="font-semibold text-emerald-900">
                Last lesson completed
              </h4>
              {lastLesson ? (
                <>
                  <p className="text-base font-semibold">
                    {lastLesson.lessonTitle}
                  </p>
                  <p className="text-sm">
                    Completed{" "}
                    <time
                      dateTime={new Date(lastLesson.completedAt).toISOString()}
                    >
                      {callTime(lastLesson.completedAt)}
                    </time>
                  </p>
                  <p className={quiet}>
                    Course: {lastLesson.courseTitle} · Module:{" "}
                    {lastLesson.moduleTitle}
                  </p>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No completed Academy lessons recorded.
                </p>
              )}
            </div>
            <details className="border-t pt-2">
              <summary className="cursor-pointer text-xs font-semibold">
                Academy context · {data.academy.enrollments.length} enrollments
                · {data.academy.actions.length} actions
              </summary>
              <div className="min-w-0 mt-3 space-y-3 text-sm">
                <div>
                  <h5 className="mb-1 font-medium">Enrollments</h5>
                  {data.academy.enrollments.length ? (
                    <ul className="min-w-0 space-y-1">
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
                  <h5 className="mb-1 font-medium">Actions</h5>
                  {data.academy.actions.length ? (
                    <ul className="min-w-0 space-y-1">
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
        </div>
        <div className="min-w-0 space-y-3">
          <section className={card} aria-label="Recent bookings">
            <h4 className="font-semibold">Recent bookings</h4>
            {admin && data.bookings ? (
              <>
                <p className="text-sm">
                  <strong className="text-lg">{data.bookings.total}</strong>{" "}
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
          <section className={card} aria-label="Support contacts">
            <h4 className="font-semibold">Support contacts</h4>
            <p className={quiet}>Logged engagement</p>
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
            <p className={quiet}>
              Logged contact is not proof a message was sent.
            </p>
          </section>
        </div>
      </div>
      <details className="border-t px-1 pt-2 text-xs text-muted-foreground">
        <summary className="cursor-pointer font-medium">
          Portal email records
          {admin && data.communications.emails?.length
            ? ` · ${Math.min(data.communications.emails.length, 5)} shown`
            : ""}
        </summary>
        <div className="min-w-0 mt-2 space-y-2">
          {admin && data.communications.emails ? (
            data.communications.emails.length ? (
              <ul className={`${list} text-xs`}>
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
              <p>No Portal email records.</p>
            )
          ) : (
            <p>
              {admin
                ? "Portal email records are unavailable."
                : "Portal email metadata is not granted in this engagement view."}
            </p>
          )}
          <p className={quiet}>
            Outbound records, not agent activity. Email “sent” is not delivery
            confirmation or proof of reading.
          </p>
        </div>
      </details>
    </section>
  );
}
