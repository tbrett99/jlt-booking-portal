import { trpc } from "@/lib/trpc";
import { Link } from "wouter";
import { formatDistanceToNow } from "date-fns";
import { MessageSquare, Search, CheckCheck, ArrowRight, User, Tag, X, Undo2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";

type DeptTag = "Commissions" | "Refunds" | "Amendments" | "Reimbursements" | "New Booking" | "Support";

const TAG_STYLES: Record<DeptTag, { bg: string; color: string }> = {
  Commissions:    { bg: "#dbeafe", color: "#1e40af" },
  Refunds:        { bg: "#fee2e2", color: "#991b1b" },
  Amendments:     { bg: "#fef3c7", color: "#92400e" },
  Reimbursements: { bg: "#ede9fe", color: "#5b21b6" },
  "New Booking":  { bg: "#d1fae5", color: "#065f46" },
  Support:        { bg: "#fce7f3", color: "#9d174d" },
};

const ALL_TAGS: DeptTag[] = ["Commissions", "Refunds", "Amendments", "Reimbursements", "New Booking", "Support"];

function TagChip({ tag, onRemove, onClick }: { tag: DeptTag; onRemove?: () => void; onClick?: () => void }) {
  const s = TAG_STYLES[tag];
  return (
    <span
      className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full cursor-pointer select-none"
      style={{ background: s.bg, color: s.color }}
      onClick={onClick}
      title={onClick ? `Click to filter by ${tag}` : undefined}
    >
      {tag}
      {onRemove && (
        <button
          className="ml-0.5 hover:opacity-70"
          onClick={(e) => { e.stopPropagation(); onRemove(); }}
          title="Remove tag"
        >
          <X size={10} />
        </button>
      )}
    </span>
  );
}

function TagSelector({ bookingId, currentTag, onTagSet }: { bookingId: number; currentTag: string | null; onTagSet: (tag: DeptTag | null) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground px-2 py-1 rounded border border-dashed border-border hover:border-foreground/30 transition-colors"
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((v) => !v); }}
        title="Set department tag"
      >
        <Tag size={11} />
        {currentTag ? <span style={{ color: TAG_STYLES[currentTag as DeptTag]?.color }}>{currentTag}</span> : "Tag"}
      </button>
      {open && (
        <div
          className="absolute z-50 top-full mt-1 right-0 bg-popover border border-border rounded-xl shadow-lg p-2 min-w-[160px]"
          onClick={(e) => e.stopPropagation()}
        >
          <p className="text-[10px] text-muted-foreground px-1 mb-1.5 font-medium uppercase tracking-wide">Department</p>
          <div className="flex flex-col gap-1">
            {ALL_TAGS.map((t) => (
              <button
                key={t}
                className="text-left px-2 py-1 rounded hover:bg-muted text-xs font-medium transition-colors flex items-center gap-2"
                style={{ color: TAG_STYLES[t].color }}
                onClick={() => { onTagSet(t); setOpen(false); }}
              >
                <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: TAG_STYLES[t].color }} />
                {t}
              </button>
            ))}
            {currentTag && (
              <button
                className="text-left px-2 py-1 rounded hover:bg-muted text-xs text-muted-foreground mt-1 border-t border-border pt-2"
                onClick={() => { onTagSet(null); setOpen(false); }}
              >
                Remove tag
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ThreadCard({ thread, setTag, markRead, markUnread }: {
  thread: any;
  setTag: { mutate: (args: { bookingId: number; tag: DeptTag | null }) => void };
  markRead: { mutate: (args: { bookingId: number }) => void };
  markUnread: { mutate: (args: { bookingId: number }) => void };
}) {
  const isUnread = thread.unreadCount > 0;
  const isAgentLatest = thread.latestAuthorRole === "agent";
  const canRestoreUnread = !isUnread && isAgentLatest;
  const currentTag = thread.tag as DeptTag | null;
  return (
    <div
      className="portal-panel rounded-xl border transition-colors"
      style={{
        borderColor: isUnread ? "#B6DDD8" : "var(--border)",
        background: isUnread ? "#E6F4F1" : "var(--card)",
      }}
    >
      <div className="flex flex-col items-start gap-4 p-4">
        <div className="w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5" style={{ background: isAgentLatest ? "#FFF6ED" : "#E6F4F1" }}>
          <User size={16} style={{ color: isAgentLatest ? "#92400e" : "#0f766e" }} />
        </div>
        <div className="flex-1 min-w-0 w-full break-words">
          <div className="flex items-center gap-2 flex-wrap mb-0.5">
            <span className="font-semibold text-sm text-foreground">{thread.clientName}</span>
            {isUnread && (
              <span className="flex-shrink-0 text-xs font-bold px-2 py-0.5 rounded-full" style={{ background: "#ef4444", color: "white" }}>
                {thread.unreadCount} unread
              </span>
            )}
            {currentTag && (
              <TagChip tag={currentTag} onRemove={() => setTag.mutate({ bookingId: thread.bookingId, tag: null })} />
            )}
            <span className="text-xs text-muted-foreground ml-auto flex-shrink-0">
              {formatDistanceToNow(new Date(thread.latestMessageAt), { addSuffix: true })}
            </span>
          </div>
          <div className="flex items-center gap-2 mb-1.5 flex-wrap">
            <span className="text-xs text-muted-foreground">Agent: <span className="font-medium text-foreground/80">{thread.agentName}</span></span>
            {thread.ptsRef && <span className="text-xs text-muted-foreground">· PTS: {thread.ptsRef}</span>}
            {thread.topdogRef && <span className="text-xs text-muted-foreground">· TD: {thread.topdogRef}</span>}
            {thread.lastAdminName && (
              <span className="text-xs text-muted-foreground ml-auto">
                Last replied by: <span className="font-medium text-foreground/80">{thread.lastAdminName}</span>
              </span>
            )}
          </div>
          <p className="text-sm text-muted-foreground" style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
            <span className="font-medium text-foreground">{thread.latestAuthorName}:</span>{" "}
            {thread.latestMessage.replace(/^\[System\]\s*/i, "")}
          </p>
        </div>
        <div className="portal-action-row border-t border-border pt-4 items-stretch w-full flex-shrink-0">
          <Link href={`/bookings/${thread.bookingId}`}>
            <Button size="sm" className="h-9 w-full sm:w-auto text-xs gap-1.5" style={{ background: "var(--primary)", color: "var(--primary-foreground)" }}>
              Open <ArrowRight size={13} />
            </Button>
          </Link>
          <TagSelector
            bookingId={thread.bookingId}
            currentTag={currentTag}
            onTagSet={(tag) => setTag.mutate({ bookingId: thread.bookingId, tag })}
          />
          {isUnread && (
            <button
              className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
              onClick={() => markRead.mutate({ bookingId: thread.bookingId })}
            >
              <CheckCheck size={12} /> Mark read
            </button>
          )}
          {canRestoreUnread && (
            <button
              className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
              onClick={() => markUnread.mutate({ bookingId: thread.bookingId })}
              title="Restore the newest agent message in this thread to unread"
            >
              <Undo2 size={12} /> Mark unread
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function AdminMessages() {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "unread">("unread");
  const [tagFilter, setTagFilter] = useState<DeptTag | null>(null);
  const [messageOrder, setMessageOrder] = useState<"oldest" | "newest">("oldest");

  const utils = trpc.useUtils();
  const { data: threads = [], isLoading, refetch } = trpc.notes.allThreads.useQuery();
  const markRead = trpc.notes.markBookingNotesRead.useMutation({
    onSuccess: () => { refetch(); utils.notes.totalUnreadCount.invalidate(); },
  });
  const markUnread = trpc.notes.markLatestAgentNoteUnread.useMutation({
    onSuccess: () => { refetch(); utils.notes.totalUnreadCount.invalidate(); },
    onError: (error) => toast.error(error.message),
  });
  const markAllRead = trpc.notes.markAllRead.useMutation({
    onSuccess: () => { refetch(); utils.notes.totalUnreadCount.invalidate(); },
  });
  const setTag = trpc.notes.setThreadTag.useMutation({
    onSuccess: () => refetch(),
    onError: (e) => toast.error(e.message),
  });

  const isSearching = search.trim().length > 0;
  const sortedThreads = [...threads].sort((a, b) => {
    const oldestFirst = new Date(a.latestMessageAt).getTime() - new Date(b.latestMessageAt).getTime();
    return messageOrder === "oldest" ? oldestFirst : -oldestFirst;
  });

  const baseFiltered = sortedThreads.filter((t) => {
    // A targeted search must also find a thread mistakenly marked as read,
    // without forcing staff to render the full historic message archive.
    if (filter === "unread" && !isSearching && t.unreadCount === 0) return false;
    if (tagFilter && t.tag !== tagFilter) return false;
    if (search) {
      const q = search.toLowerCase();
      return (
        t.clientName.toLowerCase().includes(q) ||
        t.agentName.toLowerCase().includes(q) ||
        t.latestAuthorName.toLowerCase().includes(q) ||
        (t.ptsRef ?? "").toLowerCase().includes(q) ||
        (t.topdogRef ?? "").toLowerCase().includes(q) ||
        t.latestMessage.toLowerCase().includes(q)
      );
    }
    return true;
  });

  // Split into unassigned (no department tag) and assigned (has a tag)
  const unassignedThreads = baseFiltered.filter((t) => !t.tag);
  const assignedThreads = baseFiltered.filter((t) => !!t.tag);
  const filtered = baseFiltered; // keep for empty state check

  const totalUnread = sortedThreads.filter((t) => t.unreadCount > 0).length;

  // Tag counts for filter bar
  const tagCounts = ALL_TAGS.reduce((acc, tag) => {
    acc[tag] = sortedThreads.filter((t) => t.tag === tag && (filter === "all" || t.unreadCount > 0)).length;
    return acc;
  }, {} as Record<DeptTag, number>);

  const [selectedBookingId, setSelectedBookingId] = useState<number | null>(null);
  const selectedThread = filtered.find((thread) => thread.bookingId === selectedBookingId) ?? filtered[0];
  const queueItem = (thread: (typeof threads)[number]) => (
    <button key={thread.bookingId} onClick={() => setSelectedBookingId(thread.bookingId)} aria-pressed={selectedThread?.bookingId === thread.bookingId}
      className={`w-full text-left border rounded-lg p-4 space-y-2 ${selectedThread?.bookingId === thread.bookingId ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"}`}>
      <span className="flex items-start justify-between gap-3"><span className="font-semibold text-sm break-words">{thread.clientName}</span>
        {thread.unreadCount > 0 && <span className="text-xs font-semibold text-primary shrink-0">{thread.unreadCount} unread</span>}
      </span>
      <span className="block text-xs text-muted-foreground">{thread.agentName} · {formatDistanceToNow(new Date(thread.latestMessageAt), { addSuffix: true })}</span>
      <span className="block text-sm text-muted-foreground line-clamp-2">{thread.latestMessage.replace(/^\[System\]\s*/i, "")}</span>
    </button>
  );

  return (
    <div className="portal-page portal-v2-page space-y-5">
      {/* Header */}
      <div className="portal-page-header">
        <div className="portal-action-row items-start">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style={{ background: "#E6F4F1" }}>
            <MessageSquare size={20} style={{ color: "var(--primary)" }} />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-foreground">Messages</h1>
            <p className="text-sm text-muted-foreground">
              {totalUnread > 0 ? `${totalUnread} booking${totalUnread !== 1 ? "s" : ""} with unread messages` : "All messages read"}
            </p>
          </div>
          {totalUnread > 0 && (
            <Button
              size="sm"
              variant="outline"
              className="h-9 text-sm gap-1.5"
              onClick={() => markAllRead.mutate()}
              disabled={markAllRead.isPending}
            >
              <CheckCheck size={14} />
              {markAllRead.isPending ? "Marking…" : "Mark all as read"}
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_minmax(22rem,0.9fr)] gap-5 items-start">
      <section aria-label="Booking message queue" className="min-w-0 space-y-4">
      <div className="portal-panel p-4 space-y-4">
        <h2 className="text-base font-semibold">Inbox queue</h2>
      {/* Filters row */}
      <div className="portal-filters flex-col items-stretch">
        <div className="relative flex-1 w-full min-w-0 pt-6">
          <label htmlFor="admin-message-search" className="absolute top-0 left-0 text-sm font-medium">Search messages</label>
          <Search size={15} className="absolute left-3 top-[2.15rem] text-muted-foreground" />
          <Input
            id="admin-message-search"
            placeholder="Search by client, agent, ref or message…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 h-9 text-sm"
          />
          {isSearching && filter === "unread" && (
            <p className="mt-1 text-[11px] text-muted-foreground">
              Search includes read threads so an accidental read can be restored.
            </p>
          )}
        </div>
        <div className="portal-action-row gap-0 rounded-lg overflow-hidden border border-border text-sm">
          <button
            className={`px-4 py-1.5 font-medium transition-colors ${filter === "unread" ? "text-white" : "text-muted-foreground hover:bg-muted"}`}
            style={filter === "unread" ? { background: "var(--primary)", color: "var(--primary-foreground)" } : {}}
            onClick={() => setFilter("unread")}
          >
            Unread {totalUnread > 0 && <span className="ml-1 bg-red-500 text-white text-xs rounded-full px-1.5">{totalUnread}</span>}
          </button>
          <button
            className={`px-4 py-1.5 font-medium transition-colors ${filter === "all" ? "text-white" : "text-muted-foreground hover:bg-muted"}`}
            style={filter === "all" ? { background: "var(--primary)", color: "var(--primary-foreground)" } : {}}
            onClick={() => setFilter("all")}
          >
            All ({threads.length})
          </button>
        </div>
        <label className="flex flex-col sm:flex-row items-start sm:items-center gap-2 text-xs text-muted-foreground font-medium">
          Order
          <select
            value={messageOrder}
            onChange={(e) => setMessageOrder(e.target.value as "oldest" | "newest")}
            className="h-9 w-full sm:w-auto rounded-lg border border-border bg-background px-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/40"
            aria-label="Message order"
          >
            <option value="oldest">Oldest first</option>
            <option value="newest">Newest first</option>
          </select>
        </label>
      </div>

      {/* Department tag filter bar */}
      <div className="portal-filters gap-2">
        <span className="text-xs text-muted-foreground font-medium">Filter by dept:</span>
        {ALL_TAGS.map((tag) => {
          const count = tagCounts[tag];
          const isActive = tagFilter === tag;
          const s = TAG_STYLES[tag];
          return (
            <button
              key={tag}
              onClick={() => setTagFilter(isActive ? null : tag)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full border transition-all"
              style={{
                background: isActive ? s.bg : "transparent",
                color: isActive ? s.color : "var(--muted-foreground)",
                borderColor: isActive ? s.color : "var(--border)",
                opacity: count === 0 ? 0.4 : 1,
              }}
            >
              {tag}
              {count > 0 && <span className="text-[10px] opacity-70">({count})</span>}
            </button>
          );
        })}
        {tagFilter && (
          <button className="text-xs text-muted-foreground underline" onClick={() => setTagFilter(null)}>
            Clear
          </button>
        )}
      </div>

      </div>
      {/* Thread list */}
      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 rounded-xl bg-muted animate-pulse" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="portal-panel text-center py-16 text-muted-foreground">
          <MessageSquare size={40} className="mx-auto mb-3 opacity-30" />
          <p className="font-medium">
            {tagFilter ? `No ${filter === "unread" ? "unread " : ""}messages tagged "${tagFilter}"` : filter === "unread" ? "No unread messages" : "No message threads yet"}
          </p>
          {filter === "unread" && !tagFilter && (
            <button className="mt-2 text-sm underline" onClick={() => setFilter("all")}>View all threads</button>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {/* ── Unassigned section ── */}
          <div>
            <div className="flex items-center gap-2 mb-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-orange-500">Unassigned</span>
              <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-orange-100 text-orange-600">{unassignedThreads.length}</span>
              <div className="flex-1 h-px bg-orange-200" />
            </div>
            {unassignedThreads.length === 0 ? (
              <p className="text-sm text-muted-foreground py-3 px-1">No unassigned conversations — great work!</p>
            ) : (
              <div className="space-y-2">
                {unassignedThreads.map(queueItem)}
              </div>
            )}
          </div>

          {/* ── Assigned section ── */}
          {assignedThreads.length > 0 && (
            <div>
              <div className="flex items-center gap-2 mb-3">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Assigned</span>
                <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-muted text-muted-foreground">{assignedThreads.length}</span>
                <div className="flex-1 h-px bg-border" />
              </div>
              <div className="space-y-2">
                {assignedThreads.map(queueItem)}
              </div>
            </div>
          )}
        </div>
      )}
      </section>
      <section aria-label="Selected booking conversation" className="portal-panel p-5 min-w-0 space-y-4">
        <div className="border-b border-border pb-3">
          <p className="portal-v2-eyebrow">Conversation detail</p>
          <h2 className="text-base font-semibold">{selectedThread ? selectedThread.clientName : "Select a booking"}</h2>
          <p className="text-xs text-muted-foreground mt-1">Review the latest message, manage the department and open the booking to reply.</p>
        </div>
        {selectedThread ? <ThreadCard thread={selectedThread} setTag={setTag} markRead={markRead} markUnread={markUnread} /> : <p className="text-sm text-muted-foreground">No conversation in the current queue.</p>}
      </section>
      </div>
    </div>
  );
}
