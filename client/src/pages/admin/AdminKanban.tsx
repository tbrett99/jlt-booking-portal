import { useState } from "react";
import CopyableRef from "@/components/CopyableRef";
import PtsReferenceImportDialog from "@/components/PtsReferenceImportDialog";
import { trpc } from "@/lib/trpc";
import { Link } from "wouter";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { toast } from "sonner";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Search, ChevronRight, AlertTriangle, Calendar, Clock, Loader2, SlidersHorizontal, MessageSquare, PackageCheck, Eye, EyeOff, ChevronsUpDown, Check, Download, FileSpreadsheet, History } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { format } from "date-fns";

const ALL_STAGES = [
  "New Booking",
  "Creating own PTS file",
  "Incomplete Booking",
  "Query",
  "Reimb Docs Missing",
  "Urgent/Reimb",
  "T/O Package",
  "DP",
  "Added to PTS",
  "Commission Claimable",
  "Commission Claimed",
  "Commission Due for Payment",
  "Commission Paid",
  "Cancelled",
  "Holding Accounts",
];

// Stages loaded by default (active working stages only)
const ACTIVE_STAGES = [
  "New Booking",
  "Creating own PTS file",
  "Incomplete Booking",
  "Query",
  "Reimb Docs Missing",
  "Urgent/Reimb",
  "T/O Package",
  "DP",
  "Holding Accounts",
];

// Stages only loaded when searching or "Show all" is toggled
const ARCHIVED_STAGES = [
  "Added to PTS",
  "Commission Claimable",
  "Commission Claimed",
  "Commission Due for Payment",
  "Commission Paid",
  "Cancelled",
];

const STAGES_REQUIRING_PAYMENT_DATE = [
  "Added to PTS",
  "Commission Claimable",
  "Commission Claimed",
  "Commission Due for Payment",
  "Commission Paid",
  "Holding Accounts",
];

const ATTENTION_AGE_STAGES = new Set([
  "New Booking",
  "Incomplete Booking",
  "Query",
  "Reimb Docs Missing",
  "Urgent/Reimb",
  "T/O Package",
  "DP",
]);

export function getStageAgeGuidance(enteredAt: Date | string | null | undefined) {
  const elapsedMs = Date.now() - new Date(enteredAt ?? Date.now()).getTime();
  const days = Math.max(0, Math.floor(elapsedMs / 86_400_000));
  if (days >= 5) {
    return { label: `${days}d in stage · Needs attention`, color: "#b91c1c", bg: "#fef2f2", border: "#fecaca", urgent: true };
  }
  if (days >= 3) {
    return { label: `${days}d in stage · Review soon`, color: "#b45309", bg: "#fffbeb", border: "#fde68a", urgent: false };
  }
  if (days >= 1) {
    return { label: `${days}d in stage · In progress`, color: "#0369a1", bg: "#f0f9ff", border: "#bae6fd", urgent: false };
  }
  return { label: "New today", color: "#15803d", bg: "#f0fdf4", border: "#bbf7d0", urgent: false };
}

const STAGE_COLORS: Record<string, { bg: string; border: string; dot: string }> = {
  "New Booking": { bg: "#eff6ff", border: "#bfdbfe", dot: "#3b82f6" },
  "Creating own PTS file": { bg: "#eef2ff", border: "#c7d2fe", dot: "#6366f1" },
  "Incomplete Booking": { bg: "#fff7ed", border: "#fed7aa", dot: "#f97316" },
  "Query": { bg: "#fefce8", border: "#fef08a", dot: "#eab308" },
  "Reimb Docs Missing": { bg: "#fef2f2", border: "#fecaca", dot: "#ef4444" },
  "Urgent/Reimb": { bg: "#fff1f2", border: "#fecdd3", dot: "#e11d48" },
  "T/O Package": { bg: "#faf5ff", border: "#e9d5ff", dot: "#a855f7" },
  "DP": { bg: "#fdf2f8", border: "#f5d0fe", dot: "#d946ef" },
  "Added to PTS": { bg: "#f0fdf4", border: "#bbf7d0", dot: "#22c55e" },
  "Commission Claimable": { bg: "#ecfdf5", border: "#70FFE8", dot: "#02E6D2" },
  "Commission Claimed": { bg: "#d1fae5", border: "#6ee7b7", dot: "#059669" },
  "Commission Due for Payment": { bg: "#eff6ff", border: "#bfdbfe", dot: "#2563eb" },
  "Commission Paid": { bg: "#ecfdf5", border: "#86efac", dot: "#16a34a" },
  "Cancelled": { bg: "#f9fafb", border: "#e5e7eb", dot: "#9ca3af" },
  "Holding Accounts": { bg: "#fffbeb", border: "#fde68a", dot: "#d97706" },
};

export default function AdminKanban() {
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<"newest" | "oldest" | "departure_asc" | "departure_desc" | "agent_az">("oldest");
  const [agentFilter, setAgentFilter] = useState<string>("all");
  const [showAllStages, setShowAllStages] = useState(false);
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  const [hiddenStages, setHiddenStages] = useState<Set<string>>(new Set());
  const toggleStage = (stage: string) => setHiddenStages((prev) => {
    const next = new Set(prev);
    if (next.has(stage)) next.delete(stage); else next.add(stage);
    return next;
  });
  const [movingId, setMovingId] = useState<number | null>(null);
  const [pendingMove, setPendingMove] = useState<{ bookingId: number; toStage: string } | null>(null);
  const [guardPaymentDate, setGuardPaymentDate] = useState("");
  const [isSavingGuard, setIsSavingGuard] = useState(false);
  const [queryMove, setQueryMove] = useState<{ bookingId: number } | null>(null);
  const [queryMessage, setQueryMessage] = useState("");
  const [ptsExportDialogOpen, setPtsExportDialogOpen] = useState(false);
  const [ptsHistoryOpen, setPtsHistoryOpen] = useState(false);
  const [ptsImportMounted, setPtsImportMounted] = useState(false);
  const [ptsImportDialogOpen, setPtsImportDialogOpen] = useState(false);
  const utils = trpc.useUtils();

  // When searching or showing all stages, load all stages from the server.
  // Otherwise only load active stages for faster initial load.
  const loadAllStages = showAllStages || search.length > 0;
  const queryStages = loadAllStages ? undefined : ACTIVE_STAGES;

  const { data: bookings = [], isLoading } = trpc.bookings.all.useQuery(
    queryStages ? { stages: queryStages } : {},
    { staleTime: 60000 }
  );
  const { data: allAgents = [] } = trpc.users.listAgents.useQuery();

  // Which stages to show as columns
  const STAGES = loadAllStages ? ALL_STAGES : ACTIVE_STAGES;
  const { data: unreadIds = [] } = trpc.notes.unreadBookingIds.useQuery();
  const unreadSet = new Set(unreadIds);
  const { data: ptsExportPending = { count: 0 } } = trpc.bookings.ptsExportPendingCount.useQuery();
  const { data: ptsExportHistory = [] } = trpc.bookings.ptsExportHistory.useQuery(undefined, {
    enabled: ptsHistoryOpen,
  });
  const downloadPtsExport = (csvContent: string, batchId: number) => {
    const blob = new Blob([`\uFEFF${csvContent}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `pts-import-bookings-batch-${batchId}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };
  const createPtsExport = trpc.bookings.exportNewPtsBookings.useMutation({
    onSuccess: (batch) => {
      utils.bookings.ptsExportPendingCount.invalidate();
      utils.bookings.ptsExportHistory.invalidate();
      setPtsExportDialogOpen(false);
      if (!batch.id || !batch.csvContent) {
        toast.info("There are no new bookings awaiting export to PTS.");
        return;
      }
      downloadPtsExport(batch.csvContent, batch.id);
      toast.success(`${batch.rowCount} new booking${batch.rowCount === 1 ? "" : "s"} exported. They will not appear in a future PTS export.`);
    },
    onError: (err) => toast.error(err.message || "Could not create the PTS export"),
  });
  const downloadPtsExportHistory = trpc.bookings.ptsExportDownload.useMutation({
    onSuccess: (batch) => downloadPtsExport(batch.csvContent, batch.id),
    onError: (err) => toast.error(err.message || "Could not download this PTS export"),
  });
  const moveStage = trpc.bookings.moveStage.useMutation({
    onSuccess: () => {
      utils.bookings.all.invalidate();
      utils.notes.unreadBookingIds.invalidate();
      setMovingId(null);
    },
    onError: (err) => {
      toast.error(err.message || "Failed to move booking");
      setMovingId(null);
    },
  });
  const updateDetails = trpc.bookings.updateAdminFields.useMutation();

  const handleMove = (bookingId: number, newStage: string) => {
    const booking = bookings.find((b) => b.id === bookingId);
    if (
      STAGES_REQUIRING_PAYMENT_DATE.includes(newStage) &&
      booking &&
      !booking.finalSupplierPaymentDate
    ) {
      setPendingMove({ bookingId, toStage: newStage });
      setGuardPaymentDate("");
      return;
    }
    if (newStage === "Query") {
      const firstName = booking?.clientName?.split(" ")[0] ?? "there";
      setQueryMove({ bookingId });
      setQueryMessage(`Hi ${firstName},\n\nWe have a query regarding your booking. Please review the details and respond at your earliest convenience.\n\nThank you,\nJLT Group`);
      return;
    }
    setMovingId(bookingId);
    moveStage.mutate({ bookingId, toStage: newStage });
  };

  const handleSendQueryAndMove = () => {
    if (!queryMove) return;
    setMovingId(queryMove.bookingId);
    moveStage.mutate({ bookingId: queryMove.bookingId, toStage: "Query", queryMessage: queryMessage.trim() || undefined });
    setQueryMove(null);
    setQueryMessage("");
  };

  const handleGuardSaveAndMove = async () => {
    if (!pendingMove || !guardPaymentDate) {
      toast.error("Please enter a Final Supplier Payment Date.");
      return;
    }
    setIsSavingGuard(true);
    try {
      await updateDetails.mutateAsync({
        bookingId: pendingMove.bookingId,
        finalSupplierPaymentDate: new Date(guardPaymentDate),
      });
      setMovingId(pendingMove.bookingId);
      moveStage.mutate({ bookingId: pendingMove.bookingId, toStage: pendingMove.toStage });
      setPendingMove(null);
      setGuardPaymentDate("");
      toast.success("Payment date saved and booking moved.");
    } catch (err: any) {
      toast.error(err.message || "Failed to save payment date");
    } finally {
      setIsSavingGuard(false);
    }
  };

  // Unique agent names for filter dropdown
  const agentNames = allAgents.map((a) => a.name).filter(Boolean).sort() as string[];

  const filtered = bookings
    .filter((b: any) =>
      (!search ||
        b.clientName.toLowerCase().includes(search.toLowerCase()) ||
        (b.topdogRef ?? "").toLowerCase().includes(search.toLowerCase()) ||
        (b.ptsRef ?? "").toLowerCase().includes(search.toLowerCase())) &&
      (agentFilter === "all" || b.agentName === agentFilter)
    )
    .slice()
    .sort((a: any, b: any) => {
      if (sortBy === "newest") return new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime();
      if (sortBy === "oldest") return new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime();
      if (sortBy === "departure_asc") return new Date(a.departureDate).getTime() - new Date(b.departureDate).getTime();
      if (sortBy === "departure_desc") return new Date(b.departureDate).getTime() - new Date(a.departureDate).getTime();
      if (sortBy === "agent_az") return (a.agentName ?? "").localeCompare(b.agentName ?? "");
      return 0;
    });

  const visibleStages = (loadAllStages ? ALL_STAGES : ACTIVE_STAGES).filter((s) => !hiddenStages.has(s));
  const byStage = ALL_STAGES.reduce<Record<string, typeof bookings>>((acc, stage) => {
    acc[stage] = filtered.filter((b) => b.currentStage === stage);
    return acc;
  }, {});

  const pendingBooking = pendingMove ? bookings.find((b) => b.id === pendingMove.bookingId) : null;

  return (
    <div className="portal-page portal-v2-page min-w-0 space-y-4 break-words">
      <div className="flex flex-col gap-3">
        <div className="portal-page-header flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="space-y-1">
            <h1 className="text-2xl font-bold">Booking Pipeline</h1>
            <p className="text-sm text-muted-foreground">{filtered.length} of {bookings.length} bookings</p>
          </div>
          <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => setPtsHistoryOpen(true)}
              title="View previous PTS exports"
            >
              <History size={14} /> Export history
            </Button>
            <Button
              size="sm"
              className="gap-1.5 bg-[#25736F] text-white hover:bg-[#25736F]"
              onClick={() => setPtsExportDialogOpen(true)}
              disabled={ptsExportPending.count === 0}
              title={ptsExportPending.count === 0 ? "No new bookings are awaiting export to PTS" : "Export new bookings awaiting addition to PTS"}
            >
              <FileSpreadsheet size={14} />
              Export new PTS bookings{ptsExportPending.count > 0 ? ` (${ptsExportPending.count})` : ""}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => {
                setPtsImportMounted(true);
                setPtsImportDialogOpen(true);
              }}
            >
              <FileSpreadsheet size={14} /> Import PTS references
            </Button>
          </div>
        </div>

      </div>

      {ptsImportMounted && (
        <PtsReferenceImportDialog
          open={ptsImportDialogOpen}
          onOpenChange={setPtsImportDialogOpen}
        />
      )}

      <Dialog open={ptsExportDialogOpen} onOpenChange={setPtsExportDialogOpen}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><FileSpreadsheet size={18} className="text-[#25736F]" /> Export new PTS bookings</DialogTitle>
            <DialogDescription className="leading-relaxed pt-2">
              This will create a CSV using the PTS import template for the <strong>{ptsExportPending.count}</strong> booking{ptsExportPending.count === 1 ? "" : "s"} still awaiting addition to PTS. Each exported booking is recorded in an export ledger and cannot appear in a later export.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <strong>Before importing:</strong> review the generated CSV. This export does not move booking pipeline stages; move a booking to <em>Added to PTS</em> after it has been imported successfully.
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPtsExportDialogOpen(false)} disabled={createPtsExport.isPending}>Cancel</Button>
            <Button className="gap-1.5 bg-[#25736F] text-white hover:bg-[#25736F]" onClick={() => createPtsExport.mutate()} disabled={createPtsExport.isPending}>
              {createPtsExport.isPending ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              Generate and download
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={ptsHistoryOpen} onOpenChange={setPtsHistoryOpen}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><History size={18} /> PTS export history</DialogTitle>
            <DialogDescription>Prior exports are immutable and can be downloaded again without re-exporting their bookings.</DialogDescription>
          </DialogHeader>
          <div className="max-h-[55vh] overflow-y-auto space-y-2">
            {ptsExportHistory.length === 0 ? (
              <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No PTS booking exports have been created yet.</p>
            ) : ptsExportHistory.map((batch) => (
              <div key={batch.id} className="min-w-0 flex-wrap flex items-center justify-between gap-3 rounded-lg border p-3">
                <div>
                  <p className="font-medium text-sm">Batch #{batch.id} · {batch.rowCount} booking{batch.rowCount === 1 ? "" : "s"}</p>
                  <p className="text-xs text-muted-foreground">{format(new Date(batch.createdAt), "dd MMM yyyy, HH:mm")} · Exported by {batch.exportedByName ?? "Unknown user"}</p>
                </div>
                <Button variant="outline" size="sm" className="gap-1.5" onClick={() => downloadPtsExportHistory.mutate({ batchId: batch.id })} disabled={downloadPtsExportHistory.isPending}>
                  <Download size={13} /> Download
                </Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

<section aria-label="Booking board scope" className="portal-panel portal-booking-board-controls min-w-0 p-4 space-y-3"><h2 className="text-sm font-semibold">Focus the booking board</h2><div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(16rem,1fr)_minmax(0,2fr)] lg:items-end"><div className="min-w-0 space-y-1"><label htmlFor="pipeline-search" className="block text-xs font-medium">Search bookings</label><div className="relative">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="pipeline-search"
              placeholder="Search by client, Topdog ref, PTS ref..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            /></div>
          </div>
        {/* Filter & Sort bar */}
        <div className="portal-filters flex flex-wrap items-center gap-2">
          <SlidersHorizontal size={14} className="text-muted-foreground" />
          <span className="text-xs font-medium text-muted-foreground mr-1">Sort:</span>
          <Select value={sortBy} onValueChange={(v) => setSortBy(v as typeof sortBy)}>
            <SelectTrigger className="h-7 text-xs w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="newest">Newest first</SelectItem>
              <SelectItem value="oldest">Oldest first</SelectItem>
              <SelectItem value="departure_asc">Departure ↑ (soonest)</SelectItem>
              <SelectItem value="departure_desc">Departure ↓ (latest)</SelectItem>
              <SelectItem value="agent_az">Agent A–Z</SelectItem>
            </SelectContent>
          </Select>
          {agentNames.length > 0 && (
            <>
              <span className="text-xs font-medium text-muted-foreground ml-2">Agent:</span>
              <Popover open={agentPickerOpen} onOpenChange={setAgentPickerOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" role="combobox" className="h-7 text-xs w-48 justify-between font-normal">
                    {agentFilter === "all" ? "All agents" : agentFilter}
                    <ChevronsUpDown size={12} className="ml-1 opacity-50 shrink-0" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-56 p-0" align="start">
                  <Command>
                    <CommandInput placeholder="Search agents…" className="h-8 text-xs" />
                    <CommandList>
                      <CommandEmpty>No agent found.</CommandEmpty>
                      <CommandGroup>
                        <CommandItem value="all" onSelect={() => { setAgentFilter("all"); setAgentPickerOpen(false); }}>
                          <Check size={12} className={cn("mr-2", agentFilter === "all" ? "opacity-100" : "opacity-0")} />
                          All agents
                        </CommandItem>
                        {agentNames.map((name) => (
                          <CommandItem key={name} value={name} onSelect={() => { setAgentFilter(name); setAgentPickerOpen(false); }}>
                            <Check size={12} className={cn("mr-2", agentFilter === name ? "opacity-100" : "opacity-0")} />
                            {name}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </>
          )}
          <button
            onClick={() => setShowAllStages((v) => !v)}
            className={`ml-2 flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full border transition-all ${
              showAllStages
                ? "bg-amber-50 border-amber-300 text-amber-700 font-semibold"
                : "border-dashed border-muted-foreground/40 text-muted-foreground hover:text-foreground"
            }`}
            title={showAllStages ? "Hide archived stages (Added to PTS, Commission Claimable, Commission Claimed, Cancelled)" : "Show all stages including archived"}
          >
            {showAllStages ? <EyeOff size={12} /> : <Eye size={12} />}
            {showAllStages ? "Hide archived stages" : "Show all stages"}
          </button>
          {(search || agentFilter !== "all" || sortBy !== "oldest") && (
            <button
              onClick={() => { setSearch(""); setAgentFilter("all"); setSortBy("oldest"); }}
              className="ml-auto text-xs underline text-muted-foreground hover:text-foreground"
            >
              Clear filters
            </button>
          )}
        </div>
        </div>
        {/* Stage visibility filter chips */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground self-center mr-1">Show stages:</span>
          {STAGES.map((stage) => {
            const colors = STAGE_COLORS[stage] ?? { dot: "#9ca3af", border: "#e5e7eb" };
            const isHidden = hiddenStages.has(stage);
            return (
              <button
                key={stage}
                onClick={() => toggleStage(stage)}
                className={`text-xs px-2 py-0.5 rounded-full border transition-all ${
                  isHidden ? "opacity-40 line-through" : ""
                }`}
                style={{
                  borderColor: isHidden ? "#d1d5db" : colors.dot,
                  background: isHidden ? "#f3f4f6" : colors.dot + "20",
                  color: isHidden ? "#9ca3af" : colors.dot,
                }}
                title={isHidden ? `Show ${stage}` : `Hide ${stage}`}
              >
                {stage} ({byStage[stage]?.length ?? 0})
              </button>
            );
          })}
          {hiddenStages.size > 0 && (
            <button
              onClick={() => setHiddenStages(new Set())}
              className="text-xs px-2 py-0.5 rounded-full border border-dashed text-muted-foreground hover:text-foreground"
            >
              Show all
            </button>
          )}
        </div></section>

<div className="portal-v2-workspace portal-v2-workspace-single portal-booking-pipeline-full-width min-w-0">
<main aria-label="Booking stage board" className="portal-v2-main min-w-0">      {isLoading ? (
        <div className="flex justify-center py-20">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2" style={{ borderColor: '#B6DDD8' }} />
        </div>
      ) : (
        <div className="portal-table-scroll overflow-x-auto pb-4">
          <div className="flex flex-col gap-4 min-w-0 sm:flex-row sm:min-w-max">
            {visibleStages.map((stage) => {
              const cols = byStage[stage] ?? [];
              const colors = STAGE_COLORS[stage] ?? { bg: "#f9fafb", border: "#e5e7eb", dot: "#9ca3af" };
              return (
                <div
                  key={stage}
                  className="w-full sm:w-72 flex-shrink-0 rounded-xl border-2 overflow-hidden"
                  style={{ background: colors.bg, borderColor: colors.border }}
                >
                  {/* Column header */}
                  <div className="px-3 py-2.5 border-b" style={{ borderColor: colors.border }}>
                    <div className="flex items-center gap-2">
                      <div className="w-2.5 h-2.5 rounded-full" style={{ background: colors.dot }} />
                      <span className="text-xs font-semibold text-foreground">{stage}</span>
                      <span className="ml-auto text-xs font-bold px-1.5 py-0.5 rounded-full"
                        style={{ background: colors.dot + '30', color: colors.dot }}>
                        {cols.length}
                      </span>
                    </div>
                  </div>

                  {/* Cards */}
                  <div className="p-2 space-y-2 min-h-[200px] max-h-[calc(100vh-280px)] overflow-y-auto">
                    {cols.map((booking) => {
                      const missingDate = !booking.finalSupplierPaymentDate;
                      const stageAge = ATTENTION_AGE_STAGES.has(stage)
                        ? getStageAgeGuidance((booking as any).currentStageEnteredAt)
                        : null;
                      return (
                        <div
                          key={booking.id}
                          className="bg-white rounded-lg border p-3 shadow-sm hover:shadow-md transition-shadow"
                          style={{ borderColor: colors.border }}
                        >
                          <div className="min-w-0 flex-wrap flex items-start justify-between gap-2">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-1.5">
                                <p className="font-semibold text-sm truncate">{booking.clientName}</p>
                                {unreadSet.has(booking.id) && (
                                  <span
                                    className="flex-shrink-0 flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full"
                                    style={{ background: '#fef3c7', color: '#92400e' }}
                                    title="Unread agent message"
                                  >
                                    <MessageSquare size={9} />
                                    New
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-muted-foreground mt-0.5">
                                <Calendar size={10} className="inline mr-1 opacity-60" />
                                {format(new Date(booking.departureDate), "dd MMM yyyy")}
                              </p>
                              {booking.agentName && (
                                <p className="text-xs mt-0.5 font-medium" style={{ color: '#7c3aed' }}>
                                  {booking.agentName}
                                </p>
                              )}
                              {booking.topdogRef && (
                                <CopyableRef value={booking.topdogRef} label="Topdog ref" />
                              )}
                              {booking.ptsRef && (
                                <CopyableRef value={booking.ptsRef} label="PTS ref" />
                              )}
                              {stageAge && (
                                <div
                                  className="mt-2 flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-xs font-semibold"
                                  style={{ background: stageAge.bg, borderColor: stageAge.border, color: stageAge.color }}
                                  title={`This booking entered ${stage} on ${format(new Date((booking as any).currentStageEnteredAt ?? booking.createdAt), "dd MMM yyyy HH:mm")}`}
                                >
                                  {stageAge.urgent ? <AlertTriangle size={12} /> : <Clock size={12} />}
                                  <span>{stageAge.label}</span>
                                </div>
                              )}
                              <div className="flex flex-wrap gap-1 mt-1">
                                {booking.reimbursementsRequired && (
                                  <span className="text-xs px-1.5 py-0.5 rounded font-semibold"
                                    style={{ background: '#dbeafe', color: '#1e3a5f' }}>
                                    Reimbursement
                                  </span>
                                )}
                                {booking.reimbursementsRequired && !booking.reimbursementDocUrl && (
                                  <span className="text-xs px-1.5 py-0.5 rounded"
                                    style={{ background: '#fee2e2', color: '#991b1b' }}>
                                    Docs missing
                                  </span>
                                )}
                                {(booking as any).suppliersAndDocsAddedToPts && (
                                  <span className="text-xs px-1.5 py-0.5 rounded flex items-center gap-0.5 font-semibold"
                                    style={{ background: '#dcfce7', color: '#15803d' }}
                                    title="Suppliers & Docs Added to PTS">
                                    <PackageCheck size={10} />
                                    Suppliers &amp; Docs
                                  </span>
                                )}
                                {missingDate && (
                                  <span className="text-xs px-1.5 py-0.5 rounded flex items-center gap-0.5"
                                    style={{ background: '#fef3c7', color: '#92400e' }}>
                                    <AlertTriangle size={9} />
                                    No payment date
                                  </span>
                                )}
                                {(() => {
                                  const orbitPct = (booking as any).orbitMarginPct != null ? Number((booking as any).orbitMarginPct) : null;
                                  if (orbitPct === null) return null;
                                  if (orbitPct >= 5) return null;
                                  return (
                                    <span className="text-xs px-1.5 py-0.5 rounded flex items-center gap-0.5"
                                      style={{ background: '#fee2e2', color: '#991b1b' }}>
                                      <AlertTriangle size={9} />
                                      {orbitPct.toFixed(1)}% margin
                                    </span>
                                  );
                                })()}
                              </div>
                            </div>
                            <Link href={`/bookings/${booking.id}`}>
                              <button className="p-1 rounded hover:bg-muted flex-shrink-0">
                                <ChevronRight size={14} className="text-muted-foreground" />
                              </button>
                            </Link>
                          </div>

                          {/* Move to stage */}
                          <div className="mt-2 pt-2 border-t" style={{ borderColor: colors.border }}>
                            {movingId === booking.id ? (
                              <div className="flex items-center justify-center py-1">
                                <Loader2 size={14} className="animate-spin text-muted-foreground" />
                              </div>
                            ) : (
                              <select
                                className="w-full text-xs border rounded px-2 py-1 bg-white cursor-pointer"
                                value={booking.currentStage}
                                onChange={(e) => handleMove(booking.id, e.target.value)}
                              >
                                {STAGES.map((s) => (
                                  <option key={s} value={s}>{s}</option>
                                ))}
                              </select>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {cols.length === 0 && (
                      <div className="flex items-center justify-center h-20">
                        <p className="text-xs text-muted-foreground">No bookings</p>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

</main>

</div>
      {/* Query Message Dialog */}
      {(() => {
        const queryBooking = queryMove ? bookings.find((b) => b.id === queryMove.bookingId) : null;
        return (
          <Dialog open={!!queryMove} onOpenChange={(open) => { if (!open) { setQueryMove(null); setQueryMessage(""); } }}>
            <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-lg">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <span className="inline-flex items-center justify-center w-7 h-7 rounded-full text-sm font-bold" style={{ background: '#fefce8', color: '#854d0e' }}>?</span>
                  Send Query to Agent
                </DialogTitle>
                <DialogDescription>
                  {queryBooking && (
                    <>Compose a message for <strong>{queryBooking.clientName}</strong>. It will be posted as a shared note visible to the agent and trigger a query notification email.</>
                  )}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-2 py-2">
                <Label className="text-sm font-medium">Message to Agent</Label>
                <textarea
                  className="w-full min-h-[140px] rounded-md border border-input bg-background px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-ring"
                  value={queryMessage}
                  onChange={(e) => setQueryMessage(e.target.value)}
                  placeholder="Describe the query for the agent..."
                  autoFocus
                />
                <p className="text-xs text-muted-foreground">This will also move the booking to the <strong>Query</strong> stage.</p>
              </div>
              <DialogFooter className="gap-2">
                <Button variant="outline" onClick={() => { setQueryMove(null); setQueryMessage(""); }}>Cancel</Button>
                <Button
                  onClick={handleSendQueryAndMove}
                  disabled={moveStage.isPending}
                  style={{ background: '#eab308', color: '#fff' }}
                >
                  {moveStage.isPending ? <Loader2 size={14} className="animate-spin mr-2" /> : null}
                  Send &amp; Move to Query
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        );
      })()}

      {/* Payment Date Guard Dialog */}
      <Dialog open={!!pendingMove} onOpenChange={(open) => { if (!open) { setPendingMove(null); setGuardPaymentDate(""); } }}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle size={18} className="text-amber-500" />
              Final Supplier Payment Date Required
            </DialogTitle>
            <DialogDescription>
              {pendingBooking && (
                <>
                  <strong>{pendingBooking.clientName}</strong> cannot be moved to{" "}
                  <strong>"{pendingMove?.toStage}"</strong> without a Final Supplier Payment Date.
                  Enter it below to continue.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label className="text-sm">Final Supplier Payment Date</Label>
            <Input
              type="date"
              value={guardPaymentDate}
              onChange={(e) => setGuardPaymentDate(e.target.value)}
              className="h-9"
              autoFocus
            />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => { setPendingMove(null); setGuardPaymentDate(""); }}>
              Cancel
            </Button>
            <Button
              onClick={handleGuardSaveAndMove}
              disabled={isSavingGuard || !guardPaymentDate}
              style={{ background: '#25736F', color: '#FFFFFF' }}
            >
              {isSavingGuard ? <Loader2 size={14} className="animate-spin mr-2" /> : null}
              Save &amp; Move
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
