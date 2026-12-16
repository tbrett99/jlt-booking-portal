import { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import { format } from "date-fns";
import { Input } from "@/components/ui/input";
import { Loader2, CheckCircle, Clock, Banknote, Lock, AlertCircle, TrendingUp, ChevronRight, Download, FileSpreadsheet, Zap, TrendingDown, CalendarDays, Info, Plane, AlertTriangle } from "lucide-react";
import { startOfMonth, endOfMonth, eachDayOfInterval, isSameDay, addMonths, format as fmtDate, isToday, isBefore } from "date-fns";
import { Link, useSearch } from "wouter";

type BookingType = "lapland" | "cruise" | "disney" | "other";

const BOOKING_TYPE_LABELS: Record<BookingType, string> = {
  lapland: "🎅 Lapland",
  cruise: "🚢 Cruise",
  disney: "🏰 Disney",
  other: "✈️ Other",
};

type BookingWithClaim = {
  id: number;
  clientName: string;
  departureDate: Date | string;
  currentStage: string;
  expectedCommission: number | null;
  commissionPreAuthorised?: boolean;
  ptsRef?: string | null;
  finalSupplierPaymentDate?: Date | string | null;
  claim: {
    id: number;
    status: string;
    claimedAt: Date | string;
    paidAt: Date | string | null;
    agentPaymentReceivedAt?: Date | string | null;
    bookingType?: string | null;
    topUpAmountPence?: number | null;
    topUpNote?: string | null;
  } | null;
};

function fmt(d: Date | string | null | undefined) {
  if (!d) return "—";
  return format(new Date(d), "dd/MM/yyyy");
}

/** Returns the number of weeks until departure (negative if already departed). */
function weeksUntilDeparture(departureDate: Date | string | null | undefined): number | null {
  if (!departureDate) return null;
  const dep = new Date(departureDate);
  const diffMs = dep.getTime() - Date.now();
  return Math.ceil(diffMs / (7 * 24 * 60 * 60 * 1000));
}

/** Returns true if the booking is within the claimable window (≤ 12 weeks to departure). */
function isWithin12Weeks(departureDate: Date | string | null | undefined): boolean {
  const weeks = weeksUntilDeparture(departureDate);
  if (weeks === null) return true; // no date — don't block
  return weeks <= 12;
}

function sumCommission(list: BookingWithClaim[]) {
  return list.reduce((acc, b) => acc + Number(b.expectedCommission ?? 0), 0);
}

export default function AgentCommissions() {
  const utils = trpc.useUtils();
  const { data: bookings, isLoading } = trpc.commissionClaims.myCommissions.useQuery();

  const [claimTarget, setClaimTarget] = useState<BookingWithClaim | null>(null);
  const [notifyTopUpId, setNotifyTopUpId] = useState<number | null>(null);
  const topUpSubmitting = useRef(false);
  const topUpSection = useRef<HTMLDivElement>(null);
  const search = useSearch();
  const topUpLink = new URLSearchParams(search);
  const linkedBookingId = Number(topUpLink.get("booking"));
  const commissionTabs = ["top-up", "claimable", "processing", "awaiting", "paid", "remittances", "not-ready"];

  const notifyTopUpMutation = trpc.commissionClaims.agentNotifyTopUpComplete.useMutation({
    onSuccess: () => {
      toast.success("Top-up reported to JLT — your file is awaiting review.");
      setNotifyTopUpId(null);
      void Promise.all([
        utils.commissionClaims.myCommissions.invalidate(),
        utils.commissionClaims.myTopUpRequests.invalidate(),
      ]).catch(() => toast.warning("Your confirmation was saved. Refresh the page to update the top-up list."));
    },
    onError: (err) => toast.error(err.message),
    onSettled: () => { topUpSubmitting.current = false; },
  });
  const [selectedType, setSelectedType] = useState<BookingType>("other");
  const [grossAmount, setGrossAmount] = useState<string>("");
  const [bookingCompleteConfirmed, setBookingCompleteConfirmed] = useState(false);
  const [hasKeyTransferSupplier, setHasKeyTransferSupplier] = useState<boolean | null>(null);
  const [claimStep, setClaimStep] = useState<"confirmation" | "details">("confirmation");
  const [markPaidIds, setMarkPaidIds] = useState<number[]>([]);
  const [activeTab, setActiveTab] = useState<string>(() => {
    const tab = new URLSearchParams(search).get("tab");
    return tab && commissionTabs.includes(tab) ? tab : "claimable";
  });

  const { data: remittanceLines } = trpc.remittance.getMyRemittances.useQuery();
  const { data: timelineBookings, isLoading: timelineLoading } = trpc.commissionClaims.myTimeline.useQuery();
  const [calendarMonth, setCalendarMonth] = useState(() => new Date());
  const [highlightedDate, setHighlightedDate] = useState<Date | null>(null);

  const markAgentPaidMutation = trpc.commissionClaims.markAgentPaid.useMutation({
    onSuccess: () => {
      toast.success("Payment receipt confirmed.");
      setMarkPaidIds([]);
      void Promise.all([
        utils.commissionClaims.myCommissions.invalidate(),
        utils.commissionClaims.all.invalidate(),
        utils.commissionClaims.myTimeline.invalidate(),
        utils.bookings.byId.invalidate(),
        utils.bookings.all.invalidate(),
        utils.bookings.pipelineHistory.invalidate(),
      ]).catch(() => toast.warning("Receipt saved. Refresh the page if the latest status is not visible."));
    },
    onError: (err) => toast.error(err.message),
  });

  const claimMutation = trpc.commissionClaims.claim.useMutation({
    onSuccess: () => {
      toast.success("Commission claimed successfully!");
      setClaimTarget(null);
      utils.commissionClaims.myCommissions.invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  useEffect(() => {
    const tab = new URLSearchParams(search).get("tab");
    if (tab && commissionTabs.includes(tab)) setActiveTab(tab);
  }, [search]);

  useEffect(() => {
    if (!isLoading && activeTab === "top-up") {
      const target = Number.isInteger(linkedBookingId) && linkedBookingId > 0
        ? document.getElementById(`agent-top-up-booking-${linkedBookingId}`)
        : topUpSection.current;
      target?.scrollIntoView?.({ block: "start", behavior: "auto" });
    }
  }, [activeTab, isLoading, linkedBookingId]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-[#25736F]" />
      </div>
    );
  }

  const all = (bookings ?? []) as BookingWithClaim[];

  const notReady = all.filter(
    (b) =>
      !b.claim &&
      b.currentStage !== "Commission Claimable" &&
      b.currentStage !== "Commission Claimed" &&
      b.currentStage !== "Commission Due for Payment" &&
      b.currentStage !== "Commission Paid" &&
      b.currentStage !== "Cancelled"
  );
  const claimable = all.filter((b) => !b.claim && b.currentStage === "Commission Claimable");
  const topUpRequired = all.filter((b) => b.claim && b.claim.status === "top_up_required");
  const processing = all.filter((b) => b.claim && b.claim.status === "processing");
  const awaitingPayment = all.filter((b) => b.claim && b.claim.status === "awaiting_payment");
  const paid = all.filter((b) => b.claim && b.claim.status === "paid");

  // Bookings missing a commission amount (active, not cancelled)
  const missingCommission = notReady.filter((b) => b.expectedCommission == null);

  // Monetary totals
  const pendingTotal = sumCommission(notReady);
  const claimableTotal = sumCommission(claimable);
  const processingTotal = sumCommission(processing);
  const awaitingTotal = sumCommission(awaitingPayment);
  const paidTotal = sumCommission(paid);

  const openClaimDialog = (booking: BookingWithClaim) => {
    setSelectedType("other");
    // Pre-fill with the booking's existing expected commission if set
    setGrossAmount(booking.expectedCommission != null ? String(Number(booking.expectedCommission).toFixed(2)) : "");
    setBookingCompleteConfirmed(false);
    setHasKeyTransferSupplier(null);
    setClaimStep("confirmation");
    setClaimTarget(booking);
  };

  const submitClaim = () => {
    if (!claimTarget) return;
    const amount = parseFloat(grossAmount);
    if (!grossAmount || isNaN(amount) || amount < 0) {
      toast.error("Enter the expected gross commission amount, or £0 where no commission is due");
      return;
    }
    if (!bookingCompleteConfirmed) {
      toast.error("Please confirm that the booking is complete before claiming commission");
      return;
    }
    if (hasKeyTransferSupplier === null) {
      toast.error("Please confirm whether this booking includes Suntransfers, Transferz, or Holiday Extras");
      return;
    }
    claimMutation.mutate({
      bookingId: claimTarget.id,
      bookingType: selectedType,
      grossAmount: amount,
      bookingCompleteConfirmed,
      hasKeyTransferSupplier,
    });
  };

  const BookingRow = ({
    booking,
    showClaim,
    showStatus,
    highlightMissing,
  }: {
    booking: BookingWithClaim;
    showClaim?: boolean;
    showStatus?: boolean;
    highlightMissing?: boolean;
  }) => (
    <div data-commission-booking-row className={`grid min-w-0 grid-cols-1 items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2.5 text-sm lg:grid-cols-[minmax(0,1.3fr)_6rem_7.5rem_minmax(0,1fr)_minmax(9rem,1.2fr)] hover:bg-accent/30 transition-colors ${
      highlightMissing && booking.expectedCommission == null ? "border-amber-300" : "border-border"
    }`}>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="font-semibold text-foreground break-words">{booking.clientName}</p>
          {highlightMissing && booking.expectedCommission == null && (
            <span className="flex items-center gap-1 text-xs font-medium px-1.5 py-0.5 rounded-full"
              style={{ background: '#fef3c7', color: '#92400e' }}>
              <AlertCircle size={10} /> No amount set
            </span>
          )}
        </div>
        <p className="mt-0.5 break-words text-xs text-muted-foreground">Booking #{booking.id} · {booking.ptsRef ?? "No PTS reference"}</p>
      </div>
      <div className="min-w-0 text-xs text-muted-foreground">
        <p className="mb-0.5 font-medium">Departure:</p>
        <p>{fmt(booking.departureDate)}</p>
      </div>
      <div className="min-w-0 text-xs text-muted-foreground">
        <p className="mb-0.5 font-medium">Supplier final payment</p>
        <p>{fmt(booking.finalSupplierPaymentDate)} <span className="text-[10px]">· guide only</span></p>
      </div>
      <div className="min-w-0 space-y-0.5">
        <p className="text-xs font-medium text-muted-foreground">Commission / review</p>
        {booking.expectedCommission != null ? (
          <p className="text-sm font-semibold mt-0.5" style={{ color: '#065f46' }}>
            £{Number(booking.expectedCommission).toFixed(2)}
          </p>
        ) : (
          <Link href={`/bookings/${booking.id}`}>
            <p className="text-sm text-[#25736F] italic mt-0.5 hover:underline cursor-pointer">Add your expected commission →</p>
          </Link>
        )}
        {booking.claim?.claimedAt && (
          <p className="text-xs text-muted-foreground">Claimed: {fmt(booking.claim.claimedAt)}</p>
        )}
        {booking.claim?.bookingType && (
          <p className="text-xs text-muted-foreground">
            Type: {BOOKING_TYPE_LABELS[booking.claim.bookingType as BookingType] ?? booking.claim.bookingType}
          </p>
        )}
        {booking.claim?.paidAt && (
          <p className="text-xs text-emerald-600 font-medium">Processed: {fmt(booking.claim.paidAt)}</p>
        )}
        {booking.claim?.agentPaymentReceivedAt && (
          <p className="text-xs text-emerald-600">Payment received — you confirmed: {fmt(booking.claim.agentPaymentReceivedAt)}</p>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 lg:justify-end">
        {showStatus && (
          <Badge
            variant="outline"
            className={
              booking.claim?.status === "paid"
                ? "border-emerald-500 text-emerald-600"
                : booking.claim?.status === "awaiting_payment"
                ? "border-amber-500 text-amber-600"
                :               booking.claim?.status === "processing"
                ? "border-orange-500 text-orange-600"
                : booking.claim?.status === "notice_hold"
                ? "border-purple-500 text-purple-600"
                : booking.currentStage === "Commission Claimable"
                ? "border-[#25736F] text-[#25736F]"
                : "border-muted text-muted-foreground"
            }
          >
            {booking.claim?.status === "paid"
              ? "Paid"
              : booking.claim?.status === "awaiting_payment"
              ? "Awaiting Payment"
              : booking.claim?.status === "processing"
              ? "Processing"
              : booking.claim?.status === "notice_hold"
              ? "Notice Hold"
              : booking.currentStage}
          </Badge>
        )}
        {showClaim && (() => {
          const weeks = weeksUntilDeparture(booking.departureDate);
          const tooEarly = weeks !== null && weeks > 12;
          if (tooEarly) {
            return (
              <div className="flex flex-col items-end gap-1">
                <span className="flex items-center gap-1 text-xs font-semibold px-2 py-1 rounded-lg"
                  style={{ background: '#fef3c7', color: '#92400e', border: '1px solid #f59e0b' }}>
                  <Lock size={11} /> Not yet claimable
                </span>
                <span className="text-xs text-muted-foreground text-right">{weeks}w until departure</span>
              </div>
            );
          }
          return (
            <Button
              size="sm"
              className="bg-[#25736F] hover:bg-[#1D5C59] text-white font-semibold"
              onClick={() => openClaimDialog(booking)}
            >
              Claim Commission
            </Button>
          );
        })()}
        <Link href={`/bookings/${booking.id}`}>
          <button className="p-1 rounded hover:bg-muted">
            <ChevronRight size={16} className="text-muted-foreground" />
          </button>
        </Link>
      </div>
    </div>
  );

  return (
    <div className="portal-page mx-auto flex min-w-0 flex-col gap-4 p-4 sm:p-6">
      <header className="portal-page-header items-center gap-2">
        <div>
        <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[#25736F]">Commission workspace</p>
        <h1 className="text-2xl font-bold text-foreground">My Commissions</h1>
        <p className="mt-1 text-sm text-muted-foreground">Track and claim your commission for completed bookings.</p>
        </div>
        <Link href="/commission-timeline">
          <Button size="sm" variant="outline" className="gap-1.5 text-xs"><CalendarDays size={14} /> View timeline</Button>
        </Link>
      </header>

      {/* Financial summary bar */}
      <div className="portal-commission-summary grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <Card className="portal-panel border-border">
          <CardContent className="px-4 py-3">
            <div className="flex items-start gap-2">
              <Lock className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Pending</p>
                <p className="text-xl font-bold truncate">
                  {pendingTotal > 0 ? `£${pendingTotal.toFixed(2)}` : <span className="text-muted-foreground text-base">—</span>}
                </p>
                <p className="text-xs text-muted-foreground">{notReady.length} booking{notReady.length !== 1 ? "s" : ""}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="portal-panel border-[#25736F]">
          <CardContent className="px-4 py-3">
            <div className="flex items-start gap-2">
              <CheckCircle className="h-4 w-4 text-[#25736F] mt-0.5 flex-shrink-0" />
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Ready to Claim</p>
                <p className="text-xl font-bold text-[#25736F] truncate">
                  {claimableTotal > 0 ? `£${claimableTotal.toFixed(2)}` : <span className="text-muted-foreground text-base">—</span>}
                </p>
                <p className="text-xs text-muted-foreground">{claimable.length} booking{claimable.length !== 1 ? "s" : ""}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="portal-panel border-amber-400">
          <CardContent className="px-4 py-3">
            <div className="flex items-start gap-2">
              <Clock className="h-4 w-4 text-amber-500 mt-0.5 flex-shrink-0" />
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Awaiting Payment</p>
                <p className="text-xl font-bold text-amber-500 truncate">
                  {awaitingTotal > 0 ? `£${awaitingTotal.toFixed(2)}` : <span className="text-muted-foreground text-base">—</span>}
                </p>
                <p className="text-xs text-muted-foreground">{awaitingPayment.length} booking{awaitingPayment.length !== 1 ? "s" : ""}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="portal-panel border-emerald-400">
          <CardContent className="px-4 py-3">
            <div className="flex items-start gap-2">
              <Banknote className="h-4 w-4 text-emerald-500 mt-0.5 flex-shrink-0" />
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Total Paid</p>
                <p className="text-xl font-bold text-emerald-500 truncate">
                  {paidTotal > 0 ? `£${paidTotal.toFixed(2)}` : <span className="text-muted-foreground text-base">—</span>}
                </p>
                <p className="text-xs text-muted-foreground">{paid.length} booking{paid.length !== 1 ? "s" : ""}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {topUpRequired.length > 0 && (
        <section aria-label="Top-up confirmation" className="portal-panel border-amber-200 bg-amber-50 px-4 py-2.5" style={{ background: "#fffbeb", borderColor: "#fcd34d" }}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Banknote className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-semibold">Top-up confirmations ({topUpRequired.length})</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">Already paid? Open the relevant file to let JLT know.</p>
              </div>
            </div>
            <Button size="sm" variant="outline" className="shrink-0 font-medium"
              onClick={() => {
                setActiveTab("top-up");
                topUpSection.current?.scrollIntoView?.({ block: "start", behavior: "auto" });
              }}>
              View top-ups & notify JLT
            </Button>
          </div>
        </section>
      )}

      <div data-commission-process-strip className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-[#B6DDD8] bg-[#E6F4F1] px-3 py-2 text-xs text-[#244342]">
        <span className="font-semibold">Commission process</span>
        <span>Review booking</span><ChevronRight size={12} />
        <span>Confirm & claim</span><ChevronRight size={12} />
        <span>JLT processing</span><ChevronRight size={12} />
        <span>Paid · receipt optional</span>
        <span className="text-muted-foreground">Dates guide review; JLT approval is required.</span>
      </div>

      <div className="flex min-w-0 flex-col gap-4">
      <section aria-labelledby="commission-claims-heading" className="portal-panel min-w-0 p-3 sm:p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <h2 id="commission-claims-heading" className="text-base font-semibold">Claims & payment status</h2>
          <p className="text-xs text-muted-foreground">Choose a status to review your bookings and available actions.</p>
        </div>
      <Tabs className="min-w-0" value={activeTab} onValueChange={setActiveTab}>
        <TabsList aria-label="Commission status and remittances" className="mb-2 flex h-auto w-full flex-wrap items-start justify-start gap-1.5 bg-transparent p-0 [&_[role=tab]]:h-auto [&_[role=tab]]:flex-none [&_[role=tab]]:px-2 [&_[role=tab]]:py-1.5 [&_[role=tab]]:text-xs">
          <div role="group" aria-label="Claims" className="flex min-w-0 flex-wrap items-center gap-0.5 rounded-lg bg-[#EFF7F5] p-1">
            <span className="px-2 text-xs font-semibold text-muted-foreground">Claims</span>
          <TabsTrigger value="top-up">
            Top-ups required
            {topUpRequired.length > 0 && (
              <span className="ml-2 bg-red-500 text-white text-xs font-bold rounded-full px-2 py-0.5">
                {topUpRequired.length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="claimable">
            Ready to Claim
            {claimable.length > 0 && (
              <span className="ml-2 bg-[#25736F] text-white text-xs font-bold rounded-full px-2 py-0.5">
                {claimable.length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="processing">
            Processing
            {processing.length > 0 && (
              <span className="ml-2 bg-orange-500 text-white text-xs font-bold rounded-full px-2 py-0.5">
                {processing.length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="awaiting">
            Awaiting Payment
            {awaitingPayment.length > 0 && (
              <span className="ml-2 bg-amber-500 text-white text-xs font-bold rounded-full px-2 py-0.5">
                {awaitingPayment.length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="paid">Paid</TabsTrigger>
          <TabsTrigger value="not-ready">
            Pending
            {notReady.length > 0 && (
              <span className="ml-2 bg-muted text-muted-foreground text-xs font-bold rounded-full px-2 py-0.5">
                {notReady.length}
              </span>
            )}
          </TabsTrigger>
          </div>
          <div role="group" aria-label="Remittance statements" className="flex flex-wrap items-center gap-0.5 rounded-lg border border-border p-1">
            <span className="text-xs font-semibold text-muted-foreground">Statements</span>
          <TabsTrigger value="remittances">
            Remittances
            {((remittanceLines?.length ?? 0) > 0) && (
              <span className="ml-2 bg-purple-500 text-white text-xs font-bold rounded-full px-2 py-0.5">
                {remittanceLines!.length}
              </span>
            )}
          </TabsTrigger>
          </div>
        </TabsList>

        <TabsContent value="top-up" id="agent-top-up-requests" ref={topUpSection} className="min-w-0 scroll-mt-24">
          <h2 className="mb-1 text-base font-semibold">Top-ups / Files in Minus</h2>
          <p className="text-xs leading-relaxed text-muted-foreground mb-2">Already paid your top-up? Select <strong>I've topped up — notify JLT</strong> on the correct booking below. JLT will review the file before resolving it. This button reports your payment; it does not take another payment.</p>
          {topUpRequired.length === 0 ? (
            <Card className="portal-panel">
              <CardContent className="py-6 text-center text-muted-foreground">
                <TrendingDown className="h-10 w-10 mx-auto mb-3 opacity-30" />
                <p>No files currently in minus.</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-2">
              {topUpRequired.map((b) => (
                <div key={b.id} id={`agent-top-up-booking-${b.id}`} data-commission-top-up-row className={`grid min-w-0 grid-cols-1 items-center gap-2 rounded-lg border px-3 py-2.5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto] lg:gap-3 scroll-mt-24 ${linkedBookingId === b.id ? "border-[#25736F] ring-1 ring-[#B6DDD8]" : "border-border"}`}>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-foreground break-words">{b.clientName}</p>
                    <p className="text-xs font-medium text-muted-foreground">Booking #{b.id}</p>
                    <p className="text-xs text-muted-foreground">Departure: {fmt(b.departureDate)}</p>
                  </div>
                  <div className="min-w-0">
                    {b.claim?.topUpAmountPence && (
                      <p className="text-sm font-semibold">Amount to top up: £{(b.claim.topUpAmountPence / 100).toFixed(2)}</p>
                    )}
                    {b.claim?.topUpNote && (
                      <p className="text-xs text-muted-foreground mt-1 italic whitespace-pre-wrap break-words">{b.claim.topUpNote}</p>
                    )}
                  </div>
                  <div className="flex flex-col gap-1 w-full lg:w-auto lg:max-w-xs flex-shrink-0">
                    <Button
                      size="sm"
                      className="bg-[#25736F] hover:bg-[#1D5C59] text-white font-semibold"
                      aria-label={`I've topped up — notify JLT for ${b.clientName}, booking ${b.id}`}
                      onClick={() => setNotifyTopUpId(b.claim!.id)}
                      disabled={notifyTopUpMutation.isPending}
                    >
                      {notifyTopUpMutation.isPending && notifyTopUpId === b.claim?.id ? (
                        <Loader2 size={14} className="animate-spin mr-1" />
                      ) : <CheckCircle size={15} className="mr-1.5 shrink-0" aria-hidden="true" />}
                      I've topped up — notify JLT
                    </Button>
                    <Link href={`/bookings/${b.id}`}>
                      <span className="flex items-center justify-center text-xs font-medium underline underline-offset-4 py-1">View booking <ChevronRight size={14} aria-hidden="true" /></span>
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
          {/* Confirm top-up notify dialog */}
          <Dialog open={notifyTopUpId !== null} onOpenChange={(open) => { if (!open && !notifyTopUpMutation.isPending) setNotifyTopUpId(null); }}>
              <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-md">
                <DialogHeader>
                  <DialogTitle>Confirm your top-up</DialogTitle>
                  <DialogDescription>Only confirm once you have made the top-up payment for this booking. This notifies JLT for review; it does not charge you or verify that the money has arrived.</DialogDescription>
                </DialogHeader>
                <p className="font-semibold mb-2">{topUpRequired.find(b => b.claim?.id === notifyTopUpId)?.clientName} · Booking #{topUpRequired.find(b => b.claim?.id === notifyTopUpId)?.id}</p>
                {(() => {
                  const amount = topUpRequired.find(b => b.claim?.id === notifyTopUpId)?.claim?.topUpAmountPence;
                  return typeof amount === "number" && Number.isFinite(amount) && amount > 0
                    ? <p className="text-sm font-semibold">Requested top-up: £{(amount / 100).toFixed(2)}</p>
                    : null;
                })()}
                {topUpRequired.find(b => b.claim?.id === notifyTopUpId)?.claim?.topUpNote && (
                  <p className="text-sm whitespace-pre-wrap text-muted-foreground">{topUpRequired.find(b => b.claim?.id === notifyTopUpId)?.claim?.topUpNote}</p>
                )}
                <DialogFooter className="portal-action-row flex-col items-stretch sm:flex-row sm:justify-end">
                  <Button variant="outline" disabled={notifyTopUpMutation.isPending} onClick={() => setNotifyTopUpId(null)}>Cancel</Button>
                  <Button
                    className="bg-[#25736F] text-white hover:bg-[#1D5C59]"
                    onClick={() => {
                      if (topUpSubmitting.current || notifyTopUpMutation.isPending) return;
                      const target = topUpRequired.find(b => b.claim?.id === notifyTopUpId);
                      if (!target?.claim) return;
                      topUpSubmitting.current = true;
                      notifyTopUpMutation.mutate({ claimId: target.claim.id });
                    }}
                    disabled={notifyTopUpMutation.isPending}
                  >
                    {notifyTopUpMutation.isPending ? <Loader2 size={14} className="animate-spin mr-1" /> : null}
                    Confirm top-up & notify JLT
                  </Button>
                </DialogFooter>
              </DialogContent>
          </Dialog>
        </TabsContent>

        <TabsContent value="claimable" className="min-w-0">
          <p className="text-xs leading-relaxed text-muted-foreground mb-2">All suppliers have been paid and you can now claim your commission on these bookings.</p>
          {claimable.length === 0 ? (
            <Card className="portal-panel">
              <CardContent className="py-6 text-center text-muted-foreground">
                <CheckCircle className="h-10 w-10 mx-auto mb-3 opacity-30" />
                <p>No commissions ready to claim right now.</p>
                <p className="text-sm mt-1">We'll notify you when a booking becomes claimable.</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-2">
              {claimable.length > 1 && (
                <div className="rounded-lg px-3 py-2 text-xs flex items-center gap-2"
                  style={{ background: '#ecfdf5', color: '#065f46' }}>
                  <CheckCircle size={14} />
                  <span>You have <strong>£{claimableTotal.toFixed(2)}</strong> ready to claim across {claimable.length} bookings.</span>
                </div>
              )}
              {claimable.map((b) => (
                <BookingRow key={b.id} booking={b} showClaim />
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="processing" className="min-w-0">
          <p className="text-xs leading-relaxed text-muted-foreground mb-2">You have requested to claim commission on these bookings. We'll process this for you shortly.</p>
          {processing.length === 0 ? (
            <Card className="portal-panel">
              <CardContent className="py-6 text-center text-muted-foreground">
                <Clock className="h-10 w-10 mx-auto mb-3 opacity-30" />
                <p>No commissions currently being processed.</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-2">
              {processing.length > 1 && (
                <div className="rounded-lg px-3 py-2 text-xs flex items-center gap-2"
                  style={{ background: '#fff7ed', color: '#9a3412' }}>
                  <Clock size={14} />
                  <span><strong>£{processingTotal.toFixed(2)}</strong> across {processing.length} bookings is being processed by JLT.</span>
                </div>
              )}
              {processing.map((b) => (
                <BookingRow key={b.id} booking={b} showStatus />
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="awaiting" className="min-w-0">
          <p className="text-xs leading-relaxed text-muted-foreground mb-2">Your commission has been claimed and will be paid to you in the next payment run. Once the money reaches your account, use <strong>Confirm payment received</strong> below. Please note, claims processed after Wednesday may fall into next week's payment run.</p>
          {awaitingPayment.length === 0 ? (
            <Card className="portal-panel">
              <CardContent className="py-6 text-center text-muted-foreground">
                <Clock className="h-10 w-10 mx-auto mb-3 opacity-30" />
                <p>No commissions awaiting payment.</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-2">
              {awaitingPayment.length > 1 && (
                <div className="rounded-lg px-3 py-2 text-xs flex items-center gap-2"
                  style={{ background: '#fffbeb', color: '#92400e' }}>
                  <Clock size={14} />
                  <span><strong>£{awaitingTotal.toFixed(2)}</strong> is awaiting payment across {awaitingPayment.length} bookings.</span>
                </div>
              )}
              {awaitingPayment.map((b) => (
                <div key={b.id} className="grid min-w-0 grid-cols-1 items-center gap-2 lg:grid-cols-[minmax(0,1fr)_11rem]">
                  <div className="min-w-0 w-full">
                    <BookingRow booking={b} showStatus />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-auto min-h-8 whitespace-normal border-emerald-500 text-emerald-600 hover:bg-emerald-50 flex-shrink-0 text-xs"
                    disabled={markAgentPaidMutation.isPending}
                    onClick={() => {
                      if (b.claim) markAgentPaidMutation.mutate({ claimIds: [b.claim.id] });
                    }}
                  >
                    Confirm payment received
                  </Button>
                </div>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="paid" className="min-w-0">
          <div className="portal-page-header mb-2">
            <p className="text-sm text-muted-foreground">These claims are Paid. Staff-confirmed remittance payouts do not require your acknowledgement. Once the money reaches your account, you can optionally confirm payment received below; this records receipt without changing the Paid status.</p>
            {paid.length > 0 && (
              <Button variant="outline" size="sm" className="text-xs gap-1 flex-shrink-0 sm:ml-3"
                onClick={() => {
                  const headers = ["Client", "Departure", "Expected Commission (£)", "Booking Type", "Claimed On", "Processed On"];
                  const rows = paid.map((b) => [
                    b.clientName,
                    fmt(b.departureDate),
                    b.expectedCommission != null ? Number(b.expectedCommission).toFixed(2) : "",
                    b.claim?.bookingType ?? "",
                    fmt(b.claim?.claimedAt),
                    fmt(b.claim?.paidAt),
                  ]);
                  const csv = [headers, ...rows].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
                  const blob = new Blob([csv], { type: "text/csv" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a"); a.href = url; a.download = `my-commissions-${format(new Date(), 'yyyy-MM-dd')}.csv`; a.click();
                  URL.revokeObjectURL(url);
                }}
              >
                <Download size={13} /> Export CSV
              </Button>
            )}
          </div>
          {paid.length === 0 ? (
            <Card className="portal-panel">
              <CardContent className="py-6 text-center text-muted-foreground">
                <Banknote className="h-10 w-10 mx-auto mb-3 opacity-30" />
                <p>No paid commissions yet.</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-2">
              {paid.length > 0 && (
                <div className="rounded-lg px-3 py-2 text-xs flex items-center gap-2"
                  style={{ background: '#ecfdf5', color: '#065f46' }}>
                  <Banknote size={14} />
                  <span>Total paid to date: <strong>£{paidTotal.toFixed(2)}</strong></span>
                </div>
              )}
              {paid.map((b) => (
                <div key={b.id} className="grid min-w-0 grid-cols-1 items-center gap-2 lg:grid-cols-[minmax(0,1fr)_11rem]">
                  <div className="min-w-0 w-full"><BookingRow booking={b} showStatus /></div>
                  {b.claim && !b.claim.agentPaymentReceivedAt && (
                    <Button size="sm" variant="outline"
                      className="h-auto min-h-8 whitespace-normal border-emerald-500 text-emerald-600 hover:bg-emerald-50 flex-shrink-0 text-xs"
                      disabled={markAgentPaidMutation.isPending}
                      onClick={() => { if (b.claim) markAgentPaidMutation.mutate({ claimIds: [b.claim.id] }); }}>
                      Confirm payment received
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="remittances" className="min-w-0">
          <div className="portal-page-header mb-2">
            <p className="text-sm text-muted-foreground">Remittances paid to JLT by PTS on your behalf. Your 80% share is shown below.</p>
            {(remittanceLines?.length ?? 0) > 0 && (
              <Button variant="outline" size="sm" className="text-xs gap-1 flex-shrink-0 sm:ml-3"
                onClick={() => {
                  const lines = remittanceLines ?? [];
                  const headers = ["Batch", "Week Of", "Client", "PTS Ref", "Return Date", "PAX", "Currency", "Total IN", "Total OUT", "SFI", "SAFI", "PTRC", "PTS", "VAT Deducted (£)", "Net Remittance (£)", "Your 80% (£)"];
                  const rows = lines.map((l) => {
                    const gross = Number(l.remittance ?? 0);
                    const vat = Number((l as any).vatFromPortal ?? (l as any).vatFromPts ?? 0);
                    const net = gross > 0 ? gross - vat : gross;
                    return [
                      l.batchName,
                      l.weekOf ? fmt(l.weekOf) : "",
                      l.clientName,
                      l.ptsRef,
                      l.returnDate ?? "",
                      l.pax ?? "",
                      (l as any).currency ?? "GBP",
                      l.totalIn ?? "",
                      (l as any).totalOut ?? "",
                      (l as any).sfi ?? "",
                      (l as any).safi ?? "",
                      (l as any).ptrc ?? "",
                      (l as any).pts ?? "",
                      vat > 0 ? vat.toFixed(2) : "",
                      net > 0 ? net.toFixed(2) : (gross > 0 ? gross.toFixed(2) : ""),
                      l.remit80 ?? "",
                    ];
                  });
                  const csv = [headers, ...rows].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
                  const blob = new Blob([csv], { type: "text/csv" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a"); a.href = url; a.download = `my-remittances-${format(new Date(), 'yyyy-MM-dd')}.csv`; a.click();
                  URL.revokeObjectURL(url);
                }}
              >
                <Download size={13} /> Export CSV
              </Button>
            )}
          </div>
          {(remittanceLines?.length ?? 0) === 0 ? (
            <Card className="portal-panel">
              <CardContent className="py-6 text-center text-muted-foreground">
                <FileSpreadsheet className="h-10 w-10 mx-auto mb-3 opacity-30" />
                <p>No remittances have been pushed to you yet.</p>
                <p className="text-sm mt-1">Remittances appear here once JLT uploads and processes the weekly PTS remittance file.</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {/* Group by batch */}
              {Array.from(new Set((remittanceLines ?? []).map((l) => l.batchName))).map((batchName) => {
                const batchLines = (remittanceLines ?? []).filter((l) => l.batchName === batchName);
                const batchTotal = batchLines.reduce((acc, l) => acc + Number(l.remit80 ?? 0), 0);
                const weekOf = batchLines[0]?.weekOf;
                return (
                  <Card key={batchName} className="portal-panel gap-3 py-3">
                    <CardHeader className="px-4 pb-0">
                      <CardTitle className="portal-page-header text-sm">
                        <div className="portal-action-row flex-wrap items-center">
                          <FileSpreadsheet size={14} className="text-purple-500" />
                          <span>{batchName}</span>
                          {weekOf && <span className="text-xs text-muted-foreground font-normal">Week of {fmt(weekOf)}</span>}
                        </div>
                        <span className="text-purple-600 font-bold">£{batchTotal.toFixed(2)}</span>
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="p-0">
                      <div className="portal-table-scroll overflow-x-auto">
                        <table className="w-full min-w-0 text-sm md:min-w-[64rem]">
                          <caption className="sr-only">{batchName} — remittance breakdown</caption>
                          <thead className="hidden md:table-header-group">
                            <tr className="border-b border-border text-muted-foreground">
                              <th className="py-2 px-4 text-left font-medium">Client</th>
                              <th className="py-2 px-4 text-left font-medium">PTS Ref</th>
                              <th className="py-2 px-4 text-left font-medium">Return Date</th>
                              <th className="py-2 px-4 text-left font-medium">PAX</th>
                              <th className="py-2 px-4 text-left font-medium">Currency</th>
                              <th className="py-2 px-4 text-right font-medium">Total IN</th>
                              <th className="py-2 px-4 text-right font-medium">Total OUT</th>
                              <th className="py-2 px-4 text-right font-medium">SFI</th>
                              <th className="py-2 px-4 text-right font-medium">SAFI</th>
                              <th className="py-2 px-4 text-right font-medium">PTRC</th>
                              <th className="py-2 px-4 text-right font-medium">PTS</th>
                              <th className="py-2 px-4 text-right font-medium text-amber-600">VAT (deducted)</th>
                              <th className="py-2 px-4 text-right font-medium">Net Remittance</th>
                              <th className="py-2 px-4 text-right font-medium text-purple-600">Your 80%</th>
                            </tr>
                          </thead>
                          <tbody className="grid gap-3 p-3 md:table-row-group md:p-0">
                            {batchLines.map((l) => (
                              <tr key={l.id} className="grid grid-cols-2 rounded-lg border border-border md:table-row md:rounded-none md:border-0 md:border-b hover:bg-accent/20">
                                <td className="py-2 px-4 font-medium"><span className="mb-1 block text-left text-[10px] font-medium text-muted-foreground md:hidden">Client</span>{l.clientName}</td>
                                <td className="py-2 px-4 font-mono text-xs"><span className="mb-1 block text-left text-[10px] font-medium text-muted-foreground md:hidden">PTS Ref</span>{l.ptsRef}</td>
                                <td className="py-2 px-4"><span className="mb-1 block text-left text-[10px] font-medium text-muted-foreground md:hidden">Return Date</span>{l.returnDate ?? "—"}</td>
                                <td className="py-2 px-4"><span className="mb-1 block text-left text-[10px] font-medium text-muted-foreground md:hidden">PAX</span>{l.pax ?? "—"}</td>
                                <td className="py-2 px-4"><span className="mb-1 block text-left text-[10px] font-medium text-muted-foreground md:hidden">Currency</span>{(l as any).currency ?? "GBP"}</td>
                                <td className="py-2 px-4 text-right"><span className="mb-1 block text-left text-[10px] font-medium text-muted-foreground md:hidden">Total IN</span>{l.totalIn ? `£${Number(l.totalIn).toFixed(2)}` : "—"}</td>
                                <td className="py-2 px-4 text-right"><span className="mb-1 block text-left text-[10px] font-medium text-muted-foreground md:hidden">Total OUT</span>{(l as any).totalOut ? `£${Number((l as any).totalOut).toFixed(2)}` : "—"}</td>
                                <td className="py-2 px-4 text-right"><span className="mb-1 block text-left text-[10px] font-medium text-muted-foreground md:hidden">SFI</span>{(l as any).sfi ? `£${Number((l as any).sfi).toFixed(2)}` : "—"}</td>
                                <td className="py-2 px-4 text-right"><span className="mb-1 block text-left text-[10px] font-medium text-muted-foreground md:hidden">SAFI</span>{(l as any).safi ? `£${Number((l as any).safi).toFixed(2)}` : "—"}</td>
                                <td className="py-2 px-4 text-right"><span className="mb-1 block text-left text-[10px] font-medium text-muted-foreground md:hidden">PTRC</span>{(l as any).ptrc ? `£${Number((l as any).ptrc).toFixed(2)}` : "—"}</td>
                                <td className="py-2 px-4 text-right"><span className="mb-1 block text-left text-[10px] font-medium text-muted-foreground md:hidden">PTS</span>{(l as any).pts ? `£${Number((l as any).pts).toFixed(2)}` : "—"}</td>
                                <td className="py-2 px-4 text-right text-amber-600"><span className="mb-1 block text-left text-[10px] font-medium text-muted-foreground md:hidden">VAT (deducted)</span>{((l as any).vatFromPortal ?? (l as any).vatFromPts) ? `−£${Number((l as any).vatFromPortal ?? (l as any).vatFromPts).toFixed(2)}` : "—"}</td>
                                <td className="py-2 px-4 text-right"><span className="mb-1 block text-left text-[10px] font-medium text-muted-foreground md:hidden">Net Remittance</span>{(() => { const gross = Number(l.remittance ?? 0); const vat = Number((l as any).vatFromPortal ?? (l as any).vatFromPts ?? 0); const net = gross - vat; return net > 0 ? `£${net.toFixed(2)}` : (gross > 0 ? `£${gross.toFixed(2)}` : "—"); })()}</td>
                                <td className="py-2 px-4 text-right font-semibold text-purple-600"><span className="mb-1 block text-left text-[10px] font-medium text-muted-foreground md:hidden">Your 80%</span>{l.remit80 ? `£${Number(l.remit80).toFixed(2)}` : "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* Timeline moved to /commission-timeline */}
        <TabsContent value="timeline-removed" className="min-w-0">
          {/* Disclaimer */}
          <div className="rounded-xl border p-4 mb-5 flex items-start gap-3" style={{ background: '#fffbeb', borderColor: '#f59e0b' }}>
            <Info size={16} className="shrink-0 mt-0.5 text-amber-600" />
            <div>
              <p className="font-semibold text-sm text-amber-800">Approximate dates — please read</p>
              <p className="text-xs mt-1 text-amber-700 leading-relaxed">
                The <strong>Final Supplier Payment Date</strong> shown here is set by JLT a few days <em>after</em> the final supplier has been paid. This buffer accounts for PTS processing time and ensures funds have fully cleared before we review the file for commission. These dates are therefore a <strong>guide only</strong> — your commission will become claimable once JLT has reviewed and approved the file, which may be slightly later than the date shown.
              </p>
            </div>
          </div>

          {timelineLoading ? (
            <div className="flex items-center justify-center h-40">
              <Loader2 className="h-6 w-6 animate-spin text-[#25736F]" />
            </div>
          ) : !timelineBookings || timelineBookings.length === 0 ? (
            <Card className="portal-panel">
              <CardContent className="py-6 text-center text-muted-foreground">
                <CalendarDays className="h-10 w-10 mx-auto mb-3 opacity-30" />
                <p>No upcoming commission dates yet.</p>
                <p className="text-sm mt-1">Dates will appear here once JLT sets the final supplier payment date on your bookings.</p>
              </CardContent>
            </Card>
          ) : (
            <>
              {/* Mini calendar strip — 3 months */}
              {(() => {
                const months = [calendarMonth, addMonths(calendarMonth, 1), addMonths(calendarMonth, 2)];
                const paymentDates = (timelineBookings ?? []).map((b) => new Date(b.finalSupplierPaymentDate));
                return (
                  <div className="mb-6">
                    <div className="flex items-center justify-between mb-3">
                      <button
                        className="p-1.5 rounded-lg hover:bg-accent transition-colors text-muted-foreground"
                        onClick={() => { setCalendarMonth((m) => addMonths(m, -1)); setHighlightedDate(null); }}
                      >
                        &#8249;
                      </button>
                      <span className="text-sm font-semibold text-foreground">
                        {fmtDate(calendarMonth, 'MMMM yyyy')} – {fmtDate(addMonths(calendarMonth, 2), 'MMMM yyyy')}
                      </span>
                      <button
                        className="p-1.5 rounded-lg hover:bg-accent transition-colors text-muted-foreground"
                        onClick={() => { setCalendarMonth((m) => addMonths(m, 1)); setHighlightedDate(null); }}
                      >
                        &#8250;
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      {months.map((month) => {
                        const days = eachDayOfInterval({ start: startOfMonth(month), end: endOfMonth(month) });
                        const firstDow = (startOfMonth(month).getDay() + 6) % 7; // Mon=0
                        return (
                          <div key={month.toISOString()} className="rounded-xl border border-border bg-card p-3">
                            <p className="text-xs font-semibold text-center text-muted-foreground mb-2">{fmtDate(month, 'MMMM yyyy')}</p>
                            <div className="grid grid-cols-7 gap-0.5 text-center">
                              {['M','T','W','T','F','S','S'].map((d, i) => (
                                <span key={i} className="text-[10px] text-muted-foreground font-medium py-0.5">{d}</span>
                              ))}
                              {Array.from({ length: firstDow }).map((_, i) => <span key={`e${i}`} />)}
                              {days.map((day) => {
                                const hasPayment = paymentDates.some((pd) => isSameDay(pd, day));
                                const isHighlighted = highlightedDate && isSameDay(highlightedDate, day);
                                const todayDay = isToday(day);
                                return (
                                  <button
                                    key={day.toISOString()}
                                    onClick={() => hasPayment ? setHighlightedDate(isHighlighted ? null : day) : undefined}
                                    className={`text-[11px] rounded-full w-6 h-6 mx-auto flex items-center justify-center transition-colors
                                      ${ isHighlighted ? 'bg-[#25736F] text-white font-bold' :
                                         hasPayment ? 'bg-[#E6F4F1] text-[#0f4c4a] font-bold hover:bg-[#B6DDD8] cursor-pointer' :
                                         todayDay ? 'ring-1 ring-[#25736F] text-foreground' :
                                         'text-muted-foreground' }
                                    `}
                                  >
                                    {day.getDate()}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {highlightedDate && (
                      <p className="text-xs text-center text-muted-foreground mt-2">
                        Showing bookings with payment date <strong>{fmtDate(highlightedDate, 'dd MMMM yyyy')}</strong> — <button className="underline" onClick={() => setHighlightedDate(null)}>clear filter</button>
                      </p>
                    )}
                  </div>
                );
              })()}

              {/* Grouped list */}
              {(() => {
                const now = new Date();
                const endOfThisMonth = endOfMonth(now);
                const endOfNextMonth = endOfMonth(addMonths(now, 1));
                const filtered = highlightedDate
                  ? (timelineBookings ?? []).filter((b) => isSameDay(new Date(b.finalSupplierPaymentDate), highlightedDate))
                  : (timelineBookings ?? []);

                const overdue = filtered.filter((b) => isBefore(new Date(b.finalSupplierPaymentDate), now));
                const thisMonth = filtered.filter((b) => { const d = new Date(b.finalSupplierPaymentDate); return !isBefore(d, now) && !isBefore(endOfThisMonth, d); });
                const nextMonth = filtered.filter((b) => { const d = new Date(b.finalSupplierPaymentDate); return isBefore(endOfThisMonth, d) && !isBefore(endOfNextMonth, d); });
                const further = filtered.filter((b) => isBefore(endOfNextMonth, new Date(b.finalSupplierPaymentDate)));

                const TimelineRow = ({ b }: { b: typeof filtered[0] }) => (
                  <div className="portal-panel flex flex-col items-stretch justify-between gap-3 p-4 sm:flex-row sm:items-center hover:bg-accent/30 transition-colors">
                    <div className="flex-1 min-w-0">
                      <p className="font-semibold text-foreground truncate">{b.clientName}</p>
                      <div className="flex flex-wrap gap-x-4 gap-y-0.5 mt-0.5">
                        {b.departureDate && (
                          <span className="text-xs text-muted-foreground flex items-center gap-1">
                            <Plane size={10} /> Departs {fmtDate(new Date(b.departureDate), 'dd/MM/yyyy')}
                          </span>
                        )}
                        <span className="text-xs font-medium" style={{ color: '#0f4c4a' }}>
                          Payment date: {fmtDate(new Date(b.finalSupplierPaymentDate), 'dd MMM yyyy')}
                        </span>
                      </div>
                      {b.expectedCommission && (
                        <p className="text-sm font-semibold mt-0.5" style={{ color: '#065f46' }}>£{Number(b.expectedCommission).toFixed(2)}</p>
                      )}
                      {b.ptsRef && <p className="text-xs text-muted-foreground font-mono">{b.ptsRef}</p>}
                    </div>
                    <div className="portal-action-row flex-wrap items-center">
                      <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                        b.claimStatus === 'processing' ? 'bg-orange-100 text-orange-700' :
                        b.claimStatus === 'top_up_required' ? 'bg-red-100 text-red-700' :
                        'bg-muted text-muted-foreground'
                      }`}>{b.currentStage}</span>
                      <Link href={`/bookings/${b.id}`}>
                        <button className="p-1 rounded hover:bg-muted"><ChevronRight size={16} className="text-muted-foreground" /></button>
                      </Link>
                    </div>
                  </div>
                );

                const Section = ({ title, items, accent }: { title: string; items: typeof filtered; accent?: string }) =>
                  items.length === 0 ? null : (
                    <div className="mb-5">
                      <h3 className="text-xs font-bold uppercase tracking-wider mb-2" style={{ color: accent ?? '#6b7280' }}>{title}</h3>
                      <div className="space-y-2">
                        {items.map((b) => <TimelineRow key={b.id} b={b} />)}
                      </div>
                    </div>
                  );

                return (
                  <>
                    <Section title="Overdue — payment date passed" items={overdue} accent="#dc2626" />
                    <Section title="This month" items={thisMonth} accent="#0f4c4a" />
                    <Section title="Next month" items={nextMonth} accent="#374151" />
                    <Section title="Further ahead" items={further} accent="#6b7280" />
                    {filtered.length === 0 && (
                      <p className="text-sm text-center text-muted-foreground py-8">No bookings match this date.</p>
                    )}
                  </>
                );
              })()}
            </>
          )}
        </TabsContent>

        <TabsContent value="not-ready" className="min-w-0">
          <div className="rounded-lg border p-3 mb-2 flex items-start gap-2" style={{ background: '#fffbeb', borderColor: '#fcd34d' }}>
            <Zap size={16} className="shrink-0 mt-0.5" style={{ color: '#92400e' }} />
            <div>
              <p className="font-semibold text-sm" style={{ color: '#92400e' }}>Commission Pre-Authorisation</p>
              <p className="text-xs mt-0.5" style={{ color: '#92400e', opacity: 0.85 }}>
                Enable pre-authorisation on individual bookings to let JLT automatically process your commission claim as soon as the file is ready — no manual claim needed.
                Open any booking below and toggle the pre-authorisation switch.
              </p>
            </div>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground mb-2">These bookings have commission due but aren't ready to claim yet — we'll notify you as each one moves to Ready to Claim.</p>
          {notReady.length === 0 ? (
            <Card className="portal-panel">
              <CardContent className="py-6 text-center text-muted-foreground">
                <p>All your bookings are either claimable or already processed.</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-2">
              {missingCommission.length > 0 && (
                <div className="rounded-lg px-3 py-2 text-xs flex items-center gap-2"
                  style={{ background: '#fffbeb', color: '#92400e' }}>
                  <AlertCircle size={14} />
                  <span>{missingCommission.length} booking{missingCommission.length > 1 ? "s are" : " is"} missing a commission amount — open each booking to add your expected amount.</span>
                </div>
              )}
              {notReady.map((b) => (
                <BookingRow key={b.id} booking={b} showStatus highlightMissing />
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
      </section>
      <aside aria-label="Commission context" className="grid min-w-0 gap-3 lg:grid-cols-2">
      <div className="portal-panel flex min-w-0 flex-col gap-2 p-3">
      <h2 className="text-sm font-semibold">Commission overview</h2>
      {/* Missing commission prompt */}
      {missingCommission.length > 0 && (
        <div className="rounded-lg border-l-2 p-3 flex items-start gap-2"
          style={{ borderLeftColor: '#f59e0b', background: '#fffbeb' }}>
          <AlertCircle size={18} style={{ color: '#f59e0b' }} className="flex-shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-sm" style={{ color: '#92400e' }}>
              {missingCommission.length} booking{missingCommission.length > 1 ? "s are" : " is"} missing a commission amount
            </p>
            <p className="text-xs mt-0.5" style={{ color: '#92400e', opacity: 0.8 }}>
              Open each booking to add your expected commission amount. This helps us track your earnings accurately.
            </p>
            <p className="text-xs mt-1 font-medium" style={{ color: '#92400e' }}>
              {missingCommission.map((b) => b.clientName).join(", ")}
            </p>
          </div>
        </div>
      )}

      {/* Lifetime earnings callout */}
      {(paidTotal + awaitingTotal + processingTotal + claimableTotal + pendingTotal) > 0 && (
        <div className="rounded-lg px-3 py-2.5 flex items-center gap-2"
          style={{ background: '#E6F4F1', border: '1px solid #B6DDD8' }}>
          <TrendingUp size={20} style={{ color: '#059669' }} className="flex-shrink-0" />
          <div>
            <p className="font-semibold text-sm" style={{ color: '#065f46' }}>
              Total commissions across all bookings: £{(paidTotal + awaitingTotal + processingTotal + claimableTotal + pendingTotal).toFixed(2)}
            </p>
            <p className="text-xs mt-0.5" style={{ color: '#065f46', opacity: 0.75 }}>
              {paidTotal > 0 && `£${paidTotal.toFixed(2)} paid`}{paidTotal > 0 && (awaitingTotal + processingTotal + claimableTotal + pendingTotal) > 0 ? ' · ' : ''}
              {awaitingTotal > 0 && `£${awaitingTotal.toFixed(2)} awaiting payment`}{awaitingTotal > 0 && (processingTotal + claimableTotal + pendingTotal) > 0 ? ' · ' : ''}
              {processingTotal > 0 && `£${processingTotal.toFixed(2)} processing`}{processingTotal > 0 && (claimableTotal + pendingTotal) > 0 ? ' · ' : ''}
              {claimableTotal > 0 && `£${claimableTotal.toFixed(2)} ready to claim`}{claimableTotal > 0 && pendingTotal > 0 ? ' · ' : ''}
              {pendingTotal > 0 && `£${pendingTotal.toFixed(2)} pending`}
            </p>
          </div>
        </div>
      )}

      </div>

      {/* Pre-Auth Explainer Banner */}
      <div className="portal-panel min-w-0 rounded-xl overflow-hidden" style={{ border: '1px solid #B6DDD8', background: '#E6F4F1' }}>
        <div className="px-3 py-3">
          <div className="flex items-start gap-2">
            <div className="w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: '#B6DDD8' }}>
              <Zap size={16} className="text-[#24343D]" />
            </div>
            <div className="flex-1 min-w-0">
              <h2 className="font-semibold text-sm" style={{ color: '#0f4c4a' }}>Commission Pre-Authorisation — scheduled after travel</h2>
              <p className="text-xs mt-1 leading-relaxed" style={{ color: '#0f4c4a', opacity: 0.85 }}>
                Pre-authorisation lets JLT process your commission without a manual claim, but only once seven full days have passed after the client’s departure date.
              </p>
            </div>
          </div>
          <div className="mt-2 grid grid-cols-1 gap-2">
            <div className="flex items-start gap-2 rounded-lg p-2" style={{ background: '#FFFFFF' }}>
              <span className="text-lg mt-0.5">⚡</span>
              <div>
                <p className="text-xs font-bold" style={{ color: '#0f4c4a' }}>Post-travel safeguard</p>
                <p className="text-xs mt-0.5" style={{ color: '#0f4c4a', opacity: 0.75 }}>Claims wait until seven full days after departure before entering the commission workflow.</p>
              </div>
            </div>
          </div>
          <details className="mt-2">
            <summary className="cursor-pointer text-xs font-semibold">How pre-authorisation works</summary>
            <div className="mt-2 space-y-2">
            <div className="flex items-start gap-2 rounded-lg p-2" style={{ background: '#FFFFFF' }}>
              <span className="text-lg mt-0.5">🔒</span>
              <div>
                <p className="text-xs font-bold" style={{ color: '#0f4c4a' }}>You stay in control</p>
                <p className="text-xs mt-0.5" style={{ color: '#0f4c4a', opacity: 0.75 }}>Toggle on or off per booking at any time before it becomes claimable.</p>
              </div>
            </div>
            <div className="flex items-start gap-2 rounded-lg p-2" style={{ background: '#FFFFFF' }}>
              <span className="text-lg mt-0.5">💸</span>
              <div>
                <p className="text-xs font-bold" style={{ color: '#0f4c4a' }}>Get paid faster</p>
                <p className="text-xs mt-0.5" style={{ color: '#0f4c4a', opacity: 0.75 }}>Faster claims mean faster payment — especially useful during busy booking periods.</p>
              </div>
            </div>
            </div>
          </details>
          <div className="mt-2 flex items-start gap-2 rounded-lg px-2 py-2" style={{ background: '#B6DDD8', color: '#414141' }}>
            <Zap size={16} className="flex-shrink-0" />
            <p className="text-xs font-semibold">
              To enable pre-auth on a booking: go to the{" "}<button className="underline font-bold cursor-pointer" style={{ color: '#414141' }} onClick={() => setActiveTab("not-ready")}>Pending</button>{" "}tab below and toggle it on for each booking you'd like to pre-authorise.
            </p>
          </div>
        </div>
      </div>

      </aside>
      </div>

      <Dialog open={!!claimTarget} onOpenChange={(open) => { if (!open) { setClaimTarget(null); setClaimStep("confirmation"); } }}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{claimStep === "confirmation" ? "Before you claim" : "Claim Commission"}</DialogTitle>
            <DialogDescription>
              {claimStep === "confirmation" ? (
                <>Step 1 of 2 — confirm the booking is ready for commission for <strong>{claimTarget?.clientName}</strong>.</>
              ) : (
                <>
                  Step 2 of 2 — add the claim details for <strong>{claimTarget?.clientName}</strong>.
                  {claimTarget?.expectedCommission && (
                    <span className="block mt-1 font-semibold" style={{ color: '#065f46' }}>
                      Expected commission: £{Number(claimTarget.expectedCommission).toFixed(2)}
                    </span>
                  )}
                </>
              )}
            </DialogDescription>
          </DialogHeader>

          {claimStep === "confirmation" ? (
            <div className="py-4 space-y-4">
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 space-y-2">
                <div className="flex items-center gap-2 text-amber-900">
                  <AlertTriangle className="h-4 w-4 flex-shrink-0" />
                  <p className="text-sm font-semibold">Please read before claiming commission</p>
                </div>
                <p className="text-sm text-amber-800">
                  Once you claim commission on a booking, <strong>amendments cannot be made to that file</strong>.
                </p>
                <p className="text-sm text-amber-800">
                  If an amendment is required after commission has been claimed, a <strong>new PTS file will need to be created</strong> and new PTS booking fees will apply.
                </p>
              </div>

              <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 space-y-4">
              <div className="flex items-start gap-3">
                <Checkbox
                  id="booking-complete-confirmation"
                  checked={bookingCompleteConfirmed}
                  onCheckedChange={(checked) => setBookingCompleteConfirmed(checked === true)}
                  className="mt-0.5"
                />
                <Label htmlFor="booking-complete-confirmation" className="cursor-pointer text-sm leading-relaxed text-amber-950">
                  <strong>I confirm this booking is complete</strong> and that no further amendments, reimbursements, or refunds are due.
                </Label>
              </div>

              <div className="space-y-2">
                <Label className="text-sm font-semibold text-amber-950">
                  Does this booking include Suntransfers, Transferz, or Holiday Extras? <span className="text-red-600">*</span>
                </Label>
                <p className="text-xs text-amber-900/80">This helps JLT verify these suppliers have been added to and paid through PTS where required.</p>
                <RadioGroup
                  value={hasKeyTransferSupplier === null ? undefined : hasKeyTransferSupplier ? "yes" : "no"}
                  onValueChange={(value) => setHasKeyTransferSupplier(value === "yes")}
                  className="portal-action-row flex-col items-stretch sm:flex-row"
                >
                  <div className="flex items-center gap-2 rounded-md border border-amber-200 bg-white px-3 py-2">
                    <RadioGroupItem value="yes" id="key-supplier-yes" />
                    <Label htmlFor="key-supplier-yes" className="cursor-pointer">Yes</Label>
                  </div>
                  <div className="flex items-center gap-2 rounded-md border border-amber-200 bg-white px-3 py-2">
                    <RadioGroupItem value="no" id="key-supplier-no" />
                    <Label htmlFor="key-supplier-no" className="cursor-pointer">No</Label>
                  </div>
                </RadioGroup>
              </div>
              </div>
            </div>
          ) : (
            <div className="py-4 space-y-5">
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
                Booking readiness and supplier declaration confirmed.
              </div>
              <div className="space-y-2">
                <Label className="text-sm font-semibold" htmlFor="gross-amount">
                  Expected Gross Commission <span className="text-red-500">*</span>
                </Label>
                <p className="text-xs text-muted-foreground">
                  Enter the total commission before PTS fees, card charges, and any commission split. For a personal booking with no commission due, enter £0 to complete the required claim record.
                </p>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">£</span>
                  <Input
                    id="gross-amount"
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={grossAmount}
                    onChange={(e) => setGrossAmount(e.target.value)}
                    className="pl-7"
                  />
                </div>
              </div>

              <div>
                <Label className="text-sm font-semibold mb-2 block">Booking Type</Label>
                <RadioGroup
                  value={selectedType}
                  onValueChange={(v) => setSelectedType(v as BookingType)}
                  className="portal-form-grid grid-cols-1 sm:grid-cols-2 gap-3"
                >
                  {(Object.entries(BOOKING_TYPE_LABELS) as [BookingType, string][]).map(([value, label]) => (
                    <div key={value} className="relative">
                      <RadioGroupItem value={value} id={`type-${value}`} className="sr-only" />
                      <Label
                        htmlFor={`type-${value}`}
                        className={`flex items-center justify-center gap-2 p-3 rounded-lg border-2 cursor-pointer text-sm font-medium transition-all ${
                          selectedType === value
                            ? "border-[#25736F] bg-[#E6F4F1] text-foreground"
                            : "border-border bg-card text-muted-foreground hover:border-[#B6DDD8]"
                        }`}
                      >
                        {label}
                      </Label>
                    </div>
                  ))}
                </RadioGroup>
              </div>
            </div>
          )}

          <DialogFooter className="portal-action-row flex-col items-stretch sm:flex-row sm:justify-end">
            {claimStep === "confirmation" ? (
              <>
                <Button variant="outline" onClick={() => setClaimTarget(null)}>Cancel</Button>
                <Button
                  className="bg-[#25736F] hover:bg-[#1D5C59] text-white font-semibold"
                  onClick={() => setClaimStep("details")}
                  disabled={!bookingCompleteConfirmed || hasKeyTransferSupplier === null}
                >
                  Continue to claim details
                </Button>
              </>
            ) : (
              <>
                <Button variant="outline" onClick={() => setClaimStep("confirmation")}>Back</Button>
                <Button
                  className="bg-[#25736F] hover:bg-[#1D5C59] text-white font-semibold"
                  onClick={submitClaim}
                  disabled={claimMutation.isPending}
                >
                  {claimMutation.isPending ? (
                    <><Loader2 className="h-4 w-4 animate-spin mr-2" /> Submitting...</>
                  ) : (
                    "Submit Claim"
                  )}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
