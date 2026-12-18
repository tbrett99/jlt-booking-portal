import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import {
  campaignLondonDate,
  type CampaignDetail,
  type CampaignSummary,
} from "@shared/academy-campaigns";

export const panelClass =
  "portal-panel min-w-0 rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-6";
export const buttonClass =
  "h-auto min-h-10 max-w-full whitespace-normal break-words";
export const inputClass =
  "mt-1.5 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm";
export const CSV_HEADER =
  "action_code,action_title,instructions,release_date,due_date,momentum_points,award_on,note_required,link_required,upload_required";
export const CSV_TEMPLATE_URL = `data:text/csv;charset=utf-8,${encodeURIComponent(`${CSV_HEADER}\n`)}`;
export const MAX_CSV_BYTES = 2 * 1024 * 1024;
export const queryOptions = {
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  refetchOnMount: "always" as const,
  refetchInterval: false as const,
};

export type CampaignActor = {
  id: number;
  openId?: string;
  role: string;
  isActive: boolean;
  portalStatus: string;
  readOnly?: boolean;
  mustChangePassword?: boolean;
  supportImpersonation?: unknown;
  impersonatedBy?: unknown;
  businessStaffOnly?: boolean;
};
export function safeId(id: number | null | undefined): id is number {
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0;
}
function activeCampaignActor(user: CampaignActor | null | undefined) {
  return (
    !!user &&
    safeId(user.id) &&
    user.isActive === true &&
    user.portalStatus === "active" &&
    !user.readOnly &&
    !user.mustChangePassword &&
    !user.businessStaffOnly
  );
}
/** Read authority remains server-validated; impersonation is not opt-in consent. */
export function permittedCampaignReader(
  user: CampaignActor | null | undefined
) {
  return activeCampaignActor(user) && user?.role === "agent";
}
export function permittedActor(
  user: CampaignActor | null | undefined,
  admin: boolean,
  preview = false
) {
  return (
    !!user &&
    activeCampaignActor(user) &&
    !user.supportImpersonation &&
    user.impersonatedBy == null &&
    !preview &&
    (admin
      ? ["admin", "super_admin"].includes(user.role)
      : user.role === "agent")
  );
}
export function actorKey(
  user: CampaignActor | null | undefined,
  preview = false
) {
  return [
    user?.id,
    user?.openId,
    user?.role,
    user?.isActive,
    user?.portalStatus,
    user?.readOnly,
    user?.mustChangePassword,
    JSON.stringify(user?.supportImpersonation),
    user?.impersonatedBy,
    preview,
  ].join(":");
}
export function campaignClosed(
  campaign: Pick<CampaignSummary, "status" | "endDate">,
  today = campaignLondonDate(new Date())
) {
  return campaign.status === "archived" || today > campaign.endDate;
}
export function Loading({
  children = "Loading campaigns…",
}: {
  children?: ReactNode;
}) {
  return (
    <p role="status" className="rounded-xl bg-secondary p-4 text-sm">
      {children}
    </p>
  );
}
export function ErrorNotice({ message }: { message?: string | null }) {
  return message ? (
    <p
      role="alert"
      className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm break-words"
    >
      {message}
    </p>
  ) : null;
}
export function PermissionNotice({ admin = false }: { admin?: boolean }) {
  return (
    <section className={panelClass}>
      <h1 className="text-xl font-bold">Academy campaigns unavailable</h1>
      <p role="status" className="mt-2 text-sm text-muted-foreground">
        {admin
          ? "Campaign management requires your own active full admin or super admin account."
          : "Campaigns require an active agent account. Support impersonation can view campaigns, but only agents signed in to their own active agent account can join."}
      </p>
      <Link
        className="mt-4 inline-block text-sm font-semibold text-primary underline"
        href={admin ? "/admin/academy/actions" : "/academy/actions"}
      >
        Back to Academy Actions
      </Link>
    </section>
  );
}

/** A synchronous latch prevents two clicks in one render; unmounted owners ignore late responses. */
export function useCampaignTask() {
  const alive = useRef(false);
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  function clear() {
    setError(null);
    setMessage(null);
  }
  async function run<T>(
    work: () => Promise<T>,
    success?: (value: T) => void,
    current: () => boolean = () => true
  ) {
    if (locked.current || !alive.current) return;
    locked.current = true;
    setBusy(true);
    clear();
    try {
      const result = await work();
      if (alive.current && current()) success?.(result);
    } catch (cause) {
      if (alive.current && current())
        setError(
          `${cause instanceof Error ? cause.message : "The request could not be confirmed."} No automatic retry was made. Refresh to check the current state before trying again.`
        );
    } finally {
      locked.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return { busy, error, message, setMessage, clear, run };
}
export function TaskNotice({
  task,
}: {
  task: ReturnType<typeof useCampaignTask>;
}) {
  return (
    <>
      <ErrorNotice message={task.error} />
      {task.message && (
        <p role="status" className="rounded-xl bg-secondary p-4 text-sm">
          {task.message}
        </p>
      )}
    </>
  );
}

export function CampaignList({
  campaigns,
  selectedId,
  select,
  admin = false,
  disabled = false,
}: {
  campaigns: CampaignSummary[];
  selectedId: number | null;
  select: (id: number) => void;
  admin?: boolean;
  disabled?: boolean;
}) {
  if (!campaigns.length)
    return (
      <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
        {admin
          ? "No campaigns yet. Create a draft to get started."
          : "No published campaigns are available yet. Check back later."}
      </p>
    );
  return (
    <ul className="min-w-0 space-y-3">
      {campaigns
        .filter(c => safeId(c.id))
        .map(campaign => (
          <li
            key={campaign.id}
            className="min-w-0 rounded-xl border bg-background p-4"
          >
            <div className="min-w-0 flex flex-wrap gap-2 text-xs font-semibold">
              <span className="rounded-full bg-secondary px-2 py-1">
                {campaign.status}
              </span>
              {campaignClosed(campaign) ? (
                <span className="rounded-full bg-muted px-2 py-1">Closed</span>
              ) : null}
              {!admin && campaign.joined ? (
                <span className="rounded-full bg-secondary px-2 py-1">
                  Joined
                </span>
              ) : null}
            </div>
            <h3 className="mt-2 break-words font-bold">{campaign.title}</h3>
            <p className="mt-1 whitespace-pre-line break-words text-sm text-muted-foreground">
              {campaign.description}
            </p>
            <p className="mt-3 text-xs leading-5 text-muted-foreground">
              {campaign.startDate} to {campaign.endDate} (UK, inclusive)
              <br />
              {campaign.actionCount} actions · {campaign.participantCount}{" "}
              participants
            </p>
            {!admin && campaign.joined && (
              <p className="mt-2 text-sm">
                {campaign.completedCount}/{campaign.actionCount} complete ·{" "}
                {campaign.points} campaign points
              </p>
            )}
            <Button
              type="button"
              disabled={disabled}
              variant={selectedId === campaign.id ? "default" : "outline"}
              className={`mt-3 w-full ${buttonClass}`}
              aria-pressed={selectedId === campaign.id}
              onClick={() => select(campaign.id)}
            >
              View {campaign.title}
            </Button>
          </li>
        ))}
    </ul>
  );
}

export function CampaignFacts({
  campaign,
  maximumPoints,
}: {
  campaign: CampaignSummary;
  maximumPoints?: number;
}) {
  return (
    <div className="min-w-0 space-y-3">
      <div className="min-w-0 flex flex-wrap gap-2 text-xs font-semibold">
        <span className="rounded-full bg-secondary px-2 py-1">
          {campaign.status}
        </span>
        {campaignClosed(campaign) && (
          <span className="rounded-full bg-muted px-2 py-1">Closed</span>
        )}
      </div>
      <h2 className="break-words text-2xl font-bold">{campaign.title}</h2>
      <p className="whitespace-pre-line break-words text-sm leading-6 text-muted-foreground">
        {campaign.description}
      </p>
      <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-muted-foreground">Start (UK)</dt>
          <dd className="font-semibold">{campaign.startDate}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">End (UK, inclusive)</dt>
          <dd className="font-semibold">{campaign.endDate}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Actions</dt>
          <dd className="font-semibold">{campaign.actionCount}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Participants</dt>
          <dd className="font-semibold">{campaign.participantCount}</dd>
        </div>
        {maximumPoints !== undefined && (
          <div>
            <dt className="text-muted-foreground">
              Configured potential rewards
            </dt>
            <dd className="font-semibold">Up to {maximumPoints} points</dd>
          </div>
        )}
      </dl>
    </div>
  );
}
const statusText: Record<string, string> = {
  assigned: "To do",
  submitted: "Submitted",
  review: "Awaiting review",
  completed: "Complete",
  needs_revision: "Update requested",
};
export function CampaignActions({
  campaign,
  admin = false,
}: {
  campaign: CampaignDetail;
  admin?: boolean;
}) {
  const closed = campaignClosed(campaign);
  return (
    <section aria-label="Campaign actions" className="min-w-0 space-y-3">
      <h3 className="text-lg font-bold">
        {admin && campaign.status === "draft"
          ? "Draft actions"
          : "Campaign actions"}
      </h3>
      {!campaign.actions.length ? (
        <p className="text-sm text-muted-foreground">
          No actions in this campaign yet.
        </p>
      ) : (
        <ul className="space-y-3">
          {campaign.actions.map(action => (
            <li
              key={action.planId}
              className="min-w-0 rounded-xl border bg-background p-4"
            >
              <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <h4 className="break-words font-semibold">{action.title}</h4>
                <span className="shrink-0 text-xs font-semibold">
                  {action.momentumPoints} points
                </span>
              </div>
              <p className="mt-2 whitespace-pre-line break-words text-sm leading-6 text-muted-foreground">
                {action.instructions}
              </p>
              <p className="mt-3 text-xs leading-5">
                {action.released
                  ? "Released"
                  : `Not released · available ${action.releaseDate}`}{" "}
                · Due {action.dueDate} (UK)
              </p>
              <p className="mt-1 text-sm font-semibold">
                {action.status
                  ? (statusText[action.status] ??
                    action.status.replaceAll("_", " "))
                  : campaign.joined
                    ? "Not yet assigned"
                    : "Join to take part"}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                {action.awardOn === "staff_approval"
                  ? "Points await staff approval, including actions pending review."
                  : "Points are awarded on completion."}
              </p>
              <div className="mt-2 flex min-w-0 flex-wrap gap-2 text-xs text-muted-foreground">
                {action.noteRequired && <span>Notes required</span>}
                {action.linkRequired && <span>Link required</span>}
                {action.uploadRequired && <span>Upload required</span>}
              </div>
              {!admin &&
                campaign.joined &&
                action.released &&
                safeId(action.assignmentId) && (
                  <Link
                    href="/academy/actions"
                    className="mt-3 inline-block max-w-full break-words text-sm font-semibold text-primary underline"
                  >
                    {closed ||
                    action.status === "completed" ||
                    action.status === "review"
                      ? "View in Academy Actions"
                      : "Continue in Academy Actions"}
                  </Link>
                )}
            </li>
          ))}
        </ul>
      )}
      {closed && (
        <p className="text-sm text-muted-foreground">
          This campaign is closed. Joining and submitting are disabled; existing
          records are retained.
        </p>
      )}
    </section>
  );
}
export function CampaignLeaderboard({
  campaign,
}: {
  campaign: CampaignDetail;
}) {
  return (
    <section aria-label="Campaign leaderboard" className="min-w-0 space-y-3">
      <h3 className="text-lg font-bold">Campaign leaderboard</h3>
      <p className="text-sm text-muted-foreground">
        Campaign-only points, not monthly or community points. Joining earns no
        points. Joined participants start at zero.
      </p>
      {!campaign.leaderboard.length ? (
        <p className="rounded-xl border border-dashed p-4 text-sm">
          No participants yet.
        </p>
      ) : (
        <>
          <div className="min-w-0 overflow-x-auto rounded-xl border">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">
                Participant names, server-provided ranks, campaign points and
                completed actions
              </caption>
              <thead className="bg-secondary">
                <tr>
                  <th scope="col" className="p-3">
                    Rank
                  </th>
                  <th scope="col" className="p-3">
                    Name
                  </th>
                  <th scope="col" className="p-3">
                    Points
                  </th>
                  <th scope="col" className="p-3">
                    Completed actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {campaign.leaderboard.map(entry => (
                  <tr key={entry.agentId} className="border-t">
                    <td className="p-3">{entry.rank}</td>
                    <th
                      scope="row"
                      className="max-w-48 break-words p-3 font-medium"
                    >
                      {entry.agentName}
                    </th>
                    <td className="p-3">{entry.points}</td>
                    <td className="p-3">{entry.completedCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {campaign.leaderboard.every(entry => entry.points === 0) && (
            <p className="text-sm text-muted-foreground">
              No campaign points have been awarded yet. Joined participants
              start at zero.
            </p>
          )}
        </>
      )}
    </section>
  );
}
