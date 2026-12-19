import { useEffect, useId, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePortalSessionLock } from "@/contexts/PortalSessionContext";
import { trpc } from "@/lib/trpc";
import type {
  AcademyActionSubmission as Submission,
  AcademyActionSubmissionsCursor as Cursor,
  AcademyActionSubmissionsOutput as SubmissionPage,
} from "@shared/academy-action-submissions";
import {
  actorKey,
  permittedActor,
  queryOptions,
} from "@/components/academy-campaigns/CampaignUI";

type Status = "all" | "review" | "completed" | "needs_revision" | "submitted";
type Filters = { query: string; campaignId: string; status: Status };
const emptyFilters: Filters = { query: "", campaignId: "", status: "all" };
const statusLabels: Record<string, string> = {
  assigned: "Assigned",
  review: "Awaiting review",
  completed: "Completed",
  needs_revision: "Changes requested",
  submitted: "Submitted",
};
const buttonClass =
  "min-h-10 min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-semibold whitespace-normal break-words disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2";
const fieldClass =
  "mt-1.5 min-h-10 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-sm";
const textClass = "whitespace-pre-wrap break-words [overflow-wrap:anywhere]";

/** Cache ownership is local, never a client-supplied identity/authority input. */
function ownedQueryOptions(owner: string) {
  return {
    ...queryOptions,
    refetchOnMount: false as const,
    staleTime: Infinity,
    gcTime: 0,
    placeholderData: undefined,
    queryKeyHashFn: (key: readonly unknown[]) => JSON.stringify([owner, key]),
    trpc: { abortOnUnmount: true },
  };
}
function safeEvidenceUrl(value: string | null) {
  if (!value) return null;
  const candidate = value.trim();
  if (
    !/^https?:\/\//i.test(candidate) ||
    /[\u0000-\u001f\u007f]/.test(candidate)
  )
    return null;
  try {
    const url = new URL(candidate);
    return ["http:", "https:"].includes(url.protocol) &&
      !!url.hostname &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
function ukDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Date unavailable"
    : `${new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/London",
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }).format(date)} (UK)`;
}
function Evidence({ assignment }: { assignment: Submission["assignment"] }) {
  const link = safeEvidenceUrl(assignment.evidenceUrl);
  const file = safeEvidenceUrl(assignment.evidenceFileUrl);
  return (
    <>
      <div>
        <h4 className="font-semibold">Submission note</h4>
        <p className={`mt-1 ${textClass}`}>
          {assignment.completionNote || "No submission note recorded."}
        </p>
      </div>
      <div className="flex min-w-0 flex-wrap gap-2">
        {link && (
          <a
            className={buttonClass}
            href={link}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open evidence link
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
        {file && (
          <a
            className={`${buttonClass} [overflow-wrap:anywhere]`}
            href={file}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open evidence file
            {assignment.evidenceFileName
              ? `: ${assignment.evidenceFileName}`
              : ""}
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
        {!assignment.evidenceUrl && !assignment.evidenceFileUrl && (
          <p>No evidence link or file recorded.</p>
        )}
        {((assignment.evidenceUrl && !link) ||
          (assignment.evidenceFileUrl && !file)) && (
          <p className={textClass}>
            An evidence URL is unavailable because it is not a safe HTTP(S)
            link.
          </p>
        )}
      </div>
      <div>
        <h4 className="font-semibold">Recorded reviewer feedback</h4>
        <p className={`mt-1 ${textClass}`}>
          {assignment.reviewerFeedback || "No reviewer feedback recorded."}
        </p>
      </div>
      {assignment.completedAt && (
        <p>Completion recorded: {ukDate(assignment.completedAt)}</p>
      )}
    </>
  );
}
function SubmissionList({
  owner,
  filters,
}: {
  owner: string;
  filters: Filters;
}) {
  const id = useId();
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [accepted, setAccepted] = useState<SubmissionPage | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const result = trpc.agentDevelopment.admin.actionSubmissions.useQuery(
    {
      query: filters.query.trim() || undefined,
      campaignId: filters.campaignId ? Number(filters.campaignId) : undefined,
      status: filters.status === "all" ? undefined : filters.status,
      cursor: cursor ?? undefined,
      limit: 25,
    },
    ownedQueryOptions(owner)
  );
  const fresh =
    result.isFetchedAfterMount &&
    !result.isFetching &&
    !result.error &&
    !result.isPlaceholderData;
  useEffect(() => {
    if (!fresh || !result.data) return;
    const page: SubmissionPage = result.data;
    setAccepted(previous => {
      const items = cursor
        ? [...(previous?.items ?? []), ...page.items]
        : page.items;
      const seen = new Set<number>();
      return {
        items: items.filter(item => {
          if (seen.has(item.assignment.id)) return false;
          seen.add(item.assignment.id);
          return true;
        }),
        nextCursor: page.nextCursor,
      };
    });
  }, [fresh, result.data, cursor]);
  useEffect(() => {
    if (result.error) {
      setExpanded(null);
      setAccepted(null);
    }
  }, [result.error]);

  if (result.error)
    return (
      <p
        role="alert"
        className="rounded-xl border border-destructive/30 bg-background p-4 text-sm break-words"
      >
        Submissions could not be loaded. {result.error.message} Use Refresh to
        try again; no automatic retry was made.
      </p>
    );
  if (!accepted)
    return (
      <p role="status" className="py-4 text-sm">
        Loading submissions…
      </p>
    );
  return (
    <div className="min-w-0 space-y-3" aria-busy={result.isFetching}>
      {!accepted.items.length ? (
        <p
          role="status"
          className="rounded-xl border border-dashed bg-background p-4 text-sm"
        >
          No submissions match these filters.
        </p>
      ) : (
        <ul
          aria-label="Action submissions across all agents"
          className="min-w-0 space-y-3"
        >
          {accepted.items.map(item => {
            const open = expanded === item.assignment.id;
            const detailsId = `${id}-submission-${item.assignment.id}`;
            return (
              <li
                key={item.assignment.id}
                className="min-w-0 max-w-full rounded-xl border bg-background p-4 [overflow-wrap:anywhere]"
              >
                <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <p className="break-words text-sm font-semibold">
                      {item.agent.name || "Unnamed agent"}
                    </p>
                    <h3 className="break-words font-bold">{item.plan.title}</h3>
                    <p className="break-words text-sm text-muted-foreground">
                      {item.campaign?.title || "Standalone action"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Submitted: {ukDate(item.assignment.submittedAt)}
                    </p>
                  </div>
                  <span className="max-w-full self-start rounded-full bg-secondary px-2.5 py-1 text-xs font-semibold break-words">
                    {statusLabels[item.assignment.status] ??
                      item.assignment.status.replaceAll("_", " ")}
                  </span>
                </div>
                <button
                  type="button"
                  className={`mt-3 ${buttonClass}`}
                  aria-expanded={open}
                  aria-controls={detailsId}
                  aria-label={`${open ? "Hide" : "View"} submission by ${item.agent.name || "Unnamed agent"}: ${item.plan.title}`}
                  onClick={() => setExpanded(open ? null : item.assignment.id)}
                >
                  {open ? "Hide submission" : "View submission"}
                </button>
                {open && (
                  <section
                    id={detailsId}
                    aria-label={`Submission by ${item.agent.name || "Unnamed agent"}: ${item.plan.title}`}
                    className="mt-4 min-w-0 space-y-4 border-t pt-4 text-sm"
                  >
                    <div>
                      <h4 className="font-semibold">Full action brief</h4>
                      <p className={`mt-1 ${textClass}`}>
                        {item.plan.instructions || "No action brief recorded."}
                      </p>
                    </div>
                    <Evidence assignment={item.assignment} />
                  </section>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {accepted.nextCursor && (
        <button
          type="button"
          className={buttonClass}
          disabled={result.isFetching || !fresh}
          onClick={() => {
            if (!result.isFetching && fresh) setCursor(accepted.nextCursor);
          }}
        >
          {result.isFetching ? "Loading more…" : "Load more"}
        </button>
      )}
    </div>
  );
}
function SubmissionsWorkspace({ actor }: { actor: string }) {
  const instance = useId();
  const controlsId = useId();
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [refresh, setRefresh] = useState(0);
  const campaignOwner = JSON.stringify([actor, instance, refresh]);
  const listOwner = JSON.stringify([actor, instance, filters, refresh]);
  const campaigns = trpc.academyCampaigns.listAdmin.useQuery(
    undefined,
    ownedQueryOptions(campaignOwner)
  );
  const campaignsFresh =
    campaigns.isFetchedAfterMount &&
    !campaigns.error &&
    !campaigns.isPlaceholderData;
  return (
    <section
      aria-labelledby={`${controlsId}-heading`}
      className="portal-panel w-full min-w-0 max-w-full rounded-2xl border p-4 shadow-sm sm:p-6"
      style={{ backgroundColor: "#eef8f6" }}
    >
      <h2 id={`${controlsId}-heading`} className="text-2xl font-bold">
        Submissions
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Browse the latest action submissions from all agents and view their
        evidence here.
      </p>
      <div className="mt-5 grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <label
          htmlFor={`${controlsId}-search`}
          className="min-w-0 text-sm font-medium"
        >
          Search agent name or action title
          <input
            id={`${controlsId}-search`}
            type="search"
            className={fieldClass}
            value={filters.query}
            maxLength={160}
            placeholder="Name or action title"
            onChange={event =>
              setFilters(previous => ({
                ...previous,
                query: event.target.value,
              }))
            }
          />
        </label>
        <label
          htmlFor={`${controlsId}-campaign`}
          className="min-w-0 text-sm font-medium"
        >
          Campaign
          <select
            id={`${controlsId}-campaign`}
            className={fieldClass}
            value={filters.campaignId}
            disabled={!campaignsFresh}
            onChange={event =>
              setFilters(previous => ({
                ...previous,
                campaignId: event.target.value,
              }))
            }
          >
            <option value="">All campaigns</option>
            {campaignsFresh &&
              campaigns.data?.map(campaign => (
                <option key={campaign.id} value={campaign.id}>
                  {campaign.title}
                </option>
              ))}
          </select>
        </label>
        <label
          htmlFor={`${controlsId}-status`}
          className="min-w-0 text-sm font-medium"
        >
          Status
          <select
            id={`${controlsId}-status`}
            className={fieldClass}
            value={filters.status}
            onChange={event =>
              setFilters(previous => ({
                ...previous,
                status: event.target.value as Status,
              }))
            }
          >
            <option value="all">All submissions</option>
            <option value="review">Awaiting review</option>
            <option value="completed">Completed</option>
            <option value="needs_revision">Changes requested</option>
            <option value="submitted">Submitted</option>
          </select>
        </label>
      </div>
      <div className="my-4 flex min-w-0 flex-wrap gap-2">
        <button
          type="button"
          className={buttonClass}
          onClick={() => setFilters(emptyFilters)}
        >
          Clear filters
        </button>
        <button
          type="button"
          className={buttonClass}
          onClick={() => setRefresh(value => value + 1)}
        >
          Refresh
        </button>
      </div>
      {campaigns.error && (
        <p role="alert" className="mb-4 break-words text-sm">
          Campaign filter could not be loaded. Use Refresh to try again.
        </p>
      )}
      {!campaigns.error && !campaignsFresh && (
        <p role="status" className="mb-4 text-sm">
          Loading campaign filter…
        </p>
      )}
      <SubmissionList key={listOwner} owner={listOwner} filters={filters} />
    </section>
  );
}

/** Read-only central tab; no route, per-agent query, or review/completion mutation. */
export function AcademyActionSubmissions() {
  const { user, loading, error } = useAuth();
  const session = usePortalSessionLock();
  const impersonating =
    typeof document !== "undefined" &&
    document.cookie
      .split(";")
      .some(cookie => /^is_impersonating=(1|true)$/.test(cookie.trim()));
  const allowed =
    !loading &&
    !error &&
    !session.locked &&
    !impersonating &&
    permittedActor(user, true);
  if (!allowed)
    return (
      <section
        aria-label="Submissions unavailable"
        className="portal-panel w-full min-w-0 rounded-2xl border p-4 sm:p-6"
        style={{ backgroundColor: "#eef8f6" }}
      >
        <h2 className="text-2xl font-bold">Submissions</h2>
        <p role="status" className="mt-2 text-sm">
          {loading
            ? "Checking submissions access…"
            : "Submissions require your own active full admin or super admin account with an unlocked session."}
        </p>
      </section>
    );
  const actor = actorKey(user);
  return <SubmissionsWorkspace key={actor} actor={actor} />;
}
export default AcademyActionSubmissions;
