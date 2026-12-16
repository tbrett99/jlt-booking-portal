import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { useParams, Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "sonner";
import { ArrowLeft, AlertTriangle, Loader2 } from "lucide-react";

export default function CancellationForm() {
  const { id } = useParams<{ id: string }>();
  const bookingId = Number(id);
  const [, navigate] = useLocation();
  const [supplierCancellationConfirmed, setSupplierCancellationConfirmed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const { data: booking } = trpc.bookings.byId.useQuery({ id: bookingId });
  const submitCancellation = trpc.cancellations.submit.useMutation();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supplierCancellationConfirmed) {
      toast.error("Please confirm that you have cancelled directly with the supplier.");
      return;
    }
    setIsSubmitting(true);
    try {
      await submitCancellation.mutateAsync({ bookingId, supplierCancellationConfirmed: true });
      toast.success("Cancellation request submitted. JLT will now update PTS and cancel any pending supplier payments.");
      navigate(`/bookings/${bookingId}`);
    } catch (err: any) {
      toast.error(err.message || "Failed to submit cancellation");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="portal-page portal-v2-page min-w-0 max-w-6xl mx-auto space-y-6 break-words">
      <div className="portal-page-header min-w-0 flex-wrap flex items-center gap-3">
        <Link href={`/bookings/${bookingId}`}>
          <Button variant="ghost" size="sm" className="gap-2"><ArrowLeft size={16} />Back</Button>
        </Link>
        <div className="space-y-1">
          <h1 className="text-xl font-bold">Cancel Booking</h1>
          {booking && <p className="text-sm text-muted-foreground">{booking.clientName} — Booking #{bookingId}</p>}
        </div>
      </div>

      <Card className="portal-panel border-destructive/30">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2 text-destructive">
            <AlertTriangle size={18} />
            Confirm Cancellation
          </CardTitle>
        </CardHeader>
        <CardContent>
<div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.8fr)]"><section aria-label="1. Supplier cancellation responsibility" className="space-y-4">
<h2 className="text-sm font-semibold">1. Complete the supplier cancellation</h2>          <div className="p-4 rounded-lg mb-5" style={{ background: '#fee2e2' }}>
            <p className="text-sm font-medium text-red-800">You must cancel the booking directly with the supplier before submitting this request.</p>
            <p className="text-sm text-red-700 mt-1">
              This form does not cancel the booking with the supplier. It informs JLT that the cancellation has been completed, so we can update the PTS file and cancel any pending supplier payments. If any amounts need to be refunded, please also submit a Refund Request from the booking page.
            </p>
          </div>

</section>
<section aria-label="2. Confirm and notify JLT" className="space-y-4">
<h2 className="text-sm font-semibold">2. Confirm &amp; notify JLT</h2>          <form onSubmit={handleSubmit} className="space-y-5">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={supplierCancellationConfirmed}
                onChange={(e) => setSupplierCancellationConfirmed(e.target.checked)}
                className="mt-0.5 w-4 h-4"
              />
              <span className="text-sm">
                I confirm that I have already cancelled the full booking directly with the supplier for <strong>{booking?.clientName}</strong> (Booking #{bookingId}). I am submitting this request to notify JLT so that PTS and any pending supplier payments can be updated.
              </span>
            </label>
            <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-3">
              <Button
                type="submit"
                disabled={isSubmitting || !supplierCancellationConfirmed}
                variant="destructive"
                className="font-semibold"
              >
                {isSubmitting ? <><Loader2 size={16} className="animate-spin mr-2" />Submitting...</> : "Submit Cancellation Request"}
              </Button>
              <Link href={`/bookings/${bookingId}`}><Button type="button" variant="outline">Go Back</Button></Link>
            </div>
          </form>

</section>
</div>        </CardContent>
      </Card>
    </div>
  );
}
