import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { useParams, Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { ArrowLeft, Loader2, Plus, Minus, Lock, AlertTriangle, Info } from "lucide-react";

type Supplier = { supplierName: string; amountDue: string };

export default function RefundForm() {
  const { id } = useParams<{ id: string }>();
  const bookingId = Number(id);
  const [, navigate] = useLocation();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [disclaimerOpen, setDisclaimerOpen] = useState(false);
  const [disclaimerAccepted, setDisclaimerAccepted] = useState(false);
  const [introOpen, setIntroOpen] = useState(true);

  const [refundType, setRefundType] = useState<"supplier" | "customer" | "both">("both");
  const [supplierCount, setSupplierCount] = useState(1);
  const [suppliers, setSuppliers] = useState<Supplier[]>([{ supplierName: "", amountDue: "" }]);
  const [amountToClient, setAmountToClient] = useState("");
  const [refundReason, setRefundReason] = useState("");
  const [clientBankName, setClientBankName] = useState("");
  const [clientSortCode, setClientSortCode] = useState("");
  const [clientAccountNumber, setClientAccountNumber] = useState("");
  const [stepsTaken, setStepsTaken] = useState("");

  const { data: booking } = trpc.bookings.byId.useQuery({ id: bookingId });
  const submitRefund = trpc.refunds.submit.useMutation();

  const updateSupplierCount = (count: number) => {
    const n = Math.max(0, count);
    setSupplierCount(n);
    setSuppliers((prev) => {
      const updated = [...prev];
      while (updated.length < n) updated.push({ supplierName: "", amountDue: "" });
      return updated.slice(0, n);
    });
  };

  const updateSupplier = (index: number, field: keyof Supplier, value: string) => {
    setSuppliers((prev) => prev.map((s, i) => i === index ? { ...s, [field]: value } : s));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundReason.trim() || !stepsTaken.trim()) {
      toast.error("Please fill in all required fields");
      return;
    }
    // Show disclaimer modal before submitting
    setDisclaimerOpen(true);
  };

  const handleConfirmSubmit = async () => {
    setDisclaimerOpen(false);
    setIsSubmitting(true);
    try {
      await submitRefund.mutateAsync({
        bookingId,
        refundType,
        supplierCount,
        amountToClient: amountToClient ? Number(amountToClient) : undefined,
        refundReason,
        clientBankName: clientBankName || undefined,
        clientSortCode: clientSortCode || undefined,
        clientAccountNumber: clientAccountNumber || undefined,
        stepsTaken,
        suppliers: suppliers
          .filter((s) => s.supplierName.trim())
          .map((s) => ({ supplierName: s.supplierName, amountDue: Number(s.amountDue) || 0 })),
      });
      toast.success("Refund request submitted successfully");
      navigate(`/bookings/${bookingId}`);
    } catch (err: any) {
      toast.error(err.message || "Failed to submit refund request");
    } finally {
      setIsSubmitting(false);
    }
  };

  const showSupplierFields = refundType === "supplier" || refundType === "both";
  const showClientFields = refundType === "customer" || refundType === "both";

  return (
    <div className="portal-page portal-v2-page min-w-0 max-w-6xl mx-auto space-y-6 break-words">
      <div className="portal-page-header min-w-0 flex-wrap flex items-center gap-3">
        <Link href={`/bookings/${bookingId}`}>
          <Button variant="ghost" size="sm" className="gap-2"><ArrowLeft size={16} />Back</Button>
        </Link>
        <div className="space-y-1">
          <h1 className="text-xl font-bold">Request Refund</h1>
          {booking && <p className="text-sm text-muted-foreground">{booking.clientName} — Booking #{bookingId}</p>}
        </div>
      </div>

      {/* Agent responsibility notice */}

      <Card className="portal-panel">
        <CardHeader><CardTitle className="text-base">Refund Details</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-6">
<fieldset className="portal-v2-form-section min-w-0 rounded-xl border p-4 space-y-4"><legend className="px-2 text-sm font-semibold">1. Refund scope</legend>            {/* Refund type */}
            <div className="space-y-2">
              <Label>Refund Type <span className="text-destructive">*</span></Label>
              <div className="flex flex-wrap gap-3">
                {(["supplier", "customer", "both"] as const).map((type) => (
                  <label key={type} className="flex items-center gap-2 cursor-pointer">
                    <input type="radio" name="refundType" checked={refundType === type}
                      onChange={() => setRefundType(type)} className="w-4 h-4" />
                    <span className="text-sm capitalize">{type === "both" ? "Supplier & Customer" : type}</span>
                  </label>
                ))}
              </div>
            </div>

</fieldset>
<div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.8fr)]"><section aria-label="Refund amounts and supplier evidence" className="space-y-4">
<fieldset className="portal-v2-form-section min-w-0 rounded-xl border p-4 space-y-4"><legend className="px-2 text-sm font-semibold">2. Refund amounts</legend>            {/* Supplier section */}
            {showSupplierFields && (
              <div className="space-y-4 p-4 rounded-lg border" style={{ background: '#FFF6ED' }}>
                <div className="flex items-center justify-between">
                  <Label>Number of Suppliers Refunding</Label>
                  <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex items-center gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => updateSupplierCount(supplierCount - 1)}>
                      <Minus size={14} />
                    </Button>
                    <span className="w-8 text-center font-medium">{supplierCount}</span>
                    <Button type="button" variant="outline" size="sm" onClick={() => updateSupplierCount(supplierCount + 1)}>
                      <Plus size={14} />
                    </Button>
                  </div>
                </div>
                {suppliers.map((supplier, index) => (
                  <div key={index} className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 bg-white rounded-lg border">
                    <div className="space-y-1">
                      <Label className="text-xs">Supplier {index + 1} Name</Label>
                      <Input placeholder="Supplier name" value={supplier.supplierName}
                        onChange={(e) => updateSupplier(index, "supplierName", e.target.value)} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Amount Due (£)</Label>
                      <Input type="number" placeholder="0.00" step="0.01" min="0" value={supplier.amountDue}
                        onChange={(e) => updateSupplier(index, "amountDue", e.target.value)} />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Client refund amount */}
            {showClientFields && (
              <div className="space-y-2">
                <Label htmlFor="amountToClient">Amount to Refund to Client (£)</Label>
                <Input id="amountToClient" type="number" placeholder="0.00" step="0.01" min="0"
                  value={amountToClient} onChange={(e) => setAmountToClient(e.target.value)} />
              </div>
            )}

</fieldset>
<fieldset className="portal-v2-form-section min-w-0 rounded-xl border p-4 space-y-4"><legend className="px-2 text-sm font-semibold">3. Reason and supplier follow-up</legend>            {/* Refund reason */}
            <div className="space-y-2">
              <Label htmlFor="refundReason">Refund Reason <span className="text-destructive">*</span></Label>
              <Textarea id="refundReason" placeholder="Explain the reason for the refund..."
                value={refundReason} onChange={(e) => setRefundReason(e.target.value)}
                className="min-h-[80px]" required />
            </div>

            {/* Steps taken */}
            <div className="space-y-2">
              <Label htmlFor="stepsTaken">Steps Taken So Far <span className="text-destructive">*</span></Label>
              <p className="text-xs text-muted-foreground">Please describe what you have already done to initiate the refund with suppliers.</p>
              <Textarea id="stepsTaken" placeholder="e.g. Contacted supplier on 01/01/2025, awaiting response..."
                value={stepsTaken} onChange={(e) => setStepsTaken(e.target.value)}
                className="min-h-[80px]" required />
            </div>

</fieldset>

</section>
<section aria-label="Payee and submission" className="space-y-4">
<fieldset className="portal-v2-form-section min-w-0 rounded-xl border p-4 space-y-4"><legend className="px-2 text-sm font-semibold">4. Client payee details</legend>            {/* Bank details */}
            {showClientFields && (
              <div className="space-y-4 p-4 rounded-lg border">
                <div className="flex items-center gap-2">
                  <Lock size={14} style={{ color: '#25736F' }} />
                  <Label className="text-sm font-semibold">Client Bank Details</Label>
                  <span className="text-xs px-2 py-0.5 rounded-full" style={{ background: '#d1fae5', color: '#065f46' }}>
                    AES-256 Encrypted
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">These details are encrypted at rest and only accessible to admin staff.</p>
                <div className="grid gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Account Name (Name on Account)</Label>
                    <Input placeholder="e.g. John Smith" value={clientBankName}
                      onChange={(e) => setClientBankName(e.target.value)} />
                  </div>
                  <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs">Sort Code</Label>
                      <Input placeholder="00-00-00" value={clientSortCode}
                        onChange={(e) => setClientSortCode(e.target.value)} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Account Number</Label>
                      <Input placeholder="12345678" value={clientAccountNumber}
                        onChange={(e) => setClientAccountNumber(e.target.value)} />
                    </div>
                  </div>
                </div>
              </div>
            )}

</fieldset>
            <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-3 pt-2">
              <Button type="submit" disabled={isSubmitting} style={{ background: '#25736F', color: '#FFFFFF' }} className="font-semibold">
                {isSubmitting ? <><Loader2 size={16} className="animate-spin mr-2" />Submitting...</> : "Submit Refund Request"}
              </Button>
              <Link href={`/bookings/${bookingId}`}><Button type="button" variant="outline">Cancel</Button></Link>
            </div>

</section>
</div>
          </form>
        </CardContent>
      </Card>

      {/* Intro responsibility modal — shown on page load */}
      <Dialog open={introOpen} onOpenChange={() => {}}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-md" onPointerDownOutside={(e) => e.preventDefault()} onEscapeKeyDown={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-700">
              <AlertTriangle size={18} className="shrink-0" />
              Important — Please read before submitting
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm text-foreground">
            <p><strong>You are responsible for initiating the refund directly with the supplier</strong> (where applicable) and for chasing it through to completion.</p>
            <p>Once you submit this form, you will receive a confirmation email with full details on timelines and the refund process. <strong>Please read this carefully.</strong></p>
            <p>JLT will support you throughout the process, but the supplier relationship and initial contact is your responsibility.</p>
          </div>
          <DialogFooter>
            <Button
              onClick={() => setIntroOpen(false)}
              style={{ background: '#25736F', color: '#FFFFFF' }}
              className="font-semibold w-full"
            >
              I understand — Continue to Form
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Refund fee disclaimer modal */}
      <Dialog open={disclaimerOpen} onOpenChange={(open) => { setDisclaimerOpen(open); if (!open) setDisclaimerAccepted(false); }}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-700">
              <AlertTriangle size={18} className="shrink-0" />
              Before submitting your refund request
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 text-sm">
            <p className="text-muted-foreground">Please be aware that refund costs may apply depending on the reason for the refund:</p>

            <div className="rounded-lg border divide-y text-sm">
              <div className="p-3 space-y-0.5">
                <p className="font-semibold text-foreground">Standard refund cost</p>
                <p className="text-muted-foreground">£5 + any applicable card fees</p>
              </div>
              <div className="p-3 space-y-0.5">
                <p className="font-semibold text-foreground">Client-requested amendment</p>
                <p className="text-muted-foreground">£25pp JLT amendment fee applies, plus any supplier fees. This will normally cover the refund costs.</p>
              </div>
              <div className="p-3 space-y-0.5">
                <p className="font-semibold text-foreground">JLT dynamic package — refund through no fault of the client</p>
                <p className="text-muted-foreground">JLT will normally cover the refund costs.</p>
              </div>
              <div className="p-3 space-y-0.5">
                <p className="font-semibold text-foreground">Tour operator package — supplier change/cancellation</p>
                <p className="text-muted-foreground">Refund costs may be payable by the agent depending on the circumstances.</p>
              </div>
              <div className="p-3 space-y-0.5 bg-red-50 rounded-b-lg">
                <p className="font-semibold text-red-700">Agent error</p>
                <p className="text-red-600">Any resulting refund costs must be covered by the agent.</p>
              </div>
            </div>

            <p className="text-muted-foreground">Not all refunds are the same and each request will be reviewed on a case-by-case basis. If you are unsure, please contact JLT Support before confirming a refund amount to your client.</p>

            <a
              href="https://help-jltgroup.frontkb.com/en/articles/10257090"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-sm font-medium underline underline-offset-2"
              style={{ color: '#25736F' }}
            >
              <ExternalLink size={13} />
              Read the full article: Refund Requests — Fees &amp; Responsibilities
            </a>

            <div className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
              <Checkbox
                id="disclaimer-accept"
                checked={disclaimerAccepted}
                onCheckedChange={(v) => setDisclaimerAccepted(!!v)}
                className="mt-0.5 shrink-0"
              />
              <label htmlFor="disclaimer-accept" className="text-sm text-amber-900 cursor-pointer leading-snug">
                I confirm that I have read and understood the above and acknowledge that fees may apply to this refund request.
              </label>
            </div>
          </div>

          <DialogFooter className="portal-action-row max-sm:flex-col max-sm:items-stretch gap-2 flex-col sm:flex-row">
            <Button variant="outline" onClick={() => { setDisclaimerOpen(false); setDisclaimerAccepted(false); }}>
              Go Back
            </Button>
            <Button
              disabled={!disclaimerAccepted || isSubmitting}
              onClick={handleConfirmSubmit}
              style={disclaimerAccepted ? { background: '#25736F', color: '#FFFFFF' } : {}}
              className="font-semibold"
            >
              {isSubmitting ? <><Loader2 size={16} className="animate-spin mr-2" />Submitting...</> : "Confirm & Submit Request"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { ExternalLink } from "lucide-react";
