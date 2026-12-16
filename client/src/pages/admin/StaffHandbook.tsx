import React, { useEffect, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { BookOpen, MessageSquarePlus, Plus, Search } from "lucide-react";
import {
  canUseStaffHandbook,
  STAFF_HANDBOOK_CATEGORIES,
  KNOWLEDGE_REQUEST_STATUSES,
  KNOWLEDGE_REQUEST_STATUS_LABELS,
  type KnowledgeRequestStatus,
} from "@shared/staff-handbook";
import { ArticlePanel } from "./StaffHandbookArticle";
import { ReportKnowledge, RequestPanel } from "./StaffHandbookRequests";
import { StaffHandbookImport } from "./StaffHandbookImport";
import { StaffHandbookExport } from "./StaffHandbookExport";
import {
  controlClass,
  panelClass,
  Field,
  Feedback,
  Pagination,
  QueryState,
  dateLabel,
  type HandbookOverview,
  type HandbookBrowseItem,
  type RequestDto,
  HandbookAccessBoundary,
  HandbookAccessDenied,
  useHandbookAccessGuard,
  isHandbookAuthorityError,
  staffHandbookQueryKey,
  isHandbookMutationKey,
} from "./StaffHandbookComponents";
const staffQueryKey = staffHandbookQueryKey;
function positiveId(value: string | null) {
  return value &&
    /^[1-9]\d*$/.test(value) &&
    Number.isSafeInteger(Number(value)) &&
    Number(value) <= 2147483647
    ? Number(value)
    : null;
}
type View = "all" | "published" | "drafts" | "archived";
const guideStateLabels: Record<HandbookBrowseItem["state"], string> = {
  draft: "Draft",
  in_review: "In review",
  published: "Published",
  changes: "Unpublished changes",
  archived: "Archived",
};

export default function StaffHandbook() {
  const { user, loading, error } = useAuth();
  const cache = useQueryClient();
  const allowed =
    !loading && !isHandbookAuthorityError(error) && canUseStaffHandbook(user);
  const identity = allowed && user ? `${user.id}:${user.role}` : null;
  const [safeIdentity, setSafeIdentity] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setSafeIdentity(null);
    // Cache must not bridge logout, denied role, or a changed staff identity.
    void cache.cancelQueries({ queryKey: staffQueryKey }).then(() => {
      cache.removeQueries({ queryKey: staffQueryKey });
      for (const mutation of cache.getMutationCache().getAll()) {
        if (isHandbookMutationKey(mutation.options.mutationKey))
          cache.getMutationCache().remove(mutation);
      }
      if (active) setSafeIdentity(identity);
    });
    return () => {
      active = false;
      void cache.cancelQueries({ queryKey: staffQueryKey });
      cache.removeQueries({ queryKey: staffQueryKey });
    };
  }, [identity, cache]);
  if (loading || (allowed && safeIdentity !== identity))
    return <Feedback message="Checking staff handbook access…" />;
  if (!allowed || !user)
    return (
      <Feedback
        error
        message="Staff handbook access is restricted to active, eligible internal administrators. No handbook or request data has been loaded."
      />
    );
  return (
    <HandbookAccessBoundary key={identity!}>
      <HandbookWorkspace userId={user.id} />
    </HandbookAccessBoundary>
  );
}
function HandbookWorkspace({ userId }: { userId: number }) {
  const [, navigate] = useLocation();
  const searchParams = new URLSearchParams(useSearch());
  const tab = searchParams.get("tab") === "requests" ? "requests" : "handbook";
  const articleId = positiveId(searchParams.get("article"));
  const requestId = positiveId(searchParams.get("request"));
  const [newArticle, setNewArticle] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [remount, setRemount] = useState(0);
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const guideSearchRef = useRef<HTMLInputElement | null>(null);
  const [focusGuideSearch, setFocusGuideSearch] = useState(false);
  const [category, setCategory] = useState("");
  const [view, setView] = useState<View>("all");
  const [status, setStatus] = useState<"all" | "open" | KnowledgeRequestStatus>(
    "all"
  );
  const [assignee, setAssignee] = useState("");
  const [page, setPage] = useState(1);
  // Overview remains an authorized metadata source for categories and staff,
  // not a dashboard or a prerequisite for rendering the guide list.
  const overview = trpc.staffHandbook.overview.useQuery(undefined, {
    enabled: true,
    placeholderData: undefined,
  });
  const browse = trpc.staffHandbook.browse.useQuery(
    {
      search: search || undefined,
      category: category || undefined,
      view,
      page,
    },
    { enabled: tab === "handbook", placeholderData: undefined }
  );
  const requests = trpc.staffHandbook.requests.useQuery(
    {
      search: search || undefined,
      category: category || undefined,
      status,
      ...(assignee === "unassigned"
        ? { assigneeId: null }
        : assignee
          ? { assigneeId: Number(assignee) }
          : {}),
      page,
    },
    { enabled: tab === "requests", placeholderData: undefined }
  );
  const { blocked } = useHandbookAccessGuard(
    overview.error,
    browse.error,
    requests.error
  );
  const overviewData: HandbookOverview | undefined = overview.data;
  const categories = Array.from(
    new Set([
      ...STAFF_HANDBOOK_CATEGORIES,
      ...(overview.isError ? [] : (overviewData?.categories ?? [])),
    ])
  );
  const staff = overview.isError ? [] : (overviewData?.staff ?? []);
  function route(
    nextTab: "handbook" | "requests",
    selected?: { article?: number; request?: number }
  ) {
    const params = new URLSearchParams({ tab: nextTab });
    if (selected?.article) params.set("article", String(selected.article));
    if (selected?.request) params.set("request", String(selected.request));
    navigate(`/admin/staff-handbook?${params.toString()}`);
  }
  function resetFilters() {
    setPage(1);
    setSearch("");
    setSearchInput("");
    setCategory("");
    setStatus("all");
    setAssignee("");
  }
  function changeTab(nextTab: "handbook" | "requests") {
    setReporting(false);
    setNewArticle(false);
    setImporting(false);
    setEditingId(null);
    resetFilters();
    setView("all");
    route(nextTab);
  }
  function startNewGuide() {
    // A saved draft must remain visible after closing, even when creation
    // started from Published, Archived, a search, or a later results page.
    resetFilters();
    setView("all");
    setEditingId(null);
    setNewArticle(true);
    setReporting(false);
    route("handbook");
  }
  function startReport() {
    resetFilters();
    setEditingId(null);
    setReporting(true);
    setNewArticle(false);
    route("requests");
  }
  function openArticle(id: number, edit = false) {
    setNewArticle(false);
    setReporting(false);
    setImporting(false);
    setEditingId(edit ? id : null);
    setRemount(previous => previous + 1);
    route("handbook", { article: id });
  }
  const selection =
    tab === "handbook"
      ? articleId !== null || newArticle
      : requestId !== null || reporting;
  const importPanel = importing && !selection && tab === "handbook";
  useEffect(() => {
    if (selection || tab !== "handbook") setImporting(false);
  }, [selection, tab]);
  useEffect(() => {
    if (
      !focusGuideSearch ||
      selection ||
      importPanel ||
      tab !== "handbook" ||
      blocked
    )
      return;
    guideSearchRef.current?.focus();
    guideSearchRef.current?.scrollIntoView?.({ block: "nearest" });
    setFocusGuideSearch(false);
  }, [focusGuideSearch, selection, importPanel, tab, blocked]);
  const data = tab === "handbook" ? browse.data : requests.data;
  const hasFilters = Boolean(
    search ||
      searchInput ||
      category ||
      (tab === "handbook" ? view !== "all" : status !== "all" || assignee)
  );
  function clearFilters() {
    resetFilters();
    setView("all");
  }
  if (blocked) return <HandbookAccessDenied />;
  return (
    <div className="portal-page mx-auto max-w-6xl space-y-4 p-1 sm:p-2" data-staff-handbook>
      <header className="min-w-0 portal-page-header flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            <BookOpen className="h-6 w-6 text-primary" aria-hidden="true" />
            Staff Handbook
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Shared instructions for JLT staff. Staff only — not visible to
            agents.
          </p>
        </div>
        {!importPanel && (
          <div className="min-w-0 portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
            <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
              type="button"
              size="sm"
              variant="outline"
              disabled={selection}
              onClick={startNewGuide}
            >
              <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
              New guide
            </Button>
            <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
              type="button"
              size="sm"
              variant="outline"
              disabled={selection}
              onClick={startReport}
            >
              <MessageSquarePlus className="mr-1 h-4 w-4" aria-hidden="true" />
              Report missing guidance
            </Button>
            {!selection && (
              <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  resetFilters();
                  setView("all");
                  setImporting(true);
                  route("handbook");
                }}
              >
                Import guides
              </Button>
            )}
          </div>
        )}
      </header>
      {!selection && !importPanel && (
        <nav aria-label="Handbook sections" className="portal-action-row flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
          <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
            type="button"
            size="sm"
            variant={tab === "handbook" ? "default" : "outline"}
            aria-current={tab === "handbook" ? "page" : undefined}
            onClick={() => changeTab("handbook")}
          >
            Guides
          </Button>
          <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
            type="button"
            size="sm"
            variant={tab === "requests" ? "default" : "outline"}
            aria-current={tab === "requests" ? "page" : undefined}
            onClick={() => changeTab("requests")}
          >
            Missing guidance
          </Button>
        </nav>
      )}
      {importPanel ? (
        <StaffHandbookImport
          userId={userId}
          onClose={() => setImporting(false)}
          onGuide={id => {
            resetFilters();
            setView("all");
            openArticle(id);
          }}
        />
      ) : tab === "handbook" && (articleId !== null || newArticle) ? (
        <ArticlePanel
          key={`${articleId ?? "new"}:${remount}`}
          id={newArticle ? "new" : articleId!}
          userId={userId}
          categories={categories}
          staff={staff}
          startEditing={newArticle || editingId === articleId}
          onSaved={id => openArticle(id, true)}
          onSearch={() => {
            setNewArticle(false);
            setEditingId(null);
            setFocusGuideSearch(true);
            route("handbook");
          }}
          onClose={() => {
            setNewArticle(false);
            setEditingId(null);
            route("handbook");
          }}
        />
      ) : tab === "requests" && reporting ? (
        <ReportKnowledge
          key="report"
          categories={categories}
          onCreated={id => {
            setReporting(false);
            route("requests", { request: id });
          }}
          onCancel={() => {
            setReporting(false);
            route("requests");
          }}
        />
      ) : tab === "requests" && requestId !== null ? (
        <RequestPanel
          key={`${requestId}:${remount}`}
          id={requestId}
          categories={categories}
          staff={staff}
          onGuide={(id, edit = false) => {
            resetFilters();
            setView("all");
            openArticle(id, edit);
          }}
          onReport={id => {
            setRemount(previous => previous + 1);
            route("requests", { request: id });
          }}
          onReload={() => setRemount(previous => previous + 1)}
          onClose={() => route("requests")}
        />
      ) : (
        <section className={`${panelClass} grid items-start gap-5 lg:grid-cols-[260px_minmax(0,1fr)]`} aria-label="Handbook working directory">
          <aside className="portal-v2-rail min-w-0 space-y-4" aria-label="Handbook search and filters">
          <div>
            <h2 className="font-semibold">
              {tab === "handbook" ? "Find a guide" : "Missing guidance"}
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              {tab === "handbook"
                ? "Published guides are ready to use. Drafts and unpublished changes are still being worked on."
                : "Report instructions you need, or see who's helping with an existing report."}
            </p>
          </div>
          <form
            role="search"
            aria-label={tab === "handbook" ? "Find a guide" : "Find a report"}
            onSubmit={e => {
              e.preventDefault();
              setSearch(searchInput.trim());
              setPage(1);
            }}
            className={
              tab === "handbook"
                ? "min-w-0 space-y-2 rounded-lg border border-primary/20 bg-primary/5 p-3"
                : "space-y-2"
            }
          >
            <div className="min-w-0 portal-action-row flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="min-w-0 flex-1">
                <Field
                  label={
                    tab === "handbook" ? "Search guides" : "Search reports"
                  }
                >
                  <input
                    ref={tab === "handbook" ? guideSearchRef : undefined}
                    type="search"
                    maxLength={200}
                    className={`${controlClass}${tab === "handbook" ? " h-11" : ""}`}
                    aria-describedby={
                      tab === "handbook"
                        ? "handbook-guide-search-help"
                        : undefined
                    }
                    value={searchInput}
                    onChange={e => setSearchInput(e.target.value)}
                    placeholder={
                      tab === "handbook"
                        ? "e.g. reimbursements, supplier payments, complaints"
                        : "Find a report"
                    }
                  />
                </Field>
              </div>
              <Button
                type="submit"
                size={tab === "handbook" ? "default" : "sm"}
                className={tab === "handbook" ? "sm:" : undefined}
              >
                <Search className="mr-1 h-4 w-4" aria-hidden="true" />
                Search
              </Button>
              {tab === "handbook" && (search || searchInput) && (
                <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setSearch("");
                    setSearchInput("");
                    setPage(1);
                    guideSearchRef.current?.focus();
                  }}
                >
                  Clear search
                </Button>
              )}
            </div>
            {tab === "handbook" && (
              <p
                id="handbook-guide-search-help"
                className="text-xs text-muted-foreground"
              >
                Search titles, summaries, tags and guide content. Enter a
                keyword, then press Search or Enter.
              </p>
            )}
          </form>
          <div className="min-w-0 portal-form-grid grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Category">
              <select
                className={controlClass}
                value={category}
                onChange={e => {
                  setCategory(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">All categories</option>
                {categories.map(c => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </Field>
            {tab === "handbook" && (
              <Field label="Guide view">
                <select
                  className={controlClass}
                  value={view}
                  onChange={e => {
                    setView(e.target.value as View);
                    setPage(1);
                  }}
                >
                  <option value="all">All active guides</option>
                  <option value="published">Published</option>
                  <option value="drafts">Drafts</option>
                  <option value="archived">Archived</option>
                </select>
              </Field>
            )}
          </div>
          {tab === "requests" && (
            <div className="portal-form-grid min-w-0 grid gap-3 sm:grid-cols-2">
              <Field label="Status">
                <select
                  className={controlClass}
                  value={status}
                  onChange={e => {
                    setStatus(e.target.value as typeof status);
                    setPage(1);
                  }}
                >
                  <option value="all">All statuses</option>
                  <option value="open">Open reports</option>
                  {KNOWLEDGE_REQUEST_STATUSES.map(s => (
                    <option key={s} value={s}>
                      {KNOWLEDGE_REQUEST_STATUS_LABELS[s]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Who's helping">
                <select
                  className={controlClass}
                  value={assignee}
                  onChange={e => {
                    setAssignee(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">Anyone</option>
                  <option value="unassigned">No one yet</option>
                  {staff.map(person => (
                    <option key={person.id} value={person.id}>
                      {person.name?.trim() || "Staff member"}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
          {hasFilters && (
            <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
              type="button"
              size="sm"
              variant="outline"
              onClick={clearFilters}
            >
              Clear filters
            </Button>
          )}
          <StaffHandbookExport
            tab={tab}
            search={search || undefined}
            category={category || undefined}
            view={view}
            status={status}
            assigneeId={
              assignee === "unassigned"
                ? null
                : assignee
                  ? Number(assignee)
                  : undefined
            }
            contextKey={JSON.stringify([
              userId,
              tab,
              search,
              searchInput,
              category,
              view,
              status,
              assignee,
              page,
              articleId,
              requestId,
            ])}
          />
          {overview.isError && (
            <QueryState query={overview} label="handbook filters" />
          )}
          </aside>
          <div className="portal-v2-main min-w-0 space-y-4" aria-label="Handbook results">
          {tab === "handbook" ? (
            browse.isError || browse.isLoading || !browse.data ? (
              <QueryState query={browse} label="guides" />
            ) : (
              <>
                <ul
                  className="grid min-w-0 gap-3 xl:grid-cols-2"
                  aria-label="Guide results"
                >
                  {browse.data.items.map((item: HandbookBrowseItem) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        className="w-full rounded-lg border p-3 text-left hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => openArticle(item.id)}
                      >
                        <div className="min-w-0 flex items-start justify-between gap-2">
                          <h3 className="text-sm font-medium break-words">
                            {item.isPinned ? "Pinned · " : ""}
                            {item.title}
                          </h3>
                          <Badge variant="secondary" className="shrink-0">
                            {guideStateLabels[item.state]}
                          </Badge>
                        </div>
                        <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                          {item.summary}
                        </p>
                        <p className="mt-2 text-xs text-muted-foreground">
                          {item.category} · Updated {dateLabel(item.updatedAt)}
                        </p>
                        {item.nextReviewAt &&
                          new Date(item.nextReviewAt).getTime() <
                            Date.now() && (
                            <p className="mt-1 text-xs text-amber-700">
                              Review overdue · {dateLabel(item.nextReviewAt)}
                            </p>
                          )}
                      </button>
                    </li>
                  ))}
                </ul>
                {!browse.data.items.length && (
                  <div className="space-y-2 rounded-lg bg-muted/30 p-4 text-sm">
                    <p>
                      {hasFilters
                        ? "No guides match these filters. Try clearing them, or report the instructions you need."
                        : "No guides yet. Write a guide or report the instructions you need."}
                    </p>
                    <div className="min-w-0 portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                      <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={startNewGuide}
                      >
                        New guide
                      </Button>
                      <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" type="button" size="sm" onClick={startReport}>
                        Report missing guidance
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )
          ) : requests.isError || requests.isLoading || !requests.data ? (
            <QueryState query={requests} label="reports" />
          ) : (
            <>
              <ul
                className="grid min-w-0 gap-3 xl:grid-cols-2"
                aria-label="Report results"
              >
                {requests.data.items.map((item: RequestDto) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="w-full rounded-lg border p-3 text-left hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => route("requests", { request: item.id })}
                    >
                      <div className="min-w-0 flex items-start justify-between gap-2">
                        <h3 className="text-sm font-medium break-words">
                          {item.title}
                        </h3>
                        <Badge
                          variant="secondary"
                          className="max-w-[50%] text-right whitespace-normal"
                        >
                          {
                            KNOWLEDGE_REQUEST_STATUS_LABELS[
                              item.status as KnowledgeRequestStatus
                            ]
                          }
                        </Badge>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                        {item.description}
                      </p>
                      <p className="mt-2 text-xs text-muted-foreground">
                        {item.category} · Reported {dateLabel(item.createdAt)}
                        {new Date(item.updatedAt).getTime() !==
                          new Date(item.createdAt).getTime() && (
                          <> · Updated {dateLabel(item.updatedAt)}</>
                        )}
                        {staff
                          .find(p => p.id === item.assigneeId)
                          ?.name?.trim() && (
                          <>
                            {" "}
                            · Helping:{" "}
                            {staff
                              .find(p => p.id === item.assigneeId)!
                              .name!.trim()}
                          </>
                        )}
                      </p>
                    </button>
                  </li>
                ))}
              </ul>
              {!requests.data.items.length && (
                <div className="space-y-2 rounded-lg bg-muted/30 p-4 text-sm">
                  <p>
                    {hasFilters
                      ? "No reports match these filters. Try clearing them, or report the instructions you need."
                      : "No missing guidance has been reported yet. Tell us what instructions you need."}
                  </p>
                  <Button className="h-auto min-h-9 max-w-full whitespace-normal break-words" type="button" size="sm" onClick={startReport}>
                    Report missing guidance
                  </Button>
                </div>
              )}
            </>
          )}
          {data &&
            !(tab === "handbook" ? browse.isError : requests.isError) && (
              <Pagination
                page={data.page}
                pageSize={data.pageSize}
                total={data.total}
                pending={
                  tab === "handbook" ? browse.isFetching : requests.isFetching
                }
                onPage={setPage}
              />
            )}
          </div>
        </section>
      )}
    </div>
  );
}
