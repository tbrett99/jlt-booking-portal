import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { Link } from "wouter";
import { User, Calendar, ArrowRight, FileText, Clock, XCircle, Loader2, EyeOff, Eye } from "lucide-react";
import { useMemo, useState } from "react";
import { differenceInDays, format } from "date-fns";
import AmendmentMessageThread from "@/components/AmendmentMessageThread";
import AmendmentListFilterControls, { useAmendmentFilterClock } from "@/components/AmendmentListFilters";
import { useAuth } from "@/_core/hooks/useAuth";
import { DEFAULT_AMENDMENT_FILTERS, amendmentDate, amendmentDepartureDays, amendmentDepartureLabel, amendmentStage, filterAndSortAmendments, type AmendmentListFilters } from "@shared/amendment-list";

function AgeBadge({ createdAt }: { createdAt: string | Date }) {
  const createdDate = amendmentDate(createdAt);
  if (!createdDate) return null;
  const days = differenceInDays(new Date(), createdDate);
  const color = days >= 7 ? { bg: '#fee2e2', text: '#991b1b' } : days >= 3 ? { bg: '#fef3c7', text: '#92400e' } : { bg: '#f0fdf4', text: '#166534' };
  return (
    <span className="inline-flex items-center gap-0.5 text-xs px-1.5 py-0.5 rounded-full font-medium" style={{ background: color.bg, color: color.text }}>
      <Clock size={9} />{days === 0 ? 'Today' : `${days}d`}
    </span>
  );
}

const STAGES = ["To Do", "In Progress", "Actioned"] as const;
type Stage = (typeof STAGES)[number];

const STAGE_COLORS: Record<Stage, string> = {
  "To Do": "bg-amber-100 text-amber-800 border-amber-300",
  "In Progress": "bg-blue-100 text-blue-800 border-blue-300",
  "Actioned": "bg-emerald-100 text-emerald-800 border-emerald-300",
};

const ACTIVE_STAGES = ["To Do", "In Progress"] as const;

export default function AdminAmendmentKanban() {
  const { data: amendments, refetch, isLoading, isError, isFetching } = trpc.amendments.all.useQuery(undefined, {
    staleTime: 60000,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
  const { data: adminUsers = [] } = trpc.users.listAdmins.useQuery();
  const { user } = useAuth();
  const now = useAmendmentFilterClock();
  const [filters, setFilters] = useState<AmendmentListFilters>({ ...DEFAULT_AMENDMENT_FILTERS });
  const [showActioned, setShowActioned] = useState(false);
  // Keep the complete authorized pipeline source, including reimbursement docs.
  // A failed refresh must not leave cached records or actions on screen.
  const rows = useMemo(() => isError ? [] : (amendments ?? []), [amendments, isError]);
  const filteredAmendments = useMemo(
    () => filterAndSortAmendments(rows, filters, now, user?.id),
    [rows, filters, now, user?.id]
  );
  const updatePipeline = trpc.amendments.updatePipeline.useMutation({
    onSuccess: () => { refetch(); toast.success("Amendment updated"); },
    onError: (e) => toast.error(e.message),
  });

  const byStage = (stage: Stage) =>
    filteredAmendments.filter((a) => amendmentStage(a) === stage);

  const rejectedAmendments = filteredAmendments.filter((a) => a.status === "rejected");
  const actionedCount = byStage("Actioned").length;

  const moveStage = (amendmentId: number, stage: Stage) => {
    updatePipeline.mutate({ amendmentId, pipelineStage: stage });
  };

  const assignTo = (amendmentId: number, userId: number | null) => {
    updatePipeline.mutate({ amendmentId, assignedToId: userId });
  };

  // An explicit stage filter wins over the optional Actioned column toggle.
  const visibleStages: readonly Stage[] = filters.stage === "rejected" ? []
    : filters.stage === "Actioned" ? ["Actioned"]
    : filters.stage === "To Do" || filters.stage === "In Progress" ? [filters.stage]
    : filters.stage === "pending" ? ACTIVE_STAGES
    : showActioned ? STAGES : ACTIVE_STAGES;
  const shownCount = visibleStages.reduce((count, stage) => count + byStage(stage).length, 0) + rejectedAmendments.length;

  return (
    <div className="portal-page portal-v2-page portal-list-full-width min-w-0 p-3 sm:p-6 space-y-6 break-words">
      <div className="portal-page-header flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold text-foreground">Amendment Pipeline</h1>
          <p className="text-muted-foreground text-sm mt-1">Manage and track all amendment requests across stages</p>
        </div>
        {!isError && !isLoading && filters.stage === "all" && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowActioned((v) => !v)}
          className="shrink-0 flex items-center gap-1.5 text-xs"
        >
          {showActioned ? <EyeOff size={14} /> : <Eye size={14} />}
          {showActioned ? "Hide Actioned" : `Show Actioned (${actionedCount})`}
        </Button>
        )}
      </div>

<div className="portal-v2-workspace portal-v2-workspace-single grid items-start gap-6">
<section aria-label="Amendment filters and scope" className="min-w-0 space-y-4"><section aria-label="Pipeline scope and sorting" className="amendment-board-controls rounded-xl border bg-card p-4 space-y-3">
<h2 className="text-sm font-semibold">Focus the amendment board</h2>      <AmendmentListFilterControls
        filters={filters}
        onChange={setFilters}
        rows={rows}
        currentUserId={user?.id}
        matchedCount={shownCount}
        totalCount={rows.length}
      />

      <p className="text-xs text-muted-foreground">Sorting applies within each stage.</p>


</section>
</section>
<main aria-label="Amendment stage board" className="portal-v2-main min-w-0 space-y-4">
      {isError ? (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 space-y-3">
          <p className="text-sm text-red-800">Unable to load amendments. Previously loaded records are hidden until a successful refresh.</p>
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
            {isFetching ? "Retrying..." : "Try again"}
          </Button>
        </div>
      ) : isLoading ? (
        <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground py-8">
          <Loader2 size={16} className="animate-spin" /> Loading amendments...
        </div>
      ) : (
      <>
      <div className={`portal-form-grid grid grid-cols-1 gap-6 ${visibleStages.length === 3 ? 'md:grid-cols-3' : visibleStages.length === 2 ? 'md:grid-cols-2' : ''}`}>
        {visibleStages.map((stage) => (
          <div key={stage} data-amendment-stage={stage} className="space-y-3">
            <div className={`flex items-center justify-between px-3 py-2 rounded-lg border ${STAGE_COLORS[stage]}`}>
              <span className="font-semibold text-sm">{stage}</span>
              <Badge variant="outline" className="text-xs">{byStage(stage).length}</Badge>
            </div>

            {byStage(stage).map((amendment) => (
              <AmendmentCard
                key={amendment.id}
                amendment={amendment}
                stage={stage}
                stages={STAGES}
                adminUsers={adminUsers}
                onMoveStage={moveStage}
                onAssign={assignTo}
                onReject={refetch}
              />
            ))}

            {byStage(stage).length === 0 && (
              <div className="text-center py-8 text-muted-foreground text-sm border-2 border-dashed rounded-lg">
                No amendments
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Rejected amendments section */}
      {rejectedAmendments.length > 0 && (
        <section aria-label="Rejected amendment archive" className="space-y-3">
          <div className="flex items-center justify-between px-3 py-2 rounded-lg border bg-red-50 text-red-800 border-red-300">
            <span className="font-semibold text-sm flex items-center gap-2"><XCircle size={14} /> Rejected</span>
            <Badge variant="outline" className="text-xs">{rejectedAmendments.length}</Badge>
          </div>
          <div className="portal-form-grid grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {rejectedAmendments.map((amendment) => (
              <RejectedAmendmentCard key={amendment.id} amendment={amendment} />
            ))}
          </div>
        </section>
      )}
      {filteredAmendments.length === 0 && (
        <p role="status" className="text-center text-sm text-muted-foreground py-4">No amendments match these filters.</p>
      )}
      </>
      )}
</main>
</div>
    </div>
  );
}

const LINE_ITEM_LABELS: Record<string, { label: string; prefix: string; color: string; textColor: string }> = {
  add_supplier:    { label: "Add",         prefix: "+", color: "#d1fae5", textColor: "#065f46" },
  remove_supplier: { label: "Remove",      prefix: "−", color: "#fee2e2", textColor: "#991b1b" },
  change_cost:     { label: "Change Cost", prefix: "~", color: "#fef3c7", textColor: "#92400e" },
  other:           { label: "Other",       prefix: "•", color: "#ede9fe", textColor: "#5b21b6" },
};

/**
 * Deliberately labelled booking context so the pipeline can be triaged without
 * opening each booking simply to identify the agent, travel date or request age.
 */
export function AmendmentBookingContext({ amendment, now = new Date() }: { amendment: any; now?: Date }) {
  const submittedAt = amendmentDate(amendment.createdAt);
  const departureDate = amendmentDate(amendment.departureDate);
  // The page owns the only calendar timer; card contexts just recompute on render.
  const departureDays = amendmentDepartureDays(amendment.departureDate, now);
  const urgent = departureDays != null && departureDays >= 0 && departureDays < 7;

  return (
    <div className="grid grid-cols-1 gap-1.5 text-xs text-muted-foreground sm:grid-cols-3">
      <div className="min-w-0">
        <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/80">Agent</span>
        <span className="flex items-center gap-1 font-medium text-foreground truncate" title={amendment.agentName ?? "Agent unavailable"}>
          <User className="h-3 w-3 shrink-0 text-[#25736F]" />
          {amendment.agentName ?? "Agent unavailable"}
        </span>
      </div>
      <div>
        <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/80">Departure</span>
        <span className="flex items-center gap-1 font-medium text-foreground">
          <Calendar className="h-3 w-3 shrink-0 text-[#25736F]" />
          {departureDate ? format(departureDate, "dd MMM yyyy") : "Not recorded"}
        </span>
        <span className={`mt-1 inline-flex rounded px-1.5 py-0.5 text-[10px] font-medium ${urgent ? 'bg-amber-100 text-amber-800' : 'bg-muted text-muted-foreground'}`}>
          {amendmentDepartureLabel(amendment, now)}
        </span>
      </div>
      <div>
        <span className="block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/80">Submitted</span>
        <span className="flex items-center gap-1 font-medium text-foreground" title="Displayed in your local time">
          <Clock className="h-3 w-3 shrink-0 text-[#25736F]" />
          {submittedAt ? format(submittedAt, "dd MMM yyyy, HH:mm") : "Not recorded"}
        </span>
      </div>
    </div>
  );
}

function RejectedAmendmentCard({ amendment }: { amendment: any }) {
  return (
    <Card data-amendment-id={amendment.id} className="portal-panel shadow-sm border-l-4 border-l-red-400 opacity-80">
      <CardHeader className="pb-2 pt-3 px-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-wrap flex-1">
            <Link href={`/bookings/${amendment.bookingId}?from=amendments`}>
              <span className="font-semibold text-sm text-foreground hover:text-[#25736F] cursor-pointer block truncate">
                {amendment.clientName ?? `Booking #${amendment.bookingId}`}
              </span>
            </Link>
          </div>
          <Badge className="text-xs bg-red-100 text-red-800 border-red-300 shrink-0">Rejected</Badge>
        </div>
      </CardHeader>
      <CardContent className="px-4 pb-3 space-y-3">
        <AmendmentBookingContext amendment={amendment} />
        {amendment.rejectionReason && (
          <div>
          <p className="text-xs text-muted-foreground font-medium mb-0.5">Rejection reason:</p>
          <p className="text-xs text-red-800 bg-red-50 rounded p-2">{amendment.rejectionReason}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function RejectModal({
  open,
  onClose,
  amendmentId,
  bookingId,
  clientName,
  onSuccess,
}: {
  open: boolean;
  onClose: () => void;
  amendmentId: number;
  bookingId: number;
  clientName: string;
  onSuccess: () => void;
}) {
  const [reason, setReason] = useState("");
  const rejectMutation = trpc.amendments.reject.useMutation({
    onSuccess: () => {
      toast.success("Amendment rejected — agent has been notified by email");
      setReason("");
      onClose();
      onSuccess();
    },
    onError: (e) => toast.error(e.message),
  });

  const handleSubmit = () => {
    if (!reason.trim()) { toast.error("Please provide a rejection reason"); return; }
    rejectMutation.mutate({ amendmentId, bookingId, reason: reason.trim() });
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) { setReason(""); onClose(); } }}>
      <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-red-700">
            <XCircle size={18} /> Reject Amendment
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <p className="text-sm text-muted-foreground">
            You are rejecting the amendment for <strong>{clientName}</strong>. The agent will be notified by email with your reason and asked to resubmit correctly.
          </p>
          <div className="space-y-1.5">
            <Label className="text-sm font-medium">Reason for rejection <span className="text-destructive">*</span></Label>
            <Textarea
              placeholder="e.g. You have selected 'Change Cost' but have not provided the final balance NET amount due to the supplier. Please resubmit with the exact NET amount owed less any deposit already paid."
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="min-h-[120px] text-sm"
              autoFocus
            />
          </div>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => { setReason(""); onClose(); }} disabled={rejectMutation.isPending}>
            Cancel
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={rejectMutation.isPending || !reason.trim()}
            className="bg-red-600 hover:bg-red-700 text-white"
          >
            {rejectMutation.isPending ? <><Loader2 size={14} className="animate-spin mr-1.5" />Rejecting...</> : "Reject & Notify Agent"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AmendmentCard({
  amendment,
  stage,
  stages,
  adminUsers,
  onMoveStage,
  onAssign,
  onReject,
}: {
  amendment: any;
  stage: Stage;
  stages: readonly Stage[];
  adminUsers: any[];
  onMoveStage: (id: number, stage: Stage) => void;
  onAssign: (id: number, userId: number | null) => void;
  onReject: () => void;
}) {
  const [showMove, setShowMove] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [showRejectModal, setShowRejectModal] = useState(false);
  const assignedUser = adminUsers.find((u) => u.id === amendment.assignedToId);
  const details: string = amendment.details ?? "";
  const isLong = details.length > 200;
  const currentIdx = stages.indexOf(stage);

  const isReimb = !!amendment.isReimbursementDoc;

  // Fetch structured line items for this amendment
  const { data: lineItems = [] } = trpc.amendments.getLineItems.useQuery(
    { amendmentId: amendment.id },
    { enabled: !isReimb }
  );
  const hasLineItems = lineItems.length > 0;

  return (
    <>
      <Card data-amendment-id={amendment.id} className={`portal-panel shadow-sm hover:shadow-md transition-shadow border-l-4 ${isReimb ? 'border-l-red-500' : 'border-l-[#70FFE8]'}`}>
        {isReimb && (
          <div className="flex items-center gap-2 px-4 pt-3 pb-1">
            <div className="flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-bold" style={{ background: '#fee2e2', color: '#991b1b' }}>
              <FileText size={12} />
              REIMBURSEMENT DOCS UPLOADED
            </div>
            <span className="text-xs text-red-600 font-medium">Action required</span>
          </div>
        )}
        <CardHeader className="pb-2 pt-3 px-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-wrap flex-1">
              <Link href={`/bookings/${amendment.bookingId}?from=amendments`}>
                <span className="font-semibold text-sm text-foreground hover:text-[#25736F] cursor-pointer block truncate">
                  {amendment.clientName ?? `Booking #${amendment.bookingId}`}
                </span>
              </Link>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-0.5">
                {amendment.ptsRef && (
                  <span className="text-xs text-muted-foreground">PTS: {amendment.ptsRef}</span>
                )}
                {amendment.topdogRef && (
                  <span className="text-xs text-muted-foreground">TD: {amendment.topdogRef}</span>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <AgeBadge createdAt={amendment.createdAt} />
              <Badge variant="outline" className="text-xs">#{amendment.id}</Badge>
            </div>
          </div>
        </CardHeader>
        <CardContent className="px-4 pb-3 space-y-3">
          <AmendmentBookingContext amendment={amendment} />
          {isReimb ? (
            <div className="flex items-center gap-2 p-2 rounded" style={{ background: '#fff7ed' }}>
              <FileText size={14} style={{ color: '#92400e' }} className="flex-shrink-0" />
              <p className="text-sm text-foreground">{amendment.details}</p>
            </div>
          ) : hasLineItems ? (
            // Structured line items view
            <div className="space-y-1.5">
              {(lineItems as any[]).map((li: any) => {
                const cfg = LINE_ITEM_LABELS[li.type] ?? LINE_ITEM_LABELS.other;
                return (
                  <div key={li.id} className="flex items-start gap-2 rounded px-2 py-1.5" style={{ background: cfg.color }}>
                    <span className="font-bold text-xs mt-0.5 flex-shrink-0" style={{ color: cfg.textColor }}>{cfg.prefix}</span>
                    <div className="min-w-0">
                      <span className="text-xs font-semibold" style={{ color: cfg.textColor }}>{cfg.label}</span>
                      {li.supplierName && <span className="text-xs text-foreground ml-1 font-medium">{li.supplierName}</span>}
                      {li.type === "change_cost" && li.oldCost && li.cost && (
                        <span className="text-xs text-muted-foreground ml-1">£{li.oldCost} → £{li.cost}</span>
                      )}
                      {li.type !== "change_cost" && li.cost && (
                        <span className="text-xs text-muted-foreground ml-1">— £{li.cost}</span>
                      )}
                      {li.notes && <p className="text-xs text-muted-foreground mt-0.5">{li.notes}</p>}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            // Legacy free-text fallback
            <div className="bg-muted/50 rounded p-2 space-y-1">
              <p className={`text-sm text-foreground whitespace-pre-wrap ${!expanded && isLong ? 'line-clamp-4' : ''}`}>
                {details}
              </p>
              {isLong && (
                <button
                  onClick={() => setExpanded((v) => !v)}
                  className="text-xs font-medium hover:underline"
                  style={{ color: '#25736F' }}
                >
                  {expanded ? 'Show less' : 'Show more'}
                </button>
              )}
            </div>
          )}

          <AmendmentMessageThread amendmentId={amendment.id} bookingId={amendment.bookingId} />

          {/* Assignee */}
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground flex items-center gap-1">
              <User className="w-3 h-3" /> Assigned to
            </label>
            <Select
              value={amendment.assignedToId ? String(amendment.assignedToId) : "unassigned"}
              onValueChange={(val) => onAssign(amendment.id, val === "unassigned" ? null : Number(val))}
            >
              <SelectTrigger className="h-7 text-xs">
                <SelectValue placeholder="Unassigned" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="unassigned">Unassigned</SelectItem>
                {adminUsers.map((u) => (
                  <SelectItem key={u.id} value={String(u.id)}>{u.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Stage movement + Reject */}
          <div className="min-w-0 flex-wrap flex gap-1 items-center portal-action-row max-sm:flex-col max-sm:items-stretch">
            {stages.filter((s) => s !== stage).map((s) => (
              <Button
                key={s}
                variant="outline"
                size="sm"
                className="h-6 text-xs px-2"
                onClick={() => onMoveStage(amendment.id, s)}
              >
                <ArrowRight className="w-3 h-3 mr-1" />
                {s}
              </Button>
            ))}
            <Button
              variant="outline"
              size="sm"
              className="h-6 text-xs px-2 border-red-300 text-red-700 hover:bg-red-50 hover:border-red-400 ml-auto"
              onClick={() => setShowRejectModal(true)}
            >
              <XCircle className="w-3 h-3 mr-1" />
              Reject
            </Button>
          </div>
        </CardContent>
      </Card>

      <RejectModal
        open={showRejectModal}
        onClose={() => setShowRejectModal(false)}
        amendmentId={amendment.id}
        bookingId={amendment.bookingId}
        clientName={amendment.clientName ?? `Booking #${amendment.bookingId}`}
        onSuccess={onReject}
      />
    </>
  );
}
