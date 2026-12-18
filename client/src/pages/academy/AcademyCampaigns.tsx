import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { useViewMode } from "@/contexts/ViewModeContext";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import type { CampaignDetail } from "@shared/academy-campaigns";
import {
  actorKey,
  buttonClass,
  CampaignActions,
  campaignClosed,
  CampaignLeaderboard,
  ErrorNotice,
  Loading,
  panelClass,
  PermissionNotice,
  permittedActor,
  permittedCampaignReader,
  queryOptions,
  safeId,
  TaskNotice,
  useCampaignTask,
} from "@/components/academy-campaigns/CampaignUI";

function AgentCampaignDetail({
  campaignId,
  onChanged,
  onBusyChange,
  canJoin,
}: {
  campaignId: number;
  onChanged: () => void;
  onBusyChange: (busy: boolean) => void;
  canJoin: boolean;
}) {
  const query = trpc.academyCampaigns.getForAgent.useQuery(
    { campaignId },
    { ...queryOptions, enabled: safeId(campaignId) }
  );
  if (query.error)
    return (
      <ErrorNotice
        message={`Campaign details unavailable: ${query.error.message}. Use Refresh to try again.`}
      />
    );
  if (query.isLoading || !query.isFetchedAfterMount)
    return <Loading>Loading campaign details…</Loading>;
  if (
    !query.data ||
    query.data.id !== campaignId ||
    query.data.status !== "published"
  )
    return (
      <p role="status">
        This campaign is no longer available. Refresh to see available
        campaigns.
      </p>
    );
  return (
    <AgentParticipation
      onBusyChange={onBusyChange}
      canJoin={canJoin}
      campaign={query.data}
      refreshing={query.isFetching}
      onChanged={() => {
        onChanged();
        void query.refetch();
      }}
    />
  );
}
function AgentParticipation({
  campaign,
  refreshing,
  onChanged,
  onBusyChange,
  canJoin,
}: {
  campaign: CampaignDetail;
  refreshing: boolean;
  onChanged: () => void;
  onBusyChange: (busy: boolean) => void;
  canJoin: boolean;
}) {
  const join = trpc.academyCampaigns.join.useMutation({ retry: false });
  const task = useCampaignTask();
  const [confirmedJoined, setConfirmedJoined] = useState(false);
  useEffect(() => {
    onBusyChange(task.busy);
    return () => onBusyChange(false);
  }, [task.busy, onBusyChange]);
  const joined = campaign.joined || confirmedJoined;
  const closed = campaignClosed(campaign);
  const maximumPoints = campaign.actions.reduce(
    (sum, action) => sum + action.momentumPoints,
    0
  );
  const introduction = campaign.description.trim().split(/\n\s*\n/)[0];
  function joinCampaign() {
    if (
      !canJoin ||
      joined ||
      closed ||
      refreshing ||
      task.busy ||
      campaign.status !== "published"
    )
      return;
    void task.run(
      () => join.mutateAsync({ campaignId: campaign.id }),
      result => {
        if (result.joined !== true) return;
        setConfirmedJoined(true);
        task.setMessage(
          `Joining confirmed. ${result.createdAssignments} action assignments created. Joining earns no points; your campaign points start at zero.`
        );
        onChanged();
      }
    );
  }
  return (
    <div className="min-w-0 space-y-6">
      <section
        aria-label="Campaign overview"
        className={`${panelClass} border-primary/20`}
      >
        <div className="flex min-w-0 flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-primary">
              {closed
                ? "Campaign closed"
                : joined
                  ? "You're taking part"
                  : "Open for opt-in"}
            </p>
            <h2 className="mt-2 break-words text-3xl font-bold tracking-tight sm:text-4xl">
              {campaign.title}
            </h2>
            {introduction && (
              <p className="mt-3 line-clamp-3 max-w-3xl break-words text-base leading-7 text-muted-foreground">
                {introduction}
              </p>
            )}
          </div>
          <div className="min-w-0 lg:w-80 lg:shrink-0">
            {joined ? (
              <section
                aria-label="Your campaign progress"
                className="rounded-xl border border-primary/20 bg-primary/5 p-5"
              >
                <h3 className="text-lg font-bold">You have joined</h3>
                <dl className="mt-3 grid min-w-0 grid-cols-2 gap-3 text-sm">
                  <div>
                    <dt className="text-muted-foreground">
                      Your completed actions
                    </dt>
                    <dd className="font-semibold">
                      {campaign.completedCount} / {campaign.actionCount}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">
                      Your campaign points
                    </dt>
                    <dd className="font-semibold">{campaign.points}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Your rank</dt>
                    <dd className="font-semibold">
                      {campaign.myRank ?? "Not ranked yet"}
                    </dd>
                  </div>
                </dl>
                <Link
                  href="/academy/actions"
                  className="mt-4 inline-block max-w-full break-words text-sm font-semibold text-primary underline"
                >
                  Open your Academy Actions
                </Link>
                <p className="mt-3 text-xs leading-5 text-muted-foreground">
                  Only awarded campaign points appear here. Actions awaiting
                  staff review do not earn staff-approval points until approved.
                </p>
              </section>
            ) : (
              <section
                aria-label="Join campaign"
                data-testid="campaign-opt-in"
                className="space-y-3 rounded-xl border border-primary/30 bg-primary/5 p-5"
              >
                <h3 className="text-xl font-bold">Ready to take part?</h3>
                <p className="text-sm leading-6 text-muted-foreground">
                  Opt in to receive this campaign's actions and start building
                  momentum for your business.
                </p>
                <Button
                  type="button"
                  size="lg"
                  className={`${buttonClass} min-h-12 w-full text-base font-semibold shadow-sm`}
                  disabled={!canJoin || closed || refreshing || task.busy}
                  onClick={joinCampaign}
                >
                  {join.isPending
                    ? "Joining…"
                    : closed
                      ? "Campaign closed"
                      : "Join campaign"}
                </Button>
                <p className="text-xs leading-5 text-muted-foreground">
                  Joining puts your name and campaign points on this campaign
                  leaderboard. Joining earns no points. Nobody is automatically
                  enrolled.
                </p>
                {closed && (
                  <p className="text-sm text-muted-foreground">
                    The inclusive UK end date has passed. This campaign is
                    closed to joining and submitting.
                  </p>
                )}
              </section>
            )}
          </div>
        </div>
        <dl className="mt-6 grid min-w-0 grid-cols-2 gap-4 border-t pt-5 text-sm sm:grid-cols-3 lg:grid-cols-5">
          <div>
            <dt className="text-muted-foreground">Start (UK)</dt>
            <dd className="mt-1 font-semibold">{campaign.startDate}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">End (UK, inclusive)</dt>
            <dd className="mt-1 font-semibold">{campaign.endDate}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Actions</dt>
            <dd className="mt-1 font-semibold">{campaign.actionCount}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Participants</dt>
            <dd className="mt-1 font-semibold">{campaign.participantCount}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Potential rewards</dt>
            <dd className="mt-1 font-semibold">Up to {maximumPoints} points</dd>
          </div>
        </dl>
        {campaign.description.trim() && (
          <details className="mt-5 rounded-xl bg-secondary/40 p-4">
            <summary className="cursor-pointer text-sm font-semibold">
              Read full campaign details
            </summary>
            <p className="mt-3 whitespace-pre-line break-words text-sm leading-6 text-muted-foreground">
              {campaign.description}
            </p>
          </details>
        )}
        <p className="mt-4 text-xs leading-5 text-muted-foreground">
          Points follow the existing Momentum rules, including configured
          limits; potential rewards are not guaranteed.
        </p>
      </section>
      <TaskNotice task={task} />
      <div
        data-testid="campaign-content-grid"
        className="grid min-w-0 items-start gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]"
      >
        <div className={panelClass}>
          <CampaignActions campaign={{ ...campaign, joined }} />
        </div>
        <div className={`${panelClass} lg:sticky lg:top-6`}>
          <CampaignLeaderboard campaign={campaign} />
        </div>
      </div>
    </div>
  );
}
function AgentCampaignWorkspace({ canJoin }: { canJoin: boolean }) {
  const list = trpc.academyCampaigns.listForAgent.useQuery(
    undefined,
    queryOptions
  );
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [joining, setJoining] = useState(false);
  const fresh = list.isFetchedAfterMount && !list.error;
  const campaigns = fresh
    ? (list.data ?? []).filter(
        campaign => campaign.status === "published" && safeId(campaign.id)
      )
    : [];
  const currentId = campaigns.some(c => c.id === selectedId)
    ? selectedId
    : (campaigns.find(c => !campaignClosed(c))?.id ?? campaigns[0]?.id ?? null);
  useEffect(() => {
    if (
      fresh &&
      !list.isFetching &&
      selectedId !== null &&
      !campaigns.some(c => c.id === selectedId)
    )
      setSelectedId(null);
  }, [fresh, list.isFetching, list.data, selectedId]);
  function refresh() {
    if (joining) return;
    setRefreshVersion(version => version + 1);
    void list.refetch();
  }
  return (
    <div className="portal-page portal-v2-page mx-auto min-w-0 max-w-7xl space-y-5">
      <header className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <Link
            href="/academy/actions"
            className="text-sm font-semibold text-primary underline"
          >
            Back to Academy Actions
          </Link>
          <h1 className="mt-3 text-2xl font-bold tracking-tight">
            Academy campaigns
          </h1>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            Choose a campaign, build your business and see your progress.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          className={`${buttonClass} self-start sm:self-auto`}
          onClick={refresh}
          disabled={list.isFetching || joining}
        >
          {list.isFetching ? "Refreshing…" : "Refresh"}
        </Button>
      </header>
      {!canJoin && (
        <p
          role="status"
          className="rounded-xl bg-secondary p-4 text-sm leading-6"
        >
          Viewing only. You can inspect this agent's campaigns, actions,
          progress and leaderboard. The agent must sign in to their own account
          to join.
        </p>
      )}
      {list.error && (
        <ErrorNotice
          message={`Campaign list unavailable: ${list.error.message}. Use Refresh to try again.`}
        />
      )}
      {!list.error && (list.isLoading || !list.isFetchedAfterMount) && (
        <Loading />
      )}
      {fresh && (
        <section aria-label="Published campaigns" className="min-w-0">
          {campaigns.length ? (
            <div className="flex min-w-0 flex-wrap gap-2">
              {campaigns.map(campaign => (
                <Button
                  key={campaign.id}
                  type="button"
                  variant={currentId === campaign.id ? "default" : "outline"}
                  className={buttonClass}
                  aria-pressed={currentId === campaign.id}
                  disabled={joining}
                  onClick={() => setSelectedId(campaign.id)}
                >
                  View {campaign.title}
                </Button>
              ))}
            </div>
          ) : (
            <p
              className={`${panelClass} border-dashed text-sm text-muted-foreground`}
            >
              No published campaigns are available yet. Check back later.
            </p>
          )}
        </section>
      )}
      {fresh && safeId(currentId) && (
        <section aria-label="Selected campaign" className="min-w-0">
          <AgentCampaignDetail
            key={`${currentId}:${refreshVersion}`}
            campaignId={currentId}
            canJoin={canJoin}
            onBusyChange={setJoining}
            onChanged={() => {
              void list.refetch();
            }}
          />
        </section>
      )}
    </div>
  );
}
export default function AcademyCampaigns() {
  const auth = useAuth();
  const { locked } = usePortalSessionLock();
  const { isAgentView } = useViewMode();
  let impersonationHint = false;
  if (typeof document !== "undefined")
    impersonationHint = document.cookie
      .split(";")
      .some(cookie => cookie.trim() === "is_impersonating=1");
  const preview = isAgentView || impersonationHint;
  const allowed =
    !locked &&
    !auth.loading &&
    !auth.error &&
    permittedCampaignReader(auth.user);
  if (auth.loading) return <Loading>Checking your campaign access…</Loading>;
  if (!allowed) return <PermissionNotice />;
  return (
    <AgentCampaignWorkspace
      key={actorKey(auth.user, preview)}
      canJoin={permittedActor(auth.user, false, preview)}
    />
  );
}
