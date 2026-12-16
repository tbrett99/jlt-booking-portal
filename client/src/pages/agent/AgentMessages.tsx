import { useState } from "react";
import { useBusinessStaffBookingAccess } from "@/pages/business/BusinessStaffPortalLayout";
import { trpc } from "@/lib/trpc";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  MessageSquare, ChevronRight, Clock, CheckCircle2, AlertCircle,
  Search, RefreshCw, CheckCheck,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";

type Thread = {
  bookingId: number;
  clientName: string;
  topdogRef: string | null;
  ptsRef: string | null;
  latestMessage: string;
  latestMessageAt: Date;
  latestAuthorName: string;
  latestAuthorRole: string;
  totalMessages: number;
};

function ThreadCard({
  thread, showBadge, onMarkRead,
}: {
  thread: Thread;
  showBadge?: boolean;
  onMarkRead?: (bookingId: number) => void;
}) {
  const isFromAdmin =
    thread.latestAuthorRole === "admin" || thread.latestAuthorRole === "super_admin";
  const timeAgo = formatDistanceToNow(new Date(thread.latestMessageAt), { addSuffix: true });

  return (
    <div
      className={`flex flex-col items-start gap-4 rounded-xl transition-colors ${
        isFromAdmin
          ? "border-[#B6DDD8] bg-[#E6F4F1]"
          : "border-border"
      }`}
    >
        {/* Icon */}
        <div
          className="w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5"
          style={{
            background: isFromAdmin ? "#B6DDD8" : "#f3f4f6",
            color: isFromAdmin ? "#25736F" : "#52636D",
          }}
        >
          <MessageSquare size={15} />
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0 w-full break-words">
          <div className="flex items-center gap-2 flex-wrap mb-0.5">
            <p className="font-semibold text-sm text-foreground break-words">
              {thread.clientName}
            </p>
            {showBadge && isFromAdmin && (
              <span
                className="text-[10px] font-bold px-1.5 py-0.5 rounded-full flex-shrink-0"
                style={{ background: "#B6DDD8", color: "#24343D" }}
              >
                Reply needed
              </span>
            )}
          </div>

          <p className="text-xs text-muted-foreground break-words mb-1">
            <span className="font-medium">
              {isFromAdmin ? "JLT Team" : thread.latestAuthorName || "Colleague"}:
            </span>{" "}
            {thread.latestMessage.startsWith("[System]")
              ? "(system note)"
              : thread.latestMessage.length > 100
              ? thread.latestMessage.slice(0, 100) + "…"
              : thread.latestMessage}
          </p>

          <div className="portal-action-row gap-3">
            {thread.ptsRef && (
              <span className="text-[10px] text-muted-foreground font-mono bg-muted px-1.5 py-0.5 rounded break-all">
                PTS: {thread.ptsRef}
              </span>
            )}
            <span className="text-[10px] text-muted-foreground flex items-center gap-1">
              <Clock size={9} />
              {timeAgo}
            </span>
            <span className="text-[10px] text-muted-foreground">
              {thread.totalMessages} message{thread.totalMessages !== 1 ? "s" : ""}
            </span>
          </div>
        </div>

        {/* Right side: actions */}
        <div className="portal-action-row border-t border-border pt-4 items-stretch w-full flex-shrink-0">
          <Link href={`/bookings/${thread.bookingId}#messages`} className="flex items-center justify-between gap-2 text-xs font-semibold text-primary" aria-label="Open booking conversation">
            Open conversation
            <ChevronRight size={15} className="text-muted-foreground" />
          </Link>
          {showBadge && isFromAdmin && onMarkRead && (
            <button
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onMarkRead(thread.bookingId);
              }}
              className="flex items-center gap-1 text-xs font-semibold px-2 py-2 rounded-lg border border-[#B6DDD8] text-primary hover:bg-[#D9EFEC] transition-colors"
              style={{ background: "#E6F4F1" }}
              title="Mark as read — removes from Needs Reply"
            >
              <CheckCheck size={10} />
              Mark read
            </button>
          )}
        </div>
      </div>
  );
}

export default function AgentMessages() {
  const { canManage } = useBusinessStaffBookingAccess();
  const [tab, setTab] = useState<"unanswered" | "all">("unanswered");
  const [search, setSearch] = useState("");
  const [messageOrder, setMessageOrder] = useState<"oldest" | "newest">("oldest");
  const utils = trpc.useUtils();

  const {
    data: unanswered = [],
    isLoading: loadingUnanswered,
    refetch: refetchUnanswered,
  } = trpc.notes.myUnansweredThreads.useQuery();

  const {
    data: allThreads = [],
    isLoading: loadingAll,
    refetch: refetchAll,
  } = trpc.notes.myAllThreads.useQuery(undefined, {
    enabled: tab === "all",
  });

  const markThreadRead = trpc.notes.markThreadRead.useMutation({
    onSuccess: () => {
      utils.notes.myUnansweredThreads.invalidate();
      toast.success("Marked as read");
    },
    onError: () => toast.error("Failed to mark as read"),
  });

  const handleMarkRead = (bookingId: number) => {
    if (canManage) markThreadRead.mutate({ bookingId });
  };

  const isLoading = tab === "unanswered" ? loadingUnanswered : loadingAll;
  const threads = tab === "unanswered" ? unanswered : allThreads;

  const filtered = [...threads].sort((a, b) => {
    const oldestFirst = new Date(a.latestMessageAt).getTime() - new Date(b.latestMessageAt).getTime();
    return messageOrder === "oldest" ? oldestFirst : -oldestFirst;
  }).filter((t) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (
      t.clientName.toLowerCase().includes(q) ||
      (t.topdogRef ?? "").toLowerCase().includes(q) ||
      (t.ptsRef ?? "").toLowerCase().includes(q)
    );
  });

  const [selectedBookingId, setSelectedBookingId] = useState<number | null>(null);
  const selectedThread = filtered.find((thread) => thread.bookingId === selectedBookingId) ?? filtered[0];

  return (
    <div className="portal-page portal-v2-page space-y-5">
      {/* Header */}
      <div className="portal-page-header">
        <div>
          <h1 className="text-xl font-bold text-foreground">Messages</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Conversations with the JLT Team on your bookings
          </p>
        </div>
        <button
          onClick={() => (tab === "unanswered" ? refetchUnanswered() : refetchAll())}
          className="p-2 rounded-lg hover:bg-muted transition-colors"
          title="Refresh"
        >
          <RefreshCw size={15} className="text-muted-foreground" />
        </button>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_minmax(20rem,0.85fr)] gap-5 items-start">
      <section aria-label="Conversation inbox" className="min-w-0 space-y-4">
      <div className="portal-panel p-4 space-y-4">
      {/* Tabs */}
      <div className="portal-action-row flex-col sm:flex-row items-stretch sm:items-center gap-2">
        <button
          onClick={() => setTab("unanswered")}
          className={`px-4 py-1.5 rounded-full text-sm font-semibold transition-all ${
            tab === "unanswered" ? "text-white" : "text-muted-foreground hover:bg-muted"
          }`}
          style={tab === "unanswered" ? { background: "var(--primary)" } : {}}
        >
          Needs Reply
          {unanswered.length > 0 && (
            <span
              className="ml-1.5 text-xs font-bold px-1.5 py-0.5 rounded-full"
              style={{ background: "#E6F4F1", color: "#25736F" }}
            >
              {unanswered.length}
            </span>
          )}
        </button>
        <button
          onClick={() => setTab("all")}
          className={`px-4 py-1.5 rounded-full text-sm font-semibold transition-all ${
            tab === "all" ? "text-white" : "text-muted-foreground hover:bg-muted"
          }`}
          style={tab === "all" ? { background: "var(--primary)" } : {}}
        >
          All Conversations
        </button>
      </div>

      <label className="portal-filters flex-col sm:flex-row items-start sm:items-center text-xs text-muted-foreground font-medium">
        Order
        <select
            value={messageOrder}
            onChange={(e) => setMessageOrder(e.target.value as "oldest" | "newest")}
            className="h-9 w-full sm:w-auto rounded-lg border border-border bg-background px-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/60"
          aria-label="Message order"
        >
          <option value="oldest">Oldest first</option>
          <option value="newest">Newest first</option>
        </select>
      </label>

      {/* Search */}
      <div className="portal-filters relative pt-6">
        <label htmlFor="agent-message-search" className="absolute top-0 left-0 text-sm font-medium">Search conversations</label>
        <Search size={13} className="absolute left-2.5 bottom-3 text-muted-foreground" />
        <Input
          id="agent-message-search"
          placeholder="Search by client name or ref…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-8 h-9 text-sm"
        />
      </div>

      </div>
      <Card className="portal-panel">
        <CardHeader className="pb-2 pt-4 px-4">
          <CardTitle className="text-sm font-bold flex items-center gap-2">
            {tab === "unanswered" ? (
              <>
                <AlertCircle size={15} style={{ color: "#f97316" }} />
                <span>Awaiting Your Reply</span>
              </>
            ) : (
              <>
                <MessageSquare size={15} style={{ color: "var(--primary)" }} />
                <span>All Conversations</span>
              </>
            )}
            <span className="ml-auto text-xs text-muted-foreground font-normal">
              {filtered.length} thread{filtered.length !== 1 ? "s" : ""}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="px-4 pb-4">
          {isLoading ? (
            <div className="flex items-center justify-center py-12">
              <div
                className="animate-spin rounded-full h-8 w-8 border-b-2"
                style={{ borderColor: "var(--primary)" }}
              />
            </div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-12">
              {tab === "unanswered" ? (
                <>
                  <CheckCircle2
                    size={40}
                    className="mx-auto mb-3 opacity-40"
                    style={{ color: "#059669" }}
                  />
                  <p className="font-medium text-foreground">You're all caught up!</p>
                  <p className="text-sm text-muted-foreground mt-1">
                    No messages from JLT Team waiting for your reply.
                  </p>
                </>
              ) : (
                <>
                  <MessageSquare
                    size={40}
                    className="mx-auto mb-3 opacity-30 text-muted-foreground"
                  />
                  <p className="font-medium text-foreground">
                    {search ? "No conversations match your search" : "No conversations yet"}
                  </p>
                  {search && (
                    <button
                      onClick={() => setSearch("")}
                      className="text-sm underline mt-2"
                      style={{ color: "var(--primary)" }}
                    >
                      Clear search
                    </button>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {filtered.map((thread) => (
                <button
                  key={thread.bookingId}
                  onClick={() => setSelectedBookingId(thread.bookingId)}
                  aria-pressed={selectedThread?.bookingId === thread.bookingId}
                  className={`w-full text-left p-4 rounded-lg border space-y-2 ${selectedThread?.bookingId === thread.bookingId ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"}`}
                >
                  <span className="flex items-start justify-between gap-3">
                    <span className="font-semibold text-sm break-words">{thread.clientName}</span>
                    <ChevronRight size={15} className="shrink-0 text-muted-foreground" />
                  </span>
                  <span className="block text-xs text-muted-foreground break-words">{thread.latestAuthorName || "JLT Team"} · {formatDistanceToNow(new Date(thread.latestMessageAt), { addSuffix: true })}</span>
                  <span className="block text-sm text-muted-foreground line-clamp-2">{thread.latestMessage.startsWith("[System]") ? "(system note)" : thread.latestMessage}</span>
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
      </section>
      <section aria-label="Selected conversation" className="portal-panel p-5 min-w-0 space-y-4">
        <div className="border-b border-border pb-3">
          <p className="portal-v2-eyebrow">Conversation detail</p>
          <h2 className="text-base font-semibold">{selectedThread ? selectedThread.clientName : "Select a conversation"}</h2>
          <p className="text-xs text-muted-foreground mt-1">Latest message and booking context. Open the booking for the full conversation and reply.</p>
        </div>
        {selectedThread ? (
          <ThreadCard thread={selectedThread} showBadge={tab === "unanswered"} onMarkRead={canManage && tab === "unanswered" ? handleMarkRead : undefined} />
        ) : <p className="text-sm text-muted-foreground">Conversations will appear here when available.</p>}
      </section>
      </div>

      {tab === "unanswered" && unanswered.length > 0 && (
        <p className="text-xs text-muted-foreground text-center">
          Select a conversation, then use Open conversation to reply to JLT Team in the booking.
        </p>
      )}
    </div>
  );
}
