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
  CampaignFacts,
  CampaignLeaderboard,
  CampaignList,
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
      <CampaignFacts campaign={campaign} maximumPoints={maximumPoints} />
      <p className="rounded-xl bg-secondary p-4 text-sm leading-6">
        Joining puts your name and campaign points on this campaign leaderboard.
        Joining earns no points. Points follow the existing Momentum rules,
        including configured limits; potential rewards are not guaranteed.
      </p>
      <TaskNotice task={task} />
      {joined ? (
        <section
          aria-label="Your campaign progress"
          className="min-w-0 rounded-xl border bg-secondary/40 p-4"
        >
          <h3 className="text-lg font-bold">You have joined</h3>
          <dl className="mt-3 grid min-w-0 grid-cols-2 gap-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-muted-foreground">Your completed actions</dt>
              <dd className="font-semibold">
                {campaign.completedCount} / {campaign.actionCount}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Your campaign points</dt>
              <dd className="font-semibold">{campaign.points}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Your rank</dt>
              <dd className="font-semibold">
                {campaign.myRank ?? "Not ranked yet"}
              </dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">
            Only awarded campaign points appear here. Actions awaiting staff
            review do not earn staff-approval points until approved.
          </p>
          <Link
            href="/academy/actions"
            className="mt-3 inline-block max-w-full break-words text-sm font-semibold text-primary underline"
          >
            Open your Academy Actions
          </Link>
        </section>
      ) : (
        <section aria-label="Join campaign" className="min-w-0 space-y-3">
          <p className="text-sm text-muted-foreground">
            Choose to join this campaign to receive its actions. Nobody is
            automatically enrolled.
          </p>
          <Button
            type="button"
            className={buttonClass}
            disabled={!canJoin || closed || refreshing || task.busy}
            onClick={joinCampaign}
          >
            {join.isPending
              ? "Joining…"
              : closed
                ? "Campaign closed"
                : "Join campaign"}
          </Button>
          {closed && (
            <p className="text-sm text-muted-foreground">
              The inclusive UK end date has passed. This campaign is closed to
              joining and submitting.
            </p>
          )}
        </section>
      )}
      <CampaignActions campaign={{ ...campaign, joined }} />
      <CampaignLeaderboard campaign={campaign} />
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
    ? (list.data ?? []).filter(campaign => campaign.status === "published")
    : [];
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
    <div className="portal-page portal-v2-page mx-auto min-w-0 max-w-7xl space-y-6">
      <header className={`${panelClass} portal-page-header`}>
        <Link
          href="/academy/actions"
          className="text-sm font-semibold text-primary underline"
        >
          Back to Academy Actions
        </Link>
        <div className="portal-action-row mt-4 flex min-w-0 flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-primary">
              Academy campaigns
            </p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight">
              Choose your next challenge.
            </h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">
              Discover published campaigns and choose which to join. Complete
              actions through your existing Academy Actions workspace. Campaign
              points are separate from monthly and community leaderboards.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            className={buttonClass}
            onClick={refresh}
            disabled={list.isFetching || joining}
          >
            {list.isFetching ? "Refreshing…" : "Refresh"}
          </Button>
        </div>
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
      <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        <section aria-label="Published campaigns" className={panelClass}>
          <h2 className="mb-4 text-xl font-bold">Available campaigns</h2>
          {fresh && (
            <CampaignList
              campaigns={campaigns}
              selectedId={selectedId}
              disabled={joining}
              select={setSelectedId}
            />
          )}
        </section>
        <section aria-label="Selected campaign" className={panelClass}>
          {fresh &&
          safeId(selectedId) &&
          campaigns.some(c => c.id === selectedId) ? (
            <AgentCampaignDetail
              key={`${selectedId}:${refreshVersion}`}
              campaignId={selectedId}
              canJoin={canJoin}
              onBusyChange={setJoining}
              onChanged={() => {
                void list.refetch();
              }}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Select a campaign to see the actions, potential rewards and
              leaderboard before joining.
            </p>
          )}
        </section>
      </div>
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
