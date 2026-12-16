import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { Loader2, Search, XCircle, CheckCircle } from "lucide-react";
import { format } from "date-fns";
import { useLocation } from "wouter";

export default function AgentCancelBooking() {
  const [, navigate] = useLocation();
  const [search, setSearch] = useState("");
  const [selectedBookingId, setSelectedBookingId] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [supplierCancellationConfirmed, setSupplierCancellationConfirmed] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const { data: bookings, isLoading } = trpc.bookings.myBookings.useQuery();

  const cancelMutation = trpc.cancellations.submit.useMutation({
    onSuccess: () => {
      setSubmitted(true);
      toast.success("Cancellation request submitted.");
    },
    onError: (err) => toast.error(err.message),
  });

  const activeBookings = (bookings ?? []).filter(
    (b) => !["Cancelled", "Commission Claimed", "Commission Due for Payment", "Commission Paid"].includes(b.currentStage)
  );

  const filtered = activeBookings.filter(
    (b) =>
      b.clientName.toLowerCase().includes(search.toLowerCase()) ||
      (b.topdogRef ?? "").toLowerCase().includes(search.toLowerCase())
  );

  const selected = activeBookings.find((b) => b.id === selectedBookingId);

  const handleSubmit = () => {
    if (!selectedBookingId || !reason.trim()) {
      toast.error("Please select a booking and provide a reason.");
      return;
    }
    if (!supplierCancellationConfirmed) {
      toast.error("Please confirm that you have cancelled directly with the supplier.");
      return;
    }
    cancelMutation.mutate({ bookingId: selectedBookingId, reason, supplierCancellationConfirmed: true });
  };

  if (submitted) {
    return (
      <div className="portal-page portal-v2-page min-w-0 p-3 sm:p-6 max-w-xl mx-auto break-words">
        <Card className="portal-panel">
          <CardContent className="py-16 text-center">
            <CheckCircle className="h-12 w-12 text-[#25736F] mx-auto mb-4" />
            <h2 className="text-xl font-bold mb-2">Cancellation Request Submitted</h2>
            <p className="text-muted-foreground mb-6">
              JLT has been informed that you have cancelled with the supplier. Our team will update PTS and cancel any pending supplier payments.
            </p>
            <Button onClick={() => navigate("/dashboard")} className="bg-[#25736F] hover:bg-[#25736F] text-white">
              Back to Dashboard
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="portal-page min-w-0 p-3 sm:p-6 max-w-6xl mx-auto break-words">
      <div className="portal-page-header flex-col items-start mb-6">
        <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
          <XCircle className="h-6 w-6 text-red-500" />
          Cancel a Booking
        </h1>
        <p className="text-muted-foreground mt-1">First cancel directly with the supplier, then use this form to notify JLT so we can update PTS and cancel any pending supplier payments.</p>
      </div>

<div className="portal-v2-workspace grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
<main aria-label="Select booking and give a reason" className="portal-v2-main min-w-0 space-y-4">      {/* Step 1: Search & Select */}
      <Card className="portal-panel mb-6">
        <CardHeader>
          <CardTitle className="text-base">Step 1 — Select Booking</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-2 mb-4">
            <label className="block text-sm font-medium" htmlFor="booking-search">Search bookings</label>
            <div className="portal-filters relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              id="booking-search"
              className="pl-9"
              placeholder="Search by client name..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            </div>
          </div>
          {isLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="h-6 w-6 animate-spin text-[#25736F]" />
            </div>
          ) : filtered.length === 0 ? (
            <p className="text-center text-muted-foreground py-6 text-sm">No active bookings found.</p>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {filtered.map((b) => (
                <button
                  key={b.id}
                  onClick={() => setSelectedBookingId(b.id)}
                  className={`w-full text-left p-3 rounded-lg border transition-colors ${
                    selectedBookingId === b.id
                      ? "border-[#B6DDD8] bg-[#E6F4F1]/10"
                      : "border-border hover:border-[#B6DDD8] hover:bg-accent/30"
                  }`}
                >
                  <p className="font-medium text-foreground">{b.clientName}</p>
                  <p className="text-xs text-muted-foreground">
                    Departure: {b.departureDate ? format(new Date(b.departureDate), "dd/MM/yyyy") : "—"} ·{" "}
                    Stage: {b.currentStage}
                    <span hidden>{b.topdogRef ? ` · Topdog: ${b.topdogRef}` : ""}</span>
                  </p>
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Step 2: Reason */}
      {selected && (
        <Card className="portal-panel mb-6">
          <CardHeader>
            <CardTitle className="text-base">Step 2 — Cancellation Reason</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="mb-4 p-3 bg-accent/30 rounded-lg">
              <p className="font-medium">{selected.clientName}</p>
              <p className="text-sm text-muted-foreground">
                Departure: {selected.departureDate ? format(new Date(selected.departureDate), "dd/MM/yyyy") : "—"}
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="reason">Reason for Cancellation *</Label>
              <Textarea
                id="reason"
                placeholder="Please describe the reason for cancellation..."
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={4}
              />
            </div>
          </CardContent>
        </Card>
      )}

</main>
<aside aria-label="Cancellation confirmation" className="portal-v2-rail min-w-0 space-y-4">
      {selected && (
        <Card className="portal-panel mb-6 border-red-200 bg-red-50/50">
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2 text-red-800">
              <XCircle className="h-4 w-4" />
              Step 3 — Confirm Supplier Cancellation
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-red-800 mb-4">
              This request does not cancel the booking with the supplier. You are responsible for completing the supplier cancellation before notifying JLT.
            </p>
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={supplierCancellationConfirmed}
                onChange={(event) => setSupplierCancellationConfirmed(event.target.checked)}
                className="mt-0.5 h-4 w-4"
              />
              <span className="text-sm text-red-900">
                I confirm that I have already cancelled this booking directly with the supplier. I am submitting this request so JLT can update PTS and cancel any pending supplier payments.
              </span>
            </label>
          </CardContent>
        </Card>
      )}

      <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-3">
        <Button variant="outline" onClick={() => navigate("/dashboard")}>
          Back
        </Button>
        <Button
          onClick={handleSubmit}
          disabled={!selectedBookingId || !reason.trim() || !supplierCancellationConfirmed || cancelMutation.isPending}
          className="bg-red-500 hover:bg-red-600 text-white"
        >
          {cancelMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
          Submit Cancellation Request
        </Button>
      </div>

</aside>
</div>
    </div>
  );
}
