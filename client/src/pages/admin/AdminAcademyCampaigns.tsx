import { useEffect, useState, type FormEvent } from "react";
import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { trpc } from "@/lib/trpc";
import { AcademyWorkspaceNav } from "@/components/AcademyWorkspaceNav";
import { Button } from "@/components/ui/button";
import {
  isCampaignDate,
  type CampaignDetail,
  type CampaignSaveInput,
} from "@shared/academy-campaigns";
import { CampaignCsvImport } from "@/components/academy-campaigns/CampaignCsvImport";
import {
  actorKey,
  buttonClass,
  CampaignActions,
  CampaignFacts,
  CampaignLeaderboard,
  CampaignList,
  ErrorNotice,
  inputClass,
  Loading,
  panelClass,
  PermissionNotice,
  permittedActor,
  queryOptions,
  safeId,
  TaskNotice,
  useCampaignTask,
} from "@/components/academy-campaigns/CampaignUI";

const blank: CampaignSaveInput = {
  title: "",
  description: "",
  startDate: "",
  endDate: "",
};
function validDraft(draft: CampaignSaveInput) {
  return (
    !!draft.title.trim() &&
    isCampaignDate(draft.startDate) &&
    isCampaignDate(draft.endDate) &&
    draft.startDate <= draft.endDate
  );
}
function DraftFields({
  draft,
  update,
  disabled,
}: {
  draft: CampaignSaveInput;
  update: (draft: CampaignSaveInput) => void;
  disabled: boolean;
}) {
  const prefix = draft.id ? `edit-campaign-${draft.id}` : "new-campaign";
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4">
      <div>
        <label htmlFor={`${prefix}-title`} className="text-sm font-medium">
          Campaign title
        </label>
        <input
          id={`${prefix}-title`}
          className={inputClass}
          required
          maxLength={200}
          value={draft.title}
          onChange={e => update({ ...draft, title: e.target.value })}
        />
      </div>
      <div>
        <label
          htmlFor={`${prefix}-description`}
          className="text-sm font-medium"
        >
          Description
        </label>
        <textarea
          id={`${prefix}-description`}
          className={inputClass}
          rows={4}
          maxLength={10000}
          value={draft.description}
          onChange={e => update({ ...draft, description: e.target.value })}
        />
      </div>
      <div className="portal-form-grid grid min-w-0 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={`${prefix}-start`} className="text-sm font-medium">
            Start date (UK)
          </label>
          <input
            id={`${prefix}-start`}
            className={inputClass}
            type="date"
            required
            min="1970-01-01"
            max="2037-12-31"
            value={draft.startDate}
            onChange={e => update({ ...draft, startDate: e.target.value })}
          />
        </div>
        <div>
          <label htmlFor={`${prefix}-end`} className="text-sm font-medium">
            End date (UK, inclusive)
          </label>
          <input
            id={`${prefix}-end`}
            className={inputClass}
            type="date"
            required
            min={draft.startDate || "1970-01-01"}
            max="2037-12-31"
            value={draft.endDate}
            onChange={e => update({ ...draft, endDate: e.target.value })}
          />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Use YYYY-MM-DD dates. The campaign remains open through its end date in
        London time.
      </p>
      {draft.startDate && draft.endDate && draft.startDate > draft.endDate && (
        <ErrorNotice message="End date must be on or after the start date." />
      )}
    </fieldset>
  );
}

function AdminCampaignDetail({
  campaignId,
  onChanged,
  onWritingChange,
}: {
  campaignId: number;
  onChanged: () => void;
  onWritingChange: (busy: boolean) => void;
}) {
  const query = trpc.academyCampaigns.getAdmin.useQuery(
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
  if (!query.data || query.data.id !== campaignId)
    return (
      <p role="status">
        This campaign is no longer available. Refresh the campaign list.
      </p>
    );
  return (
    <AdminDetailEditor
      campaign={query.data}
      onWritingChange={onWritingChange}
      refreshing={query.isFetching}
      onChanged={() => {
        onChanged();
        void query.refetch();
      }}
    />
  );
}
function AdminDetailEditor({
  campaign,
  refreshing,
  onChanged,
  onWritingChange,
}: {
  onWritingChange: (busy: boolean) => void;
  campaign: CampaignDetail;
  refreshing: boolean;
  onChanged: () => void;
}) {
  const [draft, setDraft] = useState<CampaignSaveInput>({
    id: campaign.id,
    title: campaign.title,
    description: campaign.description,
    startDate: campaign.startDate,
    endDate: campaign.endDate,
  });
  const [csvBusy, setCsvBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [confirmedStatus, setConfirmedStatus] = useState<
    "published" | "archived" | null
  >(null);
  const task = useCampaignTask();
  useEffect(() => {
    onWritingChange(task.busy || importing);
    return () => onWritingChange(false);
  }, [task.busy, importing, onWritingChange]);
  const save = trpc.academyCampaigns.save.useMutation({ retry: false });
  const publish = trpc.academyCampaigns.publish.useMutation({ retry: false });
  const archive = trpc.academyCampaigns.archive.useMutation({ retry: false });
  const status: CampaignDetail["status"] =
    campaign.status === "archived" || confirmedStatus === "archived"
      ? "archived"
      : (confirmedStatus ?? campaign.status);
  const currentCampaign = { ...campaign, status };
  const busy = task.busy || csvBusy || refreshing;
  const dirty =
    draft.title !== campaign.title ||
    draft.description !== campaign.description ||
    draft.startDate !== campaign.startDate ||
    draft.endDate !== campaign.endDate;
  function saveDraft(event: FormEvent) {
    event.preventDefault();
    if (busy || status !== "draft" || !validDraft(draft)) return;
    void task.run(
      () =>
        save.mutateAsync({
          ...draft,
          title: draft.title.trim(),
          description: draft.description.trim(),
        }),
      () => {
        task.setMessage("Draft changes saved.");
        onChanged();
      }
    );
  }
  function publishCampaign() {
    if (busy || dirty || status !== "draft" || campaign.actionCount < 1) return;
    if (
      !window.confirm(
        "Publish this campaign? Published campaigns cannot be edited or imported into. Agents can choose to join; nobody will be enrolled automatically."
      )
    )
      return;
    void task.run(
      () => publish.mutateAsync({ campaignId: campaign.id }),
      () => {
        setConfirmedStatus("published");
        task.setMessage(
          "Campaign publication confirmed. Agents can choose to join; nobody was enrolled automatically."
        );
        onChanged();
      }
    );
  }
  function archiveCampaign() {
    if (busy || status === "archived") return;
    if (
      !window.confirm(
        "Archive this campaign? Joining and submitting will be disabled. Existing records and points will be retained."
      )
    )
      return;
    void task.run(
      () => archive.mutateAsync({ campaignId: campaign.id }),
      () => {
        setConfirmedStatus("archived");
        task.setMessage(
          "Campaign archive confirmed. Records and points are retained."
        );
        onChanged();
      }
    );
  }
  return (
    <div className="min-w-0 space-y-6">
      <CampaignFacts campaign={currentCampaign} />
      <TaskNotice task={task} />
      {status === "draft" ? (
        <>
          <form
            aria-label="Edit draft campaign"
            onSubmit={saveDraft}
            className="min-w-0 space-y-4"
          >
            <h3 className="text-lg font-bold">Edit draft</h3>
            <DraftFields draft={draft} update={setDraft} disabled={busy} />
            <Button
              type="submit"
              className={buttonClass}
              disabled={busy || !validDraft(draft) || !dirty}
            >
              {save.isPending ? "Saving changes…" : "Save draft changes"}
            </Button>
          </form>
          <CampaignCsvImport
            key={campaign.id}
            campaign={currentCampaign}
            disabled={task.busy || refreshing || dirty}
            onBusyChange={setCsvBusy}
            onImportingChange={setImporting}
            onImported={onChanged}
          />
          {dirty && (
            <p className="text-sm text-muted-foreground">
              Save draft changes before importing or publishing.
            </p>
          )}
        </>
      ) : (
        <p className="rounded-xl bg-secondary p-4 text-sm">
          {status === "published"
            ? "Published campaigns are frozen. Editing and importing are disabled."
            : "Archived campaigns retain their records. Joining and submitting are disabled."}
        </p>
      )}
      <div className="portal-action-row flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center">
        {status === "draft" && (
          <Button
            type="button"
            className={buttonClass}
            onClick={publishCampaign}
            disabled={busy || dirty || campaign.actionCount < 1}
          >
            {publish.isPending ? "Publishing…" : "Publish campaign"}
          </Button>
        )}
        {status !== "archived" && (
          <Button
            type="button"
            variant="outline"
            className={buttonClass}
            disabled={busy}
            onClick={archiveCampaign}
          >
            {archive.isPending ? "Archiving…" : "Archive campaign"}
          </Button>
        )}
      </div>
      {status === "draft" && campaign.actionCount < 1 && (
        <p className="text-sm text-muted-foreground">
          Import at least one action before publishing.
        </p>
      )}
      <CampaignActions campaign={currentCampaign} admin />
      <Link
        href="/admin/academy/actions"
        className="inline-block max-w-full break-words text-sm font-semibold text-primary underline"
      >
        Review pending staff approvals in Academy Actions
      </Link>
      <CampaignLeaderboard campaign={currentCampaign} />
    </div>
  );
}

function AdminCampaignWorkspace() {
  const list = trpc.academyCampaigns.listAdmin.useQuery(
    undefined,
    queryOptions
  );
  const save = trpc.academyCampaigns.save.useMutation({ retry: false });
  const task = useCampaignTask();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<CampaignSaveInput>(blank);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [writing, setWriting] = useState(false);
  const fresh = list.isFetchedAfterMount && !list.error;
  const campaigns = fresh ? (list.data ?? []) : [];
  useEffect(() => {
    if (
      fresh &&
      !list.isFetching &&
      selectedId !== null &&
      !campaigns.some(c => c.id === selectedId)
    ) {
      setSelectedId(null);
      task.clear();
    }
  }, [fresh, list.isFetching, list.data, selectedId]);
  function createCampaign(event: FormEvent) {
    event.preventDefault();
    if (task.busy || writing || !fresh || list.isFetching || !validDraft(draft))
      return;
    void task.run(
      () =>
        save.mutateAsync({
          ...draft,
          title: draft.title.trim(),
          description: draft.description.trim(),
        }),
      result => {
        setDraft(blank);
        task.setMessage(
          `Campaign draft saved (reference ${result.id}). Select it from the refreshed list. No actions were published and no agents were enrolled.`
        );
        void list.refetch();
      }
    );
  }
  function refresh() {
    if (writing) return;
    task.clear();
    setRefreshVersion(version => version + 1);
    void list.refetch();
  }
  return (
    <div className="portal-page portal-v2-page mx-auto min-w-0 max-w-7xl space-y-6">
      <header className={`${panelClass} portal-page-header`}>
        <Link
          href="/admin/academy/actions"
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
              Build an opt-in challenge.
            </h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">
              Create a draft, preview and import actions, then publish when
              ready. Agents choose whether to join.
            </p>
          </div>
          <Button
            className={buttonClass}
            type="button"
            variant="outline"
            disabled={task.busy || writing || list.isFetching}
            onClick={refresh}
          >
            {list.isFetching ? "Refreshing…" : "Refresh"}
          </Button>
        </div>
      </header>
      <AcademyWorkspaceNav active="campaigns" />
      <TaskNotice task={task} />
      {list.error && (
        <ErrorNotice
          message={`Campaign list unavailable: ${list.error.message}. Use Refresh to try again.`}
        />
      )}
      {!list.error && (list.isLoading || !list.isFetchedAfterMount) && (
        <Loading />
      )}
      <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        <aside className="min-w-0 space-y-6">
          <section className={panelClass} aria-label="Campaign list">
            <h2 className="mb-4 text-xl font-bold">Campaigns</h2>
            {fresh && (
              <CampaignList
                disabled={writing || task.busy}
                campaigns={campaigns}
                selectedId={selectedId}
                select={id => {
                  setSelectedId(id);
                  task.clear();
                }}
                admin
              />
            )}
          </section>
          <section className={panelClass}>
            <h2 className="text-xl font-bold">Create campaign</h2>
            <form
              aria-label="Create campaign"
              className="mt-4 min-w-0 space-y-4"
              onSubmit={createCampaign}
            >
              <DraftFields
                draft={draft}
                update={setDraft}
                disabled={task.busy || writing || !fresh || list.isFetching}
              />
              <Button
                type="submit"
                className={`w-full ${buttonClass}`}
                disabled={
                  task.busy ||
                  writing ||
                  !fresh ||
                  list.isFetching ||
                  !validDraft(draft)
                }
              >
                {save.isPending ? "Saving draft…" : "Save draft"}
              </Button>
            </form>
          </section>
        </aside>
        <section className={panelClass} aria-label="Selected campaign">
          {fresh &&
          safeId(selectedId) &&
          campaigns.some(c => c.id === selectedId) ? (
            <AdminCampaignDetail
              key={`${selectedId}:${refreshVersion}`}
              campaignId={selectedId}
              onWritingChange={setWriting}
              onChanged={() => {
                void list.refetch();
              }}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Select a campaign to see its actions and leaderboard.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
export default function AdminAcademyCampaigns() {
  const auth = useAuth();
  const { locked } = usePortalSessionLock();
  const allowed =
    !locked && !auth.loading && !auth.error && permittedActor(auth.user, true);
  if (auth.loading) return <Loading>Checking your campaign access…</Loading>;
  if (!allowed) return <PermissionNotice admin />;
  return <AdminCampaignWorkspace key={actorKey(auth.user)} />;
}
