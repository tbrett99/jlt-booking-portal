import { useEffect, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import {
  PoundSterling, Clock, CheckCircle2, AlertCircle, RefreshCw, Download, Trash2, CreditCard, Search
} from "lucide-react";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { format } from "date-fns";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { ReimbursementAwaitingAgentDialog } from "@/components/ReimbursementAwaitingAgentDialog";
import { useLocation, useSearch } from "wouter";
import { HQ_REIMBURSEMENT_ATTENTION, hqAttentionParam, hqReimbursementMatches } from "@shared/management-hq-attention-links";

type StatusFilter = "all" | "pending" | "awaiting_agent" | "scheduled" | "paid" | "overdue_scheduled" | "follow_up_overdue";
type ReimbursementSort = "oldest" | "newest";
const REIMBURSEMENTS_PER_PAGE = 25;

const STATUS_BADGE: Record<string, { label: string; color: string; bg: string }> = {
  pending:        { label: "Pending",        color: "#92400e", bg: "#fef3c7" },
  awaiting_agent: { label: "Awaiting agent", color: "#9a3412", bg: "#ffedd5" },
  scheduled:      { label: "Scheduled",      color: "#065f46", bg: "#d1fae5" },
  paid:           { label: "Paid",           color: "#1e3a5f", bg: "#dbeafe" },
};

export default function AdminReimbursements() {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [lateOnly, setLateOnly] = useState(false);
  const [cardFilter, setCardFilter] = useState<CardFilter>("all");
  const [agentFilter, setAgentFilter] = useState<string>("all");
  const [clientSearch, setClientSearch] = useState("");
  const [minAmount, setMinAmount] = useState<string>("");
  const [maxAmount, setMaxAmount] = useState<string>("");
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  const [sortOrder, setSortOrder] = useState<ReimbursementSort>("oldest");
  const [currentPage, setCurrentPage] = useState(1);
  const [awaitingTarget, setAwaitingTarget] = useState<any | null>(null);
  const utils = trpc.useUtils();
  const routeSearch = useSearch();
  const [location, navigate] = useLocation();
  const [attention, setAttention] = useState(() => hqAttentionParam(routeSearch, HQ_REIMBURSEMENT_ATTENTION));
  useEffect(() => {
    setAttention(hqAttentionParam(routeSearch, HQ_REIMBURSEMENT_ATTENTION));
    setStatusFilter("all"); setLateOnly(false); setCardFilter("all"); setAgentFilter("all");
    setClientSearch(""); setMinAmount(""); setMaxAmount(""); setSortOrder("oldest"); setCurrentPage(1);
  }, [routeSearch]);

  const clearFilters = () => {
    setAttention(null);
    setStatusFilter("all");
    setLateOnly(false);
    setCardFilter("all");
    setAgentFilter("all");
    setClientSearch("");
    setMinAmount("");
    setMaxAmount("");
    setSortOrder("oldest");
    setCurrentPage(1);
    const params = new URLSearchParams(routeSearch);
    if (params.has("attention")) {
      params.delete("attention");
      const search = params.toString();
      navigate(
        `${location}${search ? `?${search}` : ""}${window.location.hash}`,
        { replace: true, state: window.history.state }
      );
    }
  };

  const query = trpc.reimbursements.list.useQuery(
    {},
    {
      retry: false,
      retryOnMount: false,
      refetchOnMount: true,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    }
  );
  const { isLoading, refetch } = query;
  const unavailable =
    query.isError || (!isLoading && !Array.isArray(query.data));
  // Suppress retained records after a failed refetch, including counts and export.
  const allItems = !unavailable && Array.isArray(query.data) ? query.data : [];
  const statsQuery = trpc.reimbursements.dashboardStats.useQuery();
  const stats = statsQuery.isError ? undefined : statsQuery.data;
  const { data: adminUsersForAssign = [] } = trpc.reimbursements.listAdminsForAssign.useQuery();
  const refreshReimbursements = async () => {
    await Promise.all([
      refetch(),
      utils.reimbursements.dashboardStats.invalidate(),
    ]);
  };
  const updateStatus = trpc.reimbursements.updateStatus.useMutation({
    onSuccess: () => { void refreshReimbursements(); },
    onError: (e) => toast.error(e.message),
  });
  const awaitAgent = trpc.reimbursements.awaitAgent.useMutation({
    onSuccess: () => { toast.success("Reimbursement moved to Awaiting agent"); setAwaitingTarget(null); void refreshReimbursements(); },
    onError: (e) => toast.error(e.message),
  });
  const assignReimb = trpc.reimbursements.assign.useMutation({ onSuccess: () => void refreshReimbursements() });
  const markActioned = trpc.reimbursements.markActioned.useMutation({ onSuccess: () => void refreshReimbursements() });
  const deleteItem = trpc.reimbursements.deleteItem.useMutation({
    onSuccess: () => { toast.success("Reimbursement item deleted"); void refreshReimbursements(); },
    onError: (e) => toast.error(e.message),
  });

  const handleDelete = (id: number, supplierName: string) => {
    if (!window.confirm(`Delete reimbursement item "${supplierName}"? This cannot be undone.`)) return;
    deleteItem.mutate({ id });
  };

  const scheduledReference = (item: any) => item.scheduledAt ?? item.actionedAt ?? item.updatedAt ?? item.createdAt;
  const daysSinceScheduled = (item: any) => {
    const reference = scheduledReference(item);
    if (!reference) return 0;
    return Math.floor((Date.now() - new Date(reference).getTime()) / (1000 * 60 * 60 * 24));
  };
  const isOverdueScheduled = (item: any) => item.status === "scheduled" && daysSinceScheduled(item) >= 5;
  const isFollowUpOverdue = (item: any) => item.status === "awaiting_agent" && item.nextFollowUpAt && new Date(item.nextFollowUpAt).getTime() < new Date().setHours(0, 0, 0, 0);
  const statusItems = statusFilter === "all" ? allItems
    : statusFilter === "overdue_scheduled" ? allItems.filter(isOverdueScheduled)
    : statusFilter === "follow_up_overdue" ? allItems.filter(isFollowUpOverdue)
    : allItems.filter((r) => r.status === statusFilter);
  const items = lateOnly ? statusItems.filter((item) => item.isLate) : statusItems;

  const agentNames = Array.from(new Set(allItems.map((r: any) => r.agentName).filter(Boolean))).sort() as string[];

  const filteredItems = items.filter((r: any) => {
    if (!hqReimbursementMatches(r, attention, new Date())) return false;
    if (clientSearch.trim() && !(r.clientName ?? "").toLowerCase().includes(clientSearch.trim().toLowerCase())) return false;
    if (cardFilter === "jlt" && !r.jltCompanyCard) return false;
    if (cardFilter === "agent" && r.jltCompanyCard) return false;
    if (agentFilter !== "all" && r.agentName !== agentFilter) return false;
    const amt = Number(r.amount);
    if (minAmount && amt < Number(minAmount)) return false;
    if (maxAmount && amt > Number(maxAmount)) return false;
    return true;
  }).sort((a: any, b: any) => {
    if (statusFilter === "all") {
      const priority = (item: any) => {
        if (isFollowUpOverdue(item)) return 0;
        if (item.status === "awaiting_agent") return 1;
        if (item.status === "pending") return 2;
        if (item.status === "scheduled") return 3;
        return 4;
      };
      const priorityDifference = priority(a) - priority(b);
      if (priorityDifference !== 0) return priorityDifference;
      const dateA = new Date(a.status === "awaiting_agent" ? a.nextFollowUpAt ?? a.createdAt : a.createdAt).getTime();
      const dateB = new Date(b.status === "awaiting_agent" ? b.nextFollowUpAt ?? b.createdAt : b.createdAt).getTime();
      return sortOrder === "oldest" ? dateA - dateB : dateB - dateA;
    }
    const dateA = new Date(statusFilter === "overdue_scheduled" ? scheduledReference(a) : a.createdAt).getTime();
    const dateB = new Date(statusFilter === "overdue_scheduled" ? scheduledReference(b) : b.createdAt).getTime();
    return sortOrder === "oldest" ? dateA - dateB : dateB - dateA;
  });
  const totalPages = Math.max(1, Math.ceil(filteredItems.length / REIMBURSEMENTS_PER_PAGE));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const pageStart = (safeCurrentPage - 1) * REIMBURSEMENTS_PER_PAGE;
  const paginatedItems = filteredItems.slice(pageStart, pageStart + REIMBURSEMENTS_PER_PAGE);
  const hasActiveFilters =
    !!attention ||
    statusFilter !== "all" ||
    lateOnly ||
    !!clientSearch ||
    cardFilter !== "all" ||
    agentFilter !== "all" ||
    !!minAmount ||
    !!maxAmount ||
    sortOrder !== "oldest";

  useEffect(() => {
    setCurrentPage(1);
  }, [statusFilter, lateOnly, clientSearch, cardFilter, agentFilter, minAmount, maxAmount, sortOrder, attention]);

  const handleSchedule = (id: number) => {
    updateStatus.mutate({ id, status: "scheduled" });
  };
  const handlePaid = (id: number) => {
    updateStatus.mutate({ id, status: "paid" });
  };
  const openAwaitingDialog = (item: any) => {
    setAwaitingTarget(item);
  };
  const submitAwaitingDialog = ({ note, nextFollowUpAt }: { note: string; nextFollowUpAt?: Date }) => {
    if (!awaitingTarget || !nextFollowUpAt) return;
    awaitAgent.mutate({ id: awaitingTarget.id, note, nextFollowUpAt });
  };

  const exportCsv = () => {
    const rows = [
      ["Client", "PTS Ref", "Agent", "Supplier", "Amount (£)", "Status", "Late", "Departure Date", "Created"],
      ...filteredItems.map((r) => [
        r.clientName ?? "",
        r.ptsRef ?? "",
        r.agentName ?? "",
        r.supplierName,
        Number(r.amount).toFixed(2),
        r.status,
        r.isLate ? "Yes" : "No",
        r.departureDate ? format(new Date(r.departureDate), "dd/MM/yyyy") : "",
        format(new Date(r.createdAt), "dd/MM/yyyy"),
      ]),
    ];
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `reimbursements-${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const pending = allItems.filter((r) => r.status === "pending");
  const scheduled = allItems.filter((r) => r.status === "scheduled");
  const paid = allItems.filter((r) => r.status === "paid");
  const overdueScheduled = allItems.filter(isOverdueScheduled);
  const overdueScheduledTotal = overdueScheduled.reduce((sum, item) => sum + Number(item.amount), 0);
  const awaitingAgentItems = allItems.filter((item) => item.status === "awaiting_agent");
  const followUpOverdue = allItems.filter(isFollowUpOverdue);

  return (
    <div className="portal-page portal-v2-page portal-list-full-width space-y-6">
      {/* Header */}
      <div className="portal-page-header">
        <div>
          <h1 className="text-2xl font-bold">Reimbursements</h1>
          <p className="text-sm text-muted-foreground">Track and manage all agent reimbursements</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="gap-2"
          onClick={exportCsv}
          disabled={isLoading || unavailable}
        >
          <Download size={14} />
          Export CSV
        </Button>
      </div>
      {/* Summary cards */}
      {!isLoading && !unavailable && <>
      <p className="text-xs text-muted-foreground">Summary cards show overall reimbursement item counts and amounts before the HQ preset and ordinary filters, not matching results. Ordinary follow-up overdue means awaiting-agent items due before today (local midnight), not all HQ follow-ups due before now.</p>
      <div className="grid grid-cols-1 sm:grid-cols-3 xl:grid-cols-6 gap-3">
        <button
          onClick={() => setStatusFilter("pending")}
          className={`text-left rounded-xl p-4 border-2 transition-all ${statusFilter === "pending" ? "border-amber-400 shadow-sm" : "border-transparent"}`}
          style={{ background: "#fef3c7" }}
        >
          <div className="flex items-center gap-2 mb-1">
            <Clock size={15} style={{ color: "#d97706" }} />
            <span className="text-xs text-muted-foreground font-medium">Pending</span>
          </div>
          <p className="text-2xl font-bold" style={{ color: "#92400e" }}>{stats?.pendingCount ?? pending.length}</p>
          <p className="text-xs" style={{ color: "#92400e", opacity: 0.8 }}>
            £{(stats?.pendingTotal ?? pending.reduce((s, r) => s + Number(r.amount), 0)).toFixed(2)}
          </p>
        </button>

        <button
          onClick={() => setStatusFilter("scheduled")}
          className={`text-left rounded-xl p-4 border-2 transition-all ${statusFilter === "scheduled" ? "border-green-400 shadow-sm" : "border-transparent"}`}
          style={{ background: "#d1fae5" }}
        >
          <div className="flex items-center gap-2 mb-1">
            <RefreshCw size={15} style={{ color: "#059669" }} />
            <span className="text-xs text-muted-foreground font-medium">Scheduled</span>
          </div>
          <p className="text-2xl font-bold" style={{ color: "#065f46" }}>{stats?.scheduledCount ?? scheduled.length}</p>
          <p className="text-xs" style={{ color: "#065f46", opacity: 0.8 }}>
            £{(stats?.scheduledTotal ?? scheduled.reduce((s, r) => s + Number(r.amount), 0)).toFixed(2)}
          </p>
        </button>

        <button
          onClick={() => setStatusFilter("awaiting_agent")}
          className={`text-left rounded-xl p-4 border-2 transition-all ${statusFilter === "awaiting_agent" ? "border-orange-400 shadow-sm" : "border-transparent"}`}
          style={{ background: "#ffedd5" }}
        >
          <div className="flex items-center gap-2 mb-1">
            <AlertCircle size={15} style={{ color: "#c2410c" }} />
            <span className="text-xs text-muted-foreground font-medium">Awaiting agent</span>
          </div>
          <p className="text-2xl font-bold" style={{ color: "#9a3412" }}>{awaitingAgentItems.length}</p>
          <p className="text-xs" style={{ color: "#9a3412", opacity: 0.8 }}>Evidence or reply needed</p>
        </button>

        <button
          onClick={() => setStatusFilter("follow_up_overdue")}
          className={`text-left rounded-xl p-4 border-2 transition-all ${statusFilter === "follow_up_overdue" ? "border-red-400 shadow-sm" : "border-transparent"}`}
          style={{ background: "#fff1f2" }}
        >
          <div className="flex items-center gap-2 mb-1">
            <Clock size={15} style={{ color: followUpOverdue.length > 0 ? "#e11d48" : "#9ca3af" }} />
            <span className="text-xs text-muted-foreground font-medium">Follow-up overdue</span>
          </div>
          <p className="text-2xl font-bold" style={{ color: followUpOverdue.length > 0 ? "#be123c" : "#414141" }}>{followUpOverdue.length}</p>
          <p className="text-xs" style={{ color: followUpOverdue.length > 0 ? "#be123c" : "#6b7280", opacity: 0.8 }}>Awaiting agent · due before today</p>
        </button>

        <button
          onClick={() => setStatusFilter("paid")}
          className={`text-left rounded-xl p-4 border-2 transition-all ${statusFilter === "paid" ? "border-blue-400 shadow-sm" : "border-transparent"}`}
          style={{ background: "#dbeafe" }}
        >
          <div className="flex items-center gap-2 mb-1">
            <CheckCircle2 size={15} style={{ color: "#2563eb" }} />
            <span className="text-xs text-muted-foreground font-medium">Paid</span>
          </div>
          <p className="text-2xl font-bold" style={{ color: "#1e3a5f" }}>{paid.length}</p>
          <p className="text-xs" style={{ color: "#1e3a5f", opacity: 0.8 }}>
            £{paid.reduce((s, r) => s + Number(r.amount), 0).toFixed(2)}
          </p>
        </button>

        <button
          onClick={() => setStatusFilter("overdue_scheduled")}
          className={`text-left rounded-xl p-4 border-2 transition-all ${statusFilter === "overdue_scheduled" ? "border-red-400 shadow-sm" : "border-transparent"}`}
          style={{ background: "#fff1f2" }}
        >
          <div className="flex items-center gap-2 mb-1">
            <AlertCircle size={15} style={{ color: overdueScheduled.length > 0 ? "#e11d48" : "#9ca3af" }} />
            <span className="text-xs text-muted-foreground font-medium">Scheduled 5+ days</span>
          </div>
          <p className="text-2xl font-bold" style={{ color: overdueScheduled.length > 0 ? "#be123c" : "#414141" }}>{overdueScheduled.length}</p>
          <p className="text-xs" style={{ color: overdueScheduled.length > 0 ? "#be123c" : "#6b7280", opacity: 0.8 }}>£{overdueScheduledTotal.toFixed(2)} unpaid</p>
        </button>
      </div>
      </>}

      <div className="portal-v2-workspace portal-v2-workspace-single portal-reimbursements-workspace grid min-w-0 gap-6">
      <section aria-label="Reimbursement status and scope" className="min-w-0 space-y-3">
        <section className="portal-panel p-3 space-y-2">
          <h2 className="text-sm font-semibold">Queue status</h2>
      {/* Filter tabs */}
      <div className="portal-filters flex-wrap">
        {(["all", "pending", "awaiting_agent", "follow_up_overdue", "scheduled", "overdue_scheduled", "paid"] as StatusFilter[]).map(f => (
          <button
            key={f}
            onClick={() => setStatusFilter(f)}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${statusFilter === f ? "border-[#B6DDD8] bg-[#E6F4F1] text-[#24343D]" : "border-border text-muted-foreground hover:bg-muted"}`}
          >
            {f === "all"
              ? "All statuses"
              : f === "awaiting_agent"
                ? "Awaiting agent"
                : f === "follow_up_overdue"
                  ? "Awaiting agent · follow-up due before today"
                  : f === "overdue_scheduled" ? "Scheduled 5+ days" : f.charAt(0).toUpperCase() + f.slice(1)}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={lateOnly}
          onClick={() => setLateOnly((selected) => !selected)}
          className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${lateOnly ? "border-red-300 bg-red-50 text-red-800" : "border-border text-muted-foreground hover:bg-muted"}`}
        >
          Late only
        </button>
      </div>

        </section>
        <section className="portal-panel p-3 space-y-2">
          <h2 className="text-sm font-semibold">Current scope</h2>
      <p className="text-sm" role="status">
        {attention ? (
          <>
            HQ attention preset:{" "}
            {attention === "followup"
              ? "Follow-ups due before now · pending or awaiting agent"
              : attention === "unassigned"
                ? "Unassigned · pending or awaiting agent"
                : "At least 7 elapsed days since recorded intake · pending or awaiting agent"}
            . Ordinary filters below further narrow this preset. Queue counts
            can change after the HQ snapshot.
          </>
        ) : (
          "Normal reimbursement view: no HQ attention preset applied."
        )}
      </p>

        </section>
      </section>
      <section aria-label="Reimbursement working queue" className="portal-v2-main min-w-0 space-y-4">
        <h2 className="text-lg font-semibold">Reimbursement queue</h2>
      {/* Extra filters */}
      <div className="portal-panel portal-filters flex-wrap flex-col items-stretch sm:flex-row sm:items-center p-4">
        <label htmlFor="reimbursement-client-search" className="w-full text-sm font-medium sm:w-auto">Search client</label>
        <Search size={13} className="text-muted-foreground" />
        <Input
          id="reimbursement-client-search"
          value={clientSearch}
          onChange={(e) => setClientSearch(e.target.value)}
          placeholder="Search client name…"
          aria-label="Search reimbursements by client name"
          className="h-10 w-full text-sm sm:w-44"
        />
        <Clock size={13} className="text-muted-foreground" />
        <span className="text-xs text-muted-foreground">Sort:</span>
        <select aria-label="Sort reimbursements" value={sortOrder} onChange={(e) => setSortOrder(e.target.value as ReimbursementSort)} className="h-10 w-full rounded-md border bg-background px-2 text-sm sm:w-auto">
          <option value="oldest">Oldest first</option>
          <option value="newest">Newest first</option>
        </select>
        <CreditCard size={13} className="text-muted-foreground" />
        <span className="text-xs text-muted-foreground">Card:</span>
        <select aria-label="Filter reimbursements by card" value={cardFilter} onChange={(e) => setCardFilter(e.target.value as CardFilter)} className="h-10 w-full rounded-md border bg-background px-2 text-sm sm:w-auto">
          <option value="all">All</option>
          <option value="jlt">JLT Company Card</option>
          <option value="agent">Agent Card</option>
        </select>
        <span className="text-xs text-muted-foreground ml-2">Agent:</span>
        <Popover open={agentPickerOpen} onOpenChange={setAgentPickerOpen}>
          <PopoverTrigger asChild>
            <Button variant="outline" role="combobox" className="h-10 w-full justify-between text-sm font-normal sm:w-44">
              {agentFilter === "all" ? "All agents" : agentFilter}
              <ChevronsUpDown size={11} className="ml-1 opacity-50 shrink-0" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-52 p-0" align="start">
            <Command>
              <CommandInput placeholder="Search agents…" className="h-8 text-xs" />
              <CommandList>
                <CommandEmpty>No agent found.</CommandEmpty>
                <CommandGroup>
                  <CommandItem value="all" onSelect={() => { setAgentFilter("all"); setAgentPickerOpen(false); }}>
                    <Check size={11} className={cn("mr-2", agentFilter === "all" ? "opacity-100" : "opacity-0")} />
                    All agents
                  </CommandItem>
                  {agentNames.map((name) => (
                    <CommandItem key={name} value={name} onSelect={() => { setAgentFilter(name); setAgentPickerOpen(false); }}>
                      <Check size={11} className={cn("mr-2", agentFilter === name ? "opacity-100" : "opacity-0")} />
                      {name}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
        <span className="text-xs text-muted-foreground ml-2">Amount:</span>
        <label htmlFor="reimbursement-minimum" className="text-xs text-muted-foreground">Minimum (£)</label>
        <Input id="reimbursement-minimum" aria-label="Minimum reimbursement amount" type="number" placeholder="Min £" value={minAmount} onChange={(e) => setMinAmount(e.target.value)} className="h-10 w-full text-sm sm:w-24" />
        <span className="text-xs text-muted-foreground">–</span>
        <label htmlFor="reimbursement-maximum" className="text-xs text-muted-foreground">Maximum (£)</label>
        <Input id="reimbursement-maximum" aria-label="Maximum reimbursement amount" type="number" placeholder="Max £" value={maxAmount} onChange={(e) => setMaxAmount(e.target.value)} className="h-10 w-full text-sm sm:w-24" />
        {hasActiveFilters && (
          <>
            <button
              onClick={clearFilters}
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground underline ml-1"
            >
              <X size={11} /> Clear filters
            </button>
          </>
        )}
      </div>
      {!isLoading && !unavailable && (
        <p className="text-xs text-muted-foreground">
          {filteredItems.length} of {allItems.length} reimbursement items match
          the current scope.
        </p>
      )}

      {/* Table */}
      {unavailable ? (
        <Card className="portal-panel">
          <CardContent className="py-12 text-center space-y-3">
            <p role="alert">
              Reimbursements unavailable. No reimbursement records or counts are
              being shown.
            </p>
            <Button
              variant="outline"
              disabled={query.isFetching}
              onClick={() => void refetch()}
            >
              Retry reimbursements
            </Button>
          </CardContent>
        </Card>
      ) : isLoading ? (
        <div className="space-y-2" role="status">
          <span className="sr-only">Loading reimbursements</span>
          {[...Array(5)].map((_, i) => (
            <div key={i} className="h-16 rounded-lg bg-muted animate-pulse" />
          ))}
        </div>
      ) : filteredItems.length === 0 ? (
        <Card className="portal-panel">
          <CardContent className="py-12 text-center">
            <PoundSterling size={32} className="mx-auto text-muted-foreground mb-3" />
            <p className="text-muted-foreground">
              {allItems.length === 0
                ? "No reimbursement items yet."
                : attention
                  ? "No reimbursement items match the HQ attention preset and current filters."
                  : "No reimbursement items match the current filters."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="portal-panel overflow-hidden">
          <div className="portal-table-scroll overflow-x-auto">
            <table className="w-full min-w-[64rem] text-sm">
              <thead>
                <tr className="border-b bg-muted/40">
                  <th className="text-left px-4 py-3 font-semibold text-muted-foreground">Client</th>
                  <th className="text-left px-4 py-3 font-semibold text-muted-foreground">PTS Ref</th>
                  <th className="text-left px-4 py-3 font-semibold text-muted-foreground">Agent</th>
                  <th className="text-left px-4 py-3 font-semibold text-muted-foreground">Supplier</th>
                  <th className="text-right px-4 py-3 font-semibold text-muted-foreground">Amount</th>
                  <th className="text-left px-4 py-3 font-semibold text-muted-foreground">Status</th>
                  <th className="text-left px-4 py-3 font-semibold text-muted-foreground min-w-64">Latest chase</th>
                  <th className="text-left px-4 py-3 font-semibold text-muted-foreground">Next follow-up</th>
                  <th className="text-left px-4 py-3 font-semibold text-muted-foreground">Departure</th>
                  <th className="text-left px-4 py-3 font-semibold text-muted-foreground">Assigned To</th>
                  <th className="text-right px-4 py-3 font-semibold text-muted-foreground">Action</th>
                </tr>
              </thead>
              <tbody>
                {paginatedItems.map((r) => {
                  const sb = STATUS_BADGE[r.status] ?? STATUS_BADGE.pending;
                  return (
                    <tr key={r.id} className="border-b last:border-0 hover:bg-muted/20 transition-colors">
                      <td className="px-4 py-3">
                        <a
                          href={`/bookings/${r.bookingId}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium hover:underline text-left"
                          title={`Open ${r.clientName ?? "booking"} in a new tab`}
                        >
                          {r.clientName ?? "—"}
                        </a>
                        {r.isLate && (
                          <span className="ml-2 text-xs font-semibold px-1.5 py-0.5 rounded-full" style={{ background: "#fee2e2", color: "#991b1b" }}>Late</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">{r.ptsRef ?? "—"}</td>
                      <td className="px-4 py-3 text-muted-foreground">{r.agentName ?? "—"}</td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span>{r.supplierName}</span>
                          {(r as any).jltCompanyCard && (
                            <span
                              className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
                              style={{ background: "#E6F4F1", color: "#25736F" }}
                              title="Paid on JLT company card — funds return to JLT"
                            >
                              <CreditCard size={10} />
                              JLT Card
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-medium">£{Number(r.amount).toFixed(2)}</td>
                      <td className="px-4 py-3">
                        <span className="text-xs font-semibold px-2 py-0.5 rounded-full" style={{ background: sb.bg, color: sb.color }}>
                          {sb.label}
                        </span>
                        {r.status === "scheduled" && (
                          <p className={`mt-1 text-[10px] font-medium ${isOverdueScheduled(r) ? "text-red-600" : "text-muted-foreground"}`}>
                            Scheduled {daysSinceScheduled(r)} day{daysSinceScheduled(r) === 1 ? "" : "s"} ago
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top">
                        {r.status === "awaiting_agent" ? (
                          r.lastChaseNote ? (
                            <div className="space-y-1">
                              <p className="max-w-sm whitespace-pre-wrap text-xs leading-relaxed text-foreground">{r.lastChaseNote}</p>
                              <p className="text-[10px] text-muted-foreground">
                                {r.lastChasedByName ?? "Admin"}{r.lastChaseAt ? ` · ${format(new Date(r.lastChaseAt), "dd MMM, HH:mm")}` : ""}
                              </p>
                            </div>
                          ) : <span className="text-xs italic text-muted-foreground">No chase note recorded</span>
                        ) : <span className="text-xs text-muted-foreground">—</span>}
                      </td>
                      <td className="px-4 py-3 align-top">
                        {r.status === "awaiting_agent" && r.nextFollowUpAt ? (
                          <div className={`text-xs font-medium ${isFollowUpOverdue(r) ? "text-red-700" : "text-amber-800"}`}>
                            {format(new Date(r.nextFollowUpAt), "dd MMM yyyy")}
                            {isFollowUpOverdue(r) && <p className="mt-0.5 text-[10px] font-semibold">Overdue</p>}
                          </div>
                        ) : <span className="text-xs text-muted-foreground">—</span>}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground text-xs">
                        {r.departureDate ? format(new Date(r.departureDate), "dd MMM yyyy") : "—"}
                      </td>
                      <td className="px-4 py-3">
                        <select
                          className="text-xs border rounded px-1.5 py-1 bg-white min-w-[120px]"
                          aria-label={`Assign reimbursement for ${r.clientName ?? r.supplierName}`}
                          value={(r as any).assignedToId ?? ""}
                          onChange={(e) => assignReimb.mutate({ id: r.id, assignedToId: e.target.value ? Number(e.target.value) : null })}
                        >
                          <option value="">Unassigned</option>
                          {adminUsersForAssign.map((a: any) => (
                            <option key={a.id} value={a.id}>{a.name}</option>
                          ))}
                        </select>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="portal-action-row flex-col items-stretch justify-end sm:flex-row sm:items-center">
                          {r.status === "pending" && r.isLate && (
                            <Button size="sm" variant="outline" className="text-xs h-7" disabled={updateStatus.isPending} onClick={() => handleSchedule(r.id)}>
                              Mark Scheduled
                            </Button>
                          )}
                          {r.status === "pending" && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 border-orange-300 text-xs text-orange-800 hover:bg-orange-50"
                              onClick={() => openAwaitingDialog(r)}
                            >
                              Awaiting agent
                            </Button>
                          )}
                          {r.status === "awaiting_agent" && (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 border-orange-300 text-xs text-orange-800 hover:bg-orange-50"
                                onClick={() => openAwaitingDialog(r)}
                              >
                                Chase again
                              </Button>
                              <Button
                                size="sm"
                                className="h-7 text-xs font-semibold"
                                style={{ background: "#25736F", color: "#FFFFFF" }}
                                disabled={updateStatus.isPending}
                                onClick={() => handleSchedule(r.id)}
                              >
                                Mark Scheduled
                              </Button>
                            </>
                          )}
                          {r.status === "scheduled" && (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                className="text-xs h-7 border-amber-300 text-amber-700 hover:bg-amber-50"
                                disabled={updateStatus.isPending}
                                onClick={() => updateStatus.mutate({ id: r.id, status: "pending" })}
                                title="Reset this reimbursement back to pending — use if PTS did not process the payment"
                              >
                                Reset to Pending
                              </Button>
                              <Button size="sm" className="text-xs h-7 font-semibold" style={{ background: "#25736F", color: "#FFFFFF" }} disabled={updateStatus.isPending} onClick={() => handlePaid(r.id)}>
                                Mark Paid
                              </Button>
                            </>
                          )}
                          {r.status === "paid" && (
                            <span className="text-xs text-muted-foreground">{(r as any).paidAt ? format(new Date((r as any).paidAt), "dd MMM yyyy") : "Paid"}</span>
                          )}
                          {r.isLate && !(r as any).actionedAt && (
                            <button
                              onClick={() => markActioned.mutate({ id: r.id })}
                              disabled={markActioned.isPending}
                              className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium hover:bg-green-100 text-green-700 border border-green-200"
                            >
                              <CheckCircle2 size={10} /> Actioned
                            </button>
                          )}
                          {r.isLate && (r as any).actionedAt && (
                            <span className="text-[10px] text-green-600 font-medium">✓ Actioned</span>
                          )}
                          <button
                            onClick={() => handleDelete(r.id, r.supplierName)}
                            disabled={deleteItem.isPending}
                            title="Delete this reimbursement item"
                            className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium hover:bg-red-50 text-red-500 border border-red-200 ml-1"
                          >
                            <Trash2 size={10} /> Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-col gap-3 border-t bg-muted/20 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-muted-foreground">
              Showing <span className="font-semibold text-foreground">{pageStart + 1}–{Math.min(pageStart + REIMBURSEMENTS_PER_PAGE, filteredItems.length)}</span> of <span className="font-semibold text-foreground">{filteredItems.length}</span> reimbursements
            </p>
            {totalPages > 1 && (
              <div className="flex items-center gap-2 self-end sm:self-auto">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs"
                  disabled={safeCurrentPage === 1}
                  onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                >
                  Previous
                </Button>
                <span className="min-w-20 text-center text-xs text-muted-foreground">
                  Page {safeCurrentPage} of {totalPages}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs"
                  disabled={safeCurrentPage === totalPages}
                  onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))}
                >
                  Next
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
      </section>
      </div>
      <ReimbursementAwaitingAgentDialog
        open={!!awaitingTarget}
        target={awaitingTarget ? {
          id: awaitingTarget.id,
          supplierName: awaitingTarget.supplierName,
          clientName: awaitingTarget.clientName,
        } : null}
        isPending={awaitAgent.isPending}
        onClose={() => setAwaitingTarget(null)}
        onSubmit={submitAwaitingDialog}
      />
    </div>
  );
}
type CardFilter = "all" | "jlt" | "agent";
