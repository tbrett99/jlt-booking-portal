import { useState, useMemo, useEffect } from "react";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { Link } from "wouter";
import { AlertCircle, Calendar, CheckCircle2, User, Square, CheckSquare, CalendarClock, Minus, Zap, AlertTriangle } from "lucide-react";
import { format, formatDistanceToNow, isPast } from "date-fns";
import CopyableRef from "@/components/CopyableRef";
import { getSelectableCommissionRows, sortRowsByDate } from "@/lib/commission-list-utils";
import { CommissionPrecheck, CommissionPrecheckFilters, useCommissionPrechecks, precheckMatchesFilter, type PrecheckFilter } from "@/components/commission-precheck/CommissionPrecheck";

type OrbitFinancialSnapshot = {
  grossBookingValue: number | string | null;
  totalNetCost: number | string | null;
  netCostSubtotal: number | string | null;
  netCostStatus: "complete" | "incomplete" | "unavailable";
  missingNetCostProducts: number;
  grossMargin: number | string | null;
  marginPct: number | string | null;
  expectedCommission: number | string | null;
  financialSnapshotAt: Date | string;
};

function formatGbp(value: number | string | null | undefined) {
  if (value === null || value === undefined) return "—";
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return "—";
  return `£${parsed.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function OrbitFinancialSnapshotSummary({ snapshot }: { snapshot?: OrbitFinancialSnapshot | null }) {
  if (!snapshot) {
    return <span className="text-xs text-muted-foreground">Orbit financials awaiting snapshot</span>;
  }

  if (snapshot.netCostStatus === "unavailable") {
    return <span className="text-xs text-muted-foreground">Orbit financial snapshot unavailable</span>;
  }

  if (snapshot.netCostStatus === "incomplete") {
    const productLabel = snapshot.missingNetCostProducts === 1 ? "product" : "products";
    return (
      <div className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs text-amber-950">
        <p className="font-semibold">Net cost incomplete — {snapshot.missingNetCostProducts} active {productLabel} missing</p>
        <p className="mt-0.5">Orbit subtotal: <strong>{formatGbp(snapshot.netCostSubtotal)}</strong></p>
        <p className="mt-0.5 leading-snug">Do not use this as the full PTS comparison figure.</p>
        <p className="mt-1 text-[10px] text-amber-800">Orbit updated {format(new Date(snapshot.financialSnapshotAt), "dd MMM yyyy, HH:mm")}</p>
      </div>
    );
  }

  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs leading-snug text-slate-800">
      <p className="font-semibold text-slate-900">Orbit financial snapshot</p>
      <p className="mt-0.5"><span className="text-slate-600">Gross:</span> <strong>{formatGbp(snapshot.grossBookingValue)}</strong> · <span className="text-slate-600">Orbit total net:</span> <strong>{formatGbp(snapshot.totalNetCost)}</strong></p>
      <p><span className="text-slate-600">Margin:</span> <strong>{formatGbp(snapshot.grossMargin)} · {snapshot.marginPct === null ? "—" : `${Number(snapshot.marginPct).toFixed(2)}%`}</strong> · <span className="text-slate-600">Expected:</span> <strong>{formatGbp(snapshot.expectedCommission)}</strong></p>
      <p className="mt-1 text-[10px] text-slate-500">Orbit updated {format(new Date(snapshot.financialSnapshotAt), "dd MMM yyyy, HH:mm")} · Compare the complete net total to PTS manually.</p>
    </div>
  );
}

function MoveDatePopover({ bookingId, currentDate, onSuccess }: {
  bookingId: number;
  currentDate?: string | Date | null;
  onSuccess: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [dateValue, setDateValue] = useState(() => {
    if (!currentDate) return "";
    const d = new Date(currentDate);
    return d.toISOString().split("T")[0];
  });

  const updateAdminFields = trpc.bookings.updateAdminFields.useMutation({
    onSuccess: () => {
      toast.success("Payment date updated");
      setOpen(false);
      onSuccess();
    },
    onError: (e) => toast.error(e.message),
  });

  function handleSave() {
    if (!dateValue) { toast.error("Please select a date"); return; }
    updateAdminFields.mutate({
      bookingId,
      finalSupplierPaymentDate: new Date(dateValue),
    });
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1.5 text-xs border-amber-300 text-amber-700 hover:bg-amber-50"
          title="Move payment date"
        >
          <CalendarClock size={13} />
          Move Date
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 max-w-[calc(100vw-2rem)] p-4 space-y-3" align="end">
        <div>
          <p className="text-sm font-semibold">Move Final Payment Date</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Set a new date to be reminded when this booking is ready to claim.
          </p>
        </div>
        {currentDate && (
          <p className="text-xs text-muted-foreground">
            Current: <span className="font-medium text-foreground">
              {format(new Date(currentDate), "dd MMM yyyy")}
            </span>
          </p>
        )}
        <div className="space-y-1">
          <label className="text-xs font-medium">New date</label>
          <Input
            type="date"
            value={dateValue}
            onChange={(e) => setDateValue(e.target.value)}
            className="h-8 text-sm"
          />
        </div>
        <div className="portal-action-row flex-col items-stretch sm:flex-row sm:justify-end">
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            className="h-7 text-xs bg-amber-500 hover:bg-amber-600 text-white"
            onClick={handleSave}
            disabled={updateAdminFields.isPending}
          >
            Save
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export default function CommissionDue() {
  const utils = trpc.useUtils();
  const { data: bookings, isLoading, isFetching, isError, refetch } = trpc.commissionDue.list.useQuery();
  const prechecks = useCommissionPrechecks((bookings ?? []).map(booking => booking.id));
  const [precheckFilter, setPrecheckFilter] = useState<PrecheckFilter>("all");
  const [search, setSearch] = useState("");
  const [pastDepartureOnly, setPastDepartureOnly] = useState(false);
  const [sortOrder, setSortOrder] = useState<"oldest" | "newest">("oldest");
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  // Top-up (Minus) dialog state
  const [topUpBooking, setTopUpBooking] = useState<{ id: number; clientName: string } | null>(null);
  const [topUpAmount, setTopUpAmount] = useState("");
  const [topUpNote, setTopUpNote] = useState("");

  // VAT dialog state — used for both pre-auth (auto-claim) and standard (mark claimable) flows
  const [preAuthBooking, setPreAuthBooking] = useState<{ id: number; clientName: string; isPreAuth: boolean } | null>(null);
  const [vatInput, setVatInput] = useState("");
  const [confirmOutstandingActions, setConfirmOutstandingActions] = useState(false);

  const moveStage = trpc.bookings.moveStage.useMutation({
    onMutate: async ({ bookingId }) => {
      await utils.commissionDue.list.cancel();
      const prev = utils.commissionDue.list.getData();
      utils.commissionDue.list.setData(undefined, (old) => old?.filter((b) => b.id !== bookingId) ?? []);
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) utils.commissionDue.list.setData(undefined, ctx.prev);
      toast.error(_e.message);
    },
    onSuccess: (_data, variables) => {
      if (variables.toStage === "Commission Claimable" && variables.vatAmount !== undefined) {
        toast.success(
          variables.vatAmount === null
            ? "Booking moved — no VAT recorded"
            : `Booking moved — VAT of £${Number(variables.vatAmount).toFixed(2)} saved`
        );
      } else {
        toast.success("Booking moved");
      }
    },
    onSettled: () => { utils.commissionDue.list.invalidate(); },
  });

  const bulkMoveStage = trpc.bookings.bulkMoveStage.useMutation({
    onMutate: async ({ bookingIds }) => {
      await utils.commissionDue.list.cancel();
      const prev = utils.commissionDue.list.getData();
      const idSet = new Set(bookingIds);
      utils.commissionDue.list.setData(undefined, (old) => old?.filter((b) => !idSet.has(b.id)) ?? []);
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) utils.commissionDue.list.setData(undefined, ctx.prev);
      toast.error(_e.message);
    },
    onSuccess: (data) => {
      setSelectedIds(new Set());
      const skipped = data.total - data.succeeded;
      if (skipped > 0) {
        toast.success(`${data.succeeded} booking${data.succeeded !== 1 ? "s" : ""} moved. ${skipped} skipped (missing payment date).`);
      } else {
        toast.success(`${data.succeeded} booking${data.succeeded !== 1 ? "s" : ""} moved successfully.`);
      }
    },
    onSettled: () => { utils.commissionDue.list.invalidate(); },
  });

  const requestTopUpMutation = trpc.commissionDue.requestTopUp.useMutation({
    onMutate: async ({ bookingId }) => {
      await utils.commissionDue.list.cancel();
      const prev = utils.commissionDue.list.getData();
      utils.commissionDue.list.setData(undefined, (old) => old?.filter((b) => b.id !== bookingId) ?? []);
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) utils.commissionDue.list.setData(undefined, ctx.prev);
      toast.error(_e.message);
    },
    onSuccess: () => {
      toast.success("Top-up request sent to agent.");
      setTopUpBooking(null);
      setTopUpAmount("");
      setTopUpNote("");
    },
    onSettled: () => { utils.commissionDue.list.invalidate(); },
  });

  const originalFiltered = useMemo(() => {
    let list = bookings ?? [];
    if (pastDepartureOnly) {
      list = list.filter((b) => b.departureDate && isPast(new Date(b.departureDate)));
    }
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(
        (b) =>
          b.clientName.toLowerCase().includes(q) ||
          ((b as any).agentName ?? "").toLowerCase().includes(q) ||
          (b.topdogRef ?? "").toLowerCase().includes(q) ||
          (b.ptsRef ?? "").toLowerCase().includes(q)
      );
    }
    return sortRowsByDate(list, (booking) => booking.finalSupplierPaymentDate ?? booking.createdAt, sortOrder);
  }, [bookings, pastDepartureOnly, search, sortOrder]);

  // Unknown advice is not an empty queue. Keep files visible without pretending
  // that old private prechecks are still verified or changing the chosen filter.
  const adviceFilterPending = precheckFilter !== "all" && (prechecks.loading || prechecks.unavailable);
  const filtered = adviceFilterPending
    ? originalFiltered
    : originalFiltered.filter(booking => precheckMatchesFilter(prechecks.byId.get(booking.id), precheckFilter));
  const queueUpdating = isFetching || prechecks.loading || moveStage.isPending || bulkMoveStage.isPending || requestTopUpMutation.isPending;
  const allClear = bookings?.length === 0 && !search && !pastDepartureOnly && precheckFilter === "all" && !queueUpdating && !isError && !prechecks.unavailable;

  const selectableBookings = getSelectableCommissionRows(filtered);
  const allSelected = selectableBookings.length > 0 && selectableBookings.every((b) => selectedIds.has(b.id));
  const someSelected = selectedIds.size > 0;

  function toggleAll() {
    if (allSelected) setSelectedIds(new Set());
    else setSelectedIds(new Set(selectableBookings.map((b) => b.id)));
  }

  function toggleOne(id: number) {
    if ((filtered.find((booking) => booking.id === id) as any)?.inContractHold) {
      toast.error("This booking is held because the agent is In Contract and its departure date has not yet passed.");
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleBulkMove(toStage: string) {
    if (selectedIds.size === 0) return;
    bulkMoveStage.mutate({ bookingIds: Array.from(selectedIds), toStage });
  }

  function handleRequestTopUp() {
    if (!topUpBooking) return;
    const parsed = parseFloat(topUpAmount);
    if (!topUpAmount.trim() || isNaN(parsed) || parsed <= 0) {
      toast.error("Please enter a valid top-up amount.");
      return;
    }
    const amountPence = Math.round(parsed * 100);
    requestTopUpMutation.mutate({
      bookingId: topUpBooking.id,
      amountPence,
      note: topUpNote.trim() || undefined,
    });
  }

  if (isLoading) {
    return (
      <div className="portal-page p-4 sm:p-6">
        <div className="animate-pulse space-y-3">
          {[1, 2, 3].map((i) => <div key={i} className="h-20 bg-muted rounded-lg" />)}
        </div>
      </div>
    );
  }

  return (
    <div className="portal-page portal-v2-page portal-commission-due-full-width space-y-4 p-4 sm:p-6">
      <div className="portal-page-header">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Commission Due</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Bookings where the final supplier payment date has passed and commission is ready to be reviewed
          </p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link href="/commission-forecast"><CalendarClock size={14} />Forecast</Link>
        </Button>
      </div>

      <div className="portal-v2-workspace portal-v2-workspace-single grid min-w-0 grid-cols-1 gap-4">
      <section aria-label="Commission review context" className="portal-panel min-w-0 p-4 space-y-2">
        <h2 className="text-sm font-semibold">Review before progression</h2>
        <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-3">
          <p className="text-xs text-muted-foreground">A final supplier payment date makes a file ready for review, not automatic payment. Compare the financial snapshot with current PTS details.</p>
          <p className="text-xs text-muted-foreground">Prechecks are advice only. Outstanding refunds, amendments and reimbursements still require the existing individual confirmation.</p>
          <p className="text-xs text-muted-foreground">Use Minus for a top-up request or Move Date to defer review. In Contract holds remain next to each file’s progression action.</p>
        </div>
      </section>
      <section aria-label="Commission review queue" className="portal-v2-main min-w-0 space-y-4">
        <h2 className="text-lg font-semibold">Files for review</h2>
      {/* Filters */}
      <div className="portal-panel portal-filters p-4">
        <Label htmlFor="commission-due-search" className="w-full text-sm">Search commission files</Label>
        <Input
          id="commission-due-search"
          aria-label="Search by client, agent, Topdog or PTS reference"
          placeholder="Search by client, agent, Topdog or PTS ref…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-10 w-full sm:max-w-sm"
        />
        <Button
          variant={pastDepartureOnly ? "default" : "outline"}
          size="sm"
          className={`gap-2 ${pastDepartureOnly ? "bg-amber-500 hover:bg-amber-600 text-white border-amber-500" : ""}`}
          onClick={() => setPastDepartureOnly((v) => !v)}
        >
          <Calendar size={14} />
          Past departure only
        </Button>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          Order
          <select
            value={sortOrder}
            onChange={(e) => setSortOrder(e.target.value as "oldest" | "newest")}
            className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground"
          >
            <option value="oldest">Oldest due first</option>
            <option value="newest">Newest due first</option>
          </select>
        </label>
        {filtered.length > 0 && (
          <button
            onClick={toggleAll}
            disabled={selectableBookings.length === 0}
            className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 ml-auto"
          >
            {allSelected
              ? <CheckSquare size={15} className="text-amber-500" />
              : <Square size={15} />}
            {allSelected ? "Deselect all" : `Select all ${selectableBookings.length} eligible`}
          </button>
        )}
      </div>
      <CommissionPrecheckFilters checks={prechecks} bookingIds={originalFiltered.map(booking => booking.id)} value={precheckFilter} onChange={setPrecheckFilter} />

      {isFetching && !isLoading && (
        <p role="status" className="text-xs text-muted-foreground">Updating files…</p>
      )}
      {isError && (
        <div role="alert" className="portal-panel border-amber-200 p-4 text-sm">
          <p>{bookings
            ? "Files could not be refreshed. The last loaded list is still shown."
            : "Files could not be loaded."}</p>
          <Button variant="outline" size="sm" className="mt-2" disabled={isFetching} onClick={() => void refetch()}>Retry files</Button>
        </div>
      )}
      {adviceFilterPending && (
        <p role="status" className="text-xs text-muted-foreground">
          {prechecks.loading
            ? "Updating prechecks — showing files while your selected filter is checked."
            : "Prechecks unavailable — showing files without the selected precheck filter."}
        </p>
      )}

      {/* Bulk action bar */}
      {someSelected && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3">
          <span className="text-sm font-medium text-amber-800">
            {selectedIds.size} booking{selectedIds.size !== 1 ? "s" : ""} selected
          </span>
          <div className="flex items-center gap-2 ml-auto flex-wrap">
            <span className="max-w-md text-xs leading-relaxed text-amber-800">
              Commission progression is reviewed one file at a time so outstanding refunds, amendments and reimbursements cannot be skipped.
            </span>
            <Button
              size="sm"
              variant="ghost"
              className="h-8 text-amber-800"
              onClick={() => setSelectedIds(new Set())}
            >
              Clear
            </Button>
          </div>
        </div>
      )}

      {!filtered || filtered.length === 0 ? (
        <Card className="portal-panel">
          <CardContent className="flex flex-col items-center justify-center py-16 text-center">
            {allClear
              ? <CheckCircle2 className="w-12 h-12 text-emerald-500 mb-3" />
              : <AlertCircle className="w-12 h-12 text-muted-foreground mb-3" />}
            <h3 className="font-semibold text-lg">{isError
              ? (bookings ? "Files could not be refreshed" : "Files could not be loaded")
              : queueUpdating ? "Updating files" : allClear ? "All clear" : "No matching files"}</h3>
            <p className="text-muted-foreground text-sm mt-1">
              {isError
                ? "Retry loading the files to confirm the current queue."
                : queueUpdating
                  ? "Please wait while the current queue is checked."
                  : allClear
                    ? "No bookings are currently overdue for commission review."
                    : "No bookings match your filters."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-4 py-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>
              <strong>{filtered.length}</strong> booking{filtered.length !== 1 ? "s" : ""} shown
              {(bookings?.length ?? 0) !== filtered.length && ` (${bookings?.length} total)`}
            </span>
          </div>

          {filtered.map((booking) => {
            const isSelected = selectedIds.has(booking.id);
            const isInContract = !!booking.inContract;
            const isInContractHold = !!(booking as any).inContractHold;
            const departed = booking.departureDate ? isPast(new Date(booking.departureDate)) : false;
            return (
              <Card
                key={booking.id}
                className={`portal-panel border-l-4 transition-shadow ${isSelected ? "border-l-amber-500 ring-1 ring-amber-300" : isInContractHold ? "border-l-rose-400" : "border-l-amber-400"} hover:shadow-md`}
              >
                <CardContent className="p-4">
                  <div className="grid min-w-0 gap-4 lg:grid-cols-[auto_minmax(0,1fr)_14rem] lg:items-start">
                    {/* Checkbox */}
                    <button
                      onClick={() => toggleOne(booking.id)}
                      disabled={isInContractHold}
                      className="flex-shrink-0 self-start mt-0.5 disabled:cursor-not-allowed disabled:opacity-40"
                      title={isInContractHold ? "Commission is held until this booking's departure date has passed" : "Select booking"}
                    >
                      {isSelected
                        ? <CheckSquare size={17} className="text-amber-500" />
                        : <Square size={17} className="text-muted-foreground" />}
                    </button>

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Link href={`/bookings/${booking.id}`}>
                          <span className="font-semibold text-foreground hover:text-[#25736F] cursor-pointer">
                            {booking.clientName}
                          </span>
                        </Link>
                        <Badge variant="outline" className="text-xs">#{booking.id}</Badge>
                        <Badge className="text-xs bg-[#414141] text-white">{booking.currentStage}</Badge>
                        {(booking as any).commissionPreAuthorised && (
                          <Badge className="text-xs bg-emerald-100 text-emerald-800 border border-emerald-300 gap-1 flex items-center">
                            <Zap size={10} />
                            Pre-Auth
                          </Badge>
                        )}
                        {(booking as any).hasOutstandingRefund && (
                          <Badge className="text-xs bg-red-100 text-red-800 border border-red-300 gap-1 flex items-center">
                            <AlertTriangle size={10} />
                            Outstanding Refund
                          </Badge>
                        )}
                        {(booking as any).hasOutstandingAmendment && (
                          <Badge className="text-xs bg-orange-100 text-orange-800 border border-orange-300 gap-1 flex items-center">
                            <AlertTriangle size={10} />
                          Outstanding Amendment
                        </Badge>
                      )}
                      {(booking as any).hasOutstandingReimbursement && (
                        <Badge className="text-xs bg-violet-100 text-violet-800 border border-violet-300 gap-1 flex items-center">
                          <AlertTriangle size={10} />
                          Outstanding Reimbursement
                        </Badge>
                      )}
                        {isInContract && (
                          <Badge className={`text-xs gap-1 flex items-center ${isInContractHold ? "bg-rose-100 text-rose-800 border border-rose-300" : "bg-emerald-100 text-emerald-800 border border-emerald-300"}`} title={isInContractHold ? "Commission is held until this booking's departure date has passed" : "Agent remains In Contract, but this client has travelled and the commission may proceed"}>
                            <AlertTriangle size={10} />
                            {isInContractHold ? "In Contract — commission hold" : "In Contract — travel complete"}
                          </Badge>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1">
                          <User className="w-3 h-3" />
                          {(booking as any).agentName ?? "Unknown Agent"}
                        </span>
                        <span className={`flex items-center gap-1 ${departed ? "text-red-600 font-medium" : ""}`}>
                          <Calendar className="w-3 h-3" />
                          Departure: {format(new Date(booking.departureDate), "dd MMM yyyy")}
                          {departed && <span className="ml-0.5">(past)</span>}
                        </span>
                        {booking.finalSupplierPaymentDate && (
                          <span className="flex items-center gap-1 text-amber-700 font-medium">
                            <AlertCircle className="w-3 h-3" />
                            Payment due: {format(new Date(booking.finalSupplierPaymentDate), "dd MMM yyyy")}
                            {" "}({formatDistanceToNow(new Date(booking.finalSupplierPaymentDate), { addSuffix: true })})
                          </span>
                        )}
                        {booking.topdogRef && (
                          <span className="flex items-center gap-1">
                            Topdog: <CopyableRef value={booking.topdogRef} label="Topdog ref" />
                          </span>
                        )}
                        {booking.ptsRef && (
                          <span className="flex items-center gap-1">
                            PTS: <CopyableRef value={booking.ptsRef} label="PTS ref" />
                          </span>
                        )}
                        {booking.expectedCommission && (
                          <span>Commission: <strong>£{Number(booking.expectedCommission).toFixed(2)}</strong></span>
                        )}
                      </div>
                      <div className="portal-form-grid grid-cols-1 gap-2 pt-0.5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start">
                        <OrbitFinancialSnapshotSummary snapshot={(booking as any).orbitFinancialSnapshot} />
                        {(() => {
                          const claim = (booking as any).commissionClaim as {
                            bookingCompleteConfirmed?: boolean;
                            hasKeyTransferSupplier?: boolean;
                            keyTransferSupplierDeclaredAt?: Date | string | null;
                          } | null;
                          if (!claim?.bookingCompleteConfirmed) {
                            return (
                              <div className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700 lg:max-w-64">
                                <p className="font-semibold text-slate-900">Key suppliers</p>
                                <p className="mt-0.5">Not declared yet</p>
                              </div>
                            );
                          }
                          if (claim.hasKeyTransferSupplier) {
                            return (
                              <div className="rounded-md border border-amber-300 bg-amber-50 px-2.5 py-2 text-xs text-amber-900 lg:max-w-64">
                                <p className="font-semibold">Check PTS suppliers</p>
                                <p className="mt-0.5">Suntransfers / Transferz / Holiday Extras</p>
                                {claim.keyTransferSupplierDeclaredAt && <p className="mt-1 text-[10px] text-amber-800">Declared {format(new Date(claim.keyTransferSupplierDeclaredAt), "dd MMM yyyy, HH:mm")}</p>}
                              </div>
                            );
                          }
                          return (
                            <div className="rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-xs text-emerald-900 lg:max-w-64">
                              <p className="font-semibold">No key suppliers declared</p>
                              <p className="mt-0.5">Suntransfers / Transferz / Holiday Extras: No</p>
                              {claim.keyTransferSupplierDeclaredAt && <p className="mt-1 text-[10px] text-emerald-800">Declared {format(new Date(claim.keyTransferSupplierDeclaredAt), "dd MMM yyyy, HH:mm")}</p>}
                            </div>
                          );
                        })()}
                      </div>
                    </div>

                    {/* Review advice stays beside the progression controls. */}
                    <div className="portal-action-row w-full flex-col items-stretch lg:border-l lg:pl-4">
                      <CommissionPrecheck checks={prechecks} bookingId={booking.id} />
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1.5 text-xs border-red-300 text-red-700 hover:bg-red-50"
                        title="File is in minus — request top-up from agent"
                        onClick={() => {
                          setTopUpBooking({ id: booking.id, clientName: booking.clientName });
                          setTopUpAmount("");
                          setTopUpNote("");
                        }}
                      >
                        <Minus size={13} />
                        Minus
                      </Button>
                      <MoveDatePopover
                        bookingId={booking.id}
                        currentDate={booking.finalSupplierPaymentDate}
                        onSuccess={() => utils.commissionDue.list.invalidate()}
                      />
                      <Button
                        size="sm"
                        className="bg-[#25736F] text-white hover:bg-[#1D5C59] h-8"
                        onClick={() => {
                          setPreAuthBooking({ id: booking.id, clientName: booking.clientName, isPreAuth: !!(booking as any).commissionPreAuthorised });
                          setVatInput("");
                          setConfirmOutstandingActions(false);
                        }}
                        disabled={moveStage.isPending || bulkMoveStage.isPending || isInContractHold}
                        title={isInContractHold ? "Commission is blocked until this booking's departure date has passed" : undefined}
                      >
                        <CheckCircle2 className="w-4 h-4 mr-1.5" />
                        {(booking as any).commissionPreAuthorised ? "Auto-Claim" : "Mark Claimable"}
                      </Button>
                      {isInContractHold && (
                        <span className="w-full text-right text-[11px] font-medium text-rose-700">
                          Commission held until the booking's departure date has passed
                        </span>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      </section>
      </div>

      {/* Top-Up (Minus) Dialog */}
      <Dialog open={!!topUpBooking} onOpenChange={(v) => !v && setTopUpBooking(null)}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-800">
                File in Minus
              </span>
              Request Top-Up from Agent
            </DialogTitle>
            <DialogDescription>
              The agent will be notified by email and in-app notification. The file moves straight to Top-Up Required in Commission Management — no future supplier payment date is needed — until the agent confirms their top-up via the portal.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm font-medium text-foreground">
              Booking: <span className="text-muted-foreground">{topUpBooking?.clientName}</span>
            </p>
            <div className="space-y-1.5">
              <Label className="text-sm">Amount to top up (£) <span className="text-red-500">*</span></Label>
              <Input
                type="number"
                min="0.01"
                step="0.01"
                placeholder="e.g. 50.00"
                value={topUpAmount}
                onChange={(e) => setTopUpAmount(e.target.value)}
                className="h-9"
                autoFocus
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-sm">Note to agent <span className="text-muted-foreground text-xs">(optional)</span></Label>
              <Textarea
                placeholder="Any additional context for the agent…"
                value={topUpNote}
                onChange={(e) => setTopUpNote(e.target.value)}
                rows={3}
                className="text-sm resize-none"
              />
            </div>
          </div>
          <DialogFooter className="portal-action-row flex-col items-stretch sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => setTopUpBooking(null)}>Cancel</Button>
            <Button
              className="bg-red-600 hover:bg-red-700 text-white"
              disabled={!topUpAmount.trim() || requestTopUpMutation.isPending}
              onClick={handleRequestTopUp}
            >
              {requestTopUpMutation.isPending ? "Sending…" : "Send Top-Up Request"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* VAT Dialog — shown for both pre-auth (auto-claim) and standard (mark claimable) flows */}
      <Dialog open={!!preAuthBooking} onOpenChange={(v) => { if (!v) { setPreAuthBooking(null); setConfirmOutstandingActions(false); } }}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {preAuthBooking?.isPreAuth
                ? <><Zap size={16} className="text-emerald-600" /> Auto-Claim Commission</>
                : <><CheckCircle2 size={16} className="text-[#25736F]" /> Mark as Commission Claimable</>
              }
            </DialogTitle>
            <DialogDescription>
              {preAuthBooking?.isPreAuth
                ? <>This booking has pre-authorisation enabled. The commission will be automatically claimed and moved directly to <strong>Commission Claimed</strong> — the agent will not need to do anything.</>
                : <>The booking will be moved to <strong>Commission Claimable</strong> and the agent will be notified to submit their claim.</>
              }
            </DialogDescription>
          </DialogHeader>
          {/* Outstanding refund/amendment warnings */}
          {preAuthBooking && (() => {
            const bk = filtered.find((b) => b.id === preAuthBooking.id);
            const hasRefund = (bk as any)?.hasOutstandingRefund;
            const hasAmendment = (bk as any)?.hasOutstandingAmendment;
            const hasReimbursement = (bk as any)?.hasOutstandingReimbursement;
            if (!hasRefund && !hasAmendment && !hasReimbursement) return null;
            return (
              <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 space-y-1.5">
                <div className="flex items-center gap-2 text-amber-800 font-semibold text-sm">
                  <AlertTriangle size={15} className="shrink-0" />
                  Outstanding items on this booking
                </div>
                {hasRefund && (
                  <p className="text-xs text-amber-700">⚠ There is an <strong>outstanding refund</strong> on this booking that has not been completed. Ensure the refund is resolved before marking commission claimable.</p>
                )}
                {hasAmendment && (
                  <p className="text-xs text-amber-700">⚠ There is an <strong>outstanding amendment</strong> on this booking that has not been actioned. Ensure the amendment is resolved before marking commission claimable.</p>
                )}
                {hasReimbursement && (
                  <p className="text-xs text-amber-700">⚠ There is an <strong>outstanding reimbursement</strong> on this booking that has not been scheduled or paid. Ensure it is resolved before proceeding.</p>
                )}
                <label className="mt-2 flex cursor-pointer items-start gap-2 rounded border border-amber-200 bg-white/70 p-2.5 text-xs text-amber-900">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-3.5 w-3.5"
                    checked={confirmOutstandingActions}
                    onChange={(event) => setConfirmOutstandingActions(event.target.checked)}
                  />
                  <span>I have reviewed the outstanding items and confirm that commission should still proceed.</span>
                </label>
              </div>
            );
          })()}
          <div className="space-y-4 py-2">
            <p className="text-sm font-medium text-foreground">
              Booking: <span className="text-muted-foreground">{preAuthBooking?.clientName}</span>
            </p>
            <div className="space-y-1.5">
              <Label className="text-sm">Is VAT due on this commission?</Label>
              <p className="text-xs text-muted-foreground">Enter the VAT amount if applicable, or leave blank if no VAT is due.</p>
              <Input
                type="number"
                min="0"
                step="0.01"
                placeholder="e.g. 12.50 — leave blank if no VAT"
                value={vatInput}
                onChange={(e) => setVatInput(e.target.value)}
                className="h-9"
                autoFocus
              />
            </div>
          </div>
          <DialogFooter className="portal-action-row flex-col items-stretch sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => setPreAuthBooking(null)}>Cancel</Button>
            <Button
              className={preAuthBooking?.isPreAuth ? "bg-emerald-600 hover:bg-emerald-700 text-white" : "bg-[#25736F] text-white hover:bg-[#1D5C59]"}
              disabled={moveStage.isPending}
              onClick={() => {
                if (!preAuthBooking) return;
                const bk = filtered.find((b) => b.id === preAuthBooking.id) as any;
                const hasOutstanding = Boolean(bk?.hasOutstandingRefund || bk?.hasOutstandingAmendment || bk?.hasOutstandingReimbursement);
                if (hasOutstanding && !confirmOutstandingActions) {
                  toast.error("Please confirm that you have reviewed the outstanding booking items before proceeding.");
                  return;
                }
                const vat = vatInput.trim() !== "" ? parseFloat(vatInput) : null;
                moveStage.mutate(
                  {
                    bookingId: preAuthBooking.id,
                    toStage: "Commission Claimable",
                    vatAmount: vat,
                    confirmOutstandingActions: hasOutstanding || undefined,
                  },
                  { onSuccess: () => setPreAuthBooking(null) }
                );
              }}
            >
              {moveStage.isPending
                ? "Processing..."
                : preAuthBooking?.isPreAuth
                  ? "Confirm & Auto-Claim"
                  : "Confirm & Mark Claimable"
              }
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
